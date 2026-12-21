import {verifiedMatch,turnSeat} from './verified-match.mjs'
// Firebase carries the lobby and presence only. Never pass a card command,
// server view or deck into the Firebase adapter or its host snapshot.
export function verifiedLobby({update,exit,error,notice},createLobby,settings,hooks={}){
 let snap,ctx,table,locked,claiming
 let status,waiting=false
 function showStatus(){
  if(!snap||typeof document==='undefined'||!document.body)return
  const claimingHost=connected&&snap.isHost&&table?.manager===false&&!['over','lobby'].includes(table.phase)
  document.body.classList.toggle('gz-unknown-presence',!connected)
  const text=[!connected&&'اتصالك بالقعدة مقطوع · حالة اللاعبين غير معروفة',
   claimingHost&&'جاري استلام الإدارة…',waiting&&'بانتظار تأكيد الحركة…'].filter(Boolean).join(' · ')
  if(!text){status?.remove();status=null;return}
  if(!status){
   status=document.createElement('div')
   status.className='gz-match-status'
   status.setAttribute('role','status')
   document.body.append(status)
  }
  if(status.textContent!==text)status.textContent=text
 }
 const game=verifiedMatch({notice,confirming:value=>{waiting=value;showStatus()},render:value=>{table=value;paint()}})
 const lobby=createLobby({update:next=>update({...next,instance:'lobby',localOffline:!connected}),exit,error})
 const type=lobby.gameType
 const cardRoom=['eqlib7','phase10','phase20'].includes(type)
 let leaving=false, badgeTimer, rawPlayers, connected, retryClaim
 // Only smooth the displayed badge. Keep raw presence for host elections.
 function refreshBadges(force=false){
  if(!snap)return
  const now=room.serverNow()
  const onlineHere=window.GamiezFirebase.isConnected()
  let changed=onlineHere!==connected
  connected=onlineHere
  const players={}
  for(const [id,p] of Object.entries(rawPlayers)){
   const online=Number.isFinite(p.lastSeen)?now-p.lastSeen<=15000:p.isOnline===true
   if(online!==snap.players[id]?.isOnline)changed=true
   players[id]={...p,isOnline:online,isConnected:online}
  }
  if(!changed&&!force)return
  snap={...snap,players,localOffline:!connected}
  paint()
 }
 async function removed(){
  if(leaving)return
  leaving=true
  game.stop()
  try{
   await room.leaveRoom()
   window.GamiezFirebase.clearActiveSession(type)
   notice('مدير الغرفة طردك من القعدة دي.')
  }finally{leaving=false}
 }
 const adapter={
  ...lobby,
  recoverLobbyHost:true,
  restoreState(s,c){
   if(s.phase!=='lobby')throw Error('legacy')
   return s.locked?s:lobby.restoreState(s,c)
  },
  handleAction(s,a,c){
   if(cardRoom && s.blocked?.includes(a.id))return a.type==='hello'
   if(cardRoom && a.type==='removedSeats' && a.id===c.hostSid && s.locked){
    s.blocked=[...new Set([...(s.blocked||[]),...a.ids])]
    return true
   }
   if(a.type==='lock'&&a.id===c.hostSid){
    if(cardRoom && !a.locked && s.blocked){
     s.order=s.order.filter(id=>!s.blocked.includes(id))
     for(const id of s.blocked)delete s.m[id]
    }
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
   if(a.type===type&&!['bot','remove','mode'].includes(a.kind))return false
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
   if(cardRoom && s.blocked){
    bundle.publicState.removedSeats=s.players.flatMap((p,i)=>s.blocked.includes(p.uid)?[i]:[])
    for(const id of s.blocked)bundle.privateStates[id]={removed:true}
   }
   return bundle
  },
  onSnapshot(next,c){
   if(cardRoom && next.privateState?.removed)return void removed()
   hooks.snapshot?.(next)
   if(next.meta?.settings?.engine!=='postgres-v1')return error('legacy')
   if(next.privateState?.reason)return error(next.privateState.reason)
   if(!next.publicState?.seats?.includes(next.sid))return
   snap=next
   rawPlayers=next.players||{}
   ctx={...c,isOnline:id=>snap.players[id]?.isOnline??c.isOnline(id)}
   if(!badgeTimer)badgeTimer=setInterval(refreshBadges,1000)
   game.join(next.roomCode,next.sid,next.meta.createdAt,type)
   refreshBadges(true)
  },
  onLeft:clean,async onRoomClosed(){
   const old=snap?.roomCode
   await game.close()
   if(snap?.roomCode===old){clean();notice('القعدة اتقفلت. أي نتيجة نهائية محفوظة.')}
  }
 }
 const room=window.GamiezRoomBridge.create(adapter)
 window.GamiezFirebase.onConnectionChange?.(()=>refreshBadges())
 function clean(){
  clearInterval(badgeTimer)
  clearTimeout(retryClaim)
  claiming=retryClaim=connected=null
  badgeTimer=rawPlayers=null
  game.stop()
  status?.remove()
  status=null
  waiting=false
  document.body?.classList.remove('gz-unknown-presence')
  snap=ctx=table=locked=null
  exit()
 }
 function paint(){
  if(!table||!snap)return
  if(cardRoom && table.phase==='removed')return void removed()
  if(table.phase==='cancelled'){
   room.leaveRoom().then(()=>notice('القعدة اتقفلت والماتش اللي مخلصش مش هيتحسب.'))
   return
  }
  const playing=table.phase!=='lobby'
  showStatus()
  // Never change the roster or election data to hide stale controls.
  const managerReady=!playing||table.phase==='over'||table.manager!==false
  const view={...snap,isHost:snap.isHost&&connected&&managerReady}
  if(connected&&snap.isHost&&!!snap.publicState.locked!==playing&&locked!==playing){
   locked=playing
   room.send({type:'lock',locked:playing},{dedupeScope:'unique'}).catch(()=>{locked=null;notice('تعذّر تحديث القعدة')})
  }
  if(connected && cardRoom && playing && snap.isHost && snap.publicState.locked){
   const pub=snap.publicState
   const ids=table.players.flatMap((p,i)=>p.removed&&!pub.removedSeats?.includes(i)?[pub.seats[i]]:[])
   if(ids.length)room.send({type:'removedSeats',ids},{dedupeScope:'unique'}).catch(()=>notice('تعذّر تحديث الكراسي'))
  }
  if(!playing){if(!snap.publicState.locked)(hooks.lobby||lobby.onSnapshot)(view,ctx);return}
  if(connected&&table.manager===false&&snap.isHost&&playing&&table.phase!=='over'&&!claiming&&!retryClaim){
   const attempt=claiming={}
   game.move({kind:'moderate'}).catch(()=>{
    if(claiming!==attempt)return
    notice('تعذّر استلام إدارة الجولة. هنحاول تاني.')
    retryClaim=setTimeout(()=>{retryClaim=null;paint()},5000)
   }).finally(()=>{if(claiming===attempt)claiming=null})
  }
  const players=table.players.map((p,i)=>({...p,online:p.bot||ctx.isOnline(snap.publicState.seats[i])}))
  const actor=turnSeat(type,table)
  const away=snap.isHost && table.manager!==false && players[actor]?.online===false && !players[actor].removed
  const target=away&&window.GamiezFirebase.isConnected()?snap.publicState.seats[actor]:null
  game.watchOffline(target,table.rev,rawPlayers[target]?.lastSeen)
  const shown={...table,players,code:snap.roomCode,host:view.isHost,instance:'verified',localOffline:!connected}
  if(!view.isHost&&shown.manager===true)shown.manager=false
  update(shown,view)
 }
 return {...room,
  async send(a,opts){
   const kind=a.kind||a.type
   // A team lead may force a reveal in dmaghna-wahda. Village
   // discussion skips and vote confirmations are individual decisions.
   if(['kick','start','again','abort','removeOffline','hostKick','hostSetTimer','hostAdjustRole','hostSyncVillagers','hostToggleCustomRoles','hostExtendVote'].includes(kind)||
      (kind==='force'&&type!=='dmaghna-wahda')||
      (table?.phase==='lobby'&&['set','settings','bot','remove','mode','rounds'].includes(kind))){
    if(!snap?.isHost||!window.GamiezFirebase.isConnected()||
       (table?.manager===false&&!['over','lobby'].includes(table.phase)))throw Error('manager')
   }
   if(cardRoom && a.type==='kick'){
    if(!snap?.isHost || !table || a.uid===snap.sid || !snap.publicState.seats.includes(a.uid))return
    if(table.phase==='lobby')return room.send({...a,t:a.uid,rev:snap.publicState.rev,match:'lobby'},opts)
    if(!table.manager || table.pending || !['play','roundEnd'].includes(table.phase))return
    return game.move({kind:'kick'},{selection:{target:a.uid}})
   }
   if(a.type===type&&['ready','start'].includes(a.kind)){
    const pub=snap.publicState
    if(a.rev!==pub.rev)throw Error('stale')
    await game.move(a,{version:a.rev,selection:[pub.seats,settings(pub)]})
    if(a.kind==='ready')await room.send({type:'confirmed',rev:a.rev},{dedupeScope:'unique'})
    return
   }
   if(a.type===type&&!['bot','remove','mode'].includes(a.kind))return game.move(a)
   return room.send(a,opts)
  },
  async leaveRoom(...args){await game.leave();return room.leaveRoom(...args)}
 }
}

// Adapt the hub's older {order, m, set, g} lobbies. Only lobby commands can
// reach the old reducer. SQL projections go straight to the existing renderer.
export function verifiedTable(base,options,commands,renderTable){
 const notice=message=>window.GamiezFirebase.UI.toast(message,'warn')
 let revision,deadline=0,seats=[]
 function refresh(s,c){
  if(s.g)throw Error('legacy')
  const order=[...s.order]
  if(base.gameType==='khalia'&&!order.includes(c.hostSid))order.unshift(c.hostSid)
  const host=order.indexOf(c.hostSid)
  if(host>0)order.unshift(...order.splice(host,1))
  const before=JSON.stringify([s.players,s.options])
  s.players=order.map(uid=>({uid,name:s.roster?.[uid]?.name||(s.m||s.p)?.[uid]?.n||'المقدّم',t:s.roster?.[uid]?.team??(s.m||s.p)?.[uid]?.t??null,c:s.m?.[uid].c??0,bot:false}))
  s.options=options(s.set||s,s.players,s)
  if(before!==JSON.stringify([s.players,s.options]))s.rev=(s.rev||0)+1
  return s
 }
 const create=()=>({
  ...base,
  createInitialState(uid,...args){
   return refresh({rejected:{},...base.createInitialState(uid,...args),phase:'lobby'},{hostSid:uid})
  },
  restoreState(s,c){return refresh(base.restoreState?base.restoreState(s,c):s,c)},
  handleAction(s,a,c){
   if(!['hello','leave','kick','set','char','rounds','settings','team','cap'].includes(a.type))return false
   if(!base.handleAction(s,a,c))return false
   if(a.type==='kick' && ['phase10','phase20','eqlib7'].includes(base.gameType)){
    s.blocked=[...(s.blocked||[]),base.gameType==='eqlib7'?a.uid:a.t]
   }
   refresh(s,c)
   return true
  },
  buildBundle(s,c){
   const b=base.buildBundle(s,c)
   Object.assign(b.publicState,{players:s.players,rev:s.rev,seats:s.players.map(p=>p.uid),options:s.options})
   return b
  },
  onSnapshot:()=>{}
 })
 const handlers={
  notice,exit:base.onLeft,error:()=>notice('تعذّر فتح الترابيزة. ارجع للقائمة وحاول تاني.'),
  update(v,snap){
   revision=v.rev
   deadline=v.deadline||0
   const pub=snap.publicState
   seats=pub.seats
   if(renderTable)return renderTable(v,snap)
   if(base.gameType==='eqlib7'){
    const players=v.players.map((p,i)=>({...p,u:seats[i]}))
    return base.onSnapshot({...snap,publicState:{options:v.set,g:{...v,players}},privateState:{seat:v.me}})
   }
   if(base.gameType==='muamara'){
    const players=v.players.map((p,i)=>({...p,id:seats[i]}))
    return base.onSnapshot({...snap,publicState:{...pub,g:{...v,players}},privateState:{...v,seat:v.me}})
   }
   if(base.gameType==='huroof'){
    const players=v.players.map((p,i)=>({id:seats[i],n:p.name,f:pub.members.find(m=>m.id===seats[i])?.f}))
    return base.onSnapshot({...snap,publicState:{...pub,g:{...v,players}}})
   }
   if(base.gameType==='dmaghna-wahda'){
    const players=v.players.map((p,i)=>({...p,id:seats[i]}))
    const guesses=v.guesses&&Object.fromEntries(Object.entries(v.guesses).map(([i,val])=>[seats[i],val]))
    return base.onSnapshot({...snap,publicState:{...v,players,guesses,leader:seats[v.leader],picked:seats[v.picked],phase:v.phase==='over'?'end':v.phase},
      privateState:{target:v.target,mine:v.mine}})
   }
   if(base.gameType==='aila'){
    const members=v.players.map((p,i)=>({id:seats[i],n:p.name,t:p.t,cap:v.caps.includes(i)}))
    const g={...v,step:v.rev,timed:!!v.deadline,duelIds:v.duel.map(i=>seats[i]),duel:v.duel.map(i=>members[i].n),
     turnId:seats[v.turn],turn:members[v.turn]?.n,capName:members[v.caps[v.phase==='steal'?1-v.ctrl:v.ctrl]]?.n}
    return base.onSnapshot({...snap,publicState:{members,set:{time:v.time,judge:v.judge},g},
     privateState:{t:members[v.me].t,boss:v.boss,sugg:v.sugg,canUndo:v.canUndo}})
   }
   if(base.gameType==='khalia'){
    const players=v.players.map((p,i)=>({id:seats[i],n:p.name,t:p.t})).filter(p=>p.t!=null)
    const cur=v.cur&&{...v.cur,buzz:seats[v.cur.buzz]}
    return base.onSnapshot({...snap,publicState:{...v,players,cur,phase:v.phase==='over'?'end':v.phase},
     privateState:{qHost:cur?.q,aHost:cur?.a}})
   }
   if(base.gameType==='kelma'){
    const players=v.players.map((p,i)=>({id:seats[i],n:p.name,in:true,cards:p.cards,in:true}))
    return base.onSnapshot({...snap,publicState:{...v,players,word:[...v.word],phase:v.phase==='over'?'end':'play',
     turn:seats[v.turn],winner:seats[v.winner]},privateState:{hand:v.hand,reject:v.reject}})
   }
   if(base.gameType==='atrash'){
    const players=v.players.map((p,i)=>({id:seats[i],n:p.name,score:p.score,done:p.done}))
    const answers=v.answers.map(x=>({id:seats[x.seat],n:players[x.seat].n,a:x.a}))
    const res=v.res&&{...v.res,deaf:seats[v.res.deaf],count:Object.fromEntries(seats.map((id,i)=>[id,v.res.count[i]]))}
    return base.onSnapshot({...snap,publicState:{players,phase:v.phase==='over'?'end':v.phase,
     r:v.round,roundSeq:v.roundSeq,rounds:v.rounds,inIds:seats,qPublic:v.q,answers,res,unranked:v.unranked},
     privateState:{q:v.q,mine:v.mine,vote:seats[v.vote]}})
   }
   const players=v.players.map((p,i)=>({...p,u:pub.seats[i],c:pub.players[i].c}))
   base.onSnapshot({...snap,publicState:{...pub,g:{...v,players}},privateState:{seat:v.me,hand:v.hand}})
  }
 }
 const room=verifiedLobby(handlers,create,pub=>pub.options,{
  snapshot(snap){
   if(snap.privateState?.busy)base.onSnapshot(snap)
  },
  lobby(snap){revision=snap.publicState.rev;deadline=0
   if(base.gameType==='dmaghna-wahda'){
    const players=snap.publicState.players.map(p=>({id:p.uid,name:p.name,team:p.t}))
    return base.onSnapshot({...snap,publicState:{...snap.publicState,players}})
   }
   if(['atrash','kelma','khalia'].includes(base.gameType)){
    const pub=snap.publicState
    const players=pub.players.map((p,i)=>({id:pub.seats[i],n:p.name,t:p.t,score:0})).filter(p=>base.gameType!=='khalia'||p.t!=null)
    return base.onSnapshot({...snap,publicState:{...pub,players}})
   }
   base.onSnapshot(snap)}
 })
 let removing=false
 function kickButton(name,uid,g){
  if(g?.pending || g?.phase==='over')return null
  const b=document.createElement('button')
  b.type='button'
  b.className='btn sm x gz-kick'
  b.textContent='طرد'
  b.setAttribute('aria-label','طرد '+name)
  b.onclick=async event=>{
   event.stopPropagation()
   if(removing)return
   const warning=g?'الماتش هيخرج من الترتيب. لو فضل لاعب أو فريق واحد هينتهي من غير نتيجة.':'اللاعب مش هيقدر يرجع لنفس القعدة.'
   if(!window.confirm('تأكيد طرد «'+name+'»؟\n'+warning))return
   removing=b.disabled=true
   try{await room.send({type:'kick',uid},{dedupeScope:'unique'})}
   catch{notice('تعذّر الطرد. راجع حالة القعدة وحاول تاني.')}
   finally{removing=b.disabled=false}
  }
  return b
 }
 function kickPanel(g){
  if(!g.manager || g.phase==='over')return null
  const panel=document.createElement('details')
  panel.className='panel gz-kick-panel'
  const title=document.createElement('summary')
  title.textContent='إدارة اللاعبين · طرد'
  panel.append(title)
  if(g.pending)panel.append('استنى لحد ما الحركة الحالية تخلص.')
  else for(const [i,p] of g.players.entries()){
   if(i===g.seat||p.removed)continue
   const row=document.createElement('div')
   row.append(p.name,kickButton(p.name,p.u,g))
   panel.append(row)
  }
  return panel
 }
 function exitButton(){
  const button=document.createElement('button')
  button.type='button'
  button.className='btn ghost gz-sheet-exit'
  button.textContent='خروج من القعدة'
  button.onclick=()=>{
   if(window.confirm('تخرج من القعدة؟ تقدر ترجع بنفس الحساب لو الماتش لسه شغّال.')){
    document.getElementById('gz-leave-btn').click()
   }
  }
  return button
 }
 return {...room,kickButton,kickPanel,exitButton,
  remainingMs:()=>Math.max(0,deadline-room.serverNow()),
  async send(a,opts){
   try{
    if(a.type==='vote')a={...a,to:seats.indexOf(a.to)}
    if(['ready','start','lobby',...commands].includes(a.type)){
     return await room.send({...a,type:base.gameType,kind:a.type==='lobby'?'again':a.type,rev:revision},opts)
    }
    return await room.send(a,opts)
   }catch{notice('تعذّر تأكيد الحركة. راجع اللعبة والدور قبل المحاولة تاني.')}
  }
 }
}

// For lobby adapters with a uid-keyed roster, keep the lobby dictionary
// separate from the immutable seat array used by the consent transaction.
export function verifiedSeats(base,{options,commands,lobbyActions,render,notice}){
 let revision,seats=[],playing=false
 function refresh(s,host){
  const ids=[host,...s.room.order.filter(uid=>uid!==host)]
  s.players=ids.map(uid=>({uid,name:s.room.players[uid].name,bot:false}))
  s.options=options(s.room,ids)
  return s
 }
 const create=()=>({
  ...base,
  createInitialState(uid,...args){
   return refresh({phase:'lobby',room:base.createInitialState(uid,...args),rejected:{},rev:1},uid)
  },
  restoreState(s,c){
   if(s.players[0].uid!==c.hostSid)s.rev++
   return refresh(s,c.hostSid)
  },
  handleAction(s,a,c){
   if(!lobbyActions.includes(a.type))return false
   const before=JSON.stringify([s.players,s.options])
   if(!base.handleAction(s.room,a,c))return false
   refresh(s,c.hostSid)
   if(before!==JSON.stringify([s.players,s.options]))s.rev++
   return true
  },
  buildBundle(s,c){
   const b=base.buildBundle(s.room,c)
   Object.assign(b.publicState,{rev:s.rev,roster:b.publicState.players,players:s.players,seats:s.players.map(p=>p.uid),options:s.options})
   return b
  },
  onSnapshot(){},onTick(){return false}
 })
 const room=verifiedLobby({
  notice,error:()=>notice('تعذّر دخول القعدة. جرّب فتح قعدة جديدة.'),exit:base.onLeft,
  update(v,snap){
   playing=true;revision=v.rev;seats=snap.publicState.seats
   render(v,snap,seats)
  }
 },create,p=>p.options,{lobby(snap){
  const pub=snap.publicState
  playing=false;revision=pub.rev;seats=pub.seats
  base.onSnapshot({...snap,publicState:{...pub,players:pub.roster}})
 }})
 return {...room,async send(a,opts){
  try{
   if(!playing && lobbyActions.includes(a.type))return await room.send(a,opts)
   if(!['ready','start','again',...commands].includes(a.type))throw Error('command')
   const cmd={...a,kind:a.type,type:base.gameType,rev:revision}
   if(a.targetId!=null){
    cmd.target=['skip','decoy'].includes(a.targetId)?-1:seats.indexOf(a.targetId)
    if(cmd.target<0&&!['skip','decoy'].includes(a.targetId))throw Error('target')
   }
   return await room.send(cmd,opts)
  }catch{notice('تعذّر تأكيد الحركة. راجع اللعبة والدور قبل المحاولة تاني.')}
 }}
}
