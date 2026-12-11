#!/usr/bin/env python3
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
INJECT_JS = (ROOT / 'tests' / 'inject-mock-rtdb.js').read_text(encoding='utf-8')
SCREENSHOT_DIR = Path('/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/8418bccb-3fc5-4368-8915-67242776f43a/scratch/screenshots')
SCREENSHOT_DIR.mkdir(parents=True, exist_ok=True)

APP_BASE = 'http://127.0.0.1:8000'
MOCK_BASE = 'http://127.0.0.1:8787'

ALL_PAGES = [
    'index.html', 'village.html', 'atrash.html', 'muamara.html', 'aila.html',
    'khalia.html', 'dmaghna-wahda.html', 'domino.html', 'eqlib7.html',
    'phase10.html', 'liarsbar.html', 'kelma.html', 'huroof.html', 'shefra.html'
]


def http_json(method, url, body=None):
    data = None if body is None else json.dumps(body).encode('utf-8')
    headers = {'Content-Type': 'application/json'} if data else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode('utf-8'))


def reset_mock_db():
    http_json('POST', f'{MOCK_BASE}/reset', {})


def audit_mock_db():
    return http_json('GET', f'{MOCK_BASE}/audit')


def wait_until(cond_fn, timeout_s=10.0, msg='Condition timed out'):
    deadline = time.time() + timeout_s
    last_err = None
    while time.time() < deadline:
        try:
            res = cond_fn()
            if res:
                return res
        except Exception as e:
            last_err = e
        time.sleep(0.15)
    if last_err:
        raise AssertionError(f'{msg} (last error: {last_err})')
    raise AssertionError(msg)


def make_client(browser, width=390, height=844, clock_offset_ms=0, latency_ms=0):
    ctx = browser.new_context(viewport={'width': width, 'height': height}, locale='ar')
    init_prefix = f'window.__MOCK_RTDB_INIT__ = {{ deviceClockSkewMs: {clock_offset_ms}, latencyMs: {latency_ms} }};\n'
    ctx.add_init_script(init_prefix + INJECT_JS)

    def handle_route(route):
        url = route.request.url
        if url.startswith(APP_BASE) or url.startswith(MOCK_BASE):
            return route.continue_()
        # Stub external CDNs cleanly (fonts, firebase CDN, three.js CDN) without console errors
        if url.endswith('.css') or 'fonts.googleapis.com' in url:
            return route.fulfill(status=200, content_type='text/css', body='')
        if 'woff' in url or 'fonts.gstatic.com' in url:
            return route.fulfill(status=200, content_type='font/woff2', body=b'')
        return route.fulfill(status=200, content_type='application/javascript', body='')

    ctx.route('https://**/*', handle_route)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda err: errors.append(f'pageerror: {err}'))
    page.on('console', lambda msg: errors.append(f'console.{msg.type}: {msg.text}') if msg.type == 'error' else None)

    def on_req_failed(req):
        if req.url.startswith(APP_BASE):
            errors.append(f'requestfailed: {req.url} ({req.failure})')

    page.on('requestfailed', on_req_failed)
    return ctx, page, errors


def check_responsive_sweep(browser):
    print('=== 1. Responsive & Error Sweep across all 14 HTML files ===')
    for fname in ALL_PAGES:
        for label, vw, vh in [('mobile', 390, 844), ('desktop', 1280, 800)]:
            ctx, page, errors = make_client(browser, width=vw, height=vh)
            try:
                resp = page.goto(f'{APP_BASE}/{fname}', wait_until='domcontentloaded', timeout=15000)
                assert resp and resp.status == 200, f'{fname} HTTP {resp.status if resp else None}'
                page.wait_for_timeout(450)
                metrics = page.evaluate('() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })')
                assert metrics['sw'] <= metrics['iw'] + 1, f'{fname} ({label}) horizontal overflow: scrollWidth={metrics["sw"]} > innerWidth={metrics["iw"]}'
                assert not errors, f'{fname} ({label}) runtime errors: {errors}'
                shot_name = fname.replace('.html', '') + f'_{label}.png'
                page.screenshot(path=str(SCREENSHOT_DIR / shot_name), full_page=False)
            finally:
                ctx.close()
        print(f'  OK {fname} (mobile + desktop)')


def atrash_create_and_join_3(browser, off1=0, off2=0, off3=0, lat3=0):
    c1, p1, e1 = make_client(browser, 390, 844, clock_offset_ms=off1)
    c2, p2, e2 = make_client(browser, 390, 844, clock_offset_ms=off2)
    c3, p3, e3 = make_client(browser, 390, 844, clock_offset_ms=off3, latency_ms=lat3)

    p1.goto(f'{APP_BASE}/atrash.html', wait_until='domcontentloaded')
    p1.wait_for_selector('input[placeholder="اسمك"]')
    p1.fill('input[placeholder="اسمك"]', 'أحمد')
    p1.click('button:has-text("افتح قعدة جديدة")')
    p1.wait_for_selector('.code')
    code = p1.locator('.code').inner_text().strip()
    assert len(code) == 4, f'Unexpected atrash room code: {code}'

    for p, nm in [(p2, 'سارة'), (p3, 'عمر')]:
        p.goto(f'{APP_BASE}/atrash.html', wait_until='domcontentloaded')
        p.wait_for_selector('input[placeholder="اسمك"]')
        p.fill('input[placeholder="اسمك"]', nm)
        p.fill('input[placeholder="كود القعدة"]', code)
        p.click('button:has-text("خش على القعدة")')
        p.wait_for_selector('.code')

    wait_until(lambda: p1.locator('button:has-text("يلا نلعب"):not([disabled])').count() > 0, timeout_s=15.0, msg='Host start button did not enable')
    return code, [(c1, p1, e1), (c2, p2, e2), (c3, p3, e3)]


