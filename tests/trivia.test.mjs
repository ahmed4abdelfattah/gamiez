import {test} from 'node:test'
import assert from 'node:assert/strict'
import {triviaRoom} from '../js/trivia-room.mjs'
import {buildStageQuestions,createMatchState} from '../midnight-synapse-trivia/src/engine/game_state.js'
import {readFileSync} from 'node:fs'

test('Trivia settings and offline seats stay under the current lobby manager',()=>{
 const room=triviaRoom({},[])
 const s=room.createInitialState('h','Host')
 const c={hostSid:'h',sid:'h',isOnline:id=>id!=='h'}
 const send=(id,type,args={})=>room.handleAction(s,{id,type,rev:s.rev,...args},c)
 for(const id of ['g','b'])assert.ok(send(id,'hello'))
 const settings=[60,15,3,'all']
 assert.equal(send('b','settings',{settings}),false)
 assert.equal(send('h','settings',{settings:[61,15,3,'all']}),false)
 assert.ok(send('h','settings',{settings}))
 c.hostSid=c.sid='g'
 room.restoreState(s,c)
 assert.deepEqual(s.settings,settings)
 assert.equal(send('h','removeOffline',{seat:1}),false)
 assert.equal(send('g','removeOffline',{seat:2}),false)
 assert.ok(send('g','removeOffline',{seat:1}))
 assert.deepEqual(s.players.map(p=>p.uid),['g','b'])
})

test('All 18 catalogues can fill a 60-question local round without repeating a question ID',()=>{
 const db=JSON.parse(readFileSync('midnight-synapse-trivia/data/questions_db.json'))
 const state=createMatchState({questionsPerStage:60})
 assert.equal(db.categories.length,18)
 for(const c of db.categories){
  const q=buildStageQuestions(state,db,c.slug)
  assert.equal(new Set(q.map(x=>x.id)).size,60)
  assert.ok(q.every(x=>x.category_slug===c.slug))
 }
})

import {finalStandings,podiumOrder,ringFraction,gainedPoints} from '../js/trivia-show.mjs'

test('Final standings: server totals incl. last question, tie = co-wins, podium 2-1-3',()=>{
 const v={groups:0,winners:[0,1],scores:[900,900,500],players:[
  {name:'A',team:0,score:900,streak:3},{name:'B',team:1,score:900,streak:0},{name:'C',team:2,score:500,streak:1}]}
 const e=finalStandings(v)
 assert.deepEqual(e.map(x=>[x.rank,x.score,x.winner]),[[1,900,true],[1,900,true],[2,500,false]])
 assert.deepEqual(podiumOrder(e).map(x=>x.rank),[2,1])
 const v2={groups:2,winners:[1],scores:[400,650],players:[
  {name:'A',team:0,score:500},{name:'B',team:0,score:300},{name:'C',team:1,score:650}]}
 const t=finalStandings(v2)
 assert.deepEqual(t.map(x=>[x.team,x.score,x.winner]),[[1,650,true],[0,400,false]])
 assert.equal(t[1].members.length,2)
})

test('Timer ring fraction and reveal gain come from server state',()=>{
 assert.equal(ringFraction(5000,20000),.25)
 assert.equal(ringFraction(-1,20000),0)
 assert.equal(ringFraction(99999,20000),1)
 assert.equal(ringFraction(5,0),0)
 const before={me:1,players:[{score:100},{score:200}]}
 const after={me:1,players:[{score:250},{score:340}]}
 assert.equal(gainedPoints(before,after),140)
 assert.equal(gainedPoints(null,after),null)
})

test('Redesign assets: stage, confetti, reduced-motion, mute persisted, SW v41',()=>{
 const css=readFileSync('css/trivia.css','utf8')
 const html=readFileSync('trivia.html','utf8')
 const js=readFileSync('js/trivia.mjs','utf8')
 const sw=readFileSync('sw.js','utf8')
 for(const s of ['.beam','.podium','@keyframes shake','prefers-reduced-motion'])assert.ok(css.includes(s),s)
 for(const s of ['class="stage"','id="confetti"','العابنا','تعفن دماغي'])assert.ok(html.includes(s),s)
 for(const s of ['finalScreen','countdown','confetti','applause','nabd-muted','ringFraction'])assert.ok(js.includes(s),s)
 assert.ok(sw.includes("prefix + '41'")&&sw.includes('js/trivia-show.mjs'))
 assert.ok(!html.includes('نبض المعرفة')&&!js.includes('نبض المعرفة'))
})
