import {readFileSync} from 'node:fs'
const {PGlite}=await import(process.env.PGLITE||'@electric-sql/pglite')
const db=new PGlite()
const q=async (sql,args=[])=> (await db.query(sql,args)).rows
const one=async(sql,args)=>Object.values((await q(sql,args))[0])[0]
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const login=async i=>db.exec(`reset role; set test.sid='${uuid(i)}'; set role authenticated;`)
const admin=()=>db.exec('reset role')
const bind=(i,op='join',rev=0,roster=['a','b'],pro=false,instance='first')=>
 one('select gamiez_bind($1,$2,$2,$3,$3,now()+interval \'50 min\',$4,$5,$6,$7)',
 [instance,uuid(i),'abcdef'[i],op,JSON.stringify(roster),pro,rev])
const state=r=>one('select gamiez_state($1)',[r])
const move=(r,rev,m)=>one('select gamiez_move($1,$2,$3)',[r,rev,JSON.stringify(m)])
const engine=r=>one('select s from gold.rooms where id=$1',[r])
await db.exec(`create role anon;create role authenticated;create role service_role;
create schema auth;create function auth.uid() returns uuid language sql as $$select current_setting('test.sid')::uuid$$;
create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('session_id',current_setting('test.sid'))$$;
create publication supabase_realtime;`)
await db.exec(readFileSync(new URL('../supabase/migrations/202701010001_gold.sql',import.meta.url),'utf8'))
export {db,login,admin,bind,state,move,engine,one,q,uuid}
