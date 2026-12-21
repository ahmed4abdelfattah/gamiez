import {create,step,view,type,values} from './gold-engine.mjs'
import {goldRoom} from './gold-room.mjs'
import {pilot,verifiedGold} from './gold-pilot.mjs'
import {icon,names,tint,scenery} from './gold-art.js'

const $=id=>document.getElementById(id)
const app=$('app'), guide=$('guide')
const codePattern=/^[1-9]\d{5}$/
const ar=()=>document.documentElement.lang==='ar'
const t=(a,b)=>ar()?a:b
const title=()=>t('دار الدهب','Gold House')
const label=i=>names[i][ar()?0:1]
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const money=n=>n.toLocaleString('en-US')
let v=null,local=null,chosen=[],busy=false,offset=0,clock
let audio,sound=localStorage.goldSound!=='off',bridge,onlineLoading
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
const aiNames=[['نور','Noor'],['رامي','Rami'],['سلمى','Salma'],['زيد','Zaid'],['ليلى','Layla']]
const who=i=>v.players[i].bot?aiNames[Number(v.players[i].name.split(' ')[1])-1][ar()?0:1]:esc(v.players[i].name)
const me=()=>t('أنت','You')
const player=i=>i===v.me?me():who(i)
const btn=(cmd,text,cls='',off=false)=>`<button type="button" data-do="${cmd}" class="${cls}" ${off?'disabled':''}>${text}</button>`
const badge=txt=>`<span class="badge">${txt}</span>`
const back=()=>`<span class="card back">${icon(-1)}</span>`
const action=k=>({
 pair:t('كوّن مجموعة','Build set'),take:t('ضم من الرمي','Pair with discard'),upgrade:t('طوّر','Upgrade'),
 raid:t('حوّش','Challenge'),discard:t('ارمِ','Discard'),end:t('أنهي الدور','End turn'),
 counter:t('صدّ الهجوم','Counter'),pass:t('استسلم','Surrender')
})[k]