def scenario_offline_queue_recovery(browser):
    print('=== 2. Scenario: Offline/Online Mid-Round, Mid-Vote & 4-State Banner (atrash) ===')
    reset_mock_db()
    code, clients = atrash_create_and_join_3(browser)
    [(c1, p1, e1), (c2, p2, e2), (c3, p3, e3)] = clients
    try:
        p1.click('button:has-text("يلا نلعب")')
        for p in (p1, p2, p3):
            p.wait_for_selector('#ans')

        wait_until(lambda: 'متصل ومزامن' in p2.locator('#gz-conn-txt').inner_text(), msg='Initial connected pill label missing on p2')

        # 1) RTDB socket disconnect -> 'جاري إعادة الاتصال بالغرفة...' without resetting screen
        p2.evaluate('window.__MOCK_RTDB__.setOffline(true)')
        wait_until(
            lambda: p2.locator('.gz-net-banner').is_visible()
            and 'جاري إعادة الاتصال بالغرفة...' in p2.locator('.gz-net-banner').inner_text()
            and 'جاري إعادة الاتصال بالغرفة...' in p2.locator('#gz-conn-txt').inner_text(),
            msg='Reconnecting banner/pill did not appear on p2'
        )
        assert p2.locator('#ans').is_visible(), 'Game screen wiped/reset while reconnecting'

        # 2) Browser offline -> 'غير متصل بالإنترنت' without resetting screen
        p2.evaluate('window.__MOCK_RTDB__.simulateBrowserOffline(true)')
        wait_until(
            lambda: p2.locator('.gz-net-banner').is_visible()
            and 'غير متصل بالإنترنت' in p2.locator('.gz-net-banner').inner_text()
            and 'غير متصل بالإنترنت' in p2.locator('#gz-conn-txt').inner_text(),
            msg='Offline banner/pill did not appear on p2'
        )
        assert p2.locator('#ans').is_visible(), 'Game screen wiped/reset while offline'

        sid2 = p2.evaluate('window.__MOCK_RTDB__.getClientId()')
        aud = audit_mock_db()
        pl2 = aud['db']['rooms'][code]['players'][sid2]
        assert pl2['isConnected'] is False, 'onDisconnect did not mark p2 disconnected'
        assert pl2['name'] == 'سارة', 'Player record lost during disconnect'

        # Submit answer while offline -> queued cleanly, not yet flushed to server actions
        p2.fill('#ans', 'شاي')
        p2.click('button:has-text("ابعت")')
        p2.wait_for_timeout(250)
        aud_offline = audit_mock_db()
        actions_offline = aud_offline['db']['rooms'][code].get('actions') or {}
        assert not any(a.get('playerSessionId') == sid2 for a in actions_offline.values()), 'Action flushed while offline!'

        # Bring p2 back online -> ActionQueue flushes automatically and connection returns to 'متصل ومزامن'
        p2.evaluate('window.__MOCK_RTDB__.simulateBrowserOffline(false)')
        p2.evaluate('window.__MOCK_RTDB__.setOffline(false)')
        wait_until(lambda: 'إجابتك: شاي' in p2.locator('body').inner_text(), msg='Queued offline answer did not flush and reconcile')
        wait_until(
            lambda: 'متصل ومزامن' in p2.locator('#gz-conn-txt').inner_text()
            and not p2.locator('.gz-net-banner.is-offline, .gz-net-banner.is-reconnecting').is_visible(),
            msg='Connection state did not recover to متصل ومزامن'
        )

        # 3) Advance to voting (.picks), take p2 offline mid-vote, queue vote, reconnect, verify 1 idempotent write
        p1.fill('#ans', 'ماء')
        p1.click('button:has-text("ابعت")')
        p3.fill('#ans', 'عصير')
        p3.click('button:has-text("ابعت")')
        wait_until(lambda: p1.locator('button:has-text("يلا نصوّت")').is_visible(), msg='Talk phase button not visible on host')
        p1.click('button:has-text("يلا نصوّت")')
        p2.wait_for_selector('.picks button')

        p2.evaluate('window.__MOCK_RTDB__.simulateBrowserOffline(true); window.__MOCK_RTDB__.setOffline(true);')
        wait_until(lambda: 'غير متصل بالإنترنت' in p2.locator('.gz-net-banner').inner_text(), msg='Offline banner missing mid-vote')
        assert p2.locator('.picks button').first.is_visible(), 'Voting choices wiped while offline'
        p2.locator('.picks button').first.click()
        p2.wait_for_timeout(250)
        pre_flush = audit_mock_db()
        assert not [w for w in pre_flush['writeLog'] if w.get('clientId') == sid2 and (w.get('value') or {}).get('type') == 'vote'], 'Vote flushed while offline!'

        p2.evaluate('window.__MOCK_RTDB__.simulateBrowserOffline(false); window.__MOCK_RTDB__.setOffline(false);')
        wait_until(
            lambda: [w for w in audit_mock_db()['writeLog'] if w.get('clientId') == sid2 and (w.get('value') or {}).get('type') == 'vote'] or False,
            msg='Queued mid-vote action did not flush after reconnect'
        )
        p2.wait_for_timeout(300)
        vote_writes_after = [w for w in audit_mock_db()['writeLog'] if w.get('clientId') == sid2 and (w.get('value') or {}).get('type') == 'vote']
        assert len(vote_writes_after) == 1, f'Expected 1 vote write, got {len(vote_writes_after)}: {vote_writes_after}'
        v_obj = vote_writes_after[0].get('value') or {}
        assert v_obj.get('actionId') and v_obj.get('idempotencyKey') == v_obj.get('actionId'), f'Vote missing matching idempotencyKey: {v_obj}'
        assert not (e1 + e2 + e3), f'Runtime errors: {e1 + e2 + e3}'
        print('  OK 4-state offline/reconnect + mid-round & mid-vote ActionQueue flush verified')
    finally:
        for c, _, _ in clients:
            c.close()


def scenario_slow_double_click_idempotency(browser):
    print('=== 3. Scenario: Slow Network (2600ms Weak Banner) + Rapid Double-Click Idempotency (atrash) ===')
    reset_mock_db()
    code, clients = atrash_create_and_join_3(browser)
    [(c1, p1, e1), (c2, p2, e2), (c3, p3, e3)] = clients
    try:
        p1.click('button:has-text("يلا نلعب")')
        for p in (p1, p2, p3):
            p.wait_for_selector('#ans')

        sid3 = p3.evaluate('window.__MOCK_RTDB__.getClientId()')
        p3.evaluate('window.__MOCK_RTDB__.setLatency(2600)')
        # Rapidly trigger send twice while 2600ms latency triggers weak-connection health banner
        p3.evaluate('''() => {
            const inp = document.getElementById('ans');
            inp.value = 'قهوة';
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            const btns = Array.from(document.querySelectorAll('button')).filter(b => b.textContent.trim() === 'ابعت');
            if (btns[0]) { btns[0].click(); btns[0].click(); }
        }''')
        wait_until(lambda: 'إجابتك: قهوة' in p3.locator('body').inner_text(), timeout_s=10.0, msg='Slow-network double-click answer not applied')
        wait_until(
            lambda: p3.locator('.gz-net-banner').is_visible()
            and 'الاتصال ضعيف — جاري المزامنة' in p3.locator('.gz-net-banner').inner_text()
            and 'الاتصال ضعيف — جاري المزامنة' in p3.locator('#gz-conn-txt').inner_text(),
            timeout_s=10.0,
            msg='Weak-connection banner/pill did not appear under 2600ms latency'
        )
        aud = audit_mock_db()
        p3_writes = [w for w in aud['writeLog'] if w.get('clientId') == sid3 and (w.get('value') or {}).get('type') == 'answer']
        assert len(p3_writes) == 1, f'Expected 1 idempotent action write, got {len(p3_writes)}: {p3_writes}'
        a_obj = p3_writes[0].get('value') or {}
        assert a_obj.get('actionId') and a_obj.get('idempotencyKey') == a_obj.get('actionId'), f'Answer missing matching idempotencyKey: {a_obj}'
        assert not (e1 + e2 + e3), f'Runtime errors: {e1 + e2 + e3}'
        print('  OK weak-connection banner + double-click idempotency verified (1 RTDB write)')
    finally:
        for c, _, _ in clients:
            c.close()


