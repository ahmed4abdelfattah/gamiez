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
  const [,name,,,desc,example]=P20[k];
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
    Object.keys(P20).filter(k=>rareKeys.has(k)===isRare).map(k=>
      el('div',{class:'x-guide-row'},pcard('X:'+k+':1'),cardGuide(k)))
  ]));
}
function settingsPanel(v,n) {
  const s=clampSet(v.set), host=v.isHost, multiplier=n>6?2:1;
  const all=pack({...s,multiplier}), base=all.filter(c=>!xKey(c)).length;
  const rareCount=all.filter(rare).length;
  const change=(mode,cards)=>commit({type:'set',set:{...s,mode,cards:cardCounts(mode,cards)}});
  const tiles=Object.entries(P20).map(([k,d])=>{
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
    const defense=[P_(g.players[q.from].name+' استخدم '+(P20[q.kind]?.[1] || 'التخطي')+' عليك!'),
      shield && B('🛡 استخدم الدرع',()=>reply(shield),'gold'),
      mirror && (q.kind==='swap' ? [P_('🪞 عشان تعكس التبديل اختار الكارت اللي هتديه'),
        chooseCards(g.hand.filter(c=>c!==mirror),give=>commit({type:'respond',c:mirror,give}))]
        : B('🪞 اعكس الهجوم',()=>reply(mirror),'gold'))];
    return xDialog(title,defense,false,xRow(left,B('تجاهل',()=>commit({type:'respond',pass:true}),'ghost')));
  }
  const d=picker;
  if (!d) return null;
  const c=d.c, k=xKey(c), info=P20[k];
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
      xRow(goldOptions(gr,gr.cards.find(x=>x.c===c)).map(o=>B(o.other?'بدّل مع الجوكر '+(isRun(gr.t)?gr.cards.find(y=>y.c===o.other).v:CNAME[gr.cards.find(y=>y.c===o.other).color]):o.value?'رقم '+o.value:CNAME[o.color],()=>assign(o),'gold')))];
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
      actions.push(B('استخدم '+P20[c][1],()=>startChoice(g.hand.find(x=>xKey(x)===c)),'gold'));
    }
  } else {
    if (sel.length===1 && xKey(sel[0])) {
      const c=sel[0], k=xKey(c), enabled=canUse(g,c,u);
      if (k!=='goldWild') actions.push(B('استخدم '+P20[k][1],()=>startChoice(c),'gold',!enabled));
      if (!enabled) actions.push(P_(P20[k][4]));
    }
    for (const gr of g.tab) for (const x of gr.cards) {
      if (x.owner===g.players[g.seat].u && !x.changed && goldOptions(gr,x).length)
        actions.push(B('🌈 غيّر الجوكر · '+x.v+' '+CNAME[x.color],()=>startChoice(x.c,{...x,id:gr.id}),'sm'));
    }
  }
  return actions.length ? xRow(actions) : null;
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
const H = window.GamiezHelpers;
const FB = window.GamiezFirebase;
const $ = id => document.getElementById(id);
const setErr = t => { if ($('err')) $('err').textContent = t || ''; };
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e[k] = v;
    else if (k === 'class') e.className = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(9)) {
    if (c == null || c === false) continue;
    e.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return e;
}
const T = (tag, t, c) => el(tag, c ? { class: c } : {}, t), P_ = t => T('p', t, 'sub');
const B = (t, f, c = '', off = false) => { const b = el('button', { type: 'button', class: 'btn ' + c, onclick: () => f(b) }, t); b.disabled = off; return b; };
const buzz = p => { if (navigator.vibrate && !Sound.muted && Sound.level>0) try { navigator.vibrate(p); } catch (e) {} };
const REDUCE = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
let V = null, lastKey = '', lastEv = -1;
let sel = [], bm = null, hitq = null, skipq = false, digOpen = false, digK = -1, flash = { ids: [], t: 0 }, rulesOpen = false, logOpen = false, toast = '', sortMode = store.get('p20-sort') || 'n';
const lobbyAdapter = {
  gameType: 'phase20',
  gameTitle: 'المراحل العشرين',
  gameIcon: '👑',
  maxPlayers: MAXP,
  isMuted: Sound.muted,
  onToggleMute() {
    Sound.muted = !Sound.muted; Sound.volume(Sound.level);
    store.set('p20-mute', Sound.muted ? '1' : '');
    FB.UI.setMuted(Sound.muted);
    render();
  },

  createInitialState(hostSid, hostName) {
    return { rev: 0, m: { [hostSid]: { n: hostName } }, order: [hostSid], rejected: {}, g: null, set: clampSet(DEFSET) };
  },

  restoreState(raw) {
    if (!raw) return null;
    if (!raw.rejected) raw.rejected = {};
    raw.set = clampSet(raw.set || DEFSET);
    raw.rev ??= 0;
    if (raw.g) {
      raw.g.dir ??= 1;
      raw.g.retired ??= [];
      raw.g.cfg.multiplier ??= 1;
    }
    return raw;
  },

  handleAction(S,a,ctx) {
    if (a.type==='hello') return this.reduce(S,a,ctx);
    if(a.round!=null&&a.round!==(S.g?.round||0)) return false;
    if(a.phase!=null&&a.phase!==(S.g?.phase||'lobby')) return false;
    if (!Object.hasOwn(S.m,a.id)) return false;
    const q=S.g?.pending;
    // Simultaneous choices share the opening revision, one lock per seat.
    const simultaneous=q?.stage==='chaos' && a.type==='respond' && Number.isInteger(a.rev) && a.rev>=q.base && a.rev<=S.rev;
    if ((a.rev!==S.rev && !simultaneous) || a.match!==(S.g?.gid || 'lobby')) return false;
    if (S.g?.phase==='play' && ctx.serverNow()>=S.g.dl) return false;
    const changed=this.reduce(S,a,ctx);
    if (changed) S.rev++;
    return changed;
  },

  reduce(S, a, ctx) {
    const host = a.id === ctx.hostSid;
    let m = S.m[a.id];
    if (a.type === 'hello') {
      let name = String(a.name || '').trim().slice(0, 12) || 'لاعب';
      if (!m) {
        if (S.g && S.g.phase !== 'over' && !S.g.players.some(p => p.u === a.id)) {
          S.rejected[a.id] = 'اللعبة شغالة بالفعل. استنى لما تخلص'; return true;
        }
        if (S.order.length >= MAXP) {
          S.rejected[a.id] = 'الطاولة مليانة (٨ لاعبين بالكتير)'; return true;
        }
        const base = name; for (let n = 2; S.order.some(u => S.m[u] && S.m[u].n === name); n++) name = base + ' ' + n;
        m = S.m[a.id] = { n: name }; S.order.push(a.id);
      } else if (name && !a.rejoin) {
        m.n = name;
      }
      delete S.rejected[a.id];
      return true;
    }
    if (!m) return false;
    const g = S.g;
    if (a.type==='kick' || a.type==='leave') {
      if (g && g.phase!=='over') return false; // keep the seat for reconnect
      const id=a.type==='leave'?a.id:a.t;
      if ((a.type==='kick' && !host) || id===ctx.hostSid || !S.order.includes(id)) return false;
      S.order=S.order.filter(u=>u!==id);
      delete S.m[id];
      return true;
    }
    if (!g) {
      if (host && a.type === 'set' && a.set) { const cfg=clampSet(a.set); if(!cfg.customPhases.length)return false;S.set=cfg; return true; }
      if (host && a.type === 'start') { startGame(S, ctx); return !!S.g; }
      return false;
    }
    if (g.pending) return respond(S,a,ctx);
    if (host && g.phase==='over' && a.type === 'lobby') { S.g = null; return true; }
    if (g.phase!=='play' && a.type!=='next') return false;
    if (a.type==='use') return playExpansion(S,a,ctx);
    if (a.type==='assign') {
      const p=actor(S,a,'act');
      if (!p || !reassign(g,p,a)) return false;
      announce(S,'🌈 '+p.name+' غيّر الجوكر الذهبي'); return true;
    }
    if (a.type === 'draw') return doDraw(S, a, ctx);
    if (a.type === 'lay') {const next=doLay(S,a,ctx);if(!next)return false;S.g=next.g;return true;}
    if (a.type === 'hit') return doHit(S, a, ctx);
    if (a.type === 'discard') return doDiscard(S, a, ctx);
    if (a.type === 'pick') {
      const p = g.players.find(pl => pl.u === a.id);
      if (p && g.phase === 'play' && g.cfg.order === 'any') {
        const u = unitOf(g, p);
        if (!g.tab.some(x => x.uk === u.k) && u.rem.includes(a.ph)) { u.cur = a.ph; return true; }
      }
      return false;
    }
    if (a.type === 'next' && g.phase === 'roundEnd' && (host || (g.players[g.starter] && g.players[g.starter].u === a.id))) {
      newRound(S, g.starter, ctx); return true;
    }
    return false;
  },

  onTick(S, ctx) {
    const changed=this.expire(S,ctx);
    if (changed) S.rev++;
    return changed;
  },

  expire(S,ctx) {
    const g = S.g, now = ctx.serverNow();
    if (g && g.phase === 'play' && g.dl && now >= g.dl) {
      if (g.pending) return respond(S,{},ctx,true);
      const p = g.players[g.turn];
      if (g.step === 'draw') {
        const t = g.discard[g.discard.length - 1];
        if (g.stock.length || g.discard.length > 1) doDraw(S, { id: p.u, src: 'stock' }, ctx);
        else if (t && (!isS(t) || g.discard.length === 1)) doDraw(S, { id: p.u, src: 'discard' }, ctx);
        else doDraw(S,{id:p.u,src:'stock'},ctx);
        setDl(S, 8000, ctx);
      } else {
        const c = autoDiscard(p);
        const t=turnOrder(g).find(i=>canAttack(g,i,ctx.isOnline(g.players[i].u)));
        doDiscard(S, { id:p.u,c,t,plain:t===undefined },ctx);
      }
      return true;
    }
    return false;
  },

  buildBundle(S, ctx) {
    const g = S.g;
    const playersPatch = {};
    const privateStates = {};
    const members = S.order.map((u, idx) => {
      const m = S.m[u];
      const p = g && g.players.find(pl => pl.u === u);
      const sc = p && g.units[p.uk] ? g.units[p.uk].score : 0;
      playersPatch[u] = { name: m.n, avatar:AV[idx], color:PC[idx], isHost: u === ctx.hostSid, score: sc, status: g ? 'alive' : 'ready', turnOrder: idx };
      return { u, n: m.n, host: u === ctx.hostSid };
    });

    let publicG = null;
    if (g) {
      publicG = {
        dir:g.dir,used:!!g.used,extra:!!g.extra,notice:g.notice || null,mixes:g.mixes || 0,
        pending:publicWait(g.pending,g.dl),gid: g.gid, round: g.round, phase: g.phase, step: g.step, turn: g.turn, teams: g.teams, cfg: g.cfg, starter: g.starter,
        units: g.uorder.map(k => { const x = g.units[k]; return { k, name: x.name, rem: x.rem, cur: x.cur, score: x.score, done: x.done }; }),
        tab: g.tab, discard: g.discard, stock: g.stock.length, res: g.res, ev: g.ev, log: g.log.slice(-25),
        players: g.players.map(p => ({ u: p.u, name: p.name, n: p.hand.length, uk: p.uk, protected:!!p.protected, skipped: p.skipped }))
      };
      S.order.forEach(u => {
        const seat = g.players.findIndex(p => p.u === u);
        privateStates[u] = { busy:'', receipt:g.receipts?.[seat] || '', preview:privateView(g,seat,ctx.serverNow()), rev:S.rev, hand: seat >= 0 ? g.players[seat].hand.slice() : [], seat };
      });
    } else {
      S.order.forEach(u => { privateStates[u] = { hand: [], seat: -1, rev:S.rev, receipt:"",preview:[],busy:"" }; });
    }
    Object.keys(S.rejected || {}).forEach(fid => { privateStates[fid] = { busy: S.rejected[fid] }; });

    return {
      metaPatch: { phase: g ? g.phase : 'lobby', round: g ? g.round : 0, settings: S.set },
      timer: (g && g.timer) || ctx.buildTimer({ phaseId: 'lobby', durationMs: 0, status: 'idle' }),
      playersPatch,
      publicState: {
        rev:S.rev,set: S.set, members, g: publicG,
        matchResult: (g && g.phase === 'over' && g.res) ? {
          matchKey: 'phase20:' + g.gid,
          participants: (S.matchPlayers || g.players.map(pl => pl.u)).slice(),
          winners: g.players.filter(pl => g.res.winners.includes(pl.uk)).map(pl => pl.u)
        } : null
      },
      privateStates
    };
  },

  onSnapshot(snap) {
    const priv = snap.privateState || {};
    if (priv.busy) { setErr(priv.busy); FB.UI.toast(priv.busy, 'warn'); bridge.leaveRoom(); return; }
    const pub = snap.publicState || {};
    if (pub.rev != null && priv.rev !== pub.rev) return;
    const rPlayers = snap.players || {};
    const members = (pub.members || []).map(m => ({ ...m, me: m.u === snap.sid, confirmed:pub.ready?.[pub.seats?.indexOf(m.u)], on: rPlayers[m.u] ? rPlayers[m.u].isConnected !== false : true }));
    let gView = null;
    if (pub.g) {
      const pg = pub.g;
      const pgPlayers = Array.isArray(pg.players) ? pg.players : [];
      const seat = typeof priv.seat === 'number' && priv.seat >= 0 ? priv.seat : pgPlayers.findIndex(p => p.u === snap.sid);
      gView = {
        ...pg,pending:pg.pending?{locked:[],seats:[],...pg.pending}:null,receipt:priv.receipt || '',preview:priv.preview || [],
        tab: Array.isArray(pg.tab) ? pg.tab : [],
        discard: Array.isArray(pg.discard) ? pg.discard : [],
        log: Array.isArray(pg.log) ? pg.log : [],
        units: Array.isArray(pg.units) ? pg.units : [],
        seat,
        hand: Array.isArray(priv.hand) ? priv.hand : [],
        players: pgPlayers.map(p => ({ ...p, on: p.removed ? false : rPlayers[p.u] ? rPlayers[p.u].isConnected !== false : true }))
      };
    }
    const v = { rev:pub.rev || 0,isHost: snap.isHost, localOffline: snap.localOffline, sid: snap.sid, set: clampSet(pub.options||pub.set||DEFSET), members, g: gView };
    const key = JSON.stringify(v);
    if (key === lastKey) return;
    lastKey = key;

    const old = V; V = v;
    const changed=old?.rev!==v.rev || old?.g?.gid!==v.g?.gid;
    const origins=new Map([...document.querySelectorAll('.hand .pc,.slot .pc')].map(node=>[node.dataset.c,rect(node)]));
    if(changed)resetMotion();
    if (old?.rev!==v.rev || old?.g?.gid!==v.g?.gid) clearChoice();
    if (v.g && old?.g?.gid===v.g.gid) {
      if (v.g.mixes>old.g.mixes) FB.UI.toast('🔀 الكروت اتخلطت من جديد!');
      if (v.g.notice && old.g.notice?.n!==v.g.notice.n) showAction(v.g);
    }
    const g = v.g, og = old && old.g;
    if (g) {
      if (g.ev.n !== lastEv) { const first = lastEv === -1; lastEv = g.ev.n; if (!first && og && og.gid === g.gid) onEvent(g.ev, g); }
      const prevMp = og && og.players[og.seat], prevMyU = prevMp && og.units.find(u => u.k === prevMp.uk);
      const curMp = g.players[g.seat], curMyU = curMp && g.units.find(u => u.k === curMp.uk);
      const turnChg = !og || og.pending?.stage!==g.pending?.stage || og.gid !== g.gid || og.round !== g.round || og.turn !== g.turn || og.step !== g.step;
      const phasePickChg = Boolean(prevMyU && curMyU && prevMyU.cur !== curMyU.cur);
      if (turnChg || phasePickChg) { sel = []; bm = null; hitq = null; skipq = false; digOpen = false; digK = -1; toast = ''; }
      else sel = sel.filter(c => g.hand.includes(c));
      if (turnChg && g.phase === 'play' && g.turn === g.seat && g.step === 'draw' && (!og || og.turn !== g.turn || og.round !== g.round)) { Sound.play('turn'); buzz([120]); }
      if (g.phase === 'over' && og && og.phase !== 'over') { const mine = g.seat >= 0 && g.res && g.res.winners.includes(g.players[g.seat].uk); Sound.play(mine ? 'win' : 'lose'); if (mine) confetti(); }
    } else { lastEv = -1; sel = []; bm = null; hitq = null; skipq = false; digOpen = false; }
    setErr('');
    render();
    if(g&&!og)scrollTo({top:0,behavior:"instant"});
    if(changed)choreograph(g,og,origins);
    timerTick();
  },

  onLeft() { clearChoice(); V = null; lastKey = ''; lastEv = -1; sel = []; bm = null; home(); },
  onRoomClosed(msg) { V = null; lastKey = ''; setErr(msg); home(); }
};
let bridge = window.GamiezRoomBridge.create(lobbyAdapter);

