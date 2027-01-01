import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {db,admin,login,one,uuid,state,move,engine,bind} from './gold-db.mjs'
await db.exec(readFileSync(new URL('../supabase/migrations/202701010002_verified.sql',import.meta.url),'utf8'))
await db.exec(readFileSync(new URL('../supabase/migrations/202701010003_disconnect.sql',import.meta.url),'utf8'))
await db.exec(readFileSync(new URL('../supabase/migrations/202701010004_presence_grace.sql',import.meta.url),'utf8'))
for(const file of ['202701010005_trivia','202701010006_trivia_bank'])await db.exec(readFileSync(new URL('../supabase/migrations/'+file+'.sql',import.meta.url),'utf8'))
const seat=(i,op='join',rev=0,id='moon',roster=['a','b','c'])=>one(
 "select gamiez_bind($1,$2,$2,$3,$3,now()+interval '45 min',$4,$5,false,$6,1,'moon','25')",
 [id,uuid(i),'abc'[i],op,JSON.stringify(roster),rev])
async function start(){
 await admin()
 const r=await seat(0)
 for(const i of [1,2]){await seat(i);await seat(i,'ready')}
 await seat(0,'start')
 return r
}
const r=await start()
const act=async(i,rev,kind,fields={})=>{await login(i);return move(r,rev,{kind,...fields})}
test('Three simultaneous placements, hidden stacks, duplicate and invalid turns',async()=>{
 await act(0,1,'place',{index:0})
 await assert.rejects(act(0,1,'place',{index:1}),/illegal/)
 await act(1,1,'place',{index:3})
 const v=await act(2,1,'place',{index:0})
 assert.equal(v.phase,'build')
 assert.equal(v.players[1].stack,undefined)
 assert.equal(v.players[1].hand,undefined)
 await assert.rejects(act(2,4,'bid',{n:1}),/illegal/)
 await assert.rejects(one('select s from gold.rooms'),/permission denied/)
})
test('Host leave, refresh and blind loss after required own flip',async()=>{
 await act(0,4,'bid',{n:2})
 await admin();await seat(0,'leave')
 await act(1,5,'pass');await act(2,6,'pass')
 await admin();await seat(0);await login(0)
 assert.deepEqual((await state(r)).stack,['flower'])
 await assert.rejects(act(0,7,'flip',{target:1}),/illegal/)
 await act(0,7,'flip',{target:0})
 await act(0,8,'flip',{target:1})
 await login(1)
 assert.equal((await state(r)).choices,4)
 const v=await act(1,9,'destroy',{index:1})
 assert.equal(v.loss,null)
 assert.equal(v.players[0].loss,undefined)
 await login(0);assert.ok((await state(r)).loss)
})
async function expire(){
 await admin()
 await one("update gold.rooms set s=jsonb_set(s,'{deadline}','1') where id=$1 returning id",[r])
 const s=await engine(r)
 return act(2,s.rev,'expire')
}
test('Own loss is private, timeout and 3 seals commit exactly once; rematch',async()=>{
 let v=await expire()
 assert.equal(v.turn,1)
 for(let j=0;j<4;j++){
  const rev=v.rev
  for(let i=0;i<3;i++){
   await login(i)
   const h=(await state(r)).hand
   await act(i,rev,'place',{index:j===0&&i===1?h.indexOf('skull'):h.findIndex(c=>c!=='skull')})
  }
  await act(1,rev+3,'bid',{n:1})
  await act(2,rev+4,'pass')
  await act(0,rev+5,'pass')
  v=await act(1,rev+6,'flip',{target:1})
  if(!j){
   assert.equal(v.choices,4)
   v=await act(1,v.rev,'destroy',{index:v.hand.indexOf('skull')})
   assert.equal(v.loss,'skull')
   await login(2);assert.equal((await state(r)).loss,null)
  }
  if(j<3)v=await expire()
 }
 assert.equal(v.winner,1)
 await assert.rejects(act(1,v.rev,'expire'),/stale/)
 await admin()
 assert.equal(await one("select wins from gold.totals where title='moon' and uid='b'"),1)
 await assert.rejects(bind(0,'join',0,[],false,'moon'),/no rows/)
 await seat(0,'again',v.rev)
 await login(0)
 assert.equal((await state(r)).phase,'lobby')
})
test('Liars Bar: masked bullet, hidden bluff, challenge, authenticated timeout and winner',async()=>{
 await admin()
 const bar=(i,op)=>one("select gamiez_bind('bar',$1,$1,$2,$2,now()+interval '45 min',$3,'[\"a\",\"b\"]',false,0,1,'liarsbar','[3,45,3,5]')",[uuid(i),'ab'[i],op])
 const room=await bar(0,'join')
 await bar(1,'join');await bar(1,'ready');await bar(0,'start')
 await login(0)
 let v=await state(room)
 assert.equal(v.hand.length,5)
 for(let round=0;round<6 && v.phase!=='over';round++){
  const i=v.turn
  await login(1-i)
  await assert.rejects(move(room,v.rev,{kind:'play',i:[0]}),/illegal/)
  await login(i)
  await assert.rejects(move(room,v.rev,{kind:'play',i:[0,0]}),/illegal/)
  const card=(await state(room)).hand[0]
  v=await move(room,v.rev,{kind:'play',i:[0]})
  await login(1-i)
  v=await state(room)
  assert.deepEqual(v.last,{p:i,n:1})
  assert.ok(v.players.every(p=>!('bullet' in p)&&!('hand' in p)))
  v=await move(room,v.rev,{kind:'liar'})
  assert.deepEqual(v.reveal.cards,[card])
  assert.equal(v.reveal.liar,card!=='J'&&card!==v.table)
  await admin()
  await one("update gold.rooms set s=jsonb_set(s,'{deadline}','1') where id=$1 returning id",[room])
  await login(1-i)
  v=await move(room,v.rev,{kind:'expire'})
 }
 assert.equal(v.phase,'over')
 await admin()
 assert.equal(await one("select count(*)::int from gold.totals where title='liarsbar' and wins=1"),1)
 assert.equal(await one("select count(*)::int from gold.totals where title='moon'"),3)
})
test('Liars Bar: 5 and 8 players start, play and challenge; 9 rejected',async()=>{
 for(const n of [5,8]){
  await admin()
  const ids=[...'abcdefgh'].slice(0,n)
  const bind=(i,op)=>one("select gamiez_bind($1,$2,$2,$3,$3,now()+interval '45 min',$4,$5,false,0,1,'liarsbar','[3,45,6,5]')",
   ['bar'+n,uuid(i),ids[i],op,JSON.stringify(ids)])
  let room
  for(let i=0;i<n;i++){room=await bind(i,'join');if(i)await bind(i,'ready')}
  await bind(0,'start')
  for(let i=0;i<n;i++){
   await login(i)
   const v=await state(room)
   assert.equal(v.players.length,n)
   assert.equal(v.hand.length,5)
   assert.ok(v.players.every(p=>!('bullet' in p)&&!('hand' in p)))
  }
  await login(0)
  let v=await state(room)
  await login(v.turn);v=await move(room,v.rev,{kind:'play',i:[0,1]})
  await login(v.turn);v=await move(room,v.rev,{kind:'liar'})
  assert.equal(v.phase,'reveal')
  assert.equal(v.reveal.cards.length,2)
 }
 await admin()
 const ids9=[...'abcdefghi']
 const bind9=(i,op)=>one("select gamiez_bind('bar9',$1,$1,$2,$2,now()+interval '45 min',$3,$4,false,0,1,'liarsbar','[3,45,6,5]')",
  [uuid(i),ids9[i],op,JSON.stringify(ids9)])
 for(let i=0;i<9;i++){await bind9(i,'join');if(i)await bind9(i,'ready')}
 await assert.rejects(bind9(0,'start'),/illegal/)
})
test('Atrash: private questions, hidden votes, promoted moderator, co-wins',async()=>{
 await admin()
 const join=(i,op,rev=0)=>one("select gamiez_bind('questions',$1,$1,$2,$2,now()+interval '45 min',$3,'[\"a\",\"b\",\"c\"]',false,$4,1,'atrash','3')",[uuid(i),'abc'[i],op,rev])
 for(let i=0;i<3;i++){await join(i,'join');if(i)await join(i,'ready')}
 const room=await join(0,'start')
 let rev=1
 const go=async(i,kind,data={},v=rev)=>{await login(i);return move(room,v,{kind,...data})}
 for(let j=0;j<3;j++){
  const questions=[]
  for(let i=0;i<3;i++){
   await login(i)
   const v=await state(room)
   questions.push(v.q)
   assert.equal(v.answers.length,0)
   assert.equal(v.deaf,undefined)
   assert.equal(v.mine,null)
   await go(i,'answer',{v:'private'+i})
  }
  assert.equal(new Set(questions).size,2)
  rev+=3
  if(!j){
   await assert.rejects(go(1,'tovote'),/illegal/)
   await admin();await join(1,'moderate',rev++)
  }
  await go(1,'tovote');rev++
  await assert.rejects(go(0,'vote',{to:0}),/illegal/)
  for(let i=0;i<3;i++){
   const v=await go(i,'vote',{to:(i+1)%3})
   assert.equal(v.votes,undefined)
   assert.equal(v.res,null)
  }
  rev+=3
  const result=await go(1,'result');rev++
  assert.equal(result.res.caught,false)
  const next=await go(1,'next');rev++
  assert.equal(next.phase,j===2?'over':'answer')
  if(j===2){
   await admin()
   const scores=next.players.map(p=>p.score)
   assert.equal(await one("select count(*)::int from gold.totals where title='atrash' and wins=1"),scores.filter(x=>x===Math.max(...scores)).length)
  }
 }
})
test('Kelma private cards and dictionary override require all parties',async()=>{
 await admin()
 const join=(i,op)=>one("select gamiez_bind('words',$1,$1,$2,$2,now()+interval '45 min',$3,'[\"a\",\"b\"]',false,0,1,'kelma','[30,true]')",[uuid(i),'ab'[i],op])
 const room=await join(0,'join')
 await join(1,'join');await join(1,'ready');await join(0,'start')
 await login(0)
 const v=await state(room)
 assert.equal(v.hand.length,7)
 assert.ok(v.hand.every(c=>c.f[0]!==c.f[1]))
 assert.equal(v.players[1].hand,undefined)
 await assert.rejects(move(room,v.rev,{kind:'play',at:1,card:1000,letter:'و'}),/illegal/)
 await admin()
 await one(`update gold.rooms set s=jsonb_set(jsonb_set(s,'{players,0,hand}','[{"id":777,"joker":true}]'),'{word}','"قلم"') where id=$1 returning id`,[room])
 await login(0)
 const bad=await move(room,1,{kind:'play',at:1,card:777,letter:'ؤ'})
 assert.equal(bad.reject,'قؤم')
 await login(1)
 await assert.rejects(move(room,2,{kind:'accept'}),/illegal/)
 await login(0)
 await move(room,2,{kind:'accept'})
 const waiting=await move(room,3,{kind:'confirm'})
 assert.equal(waiting.phase,'play')
 await assert.rejects(move(room,4,{kind:'confirm'}),/illegal/)
 await login(1)
 const done=await move(room,3,{kind:'confirm'})
 assert.equal(done.phase,'over')
 assert.equal(done.winner,0)
})
test('Hive: both teams must approve, presenter cannot vote, private answers, path victory',async()=>{
 await admin()
 const join=(i,op)=>one(`select gamiez_bind('hive',$1,$1,$2,$2,now()+interval '45 min',$3,'["a","b","c"]',false,0,1,'khalia','[4,1,true,0,0,"test",[null,0,1]]')`,[uuid(i),'abc'[i],op])
 const room=await join(0,'join')
 for(let i=1;i<3;i++){await join(i,'join');await join(i,'ready')}
 await join(0,'start')
 const go=async(i,rev,kind,fields={})=>{await login(i);return move(room,rev,{kind,...fields})}
 const picked=await go(0,1,'pick',{i:0})
 assert.ok(picked.cur.a)
 await login(1)
 assert.equal((await state(room)).cur.a,undefined)
 await go(0,2,'open')
 await go(1,3,'buzz',{k:picked.cur.k})
 await go(0,4,'right')
 await assert.rejects(go(0,5,'confirm'),/illegal/)
 await go(1,5,'confirm')
 await assert.rejects(go(1,6,'confirm'),/illegal/)
 const denied=await go(2,5,'deny')
 assert.equal(denied.owner[0],null)
 let rev=7,v
 for(const i of [0,4,8,12]){
  await go(0,rev++,'paint',{i})
  await go(1,rev++,'confirm')
  v=await go(2,rev++,'confirm')
 }
 assert.equal(v.phase,'over')
 assert.equal(v.won,0)
 await admin()
 assert.equal(await one("select count(*)::int from gold.totals where title='khalia'"),2)
})
test('Aila: matching and judge decisions require two independent teams',async()=>{
 await admin()
 assert.equal(await one(`select gold.family_match('الموبايل','[["هاتف",30,"موبايل"]]')`),0)
 const join=(i,op)=>one(`select gamiez_bind('family',$1,$1,$2,$2,now()+interval '45 min',$3,'["a","b","c"]',false,0,1,'aila','["host",20,[null,0,1],[1,2]]')`,[uuid(i),'abc'[i],op])
 const room=await join(0,'join')
 for(let i=1;i<3;i++){await join(i,'join');await join(i,'ready')}
 await join(0,'start')
 const go=async(i,rev,kind,fields={})=>{await login(i);return move(room,rev,{kind,...fields})}
 await go(0,1,'open')
 const v=await go(1,2,'buzz')
 assert.ok(v.board.every(x=>!x.label))
 await go(1,3,'ans',{text:'إجابة'})
 await go(0,4,'judge',{i:0})
 const first=await go(1,5,'confirm')
 assert.equal(first.bank,0)
 const accepted=await go(2,5,'confirm')
 assert.equal(accepted.phase,'choose')
 assert.ok(accepted.bank>0)
 await go(1,7,'choose',{play:true})
 let rev=8
 for(let i=0;i<4;i++){
  await go(0,rev++,'judge',{i:-1})
  await go(1,rev++,'confirm')
  const v=await go(2,rev++,'confirm')
  if(i===3)assert.equal(v.phase,'roundEnd')
 }
})
async function makeTable(title,n,opts){
 await admin()
 const seat=(i,op)=>one(`select gamiez_bind($1,$2,$2,$3,$3,now()+interval '45 min',$4,$5,false,0,1,$1,$6)`,[title,uuid(i),'abcdef'[i],op,JSON.stringify([...('abcdef'.slice(0,n))]),JSON.stringify(opts)])
 for(let i=0;i<n;i++){await seat(i,'join');if(i)await seat(i,'ready')}
 const room=await seat(0,'start')
 return {room,go:async(i,rev,kind,fields={})=>{await login(i);return move(room,rev,{kind,...fields})}}
}
test('Dial target private until guess; rotates team leaders; wins after 10 points',async()=>{
 const {room,go}=await makeTable('dmaghna-wahda',4,[0,1,0,1])
 let rev=1
 for(const i of [0,1,2,3,0]){
  await login(i)
  const v=await state(room)
  assert.equal(v.leader,i)
  assert.ok(v.target>=10&&v.target<=170)
  await go(i,rev++,'clue',{text:'منتصف'})
  const guesser=(i+2)%4
  await login(guesser)
  assert.equal((await state(room)).target,null)
  await assert.rejects(go(i,rev,'guess',{value:90}),/illegal/)
  const view=await go(guesser,rev++,'guess',{value:v.target})
  assert.equal(view.points,4)
  const next=await go(i,rev++,'next')
  if(rev===16)assert.equal(next.phase,'over')
 }
 await admin()
 assert.equal(await one("select count(*)::int from gold.totals where title='dmaghna-wahda' and wins=1"),2)
})
test('Letters: deny forged press, expiry, three rounds, score',async()=>{
 const {room,go}=await makeTable('huroof',2,[3,5,['بلد','اسم','حيوان']])
 let rev=1
 const cats=new Set()
 for(let round=0;round<3;round++){
  await assert.rejects(go(1-round%2,rev,'press',{l:'ب'}),/illegal/)
  await assert.rejects(go(round%2,rev,'press',{l:'X'}),/illegal/)
  const a=await go(round%2,rev++,'press',{l:'ب'})
  cats.add(a.cat)
  assert.equal(a.turn,1-round%2)
  await admin()
  await one("update gold.rooms set s=jsonb_set(s,'{deadline}','1') where id=$1 returning id",[room])
  const v=await go(1,rev++,'expire')
  if(round===2)assert.deepEqual(v.pts,[2,1])
  else await go(0,rev++,'next')
 }
 assert.equal(cats.size,3)
})
test('Domino: deal, illegal tile, timeout through round end, partnership scoring',async()=>{
 const {room,go}=await makeTable('domino',4,[100,'until',true,45])
 await login(0)
 const start=await state(room)
 assert.equal(start.stock,8)
 assert.equal(start.board.length,1)
 assert.equal(start.players[1].hand,undefined)
 await assert.rejects(go(start.turn,1,'play',{c:'99'}),/illegal/)
 let v=start
 // Up to three passes before each of 27 remaining tiles, plus draws and a final blocked cycle.
 const maxSteps=(28-start.board.length+1)*start.players.length+start.stock
 for(let i=0;i<maxSteps&&v.phase==='play';i++){
  await admin()
  await one("update gold.rooms set s=jsonb_set(s,'{deadline}','1') where id=$1 returning id",[room])
  v=await go(1,v.rev,'expire')
 }
 assert.ok(v.res)
 assert.equal(v.score.length,2)
 assert.equal(v.res.hands.length,4)
})

