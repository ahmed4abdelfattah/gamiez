import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../'+file,import.meta.url),'utf8');
const html=read('phase20.html');
let adapter;
const sandbox={window:{GamiezRoomBridge:{create(a){adapter=a;return a;}}},
  document:{addEventListener(){}},setInterval(){}};
vm.runInNewContext([read('js/phase20-engine.js'),read('js/phase20-expansion.js'),read('js/phase20-sfx.js'),read('js/phase20-ui.js').split('(async function boot()')[0],
  'this.api={pack,cardCounts,deck,buildGroup,PH,phaseList,clampSet,doLay,tryHit,ptsOf,roundEnd,refill}'].join('\n'),sandbox);
const {pack,cardCounts,deck,buildGroup,PH,phaseList,clampSet,doLay,tryHit,ptsOf,roundEnd,refill}=sandbox.api;
const x=k=>'X:'+k+':1';
const copy=value=>JSON.parse(JSON.stringify(value));
function room(count=3,mode='chaos',cards={},settings={}) {
  let now=10000;
  const offline=new Set();
  const ctx={sid:'p0',hostSid:'p0',serverNow:()=>now,buildTimer:t=>t,isOnline:id=>!offline.has(id)};
  const r={S:adapter.createInitialState('p0','P0'),ctx,offline,
    get g(){return this.S.g;},
    act(i,type,data={}) {
      return adapter.handleAction(this.S,{id:'p'+i,type,rev:this.S.rev,match:this.g?.gid||'lobby',...data},ctx);
    },
    view(){return copy(adapter.buildBundle(this.S,ctx));},
    migrate(i){ctx.sid=ctx.hostSid='p'+i;this.S=adapter.restoreState(copy(this.S),ctx);},
    tick(ms){now+=ms;return adapter.onTick(this.S,ctx);},
    hands(...hands){
      // Never place a fixture ID in both a private hand and the random opening discard.
      const reserved=new Set(hands.flat());
      this.g.step='act';
      for(const pile of ['stock','discard'])this.g[pile]=this.g[pile].filter(c=>!reserved.has(c));
      this.g.players.forEach((p,i)=>p.hand=hands[i]??p.hand.filter(c=>!reserved.has(c)));
    },
    use(k,data={}){return this.act(this.g.turn,'use',{c:x(k),...data});}
  };
  for(let i=1;i<count;i++) r.act(i,'hello',{name:'P'+i});
  assert.equal(r.act(1,'set',{set:{mode:'chaos'}}),false);
  assert.ok(r.act(0,'set',{set:{mode,cards,...settings}}));
  assert.ok(r.act(0,'start'));
  return r;
}
test('Classic pack, every preset, custom clamp, scale and uniqueness',()=>{
  for(const n of [2,3,4,5,6,7,8]) for(const mode of ['classic','action','chaos','custom']){
    const r=room(n,mode,{steal:9,genie:3,spy:-1,unknown:3});
    const g=r.g;
    const all=[...g.players.flatMap(p=>p.hand),...g.discard,...g.stock];
    assert.equal(g.players.length,n);
    assert.equal(all.length,(n>6?216:108)+({classic:0,action:17,chaos:23,custom:5})[mode]);
    assert.equal(new Set(all).size,all.length);
    assert.deepEqual(all.sort(),copy(pack(g.cfg)).sort());
    assert.ok(g.players.every(p=>p.hand.length===10));
    assert.equal(r.act(0,'set',{set:{mode:'action'}}),false);
    r.offline.add('p1');r.migrate(0);
    assert.equal(r.g.cfg.multiplier,n>6?2:1);
  }
  assert.deepEqual(copy(pack({cards:cardCounts('custom')})),copy(deck()));
  assert.equal(buildGroup(['set',3],['r2a','g2b',x('shield')]).g,undefined);
  assert.equal(tryHit({t:'set',v:2,cards:[]},x('steal')),false);
});
test('classic unchanged with zero additions, including skip and no extra turn',()=>{
  for (const mode of ['classic','custom']) {
    const r=room(3,mode);
    r.hands(['S1','r1a'],['g1a'],['r3b']);
    assert.ok(r.act(0,'discard',{c:'S1',t:1}));
    assert.equal(r.g.turn,2);
    assert.equal(r.g.pending,null);
    assert.deepEqual([ptsOf('r9a'),ptsOf('y12b'),ptsOf('W2'),ptsOf('S1')],[5,10,25,15]);
  }
});
test('illegal targets, ownership, wrong turn, stale or duplicate packets rejected',()=>{
  const r=room();
  r.hands([x('steal'),'r7a'],['b9b','y8a']);
  const rev=r.S.rev;
  for(const t of [0,99,'1',null]) assert.equal(r.use('steal',{t}),false);
  assert.equal(r.use('bomb',{t:1}),false);
  assert.equal(r.act(1,'use',{c:'b9b',t:0}),false);
  r.offline.add('p1');assert.equal(r.use('steal',{t:1}),false);r.offline.clear();
  assert.equal(r.use('steal',{t:1,match:'old'}),false);
  assert.equal(r.use('steal',{t:1,rev:-1}),false);
  assert.equal(r.S.rev,rev);
  assert.ok(r.use('steal',{t:1}));
  assert.equal(r.act(0,'use',{c:x('steal'),t:1,rev}),false);
  assert.equal(r.g.players[0].hand.length,2);
  assert.equal(r.g.players[1].hand.length,1);
  assert.ok(!JSON.stringify(r.view().publicState).includes(JSON.stringify(r.g.players[1].hand[0])));
});
test('Swap is atomic, Mirror chooses outgoing and Shield can block reflection',()=>{
  for(const shield of [false,true]){
    const r=room();
    r.hands([x('swap'),'r3a',...(shield?[x('shield')]:[])],[x('mirror'),'b6a','b7b']);
    assert.equal(r.use('swap',{t:1,give:x('swap')}),false);
    assert.ok(r.use('swap',{t:1,give:'r3a'}));
    assert.equal(r.g.dl,16000);
    assert.equal(r.act(1,'respond',{c:x('mirror')}),false);
    assert.ok(r.act(1,'respond',{c:x('mirror'),give:'b7b'}));
    if(shield) {
      assert.equal(r.act(0,'respond',{c:x('mirror')}),false);
      assert.ok(r.act(0,'respond',{c:x('shield')}));
    }
    assert.deepEqual(copy(r.g.players[0].hand),[shield?'r3a':'b7b']);
    assert.equal(r.g.turn,1);
    assert.equal(r.g.pending,null);
  }
});
test('all hostile kinds support Shield, blocked attacks consume only cost and defense',()=>{
  for (const kind of ['steal','swap','spy','skip','sniper','bomb']) {
    const r=room();
    const c=kind==='skip'?'S1':x(kind);
    r.hands([c,'g7b'],[x('shield'),'r9a']);
    assert.ok(r.act(0,kind==='skip'?'discard':'use',{c,t:1,number:9,give:'g7b'}));
    assert.equal(r.g.pending.stage,'defend');
    assert.equal(r.act(2,'respond',{pass:true}),false);
    assert.ok(r.act(1,'respond',{c:x('shield')}));
    assert.equal(r.g.turn,1);
    assert.deepEqual(copy(r.g.players[1].hand),['r9a']);
  }
});
test('defense deadline and reserved card survive promotion. Bomb draws across reshuffle',()=>{
  const r=room();
  r.hands([x('bomb'),'r1b'],[x('shield'),'b5a']);
  r.g.stock=['r3a'];r.g.discard=['g7b','W1'];
  assert.ok(r.use('bomb',{t:1}));
  const saved=copy(r.g);
  r.migrate(1);assert.deepEqual(r.g,saved);
  assert.equal(r.tick(5999),false);assert.ok(r.tick(1));
  assert.deepEqual(copy(r.g.players[1].hand),[x('shield'),'b5a','r3a','g7b']);
  assert.equal(r.g.mixes,1);
  assert.equal(r.tick(1),false);
  assert.equal(r.g.discard.filter(c=>c===x('bomb')).length,1);
});
test('Spy private preview expires, no persistence in public projection',()=>{
  const r=room();
  r.hands([x('spy'),'r8b'],['y1a','g12a']);
  assert.ok(r.use('spy',{t:1}));
  const v=r.view();
  assert.deepEqual(v.privateStates.p0.preview,['y1a','g12a']);
  assert.deepEqual(v.privateStates.p2.preview,[]);
  assert.ok(!JSON.stringify(v.publicState).includes('"y1a"'));
  assert.equal(r.tick(4999),false);assert.ok(r.tick(1));
  assert.deepEqual(r.view().privateStates.p0.preview,[]);
  assert.equal(r.g.turn,1);
});
test('Magnet keeps discard order. Genie keeps preview private and restores unchosen cards',()=>{
  for (const k of ['magnet','genie']){
    const r=room();
    r.hands([x(k),x('reverse'),'y5a']);
    r.g.step='draw'; r.g.discard=['r1a','b3b','W4','S2','g4a','r3a']; r.g.stock=['b2a','r9b','y10b'];
    if(k==='magnet'){
      assert.equal(r.use(k,{pick:'r1a'}),false);
      assert.ok(r.use(k,{pick:'W4'}));
      assert.deepEqual(copy(r.g.discard),['r1a','b3b','S2','g4a','r3a',x(k)]);
    }else{
      assert.ok(r.use(k));
      assert.ok(!JSON.stringify(r.view().publicState).includes('"y10b"'));
      assert.equal(r.act(1,'respond',{c:'y10b'}),false);
      assert.ok(r.act(0,'respond',{c:'y10b'}));
      assert.deepEqual(copy(r.g.stock).sort(),['b2a','r9b']);
      assert.ok(r.g.retired.includes(x(k)));
    }
    assert.equal(r.g.step,'act');
    assert.equal(r.use('reverse'),false);
    assert.ok(r.act(0,'discard',{c:'y5a'}));
  }
});
test('Reverse, two-seat direction, Extra Turn, no stacking, attack protection',()=>{
  for(const n of [2,3]){
    const r=room(n);
    r.hands([x('reverse'),'b1b']); assert.ok(r.use('reverse'));
    assert.equal(r.g.turn,n-1);assert.equal(r.g.dir,-1);
  }
  const r=room();
  r.hands([x('extra'),'X:extra:2','b2a']);
  assert.ok(r.use('extra'));assert.equal(r.g.turn,0);assert.equal(r.g.step,'draw');
  r.act(0,'draw',{src:'stock'});assert.equal(r.act(0,'use',{c:'X:extra:2'}),false);
  const t=room();
  t.hands([x('steal'),'r9a'],[x('bomb'),'r8a'],['b4a','b5b']);
  t.use('steal',{t:2});t.act(1,'draw',{src:'stock'});
  assert.equal(t.use('bomb',{t:2}),false);
});
test('Sniper accepts only numbers, consumes misses and never takes wilds',()=>{
  for(const number of [7,9]){
    const r=room();r.hands([x('sniper'),'r3a'],['W1','g7b']);
    assert.equal(r.use('sniper',{t:1,number:13}),false);
    assert.ok(r.use('sniper',{t:1,number}));
    assert.equal(r.g.players[0].hand.includes('g7b'),number===7);
    assert.ok(r.g.players[1].hand.includes('W1'));
  }
});
test('Chaos locks choices privately at one revision and resolves after host migration or timeout',()=>{
  for (const idle of [true,false]){
    const r=room();r.hands([x('chaos'),'r1a'],['g3a'],['b7b']);
    assert.ok(r.use('chaos'));const rev=r.S.rev;
    assert.ok(r.act(0,'respond',{c:'r1a',rev}));
    assert.equal(r.act(0,'respond',{c:'r1a',rev}),false);
    assert.ok(!JSON.stringify(r.view().publicState).includes('"r1a"'));
    r.migrate(1);
    assert.ok(r.act(1,'respond',{c:'g3a',rev}));
    if(idle) assert.ok(r.tick(10000));
    else assert.ok(r.act(2,'respond',{c:'b7b',rev}));
    assert.deepEqual(copy(r.g.players.map(p=>p.hand[0])),['b7b','r1a','g3a']);
    assert.equal(r.g.pending,null);
  }
});
test('Recycle cannot redraw its costs. Rare cards are retired even on ordinary discard and round end',()=>{
  const r=room();
  r.hands([x('recycle'),'r1a',x('genie'),'b3a'],[x('chaos'),'r1b'],[x('goldWild'),x('shield'),'r12a']);
  r.g.stock=[];r.g.discard=['g6a','g7a','W1'];
  assert.equal(r.use('recycle',{cards:['r1a','r1a']}),false);
  assert.ok(r.use('recycle',{cards:['r1a',x('genie')]}));
  assert.deepEqual(copy(r.g.players[0].hand).sort(),['b3a','g6a','g7a']);
  r.g.step='act';r.act(1,'discard',{c:x('chaos')});
  roundEnd(r.S,0,r.ctx);
  assert.deepEqual(copy(r.g.res.breakdown[2]),[10,15,25]);
  assert.equal(r.g.res.pts[2],50);
  assert.equal(r.view().publicState.g.res.hands,undefined);
  assert.ok(r.act(0,'next'));
  const all=[...r.g.stock,...r.g.discard,...r.g.players.flatMap(p=>p.hand)];
  for(const k of ['chaos','recycle','genie','goldWild'])assert.ok(!all.includes(x(k)));
  r.g.phase='over';assert.ok(r.act(0,'lobby'));assert.ok(r.act(0,'start'));
  assert.equal(r.g.cfg.mode,'chaos');assert.equal(r.g.retired.length,0);
});
test('Golden Wild reassignment, Disguise effective colour and Unlock enforce phase integrity',()=>{
  const r=room();
  const naturals=['r1a','r2a','r3a','r4a','g5a'];
  r.hands([...naturals,'W1',x('goldWild'),x('disguise'),x('unlock'),'r8a']);
  r.g.units.p0.cur=8;
  const groups=[{slot:0,cards:[...naturals,'W1',x('goldWild')]}];
  assert.equal(r.act(0,'lay',{groups}),false);
  assert.ok(r.act(0,'lay',{groups,mask:{cost:x('disguise'),card:'g5a',color:'r'}}));
  const gr=r.g.tab[0];
  assert.ok(r.act(0,'assign',{group:gr.id,value:7}));
  assert.equal(r.act(0,'assign',{group:gr.id,value:8}),false);
  assert.equal(r.use('unlock',{group:gr.id,give:'r8a',wild:x('goldWild')}),false);
  r.g.used=false;
  assert.equal(r.use('unlock',{group:gr.id,give:'r8a',wild:x('goldWild')}),false);
  assert.ok(r.use('unlock',{group:gr.id,give:'r8a',wild:'W1'}));
  assert.equal(gr.cards[4].c,'g5a');assert.equal(gr.cards[4].color,'r');
  assert.ok(r.g.players[0].hand.includes('W1'));
});
test('no early win during a reaction. Simultaneous empty hands resolve in turn order',()=>{
  const r=room();
  r.hands([x('bomb')],[x('shield')],['b1a']);
  assert.ok(r.use('bomb',{t:1}));assert.equal(r.g.phase,'play');
  assert.ok(r.act(1,'respond',{c:x('shield')}));
  assert.equal(r.g.phase,'roundEnd');assert.equal(r.g.res.w,0);
});
test('lobby migration, read-only guests, min/max seats and locked settings',()=>{
  const r=room(8);
  r.g.phase='over';
  assert.ok(r.act(0,'lobby'));
  r.migrate(1);
  assert.equal(r.view().publicState.set.mode,'chaos');
  assert.equal(r.act(0,'set',{set:{mode:'classic'}}),false);
  assert.equal(r.act(0,'start'),false);
  assert.ok(r.act(1,'set',{set:{mode:'custom',cards:{swap:3,genie:4,extra:-5}}}));
  assert.ok(r.act(8,'hello',{name:'nine'}));
  assert.ok(r.view().privateStates.p8.busy);
  assert.ok(r.act(1,'start'));
  assert.equal(r.g.players.length,8);
  assert.equal(r.g.cfg.cards.swap,3);
  assert.equal(r.g.cfg.cards.genie,1);
  assert.equal(r.g.cfg.cards.extra,0);
  assert.equal(r.act(1,'kick',{t:'p2'}),false);
  assert.equal(r.act(1,'lobby'),false);
});
test('serialized Genie reservation remains private and auto-picks at deadline',()=>{
  const r=room();
  r.hands([x('genie'),'y6b']);
  r.g.step='draw';r.g.stock=['y4b','g11b'];r.g.retired=[x('unlock')];
  assert.ok(r.use('genie'));r.migrate(2);
  assert.deepEqual(r.view().privateStates.p0.preview,['g11b','y4b']);
  assert.deepEqual(r.view().privateStates.p2.preview,[]);
  assert.equal(r.act(0,'draw',{src:'stock'}),false);
  assert.ok(r.tick(10000));
  assert.equal(r.g.pending,null);
  assert.equal(r.g.stock.length,1);
  assert.equal(r.g.players[0].hand.length,2);
  assert.equal(r.g.step,'act');
  assert.deepEqual(r.g.retired,[x('unlock'),x('genie')]);
});
test('no-stock fallback, disabled card, offline turn, no early reveal, legal lay only',()=>{
  const r=room(2,'custom',{extra:1});
  r.hands(['g2b',x('spy')],['r1a']);
  assert.equal(r.use('spy',{t:1}),false);
  assert.equal(r.act(0,'hit',{cards:[x('spy')],gid:'G1'}),false);
  r.g.stock=[];r.g.discard=[];r.g.step='draw';
  assert.ok(r.act(0,'draw',{src:'stock'}));
  assert.equal(r.g.step,'act');
  r.offline.add('p0'); r.migrate(1);
  assert.ok(r.tick(90000));assert.equal(r.g.turn,1);
  assert.equal(r.g.discard[0],'g2b');
  assert.ok(r.act(1,'draw',{src:'stock'}));
  assert.equal(r.g.step,'act');
});
test('physical inventory across an eight-seat game with automated deadlines and reshuffles',()=>{
  const r=room(8);
  const all=copy(pack(r.g.cfg)).sort();
  for(let n=0;n<400;n++){
    const g=r.g;
    if(g.phase!=='play') break;
    const cards=[...g.stock,...g.discard,...g.players.flatMap(p=>p.hand),...g.retired,
      ...(g.pending?.preview || []),...(g.pending?.cost?[g.pending.cost]:[])];
    assert.deepEqual(cards.sort(),all);
    if(n===100)r.migrate(1);
    assert.ok(r.tick(180001));
  }
  assert.ok(r.g.mixes>=1);
});
test('worker precaches expansion dependencies and leaves online navigation rules in place',()=>{
  const sw=read('sw.js');
  for(const asset of ['js/phase20-engine.js','js/phase20-sfx.js','js/phase20-expansion.js','js/phase20-ui.js','css/themes/phase20.css']){
    assert.ok(sw.includes("'"+asset+"'"));
    assert.ok(html.includes('"'+asset+'"'));
  }
  assert.ok(sw.includes("'phase20.html'"));
});
test('private receipts show exact swaps only to the two participants',()=>{
  const r=room();
  r.hands([x('swap'),'r9a','g3a'],['y8a'],['b3a']);
  assert.ok(r.use('swap',{give:'r9a',t:1}));
  const v=r.view();
  assert.match(v.privateStates.p0.receipt,/8 أصفر/);
  assert.match(v.privateStates.p1.receipt,/9 أحمر/);
  assert.equal(v.privateStates.p2.receipt,'');
  assert.doesNotMatch(JSON.stringify(v.publicState),/"y8a"|"r9a"|8 أصفر|9 أحمر/);
});

