"""Play locally from the hub, using mocked network failures."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from shutil import which
from threading import Thread
from playwright.sync_api import sync_playwright

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

root = Path(__file__).resolve().parents[1]
sizes = [(320,568),(360,800),(375,812),(390,844),(430,932),(568,320),(844,390),
         (768,1024),(1024,768),(1366,768),(1920,1080)]

with ThreadingHTTPServer(('127.0.0.1',0), partial(Quiet,directory=str(root))) as server, sync_playwright() as pw:
    Thread(target=server.serve_forever,daemon=True).start()
    base=f'http://127.0.0.1:{server.server_port}/'
    browser=pw.chromium.launch(executable_path=which('chromium'))
    page=browser.new_page(viewport=dict(width=390,height=844),is_mobile=True,has_touch=True,
                          reduced_motion='reduce',service_workers='block')
    page.set_default_timeout(6000)
    page.route('**/*',lambda r:r.continue_() if r.request.url.startswith(base) else r.abort())
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(base)
    page.fill('#gameSearch','نبض المعرفة')
    assert page.locator('.game-card:visible').count()==1
    page.tap('[data-filter=local]')
    page.tap('[data-id=trivia]')
    page.wait_for_selector('#msGoSetupBtn')
    def layout(label):
        for w,h in sizes:
            page.set_viewport_size(dict(width=w,height=h))
            page.evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
            bad=page.evaluate("""() => [...document.querySelectorAll('button,input,select,a')].filter(el=>{
                const r=el.getBoundingClientRect();
                return r.width && (r.left < -1 || r.right > innerWidth+1) && !el.closest('.ms-carousel-ring');
            }).map(el=>el.id||el.className)""")
            assert not bad,(label,w,h,bad)
        page.set_viewport_size(dict(width=390,height=844))
        print(label, len(sizes), 'sizes OK', flush=True)
    layout('home')
    for mode in ['team','solo']:
        page.tap('[data-mode='+mode+']')
        page.tap('#msGoSetupBtn')
        assert page.locator('#msQuestionsPerStage option').count()==60
        page.select_option('#msQuestionsPerStage','60')
        layout(mode+' setup')
        page.select_option('#msQuestionsPerStage','5')
        page.tap('[data-stages="1"]')
        page.tap('[data-turn='+('alternating' if mode=='team' else 'simultaneous')+']')
        page.tap('#msLaunchWheelBtn')
        layout('wheel')
        assert page.locator('[data-cat-slug]').count()==18
        page.tap('[data-view=carousel]')
        page.tap('#msCarNext')
        page.tap('[data-view=wheel]')
        page.tap('[data-cat-slug=movies_series]')
        page.tap('#msStartStageBtn')
        page.tap('#msBeginQuestionsBtn')
        layout('question')
        for i in range(5):
            for seat in range(1 if mode=='team' else 2):
                # Use known correct and wrong answers to avoid random ties.
                page.wait_for_selector('.ms-opt:enabled')
                idx=page.evaluate("""() => [...document.querySelectorAll('.ms-opt')].findIndex(el=>
                    el.textContent.includes(document.querySelector('#msBackAnswer').textContent))""")
                assert idx>=0
                page.tap(f'[data-opt-idx="{idx if i==0 and seat==0 else (idx+1)%4}"]')
            page.tap('#msNextBtn')
        page.wait_for_selector('#msRecapNextBtn')
        layout('recap')
        page.tap('#msRecapNextBtn')
        page.wait_for_selector('#msPlayAgainBtn')
        layout('podium')
        page.tap('#msPlayAgainBtn')
        page.tap('#msBackBtn')
        print(mode, 'complete and rematch OK',flush=True)
    page.tap('#msGoSetupBtn')
    page.tap('#msLaunchWheelBtn')
    page.tap('[data-cat-slug=capitals_flags]')
    page.tap('#msStartStageBtn')
    page.tap('#msBeginQuestionsBtn')
    page.wait_for_function("!document.querySelector('#msQuestionHost img') && !!document.querySelector('.ms-opt')")
    page.once('dialog',lambda dialog:dialog.accept())
    page.tap('#msExitGameBtn')
    page.tap('.ms-hub')
    page.wait_for_selector('[data-id=trivia]')
    assert not errors,errors
    print('Missing image fallback, exit and hub return OK')
    browser.close()
    server.shutdown()