test('Muamara: private offices, votes, authority, deadline and complete game',async()=>{
 const {room,go}=await makeTable('muamara',5,['secret',false,'auto',false,false,false,false,false,'auto'])
 let v
 for(let i=0;i<5;i++){
  v=await go(i,i+1,'seen')
  assert.ok(v.role)
  assert.ok(v.players.every(p=>!p.role))
  assert.equal(v.deck,undefined)
 }
 await assert.rejects(go(1,v.rev,'nominate',{i:2}),/illegal/)
 v=await go(0,v.rev,'nominate',{i:1})
 for(let i=0;i<5;i++){
  v=await go(i,v.rev,'vote',{v:true})
  assert.equal(v.players[0].vote,null)
 }
 v=await go(0,v.rev,'next')
 assert.equal(v.cards.length,3)
 await login(1)
 assert.equal((await state(room)).cards,null)
 v=await go(0,v.rev,'discard',{i:0})
 assert.equal(v.cards,null)
 await login(1)
 assert.equal((await state(room)).cards.length,2)
 v=await go(1,v.rev,'play',{i:0})
 for(let i=0;i<100&&v.phase!=='over';i++){
  await admin()
  await one("update gold.rooms set s=jsonb_set(s,'{deadline}','1') where id=$1 returning id",[room])
  v=await go(1,v.rev,'expire')
 }
 assert.equal(v.phase,'over')
 assert.equal(v.info.winner,'criminals')
 assert.equal(v.players.filter(p=>p.role==='criminal').length,1)
})