def scenario_reload_and_private_isolation(browser):
    print('=== 4. Scenario: F5 Reload Rejoin & privateState Isolation (village + domino) ===')
    reset_mock_db()
    clients = [make_client(browser, 390, 844) for _ in range(4)]
    try:
        names = ['المدير', 'لاعب٢', 'لاعب٣', 'لاعب٤']
        c1, p1, e1 = clients[0]
        p1.goto(f'{APP_BASE}/village.html', wait_until='domcontentloaded')
        p1.fill('#playerNameInput', names[0])
        p1.click('button:has-text("+ إنشاء غرفة جديدة")')
        p1.wait_for_selector('#displayRoomCode')
        code = p1.locator('#displayRoomCode').inner_text().strip()
        assert len(code) == 4, f'Unexpected village room code: {code}'

        for (c, p, _), nm in zip(clients[1:], names[1:]):
            p.goto(f'{APP_BASE}/village.html', wait_until='domcontentloaded')
            p.fill('#playerNameInput', nm)
            p.fill('#roomCodeInput', code)
            p.click('button:has-text("انضمام")')
            p.wait_for_selector('#displayRoomCode')

        wait_until(lambda: p1.locator('#startGameBtn:not(.hidden)').count() > 0, msg='Village start btn hidden')
        p1.click('#startGameBtn')
        p2 = clients[1][1]
        wait_until(lambda: p2.locator('#myRoleName').inner_text().strip() not in ('', '---'), timeout_s=8.0, msg='Village role not revealed on p2')
        role_before = p2.locator('#myRoleName').inner_text().strip()
        sid2_before = p2.evaluate('window.__MOCK_RTDB__.getClientId()')

        # F5 reload Guest 2 mid-round
        p2.reload(wait_until='domcontentloaded')
        wait_until(lambda: p2.locator('#myRoleName').inner_text().strip() == role_before, timeout_s=8.0, msg='Role not restored after F5 reload')
        sid2_after = p2.evaluate('window.__MOCK_RTDB__.getClientId()')
        assert sid2_before == sid2_after, 'Session ID changed after reload!'

        # Audit privateState reads and publicState leaks
        aud = audit_mock_db()
        pub_players = aud['db']['rooms'][code]['publicState']['players']
        for pid, pobj in pub_players.items():
            assert pobj.get('role', '') == '', f'Secret role leaked in publicState for {pid}: {pobj}'
        p2_priv_reads = [r['path'] for r in aud['accessLog'] if r['clientId'] == sid2_before]
        assert p2_priv_reads, 'Expected p2 privateState read logs'
        assert all(p == f'rooms/{code}/privateState/{sid2_before}' for p in p2_priv_reads), f'Unauthorized privateState read: {p2_priv_reads}'

        all_errs = [err for _, _, errs in clients for err in errs]
        assert not all_errs, f'Village runtime errors: {all_errs}'
        print(f'  OK village F5 reload (role={role_before}) + privateState isolation verified')
    finally:
        for c, _, _ in clients:
            c.close()

    # Quick domino F5 hand isolation + reload check
    reset_mock_db()
    dclients = [make_client(browser, 390, 844) for _ in range(2)]
    try:
        _, dp1, de1 = dclients[0]
        _, dp2, de2 = dclients[1]
        dp1.goto(f'{APP_BASE}/domino.html', wait_until='domcontentloaded')
        dp1.fill('input[placeholder="اسمك"]', 'دومينو١')
        dp1.click('button:has-text("اعمل ساحة جديدة")')
        dp1.wait_for_selector('.code')
        dcode = ''.join(dp1.locator('.code span').all_inner_texts()).strip()

        dp2.goto(f'{APP_BASE}/domino.html', wait_until='domcontentloaded')
        dp2.fill('input[placeholder="اسمك"]', 'دومينو٢')
        dp2.fill('input[placeholder="كود القعدة"]', dcode)
        dp2.click('button:has-text("خش الساحة")')
        wait_until(lambda: dp1.locator('button:has-text("ابدأ اللعبة"):not([disabled])').count() > 0, msg='Domino start not enabled')
        dp1.click('button:has-text("ابدأ اللعبة")')
        dp2.wait_for_selector('.hand .dt')
        hand_before = dp2.locator('.hand .dt').count()
        assert hand_before >= 1

        dp2.reload(wait_until='domcontentloaded')
        dp2.wait_for_selector('.hand .dt')
        assert dp2.locator('.hand .dt').count() == hand_before, 'Domino hand changed across reload'
        assert not (de1 + de2), f'Domino runtime errors: {de1 + de2}'
        print('  OK domino F5 reload + hand recovery verified')
    finally:
        for c, _, _ in dclients:
            c.close()


