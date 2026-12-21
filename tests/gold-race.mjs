// Disposable PostgreSQL 17 cluster on a local Unix socket with wal_level=logical.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const {Client}=await import(process.env.PG_DRIVER||'pg')
const host=process.env.GOLD_TEST_SOCKET
assert.ok(host?.startsWith('/') && !host.includes('..'))
const database='gold_test_'+Date.now()
const connect=async db=>{
 const c=new Client({host,database:db,port:5432,user:'postgres'})
 await c.connect()
 return c
}
test('two Postgres connections submit one turn at the same revision',async()=>{
 const setup=await connect('postgres')
 try{
  for(const role of ['anon','authenticated','service_role']){
   if(!(await setup.query('select 1 from pg_roles where rolname=$1',[role])).rowCount)await setup.query('create role '+role)
  }
  await setup.query('create database '+database)
 }finally{await setup.end()}
 const admin=await connect(database),a=await connect(database),b=await connect(database)
 try{
  await admin.query(`create schema auth;
   create function auth.uid() returns uuid language sql as $$select current_setting('test.sid')::uuid$$;
   create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('session_id',current_setting('test.sid'))$$;
   create publication supabase_realtime;`)
  await admin.query(readFileSync(new URL('../supabase/migrations/202701010001_gold.sql',import.meta.url),'utf8'))
  await admin.query(readFileSync(new URL('../supabase/migrations/202701010002_verified.sql',import.meta.url),'utf8'))
  await admin.query(readFileSync(new URL('../supabase/migrations/202701010003_disconnect.sql',import.meta.url),'utf8'))
  await admin.query(readFileSync(new URL('../supabase/migrations/202701010004_presence_grace.sql',import.meta.url),'utf8'))
  const sid=i=>'00000000-0000-4000-8000-00000000000'+i
  const bind=async(i,op)=>(await admin.query(`select gamiez_bind('race',$1,$1,$2,$2,now()+interval '1 hour',$3,'["a","b"]',false,0) as id`,[sid(i),'ab'[i],op])).rows[0].id
  const room=await bind(0,'join')
  await bind(1,'join');await bind(1,'ready');await bind(0,'start')
  for(const c of [a,b])await c.query(`set test.sid='${sid(1)}'; set role authenticated`)
  const cmd=(await a.query("select gamiez_state($1)#>'{options,0}' cmd",[room])).rows[0].cmd
  const act=c=>c.query('select gamiez_move($1,1,$2)',[room,cmd])
  await admin.query('begin')
  await admin.query('select from gold.rooms where id=$1 for update',[room])
  const results=Promise.allSettled([act(a),act(b)])
  await admin.query("select pg_sleep(0.05)")
  await admin.query('commit')
  const settled=await results
  assert.equal(settled.filter(x=>x.status==='fulfilled').length,1)
  assert.equal(settled.find(x=>x.status==='rejected').reason.message,'stale')
  assert.equal((await admin.query("select s->>'rev' rev from gold.rooms")).rows[0].rev,'2')
 }finally{await Promise.all([admin.end(),a.end(),b.end()])}
})