// Exercise the same presets exposed by the shipping Flip 7 customizer.
import vm from 'node:vm'
const flipSource=readFileSync(new URL('../eqlib7.html',import.meta.url),'utf8').split('<script>')[1].split('(async function boot()')[0]
const flip=vm.runInNewContext(flipSource+'\n({presets,clampSet,initialDeck,score})',{
 window:{GamiezRoomBridge:{create:a=>a}},document:{addEventListener(){}},setInterval(){}
})
const flipCfg=(preset='classic',patch={})=>flip.clampSet({...flip.presets[preset],preset,...patch})
const newFlip=async (cfg,n=2)=>{
 await admin()
 const people=Array.from({length:n},(_,i)=>({uid:String(i),name:'seat'+i,bot:false}))
 return one('select gold.flip_start($1,$2,1)',[JSON.stringify(people),JSON.stringify(cfg)])
}
const flipFn=(s,fn,more='')=>one('select gold.flip_'+fn+'($1'+more+')',[JSON.stringify(s)])
const tickFlip=async(s,cmd={kind:'expire'},i=0)=>{
 if(cmd.kind==='expire')s.deadline=1
 return one('select gold.flip_step($1,$2,$3,$4)',[JSON.stringify(s),String(i),s.rev,JSON.stringify(cmd)])
}
const fNum=v=>({t:'n',v}),fAct=v=>({t:'a',v}),fMod=v=>({t:'m',v})
test('Flip 7: SQL deck equals browser presets, automatic and forced scaling, strict bounds',async()=>{
 const bag=cards=>Array.from(cards,c=>c.t+':'+c.v).sort()
 for(const [mode,patch,n] of [['classic',{},2],['classic',{},7],['turbo',{},18],['chaos',{},3],['pure',{},6],
   ['classic',{maxNum:10,includeZero:false,deckCopies:1},8],['classic',{deckCopies:2,doubleRare:true},2]]){
  const o=flipCfg(mode,patch),s=await newFlip(o,n)
  assert.deepEqual(bag(s.deck),bag(flip.initialDeck(n,o)))
  assert.equal(s.q.length,n)
 }
 for(const patch of [{target:49},{mod2:4},{turnSec:2},{doubleRare:1},{flipCount:null},{fake:true}]){
  await assert.rejects(newFlip({...flipCfg(),...patch}),/illegal/)
 }
})
test('Flip 7: authenticated two-seat game, timer, return, promotion and exactly-once totals',async()=>{
 const {room,go}=await makeTable('eqlib7',2,flipCfg('pure',{turnSec:15,target:50}))
 await login(0)
 let v=await state(room)
 assert.equal(v.deck,79)
 for(const key of ['discard','q','rareInjected','moderator']) assert.equal(v[key],undefined)
 await assert.rejects(one('select gold.flip_view(null,null)'),/permission denied/)
 await assert.rejects(go(1,v.rev,'expire'),/illegal/)
 await assert.rejects(go(0,v.rev,'hit',{winner:0}),/illegal/)
 await admin()
 const bindFlip=(i,op)=>one("select gamiez_bind('eqlib7',$1,$1,$2,$2,now()+interval '45 min',$3,'[]',false,$4,1,'eqlib7',null)",[uuid(i),'ab'[i],op,v.rev])
 const before=await engine(room)
 await bindFlip(0,'leave')
 await bindFlip(1,'moderate')
 await login(1)
 v=await state(room)
 assert.equal(v.manager,true)
 await admin()
 assert.deepEqual((await engine(room)).deck,before.deck)
 await bindFlip(0,'join')
 await login(0)
 assert.equal((await state(room)).me,0)
 const expire=async()=>{
  await admin()
  await one("update gold.rooms set s=jsonb_set(s,'{deadline}','1') where id=$1 returning id",[room])
  return go(1,v.rev,'expire')
 }
 for(let k=0;k<3;k++)v=await expire()
 assert.equal(v.wait.p,1)
 assert.equal(v.wait.endsAt,v.deadline)
 await assert.rejects(go(0,v.rev,'stay'),/illegal/)
 const rev=v.rev
 v=await expire()
 assert.equal(v.players[1].status,'stay')
 await assert.rejects(go(1,rev,'hit'),/illegal/)
 for(let j=0;j<500&&v.phase!=='over';j++){
  if(v.phase==='roundEnd')v=await go(1,v.rev,'next')
  else if(!v.wait)v=await expire()
  else v=await go(v.wait.p,v.rev,v.players[v.wait.p].line.length<3?'hit':'stay')
 }
 assert.equal(v.phase,'over')
 assert.ok(Math.max(...v.players.map(p=>p.total))>=50)
 await assert.rejects(go(1,v.rev,'next'),/illegal/)
 await admin()
 assert.deepEqual(await one("select jsonb_build_array(sum(played),sum(wins)) from gold.totals where title='eqlib7'"),[2,1])
 await bindFlip(1,'again')
 await login(0)
 assert.equal((await state(room)).phase,'lobby')
})
test('Flip 7: rare lifecycle, round gates, multiplier and penalty parity',async()=>{
 for(const rareLifecycle of ['oncePerRound','oncePerMatch','alwaysInDeck']){
  const o=flipCfg('classic',{rareLifecycle,rareStartRound:2})
  let s=await newFlip(o)
  assert.equal(s.rareInjected,false)
  s=await flipFn(s,'round')
  assert.equal(s.rareInjected,true)
  s.players[0].line=s.deck.filter(c=>['steal','swap'].includes(c.v))
  s.deck=s.deck.filter(c=>!['steal','swap'].includes(c.v))
  s=await flipFn(s,'round')
  assert.equal(s.deck.length,rareLifecycle==='oncePerRound'?96:94)
  assert.equal(s.discard.length,rareLifecycle==='alwaysInDeck'?2:0)
 }
 let s=await newFlip(flipCfg('classic',{rareStartRound:'halfTarget'}))
 s.players[0].total=99
 s=await flipFn(s,'round')
 assert.equal(s.rareInjected,false)
 s.players[0].total=100
 s=await flipFn(s,'round')
 assert.equal(s.deck.length,96)
 for(const multMode of ['exponential','additive','cap2']){
  s.cfg.multMode=multMode;s.cfg.bustPenalty=-15
  s.players[0].line=[fNum(5),fMod('x2'),fMod('x2'),fMod(10),fAct('steal')]
  Object.assign(s.players[1],{status:'bust',total:7})
  const end=await flipFn(s,'end')
  assert.equal(end.players[0].got,flip.score(s.players[0],s.cfg))
  assert.equal(end.players[1].total,0)
 }
})

test('Flip 7: swap is atomic, validates both slots and consumes exactly one spare chance',async()=>{
 let s=await newFlip(flipCfg())
 s.q=[{k:'act',p:0,card:fAct('swap')}]
 s.players[0].line=[fNum(1),fNum(8),fMod(10)]
 s.players[1].line=[fNum(8),fNum(1)]
 s.players[1].sc=2
 s=await tickFlip(s)
 assert.equal(s.wait.k,'swap')
 const choice={kind:'swap',i:1,slot:0,own:0}
 for(const patch of [{i:0},{slot:-1},{own:2},{own:-1},{slot:42},{kind:'keep'}]){
  await assert.rejects(tickFlip(s,{...choice,...patch}),/illegal/)
 }
 const after=await tickFlip(s,choice)
 assert.equal(after.players[0].status,'bust')
 assert.equal(after.players[1].sc,1)
 assert.deepEqual(after.players[1].line,[fNum(1)])
 assert.deepEqual(after.discard,[fNum(1),fAct('sc')])
 s.players[1].sc=0
 assert.equal((await tickFlip(s,choice)).phase,'roundEnd')
})
test('Flip 7: steal, stacking, keep, and host intervention disqualifies the game',async()=>{
 let s=await newFlip(flipCfg())
 s.q=[{k:'act',p:1,card:fAct('steal')}]
 s.players[0].line=[fNum(8),fMod('x2')]
 s.players[0].sc=1
 s.players[1].sc=1
 s=await tickFlip(s)
 await assert.rejects(tickFlip(s,{kind:'steal',i:0,slot:0},1),/illegal/)
 await assert.rejects(tickFlip(s,{kind:'force'},1),/illegal/)
 const auto=await tickFlip(s,{kind:'force'})
 assert.equal(auto.unranked,true)
 assert.deepEqual(auto.players[1].line,[fMod('x2')])
 const kept=await tickFlip(s,{kind:'keep'},1)
 assert.deepEqual(kept.players[1].line,[fAct('steal')])
 const take={kind:'steal',i:0,slot:-1}
 assert.equal((await tickFlip(s,take,1)).q[0].card.v,'sc')
 s.cfg.scStacking='allowStack'
 const stacked=await tickFlip(s,take,1)
 assert.deepEqual(stacked.players.map(p=>p.sc),[0,2])
})
test('Flip 7: Flip Three interruption preserves pending cards, resumes then freezes',async()=>{
 let s=await newFlip(flipCfg('turbo'))
 s.q=[{k:'act',p:0,card:fAct('flip3')}]
 s.deck=[fNum(7),fNum(1),fAct('steal'),fAct('freeze')]
 s.players[1].line=[fMod(10)]
 s=await tickFlip(s)
 assert.deepEqual(s.wait.targets,[0,1])
 s=await tickFlip(s,{kind:'target',i:0})
 for(let i=0;i<3;i++)s=await tickFlip(s)
 assert.equal(s.wait.k,'steal')
 assert.deepEqual(s.q[0].held,[fAct('freeze')])
 assert.equal(s.q[0].left,1)
 s=await tickFlip(s)
 assert.deepEqual(s.players[0].line,[fMod(10)])
 s=await tickFlip(s)
 s=await tickFlip(s)
 assert.equal(s.wait.card.v,'freeze')
 s=await tickFlip(s,{kind:'target',i:1})
 assert.equal(s.players[1].status,'froze')
 assert.deepEqual(s.discard,[fAct('flip3'),fAct('freeze')])
})
test('Flip 7: reshuffle, exhaustion, Flip N, unplayed held actions and tied leaders',async()=>{
 for(const flipCount of [5,6,7,8]){
  let s=await newFlip(flipCfg('classic',{flipCount,flipBonus:30}))
  s.q=[{k:'flip',p:0,left:2,held:[fAct('freeze')]},{k:'act',p:1,card:fAct('flip3')}]
  s.deck=[fNum(flipCount)]
  s.discard=[fNum(11)]
  s.players[0].line=Array.from({length:flipCount-1},(_,i)=>fNum(i+1))
  s=await tickFlip(s)
  assert.equal(s.phase,'roundEnd')
  assert.equal(s.players[0].got,flipCount*(flipCount+1)/2+30)
  assert.deepEqual(s.deck,[fNum(11)])
  assert.equal(s.shuffles,1)
  assert.deepEqual(s.discard,[fAct('freeze'),fAct('flip3')])
 }
 const s=await newFlip(flipCfg())
 s.deck=[]
 for(const p of s.players)p.total=200
 assert.equal((await tickFlip(s)).phase,'roundEnd')
 s.cfg.tieBreak='sharedWin'
 assert.equal((await tickFlip(s)).winner,'seat0 و seat1')
})
test('Flip 7: timed action-only paths, timeout swap, no-target rules and early cancellation',async()=>{
 let s=await newFlip(flipCfg('turbo'))
 s.q=[{k:'act',p:0,card:fAct('swap')},{k:'act',p:1,card:fAct('steal')}]
 s=await tickFlip(s)
 assert.equal(s.wait,null)
 s=await tickFlip(s)
 assert.deepEqual(s.players[1].line,[fAct('steal')])
 s.players[0].line=[fNum(2),fNum(5)]
 s.players[1].line.push(fNum(12))
 s.q=[{k:'act',p:0,card:fAct('swap')}]
 s=await tickFlip(s)
 s=await tickFlip(s)
 assert.deepEqual(s.players[0].line,[fNum(5),fNum(12)])
 s.q=[{k:'act',p:1,card:fAct('freeze')}]
 s=await tickFlip(s)
 s=await tickFlip(s)
 assert.equal(s.players.filter(p=>p.status==='froze').length,1)
 await assert.rejects(tickFlip(s,{kind:'abort'},1),/illegal/)
 const cancelled=await tickFlip(s,{kind:'abort'})
 assert.equal(cancelled.unranked,true)
 assert.equal(cancelled.phase,'over')
})

