import {create, step, view} from './gold-engine.mjs'

const controls = new Set(['start','mode','bot','remove','again'])
const moves = new Set(['pair','take','upgrade','discard','raid','counter','pass','end'])

// Only change seating in the lobby. During play the dealer, current turn,
// duel and refill queue all refer to fixed seat indexes, even after failover.
function seatHost(s, uid) {
  const index = s.players.findIndex(p => p.uid === uid)
  if (s.phase === 'lobby' && index > 0) {
    s.players.unshift(...s.players.splice(index,1))
    s.rev++
  }
}

export function goldRoom({update, exit, error}) {
  return {
    gameType: 'gold', gameTitle: 'دار الدهب', roomCodeLength: 6,
    customTopBar: true, tickMs: 250,
    createInitialState(uid,name) {
      return {...create(uid,name), rejected:{}}
    },
    restoreState(s,ctx) {
      seatHost(s,ctx.sid)
      return s
    },
    handleAction(s,a,ctx) {
      const uid=a.id
      const current=s.players.find(p=>p.uid===uid && !p.bot)
      if (a.type==='hello') {
        if (current) return true
        if (s.phase!=='lobby' || s.players.length>=6) {
          s.rejected[uid]=s.phase==='lobby'?'full':'started'
          return true
        }
        delete s.rejected[uid]
        step(s,uid,{kind:'join',name:String(a.name||'Player').trim().slice(0,18)||'Player'},ctx.serverNow())
        return true
      }
      if (!current) return false
      if (a.type==='leave') {
        if (s.phase!=='lobby' || uid===ctx.hostSid) return false
        step(s,uid,{kind:'leave',rev:s.rev},ctx.serverNow())
        return true
      }
      if (a.type!=='gold' || a.rev!==s.rev) return false
      const admin=controls.has(a.kind)
      if (admin ? uid!==ctx.hostSid : !moves.has(a.kind)) return false
      // The shared rules engine expects seat zero for lobby and rematch controls.
      // All card moves use the sender assigned by the bridge, never a payload UID.
      const previousEvents=s.events
      try {
        const cards=a.cards??[]
        if (!Array.isArray(cards) || cards.length>2 || !cards.every(Number.isInteger)) return false
        step(s,admin?s.players[0].uid:uid,{kind:a.kind,cards,target:a.target,rev:a.rev},ctx.serverNow())
        if (a.kind==='again') seatHost(s,ctx.hostSid)
        return true
      } catch (err) {
        // step starts a fresh animation list before checking legality.
        s.events=previousEvents
        if (err.message!=='illegal' && err.message!=='stale') throw err
        return false
      }
    },
    onTick(s,ctx) {
      if (s.phase!=='play' || !ctx.isOnline(ctx.sid) || ctx.serverNow()<s.deadline) return false
      step(s,null,{kind:'tick',rev:s.rev},ctx.serverNow())
      return true
    },
    buildBundle(s,ctx) {
      const privateStates={}
      const playersPatch={}
      let publicState
      for (const [index,p] of s.players.entries()) {
        if (p.bot) continue
        const {hand,me,options,...table}=view(s,p.uid)
        publicState ??= table
        privateStates[p.uid]={rev:s.rev,hand,me,options}
        playersPatch[p.uid]={name:p.name,isHost:p.uid===ctx.hostSid,turnOrder:index,
          score:table.players[index].total??0,status:s.phase==='play'?'alive':'ready'}
      }
      for (const [uid,reason] of Object.entries(s.rejected)) privateStates[uid]={reason}
      publicState.seats=s.players.map(p=>p.bot?null:p.uid)
      const now=ctx.serverNow()
      const timer=ctx.buildTimer({phaseId:'gold_'+s.rev,serverNowMs:now,
        durationMs:Math.max(0,s.deadline-now),status:s.phase==='play'?'running':'idle'})
      return {publicState,privateStates,playersPatch,timer,metaPatch:{phase:s.phase,round:s.rev}}
    },
    onSnapshot(snap,ctx) {
      const priv=snap.privateState, pub=snap.publicState
      if (priv?.reason) { error(priv.reason); return }
      // Public and private listeners can deliver either side of a commit first.
      if (!pub?.seats || priv?.rev!==pub.rev || pub.seats[priv.me]!==snap.sid) return
      const players=pub.players.map((p,i)=>({...p,online:p.bot||ctx.isOnline(pub.seats[i])}))
      update({...pub,...priv,players,host:snap.isHost,code:snap.roomCode,now:ctx.serverNow()})
    },
    onLeft:exit,
    onRoomClosed:()=>{ exit(); error('missing') }
  }
}
