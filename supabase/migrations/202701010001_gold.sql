-- Gold v1. No grants to the anonymous API role. No changes to Marsad.
begin;
create schema gold;
revoke all on schema gold from public, anon, authenticated;

create table gold.rooms (
 id uuid primary key default gen_random_uuid(), instance text unique not null,
 game uuid unique, s jsonb not null default '{"phase":"lobby","rev":0}',
 touched timestamptz not null default now()
);
create table gold.links (
 session uuid primary key, account uuid not null, uid text not null,
 room uuid not null references gold.rooms on delete cascade, expires timestamptz not null,
 nickname text not null, consent jsonb, confirmed_at timestamptz
);
create index by_seat on gold.links(room,uid);
create table gold.totals (
 uid text primary key, name text not null, played bigint default 0, wins bigint default 0,
 pending boolean default true
);
-- A room can finalize only in the locked play -> over transaction.
create table gold.finished (game uuid primary key, at_time timestamptz default now());
create table public.gamiez_changes (
 room uuid primary key references gold.rooms on delete cascade, rev bigint not null
);
alter table public.gamiez_changes enable row level security;
revoke all on public.gamiez_changes from anon,authenticated,public;
grant select on public.gamiez_changes to authenticated;
alter publication supabase_realtime add table public.gamiez_changes;

create function gold.identity(r uuid) returns text language sql stable security definer set search_path='' as $$
 select uid from gold.links where session=(auth.jwt()->>'session_id')::uuid
 and account=auth.uid() and room=r and expires>now()
$$;
create policy member_revision on public.gamiez_changes for select to authenticated
 using (gold.identity(room) is not null);

create function gold.ms() returns bigint language sql volatile as $$
 select floor(extract(epoch from clock_timestamp())*1000)::bigint
$$;
create function gold.price(c int) returns int language sql immutable as $$
 select (array[5,5,10,10,15,15,20,20,30,35,25,50])[1+c%12]
$$;
create function gold.fit(c int, face int) returns boolean language sql immutable as $$
 select c%12>=10 or c%12=face%12
$$;
create function gold.sorted(a jsonb) returns jsonb language sql immutable as $$
 select jsonb_agg(c order by (c::int%12>=10),i) from jsonb_array_elements(a) with ordinality t(c,i)
$$;
create function gold.move(k text,a jsonb default '[]',t int default null) returns jsonb language sql immutable as $$
 select jsonb_build_array(jsonb_build_object('kind',k,'cards',a,'target',t))
