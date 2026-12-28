"""Gold pilot: two isolated clients, real SQL and simulated transports. No production connections or writes."""
from urllib.request import urlopen
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from shutil import which
from threading import Thread
from playwright.sync_api import sync_playwright
import sys, json, os, re, socket, subprocess

title=sys.argv[1] if len(sys.argv)>1 else 'gold'
root = Path(__file__).resolve().parents[1]
if title in ('phase10','phase20'):
    raise SystemExit(subprocess.call([sys.executable,str(root/'tests'/(title+'-ui.py'))]))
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
        sql=subprocess.Popen(['node','tests/gold-browser-db.mjs',title],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
        def request(uid,op,args):
            args["user"]=uid
            sql.stdin.write(json.dumps([['host','guest','third','fourth','fifth'].index(uid),op,args])+'\n')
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
                        rpc:(k,args)=>({abortSignal:async()=>{
                          if(window.rejectPick && k==='gamiez_move')return {error:{message:'offline'}}
                          const result=await requestSQL(k.slice(7),args)
                          if(window.dropReply && k==='gamiez_move'){
                            window.dropReply=false
                            return {error:{message:'lost'}}
                          }
                          return result
                        }}),
                        channel:()=>({on(_,filter,fn){window.change=fn;return this},subscribe(fn){fn('SUBSCRIBED');return this}}),
                        removeChannel(){}
                      })}""")
                return route.fulfill(content_type='application/javascript',body="window.firebase={auth:()=>({currentUser:{uid:window.__GAMIEZ_TEST_SID__,getIdToken:async()=>''}})}")
            p.route('**/*',remote)
            p.goto(base+title+'.html')
            if title=='huroof':p.click('#tabOnline')
            p.fill({'trivia':'#nickname','marsad':'#nickname','village':'#playerNameInput','eqlib7':'input[placeholder=اسمك]','muamara':'input[placeholder=اسمك]','huroof':'#olName','domino':'input[placeholder=اسمك]','dmaghna-wahda':'input[placeholder=اسمك]','aila':'input[placeholder=اسمك]','kelma':'input[placeholder=اسمك]','khalia':'input[placeholder^=اسمك]','gold':'#nickname','moon':'#name','atrash':'input[placeholder=اسمك]','liarsbar':'input[placeholder=اسمك]'}[title],uid)
            return p

        if title=='trivia':
            a=client('host')
            a.click('#create')
            code=a.inner_text('#invite')
            assert len(code)==6
            a.select_option('#count','2')
            a.select_option('#groups','3')
            a.select_option('#category','mental_math')
            pages=[a,client('guest'),client('third')]
            for p in pages[1:]:
                p.goto(base+'trivia.html#'+code)
                p.wait_for_function("code=>document.querySelector('#code').value===code",arg=code)
                p.click('#join')
                p.wait_for_selector('#ready')
            for p in pages[1:]:
                p.wait_for_function("document.querySelectorAll('.member').length===3")
                assert p.is_disabled('#groups') and p.input_value('#count')=='2'
                p.click('#ready')
            assert a.input_value('#count')=='2' and a.input_value('#groups')=='3'
            a.click('#start')
            a.wait_for_selector('[data-pick]')
            for p in pages[1:]:
                p.evaluate('change({new:{rev:1}})')
                p.wait_for_selector('[data-pick]')
            a.evaluate('window.dropReply=true')
            a.click('[data-pick="0"]')
            a.wait_for_selector('.chosen')
            assert not a.inner_text('#notice')
            a.reload()
            a.wait_for_selector('.chosen')
            assert not a.locator('.right').count()
            pages[1].evaluate('window.rejectPick=true')
            pages[1].click('[data-pick="1"]')
            pages[1].wait_for_selector('#notice[data-kind=answer]')
            pages[1].evaluate('window.rejectPick=false')
            pages[1].click('[data-pick="1"]')
            pages[1].wait_for_selector('.chosen')
            assert not pages[1].inner_text('#notice')
            pages[2].click('[data-pick="2"]')
            pages[2].wait_for_selector('.right')
            for p in pages[:2]:
                p.evaluate('change({new:{rev:2}})')
                p.wait_for_selector('.right')
            a.wait_for_selector('[data-pick]:enabled')
            for p in pages[1:]:
                p.evaluate('change({new:{rev:3}})')
                p.wait_for_selector('[data-pick]:enabled')
            for p in pages:
                p.click('[data-pick="0"]')
                p.wait_for_selector('.chosen, .rank')
            pages[2].wait_for_selector('.rank')
            for p in pages[:2]:
                p.evaluate('change({new:{rev:4}})')
                p.wait_for_selector('.rank')
                assert p.locator('.right').count()==1
            a.click('#again')
            a.wait_for_selector('#start')
            assert not errors,errors
            browser.close()
            print('Trivia: 3 teams, consent, private answers, host refresh, reveal, results, lobby return passed')
        elif title=='marsad':
            a=client('host')
            a.click('#btnCreate')
            a.wait_for_selector('#lobbyCode')
            code=a.inner_text('#lobbyCode')
            pages=[a]
            for name in ['guest','third','fourth']:
                p=client(name)
                p.fill('#joinCode',code)
                p.click('#btnJoin')
                p.wait_for_selector('#btnReady')
                pages.append(p)
            a.wait_for_function('players.length===4')
            for p,t in zip(pages,['red','blue']):
                p.click('[data-seat="'+t+':spymaster"]')
                p.wait_for_function("myPlayer()?.role==='spymaster'")
            for p in pages[1:]:
                p.wait_for_function("players.length===4 && players.filter(x=>x.role==='spymaster').length===2")
                p.click('#btnReady')
            a.click('#btnStart')
            a.wait_for_selector('#board .card')
            for p in pages[1:]:
                p.evaluate('change({new:{rev:1}})')
                p.wait_for_selector('#board .card')
            for i,p in enumerate(pages):
                assert p.locator('#board .card').count()==25
                assert p.locator('#board [class*=key-]').count()==(25 if i<2 else 0)
            idx=0 if a.evaluate('room.current_turn')=='red' else 1
            guide,operative=pages[idx],pages[idx+2]
            guide.fill('#clueWord','زمرد')
            guide.locator('#clueWord').press('Enter')
            guide.wait_for_function("room.phase==='guessing'")
            operative.evaluate('change({new:{rev:2}})')
            operative.locator('#board .card').first.click()
            operative.click('#btnConfirmGuess')
            operative.wait_for_selector('#board .revealed')
            operative.reload()
            operative.wait_for_selector('#board .revealed')
            assert operative.evaluate('keycard===null')
            saved=json.load(urlopen(mock+'/audit'))['db']['rooms'][code]
            assert 'keycard' not in json.dumps(saved) and 'current_clue' not in json.dumps(saved)
            a.context.close()
            for p in pages[1:]: p.evaluate('change({new:{rev:99}})')
            pages[1].wait_for_function('myPlayer()?.is_host && room.manager',timeout=35000)
            assert pages[1].locator('#board .revealed').count()==1
            assert not errors,errors
            browser.close()
            print('Marsad four seats, private key, clue, vote, guess and rejoin passed')
        elif title=='village':
            a=client('host')
            a.click('[onclick="createRoom()"]')
            a.wait_for_function("currentView?.code")
            code=a.evaluate('currentView.code')
            guests=[]
            for name in ['guest','third','fourth']:
                b=client(name)
                b.fill('#roomCodeInput',code)
                b.click('[onclick="joinRoom()"]')
                b.wait_for_selector('#confirmSeat')
                guests.append(b)
            for b in guests:
                b.wait_for_function('currentView.order.length===4')
                b.click('#confirmSeat')
            a.click('#startGameBtn')
            a.wait_for_function("currentView.phase==='NIGHT'")
            for b in guests:
                b.evaluate('change({new:{rev:1}})')
                b.wait_for_function("currentView.phase==='NIGHT'")
            for p in [a,*guests]:
                assert p.evaluate('Object.values(currentView.players).filter(x=>x.role).length')==1
            if a.is_visible("#modalOverlay"): a.click('[onclick="closeModal()"]')
            a.click('#skipNightBtn:visible, [onclick*=decoy]:visible')
            a.wait_for_function('currentView.players.host.hasSubmittedNight')
            b.reload()
            b.wait_for_function("currentView?.phase==='NIGHT'")
            saved=json.load(urlopen(mock+'/audit'))['db']['rooms'][code]
            assert not any(p.get('role') for p in saved['privateState'].values())
            assert not json.loads(saved['hostState']['snapshot'])['room']['nightActions']['submitted']
            a.context.close()
            guests[0].wait_for_function("currentView?.isHost && currentView.phase==='NIGHT'",timeout=35000)
            assert not errors,errors
            browser.close()
            print('Village private roles and rejoin passed')
        elif title=='eqlib7':
            import runpy
            runpy.run_path(str(root/'tests/eqlib7-ui.py'),init_globals={
                'client':client,'browser':browser,'mock':mock,'errors':errors})
        elif title=='muamara':
            a=client('host')
            a.get_by_text('إنشاء غرفة جديدة').click()
            code=a.inner_text('.code')
            guests=[]
            for uid in ['guest','third','fourth','fifth']:
                p=client(uid)
                p.fill('input[placeholder="كود الغرفة"]',code)
                p.get_by_text('دخول الغرفة').click()
                p.get_by_text('أنا جاهز').wait_for()
                guests.append(p)
            for p in guests:
                p.get_by_text('fifth',exact=False).first.wait_for()
                p.get_by_text('أنا جاهز').click()
            a.get_by_text('🚀 ابدأ!').click()
            a.get_by_text('دورك السري').wait_for()
            for p in guests:
                p.evaluate('change({new:{rev:1}})')
                p.get_by_text('دورك السري').wait_for()
            assert not errors,errors
            browser.close()
            print('muamara verified five seats passed')
        elif title in ['domino','huroof','dmaghna-wahda']:
            a,b=client('host'),client('guest')
            c=client('third') if title=='dmaghna-wahda' else None
            create,join,start,selector={
             'domino':('اعمل ساحة جديدة','خش الساحة','ابدأ اللعبة','.hand'),
             'huroof':('اعمل غرفة جديدة','خش الغرفة','ابدأ اللعب','#sGame'),
             'dmaghna-wahda':('افتح قعدة جديدة','خش على القعدة','يلا بينا','body')
            }[title]
            a.get_by_text(create,exact=False).first.click()
            if title=='huroof':a.wait_for_selector('#olLobbyCode')
            code=a.inner_text('#olLobbyCode' if title=='huroof' else '.code').replace('\n','')
            guests=[b,c] if c else [b]
            for p in guests:
                p.fill('#olCode' if title=='huroof' else 'input[placeholder="كود القعدة"]',code)
                p.get_by_text(join,exact=False).click()
                p.get_by_text('أنا جاهز').wait_for()
            for p in guests:
                if c:p.get_by_text('third',exact=False).first.wait_for()
                p.get_by_text('أنا جاهز').click()
            if title=='huroof':a.click('#olStartBtn')
            else:a.get_by_text(start,exact=False).click()
            if c:a.get_by_text('غيّر الكلمتين').wait_for()
            else:a.wait_for_selector(selector)
            for p in guests:
                p.evaluate('change({new:{rev:1}})')
                if not c:p.wait_for_selector(selector)
            assert not errors,errors
            browser.close()
            print(title,'verified start passed')
        elif title=='aila':
            a,b=client('host'),client('guest')
            a.get_by_text('اعمل قعدة جديدة',exact=False).click()
            b.fill('input[placeholder="كود القعدة"]',a.inner_text('.code'))
            b.get_by_text('خش القعدة').click()
            a.locator('.t0').get_by_text('انضم').click()
            b.locator('.t1').get_by_text('انضم').click()
            b.locator('.t0 .who').first.wait_for()
            b.locator('.t1 .who').first.wait_for()
            b.get_by_text('أنا جاهز').click()
            a.get_by_text('يلا نبدأ',exact=False).click()
            a.wait_for_selector('.buzzer')
            b.evaluate('change({new:{rev:1}})')
            b.wait_for_selector('.buzzer')
            assert not errors,errors
            browser.close()
            print('Aila: teams, consent and buzzer passed')
        elif title in ['kelma','khalia']:
            hive=title=='khalia'
            a=client('host')
            a.get_by_text('أنا المقدّم' if hive else 'افتح قعدة جديدة',exact=False).click()
            code=a.inner_text('.code').replace('\n','')
            others=[client('guest')]
            if hive:others.append(client('third'))
            for p in others:
                p.fill('input[placeholder="كود القعدة"]',code)
                p.get_by_text('خش كلاعب' if hive else 'خش على القعدة').click()
                p.get_by_text('أنا جاهز').wait_for()
            for p in others:
                if hive:p.get_by_text('third',exact=False).first.wait_for()
                p.get_by_text('أنا جاهز').click()
            a.get_by_text('يلا نبدأ' if hive else 'يلا نلعب',exact=False).click()
            a.wait_for_selector('svg' if hive else '.hand')
            for p in others:
                p.evaluate('change({new:{rev:1}})')
                p.wait_for_selector('svg' if hive else '.hand')
            if not hive:a.get_by_text('اسحب',exact=True).click()
            assert not errors,errors
            browser.close()
            print(title,'SQL start passed')
        elif title=='atrash':
            a,b,c=[client(uid) for uid in ['host','guest','third']]
            a.get_by_text('افتح قعدة جديدة').click()
            code=a.inner_text('.code')
            for p in [b,c]:
                p.fill('input[placeholder="كود القعدة"]',code)
                p.get_by_text('خش على القعدة').click()
                p.get_by_text('أنا جاهز').wait_for()
            for p in [b,c]:
                p.wait_for_function("document.querySelectorAll('.card').length===3")
                p.get_by_text('أنا جاهز').click()
            a.get_by_text('يلا نلعب').click()
            a.wait_for_selector('#ans')
            for p in [b,c]:p.evaluate('change({new:{rev:1}})')
            assert len({p.inner_text('.q') for p in [a,b,c]})==2
            for i,p in enumerate([a,b,c]):
                p.fill('#ans','رد'+str(i))
                p.get_by_text('ابعت').click()
                p.locator('#ans').wait_for(state='detached')
            a.evaluate('change({new:{rev:4}})')
            a.get_by_text('يلا نصوّت').click()
            a.get_by_text('التصويت',exact=True).wait_for()
            assert not errors,errors
            browser.close()
            print('Atrash: three clients, questions, answers and vote screen')
        elif title=='liarsbar':
            a,b=client('host'),client('guest')
            a.get_by_text('اعمل ترابيزة جديدة',exact=False).click()
            code=a.inner_text('.code').replace('\n','')
            b.fill('.codein',code)
            b.get_by_text('خش الترابيزة').click()
            b.get_by_text('أنا جاهز').click()
            a.get_by_text('ابدأ اللعبة',exact=False).click()
            a.wait_for_selector('.hand')
            b.evaluate('change({new:{rev:1}})')
            b.wait_for_selector('.hand')
            assert all(p.locator('.hand .pc').count()==5 for p in [a,b])
            assert not errors,errors
            browser.close()
            print('Liars Bar: two clients ready and dealt private hands')
        elif title=='moon':
            a,b,c=[client(uid) for uid in ['host','guest','third']]
            def tap(p,k):
                p.click('[data-action="'+k+'"]:enabled')
            tap(a,'create')
            a.wait_for_selector('.waiting')
            code=a.inner_text('#room')
            for p in [b,c]:
                p.fill('#code',code)
                tap(p,'join')
                p.wait_for_selector('.waiting')
            for p in [b,c]:
                p.wait_for_function("document.querySelectorAll('.waiting .row').length===3")
                tap(p,'ready')
            tap(a,'start')
            a.wait_for_selector('.match')
            for p in [b,c]: p.evaluate('change({new:{rev:1}})')
            for p,k in zip([a,b,c],[0,3,2]):
                tap(p,'place:'+str(k))
                p.wait_for_function("document.querySelectorAll('.hand button').length===3")
            a.evaluate('change({new:{rev:4}})')
            a.wait_for_selector('#bid')
            b.reload()
            b.wait_for_function("document.querySelectorAll('.hand button').length===3")
            assert 'الجمجمة' not in b.inner_text('.hand')
            room=json.load(urlopen(mock+'/audit'))['db']['rooms'][code]
            assert all('hand' not in p for p in json.loads(room['hostState']['snapshot'])['players'])
            assert not errors,errors
            browser.close()
            print('Moon verified: three clients, simultaneous opening and private refresh passed')
        else:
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