// Never write a player's private SQL view into the Firebase room.
function renderVerified(v,snap) {
  const {hand,preview,receipt,me,...table}=v;
  const seats=snap.publicState.seats;
  const players=table.players.map((p,i)=>({...p,u:seats[i]}));
  const tab=table.tab.map(gr=>({...gr,cards:gr.cards.map(item=>
    Number.isInteger(item.owner)?{...item,owner:seats[item.owner]}:item)}));
  const message=[receipt?.gain && 'خدت '+cardName(receipt.gain),
    receipt?.lost && 'خرج من إيدك '+cardName(receipt.lost)].filter(Boolean).join(' · ');
  lobbyAdapter.onSnapshot({...snap,publicState:{rev:v.rev,set:v.cfg,g:{...table,players,tab}},
    privateState:{rev:v.rev,seat:me,hand,preview,receipt:message}});
}

const send = (a, opts) => bridge.send({ ...a, phase:V.g?.phase||'lobby',round:V.g?.round||0,rev:V.rev, match:V.g?.gid || 'lobby' }, opts || { dedupeScope: 'step', step: Date.now() + ':' + Math.random().toString(36).slice(2, 6) });
const screen = (...k) => $('view').replaceChildren(...k.flat(9).filter(Boolean));
function pcard(c, cls = '', on, effective) {
  const key=xKey(c);
  if (key) {
    const [icon,name,,color]=P20[key];
    const face=el(on?'button':'div',{class:'pc x-card '+cls+(rare(c)?' x-rare':''),type:on?'button':null,
      style:'--ink:'+color, 'aria-label':name, 'data-c':c, onclick:on},
      T('i',icon,'cn'),cardMark(key),T('small',name),rare(c)&&T('i','♛','sh'));
    return face;
  }
  const nat = isNat(c), e = el(on ? 'button' : 'div', { class: 'pc ' + (nat ? 'k-' + (effective || col(c)) : isW(c) ? 'w' : 's') + ' ' + cls, 'data-c': c, type: on ? 'button' : null, 'aria-label': effective ? num(c)+' '+CNAME[effective] : cardName(c) });
  if(effective&&nat&&effective!==col(c))e.classList.add('masked');
  if (nat) e.append(T('i', num(c), 'cn'), T('b', num(c), 'big'), T('i', SHAPE[effective || col(c)], 'sh'));
  else if (isW(c)) e.append(T('b', '✦', 'big'), T('small', 'جوكر'));
  else e.append(T('b', '⛔', 'big'), T('small', 'تخطي'));
  if (on) e.onclick = on; return e;
}
function title() { return el('div', { class: 'hero' }, el('div', { class: 'fan' }, ['r3a', 'b7a', 'W1', 'g12a', 'y5a'].map(c => pcard(c))), T('h1', 'المراحل العشرين', 'gold'), T('div', 'Phase 20', 'en'), P_('اختار تحدّيك · كوّن مجموعاتك · اسبق أصحابك')); }
function rules() {
  const d = el('details', { class: 'panel' }, el('summary', {}, '📖 القواعد'),
    P_('كمّل الباقة المختارة قبل أصحابك. لو خلّصتوا مع بعض، الأقل في الجزاء يكسب. لو اتساويتوا الفوز مشترك.'),
    P_('اسحب، نزّل مجموعات المرحلة، وبعد ما تكملها ضيف على الطاولة، وارمي. اللعب العائم يسمح تخلّص بالنزول أو الإضافة. السحب العميق بياخد كل اللي فوق الكارت ومينفعش يعدّي تخطي.'),
    P_('كل مجموعة محتاجة كارت طبيعي. التسلسل من ١ لـ١٢ من غير تكرار. في قوس قزح الألوان مختلفة عند النزول بس. في المرحلة ١٦ اختار لونين مختلفين.'),
    P_('في الفريقين بتتقاسموا المرحلة والنقط وممكن كل واحد ينزّل مجموعة. الهجوم والتبديل للخصوم بس. الفوضى بتشمل زمايلك.'),
    P_('مجموعة = نفس الرقم. تسلسل = أرقام ورا بعض. الجوكر ✦ بيمثل أي كارت. التخطي ⛔ بتمنع بيه لاعب من دوره وما بيدخلش في المراحل.'),
    el('div', { class: 'phs' }, Object.keys(PH).map(k => el('div', { class: 'phr' }, T('b', k), T('span', phLabel(+k))))),
    P_('اللي ينزّل مرحلته قبل ما الجولة تخلص بينتقل للي بعدها، والباقي بيعيد نفس المرحلة. اللي يخلّص كروته الأول بياخد 0، والباقي نقط على الكروت اللي في إيديهم: 1–9 = 5 نقط، 10–12 = 10، تخطي = 15، جوكر = 25.'));
  d.append(T('h3','إزاي تلعب بالتوسعة؟'),
    P_('الكلاسيكي من غير إضافات. الأكشن فيه الكروت العادية. الفوضى فيها النادرة كمان. صاحب القعدة يختار الكروت وعددها قبل البداية. من ٧ لاعبين الرزمة الأساسية بس بتتضاعف.'),
    P_('اختار كارت أكشن بعد السحب واستخدمه بدل الرمي، أو ارميه من غير تفعيل. كارت نشط واحد في الدور. الدرع والمراية للدفاع ومش بيضيعوا دورك. المغناطيس والمارد بدل السحب.'),
    P_('الهجوم والتخطي بيتصدوا خلال ٦ ثواني. في التوسعة، اللي اتهاجم محمي لحد دوره العادي. الاختيارات السرية بتتم تلقائي لو الوقت خلص.'),
    P_('كارت الأكشن بـ١٥ نقطة والنادر بـ٢٥. النادر نسخة واحدة في الماتش. بعد الاستخدام أو الرمي أو لو فضل في إيدك آخر الجولة مش هيرجع.'),
    gallery());
  d.open = rulesOpen; d.ontoggle = () => (rulesOpen = d.open); return d;
}

