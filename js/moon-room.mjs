import {create,move,project,due} from './moon-engine.mjs'
import {digest,seal,shuffled} from './moon-proof.mjs'

const controls=['bot','remove','start','again']
const active=['place','bid','pass','flip','destroy']
const book=s=>s.players.map(p=>p.proofs?.map(x=>x.hash)||[])

function abort(s){
 s.phase='aborted'
 s.pending=null
 s.event=null
 s.deadline=s.botsDue=0
 s.rev++
 return true
}

// Record hashes in bottom-to-top order. Retain opened proofs through settlement
// even if the engine already gathered the challenger's stack for a penalty.
function advance(s,uid,a,now){
 const next=structuredClone(s)
 move(next,uid,a,now)
 if(next.phase==='open' && s.phase!=='open'){
  next.openRev=next.rev
  next.openings=[]
  for(const p of next.players)p.proofs=[]
 }
 for(const [i,p] of next.players.entries()){
  if(!p.proofs || p.stack.length<=p.proofs.length)continue
  const depth=p.stack.length-1,face=p.stack[depth]
  const {salt,hash}=uid===null?seal(next.round,i,depth,face):a
  if(typeof hash!=='string' || !hash || digest(next.round,i,depth,face,salt)!==hash)return abort(s)
  p.proofs.push({salt,hash})
 }
 if(next.event?.type==='flip'){
  const target=next.event.target
  // The engine has checked the legal target. No public state advances until
  // the owner supplies the top opening or the response window elapses.
  s.pending={kind:'openDisc',target,started:now,until:now+3500,next}
  s.rev++
  s.event=null
  if(s.players[target].bot)return expose(s,null,now)
  return true
 }
 Object.assign(s,next)
 return true
}

function expose(s,response,now){
 const {target,next}=s.pending
 const p=s.players[target],depth=p.stack.length-1
 const {face,salt}=response||{face:p.stack[depth],salt:p.proofs[depth].salt}
 if(face!==next.event.face || digest(s.round,target,depth,face,salt)!==p.proofs[depth].hash)return abort(s)
 next.openings.push({target,depth,face,salt})
 // Allow the next player their full action interval after the opening.
 if(next.deadline)next.deadline+=now-s.pending.started
 next.rev=s.rev+1
 Object.assign(s,next,{pending:null})
 if(s.phase==='loss' && s.turn!==s.leader && !s.players[s.leader].bot){
  s.pending={kind:'shuffle',target:s.leader,until:now+3500,started:now}
 }
 return true
}

function settle(s,a,now){
 if(s.pending.kind==='openDisc')return expose(s,a,now)
 const p=s.players[s.leader]
 if(a){
  const order=a.order
  if(!Array.isArray(order)||order.length!==p.hand.length||
     order.slice().sort().some((value,index)=>value!==index))return abort(s)
  p.hand=order.map(index=>p.hand[index])
 }
 // For an unavailable challenger the engine already performed a secure shuffle.
 s.deadline+=now-s.pending.started
 s.pending=null
 s.event=null
 s.rev++
 return true
}

function handle(s,a,ctx){
 const uid=a.id,now=ctx.serverNow()
 const seat=s.players.findIndex(p=>!p.bot&&p.uid===uid)
 if(a.type==='hello'){
  if(seat>=0)return true
  if(s.phase!=='lobby'||s.players.length>=6){
   s.rejected[uid]=s.phase==='lobby'?'full':'started'
   return true
  }
  delete s.rejected[uid]
  s.removed=s.removed.filter(id=>id!==uid)
  move(s,uid,{kind:'join',name:String(a.name||'لاعب').trim().slice(0,16)||'لاعب'},now)
  return true
 }
 if(seat<0||s.phase==='aborted')return false
 if(a.type==='leave'&&s.phase==='lobby'){
  move(s,uid,{kind:'leave',rev:s.rev},now)
  s.removed.push(uid)
  if(!s.players.some(p=>!p.bot))s.players=[]
  return true
 }
 if(a.type!=='moon'||a.round!==s.round||a.phase!==s.phase)return false
 const opening=s.phase==='open'&&a.kind==='place'&&Number.isInteger(a.rev)&&a.rev>=s.openRev&&a.rev<s.rev
 if(a.rev!==s.rev&&!opening)return false
 if(s.pending){
  if(s.pending.target!==seat||a.kind!==s.pending.kind||now>=s.pending.until)return false
  return settle(s,a,now)
 }
 const control=controls.includes(a.kind)
 if(control?uid!==ctx.hostSid:!active.includes(a.kind))return false
 if(a.kind==='place'&&(!a.hash||!a.salt))return false
 // The practice engine assumes the original dealer owns lobby/rematch controls.
 // Only substitute seat zero for those controls, never for a seated move.
 try{
  return advance(s,control?s.players[0].uid:uid,{...a,rev:s.rev},now)
 }catch(err){
  if(['illegal','stale'].includes(err.message))return false
  throw err
 }
}