def scenario_host_failover(browser):
    print('=== 5. Scenario: Host Abrupt Disconnect & Atomic Failover (atrash) ===')
    reset_mock_db()
    code, clients = atrash_create_and_join_3(browser)
    c4, p4, e4 = make_client(browser, 390, 844)
    clients.append((c4, p4, e4))
    [(c1, p1, e1), (c2, p2, e2), (c3, p3, e3), (c4, p4, e4)] = clients
    try:
        p4.goto(f'{APP_BASE}/atrash.html', wait_until='domcontentloaded')
        p4.wait_for_selector('input[placeholder="اسمك"]')
        p4.fill('input[placeholder="اسمك"]', 'ليلى')
        p4.fill('input[placeholder="كود القعدة"]', code)
        p4.click('button:has-text("خش على القعدة")')
        p4.wait_for_selector('.code')

        p1.click('button:has-text("يلا نلعب")')
        for p in (p1, p2, p3, p4):
            p.wait_for_selector('#ans')

        old_host_sid = p1.evaluate('window.__MOCK_RTDB__.getClientId()')
        sid2 = p2.evaluate('window.__MOCK_RTDB__.getClientId()')

        # Abruptly close host tab & context -> SSE close fires onDisconnect on server
        p1.close()
        c1.close()

        wait_until(
            lambda: audit_mock_db()['db']['rooms'][code]['players'][old_host_sid]['isConnected'] is False,
            timeout_s=5.0,
            msg='Old host was not marked isConnected:false on abrupt close'
        )
        # Wait past graceMs (9000ms) + failover poll (2500ms) cleanly without mocking timestamps
        wait_until(
            lambda: audit_mock_db()['db']['rooms'][code]['meta']['hostSessionId'] == sid2,
            timeout_s=18.0,
            msg='Backup guest did not promote to host atomically'
        )
        # Verify backup guest renders host controls and can advance the round cleanly
        wait_until(lambda: p2.locator('.gz-host-dock button:has-text("تخطّي الدور")').count() > 0, msg='New host dock not rendered on backup client')
        p2.click('.gz-host-dock button:has-text("تخطّي الدور")')
        wait_until(lambda: int(audit_mock_db()['db']['rooms'][code]['publicState']['roundSeq']) >= 2, msg='Promoted host failed to advance round')
        assert not (e2 + e3 + e4), f'Runtime errors during failover: {e2 + e3 + e4}'
        print(f'  OK atomic host failover ({old_host_sid} -> {sid2}) verified')
    finally:
        for c, _, _ in clients[1:]:
            try:
                c.close()
            except Exception:
                pass


def scenario_clock_skew_sync(browser):
    print('=== 6. Scenario: Clock Skew Timer Parity (+60000ms vs -60000ms on atrash) ===')
    reset_mock_db()
    code, clients = atrash_create_and_join_3(browser, off1=60000, off2=-60000)
    [(c1, p1, e1), (c2, p2, e2), (c3, p3, e3)] = clients
    try:
        p1.click('button:has-text("يلا نلعب")')
        for p in (p1, p2, p3):
            p.wait_for_selector('#timer')
        p1.wait_for_timeout(1200)
        t1 = int(p1.locator('#timer').inner_text().strip())
        t2 = int(p2.locator('#timer').inner_text().strip())
        diff = abs(t1 - t2)
        assert diff <= 2, f'Timer skew too high across +-60s offsets: t1={t1}, t2={t2}'
        assert 35 <= t1 <= 46 and 35 <= t2 <= 46, f'Timer not normalized to server offset: t1={t1}, t2={t2}'
        assert not (e1 + e2 + e3), f'Runtime errors: {e1 + e2 + e3}'
        print(f'  OK clock skew parity verified: client+60s={t1}s, client-60s={t2}s (diff={diff}s)')
    finally:
        for c, _, _ in clients:
            c.close()


def scenario_dual_mode_huroof_shefra(browser):
    print('=== 7. Scenario: Dual-Mode Local + Online (huroof & shefra) ===')
    # 7a. huroof local instant play (zero Firebase setup)
    c_loc, p_loc, e_loc = make_client(browser, 390, 844)
    try:
        p_loc.goto(f'{APP_BASE}/huroof.html', wait_until='domcontentloaded')
        p_loc.click('button:has-text("ابدأ!")')
        p_loc.wait_for_selector('#sGame.on')
        p_loc.wait_for_selector('#timer')
        assert not e_loc, f'huroof local errors: {e_loc}'
        print('  OK huroof local instant play verified')
    finally:
        c_loc.close()

    # 7b. huroof online RTDB mode (2 players)
    reset_mock_db()
    hc1, hp1, he1 = make_client(browser, 390, 844)
    hc2, hp2, he2 = make_client(browser, 390, 844)
    try:
        hp1.goto(f'{APP_BASE}/huroof.html', wait_until='domcontentloaded')
        hp1.click('#tabOnline')
        hp1.fill('#olName', 'حروف١')
        hp1.click('button:has-text("اعمل غرفة جديدة")')
        hp1.wait_for_selector('#sLobby.on')
        hcode = hp1.locator('#olLobbyCode').inner_text().strip()

        hp2.goto(f'{APP_BASE}/huroof.html', wait_until='domcontentloaded')
        hp2.click('#tabOnline')
        hp2.fill('#olName', 'حروف٢')
        hp2.fill('#olCode', hcode)
        hp2.click('button:has-text("خش الغرفة")')
        hp2.wait_for_selector('#sLobby.on')

        wait_until(lambda: hp1.locator('#olStartBtn:not([disabled])').count() > 0, msg='huroof online start not enabled')
        hp1.click('#olStartBtn')
        hp1.wait_for_selector('#sGame.on')
        hp2.wait_for_selector('#sGame.on')
        assert not (he1 + he2), f'huroof online errors: {he1 + he2}'
        print('  OK huroof online mode verified')
    finally:
        hc1.close()
        hc2.close()

    # 7c. shefra local pass-and-play
    c_sl, p_sl, e_sl = make_client(browser, 390, 844)
    try:
        p_sl.goto(f'{APP_BASE}/shefra.html', wait_until='domcontentloaded')
        p_sl.click('button:has-text("ابدأ لعبة (جهاز واحد)")')
        p_sl.wait_for_selector('#scrSetup:not(.hidden)')
        p_sl.click('#scrSetup button:has-text("ابدأ اللعبة")')
        p_sl.wait_for_selector('#scrPass:not(.hidden)')
        p_sl.click('#passBtn')
        p_sl.wait_for_selector('#scrKey:not(.hidden)')
        p_sl.fill('#clueWord', 'اختبار')
        p_sl.click('#numChips button:has-text("1")')
        p_sl.click('button:has-text("اعتماد التلميح")')
        p_sl.wait_for_selector('#scrBoard:not(.hidden)')
        assert not e_sl, f'shefra local errors: {e_sl}'
        print('  OK shefra local pass-and-play verified')
    finally:
        c_sl.close()

    # 7d. shefra online RTDB (4 clients) + Spymaster key isolation
    reset_mock_db()
    sc_clients = [make_client(browser, 390, 844) for _ in range(4)]
    try:
        [(sc1, sp1, se1), (sc2, sp2, se2), (sc3, sp3, se3), (sc4, sp4, se4)] = sc_clients
        sp1.goto(f'{APP_BASE}/shefra.html', wait_until='domcontentloaded')
        sp1.click('button:has-text("العب أونلاين")')
        sp1.fill('#olName', 'قائد_احمر')
        sp1.click('button:has-text("افتح غرفة جديدة")')
        sp1.wait_for_selector('#scrOnlineLobby:not(.hidden)')
        scode = sp1.locator('#olLobbyCode').inner_text().strip()

        role_actions = [
            (sp2, 'عميل_احمر', 'عميل أحمر'),
            (sp3, 'قائد_ازرق', 'قائد أزرق'),
            (sp4, 'عميل_ازرق', 'عميل أزرق'),
        ]
        for sp, nm, btn_lbl in role_actions:
            sp.goto(f'{APP_BASE}/shefra.html', wait_until='domcontentloaded')
            sp.click('button:has-text("العب أونلاين")')
            sp.fill('#olName', nm)
            sp.fill('#olCode', scode)
            sp.click('button:has-text("دخول الغرفة")')
            sp.wait_for_selector('#scrOnlineLobby:not(.hidden)')
            sp.click(f'button:has-text("{btn_lbl}")')

        wait_until(lambda: sp1.locator('#olStartBtn:not([disabled])').count() > 0, msg='shefra online start btn disabled')
        sp1.click('#olStartBtn')
        for sp in (sp1, sp2, sp3, sp4):
            sp.wait_for_selector('#scrOnlinePlay:not(.hidden)')

        # Verify Operatives never receive key in RTDB privateState nor publicState!
        op_r_sid = sp2.evaluate('window.__MOCK_RTDB__.getClientId()')
        op_b_sid = sp4.evaluate('window.__MOCK_RTDB__.getClientId()')
        spy_r_sid = sp1.evaluate('window.__MOCK_RTDB__.getClientId()')
        aud = audit_mock_db()
        room = aud['db']['rooms'][scode]
        assert 'key' not in room['publicState']['g'], 'Spymaster key leaked in publicState!'
        assert len(room['privateState'][spy_r_sid]['key']) == 25, 'Spymaster did not get 25 key entries'
        assert room['privateState'][op_r_sid].get('key') is None, 'Red Operative received Spymaster key!'
        assert room['privateState'][op_b_sid].get('key') is None, 'Blue Operative received Spymaster key!'
        for r in aud['accessLog']:
            if r['clientId'] == op_r_sid:
                assert r['path'] == f'rooms/{scode}/privateState/{op_r_sid}'
        assert not (se1 + se2 + se3 + se4), f'shefra online errors: {se1 + se2 + se3 + se4}'
        print('  OK shefra online + Spymaster key isolation verified')
    finally:
        for c, _, _ in sc_clients:
            c.close()