function home() {
  document.body.className = '';
  const name = el('input', { maxlength: 12, placeholder: 'اسمك', 'aria-label': 'اسمك' }); name.value = store.get('tr-name') || '';
  const room = el('input', { maxlength: 6, inputmode: 'numeric', autocomplete: 'off', placeholder: 'كود القعدة', 'aria-label': 'كود القعدة', class: 'codein' }); room.value = H.sanitizeRoomCode(location.hash.slice(1));
  const need = f => async () => {
    const n = name.value.trim();
    if (!n) { name.focus(); return setErr('اكتب اسمك الأول'); }
    store.set('tr-name', n); setErr('');
    try { await f(n); } catch (err) { setErr(err.message || 'تعذّر الاتصال'); }
  };
  const saved = FB.loadActiveSession('phase20');
  screen(title(), name, B('اعمل طاولة جديدة 🃏', need(n => bridge.createRoom({ playerName: n })), 'gold big'),
    el('div', { class: 'or' }, 'أو انضم لصحابك'), room,
    B('خش الطاولة', () => { const c = H.sanitizeRoomCode(room.value); if (c.length < 4) return setErr('الكود 4 أرقام'); return need(n => bridge.joinRoom({ roomCode: c, playerName: n }))(); }, 'big'),
    saved && saved.roomCode && B('🔄 ارجع لطاولتي (' + saved.roomCode + ')', need(n => bridge.joinRoom({ roomCode: saved.roomCode, playerName: n, reconnectOnly: true })), 'ghost'), rules());
}