export function command(v,c){
 const action={...c,type:'moon',phase:v.phase,rev:v.rev,round:v.round}
 if(c.kind==='place')Object.assign(action,seal(v.round,v.me,v.stack.length,v.hand[c.index]))
 return action
}
export function respond(v){
 const top=v.stack.length-1
 return command(v,v.request==='shuffle'?{kind:'shuffle',order:shuffled(v.hand.map((_,i)=>i))}:
  {kind:'openDisc',face:v.stack[top],salt:v.salts[top]})
}

export function verified(pub,previous){
 if(pub.phase==='aborted')return false
 const {commitments,openings,players}=pub
 if(!Array.isArray(commitments)||commitments.length!==players.length||!Array.isArray(openings))return false
 if(commitments.some(row=>!Array.isArray(row)||row.some(h=>typeof h!=='string'||!/^[0-9a-f]{64}$/.test(h))))return false
 if(previous?.openRev && previous.phase!=='over' && previous.round===pub.round && previous.openRev!==pub.openRev)return false
 if(previous?.openRev===pub.openRev && pub.openRev){
  if(previous.commitments.some((row,i)=>row.some((h,d)=>h!==commitments[i]?.[d])))return false
  if(previous.openings.length>openings.length)return false
 }
 const used=players.map(()=>0)
 for(const {target,depth,face,salt} of openings){
  const hashes=commitments[target]
  if(!hashes||depth!==hashes.length-1-used[target]++)return false
  const hash=digest(pub.round,target,depth,face,salt)
  if(!hash||hash!==hashes[depth])return false
 }
 const last=openings.at(-1)
 if(pub.event?.type==='flip'&&(last?.face!==pub.event.face||last?.target!==pub.event.target))return false
 return players.every((p,i)=>{
  const shown=openings.filter(x=>x.target===i)
  const gathered=i===pub.leader&&last?.face==='skull'
  return p.shown.length===(gathered?0:shown.length) &&
    p.shown.every((face,j)=>face===shown[j].face) &&
    p.count===(gathered?0:commitments[i].length-used[i])
 })
}

// Persist the complete host checkpoint as a split snapshot. One atomic RTDB
// update writes the host reducer plus each human inventory at the same rev.
// Bot inventories have no private UID, so only those stay in the host node.
function checkpoint(s){
 const copy=structuredClone(s)
 for(const state of [copy,copy.pending?.next]){
  if(!state)continue
  for(const p of state.players){
   if(p.bot)continue
   delete p.hand
   delete p.stack
   delete p.loss
   if(p.proofs)p.proofs=p.proofs.map(({hash})=>({hash}))
  }
 }
 return copy
}

export async function hydrate(s,read){
 await Promise.all(s.players.map(async(p,i)=>{
  if(p.bot)return
  // The initial lobby transaction can precede its first private projection.
  if(s.phase==='lobby'){
   const initial=create(p.uid,p.name,s.seconds).players[0]
   p.hand=initial.hand;p.stack=[]
   return
  }
  const priv=await read(p.uid)
  if(!priv||priv.rev!==s.rev||priv.me!==i)throw Error('stale')
  p.hand=priv.hand;p.stack=priv.stack;p.loss=priv.loss
  p.proofs.forEach((proof,j)=>{proof.salt=priv.salts[j]})
  // A validated flip may be awaiting its owner's reply during promotion.
  // Reconstruct only the changed inventories from the pre-flip snapshot.
  const next=s.pending?.next
  if(!next)return
  const after=next.players[i]
  after.proofs=p.proofs
  after.loss=p.loss
  after.stack=p.stack.slice()
  if(i===s.pending.target)after.stack.pop()
  after.hand=p.hand.slice()
  if(next.phase==='loss'&&i===s.leader){
   after.hand=shuffled([...p.hand,...p.stack,...p.shown])
   after.stack=[]
  }
 }))
}

