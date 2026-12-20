import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

// Run the actual inline adapter without booting Firebase or the DOM.
const html = readFileSync(new URL('../eqlib7.html',import.meta.url),'utf8');
const source = html.split('<script>')[1].split('(async function boot()')[0];
const api = vm.runInNewContext(source + '\n({bridge,clampSet,newDeck,score,receive,newRound,endRound,discard,refill,choose,singleUse})', {
  window:{GamiezRoomBridge:{create:a=>a}}, document:{addEventListener(){}}, setInterval(){}
});
const {bridge,clampSet,newDeck,score,receive,newRound,endRound,discard,refill,choose,singleUse} = api;
const num = v=>({t:'n',v}), act = v=>({t:'a',v});
function room(settings={},start=true) {
  const ctx = {hostSid:'a', isOnline:()=>true, time:1000, serverNow(){return this.time},
    buildTimer:o=>({...o,endsAt:o.serverNowMs+o.durationMs})};
  const S=bridge.createInitialState('a','Ali');
  const send=(type,data={},id='a')=>bridge.handleAction(S,{type,id,...data},ctx);
  send('hello',{name:'B'},'b');
  for(const [field,value] of Object.entries(settings)) assert.ok(send('set',{field,value}));
  if(start) assert.ok(send('start'));
  return {S,ctx,send};
}
test('Flip presets, permissions, guest summary, start lock and safe defaults',()=>{
  const {S,send,ctx}=room({},false);
  assert.equal(S.set.preset,'classic');
  assert.equal(send('set',{preset:'turbo'},'b'),false);
  for(const [preset,size] of Object.entries({turbo:96,chaos:204,pure:79,classic:96})){
    send('set',{preset});
    assert.equal(S.set.preset,preset);
    const deck=newDeck(2,S.set);
    assert.equal(deck.length,size);
    if(preset==='pure') assert.ok(deck.every(c=>c.t==='n'));
    const bundle=bridge.buildBundle(S,ctx);
    assert.deepEqual(bundle.publicState.set,bundle.metaPatch.settings);
  }
  send('set',{field:'target',value:512});
  assert.equal(S.set.target,500);
  assert.equal(S.set.preset,'custom');
  assert.equal(send('set',{field:'__proto__',value:2}),false);
  send('start');
  assert.equal(send('set',{preset:'classic'}),false);
  const s=clampSet({target:99999,stealCount:100,turnSec:'60',actionsEnabled:0,maxNum:[],mod2:2.1,
    rareLifecycle:{},flipCount:-1,deckCopies:4,scCount:null,mod10:NaN,evil:1});
  assert.equal(s.target,1000);
  assert.equal(clampSet({target:-50}).target,50);
  assert.equal(newDeck(3,s).length,96);
  assert.ok(!('evil' in s));
  assert.equal(s.turnSec,0);
  assert.equal(s.rareLifecycle,'oncePerMatch');
});
test('Classic sizes, forced deck copies, rare scaling and number bounds',()=>{
  for(const n of [2,6,7,18]) {
    assert.equal(newDeck(n).length,n>6?190:96);
    for(const deckCopies of ['auto',1,2]) for(const doubleRare of [true,false]){
      const s=clampSet({deckCopies,doubleRare,stealCount:4,swapCount:0});
      const copies=deckCopies==='auto'?(n>6?2:1):deckCopies;
      assert.equal(newDeck(n,s).length,94*copies+4*(doubleRare?copies:1));
    }
  }
  const d=newDeck(2,clampSet({includeZero:false,maxNum:10,modifiersEnabled:false,actionsEnabled:false,stealCount:0,swapCount:0}));
  assert.equal(d.length,55);
  assert.ok(d.every(c=>c.t==='n' && c.v>=1 && c.v<=10));
});
test('Rare entry exactly on N or next round at half target, restored host never reinjects',()=>{
  for(const rareStartRound of [1,2,3,4,5,'halfTarget']){
    const {S,ctx}=room({rareStartRound,target:150});
    const g=S.g;
    const at=rareStartRound==='halfTarget'?3:rareStartRound;
    while(g.round<at){
      assert.equal(g.rareInjected,false);
      assert.equal(g.deck.some(singleUse),false);
      g.players[0].total=g.round===1?74:75;
      newRound(S,ctx);
    }
    assert.equal(g.deck.filter(singleUse).length,2);
    assert.equal(g.rareInjected,true);
    g.deck=g.deck.filter(c=>!singleUse(c));
    const next=bridge.restoreState(JSON.parse(JSON.stringify(S)));
    ctx.hostSid='b';
    assert.equal(next.set.rareStartRound,rareStartRound);
    newRound(next,ctx);
    assert.equal(next.g.deck.length,94);
    assert.equal(next.g.rareInjected,true);
  }
});
test('Rare use, unplayable swap, held and undrawn copies across rounds and reshuffles',()=>{
  for(const rareLifecycle of ['oncePerMatch','oncePerRound','alwaysInDeck']){
    const {S,ctx}=room({rareLifecycle,swapCount:2});
    const g=S.g;
    g.deck=g.deck.filter(c=>!singleUse(c));
    g.players[0].line=[act('steal')];
    g.deck.push(act('swap'));
    g.q=[{k:'act',by:0,card:act('swap')}];
    ctx.time+=5000;
    bridge.onTick(S,ctx);
    newRound(S,ctx);
    assert.equal(g.deck.filter(singleUse).length,rareLifecycle==='oncePerRound'?3:1);
    g.deck=[];
    discard(g,num(1));
    refill(g);
    assert.equal(g.deck.filter(singleUse).length,rareLifecycle==='alwaysInDeck'?2:0);
  }
});
test('Flip 5–8 ends immediately, including zero bonus',()=>{
  for(const flipCount of [5,6,7,8]) for(const flipBonus of [0,15,30]){
    const {S}=room({flipCount,flipBonus});
    for(let i=1;i<=flipCount;i++){
      assert.equal(S.g.phase,'play');
      receive(S,0,num(i));
    }
    assert.equal(S.g.phase,'roundEnd');
    assert.equal(S.g.players[0].got,flipCount*(flipCount+1)/2+flipBonus);
  }
});
test('Multiplier precedes modifiers and kept Steal bonuses, bust cannot make score negative',()=>{
  const p={line:[num(10),{t:'m',v:4},act('steal'),act('steal'),...Array(3).fill({t:'m',v:'x2'})]};
  for(const [multMode,factor] of Object.entries({exponential:8,additive:4,cap2:2}))
    assert.equal(score(p,clampSet({multMode,stealBonus:10})),factor*10+24);
  const {S}=room({bustPenalty:-15});
  S.g.players.forEach((p,i)=>{p.total=i?20:5;p.status='bust'});
  endRound(S);
  assert.equal(S.g.players[0].total,0);
  assert.equal(S.g.players[1].total,5);
});
test('Multiple chances save once each and default passes surplus',()=>{
  for(const scStacking of ['allowStack','passExtra']){
    const {S}=room({scStacking});
    S.g.q=[];
    for(const c of [act('sc'),act('sc'),num(4),num(4),num(4)]) receive(S,0,c);
    assert.equal(S.g.players[0].status,scStacking==='allowStack'?'active':'bust');
    assert.equal(S.g.q.length,scStacking==='allowStack'?0:1);
  }
});
test('Shared win credits both players, extraRound does not record a win',()=>{
  for(const tieBreak of ['sharedWin','extraRound']){
    const {S,ctx}=room({tieBreak});
    S.g.players.forEach(p=>p.total=200);
    endRound(S);
    const result=bridge.buildBundle(S,ctx).publicState.matchResult;
    if(tieBreak==='sharedWin') assert.equal(result.winners.join(','),'a,b');
    else assert.equal(result,null);
  }
});
test('Timer survives takeover, rejects late decisions and expires once without tick writes',()=>{
  for(const timeoutAction of ['hit','stay']){
    const {S,ctx}=room({turnSec:20,timeoutAction});
    S.g.q=[];
    ctx.time=5000;
    bridge.onTick(S,ctx);
    const restored=bridge.restoreState(JSON.parse(JSON.stringify(S)));
    ctx.hostSid='b';
    const g=restored.g;
    ctx.time=24999;
    assert.equal(bridge.onTick(restored,ctx),false);
    assert.equal(bridge.buildBundle(restored,ctx).timer.endsAt,25000);
    ctx.time++;
    assert.equal(bridge.handleAction(restored,{type:'hit',id:'b',step:g.step},ctx),false);
    assert.equal(bridge.onTick(restored,ctx),true);
    assert.equal(bridge.onTick(restored,ctx),false);
    assert.equal(g.wait,null);
    assert.equal(g.q.length,timeoutAction==='hit'?1:0);
    assert.equal(g.players[1].status,timeoutAction==='stay'?'stay':'active');
  }
});