test('Flip 7: eight-player chaos conserves every card through deal, queued effects and reshuffles',async()=>{
 let s=await newFlip(flipCfg('chaos',{target:1000,turnSec:15,timeoutAction:'hit',rareLifecycle:'alwaysInDeck'}),8)
 const bag=a=>a.map(c=>c.t+':'+c.v).sort()
 const original=bag(s.deck)
 for(let j=0;j<900 && s.phase!=='over';j++){
  if(s.phase==='roundEnd')s=await tickFlip(s,{kind:'next'})
  else s=await tickFlip(s)
  const cards=[...s.deck,...s.discard]
  for(const p of s.players)cards.push(...p.line,...Array(p.sc).fill(fAct('sc')))
  for(const task of [...s.q,s.wait].filter(Boolean)){
   if(task.card)cards.push(task.card)
   if(task.held)cards.push(...task.held)
  }
  assert.deepEqual(bag(cards),original)
  if(s.shuffles>0)break
 }
 assert.ok(s.shuffles>0)
})

// Compare the SQL engine against the original local rules and pack definitions.
const phase20=vm.runInNewContext(['engine','expansion'].map(f=>readFileSync(new URL('../js/phase20-'+f+'.js',import.meta.url),'utf8')).join('\n')+
 '\n({PH,pack,clampSet,buildGroup,tryHit,difficulty,solveSlots})')
const pCfg=(opts={})=>phase20.clampSet({mode:'chaos',...opts})
async function pStart(opts={},n=3){
 await admin()
 const ps=Array.from({length:n},(_,i)=>({uid:String(i),name:'seat'+i,bot:false}))
 return one('select gold.p20_start($1,$2,1)',[JSON.stringify(ps),JSON.stringify(pCfg(opts))])
}
const pView=(s,i)=>one('select gold.p20_view($1,$2)',[JSON.stringify(s),String(i)])
const pMove=(s,i,kind,args={},rev=s.rev)=>one('select gold.p20_step($1,$2,$3,$4)',[
 JSON.stringify(s),String(i),rev,JSON.stringify({kind,...args})])
const pExpire=s=>pMove({...s,deadline:1},0,'expire')
const px=k=>'X:'+k+':1'
function hands(s,...cards){
 s.step='act'
 cards.forEach((h,i)=>s.players[i].hand=h)
 return s
}
test('Phase 20: presets, shuffled difficulty, 8 seats, private deal and unique cards',async()=>{
 for(const [pack,n,len] of [['master',2,10],['classic',3,10],['all20',4,20],['custom',6,1],['shuffle10',7,10],['quick5',8,5]]){
  const s=await pStart({pack,teams:true},n)
  assert.equal(s.teams,[4,6].includes(n))
  assert.equal(new Set(s.cfg.phases).size,len)
  if(['quick5','shuffle10'].includes(pack))assert.deepEqual(s.cfg.phases,Array.from(phase20.difficulty).filter(x=>s.cfg.phases.includes(x)))
  const deck=[...s.players.flatMap(p=>p.hand),...s.stock,...s.discard]
  assert.deepEqual(deck.sort(),Array.from(phase20.pack(s.cfg)).sort())
  const v=await pView(s,0)
  assert.equal(v.hand.length,10)
  assert.equal(v.players[1].hand,undefined)
  assert.equal(typeof v.stock,'number')
  assert.equal(v.retired,undefined)
 }
})
test('Phase 20: every SQL group matches the original, including wild runs and rainbow sets',async()=>{
 await admin()
 for(let i=1;i<=20;i++){
  const spec=await one('select gold.p20_spec($1)',[i])
  assert.deepEqual(spec,JSON.parse(JSON.stringify(phase20.PH[i])))
  for(const [t,n] of spec){
   const cs=Array.from({length:n-1},(_,j)=>{
    if(t==='set'||t==='rainbowSet')return 'rbgy'[j]+'4a'
    return 'r'+(t==='evenColor'?2*j+2:t==='hi'?7+j:j+1)+'a'
   }).concat('W1')
   const out=await one('select gold.p20_group($1,$2,null,null,0)',[JSON.stringify([t,n]),JSON.stringify(cs)])
   assert.deepEqual(out,JSON.parse(JSON.stringify(phase20.buildGroup([t,n],cs).g)))
  }
 }
})
test('Phase 20: public RPC, duplicate guards, host migration, seat rejoin, match result and rematch',async()=>{
 const {room,go}=await makeTable('phase20',2,pCfg({pack:'custom',float:true}))
 await login(0)
 let v=await state(room)
 assert.equal(v.hand.length,10)
 await assert.rejects(go(1,1,'draw',{src:'stock'}),/illegal/)
 v=await go(0,1,'draw',{src:'stock'})
 await assert.rejects(go(0,1,'draw',{src:'stock'}),/stale/)
 await admin()
 const bindP=(i,op)=>one("select gamiez_bind('phase20',$1,$1,$2,$2,now()+interval '45 min',$3,'[]',false,$4,1,'phase20',null)",[uuid(i),'ab'[i],op,v.rev])
 const old=await engine(room)
 await bindP(0,'leave')
 await bindP(1,'moderate')
 await login(1)
 v=await state(room)
 assert.equal(v.manager,true)
 await admin()
 await bindP(0,'join')
 assert.deepEqual((await engine(room)).stock,old.stock)
 await login(0)
 assert.deepEqual((await state(room)).hand,old.players[0].hand)
 await admin()
 const hand=['r1a','b1a','g2a','y2a','r3a','r3b']
 await one("update gold.rooms set s=jsonb_set(s,'{players,0,hand}',$2) where id=$1 returning id",[room,JSON.stringify(hand)])
 const groups=[0,1,2].map(slot=>({slot,cards:hand.slice(slot*2,slot*2+2)}))
 await assert.rejects(go(0,v.rev,'lay',{groups:groups.slice(1)}),/illegal/)
 v=await go(0,v.rev,'lay',{groups})
 assert.equal(v.phase,'over')
 assert.deepEqual(v.res.winners,['P0'])
 await assert.rejects(go(0,v.rev,'lay',{groups}),/illegal/)
 await admin()
 assert.deepEqual(await one("select jsonb_build_array(sum(played),sum(wins)) from gold.totals where title='phase20'"),[2,1])
 await bindP(1,'again')
 await login(1)
 assert.equal((await state(room)).phase,'lobby')
})

