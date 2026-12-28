import {createInterface} from 'node:readline'
import {readFileSync} from 'node:fs'
import {db,login,admin,bind,state,move,one,uuid} from './gold-db.mjs'
await db.exec(readFileSync('supabase/migrations/202701010002_verified.sql','utf8'))
await db.exec(readFileSync('supabase/migrations/202701010003_disconnect.sql','utf8'))
await db.exec(readFileSync('supabase/migrations/202701010004_presence_grace.sql','utf8'))
for(const file of ['202701010005_trivia','202701010006_trivia_bank'])await db.exec(readFileSync(new URL('../supabase/migrations/'+file+'.sql',import.meta.url),'utf8'))
// SQL-only browser fixtures. Rearrange the existing physical deck after the
// verified start, never exposing a test seed or override in production RPCs.
async function arrangePhase20(room){
 const s=await one('select s from gold.rooms where id=$1',[room])
 const all=[...s.players.flatMap(p=>p.hand),...s.discard,...s.stock]
 const first=s.players.length===8
  ?{0:'X:steal:1',1:'X:genie:1',2:'X:swap:1',3:'X:disguise:1',10:'X:shield:1',20:'X:steal:2',30:'X:shield:2',40:'X:chaos:1'}
  :s.cfg.range?['r1a','r1b','g1a','r2a','r2b','g2a','r3a','r3b','r4a','r5a']
  :Object.fromEntries(Array.from({length:10},(_,i)=>[i,'r'+(1+(i>>1))+'ab'[i%2]]))
 const rest=all.filter(c=>!Object.values(first).includes(c)).sort()
 const deck=all.map((_,i)=>first[i]??rest.shift())
 if(new Set(deck).size!==all.length||deck.includes(undefined))throw Error('bad fixture')
 for(const p of s.players)p.hand=deck.splice(0,10)
 s.discard=deck.splice(deck.findIndex(c=>/^[rbgy]/.test(c)),1)
 s.stock=deck
 await one('update gold.rooms set s=$2 where id=$1 returning id',[room,JSON.stringify(s)])
}
for await(const line of createInterface({input:process.stdin})){
 const [i,op,args]=JSON.parse(line)
 try{
  await admin()
  let data
  if(op==='offline'){
   data={status:await one("select gamiez_offline($1,$2,$3,$3,$4,$5,$6,$7)",
    [args.code+'-'+args.instance,process.argv[2],uuid(i),args.user,args.selection.target,args.rev,args.selection.confirm])}
  }else if(op==='here'){
   await login(i)
   data=await one("select gamiez_here($1,$2)",[args.r,args.expected])
  }else if(op==='state'||op==='move'){
   await login(i)
   data=op==='state'?await state(args.r):await move(args.r,args.expected,args.cmd)
  }else if(['trivia','eqlib7','marsad','village','phase20','phase10'].includes(process.argv[2])){
   const [roster,options]=op==='kick'?[[],args.selection]:(args.selection??[[],null])
   const room=await one("select gamiez_bind($1,$2,$2,$3,$3,now()+interval '45 min',$4,$5,false,$6,$7,$9,$8)",
    [args.code+'-'+args.instance,uuid(i),args.user,op,JSON.stringify(roster),args.rev,args.version??0,JSON.stringify(options),process.argv[2]])
   if(op==='start'&&process.argv[2].startsWith('phase'))await arrangePhase20(room)
   data={room}
  }else if(process.argv[2]!=='gold'){
   const title=process.argv[2]
   const options={eqlib7:args.selection?.[1]??null,muamara:args.selection?.[1]??[],domino:[100,'until',false,45],huroof:args.selection?.[1]??[], 'dmaghna-wahda':[0,1,0],aila:["auto",20,[0,1],[-1,-1]],moon:25,liarsbar:[0,45,6,5],atrash:5,kelma:[30,true],khalia:[5,2,true,0,0,'خلية الحروف',[null,0,1]]}[title]
   const roster=title==='muamara'?[...'abcde']:['eqlib7','huroof','domino','aila','kelma','liarsbar'].includes(title)?['a','b']:['a','b','c']
   if(args.selection&&JSON.stringify(args.selection[1])!==JSON.stringify(options))throw Error('settings mismatch')
   data={room:await one("select gamiez_bind($1,$2,$2,$3,$3,now()+interval '45 min',$4,$5,false,$6,1,$1,$7)",
    [title,uuid(i),'abcde'[i],op,JSON.stringify(roster),args.rev,JSON.stringify(options)])}
  }else data={room:await bind(i,op,args.rev)}
  console.log(JSON.stringify({data}))
 }catch(e){console.log(JSON.stringify({error:{message:e.message}}))}
}
