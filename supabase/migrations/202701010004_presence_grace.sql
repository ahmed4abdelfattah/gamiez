-- After 003. Keep existing endpoint signatures, grants and private projections.
begin;
alter function public.gamiez_state(uuid) set schema gold;
alter function public.gamiez_move(uuid,bigint,jsonb) set schema gold;
revoke execute on function gold.gamiez_state,gold.gamiez_move from public,anon,authenticated;

-- Only the probed identity can veto. This runs in the original transaction,
-- so a rejected move/read rolls back the veto. No extra client RPC.
create function gold.cancel_probe(r uuid) returns void language sql set search_path='' as $$
 update gold.rooms set probe=null where id=r and probe is not null
   and probe->>'uid'=gold.identity(r)
$$;
revoke execute on function gold.cancel_probe from public,anon,authenticated;

create function public.gamiez_state(r uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 perform gold.cancel_probe(r);
 return gold.gamiez_state(r);
end $$;
create function public.gamiez_move(r uuid,expected bigint,cmd jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 perform gold.cancel_probe(r);
 return gold.gamiez_move(r,expected,cmd);
end $$;
revoke execute on function public.gamiez_state,public.gamiez_move from public,anon;
grant execute on function public.gamiez_state,public.gamiez_move to authenticated;

create or replace function public.gamiez_offline(instance_key text,title_key text,session_key uuid,account_key uuid,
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
  or ms-(prior->>'at')::bigint not between 15000 and 35000 then return 'changed';end if;
 update gold.rooms set probe=null where id=row_.id;
 perform gold.commit_state(row_.id,gold.skip_turn(title_key,s,firebase_uid));
 return 'skipped';
end $$;
commit;
