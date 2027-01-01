// Old in-app WebViews lack AbortSignal.timeout; without this every engine
// call throws before it starts and the player only sees "engine unavailable".
const timeoutSignal=ms=>typeof AbortSignal.timeout==='function'?AbortSignal.timeout(ms):(()=>{const c=new AbortController();setTimeout(()=>c.abort(),ms);return c.signal})()
const phaseFields=['c', 'src', 'k', 'ph', 'gid', 'end', 'groups', 'mask', 'cards', 'plain', 't', 'number', 'give', 'group', 'wild', 'pick', 'pass', 'other', 'value', 'color']
const moveFields={
 trivia:['index'],
 marsad:['word', 'number', 'index'],
 village:['target', 'text'],
 phase10:phaseFields,phase20:phaseFields,
 eqlib7:['i', 'slot', 'own'],
 muamara:['i', 'v'],
 domino:['c', 'end', 'num', 't'],
 'dmaghna-wahda':['text','value'],huroof:['l'],aila:['i','text','play'],khalia:['i','k','t'],
 kelma:['card','at','side','letter'],atrash:['v','to'],liarsbar:['i'],moon:['index','n','target']
}
function encodeMove(cmd){
 const fields=moveFields[cmd.type]
 if(!fields)return {kind:cmd.kind,cards:cmd.cards??[],target:cmd.target??null}
 const move={kind:cmd.kind}
 for(const key of fields)if(cmd[key]!==undefined)move[key]=cmd[key]
 return move
}
// Public decisions only. SQL derives the actor independently and never
// shortens shared voting, private simultaneous actions or moderation reviews.
export function turnSeat(type,s){
 const ph=s.phase
 if(s.review||['lobby','over','cancelled','removed'].includes(ph))return
 switch(type){
  case 'eqlib7': if(ph==='play')return s.wait?.p;break
  case 'phase10':case 'phase20': if(ph==='play'&&!s.pending)return s.turn;break
  case 'gold': if(ph==='play')return s.active;break
  case 'moon': if(['build','auction','reveal','loss'].includes(ph))return s.turn;break
  case 'kelma':case 'domino':case 'liarsbar':case 'huroof': if(ph==='play')return s.turn;break
  case 'aila': if(['face','play','steal'].includes(ph)&&!s.said?.wait)return s.turn;break
  case 'khalia': if(ph==='ask')return s.cur?.buzz;break
  case 'dmaghna-wahda': if(ph==='clue')return s.leader;break
  case 'muamara':
   if(['nominate','presCards','power'].includes(ph))return s.pres
   if(ph==='chanCards')return s.chan
   break
  case 'marsad': {
   const role=s.stage==='giving_clue'?'spymaster':'operative'
   const seats=s.players.flatMap((p,i)=>p.team===s.current_turn&&p.role===role?[i]:[])
   if(ph==='playing'&&seats.length===1)return seats[0]
  }
 }
}
// One channel per active match. Realtime carries only revision numbers. Secrets are
// fetched by an authenticated owner-only RPC and kept in memory.
export function verifiedMatch({render,notice,confirming=()=>{}}) {
 const {SUPABASE_URL,SUPABASE_ANON_KEY}=window.MARSAD_CONFIG
 const db=window.supabase.createClient(SUPABASE_URL,SUPABASE_ANON_KEY,{
  auth:{storageKey:'gamiez-verified-v1',detectSessionInUrl:false}
 })
 let active
 function clearDecision(x){
  if(!x.pending)return
  clearTimeout(x.pending.timer)
  x.pending=null
  confirming(false)
 }
 const fail=()=>notice(window.GamiezFirebase.isConnected()
  ?'محرك اللعبة مش متاح حاليًا. بنحاول نرجّع الاتصال…'
  :'تعذّر الاتصال بالقعدة. بنحاول نرجّع الاتصال…')
 const current=x=>active===x && x.uid===window.firebase.auth().currentUser?.uid
 // Reuse the guarded heartbeat; never revive a previous room from a late response.
 function refreshPresence(x){
  if(!current(x)||x.leaving)return
  const engine=window.GamiezFirebase.getEngine()
  if(engine.roomCode===x.code && engine.sessionId===x.uid)void engine.sendHeartbeatNow()
 }
 function stop(){
  if(!active)return
  const x=active
  clearDecision(x)
  active=null
  clearTimeout(x.replyTimer)
  clearTimeout(x.probe?.timer)
  clearTimeout(x.timeout);clearTimeout(x.refresh);clearTimeout(x.retry)
  document.removeEventListener('visibilitychange',x.resume)
  window.removeEventListener('online',x.resume)
  window.removeEventListener('focus',x.resume)
  if(x.channel)db.removeChannel(x.channel)
 }
 async function edge(x,op,consent={}){
  if(!current(x))throw Error('session')
  const token=await window.firebase.auth().currentUser.getIdToken(op==='join')
  const {data,error}=await db.functions.invoke('gamiez',{
   headers:{'x-firebase':token},body:{op,code:x.code,instance:x.instance,rev:x.state?.rev??0,...consent},
   signal:timeoutSignal(15000)
  })
  if(error?.context?.status===409)throw Error('changed')
  if(error||!data||!current(x))throw Error('service')
  return data
 }
 async function rpc(x,name,args={}){
  const {data,error}=await db.rpc('gamiez_'+name,{r:x.room,...args}).abortSignal(timeoutSignal(12000))
  if(error)throw Error(['illegal','stale'].includes(error.message)?error.message:'service')
  if(data.phase!=='removed'&&data.phase!=='cancelled')refreshPresence(x)
  if(!current(x)||data.rev<(x.state?.rev??0))return
  if(x.pending && (data.rev>x.pending.rev || (name==='state' && x.pending.rechecking)))clearDecision(x)
  x.state=data
  clearTimeout(x.timeout)
  render(data)
  if(data.deadline){
   // A second seat takes over if the first did not advance the deadline.
   // Allow the first response + Realtime notification to arrive before
   // another seat attempts the same automatic transition.
   const backup=data.me>0 ? 850 : 0
   const delay=Math.max(0,(data.botsDue||data.deadline)-data.now)+100+350*data.me+backup
   x.timeout=setTimeout(()=>{
    if(current(x)&&data.rev===x.state.rev)move(x.type==='trivia'?{type:x.type,kind:'expire'}:{kind:'expire'}).catch(()=>{})
   },delay)
  }
 }
 function recover(x){
  if(!current(x)||x.retry)return
  fail()
  x.retry=setTimeout(()=>{x.retry=null;bind(x).catch(()=>recover(x))},10000)
 }
 async function answerProbe(x,rev,attempt=0){
  if(!current(x)||x.leaving||x.state?.rev!==rev||document.hidden)return
  try{
   const {data,error}=await db.rpc('gamiez_here',{r:x.room,expected:rev}).abortSignal(timeoutSignal(4000))
   if(!error){
    if(data)refreshPresence(x)
    return
   }
  }catch{}
  if(attempt<2&&current(x))x.replyTimer=setTimeout(()=>answerProbe(x,rev,attempt+1),750)
 }
 async function bind(x){
  if(!current(x))return
  const {data:{session}}=await db.auth.getSession()
  if(session && localStorage.getItem('gamiez-verified-owner')!==x.uid)
   await db.auth.signOut({scope:'local'})
  if(!session||localStorage.getItem('gamiez-verified-owner')!==x.uid){
   const {error}=await db.auth.signInAnonymously()
   if(error)throw Error('session')
   // Used to rotate local sessions only. Authorization is always checked on the server.
   localStorage.setItem('gamiez-verified-owner',x.uid)
  }
  const {room}=await edge(x,'join')
  if(!current(x))return
  if(x.room&&room!==x.room)throw Error('instance')
  x.room=room
  clearTimeout(x.retry);x.retry=null
  clearTimeout(x.refresh)
  x.refresh=setTimeout(()=>bind(x).catch(()=>recover(x)),40*60*1000)
  if(!x.channel){
   const nextChannel=db.channel('match-'+room)
   x.channel=nextChannel
   nextChannel.on('postgres_changes',{
    event:'*',schema:'public',table:'gamiez_changes',filter:'room=eq.'+room
   },async event=>{
    if(!current(x)||x.leaving)return
    if(event.new?.rev>x.state?.rev)clearTimeout(x.timeout)
    if(event.new?.rev>(x.state?.rev??-1))await rpc(x,'state').catch(()=>recover(x))
    // A same-revision notification asks the current seat to veto a
    // suspected disconnect. No extra traffic on ordinary revisions.
    if(current(x)&&!x.leaving&&x.state&&event.new?.rev===x.state.rev&&event.new.ping===event.new.rev&&
       !document.hidden&&turnSeat(x.type,x.state)===x.state.me){
     clearTimeout(x.replyTimer)
     void answerProbe(x,x.state.rev)
    }
   }).subscribe(status=>{
    if(!current(x)||x.channel!==nextChannel)return
    if(status==='SUBSCRIBED')rpc(x,'state').catch(()=>recover(x))
    if(['TIMED_OUT','CHANNEL_ERROR','CLOSED'].includes(status)){
     const channel=x.channel
     x.channel=null
     if(channel)db.removeChannel(channel)
     recover(x)
    }
   })
  }
  await rpc(x,'state')
 }
 async function move(cmd,consent){
  const x=active
  if(!x?.state||!current(x)||x.leaving)throw Error('session')
  const edgeCommand=['ready','start','again','moderate','kick'].includes(cmd.kind)
  // Lobby consent uses the Firebase settings revision, not the SQL turn.
  const rev=edgeCommand?x.state.rev:cmd.rev??x.state.rev
  const decision=!edgeCommand&&cmd.kind!=='expire'
  let pending
  if(decision){
   if(x.pending){
    if(x.pending.kind!==cmd.kind)notice('استنى تأكيد الحركة الأولى.')
    return
   }
   if(rev!==x.state.rev)throw Error('stale')
   pending=x.pending={rev,kind:cmd.kind}
   pending.timer=setTimeout(()=>confirming(true),1200)
  }
  try{
   if(edgeCommand){
    await edge(x,cmd.kind,consent)
    refreshPresence(x)
    await rpc(x,'state')
   }else await rpc(x,'move',{expected:cmd.rev??x.state.rev,cmd:encodeMove(cmd)})
  }catch(err){
   if(!current(x))return
   // Keep the same decision fenced if both the reply and recovery read
   // were lost. The next successful resync (or leaving) releases it.
   if(pending)pending.rechecking=true
   if(x.state.rev===rev)await rpc(x,'state').catch(()=>recover(x))
   if(!current(x))return
   // Local QA only. No room, seat, card, nickname or raw error payload.
   if(typeof window.CustomEvent==='function'){
    const automatic=cmd.kind==='expire'
    const detail={action:decision||automatic?cmd.kind:'room',automatic,expected:rev,current:x.state.rev,
     reason:['stale','illegal','changed'].includes(err.message)?err.message:'unconfirmed'}
    window.dispatchEvent(new window.CustomEvent('gamiez:move-error',{detail}))
   }
   if(decision&&x.state.rev>rev&&err.message==='service')return
   if(cmd.kind!=='expire')throw err
  }finally{
   if(pending&&!pending.rechecking&&pending===x.pending)clearDecision(x)
  }
 }
 return {
  join(code,uid,instance,type){
   if(active?.code===code&&active.uid===uid&&active.instance===instance)return
   stop()
   const x=active={code,uid,instance,type}
   x.resume=event=>{
    if(!current(x)||x.leaving||(event.type==='visibilitychange'&&document.hidden))return
    refreshPresence(x)
    if(event.type!=='focus'&&x.room&&!document.hidden)rpc(x,'state').catch(()=>recover(x))
   }
   document.addEventListener('visibilitychange',x.resume)
   window.addEventListener('online',x.resume)
   window.addEventListener('focus',x.resume)
   bind(x).catch(()=>recover(x))
  },
  watchOffline(target,rev,lastSeen){
   const x=active
   if(!x||x.leaving||!current(x))return
   if(x.probe?.target===target&&x.probe?.rev===rev&&x.probe.lastSeen===lastSeen)return
   clearTimeout(x.probe?.timer)
   x.probe=null
   if(!target||target===x.uid||!Number.isFinite(lastSeen)||lastSeen<=0)return
   const probe=x.probe={target,rev,lastSeen}
   const valid=()=>current(x)&&!x.leaving&&x.probe===probe&&x.state?.rev===rev
   async function check(confirm=false){
    if(!valid())return
    try{
     const {status}=await edge(x,'offline',{rev,selection:{target,confirm}})
     if(!valid())return
     if(status==='skipped'){
      notice('📶 اتخطّى الدور بسبب انقطاع الاتصال. المقعد محفوظ.')
      await rpc(x,'state')
      return
     }
     if(status==='checking'){
      probe.timer=setTimeout(()=>check(true),15200)
      return
     }
    }catch{if(valid())notice('تعذّر التحقق من الاتصال. هنحاول تاني.')}
    if(valid())probe.timer=setTimeout(()=>check(),16000)
   }
   const delay=Math.max(0,lastSeen+30000-window.GamiezFirebase.serverNow())
   probe.timer=setTimeout(()=>check(),delay)
  },
  move,stop,
  async close(){if(active)await edge(active,'close').catch(fail)},
  async leave(){
   const x=active
   if(!x)return
   x.leaving=true
   await edge(x,'leave').catch(fail)
   if(active===x)stop()
  }
 }
}
