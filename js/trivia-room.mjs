// Firebase owns seats and consent only. Questions and scores stay in Postgres.
export function triviaRoom({update,exit}, categories) {
  const player = (uid,name,team=0) => ({uid,name:String(name||'لاعب').trim().slice(0,18),team,bot:false})
  function changed(s) {
    s.rev++
    s.confirmed={}
    return true
  }
  return {
    gameType:'trivia',gameTitle:'نبض المعرفة',roomCodeLength:6,customTopBar:true,
    createInitialState(uid,name) {
      return {phase:'lobby',rev:1,players:[player(uid,name)],rejected:{},settings:[10,20,0,'all']}
    },
    restoreState(s,ctx) {
      const i=s.players.findIndex(p=>p.uid===ctx.sid)
      if(i>0){s.players.unshift(...s.players.splice(i,1));changed(s)}
      return s
    },
    handleAction(s,a,ctx) {
      const idx=s.players.findIndex(p=>p.uid===a.id)
      if(a.type==='hello') {
        if(idx>=0)return true
        if(s.players.length>=12){s.rejected[a.id]='full';return true}
        delete s.rejected[a.id]
        s.players.push(player(a.id,a.name,s.players.length%(s.settings[2]||1)))
        return changed(s)
      }
      if(idx<0)return false
      if(a.type==='leave'&&a.id!==ctx.hostSid){s.players.splice(idx,1);return changed(s)}
      if(s.rev!==a.rev)return false
      if(a.type==='removeOffline' && a.id===ctx.hostSid && Number.isInteger(a.seat)){
        const target=s.players[a.seat]
        if(!target || target.uid===ctx.hostSid || ctx.isOnline(target.uid))return false
        s.players.splice(a.seat,1)
        return changed(s)
      }
      if(a.type==='team'&&Number.isInteger(a.team)&&a.team>=0&&a.team<s.settings[2]){
        if(a.team===s.players[idx].team)return false
        s.players[idx].team=a.team
        return changed(s)
      }
      if(a.type!=='settings'||a.id!==ctx.hostSid||!Array.isArray(a.settings))return false
      const [count,seconds,teams,category]=a.settings
      if(!Number.isInteger(count)||count<1||count>60||![12,15,20,30].includes(seconds)||
          ![0,2,3,4].includes(teams)||!(category==='all'||categories.some(c=>c.slug===category)))return false
      if(teams!==s.settings[2])s.players.forEach((p,i)=>p.team=i%(teams||1))
      s.settings=[count,seconds,teams,category]
      return changed(s)
    },
    buildBundle(s,ctx) {
      const seats=s.players.map(p=>p.uid)
      const publicState={seats,rev:s.rev,options:[...s.settings,s.players.map(p=>p.team)],
        players:s.players.map(({name,team})=>({name,team,bot:false}))}
      const privateStates={},playersPatch={}
      seats.forEach((uid,i)=>{
        privateStates[uid]={seat:i}
        playersPatch[uid]={name:s.players[i].name,isHost:ctx.hostSid===uid,turnOrder:i}
      })
      for(const [uid,reason] of Object.entries(s.rejected))privateStates[uid]={reason}
      return {publicState,privateStates,playersPatch,metaPatch:{phase:'lobby',round:0},
        timer:ctx.buildTimer({phaseId:'trivia',serverNowMs:ctx.serverNow(),durationMs:0,status:'idle'})}
    },
    onSnapshot(snap,ctx){
      const {players,options,rev,ready,seats}=snap.publicState
      update({phase:'lobby',rev,host:snap.isHost,me:seats.indexOf(snap.sid),code:snap.roomCode,
        players:players.map((p,i)=>({...p,online:ctx.isOnline(seats[i])})),options,ready})
    },
    onLeft:exit
  }
}