function lobby(v) {
  const H_ = v.isHost, n = v.members.filter(m => m.on).length, code = bridge.getRoomCode();
  const link = location.protocol.startsWith('http') ? location.href.split('#')[0] + '#' + code : null, s = v.set;
  const upd = o => commit({ type:'set',set:{...s,...o} });
  const row = (l, ctrl) => el('div', { class: 'srow2' }, T('span', l), ctrl);
  const opt = (items, cur, f, dis = false) => el('div', { class: 'seg' }, items.map(([val, t]) => B(t, () => f(val), 'sm' + (cur === val ? ' gold' : ''), !H_ || dis)));
  const teamOk = n === 4 || n === 6;
  screen(title(),
    el('div', { class: 'panel' }, P_('كود الطاولة'), el('div', { class: 'code' }, [...code].map(c => T('span', c))),
      link && B('📨 انسخ لينك الدعوة', b => navigator.clipboard.writeText(link).then(() => (b.textContent = 'اتنسخ ✅'), () => (b.textContent = link)), 'ghost sm')),
    el('div', { class: 'panel' }, T('h3', `اللاعبين (${n}/${MAXP})`),
      el('div', { class: 'lobby' }, v.members.map((m, i) => el('div', { class: 'guest' + (m.on ? '' : ' off gz-player-offline'), style: `border-color:${PC[i % PC.length]}99` },
        T('div', AV[i % AV.length], 'av2'), T('b', [FB.UI.presenceDotEl(m.on), m.n, FB.UI.offlineBadgeEl(m.on, true)]),
        T('small', m.host ? '👑 صاحب الطاولة' : m.me ? 'انت' : v.localOffline ? 'حالة غير معروفة' : !m.on ? 'غير متصل' : m.confirmed ? 'جاهز ✓' : 'مستنيين التأكيد'),
        H_ && !m.me && bridge.kickButton(m.n,m.u))))),
    el('div', { class: 'panel' }, T('h3', '⚡ الوضع السريع والإعدادات'),
      row('📋 ترتيب المراحل', opt([['seq', 'بالترتيب'], ['any', 'اختيار حر']], s.order, x => upd({ order: x }))),
      row('🎴 باقة المراحل',opt(Object.entries(packs),s.pack,pack=>upd({pack}))),
      s.pack==='custom'&&el('div',{class:'phase-list'},phaseIds.map(i=>{
        const chosen=s.customPhases.includes(i);
        return B((chosen?'✓ ':'')+i+' · '+phLabel(i),()=>upd({customPhases:chosen?s.customPhases.filter(x=>x!==i):[...s.customPhases,i]}),'sm'+(chosen?' gold':''),!H_||(chosen&&s.customPhases.length===1));
      })),
row('🪂 اللعب العائم', opt([[false, 'لأ'], [true, 'آه']], s.float, x => upd({ float: x }))),
row('📚 السحب من أي مكان في الرمي', opt([[false, 'لأ'], [true, 'آه']], s.dig, x => upd({ dig: x }))),
row('🤝 فريقين', opt([[false, 'فردي'], [true, 'فريقين']], s.teams && teamOk, x => upd({ teams: x }), !teamOk)),
!teamOk && P_('الفريقين محتاجين 4 أو 6 لاعبين.'),
row('⏱️ وقت الدور', H_ ? el('div', { class: 'step' }, B('−', () => upd({ turn: s.turn - 15 }), 'sm'), T('b', s.turn + ' ث'), B('+', () => upd({ turn: s.turn + 15 }), 'sm')) : T('b', s.turn + ' ث')),
      P_(({master:'١٠ مراحل جديدة من ١١ لـ٢٠',classic:'المراحل من ١ لـ١٠',all20:'كل المراحل من ١ لـ٢٠',custom:s.customPhases.length+' مرحلة مختارة'})[s.pack]||'اختيار عشوائي من غير تكرار، من الأسهل للأصعب')),
    settingsPanel(v,n),
    H_ ? [B('🎬 ابدأ اللعبة', () => commit({type:'start'}), 'gold big',
      n < 2 || n!==v.members.length || v.members.some(m=>m.confirmed===false)),
      P_(n < 2 ? 'محتاج لاعبين على الأقل' : n!==v.members.length ? 'استنى اللي فصل أو شيل كرسيه قبل البداية' :
        v.members.some(m=>m.confirmed===false) ? 'مستنيين تأكيد اللاعبين على الإعدادات' : 'يلا نبدأ!')]
    : B(v.members.find(m=>m.me)?.confirmed?'جاهز ✓ · جدّد التأكيد':'أنا جاهز',
      ()=>send({type:'ready'},{dedupeScope:'unique'}),'gold big'), rules());
}

