import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {buildStageQuestions,createMatchState} from '../midnight-synapse-trivia/src/engine/game_state.js'

const db=JSON.parse(readFileSync('midnight-synapse-trivia/data/questions_db.json'))

test('Hard bank: 360 new hard questions, 20 per category, 1440 total, no duplicates',()=>{
 assert.equal(db.questions.length,1440)
 assert.equal(new Set(db.questions.map(q=>q.id)).size,1440)
 for(const c of db.categories){
  const qs=db.questions.filter(q=>q.category_slug===c.slug)
  assert.equal(qs.length,80,c.slug)
  assert.equal(qs.filter(q=>q.id.includes('_hard_')).length,20,c.slug)
  assert.ok(qs.filter(q=>q.difficulty==='hard').length>=20,c.slug)
 }
 const hard=db.questions.filter(q=>q.id.includes('_hard_'))
 assert.equal(hard.length,360)
 assert.ok(hard.every(q=>q.difficulty==='hard'&&q.options_ar.length===4&&new Set(q.options_ar).size===4))
})

test('Offline selection serves 30% hard questions (3 of 10, 6 of 20, 18 of 60)',()=>{
 for(const c of db.categories){
  for(const [count,hard] of [[10,3],[20,6],[60,18]]){
   const state=createMatchState({questionsPerStage:count})
   const qs=buildStageQuestions(state,db,c.slug)
   assert.equal(qs.length,count,c.slug)
   assert.equal(new Set(qs.map(q=>q.id)).size,count,c.slug)
   assert.equal(qs.filter(q=>q.difficulty==='hard').length,hard,`${c.slug} ${count}`)
  }
 }
})

test('Migration 007 adds difficulty, inserts 360 hard, selects round(amount*0.3) hard',()=>{
 const sql=readFileSync('supabase/migrations/202701010007_trivia_hard.sql','utf8')
 assert.ok(sql.includes("add column if not exists difficulty"))
 assert.ok(sql.includes('hard_n int:=round(amount*0.3)'))
 assert.ok(sql.includes("difficulty='hard'")&&sql.includes("difficulty<>'hard'"))
 assert.equal((sql.match(/_hard_\d\d'/g)||[]).length,360)
})
