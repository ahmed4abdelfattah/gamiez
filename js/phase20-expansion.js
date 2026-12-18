'use strict';
// Shared by the host reducer and the local card catalogue. Only the host draws.
const P20 = {
  steal: ['🥷','الحرامي',2,'#713db5','اسرق كارت عشوائي من إيد لاعب.','اختار سارة، والكارت يروح لإيدك من غير ما حد تاني يشوفه.'],
  swap: ['⇄','التبديل',2,'#087b78','بدّل كارت من إيدك بكارت عشوائي من إيد لاعب.','ادّي عمر الـ٣ وخد كارت عشوائي. لو عكس الهجوم هو اللي بيختار كارت من عنده.'],
  shield: ['🛡','الدرع',2,'#2059bf','صدّ هجوم واحد، حتى لو اتعكس عليك.','لو حد منعك من دورك، استخدم الدرع عشان تلعب عادي.'],
  spy: ['◉','الجاسوس',2,'#4c238a','شوف إيد لاعب لوحدك ٥ ثواني.','اختار علي وشوف لو معاه الرقم اللي محتاجه.'],
  magnet: ['🧲','المغناطيس',2,'#a92d43','خد كارت من آخر ٥ في الرمي وسيب الباقي بترتيبه.','خد الـ٧ من تحت المكشوفة من غير ما تاخد اللي فوقها.'],
  extra: ['⚡','فرصة إضافية',1,'#945908','العب دور كامل كمان. مفيش فرصتين ورا بعض.','هتسحب تاني فورًا لو الجولة لسه شغالة.'],
  reverse: ['↶','اعكس',2,'#c54d11','غيّر اتجاه اللعب. مع لاعبين الدور بيروح للتاني عادي.','لو الدور ماشي يمين، اللي على شمالك هيلعب بعدك.'],
  sniper: ['🎯','القناص',1,'#ab1646','اطلب رقم من ١ لـ١٢ من لاعب. لو معاه أكتر من نسخة هتاخد واحدة عشوائي.','اطلب ٧. لو معهوش، الكارت بيروح عليك. الجوكر مش محسوب.'],
  mirror: ['🪞','المراية',1,'#536679','ارجع الهجوم لصاحبه مرة واحدة. يقدر يصدّه بدرع.','لو حد رمى عليك قنبلة هيسحب هو كارتين.'],
  bomb: ['💣','القنبلة',2,'#871a20','خلّي لاعب يسحب كارتين زيادة من غير ما يضيّع دوره.','اختار أحمد وهو فاضله كارت، يبقى معاه ٣.'],
  goldWild: ['✦','الجوكر الذهبي',1,'#8c3896','جوكر لأي لون أو رقم. صاحبه يقدر يغيّر تعيينه مرة مع الحفاظ على صحة المجموعة.','غيّر لونه في تسلسل، أو بدّل مكانه مع جوكر عادي في نفس التسلسل.'],
  chaos: ['🌀','الفوضى',1,'#633cb4','كل لاعب معاه كارت يختار في السر خلال ١٠ ثواني. الكروت بتتنقل مع اتجاه اللعب مرة واحدة.','لو ما اخترتش، هنختار لك عشوائي. لازم لاعبين على الأقل بعد صرف الكارت.'],
  recycle: ['♻','إعادة التدوير',1,'#06714e','بدّل من كارت لـ٣ من إيدك بنفس العدد من الكومة.','ارمي رقمين مش محتاجهم واسحب اتنين غيرهم.'],
  genie: ['🧞','المارد',1,'#036979','شوف أول ٥ كروت متاحة في الكومة واختار واحد. الباقي بيرجع فوق متلخبط.','اختار الجوكر وسيب باقي الكروت من غير ما حد يشوفها.'],
  disguise: ['🎭','التنكر',1,'#ae226d','غيّر لون كارت رقم في إيدك لآخر الجولة وقت تنزيل المرحلة.','خلّي الـ٤ الأحمر أزرق عشان تكمّل ٧ كروت زرقا.'],
  unlock: ['🔑','فك القيد',1,'#92591a','بعد ما تنزّل مرحلتك، حط رقم طبيعي مكان جوكر عادي على الطاولة وخده.','حط ٦ مكان الجوكر بين ٥ و٧. الجوكر الذهبي ما يتفكش.']
};
const rareKeys = new Set(['goldWild','chaos','recycle','genie','disguise','unlock']);
const attacks = new Set(['steal','swap','spy','sniper','bomb','skip']);
const modes = {classic:'الكلاسيكي',action:'الأكشن',chaos:'الفوضى',custom:'مخصص'};
const xKey = c => typeof c === 'string' && c.startsWith('X:') ? c.split(':')[1] : '';
const rare = c => rareKeys.has(xKey(c));
const pickRandom = list => list[Math.floor(Math.random()*list.length)];
const expanded = g => Object.values(g.cfg.cards || {}).some(Boolean);
function cardCounts(mode, values = {}) {
  return Object.fromEntries(Object.entries(P20).map(([k,d]) => {
    const count = mode === 'custom' ? values?.[k] : mode === 'chaos' || (mode === 'action' && !rareKeys.has(k)) ? d[2] : 0;
    return [k, Number.isInteger(count) && count > 0 ? Math.min(count, rareKeys.has(k) ? 1 : 4) : 0];
  }));
}
function pack(cfg, retired = []) {
  const cards = deck();
  if (cfg.multiplier === 2) cards.push(...cards.map(c => c+'#2'));
  for (const [key,n] of Object.entries(cfg.cards || {})) {
    for (let i=1;i<=n;i++) {
      const id = 'X:'+key+':'+i;
      if (!retired.includes(id)) cards.push(id);
    }
  }
  return cards;
}
function breakdown(hand) {
  const totals = [0,0,0];
  for (const c of hand) totals[rare(c) ? 2 : xKey(c) ? 1 : 0] += ptsOf(c);
  return totals;
}
function retire(g,c) {
  if (!g.retired.includes(c)) g.retired.push(c);
}
function bin(g,c) {
  if (rare(c)) retire(g,c);
  else g.discard.push(c);
}
function take(p,c) {
  const i = p.hand.indexOf(c);
  if (i < 0) throw Error('الكارت مش في الإيد');
  return p.hand.splice(i,1)[0];
}
function announce(S,text,kind='',from=-1,to=-1,seats=[]) {
  const g = S.g;
  addLog(S,text);
  g.receipts=null;
  g.notice = {n:(g.notice?.n || 0)+1,text,kind,from,to,seats};
}
function refill(S) {
  const g = S.g;
  if (g.stock.length || g.discard.length < 2) return;
  const top = g.discard.pop();
  g.stock = shuffle(g.discard);
  g.discard = [top];
  g.mixes = (g.mixes || 0)+1;
  addLog(S,'🔀 الكروت اتخلطت من جديد!');
}
function drawMany(S,p,n) {
  for (let i=0;i<n;i++) {
    refill(S);
    if (!S.g.stock.length) return i;
    p.hand.push(S.g.stock.pop());
  }
  return n;
}
function turnOrder(g) {
  const n = g.players.length;
  return g.players.map((_,i)=>(g.turn + n + i*g.dir)%n);
}
function canAttack(g,i,on) {
  const p = g.players[i];
  return Number.isInteger(i) && i!==g.turn && !!p && (!g.teams || p.uk!==g.players[g.turn].uk) && !p.protected && on && (p.hand ? p.hand.length : p.n)>0;
}
// Called only after all consequences (including a reflected attack) are final.
function finishAction(S,ctx) {
  const g=S.g, q=g.pending;
  if (q?.cost) bin(g,q.cost);
  g.pending=null;
  const winner=turnOrder(g).find(i=>!g.players[i].hand.length);
  if (winner!==undefined) roundEnd(S,winner,ctx);
  else endTurn(S,ctx);
  return true;
}
function waitFor(S,ctx,q,stage,ms) {
  q.stage=stage;
  S.g.pending=q;
  setDl(S,ms,ctx);
  return true;
}
function defendOrApply(S,ctx,q) {
  const h=S.g.players[q.to].hand;
  if (h.some(c=>xKey(c)==='shield' || (!q.reflected && xKey(c)==='mirror' &&
      (q.kind!=='swap' || h.length>1)))) return waitFor(S,ctx,q,'defend',6000);
  return applyAttack(S,ctx,q);
}
function applyAttack(S,ctx,q) {
  const g=S.g, a=g.players[q.from], b=g.players[q.to];
  const actor=a.name, victim=b.name;
  let msg, received;
  switch(q.kind) {
    case 'skip':
      b.skipped=true;
      msg='⛔ '+actor+' منع '+victim;
      ev(S,'discard',{p:g.turn,c:q.cost,t:q.to});
      break;
    case 'steal':
      if (b.hand.length) { received=take(b,pickRandom(b.hand)); a.hand.push(received); }
      msg=actor+' سرق كارت من '+victim;
      break;
    case 'sniper': {
      const hits=b.hand.filter(c=>isNat(c) && num(c)===q.number);
      if (hits.length) { received=take(b,pickRandom(hits)); a.hand.push(received); }
      msg=actor+' طلب رقم '+q.number+' من '+victim+(hits.length?' ونجح!':' ومعهوش الرقم!');
      break;
    }
    case 'swap': {
      if (!a.hand.includes(q.give) || !b.hand.length) return finishAction(S,ctx);
      received=pickRandom(b.hand);
      b.hand.push(take(a,q.give));
      a.hand.push(take(b,received));
      msg=actor+' بدّل كارت مع '+victim;
      break;
    }
    case 'bomb': {
      const n=drawMany(S,b,2);
      msg=actor+' رمى قنبلة على '+victim+' · +'+n;
      break;
    }
    case 'spy':
      announce(S,'👁 '+actor+' استخدم الجاسوس على '+victim,'spy',q.from,q.to);
      return waitFor(S,ctx,q,'spy',5000);
  }
  announce(S,(P20[q.kind]?.[0] || '')+' '+msg,q.kind,q.from,q.to);
  if (received) {
    const gain='خدت '+cardName(received), lost='خرج من إيدك '+cardName(received);
    g.receipts={
      [q.from]:q.give ? gain+' مقابل '+cardName(q.give) : gain,
      [q.to]:q.give ? 'خدت '+cardName(q.give)+' مقابل '+cardName(received) : lost
    };
  }
  return finishAction(S,ctx);
}
function resolveChaos(S,ctx,q) {
  const g=S.g;
  const cards=q.seats.map(i=>{
    const p=g.players[i];
    return take(p,q.choices[i] || pickRandom(p.hand));
  });
  q.seats.forEach((i,j)=>g.players[i].hand.push(cards[(j+cards.length-1)%cards.length]));
  announce(S,'🌀 كل واحد استلم كارت جديد','chaos',-1,-1,q.seats);
  return finishAction(S,ctx);
}
function resolveGenie(S,ctx,q,c) {
  const g=S.g;
  g.players[g.turn].hand.push(c);
  g.stock.push(...shuffle(q.preview.filter(x=>x!==c)));
  g.pending=null;
  g.step='act';
  g.used=true;
  ev(S,'draw',{p:g.turn,src:'s',n:1});
  setDl(S,Math.max(q.resume-ctx.serverNow(),8000),ctx);
  announce(S,'🧞 '+g.players[g.turn].name+' اختار كارت بالمارد','genie',g.turn);
  return true;
}
function respond(S,a,ctx,idle=false) {
  const g=S.g, q=g.pending, i=g.players.findIndex(p=>p.u===a.id);
  if (!idle && (a.type!=='respond' || i<0)) return false;
  if (q.stage==='spy') return idle && finishAction(S,ctx);
  if (q.stage==='chaos') {
    if (!idle) {
      if (!q.seats.includes(i) || q.choices[i] || !g.players[i].hand.includes(a.c)) return false;
      q.choices[i]=a.c;
      if (!q.seats.every(j=>q.choices[j])) return true;
    }
    return resolveChaos(S,ctx,q);
  }
  if (q.stage==='genie') {
    if (!idle && (i!==g.turn || !q.preview.includes(a.c))) return false;
    return resolveGenie(S,ctx,q,idle?pickRandom(q.preview):a.c);
  }
  if (!idle && i!==q.to) return false;
  const p=g.players[q.to];
  if (idle || a.pass===true) return applyAttack(S,ctx,q);
  if (!p.hand.includes(a.c)) return false;
  if (xKey(a.c)==='shield') {
    bin(g,take(p,a.c));
    announce(S,'🛡 '+p.name+' صدّ الهجوم','shield',q.to);
    return finishAction(S,ctx);
  }
  if (xKey(a.c)!=='mirror' || q.reflected) return false;
  if (q.kind==='swap' && (!p.hand.includes(a.give) || a.give===a.c)) return false;
  bin(g,take(p,a.c));
  q.reflected=true;
  [q.from,q.to]=[q.to,q.from];
  q.give=q.kind==='swap'?a.give:null;
  g.players[q.to].protected=true;
  announce(S,'🪞 '+p.name+' عكس الهجوم','mirror',q.from,q.to);
  return defendOrApply(S,ctx,q);
}