const fixtures=[
  'r1a b1a g1a / r2a b2a g2a',
  'r1a b1a g1a / r2a b3a y4a g5a',
  'r1a b1a g1a y1a / r2a b3a y4a g5a',
  'r1a b2a y3a g4a b5a r6a g7a',
  'r1a b2a y3a g4a b5a r6a g7a b8a',
  'r1a b2a y3a g4a b5a r6a g7a b8a g9a',
  'r1a b1a g1a y1a / r2a b2a g2a y2a',
  'r1a r3a r4a r6a r1b r10a r12a',
  'r1a b1a g1a y1a r1b / r2a b2a',
  'r1a b1a g1a y1a r1b / r2a b2a g2a',
  'r1a b1a / g2a y2a / r3a g3a',
  'r1a b1a g1a / y1a y3a y5a y7a',
  'r2a r4a r6a r8a / b5a r5a g5a',
  'r1a b2a y3a g4a / g8a g9a b10a y11a',
  'r2a r3a r4a r5a / b6a g6a y6a',
  'r2a r3a r4a r5a / b6a b7a b9a b10a',
  'g8a g9a g10a g11a g12a',
  'g8a r8a b8a y8a / g2a b3a y4a r5a',
  'g7a r8a b9a y10a g11a b12a / y4a r4a b4a',
  'g8a g9a g10a g11a g12a / y4a r4a b4a g4a'
];
for(const [i,str] of fixtures.entries())test('Phase '+(i+1)+' valid, atomic and rejects incomplete or illegal groups',()=>{
  const r=room(2,'classic',{}, {pack:'custom',customPhases:[i+1]});
  const groups=str.split(' / ').map((s,slot)=>({slot,cards:s.split(' ')}));
  r.hands([...groups.flatMap(x=>x.cards),'S2','W3']);
  const orig=copy(r.S);
  assert.equal(r.act(0,'lay',{groups:groups.slice(1)}),false);
  const wrong=copy(groups);wrong[0].cards[0]='S2';
  assert.equal(r.act(0,'lay',{groups:wrong}),false);
  assert.ok(doLay(r.S,{id:'p0',groups},r.ctx));
  assert.deepEqual(copy(r.S),orig);
  assert.ok(r.act(0,'lay',{groups}));
  assert.equal(r.g.units.p0.done,true);
  assert.equal(r.g.tab.length,groups.length);
  assert.ok(r.act(0,'discard',{c:'W3'}));
  assert.equal(r.g.phase,'play');
});
test('Difficulty order and random selection persist across host migration and rounds',()=>{
  const d=[11,1,12,8,2,4,9,7,3,16,13,5,17,14,10,19,15,6,18,20];
  for(const [pack,n] of Object.entries({master:10,classic:10,all20:20,shuffle10:10,quick5:5})){
    const r=room(3,'classic',{}, {pack});
    const list=copy(r.g.cfg.phases);
    assert.equal(new Set(list).size,n);
    if(['shuffle10','quick5'].includes(pack))assert.deepEqual(list,d.filter(p=>list.includes(p)));
    else assert.deepEqual(list,Array.from({length:n},(_,i)=>i+(pack==='master'?11:1)));
    r.g.units.p0.done=true;
    roundEnd(r.S,0,r.ctx);r.migrate(1);
    assert.ok(r.act(1,'next'));
    assert.equal(r.g.units.p0.cur,list[1]);
    assert.deepEqual(copy(r.g.cfg.phases),list);
  }
  assert.deepEqual(copy(clampSet({customPhases:[20,0,20,5,21]}).customPhases),[5,20]);
});
test('Four and six seats share partial groups. No allied attacks or repeated colors',()=>{
  for(const count of [4,6]){
    const r=room(count,'chaos',{}, {teams:true,pack:'custom',customPhases:[11,16]});
    r.hands(['r1a','b1a','S1',x('swap'),x('steal')],['b9a'],['r2a','b2a','g3a','y3a','b9b']);
    assert.equal(r.use('swap',{t:2,give:'r1a'}),false);
    assert.equal(r.use('steal',{t:2}),false);
    assert.equal(r.act(0,'discard',{c:'S1',t:2}),false);
    assert.ok(r.act(0,'lay',{groups:[{slot:0,cards:['r1a','b1a']}]}));
    assert.equal(r.g.units.T0.done,false);
    r.g.turn=2;
    assert.ok(r.act(2,'lay',{groups:[{slot:1,cards:['r2a','b2a']},{slot:2,cards:['g3a','y3a']}]}));
    assert.ok(r.g.units.T0.done);
    roundEnd(r.S,2,r.ctx);
    assert.equal(r.g.units.T0.score,0);
    r.act(0,'next');r.g.turn=0;
    const reds=['r1a','r2a','r3a','r4a'];
    const reds2=['r5a','r6a','r7a','r8a'];
    r.hands([...reds,'b1a'],['b2a'],[...reds2,'b3a']);
    assert.ok(r.act(0,'lay',{groups:[{slot:0,cards:reds}]}));
    r.g.turn=2;
    assert.equal(r.act(2,'lay',{groups:[{slot:1,cards:reds2}]}),false);
  }
});
test('Constrained hits, natural requirement, mask and rainbow release',()=>{
  for(const [t,cards,yes,no] of [
    ['colorRun',['r2a','W1','r4a'],'r5a','b5a'],
    ['evenColor',['g2a','g6a'],'g10a','g7a'],
    ['oddColor',['b1a','b7a'],'b9a','b8a'],
    ['hi',['b7a','g12a'],'y7a','b6a'],
    ['lo',['r1a','r6a'],'g6a','b7a'],
    ['rainbowSet',['r4a','y4a','b4a','W1'],'r4b','g3a']
  ]){
    const sp=[t,cards.length], {g}=buildGroup(sp,cards);
    assert.ok(g);const prev=copy(g);
    assert.ok(tryHit(g,yes));assert.ok(tryHit(g,'W2'));
    assert.equal(tryHit(g,no),false);assert.deepEqual(copy(g),prev);
    assert.ok(buildGroup(sp,[...cards.slice(0,-1),no]).err);
    assert.ok(buildGroup([t,2],['W1',x('goldWild')]).err);
  }
  const cards=['r4a','y4a','b4a','b4b'];
  assert.ok(buildGroup(['rainbowSet',4],cards).err);
  const m=buildGroup(['rainbowSet',4],cards,null,{card:'b4b',color:'g'}).g;
  assert.equal(m.cards[3].color,'g');assert.equal(m.cards[3].c,'b4b');
  const run=buildGroup(['run',3],['r10a','g11a','W1']).g;
  assert.equal(tryHit(run,'W2','hi'),false);
  assert.equal(tryHit(run,'W2','lo').cards[0].v,9);
  assert.ok(buildGroup(['run',3],['b1a','b1b','W2']).err);
});
test('Golden assignment and unlock preserve run suit, parity and natural IDs',()=>{
  for(const [ph,cards,bad,good] of [[17,['r2a','r3a','r4a','W1',x('goldWild')],{color:'b'},{other:'W1'}],
    [13,['r2a','r4a','W1',x('goldWild')],{value:7},{value:10}]]){
    const r=room(4,'chaos',{}, {teams:true,pack:'custom',customPhases:[ph]});
    r.hands([...cards,'b5a','r5a',x('unlock')]);
    assert.ok(r.act(0,'lay',{groups:[{slot:0,cards}]}));
    const group=r.g.tab[0].id;
    assert.equal(r.act(0,'assign',{group,...bad}),false);
    assert.ok(r.act(0,'assign',{group,...good}));
    assert.equal(r.act(0,'assign',{group,...good}),false);
    r.g.units.T0.done=true;
    assert.equal(r.use('unlock',{group,wild:'W1',give:'b5a'}),false);
  }
});
test('Floating, final tie, rematch and private scoring',()=>{
  const r=room(2,'classic',{}, {pack:'custom',customPhases:[11]});
  const groups=fixtures[10].split(' / ').map((s,slot)=>({slot,cards:s.split(' ')}));
  r.hands(groups.flatMap(x=>x.cards),['g1b']);
  assert.equal(r.act(0,'lay',{groups}),false);
  r.g.cfg.float=true;r.g.units.p1.done=true;r.g.units.p0.score=5;
  assert.ok(r.act(0,'lay',{groups}));
  assert.equal(r.g.phase,'over');
  const pub=r.view().publicState;
  assert.deepEqual(pub.matchResult.winners,['p0','p1']);
  assert.equal(pub.g.res.hands,undefined);
  assert.ok(r.act(0,'lobby'));assert.ok(r.act(0,'start'));
  assert.deepEqual(copy(r.g.cfg.phases),[11]);
});

