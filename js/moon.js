import {verifiedLobby} from './verified-lobby.mjs'
const verifiedMoon=true
import {moonRoom,command} from './moon-room.mjs'
import {create,move,project,due} from './moon-engine.mjs'
import {disc,marks,colors,fresco,skullPop} from './moon-art.js'
import {unlock,sound,volume,burst} from './moon-fx.js'

const $=id=>document.getElementById(id)
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const labels={moon:'الهلال',flower:'الوردة',skull:'الجمجمة'}
const phases={open:'البداية الإجبارية',build:'الإضافة أو المزايدة',auction:'المزايدة',reveal:'لحظة الحقيقة',loss:'كسر القرص',pause:'حصاد الجولة',over:'نهاية المباراة'}
const errors={missing:'الغرفة مش موجودة أو انتهت',started:'المباراة بدأت بالفعل',full:'الغرفة كاملة',stale:'الدور اتغيّر، جرّب تاني',illegal:'الحركة دي مش متاحة',signin:'سجّل دخولك بجوجل أو كضيف',network:'تعذّر الاتصال بخادم اللعبة. جرّب التدريب أو أعد المحاولة.'}
let v,game,bridge,modules,roomError,timer,offset=0,busy=false,lastSecond,toast,locked=0
const btn=(kind,text,cls='',disabled=false)=>`<button data-action="${kind}" class="${cls}" ${disabled?'disabled':''}>${text}</button>`
function notice(msg){
 clearTimeout(toast);$('notice').textContent=msg;$('notice').hidden=false
 toast=setTimeout(()=>$('notice').hidden=true,3800)
}
const invite=location.hash.slice(1)
function lobby(){
 $('app').innerHTML=`<section class="landing">
 <div class="scene">${fresco()}</div>
 <div class="intro">
 <div class="eyebrow">✦ &nbsp; لعبة خداع ومزايدة &nbsp; ✦</div>
 <h1>نقش <em>القمر</em></h1>
 <p>وردة ولا جمجمة؟ خبّي نقشك وراهن على النور.</p>
 <div class="meta">٣ – ٦ لاعبين &nbsp; ◆ &nbsp; ١٥ دقيقة &nbsp; ◆ &nbsp; أونلاين</div>
 <div class="entry"><label>اسمك<input id="name" maxlength="16" placeholder="اسم اللاعب" value="${esc(localStorage.moonName||'')}"></label>
 <label>وقت الدور<select id="seconds">${[20,25,30].map(n=>'<option '+(n===25?'selected':'')+' value="'+n+'">'+n+' ثانية</option>').join('')}</select></label></div>
 ${btn('create','إنشاء غرفة','primary')}
 <div class="join"><input id="code" dir="ltr" aria-label="رمز الغرفة" inputmode="numeric" maxlength="6" placeholder="رمز الغرفة" value="${/^\d{6}$/.test(invite)?invite:''}">${btn('join','انضمام لغرفة','secondary')}</div>
 ${btn('practice','تدريب مع البوتات','practice')}
 <small id="status">العب بجوجل أو كضيف</small>
 </div></section>`
}
function badge(i){
 return `<span class="badge" style="--ink:${colors[i]}">${marks[i]}</span>`
}
const name=i=>esc(v.players[i].name)
function waiting(){
 const host=game?v.me===0:v.host
 return `<section class="waiting"><div class="eyebrow">✦ &nbsp; نقش القمر &nbsp; ✦</div>
 <h2>${game?'طاولة التدريب':'غرفة '+v.code}</h2>
 ${game?'':btn('invite','نسخ رابط الدعوة','secondary')}
 <p>${v.players.length} من 6 لاعبين · ${v.seconds} ثانية لكل دور</p>
 ${v.players.map((p,i)=>`<div class="row">${badge(i)} ${name(i)} ${i===v.me?'(أنت)':''}<small>${p.online===false&&!v.localOffline?'غير متصل':!i?'المضيف':p.bot?'بوت':v.ready&&!v.ready[i]?'بانتظار التأكيد':'جاهز'}</small></div>`).join('')}
 ${v.ready?'<p>تأكيد كل لاعب صالح ٣ دقايق. اللعب مع البوتات تدريب من غير ترتيب.</p>':''}
 ${host?`<div class="join">${btn('bot','+ إضافة بوت','secondary',v.players.length===6)}${v.players.some(p=>p.bot)?btn('remove','حذف بوت'):''}</div>
 ${btn('start',v.players.length<3?'مطلوب ٣ لاعبين على الأقل':'ابدأ اللعب','primary',v.players.length<3||v.ready?.includes(false))}`:v.ready?btn('ready',v.ready[v.me]?'✓ جدّد التأكيد':'أنا جاهز','primary'):'<p>في انتظار المضيف…</p>'}
 </section>`
}
const canPlace=()=>v.phase==='open'?!v.players[v.me].count:v.phase==='build'&&v.turn===v.me
function seat(p,i){
 const delta=(i-v.me+v.players.length)%v.players.length
 const a=delta*2*Math.PI/v.players.length
 const mine=i===v.me,active=v.phase==='open'?p.left&&!p.count:v.turn===i
 const available=!v.pending&&v.phase==='reveal'&&v.turn===v.me&&p.count&&(mine||!v.players[v.me].count)
 const last=p.shown.at(-1)
 const status=p.online===false&&!v.localOffline?'○ غير متصل':!p.left?'تم الإقصاء':p.passed?'انسحب':v.phase==='open'&&p.count?'✓ جاهز':i===v.leader?'المتحدي':p.left+' أقراص'
 return `<div class="seat ${active?'active':''} ${p.passed?'passed':''}" style="--ink:${colors[i]};left:${50-37*Math.sin(a)}%;top:${50+37*Math.cos(a)}%">
 <div class="who">${badge(i)}<b>${mine?'أنت':name(i)}</b> <strong>${'✦'.repeat(p.points)}</strong></div>
 <button class="pile" id="pile${i}" data-action="flip:${i}" ${available?'':'disabled'} aria-label="كشف كومة ${name(i)}">
 <span class="mat ${p.points?'scored':''}">${marks[i]}</span>
 ${Array.from({length:p.count},(_,k)=>`<span class="layer" style="--k:${k}">${disc('back',i)}</span>`).join('')}
 ${last?`<span class="shown">${disc(last,i)}</span>`:''}
 ${p.count?`<small>${p.count}</small>`:''}</button>
 <div class="tag">${status}</div></div>`
}
function hand(list,action,disabled=false){
 return `<div class="hand">${list.map((f,i)=>btn(action+':'+i,disc(f,action==='destroy'?v.leader:v.me)+'<b>'+(labels[f]||'؟')+'</b>','tile',disabled)).join('')}</div>`
}
function table(){
 const {phase,me,turn,leader,bid,players,round,light}=v
 const mine=players[me],playing=turn===me
 const size=players.reduce((sum,p)=>sum+p.count,0)
 let prompt=playing?'دورك الآن':'دور '+name(turn)
 if(phase==='open')prompt=mine.count?'✓ في انتظار الباقي':'اختر قرصًا في السر'
 if(phase==='reveal'&&playing)prompt=mine.count?'اكشف كومتك أولًا':'اختر كومة للكشف'
 if(phase==='build'&&playing)prompt=v.hand.length?'ضع قرصًا أو ابدأ المزايدة':'ابدأ المزايدة'
 if(phase==='pause')prompt=v.loss?'خسرت '+labels[v.loss]:'الجولة الجاية بعد لحظات'
 if(v.pending)prompt='جاري التحقق من النقش…'
 if(!mine.left)prompt='تم الإقصاء · مشاهدة'
 const choose=playing&&['build','auction'].includes(phase)
 const actions=choose?`<div class="auction"><select id="bid" aria-label="قيمة الرهان">${Array.from({length:size-bid},(_,n)=>'<option>'+(bid+n+1)+'</option>').join('')}</select>
 ${btn('bid',bid?'ارفع الرهان':'ابدأ المزايدة','primary')}${bid?btn('pass','انسحاب'):''}</div>`:''
 return `<section class="match">
 <div class="bar"><span>جولة ${round} · ${phases[phase]}</span><b>${prompt}</b><time id="clock"></time></div>
 <div class="board"><div class="felt"></div>${players.map(seat).join('')}
 <div class="center"><small>${bid?'رهان '+name(leader):'على الطاولة'}</small><b id="light">${bid?light+' / '+bid:size+' أقراص'}</b>
 <small>${bid>=4?'✦ ختمان':bid?'✦ ختم واحد':'✧'}</small></div></div>
 <div class="dock">${actions}
 ${['open','build','auction'].includes(phase)?hand(v.hand,'place',!canPlace()):''}
 <div class="feed" aria-live="polite">${v.feed.slice(0,2).map(esc).join(' &nbsp; · &nbsp; ')||'✦ اجمع ٣ أختام للفوز ✦'}</div></div>
 ${v.choices?`<div class="veil"><section class="waiting"><h2>اكسر قرصًا</h2><p>${leader===me?'اختار القرص اللي هتخسره':'اختار قرصًا مخفيًا من '+name(leader)}</p>${hand(leader===me?v.hand:Array(v.choices).fill('back'),'destroy')}</section></div>`:''}
 ${phase==='over'?`<div class="veil"><section class="waiting" id="win"><div class="trophy">${badge(v.winner)}${disc('moon',v.winner)}</div><h2>فاز ${name(v.winner)}!</h2>
 ${v.loss?'خسرت '+labels[v.loss]:''}${players.map((p,i)=>'<div class="row">'+badge(i)+name(i)+'<strong>'+p.points+' ✦</strong></div>').join('')}
 ${(game?!me:v.host)?btn('again','العب من جديد','primary'):''}${btn('exit','رجوع')}</section></div>`:''}
 </section>`
}
function animate(old,origin){
 const e=v.event
 const pile=e&&$('pile'+e.target)
 if(pile && e.type==='flip'){
  const b=pile.getBoundingClientRect(), board=document.querySelector('.board')
  const bounds=board.getBoundingClientRect()
  board.style.transformOrigin=(b.left+b.width/2-bounds.left)+'px '+(b.top+b.height/2-bounds.top)+'px'
 }
 if(!document.querySelector('.board'))return
 if(!old){
  document.querySelector('.veil')?.style.setProperty('animation','none')
  return
 }
 if(e?.type==='place'){
  const el=pile.querySelector('.layer:last-of-type')||pile.querySelector('.layer')
  const box=el.getBoundingClientRect(),dx=origin?origin.left-box.left:0,dy=origin?origin.top-box.top:-85
  el.animate([{transform:`translate3d(${dx}px,${dy}px,10px) rotateY(180deg)`},
   {transform:`translate3d(${dx/2}px,${dy/2}px,125px) rotateX(38deg)`,offset:.42},
   {transform:'scale(1.09,.89)',offset:.84},{transform:'scale(1)'}],540)
  setTimeout(()=>{sound('place',v?.players[e.target]?.count);burst(pile,'place')},440)
 }else if(e?.type==='flip'){
  locked=Date.now()+1080
  sound('lift')
  const flying=document.createElement('span')
  flying.className='flip'
  flying.innerHTML=disc('back',e.target)+disc(e.face,e.target)
  pile.append(flying)
  const board=document.querySelector('.board')
  const counter=$('light'),finalLight=counter.textContent
  counter.textContent=old.light+' / '+old.bid
  board.classList.add('focus')
  pile.querySelector('.shown')?.classList.add('delay')
  setTimeout(()=>{
   counter.textContent=finalLight
   sound(e.face,old.players.reduce((count,p)=>count+p.shown.length,0));burst(pile,e.face)
   if(e.face==='skull'){
    board.classList.add('shake')
    pile.insertAdjacentHTML('beforeend',skullPop)
   }
   else $('light')?.animate([{scale:'1.55',color:'#facc15'},{scale:'1'}],450)
  },630)
  setTimeout(()=>flying.remove(),1170)
  if(v.phase==='pause'){
   const mat=$('pile'+v.leader).querySelector('.mat')
   mat.classList.add('score')
   setTimeout(()=>{sound('score');burst(mat,'score')},1150)
  }
 }else if(e?.type==='destroy'){
  burst(pile,'destroy');sound('destroy')
 }else if(e)sound(e.type,v.bid)
 if(v.phase==='over')setTimeout(()=>{sound('win');burst($('win'),'win')},1200)
}
function draw(next,origin){
 if(v && v.instance===next.instance && next.rev<v.rev)return
 const same=v && v.instance===next.instance && next.rev===v.rev && JSON.stringify(v.ready)===JSON.stringify(next.ready)
 if(same && v.host===next.host && v.localOffline===next.localOffline && v.players.every((p,i)=>p.online===next.players[i].online))return
 const old=v;v=next
 offset=v.now?v.now-Date.now():0
 $('home').textContent='→  مغادرة'
 $('room').textContent=game?'تدريب':v.code
 $('app').innerHTML=v.phase==='lobby'?waiting():table()
 if(!same)animate(old,origin)
 clearTimeout(timer)
 if(game&&due(game))timer=setTimeout(()=>local({kind:'tick',rev:v.rev}),Math.max(0,due(game)-Date.now()+20))
}
function local(c,origin){
 const next=structuredClone(game)
 move(next,c.kind==='tick'?null:'me',c,Date.now())
 game=next;localStorage.moonPractice=JSON.stringify(game)
 draw(project(game,'me'),origin)
}
setInterval(()=>{
 const clock=$('clock')
 if(!clock)return
 const t=Math.max(0,Math.ceil((v.deadline-Date.now()-offset)/1000))
 clock.textContent=t+' ث'
 clock.classList.toggle('urgent',t<=5)
 if(t!==lastSecond && t>0){
  if(t<=5)sound('tick')
  if(v.phase==='reveal' && Date.now()>locked && t%Math.max(1,3-v.light)===0)sound('heart')
 }
 lastSecond=t
},160)