// Capture only visible geometry. Never turn an opponent's hidden card face up.
const motions=new Set();
let lastTick='';
function motion(node,frames,duration,delay=0,remove=false){
  if(!node?.animate)return;
  const animation=node.animate(REDUCE?[{opacity:.45},{opacity:1}]:frames,{
    duration:REDUCE?100:duration,delay:REDUCE?0:delay,fill:'backwards',easing:'cubic-bezier(.22,1,.36,1)'});
  motions.add(animation);
  animation.oncancel=animation.onfinish=()=>{motions.delete(animation);if(remove)node.remove();};
}
function resetMotion(){
  for(const a of motions)a.cancel();
  motions.clear();
  $('fx').replaceChildren();
}
const rect=node=>node?.getBoundingClientRect();
function flight(a,b,card,delay=0,kind='draw',face){
  if(!a||!b||REDUCE)return;
  const back=()=>el('div',{class:'pc back'},T('b','✦'));
  const front=face?.cloneNode(true)||(card?pcard(card):back());
  front.classList.remove('sel','pop','mini','fl');
  const tile=el('div',{class:'travel'},back(),front);
  $('fx').append(tile);
  const pos=(r,angle,scale,twist=0,z=0)=>'translate3d('+(r.x+r.width/2-26)+'px,'+(r.y+r.height/2-38)+'px,'+z+'px) rotateY('+angle+'deg) rotateZ('+twist+'deg) scale('+scale+')';
  const orbit=kind==='orbit',attack=kind==='attack',flip=kind==='draw'||orbit||attack;
  const mid=attack?{x:innerWidth/2,y:innerHeight/2,width:0,height:0}:
    {x:(a.x+b.x)/2+(orbit?(a.y-b.y)*.32:0),y:(a.y+b.y)/2+(orbit?(b.x-a.x)*.32:-70),width:52,height:76};
  const twist=kind==='discard'?Math.random()*12-6:0;
  const size=Math.min(1,b.width/52);
  motion(tile,[
    {transform:pos(a,flip?180:0,.78,-9),opacity:.8},
    {transform:pos(mid,attack?0:flip?75:kind==='mask'?180:0,attack?1.85:1.1,9,50),offset:.44},
    {transform:pos(b,0,size*1.09,twist),offset:.85},
    {transform:pos(b,0,size,twist),opacity:1}
  ],attack?760:orbit?700:kind==='hit'?300:450,delay,true);
}
function impact(node,defense=false){
  const r=rect(node);if(!r||REDUCE)return;
  const ring=el('i',{class:'pulse-ring',style:'left:'+r.x+'px;top:'+r.y+'px;width:'+r.width+'px;height:'+r.height+'px'});
  $('fx').append(ring);
  motion(ring,[{transform:'scale(.5)'},{transform:'scale(1.5)',opacity:0}],650,0,true);
  if(!defense)motion(node,[0,-4,4,-2,0].map(x=>({transform:'translateX('+x+'px)'})),280);
}
function showAction(g){
  const f=g.notice;
  FB.UI.toast(g.receipt?f.text+' · '+g.receipt:f.text);
  Sound.play(rareKeys.has(f.kind)?'rare':f.kind);
}
function choreograph(g,old,origins){
  if(!g)return;
  const e=g.ev, same=g.gid===old?.gid;
  const seats=[...document.querySelectorAll('.plrow .pl')];
  const bounds=seats.map(rect);
  const at=i=>bounds[i], stock=rect(document.querySelector('.pile .back')), discard=rect(document.querySelector('.pile:last-child .pc'));
  const hand=[...document.querySelectorAll('.hand .pc')];
  const local=c=>hand.find(x=>x.dataset.c===c);
  const added=g.hand.filter(c=>!old?.hand?.includes(c));
  if(REDUCE) motion(document.querySelector('.dock'),[],100);
  if((same&&old.ev.n!==e.n)||(!same&&old===null&&e.type==='round'&&g.round===1)){
    if(e.type==='round'){
      const destinations=hand.map(rect);
      let j=0;
      for(let i=0;i<10;i++)g.players.forEach((p,s)=>{
        const c=s===g.seat?g.hand[i]:null;
        flight(stock,c?destinations[i]:at(s),c,j++*Math.min(45,150/g.players.length));
      });
      for(let i=0;i<10;i++) Sound.toneDeal(i);
    }else if(e.type==='draw'){
      const mine=g.seat===e.p;
      (mine?added:Array(Math.min(e.n,10)).fill(null)).forEach((c,i)=>flight(e.src==='d'?discard:stock,c?rect(local(c)):at(e.p),c,i*45));
      Sound.play('flip');buzz(12);
    }else if(e.type==='discard'){
      flight(origins.get(e.c)||at(e.p),discard,e.c,0,'discard');
    }else if(e.type==='lay'||e.type==='hit'){
      const cards=[...document.querySelectorAll('.grp .pc')];
      e.ids.forEach((c,i)=>{
        const node=cards.find(x=>x.dataset.c===c);
        flight(origins.get(c)||at(e.p),rect(node),c,i*55,node?.classList.contains('masked')?'mask':e.type,node);
        motion(node?.closest('.grp'),[{transform:'scale(.96)'},{transform:'scale(1.04)'},{transform:'none'}],320,i*55+280);
      });
      Sound.play('slam');
      if(e.done){buzz([35,40,35]);confetti(18);}
    }else if(e.type==='end'&&g.phase==='roundEnd') Sound.play('round');
  }
  if(!same)return;
  const f=g.notice?.n!==old.notice?.n?g.notice:null;
  const q=g.pending?.stage==='defend'&&old.pending?.until!==g.pending.until?g.pending:null;
  const attack=q||(attacks.has(f?.kind)&&old.pending?.stage!=='defend'?f:null);
  if(attack){
    const {kind,from,to}=attack;
    flight(at(from),at(to),kind==='skip'?'S1':'X:'+kind+':1',0,'attack');
    const a=at(from),b=at(to);
    if(a&&b&&!REDUCE){
      const trail=el('i',{class:'trail',style:'left:'+(a.x+a.width/2)+'px;top:'+(a.y+a.height/2)+'px'});
      $('fx').append(trail);
      const dx=b.x+b.width/2-a.x-a.width/2,dy=b.y+b.height/2-a.y-a.height/2;
      const rotation='rotate('+Math.atan2(dy,dx)+'rad)';
      motion(trail,[{transform:rotation},{transform:'translate('+dx+'px,'+dy+'px) '+rotation,opacity:0}],600,100,true);
    }
    if(q)Sound.play(kind);
    impact(seats[to]);buzz(24);
  }
  if(f?.kind==='shield')impact(seats[f.from],true);
  if(f?.kind==='mirror')flight(at(f.from),at(f.to),'X:mirror:1',0,'attack');
  if(f?.kind==='reverse')motion(document.querySelector('.direction'),[{transform:'rotate(180deg)'},{transform:'none'}],520);
  if(f?.kind==='bomb')for(let i=0;i<2;i++)flight(stock,at(f.to),null,160*i);
  if(['steal','swap','sniper'].includes(f?.kind)&&g.players[f.to].n<=old.players[f.to].n){
    if(f.kind!=='sniper'||g.players[f.to].n<old.players[f.to].n)flight(at(f.to),at(f.from),null,180);
    if(f.kind==='swap')flight(at(f.from),at(f.to),null,180);
  }
  if(f?.kind==='chaos') f.seats.forEach((s,i)=>{
    const t=f.seats[(i+1)%f.seats.length],c=t===g.seat?added[0]:null;
    flight(at(s),c?rect(local(c)):at(t),c,0,'orbit');
  });
}
function fanHand(){
  const hand=document.querySelector('.hand');
  if(!hand)return;
  const cards=[...hand.querySelectorAll('.pc')];
  const width=hand.clientWidth||1;
  const positions=cards.map(c=>(c.offsetLeft+c.offsetWidth/2)/width-.5);
  for(const [i,c] of cards.entries()){
    const x=positions[i];
    c.style.setProperty('--lean',x*13+'deg');
    c.style.setProperty('--lift',x*x*28+'px');
    c.onpointermove=e=>{
      const r=rect(c),x=(e.clientX-r.x)/r.width,y=(e.clientY-r.y)/r.height;
      c.style.setProperty('--rx',(y-.5)*-16+'deg');
      c.style.setProperty('--ry',(x-.5)*16+'deg');
    };
  }
  document.querySelectorAll('.x-cards .pc').forEach((node,i)=>motion(node,[{transform:'rotateY(95deg)',opacity:0},{transform:'rotateY(0)',opacity:1}],350,i*60));
}

const fxl = (cls, child, ms) => { const d = el('div', { class: cls }, child); $('fx').append(d); setTimeout(() => d.remove(), ms); return d; };
function banner(emoji, text, ms = 1400) { if (REDUCE) return; fxl('actfx', [T('div', emoji, 'big'), T('div', text, 'txt')], ms); }
function confetti(n = 80) {
  if (REDUCE) return; const C = ['#fbbf24', '#f59e0b', '#fff0ad', '#ffca28', '#fff'];
  for (let i = 0; i < n; i++) {
    const c = el('i', { class: 'conf' }); c.style.cssText = `left:${Math.random() * 100}%;background:${C[i % 5]}`; $('fx').append(c);
    c.animate([{ transform: 'translateY(-20px) rotate(0)' }, { transform: `translate(${(Math.random() - .5) * 160}px,${innerHeight + 40}px) rotate(${Math.random() * 720}deg)` }], { duration: 1800 + Math.random() * 1400, easing: 'cubic-bezier(.3,.6,.5,1)' }).onfinish = () => c.remove();
  }
}
function onEvent(e, g) {
  const nm = i => g.players[i] ? g.players[i].name : '';
  if (e.type === 'round') Sound.play('deal');
  else if (e.type === 'draw') Sound.play('draw');
  else if (e.type === 'discard') { Sound.play('disc'); if (e.t >= 0) { Sound.play('skip'); buzz([120, 60, 120]); banner('⛔', `${nm(e.t)} اتمنع من دوره`); } }
  else if (e.type === 'lay') { Sound.play('lay'); flash = { ids: e.ids, t: Date.now() }; if (e.done) banner('✅', `${nm(e.p)} نزّل مرحلته`, 1200); }
  else if (e.type === 'hit') { Sound.play('hit'); flash = { ids: e.ids, t: Date.now() }; }
  else if (e.type === 'end') banner('🏁', `${nm(e.w)} خلّص كروته!`, 1500);
}

