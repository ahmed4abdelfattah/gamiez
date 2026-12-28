-- v37. Apply after 004 and before enabling the trivia client.
begin;
create table gold.trivia_bank (
 id text primary key, category text not null, prompt jsonb not null,
 correct int not null check(correct between 0 and 3), explanation text not null
);
alter table gold.trivia_bank enable row level security;
revoke all on gold.trivia_bank from public, anon, authenticated;

create function gold.trivia_question(s jsonb) returns jsonb language plpgsql set search_path='' as $$
declare q gold.trivia_bank; positions int[]; t bigint:=gold.ms();
begin
 select * into strict q from gold.trivia_bank where id=s->'deck'->>(s->>'index')::int;
 select array_agg(i order by gen_random_uuid()) into positions from generate_series(0,3) i;
 return s||jsonb_build_object('phase','ask','answers','{}'::jsonb,'deadline',t+(s->>'seconds')::int*1000,
 'correct',array_position(positions,q.correct)-1,'explanation',q.explanation,
 'question',q.prompt||jsonb_build_object('options',(select jsonb_agg(q.prompt->'options'->i order by ord)
 from unnest(positions) with ordinality u(i,ord))));
end $$;

create function gold.trivia_start(ps jsonb,opts jsonb,revision bigint) returns jsonb language plpgsql set search_path='' as $$
declare n int:=jsonb_array_length(ps); amount int:=(opts->>0)::int; seconds int:=(opts->>1)::int;
 groups int:=(opts->>2)::int; category_key text:=opts->>3; assignments jsonb:=opts->4;
 deck jsonb; team int; people jsonb:='[]';
begin
 if (jsonb_typeof(opts)='array' and jsonb_array_length(opts)=5 and n between 2 and 12
 and not ps @> '[{"bot":true}]' and amount between 1 and 60 and seconds in (12,15,20,30)
 and (groups=0 or groups between 2 and least(n,4)) and category_key is not null
 and jsonb_typeof(assignments)='array' and jsonb_array_length(assignments)=n
 and opts=jsonb_build_array(amount,seconds,groups,category_key,assignments)) is not true then raise exception 'illegal';end if;
 for i in 0..n-1 loop
  team:=case when groups=0 then i else (assignments->>i)::int end;
  if (team between 0 and coalesce(nullif(groups,0),n)-1
    and assignments->i=to_jsonb(case when groups=0 then 0 else team end)) is not true then raise exception 'illegal';end if;
  people:=people||jsonb_build_object('uid',ps->i->'uid','name',ps->i->'name','bot',false,'team',team,'score',0,'streak',0);
 end loop;
 if (select count(distinct p->>'team') from jsonb_array_elements(people)p)<>coalesce(nullif(groups,0),n) then raise exception 'teams';end if;
 -- Draw one direction of each fact before its reverse.
 select jsonb_agg(id order by pass,shuffle) into deck from (
  select id,row_number() over(partition by explanation order by gen_random_uuid()) pass,gen_random_uuid() shuffle
  from gold.trivia_bank where category_key='all' or category=category_key
  order by pass,shuffle limit amount) pool;
 if jsonb_array_length(deck) is distinct from amount then raise exception 'category';end if;
 return gold.trivia_question(jsonb_build_object('players',people,'rev',revision,'groups',groups,
 'seconds',seconds,'index',0,'count',amount,'deck',deck,'winners','[]'::jsonb));
end $$;

create function gold.trivia_view(s jsonb,who text) returns jsonb language plpgsql set search_path='' as $$
declare me int; ps jsonb; reveal boolean:=s->>'phase' in ('reveal','over');
begin
 select ord-1 into strict me from jsonb_array_elements(s->'players') with ordinality t(p,ord) where p->>'uid'=who;
 select jsonb_agg(p-'uid' order by ord) into ps from jsonb_array_elements(s->'players') with ordinality t(p,ord);
 return jsonb_build_object('me',me,'players',ps,'rev',s->'rev','phase',s->'phase','now',gold.ms(),
  'question',s->'question','index',s->'index','count',s->'count','groups',s->'groups','deadline',s->'deadline',
  'mine',s->'answers'->(me::text)->'choice','winners',s->'winners','scores',s->'scores')
  ||case when reveal then jsonb_build_object('correct',s->'correct','explanation',s->'explanation') else '{}'::jsonb end;
