-- Required scheduled worker, installed separately after approval. Requires
-- pg_cron, pg_net and Vault secrets gamiez_endpoint and gamiez_retry_secret.
-- Avoid invocation charges when there is no outstanding work.
select cron.schedule('gamiez-results','*/5 * * * *',$job$
 select net.http_post(
  url:=(select decrypted_secret from vault.decrypted_secrets where name='gamiez_endpoint'),
  headers:=jsonb_build_object('x-retry',(select decrypted_secret from vault.decrypted_secrets where name='gamiez_retry_secret')),
  body:='{}'::jsonb,timeout_milliseconds:=45000
 ) where exists(select from gold.totals where pending)
 or exists(select from public.gamiez_open());
$job$);
select cron.schedule('gamiez-cleanup','10 3 * * *',$job$
 delete from gold.links where expires<now()-interval '1 day';
 delete from gold.rooms r where touched<now()-interval '7 days'
 and not exists(select from gold.links where room=r.id and expires>now());
 delete from gold.finished where at_time<now()-interval '30 days'
 and not exists(select from gold.rooms r where r.game=finished.game);
$job$);
