// Requires a local Realtime Database emulator only. Never use a production URL.
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
const base='http://127.0.0.1:19091/'
const url=path=>base+path+'.json?ns=demo-gamiez'
async function write(path,data,token='owner'){
 return fetch(url(path)+(token==='owner'?'':'&auth='+token),{headers:token==='owner'?{Authorization:'Bearer owner'}:{},method:'PUT',body:JSON.stringify(data)})
}
function signed(sub,provider='google.com'){
 const b=obj=>Buffer.from(JSON.stringify(obj)).toString('base64url')
 return b({alg:'none',typ:'JWT'})+'.'+b({sub,user_id:sub,aud:'demo-gamiez',iss:'https://securetoken.google.com/demo-gamiez',
  iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+3600,email_verified:true,firebase:{sign_in_provider:provider}})+'.'
}
const rules=JSON.parse(fs.readFileSync('database.rules.json'))
const res=await write('.settings/rules',rules)
assert.equal(res.status,200,await res.text())
await write('',{verifiedWriter:'trusted'})
const path='verifiedLeaderboard/gold/x',data={name:'test',wins:1,played:1}
test('guests and Google can read verified standings but cannot write results or writer settings',async()=>{
 assert.equal((await fetch(url(path))).status,401)
 for(const provider of ['google.com','anonymous']){
  const token=signed('x',provider)
  assert.equal((await fetch(url(path)+'&auth='+token)).status,200)
  assert.equal((await write(path,data,token)).status,401)
  assert.equal((await write('verifiedWriter','x',token)).status,401)
 }
})
test('writer is restricted to monotonic, valid counts',async()=>{
 const token=signed('trusted','custom')
 assert.equal((await write(path,data,signed('trusted'))).status,401)
 assert.equal((await write(path,data,token)).status,200)
 assert.equal((await write(path,{...data,wins:0},token)).status,401)
 assert.equal((await write(path,{...data,played:2,wins:3},token)).status,401)
 assert.equal((await write(path,{...data,played:2},token)).status,200)
 assert.equal((await write(path,null,token)).status,401)
})

test('writer cannot use ordinary player or admin privileges',async()=>{
 const token=signed('trusted','custom')
 for(const key of ['rooms/123456/meta','users/trusted','leaderboard/overall/trusted','adminLog','verifiedWriter']){
  assert.equal((await fetch(url(key)+'&auth='+token)).status,401)
  assert.equal((await write(key,data,token)).status,401)
 }
 assert.equal((await fetch(url('rooms/123456/meta/createdAt')+'&auth='+token)).status,200)
})

for(const title of Object.keys(rules.rules.verifiedLeaderboard)){
 test(title+': only the verified writer can record results',async()=>{
  const key='verifiedLeaderboard/'+title+'/newPlayer'
  for(const provider of ['google.com','anonymous']){
   const token=signed('newPlayer',provider)
   assert.equal((await write(key,data,token)).status,401)
   assert.equal((await fetch(url(key)+'&auth='+token)).status,200)
  }
  assert.equal((await write(key,data,signed('trusted','custom'))).status,200)
 })
}
