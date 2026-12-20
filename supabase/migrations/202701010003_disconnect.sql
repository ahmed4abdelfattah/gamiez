-- Apply after 002. Only the server can ask for a skip. Keep probes private.
begin;
alter table gold.rooms add column probe jsonb;
alter table public.gamiez_changes add column ping bigint;

create or replace function public.gamiez_bind(instance_key text,session_key uuid,account_key uuid,firebase_uid text,
 nickname text,until_at timestamptz,operation text,roster jsonb,pro boolean,expected bigint,lobby_version bigint default 0,title_key text default 'gold',options jsonb default null)
 returns uuid language plpgsql security definer set search_path='' as $$
declare
 approval jsonb:=jsonb_build_array(expected,lobby_version,roster,pro,title_key,options);
 r uuid; s jsonb; people jsonb:='[]'; seat jsonb; u text; nm text; stock jsonb; n int;
begin
 if operation='join' then
  if title_key not in ('gold','moon','liarsbar','atrash','kelma','khalia','aila','huroof','domino','muamara','eqlib7','village','marsad','phase10','phase20','dmaghna-wahda') then raise exception 'unsupported'; end if;
  insert into gold.rooms(instance,title) values(instance_key,title_key) on conflict do nothing;
 end if;
 select id,rooms.s into strict r,s from gold.rooms rooms where instance=instance_key and title=title_key for update;
 if s->>'phase'='cancelled' then raise exception 'closed'; end if;
 if operation='leave' then
  delete from gold.links where session=session_key and uid=firebase_uid and room=r;
  return r;
 end if;
 -- Family and Dial store compact human-only seats without a bot field.
 if s->>'phase'<>'lobby' and not exists(select from jsonb_array_elements(s->'players') p
  where p->>'uid'=firebase_uid and (p->'bot'='false' or
    (title_key in ('aila','dmaghna-wahda') and not p?'bot')))
 then raise exception 'not seated'; end if;
 if s->'players' @> jsonb_build_array(jsonb_build_object('uid',firebase_uid,'removed',true)) then raise exception 'removed';end if;
 if operation='join' then
  insert into gold.links(session,account,uid,room,expires,nickname) values(session_key,account_key,firebase_uid,r,least(until_at,now()+interval '1 hour'),left(nickname,18))
  on conflict(session) do update set room=r,expires=excluded.expires,nickname=excluded.nickname,
    consent=case when gold.links.room=r then gold.links.consent end
   where gold.links.uid=firebase_uid and gold.links.account=account_key;
  if not found then raise exception 'identity conflict'; end if;
  return r;
 end if;
 if expected is distinct from (s->>'rev')::bigint or not exists(select 1 from gold.links
  where session=session_key and account=account_key and uid=firebase_uid and room=r and expires>now())
 then raise exception 'stale'; end if;
 if operation='kick' then
  perform gold.commit_state(r,gold.remove_seat(s,title_key,firebase_uid,options->>'target'));
  return r;
 end if;
 if operation='moderate' and title_key in ('atrash','kelma','khalia','aila','huroof','domino','muamara','eqlib7','village','marsad','phase10','phase20','dmaghna-wahda') and s->>'phase' in ('roles','nominate','voteResult','presCards','chanCards','played','power','powerDone','chaos','peek','clue','guess','reveal','ready','buzz','face','choose','steal','NIGHT','DISCUSSION','VOTING','playing','roundEnd','pick','ask','round','play','answer','talk','vote','result') then
  perform gold.commit_state(r,s||jsonb_build_object('moderator',firebase_uid,'rev',expected+1));
  return r;
 end if;
 if operation='ready' and s->>'phase'='lobby' and roster ? firebase_uid then
  update gold.links set consent=approval,confirmed_at=now() where session=session_key;
  return r;
 end if;
 if operation='again' and s->>'phase'='over' then
  perform gold.commit_state(r,jsonb_build_object('phase','lobby','rev',expected+1)); return r;
 end if;
 n:=jsonb_array_length(roster);
 if operation<>'start' or s->>'phase'<>'lobby' or n not between 2 and (case title_key when 'atrash' then 10 when 'dmaghna-wahda' then 20 when 'domino' then 4 when 'muamara' then 16 when 'eqlib7' then 18 when 'village' then 24 when 'marsad' then 16 when 'phase10' then 8 when 'phase20' then 8 when 'huroof' then 10 when 'aila' then 20 when 'khalia' then 21 when 'kelma' then 8 when 'liarsbar' then 8 else 6 end) or roster->>0 is distinct from firebase_uid
 then raise exception 'illegal'; end if;
 for i in 0..n-1 loop
  u:=roster->>i;
  if u is not null then
   if people @> jsonb_build_array(jsonb_build_object('uid',u)) then raise exception 'duplicate'; end if;
   select l.nickname into nm from gold.links l where l.room=r and l.uid=u and expires>now()
    and (u=firebase_uid or (l.consent=approval and l.confirmed_at>now()-interval '3 minutes')) order by expires desc limit 1;
   if not found then raise exception 'not ready'; end if;
  else nm:='Bot '||(1+(select count(*) from jsonb_array_elements(people) p where p->>'bot'='true')); end if;
  seat:=jsonb_build_object('name',nm,'uid',u,'bot',u is null,'hand','[]'::jsonb,'sets','[]'::jsonb);
  people:=people||seat;
 end loop;
 if title_key='domino' then
  if people @> '[{"bot":true}]' then raise exception 'illegal';end if;
  s:=gold.domino_start(people,options,expected+1);
 elsif title_key='muamara' then
  if people @> '[{"bot":true}]' then raise exception 'illegal';end if;
  s:=gold.council_start(people,options,expected+1);
 elsif title_key='eqlib7' then
  if people @> '[{"bot":true}]' then raise exception 'illegal';end if;
  s:=gold.flip_start(people,options,expected+1);
 elsif title_key='village' then
  s:=gold.village_start(people,options,expected+1);
 elsif title_key='marsad' then
  s:=gold.marsad_start(people,options,expected+1);
 elsif title_key='phase10' then
  if people @> '[{"bot":true}]' then raise exception 'illegal';end if;
  s:=gold.p10_start(people,options,expected+1);
 elsif title_key='phase20' then
  if people @> '[{"bot":true}]' then raise exception 'illegal';end if;
  s:=gold.p20_start(people,options,expected+1);
 elsif title_key='huroof' then
  if people @> '[{"bot":true}]' then raise exception 'illegal';end if;
  s:=gold.letters_start(people,options,expected+1);
 elsif title_key='dmaghna-wahda' then
  if people @> '[{"bot":true}]' then raise exception 'illegal';end if;
  s:=gold.dial_start(people,options,expected+1);
 elsif title_key='aila' then
  if people @> '[{"bot":true}]' then raise exception 'illegal';end if;
  s:=gold.family_start(people,options,expected+1);
 elsif title_key='khalia' then
  if n<3 or people @> '[{"bot":true}]' or options is null or jsonb_array_length(options)<>7
   or options->0 not in ('4','5','6') or options->1 not in ('1','2','3') or jsonb_typeof(options->2)<>'boolean'
   or options->3 not in ('0','1','2','3') or options->4 not in ('0','1','2') or jsonb_typeof(options->5)<>'string'
   or length(options->>5)>24 or jsonb_array_length(options->6)<>n or options#>'{6,0}'<>'null'
   or not ((options->6) @> '[0,1]') or exists(select from jsonb_array_elements((options->6)-0) x where x not in ('0','1'))
  then raise exception 'illegal';end if;
  select jsonb_agg((x-'sets'-'hand')||jsonb_build_object('t',options->6->(j::int-1)) order by j)
   into people from jsonb_array_elements(people) with ordinality f(x,j);
  s:=gold.hive_board(jsonb_build_object('rev',expected+1,'round',1,'players',people,'moderator',firebase_uid,
    'size',options->0,'rounds',options->1,'auto',options->2,'level',options->3,'theme',options->4,'title',options->5,
    'score','[0,0]'::jsonb,'used','{}'::jsonb,'turn',0));
 elsif title_key='kelma' then
  if people @> '[{"bot":true}]' then raise exception 'illegal';end if;
  s:=gold.kelma_start(people,options,expected+1);
 elsif title_key='atrash' then
  if n<3 or people @> '[{"bot":true}]' or options is null or options not in ('3','5','7','10') then raise exception 'illegal';end if;
  select jsonb_agg((x-'sets'-'hand')||'{"score":0}'::jsonb order by j)
   into people from jsonb_array_elements(people) with ordinality f(x,j);
  s:=gold.atrash_round(jsonb_build_object('rev',expected+1,'round',0,'roundSeq',0,'rounds',options,
    'players',people,'moderator',firebase_uid,'deck','[]'::jsonb));
 elsif title_key='liarsbar' then
  if people @> '[{"bot":true}]' or options is null or jsonb_typeof(options)<>'array' or jsonb_array_length(options)<>4
   or not (options->>0 ~ '^[0-3]$' and (options->>1)::int between 20 and 120 and (options->>2)::int between 3 and 10 and (options->>3)::int between 3 and 6)
   or exists(select from jsonb_array_elements(options) item where jsonb_typeof(item)<>'number' or item::text !~ '^[0-9]+$')
  then raise exception 'illegal'; end if;
  select jsonb_agg((x-'sets')||jsonb_build_object('alive',true,'pulls',0,'bullet',gold.pick((options->>2)::int)) order by j)
   into people from jsonb_array_elements(people) with ordinality f(x,j);
  s:=gold.bar_round(jsonb_build_object('gid',gen_random_uuid(),'rev',expected+1,'round',0,'players',people,
    'cfg',jsonb_build_object('devil',options->0,'turn',options->1,'chambers',options->2,'hand',options->3),
    'log','[]'::jsonb,'winner',-1),gold.pick(n));
 elsif title_key='moon' then
  if n<3 or options is null or options not in ('20','25','30') then raise exception 'illegal'; end if;
  select jsonb_agg((x-'sets')||'{"points":0,"hand":["flower","flower","moon","skull"],"shown":[],"stack":[]}'::jsonb order by j)
    into people from jsonb_array_elements(people) with ordinality f(x,j);
  s:=gold.moon_round(jsonb_build_object('rev',expected+1,'round',0,'seconds',options,'starter',0,'players',people,'feed','[]'::jsonb));
 else
 -- Independent cryptographic random keys, one per card. No client-supplied seed.
 select jsonb_agg(c order by gen_random_uuid()) into stock from generate_series(0,107)c where c not in (83,95,106,107);
 s:=jsonb_build_object('phase','play','rev',expected+1,'pro',pro,'players',people,'dealer',0,'stock',stock,
  'turn',1,'used',0,'events','[]'::jsonb,'log','[]'::jsonb,'owed','[]'::jsonb,'duel',null,'blocked',null);
 for j in 1..(case when pro then 6 else 5 end) loop
  for i in 1..n loop s:=gold.draw(s,i%n); end loop;
 end loop;
 s:=gold.emit((s #- '{stock,-1}')||jsonb_build_object('discard',jsonb_build_array(s#>'{stock,-1}'),
  'deadline',gold.ms()+2700+case when (people#>>'{1,bot}')::boolean then 1450 else 35000 end),'deal',1);
 end if;
 update gold.links set consent=null where room=r;
 update gold.rooms set game=gen_random_uuid() where id=r;
 perform gold.commit_state(r,s);
 return r;
end $$;

-- A partial Phase turn resumes after the draw, including its action allowance.
create or replace function gold.p20_finish(s jsonb,again boolean=false) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); i int:=(s->>'turn')::int; j int; resume jsonb; dir int:=(s->>'dir')::int;
begin
 if s#>>'{pending,cost}' is not null then s:=gold.p20_bin(s,s#>>'{pending,cost}');end if;
 s:=s||'{"pending":null}';
 for k in 0..n-1 loop
  j:=(i+n+dir*k)%n;
  if not ps->j?'removed' and ps->j->'hand'='[]' then return gold.p20_end(s,j);end if;
 end loop;
 if not again then
  for k in 1..2*n loop
   i:=(i+n+dir)%n;
   if ps->i?'removed' then continue;end if;
   if ps->i->>'skipped'='true' then
    ps:=jsonb_set(ps,array[i::text,'skipped'],'false');s:=gold.p20_log(s,'⛔ '||(ps->i->>'name')||' ضيّع دوره');
   else ps:=jsonb_set(ps,array[i::text,'protected'],'false');exit;end if;
  end loop;
 end if;
 resume:=ps->i->'resume';
 if resume->'round'=s->'round' then
  return s||resume||jsonb_build_object('players',ps#-array[i::text,'resume'],'turn',i,
   'deadline',gold.ms()+(s#>>'{cfg,turn}')::int*1000);
 end if;
 return s||jsonb_build_object('players',ps,'turn',i,'step','draw','extra',again,'used',false,'deadline',gold.ms()+(s#>>'{cfg,turn}')::int*1000);
end $$;

-- Resolve only public single-seat decisions. Never shorten group voting,
-- secret simultaneous choices, reviews, timers for animations or bot turns.
create function gold.offline_actor(title text,s jsonb) returns int language plpgsql stable as $$
declare ph text:=s->>'phase'; i int;
begin
 if ph in ('lobby','cancelled','over') or s?'review' then return null;end if;
 if title='marsad' and ph='playing' then
  select min(pos-1) into i from jsonb_array_elements(s->'players') with ordinality f(p,pos)
    where p->'team'=s->'current_turn' and p->>'role'=case when s->>'stage'='giving_clue' then 'spymaster' else 'operative' end
    having count(*)=1;
  return i;
 end if;
 return case
  when title='eqlib7' and ph='play' then (s#>>'{wait,p}')::int
  when title in ('phase10','phase20') and ph='play' and s->'pending'='null' then (s->>'turn')::int
  when title='gold' and ph='play' then coalesce((s#>>'{duel,reply}')::int,(s->>'turn')::int)
  when title='moon' and ph in ('build','auction','reveal','loss') then (s->>'turn')::int
  when title in ('kelma','domino','liarsbar','huroof') and ph='play' then (s->>'turn')::int
  when title='aila' and ph in ('face','play','steal') and s#>>'{said,wait}' is distinct from 'true' then (s->>'turn')::int
  when title='khalia' and ph='ask' then (s#>>'{cur,buzz}')::int
  when title='dmaghna-wahda' and ph='clue' then (s->>'leader')::int
  when title='muamara' and ph in ('nominate','presCards','power') then (s->>'pres')::int
  when title='muamara' and ph='chanCards' then (s->>'chan')::int
 end;
end $$;

create function gold.skip_turn(title text,s jsonb,who text) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); i int:=gold.offline_actor(title,s);
 j int; ms bigint:=gold.ms(); rev bigint:=(s->>'rev')::bigint; next_rev bigint:=rev+1;
 timeout jsonb:='{"kind":"expire"}'; due jsonb:=s||'{"deadline":1}'; msg text:='📶 اتخطّى دور '||(ps->i->>'name')||' لانقطاع الاتصال';
begin
 if i is null or ps->i is null or ps->i?'removed' or ps->i->'bot'='true' then raise exception 'illegal';end if;
 if title in ('phase10','phase20') then
  if s->>'step'='act' then
   s:=jsonb_set(s,array['players',i::text,'resume'],jsonb_build_object('round',s->'round','step','act','used',s->'used','extra',s->'extra'));
  end if;
  s:=gold.p20_finish(gold.p20_log(s,msg));
 elsif title='eqlib7' then
  if s#>>'{wait,k}'<>'turn' then return gold.flip_step(due,who,rev,timeout);end if;
  -- Keep the line active. End a complete rotation of absent players once.
  select x into j from generate_series(0,n-1)x where ps->x->>'status'='active' order by (x-i+n-1)%n limit 1;
  if s#>>'{away,rev}' is distinct from rev::text then s:=s||jsonb_build_object('away',jsonb_build_object('first',i));end if;
  s:=gold.flip_event(s,msg,'turn',i);
  if j=(s#>>'{away,first}')::int then
   s:=gold.flip_end((s-'away')||'{"wait":null}');
  else
   s:=jsonb_set(s,'{away,rev}',to_jsonb(next_rev))||jsonb_build_object('turn',j,'wait',jsonb_build_object('p',j,'k','turn'),
    'deadline',case when (s#>>'{cfg,turnSec}')::int>0 then ms+(s#>>'{cfg,turnSec}')::int*1000 else 0 end);
   if s->>'deadline'<>'0' then s:=jsonb_set(s,'{wait,endsAt}',s->'deadline');end if;
  end if;
 elsif title='gold' then
  if s#>>'{duel,reply}' is not null then s:=gold.play(s,'{"kind":"pass","cards":[]}');
  else s:=gold.finish(s,null,true);end if;
  j:=(s->>'turn')::int;
  if j=i and s->>'used'='0' and s->>'phase'='play' then
   -- Nobody else can take this turn. Use the existing endgame discard.
   s:=gold.play(s,gold.move('discard',jsonb_build_array(s->'players'->i->'hand'->0)));
   j:=(s->>'turn')::int;
  end if;
  s:=s||jsonb_build_object('deadline',case when s->>'phase'='over' then 0 when ps->j->'bot'='true' then ms+1450 else ms+35000 end);
 elsif title='domino' then
  s:=s||jsonb_build_object('turn',(i+n+(s->>'dir')::int)%n,'drew',false,'deadline',ms+(s#>>'{cfg,turn}')::int*1000,
   'log',((s->'log')||jsonb_build_array(msg))-(-26));
  if s->'stock'='[]' and (s->>'passes')::int>=n-1 then s:=gold.domino_end(s,-1);end if;
 elsif title='kelma' then
  s:=(s-'reject')||jsonb_build_object('turn',(i+1)%n,'deadline',ms+(s->>'time')::int*1000,'msg',msg,'n',(s->>'n')::int+1);
 elsif title in ('liarsbar','huroof') then
  select x into j from generate_series(0,n-1)x where case when title='huroof' then s->'alive'->x else ps->x->'alive' end='true'
   order by (x-i+n-1)%n limit 1;
  -- Never have a player challenge their own bluff.
  if title='liarsbar' and j=(s#>>'{last,p}')::int then return gold.bar_step(due,who,rev,timeout);end if;
  s:=s||jsonb_build_object('turn',j,'deadline',ms+coalesce(s->>'secs',s#>>'{cfg,turn}')::int*1000);
 elsif title='khalia' then
  s:=jsonb_set(s,'{cur,buzz}','null');
 elsif title='moon' then
  if s->>'phase'<>'build' then return gold.moon_step(due,who,rev,timeout);end if;
  j:=gold.moon_next(ps,i);
  s:=s||jsonb_build_object('turn',j,'deadline',ms+case when ps->j->'bot'='true' then 1750 else (s->>'seconds')::int*1000 end);
 elsif title='aila' then return gold.family_step(due,who,rev,timeout);
 elsif title='muamara' then return gold.council_step(due,who,rev,timeout);
 elsif title='marsad' then return gold.marsad_step(due,who,rev,timeout);
 elsif title='dmaghna-wahda' then return gold.dial_step(due,who,rev,timeout);
 else raise exception 'illegal';end if;
 return s||jsonb_build_object('rev',next_rev);
end $$;

-- The Firebase host can write other players' presence. Ask the affected
-- authenticated session over Realtime before trusting an absence report.
create function public.gamiez_here(r uuid,expected bigint) returns boolean
language plpgsql security definer set search_path='' as $$
declare who text:=gold.identity(r);
begin
 update gold.rooms set probe=null where id=r and probe->>'uid'=who
  and probe->>'rev'=expected::text and s->>'rev'=expected::text;
 return found;
end $$;

create function public.gamiez_offline(instance_key text,title_key text,session_key uuid,account_key uuid,
 firebase_uid text,target_uid text,expected bigint,confirm_skip boolean) returns text
language plpgsql security definer set search_path='' as $$
declare row_ gold.rooms; s jsonb; i int; ms bigint; prior jsonb;
begin
 select * into strict row_ from gold.rooms where instance=instance_key and title=title_key for update;
 s:=row_.s; prior:=row_.probe; ms:=gold.ms();
 if expected is distinct from (s->>'rev')::bigint or firebase_uid=target_uid
  or not exists(select from gold.links where room=row_.id and session=session_key and account=account_key
    and uid=firebase_uid and expires>now())
  or not exists(select from jsonb_array_elements(s->'players')p where p->>'uid'=firebase_uid and not p?'removed' and (p->'bot'='false' or (title_key in ('aila','dmaghna-wahda') and not p?'bot')))
  then return 'changed';end if;
 i:=gold.offline_actor(title_key,s);
 if i is null or s->'players'->i->>'uid' is distinct from target_uid or s->'players'->i->'bot'<>'false'
    or s->'players'->i?'removed' then return 'changed';end if;
 if not confirm_skip then
  update gold.rooms set probe=jsonb_build_object('uid',target_uid,'rev',expected,'at',ms) where id=row_.id;
  update public.gamiez_changes set ping=expected where room=row_.id and rev=expected;
  return 'checking';
 end if;
 if prior->>'uid' is distinct from target_uid or prior->>'rev' is distinct from expected::text
  or ms-(prior->>'at')::bigint not between 5000 and 20000 then return 'changed';end if;
 update gold.rooms set probe=null where id=row_.id;
 perform gold.commit_state(row_.id,gold.skip_turn(title_key,s,firebase_uid));
 return 'skipped';
end $$;
revoke execute on function gold.offline_actor,gold.skip_turn,public.gamiez_here,public.gamiez_offline from public,anon,authenticated;
grant execute on function public.gamiez_here to authenticated;
grant execute on function public.gamiez_offline to service_role;
commit;
