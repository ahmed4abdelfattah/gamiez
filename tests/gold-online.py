"""Two isolated browsers with the real hub bridge, mock Google identities and loopback RTDB."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from shutil import which
from threading import Thread
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
import json, os, re, socket, subprocess

root = Path(__file__).resolve().parents[1]
with socket.socket() as sock:
    sock.bind(('127.0.0.1',0))
    port = sock.getsockname()[1]
mock = f'http://127.0.0.1:{port}'
inject = (root/'tests/inject-mock-rtdb.js').read_text().replace('http://127.0.0.1:8787',mock)

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):
        pass

def audit():
    return json.load(urlopen(mock+'/audit'))['db']

proc = subprocess.Popen(['node',str(root/'tests/mock-rtdb-server.mjs')],
                        env={**os.environ,'MOCK_RTDB_PORT':str(port)})
try:
    with ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever,daemon=True).start()
        base=f'http://127.0.0.1:{server.server_port}/'
        browser=pw.chromium.launch(executable_path=which('chromium'))
        errors=[]
        def client(uid):
            ctx=browser.new_context(service_workers='block',viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
            ctx.add_init_script(f'window.__GAMIEZ_TEST_SID__={json.dumps(uid)};\n'+inject)
            def route(r):
                url=r.request.url
                # Exercise the unranked rollback build independently of the SQL pilot.
                if url==base+'js/gold-pilot.mjs':
                    return r.fulfill(content_type='application/javascript',body=(root/'js/gold-pilot.mjs').read_text().replace('verifiedGold=true','verifiedGold=false'))
                if url==base+'js/gamiez-auth.js':
                    return r.fulfill(content_type='application/javascript',body="""
                      const user={uid:window.__GAMIEZ_TEST_SID__};
                      window.GamiezAuth={
                        whenReady:async()=>{},uid:()=>user.uid,displayName:()=>user.uid,
                        isSignedIn:()=>true,requireSignIn:async()=>user,onChange:()=>{},
                        recordResult:()=>{throw Error('Gold must not record rankings')}
                      }""")
                if url.startswith((base,mock+'/')):
                    return r.continue_()
                if url.startswith('https://www.gstatic.com/firebasejs/'):
                    return r.fulfill(content_type='application/javascript',body='')
                errors.append(url)
                return r.abort()
            ctx.route('**/*',route)
            p=ctx.new_page()
            p.on('pageerror',lambda e:errors.append(str(e)))
            p.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
            p.on('dialog',lambda dialog:dialog.accept())
            p.set_default_timeout(9000)
            p.goto(base+'gold.html')
            p.fill('#nickname',uid)
            return p

        a,b=client('alice'),client('bob')
        a.tap('[data-do=create]')
        code=a.inner_text('.room strong')
        assert re.fullmatch('[1-9][0-9]{5}',code) and a.url.endswith('#'+code)
        b.fill('#code',code)
        b.tap('#join button')
        a.tap('[data-do=mode]:enabled')
        b.wait_for_selector('[data-do=mode].gold:has-text("محترف")')
        a.tap('[data-do=start]:enabled')
        for page in [a,b]:
            page.wait_for_selector('#hand button:nth-child(6)')
        room=audit()['rooms'][code]
        assert room['meta']['gameType']=='gold'
        assert 'hand' not in json.loads(room['publicState']['_gzJson'])
        hands=[json.loads(room['privateState'][uid]['_gzJson'])['hand'] for uid in ['alice','bob']]
        assert not set(hands[0]).intersection(hands[1])
        assert b.locator('#hand button:enabled').count()==6
        b.tap('#hand button:first-child')
        b.tap('#controls button:has-text("ارمِ")')
        b.tap('#controls button:has-text("أنهي الدور")')
        a.wait_for_selector('#hand button:enabled')
        def hand(p):
            return p.locator('#hand button').evaluate_all('cards=>cards.map(c=>c.dataset.id)')
        before=hand(b)
        b.reload()
        b.wait_for_selector('#hand button:nth-child(6)')
        assert before==hand(b)
        b.tap('#nav [data-do=leave]')
        b.tap('[data-do=resume]')
        b.wait_for_selector('#hand button:nth-child(6)')
        assert before==hand(b)
        a.context.close()
        b.wait_for_function("window.GamiezFirebase.getEngine().isConnected()")
        for _ in range(90):
            if audit()['rooms'][code]['meta']['hostSessionId']=='bob':
                break
            b.wait_for_timeout(250)
        assert audit()['rooms'][code]['meta']['hostSessionId']=='bob',audit()["rooms"][code]["players"]
        assert before==hand(b)
        assert not errors,errors
        browser.close()
        server.shutdown()
        print('Gold room, invite, Pro deal, private hands, turn, refresh, exit/rejoin and host failover passed')
finally:
    proc.terminate()
    proc.wait(timeout=5)