function card(c,idx=null){
 const i=type(c),tag=idx===null?'span':'button',picked=chosen.includes(c)
 const possible=v?.options.some(m=>m.cards.includes(c) && chosen.every(x=>m.cards.includes(x)))
 const useful=possible && v.options.some(m=>m.kind!=='discard' && m.cards.includes(c) && chosen.every(x=>m.cards.includes(x)))
 const attrs=idx===null?'':`data-do="pick" data-id="${c}" aria-pressed="${picked}" ${possible||picked?'':'disabled'}`
 return `<${tag} class="card ${useful?'useful':''} ${picked?'picked':''} ${i>=10?'wild':''}" ${attrs} style="--t:${tint(i)};--i:${idx??0}">
 <b dir="ltr">${values[i]}</b>${icon(i)}<strong>${label(i)}</strong><i>${i>=10?'✦':'◆'}</i></${tag}>`
}
function notify(text){
 $('toast').textContent=text
 clearTimeout(notify.id)
 notify.id=setTimeout(()=>$('toast').textContent='',4200)
}
function header(){
 $('nav').classList.toggle('verified',!!v&&!local&&verifiedGold)
 if(v&&!local&&verifiedGold){
  const photo=window.GamiezAuth.photoURL?.()
  $('nav').innerHTML=`<a href="index.html" aria-label="العابنا"><img src="icon-192.png" alt=""></a>
   <b>${title()}</b><span id="gold-link" role="status"></span>
   ${photo?`<img src="${esc(photo)}" alt="${me()}" referrerpolicy="no-referrer">`:'<span aria-label="لاعب">👤</span>'}
   ${btn('leave',t('خروج','Exit'))}<button data-do="options" aria-label="${t('الخيارات','Options')}">⋯</button>`
  connection()
  return
 }

 $('nav').innerHTML=`<a class="brand" href="index.html">${icon(-1)} <span>${t('العابنا','Games')}</span></a>
 <div>${v?btn('leave',t('خروج','Exit')):''}${btn('help',t('القواعد','Rules'))}
 ${btn('sound',sound?t('صوت ✓','Sound ✓'):t('صامت','Muted'))}${btn('lang',t('EN','عربي'))}</div>`
}
function language(lang){
 document.documentElement.lang=lang
 document.documentElement.dir=lang==='ar'?'rtl':'ltr'
 localStorage.goldLang=lang
}
function intro(){
 const code=location.hash.slice(1)
 const resume=localStorage.goldRoom
 app.innerHTML=`<div class="landing">
   <section class="poster"><div class="showcase">${card(5)}${card(7)}${card(11)}</div>
   <div class="eyebrow">✦　${t('٢ – ٦ لاعبين','2 – 6 PLAYERS')}　✦</div>
   <h1>${title()}</h1><p>${t('اجمع الثروة، احمي مجموعاتك، وحوّش من صحابك.','Build your fortune. Protect your sets. Challenge your friends.')}</p></section>
   <section class="panel lobby">
   <h2>${t('طاولة جديدة','Take a seat')}</h2>
   <label>${t('اسم اللاعب','Player name')}<input id="nickname" maxlength="18" autocomplete="nickname" placeholder="${t('اسمك','Your name')}" value="${esc(localStorage.goldName||'')}"></label>
   ${btn('create',t('اعمل طاولة أونلاين','Create online room'),'gold wide')}
   <form id="join"><input id="code" maxlength="6" pattern="[1-9][0-9]{5}" required inputmode="numeric" dir="ltr" aria-label="${t('كود الطاولة','Room code')}" placeholder="${t('كود الطاولة','Room code')}" value="${codePattern.test(code)?code:''}"><button class="teal">${t('انضم','Join')}</button></form>
   ${codePattern.test(resume)?btn('resume',t('ارجع لطاولتك','Rejoin')+' · '+resume,'wide'):''}
   <small>${t('العب أونلاين بجوجل أو كضيف','Play online with Google or as a guest')}</small>
   <div class="divider">${t('أو','OR')}</div>
   ${btn('practice',t('تدريب مع الكمبيوتر','Practice with bots'),'wide')}
   ${localStorage.goldPractice?btn('continue',t('كمّل التدريب','Resume practice'),'teal wide'):''}
   <div class="status" id="status" role="status"></div></section></div>`
 $('join').onsubmit=e=>{e.preventDefault();run('join')}
 $('nickname').oninput=e=>localStorage.goldName=e.target.value
}
function lobby(){
 const host=v.host??(v.me===0),bots=v.players.filter(p=>p.bot).length
 app.innerHTML=`<section class="panel waiting"><div class="eyebrow">${title()} · ${local?t('تدريب','Practice'):t('كود الطاولة','Room code')}</div>
 ${local?'':`<div class="room"><strong dir="ltr">${v.code}</strong>${btn('invite',t('دعوة','Invite'),'teal')}</div>`}
 <div class="modes">${['Basic','Pro'].map((name,i)=>btn('mode',t(i?'محترف':'أساسي',name),v.pro===!!i?'gold':'',!host||v.pro===!!i)).join('')}</div>
 <p>${v.pro?t('٦ كروت · حركتين · تطوير ودهب مضاعف','6 cards · Two actions · Upgrades and double Gold'):t('٥ كروت · حركة واحدة في الدور','5 cards · One action per turn')}</p>
 ${local||!verifiedGold?'':'<p>'+ (bots?t('تدريب مع بوتات · بدون ترتيب','Training · unranked'):t('🏅 ترتيب موثّق · لاعبين حقيقيين بس','Verified · humans only'))+'</p>'}
 <div class="seats">${Array.from({length:6},(_,i)=>v.players[i]?`<div class="seat"><b>${i+1}</b> ${who(i)} ${v.ready?.[i]&&!v.players[i].bot?'✓':''} ${v.players[i].online===false?'○ '+t('غير متصل','Offline'):''} ${i===v.me?' · '+me():''} <small>${!i?t('الموزّع','Dealer'):v.players[i].bot?t('كمبيوتر','Bot'):''}</small></div>`:`<div class="seat empty">${t('متاح','Open')}</div>`).join('')}</div>
 ${v.ready?'<p>'+t('تأكيد كل لاعب صالح ٣ دقايق. لو التشكيل أو الوضع اتغيّر، أكّد تاني.','Each confirmation lasts 3 minutes. Confirm again after roster or mode changes.')+'</p>':''}
 ${v.ready&&!host?btn('ready',v.ready[v.me]?t('✓ جدّد التأكيد','Renew confirmation'):t('أنا جاهز','Ready'),'wide gold'):''}
 ${host?`<div class="row">${btn('bot',t('+ لاعب آلي','+ Add bot'),'teal',v.players.length>=6)}${btn('remove',t('− إزالة','− Remove bot'),'',!bots)}</div>
 ${btn('start',t('وزّع الكروت','Deal cards'),'wide gold',v.players.length<2||v.ready?.includes(false))}`:`<p>${t('مستنيين الموزّع يبدأ…','Waiting for the dealer…')}</p>`}
 <div class="status" id="status" role="status"></div></section>`
}
function stack(p,i){
 const n=p.sets.length
 return `<div class="stack" id="stack${i}" style="--gap:${Math.min(7,44/Math.max(n,1))}px">
 ${p.sets.map((set,j)=>`<span style="--depth:${n-1-j};--rot:${j%2?90:0}deg">${card(set.face)}</span>`).join('')}
 ${n?`<small title="${t('أول مجموعة محمية','First set protected')}"><svg width="12" height="14" viewBox="0 0 14 16"><path d="M7 1 13 3V8Q13 12 7 15Q1 12 1 8V3Z" fill="#ffda85"/></svg> ×${n}</small>`:'＋'}</div>`
}
function opponent(p,i){
 const target=v.duel?.target===i
 const exposed=chosen.length===1 && v.options.some(m=>m.kind==='raid' && m.target===i && m.cards[0]===chosen[0])
 return `<article class="rival ${v.active===i?'active':''} ${target||exposed?'target':''}">
 <b>${i===v.dealer?'♛ ':''}${who(i)}${p.online===false&&!v.localOffline?'<small> · '+t('غير متصل','Offline')+'</small>':''}</b>
 <div class="mini" id="seat${i}">${Array.from({length:p.count},back).join('')} <small>×${p.count}</small></div>
 ${stack(p,i)}</article>`
}
function logText(e){
 const name=player(e.by)
 const noun=e.cards.length?label(type(e.cards[0])):''
 const text={
  deal:t('بدأ الجولة','opened the game'),pair:t('كوّن مجموعة','built a set'),take:t('ضم من الرمي','paired with discard'),
  discard:t('رمى','discarded')+' '+noun,upgrade:t('طوّر مجموعة','upgraded a set'),
  raid:t('تحدّى','challenged')+' '+(e.target!=null?player(e.target):''),
  claim:t('كسب المجموعة','claimed the set'),counter:t('ردّ بـ','countered with')+' '+e.cards.map(c=>label(type(c))).join(' + '),
  pass:t('استسلم','surrendered'),end:t('أنهى الدور','ended turn')
 }
 return e.kind==='over'?t('انتهت اللعبة','Game over'):name+' · '+text[e.kind]
}
function board(){
 const total=v.players.length, p=v.players[v.me]
 const rivals=Array.from({length:total-1},(_,n)=>(v.me+1+n)%total)
 const d=v.duel
 app.innerHTML=`<div class="board ${d?'dueling':''}">
 <div class="row meta">${badge(v.pro?t('محترف','Pro'):t('أساسي','Basic'))}<strong>${title()}</strong>${badge(local?t('تدريب','Practice'):v.code)}</div>
 <div class="rivals" dir="rtl">${rivals.map(i=>opponent(v.players[i],i)).join('')}</div>
 <div class="felt">
 <div class="piles"><div class="pile"><div id="stock">${v.stock?back():''}</div><small>${t('السحب','Draw')} · ${v.stock}</small></div>
 <div class="pile"><div id="discard">${v.discard!=null?card(v.discard):''}</div><small>${t('الرمي','Discard')}</small></div></div>
 ${d?`<div id="clash"><strong>${t('تحويش!','DUEL!')}</strong><div>${card(d.face)}${card(v.log[0].cards[0]??d.face)}</div>
 <b>${player(v.turn)} × ${player(d.target)} · ${d.size} ${t('كروت','cards')}</b></div>`:''}
 </div>
 <div class="local"><div class="bank">${stack(p,v.me)}<b>${t('ثروتك','Your vault')}</b></div>
 <div class="turn"><div class="row"><strong>${v.active===v.me?t('دورك','Your turn'):t('دور ','Playing · ')+who(v.active)}</strong><span id="timer" dir="ltr"></span></div>
 <progress id="time" max="${d?20:35}" value="35"></progress>
 <small>${d?(d.double?t('كارتين مطابقين أو فضة، أو دهب واحد','Two matching or Silver cards, or one Gold'):t('رد بكارت مطابق أو ثمينة','Counter with a match or wild')):v.pro?(v.used?t('الحركة التانية اختيارية','Optional second action'):t('الحركة الأولى','First action')):t('حركة واحدة','One action')}</small></div></div>
 <div id="hand" dir="ltr"></div><div id="controls"></div>
 <details id="history"><summary>${t('السجل','Log')}　·　${logText(v.log[0])}</summary>${v.log.slice(1).map(e=>`<p>${logText(e)}</p>`).join('')}</details></div>`
 hand()
 tick()
}
function hand(){
 const list=v.hand
 $('hand').style.setProperty('--mid',(list.length-1)/2)
 $('hand').innerHTML=list.map((c,i)=>card(c,i)).join('')
 const options=v.options.filter(m=>m.cards.length===chosen.length && chosen.every(c=>m.cards.includes(c)))
 const isMyTurn=v.active===v.me
 const hint=isMyTurn?(chosen.length?t('اختار حركة أو كارت تاني','Choose an action or another card'):t('اختار كارت · المضيء له حركة خاصة','Pick a card · Glowing cards have extra moves')):t('مستنيين حركة اللاعب…','Waiting for a play…')
 $('controls').innerHTML=(options.length&&chosen.length?'':`<small>${hint}</small>`)+options.map(m=>
  btn('move-'+v.options.indexOf(m),action(m.kind)+(m.kind==='raid'?' · '+who(m.target):''),['discard','pass','end'].includes(m.kind)?'':'gold')).join('')+(chosen.length?btn('clear','×'):'')
}
function scores(){
 const ranking=v.players.map((p,i)=>({...p,i})).sort((a,b)=>b.total-a.total)
 app.innerHTML=`<section class="panel results"><div class="crown">♛</div>
 <h1>${ranking.filter(p=>p.total===ranking[0].total).map(p=>who(p.i)).join(' + ')}</h1><p>${t('أعلى ثروة','Highest fortune')}</p>
 ${ranking.map((p,i)=>`<details ${i?'':'open'}><summary>${who(p.i)}<strong dir="ltr" data-total="${p.total}">0</strong></summary>
 ${p.tally.map((n,k)=>n?`<div class="line"><span style="color:${tint(k)}">${icon(k)}</span>${label(k)}<b dir="ltr">${n} × ${values[k]} = ${n*values[k]}</b></div>`:'').join('')||'—'}</details>`).join('')}
 ${(v.host??(v.me===0))?btn('again',t('العب تاني','Play again'),'gold wide'):t('في انتظار الموزّع','Waiting for dealer')}
 ${btn('leave',t('خروج','Exit'),'wide')}</section>`
 const start=performance.now()
 function count(now){
  const f=reduced.matches?1:Math.min(1,(now-start)/1100)
  document.querySelectorAll('[data-total]').forEach(el=>el.textContent=money(Math.round(el.dataset.total*f)))
  if(f<1) requestAnimationFrame(count)
 }
 requestAnimationFrame(count)
}
function render(){
 header()
 if(!v) intro()
 else if(v.phase==='lobby') lobby()
 else if(v.phase==='over') scores()
 else board()
}

