import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {hydrate,command,moonRoom,respond,verified} from '../js/moon-room.mjs'
import {seal} from '../js/moon-proof.mjs'

function room(seats=['a','b','c']){
 let now=1000
 const ctx={sid:'a',hostSid:'a',serverNow:()=>now,isOnline:()=>true,buildTimer:t=>t}
 const client=moonRoom({})
 let s=client.createInitialState('a','A',{seconds:20})
 const apply=(id,payload)=>client.handleAction(s,{...payload,id},ctx)
 const hello=id=>apply(id,{type:'hello',name:id})
 seats.slice(1).forEach(hello)
 const bundle=()=>structuredClone(client.buildBundle(s,ctx))
 const view=id=>{
  const {publicState,privateStates}=bundle()
  return {...publicState,...privateStates[id]}
 }
 const act=(id,kind,data={})=>apply(id,command(view(id),{kind,...data}))
 const tick=at=>{now=at;return client.onTick(s,ctx)}
 function promote(id){
  ctx.hostSid=ctx.sid=id
  s=client.restoreState(JSON.parse(JSON.stringify(s)),ctx)
 }
 function flip(id,target){
  assert.ok(act(id,'flip',{target}))
  const owner=seats[target]
  assert.equal(view(owner).request,'openDisc')
  assert.ok(apply(owner,respond(view(owner))))
 }
 return {ctx,apply,hello,view,bundle,act,tick,promote,flip,get s(){return s}}
}

function deal(cards=[0,3,2]){
 const r=room()
 assert.equal(r.act('b','start'),false)
 assert.ok(r.act('a','start'))
 const actions=cards.map((index,i)=>command(r.view('abc'[i]),{kind:'place',index}))
 actions.forEach((a,i)=>assert.ok(r.apply('abc'[i],a)))
 assert.equal(r.s.phase,'build')
 assert.equal(r.apply('a',actions[0]),false)
 return r
}