function timerTick() {
  const t = $('tmr'); if (!t || !V || !V.g || V.g.phase !== 'play') return;
  const remaining=V.g.pending ? V.g.pending.until-bridge.serverNow() : bridge.remainingMs();
  const s = Math.max(0, Math.ceil(remaining / 1000));
  const clock=document.querySelector('.x-timer');
  if(clock){
    clock.textContent=s+' ث';
    if(V.g.pending?.stage==='defend')clock.style.setProperty('--time',Math.max(0,remaining/6000)*360+'deg');
  }
  if(!V.g.pending&&V.g.seat===V.g.turn&&s>0&&s<=10&&lastTick!==V.rev+'-'+s){
    lastTick=V.rev+'-'+s;Sound.play('tick');
  }
  if (V.g.pending && !s && ['spy','genie'].includes(V.g.pending.stage)) {
    document.querySelector('.x-overlay')?.remove();
    V.g.preview=[];
  }
  t.textContent = s + ' ث'; t.classList.toggle('low', s <= 10);
}
setInterval(timerTick, 250);

const hk = c => sortMode === 'c' ? COLS.indexOf(col(c)) * 100 + num(c) : isNat(c) ? num(c) * 10 + COLS.indexOf(col(c)) : isW(c) ? 200 : 300;
const sortHand = h => h.slice().sort((a, b) => (isNat(a) ? 0 : 1) - (isNat(b) ? 0 : 1) || hk(a) - hk(b) || (a < b ? -1 : 1));
const tabOf = (g, k) => (Array.isArray(g && g.tab) ? g.tab : []).filter(x => x.uk === k);

