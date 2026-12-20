const phaseFields=['c', 'src', 'k', 'ph', 'gid', 'end', 'groups', 'mask', 'cards', 'plain', 't', 'number', 'give', 'group', 'wild', 'pick', 'pass', 'other', 'value', 'color']
const moveFields={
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
// One channel per active match. Realtime carries only a revision. Secrets are
// fetched by an authenticated owner-only RPC and kept in memory.
export function verifiedMatch({render,notice}) {
 const {SUPABASE_URL,SUPABASE_ANON_KEY}=window.MARSAD_CONFIG
 const db=window.supabase.createClient(SUPABASE_URL,SUPABASE_ANON_KEY,{
  auth:{storageKey:'gamiez-verified-v1',detectSessionInUrl:false}
 })
 let active
 const fail=()=>notice(window.GamiezFirebase.isConnected()
  ?'محرك اللعبة مش متاح حاليًا. بنحاول نرجّع الاتصال…'
  :'تعذّر الاتصال بالقعدة. بنحاول نرجّع الاتصال…')
 const current=x=>active===x && x.uid===window.firebase.auth().currentUser?.uid
 function stop(){
  if(!active)return
  const x=active
  active=null
  clearTimeout(x.timeout);clearTimeout(x.refresh);clearTimeout(x.retry)
  document.removeEventListener('visibilitychange',x.resume)
  window.removeEventListener('online',x.resume)
  if(x.channel)db.removeChannel(x.channel)
 }
 async function edge(x,op,consent={}){
  if(!current(x))throw Error('session')
  const token=await window.firebase.auth().currentUser.getIdToken(op==='join')
  const {data,error}=await db.functions.invoke('gamiez',{
   headers:{'x-firebase':token},body:{op,code:x.code,instance:x.instance,rev:x.state?.rev??0,...consent},
   signal:AbortSignal.timeout(15000)
  })
  if(error?.context?.status===409)throw Error('changed')
  if(error||!data||!current(x))throw Error('service')
  return data
 }
 async function rpc(x,name,args={}){
  const {data,error}=await db.rpc('gamiez_'+name,{r:x.room,...args}).abortSignal(AbortSignal.timeout(12000))
  if(error)throw Error(['illegal','stale'].includes(error.message)?error.message:'service')
  if(!current(x)||data.rev<(x.state?.rev??0))return
  x.state=data
  clearTimeout(x.timeout)
  render(data)
  if(data.deadline){
   // A second seat takes over if the first did not advance the deadline.
   const delay=Math.max(0,(data.botsDue||data.deadline)-data.now)+100+350*data.me
   x.timeout=setTimeout(()=>{
    if(current(x)&&data.rev===x.state.rev)move({kind:'expire'}).catch(()=>{})
   },delay)
  }
 }
 function recover(x){
  if(!current(x)||x.retry)return
  fail()
  x.retry=setTimeout(()=>{x.retry=null;bind(x).catch(()=>recover(x))},10000)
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
   },event=>{
    if(event.new?.rev>(x.state?.rev??-1))rpc(x,'state').catch(()=>recover(x))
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
  if(!x?.state||!current(x))throw Error('session')
  try{
   if(['ready','start','again','moderate','kick'].includes(cmd.kind)){
    await edge(x,cmd.kind,consent)
    await rpc(x,'state')
   }else await rpc(x,'move',{expected:cmd.rev??x.state.rev,cmd:encodeMove(cmd)})
  }catch(err){
   if(!current(x))return
   await rpc(x,'state').catch(()=>recover(x))
   if(cmd.kind!=='expire')throw err
  }
 }
 return {
  join(code,uid,instance){
   if(active?.code===code&&active.uid===uid&&active.instance===instance)return
   stop()
   const x=active={code,uid,instance}
   x.resume=()=>{
    if(current(x)&&x.room&&!document.hidden)rpc(x,'state').catch(()=>recover(x))
   }
   document.addEventListener('visibilitychange',x.resume)
   window.addEventListener('online',x.resume)
   bind(x).catch(()=>recover(x))
  },
  move,stop,
  async close(){if(active)await edge(active,'close').catch(fail)},
  async leave(){if(active)await edge(active,'leave').catch(fail);stop()}
 }
}
