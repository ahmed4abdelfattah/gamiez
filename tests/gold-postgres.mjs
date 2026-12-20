// npm install --prefix <tools> @electric-sql/pglite@0.3.14
// PGLITE=<tools>/node_modules/@electric-sql/pglite/dist/index.js node --test tests/gold-postgres.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {step,view,moves,actor} from '../js/gold-engine.mjs'
import {db,login,admin,bind,state,move,engine,one,q} from './gold-db.mjs'
const r=await bind(0)
await bind(1)
await bind(1,'ready')
await bind(0,'start')
test('RLS and grants reject nonmembers, private reads, result and lobby writes',async()=>{
 await login(2)
 assert.equal((await q('select * from gamiez_changes')).length,0)
 await assert.rejects(state(r),/not seated/)
 await assert.rejects(move(r,1,{kind:'expire'}),/not seated/)
 await login(0)
 assert.equal((await q('select * from gamiez_changes')).length,1)
 for(const sql of ['select * from gold.rooms','select * from gold.links','update gold.totals set wins=99','delete from gamiez_changes','select gamiez_pending()'])
  await assert.rejects(q(sql),/permission denied/)
 await assert.rejects(bind(0),/permission denied/)
 await db.exec('set role anon')
 await assert.rejects(state(r),/permission denied/)
})
test('private return after guest refresh, no host power, no forged moves',async()=>{
 await login(0)
 const a=await state(r)
 assert.equal(a.players[1].hand,undefined)
 assert.equal(a.stock,93)
 await assert.rejects(move(r,1,{kind:'expire'}),/illegal/)
 await login(1)
 const b=await state(r)
 assert.equal(b.options.length>0,true)
 await assert.rejects(move(r,1,{kind:'discard',cards:[a.hand[0]],target:null}),/illegal/)
 await login(0)
 await assert.rejects(move(r,1,b.options[0]),/illegal/)
 await admin()
 await bind(0,'leave')
 await login(0)
 await assert.rejects(state(r),/not seated/)
 await login(1)
 await move(r,1,b.options[0])
 await assert.rejects(move(r,1,b.options[0]),/stale/)
 await admin()
 await bind(0)
 await login(0)
 assert.deepEqual((await state(r)).hand,a.hand)
})
async function run(room){
 for(let i=0;i<400;i++){
  await admin()
  const s=await engine(room)
  const seat=actor(s)
  if(s.phase==='over')return s
  const js=view(s,s.players[seat].uid)
  const command=moves(s).sort((a,b)=>['counter','raid','pair','take','upgrade','discard','pass','end'].indexOf(a.kind)-['counter','raid','pair','take','upgrade','discard','pass','end'].indexOf(b.kind))[0]
  await login('abcdef'.indexOf(s.players[seat].uid))
  const {now,...actual}=await state(room)
  assert.deepEqual(actual,js)
  const result=await move(room,s.rev,command)
  step(s,s.players[seat].uid,{...command,rev:s.rev},now)
  s.deadline=result.deadline
  assert.deepEqual({...result,now:0},{...view(s,s.players[seat].uid),now:0})
 }
 assert.fail('stalled')
}
test('full Basic game matches JS move for move, only one result',async()=>{
 const s=await run(r)
 assert.equal(await one('select count(*)::int from gold.finished'),1)
 await q('select gold.commit_state($1,$2)',[r,JSON.stringify(s)])
 assert.equal(await one('select sum(played)::int from gold.totals'),2)
 await bind(1,'again',s.rev)
})
test('Pro rematch under replacement host, second result and retry-safe ack',async()=>{
 const rev=(await engine(r)).rev
 await bind(0,'ready',rev,['b','a'],true)
 await bind(1,'start',rev,['b','a'],true)
 // Reversed seat order is tested below by mapping auth sessions to seat owners.
 await run(r)
 assert.equal(await one('select sum(played)::int from gold.totals'),4)
 await q("select gamiez_ack('a',1)")
 assert.equal((await q('select * from gamiez_pending()')).length,2)
 await q("select gamiez_ack('a',2)")
 assert.equal((await q('select * from gamiez_pending()')).length,1)
})
test('bot and human deadline actions, unranked full bot game',async()=>{
 await admin()
 const room=await bind(0,'join',0,[],false,'training')
 await bind(0,'start',0,['a',null],false,'training')
 for(let i=0;i<300;i++){
  await admin()
  const s=await engine(room)
  if(s.phase==='over') break
  await q("update gold.rooms set s=s||'{\"deadline\":1}' where id=$1",[room])
  await login(0)
  await move(room,s.rev,{kind:'expire'})
 }
 await admin()
 assert.equal((await engine(room)).phase,'over')
 assert.equal(await one('select count(*)::int from gold.finished'),2)
})
test('six seats, double Gold response, blocked defender and private projections',async()=>{
 await admin()
 const roster=[...'abcdef']
 for(let i=0;i<6;i++)await bind(i,'join',0,roster,true,'six')
 for(let i=1;i<6;i++)await bind(i,'ready',0,roster,true,'six')
 const room=await bind(0,'start',0,roster,true,'six')
 const s=await engine(room)
 assert.equal(s.stock.length,67)
 assert.equal(new Set([...s.stock,...s.discard,...s.players.flatMap(p=>p.hand)]).size,104)
 s.players[1].hand=[11,12,36]
 s.players[1].sets=[[1,13]]
 s.players[2].hand=[0,10,35]
 s.players[2].sets=[[2,14],[24,48]]
 const raid={kind:'raid',cards:[11],target:2}
 const duel=await one('select gold.play($1,$2)',[JSON.stringify(s),JSON.stringify(raid)])
 const resp=await one("select gold.project($1,'c')",[JSON.stringify(duel)])
 assert.equal(resp.duel.double,true)
 assert.deepEqual(resp.options.map(m=>m.cards),[[0,10],[35],[]])
 assert.ok(!('pot' in resp.duel))
 const after=await one('select gold.play($1,$2)',[JSON.stringify(duel),JSON.stringify(resp.options[1])])
 assert.equal(after.duel.double,false)
 const end=await one('select gold.play($1,$2)',[JSON.stringify(after),JSON.stringify({kind:'pass',target:null,cards:[]})])
 assert.equal(end.blocked,2)
 assert.equal(end.used,1)
 assert.equal(moves(end).some(m=>m.kind==='raid'&&m.target===2),false)
})
test('shared tie counts once for each winner and expired viewer loses access',async()=>{
 await admin()
 const room=await bind(0,'join',0,[],false,'tie')
 await bind(1,'join',0,[],false,'tie')
 await bind(1,'ready',0,['a','b'],false,'tie')
 await bind(0,'start',0,['a','b'],false,'tie')
 const s=await engine(room)
 for(const p of s.players){p.hand=[];p.sets=[]}
 s.phase='over';s.rev++
 const before=await one('select sum(wins)::int from gold.totals')
 await q('select gold.commit_state($1,$2)',[room,JSON.stringify(s)])
 assert.equal(await one('select sum(wins)::int from gold.totals'),before+2)
 await q("update gold.links set expires=now()-interval '1 second'")
 await login(0)
 await assert.rejects(state(room),/not seated/)
})
test('consent must match roster, mode, revision and freshness',async()=>{
 await admin()
 const room=await bind(0,'join',0,[],false,'approval')
 await bind(1,'join',0,[],false,'approval')
 const begin=()=>bind(0,'start',0,['a','b'],false,'approval')
 await assert.rejects(begin(),/not ready/)
 await bind(1,'ready',0,['a','b'],true,'approval')
 await assert.rejects(begin(),/not ready/)
 await bind(1,'ready',0,['a','b',null],false,'approval')
 await assert.rejects(begin(),/not ready/)
 await assert.rejects(bind(1,'ready',1,['a','b'],false,'approval'),/stale/)
 await bind(1,'ready',0,['a','b'],false,'approval')
 await q("update gold.links set confirmed_at=now()-interval '4 minutes' where room=$1",[room])
 await assert.rejects(begin(),/not ready/)
 await bind(1,'ready',0,['a','b'],false,'approval')
 assert.equal(await begin(),room)
})
test('deletion cancels once, never settles an unfinished match, reused code gets new room',async()=>{
 await admin()
 const r=await one("select id from gold.rooms where instance='approval'")
 const before=await one('select sum(played)::int from gold.totals')
 await login(1)
 await assert.rejects(q("select gamiez_close('approval')"),/permission denied/)
 await admin()
 for(let i=0;i<2;i++)await q("select gamiez_close('approval')")
 await login(1)
 const closed=await state(r)
 assert.deepEqual(closed.phase,'cancelled')
 assert.equal(closed.rev,2)
 assert.ok(!closed.hand)
 await assert.rejects(move(r,1,{kind:'expire'}),/stale/)
 await admin()
 await assert.rejects(bind(1,'join',0,[],false,'approval'),/closed/)
 assert.notEqual(await bind(1,'join',0,[],false,'approval-2'),r)
 assert.equal(await one('select sum(played)::int from gold.totals'),before)
})
test('closure after settlement and ten receipt retries preserve all co-wins',async()=>{
 await admin()
 const r=await one("select id from gold.rooms where instance='tie'")
 const final=await engine(r)
 const before=await q('select * from gold.totals order by uid')
 await q("select gamiez_close('tie')")
 for(let i=0;i<10;i++)await q('select gold.commit_state($1,$2)',[r,JSON.stringify(final)])
 assert.deepEqual(await q('select * from gold.totals order by uid'),before)
 assert.equal((await engine(r)).phase,'over')
})
test('model 10/50/80/200 concurrent seats with measured four-seat SQL projections',async()=>{
 await admin()
 const roster=[...'abcd']
 for(let i=0;i<4;i++)await bind(i,'join',0,roster,true,'capacity')
 for(let i=1;i<4;i++)await bind(i,'ready',0,roster,true,'capacity')
 const r=await bind(0,'start',0,roster,true,'capacity')
 let bytes=0,actions=0
 for(;actions<400;actions++){
  const g=await engine(r)
  if(g.phase==='over')break
  const i=actor(g)
  await login(i)
  const resp=await move(r,g.rev,moves(g)[0])
  bytes+=Buffer.byteLength(JSON.stringify(resp))
  for(let j=0;j<4;j++){
   await login(j)
   bytes+=Buffer.byteLength(JSON.stringify(await state(r)))
  }
  await admin()
 }
 assert.ok(actions>50&&actions<400)
 for(const seats of [10,50,80,200]){
  const turns=seats*2700
  const messages=4*turns
  const gb=(bytes/actions+4000)*turns/1e9
  console.log(JSON.stringify({seats,actions,messages,gb:+gb.toFixed(2),spark:seats<=100,edge:Math.ceil(seats*217.5)+8640}))
  assert.equal(messages>2e6,seats===200)
 }
})
