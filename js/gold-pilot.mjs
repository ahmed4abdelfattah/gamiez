import {goldRoom} from './gold-room.mjs'
import {verifiedMatch} from './verified-match.mjs'

// Release switch. Drain open rooms before changing builds. No runtime fallback.
export const verifiedGold=true

// Firebase carries the lobby and presence only. Never pass a card command,
// server view or deck into the Firebase adapter or its host snapshot.
export function pilot({update,exit,error,notice}){
 let snap,ctx,table,locked
 const game=verifiedMatch({notice,render:value=>{table=value;paint()}})
 const lobby=goldRoom({update:next=>update({...next,instance:'lobby'}),exit,error})
 const adapter={
  ...lobby,
  restoreState(s,c){
   if(s.phase!=='lobby')throw Error('legacy')
   return s.locked?s:lobby.restoreState(s,c)
  },
  handleAction(s,a,c){
   if(a.type==='lock'&&a.id===c.hostSid){
    s.locked=!!a.locked
    if(!s.locked){s.confirmed={};s.rev++;lobby.restoreState(s,c)}
    return true
   }
   if(s.locked){
    if(a.type!=='hello')return false
    if(!s.players.some(p=>p.uid===a.id))s.rejected[a.id]='started'
    return true
   }
   if(a.type==='confirmed'&&a.rev===s.rev&&s.players.some(p=>p.uid===a.id&&!p.bot)){
    s.confirmed={...s.confirmed,[a.id]:s.rev}
    return true
   }
   if(a.type==='gold'&&!['bot','remove','mode'].includes(a.kind))return false
   return lobby.handleAction(s,a,c)
  },
  onTick:()=>false,
  buildBundle(s,c){
   const bundle=lobby.buildBundle(s,c)
   bundle.metaPatch.settings={engine:'postgres-v1'}
   bundle.metaPatch.phase=s.locked?'play':'lobby'
   // Display only. PostgreSQL validates consent independently.
   bundle.publicState.ready=s.players.map(p=>p.bot||p.uid===c.hostSid||s.confirmed?.[p.uid]===s.rev)
   bundle.publicState.locked=!!s.locked
   return bundle
  },
  onSnapshot(next,c){
   if(next.meta?.settings?.engine!=='postgres-v1')return error('legacy')
   if(next.privateState?.reason)return error(next.privateState.reason)
   if(!next.publicState?.seats?.includes(next.sid))return
   snap=next;ctx=c
   game.join(next.roomCode,next.sid,next.meta.createdAt)
   paint()
  },
  onLeft:clean,async onRoomClosed(){
   const old=snap?.roomCode
   await game.close()
   if(snap?.roomCode===old){clean();notice('القعدة اتقفلت. أي نتيجة نهائية محفوظة.')}
  }
 }
 const room=window.GamiezRoomBridge.create(adapter)
 function clean(){
  game.stop()
  snap=ctx=table=locked=null
  exit()
 }
 function paint(){
  if(!table||!snap)return
  if(table.phase==='cancelled'){
   room.leaveRoom().then(()=>notice('القعدة اتقفلت والماتش اللي مخلصش مش هيتحسب.'))
   return
  }
  const playing=table.phase!=='lobby'
  if(snap.isHost&&!!snap.publicState.locked!==playing&&locked!==playing){
   locked=playing
   room.send({type:'lock',locked:playing},{dedupeScope:'unique'}).catch(()=>{locked=null;notice('تعذّر تحديث القعدة')})
  }
  if(!playing)return lobby.onSnapshot(snap,ctx)
  const players=table.players.map((p,i)=>({...p,online:p.bot||ctx.isOnline(snap.publicState.seats[i])}))
  update({...table,players,code:snap.roomCode,host:snap.isHost,instance:'verified'})
 }
 return {...room,
  async send(a,opts){
   if(a.type==='gold'&&['ready','start'].includes(a.kind)){
    const pub=snap.publicState
    if(a.rev!==pub.rev)throw Error('stale')
    await game.move(a,{version:a.rev,selection:[pub.seats,pub.pro]})
    if(a.kind==='ready')await room.send({type:'confirmed',rev:a.rev},{dedupeScope:'unique'})
    return
   }
   if(a.type==='confirmed'&&a.rev===s.rev&&s.players.some(p=>p.uid===a.id&&!p.bot)){
    s.confirmed={...s.confirmed,[a.id]:s.rev}
    return true
   }
   if(a.type==='gold'&&!['bot','remove','mode'].includes(a.kind))return game.move(a)
   return room.send(a,opts)
  },
  async leaveRoom(...args){await game.leave();return room.leaveRoom(...args)}
 }
}