end $$;

create function gold.trivia_move(r uuid,expected bigint,cmd jsonb) returns jsonb language plpgsql set search_path='' as $$
<<locked>>
declare s jsonb; who text:=gold.identity(r); me int; t bigint; choice int; p jsonb; a jsonb;
 ps jsonb:='[]'; n int; streak int; pts int; scores jsonb; final boolean; winners jsonb:='[]';
begin
 select rooms.s into strict s from gold.rooms rooms where id=r and title='trivia' for update;
 t:=gold.ms();
 if who is null or not exists(select from jsonb_array_elements(s->'players') x where x->>'uid'=who) then raise exception 'not seated'; end if;
 if expected is distinct from (s->>'rev')::bigint then raise exception 'stale';end if;
 select ord-1 into strict me from jsonb_array_elements(s->'players') with ordinality x(p1,ord) where p1->>'uid'=who;
 n:=jsonb_array_length(s->'players');
 if cmd='{"kind":"expire"}' and t>=(s->>'deadline')::bigint and s->>'phase' in ('ask','reveal') then
  if s->>'phase'='reveal' then
   s:=gold.trivia_question(s||jsonb_build_object('index',(s->>'index')::int+1,'rev',expected+1));
   perform gold.commit_state(r,s); return gold.trivia_view(s,who);
  end if;
 elsif s->>'phase'='ask' and t<(s->>'deadline')::bigint and not ((s->'answers') ? me::text)
  and cmd->>'kind'='answer' and cmd->'index' in ('0','1','2','3') and cmd=jsonb_build_object('kind','answer','index',cmd->'index') then
  choice:=(cmd->>'index')::int;
  s:=jsonb_set(s,array['answers',me::text],jsonb_build_object('choice',choice,
    'speed',round(50.0*((s->>'deadline')::bigint-t)/((s->>'seconds')::int*1000))));
  -- Keep individual locks private. All concurrent responses use one question revision.
  if (select count(*) from jsonb_object_keys(s->'answers'))<n then
   update gold.rooms set s=locked.s,touched=now() where id=r;
   return gold.trivia_view(s,who);
  end if;
 else raise exception 'illegal'; end if;
 for i in 0..n-1 loop
  p:=s->'players'->i; a:=s->'answers'->(i::text);
  streak:=0; pts:=0;
  if a->'choice'=s->'correct' then
   streak:=(p->>'streak')::int+1;
   pts:=100+(a->>'speed')::int+least(3,streak-1)*20;
  end if;
  ps:=ps||(p||jsonb_build_object('score',(p->>'score')::int+pts,'streak',streak));
 end loop;
 select jsonb_agg(round(avgscore,2) order by team_id),jsonb_agg(team_id order by team_id) filter(where pos=1)
 into scores,winners from (select (v->>'team')::int team_id,avg((v->>'score')::int) avgscore,
 dense_rank() over(order by avg((v->>'score')::int) desc) pos from jsonb_array_elements(ps)v group by 1) g;
 final:=(s->>'index')::int+1=(s->>'count')::int;
 s:=s||jsonb_build_object('rev',expected+1,'players',ps,'scores',scores,'phase',case when final then 'over' else 'reveal' end,
  'deadline',case when final then 0 else t+5500 end,'winners',case when final then winners else '[]'::jsonb end,
  'unranked',final and (scores->>0 is null or not exists(select from jsonb_array_elements(ps) x where (x->>'score')::int>0)));
 perform gold.commit_state(r,s);
 return gold.trivia_view(s,who);
