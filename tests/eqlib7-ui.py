"""Local two-seat Flip 7 lobby and timer smoke test."""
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

# Coalesce mock SSE invalidations during simultaneous eight-seat heartbeats.
inject=inject.replace("sse.addEventListener('rev', function () {\n      syncAllPathListeners();",
    "var queued=false; sse.addEventListener('rev', function () { if(queued)return; queued=true; setTimeout(()=>{queued=false;syncAllPathListeners()},180);")

class Quiet(SimpleHTTPRequestHandler):
    # Keep the original game scripts, timers and bridge. Replace only external
    # SDK tags, identity and remote font loading in this local test response.
    def do_GET(self):
        if self.path == '/eqlib7.html':
            html=(root/'eqlib7.html').read_text()
            html=re.sub(r'<script src="https://www.gstatic.com/[^"]+"></script>', '', html)
            html=re.sub(r'<link href="https://fonts.googleapis.com/[^>]+>',
                        '<style>@font-face{font-family:Cairo;src:url(fonts/cairo.woff2);font-weight:200 1000}</style>',html)
            self.send_response(200)
            self.send_header('Content-Type','text/html; charset=utf-8')
            self.send_header('Content-Security-Policy',"default-src 'self' 'unsafe-inline' 'unsafe-eval' data:; connect-src 'self' "+mock)
            self.end_headers()
            self.wfile.write(html.encode())
        elif self.path=='/favicon.ico':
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
        def client(uid):
            ctx=browser.new_context(reduced_motion='reduce' if uid.startswith('user') else 'no-preference',service_workers='block',viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
            ctx.add_init_script(f'window.__GAMIEZ_TEST_SID__={json.dumps(uid)};\n'+inject)
            p=ctx.new_page()
            p.on('pageerror',lambda e:errors.append(str(e)))
            p.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
            p.on('dialog',lambda dialog:dialog.accept())
            p.set_default_timeout(30000)
            p.goto(base+'eqlib7.html')
            p.fill('input[placeholder=اسمك]',uid)
            return p

        sizes=[(320,568),(360,800),(375,812),(390,844),(430,932),(568,320),
               (844,390),(768,1024),(1024,768),(1366,768),(1920,1080)]
        host=client('host')
        host.get_by_text('اعمل قعدة جديدة',exact=False).click()
        host.locator('#match-options > summary').click()
        code=host.locator('.code').text_content()
        guest=client('guest')
        guest.fill('input[placeholder="كود القعدة"]',code)
        guest.get_by_text('خش القعدة',exact=True).click()
        guest.locator('.customizer').wait_for()
        assert not guest.locator('.customizer :is(input,select,button)').count()
        host.get_by_text('سريع',exact=True).click()
        guest.locator('.customizer .changed',has_text='150').wait_for()
        host.locator('#section-target > summary').click()
        host.locator('[name=target]').fill('475')
        host.locator('[name=target]').press('Enter')
        guest.locator('.customizer .changed',has_text='475').wait_for()
        host.locator('#section-deckCopies > summary').click()
        host.select_option('[name=deckCopies]','2')
        guest.locator('.deck-total',has_text='190').wait_for()
        for _ in range(4):
            host.locator('.customizer details:not([open]) > summary').first.click()
        assert host.locator('.customizer details[open]').count()==6
        for p in (host,guest):
            for w,h in sizes:
                p.set_viewport_size(dict(width=w,height=h))
                assert p.evaluate("""()=>document.documentElement.scrollWidth<=innerWidth &&
                    [...document.querySelectorAll('.customizer :is(button,input,select)')].every(e=>{
                      let r=e.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth
                    })"""), (w,h)
        host.get_by_text('يلا نبدأ',exact=False).click()
        guest.locator('#choice-clock').wait_for()
        assert not errors,errors
        browser.close()
        print('Two clients, 11 sizes, settings sync and turn timer passed')
finally:
    proc.terminate()
    proc.wait()
