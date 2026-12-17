// Seats are numbered counterclockwise, starting with the dealer.
export const values = [5,5,10,10,15,15,20,20,30,35,25,50]
export const type = id => id % 12
const wild = id => type(id) >= 10
const value = id => values[type(id)]
const top = player => player.sets.at(-1)?.[0]
const sorted = cards => cards.sort((a,b) => Number(wild(a))-Number(wild(b)))
const seat = (uid,name,bot=false) => ({uid,name,bot,sets:[],hand:[]})
const check = (ok,code='illegal') => { if (!ok) throw new Error(code) }

export function create(uid,name,pro=false) {
  return {phase:'lobby',pro,players:[seat(uid,name)],rev:0,log:[],events:[],dealer:0}
}

function shuffledDeck() {
  // Nine of each asset, eight silver and six gold. IDs stay unique.
  const deck = Array.from({length:108},(_,i)=>i).filter(i=>![83,95,106,107].includes(i))
  for(let i=deck.length-1;i>0;i--){
    const j=Math.floor(crypto.getRandomValues(new Uint32Array(1))[0]/2**32*(i+1))
    ;[deck[i],deck[j]]=[deck[j],deck[i]]
  }
  return deck
}

function emit(s,kind,by,cards=[],target=null) {
  const event={kind,by,cards,target}
  s.events.push(event)
  s.log=[event,...s.log].slice(0,16)
}

function begin(s) {
  s.players.forEach(p=>{ p.hand=[]; p.sets=[] })
  Object.assign(s,{phase:'play',stock:shuffledDeck(),discard:[],log:[],duel:null,
    turn:(s.dealer+1)%s.players.length,used:0,blocked:null,owed:[]})
  for(let n=0;n<(s.pro?6:5);n++)
    for(let i=0;i<s.players.length;i++)
      s.players[(s.turn+i)%s.players.length].hand.push(s.stock.pop())
  s.discard.push(s.stock.pop())
  emit(s,'deal',s.turn)
}

export const actor = s => s.duel?.reply ?? s.turn
const fits = (card,asset) => wild(card) || type(card)===type(asset)
function replies(s) {
  const d=s.duel
  const cards=s.players[d.reply].hand.filter(c=>fits(c,d.pot[0]))
  if(!d.double) return cards.map(c=>[c])
  const ordinary=cards.filter(c=>type(c)!==11)
  return [...cards.filter(c=>type(c)===11).map(c=>[c]),
    ...ordinary.flatMap((a,i)=>ordinary.slice(i+1).map(b=>[a,b]))]
}

// The same list drives clickable controls, bots and authoritative validation.
export function moves(s) {
  const options=[]
  const add=(kind,cards=[],target=null)=>options.push({kind,cards,target})
  if(s.phase!=='play') return options
  if(s.duel){
    replies(s).forEach(cards=>add('counter',cards))
    add('pass')
    return options
  }
  const p=s.players[s.turn], pile=s.discard.at(-1)
  for(const [i,c] of p.hand.entries()){
    for(const b of p.hand.slice(i+1)){
      if(!(wild(c)&&wild(b)) && (wild(c)||fits(b,c))) add('pair',[c,b])
    }
    if(!wild(c) && pile!=null && fits(pile,c)) add('take',[c])
    if(s.pro && !wild(c) && type(c)===type(top(p))) add('upgrade',[c])
    if(p.sets.length) s.players.forEach((other,j)=>{
      if(j!==s.turn && j!==s.blocked && other.sets.length>1 && fits(c,top(other))) add('raid',[c],j)
    })
    add('discard',[c])
  }
  if(s.used) add('end')
  return options
}

function refill(s,i) {
  const p=s.players[i]
  while(s.stock.length && p.hand.length<(s.pro?6:5)) p.hand.push(s.stock.pop())
}

function finishAction(s,defender=null,early=false) {
  const p=s.players[s.turn]
  if(defender!==null) s.owed.push(defender)
  if(!early && s.pro && !s.used && p.hand.length){ s.used=1; return }
  refill(s,s.turn)
  for(const i of s.owed) refill(s,i)
  s.owed=[]
  s.used=0
  s.blocked=null
  if(s.players.every(p=>!p.hand.length)){
    s.phase='over'
    emit(s,'over',s.turn)
    return
  }
  do { s.turn=(s.turn+1)%s.players.length } while(!s.players[s.turn].hand.length)
}

function resolve(s) {
  const d=s.duel
  const winner=d.reply===s.turn?d.target:s.turn
  s.players[winner].sets.push(sorted(d.pot))
  emit(s,'claim',winner,[d.pot[0]],d.target)
  if(winner!==s.turn) s.blocked=d.target
  s.duel=null
  finishAction(s,d.target)
}