test('Phase 20: teammates finish three slots together, hostile actions are opponents only',async()=>{
 let s=hands(await pStart({teams:true,pack:'custom'},4),['r4a','r4b',px('swap'),'S1'],['b8a'],['r1a','r1b','g3a','g3b','b4a'],['b9b'])
 await assert.rejects(pMove(s,0,'use',{c:px('swap'),give:'r4a',t:2}),/illegal/)
 await assert.rejects(pMove(s,0,'discard',{c:'S1',t:2}),/illegal/)
 s=await pMove(s,0,'lay',{groups:[{slot:1,cards:['r4a','r4b']}]})
 assert.equal(s.units[0].done,false)
 s=await pMove(s,0,'discard',{c:'S1',t:1})
 assert.equal(s.turn,2)
 s=await pMove(s,2,'draw',{src:'stock'})
 s=await pMove(s,2,'lay',{groups:[{slot:0,cards:['r1a','r1b']},{slot:2,cards:['g3a','g3b']}]})
 assert.equal(s.units[0].done,true)
 s=await pMove(s,2,'hit',{cards:['b4a'],gid:'G1'})
 assert.equal(s.tab[0].cards.length,3)
})
test('Phase 20: distinct colors, disguise, Gold Wild, hit bounds and unlock',async()=>{
 const gold=px('goldWild')
 let s=hands(await pStart({pack:'custom',customPhases:[16]}),['r1a','r2a','r3a','r4a','r5a','r6a','r7a','r8a','b1b'])
 await assert.rejects(pMove(s,0,'lay',{groups:[0,1].map(slot=>({slot,cards:s.players[0].hand.slice(4*slot,4*slot+4)}))}),/illegal/)
 s=hands(await pStart({pack:'custom',customPhases:[17]}),['r2a','g3a','r5a','W1',gold,'r6b','r4a','r1b','g8a',px('disguise'),px('unlock')])
 s=await pMove(s,0,'lay',{groups:[{slot:0,cards:['r2a','g3a','W1','r5a',gold],st:2}],mask:{card:'g3a',cost:px('disguise'),color:'r'}})
 assert.ok(s.tab[0].cards[1].masked)
 assert.equal(s.tab[0].cards.at(-1).owner,0)
 await assert.rejects(pMove(s,0,'assign',{group:'G1',color:'b'}),/illegal/)
 s=await pMove(s,0,'assign',{group:'G1',other:'W1'})
 assert.equal(s.tab[0].cards[2].c,gold)
 await assert.rejects(pMove(s,0,'assign',{group:'G1',other:'W1'}),/illegal/)
 await assert.rejects(pMove(s,0,'hit',{gid:'G1',cards:['g8a']}),/illegal/)
 s=await pMove(s,0,'hit',{gid:'G1',cards:['r1b']})
 assert.equal(s.tab[0].cards[0].v,1)
 s.used=false
 await assert.rejects(pMove(s,0,'use',{c:px('unlock'),group:'G1',wild:gold,give:'r4a'}),/illegal/)
 s=await pMove(s,0,'use',{c:px('unlock'),group:'G1',wild:'W1',give:'r6b'})
 assert.ok(s.players[0].hand.includes('W1'))
 assert.deepEqual(s.retired,[px('disguise'),px('unlock')])
})
test('Phase 20: spy and genie are privately scoped and expire, magnet preserves order',async()=>{
 let s=hands(await pStart(),[px('spy'),'r1a'],['g1b','r7b'])
 s=await pMove(s,0,'use',{c:px('spy'),t:1})
 assert.deepEqual((await pView(s,0)).preview,['g1b','r7b'])
 assert.deepEqual((await pView(s,2)).preview,[])
 assert.deepEqual((await pView({...s,deadline:1},0)).preview,[])
 s=await pExpire(s)
 assert.equal(s.pending,null)
 s.players[1].hand=[px('genie'),'r9a',px('extra')]
 const top=s.stock.slice(0,5)
 s=await pMove(s,1,'use',{c:px('genie')})
 assert.deepEqual((await pView(s,1)).preview,top)
 const host=await pView(s,0)
 assert.deepEqual(host.preview,[])
 assert.equal(host.pending.preview,undefined)
 await assert.rejects(pMove(s,0,'respond',{c:top[0]}),/illegal/)
 s=await pMove(s,1,'respond',{c:top[0]})
 assert.ok(s.players[1].hand.includes(top[0]))
 assert.deepEqual(s.stock.slice(0,4).sort(),top.slice(1).sort())
 await assert.rejects(pMove(s,1,'use',{c:px('extra')}),/illegal/)
 s=await pMove(s,1,'discard',{c:'r9a'})
 s.players[2].hand=[px('magnet'),'r2a']
 s.discard=['r2b','S1','b2a','b3a','b4a','b5a']
 await assert.rejects(pMove(s,2,'use',{c:px('magnet'),pick:'r2b'}),/illegal/)
 s=await pMove(s,2,'use',{c:px('magnet'),pick:'b3a'})
 assert.deepEqual(s.discard,['r2b','S1','b2a','b4a','b5a',px('magnet')])
})
test('Phase 20: Mirror, Shield, reflected swaps, Sniper, Bomb and protection',async()=>{
 const fixture=await pStart()
 let s=hands(structuredClone(fixture),[px('steal'),px('mirror'),px('shield')],[px('mirror'),'r4b'])
 s=await pMove(s,0,'use',{c:px('steal'),t:1})
 await assert.rejects(pMove(s,2,'respond',{pass:true}),/illegal/)
 s=await pMove(s,1,'respond',{c:px('mirror')})
 assert.equal(s.pending.reflected,true)
 await assert.rejects(pMove(s,0,'respond',{c:px('mirror')}),/illegal/)
 s=await pMove(s,0,'respond',{c:px('shield')})
 assert.equal(s.players[0].protected,true)
 s=hands(structuredClone(fixture),[px('swap'),'r2a'],[px('mirror'),'r3a','g7a'])
 s=await pMove(s,0,'use',{c:px('swap'),t:1,give:'r2a'})
 assert.equal((await pView(s,2)).pending.give,undefined)
 s=await pMove(s,1,'respond',{c:px('mirror'),give:'g7a'})
 assert.deepEqual(s.players[0].hand,['g7a'])
 assert.deepEqual(s.players[1].hand,['r3a','r2a'])
 assert.equal((await pView(s,2)).receipt,null)
 s=hands(structuredClone(fixture),[px('sniper'),'r3a'],[px('bomb'),'g4a'],['r9b','W1'])
 s=await pMove(s,0,'use',{c:px('sniper'),t:2,number:9})
 assert.ok(s.players[0].hand.includes('r9b'))
 s.step='act'
 await assert.rejects(pMove(s,1,'use',{c:px('bomb'),t:2}),/illegal/)
 s=await pMove(s,1,'use',{c:px('bomb'),t:0})
 assert.equal(s.players[0].hand.length,4)
})
test('Phase 20: simultaneous Chaos locks, stale protection, reverse and automatic pass',async()=>{
 let s=hands(await pStart(),[px('chaos'),'r1a'],['b2b'],['g3a'])
 s.dir=-1
 s=await pMove(s,0,'use',{c:px('chaos')})
 const rev=s.rev
 s=await pMove(s,2,'respond',{c:'g3a'})
 const view=await pView(s,0)
 assert.deepEqual(view.pending.locked,[2])
 assert.equal(view.pending.choices,undefined)
 await assert.rejects(pMove(s,2,'respond',{c:'g3a'},rev),/illegal/)
 s=await pMove(s,1,'respond',{c:'b2b'},rev)
 s=await pExpire(s)
 assert.deepEqual(s.players.map(p=>p.hand),[['b2b'],['g3a'],['r1a']])
 assert.equal(s.turn,2)
})
test('Phase 20: dig, recycle before discarding, extra turns, reverse, idle and refill',async()=>{
 let s=await pStart({dig:true,order:'any'})
 s=await pMove(s,1,'pick',{ph:20})
 assert.equal(s.units[1].cur,20)
 s.discard=['S1','r4a','r4b']
 s.players[0].hand=[px('recycle'),'r3a',px('genie')]
 await assert.rejects(pMove(s,0,'draw',{src:'dig',k:0}),/illegal/)
 s=await pMove(s,0,'draw',{src:'dig',k:1})
 s.stock=['b4a','b4b']
 s=await pMove(s,0,'use',{c:px('recycle'),cards:['r3a',px('genie')]})
 assert.deepEqual(s.players[0].hand,['r4a','r4b','b4a','b4b'])
 assert.ok(s.retired.includes(px('genie')))
 s=await pExpire(s)
 assert.equal(s.mixes,1)
 s=await pExpire(s)
 assert.equal(s.turn,2)
 s=hands(s,['r2a'],['b4a'],[px('extra'),'X:extra:2',px('reverse'),'r1a'])
 s=await pMove(s,2,'use',{c:px('extra')})
 assert.equal(s.turn,2)
 s.step='act'
 await assert.rejects(pMove(s,2,'use',{c:'X:extra:2'}),/illegal/)
 s=await pMove(s,2,'use',{c:px('reverse')})
 assert.equal(s.turn,1)
})

test('Phase 20: play a real shuffled game using only seat views and authorized RPCs',async()=>{
 await admin()
 const opts=pCfg({pack:'custom',customPhases:[8],mode:'classic',float:true})
 const bindSeat=(i,op)=>one("select gamiez_bind('p20-shuffle',$1,$1,$2,$2,now()+interval '45 min',$3,'[\"a\",\"b\"]',false,0,1,'phase20',$4)",
  [uuid(i),'ab'[i],op,JSON.stringify(opts)])
 const room=await bindSeat(0,'join')
 await bindSeat(1,'join')
 await bindSeat(1,'ready')
 await bindSeat(0,'start')
 const before=await one("select sum(played)::int from gold.totals where title='phase20'")
 let turn=0
 for(let j=0;j<200;j++){
  await login(turn)
  let v=await state(room)
  const play=async(kind,more={})=>v=await move(room,v.rev,{kind,...more})
  await play('draw',{src:'stock'})
  const fit=c=>c[0]==='r'||c[0]==='W'
  const reds=v.hand.filter(c=>c[0]==='r'), pool=reds.concat(v.hand.filter(c=>c[0]==='W'))
  if(!v.units[turn].done && reds.length && pool.length>=7)
   await play('lay',{groups:[{slot:0,cards:pool.slice(0,7)}]})
  const hits=v.hand.filter(fit)
  if(v.units[turn].done && hits.length)
   await play('hit',{gid:v.tab.find(g=>g.uk===v.players[turn].uk).id,cards:hits})
  if(v.phase==='play'){
   const c=v.hand.find(c=>!fit(c))??v.hand[0]
   await play('discard',{c,t:1-turn,plain:v.players[1-turn].protected})
  }
  if(v.phase==='over'){
   assert.deepEqual(v.res.winners,[v.players[turn].uk])
   await assert.rejects(move(room,v.rev,{kind:'discard',c:'S1'}),/illegal/)
   await admin()
   assert.equal(await one("select sum(played)::int from gold.totals where title='phase20'"),before+2)
   return
  }
  turn=v.turn
 }
 assert.fail('did not finish the shuffled match')
})
test('Phase 20: scoring, tie, rare retirement and next round keep the same pack',async()=>{
 let s=hands(await pStart({pack:'quick5',teams:true},4),['r1a'],['r2b','W1',px('bomb'),px('spy'),px('chaos')],['r3a'],['S1'])
 const phases=s.cfg.phases.slice()
 s.units[0].done=true
 s=await pMove(s,0,'discard',{c:'r1a'})
 assert.equal(s.phase,'roundEnd')
 assert.deepEqual(s.res.breakdown,[[0,0,0],[30,30,25],[0,0,0],[15,0,0]])
 assert.equal(s.units[1].score,100)
 assert.deepEqual(s.retired,[px('chaos')])
 s=await pMove(s,1,'next')
 assert.deepEqual(s.cfg.phases,phases)
 assert.deepEqual(s.units[0].rem,phases.slice(1))
 assert.ok(![...s.stock,...s.players.flatMap(p=>p.hand)].includes(px('chaos')))
 s=hands(await pStart({pack:'custom'}),['g2a'],['r4a'],['r5a'])
 for(const u of s.units)u.done=true
 s.units[0].score=10
 s=await pMove(s,0,'discard',{c:'g2a'})
 assert.deepEqual(s.res.winners,['P1','P2'])
})

test('Phase 20: invalid lobby, unowned cards, replay and late moves are rejected',async()=>{
 const s=await pStart()
 for(const bad of [{turn:31},{mode:'classic'},{customPhases:[11,11]},{cards:{...s.cfg.cards,chaos:2}}]){
  await assert.rejects(one('select gold.p20_start($1,$2,1)',[JSON.stringify(s.players),JSON.stringify({...pCfg(),...bad})]),/illegal/)
 }
 const a=await pMove(s,0,'draw',{src:'stock'})
 await assert.rejects(pMove(a,0,'discard',{c:a.players[1].hand[0]}),/illegal/)
 await assert.rejects(pMove(a,0,'draw',{src:'stock'}),/illegal/)
 await assert.rejects(pMove(a,1,'discard',{c:a.players[1].hand[0]}),/illegal/)
 await assert.rejects(pMove({...a,deadline:1},0,'discard',{c:a.players[0].hand[0]}),/illegal/)
 await assert.rejects(pMove(a,0,'result',{winner:'P0'}),/illegal/)
 await assert.rejects(pMove(a,0,'expire'),/illegal/)
 await assert.rejects(pView(a,20),/illegal/)
})

// The original Phase 10 rules remain an independent reference for SQL.
const tenFile=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
const ten=vm.runInNewContext([tenFile('js/phase10-expansion.js'),tenFile('js/phase10-ui.js'),
 tenFile('phase10.html').split("<script>\n    'use strict';").at(-1).split('(async function boot()')[0],
 '({clampSet,pack,PH,ptsOf})'].join('\n'),{
 window:{GamiezRoomBridge:{create:a=>a}},document:{addEventListener(){}},setInterval(){}})