test('Dig never crosses a Skip and removes the entire chosen suffix',()=>{
  const r=room(2,'classic',{}, {dig:true,turn:82});
  assert.equal(r.g.cfg.turn,75);
  r.g.discard=['g2a','S1','g4a','b9a'];
  const start=r.g.players[0].hand.length;
  assert.equal(r.act(0,'draw',{src:'dig',k:0}),false);
  assert.equal(r.act(0,'draw',{src:'dig',k:1}),false);
  assert.ok(r.act(0,'draw',{src:'dig',k:2}));
  assert.equal(r.g.players[0].hand.length,start+2);
  assert.deepEqual(copy(r.g.discard),['g2a','S1']);
});
test('Any order locks on first team group, respects other seats, and rejects wrong phase and round',()=>{
  const r=room(4,'classic',{}, {teams:true,order:'any'});
  r.hands(['r2a','r3a','r4a','r5a','b7a']);
  assert.equal(r.act(2,'pick',{ph:16,phase:'lobby'}),false);
  assert.equal(r.act(2,'pick',{ph:16,round:2}),false);
  assert.ok(r.act(2,'pick',{ph:16}));
  assert.ok(r.act(0,'lay',{groups:[{slot:1,cards:['r2a','r3a','r4a','r5a']}]}));
  assert.equal(r.act(2,'pick',{ph:13}),false);
  assert.equal(r.g.units.T1.cur,11);
});
test('Disguise can repair colorRun and evenColor. Color-only legal replacement cannot break the run',()=>{
  const r=room(2,'chaos',{}, {pack:'custom',customPhases:[17]});
  const cards=['g1a','r2a','W1','g4a','g5a'];
  r.hands([...cards,x('disguise'),x('unlock'),'b3a','g3a','g6a']);
  const groups=[{slot:0,cards}];
  assert.equal(r.act(0,'lay',{groups}),false);
  assert.ok(r.act(0,'lay',{groups,mask:{cost:x('disguise'),card:'r2a',color:'g'}}));
  const group=r.g.tab[0].id;
  r.g.used=false;
  for(const give of ['b3a','g6a'])assert.equal(r.use('unlock',{group,wild:'W1',give}),false);
  assert.ok(r.use('unlock',{group,wild:'W1',give:'g3a'}));
  assert.ok(buildGroup(['evenColor',2],['g2a','b4a'],null,{card:'b4a',color:'g'}).g);
});
test('No accidental display of stale state or unregistered game ID',()=>{
  assert.doesNotThrow(()=>adapter.onSnapshot({publicState:{rev:2,g:{}},privateState:{rev:1}}));
  const rules=JSON.parse(read('database.rules.json')).rules;
  assert.match(rules.rooms.$roomCode.meta['.validate'],/=== 'phase20'/);
  assert.match(rules.leaderboard.$scope.$uid['.write'],/=== 'phase20'/);
  assert.ok(read('js/gamiez-auth.js').includes("phase20: 'المراحل العشرين'"));
  assert.ok(read('index.html').includes('href="phase20.html"'));
});