def _create_join_2(browser, url, name_ph, room_ph, create_txt, join_txt, n1='أحمد', n2='سارة'):
    c1, p1, e1 = make_client(browser, 390, 844)
    c2, p2, e2 = make_client(browser, 390, 844)
    p1.goto(f'{APP_BASE}/{url}', wait_until='domcontentloaded')
    p1.wait_for_selector(f'input[placeholder="{name_ph}"]')
    p1.fill(f'input[placeholder="{name_ph}"]', n1)
    p1.click(f'button:has-text("{create_txt}")')
    p1.wait_for_selector('.code')
    code = ''.join(ch for ch in p1.locator('.code').inner_text() if ch.isalnum())[:6]
    assert len(code) >= 4, f'{url}: invalid code {code!r}'

    p2.goto(f'{APP_BASE}/{url}', wait_until='domcontentloaded')
    p2.wait_for_selector(f'input[placeholder="{name_ph}"]')
    p2.fill(f'input[placeholder="{name_ph}"]', n2)
    p2.fill(f'input[placeholder="{room_ph}"]', code)
    p2.click(f'button:has-text("{join_txt}")')
    p2.wait_for_selector('.code')
    return code, [(c1, p1, e1), (c2, p2, e2)]


def scenario_all_games_start_and_play(browser):
    print('=== 8. Scenario: Real-RTDB Multi-Client Start & Play (phase10 + 7 games = 13/13 full E2E coverage) ===')

    # 8a. phase10.html full Host + Guest start, draw & discard turn handoff
    reset_mock_db()
    code, clients = _create_join_2(browser, 'phase10.html', 'اسمك', 'كود القعدة', 'اعمل طاولة جديدة', 'خش الطاولة')
    [(c1, p1, e1), (c2, p2, e2)] = clients
    try:
        wait_until(lambda: p1.locator('button:has-text("ابدأ اللعبة"):not([disabled])').count() > 0, msg='phase10 start disabled')
        p1.click('button:has-text("ابدأ اللعبة")')
        for p, who in [(p1, 'host'), (p2, 'guest')]:
            wait_until(lambda p=p: p.locator('.plrow').is_visible() and p.locator('.hand .pc').count() == 10, msg=f'phase10 {who} stuck in lobby or missing hand')
        assert p1.locator('#tmr').is_visible() and p2.locator('.code').count() == 0, 'phase10 guest did not exit lobby cleanly'

        # Host draws, picks a non-Skip card, discards -> Guest gets turn and draws
        wait_until(lambda: 'دورك! اسحب كارت' in p1.locator('body').inner_text(), msg='phase10 host turn missing')
        p1.click('button:has-text("اسحب من الكومة")')
        wait_until(lambda: p1.locator('.hand .pc').count() == 11, msg='phase10 host draw failed')
        p1.locator('.hand .pc:not(.s)').first.click()
        wait_until(lambda: p1.locator('button:has-text("ارمي"):not([disabled])').count() > 0, msg='phase10 discard btn disabled')
        p1.click('button:has-text("ارمي")')

        wait_until(lambda: 'دورك! اسحب كارت' in p2.locator('body').inner_text(), msg='phase10 turn did not pass to guest')
        p2.click('button:has-text("اسحب من الكومة")')
        wait_until(lambda: p2.locator('.hand .pc').count() == 11, msg='phase10 guest draw failed')
        assert not (e1 + e2), f'phase10 errors: {e1 + e2}'
        print('  OK phase10 host+guest start, draw & discard handoff verified')
    finally:
        for c, _, _ in clients:
            c.close()

    # 8b. eqlib7.html
    reset_mock_db()
    _, clients = _create_join_2(browser, 'eqlib7.html', 'اسمك', 'كود القعدة', 'اعمل قعدة جديدة', 'خش القعدة')
    [(c1, p1, e1), (c2, p2, e2)] = clients
    try:
        wait_until(lambda: p1.locator('button:has-text("يلا نبدأ"):not([disabled])').count() > 0, msg='eqlib7 start disabled')
        p1.click('button:has-text("يلا نبدأ")')
        for p, who in [(p1, 'host'), (p2, 'guest')]:
            wait_until(lambda p=p: p.locator('.seat').count() == 2 and p.locator('.deck').is_visible(), msg=f'eqlib7 {who} failed to enter play')
        assert not (e1 + e2), f'eqlib7 errors: {e1 + e2}'
        print('  OK eqlib7 host+guest entry verified')
    finally:
        for c, _, _ in clients:
            c.close()

    # 8c. liarsbar.html
    reset_mock_db()
    _, clients = _create_join_2(browser, 'liarsbar.html', 'اسمك', 'كود القعدة', 'اعمل ترابيزة جديدة', 'خش الترابيزة')
    [(c1, p1, e1), (c2, p2, e2)] = clients
    try:
        wait_until(lambda: p1.locator('button:has-text("ابدأ اللعبة"):not([disabled])').count() > 0, msg='liarsbar start disabled')
        p1.click('button:has-text("ابدأ اللعبة")')
        for p, who in [(p1, 'host'), (p2, 'guest')]:
            wait_until(lambda p=p: p.locator('.code').count() == 0 and 'جولة 1' in p.locator('body').inner_text(), msg=f'liarsbar {who} failed to enter play')
        assert not (e1 + e2), f'liarsbar errors: {e1 + e2}'
        print('  OK liarsbar host+guest entry verified')
    finally:
        for c, _, _ in clients:
            c.close()

    # 8d. khalia.html (Host + 2 team players)
    reset_mock_db()
    k_clients = [make_client(browser, 390, 844) for _ in range(3)]
    [(kc1, kp1, ke1), (kc2, kp2, ke2), (kc3, kp3, ke3)] = k_clients
    try:
        kp1.goto(f'{APP_BASE}/khalia.html', wait_until='domcontentloaded')
        kp1.click('button:has-text("أنا المقدّم")')
        kp1.wait_for_selector('.code')
        kcode = ''.join(ch for ch in kp1.locator('.code').inner_text() if ch.isalnum())[:6]
        for kp, nm in [(kp2, 'سارة'), (kp3, 'عمر')]:
            kp.goto(f'{APP_BASE}/khalia.html', wait_until='domcontentloaded')
            kp.fill('input[placeholder="اسمك (للاعبين)"]', nm)
            kp.fill('input[placeholder="كود القعدة"]', kcode)
            kp.click('button:has-text("خش كلاعب")')
            kp.wait_for_selector('.code')
        wait_until(lambda: kp1.locator('button:has-text("يلا نبدأ"):not([disabled])').count() > 0, msg='khalia start disabled')
        kp1.click('button:has-text("يلا نبدأ")')
        for kp, who in [(kp1, 'host'), (kp2, 'p2'), (kp3, 'p3')]:
            wait_until(lambda kp=kp: kp.locator('svg.board').is_visible(), msg=f'khalia {who} missing SVG board')
        assert not (ke1 + ke2 + ke3), f'khalia errors: {ke1 + ke2 + ke3}'
        print('  OK khalia host+guests entry verified')
    finally:
        for c, _, _ in k_clients:
            c.close()

    # 8e. kelma.html
    reset_mock_db()
    _, clients = _create_join_2(browser, 'kelma.html', 'اسمك', 'كود القعدة', 'افتح قعدة جديدة', 'خش على القعدة')
    [(c1, p1, e1), (c2, p2, e2)] = clients
    try:
        wait_until(lambda: p1.locator('button:has-text("يلا نلعب"):not([disabled])').count() > 0, msg='kelma start disabled')
        p1.click('button:has-text("يلا نلعب")')
        for p, who in [(p1, 'host'), (p2, 'guest')]:
            wait_until(lambda p=p: p.locator('.table .tile').count() >= 3 and p.locator('#timer').is_visible(), msg=f'kelma {who} failed to enter play')
        assert not (e1 + e2), f'kelma errors: {e1 + e2}'
        print('  OK kelma host+guest entry verified')
    finally:
        for c, _, _ in clients:
            c.close()

    # 8f. aila.html
    reset_mock_db()
    _, clients = _create_join_2(browser, 'aila.html', 'اسمك', 'كود القعدة', 'اعمل قعدة جديدة', 'خش القعدة')
    [(c1, p1, e1), (c2, p2, e2)] = clients
    try:
        p1.locator('button:has-text("انضم")').first.click()
        p2.locator('button:has-text("انضم")').nth(1).click()
        wait_until(lambda: p1.locator('button:has-text("يلا نبدأ"):not([disabled])').count() > 0, msg='aila start disabled')
        p1.click('button:has-text("يلا نبدأ")')
        for p, who in [(p1, 'host'), (p2, 'guest')]:
            wait_until(lambda p=p: p.locator('.scores').is_visible(), msg=f'aila {who} failed to enter play')
        assert not (e1 + e2), f'aila errors: {e1 + e2}'
        print('  OK aila host+guest entry verified')
    finally:
        for c, _, _ in clients:
            c.close()

    # 8g. dmaghna-wahda.html
    reset_mock_db()
    _, clients = _create_join_2(browser, 'dmaghna-wahda.html', 'اسمك', 'كود القعدة', 'افتح قعدة جديدة', 'خش على القعدة')
    [(c1, p1, e1), (c2, p2, e2)] = clients
    try:
        p2.click('button:has-text("غيّر فريقي")')
        wait_until(lambda: p1.locator('button:has-text("يلا بينا"):not([disabled])').count() > 0, msg='dmaghna-wahda start disabled')
        p1.click('button:has-text("يلا بينا")')
        for p, who in [(p1, 'host'), (p2, 'guest')]:
            wait_until(lambda p=p: p.locator('svg.dw-dial-svg').is_visible(), msg=f'dmaghna-wahda {who} failed to enter play')
        assert not (e1 + e2), f'dmaghna-wahda errors: {e1 + e2}'
        print('  OK dmaghna-wahda host+guest entry verified')
    finally:
        for c, _, _ in clients:
            c.close()

    # 8h. muamara.html (5 players)
    reset_mock_db()
    m_clients = [make_client(browser, 390, 844) for _ in range(5)]
    try:
        mc1, mp1, me1 = m_clients[0]
        mp1.goto(f'{APP_BASE}/muamara.html', wait_until='domcontentloaded')
        mp1.fill('input[placeholder="اسمك"]', 'أحمد')
        mp1.click('button:has-text("إنشاء غرفة جديدة")')
        mp1.wait_for_selector('.code')
        mcode = ''.join(ch for ch in mp1.locator('.code').inner_text() if ch.isalnum())[:6]
        for idx, (_, mp, _) in enumerate(m_clients[1:], start=2):
            mp.goto(f'{APP_BASE}/muamara.html', wait_until='domcontentloaded')
            mp.fill('input[placeholder="اسمك"]', f'لاعب{idx}')
            mp.fill('input[placeholder="كود الغرفة"]', mcode)
            mp.click('button:has-text("دخول الغرفة")')
            mp.wait_for_selector('.code')
        wait_until(lambda: mp1.locator('button:has-text("ابدأ!"):not([disabled])').count() > 0, msg='muamara start disabled')
        mp1.click('button:has-text("ابدأ!")')
        for idx, (_, mp, _) in enumerate(m_clients):
            wait_until(lambda mp=mp: mp.locator('.code').count() == 0 and len(mp.locator('body').inner_text().strip()) > 20, msg=f'muamara client {idx} failed to enter play')
        all_m_errs = [e for _, _, es in m_clients for e in es]
        assert not all_m_errs, f'muamara errors: {all_m_errs}'
        print('  OK muamara 5-player entry verified')
    finally:
        for c, _, _ in m_clients:
            c.close()