test('owner commitment binds seat, round, depth, face and 128-bit salt to SHA-256',()=>{
 for(const face of ['moon','flower','skull']){
  const {hash,salt}=seal(12,3,2,face)
  assert.match(salt,/^[a-f0-9]{32}$/)
  assert.equal(hash,createHash('sha256').update('12:3:2:'+face+':'+salt).digest('hex'))
  assert.notEqual(hash,seal(12,3,2,face).hash)
 }
})
test('two-client room plus bot handles simultaneous locks, rejects illegal moves, timer and refresh',()=>{
 const r=room(['a','b'])
 assert.ok(r.act('a','bot'))
 r.act('a','start')
 const first=r.view('b')
 r.act('a','place',{index:1})
 assert.equal(r.tick(1949),false)
 assert.ok(r.tick(1950))
 assert.equal(r.s.phase,'open')
 const a=command(first,{kind:'place',index:2})
 assert.equal(r.apply('b',{...a,round:2}),false)
 assert.ok(r.apply('b',a))
 const {publicState:p,privateStates:priv}=r.bundle()
 assert.equal(p.matchResult,undefined)
 assert.equal(p.players[0].count,1)
 assert.ok(verified(p))
 assert.deepEqual(priv.b.stack,['moon'])
 assert.doesNotMatch(JSON.stringify(p),/"(hand|stack|salt|choices|loss|flower|skull|moon)"/)
 assert.equal(r.act('b','bid',{n:2}),false)
 assert.equal(r.act('a','bid',{n:20}),false)
 assert.equal(r.apply('b',{type:'moon',kind:'tick'}),false)
 r.promote('b')
 assert.ok(r.hello('a'))
 assert.deepEqual(r.bundle().privateStates,priv)
 assert.ok(r.tick(r.s.deadline))
 assert.equal(r.s.bid,1)
 assert.equal(r.s.turn,1)
 assert.ok(r.act('b','bid',{n:3}))
 assert.equal(r.act('b','flip',{target:0}),false)
 r.flip('b',1)
 assert.equal(r.s.light,2)
 assert.ok(r.act('b','flip',{target:0}))
 assert.equal(r.s.pending.kind,'openDisc')
 assert.ok(r.tick(r.s.pending.until))
 assert.equal(r.s.players[1].points,1)
 assert.ok(verified(r.bundle().publicState,p))
})
test('owner opens top first, challenger shuffles, skull owner stays blind',async()=>{
 const r=deal()
 assert.ok(r.act('a','place',{index:1}))
 r.act('b','bid',{n:1})
 r.act('c','pass')
 r.act('a','bid',{n:4})
 r.flip('a',0)
 assert.equal(r.s.light,2)
 assert.equal(r.act('a','flip',{target:1}),false)
 r.flip('a',0)
 assert.ok(r.act('a','flip',{target:1}))
 const before=r.bundle().publicState
 assert.doesNotMatch(JSON.stringify(before),/skull/)
 assert.equal(r.apply('c',respond(r.view('b'))),false)
 const saved=moonRoom({}).serializeState(r.s)
 assert.doesNotMatch(JSON.stringify([saved.players,saved.pending.next.players]),/"(stack|hand|loss|salt)":/)
 const {privateStates}=r.bundle()
 await hydrate(saved,uid=>privateStates[uid])
 Object.assign(r.s,saved)
 r.promote('c')
 assert.ok(r.apply('b',respond(r.view('b'))))
 assert.equal(r.view('a').request,'shuffle')
 assert.equal(r.view('b').choices,0)
 const originalHand=r.view('a').hand
 const order=respond(r.view('a'))
 assert.ok(r.apply('a',order))
 assert.equal(r.view('b').choices,4)
 assert.ok(r.act('b','destroy',{index:1}))
 assert.equal(r.view('a').loss,originalHand[order.order[1]])
 assert.equal(r.view('b').loss,null)
 assert.equal(r.view('c').loss,null)
 const {publicState}=r.bundle()
 assert.ok(verified(publicState,before))
 assert.equal(publicState.loss,undefined)
 assert.equal(publicState.choices,undefined)
 assert.equal(publicState.event.index,undefined)
 assert.equal(r.s.starter,1)
})
test('own skull choice is private, idle round and rematch after host leaves',()=>{
 const r=deal([3,0,2])
 r.act('a','bid',{n:3})
 r.flip('a',0)
 assert.equal(r.view('b').choices,0)
 const i=r.view('a').hand.indexOf('skull')
 assert.equal(r.act('b','destroy',{index:i}),false)
 assert.ok(r.act('a','destroy',{index:i}))
 assert.equal(r.view('a').loss,'skull')
 assert.equal(r.view('b').loss,null)
 assert.ok(verified(r.bundle().publicState))
 r.promote('b')
 assert.ok(r.tick(r.s.deadline))
 assert.ok(r.tick(r.s.deadline))
 assert.equal(r.s.phase,'build')
 for(let k=0;k<400 && r.s.phase!=='over';k++){
  assert.ok(r.tick(r.s.pending?.until||r.s.botsDue||r.s.deadline))
  assert.ok(verified(r.bundle().publicState))
 }
 assert.equal(r.s.phase,'over')
 assert.equal(r.act('a','again'),false)
 assert.ok(r.act('b','again'))
 assert.equal(r.s.round,1)
 assert.equal(r.s.phase,'open')
 assert.deepEqual(r.s.players.map(p=>p.points),[0,0,0])
})
test('altered reveal aborts the room, clients reject replaced hashes and bad proofs',()=>{
 const r=deal()
 const original=r.bundle().publicState
 r.act('a','bid',{n:3})
 r.flip('a',0)
 const p=r.bundle().publicState
 assert.ok(verified(p,original))
 p.openings[0].salt='0'.repeat(32)
 assert.equal(verified(p,original),false)
 const fresh=seal(1,0,0,'flower')
 p.openings[0].salt=fresh.salt
 p.commitments[0][0]=fresh.hash
 assert.equal(verified(p,original),false)
 r.act('a','flip',{target:1})
 const bad=respond(r.view('b'))
 bad.face='moon'
 assert.ok(r.apply('b',bad))
 assert.equal(r.s.phase,'aborted')
 assert.equal(r.s.deadline,0)
 const {publicState,privateStates}=r.bundle()
 let reason
 moonRoom({error:x=>reason=x,update:assert.fail}).onSnapshot({publicState,privateState:privateStates.c,sid:'c'},r.ctx)
 assert.equal(reason,'cheat')
})

test('lobby departures remove seats, match departures leave them intact',()=>{
 const r=room(['a','b'])
 assert.ok(r.apply('b',{type:'leave'}))
 assert.equal(r.s.players.length,1)
 assert.equal(r.bundle().privateStates.b,null)
 assert.ok(r.apply('a',{type:'leave'}))
 assert.deepEqual(r.bundle().publicState.seats,[])
 const live=deal()
 assert.equal(live.apply('a',{type:'leave'}),false)
 assert.equal(live.s.players.length,3)
})

test('recovery will not join a stale private hand to a different public revision',async()=>{
 const r=deal()
 const saved=moonRoom({}).serializeState(r.s)
 await assert.rejects(hydrate(saved,()=>({rev:1})),/stale/)
})
