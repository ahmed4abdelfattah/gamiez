"""Offline game UI check. Run from project root with Python Playwright and Chromium."""
from pathlib import Path
from playwright.sync_api import sync_playwright
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from functools import partial
from shutil import which
from threading import Thread

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):
        pass

root = Path(__file__).resolve().parents[1]
with ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(root))) as server, sync_playwright() as pw:
    Thread(target=server.serve_forever,daemon=True).start()
    browser=pw.chromium.launch(executable_path=which('chromium'))
    ctx=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
    page=ctx.new_page()
    errors=[]
    page.on('pageerror',lambda err:errors.append(str(err)))
    page.set_default_timeout(7000)
    page.on("console",lambda m:errors.append((m.text,m.location)) if m.type=="error" else None)
    page.goto(f'http://127.0.0.1:{server.server_port}/gold.html')
    assert page.locator("[data-do=create]").is_visible() and page.locator("#join").is_visible()
    page.wait_for_function('navigator.serviceWorker.controller')
    ctx.set_offline(True)
    page.reload()
    page.tap('[data-do=lang]')
    page.tap('[data-do=practice]')
    page.tap('[data-do=mode]:enabled')
    for _ in range(4):
        page.tap('[data-do=bot]')
    page.tap('[data-do=start]')
    assert page.locator('#hand .card').count()==6
    assert page.locator('.rival').count()==5
    for w,h in [(320,640),(390,844),(1280,820)]:
        page.set_viewport_size({'width':w,'height':h})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.set_viewport_size({'width':390,'height':844})
    # A late-game practice fixture exercises the duel, final discard and tally.
    page.evaluate("""()=>{
      const s=JSON.parse(localStorage.goldPractice)
      s.players=s.players.slice(0,2)
      s.players[0].sets=[[2,14]]
      s.players[1].sets=[[3,15],[0,12]]
      s.players[0].hand=[24,36]
      s.players[1].hand=[48]
      s.stock=[]
      s.turn=0
      s.used=0
      s.duel=null
      s.discard=[1]
      s.deadline=Date.now()+35000
      s.log=[{kind:'deal',by:0,cards:[]}]
      s.events=[]
      localStorage.goldPractice=JSON.stringify(s)
    }""")
    page.reload()
    page.tap('[data-do=continue]')
    page.tap('#hand button:first-child')
    page.tap('#controls button:has-text("Challenge")')
    page.wait_for_selector('#clash')
    page.wait_for_selector('#hand button:enabled')
    page.tap('#hand button:enabled')
    page.tap('#controls button:has-text("Counter")')
    page.wait_for_selector('.results')
    page.wait_for_timeout(1250)
    assert page.locator('[data-total]').all_inner_texts()==['45','20']
    page.tap('[data-do=again]')
    page.wait_for_selector('.waiting')
    assert not errors, errors
    print('Offline Pro, six seats, challenge, counter, scores and rematch passed')
    browser.close()
    server.shutdown()