function rules(){
 const sections=[
  [t('هدفك','Goal'),t('اجمع أعلى قيمة في مجموعاتك. الموزّع عليه تاج، واللي على يمينه بيبدأ. أول مجموعة محمية دايمًا.','Collect the most wealth. Play starts to the crowned dealer’s right. Your first set is always protected.')],
  [t('أساسي','Basic'),t('٥ كروت وحركة واحدة. اختار اتنين من نفس السلعة، أو سلعة مع فضة أو دهب. ممكن تضم سلعة مع كارت الرمي لو مطابق أو ثمين. مينفعش تجمع ثمينتين. أو ارمي كارت.','Five cards, one action. Pair two identical assets, or an asset and a wild. Pair a held asset with a matching or wild discard. Two wilds never form a set. You can always discard instead.')],
  [t('التحويش','Challenges'),t('لازم تكون عندك مجموعة. اختار كارت مطابق لآخر مجموعة مكشوفة عند خصمك أو ثمينة واضغط حوّش. ردوا بالتبادل. لو استسلمت أو معندكش رد، الخصم ياخد المجموعة وكل كروت المواجهة.','Own a set first. Pick a matching card or wild to challenge a rival’s exposed set. Alternate counters until someone passes or runs out of valid cards. The winner takes the whole pile.')],
  [t('محترف','Pro'),t('٦ كروت وحركتين. ممكن تنهي دورك بعد أول حركة. الرمي الأول يسحب كارت فورًا. طوّر مجموعتك العليا بسلعة مطابقة. لو خسرت متهاجمش نفس اللاعب تاني في نفس الدور. الدهب محتاج رد بكارتين مطابقين أو فضة بأي خليط، أو دهب تاني.','Six cards, up to two actions. End early after one. Discard first for an instant draw. Upgrade your top set with a matching asset. No retry against the same rival after losing. Answer Gold with two matching assets or Silvers in any combination, or another Gold.')],
  [t('الوقت والنهاية','Timer & scoring'),t('٣٥ ثانية للحركة و٢٠ للرد. الوقت لو خلص هترمي تلقائي أو تنهي الدور أو تستسلم في التحويش. بنكمّل إيدك وإيد المدافع بعد الدور. بعد نفاد السحب العبوا لحد آخر كارت.','35 seconds per action, 20 to counter. Timeout discards, ends an optional action or surrenders. Hands refill after the turn, including defenders. When the deck runs out, play every remaining card. Only banked cards score.')]
 ]
 guide.innerHTML=btn('close','×','close')+`<h2>${title()}</h2>`+sections.map(([a,b])=>`<h3>${a}</h3><p>${b}</p>`).join('')
 guide.showModal()
}

