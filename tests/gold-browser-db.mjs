import {createInterface} from 'node:readline'
import {login,admin,bind,state,move} from './gold-db.mjs'
for await(const line of createInterface({input:process.stdin})){
 const [i,op,args]=JSON.parse(line)
 try{
  await admin()
  let data
  if(op==='state'||op==='move'){
   await login(i)
   data=op==='state'?await state(args.r):await move(args.r,args.expected,args.cmd)
  }else data={room:await bind(i,op,args.rev)}
  console.log(JSON.stringify({data}))
 }catch(e){console.log(JSON.stringify({error:{message:e.message}}))}
}
