import {verifiedLobby} from './verified-lobby.mjs'
import {triviaRoom} from './trivia-room.mjs'
import {sfx,speechPlayer} from '../midnight-synapse-trivia/src/engine/audio_sfx.js'

const categories = [
  {
    "slug": "movies_series",
    "name": "أفلام ومسلسلات"
  },
  {
    "slug": "physics_math",
    "name": "فيزياء ورياضيات"
  },
  {
    "slug": "football",
    "name": "كرة القدم"
  },
  {
    "slug": "geography",
    "name": "جغرافيا العالم"
  },
  {
    "slug": "islamic",
    "name": "معلومات إسلامية"
  },
  {
    "slug": "egyptian_history",
    "name": "التاريخ المصري"
  },
  {
    "slug": "en_to_ar",
    "name": "ترجمة إنجليزي ↔ عربي"
  },
  {
    "slug": "mental_math",
    "name": "حساب ذهني سريع"
  },
  {
    "slug": "capitals_flags",
    "name": "أعلام وعواصم"
  },
  {
    "slug": "world_photos",
    "name": "صور من العالم"
  },
  {
    "slug": "global_brands",
    "name": "براندات عالمية"
  },
  {
    "slug": "egypt_movie_chars",
    "name": "شخصيات أفلام مصرية"
  },
  {
    "slug": "egypt_series_chars",
    "name": "شخصيات مسلسلات مصرية"
  },
  {
    "slug": "audio_phrases",
    "name": "تحدي اللغات الصوتية"
  },
  {
    "slug": "world_food",
    "name": "مأكولات العالم"
  },
  {
    "slug": "egypt_proverbs",
    "name": "أمثال شعبية مصرية"
  },
  {
    "slug": "tech_inventions",
    "name": "تكنولوجيا واختراعات"
  },
  {
    "slug": "arabic_audio_quotes",
    "name": "إفيهات صوتية عربية"
  }
]
const $ = id => document.getElementById(id)
const html = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const teamNames = ['الأزرق','الوردي','الأخضر','الذهبي']
const colors = ['#38bdf8','#fb7185','#34d399','#fbbf24']
const validCode = code => /^\d{6}$/.test(code)
const key = 'triviaSeat'
let bridge,view,loading,lastTick,expires=0,signature='',messageTimer
function clearNotice(){
  clearTimeout(messageTimer)
  $('notice').textContent=''
  delete $('notice').dataset.kind
}
function notify(message,kind='info') {
  clearTimeout(messageTimer)
  $('notice').textContent=message
  $('notice').dataset.kind=kind
  messageTimer=setTimeout(clearNotice,6000)
}
function network(){
  const online=navigator.onLine && (!bridge || window.GamiezFirebase.isConnected())
  $('network').textContent=online?(view?'متصل':'أونلاين'):'مقطوع'
  $('network').classList.toggle('away',!online)
}
function sound(mute) {
  sfx.setMuted(mute)
  $('mute').textContent=mute?'🔇':'🔊'
  $('mute').setAttribute('aria-pressed',String(mute))
  try{localStorage.setItem('nabd-muted',mute?'1':'0')}catch{}
}
try{sound(localStorage.getItem('nabd-muted')==='1')}catch{}
$('mute').onclick=()=>{sound(!sfx.muted);speechPlayer.stop();sfx.playClick()}
window.addEventListener('online',network)
window.addEventListener('offline',network)
window.addEventListener('hashchange',()=>{
  if(view){
    // Never copy another room's invite while still playing this match.
    history.replaceState(null,'','#'+view.code)
    return
  }
  const input=$('code'),code=location.hash.slice(1)
  if(input)input.value=validCode(code)?code:''
})
function home(){
  view=null
  signature=''
  $('leave').hidden=true
  network()
  const code=location.hash.slice(1)
  $('table').innerHTML=`
    <div class="hero">
      <svg viewBox="0 0 150 74" aria-hidden="true"><path d="M4 38H44L59 10 78 64 95 23 106 38H146" stroke="#38bdf8" stroke-width="7" stroke-linejoin="round" stroke-linecap="round" fill="none"/><circle cx="59" cy="10" r="7" fill="#fbbf24"/><circle cx="78" cy="64" r="7" fill="#34d399"/></svg>
      <h1>نبض المعرفة</h1><p>كل واحد من موبايله • من ٢ لـ١٢ لاعب</p>
    </div>
    <section class="ms-panel">
      <label>اسمك<input id="nickname" class="ms-input" maxlength="18" autocomplete="nickname" placeholder="اسمك"></label>
      <button id="create" class="ms-btn-3d is-gold">اعمل قعدة أونلاين</button>
      <div class="row"><input class="ms-input" type="tel" id="code" dir="ltr" inputmode="numeric" maxlength="6" placeholder="الكود" aria-label="كود القعدة" value="${validCode(code)?code:''}"><button id="join" class="ms-mini-btn">انضم للقعدة</button></div>
      <p>نافس صحابك لوحدك أو في ٢ لـ٤ فرق. كل واحد بيجاوب من جهازه قبل انتهاء الوقت.</p>
    </section>
    <a class="ms-btn-3d is-secondary" href="midnight-synapse-trivia/index.html">📱 العبوا على جهاز واحد</a>`
  $('create').onclick=()=>connect('create')
  $('join').onclick=()=>connect('join')
}
async function load(){
  const scripts=['app','database','auth'].map(name=>'https://www.gstatic.com/firebasejs/9.23.0/firebase-'+name+'-compat.js')
  for(const name of ['firebase-config','firebase-helpers','firebase-realtime-engine','firebase-core','gamiez-auth','game-room-bridge','marsad-config'])scripts.push('js/'+name+'.js')
  scripts.push('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/dist/umd/supabase.js')
  for(const src of scripts){
    if([...document.scripts].some(s=>s.getAttribute('src')===src && s.dataset.ready))continue
    await new Promise((resolve,reject)=>{
      const script=document.createElement('script')
      const fail=()=>{clearTimeout(timer);script.remove();reject(Error('service'))}
      const timer=setTimeout(fail,15000)
      script.onload=()=>{clearTimeout(timer);script.dataset.ready='yes';resolve()}
      script.onerror=fail
      script.src=src
      document.head.append(script)
    })
  }
  await window.GamiezAuth.whenReady()
  bridge=verifiedLobby({
    notice:message=>notify(message,'service'),update,exit(){
      speechPlayer.stop()
      history.replaceState(null,'',location.pathname)
      home()
    },
    error(reason){
      notify(reason==='full'?'القعدة كاملة.':'تعذّر دخول القعدة. اتأكد من الكود وإن اللعب لسه مبدأش.')
      if(bridge.getRoomCode())bridge.leaveRoom().catch(()=>notify('تعذّر الخروج. جرّب تاني.'))
    }
  },handlers=>triviaRoom(handlers,categories),pub=>pub.options)
  await bridge.init()
  window.GamiezFirebase.onConnectionChange(network)
}
async function connect(action){
  if(!navigator.onLine)return notify('الأونلاين محتاج إنترنت. تقدر تلعب على جهاز واحد.')
  const roomCode=$('code').value.trim().replace(/[٠-٩]/g,c=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)))
  if(action!=='create'&&!validCode(roomCode))return notify('اكتب كود من ٦ أرقام.')
  const name=$('nickname').value.trim()
  const buttons=[$('create'),$('join')]
  buttons.forEach(b=>b.disabled=true)
  const timer=setTimeout(()=>$('gameLoading').hidden=false,700)
  try{
    loading??=load().catch(e=>{loading=null;throw e})
    await loading
    if(action==='resume'&&!window.GamiezAuth.isSignedIn())return
    const playerName=name||window.GamiezAuth.displayName()||'لاعب'
    if(action==='create')await bridge.createRoom({playerName})
    else await bridge.joinRoom({roomCode,playerName,reconnectOnly:action==='resume'})
    $('leave').hidden=false
    if(!view)notify('بنزامن القعدة… لو الاتصال اتأخر، افتح الرابط تاني.')
  }catch{notify('تعذّر الاتصال بالقعدة. راجع الشبكة وتسجيل الدخول والكود وحاول تاني.')}
  finally{clearTimeout(timer);$('gameLoading').hidden=true;buttons.forEach(b=>b.disabled=false)}
}
$('leave').onclick=async()=>{
  if(!confirm('تخرج من القعدة؟ لو الماتش شغّال تقدر ترجع بنفس الحساب.'))return
  try{
    if(view?.phase==='lobby'&&!view.host)await bridge.send({type:'leave'})
    await bridge.leaveRoom()
  }catch{notify('تعذّر الخروج. حاول تاني.')}
}
function update(next){
  // A delayed Firebase echo can arrive after the host applied a newer lobby edit.
  if(next.phase==='lobby' && view?.phase==='lobby' && next.code===view.code &&
     next.host && view.host && next.rev<view.rev)return
  if(!view){
    clearNotice()
    $('leave').hidden=false
    history.replaceState(null,'','#'+next.code)
    try{localStorage.setItem(key,next.code)}catch{}
  }
  const kind=$('notice').dataset.kind
  if(kind==='answer' && (next.mine!=null || next.rev!==view?.rev || next.phase!=='ask'))clearNotice()
  if(kind==='service' && !next.localOffline && next.now!=null && next.now!==view?.now)clearNotice()
  if(next.deadline && next.now!==view?.now)expires=Date.now()+next.deadline-next.now
  const keyNext=JSON.stringify({...next,now:0})
  if(keyNext===signature)return
  if(view?.rev!==next.rev||view?.phase!==next.phase){
    speechPlayer.stop()
    window.scrollTo(0,0)
    if(next.phase==='over')sfx.playVictory()
    if(next.phase==='ask')sfx.playStageIntro()
  }
  view=next
  signature=keyNext
  network()
  $('table').innerHTML=next.phase==='lobby'?lobby(next):round(next)
  tick()
}
function choose(id,label,items,value,enabled){
  return `<label>${label}<select class="ms-input" id="${id}" ${enabled?'':'disabled'}>${items.map(([k,t])=>`<option value="${k}" ${value===k?'selected':''}>${html(t)}</option>`).join('')}</select></label>`
}
function seats(v,groups){
  return v.players.map((p,i)=>`<div class="member ${i===v.me?'mine':''}" style="--team:${groups?colors[p.team]:'var(--cyan)'}">
    <b>${html(p.name)} ${i===v.me?'(أنت)':''}</b>
    ${groups?`<small>${teamNames[p.team]}</small>`:''}
    <small>${!window.GamiezFirebase.isConnected()?'':!p.online?'غير متصل':v.phase==='lobby'?(i===0?'👑 المدير':v.ready[i]?'جاهز ✓':'بانتظار التأكيد'):''}</small>
    ${v.phase==='lobby'&&v.host&&i!==v.me&&!p.online?`<button class="ms-mini-btn" data-away="${i}">إزالة الغائب</button>`:''}
    ${v.phase==='lobby'?'':`<strong>${p.score} نقطة</strong>`}
  </div>`).join('')
}
function lobby(v){
  const [count,seconds,groups,category,teams]=v.options
  const enough=v.players.length>=2 && (!groups||new Set(teams).size===groups)
  const canStart=enough&&v.ready.every(Boolean)&&v.players.every(p=>p.online)
  const counts=Array.from({length:60},(_,i)=>[i+1,i+1])
  return `<section class="ms-panel">
    <div class="row"><b id="invite" dir="ltr">${v.code}</b><button id="copy" class="ms-mini-btn">نسخ الدعوة</button></div>
    ${choose('groups','المنافسة',[[0,'كل واحد لنفسه'],[2,'فريقين'],[3,'٣ فرق'],[4,'٤ فرق']],groups,v.host)}
    ${choose('category','الفئة',[['all','من كل الفئات'],...categories.map(c=>[c.slug,c.name])],category,v.host)}
    <div class="row">${choose('count','عدد الأسئلة',counts,count,v.host)}${choose('seconds','وقت السؤال',[12,15,20,30].map(n=>[n,n+' ثانية']),seconds,v.host)}</div>
    ${groups?choose('team','فريقك',teamNames.slice(0,groups).map((name,i)=>[i,name]),teams[v.me],true):''}
    <p>الإجابة الصح بـ١٠٠ نقطة، مع مكافأة للسرعة والتتابع. ${groups?'الترتيب بمتوسط نقاط أعضاء الفريق.':''} أي تغيير في الإعدادات أو اللاعبين محتاج تأكيد جديد.</p>
  </section>
  <section class="ms-panel"><h2>اللاعبين · ${v.players.length} / 12</h2>${seats(v,groups)}
    ${v.host?`<button id="start" class="ms-btn-3d is-gold" ${canStart?'':'disabled'}>${!enough?'محتاجين لاعبين في كل طرف':canStart?'ابدأ المسابقة':'مستنيين جاهزية الكل'}</button>`:
    `<button id="ready" class="ms-btn-3d">${v.ready[v.me]?'جدّد تأكيدك ✓':'أنا جاهز'}</button>`}
  </section>`
}
function round(v){
  const q=v.question, reveal=v.phase!=='ask',over=v.phase==='over'
  const cat=categories.find(c=>c.slug===q.category)
  const title=i=>v.groups?'الفريق '+teamNames[i]:html(v.players[i].name)
  const scoreboard=(v.scores||[]).map((score,i)=>({score,i})).sort((a,b)=>b.score-a.score)
  return `<section class="ms-panel">
    <div class="row"><b>سؤال ${v.index+1} / ${v.count}</b>${over?'':`<b id="remaining"></b>`}</div>
    <span class="ms-pill is-cyan">${html(cat?.name||'منوعات')}</span>
    <h2>${html(q.text)}</h2>
    ${q.speech?`<button id="listen" class="ms-mini-btn">🔊 اسمع الجملة</button><b dir="auto">${html(q.speech)}</b>`:''}
    <div class="ms-options-grid">${q.options.map((o,i)=>{
      const mine=v.mine===i
      return `<button data-pick="${i}" class="ms-opt ${reveal&&i===v.correct?'right':mine?(reveal?'wrong':'chosen'):''}" ${reveal||v.mine!=null?'disabled':''}>${reveal&&i===v.correct?'✓ ':''}${html(o)}${mine?' • اختيارك':''}</button>`
    }).join('')}</div>
    <p>${reveal?html(v.explanation):v.mine!=null?'اتسجّلت إجابتك. مستنيين الباقي…':'اختار إجابة واحدة قبل انتهاء الوقت.'}</p>
  </section>
  <section class="ms-panel">
    ${over?`<h2 class="rank">${v.scores.every(s=>s===0)?'انتهت من غير نقاط • غير مصنّفة':'🏆 '+v.winners.map(title).join(' و ')}</h2>
      ${v.host?'<button id="again" class="ms-btn-3d is-gold">الرجوع للقعدة</button>':'<p>مستنيين المدير لبدء مسابقة جديدة.</p>'}`:''}
    ${v.groups?scoreboard.map(({score,i})=>`<b style="color:${colors[i]}">${title(i)} · ${score}</b>`).join(''):''}
    ${seats(v,v.groups)}
  </section>`
}
function tick(){
  const el=$('remaining')
  if(!el)return
  const n=Math.max(0,Math.ceil((expires-Date.now())/1000))
  if(n!==lastTick&&n>0&&n<=5&&view.phase==='ask'&&view.mine==null)sfx.playTick(n<=3)
  lastTick=n
  el.classList.toggle('warn',n<=5)
  el.textContent=n?(view.phase==='ask'?n+' ث':'التالي خلال '+n):'بنزامن…'
}
setInterval(tick,500)
$('table').addEventListener('change',async e=>{
  if(view?.phase!=='lobby'||e.target.tagName!=='SELECT')return
  const a=e.target.id==='team'?{type:'team',team:+e.target.value}:
    {type:'settings',settings:[+$('count').value,+$('seconds').value,+$('groups').value,$('category').value]}
  try{await bridge.send({...a,rev:view.rev},{dedupeScope:'unique'})}
  catch{notify('تعذّر تعديل الاختيارات. حاول تاني.')}
})
$('table').addEventListener('click',async e=>{
  const btn=e.target.closest('button')
  if(!view||!btn)return
  if(btn.dataset.away!=null){
    const seat=Number(btn.dataset.away),rev=view.rev
    if(!confirm('تشيل اللاعب الغائب من القعدة قبل البداية؟'))return
    try{await bridge.send({type:'removeOffline',seat,rev},{dedupeScope:'unique'})}
    catch{notify('تعذّر تحديث القعدة. حاول تاني.')}
    return
  }
  if(btn.id==='copy'){
    try{await navigator.clipboard.writeText(location.href);notify('نسخنا رابط القعدة.')}
    catch{prompt('انسخ رابط الدعوة',location.href)}
    return
  }
  if(btn.id==='listen'){
    const q=view.question
    if(sfx.muted)return notify('شغّل الصوت الأول.')
    const result=await speechPlayer.play({spoken_text:q.speech,lang_code:q.lang})
    if(!result.ok)notify('الصوت مش متاح. الجملة مكتوبة فوق الاختيارات.')
    return
  }
  const kind=btn.dataset.pick!=null?'answer':btn.id
  if(!['answer','start','again','ready'].includes(kind))return
  const current=view
  btn.disabled=true
  try{
    sfx.playClick()
    const cmd={type:'trivia',kind,rev:view.rev}
    if(kind==='answer')cmd.index=Number(btn.dataset.pick)
    await bridge.send(cmd)
  }catch{
    if(view?.code!==current.code)return
    if(kind==='answer'){
      // A lost RPC response can be followed by a successful private state read.
      // Individual choices lock without incrementing the shared question revision.
      if(view.rev!==current.rev || view.phase!=='ask' || view.mine!=null)return
      notify('تعذر تأكيد الإجابة. راجع الاتصال وحاول تاني قبل انتهاء الوقت.','answer')
    }else notify('تعذر تأكيد الحركة. راجع الوقت وجاهزية اللاعبين.')
  }
  finally{if(btn.isConnected && current===view)btn.disabled=false}
})
home()
try{if(validCode(location.hash.slice(1))&&localStorage.getItem(key)===location.hash.slice(1))connect('resume')}catch{}