$$;
create function gold.moves(s jsonb) returns jsonb language plpgsql as $$
declare
 d jsonb:=s->'duel'; turn int:=(s->>'turn')::int;
 p jsonb:=s->'players'->coalesce((d->>'reply')::int,turn);
 h jsonb:=p->'hand'; topcard int:=(p#>>'{sets,-1,0}')::int;
 pile int:=(s#>>'{discard,-1}')::int; face int:=(d#>>'{pot,0}')::int;
 c int; b int; other jsonb; opts jsonb:='[]';
begin
 if s->>'phase'<>'play' then return opts; end if;
 for i in 0..jsonb_array_length(h)-1 loop
  c:=(h->>i)::int;
  if face is not null then
   if not gold.fit(c,face) then continue; end if;
   if not (d->>'double')::boolean or c%12=11 then
    opts:=opts||gold.move('counter',jsonb_build_array(c));
   else
    for j in i+1..jsonb_array_length(h)-1 loop
     b:=(h->>j)::int;
     if b%12<>11 and gold.fit(b,face) then opts:=opts||gold.move('counter',jsonb_build_array(c,b)); end if;
    end loop;
   end if;
   continue;
  end if;
  for j in i+1..jsonb_array_length(h)-1 loop
   b:=(h->>j)::int;
   if (c%12<10 or b%12<10) and (c%12>=10 or gold.fit(b,c)) then
    opts:=opts||gold.move('pair',jsonb_build_array(c,b));
   end if;
  end loop;
  if c%12<10 and gold.fit(pile,c) then opts:=opts||gold.move('take',jsonb_build_array(c)); end if;
  if (s->>'pro')::boolean and c%12<10 and c%12=topcard%12 then opts:=opts||gold.move('upgrade',jsonb_build_array(c)); end if;
  if topcard is not null then
   for j in 0..jsonb_array_length(s->'players')-1 loop
    other:=s->'players'->j;
    if j<>turn and j is distinct from (s->>'blocked')::int and jsonb_array_length(other->'sets')>1
       and gold.fit(c,(other#>>'{sets,-1,0}')::int) then
     opts:=opts||gold.move('raid',jsonb_build_array(c),j);
    end if;
   end loop;
  end if;
  opts:=opts||gold.move('discard',jsonb_build_array(c));
 end loop;
 if face is not null then opts:=opts||gold.move('pass');
 elsif s->>'used'='1' then opts:=opts||gold.move('end'); end if;
 return opts;
end $$;

create function gold.emit(s jsonb,k text,actor int,a jsonb default '[]',t int default null)
returns jsonb language plpgsql as $$
declare e jsonb:=jsonb_build_array(jsonb_build_object('kind',k,'by',actor,'cards',a,'target',t));
begin
 return s||jsonb_build_object('events',(s->'events')||e,'log',(e||(s->'log'))-16);
end $$;

create function gold.draw(s jsonb,i int) returns jsonb language sql as $$
 select case when jsonb_array_length(s->'stock')=0 then s else
 jsonb_set(s,array['players',i::text,'hand'],(s->'players'->i->'hand')||(s#>'{stock,-1}')) #- '{stock,-1}' end
$$;

create function gold.finish(s jsonb,defender int,early boolean) returns jsonb language plpgsql as $$
declare
 turn int:=(s->>'turn')::int; i int; n int:=jsonb_array_length(s->'players');
 cap int:=case when (s->>'pro')::boolean then 6 else 5 end;
begin
 if defender is not null then s:=jsonb_set(s,'{owed}',(s->'owed')||to_jsonb(defender)); end if;
 if not early and cap=6 and s->>'used'='0' and jsonb_array_length(s->'players'->turn->'hand')>0 then
  return s||'{"used":1}';
 end if;
 for i in select value::int from jsonb_array_elements(jsonb_build_array(turn)||(s->'owed')) loop
  while jsonb_array_length(s->'stock')>0 and jsonb_array_length(s->'players'->i->'hand')<cap loop
   s:=gold.draw(s,i);
  end loop;
 end loop;
 s:=s||'{"owed":[],"used":0,"blocked":null}';
 for j in 1..n loop
  i:=(turn+j)%n;
  if jsonb_array_length(s->'players'->i->'hand')>0 then return s||jsonb_build_object('turn',i); end if;
 end loop;
 return gold.emit(s||'{"phase":"over"}','over',turn);
end $$;

create function gold.play(s jsonb,m jsonb) returns jsonb language plpgsql as $$
declare
 k text:=m->>'kind'; a jsonb:=m->'cards'; t int:=(m->>'target')::int;
 turn int:=(s->>'turn')::int; d jsonb:=s->'duel'; actor int:=coalesce((d->>'reply')::int,turn);
 pro boolean:=(s->>'pro')::boolean; won int; path text[]:=array['players',actor::text,'sets'];
begin
 s:=jsonb_set(s,array['players',actor::text,'hand'],coalesce((select jsonb_agg(c order by i)
  from jsonb_array_elements(s->'players'->actor->'hand') with ordinality h(c,i) where not a @> c),'[]'));
 s:=gold.emit(s||'{"events":[]}',k,actor,a,t);
 if k in ('raid','counter','pass') then
  if k='raid' then
   d:=jsonb_build_object('target',t,'reply',t,'pot',s->'players'->t->'sets'->-1);
   s:=s #- array['players',t::text,'sets','-1'];
  elsif k='counter' then
   d:=d||jsonb_build_object('reply',case when actor=turn then (d->>'target')::int else turn end);
  end if;
  if k<>'pass' then
   d:=d||jsonb_build_object('pot',(d->'pot')||a,'double',pro and not coalesce((d->>'double')::boolean,false) and (a->>0)::int%12=11);
   s:=s||jsonb_build_object('duel',d);
   if jsonb_array_length(gold.moves(s))>1 then return s; end if;
  end if;
  t:=(d->>'target')::int;
  won:=case when (d->>'reply')::int=turn then t else turn end;
  path[2]:=won::text;
  s:=jsonb_set(s,path,(s#>path)||jsonb_build_array(gold.sorted(d->'pot')));
  if won<>turn then s:=s||jsonb_build_object('blocked',t); end if;
  s:=gold.emit(s||'{"duel":null}','claim',won,jsonb_build_array(d#>'{pot,0}'),t);
  return gold.finish(s,t,false);
 elsif k='discard' then
  s:=jsonb_set(s,'{discard}',(s->'discard')||a);
  if pro and s->>'used'='0' then s:=gold.draw(s,actor); end if;
 elsif k in ('pair','take') then
  if k='take' then a:=a||(s#>'{discard,-1}'); s:=s #- '{discard,-1}'; end if;
  s:=jsonb_set(s,path,(s#>path)||jsonb_build_array(gold.sorted(a)));
 elsif k='upgrade' then
  path:=array_append(path,'-1');
  s:=jsonb_set(s,path,(s#>path)||a);
 end if;
 return gold.finish(s,null,k='end');
end $$;

-- The only projection returned to a seat. Never serialize the engine state to Realtime.
create function gold.project(s jsonb,who text) returns jsonb language plpgsql as $$
declare
 people jsonb:='[]'; p jsonb; item jsonb; me int; tally jsonb; wealth int;
 d jsonb:=s->'duel'; active int:=coalesce((d->>'reply')::int,(s->>'turn')::int);
begin
 if s->>'phase' in ('lobby','cancelled') then return s; end if;
 for i in 0..jsonb_array_length(s->'players')-1 loop
  p:=s->'players'->i;
  if p->>'uid'=who and not (p->>'bot')::boolean then me:=i; end if;
  item:=jsonb_build_object('name',p->'name','bot',p->'bot','count',jsonb_array_length(p->'hand'),
   'sets',coalesce((select jsonb_agg(jsonb_build_object('face',x->0,'size',jsonb_array_length(x)) order by j)
    from jsonb_array_elements(p->'sets') with ordinality f(x,j)),'[]'));
  if s->>'phase'='over' then
   with cards as (select c::int%12 as typ from jsonb_array_elements(p->'sets') f(x),jsonb_array_elements(x) t(c)),
    counts as (select n,count(typ)::int qty from generate_series(0,11)n left join cards on typ=n group by n)
   select jsonb_agg(qty order by n),sum(qty*gold.price(n)) into tally,wealth from counts;
   item:=item||jsonb_build_object('total',wealth,'tally',tally);
  end if;
  people:=people||item;
 end loop;
 if me is null then raise exception 'not seated'; end if;
 return jsonb_build_object('phase',s->'phase','rev',s->'rev','turn',s->'turn','pro',s->'pro',
 'deadline',s->'deadline','used',s->'used','log',s->'log','events',s->'events','dealer',0,
 'players',people,'me',me,'hand',s->'players'->me->'hand','stock',jsonb_array_length(s->'stock'),
 'discard',s#>'{discard,-1}','active',active,'options',case when active=me then gold.moves(s) else '[]'::jsonb end,
 'duel',case when d->>'reply' is not null then jsonb_build_object('target',d->'target','face',d#>'{pot,0}',
 'size',jsonb_array_length(d->'pot'),'double',d->'double') end);
end $$;

create function gold.commit_state(r uuid,s jsonb) returns void language plpgsql as $$
declare gid uuid; scores jsonb; best int; p jsonb;
begin
 update gold.rooms set s=commit_state.s,touched=now() where id=r returning game into gid;
 insert into public.gamiez_changes values(r,(s->>'rev')::bigint)
 on conflict(room) do update set rev=excluded.rev;
 if s->>'phase'<>'over' or s->'players' @> '[{"bot":true}]' then return; end if;
 insert into gold.finished(game) values(gid) on conflict do nothing;
 if not found then return; end if;
 scores:=gold.project(s,s#>>'{players,0,uid}')->'players';
 select max((x->>'total')::int) into best from jsonb_array_elements(scores) t(x);
 for i in 0..jsonb_array_length(scores)-1 loop
  p:=s->'players'->i;
  insert into gold.totals(uid,name,played,wins) values(p->>'uid',p->>'name',1,((scores->i->>'total')::int=best)::int)
  on conflict(uid) do update set played=gold.totals.played+1,wins=gold.totals.wins+excluded.wins,
   name=excluded.name,pending=true;
 end loop;
end $$;

-- Service-only. The Edge verifier derives all identity fields and roster from signed sessions and Firebase.
create function public.gamiez_bind(instance_key text,session_key uuid,account_key uuid,firebase_uid text,
 nickname text,until_at timestamptz,operation text,roster jsonb,pro boolean,expected bigint,lobby_version bigint default 0)
 returns uuid language plpgsql security definer set search_path='' as $$
declare
 approval jsonb:=jsonb_build_array(expected,lobby_version,roster,pro);
 r uuid; s jsonb; people jsonb:='[]'; seat jsonb; u text; nm text; stock jsonb; n int;
begin
 if operation='join' then
  insert into gold.rooms(instance) values(instance_key) on conflict do nothing;
 end if;
 select id,rooms.s into strict r,s from gold.rooms rooms where instance=instance_key for update;
 if s->>'phase'='cancelled' then raise exception 'closed'; end if;
 if operation='leave' then
  delete from gold.links where session=session_key and uid=firebase_uid and room=r;
  return r;
 end if;
 if s->>'phase'<>'lobby' and not (s->'players' @> jsonb_build_array(jsonb_build_object('uid',firebase_uid,'bot',false)))
 then raise exception 'not seated'; end if;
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
 if operation='ready' and s->>'phase'='lobby' and roster ? firebase_uid then
  update gold.links set consent=approval,confirmed_at=now() where session=session_key;
  return r;
 end if;
 if operation='again' and s->>'phase'='over' then
  perform gold.commit_state(r,jsonb_build_object('phase','lobby','rev',expected+1)); return r;
 end if;
 n:=jsonb_array_length(roster);
 if operation<>'start' or s->>'phase'<>'lobby' or n not between 2 and 6 or roster->>0 is distinct from firebase_uid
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
 -- Independent cryptographic random keys, one per card. No client-supplied seed.
 select jsonb_agg(c order by gen_random_uuid()) into stock from generate_series(0,107)c where c not in (83,95,106,107);
 s:=jsonb_build_object('phase','play','rev',expected+1,'pro',pro,'players',people,'dealer',0,'stock',stock,
  'turn',1,'used',0,'events','[]'::jsonb,'log','[]'::jsonb,'owed','[]'::jsonb,'duel',null,'blocked',null);
 for j in 1..(case when pro then 6 else 5 end) loop
  for i in 1..n loop s:=gold.draw(s,i%n); end loop;
 end loop;
 s:=gold.emit((s #- '{stock,-1}')||jsonb_build_object('discard',jsonb_build_array(s#>'{stock,-1}'),
  'deadline',gold.ms()+2700+case when (people#>>'{1,bot}')::boolean then 1450 else 35000 end),'deal',1);
 update gold.links set consent=null where room=r;
 update gold.rooms set game=gen_random_uuid() where id=r;
 perform gold.commit_state(r,s);
 return r;
end $$;

create function public.gamiez_state(r uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare who text:=gold.identity(r); s jsonb;
begin
 if who is null then raise exception 'not seated'; end if;
 select rooms.s into strict s from gold.rooms rooms where id=r;
 return gold.project(s,who)||jsonb_build_object('now',gold.ms());
end $$;

create function public.gamiez_move(r uuid,expected bigint,cmd jsonb) returns jsonb
 language plpgsql security definer set search_path='' as $$
declare
 who text:=gold.identity(r); s jsonb; actor int; opts jsonb; m jsonb; k text; deadline bigint;
begin
 if who is null then raise exception 'not seated'; end if;
 select rooms.s into strict s from gold.rooms rooms where id=r for update;
 if s->>'phase'<>'play' or expected is distinct from (s->>'rev')::bigint then raise exception 'stale'; end if;
 if not (s->'players' @> jsonb_build_array(jsonb_build_object('uid',who,'bot',false))) then raise exception 'not seated'; end if;
 actor:=coalesce((s#>>'{duel,reply}')::int,(s->>'turn')::int);
 opts:=gold.moves(s);
 if gold.ms()>=(s->>'deadline')::bigint then
  if cmd->>'kind' is distinct from 'expire' then raise exception 'stale'; end if;
  if (s->'players'->actor->>'bot')::boolean then
   select x into m from jsonb_array_elements(opts) with ordinality t(x,i)
    order by array_position(array['counter','raid','pair','take','upgrade','discard','end','pass'],x->>'kind'),
    case when x->>'kind'='discard' then gold.price((x#>>'{cards,0}')::int) end,i limit 1;
  else
   k:=case when s#>>'{duel,reply}' is not null then 'pass' when s->>'used'='1' then 'end' else 'discard' end;
   select x into m from jsonb_array_elements(opts)t(x) where x->>'kind'=k limit 1;
  end if;
 else
  if s->'players'->actor->>'uid' is distinct from who then raise exception 'illegal'; end if;
  select x into m from jsonb_array_elements(opts)t(x) where x=cmd limit 1;
 end if;
 if m is null then raise exception 'illegal'; end if;
 s:=gold.play(s,m);
 actor:=coalesce((s#>>'{duel,reply}')::int,(s->>'turn')::int);
 deadline:=case when s->>'phase'='over' then 0 else gold.ms()+case
  when (s->'players'->actor->>'bot')::boolean then 1450 when s#>>'{duel,reply}' is not null then 20000 else 35000 end end;
 s:=s||jsonb_build_object('rev',expected+1,'deadline',deadline);
 perform gold.commit_state(r,s);
 return gold.project(s,who)||jsonb_build_object('now',gold.ms());
end $$;

-- Absolute counters + compare-and-ack keep retries safe across the two stores.
-- Worker only. Cancellation and finalization serialize on the same row.
create function public.gamiez_open() returns table(instance text) language sql security definer set search_path='' as $$
 select r.instance from gold.rooms r where r.s->>'phase' in ('play','lobby')
 and (r.s->>'phase'='play' or exists(select 1 from gold.links where room=r.id and expires>now()))
$$;
create function public.gamiez_close(instance_key text) returns void language plpgsql security definer set search_path='' as $$
declare r gold.rooms;
begin
 select * into r from gold.rooms where instance=instance_key for update;
 if found and r.s->>'phase' in ('play','lobby') then
  perform gold.commit_state(r.id,jsonb_build_object('phase','cancelled','rev',(r.s->>'rev')::bigint+1));
 end if;
end $$;
create function public.gamiez_pending() returns table(uid text,name text,played bigint,wins bigint) language sql security definer set search_path='' as $$
 select t.uid,t.name,t.played,t.wins from gold.totals t where pending order by t.uid limit 50
$$;
create function public.gamiez_ack(player text,version bigint) returns void language sql security definer set search_path='' as $$
 update gold.totals set pending=false where uid=player and played=version
$$;
revoke execute on all functions in schema gold from public,anon,authenticated;
grant execute on function gold.identity(uuid) to authenticated;
revoke execute on function public.gamiez_bind,public.gamiez_open,public.gamiez_close,public.gamiez_pending,public.gamiez_ack,public.gamiez_state,public.gamiez_move from anon,authenticated,public;
grant execute on function public.gamiez_bind,public.gamiez_open,public.gamiez_close,public.gamiez_pending,public.gamiez_ack to service_role;
grant execute on function public.gamiez_state,public.gamiez_move to authenticated;
commit;
