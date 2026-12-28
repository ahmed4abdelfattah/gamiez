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