async function tenStart(opts={},n=3){
 await admin()
 const ps=Array.from({length:n},(_,i)=>({uid:String(i),name:'seat'+i,bot:false}))
 return one('select gold.p10_start($1,$2,1)',[JSON.stringify(ps),JSON.stringify({...ten.clampSet(opts),...opts})])
}
test('Phase 10: original ranges, phases, penalties, presets and deck scaling',async()=>{
 for(const [range,n,mode] of [['all',2,'classic'],['odd',6,'action'],['even',7,'chaos'],['all',8,'custom']]){
  const s=await tenStart({range,teams:true,mode,turn:47},n)
  assert.equal(s.teams,n===6)
  assert.equal(s.cfg.turn,47)
  assert.equal(s.cfg.pack,undefined)
  const ids=Object.keys(ten.PH).map(Number).filter(i=>range==='all'||(i%2===1)===(range==='odd'))
  assert.deepEqual(s.cfg.phases,ids)
  for(const u of s.units)assert.deepEqual(u.rem,ids)
  const deck=[...s.players.flatMap(p=>p.hand),...s.stock,...s.discard]
  assert.deepEqual(deck.sort(),Array.from(ten.pack(s.cfg)).sort())
  assert.equal(new Set(deck).size,deck.length)
  const view=await pView(s,0)
  assert.equal(view.players[1].hand,undefined)
  assert.deepEqual(view.hand,s.players[0].hand)
  assert.equal(typeof view.stock,'number')
  assert.deepEqual(await one('select jsonb_agg(gold.p20_pts(x) order by pos) from jsonb_array_elements_text($1) with ordinality f(x,pos)',[JSON.stringify(deck)]),deck.map(ten.ptsOf))
 }
 for(let i=1;i<=10;i++)assert.deepEqual(await one('select gold.p20_spec($1)',[i]),JSON.parse(JSON.stringify(ten.PH[i])))
 for(const bad of [{pack:'master'},{customPhases:[20]},{range:'master'},{turn:181},{turn:null},{cards:{}}])
  await assert.rejects(tenStart(bad),/illegal/)
})
test('Phase 10: classic skip needs a target, no protection, teammates remain eligible',async()=>{
 const s=hands(await tenStart({teams:true},4),['S1','g1a'])
 for(const t of [null,0,4,'1'])await assert.rejects(pMove(s,0,'discard',{c:'S1',t}),/illegal/)
 await assert.rejects(pMove(s,0,'use',{c:'S1',t:2}),/illegal/)
 const v=await pMove(s,0,'discard',{c:'S1',t:2})
 assert.equal(v.players[2].skipped,true)
 assert.equal(v.players[2].protected,false)
 assert.equal(v.discard.at(-1),'S1')
 const a=hands(await tenStart({teams:true,mode:'action'},4),[px('bomb'),'r4a'],['r3a'],['b2a'])
 const result=await pMove(a,0,'use',{c:px('bomb'),t:2})
 assert.equal(result.players[2].hand.length,3)
 assert.equal(result.players[2].protected,true)
})
test('Phase 10: Genie cannot extend a deadline, preview restricted to owner',async()=>{
 const s=await tenStart({mode:'chaos'})
 s.players[0].hand=[px('genie'),'b1a']
 s.deadline=Date.now()+4000
 const a=await pMove(s,0,'use',{c:px('genie')})
 assert.equal(a.deadline,s.deadline)
 assert.equal((await pView(a,0)).preview.length,5)
 assert.deepEqual((await pView(a,1)).preview,[])
 assert.equal((await pExpire(a)).step,'act')
})
test('Phase 10: wild falls back to the open end, Golden Wild cannot move to a new run end',async()=>{
 let s=hands(await tenStart({mode:'chaos',range:'even',order:'any'}),['r1a','r2a','r3a','r4a','r5a','r6a',px('goldWild'),'W1','b3a'])
 s=await pMove(s,0,'pick',{ph:4})
 s=await pMove(s,0,'lay',{groups:[{slot:0,cards:s.players[0].hand.slice(0,7)}]})
 const group=s.tab[0].id
 s=await pMove(s,0,'hit',{gid:group,cards:['W1'],end:'lo'})
 assert.equal(s.tab[0].cards.at(-1).v,8)
 await assert.rejects(pMove(s,0,'assign',{group,value:9}),/illegal/)
 s=await pMove(s,0,'assign',{group,other:'W1'})
 assert.equal(s.tab[0].cards.at(-1).changed,true)
})
test('Phase 10: all ten rounds via authenticated moves, one verified result and rematch',async()=>{
 const {room,go}=await makeTable('phase10',2,ten.clampSet({}))
 await login(0)
 let v=await state(room)
 for(let ph=1;ph<=10;ph++){
  assert.equal(v.units[0].cur,ph)
  if(v.turn===1){
   v=await go(1,v.rev,'draw',{src:'stock'})
   v=await go(1,v.rev,'discard',{c:v.hand.find(c=>c[0]!=='S')})
  }
  // Arrange an achievable ten-card hand without adding cards or changing
  // scores, phase progress, or turn ownership. All moves use the public RPC.
  await admin()
  const s=await engine(room)
  const pool=[...s.players.flatMap(p=>p.hand),...s.stock,...s.discard]
  const groups=ten.PH[ph].map(([kind,n],slot)=>({slot,cards:kind==='set'?
   pool.filter(c=>c.slice(1,-1)===String(12-slot)).slice(0,n):
   Array.from({length:n},(_,j)=>'r'+(j+1)+'a')}))
  const hand=groups.flatMap(g=>g.cards)
  const extra=pool.filter(c=>!hand.includes(c)&&(groups.length===2?c.slice(1,-1)==='12':/^r\d+a$/.test(c)))
   .sort((a,b)=>parseInt(a.slice(1))-parseInt(b.slice(1))).slice(0,10-hand.length)
  hand.push(...extra)
  const rest=pool.filter(c=>!hand.includes(c))
  assert.equal(hand.length,10)
  assert.equal(rest.length,98)
  s.players[0].hand=hand
  s.players[1].hand=rest.splice(0,10)
  s.discard=rest.splice(rest.findIndex(c=>c[0]==='b'),1)
  s.stock=rest.sort()
  await one('update gold.rooms set s=$2 where id=$1 returning id',[room,JSON.stringify(s)])
  v=await go(0,v.rev,'draw',{src:'stock'})
  await assert.rejects(go(0,v.rev-1,'draw',{src:'stock'}),/stale/)
  await assert.rejects(go(0,v.rev,'discard',{c:s.players[1].hand[0]}),/illegal/)
  await assert.rejects(go(0,v.rev,'result',{winner:'P0'}),/illegal/)
  v=await go(0,v.rev,'lay',{groups})
  v=await go(0,v.rev,'hit',{gid:v.tab[0].id,cards:extra})
  assert.equal(v.hand.length,1)
  v=await go(0,v.rev,'discard',{c:v.hand[0],t:1})
  assert.equal(v.phase,ph===10?'over':'roundEnd')
  assert.equal(v.res.pts[0],0)
  if(ph<10)v=await go(0,v.rev,'next')
 }
 assert.deepEqual(v.res.winners,['P0'])
 await assert.rejects(go(0,v.rev,'next'),/illegal/)
 await admin()
 assert.deepEqual(await one("select jsonb_build_array(sum(played),sum(wins)) from gold.totals where title='phase10'"),[2,1])
 await one("select gamiez_bind('phase10',$1,$1,'a','a',now()+interval '45 min','again','[]',false,$2,1,'phase10',null)",[uuid(0),v.rev])
 await login(1)
 assert.equal((await state(room)).phase,'lobby')
})

const villageOpts={timers:{night:45,discussion:120,voting:30},roleConfig:{isCustom:false,
 counts:{boss:1,mafia:1,silencer:1,doctor:1,seer:1,sniper:1,villager:3}}}
test('Village: secret roles, moderated rejoin, seer reset, weighted voting, verified finish',async()=>{
 const {room,go}=await makeTable('village',4,villageOpts)
 await admin()
 const s=await engine(room)
 const seat=r=>s.players.findIndex(x=>x.role===r)
 const boss=seat('boss'),seer=seat('seer'),doc=seat('doctor'),sniper=seat('sniper')
 let v=s
 for(let i=0;i<4;i++){
  await login(i)
  const view=await state(room)
  assert.deepEqual(view.players.filter(x=>x.role).map(x=>x.role),[s.players[i].role])
  assert.ok(!view.actions&&!view.moderator)
 }
 await assert.rejects(go(boss,v.rev,'nightAction',{target:boss}),/illegal/)
 v=await go(boss,v.rev,'chat',{text:'private'})
 await login(doc)
 assert.deepEqual((await state(room)).secret,[])
 for(const i of [boss,doc,sniper,seer])v=await go(i,v.rev,'nightAction',{target:[boss,doc].includes(i)?seer:-1})
 await admin()
 const bindV=(i,op)=>one("select gamiez_bind('village',$1,$1,$2,$2,now()+interval '45 min',$3,'[]',false,$4,1,'village',null)",[uuid(i),'abcd'[i],op,v.rev])
 await bindV(0,'leave');await bindV(1,'moderate');await bindV(0,'join')
 await login(0);v=await state(room)
 assert.equal(v.players[0].role,s.players[0].role)
 assert.equal(v.submitted,true)
 await admin()
 await one("update gold.rooms set s=jsonb_set(s,'{deadline}','1') where id=$1 returning id",[room])
 v=await go(1,v.rev,'expire')
 assert.equal(v.phase,'DISCUSSION')
 assert.ok(v.players.every(x=>x.isAlive))
 for(const i of [0,1,2])v=await go(i,v.rev,'skipDiscuss')
 assert.equal(v.phase,'VOTING')
 v=await go(boss,v.rev,'dayVote',{target:seer})
 v=await go(seer,v.rev,'revealSeer')
 assert.deepEqual(v.votes,{})
 for(const i of [boss,doc,sniper,seer])v=await go(i,v.rev,'dayVote',{target:i===seer?boss:i===sniper?-1:sniper})
 v=await go(sniper,v.rev,'dayVote',{target:doc})
 assert.ok(v.extended)
 await assert.rejects(go(0,v.rev,'hostExtendVote'),/illegal/)
 for(const i of [0,1,2,3])v=await go(i,v.rev,'finishVote')
 assert.equal(v.won,'village')
 await assert.rejects(go(1,v.rev,'result'),/illegal/)
 await admin()
 assert.deepEqual(await one("select jsonb_build_array(sum(played),sum(wins)) from gold.totals where title='village'"),[4,3])
})
test('Village: boss veto, silencing, sniper, gestures and last mafia succession',async()=>{
 const ps=Array.from({length:9},(_,i)=>({uid:String(i),name:'user'+i,bot:false}))
 let s=await one('select gold.village_start($1,$2,1)',[JSON.stringify(ps),JSON.stringify(villageOpts)])
 const seat=r=>s.players.findIndex(x=>x.role===r)
 const boss=seat('boss'),mafia=seat('mafia'),sil=seat('silencer'),sniper=seat('sniper'),target=seat('villager')
 const play=async(i,kind,params={})=>s=await one('select gold.village_step($1,$2,$3,$4)',[JSON.stringify(s),String(i),s.rev,JSON.stringify({kind,...params})])
 for(const [i,t] of [[boss,-1],[mafia,target],[sil,target],[sniper,boss]])await play(i,'nightAction',{target:t})
 s.deadline=1;await play(0,'expire')
 assert.equal(s.players[boss].isAlive,false)
 assert.equal(s.players[sniper].ammo,0)
 assert.equal(s.players[target].isMuted,true)
 await assert.rejects(play(target,'chat',{text:'blocked'}),/illegal/)
 await play(target,'gesture',{text:'أنا بريء والله! 👋'})
 await assert.rejects(play(target,'gesture',{text:'أنا بريء والله! 👋'}),/illegal/)
 s.players[mafia].isAlive=false
 assert.equal(await one("select gold.village_view($1,$2)->'killer'",[JSON.stringify(s),String(sil)]),true)
})