end $$;
revoke execute on function gold.trivia_view,gold.trivia_start,gold.trivia_question,gold.trivia_move from public,anon,authenticated;
create or replace function gold.commit_state(r uuid,s jsonb) returns void language plpgsql as $$
declare title_key text; gid uuid; scores jsonb; best int; p jsonb;
begin
 update gold.rooms set s=commit_state.s,touched=now() where id=r returning game,title into gid,title_key;
 insert into public.gamiez_changes values(r,(s->>'rev')::bigint)
 on conflict(room) do update set rev=excluded.rev;
 if s->>'phase'<>'over' or s->>'unranked'='true' or s->'players' @> '[{"bot":true}]' then return; end if;
 insert into gold.finished(game) values(gid) on conflict do nothing;
 if not found then return; end if;
 if title_key='huroof' then
  select max(value::int) into best from jsonb_array_elements_text(s->'pts');
 elsif title_key='atrash' then
  select max((x->>'score')::int) into best from jsonb_array_elements(s->'players') t(x);
 elsif title_key='gold' then
  scores:=gold.project(s,s#>>'{players,0,uid}')->'players';
  select max((x->>'total')::int) into best from jsonb_array_elements(scores) t(x);
 end if;
 for i in 0..jsonb_array_length(s->'players')-1 loop
  p:=s->'players'->i;
  if title_key in ('aila','khalia') and p->>'t' is null then continue; end if;
  insert into gold.totals(title,uid,name,played,wins) values(title_key,p->>'uid',p->>'name',1,
   (case when title_key='trivia' then (s->'winners') @> jsonb_build_array(p->'team') when title_key in ('village','marsad') then p->'team'=s->'won' when title_key='domino' then i%jsonb_array_length(s->'score')=(s->>'won')::int when title_key='muamara' then case p->>'role' when 'imposter' then (p->>'alive')::boolean when 'citizen' then s#>>'{info,winner}'='citizens' else s#>>'{info,winner}'='criminals' end when title_key='eqlib7' then p->'total'=s->'top' when title_key in ('phase10','phase20') then (s#>'{res,winners}')?(p->>'uk') when title_key='huroof' then (s->'pts'->>i)::int=best when title_key in ('aila','khalia','dmaghna-wahda') then p->'t'=s->'won' when title_key='atrash' then (p->>'score')::int=best when title_key='gold' then (scores->i->>'total')::int=best else i=(s->>'winner')::int end)::int)
  on conflict(title,uid) do update set played=gold.totals.played+1,wins=gold.totals.wins+excluded.wins,
   name=excluded.name,pending=true;
 end loop;
end $$;
create or replace function public.gamiez_bind(instance_key text,session_key uuid,account_key uuid,firebase_uid text,
 nickname text,until_at timestamptz,operation text,roster jsonb,pro boolean,expected bigint,lobby_version bigint default 0,title_key text default 'gold',options jsonb default null)
 returns uuid language plpgsql security definer set search_path='' as $$
declare
 approval jsonb:=jsonb_build_array(expected,lobby_version,roster,pro,title_key,options);
 r uuid; s jsonb; people jsonb:='[]'; seat jsonb; u text; nm text; stock jsonb; n int;
begin
 if operation='join' then
  if title_key not in ('trivia','gold','moon','liarsbar','atrash','kelma','khalia','aila','huroof','domino','muamara','eqlib7','village','marsad','phase10','phase20','dmaghna-wahda') then raise exception 'unsupported'; end if;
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
 if operation<>'start' or s->>'phase'<>'lobby' or n not between 2 and (case title_key when 'trivia' then 12 when 'atrash' then 10 when 'dmaghna-wahda' then 20 when 'domino' then 4 when 'muamara' then 16 when 'eqlib7' then 18 when 'village' then 24 when 'marsad' then 16 when 'phase10' then 8 when 'phase20' then 8 when 'huroof' then 10 when 'aila' then 20 when 'khalia' then 21 when 'kelma' then 8 when 'liarsbar' then 8 else 6 end) or roster->>0 is distinct from firebase_uid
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
 if title_key='trivia' then
  s:=gold.trivia_start(people,options,expected+1);
 elsif title_key='domino' then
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

-- Preserve the v34 probe veto for existing titles.
create or replace function public.gamiez_state(r uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare snapshot jsonb;
begin
 perform gold.cancel_probe(r);
 select s into snapshot from gold.rooms where id=r and title='trivia';
 if found and snapshot->>'phase' not in ('lobby','cancelled') then
  return gold.trivia_view(snapshot,gold.identity(r));
 end if;
 return gold.gamiez_state(r);
end $$;
create or replace function public.gamiez_move(r uuid,expected bigint,cmd jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 perform gold.cancel_probe(r);
 if exists(select from gold.rooms where id=r and title='trivia') then
  return gold.trivia_move(r,expected,cmd);
 end if;
 return gold.gamiez_move(r,expected,cmd);
end $$;
commit;
