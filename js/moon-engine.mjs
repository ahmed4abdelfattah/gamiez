// Shared deterministic transitions apart from secret shuffles and bot choices.
const check = (ok, reason='illegal') => { if(!ok) throw Error(reason) }
const random = n => Math.floor(crypto.getRandomValues(new Uint32Array(1))[0]*n/2**32)
const player = (uid,name) => ({uid,name,bot:uid===null,points:0,hand:['flower','flower','moon','skull'],stack:[],shown:[]})
export const total = s => s.players.reduce((n,p)=>n+p.stack.length,0)
export function create(uid,name,seconds){
  check([20,25,30].includes(seconds))
  return {players:[player(uid,name)],seconds,phase:'lobby',rev:0,round:0,feed:[],deadline:0,turn:0,starter:0,bid:0,light:0}
}
function next(s,i,eligible){
  for(let k=1;k<=s.players.length;k++){
    const j=(i+k)%s.players.length
    if(eligible(s.players[j])) return j
  }
  throw Error('empty rotation')
}
const alive=p=>p.hand.length+p.stack.length>0
function start(s){
  for(const p of s.players){
    p.hand.push(...p.stack,...p.shown)
    p.stack=[];p.shown=[];p.passed=false;p.loss=null
  }
  if(!alive(s.players[s.starter])) s.starter=next(s,s.starter,alive)
  Object.assign(s,{round:s.round+1,phase:'open',turn:s.starter,bid:0,leader:null,light:0})
}
function log(s,text){ s.feed=[text,...s.feed].slice(0,5) }
function finish(s,winner){
  s.phase=winner===undefined?'pause':'over'
  s.winner=winner??null
  if(s.phase==='over') log(s,'فاز '+s.players[winner].name+' بالمباراة')
}
function reveal(s,i,target){
  const me=s.players[i], owner=s.players[target]
  check(Number.isInteger(target) && owner?.stack.length && (target===i || !me.stack.length))
  const face=owner.stack.pop()
  owner.shown.push(face)
  s.event={type:'flip',target,face}
  if(face==='skull'){
    log(s,'ظهرت جمجمة '+owner.name)
    me.hand.push(...me.stack,...me.shown)
    me.stack=[];me.shown=[]
    for(let k=me.hand.length-1;k>0;k--){
      const j=random(k+1)
      ;[me.hand[k],me.hand[j]]=[me.hand[j],me.hand[k]]
    }
    s.phase='loss';s.turn=s.starter=target
  } else {
    s.light+=face==='moon'?2:1
    if(s.light>=s.bid){
      const gain=s.bid>=4?2:1
      me.points+=gain
      s.starter=i
      log(s,me.name+' ربح '+(gain===2?'ختمين':'ختمًا'))
      finish(s,me.points>=3?i:undefined)
    }
  }
}
function act(s,i,{kind,index,n,target}){
  const p=s.players[i]
  const opening=s.phase==='open'
  check(opening ? p.hand.length && !p.stack.length : s.turn===i)
  if(kind==='place' && (opening || s.phase==='build')){
    check(Number.isInteger(index) && p.hand[index])
    p.stack.push(...p.hand.splice(index,1))
    s.event={type:'place',target:i}
    if(!opening) s.turn=next(s,i,alive)
    else if(s.players.every(q=>!q.hand.length || q.stack.length)) s.phase='build'
  } else if(kind==='bid' && ['build','auction'].includes(s.phase)){
    check(Number.isInteger(n) && n>s.bid && n<=total(s))
    s.bid=n;s.leader=i;s.phase='auction';s.event={type:'bid'}
    log(s,p.name+' راهن على '+n)
  } else if(kind==='pass' && s.phase==='auction'){
    p.passed=true;s.event={type:'pass'}
    log(s,p.name+' انسحب')
  } else if(kind==='flip' && s.phase==='reveal'){
    reveal(s,i,target)
  } else if(kind==='destroy' && s.phase==='loss'){
    const loser=s.players[s.leader]
    check(Number.isInteger(index) && loser.hand[index])
    loser.loss=loser.hand.splice(index,1)[0]
    s.event={type:'destroy',target:s.leader}
    log(s,loser.name+(loser.hand.length?' فقد قرصًا':' تم إقصاؤه'))
    const survivors=s.players.filter(q=>q.hand.length+q.stack.length+q.shown.length)
    finish(s,survivors.length===1?s.players.indexOf(survivors[0]):undefined)
  } else check(false)
  if(s.phase==='auction'){
    s.turn=next(s,i,q=>alive(q)&&!q.passed)
    if(s.turn===s.leader || s.bid===total(s)){
      s.turn=s.leader;s.phase='reveal'
    }
  }
}
function auto(s){
  if(s.phase==='pause') return start(s)
  if(s.phase==='open'){
    s.players.forEach((p,i)=>{
      if(!p.stack.length && p.hand.length && (!s.botsDue || p.bot))
        act(s,i,{kind:'place',index:random(p.hand.length)})
    })
    s.botsDue=0
    return
  }
  const i=s.turn,p=s.players[i],size=total(s)
  if(s.phase==='loss') return act(s,i,{kind:'destroy',index:random(s.players[s.leader].hand.length)})
  if(s.phase==='reveal'){
    const options=s.players.flatMap((q,j)=>q.stack.length?[j]:[])
    return act(s,i,{kind:'flip',target:p.stack.length?i:options[random(options.length)]})
  }
  if(s.phase==='auction' && (!p.bot || s.bid>=4 || random(3)===0)) return act(s,i,{kind:'pass'})
  if(s.phase==='build' && p.bot && p.hand.length && random(2))
    return act(s,i,{kind:'place',index:random(p.hand.length)})
  act(s,i,{kind:'bid',n:Math.min(size,s.bid+1+(p.bot?random(2):0))})
}
export const due=s=>s.botsDue||s.deadline
export function move(s,uid,c,now){
  const i=s.players.findIndex(p=>p.uid===uid)
  const before=s.phase
  if(c.kind==='join' && i>=0 && uid!==null) return s
  if(c.kind!=='join') check(c.rev===s.rev,'stale')
  s.event=null
  if(c.kind==='join'){
    check(uid!==null && before==='lobby','started')
    check(s.players.length<6,'full')
    s.players.push(player(uid,c.name))
  } else if(uid===null){
    check(c.kind==='tick' && due(s) && now>=due(s))
    auto(s)
  } else {
    check(i>=0,'missing')
    if(before==='lobby'){
      if(c.kind==='leave') s.players.splice(i,1)
      else {
        check(i===0)
        if(c.kind==='bot' && s.players.length<6) s.players.push(player(null,['ورد','نور','شمس','نخلة','بدر'][s.players.filter(p=>p.bot).length]))
        else if(c.kind==='remove' && s.players.some(p=>p.bot)) s.players.splice(s.players.findLastIndex(p=>p.bot),1)
        else if(c.kind==='start' && s.players.length>=3) start(s)
        else check(false)
      }
      s.players.sort((a,b)=>Number(a.bot)-Number(b.bot))
    } else if(before==='over' && c.kind==='again' && i===0){
      s.players=s.players.map(p=>player(p.uid,p.name))
      s.round=0;s.starter=0;s.winner=null;s.feed=[]
      start(s)
    } else {
      check(now<s.deadline,'stale')
      act(s,i,c)
    }
  }
  if(s.phase==='open'){
    if(before!=='open'){
      s.deadline=now+s.seconds*1000
      s.botsDue=s.players.some(p=>p.bot && p.hand.length)?now+950:0
    }
  } else {
    s.botsDue=0
    s.deadline=['over','lobby'].includes(s.phase)?0:now+(s.phase==='pause'?4200:
      s.players[s.turn].bot?(s.phase==='loss'?2600:1750):s.seconds*1000)
  }
  s.rev++
  return s
}

// Allowlist every wire field. In particular, never send inventory order, user IDs,
// the index played, or a loss identity to anyone other than the losing player.
export function project(s,uid){
  const me=s.players.findIndex(p=>p.uid===uid && !p.bot)
  check(me>=0,'missing')
  const {phase,round,deadline,rev,turn,leader,bid,light,feed,event,winner,seconds}=s
  const players=s.players.map(p=>({name:p.name,bot:p.bot,points:p.points,count:p.stack.length,
    shown:p.shown,passed:p.passed,left:p.hand.length+p.stack.length+p.shown.length}))
  return {me,phase,round,deadline,rev,turn,leader,bid,light,feed,event,winner,seconds,players,
    hand:s.players[me].hand,loss:s.players[me].loss,
    choices:phase==='loss' && turn===me?s.players[leader].hand.length:0}
}