function play(s,m) {
  const {kind,cards,target}=m, by=actor(s), p=s.players[by]
  p.hand=p.hand.filter(c=>!cards.includes(c))
  emit(s,kind,by,cards,target)
  if(kind==='pass') return resolve(s)
  if(kind==='raid' || kind==='counter'){
    if(kind==='raid') s.duel={target,pot:s.players[target].sets.pop(),reply:target}
    else s.duel.reply=by===s.turn?s.duel.target:s.turn
    s.duel.pot.push(...cards)
    s.duel.double=s.pro && !s.duel.double && type(cards[0])===11
    if(!replies(s).length) resolve(s)
    return
  }
  if(kind==='discard'){
    s.discard.push(cards[0])
    if(s.pro && !s.used && s.stock.length) p.hand.push(s.stock.pop())
  }
  if(kind==='pair') p.sets.push(sorted([...cards]))
  if(kind==='take') p.sets.push(sorted([cards[0],s.discard.pop()]))
  if(kind==='upgrade') p.sets.at(-1).push(cards[0])
  finishAction(s,null,kind==='end')
}

function choose(s) {
  const legal=moves(s)
  const priority={counter:6,raid:5,pair:4,take:4,upgrade:3,discard:2,end:1,pass:0}
  const score=m=>priority[m.kind]*100 - (m.kind==='discard'?value(m.cards[0]):0)
  return legal.reduce((a,b)=>score(a)>=score(b)?a:b)
}

export function step(s,uid,cmd,now=Date.now()){
  const i=s.players.findIndex(p=>p.uid===uid)
  const kind=cmd.kind
  if(kind==='join' && i>=0) return s
  if(kind!=='join') check(cmd.rev===s.rev,'stale')
  s.events=[]
  if(kind==='join'){
    check(s.phase==='lobby','started')
    check(s.players.length<6,'full')
    s.players.push(seat(uid,cmd.name))
  } else if(s.phase==='lobby'){
    if(kind==='leave'){
      check(i>=0)
      s.players.splice(i,1)
      s.players.sort((a,b)=>Number(a.bot)-Number(b.bot))
    } else {
      check(i===0)
      if(kind==='mode') s.pro=!s.pro
      else if(kind==='bot' && s.players.length<6) {
        const n=s.players.filter(p=>p.bot).length+1
        s.players.push(seat('bot:'+n,'Bot '+n,true))
      } else if(kind==='remove' && s.players.some(p=>p.bot)) s.players.splice(s.players.findLastIndex(p=>p.bot),1)
      else if(kind==='start' && s.players.length>=2) begin(s)
      else check(false)
    }
  } else if(s.phase==='over'){
    check(i===0 && kind==='again')
    s.phase='lobby'
    s.dealer=0
    s.players.forEach(p=>{p.sets=[];p.hand=[]})
    s.log=[]
  } else {
    const current=actor(s)
    let action
    if(uid===null){
      check(now>=s.deadline)
      action=s.players[current].bot?choose(s):moves(s).find(m=>m.kind===(s.duel?'pass':s.used?'end':'discard'))
    } else {
      check(i===current && !s.players[i].bot)
      check(now<s.deadline,'stale')
      action=moves(s).find(m=>m.kind===kind && m.target===(cmd.target??null) &&
        m.cards.length===(cmd.cards?.length??0) && m.cards.every(c=>cmd.cards.includes(c)))
    }
    check(action)
    play(s,action)
  }
  s.rev++
  s.deadline=s.phase==='play'?now+(kind==='start'?2700:0)+
    (s.players[actor(s)].bot?1450:s.duel?20000:35000):0
  return s
}

export function view(s,uid){
  const me=s.players.findIndex(p=>p.uid===uid)
  check(me>=0,'missing')
  const players=s.players.map(({name,bot,hand,sets})=>{
    const row={name,bot,count:hand.length,sets:sets.map(set=>({face:set[0],size:set.length}))}
    if(s.phase==='over'){
      const cards=sets.flat()
      row.tally=values.map((_,i)=>cards.filter(c=>type(c)===i).length)
      row.total=cards.reduce((sum,c)=>sum+value(c),0)
    }
    return row
  })
  const {phase,rev,pro,turn,used,deadline,log,events,duel,dealer}=s
  return {phase,rev,pro,players,me,turn,used,deadline,log,events,dealer,
    hand:s.players[me].hand,stock:s.stock?.length??0,discard:s.discard?.at(-1)??null,
    active:actor(s),options:actor(s)===me?moves(s):[],
    duel:duel && {target:duel.target,face:duel.pot[0],size:duel.pot.length,double:duel.double}}
}
