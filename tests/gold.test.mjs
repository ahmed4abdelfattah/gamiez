import {test} from 'node:test'
import assert from 'node:assert/strict'
import {create,step,actor,moves,view,type,values} from '../js/gold-engine.mjs'

function game(pro=false,n=2){
 const s=create('0','Alice',pro)
 for(let i=1;i<n;i++) step(s,''+i,{kind:'join',name:'Player '+i})
 step(s,'0',{kind:'start',rev:s.rev})
 return s
}
const play=(s,kind,cards=[],target=null)=>step(s,String(actor(s)),{kind,cards,target,rev:s.rev})
test('104 unique cards, right of dealer, private hands and version checks',()=>{
 const s=game(true,6),p=view(s,'0')
 const all=[...s.stock,...s.discard,...s.players.flatMap(p=>p.hand)]
 assert.equal(new Set(all).size,104)
 assert.deepEqual(values.map((_,i)=>all.filter(c=>type(c)===i).length),[9,9,9,9,9,9,9,9,9,9,8,6])
 assert.equal(p.active,1)
 assert.equal(p.hand.length,6)
 assert.equal(p.stock,67)
 assert.equal(p.players[1].hand,undefined)
 assert.throws(()=>step(s,'1',{kind:'discard',rev:s.rev-1}),/stale/)
 assert.throws(()=>view(s,'unknown'))
 assert.throws(()=>step(s,'0',{kind:'discard',cards:[s.players[1].hand[0]],rev:s.rev}))
})
test('reject two wilds, extra cards and raiding a protected set, tuck wild, refill',()=>{
 const s=game(),p=s.players[1]
 p.hand=[10,11,0,12,24]
 for(const ids of [[10,11],[0,12,24],[0,0]]) assert.throws(()=>play(s,'pair',ids))
 play(s,'pair',[10,0])
 assert.deepEqual(p.sets,[[0,10]])
 assert.equal(p.hand.length,5)
 s.players[0].hand=[11]
 s.players[0].sets=[[2,14]]
 assert.throws(()=>play(s,'raid',[11],1))
})
test('Pro instant draw, discard pairing, only matching asset upgrades',()=>{
 const s=game(true),p=s.players[1]
 p.hand=[0,12,24,36,11,10]
 play(s,'discard',[0])
 assert.equal(p.hand.length,6)
 play(s,'take',[12])
 assert.equal(p.sets.length,1)
 play(s,'discard',[s.players[0].hand[0]])
 play(s,'end')
 assert.throws(()=>play(s,'upgrade',[11]))
 play(s,'upgrade',[24])
 assert.equal(p.sets[0].length,3)
})
test('Pro Gold, double reply, defender win, retry blocked and both hands refilled',()=>{
 const s=game(true),[a,b]=s.players
 a.sets=[[1,13],[2,14]]
 b.sets=[[3,15]]
 a.hand=[26,10,38,4,5,6]
 b.hand=[11,50,62,7,8,9]
 play(s,'raid',[11],0)
 assert.equal(s.duel.double,true)
 assert.throws(()=>play(s,'counter',[26]))
 play(s,'counter',[26,10])
 assert.equal(s.duel.double,false)
 play(s,'pass')
 assert.equal(a.sets[1].length,5)
 assert.throws(()=>play(s,'raid',[50],0))
 play(s,'end')
 assert.equal(a.hand.length,6)
 assert.equal(b.hand.length,6)
})
test('Basic auto-resolution with no reply. Timeout on optional action ends turn',()=>{
 const s=game(),[a,b]=s.players
 a.sets=[[1,13],[2,14]];a.hand=[3]
 b.sets=[[7,19]];b.hand=[11]
 play(s,'raid',[11],0)
 assert.deepEqual(b.sets[1],[2,14,11])
 assert.equal(a.sets.length,1)
 const t=game(true)
 play(t,'discard',[t.players[1].hand[0]])
 step(t,null,{kind:'tick',rev:t.rev},t.deadline)
 assert.equal(t.turn,0)
})
test('both modes 2–6 seats, bot matches conserve every card through final scoring',()=>{
 for(const pro of [true,false])for(let n=2;n<=6;n++){
  const s=game(pro,n)
  for(const p of s.players)p.bot=true
  for(let k=0;k<400 && s.phase==='play';k++){
   assert.ok(moves(s).length)
   step(s,null,{kind:'tick',rev:s.rev},s.deadline)
   const ids=[...s.stock,...s.discard,...(s.duel?.pot||[]),...s.players.flatMap(p=>[...p.hand,...p.sets.flat()])]
   assert.equal(ids.length,104)
   assert.equal(new Set(ids).size,104)
   for(const p of s.players)for(const set of p.sets)assert.ok(type(set[0])<10)
  }
  assert.equal(s.phase,'over')
  const rows=view(s,'0').players
  for(const p of rows){
   assert.equal(p.count,0)
   assert.equal(p.total,p.tally.reduce((sum,num,i)=>sum+num*values[i],0))
  }
 }
})
test('Gold answering Gold returns to single play, duel timeout yields the pile',()=>{
 const s=game(true),[a,b]=s.players
 a.sets=[[3,15],[0,12]];a.hand=[11,24]
 b.sets=[[1,13]];b.hand=[23,36]
 play(s,'raid',[23],0)
 assert.ok(s.duel.double)
 play(s,'counter',[11])
 assert.ok(!s.duel.double)
 play(s,'counter',[36])
 step(s,null,{kind:'tick',rev:s.rev},s.deadline)
 assert.equal(b.sets[1].length,5)
 assert.equal(type(b.sets[1][0]),0)
 assert.equal(s.duel,null)
})

