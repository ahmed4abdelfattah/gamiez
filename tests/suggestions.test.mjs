import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const S=require('../js/suggestions.js')

test('Suggestions validation: limits, category, cooldown',()=>{
 assert.ok(S.validate({message:'اب'}).error)
 assert.ok(S.validate({message:'اقتراح حلو',category:'nope'}).error)
 const ok=S.validate({name:'  أحمد ',category:'trivia',message:'  زوّدوا أسئلة  ',contact:' x '})
 assert.deepEqual(ok.value,{name:'أحمد',category:'trivia',message:'زوّدوا أسئلة',contact:'x'})
 assert.equal(S.validate({message:'x'.repeat(2000)}).value.message.length,1000)
 assert.equal(S.cooldownLeft(100000,100000),60000)
 assert.equal(S.cooldownLeft(200000,100000),0)
})

test('Suggestions wiring: footer button, form page, rules admin-only read',()=>{
 const index=readFileSync('index.html','utf8')
 const page=readFileSync('suggestions.html','utf8')
 const rules=JSON.parse(readFileSync('database.rules.json','utf8')).rules
 assert.ok(index.includes('href="suggestions.html"')&&index.includes('الإقتراحات'))
 for(const id of ['sug-name','sug-category','sug-message','sug-contact','sug-submit'])
   assert.ok(page.includes(`id="${id}"`),id)
 assert.ok(page.includes('العابنا')&&page.includes('تعفن دماغي'))
 const node=rules.suggestions
 assert.ok(node['.read'].includes('gamiez02@gmail.com'))
 assert.ok(node.$id['.write'].includes('anonymous')&&node.$id['.write'].includes('!data.exists()'))
 assert.ok(node.$id['.validate'].includes("child('uid').val() === auth.uid"))
 assert.equal(node.$id.$other['.validate'],false)
})

test('Trivia start page: hub card -> choice, deep links untouched',()=>{
 const index=readFileSync('index.html','utf8')
 const start=readFileSync('trivia-start.html','utf8')
 const sw=readFileSync('sw.js','utf8')
 assert.ok(index.includes('href="trivia-start.html" class="game-card" data-id="trivia"'))
 assert.ok(start.includes('href="trivia.html"')&&start.includes('العب أونلاين'))
 assert.ok(start.includes('href="midnight-synapse-trivia/index.html"')&&start.includes('العب أوفلاين'))
 assert.ok(start.includes('تعفن دماغي')&&start.includes('class="stage"'))
 assert.ok(sw.includes("'trivia-start.html'")&&sw.includes("'suggestions.html'"))
})
