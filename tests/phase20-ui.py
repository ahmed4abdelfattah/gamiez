"""Eight isolated Phase seats. No production connections or writes."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen
from shutil import which
from threading import Thread
from playwright.sync_api import sync_playwright
import json, os, re, socket, subprocess

title=globals().get('title','phase20')
ten=title=='phase10'
groups=2 if ten else 3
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
        if self.path == '/'+title+'.html':
            html=(root/(title+'.html')).read_text()
            html=re.sub(r'<script src="https://cdn.jsdelivr.net/[^"]+"></script>', '', html)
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
sql=subprocess.Popen(['node','tests/gold-browser-db.mjs',title],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
try:
    with ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(root))) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever,daemon=True).start()
        base=f'http://127.0.0.1:{server.server_port}/'
        browser=pw.chromium.launch(executable_path=which('chromium'))
        errors=[]
        sessions=[]
        revisions={}
        def request(uid,op,args):
            sql.stdin.write(json.dumps([sessions.index(uid),op,{**args,'user':uid}])+'\n')
            sql.stdin.flush()
            response=json.loads(sql.stdout.readline())
            if 'error' in response:
                if response['error']['message']!='stale': print('SQL',op,response['error'],flush=True)
            elif op in ('state','move'):
                revisions[args['r']]=response['data']['rev']
            return response
        def client(uid):
            sessions.append(uid)
            ctx=browser.new_context(reduced_motion='reduce' if uid.startswith('user') else 'no-preference',service_workers='block',viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
            ctx.add_init_script(f'window.__GAMIEZ_TEST_SID__={json.dumps(uid)};\n'+inject)
            ctx.add_init_script('''window.firebase={auth:()=>({currentUser:{uid:window.__GAMIEZ_TEST_SID__,getIdToken:async()=>''}})}
              window.supabase={createClient:()=>({
               auth:{getSession:async()=>({data:{session:null}}),signInAnonymously:async()=>({})},
               functions:{invoke:(_,o)=>requestSQL(o.body.op,o.body)},
               rpc:(k,args)=>({abortSignal:()=>requestSQL(k.slice(7),args)}),
               channel:name=>({on(_,filter,fn){this.fn=fn;return this},subscribe(fn){
                 fn('SUBSCRIBED')
                 this.timer=setInterval(async()=>this.fn({new:{rev:await latestRevision(name.slice(6))}}),180)
               }}),removeChannel(channel){clearInterval(channel.timer)}
              })}''')
            p=ctx.new_page()
            p.expose_function('requestSQL',lambda op,args:request(uid,op,args))
            p.expose_function('latestRevision',lambda room:revisions.get(room,0))
            p.on('pageerror',lambda e:errors.append(str(e)))
            p.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
            p.on('dialog',lambda dialog:dialog.accept())
            p.set_default_timeout(30000)
            p.goto(base+title+'.html')
            p.fill('input[placeholder=اسمك]',uid)
            return p

        sizes=[(320,568),(360,800),(375,812),(390,844),(430,932),(568,320),
               (844,390),(768,1024),(1024,768),(1366,768),(1920,1080)]
        def check(page,label):
            page.evaluate('document.fonts.ready')
            for w,h in sizes:
                page.set_viewport_size({'width':w,'height':h})
                bad=page.evaluate("""w=>{
                  const bad=[];
                  for(const e of document.querySelectorAll('#view button,.hand,.pl,.x-tile,.x-sheet,#view input,.x-totals')){
                    const r=e.getBoundingClientRect();
                    if (!r.width || !r.height || e.closest('[inert]')) continue;
                    if (r.left < -1 || r.right>w+1) bad.push([e.className,r.x,r.width]);
                  }
                  return bad;
                }""",w)
                assert not bad,(label,w,bad[:4])
            page.set_viewport_size({'width':390,'height':844})
            print(label,'11 sizes OK',flush=True)
        def touch(locator):
            # Center the button beneath the sticky toolbar on short screens.
            locator.evaluate("node=>node.scrollIntoView({block:'center',behavior:'instant'})")
            locator.tap()
        def tap(p,text):
            touch(p.get_by_role('button',name=re.compile(text)).first)
        def join(uid):
            p=client(uid)
            p.fill('input[placeholder="كود القعدة"]',code)
            tap(p,'خش الطاولة')
            p.wait_for_selector('.x-config')
            print('joined',uid,flush=True)
            return p
        def check_master(n):
            global code
            host=client('host'+str(n))
            tap(host,'اعمل طاولة')
            code=host.locator('.code').text_content().strip()
            players=[host]+[join('p'+str(n)+'x'+str(i)) for i in range(1,n)]
            host.wait_for_function('V.members.length==='+str(n))
            if ten:
                tap(host,'^الفردية$')
                players[1].wait_for_function('V.set.range==="odd"')
                assert players[1].get_by_role('button',name='الفردية').is_disabled()
            else:
                tap(host,'^مخصصة$')
                host.wait_for_selector('.phase-list')
                players[1].wait_for_selector('.phase-list')
                assert not players[1].locator('.phase-list button:enabled').count()
            if n>2:
                tap(host,'^فريقين$')
                host.wait_for_function("V.set.teams===true")
            for player in players[1:]:
                player.wait_for_function('n=>V.members.length===n && (V.set.range==="odd" || V.set.pack==="custom") && V.set.teams===(n>2)',arg=n)
                tap(player,'أنا جاهز')
            tap(host,'ابدأ اللعبة')
            host.wait_for_selector('.hand .pc')
            assert host.evaluate('V.g.cfg.phases')==([1,3,5,7,9] if ten else [11])
            if n==2:
                host.wait_for_timeout(1650)
                if os.getenv('P20_SCREENSHOT'): host.screenshot(path=os.environ['P20_SCREENSHOT'])
                print('RAF sample',host.evaluate("""async()=>{
                    const t=performance.now();
                    for(let i=0;i<30;i++)await new Promise(requestAnimationFrame);
                    return Math.round(30000/(performance.now()-t))
                }"""),flush=True)
            tap(host,'اسحب من الكومة')
            tap(host,'نزّل المرحلة')
            assert host.locator('.slot').count()==groups
            if n==2:
                check(host,'phase builder')
            tap(host,'تلقائي')
            assert host.locator('.slot.valid').count()==groups
            tap(host,'^✅ نزّل$')
            players[1].wait_for_function('V.g.tab.length==='+str(groups))
            assert players[1].evaluate('V.g.teams')==(n>2)
            assert not players[1].locator('.gz-kick').count()
            if n==4:
                touch(host.locator('.gz-kick-panel summary'))
                touch(host.locator('.gz-kick').first)
                host.wait_for_function('V.g.unranked && V.g.players[1].removed')
                players[1].wait_for_function('V===null')
            if n==2:
                before=players[1].evaluate('[V.g.hand,V.g.stock,V.g.cfg.phases]')
                players[1].reload()
                players[1].wait_for_function('V?.g?.tab.length==='+str(groups))
                assert before==players[1].evaluate('[V.g.hand,V.g.stock,V.g.cfg.phases]')
                host.context.close()
                players[1].wait_for_function('V?.isHost && V.g.manager',timeout=32000)
                assert before==players[1].evaluate('[V.g.hand,V.g.stock,V.g.cfg.phases]')
                promoted=players[1]
                touch(promoted.locator('.gz-kick-panel summary'))
                touch(promoted.locator('.gz-kick').first)
                promoted.wait_for_function('V.g.aborted && V.g.unranked')
                tap(promoted,'رجوع للأوضة')
                promoted.wait_for_function('!V.g && V.members.length===1')
                players=players[1:]
            for player in players: player.context.close()
            print(n,'seat selection and laydown OK',flush=True)
        a=client('alice')
        tap(a,'اعمل طاولة')
        code=a.locator('.code').text_content().strip()
        removed=join('removeMe')
        assert not removed.locator('.gz-kick').count()
        touch(a.locator('.gz-kick'))
        removed.wait_for_function('V===null')
        a.wait_for_function('V.members.length===1')
        removed.context.close()
        b=join('bob')
        tap(a,'^الفوضى$')
        b.wait_for_function("V.set.mode==='chaos'")
        for p in (a,b): p.tap('.x-settings > summary')
        assert b.locator('.x-config button:enabled').count()==0
        a.locator('[data-key=steal] button').last.tap()
        b.wait_for_function("V.set.cards.steal===3 && V.set.mode==='custom'")
        b.reload()
        b.wait_for_function("V?.set.cards.steal===3")
        check(a,'custom lobby')
        pages=[a,b]+[join('user'+str(i)) for i in range(2,8)]
        a.wait_for_function('V.members.length===8')
        assert '×2' in a.inner_text('.x-totals')
        for player in pages[1:]:
            player.wait_for_function('V.members.length===8')
            tap(player,'أنا جاهز')
        tap(a,'ابدأ اللعبة')
        for p in pages:
            p.wait_for_selector('.hand .pc')
        assert a.locator('.pl').count()==8
        assert a.evaluate('V.g.stock')==159
        check(a,'eight seats')
        tap(a,'استخدم المارد')
        tap(a,'تأكيد')
        a.wait_for_selector('.x-sheet .x-card,.x-sheet .pc')
        b.wait_for_function("V.g.pending?.stage==='genie'")
        assert b.evaluate('V.g.preview.length')==0
        saved=json.load(urlopen(mock+'/audit'))['db']['rooms'][code]
        assert json.loads(saved['hostState']['snapshot']).get('g') is None
        assert not saved['publicState'].get('g')
        assert all(not seat.get('hand') and not seat.get('preview') for seat in saved['privateState'].values())
        a.locator('.x-sheet .pc').first.tap()
        a.wait_for_function("V.g.step==='act'")
        touch(a.locator('.hand [data-c="X:steal:1"]'))
        assert a.get_by_role('button',name='استخدم الحرامي').is_disabled()
        tap(a,'ارمي')
        a.wait_for_function("V.g.turn===1")
        b.wait_for_function("V.g.turn===1")
        tap(b,'اسحب من الكومة')
        b.wait_for_function("V.g.step==='act'")
        touch(b.locator('.hand [data-c="X:shield:1"]'))
        tap(b,'ارمي')
        pages[2].wait_for_function('V.g.turn===2')
        print('Guest action, private preview, lobby sync and turn advancement OK',flush=True)
        def use_card(p,card,label):
            tap(p,'اسحب من الكومة')
            p.wait_for_function("V.g.step==='act' && V.g.turn===V.g.seat")
            touch(p.locator('.hand [data-c="'+card+'"]'))
            tap(p,'استخدم '+label)
        attacker,defender=pages[2:4]
        use_card(attacker,'X:steal:2','الحرامي')
        tap(attacker,'user3')
        tap(defender,'استخدم الدرع')
        defender.wait_for_function('V.g.turn===3')
        assert defender.evaluate('V.g.hand.length')==9
        tap(defender,'اسحب من الكومة')
        defender.wait_for_function("V.g.step==='act'")
        defender.locator('.hand .pc:not(.s)').first.tap()
        tap(defender,'ارمي')
        pages[4].wait_for_function('V.g.turn===4')
        use_card(pages[4],'X:chaos:1','الفوضى')
        tap(pages[4],'تأكيد')
        a.locator('.x-sheet .pc').first.tap()
        a.wait_for_function('V.g.pending?.locked.includes(V.g.seat)')
        assert 'choices' not in a.evaluate('V.g.pending')
        b.wait_for_function('V.g.turn===5 && !V.g.pending')
        print('Shield and simultaneous Chaos timeout OK',flush=True)
        for page in pages: page.context.close()
        for count in (2,4,6):
            # Keep each independent room's listeners and test data isolated.
            api=pw.request.new_context(base_url=mock)
            assert api.post('/reset').ok
            api.dispose()
            check_master(count)
        assert not errors,errors[:5]
        browser.close()
        server.shutdown()
finally:
    print('browser errors',errors[:4],flush=True)
    sql.terminate()
    proc.terminate()
    proc.wait(timeout=5)
