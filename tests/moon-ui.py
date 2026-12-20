"""Three isolated browsers with the real hub bridge, mock Google identities and loopback RTDB."""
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
                # Retain the previous, unranked engine's proof regression tests.
                if url==base+'js/moon.js':
                    return r.fulfill(content_type='application/javascript',body=(root/'js/moon.js').read_text().replace('verifiedMoon=true','verifiedMoon=false'))
                if url==base+'index.html':
                    return r.fulfill(content_type='text/html',body='<title>العابنا</title>')
                if url==base+'js/gamiez-auth.js':
                    return r.fulfill(content_type='application/javascript',body="""
                      const user={uid:window.__GAMIEZ_TEST_SID__};
                      window.GamiezAuth={
                        whenReady:async()=>{},uid:()=>user.uid,displayName:()=>user.uid,
                        isSignedIn:()=>true,requireSignIn:async()=>user,onChange:()=>{},
                        recordResult:()=>{throw Error('Moon must not record rankings')}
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
            p.goto(base+'moon.html')
            p.fill('#name',uid)
            return p


        def tap(p,key):
            p.tap('[data-action="'+key+'"]:enabled')
        a,b,c=[client(uid) for uid in ('alice','bob','carol')]
        tap(a,'create')
        a.wait_for_selector('.waiting')
        code=a.inner_text('#room')
        assert re.fullmatch('[1-9][0-9]{5}',code) and a.url.endswith('#'+code)
        def room():
            return audit()['rooms'][code]
        def pub():
            return json.loads(room()['publicState']['_gzJson'])
        def priv(uid):
            return json.loads(room()['privateState'][uid]['_gzJson'])
        for p in [b,c]:
            p.fill('#code',code)
            tap(p,'join')
            p.wait_for_selector('.waiting')
        tap(a,'start')
        for p,k in zip([a,b,c],[0,3,2]):
            tap(p,'place:'+str(k))
        a.select_option('#bid','3')
        assert pub()['phase']=='build'
        assert room()['meta']['gameType']=='moon'
        assert all(len(row)==1 for row in pub()['commitments'])
        assert all(key not in json.dumps(pub()) for key in ['"stack"','"hand"','"salt"','"skull"'])
        assert priv('bob')['stack']==['skull']
        tap(a,'bid')
        a.wait_for_selector('#pile0:enabled')
        assert a.is_disabled('#pile1')
        tap(a,'flip:0')
        a.wait_for_timeout(1350)
        tap(a,'flip:1')
        b.wait_for_selector('.veil .tile')
        assert b.locator('.veil .tile b').all_inner_texts()==['؟']*4
        b.wait_for_timeout(1350)
        tap(b,'destroy:1')
        a.wait_for_selector('.bar b:has-text("خسرت")')
        assert 'خسرت' not in b.inner_text('.bar')
        assert priv('alice')['loss'] and not priv('bob')['loss']
        assert 'loss' not in pub()
        for p in (a,b,c):
            p.wait_for_selector('.hand')
            assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
        assert a.locator('.tile').count()==3
        tap(c,'place:2')
        c.wait_for_selector('.bar b:has-text("في انتظار")')
        before=priv('carol')
        c.reload()
        c.wait_for_selector('#pile2')
        assert before==priv('carol')
        c.tap('#home')
        c.wait_for_url(base+'index.html')
        c.goto(base+'moon.html')
        c.wait_for_selector('#pile2')
        assert before==priv('carol')
        a.reload()
        a.wait_for_selector('#pile0')
        tap(a,'place:0')
        tap(b,'place:0')
        b.wait_for_selector('#bid')
        state=priv('alice')
        a.tap('#home')
        a.wait_for_url(base+'index.html')
        for _ in range(70):
            if room()['meta']['hostSessionId']=='bob':break
            b.wait_for_timeout(250)
        assert room()['meta']['hostSessionId']=='bob',room()['players']
        tap(b,'bid')
        c.wait_for_selector('[data-action=pass]')
        a.goto(base+'moon.html')
        a.wait_for_selector('#pile0')
        assert priv('alice')['stack']==state['stack'] and priv('alice')['hand']==state['hand']
        assert room()['meta']['hostSessionId']=='bob'
        print('browser errors',errors[:8],flush=True)
        browser.close()
        assert not errors,errors[:8]
        server.shutdown()
        print('Moon RTDB: secret locks, challenge, blind loss, guest/host refresh, leave, promotion and rejoin passed')
finally:
    proc.terminate()
    proc.wait(timeout=5)
