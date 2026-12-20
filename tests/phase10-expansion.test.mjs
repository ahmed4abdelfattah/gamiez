import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../'+file,import.meta.url),'utf8');
const html=read('phase10.html');
const inline=html.split('<script>\n    \'use strict\';').at(-1).split('(async function boot()')[0];
let adapter;
const sandbox={window:{GamiezRoomBridge:{create(a){adapter=a;return a;}}},
  document:{addEventListener(){}},setInterval(){}};
vm.runInNewContext([read('js/phase10-expansion.js'),read('js/phase10-ui.js'),inline,
  'this.api={pack,cardCounts,deck,bg,tryHit,ptsOf,roundEnd,refill}'].join('\n'),sandbox);
const {pack,cardCounts,deck,bg,tryHit,ptsOf,roundEnd,refill}=sandbox.api;
const x=k=>'X:'+k+':1';
const copy=value=>JSON.parse(JSON.stringify(value));
function room(count=3,mode='chaos',cards={}) {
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
      this.g.step='act';
      hands.forEach((h,i)=>this.g.players[i].hand=h);
      // A forced private card cannot also be the randomly dealt public discard.
      const held=new Set(this.g.players.flatMap(p=>p.hand));
      this.g.discard=this.g.discard.filter(c=>!held.has(c));
      this.g.stock=this.g.stock.filter(c=>!held.has(c));
    },
    use(k,data={}){return this.act(this.g.turn,'use',{c:x(k),...data});}
  };
  for(let i=1;i<count;i++) r.act(i,'hello',{name:'P'+i});
  assert.equal(r.act(1,'set',{set:{mode:'chaos'}}),false);
  assert.ok(r.act(0,'set',{set:{mode,cards}}));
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
  assert.equal(bg(['set',3],['r2a','g2b',x('shield')]).g,undefined);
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
  assert.ok(!JSON.stringify(r.view().publicState).includes(r.g.players[1].hand[0]));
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
  assert.ok(!JSON.stringify(v.publicState).includes('y1a'));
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
      assert.ok(!JSON.stringify(r.view().publicState).includes('y10b'));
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
    assert.ok(!JSON.stringify(r.view().publicState).includes('r1a'));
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
  for(const asset of ['js/phase10-expansion.js','js/phase10-ui.js','css/themes/phase10.css']){
    assert.ok(sw.includes("'"+asset+"'"));
    assert.ok(html.includes('"'+asset+'"'));
  }
  assert.match(sw,/onlineGames[^;]*'phase10'/);
});
test('private receipts show exact swaps only to the two participants',()=>{
  const r=room();
  r.hands([x('swap'),'r9a','g3a'],['y8a'],['b3a']);
  assert.ok(r.use('swap',{give:'r9a',t:1}));
  const v=r.view();
  assert.match(v.privateStates.p0.receipt,/8 أصفر/);
  assert.match(v.privateStates.p1.receipt,/9 أحمر/);
  assert.equal(v.privateStates.p2.receipt,'');
  assert.doesNotMatch(JSON.stringify(v.publicState),/y8a|r9a|8 أصفر|9 أحمر/);
});