function render() {
  const v = V; if (!v) return;
  const g = v.g;
  if (!g) { document.body.className = ''; return lobby(v); }
  document.body.className = 'playing';
  const H_ = v.isHost, seat = g.seat, mp = g.players[seat], myUk = mp ? mp.uk : null, myU = g.units.find(u => u.k === myUk);
  const play = g.phase === 'play', myTurn = play && !g.pending && g.turn === seat && seat >= 0, drawing = myTurn && g.step === 'draw', acting = myTurn && g.step === 'act';
  const hand = g.hand || [], topD = g.discard[g.discard.length - 1], spec = myU ? PH[myU.cur] : [];
  const myTab = myU ? tabOf(g, myUk) : [], filled = new Set(myTab.map(x => x.slot));

  const top = el('div', { class: 'top' },
    g.unranked && T('span','خارج الترتيب','pill'), g.cfg.multiplier===2 && T('span','📦 رزمة مضاعفة ×2','pill gold'),
    T('span',modes[g.cfg.mode]+(g.dir===1?' ↻':' ↺')+(g.extra?' · دور إضافي':''),'pill direction'), el('span', { class: 'pill' }, `جولة ${g.round}`), myU && el('span', { class: 'pill gold' }, `م ${myU.cur} · ${g.cfg.phases.length-(myU.rem?.length||0)}/${g.cfg.phases.length}`),
    B(sortMode==='c'?'🎨':'🔢',()=>{sortMode=sortMode==='c'?'n':'c';store.set('p20-sort',sortMode);render();},'ghost sm sort-hand'));
  top.querySelector('.sort-hand').setAttribute('aria-label','رتّب إيدك حسب '+(sortMode==='c'?'الرقم':'اللون'));
  const pl = el('div', { class: 'plrow' }, g.players.map((p, i) => {
    const u = g.units.find(x => x.k === p.uk);
    return el('div', { class: 'pl' + (play && g.turn === i ? ' turn' : '') + (i === seat ? ' me' : '') + (p.on ? '' : ' off gz-player-offline'), style: `--c:${g.teams ? PC[p.uk === 'T0' ? 0 : 1] : PC[i % PC.length]}` },
      T('div', AV[i % AV.length], 'av'), T('b', [FB.UI.presenceDotEl(p.on), p.name + (i === seat ? ' (أنت)' : ''), FB.UI.offlineBadgeEl(p.on, true)]), el('div', { class: 'meta' }, T('span', '🂠 ' + p.n), T('span', 'م' + u.cur+(g.teams?' · '+u.name:'')), u.done && T('span', '✅')),
      T('small', p.removed?'مطرود':u.score + ' نقطة'), p.protected && T('small','🛡 محمي'), p.skipped && T('em', '⛔ هيتمنع'));
  }));

  const grEl = gr => {
    const can = acting && myU && myU.done && sel.length > 0 && sel.some(c => canHit(gr, c));
    return el('button', {
      type: 'button', class: 'grp' + (can ? ' can' : ''), 'aria-label': 'ضيف على المجموعة',
      onclick: () => {
        if (!(acting && myU && myU.done && sel.length)) return;
        if (isRun(gr.t) && sel.some(isW)) { const lo = gr.cards[0].v, hi = gr.cards[gr.cards.length - 1].v; if (lo > 1 && hi < 12) { hitq = { gid: gr.id }; return render(); } }
        send({ type: 'hit', gid: gr.id, cards: sel }); sel = []; render();
      }
    }, T('small', gr.t === 'set' ? 'مجموعة ' + gr.v : labels[gr.t]+(gr.col?' · '+CNAME[gr.col]:'')),
    el('div', { class: 'cr' }, gr.cards.map(x => {
      const face=pcard(x.c,'mini'+(flash.ids.includes(x.c) && Date.now()-flash.t<1500?' fl':''),null,x.color);
      return x.owner ? el('span',{class:'x-value'},face,T('small',x.v+' '+CNAME[x.color])) : face;
    })));
  };

  const blocks = g.units.filter(u => tabOf(g, u.k).length).map(u => el('div', { class: 'ub' + (u.k === myUk ? ' mine' : '') }, el('div', { class: 'uh' }, T('b', u.name), T('small', 'م' + u.cur + (u.done ? ' ✅' : ' (ناقصة)'))), el('div', { class: 'grs' }, tabOf(g, u.k).map(grEl))));
  const stockEl = el('div', { class: 'pile' }, el('div', { class: 'pc back' }, T('b', '✦')), T('small', 'الكومة · ' + g.stock));
  const discEl = el('div', { class: 'pile' }, topD ? pcard(topD, 'pop') : el('div', { class: 'pc empty' }), T('small', 'الرمي · ' + g.discard.length));
  const tbl = el('div', { class: 'panel tblp' }, el('div', { class: 'piles' }, stockEl, discEl), blocks.length > 0 ? el('div', { class: 'ubs' }, blocks) : P_('لسه محدش نزّل مرحلته'));

  let status;
  const curTurnPl = g.players[g.turn];
  if (g.phase === 'roundEnd') status = 'خلصت الجولة';
  else if (g.phase === 'over') status = 'انتهت المباراة';
  else if (g.pending) status = g.pending.stage==='chaos' ? '🌀 اختاروا كارت · '+g.pending.locked.length+' / '+g.pending.seats.length :
    g.pending.stage==='defend' ? 'مستنيين ردّ '+g.players[g.pending.to].name : '⏳ '+g.players[g.pending.from].name+' بيشوف الكروت';
  else if (seat < 0) status = 'بتتفرج على اللعبة';
  else if (drawing) status = 'دورك! اسحب كارت';
  else if (acting) status = bm ? 'ركّب مرحلتك من كروتك' : myU.done ? 'ضيف كروتك على الطاولة أو ارمي كارت' : 'نزّل مرحلتك لو جاهزة، أو ارمي كارت';
  else status = curTurnPl && !curTurnPl.on ? [`دور ${curTurnPl.name}…`, FB.UI.offlineBadgeEl(false, true)] : `دور ${curTurnPl ? curTurnPl.name : ''}…`;
  const tm = el('div', { class: 'tmr gz-cue-timer', id: 'tmr' }, '--');

  const mine = myU && el('div', { class: 'mph' }, el('div', { class: 'chips' }, spec.map((s, i) => el('span', { class: 'chip' + (filled.has(i) ? ' ok' : '') }, (filled.has(i) ? '✅ ' : '') + specLabel(s))),spec.distinctColors&&T('span','لونين مختلفين','chip')),
    g.cfg.order === 'any' && myTab.length === 0 && play && !g.pending && el('div', { class: 'pick' }, T('small', 'اختار مرحلتك:'),
      el('div', { class: 'nums' }, myU.rem.map(x => B(String(x), () => { bm = null; sel = []; toast = ''; send({ type: 'pick', ph: x }, { dedupeScope: 'unique' }); }, 'sm' + (myU.cur === x ? ' gold' : ''))))));

  let act = null;
  const topSkipOnly = Boolean(topD && isS(topD) && g.stock === 0 && g.discard.length === 1);
  if (drawing) {
    act = el('div', { class: 'ctl' },
      B(!g.stock && !g.discard.length?'العب من إيدك':`🂠 اسحب من الكومة`, () => send({ type: 'draw', src: 'stock' }), 'gold big'),
      B(topSkipOnly ? '⛔ خد التخطي (آخر كارت)' : topD && !isS(topD) ? '👆 خد المكشوفة' : '🚫 المكشوفة تخطي', () => send({ type: 'draw', src: 'discard' }), 'big', !topD || (isS(topD) && !topSkipOnly)),
      g.cfg.dig && B('📚 اختار من الكومة', () => { digOpen = true; digK = -1; render(); }, 'ghost big'));
  } else if (acting && bm) {
    const slots = el('div', { class: 'slots' }, spec.map((sp, i) => {
      if (filled.has(i)) return el('div', { class: 'slot done' }, T('b', specLabel(sp)), T('small', '✅ اتنزلت'));
      const cs = bm.slots[i] || [], r = buildGroup(sp, cs, bm.st[i],bm.mask);
      const shift = r.sMin < r.sMax && el('div', { class: 'shift' }, T('small', 'حرّك الجوكر'), B('◀', () => { bm.st[i] = Math.max(r.sMin, r.s - 1); render(); }, 'sm'), B('▶', () => { bm.st[i] = Math.min(r.sMax, r.s + 1); render(); }, 'sm'));
      const shown = r.g && isRun(sp[0]) ? r.g.cards.map(x => x.c) : cs;
      return el('div', { class: 'slot' + (bm.act === i ? ' act' : '') + (r.g ? ' valid' : ''), onclick: () => { bm.act = i; render(); } },
        el('div', { class: 'sh2' }, T('b', specLabel(sp)), T('small', r.g ? '✓ تمام' : cs.length ? r.err : cs.length + '/' + sp[1])),
        el('div', { class: 'cr big' }, shown.map(c => pcard(c, 'mini', () => { bm.slots[i] = bm.slots[i].filter(x => x !== c); render(); },bm.mask?.card===c?bm.mask.color:null)), cs.length < sp[1] && T('span', '＋', 'plus')), shift);
    }));
    const used = bm.slots.flat(), open = spec.map((_, i) => i).filter(i => !filled.has(i));
    const parts = open.filter(i => (bm.slots[i] || []).length > 0), ok = distinctOK(spec,[...myTab,...parts.map(i=>buildGroup(spec[i],bm.slots[i],bm.st[i],bm.mask).g).filter(Boolean)]) && parts.length > 0 && parts.every(i => buildGroup(spec[i], bm.slots[i], bm.st[i],bm.mask).g) && (!bm.mask || used.includes(bm.mask.card)) && (g.teams || parts.length === open.length);
    const left = hand.length - used.length - (bm.mask?1:0), bad = !g.cfg.float && left < 1;
    act = el('div', { class: 'builder' }, bm.mask && P_('🎭 استخدم '+cardName(bm.mask.card)+' كلون '+CNAME[bm.mask.color]), slots, toast && T('small', toast, 'warn'), el('div', { class: 'ctl' },
      !bm.mask && B('🪄 تلقائي', () => { const r = solveSlots(spec, open, hand,myTab); if (!r) { toast = 'مفيش تركيبة جاهزة في إيدك'; return render(); } toast = ''; open.forEach(i => { bm.slots[i] = r[i] || []; }); render(); }, 'big'),
      B('إلغاء', () => { bm = null; toast = ''; render(); }, 'ghost big'),
      B(bad ? 'سيب كارت للرمي' : '✅ نزّل', () => { send({ type: 'lay', ...(bm.mask ? {mask:bm.mask}:{}), groups: parts.map(i => ({ slot: i, cards: bm.slots[i], st: bm.st[i] })) }); bm = null; sel = []; render(); }, 'gold big', !ok || bad)));
  } else if (acting) {
    const one = sel.length === 1;
    const skipTarget=(p,i)=>i!==seat && canAttack(g,i,p.on);
    const targetSkip=one && isS(sel[0]) && g.players.some(skipTarget);
    if (skipq && one) {
      act = el('div', { class: 'mbar' }, T('small', '⛔ تمنع مين؟'), el('div', { class: 'row2' }, g.players.map((p, i) => !skipTarget(p,i) ? null : B(p.name, () => { send({ type: 'discard', c: sel[0], t: i }); sel = []; skipq = false; render(); }, 'gold')), B('إلغاء', () => { skipq = false; render(); }, 'ghost')));
    } else if (hitq) {
      act = el('div', { class: 'mbar' }, T('small', '✦ الجوكر يتحط فوق ولا تحت التسلسل؟'), el('div', { class: 'row2' }, B('⬆ فوق', () => { send({ type: 'hit', gid: hitq.gid, cards: sel, end: 'hi' }); sel = []; hitq = null; render(); }, 'gold'), B('⬇ تحت', () => { send({ type: 'hit', gid: hitq.gid, cards: sel, end: 'lo' }); sel = []; hitq = null; render(); }, 'gold'), B('إلغاء', () => { hitq = null; render(); }, 'ghost')));
    } else act = el('div', { class: 'ctl' },
      !myU.done && B('🧩 نزّل المرحلة', () => { const open = spec.map((_, i) => i).filter(i => !filled.has(i)); bm = { slots: spec.map(() => []), act: open[0], st: [] }; sel = []; render(); }, 'gold big'),
      B(targetSkip ? '⛔ ارمي وامنع' : '🗑️ ارمي', () => { if (targetSkip) { skipq = true; return render(); } send({ type: 'discard', c: sel[0],plain:true }); sel = []; render(); }, 'big', !one),
      myU.done && sel.length > 0 && T('small', 'دوس على مجموعة منوّرة في الطاولة عشان تضيف عليها', 'hint'));
  }

  const inB = bm ? bm.slots.flat() : [];
  const handEl = el('div', { class: 'hand gz-cue-secret' }, sortHand(hand).filter(c => !inB.includes(c) && bm?.mask?.cost!==c).map(c => pcard(c, (sel.includes(c) ? 'sel ' : '') + (acting && !bm ? 'ok' : ''), () => {
    if (drawing && canUse(g,c,myU)) return startChoice(c);
    if (bm && acting) {
      if (!isNat(c)&&!isW(c)) return;
      const i = bm.act; const sp = spec[i];
      if (i == null || !sp || filled.has(i) || bm.slots[i].length >= sp[1]) { toast = 'الخانة دي مليانة، اختار خانة تانية'; return render(); }
      toast = ''; bm.slots[i].push(c);
      if (bm.slots[i].length >= sp[1]) { const nx = spec.map((_, k) => k).find(k => !filled.has(k) && bm.slots[k].length < spec[k][1]); if (nx != null) bm.act = nx; }
      Sound.play('sel'); return render();
    }
    if (!acting) return; Sound.play('sel'); sel = sel.includes(c) ? sel.filter(x => x !== c) : [...sel, c]; skipq = false; hitq = null; render();
  },bm?.mask?.card===c?bm.mask.color:null)), hand.length === 0 && seat >= 0 && T('small', 'إيدك فاضية!', 'dim'));

  const dock = el('div', { class: 'dock panel' + (myTurn ? ' mine gz-cue-turn' : '') }, el('div', { class: 'srow' }, T('p', status, 'ins'), (myTurn || g.pending) && tm), mine, act, myTurn && !bm && !hitq && !skipq && expanded(g) && xControls(g,myU), handEl);

  let sheet = play && xModal(g);
  if (digOpen && drawing) {
    const n = g.discard.length;
    sheet = el('div', { class: 'veil' }, el('div', { class: 'sheet' }, T('h2', '📚 كومة الرمي'), P_('اختار كارت (لازم تاخد معاه كل اللي فوقه). التخطي ما ينفعش.'),
      el('div', { class: 'pilegrid' }, g.discard.map((c, k) => ({ c, k })).reverse().map(x => pcard(x.c, (digK === x.k ? 'sel ' : '') + (g.discard.slice(x.k).some(isS) ? 'no' : ''), () => { if (g.discard.slice(x.k).some(isS)) return; digK = x.k; render(); }))),
      el('div', { class: 'ctl' }, B(digK >= 0 ? `خد ${n - digK} كروت` : 'اختار كارت', () => { send({ type: 'draw', src: 'dig', k: digK }); digOpen = false; render(); }, 'gold big', digK < 0), B('إلغاء', () => { digOpen = false; render(); }, 'ghost big'))));
  }
  if (g.aborted) {
      sheet=el('div',{class:'veil'},el('div',{class:'sheet'},T('h2','الماتش انتهى من غير نتيجة'),
        P_('مفيش منافس بعد الطرد. الماتش مش هيتحسب في الترتيب.'),
        H_ ? B('رجوع للأوضة',()=>send({type:'lobby'}),'gold big') : P_('مستنيين مدير الغرفة')));
    } else if (g.phase === 'roundEnd' || g.phase === 'over') {
    const r = g.res, over = g.phase === 'over', sorted = g.units.filter(u=>g.players.some(p=>!p.removed && p.uk===u.k)).sort((a, b) => a.score - b.score);
    const canNext = H_ || (g.players[g.starter] && g.players[g.starter].u === v.sid), nmU = k => g.units.find(u => u.k === k).name;
    sheet = el('div', { class: 'veil' }, el('div', { class: 'sheet' },
      over ? [T('div', '🏆', 'trophy'), T('h2', r.winners.length > 1 ? 'تعادل! ' + r.winners.map(nmU).join(' و ') : nmU(r.winners[0]) + ' كسب المباراة!'), r.fin.length > 1 && P_('أكتر من واحد كمّلوا المرحلة الأخيرة — فاز الأقل نقط')]
        : [T('h2', `🏁 ${g.players[r.w].name} خلّص كروته`), P_('الجولة اللي جاية بتبدأ بـ ' + g.players[g.starter].name)],
      el('div', { class: 'rhands' }, g.players.map((p, i) => {
        if (p.removed) return null;
        const on = p.on !== false;
        return el('div', { class: 'rh' + (on ? '' : ' gz-player-offline') },
          el('b', {}, window.GamiezFirebase.UI.presenceDotEl(on), p.name + (i === seat ? ' (أنت)' : '') + (i === r.w ? ' 🏁' : ''), window.GamiezFirebase.UI.offlineBadgeEl(on, true)),
          r.breakdown && P_('أساسي '+r.breakdown[i][0]+' · أكشن '+r.breakdown[i][1]+' · نادر '+r.breakdown[i][2]),
          T('small', r.pts[i] + ' نقطة' + (r.done[p.uk] && !g.teams ? ' · نزّل المرحلة ' + r.curs[p.uk] + ' ✅' : '') + (g.teams ? '' : !r.done[p.uk] ? ' · هيعيد المرحلة ' + r.curs[p.uk] : '')));
      })),
      el('table', { class: 'scoret' }, el('tbody', {}, sorted.map(u => el('tr', {}, T('td', u.name), T('td', r.done[u.k] ? '✅ م' + r.curs[u.k] : '🔁 م' + r.curs[u.k]), T('td', '+' + r.gain[u.k]), T('td', u.score, 'tot'))))),
      H_ && !over && bridge.kickPanel(g), over ? (H_ ? B('🔄 ماتش جديد', () => send({ type: 'lobby' }, { dedupeScope: 'unique' }), 'gold big') : P_('مستنيين صاحب الطاولة…'))
        : (canNext ? B('الجولة اللي بعدها ⬅', () => send({ type: 'next' }), 'gold big') : P_(`مستنيين ${g.players[g.starter].name} أو صاحب الطاولة…`))));
  }

  const logBox = el('details', { class: 'panel' }, el('summary', {}, '📜 سجل اللعب'), el('div', { class: 'log' }, g.log.map(l => T('div', l, 'lg'))));
  logBox.open = logOpen; logBox.ontoggle = () => (logOpen = logBox.open);
  const y = scrollY, handY = document.querySelector('.hand')?.scrollTop || 0;
  screen(top, pl, tbl, dock, H_ && play && bridge.kickPanel(g), logBox, rules(), sheet);
  fanHand();
  handEl.scrollTop=handY;
  const active=pl.querySelector('.turn');
  if(active && pl.scrollHeight>pl.clientHeight)
    pl.scrollTop=active.getBoundingClientRect().top-pl.getBoundingClientRect().top-5;
  if (sheet) {
    sheet.querySelector('.sheet').append(bridge.exitButton());
    for (const node of $('view').children) node.inert = node!==sheet;
    sheet.querySelector('button:enabled')?.focus({preventScroll:true});
  }
  scrollTo({top:y,behavior:'instant'});
  timerTick();
}

(async function boot() {
  try {
    if(!navigator.onLine)throw new Error('offline');
    const {verifiedTable}=await import('./verified-lobby.mjs');
    bridge=verifiedTable(lobbyAdapter,s=>s,
      ['draw','pick','discard','lay','hit','assign','respond','use','next'],renderVerified);
    await bridge.init();
    const menu=$('gz-options-menu');
    if(menu)menu.append(el('label',{class:'volume'},'مستوى الصوت',el('input',{type:'range',min:0,max:1,step:.05,value:Sound.level,oninput:e=>Sound.volume(+e.target.value)})));
  } catch (error) {
    screen(title(),P_(navigator.onLine?'تعذّر الاتصال بمحرك اللعبة. جرّب تاني.':'محتاج إنترنت عشان تلعب أونلاين'),B('حاول تاني',()=>location.reload(),'gold'),rules());
    return;
  } finally {
    document.getElementById('gameLoading').hidden = true;
  }
  const rejoined = await bridge.tryAutoRejoin();
  if (!rejoined) home();
})();
