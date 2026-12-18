'use strict';
const MAXP = 8;
const DEFSET = { order: 'seq', pack:'master', customPhases:[11], float: false, dig: false, teams: false, turn: 90 };
const COLS = ['r', 'b', 'g', 'y'], CNAME = { r: 'أحمر', b: 'أزرق', g: 'أخضر', y: 'أصفر' }, SHAPE = { r: '▲', b: '●', g: '■', y: '◆' };
const PH = {
  1: [['set', 3], ['set', 3]], 2: [['set', 3], ['run', 4]], 3: [['set', 4], ['run', 4]],
  4: [['run', 7]], 5: [['run', 8]], 6: [['run', 9]], 7: [['set', 4], ['set', 4]],
  8: [['color', 7]], 9: [['set', 5], ['set', 2]], 10: [['set', 5], ['set', 3]],
  11:[['set',2],['set',2],['set',2]], 12:[['set',3],['color',4]],
  13:[['evenColor',4],['set',3]], 14:[['run',4],['run',4]],
  15:[['colorRun',4],['set',3]], 16:[['color',4],['color',4]],
  17:[['colorRun',5]], 18:[['rainbowSet',4],['run',4]],
  19:[['hi',6],['set',3]], 20:[['colorRun',5],['set',4]]
};
PH[16].distinctColors=true;
const difficulty=[11,1,12,8,2,4,9,7,3,16,13,5,17,14,10,19,15,6,18,20];
const packs={master:'الماستر',all20:'الماراثون',classic:'الكلاسيكية',shuffle10:'عشوائية ١٠',quick5:'سريعة ٥',custom:'مخصصة'};
const phaseIds=Object.keys(PH).map(Number);
function phaseList(cfg){
  if(cfg.pack==='custom') return [...cfg.customPhases];
  if(['quick5','shuffle10'].includes(cfg.pack)){
    const chosen=shuffle([...phaseIds]).slice(0,cfg.pack==='quick5'?5:10);
    return difficulty.filter(i=>chosen.includes(i));
  }
  return phaseIds.filter(i=>cfg.pack==='all20'||(cfg.pack==='classic'?i<=10:i>10));
}
const labels={set:'نفس الرقم',run:'تسلسل',color:'نفس اللون',colorRun:'تسلسل بلون واحد',rainbowSet:'نفس الرقم بألوان مختلفة',hi:'من ٧ لـ١٢',lo:'من ١ لـ٦',evenColor:'زوجي بلون واحد',oddColor:'فردي بلون واحد'};
const specLabel=([t,n])=>n+' · '+labels[t];
const phLabel=p=>PH[p].map(specLabel).join(' + ')+(PH[p].distinctColors?' (لونين مختلفين)':'');
const AV = ['🦊', '🐼', '🦁', '🐯', '🐸', '🦉', '🐳', '🐧'], PC = ['#ef5350', '#42a5f5', '#66bb6a', '#ffca28', '#ab47bc', '#ff8a50', '#28dacb', '#dda1ff'];
const isW=c=>typeof c==='string'&&/^(?:W[1-8](?:#2)?|X:goldWild:1)$/.test(c);
const isS=c=>typeof c==='string'&&/^S[1-4](?:#2)?$/.test(c);
const isNat=c=>typeof c==='string'&&/^[rbgy](?:[1-9]|1[0-2])[ab](?:#2)?$/.test(c);
const col=c=>c[0],num=c=>isNat(c)?parseInt(c.slice(1),10):0;
const ptsOf = c => xKey(c) ? (rare(c) ? 25 : 15) : isW(c) ? 25 : isS(c) ? 15 : num(c) >= 10 ? 10 : 5;
function deck() {
  const d = [];
  for (const c of COLS) for (let n = 1; n <= 12; n++) for (const k of ['a', 'b']) d.push(c + n + k);
  for (let i = 1; i <= 8; i++) d.push('W' + i);
  for (let i = 1; i <= 4; i++) d.push('S' + i);
  return d;
}
const cardName = c => xKey(c) ? P20[xKey(c)][1] : isW(c) ? 'جوكر' : isS(c) ? 'تخطي' : num(c) + ' ' + CNAME[col(c)];
const rid = () => Math.random().toString(36).slice(2, 10);
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; }
const clampSet = o => ({ mode: typeof o.mode==='string' && Object.hasOwn(modes,o.mode) ? o.mode : 'classic',
  cards: cardCounts(o.mode,o.cards), order: o.order === 'any' ? 'any' : 'seq', pack:typeof o.pack==='string'&&Object.hasOwn(packs,o.pack)?o.pack:'master', customPhases:phaseIds.filter(i=>Array.isArray(o.customPhases)?o.customPhases.includes(i):i===11), float: !!o.float, dig: !!o.dig, teams: !!o.teams, turn: Math.max(30, Math.min(180, Math.round(+o.turn/15)*15 || 90)) });

const isRun=t=>t==='run'||t==='colorRun';
const suitOnly=t=>['color','evenColor','oddColor','colorRun'].includes(t);
function rankOK(t,v){
  if(!Number.isInteger(v)||v<1||v>12) return false;
  return t==='hi'?v>=7:t==='lo'?v<=6:t==='evenColor'?v%2===0:t==='oddColor'?v%2===1:true;
}
function buildGroup([t,n],cards,st,mask){
  if(!Array.isArray(cards)||!Object.hasOwn(labels,t)||new Set(cards).size!==cards.length||cards.some(c=>!isNat(c)&&!isW(c))) return {err:'اختار أرقام أو جوكر من غير تكرار الكارت'};
  if(cards.length!==n) return {err:cards.length<n?'ناقص '+(n-cards.length):'كروت زيادة'};
  const nat=cards.filter(isNat), wl=cards.filter(isW);
  if(!nat.length) return {err:'لازم كارت عادي واحد على الأقل'};
  const suit=c=>mask?.card===c?mask.color:col(c);
  const k=suit(nat[0]),v=num(nat[0]);
  if(nat.some(c=>!rankOK(t,num(c))||!COLS.includes(suit(c)))) return {err:'راجع الأرقام المطلوبة'};
  if(suitOnly(t)&&nat.some(c=>suit(c)!==k)) return {err:'لازم نفس اللون'};
  const set=t==='set'||t==='rainbowSet';
  if(set&&nat.some(c=>num(c)!==v)) return {err:'لازم نفس الرقم'};
  const free=COLS.filter(color=>!nat.some(c=>suit(c)===color));
  if(t==='rainbowSet'&&free.length!==4-nat.length) return {err:'كل كارت لازم لون مختلف'};
  const g={t,cards:[]};
  if(set) g.v=v;
  if(suitOnly(t)) g.col=k;
  const entry=(c,value)=>({c,v:value,...(mask?.card===c?{color:mask.color,masked:true}:{})});
  if(!isRun(t)){
    g.cards=cards.map(c=>{
      const item=entry(c,set?v:num(c));
      if(isW(c)&&t==='rainbowSet') item.color=free.shift();
      return item;
    });
    return {g};
  }
const ns = nat.map(num).sort((a, b) => a - b);
if (new Set(ns).size !== ns.length) return { err: 'الأرقام متكررة' };
const lo = ns[0], hi = ns[ns.length - 1], gaps = hi - lo + 1 - ns.length;
if (gaps > wl.length) return { err: 'محتاج جوكر زيادة عشان التسلسل' };
const sMin = Math.max(1, hi - n + 1), sMax = Math.min(lo, 13 - n);
if (sMin > sMax) return { err: 'التسلسل بيعدّي 12' };
const s = Number.isInteger(st) && st >= sMin && st <= sMax ? st : sMax;
const nm = new Map(nat.map(c => [num(c), c])), ws = [...wl], out = [];

  for(let v=s;v<s+n;v++) g.cards.push(entry(nm.get(v)||ws.shift(),v));
  return {g,sMin,sMax,s};
}
// Return a new group. The caller commits only after checking ownership.
function tryHit(gr,c,end){
  if((end!=null&&end!=='lo'&&end!=='hi')||(!isNat(c)&&!isW(c))||gr.cards.some(x=>x.c===c)) return false;
  const w=isW(c),n=num(c);
  if(!w&&(!rankOK(gr.t,n)||(gr.col&&col(c)!==gr.col)||(gr.v&&n!==gr.v))) return false;
  const cards=gr.cards.slice();
  if(isRun(gr.t)){
    const lo=cards[0].v-1, hi=cards.at(-1).v+1;
    const left=w?end==='lo'||(!end&&hi>12):n===lo;
    if(left&&lo>=1) cards.unshift({c,v:lo});
    else if(!left&&hi<=12&&(w||n===hi)) cards.push({c,v:hi});
    else return false;
  } else cards.push({c,v:gr.v||n});
  return {...gr,cards};
}
const canHit=(gr,c)=>!!tryHit(gr,c);
function distinctOK(spec,groups){
  return !spec.distinctColors||new Set(groups.map(g=>g.col)).size===groups.length;
}
// Search small hands lazily. Bound work when deep discard draws make a huge hand.
function solveSlots(spec,slots,hand,existing=[]){
  let budget=30000;
  const pool=hand.filter(c=>isNat(c)||isW(c)).sort((a,b)=>Number(isW(a))-Number(isW(b)));
  function search(i,avail,groups,cs=[],start=0){
    if(i===slots.length) return {};
    if(--budget<0) return null;
    const slot=slots[i],sp=spec[slot];
    if(cs.length===sp[1]){
      const {g}=buildGroup(sp,cs);
      if(!g||!distinctOK(spec,[...groups,g])) return null;
      const rest=search(i+1,avail.filter(c=>!cs.includes(c)),[...groups,g]);
      return rest&&{...rest,[slot]:cs};
    }
    for(let j=start;j<=avail.length-sp[1]+cs.length&&budget>0;j++){
      const next=[...cs,avail[j]];
      if(next.length>1&&!isRun(sp[0])&&!buildGroup([sp[0],next.length],next).g) continue;
      const r=search(i,avail,groups,next,j+1);
      if(r) return r;
    }
    return null;
  }
  return search(0,pool,existing);
}
function ev(S, type, o = {}) { const g = S.g; g.ev = { n: ++g.seq, type, ...o }; }
function addLog(S, x) { const g = S.g; g.log.push(x); if (g.log.length > 25) g.log.shift(); }
const unitOf = (g, p) => g.units[p.uk];
function setDl(S, ms, ctx) {
  const g = S.g, now = ctx.serverNow();
  g.dl = now + ms;
  g.timer = ctx.buildTimer({ phaseId: 'p_' + (++g.tseq), durationMs: ms, serverNowMs: now });
}

function startGame(S, ctx) {
  const ids = S.order.filter(u => ctx.isOnline(u)).slice(0, MAXP);
  if (ids.length < 2) return;
  const cfg = clampSet(S.set); cfg.teams = cfg.teams && [4,6].includes(ids.length);
  cfg.multiplier = ids.length > 6 ? 2 : 1;
  const list=phaseList(cfg);
  if(!list.length) return;
  cfg.phases=list;
  const players = ids.map((u, i) => ({ u, name: S.m[u].n, hand: [], skipped: false, uk: cfg.teams ? 'T' + (i % 2) : u }));
  const units = {}, uorder = [], mk = (k, name) => { units[k] = { k, name, rem: [...list], cur: list[0], score: 0, done: false }; uorder.push(k); };
  if (cfg.teams) { mk('T0', 'فريق 1'); mk('T1', 'فريق 2'); } else players.forEach(p => mk(p.u, p.name));
  S.matchPlayers = players.map(pl => pl.u);
  S.g = { gid: rid(), retired: [], mixes: 0, seq: 0, tseq: 0, gc: 0, cfg, teams: cfg.teams, round: 0, phase: 'play', step: 'draw', turn: 0, starter: 0, players, units, uorder, tab: [], stock: [], discard: [], res: null, ev: { n: 0 }, log: [], dl: 0, timer: null };
  newRound(S, 0, ctx);
}

function newRound(S, st, ctx) {
  const g = S.g, d = shuffle(pack(g.cfg,g.retired));
  Object.assign(g,{dir:1,extra:false,again:false,used:false,pending:null});
  g.receipts=null; g.round++; g.res = null; g.phase = 'play'; g.step = 'draw'; g.tab = [];
  g.players.forEach(p => { p.protected = false; p.hand = d.splice(0, 10); p.skipped = false; });
  const f = d.findIndex(c => !isS(c) && !xKey(c)); g.discard = d.splice(f, 1); g.stock = d;
  g.uorder.forEach(k => { const u = g.units[k]; u.done = false; u.cur = u.rem[0]; });
  g.starter = st % g.players.length; g.turn = g.starter; setDl(S, g.cfg.turn * 1000, ctx);
  ev(S, 'round'); addLog(S, `🃏 الجولة ${g.round}: ${g.players[g.turn].name} بيبدأ`);
}

function endTurn(S, ctx) {
  const g = S.g, n = g.players.length;
  g.used = false;
  g.extra = !!g.again;
  g.again = false;
  if (!g.extra) for (let k = 0; k < n + 1; k++) {
    g.turn = (g.turn + g.dir + n) % n; const p = g.players[g.turn];
    if (p.skipped) { p.skipped = false; addLog(S, `⛔ ${p.name} اتمنع وضيّع دوره`); continue; }
    p.protected = false;
    break;
  }
  g.step = 'draw'; setDl(S, g.cfg.turn * 1000, ctx);
}

const actor = (S, a, step) => { const g = S.g, p = g.players[g.turn]; return g.phase === 'play' && p && p.u === a.id && g.step === step ? p : null; };

function doDraw(S, a, ctx) {
  const g = S.g, p = actor(S, a, 'draw'); if (!p) return false;
  const topSkipOnly = g.stock.length === 0 && g.discard.length === 1 && isS(g.discard[0]);
  if (!['stock','discard','dig'].includes(a.src) || (a.src==='dig' && !g.cfg.dig)) return false;
  if (a.src === 'discard') {
    const t = g.discard[g.discard.length - 1];
    if (!t || (isS(t) && !topSkipOnly)) return false;
    p.hand.push(g.discard.pop()); ev(S, 'draw', { p: g.turn, src: 'd', n: 1 });
  } else if (a.src === 'dig' && g.cfg.dig) {
    const k = a.k; if (!Number.isInteger(k) || k < 0 || k >= g.discard.length || g.discard.slice(k).some(isS)) return false;
    const tk = g.discard.splice(k); p.hand.push(...tk);
    ev(S, 'draw', { p: g.turn, src: 'd', n: tk.length }); addLog(S, `📚 ${p.name} خد ${tk.length} كروت من كومة الرمي`);
  } else {
    refill(S);
    if (!g.stock.length) {
      if (topSkipOnly) { p.hand.push(g.discard.pop()); ev(S, 'draw', { p: g.turn, src: 'd', n: 1 }); }
      else if (g.discard.length) { p.hand.push(g.discard.pop()); ev(S,'draw',{p:g.turn,src:'d',n:1}); }
      else addLog(S,'الكومتين فاضيين، العب وارمي من إيدك');
    } else {
      p.hand.push(g.stock.pop()); ev(S, 'draw', { p: g.turn, src: 's', n: 1 });
    }
  }
  g.step = 'act';
  return true;
}

function doLay(state,a,ctx){
  const S={...state,g:JSON.parse(JSON.stringify(state.g))};
  return applyLay(S,a,ctx)?S:null;
}
function applyLay(S, a, ctx) {
  const g = S.g, p = actor(S, a, 'act'); if (!p) return false;
  const u = unitOf(g, p); if (u.done || !Array.isArray(a.groups)) return false;
  const mask = a.mask;
  if (mask && (g.used || !g.cfg.cards?.disguise || !p.hand.includes(mask.cost) ||
      xKey(mask.cost)!=='disguise' || !p.hand.includes(mask.card) || !isNat(mask.card) ||
      !COLS.includes(mask.color) || mask.color===col(mask.card))) return false;
  const spec = PH[u.cur], filled = new Set(g.tab.filter(x => x.uk === u.k).map(x => x.slot)), built = [], all = [];
  for (const gr of a.groups) {
    if (!gr || !Number.isInteger(gr.slot) || gr.slot < 0 || gr.slot >= spec.length || filled.has(gr.slot) || built.some(b => b.slot === gr.slot) || !Array.isArray(gr.cards)) return false;
    if (gr.cards.some(c => typeof c !== 'string' || !p.hand.includes(c))) return false;
    const r = buildGroup(spec[gr.slot], gr.cards, gr.st, mask); if (!r.g) return false;
    built.push({ slot: gr.slot, ...r.g }); all.push(...gr.cards);
  }
  if (!distinctOK(spec,[...g.tab.filter(x=>x.uk===u.k),...built])) return false;
  if (!built.length || new Set(all).size !== all.length) return false;
  if (!g.teams && built.length !== spec.length) return false;
  if (mask && !all.includes(mask.card)) return false;
  if (!g.cfg.float && p.hand.length - all.length - (mask ? 1 : 0) < 1) return false;
  if (mask) { bin(g,take(p,mask.cost)); g.used=true; announce(S,'🎭 '+p.name+' غيّر لون كارت','disguise',g.turn); }
  p.hand = p.hand.filter(c => !all.includes(c));
  built.forEach(b => g.tab.push({ id: 'G' + (++g.gc), uk: u.k, by: g.turn, ...b }));
  if (spec.every((_, i) => g.tab.some(x => x.uk === u.k && x.slot === i))) u.done = true;
  markGold(g,p);
  ev(S, 'lay', { p: g.turn, uk: u.k, ids: all, done: u.done });
  addLog(S, u.done ? `✅ ${g.teams ? u.name + ' (' + p.name + ')' : p.name} نزّل المرحلة ${u.cur}` : `🧩 ${p.name} نزّل جزء من مرحلة ${u.name}`);
  if (!p.hand.length) roundEnd(S, g.turn, ctx);
  return true;
}

function doHit(S, a, ctx) {
  const g = S.g, p = actor(S, a, 'act'); if (!p) return false;
  const u = unitOf(g, p); if (!u.done || !Array.isArray(a.cards)) return false;
  const gr = g.tab.find(x => x.id === a.gid); if (!gr) return false;
  // أولوية للكروت العادية قبل الجوكر عند الإضافة
  if (a.cards.some(c=>(!isNat(c)&&!isW(c)) || !p.hand.includes(c)) || new Set(a.cards).size!==a.cards.length) return false;
  let rem = [...a.cards].sort((a1, b1) => (isW(a1) ? 1 : 0) - (isW(b1) ? 1 : 0));
  const placed = []; let prog = true;
  while (prog) {
    prog = false;
    for (const c of rem) {
      if (!g.cfg.float && p.hand.length - placed.length <= 1) break;
      const next=tryHit(gr,c,a.end); if(next){ gr.cards=next.cards; placed.push(c); rem = rem.filter(x => x !== c); prog = true; break; }
    }
  }
  if (!placed.length) return false;
  p.hand = p.hand.filter(c => !placed.includes(c));
  markGold(g,p);
  ev(S, 'hit', { p: g.turn, gid: gr.id, ids: placed }); addLog(S, `➕ ${p.name} ضاف ${placed.length} على مرحلة ${g.units[gr.uk].name}`);
  if (!p.hand.length) roundEnd(S, g.turn, ctx);
  return true;
}

function doDiscard(S, a, ctx) {
  const g = S.g, p = actor(S, a, 'act'); if (!p || typeof a.c !== 'string' || !p.hand.includes(a.c)) return false;
  let t = -1;
  if(isS(a.c)){
    if(!a.plain) return playExpansion(S,a,ctx);
    if(g.players.some((pl,i)=>canAttack(g,i,ctx.isOnline(pl.u)))) return false;
  }
bin(g,take(p,a.c));
  ev(S, 'discard', { p: g.turn, c: a.c, t });
  if (!p.hand.length) { roundEnd(S, g.turn, ctx); return true; }
  endTurn(S, ctx);
  return true;
}

function roundEnd(S, w, ctx) {
  const g = S.g, wk = g.players[w].uk;
  const pts = g.players.map((p, i) => (g.teams ? p.uk === wk : i === w) ? 0 : p.hand.reduce((s, c) => s + ptsOf(c), 0));
  const gain = {}, done = {}, curs = {}, fin = []; g.uorder.forEach(k => (gain[k] = 0));
  g.players.forEach((p, i) => { gain[p.uk] += pts[i]; });
  g.uorder.forEach(k => { const u = g.units[k]; u.score += gain[k]; done[k] = u.done; curs[k] = u.cur; if (u.done) { u.rem = u.rem.filter(x => x !== u.cur); if (!u.rem.length) fin.push(k); } });
  g.res = { w, breakdown:g.players.map((p,i)=>pts[i]?breakdown(p.hand):[0,0,0]), pts, gain, done, curs, fin, winners: [] };

  for (const p of g.players) for (const c of p.hand) if (rare(c)) retire(g,c);
  for (const gr of g.tab) for (const x of gr.cards) if (rare(x.c)) retire(g,x.c);
  g.again=false;
  if (fin.length) { const mn = Math.min(...fin.map(k => g.units[k].score)); g.res.winners = fin.filter(k => g.units[k].score === mn); g.phase = 'over'; } else g.phase = 'roundEnd';
  g.dl = 0; g.timer = ctx.buildTimer({ phaseId: g.phase, durationMs: 0, status: 'ended' });
  g.starter = (g.starter + 1) % g.players.length;
  ev(S, 'end', { w }); addLog(S, `🏁 ${g.players[w].name} خلّص كروته`);
}

const autoDiscard = p => { const h = p.hand, nat = h.filter(isNat), w = h.filter(isW), pool = nat.length ? nat : w.length ? w : h; return pool.reduce((b, c) => ptsOf(c) > ptsOf(b) ? c : b); };