function soundFx(kind){
 if(!audio||!sound)return
 const notes={deal:[530,760],claim:[392,523,784],counter:[133,66],raid:[220,98],over:[392,493,587,784,988,1174],pair:[170,350],discard:[270]}
 ;(notes[kind]||[440]).forEach((f,i)=>{
  const osc=audio.createOscillator(),g=audio.createGain(),at=audio.currentTime+i*(kind==='over'?.12:.05)
  osc.type=kind==='deal'?'triangle':'sine'
  osc.frequency.setValueAtTime(f,at)
  if(kind!=='over')osc.frequency.exponentialRampToValueAtTime(f*.52,at+.1)
  g.gain.setValueAtTime(.08,at)
  g.gain.exponentialRampToValueAtTime(.0001,at+(kind==='over'?.52:.16))
  osc.connect(g).connect(audio.destination)
  osc.start(at);osc.stop(at+.55)
 })
}
function center(el){
 const r=el?.getBoundingClientRect()
 return r?[r.x+r.width/2,r.y+r.height/2]:[innerWidth/2,innerHeight/2]
}
function points(){
 const coords={}
 for(const el of document.querySelectorAll('.stack,.mini,#stock,#discard,#clash,#hand,.felt'))coords[el.id||'felt']=center(el)
 for(const el of document.querySelectorAll('#hand button'))coords['card'+el.dataset.id]=center(el)
 return coords
}
function fly(html,from,to,delay=0,rotation=0,flip=false,duration=460){
 if(!from||!to)return
 const el=document.createElement('div')
 el.className='flight'
 el.innerHTML=html
 if(flip){
  el.classList.add('flip')
  el.insertAdjacentHTML('beforeend',back())
 }
 $('fx').append(el)
 const pos=(x,y,r,scale,angle=0)=>`translate(${x}px,${y}px) translate(-50%,-50%) perspective(500px) rotate(${r}deg) rotateY(${angle}deg) scale(${scale})`
 const [x,y]=from,[a,b]=to
 el.animate([
  {transform:pos(x,y,-12,.7,flip?180:0),opacity:0},
  {transform:pos((x+a)*.5,(y+b)*.5-62,9,1.17,flip?90:0),opacity:1,offset:.43},
  {transform:pos(a,b,rotation,1.12),offset:.84},
  {transform:pos(a,b,rotation,.92)}
 ],{duration,delay,easing:'cubic-bezier(.22,.7,.3,1)',fill:'backwards'}).finished.then(()=>el.remove())
}
function burst(point,delay){
 if(!point)return
 for(let i=0;i<18;i++){
  const el=document.createElement('i')
  el.className='spark'
  $('fx').append(el)
  const angle=i*2.4,r=25+Math.random()*63
  const start=`translate(${point[0]}px,${point[1]}px)`
  el.animate([{transform:start,opacity:0},{opacity:1,offset:.2},{transform:start+` translate(${r*Math.cos(angle)}px,${r*Math.sin(angle)}px) scale(.05)`,opacity:0}],{duration:600,delay,fill:'backwards'}).finished.then(()=>el.remove())
 }
}
function motion(old,before){
 if(!v.events.length)return
 if(reduced.matches){
  v.events.forEach(e=>soundFx(e.kind))
  return
 }
 const end=points(),mid=end.clash||before.clash||end.felt||center(app)
 const origin=(i,c)=>i===v.me?before['card'+c]||before.hand:before['seat'+i]
 const pile=(cs)=>sortedFace(cs).map(c=>card(c)).join('')
 const sortedFace=cs=>[...cs].sort((a,b)=>type(b)-type(a))
 for(const e of v.events){
  const {kind,by,cards,target}=e,stack=end['stack'+by],rot=((v.players[by].sets.length-1)%2)*90
  soundFx(kind)
  if(kind==='deal'){
   for(let n=0;n<v.players.length*(v.pro?6:5);n++){
    const seat=(v.turn+n)%v.players.length,k=Math.floor(n/v.players.length)
    const own=seat===v.me,delay=n*52
    const dest=own?end['card'+v.hand[k]]:end['seat'+seat]
    fly(own?card(v.hand[k]):back(),end.stock,dest,delay,own?0:18,own)
    const el=own?$('hand').children[k]:$('seat'+seat)?.children[k]
    el?.animate([{opacity:0},{opacity:1}],{duration:120,delay:delay+310,fill:'backwards'})
    if(own)setTimeout(()=>soundFx('deal'),delay)
   }
  } else if(kind==='discard'){
   $('discard')?.animate([{opacity:0},{opacity:1}],{delay:325,duration:120,fill:'backwards'})
   fly(card(cards[0]),origin(by,cards[0]),end.discard,0,Math.random()*18-9)
  } else if(['pair','take','upgrade'].includes(kind)){
   const cs=kind==='take'?[...cards,old.discard]:cards
   const meet=[mid[0],(mid[1]+stack[1])/2]
   cs.forEach((c,i)=>fly(card(c),kind==='take'&&i?before.discard:origin(by,c),meet,i*30,0,false,310))
   fly(pile(cs),meet,stack,250,rot)
   if(kind!=='upgrade')$('stack'+by)?.lastElementChild?.previousElementSibling?.animate([{opacity:0},{opacity:1}],{delay:540,duration:140,fill:'backwards'})
   burst(stack,580)
  } else if(['raid','counter'].includes(kind)){
   if(kind==='raid'){
    if(!v.duel){
     const flash=document.createElement('div')
     flash.className='duelFlash'
     flash.textContent=t('تحويش!','DUEL!')
     $('fx').append(flash)
     setTimeout(()=>flash.remove(),860)
    }
    const exposed=old.players[target].sets.at(-1)
    fly(back()+card(exposed.face),before['stack'+target],mid)
   }
   cards.forEach((c,i)=>fly(card(c),origin(by,c),mid,i*65,10))
   const felt=document.querySelector('.felt')
   felt?.animate([{transform:'translateX(-4px)',filter:'brightness(2)'},{transform:'translateX(5px)'},{transform:'none',filter:'brightness(1)'}],{delay:330,duration:220})
  } else if(kind==='claim'){
   $('stack'+by)?.lastElementChild?.previousElementSibling?.animate([{opacity:0},{opacity:1}],{delay:750,duration:150,fill:'backwards'})
   fly(back()+back()+card(cards[0]),mid,stack,390,rot,false,550)
   burst(stack,850)
  } else if(kind==='over') burst(center(document.querySelector('.crown')),100)
 }
 if(old.phase==='play'&&v.phase==='play'){
  v.hand.filter(c=>!old.hand.includes(c)).forEach((c,i)=>{
   const target=$('hand').children[v.hand.indexOf(c)]
   target.animate([{opacity:0},{opacity:1}],{duration:125,delay:795+i*80,fill:'backwards'})
   fly(card(c),before.stock,end['card'+c],490+i*80,0,true)
  })
  v.players.forEach((p,i)=>{
   if(i===v.me)return
   const spent=v.events.filter(e=>e.by===i).reduce((n,e)=>n+(['claim','over'].includes(e.kind)?0:e.cards.length),0)
   for(let k=0;k<p.count-old.players[i].count+spent;k++) fly(back(),before.stock,end['seat'+i],480+k*70)
  })
 }
}