test('Lobby and timed table render for host and guest without a browser or network',()=>{
  const {S,ctx,send}=room({turnSec:20},false);
  const clients=['a','b'].map(sid=>{
    const nodes={};
    const element=()=>({
      style:{setProperty(){}},children:[],
      get firstChild(){return this.children[0]},
      append(...xs){this.children.push(...xs)},
      replaceChildren(...xs){this.children=xs},
      setAttribute(k,v){if(k==='id')nodes[v]=this}
    });
    nodes.view=element();
    nodes.fx=element();
    const sandbox={
      window:{GamiezRoomBridge:{create:adapter=>({...adapter,kickButton:element,kickPanel:element,getRoomCode:()=> '1234',serverNow:()=>ctx.time})},
        GamiezFirebase:{UI:{toast(){},presenceDotEl(){},offlineBadgeEl(){}}}},
      document:{body:{},addEventListener(){},getElementById:id=>nodes[id],createElement:element,querySelectorAll:()=>[]},
      location:{protocol:'file:'},navigator:{},scrollY:0,scrollTo(){},setInterval(){},setTimeout(){},clearTimeout(){}
    };
    const adapter=vm.runInNewContext(source+'\nbridge',sandbox);
    return ()=>{
      const {publicState,privateStates}=bridge.buildBundle(S,ctx);
      adapter.onSnapshot({publicState,privateState:privateStates[sid],isHost:sid==='a',sid});
      return nodes;
    };
  });
  for(const render of clients) assert.ok(render().view.children.length);
  send('start');
  for(const render of clients) assert.ok(render().view.children.length);
  S.g.q=[];
  ctx.time+=2000;
  bridge.onTick(S,ctx);
  for(const render of clients) assert.equal(render()['choice-clock'].textContent,'⏱ 20 ث');
});

test('Timed Steal acts once, transfers a single stacked chance and recycles the used card',()=>{
  const {S,ctx}=room({rareLifecycle:'alwaysInDeck',scStacking:'allowStack',turnSec:15});
  const g=S.g;
  const [a,b]=g.players;
  a.sc=true;
  b.sc=2;
  g.q=[{k:'act',by:0,card:act('steal')}];
  ctx.time+=3000;
  bridge.onTick(S,ctx);
  assert.equal(g.wait.k,'steal');
  ctx.time=g.wait.endsAt;
  bridge.onTick(S,ctx);
  assert.equal(g.wait,null);
  assert.equal(a.sc,2);
  assert.equal(b.sc,1);
  assert.equal(g.discard.filter(singleUse).length,1);
});
