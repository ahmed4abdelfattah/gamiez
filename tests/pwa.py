"""Run with python tests/pwa.py and Playwright plus Chromium installed."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from shutil import which
from threading import Thread
from playwright.sync_api import sync_playwright


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


root = Path(__file__).resolve().parents[1]
with ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=str(root))) as server, sync_playwright() as pw:
    Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}/'
    browser = pw.chromium.launch(executable_path=which('chromium'))
    context = browser.new_context(viewport={'width': 375, 'height': 812}, is_mobile=True, has_touch=True)
    context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(base) else route.abort())
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(base)
    page.wait_for_function('navigator.serviceWorker.controller', timeout=10000)
    assert page.locator('.game-card').count() == 17
    assert page.locator('[data-install]').is_visible()
    page.tap('[data-gz-signin]')
    assert page.locator('[data-provider="google"]').is_visible()
    page.goto(base + 'leaderboard.html')
    page.evaluate("""() => {
      window.firebase = {auth: {}, database: {}};
      GamiezAuth.isSignedIn = () => true;
      GamiezAuth.uid = () => 'test';
      GamiezAuth.watchLeaderboard = (_, callback) => { window.results = callback; };
      window.dispatchEvent(new Event('online'));
    }""")
    assert page.locator('.lb-loading').is_visible()
    page.evaluate("results({top: []})")
    assert page.locator('.lb-empty').is_visible()
    page.evaluate("results({top: [{uid:'test', name:'لاعب', wins:2, played:4}]})")
    assert '50%' in page.locator('.lb-row.me').inner_text()
    page.evaluate("results({error:true})")
    assert page.locator('#lbRetry').is_visible()
    context.set_offline(True)
    for path in ['', 'install.html', 'leaderboard.html', 'trivia.html', 'midnight-synapse-trivia/index.html', 'huroof.html', 'moon.html', 'marsad.html', 'phase20.html', 'phase10.html', 'eqlib7.html', 'village.html']:
        page.goto(base + path, timeout=8000)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), path
        if not path:
            assert page.locator('#connection').is_visible()
            page.fill('#gameSearch', 'xyzxyz')
            page.locator('#emptyState').wait_for(state='visible', timeout=3000)
            assert not page.locator('.game-card:visible').count()
        elif path == 'install.html':
            assert page.locator('li').count() == 8  # 4 iPhone + 4 Android steps
        elif path == 'leaderboard.html':
            assert page.locator('#lbRetry').is_visible()
        elif path == 'trivia.html':
            page.tap('#create')
            assert 'إنترنت' in page.inner_text('#notice')
            assert page.locator('#table a').is_visible()
        elif path == 'midnight-synapse-trivia/index.html':
            page.tap('#msGoSetupBtn')
            page.tap('#msLaunchWheelBtn')
            assert page.locator('[data-cat-slug]').count() == 18
            page.tap('#msStartStageBtn')
            page.locator('.ms-opt').first.tap()
            page.locator('#msNextBtn').wait_for()
        elif path == 'moon.html':
            page.tap('[data-action="practice"]')
            page.tap('[data-action="start"]')
            assert page.locator('.tile').count() == 4
        elif path == 'phase20.html':
            page.locator('#view summary').first.click()
            assert page.locator('.phr').count() == 20
        elif path == 'marsad.html':
            page.tap('#btnPreview')
            assert page.locator('#previewBoard .card').count() == 25
        elif path == 'huroof.html':
            page.tap('.start-cta')
            assert page.locator('#sGame').is_visible()
        else:
            assert page.locator('.offline-page').is_visible()
        print(path or 'lobby', 'OK')
    page.add_init_script("Object.defineProperty(navigator,'standalone',{value:true})")
    page.goto(base)
    assert page.locator('[data-install]').is_hidden()
    assert not errors, errors
    browser.close()
    server.shutdown()