function update(next){
 if(v && next.instance===v.instance && next.rev<v.rev)return
 if(v && next.instance===v.instance && next.rev===v.rev){
  if(JSON.stringify(v.ready)===JSON.stringify(next.ready)&&next.host===v.host && v.localOffline===next.localOffline && v.players.every((p,i)=>p.online===next.players[i].online))return
  v=next
  render()
  return
 }
 const before=points(),old=v,historyOpen=$('history')?.open
 v=next
 chosen=[]
 if(local){
  localStorage.goldPractice=JSON.stringify(local)
  clearTimeout(clock)
  if(v.deadline)clock=setTimeout(()=>{
   step(local,null,{kind:'tick',rev:v.rev},Math.max(Date.now(),v.deadline))
   update(view(local,'practice'))
  },Math.max(0,v.deadline-Date.now())+15)
 } else {
  offset=v.now-Date.now()
  localStorage.goldRoom=v.code
  history.replaceState(null,'','#'+v.code)
 }
 render()
 if(historyOpen&&$('history'))$('history').open=true
 if(old&&old.instance===v.instance&&v.rev===old.rev+1)motion(old,before)
 if(old?.phase!==v.phase)window.scrollTo(0,0)
}
function connection(){
 const el=$('gold-link')
 if(!el)return
 const ok=window.GamiezFirebase.isConnected()
 if(el.dataset.online===String(ok))return
 el.dataset.online=String(ok)
 el.textContent=ok?'●':'○'
 el.title=ok?t('متصل','Online'):t('الاتصال بالقعدة اتقطع','Room disconnected')
 el.setAttribute('aria-label',el.title)
 el.style.color=ok?'#53e8c0':'#ff765c'
}
function tick(){
 connection()
 if(!$('timer'))return
 const secs=Math.max(0,Math.ceil((v.deadline-Date.now()-offset)/1000))
 $('timer').textContent=secs+'s'
 $('time').value=secs
 $('time').classList.toggle('low',secs<=6)
}
setInterval(tick,250)
function message(code){
 const translations={
  signin:t('ادخل بجوجل أو كضيف للعب أونلاين','Use Google or guest sign-in'),
  network:t('الاتصال اتقطع. مكانك محفوظ، جرّب تاني.','Offline. Your seat is saved. Retry.'),
  legacy:t('القعدة دي من نسخة قديمة. اعمل قعدة جديدة.','Older room version. Create another table.'),
  changed:t('القعدة اتغيّرت أو فيه لاعب مش متصل. راجعوا التشكيل وأكّدوا تاني.','Lobby changed or a player is offline. Confirm again.'),
  service:t('اتأكد إن كل اللاعبين متصلين وجدّدوا تأكيدهم، أو جرّب تاني لو الخدمة مش متاحة.','Game service unavailable or a player is connecting. Retry.'),
  missing:t('الطاولة مش موجودة أو انتهت','Room unavailable or expired'),
  started:t('اللعبة بدأت بالفعل','Game already started'),
  full:t('الطاولة كاملة','Room full'),
  stale:t('الدور اتغيّر. بنحدّث الطاولة','Turn changed. Refreshing table'),
  illegal:t('الحركة دي غير متاحة','That move is unavailable'),
  collision:t('جرّب تعمل طاولة تانية','Try creating again')
 }
 return translations[code]||t('خدمة اللعب مش متاحة. جرّب تاني أو العب تدريب.','Online service unavailable. Retry or play a practice game.')
}
function status(text){
 if($('status'))$('status').textContent=text
 else notify(text)
}
async function loadOnline(){
 // No Firebase downloads, login prompts or connection for offline practice.
 const sdk='https://www.gstatic.com/firebasejs/9.23.0/firebase-'
 const scripts=['app','database','auth'].map(part=>sdk+part+'-compat.js')
 for(const file of ['firebase-config','firebase-helpers','firebase-realtime-engine','firebase-core','gamiez-auth','game-room-bridge']){
  scripts.push('js/'+file+'.js')
 }
 if(verifiedGold)scripts.push('js/marsad-config.js','https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/dist/umd/supabase.js')
 for(const src of scripts){
  if([...document.scripts].some(s=>s.getAttribute('src')===src&&s.dataset.ready))continue
  const script=document.createElement('script')
  script.src=src
  await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('service')),15000)
   script.onload=()=>{clearTimeout(timer);script.dataset.ready='1';resolve()}
   script.onerror=()=>{clearTimeout(timer);reject(Error('service'))}
   document.head.append(script)
  })
 }
 await window.GamiezAuth.whenReady()
 const handlers={notice:status,
  update,
  exit:()=>home(v?.phase==='play'),
  error:async reason=>{
   if(bridge.getRoomCode())await bridge.leaveRoom()
   status(message(reason))
  }
 }
 return verifiedGold?pilot(handlers):window.GamiezRoomBridge.create(goldRoom(handlers))
}