async function loadOnline(){
 // No Firebase downloads, login prompts or connection for offline practice.
 const sdk='https://www.gstatic.com/firebasejs/9.23.0/firebase-'
 const scripts=['app','database','auth'].map(part=>sdk+part+'-compat.js')
 for(const file of ['firebase-config','firebase-helpers','firebase-realtime-engine','firebase-core','gamiez-auth','game-room-bridge']){
  scripts.push('js/'+file+'.js')
 }
 if(verifiedMoon)scripts.push('js/marsad-config.js','https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/dist/umd/supabase.js')
 for(const src of scripts){
  const script=document.createElement('script')
  script.src=src
  await new Promise((resolve,reject)=>{
   script.onload=resolve
   script.onerror=reject
   document.head.append(script)
  })
 }
 await window.GamiezAuth.whenReady()
 const handlers={notice,
  send,update(next){
   if(!v){
    history.replaceState(null,'','#'+next.code)
    localStorage.moonRoom=next.code
   }
   draw(next)
  },
  exit(){
   if(roomError)return
   const resume=v&&!['lobby','over','aborted'].includes(v.phase)
   if(!resume)delete localStorage.moonRoom
   location.replace(resume?'index.html':'moon.html')
  },
  error(reason){
   if(roomError)return
   roomError=reason
   delete localStorage.moonRoom
   const message=reason==='cheat'?'تم إيقاف المباراة. النقش المكشوف لا يطابق البصمة المسجّلة. تم اكتشاف تلاعب.':errors[reason]||errors.network
   $('app').innerHTML='<section class="waiting" role="alert"><h2>'+message+'</h2><a href="moon.html">رجوع</a></section>'
   if(bridge.getRoomCode())bridge.leaveRoom().catch(()=>{})
  }
 }
 return verifiedMoon?verifiedLobby(handlers,moonRoom,pub=>pub.seconds):window.GamiezRoomBridge.create(moonRoom(handlers))
}
function send(action){
 return bridge.send(action,{dedupeScope:'unique'})
}
async function enter(kind){
 const name=localStorage.moonName=$('name').value.trim()||'لاعب'
 const seconds=Number($('seconds').value)
 if(kind==='practice'){
  game=create('me',name,seconds)
  for(let i=0;i<2;i++)move(game,'me',{kind:'bot',rev:game.rev},Date.now())
  history.replaceState(null,'','#practice')
  localStorage.moonPractice=JSON.stringify(game)
  draw(project(game,'me'))
  return
 }
 const code=$('code').value.trim().replace(/[٠-٩]/g,d=>String(d.charCodeAt(0)-1632))
 if(kind==='join'&&!/^\d{6}$/.test(code))throw Error('missing')
 if(!navigator.onLine)throw Error('network')
 $('connecting').hidden=false
 try{
  modules??=loadOnline().catch(err=>{modules=null;throw err})
  bridge=await modules
  await bridge.init()
  if(kind==='auto'){
   if(window.GamiezAuth.isSignedIn())await bridge.tryAutoRejoin()
  }else if(kind==='create')await bridge.createRoom({playerName:name,seconds})
  else await bridge.joinRoom({playerName:name,roomCode:code})
 }finally{$('connecting').hidden=true}
}
async function run(action,origin){
 if(busy)return
 busy=true
 try{
  const [kind,key]=action.split(':')
  if(!v){
   if(!bridge?.getRoomCode())await enter(kind)
   return
  }
  if(kind==='exit'){
   if(game)location.replace('moon.html')
   else{
    if(v.phase==='lobby')await send({type:'leave'})
    await bridge.leaveRoom()
   }
   return
  }
  if(kind==='invite'){
   try{await navigator.clipboard.writeText(location.href);notice('تم نسخ الرابط')}
   catch{prompt('رابط الدعوة',location.href)}
   return
  }
  if(Date.now()<locked)return
  const c={kind,rev:v.rev,round:v.round,open:v.phase==='open'}
  if(kind==='bid')c.n=Number($('bid').value)
  if(kind==='flip')c.target=Number(key)
  if(['place','destroy'].includes(kind))c.index=Number(key)
  if(game)local(c,origin)
  else await send(verifiedMoon?{...c,type:'moon',phase:v.phase}:command(v,c))
 }catch(err){
  if($('status'))$('status').textContent='العب بجوجل أو كضيف'
  notice(err.code?.startsWith('auth/')?errors.signin:errors[err.message]||errors.network)
 }finally{busy=false}
}
$('home').onclick=e=>{if(v){e.preventDefault();run('exit')}}
$('help').onclick=()=>$('guide').showModal()
function setVolume(n){
 volume(n);$('volume').value=n
 $('mute').innerHTML='<svg width="21" height="21" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" fill="none"><path d="M3 9h4l6-5v16l-6-5H3zM'+(Number(n)?'16 8q4 4 0 8M19 5q7 7 0 14':'16 9l6 6m0-6l-6 6')+'"/></svg>'
 $('mute').setAttribute('aria-label',Number(n)?'كتم الصوت':'تشغيل الصوت')
}
setVolume(localStorage.moonVolume??65)
$('mute').onclick=()=>setVolume(Number($('volume').value)?0:65)
$('volume').oninput=e=>setVolume(e.target.value)
document.addEventListener('click',e=>{
 unlock()
 const button=e.target.closest('button')
 if(!button)return
 sound('tap')
 if(button.dataset.action)run(button.dataset.action,button.getBoundingClientRect())
})
document.addEventListener('pointermove',e=>{
 const el=e.target.closest('.tile:enabled')
 if(!el)return
 const box=el.getBoundingClientRect(),x=(e.clientX-box.left)/box.width,y=(e.clientY-box.top)/box.height
 const d=el.querySelector('.disc')
 d.style.transform='rotateY('+(x-.5)*32+'deg) rotateX('+(y-.5)*-30+'deg)'
 d.style.setProperty('--shine',x*100+'%')
})
document.addEventListener('pointerout',e=>{
 const el=e.target.closest('.tile')
 if(el&&!el.contains(e.relatedTarget))el.querySelector('.disc').style.transform=''
})
document.addEventListener('pointerover',e=>{
 const el=e.target.closest('.tile:enabled')
 if(el&&!el.contains(e.relatedTarget))sound('tap')
})
lobby()
if(invite==='practice'&&localStorage.moonPractice){
 game=JSON.parse(localStorage.moonPractice)
 draw(project(game,'me'))
}else if(navigator.onLine&&localStorage.moonRoom&&(!invite||invite===localStorage.moonRoom))run('auto')