export function moonRoom({update,exit,error,send}){
 let previous,reply,failed=false
 return {
  gameType:'moon',gameTitle:'نقش القمر',roomCodeLength:6,customTopBar:true,tickMs:200,
  createInitialState(uid,name,opts){
   return {...create(uid,name,opts.seconds),rejected:{},removed:[],openings:[]}
  },
  serializeState:checkpoint,
  async hydrateState(s,ctx){
   const db=globalThis.GamiezFirebase.RoomRepo.rawDb()
   await hydrate(s,async uid=>{
    const snap=await db.ref('rooms/'+ctx.roomCode+'/privateState/'+uid).once('value')
    return globalThis.GamiezHelpers.decodeRtdbState(snap.val())
   })
  },
  restoreState(s,ctx){
   const index=s.players.findIndex(p=>p.uid===ctx.sid)
   if(s.phase==='lobby' && index>0){
    s.players.unshift(...s.players.splice(index,1))
    s.rev++
   }
   return s
  },
  handleAction:handle,
  onTick(s,ctx){
   const now=ctx.serverNow()
   if(!ctx.isOnline(ctx.sid))return false
   if(s.pending)return now>=s.pending.until && settle(s,null,now)
   return !!due(s)&&now>=due(s)&&advance(s,null,{kind:'tick',rev:s.rev},now)
  },
  buildBundle(s,ctx){
   const privateStates={},playersPatch={}
   for(const uid of s.removed)privateStates[uid]=null
   for(const [uid,reason] of Object.entries(s.rejected))privateStates[uid]={reason}
   let publicState
   for(const [i,p] of s.players.entries()){
    if(p.bot)continue
    const {me,hand,loss,choices,...table}=project(s,p.uid)
    publicState??=table
    const request=s.pending?.target===i?s.pending.kind:null
    privateStates[p.uid]={rev:s.rev,me,hand,stack:p.stack,salts:p.proofs?.map(x=>x.salt)||[],
      loss,choices:s.pending?0:choices,request}
    playersPatch[p.uid]={name:p.name,turnOrder:i,isHost:p.uid===ctx.hostSid,score:p.points,status:'ready'}
   }
   publicState??={players:[],phase:'lobby',rev:s.rev}
   Object.assign(publicState,{seats:s.players.map(p=>p.uid),commitments:book(s),openings:s.openings,
    openRev:s.openRev,pending:!!s.pending})
   const now=ctx.serverNow()
   const timer=ctx.buildTimer({phaseId:'moon_'+s.rev,serverNowMs:now,
    durationMs:Math.max(0,s.deadline-now),status:s.deadline?'running':'idle'})
   return {publicState,privateStates,playersPatch,timer,metaPatch:{phase:s.phase,round:s.round}}
  },
  onSnapshot(snap,ctx){
   const pub=snap.publicState,priv=snap.privateState
   if(priv?.reason)return error(priv.reason)
   if(failed||!pub?.seats||priv?.rev!==pub.rev||pub.seats[priv.me]!==snap.sid)return
   if(previous&&pub.rev<previous.rev)return
   if(!verified(pub,previous)||priv.stack.length!==pub.players[priv.me].count||
      priv.stack.some((face,i)=>digest(pub.round,priv.me,i,face,priv.salts[i])!==pub.commitments[priv.me][i])){
    failed=true
    error('cheat')
    return
   }
   previous=pub
   const players=pub.players.map((p,i)=>({...p,online:p.bot||ctx.isOnline(pub.seats[i])}))
   const view={...pub,...priv,players,code:snap.roomCode,host:snap.isHost,now:ctx.serverNow()}
   update(view)
   if(priv.request&&reply!==pub.rev){
    reply=pub.rev
    queueMicrotask(()=>send(respond(view)).catch(()=>{reply=null}))
   }
  },
  onLeft:exit,onRoomClosed:()=>error('missing')
 }
}