async function connect(kind,name,code){
 if(!navigator.onLine)throw Error('network')
 const loading=setTimeout(()=>{$('gameLoading').hidden=false},700)
 try{
  onlineLoading??=loadOnline().catch(err=>{onlineLoading=null;throw err})
  bridge=await onlineLoading
  await bridge.init()
  if(kind==='auto'){
   if(window.GamiezAuth.isSignedIn())await bridge.joinRoom({roomCode:localStorage.goldRoom,
    playerName:window.GamiezAuth.displayName()||'لاعب',reconnectOnly:true})
   return
  }
  const playerName=name||window.GamiezAuth.displayName()||t('لاعب','Player')
  if(kind==='create')await bridge.createRoom({playerName})
  else {
   if(!codePattern.test(code))throw Error('missing')
   await bridge.joinRoom({roomCode:code,playerName,reconnectOnly:kind==='resume'})
  }
 }finally{
  clearTimeout(loading)
  $('gameLoading').hidden=true
 }
}
function home(keepRoom=false){
 clearTimeout(clock)
 if(!local&&!keepRoom)delete localStorage.goldRoom
 v=null;local=null;offset=0;chosen=[]
 history.replaceState(null,'',location.pathname)
 render()
}
async function run(kind){
 if(busy)return
 if(kind==='options'){
  guide.innerHTML=`<div class="gold-menu">${btn('help',t('القواعد','Rules'))}
   ${btn('sound',sound?t('صوت ✓','Sound ✓'):t('صامت','Muted'))}
   ${btn('lang',t('EN','عربي'))}<a href="leaderboard.html">🏅 ${t('لوحة الشرف','Leaderboard')}</a>
   ${btn('close',t('رجوع','Back'))}</div>`
  return guide.showModal()
 }
 if(guide.open&&['help','sound','lang'].includes(kind))guide.close()
 if(kind==='help')return rules()
 if(kind==='close')return guide.close()
 if(kind==='sound'){
  sound=!sound;localStorage.goldSound=sound?'on':'off'
  header();soundFx('pair');return
 }
 if(kind==='lang'){
  language(ar()?'en':'ar')
  const code=$('code')?.value
  render()
  if(code)$('code').value=code
  return
 }
 if(kind==='invite'){
  const url=location.href
  try{
   if(navigator.share)await navigator.share({title:title(),url})
   else {await navigator.clipboard.writeText(url);notify(t('اتنسخ اللينك','Link copied'))}
  }catch(e){if(e.name!=='AbortError')prompt(title(),url)}
  return
 }
 if(kind==='clear'){chosen=[];hand();return}
 if(kind==='leave' && v.phase==='play' && !confirm(t('تخرج؟ تقدر ترجع تاني.','Leave the table? You can rejoin.')))return
 busy=true
 try {
  if(!v){
   const name=$('nickname').value.trim()
   if(kind==='practice'||kind==='continue'){
    local=kind==='continue'?JSON.parse(localStorage.goldPractice):create('practice',name||t('لاعب','Player'))
    if(kind==='practice')step(local,'practice',{kind:'bot',rev:0})
    update(view(local,'practice'))
    return
   }
   const code=kind==='resume'?localStorage.goldRoom:$('code').value
   await connect(kind,name,code)
   return
  }
  if(kind==='leave'){
   if(local)home()
   else {
    if(v.phase==='lobby' && !v.host)await bridge.send({type:'leave'},{dedupeScope:'unique'})
    await bridge.leaveRoom()
   }
   return
  }
  const move=kind.startsWith('move-')?v.options[Number(kind.slice(5))]:{kind}
  const cmd={...move,rev:v.rev}
  if(local){
   step(local,'practice',cmd)
   update(view(local,'practice'))
  } else {
   await bridge.send({type:'gold',...cmd},{dedupeScope:'unique'})
  }
 }catch(err){
  status(err.code==='auth/cancelled-by-user'?message('signin'):message(err.message))
 }
 finally{busy=false}
}
document.addEventListener('click',event=>{
 const button=event.target.closest('button[data-do]')
 if(!button || busy)return
 if((sound||button.dataset.do==='sound')&&window.AudioContext){
  audio??=new AudioContext()
  if(audio.state==='suspended')audio.resume()
 }
 if(button.dataset.do==='pick'){
  const id=Number(button.dataset.id)
  chosen=chosen.includes(id)?chosen.filter(x=>x!==id):[...chosen,id]
  soundFx('deal')
  hand()
 } else run(button.dataset.do)
})
$('sky').innerHTML=scenery()
language(localStorage.goldLang||'ar')
render()

$('gameLoading').hidden=true
if(navigator.onLine && codePattern.test(localStorage.goldRoom) &&
   location.hash==='#'+localStorage.goldRoom)run('auto')
