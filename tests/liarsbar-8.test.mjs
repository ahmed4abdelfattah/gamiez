import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8')

test('liarsbar seats 8 in client, Edge and SQL',()=>{
  assert.match(read('liarsbar.html'),/const MAXP = 8/)
  assert.match(read('supabase/functions/gamiez/index.ts'),/\["liarsbar",8\]/)
  assert.match(read('supabase/migrations/202701010005_trivia.sql'),/when 'liarsbar' then 8/)
})

test('Edge CORS allows every live origin',()=>{
  const edge=read('supabase/functions/gamiez/index.ts')
  for(const origin of ['https://gamiez.vercel.app','https://gamiez-w6q8.vercel.app','https://ahmed4abdelfattah.github.io'])
    assert.ok(edge.includes('"'+origin+'"'),origin)
})

test('engine calls survive WebViews without AbortSignal.timeout',()=>{
  const match=read('js/verified-match.mjs')
  assert.ok(!match.includes('AbortSignal.timeout(')||match.includes("typeof AbortSignal.timeout==='function'"))
  assert.match(match,/const timeoutSignal=/)
})