import {readFileSync} from 'node:fs'
import {goldRoom} from '../js/gold-room.mjs'

test('static rules match the original engine and the room allowlist includes gold',()=>{
 const source=file=>readFileSync(new URL(file,import.meta.url),'utf8')
 assert.equal(source('../js/gold-engine.mjs'),source('../functions/engine.js'))
 const room=JSON.parse(source('../database.rules.json')).rules.rooms.$roomCode
 assert.ok(room.meta['.validate'].includes("newData.child('gameType').val() === 'gold'"))
 assert.ok(room.privateState.$playerSessionId['.read'].includes("sign_in_provider === 'google.com'"))
})

function table(){
 let now=10000
 const ctx={sid:'alice',hostSid:'alice',isOnline:()=>true,serverNow:()=>now,buildTimer:t=>t}
 const received=[]
 const adapter=goldRoom({update:v=>received.push(v),error:assert.fail})
 const s=adapter.createInitialState('alice','Alice')
 const command=(id,kind,cards=[],target=null)=>adapter.handleAction(s,{type:'gold',id,kind,cards,target,rev:s.rev},ctx)
 const join=()=>adapter.handleAction(s,{type:'hello',id:'bob',name:'Bob'},ctx)
 assert.equal(adapter.roomCodeLength,6)
 join()
 assert.equal(command('bob','start'),false)
 command('alice','start')
 const advance=ms=>{now+=ms;return adapter.onTick(s,ctx)}
 return {s,ctx,adapter,command,join,advance,received}
}

test('bridge snapshots, rejoin and host validation keep hands separate',()=>{
 const {s,ctx,adapter,command,join,received}=table()
 const bundle=adapter.buildBundle(s,ctx)
 const {publicState,privateStates}=bundle
 assert.equal(publicState.active,1)
 assert.equal(publicState.stock,93)
 assert.equal(publicState.matchResult,undefined)
 assert.ok(!JSON.stringify(publicState).includes('"hand"'))
 assert.equal(privateStates.alice.options.length,0)
 assert.equal(privateStates.bob.hand.length,5)
 const snap={roomCode:'654321',sid:'bob',isHost:false,publicState,privateState:privateStates.alice}
 adapter.onSnapshot(snap,ctx)
 assert.equal(received.length,0)
 adapter.onSnapshot({...snap,privateState:privateStates.bob},ctx)
 assert.deepEqual(received[0].hand,s.players[1].hand)
 const prev=structuredClone(s)
 assert.equal(command('bob','discard',[900]),false)
 assert.equal(command('alice','discard',[s.players[0].hand[0]]),false)
 assert.equal(command('bob','tick'),false)
 assert.equal(adapter.handleAction(s,{type:'leave',id:'bob'},ctx),false)
 join()
 assert.deepEqual(s,prev)
})

test('host timer and failover preserve the right seat and deadlines',()=>{
 const {s,ctx,adapter,command,advance}=table()
 const first=s.players[1].hand[0]
 assert.equal(advance(37699),false)
 assert.equal(advance(1),true)
 assert.equal(s.discard.at(-1),first)
 assert.equal(s.turn,0)
 const restored=adapter.restoreState(JSON.parse(JSON.stringify(s)),{...ctx,sid:'bob'})
 assert.deepEqual(restored,s)
 assert.equal(advance(34999),false)
 assert.equal(advance(1),true)
 assert.equal(command('bob','discard',[first]),false)
})

test('host resolves a Gold duel, rewards defender refill and publishes tied totals',()=>{
 const {s,ctx,adapter,command,advance}=table()
 const [a,b]=s.players
 s.pro=true
 a.sets=[[1,13],[2,14]]
 b.sets=[[3,15]]
 a.hand=[26,10,38]
 b.hand=[11,50,62]
 assert.ok(command('bob','raid',[11],0))
 assert.equal(command('alice','counter',[26]),false)
 assert.ok(command('alice','counter',[26,10]))
 assert.equal(advance(19999),false)
 assert.equal(advance(1),true)
 assert.equal(s.blocked,0)
 assert.equal(advance(35000),true)
 assert.equal(a.hand.length,6)
 assert.equal(b.hand.length,6)
 a.sets=[[0,12]]
 b.sets=[[1,13]]
 s.stock=[]
 a.hand=[30]
 b.hand=[]
 assert.ok(command('alice','discard',[30]))
 const {publicState}=adapter.buildBundle(s,ctx)
 assert.equal(publicState.phase,'over')
 assert.deepEqual(publicState.players.map(p=>p.total),[10,10])
 assert.equal(publicState.matchResult,undefined)
 ctx.hostSid='bob'
 assert.equal(command('alice','again'),false)
 assert.ok(command('bob','again'))
 assert.equal(s.players[0].uid,'bob')
})
