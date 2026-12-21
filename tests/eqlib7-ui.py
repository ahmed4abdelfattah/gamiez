"""Run the Flip 7 UI with isolated players and the real local SQL engine."""
import json, os, subprocess, sys
from pathlib import Path
from urllib.request import urlopen

if __name__ == '__main__':
    raise SystemExit(subprocess.call([sys.executable,str(Path(__file__).with_name('gold-pilot.py')),'eqlib7']))

sizes=[(320,568),(360,800),(375,812),(390,844),(430,932),(568,320),
       (844,390),(768,1024),(1024,768),(1366,768),(1920,1080)]
host=client('host')
host.get_by_text('اعمل قعدة جديدة',exact=False).click()
host.locator('#match-options > summary').click(timeout=25000)
code=host.locator('.code').text_content()
removed=client('third')
removed.fill('input[placeholder="كود القعدة"]',code)
removed.get_by_text('خش القعدة',exact=True).click()
removed.locator('.customizer').wait_for()
assert not removed.locator('.gz-kick').count()
host.locator('.gz-kick').click()
removed.wait_for_function('V===null')
host.wait_for_function('V.members.length===1')
removed.context.close()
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

# Use a number-only deck for deterministic first-turn ownership.
host.get_by_text('أرقام صافية',exact=True).click()
guest.wait_for_function("V?.set?.preset==='pure' && V.set.turnSec===0")
if not os.environ.get('TEST_DISCONNECT'):
    host.locator('[name=turnSec]').select_option('20')
    guest.wait_for_function("V?.set?.turnSec===20 && !V.set.actionsEnabled")
guest.get_by_text('أنا جاهز').click()
host.get_by_text('يلا نبدأ',exact=False).click()
host.locator('.table').wait_for()
host.wait_for_function("()=>V.g?.wait?.k==='turn'")
def sync(src,dst):
    rev=src.evaluate('V.g.step')
    dst.evaluate('rev=>change({new:{rev}})',rev)
    dst.wait_for_function('rev=>V.g?.step>=rev',arg=rev)
sync(host,guest)
guest.wait_for_function('V?.g?.wait?.p===1')
assert guest.evaluate("V.g.seat===1 && V.g.wait.p===1 && V.g.deck===77")
cards=guest.evaluate('V.g.players[1].line')
if os.environ.get('TEST_DISCONNECT'):
    guest.evaluate('window.__MOCK_RTDB__.setOffline(true)')
    guest.locator('.unknown-seat').first.wait_for()
    assert not guest.locator('.gz-offline-badge').count()
    host.wait_for_timeout(8000)
    assert host.evaluate('V.g.players[1].on && V.g.wait.p===1')
    guest.evaluate('window.__MOCK_RTDB__.setOffline(false)')
    guest.locator('.unknown-seat').first.wait_for(state='detached')
    host.wait_for_timeout(2000)
    assert host.evaluate('V.g.players[1].on && V.g.wait.p===1')
    guest.evaluate('window.__MOCK_RTDB__.setOffline(true)')
    host.wait_for_function('!V.g.players[1].on', timeout=20000)
    host.wait_for_timeout(25500)
    assert host.evaluate('V.g.wait.p===1')
    host.wait_for_function('V.g.wait?.p===0 && V.g.players[1].status==="active"', timeout=20000)
    guest.evaluate('window.__MOCK_RTDB__.setOffline(false)')
    guest.reload()
    guest.wait_for_function('V?.g?.wait?.p===0 && V.g.seat===1')
    assert guest.evaluate('V.g.players[1].line')==cards
    host.get_by_text('✋ قف',exact=False).click()
    host.wait_for_function('V.g.wait?.p===1')
    sync(host,guest)
    guest.get_by_text('✋ قف',exact=False).click()
    guest.wait_for_function("V.g.players[1].status==='stay'")
    assert not errors,errors
    browser.close()
    print('Flip 7 disconnect, pass, resume and legal move passed')
    raise SystemExit(0)
guest.reload()
guest.locator('#choice-clock').wait_for()
assert guest.evaluate('V.g.players[1].line')==cards
guest.get_by_text('✋ قف',exact=False).click()
guest.wait_for_function("()=>V.g.players[1].status==='stay'")
sync(guest,host)
host.get_by_text('🃏 اسحب',exact=False).wait_for()
room=json.load(urlopen(mock+'/audit'))['db']['rooms'][code]
saved=json.loads(room['hostState']['snapshot'])
assert saved.get('g') is None and 'deck' not in saved
assert room['meta']['phase']=='play'
# Simulate a committed election with the private lobby read interrupted.
guest.evaluate("""() => {
 const repo=GamiezFirebase.RoomRepo, attempt=repo.attemptHostFailover;
 window.interrupted=false;
 repo.attemptHostFailover=async (...args)=>{
   const answer=await attempt(...args);
   if (answer.promoted && !window.interrupted) {
     window.interrupted=true;
     throw Error('lost checkpoint response');
   }
   return answer;
 };
}""")
# Close the actual host browser. The remaining player takes over management,
# while SQL keeps both players' exposed cards and the in-flight timer.
sync(host,guest)
before=guest.evaluate("V.g.players.map(p=>p.line)")
host.context.close()
guest.wait_for_function("()=>V.isHost && V.g.manager", timeout=26000)
assert guest.evaluate('V.g.players.map(p=>p.line)')==before
assert guest.evaluate("V.g.seat===1 && !V.g.unranked")
guest.locator('.gz-kick-panel summary').click()
guest.locator('.gz-kick').first.click()
guest.wait_for_function('V.g.aborted && V.g.unranked')
# Render both decision overlays with a local UI fixture over the completed match.
# Intercept the leave click only for these two checks, then use the real results exit.
guest.locator('.sheet-exit').wait_for()
for k in ['steal','swap']:
    guest.evaluate("""k=>{
      const g=structuredClone(V.g)
      g.players.forEach(p=>p.line=[{t:'n',v:7},{t:'m',v:2}])
      // Keep the fixture independent of result-sheet rerenders.
      document.body.append(specialPicker(g,{k,p:1,targets:[0]}))
      window.leaveClicked=false
      document.querySelector('#gz-leave-btn').addEventListener('click',e=>{
        window.leaveClicked=true;e.stopImmediatePropagation()
      },{capture:true,once:true})
    }""",k)
    for width,height in [(320,568),(568,320),(390,844)]:
        guest.set_viewport_size(dict(width=width,height=height))
        guest.locator('.action-veil .pick-card').first.click(trial=True)
        guest.locator('.action-veil .sheet-exit').click(trial=True)
    guest.locator('.action-veil .sheet-exit').click()
    assert guest.evaluate('window.leaveClicked')
    guest.evaluate("document.querySelector('.action-veil').remove()")
guest.locator('.sheet-exit').click()
guest.wait_for_function('V===null')
assert not errors,errors
browser.close()
print('Flip 7: two seats, 11 sizes, settings, consent, timed deal, refresh, stay private state and promotion passed')
