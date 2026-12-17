import {initializeApp} from 'firebase-admin/app'
import {getDatabase} from 'firebase-admin/database'
import {getAuth} from 'firebase-admin/auth'
import {onRequest} from 'firebase-functions/v2/https'
import {randomInt} from 'node:crypto'
import {create,step,view} from './engine.js'

initializeApp()
const ttl=24*60*60*1000
const decode=snap=>snap.exists()?JSON.parse(snap.val()):null
const fail=code=>{throw new Error(code)}

// The entire room is one atomic RTDB value. JSON preserves empty arrays.
// Only Admin SDK touches this server-only path. Each client gets its own view.
async function change(ref,uid,cmd){
  let reason='stale'
  // Keep the value cached until the transaction completes. A one-shot get()
  // can drop it before the SDK's first synchronous transaction callback.
  let listen
  await new Promise((resolve,reject)=>{listen=ref.on('value',resolve,reject)})
  const result=await ref.transaction(raw=>{
    const now=Date.now()
    let room=raw?JSON.parse(raw):null
    if(room && room.updated+ttl<now) room=null
    try {
      if(cmd.kind==='create'){
        if(room) fail('collision')
        room=create(uid,cmd.name,cmd.pro===true)
      } else {
        if(!room) fail('missing')
        if(uid!==null && cmd.kind!=='join' && !room.players.some(p=>p.uid===uid)) fail('missing')
        if(cmd.kind==='join' && room.players.some(p=>p.uid===uid)) return raw
        step(room,uid,cmd,now)
      }
      room.updated=now
      return room.players.some(p=>!p.bot)?JSON.stringify(room):null
    } catch(err){reason=err.message;return undefined}
  },undefined,false).finally(()=>ref.off('value',listen))
  if(!result.committed) fail(reason)
  return decode(result.snapshot)
}

// End a long poll on the very next database event. Simultaneous timeout
// callbacks across devices compete on the revision, so only one can commit.
async function wait(ref,uid,rev){
  const first=decode(await ref.get())
  if(!first || first.updated+ttl<Date.now() || !first.players.some(p=>p.uid===uid)) fail('missing')
  if(first.rev!==rev) return first
  const delay=first.deadline?Math.max(0,first.deadline-Date.now()):24000
  const room=await new Promise((resolve,reject)=>{
    const stop=()=>{clearTimeout(timer);ref.off('value',listener)}
    const listener=snap=>{
      const next=decode(snap)
      if(next?.rev!==rev){stop();resolve(next)}
    }
    const timer=setTimeout(()=>{stop();resolve(first)},Math.min(24000,delay))
    ref.on('value',listener,err=>{stop();reject(err)})
  })
  if(!room) fail('missing')
  if(room.rev===rev && room.deadline && room.deadline<=Date.now()){
    try {return await change(ref,null,{rev,kind:'tick'})}
    catch(err){if(err.message!=='stale') throw err}
    return decode(await ref.get())
  }
  return room
}

export async function request(uid,body){
  let {kind,code,rev}=body
  const cmd={...body,name:String(body.name||'Player').trim().slice(0,18)||'Player'}
  if(kind==='create') code=String(randomInt(100000,1000000))
  if(!/^[1-9][0-9]{5}$/.test(code) || typeof code!=='string') fail('missing')
  const ref=getDatabase().ref('goldhouse/'+code)
  const room=kind==='wait'?await wait(ref,uid,rev):await change(ref,uid,cmd)
  if(kind==='leave') return {}
  if(!room) fail('missing')
  return {code,now:Date.now(),...view(room,uid)}
}

export const goldHouse=onRequest({cors:true,region:'us-central1',timeoutSeconds:60},async(req,res)=>{
  res.set('Cache-Control','private, no-store')
  if(req.method!=='POST') return res.sendStatus(405)
  const token=await getAuth().verifyIdToken((req.get('authorization')||'').replace(/^Bearer /,'')).catch(()=>null)
  if(token?.firebase?.sign_in_provider!=='google.com') return res.status(401).json({error:'signin'})
  try {
    res.json(await request(token.uid,req.body))
  } catch(err){
    const known=['stale','illegal','missing','started','full','collision'].includes(err.message)
    if(!known) console.error(err)
    res.status(known?409:500).json({error:known?err.message:'network'})
  }
})
