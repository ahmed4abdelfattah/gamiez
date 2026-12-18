'use strict';
let picker=null, submitting=false, retryTimer, catalogueOpen=false;
const expandedInfo=new Set();
const xRow=(...kids)=>el('div',{class:'x-row'},kids);
function clearChoice() {
  clearTimeout(retryTimer);
  picker=null;
  submitting=false;
}
function commit(a) {
  if (submitting) return;
  submitting=true;
  for (const b of document.querySelectorAll('#view button')) b.disabled=true;
  const recover=()=>{
    if (!submitting) return;
    clearChoice();
    if (V) render();
    FB.UI.toast('راجع الاتصال وحالة الدور قبل ما تحاول تاني','warn');
  };
  retryTimer=setTimeout(recover,6000);
  send(a).catch(recover);
}
function cardGuide(k) {
  const [,name,,,desc,example]=P10[k];
  const timing=({
    mirror:'وقت الهجوم عليك، قبل انتهاء الـ٦ ثواني. ما ينفعش تعكس هجوم اتعكس.',
    shield:'وقت الهجوم عليك خلال ٦ ثواني. بيلغي الهجوم حتى لو اتعكس.',
    goldWild:'حطّه في مرحلة أو ضيفه على مجموعة. غيّره في دورك بعد السحب.',
    disguise:'اختار الرقم واللون قبل ما تركّب المرحلة. بيتصرف بس لما تنزّل.',
    magnet:'بدل السحب لو فيه مرمي، وبعدها لازم ترمي.',
    genie:'بدل السحب لو فيه كروت متاحة. بعد ١٠ ثواني بنختار عشوائي. بعدها لازم ترمي.'
  })[k] || 'بعد السحب بدل الرمي، وبيخلص دورك.';
  const d=el('details',{class:'x-guide'},el('summary',{},'ⓘ شرح '+name),
    P_(desc),P_(timing),P_(attacks.has(k)?'على لاعب متصل غيرك. يقدر يصد بالدرع أو يعكس بالمراية.':'مش هجوم مباشر على لاعب.'),
    P_('مثال · '+example),P_('لو فضل في إيدك · '+(rareKeys.has(k)?25:15)+' نقطة جزاء'));
  d.open=expandedInfo.has(k);
  d.ontoggle=()=>{if (d.isConnected) d.open?expandedInfo.add(k):expandedInfo.delete(k);};
  return d;
}
function gallery() {
  return el('div',{class:'x-gallery'},[false,true].map(isRare=>[
    T('h3',isRare?'👑 الكروت النادرة':'⚡ كروت الأكشن'),
    Object.keys(P10).filter(k=>rareKeys.has(k)===isRare).map(k=>
      el('div',{class:'x-guide-row'},pcard('X:'+k+':1'),cardGuide(k)))
  ]));
}
function settingsPanel(v,n) {
  const s=clampSet(v.set), host=v.isHost, multiplier=n>6?2:1;
  const all=pack({...s,multiplier}), base=all.filter(c=>!xKey(c)).length;
  const rareCount=all.filter(rare).length;
  const change=(mode,cards)=>commit({type:'set',set:{...s,mode,cards:cardCounts(mode,cards)}});
  const tiles=Object.entries(P10).map(([k,d])=>{
    const r=rareKeys.has(k), q=s.cards[k];
    const set=value=>change('custom',{...s.cards,[k]:value});
    const label=d[1];
    const toggle=B(q?'✓ مفعّل':'تفعيل',()=>set(q?0:d[2]),'sm'+(q?' gold':''),!host);
    toggle.setAttribute('role','switch');
    toggle.setAttribute('aria-checked',String(!!q));
    toggle.setAttribute('aria-label',label);
    return el('article',{class:'x-tile'+(q?' enabled':''),'data-key':k},
      el('div',{class:'x-summary'},pcard('X:'+k+':1'),el('div',{},T('b',label),T('small',r?'👑 نادر':'عادي'),P_(d[4]))),
      xRow(toggle, !r && host && B('−',()=>set(q-1),'sm',q<=1),T('b','× '+q,'x-count'),
        !r && host && B('+',()=>set(q+1),'sm',!q || q>=4)),cardGuide(k));
  });
  const list=el('details',{class:'x-settings'},el('summary',{},'🃏 اختيار كروت الأكشن'),
    host && xRow(B('تفعيل الكل',()=>change('custom',cardCounts('chaos')),'sm'),
      B('إلغاء الكل',()=>change('custom',{}),'ghost sm'),B('الإعدادات الافتراضية',()=>change('classic'),'ghost sm')),
    [false,true].map(r=>[T('h3',r?'👑 الكروت النادرة':'⚡ كروت الأكشن'),
      el('div',{class:'x-grid'},tiles.filter(t=>rareKeys.has(t.dataset.key)===r))]));
  list.open=catalogueOpen;
  list.ontoggle=()=>{if(list.isConnected) catalogueOpen=list.open;};
  return el('section',{class:'panel x-config'},T('h3','⚙️ إعدادات اللعب'),
    xRow(['classic','action','chaos'].map(k=>B(modes[k],()=>change(k),'sm'+(s.mode===k?' gold':''),!host))),
    el('div',{class:'x-totals','aria-live':'polite'},T('b','🎮 '+modes[s.mode]),
      T('span','أساسي '+base),T('span','⚡ أكشن '+(all.length-base-rareCount)),T('span','👑 نادر '+rareCount),
      T('b','الإجمالي '+all.length),T('b','📦 رزمة '+(multiplier===2?'مضاعفة ':'')+'×'+multiplier)),
    !host && P_('صاحب الطاولة بس يقدر يغيّر الاختيارات.'),list);
}
function unlockOptions(g) {
  return g.tab.flatMap(gr=>gr.cards.flatMap(x=>g.hand.filter(c=>fitsWild(gr,x,c)).map(c=>({gr,x,c}))));
}
function canUse(g,c,u) {
  const k=xKey(c), available=g.stock+Math.max(0,g.discard.length-1);
  if (!k || g.used || g.pending || g.turn!==g.seat || !g.cfg.cards?.[k]) return false;
  if (g.step==='draw') return k==='magnet'?g.discard.length>0:k==='genie' && available>0;
  if (attacks.has(k)) return g.players.some((p,i)=>canAttack(g,i,p.on)) &&
    (k!=='swap' || g.hand.length>1) && (k!=='bomb' || available>=2);
  switch (k) {
    case 'reverse': return true;
    case 'extra': return !g.extra;
    case 'unlock': return u.done && unlockOptions(g).length>0;
    case 'disguise': return !u.done && g.hand.some(isNat);
    case 'chaos': return g.players.filter((p,i)=>p.n>(i===g.seat?1:0)).length>=2;
    case 'recycle': return g.hand.length>1 && available>0;
    default: return false;
  }
}
function startChoice(c,group) {
  picker={c,group,cards:[]};
  render();
}
function xDialog(title,body,cancel,footer) {
  const sheet=el('section',{class:'sheet x-sheet',role:'dialog','aria-modal':'true','aria-label':title},
    T('h2',title),el('div',{class:'x-scroll'},body),footer,
    cancel && B('إلغاء',()=>{picker=null;render();},'ghost'));
  return el('div',{class:'veil x-overlay'},sheet);
}
function chooseCards(cards,fn,selected=[]) {
  return el('div',{class:'x-cards'},cards.map(c=>pcard(c,selected.includes(c)?'sel':'',()=>fn(c))));
}
function xModal(g) {
  const q=g.pending, i=g.seat;
  const reply=c=>commit({type:'respond',c});
  const timer=()=>T('b','…','x-timer');
  if (q) {
    const left=timer(), title='اختار قبل ما الوقت يخلص';
    if (q.stage==='spy' && q.from===i) return xDialog('👁 إيد '+g.players[q.to].name,chooseCards(g.preview,()=>{}),false,left);
    if (q.stage==='genie' && q.from===i) return xDialog('🧞 اختار كارت واحد',chooseCards(g.preview,reply),false,left);
    if (q.stage==='chaos' && q.seats.includes(i) && !q.locked.includes(i))
      return xDialog('🌀 اختار كارت تبعته للي بعدك',chooseCards(g.hand,reply),false,left);
    if (q.stage!=='defend' || q.to!==i) return null;
    const shield=g.hand.find(c=>xKey(c)==='shield');
    const mirror=!q.reflected && g.hand.find(c=>xKey(c)==='mirror');
    const defense=[P_(g.players[q.from].name+' استخدم '+(P10[q.kind]?.[1] || 'التخطي')+' عليك!'),
      shield && B('🛡 استخدم الدرع',()=>reply(shield),'gold'),
      mirror && (q.kind==='swap' ? [P_('🪞 عشان تعكس التبديل اختار الكارت اللي هتديه'),
        chooseCards(g.hand.filter(c=>c!==mirror),give=>commit({type:'respond',c:mirror,give}))]
        : B('🪞 اعكس الهجوم',()=>reply(mirror),'gold'))];
    return xDialog(title,defense,false,xRow(left,B('تجاهل',()=>commit({type:'respond',pass:true}),'ghost')));
  }
  const d=picker;
  if (!d) return null;
  const c=d.c, k=xKey(c), info=P10[k];
  const use=opts=>commit({type:'use',c,...opts});
  const set=values=>{Object.assign(d,values);render();};
  const colors=fn=>xRow(COLS.map(color=>B(SHAPE[color]+' '+CNAME[color],()=>fn(color),'sm',color===(d.group?d.group.color:col(d.give)))));
  const numbers=fn=>xRow(Array.from({length:12},(_,j)=>B(String(j+1),()=>fn(j+1),'sm',j+1===d.group?.v)));
  const others=g.hand.filter(x=>x!==c);
  let body, footer;
  if (d.group) {
    const assign=opts=>commit({type:'assign',group:d.group.id,...opts});
    const gr=g.tab.find(gr=>gr.id===d.group.id);
    body=[P_('غير التعيين مرة واحدة مع الحفاظ على المجموعة'),
      gr.t==='color'?numbers(value=>assign({value})):colors(color=>assign({color})),
      gr.t==='run' && gr.cards.filter(x=>isW(x.c)&&x.c!==c).map(x=>B('بدّل مع الجوكر مكان '+x.v,()=>assign({other:x.c})))];
  } else if (['swap','disguise'].includes(k) && !d.give) {
    body=[P_(k==='swap'?'اختار الكارت اللي هتبدله':'اختار الرقم اللي هتغيّر لونه'),
      chooseCards(k==='swap'?others:others.filter(isNat),give=>set({give}))];
  } else if (k==='sniper' && !d.number) body=[P_('اختار الرقم اللي هتطلبه'),numbers(number=>set({number}))];
  else if (attacks.has(k)) {
    body=[P_(d.give?'هتدي '+cardName(d.give):d.number?'اطلب رقم '+d.number:'اختار اللاعب اللي هتستهدفه'),
      xRow(g.players.map((p,t)=>t===i?null:B(p.name,()=>use({t,...(d.give?{give:d.give}:{}),...(d.number?{number:d.number}:{})}),'gold',!canAttack(g,t,p.on))))];
  } else if (k==='magnet') body=chooseCards(g.discard.slice(-5).reverse(),pick=>use({pick}));
  else if (k==='recycle') {
    const max=Math.min(3,g.stock+Math.max(0,g.discard.length-1));
    body=[P_('اختار لحد '+max+' كروت'),chooseCards(others,x=>{
      if (d.cards.includes(x)) d.cards=d.cards.filter(y=>y!==x);
      else if (d.cards.length<max) d.cards.push(x);
      render();
    },d.cards)];
    footer=B('بدّل '+d.cards.length+' كارت',()=>use({cards:d.cards}),'gold',!d.cards.length);
  } else if (k==='unlock') body=unlockOptions(g).map(({gr,x,c:give})=>
    B(g.units.find(u=>u.k===gr.uk).name+' · '+specLabel([gr.t,gr.cards.length])+' · حط '+cardName(give)+' مكان الجوكر '+(x.v||CNAME[gr.col]),
      ()=>use({group:gr.id,wild:x.c,give}),'gold'));
  else if (k==='disguise') body=[P_('اختار لون جديد لـ '+cardName(d.give)),colors(color=>{
    const unit=g.units.find(u=>u.k===g.players[i].uk), specs=PH[unit.cur];
    bm={slots:specs.map(()=>[]),act:specs.findIndex((_,j)=>!g.tab.some(x=>x.uk===unit.k && x.slot===j)),st:[],
      mask:{card:d.give,color,cost:c}};
    sel=[]; picker=null; render();
  })];
  else body=[P_(info[4]),B('تأكيد',()=>use({}),'gold')];
  return xDialog(info[0]+' '+info[1],body,true,footer);
}
function xControls(g,u) {
  const actions=[];
  if (g.step==='draw') {
    for (const c of new Set(g.hand.filter(c=>canUse(g,c,u)).map(xKey))) {
      actions.push(B('استخدم '+P10[c][1],()=>startChoice(g.hand.find(x=>xKey(x)===c)),'gold'));
    }
  } else {
    if (sel.length===1 && xKey(sel[0])) {
      const c=sel[0], k=xKey(c), enabled=canUse(g,c,u);
      if (k!=='goldWild') actions.push(B('استخدم '+P10[k][1],()=>startChoice(c),'gold',!enabled));
      if (!enabled) actions.push(P_(P10[k][4]));
    }
    for (const gr of g.tab) for (const x of gr.cards) {
      if (x.owner===g.players[g.seat].u && !x.changed)
        actions.push(B('🌈 غيّر الجوكر · '+x.v+' '+CNAME[x.color],()=>startChoice(x.c,{...x,id:gr.id}),'sm'));
    }
  }
  return actions.length ? xRow(actions) : null;
}
function showAction(g) {
  const f=g.notice;
  FB.UI.toast(g.receipt ? f.text+' · '+g.receipt : f.text);
  if (REDUCE) return;
  requestAnimationFrame(()=>{
    const seats=document.querySelectorAll('.plrow .pl');
    const move=(from,to)=>{
      const source=from===-1?document.querySelector('.pile .back'):seats[from];
      if (!source || !seats[to]) return;
      const a=source.getBoundingClientRect(), b=seats[to].getBoundingClientRect();
      const back=el('div',{class:'pc back mini pop'},T('b','✦'));
      const flight=fxl('x-flight',back,600);
      flight.animate([{transform:'translate('+a.x+'px,'+a.y+'px)'},{transform:'translate('+b.x+'px,'+b.y+'px)'}],{duration:540,easing:'ease-out'});
    };
    if (['steal','swap'].includes(f.kind)) move(f.to,f.from);
    if (f.kind==='swap') move(f.from,f.to);
    if (f.kind==='chaos') f.seats.forEach((s,j)=>setTimeout(()=>move(s,f.seats[(j+1)%f.seats.length]),j*75));
    if (f.kind==='shield') {
      seats[f.from]?.classList.add('gz-cue-turn');
      setTimeout(()=>seats[f.from]?.classList.remove('gz-cue-turn'),1200);
    }
    if (f.kind==='bomb') for (const ms of [0,220]) setTimeout(()=>{Sound.play('draw');move(-1,f.to);},ms);
  });
}

