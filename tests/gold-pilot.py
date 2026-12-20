"""Gold pilot: two isolated clients, real SQL and simulated transports. No production connections or writes."""
from urllib.request import urlopen
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from shutil import which
from threading import Thread
from playwright.sync_api import sync_playwright
import json, os, re, socket, subprocess

root = Path(__file__).resolve().parents[1]
with socket.socket() as sock:
    sock.bind(('127.0.0.1',0))
    port = sock.getsockname()[1]
mock = f'http://127.0.0.1:{port}'
inject = (root/'tests/inject-mock-rtdb.js').read_text().replace('http://127.0.0.1:8787',mock)

class Quiet(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path=='/favicon.ico':
            self.send_response(204)
            self.end_headers()
        elif self.path == '/js/gamiez-auth.js':
            self.send_response(200)
            self.send_header('Content-Type','application/javascript')
            self.end_headers()
            self.wfile.write(b"""const user={uid:window.__GAMIEZ_TEST_SID__};
                window.GamiezAuth={whenReady:async()=>{},uid:()=>user.uid,displayName:()=>user.uid,
                  isSignedIn:()=>true,requireSignIn:async()=>user,onChange:()=>{},recordResult:async()=>{}};""")
        else:
            super().do_GET()

    def log_message(self,*args):
        pass

proc = subprocess.Popen(['node',str(root/'tests/mock-rtdb-server.mjs')],
                        env={**os.environ,'MOCK_RTDB_PORT':str(port)})
try:
    with ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever,daemon=True).start()
        base=f'http://127.0.0.1:{server.server_port}/'
        browser=pw.chromium.launch(executable_path=which('chromium'))
        errors=[]
        sql=subprocess.Popen(['node','tests/gold-browser-db.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
        def request(uid,op,args):
            sql.stdin.write(json.dumps([int(uid=='guest'),op,args])+'\n')
            sql.stdin.flush()
            response=json.loads(sql.stdout.readline())
            assert 'error' not in response, response
            return response
        def client(uid):
            ctx=browser.new_context(reduced_motion='reduce' if uid.startswith('user') else 'no-preference',service_workers='block',viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
            ctx.add_init_script(f'window.__GAMIEZ_TEST_SID__={json.dumps(uid)};\n'+inject)
            p=ctx.new_page()
            p.on('pageerror',lambda e:errors.append(str(e)))
            p.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
            p.on('dialog',lambda dialog:dialog.accept())
            p.set_default_timeout(10000)
            p.expose_function('requestSQL',lambda op,args:request(uid,op,args))
            def remote(route):
                if route.request.url.startswith(base) or route.request.url.startswith(mock):
                    return route.continue_()
                if 'cdn.jsdelivr.net' in route.request.url:
                    return route.fulfill(content_type='application/javascript',body="""window.supabase={
                      createClient:()=>({
                        auth:{getSession:async()=>({data:{session:null}}),signInAnonymously:async()=>({})},
                        functions:{invoke:(_,o)=>requestSQL(o.body.op,o.body)},
                        rpc:(k,args)=>({abortSignal:()=>requestSQL(k.slice(7),args)}),
                        channel:()=>({on(_,filter,fn){window.change=fn;return this},subscribe(fn){fn('SUBSCRIBED');return this}}),
                        removeChannel(){}
                      })}""")
                return route.fulfill(content_type='application/javascript',body="window.firebase={auth:()=>({currentUser:{uid:window.__GAMIEZ_TEST_SID__,getIdToken:async()=>''}})}")
            p.route('**/*',remote)
            p.goto(base+'gold.html')
            p.fill('#nickname',uid)
            return p

        host=client('host')
        host.click('[data-do=create]')
        code=host.locator('.room strong').inner_text()
        guest=client('guest')
        guest.fill('#code',code)
        guest.locator('#join button').click()
        guest.locator('.room strong').wait_for()
        assert host.locator('[data-do=start]').is_disabled()
        guest.click('[data-do=ready]')
        host.click('[data-do=start]:enabled')
        host.locator('#hand .card').first.wait_for()
        guest.evaluate("change({new:{rev:1}})")
        for p in [host,guest]:
            p.locator('#hand .card').first.wait_for()
            assert p.locator('#hand .card').count()==5
        for width,height in [(320,568),(390,844),(844,390),(768,1024),(1366,768)]:
            host.set_viewport_size(dict(width=width,height=height))
            assert host.evaluate('''()=>document.querySelector('#nav').scrollWidth<=innerWidth &&
             [...document.querySelectorAll('#nav button,#nav a')].every(e=>e.offsetHeight>=44&&e.offsetWidth>=44)''')
        host.tap('[data-do=options]')
        host.tap('[data-do=help]')
        host.tap('[data-do=close]')
        guest.locator('#hand .card').first.click()
        guest.locator('#controls button[data-do^="move-"]').last.click()
        guest.wait_for_function("document.querySelector('#history').innerText.length>0 && !document.querySelector('#controls button')")
        # Simulate a missed revision notification and reconnect from a stale table.
        host.evaluate("window.dispatchEvent(new Event('online'))")
        host.locator('#hand .card').first.click()
        host.locator('#controls button').first.wait_for()
        hand=guest.locator('#hand').inner_text()
        guest.reload()
        guest.locator('#hand .card').first.wait_for()
        assert guest.locator('#hand').inner_text()==hand
        def room():
            return json.load(urlopen(mock+'/audit'))['db']['rooms'][code]
        saved=room()
        assert saved['meta']['phase']=='play'
        assert all(not p['hand'] for p in json.loads(saved['hostState']['snapshot'])['players'])
        guest.tap('#nav [data-do=leave]')
        guest.tap('[data-do=resume]')
        guest.locator('#hand .card').first.wait_for()
        assert guest.locator('#hand').inner_text()==hand
        host.context.close()
        for _ in range(100):
            if room()['meta']['hostSessionId']=='guest': break
            guest.wait_for_timeout(250)
        assert room()['meta']['hostSessionId']=='guest'
        assert guest.locator('#hand').inner_text()==hand
        assert not errors,errors
        browser.close()
        print('Gold online: two clients, deal, move, refresh passed')
finally:
    proc.terminate()
    if 'sql' in globals(): sql.terminate()