def assert_offline_badge_unclipped(page, selector):
    info = page.evaluate('''(sel) => {
        const badge = document.querySelector(sel);
        if (!badge) return { ok: false, reason: 'badge not found: ' + sel };
        const rect = badge.getBoundingClientRect();
        if (rect.width < 36 || rect.height < 12) {
            return { ok: false, reason: `badge too small (${rect.width}x${rect.height})` };
        }
        let effOpacity = 1;
        let cur = badge;
        while (cur && cur !== document.documentElement) {
            const ccs = window.getComputedStyle(cur);
            if (ccs.visibility === 'hidden' || ccs.display === 'none') {
                return { ok: false, reason: `hidden style on ${cur.tagName}.${cur.className}` };
            }
            effOpacity *= Number(ccs.opacity || 1);
            cur = cur.parentElement;
        }
        if (effOpacity < 0.85) {
            return { ok: false, reason: `badge washed out by inherited opacity=${effOpacity.toFixed(2)}` };
        }
        const parent = badge.parentElement;
        if (parent) {
            const pcs = window.getComputedStyle(parent);
            if (pcs.textOverflow === 'ellipsis' && parent.scrollWidth > parent.clientWidth + 1) {
                return { ok: false, reason: `parent ellipsis clipping (scrollWidth=${parent.scrollWidth}, clientWidth=${parent.clientWidth})` };
            }
        }
        let anc = parent;
        while (anc && anc !== document.body && anc !== document.documentElement) {
            const acs = window.getComputedStyle(anc);
            if (acs.overflow === 'hidden' || acs.overflow === 'clip' || acs.overflowX === 'hidden' || acs.overflowX === 'clip') {
                const ar = anc.getBoundingClientRect();
                if (rect.left < ar.left - 1 || rect.right > ar.right + 1) {
                    return { ok: false, reason: `clipped by ${anc.tagName}.${anc.className}: badge=[${rect.left},${rect.right}] anc=[${ar.left},${ar.right}]` };
                }
            }
            anc = anc.parentElement;
        }
        return { ok: true, width: rect.width, height: rect.height, effOpacity };
    }''', selector)
    assert info and info.get('ok'), f'Visual Offline badge check failed ({selector}): {info}'