const seatsM=[['red','spymaster'],['blue','spymaster'],['red','operative'],['blue','operative']]
test('Marsad: secret key, Arabic clues, challenge, private suggestions, match and verified team result',async()=>{
 const {room,go}=await makeTable('marsad',4,seatsM)
 await login(2)
 let v=await state(room)
 assert.equal(v.keycard,undefined)
 assert.equal(new Set(v.board.map(x=>x.word)).size,25)
 assert.ok(v.board.every(x=>x.color===null))
 const team=v.current_turn,guide=team==='red'?0:1,op=guide+2
 await login(guide)
 const key=(await state(room)).keycard
 for(const [c,n] of Object.entries({red:8,blue:8,neutral:5,beacon:3,eclipse:1}))assert.equal(key.filter(x=>x===c).length,n)
 const word='زمرد'
 await assert.rejects(go(op,v.rev,'clue',{word,number:1}),/illegal/)
 for(const bad of ['123','a','نور شمس','وال'+v.board[0].word])await assert.rejects(go(guide,v.rev,'clue',{word:bad,number:0}),/illegal/)
 v=await go(guide,v.rev,'clue',{word,number:-1})
 const targets=key.flatMap((c,i)=>c===team?[i]:[])
 v=await go(op,v.rev,'vote',{index:targets[0]})
 assert.equal(v.votes[0].seat,op)
 await login(1-guide)
 assert.deepEqual((await state(room)).votes,[])
 v=await go(1-guide,v.rev,'challenge')
 await assert.rejects(go(op,v.rev,'guess',{index:targets[0]}),/illegal/)
 v=await go(guide,v.rev,'uphold')
 await assert.rejects(go(1-guide,v.rev,'challenge'),/illegal/)
 for(const index of targets.slice(0,6)){
  v=await go(op,v.rev,'guess',{index})
  assert.equal(v.keycard,undefined)
  assert.equal(v.board[index].color,team)
  await assert.rejects(go(op,v.rev-1,'guess',{index}),/stale/)
 }
 assert.equal(v.phase,'over')
 assert.equal(v.won,team)
 await admin()
 assert.deepEqual(await one("select jsonb_build_array(sum(played),sum(wins)) from gold.totals where title='marsad'"),[4,2])
})
test('Marsad: invalid seats, beacon, eclipse, opponent points, countdown and turn change',async()=>{
 await admin()
 const ps=JSON.stringify(seatsM.map((_,i)=>({uid:String(i),name:'p'+i,bot:false})))
 const start=o=>one('select gold.marsad_start($1,$2,1)',[ps,JSON.stringify(o)])
 await assert.rejects(start([...seatsM.slice(0,3),seatsM[1]]),/illegal/)
 let s=await start(seatsM)
 const team=s.current_turn,i=team==='red'?0:1
 const play=async(j,kind,params={})=>s=await one('select gold.marsad_step($1,$2,$3,$4)',[JSON.stringify(s),String(j),s.rev,JSON.stringify({kind,...params})])
 await play(i,'clue',{word:'زمرد',number:1})
 await assert.rejects(play(i+2,'pass'),/illegal/)
 await play(i+2,'guess',{index:s.keycard.indexOf('beacon')})
 assert.equal(s.current_clue.left,1)
 assert.equal(s[team+'_remaining'],6)
 await play(i+2,'guess',{index:s.keycard.indexOf('eclipse')})
 assert.equal(s[team+'_remaining'],7)
 assert.notEqual(s.current_turn,team)
 await play(1-i,'clue',{word:'زمرد',number:0})
 await play(3-i,'guess',{index:s.keycard.indexOf(team)})
 assert.equal(s[team+'_remaining'],6)
 assert.equal(s.current_turn,team)
 s.deadline=1
 await play(1-i,'expire')
 assert.notEqual(s.current_turn,team)
})

for(const [title,options] of [['eqlib7',flipCfg('pure')],['phase10',ten.clampSet({})],['phase20',pCfg()]]){
 test(title+': host-only removal, access revocation, safe continuation and no ranking',async()=>{
  await admin()
  const bindK=(i,op,rev=0,target)=>one("select gamiez_bind($1,$2,$2,$3,$3,now()+interval '45 min',$4,'[\"a\",\"b\",\"c\"]',false,$5,1,$6,$7)",
   ['kick-'+title,uuid(i),'abc'[i],op,rev,title,JSON.stringify(target?{target}:options)])
  const room=await bindK(0,'join')
  for(const i of [1,2]){await bindK(i,'join');await bindK(i,'ready')}
  await bindK(0,'start')
  const before=await engine(room)
  const total=()=>one('select coalesce(sum(played),0)::int from gold.totals where title=$1',[title])
  const count=await total()
  await assert.rejects(bindK(1,'kick',1,'c'),/illegal/)
  await assert.rejects(bindK(0,'kick',1,'a'),/illegal/)
  await assert.rejects(bindK(0,'kick',1,'absent'),/illegal/)
  await login(1)
  await assert.rejects(move(room,1,{kind:'kick',target:'c'}),/illegal/)
  await admin()
  await bindK(0,'kick',1,'b')
  await assert.rejects(bindK(0,'kick',1,'c'),/stale/)
  await assert.rejects(bindK(0,'kick',2,'b'),/illegal/)
  await assert.rejects(bindK(1,'join'),/removed/)
  await login(1)
  assert.deepEqual(await state(room),{rev:2,phase:'removed'})
  await assert.rejects(move(room,2,{kind:'expire'}),/removed/)
  await login(0)
  let v=await state(room)
  assert.equal(v.players[1].removed,true)
  assert.equal(v.unranked,true)
  assert.equal(v.phase,'play')
  if(title!=='eqlib7'){
   assert.deepEqual(v.hand,before.players[0].hand)
   v=await move(room,v.rev,{kind:'draw',src:'stock'})
   v=await move(room,v.rev,{kind:'discard',c:v.hand.find(c=>c[0]!=='S')})
   assert.equal(v.turn,2)
  }
  await admin()
  await bindK(0,'kick',v.rev,'c')
  const end=await engine(room)
  assert.equal(end.phase,'over')
  assert.equal(end.aborted,true)
  assert.equal(await total(),count)
 })
}
test('Flip 7: removing the waiting player releases the timer and excludes their seat next deal',async()=>{
 let s=await newFlip(flipCfg('pure'),3)
 for(let n=0;n<6&&!s.wait;n++)s=await tickFlip(s)
 const i=s.wait.p
 assert.equal(i,1)
 s=await one("select gold.remove_seat($1,'eqlib7','0','1')",[JSON.stringify(s)])
 assert.equal(s.wait,null)
 assert.ok(s.deadline>0)
 s=await tickFlip(s)
 assert.equal(s.wait.p,2)
 s=await flipFn(s,'round')
 assert.equal(s.players[1].status,'out')
 assert.notEqual(s.dealer,1)
 assert.deepEqual(s.q.filter(x=>x.k==='deal').map(x=>x.p),[0,2])
})
test('Phases: skip current seat, protect pending reactions, preserve teams and exclude future deals',async()=>{
 const kick=s=>one("select gold.remove_seat($1,'phase20','0','1')",[JSON.stringify(s)])
 let s=await pStart({teams:true},4)
 s.turn=1
 await assert.rejects(kick({...s,pending:{stage:'defend'}}),/illegal/)
 s=await kick(s)
 assert.equal(s.turn,2)
 assert.equal(s.teams,true)
 assert.equal(s.players[3].uk,s.players[1].uk)
 s=await one('select gold.p20_round($1)',[JSON.stringify(s)])
 assert.deepEqual(s.players[1].hand,[])
 assert.equal(s.players[3].hand.length,10)
})
test('Flip 7: a pending Freeze loses a removed target while retaining the action',async()=>{
 let s=await newFlip(flipCfg(),3)
 s.q=[]
 s.wait={k:'target',p:2,card:fAct('freeze'),targets:[0,1,2]}
 s=await one("select gold.remove_seat($1,'eqlib7','0','1')",[JSON.stringify(s)])
 s=await tickFlip(s)
 assert.deepEqual(s.wait.targets,[0,2])
 assert.deepEqual(s.wait.card,fAct('freeze'))
})

