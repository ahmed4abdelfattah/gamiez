import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {create,move,project,due} from '../js/moon-engine.mjs'
import {createHash} from 'node:crypto'

function table(first=0,second=3){
 const s=create('a','A',25)
 const act=(id,kind,data={})=>move(s,id,{kind,...data,rev:s.rev},500)
 act('b','join',{name:'B'})
 act('c','join',{name:'C'})
 act('a','start')
 act('a','place',{index:first})
 act('b','place',{index:second})
 act('c','place',{index:2})
 return {s,act}
}
test('unchanged practice engine, room namespace defaults to deny',()=>{
 const read=file=>readFileSync(new URL(file,import.meta.url),'utf8')
 assert.equal(createHash('sha256').update(read('../js/moon-engine.mjs')).digest('hex'),'b0eaaf4fefc1b9cb0f7434bb51c9269e3e2415bd2929e41f9c58fd0c1c25fa68')
 const {rules}=JSON.parse(read('../database.rules.json'))
 assert.equal(rules['.read'],false)
 assert.equal(rules['.write'],false)
 assert.equal(rules.moon_rooms,undefined)
})
test('hidden disc swaps have identical wire views including for the host',()=>{
 const a=table(0,3),b=table(0,1)
 assert.deepEqual(project(a.s,'a'),project(b.s,'a'))
 assert.deepEqual(project(a.s,'c'),project(b.s,'c'))
 assert.throws(()=>project(a.s,'x'))
 assert.throws(()=>a.act('b','bid',{n:1}))
 a.act('a','place',{index:0})
 a.act('b','bid',{n:1})
 assert.throws(()=>a.act('c','bid',{n:1}))
 a.act('c','pass')
 a.act('a','bid',{n:3})
 a.act('b','pass')
 assert.throws(()=>a.act('a','flip',{target:1}))
 a.act('a','flip',{target:0})
 assert.throws(()=>a.act('a','flip',{target:1}))
 a.act('a','flip',{target:0})
 a.act('a','flip',{target:1})
 assert.equal(a.s.phase,'loss')
 assert.equal(project(a.s,'b').choices,4)
 assert.throws(()=>a.act('a','destroy',{index:0}))
 a.act('b','destroy',{index:0})
 assert.ok(project(a.s,'a').loss)
 assert.equal(project(a.s,'b').loss,null)
 assert.equal(project(a.s,'c').loss,null)
 assert.equal(a.s.starter,1)
})
test('own penalty, timeouts and elimination',()=>{
 const {s,act}=table(3)
 act('a','bid',{n:3})
 act('a','flip',{target:0})
 assert.equal(s.turn,0)
 act('a','destroy',{index:s.players[0].hand.indexOf('skull')})
 assert.equal(project(s,'a').loss,'skull')
 const tick=()=>move(s,null,{kind:'tick',rev:s.rev},due(s))
 tick()
 assert.equal(s.phase,'open')
 tick()
 assert.equal(s.phase,'build')
 tick()
 assert.equal(s.phase,'auction')
 tick();tick()
 assert.equal(s.phase,'reveal')
})
test('crescent doubles light, bold bid and third seal win',()=>{
 const {s,act}=table(2,0)
 s.players[0].points=1
 act('a','place',{index:0})
 act('b','bid',{n:1})
 act('c','pass')
 act('a','bid',{n:4})
 act('a','flip',{target:0})
 assert.equal(s.light,1)
 act('a','flip',{target:0})
 assert.equal(s.light,3)
 act('a','flip',{target:1})
 assert.equal(s.players[0].points,3)
 assert.equal(s.winner,0)
 assert.equal(s.phase,'over')
})
test('3 to 6 seat idle and bot games terminate, no early tick',()=>{
 for(let n=3;n<=6;n++)for(let k=0;k<15;k++){
  const s=create('a','A',20)
  const act=kind=>move(s,'a',{kind,rev:s.rev},0)
  for(let j=1;j<n;j++)act('bot')
  act('start')
  for(let j=0;j<600 && s.phase!=='over';j++){
   const tick=time=>move(s,null,{kind:'tick',rev:s.rev},time)
   assert.throws(()=>tick(due(s)-1))
   tick(due(s))
  }
  assert.equal(s.phase,'over')
  assert.ok(s.players[s.winner].points>=3||project(s,'a').players.filter(p=>p.left).length===1)
 }
})

test('last disc loss makes the remaining player the immediate winner',()=>{
 const {s,act}=table(3)
 s.players[2].hand=[];s.players[2].stack=[]
 s.players[0].hand=[]
 act('a','bid',{n:2})
 act('a','flip',{target:0})
 act('a','destroy',{index:0})
 assert.equal(s.phase,'over')
 assert.equal(s.winner,1)
 assert.equal(project(s,'a').players[0].left,0)
})