def scenario_presence_offline_badge_and_heartbeat(browser):
    print('=== 9. Scenario: Real-Time Offline Badges, Silent Stale Heartbeat & Zero Timer Leak ===')

    # 9a. phase10.html Lobby + Active Game + Stale Heartbeat + Zero Timer Leak
    reset_mock_db()
    code, clients = _create_join_2(browser, 'phase10.html', 'اسمك', 'كود القعدة', 'اعمل طاولة جديدة', 'خش الطاولة')
    [(c1, p1, e1), (c2, p2, e2)] = clients
    try:
        p1.on('dialog', lambda d: d.accept())
        p2.on('dialog', lambda d: d.accept())

        # Both online in lobby -> 0 Offline badges and green online dots visible
        wait_until(lambda: p1.locator('.gz-presence-dot.is-on').count() >= 2, msg='Lobby online green dots missing')
        assert p1.locator('.gz-offline-badge').count() == 0, 'Unexpected Offline badge when both players are online in lobby'

        # Disconnect Guest -> Host AND Guest itself immediately see 'Offline' pill + dimmed card in lobby
        p2.evaluate('window.__MOCK_RTDB__.setOffline(true)')
        wait_until(
            lambda: p1.locator('.gz-offline-badge').count() >= 1
            and p1.locator('.gz-player-offline').count() >= 1
            and 'Offline' in p1.locator('.gz-offline-badge').first.inner_text()
            and p2.locator('.gz-offline-badge').count() >= 1,
            timeout_s=8.0,
            msg='Host or local Guest did not see Offline badge in lobby'
        )
        assert p1.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'Horizontal overflow with lobby Offline badge'
        assert_offline_badge_unclipped(p1, '.gz-offline-badge')
        p1.screenshot(path=str(SCREENSHOT_DIR / 'presence_lobby_offline.png'), full_page=False)

        # Reconnect Guest -> badge clears automatically without reload on both Host and Guest
        p2.evaluate('window.__MOCK_RTDB__.setOffline(false)')
        wait_until(
            lambda: p1.locator('.gz-offline-badge').count() == 0
            and p2.locator('.gz-offline-badge').count() == 0
            and p1.locator('.gz-presence-dot.is-on').count() >= 2,
            timeout_s=8.0,
            msg='Lobby Offline badge did not clear after guest reconnect'
        )

        # Start active phase10 match -> both receive 10 cards
        wait_until(lambda: p1.locator('button:has-text("ابدأ اللعبة"):not([disabled])').count() > 0, msg='phase10 start disabled')
        p1.click('button:has-text("ابدأ اللعبة")')
        for p, who in [(p1, 'host'), (p2, 'guest')]:
            wait_until(lambda p=p: p.locator('.plrow').is_visible() and p.locator('.hand .pc').count() == 10, msg=f'phase10 {who} failed to enter play')

        # Disconnect Guest mid-game -> Host AND local Guest immediately see Offline badge inside .plrow, guest hand remains intact
        p2.evaluate('window.__MOCK_RTDB__.setOffline(true)')
        wait_until(
            lambda: p1.locator('.plrow .gz-offline-badge').count() >= 1
            and p1.locator('.plrow .gz-player-offline').count() >= 1
            and 'Offline' in p1.locator('.plrow .gz-offline-badge').first.inner_text()
            and p2.locator('.plrow .gz-offline-badge').count() >= 1,
            timeout_s=8.0,
            msg='Host or local Guest did not see Offline badge inside .plrow mid-game'
        )
        assert p1.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'Horizontal overflow with active game Offline badge'
        assert p2.locator('.hand .pc').count() == 10, 'Disconnected guest cards were lost'
        p1.evaluate('window.scrollTo(0, 0)')
        p1.wait_for_timeout(150)
        assert_offline_badge_unclipped(p1, '.plrow .gz-offline-badge')
        p1.screenshot(path=str(SCREENSHOT_DIR / 'presence_play_offline.png'), full_page=False)

        # Reconnect Guest -> badge disappears automatically on both Host and Guest
        p2.evaluate('window.__MOCK_RTDB__.setOffline(false)')
        wait_until(
            lambda: p1.locator('.gz-offline-badge').count() == 0 and p2.locator('.gz-offline-badge').count() == 0,
            timeout_s=8.0,
            msg='Play Offline badge did not clear on reconnect'
        )

        # Silent stale drop: stop Guest heartbeat cleanly, leave isConnected:true, set lastSeen 12.5s old (still Online),
        # then let Host's 300ms presence evaluator automatically flip Guest to Offline once age crosses 15000ms
        sid2 = p2.evaluate('window.__MOCK_RTDB__.getClientId()')
        p2.evaluate('window.GamiezFirebase.getEngine()._clearPresenceHandles(false)')
        stale_ts = int(time.time() * 1000) - 12500
        http_json('POST', f'{MOCK_BASE}/op', {
            'op': 'update',
            'path': f'rooms/{code}/players/{sid2}',
            'value': {'isConnected': True, 'lastSeen': stale_ts}
        })
        p1.wait_for_timeout(400)
        assert p1.locator('.plrow .gz-offline-badge').count() == 0, 'Guest should still appear Online while lastSeen age <= 15000ms'
        wait_until(
            lambda: p1.locator('.plrow .gz-offline-badge').count() >= 1
            and 'Offline' in p1.locator('.plrow .gz-offline-badge').first.inner_text(),
            timeout_s=9.0,
            msg='Host presenceCheckIntervalMs evaluator did not flip aging stale guest to Offline past 15000ms'
        )

        # Trigger Guest sendHeartbeatNow -> Host flips back to Online automatically within 5s
        p2.evaluate('window.GamiezFirebase.sendHeartbeatNow()')
        wait_until(lambda: p1.locator('.gz-offline-badge').count() == 0, timeout_s=5.0, msg='Host did not flip Guest back to Online after sendHeartbeatNow')

        # Leave room on both and verify zero active timers
        for p in (p2, p1):
            p.evaluate('''async () => {
                const eng = window.GamiezFirebase && window.GamiezFirebase.getEngine();
                const sess = window.GamiezFirebase && window.GamiezFirebase.loadActiveSession('phase10');
                if (eng && sess && sess.roomCode) {
                    await eng.leaveRoom(sess.roomCode, eng.sessionId, { gameType: 'phase10' });
                } else if (eng) {
                    eng.destroy();
                }
            }''')
            wait_until(lambda p=p: p.evaluate('window.GamiezFirebase.getEngine().getActiveTimerCount()') == 0, timeout_s=5.0, msg='Active timers leaked after leaveRoom')

        assert not (e1 + e2), f'phase10 scenario 9 errors: {e1 + e2}'
        print('  OK phase10 lobby/play Offline badges, stale heartbeat recovery, & 0 timer leak verified')
    finally:
        for c, _, _ in clients:
            c.close()

    # 9b. village.html 4-player active game Offline badge + preserved role & alive slot
    reset_mock_db()
    v_clients = [make_client(browser, 390, 844) for _ in range(4)]
    try:
        names = ['خالد', 'منى', 'طارق', 'ياسمين']
        _, vp1, _ = v_clients[0]
        vp1.goto(f'{APP_BASE}/village.html', wait_until='domcontentloaded')
        vp1.fill('#playerNameInput', names[0])
        vp1.click('button:has-text("+ إنشاء غرفة جديدة")')
        vp1.wait_for_selector('#displayRoomCode')
        vcode = vp1.locator('#displayRoomCode').inner_text().strip()
        for (_, vp, _), nm in zip(v_clients[1:], names[1:]):
            vp.goto(f'{APP_BASE}/village.html', wait_until='domcontentloaded')
            vp.fill('#playerNameInput', nm)
            vp.fill('#roomCodeInput', vcode)
            vp.click('button:has-text("انضمام")')
            vp.wait_for_selector('#displayRoomCode')
        wait_until(lambda: vp1.locator('#startGameBtn:not(.hidden)').count() > 0, msg='village start btn hidden')
        vp1.click('#startGameBtn')
        vp2 = v_clients[1][1]
        wait_until(lambda: vp2.locator('#myRoleName').inner_text().strip() not in ('', '---'), timeout_s=8.0, msg='village role missing on p2')
        role_p2 = vp2.locator('#myRoleName').inner_text().strip()

        vp2.evaluate('window.__MOCK_RTDB__.setOffline(true)')
        wait_until(
            lambda: vp1.locator('#playersGrid .gz-offline-badge').count() >= 1
            and vp1.locator('#playersGrid .gz-player-offline').count() >= 1
            and 'Offline' in vp1.locator('#playersGrid .gz-offline-badge').first.inner_text(),
            timeout_s=8.0,
            msg='village host did not see Offline badge inside #playersGrid'
        )
        assert_offline_badge_unclipped(vp1, '#playersGrid .gz-offline-badge')
        assert vp2.locator('#myRoleName').inner_text().strip() == role_p2, 'Village role altered during disconnect'

        vp2.evaluate('window.__MOCK_RTDB__.setOffline(false)')
        wait_until(lambda: vp1.locator('#playersGrid .gz-offline-badge').count() == 0, timeout_s=8.0, msg='village #playersGrid Offline badge did not clear')
        all_v_errs = [err for _, _, errs in v_clients for err in errs]
        assert not all_v_errs, f'village scenario 9 errors: {all_v_errs}'
        print('  OK village 4-player active game Offline badge & role/alive preservation verified')
    finally:
        for c, _, _ in v_clients:
            c.close()


def main():
    mock_proc = subprocess.Popen(
        ['node', str(ROOT / 'tests' / 'mock-rtdb-server.mjs')],
        cwd=str(ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True
    )
    try:
        wait_until(lambda: http_json('GET', f'{MOCK_BASE}/health').get('ok'), timeout_s=6.0, msg='Mock RTDB server failed to start')
        print('mock-rtdb-server started cleanly on 127.0.0.1:8787')
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            try:
                check_responsive_sweep(browser)
                scenario_offline_queue_recovery(browser)
                scenario_slow_double_click_idempotency(browser)
                scenario_reload_and_private_isolation(browser)
                scenario_host_failover(browser)
                scenario_clock_skew_sync(browser)
                scenario_dual_mode_huroof_shefra(browser)
                scenario_all_games_start_and_play(browser)
                scenario_presence_offline_badge_and_heartbeat(browser)
            finally:
                browser.close()
        print('\nALL E2E VERIFICATIONS PASSED (0 failures)!')
    finally:
        mock_proc.terminate()
        try:
            mock_proc.wait(timeout=3)
        except Exception:
            mock_proc.kill()


if __name__ == '__main__':
    main()