import {turnSeat} from '../js/verified-match.mjs'
const skipOffline=(title,s)=>one('select gold.skip_turn($1,$2,$3)',[title,JSON.stringify(s),s.players[0].uid])
for(const [title,setup] of [['phase10',tenStart],['phase20',pStart]]){
 test(title+' preserves a disconnected seat, resumes after draw and clears the paused step next round',async()=>{
  let s=await setup({},2)
  const i=s.turn
  s=await pMove(s,i,'draw',{src:'stock'})
  const cards=s.players[i].hand
  s=await skipOffline(title,s)
  assert.equal(s.turn,1-i)
  assert.deepEqual(s.players[i].hand,cards)
  const round=await one('select gold.p20_round($1)',[JSON.stringify(s)])
  assert.equal(round.step,'draw')
  s=await skipOffline(title,s)
  assert.equal(s.turn,i)
  assert.equal(s.step,'act')
  assert.deepEqual(s.players[i].hand,cards)
  await assert.rejects(pMove(s,i,'draw',{src:'stock'}),/illegal/)
  await pMove(s,i,'discard',{c:cards.find(c=>!c.startsWith('S'))})
 })
}
test('Flip 7 offline pass preserves line and active status, including timer off',async()=>{
 let s=await newFlip(flipCfg('pure'),3)
 while(!s.wait)s=await tickFlip(s)
 const old=s.players
 s=await skipOffline('eqlib7',s)
 assert.equal(s.wait.p,2)
 assert.deepEqual(s.players,old)
 s=await tickFlip(s,{kind:'stay'},2)
 s=await tickFlip(s)
 s=await tickFlip(s,{kind:'stay'},0)
 s=await tickFlip(s)
 assert.equal(s.wait.p,1)
 assert.equal(s.players[1].status,'active')
 s=await skipOffline('eqlib7',s)
 assert.equal(s.phase,'roundEnd')
})
test('offline skip is service only, revision bound, vetoable by owner, repeat safe and rejoinable',async()=>{
 await admin()
 const seat=(i,op='join')=>one("select gamiez_bind('presence',$1,$1,$2,$2,now()+interval '45 min',$3,'[\"a\",\"b\"]',false,0,1,'kelma','[30,true]')",[uuid(i),'ab'[i],op])
 const room=await seat(0)
 await seat(1);await seat(1,'ready');await seat(0,'start')
 const s=await engine(room), i=s.turn, h=1-i
 const check=(confirm=false)=>one("select gamiez_offline('presence','kelma',$1,$1,$2,$3,1,$4)",[uuid(h),'ab'[h],'ab'[i],confirm])
 const age=(ms=15500)=>one("update gold.rooms set probe=jsonb_set(probe,'{at}',to_jsonb(gold.ms()-$2::bigint)) where id=$1 returning 1",[room,ms])
 const veto=()=>one('select gamiez_here($1,1)',[room])
 assert.equal(await check(true),'changed')
 assert.equal(await check(),'checking')
 assert.equal(await check(true),'changed')
 await login(h)
 await assert.rejects(check(),/permission/)
 assert.equal(await veto(),false)
 await login(i)
 assert.equal(await veto(),true)
 await admin()
 assert.equal(await check(true),'changed')
 assert.equal(await check(),'checking')
 await age(6000)
 assert.equal(await check(true),'changed')
 await login(i)
 await state(room) // reconnect before confirmation; the Realtime ping was lost
 await admin()
 assert.equal(await one('select probe from gold.rooms where id=$1',[room]),null)
 assert.equal(await check(true),'changed')
 assert.equal(await check(),'checking')
 await age(36000)
 assert.equal(await check(true),'changed')
 assert.equal(await check(),'checking')
 await login(h)
 await state(room) // another player cannot veto
 await admin()
 await age()
 assert.equal(await check(true),'skipped')
 assert.equal(await check(true),'changed')
 await seat(i)
 await login(i)
 const v=await state(room)
 assert.equal(v.turn,h)
 assert.equal(v.me,i)
 assert.deepEqual(v.hand,s.players[i].hand)
 await admin()
 const probe=()=>one("select gamiez_offline('presence','kelma',$1,$1,$2,$3,2,false)",[uuid(i),'ab'[i],'ab'[h]])
 assert.equal(await probe(),'checking')
 await login(h)
 await assert.rejects(move(room,2,{kind:'illegal'}),/illegal/)
 await admin()
 assert.ok(await one('select probe from gold.rooms where id=$1',[room]))
 await login(h)
 assert.equal((await move(room,2,{kind:'draw'})).turn,i)
 await admin()
 assert.equal(await one('select probe from gold.rooms where id=$1',[room]),null)
})
test('all 16 titles agree on turn ownership, never skip a group, reaction or review',async()=>{
 await admin()
 for(const [title,ph,props={},i=1] of [
  ['gold','play',{active:1,duel:{reply:1}}],['moon','build'],['liarsbar','play'],
  ['atrash','vote',{},null],['kelma','play'],['khalia','ask',{cur:{buzz:1}}],
  ['aila','face'],['dmaghna-wahda','clue',{leader:1}],['domino','play'],['huroof','play'],
  ['muamara','chanCards',{chan:1}],['eqlib7','play',{wait:{p:1}}],['phase10','play'],['phase20','play'],
  ['marsad','playing',{stage:'giving_clue',current_turn:'red',players:[{}, {role:'spymaster',team:'red'}]}],
  ['village','NIGHT',{},null],['phase10','play',{pending:{stage:'chaos'}},null],['aila','play',{review:{}},null]
 ]){
  const s={phase:ph,turn:1,pending:null,...props}
  assert.equal(turnSeat(title,s)??null,i,title)
  assert.equal(await one('select gold.offline_actor($1,$2)',[title,JSON.stringify(s)]),i,title)
 }
})
for(const [title,n,opts] of [
 ['gold',2,null],['moon',3,25],['liarsbar',3,[0,45,3,5]],['domino',4,[100,'until',true,45]],
 ['huroof',2,[3,15,['بلد','اسم','حيوان']]],['dmaghna-wahda',4,[0,1,0,1]],['marsad',4,seatsM],
 ['aila',3,['host',20,[null,0,1],[1,2]]],['khalia',3,[4,1,true,0,0,'test',[null,0,1]]],
 ['muamara',5,['secret',false,'auto',false,false,false,false,false,'auto']],['village',4,villageOpts],['atrash',3,3]
]){
 test(title+' offline handling with authenticated seats',async()=>{
  await admin()
  const seat=(i,op)=>one("select gamiez_bind($1,$2,$2,$3,$3,now()+interval '45 min',$4,$5,false,0,1,$6,$7)",
   ['skip-'+title,uuid(i),'abcdef'[i],op,JSON.stringify([...'abcdef'.slice(0,n)]),title,JSON.stringify(opts)])
  for(let i=0;i<n;i++){await seat(i,'join');if(i)await seat(i,'ready')}
  const room=await seat(0,'start')
  let rev=1
  async function go(i,kind,data={}){await login(i);return move(room,rev++,{kind,...data})}
  if(title==='moon')for(let i=0;i<n;i++)await go(i,'place',{index:0})
  if(title==='muamara')for(let i=0;i<n;i++)await go(i,'seen')
  if(title==='aila'){await go(0,'open');await go(1,'buzz')}
  if(title==='khalia'){
   const v=await go(0,'pick',{i:0})
   await go(0,'open');await go(1,'buzz',{k:v.cur.k})
  }
  await login(0)
  const view=await state(room)
  await admin()
  const s=await engine(room)
  if(['village','atrash'].includes(title)){
   await assert.rejects(skipOffline(title,s),/illegal/)
   assert.ok(s.deadline>0)
   return
  }
  const i=turnSeat(title,view)
  assert.notEqual(s.players[i]?.bot,true)
  assert.equal(await seat(i,'join'),room)
  await login(i)
  assert.equal((await state(room)).me,i)
  await admin()
  assert.ok(Number.isInteger(i))
  const next=await skipOffline(title,s)
  assert.equal(next.rev,s.rev+1)
  assert.equal(next.players[i].uid,s.players[i].uid)
  assert.deepEqual(next.players[i].hand,s.players[i].hand)
  assert.notEqual(await one('select gold.offline_actor($1,$2)',[title,JSON.stringify(next)]),i)
 })
}

test('Trivia: 18 × 60, private picks, 3 teams, rejoin, simultaneous moves, expiry, scoring, rematch',async()=>{
 await admin()
 assert.equal(await one("select count(*)::int from (select category from gold.trivia_bank group by category having count(*)=60) c"),18)
 const roster=['ta','tb','tc','td']
 const opts=[2,15,3,'football',[0,1,2,2]]
 const join=(i,op='join',rev=0,options=opts)=>one(
  "select gamiez_bind('trivia-test',$1,$1,$2,$2,now()+interval '45 min',$3,$4,false,$5,1,'trivia',$6)",
  [uuid(i+950),roster[i],op,JSON.stringify(roster),rev,JSON.stringify(options)])
 const room=await join(0)
 for(const i of [1,2,3]){await join(i);await join(i,'ready')}
 await join(0,'start')
 let s=await engine(room)
 assert.equal(s.deck.length,2)
 const answer=(i,idx,rev=1)=>login(i+950).then(()=>move(room,rev,{kind:'answer',index:idx}))
 await login(950)
 await assert.rejects(one('select correct from gold.trivia_bank'),/permission denied/)
 const v=await state(room)
 for(const field of ['correct','explanation','deck','answers'])assert.ok(!(field in v))
 await assert.rejects(move(room,1,{kind:'answer',index:0,score:999}),/illegal/)
 await assert.rejects(move(room,1,{kind:'expire'}),/illegal/)
 await assert.rejects(answer(0,4),/illegal/)
 assert.equal((await answer(0,s.correct)).mine,s.correct)
 await assert.rejects(answer(0,s.correct),/illegal/)
 await login(951)
 assert.equal((await state(room)).players[0].score,0)
 await admin();await join(0,'leave');await join(0);await login(950)
 assert.equal((await state(room)).mine,s.correct)
 for(const i of [1,2,3])await answer(i,(s.correct+1)%4)
 const result=await state(room)
 assert.equal(result.phase,'reveal')
 assert.equal(result.correct,s.correct)
 await admin()
 async function expire(rev){
  await admin()
  await one("update gold.rooms set s=s||'{\"deadline\":1}' where id=$1 returning id",[room])
  await login(951)
  return move(room,rev,{kind:'expire'})
 }
 assert.equal((await expire(2)).index,1)
 await assert.rejects(answer(0,0,1),/stale/)
 const over=await expire(3)
 assert.equal(over.phase,'over')
 assert.deepEqual(over.winners,[0])
 await assert.rejects(move(room,4,{kind:'expire'}),/illegal/)
 await admin()
 assert.equal(await one("select count(*)::int from gold.totals where title='trivia' and played=1"),4)
 await join(1,'again',4)
 assert.equal((await engine(room)).phase,'lobby')
})
test('Trivia: 60 questions, 4 teams or individual, invalid lobby rejection',async()=>{
 await admin()
 const players=Array.from({length:12},(_,i)=>({uid:'p'+i,name:'p'+i,bot:false}))
 const create=(count,teams,groupIds)=>one('select gold.trivia_start($1,$2,1)',[JSON.stringify(players),JSON.stringify([count,20,teams,'all',groupIds])])
 const ids=players.map((_,i)=>i%4)
 assert.equal(new Set((await create(60,4,ids)).deck).size,60)
 assert.equal((await create(1,0,ids.map(()=>0))).players[11].team,11)
 await assert.rejects(create(61,4,ids),/illegal/)
 await assert.rejects(create(0,4,ids),/illegal/)
 await assert.rejects(create(10,4,ids.map(()=>0)),/teams/)
})