// Hand-drawn 24-unit line marks stay legible even in the compact meld view.
const cardMarks = {
  steal:'M2 7Q12 4 22 7L21 14Q17 20 12 15Q7 20 3 14ZM5 10L10 11Q7 15 5 10ZM19 10L14 11Q17 15 19 10Z',
  swap:'M3 7H20L16 3M21 17H4L8 21',
  shield:'M12 2L21 6V11Q20 18 12 22Q4 18 3 11V6ZM8 11L11 14L16 9',
  spy:'M1 12Q12 -3 23 12Q12 27 1 12ZM16 12A4 4 0 1 1 8 12A4 4 0 1 1 16 12Z',
  magnet:'M4 3H9V14A3 3 0 0 0 15 14V3H20V14A8 8 0 0 1 4 14ZM4 8H9M15 8H20',
  extra:'M14 1L4 14H11L10 23L20 9H13Z',
  reverse:'M5 5V11H11M5 11A8 8 0 1 1 6 18',
  sniper:'M20 12A8 8 0 1 1 4 12A8 8 0 1 1 20 12ZM12 1V8M12 16V23M1 12H8M16 12H23M12 12H12.2',
  mirror:'M16 17Q12 19 8 17Q2 12 6 5Q12 -1 18 5Q22 12 16 17ZM11 18V22H13V18M8 10L12 6M11 12L14 9',
  bomb:'M18 15A7 7 0 1 1 4 15A7 7 0 1 1 18 15ZM13 8L15 5L18 7L17 10M17 6Q17 2 21 3M7 15L9 12',
  goldWild:'M12 2L15 9L22 12L15 15L12 22L9 15L2 12L9 9ZM4 2V6M2 4H6M20 18V22M18 20H22',
  chaos:'M12 12C15 9 17 16 11 16C4 16 5 5 13 5C24 5 23 21 12 21C0 21 -1 3 12 2',
  recycle:'M7 8L11 2H13L18 10L13 9M18 10L19 5M19 13L22 18L21 20H12L15 16M12 20L15 23M8 20H3L2 18L6 11L8 16M6 11L1 12',
  genie:'M2 9L6 16H16L22 9L15 11H6ZM8 16L6 20H17L14 16M9 7Q6 5 10 2M14 7Q11 5 15 2',
  disguise:'M2 4Q8 7 15 4L14 12Q9 20 4 13ZM6 9L7 10M11 10L12 9M15 9L22 7L20 17Q16 24 10 18M16 14L18 13',
  unlock:'M13 10A6 6 0 1 0 15 14L18 17V20H21V16L15 10ZM9 8A1 1 0 1 1 7 8A1 1 0 1 1 9 8Z'
};
function cardMark(key) {
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'), path=document.createElementNS(ns,'path');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  path.setAttribute('d',cardMarks[key]);
  svg.append(path);
  return svg;
}