function fitsWild(gr,item,c){
  if(!isW(item.c)||rare(item.c)||!isNat(c)||!rankOK(gr.t,num(c))) return false;
  if(gr.col&&col(c)!==gr.col) return false;
  if(gr.t==='rainbowSet'&&item.color&&col(c)!==item.color) return false;
  return !(gr.v||isRun(gr.t))||num(c)===(gr.v||item.v);
}
function goldOptions(gr,item){
  if(!item||item.changed) return [];
  const options=[];
  if(isRun(gr.t)){
    for(const x of gr.cards) if(isW(x.c)&&!rare(x.c)) options.push({other:x.c});
    const lo=gr.cards[0],hi=gr.cards.at(-1);
    if(item===lo&&hi.v<12) options.push({value:hi.v+1});
    if(item===hi&&lo.v>1) options.push({value:lo.v-1});
  }else if(!gr.v){
    for(let value=1;value<=12;value++) if(rankOK(gr.t,value)&&value!==item.v) options.push({value});
  }
  if(!gr.col&&!(gr.t==='rainbowSet'&&item.rainbow))
    for(const color of COLS) if(color!==item.color) options.push({color});
  if(gr.t==='rainbowSet'&&item.rainbow)
    for(const x of gr.cards) if(isW(x.c)&&!rare(x.c)&&x.color) options.push({other:x.c});
  return options;
}
function reassign(g,p,a){
  const gr=g.tab.find(x=>x.id===a.group);
  const item=gr?.cards.find(x=>xKey(x.c)==='goldWild');
  if(!item||item.owner!==p.u) return false;
  const opt=goldOptions(gr,item).find(o=>['color','value','other'].every(k=>o[k]===a[k]));
  if(!opt) return false;
  if(opt.other){
    const x=gr.cards.find(x=>x.c===opt.other),key=isRun(gr.t)?'v':'color';
    [item[key],x[key]]=[x[key],item[key]];
  }else if(opt.color) item.color=opt.color;
  else item.v=opt.value;
  if(isRun(gr.t)) gr.cards.sort((x,y)=>x.v-y.v);
  item.changed=true;
  return true;
}
function markGold(g,p){
  for(const gr of g.tab) for(const x of gr.cards){
    if(xKey(x.c)==='goldWild'&&!x.owner){
      x.owner=p.u;
      x.rainbow=gr.t==='rainbowSet'&&!!x.color;
      x.color=gr.col||x.color||'r';
      x.v=x.v||(gr.t==='hi'?7:gr.t==='evenColor'?2:1);
    }
  }
}
function playExpansion(S,a,ctx) {
  const g=S.g, p=g.players[g.turn], c=a.c;
  const k=typeof c==='string' && isS(c)?'skip':xKey(c);
  if (p.u!==a.id || !p.hand.includes(c) ||
      (k!=='skip' && (!g.cfg.cards[k] || g.used))) return false;
  const available=g.stock.length+Math.max(0,g.discard.length-1);
  if (g.step==='draw') {
    if (k==='magnet' && g.discard.slice(-5).includes(a.pick)) {
      const selected=g.discard.splice(g.discard.indexOf(a.pick),1)[0];
      p.hand.push(selected);
      bin(g,take(p,c)); g.used=true; g.step='act';
      ev(S,'draw',{p:g.turn,src:'d',n:1});
      announce(S,'🧲 '+p.name+' اختار من الرمي');
      return true;
    }
    if (k!=='genie' || !available) return false;
    bin(g,take(p,c)); refill(S);
    const preview=g.stock.splice(-5);
    return waitFor(S,ctx,{kind:k,preview,resume:g.dl,from:g.turn},'genie',10000);
  }
  if (g.step!=='act') return false;
  if (attacks.has(k)) {
    const target=g.players[a.t];
    if (!Number.isInteger(a.t) || !target || !canAttack(g,a.t,ctx.isOnline(target.u))) return false;
    if (k==='swap' && (!p.hand.includes(a.give) || c===a.give)) return false;
    if (k==='sniper' && (!Number.isInteger(a.number) || a.number<1 || a.number>12)) return false;
    if (k==='bomb' && available<2) return false;
    target.protected=true;
    const q={kind:k,from:g.turn,to:a.t,cost:take(p,c),give:k==='swap'?a.give:null,
      number:k==='sniper'?a.number:null,reflected:false};
    g.pending=q;
    return defendOrApply(S,ctx,q);
  }
  if (k==='extra' && !g.extra) g.again=true;
  else if (k==='reverse') g.dir*=-1;
  else if (k==='chaos') {
    const seats=turnOrder(g).filter(i=>g.players[i].hand.length>(i===g.turn?1:0));
    if (seats.length<2) return false;
    bin(g,take(p,c));
    announce(S,'🌀 الفوضى بدأت! اختار كارت تبعته للي بعدك');
    return waitFor(S,ctx,{kind:k,from:g.turn,seats,choices:{},base:S.rev+1},'chaos',10000);
  } else if (k==='recycle') {
    if (!Array.isArray(a.cards) || !a.cards.length || a.cards.length>Math.min(3,available) ||
        new Set(a.cards).size!==a.cards.length || a.cards.some(x=>x===c || !p.hand.includes(x))) return false;
    const removed=a.cards.map(x=>take(p,x));
    drawMany(S,p,removed.length);
    removed.forEach(x=>bin(g,x));
  } else if (k==='unlock') {
    const gr=g.tab.find(x=>x.id===a.group);
    const item=gr?.cards.find(x=>x.c===a.wild);
    if (!unitOf(g,p).done || !item || !p.hand.includes(a.give) || !fitsWild(gr,item,a.give)) return false;
    p.hand.push(item.c);
    item.c=take(p,a.give);
  } else return false;
  bin(g,take(p,c));
  const label={reverse:'عكس اتجاه اللعب',extra:'خد دور إضافي',unlock:'فك الجوكر',recycle:'بدّل '+(a.cards?.length || 0)+' كروت'};
  announce(S,P20[k][0]+' '+p.name+' '+label[k],k,g.turn);
  return finishAction(S,ctx);
}


// Public projections are allowlists. Never spread pending actions into publicState.
function publicWait(q,until) {
  if (!q) return null;
  return {until,stage:q.stage,kind:q.kind,from:q.from,to:q.to??-1,reflected:!!q.reflected,
    seats:q.seats || [],locked:Object.keys(q.choices || {}).map(Number)};
}
function privateView(g,seat,now) {
  const q=g.pending;
  if (seat<0 || !q || seat!==q.from || now>=g.dl) return [];
  if (q.stage==='spy') return g.players[q.to].hand.slice();
  if (q.stage==='genie') return q.preview.slice().reverse();
  return [];
}
