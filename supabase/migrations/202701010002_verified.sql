begin;
alter table gold.rooms add column title text not null default 'gold';
alter table gold.totals add column title text not null default 'gold';
alter table gold.totals drop constraint totals_pkey, add primary key(title,uid);

-- Randomness is server-only, including timeout decisions and blind penalties.
create function gold.pick(n int) returns int language sql volatile as $$
 select (('x'||left(gen_random_uuid()::text,8))::bit(32)::bigint % n)::int
$$;
create function gold.moon_next(ps jsonb,i int,auction boolean=false) returns int language plpgsql as $$
declare j int; p jsonb; n int:=jsonb_array_length(ps);
begin
 for step in 1..n loop
  j:=(i+step)%n; p:=ps->j;
  if jsonb_array_length((p->'hand')||(p->'stack')||(p->'shown'))>0
    and (not auction or not (p->>'passed')::boolean) then return j; end if;
 end loop;
 raise exception 'empty rotation';
end $$;

create function gold.moon_round(s jsonb) returns jsonb language plpgsql as $$
declare ps jsonb:='[]'; p jsonb; started bigint:=gold.ms(); bots boolean:=false;
begin
 for p in select value from jsonb_array_elements(s->'players') loop
  p:=p||jsonb_build_object('hand',(p->'hand')||(p->'stack')||(p->'shown'),
    'stack','[]'::jsonb,'shown','[]'::jsonb,'passed',false,'loss',null);
  ps:=ps||p;
  if (p->>'bot')::boolean and jsonb_array_length(p->'hand')>0 then bots:=true; end if;
 end loop;
 return s||jsonb_build_object('players',ps,'turn',gold.moon_next(ps,(s->>'starter')::int-1),
  'phase','open','round',(s->>'round')::int+1,'bid',0,'light',0,'leader',null,'event',null,
  'openRev',s->'rev','botsDue',case when bots then started+950 else 0 end,
  'deadline',started+(s->>'seconds')::int*1000);
end $$;

create function gold.moon_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare ps jsonb:='[]'; p jsonb; mine jsonb; me int;
begin
 for p in select value from jsonb_array_elements(s->'players') loop
  if p->>'uid'=who then mine:=p; me:=jsonb_array_length(ps); end if;
  ps:=ps||jsonb_build_object('bot',p->'bot','name',p->'name','points',p->'points','shown',p->'shown',
   'count',jsonb_array_length(p->'stack'),'passed',p->'passed',
   'left',jsonb_array_length((p->'hand')||(p->'shown')||(p->'stack')));
 end loop;
 if me is null then raise exception 'not seated'; end if;
 return jsonb_build_object('players',ps,'phase',s->'phase','rev',s->'rev','seconds',s->'seconds',
  'round',s->'round','me',me,'turn',s->'turn','leader',s->'leader','bid',s->'bid','light',s->'light',
  'event',s->'event','winner',s->'winner','deadline',s->'deadline','botsDue',s->'botsDue',
  'hand',mine->'hand','stack',mine->'stack','loss',mine->'loss','feed',s->'feed',
  'choices',case when s->>'phase'='loss' and me=(s->>'turn')::int
   then jsonb_array_length(s->'players'->((s->>'leader')::int)->'hand') else 0 end);
end $$;

create function gold.moon_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
declare
 ps jsonb:=s->'players'; ph text:=s->>'phase'; orig text:=ph; k text:=cmd->>'kind';
 n int:=jsonb_array_length(ps); i int:=(s->>'turn')::int; actor int; p jsonb; q jsonb;
 leader int:=(s->>'leader')::int; bid int:=(s->>'bid')::int; lights int:=(s->>'light')::int;
 ms bigint:=gold.ms(); deadline bigint:=(s->>'deadline')::bigint; bots bigint:=(s->>'botsDue')::bigint;
 rev bigint:=(s->>'rev')::bigint; idx int; t int; face text; amount int; size int;
 auto boolean:=k='expire'; ev jsonb; h jsonb; msg text; winner int; available int[]; bot boolean;
begin
 if ph in ('over','lobby','cancelled') or k is null or expected is null or
   (expected<>rev and not (ph='open' and k='place' and expected between (s->>'openRev')::bigint and rev))
 then raise exception 'stale'; end if;
 for j in 0..n-1 loop if ps->j->>'uid'=who then actor:=j; end if; end loop;
 if actor is null then raise exception 'not seated'; end if;
 s:=s||jsonb_build_object('rev',rev+1);
 select sum(jsonb_array_length(x->'stack')) into size from jsonb_array_elements(ps)t1(x);
 if auto then
  if ms<coalesce(nullif(bots,0),deadline) then raise exception 'illegal'; end if;
  if ph='pause' then return gold.moon_round(s); end if;
  bot:=(ps->i->>'bot')::boolean;
  if ph='open' then
   for j in 0..n-1 loop
    p:=ps->j;
    if (ms>=deadline or (p->>'bot')::boolean) and p->'stack'='[]' and p->'hand'<>'[]' then
     idx:=gold.pick(jsonb_array_length(p->'hand'));
     ps:=jsonb_set(ps,array[j::text],p||jsonb_build_object('hand',(p->'hand')-idx,'stack',jsonb_build_array(p->'hand'->idx)));
     ev:=jsonb_build_object('type','place','target',j);
    end if;
   end loop;
   bots:=0;
  elsif ph='loss' then k:='destroy'; idx:=gold.pick(jsonb_array_length(ps->leader->'hand'));
  elsif ph='reveal' then
   k:='flip'; t:=i;
   if ps->i->'stack'='[]' then
    select j into t from generate_series(0,n-1) j where ps->j->'stack'<>'[]' order by gen_random_uuid() limit 1;
   end if;
  elsif ph='auction' and (not bot or bid>=4 or gold.pick(3)=0) then k:='pass';
  elsif ph='build' and bot and ps->i->'hand'<>'[]' and gold.pick(2)=1 then
   k:='place'; idx:=gold.pick(jsonb_array_length(ps->i->'hand'));
  else k:='bid'; amount:=least(size,bid+1+case when bot then gold.pick(2) else 0 end);
  end if;
 else
  if ms>=deadline or (ph<>'open' and actor<>i) then raise exception 'illegal'; end if;
  if jsonb_typeof(cmd->'index')='number' then idx:=(cmd->>'index')::int; end if;
  if jsonb_typeof(cmd->'target')='number' then t:=(cmd->>'target')::int; end if;
  if jsonb_typeof(cmd->'n')='number' then amount:=(cmd->>'n')::int; end if;
 end if;
 if ph='open' and auto then null;
 elsif k='place' and ph in ('build','open') then
  t:=case when ph='open' then actor else i end;
  p:=ps->t;
  if idx is null or idx<0 or p->'hand'->idx is null or (ph='open' and p->'stack'<>'[]') then raise exception 'illegal'; end if;
  ps:=jsonb_set(ps,array[t::text],p||jsonb_build_object('hand',(p->'hand')-idx,'stack',(p->'stack')||(p->'hand'->idx)));
  ev:=jsonb_build_object('type','place','target',t);
  if ph='build' then i:=gold.moon_next(ps,i); end if;
 elsif k='bid' and ph in ('build','auction') and amount>bid and amount<=size then
  bid:=amount; leader:=i; ph:='auction'; ev:='{"type":"bid"}'; msg:=(ps->i->>'name')||' راهن على '||bid;
 elsif k='pass' and ph='auction' then
  ps:=jsonb_set(ps,array[i::text,'passed'],'true'); ev:='{"type":"pass"}'; msg:=(ps->i->>'name')||' انسحب';
 elsif k='flip' and ph='reveal' and t between 0 and n-1 and ps->t->'stack'<>'[]' and (t=i or ps->i->'stack'='[]') then
  q:=ps->t; face:=q->'stack'->>-1;
  ps:=jsonb_set(ps,array[t::text],q||jsonb_build_object('stack',(q->'stack')-(-1),'shown',(q->'shown')||to_jsonb(face)));
  ev:=jsonb_build_object('type','flip','target',t,'face',face);
  p:=ps->i;
  if face='skull' then
   select jsonb_agg(x order by gen_random_uuid()) into h from jsonb_array_elements((p->'hand')||(p->'stack')||(p->'shown'))f(x);
   ps:=jsonb_set(ps,array[i::text],p||jsonb_build_object('hand',h,'stack','[]'::jsonb,'shown','[]'::jsonb));
   ph:='loss'; i:=t; s:=s||jsonb_build_object('starter',t); msg:='ظهرت جمجمة '||(q->>'name');
  else
   lights:=lights+case when face='moon' then 2 else 1 end;
   if lights>=bid then
    amount:=(p->>'points')::int+case when bid>=4 then 2 else 1 end;
    ps:=jsonb_set(ps,array[i::text,'points'],to_jsonb(amount)); s:=s||jsonb_build_object('starter',i);
    msg:=(p->>'name')||case when bid>=4 then ' ربح ختمين' else ' ربح ختمًا' end;
    ph:='pause'; if amount>=3 then winner:=i; end if;
   end if;
  end if;
 elsif k='destroy' and ph='loss' and idx>=0 and ps->leader->'hand'->idx is not null then
  h:=ps->leader->'hand';
  ps:=jsonb_set(ps,array[leader::text],(ps->leader)||jsonb_build_object('loss',h->idx,'hand',h-idx));
  ev:=jsonb_build_object('type','destroy','target',leader); ph:='pause';
  msg:=(ps->leader->>'name')||case when jsonb_array_length(h)=1 then ' تم إقصاؤه' else ' فقد قرصًا' end;
  select array_agg(j) into available from generate_series(0,n-1) j
   where jsonb_array_length((ps->j->'hand')||(ps->j->'shown')||(ps->j->'stack'))>0;
  if cardinality(available)=1 then winner:=available[1]; end if;
 else raise exception 'illegal'; end if;
 if ph='open' and not exists(select from jsonb_array_elements(ps) x where x->'stack'='[]' and x->'hand'<>'[]') then ph:='build'; end if;
 if ph='auction' then
  i:=gold.moon_next(ps,i,true);
  if i=leader or bid=size then i:=leader; ph:='reveal'; end if;
 end if;
 if winner is not null then ph:='over'; msg:='فاز '||(ps->winner->>'name')||' بالمباراة'; end if;
 if ph<>'open' then
  bots:=0;
  deadline:=case when ph='over' then 0 else ms+case when ph='pause' then 4200
    when (ps->i->>'bot')::boolean then case when ph='loss' then 2600 else 1750 end
    else (s->>'seconds')::int*1000 end end;
 end if;
 if msg is not null then s:=jsonb_set(s,'{feed}',(jsonb_build_array(msg)||(s->'feed'))-5); end if;
 return s||jsonb_build_object('players',ps,'phase',ph,'turn',i,'leader',leader,'bid',bid,'light',lights,
  'event',ev,'deadline',deadline,'botsDue',bots,'winner',winner);
end $$;

create function gold.bar_round(s jsonb,starter int) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; cfg jsonb:=s->'cfg'; n int:=jsonb_array_length(ps);
 qty int:=(cfg->>'hand')::int; decks int:=(n*qty+19)/20; d jsonb; h jsonb; face text;
begin
 select jsonb_agg(case when j>20*decks then 'D' when j<=6*decks then 'K'
   when j<=12*decks then 'Q' when j<=18*decks then 'A' else 'J' end order by gen_random_uuid())
 into d from generate_series(1,20*decks+(cfg->>'devil')::int) j;
 for i in 0..n-1 loop
  h:='[]';
  if (ps->i->>'alive')::boolean then
   for k in 1..qty loop h:=h||(d->0); d:=d-0; end loop;
  end if;
  ps:=jsonb_set(ps,array[i::text,'hand'],h);
 end loop;
 face:=substr('KQA',1+gold.pick(3),1);
 return s||jsonb_build_object('phase','play','players',ps,'round',(s->>'round')::int+1,
  'table',face,'last',null,'pile',0,'turn',starter,'reveal',null,'shots',null,
  'deadline',gold.ms()+(cfg->>'turn')::int*1000,
  'ev',jsonb_build_object('type','round','n',s->'rev','table',face),
  'log',(s->'log')||jsonb_build_array('🎴 يبدأ الجولة '||(ps->starter->>'name')));
end $$;

create function gold.bar_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare ps jsonb:='[]'; me int; p jsonb; h jsonb;
begin
 for p in select value from jsonb_array_elements(s->'players') loop
  if p->>'uid'=who then me:=jsonb_array_length(ps);h:=p->'hand'; end if;
  ps:=ps||jsonb_build_object('name',p->'name','alive',p->'alive','pulls',p->'pulls','n',jsonb_array_length(p->'hand'));
 end loop;
 if me is null then raise exception 'not seated'; end if;
 return (s-'players'-'last')||jsonb_build_object('players',ps,'me',me,'hand',h,
  'last',case when s#>'{last,cards}' is not null then jsonb_build_object('p',s#>'{last,p}',
  'n',jsonb_array_length(s#>'{last,cards}')) end);
end $$;

create function gold.bar_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); i int:=(s->>'turn')::int;
 k text:=cmd->>'kind'; ms bigint:=gold.ms(); p jsonb:=ps->i; h jsonb:=p->'hand'; picks jsonb:=cmd->'i';
 cards jsonb:='[]'; shots jsonb:='[]'; liar boolean; devil boolean; idx int; item jsonb; msg text;
 prev int:=(s#>>'{last,p}')::int; victim int; pulls int; delay int; alive int; nextseat int; ev jsonb;
begin
 if expected is distinct from (s->>'rev')::bigint or s->>'phase' not in ('play','reveal') then raise exception 'stale'; end if;
 if not (ps @> jsonb_build_array(jsonb_build_object('uid',who))) then raise exception 'not seated'; end if;
 s:=s||jsonb_build_object('rev',expected+1);
 if ms>=(s->>'deadline')::bigint then
  if k is distinct from 'expire' then raise exception 'stale'; end if;
  if s->>'phase'='reveal' then
   for item in select value from jsonb_array_elements(s->'shots') loop
    if (item->>'dead')::boolean then ps:=jsonb_set(ps,array[item->>'p','alive'],'false'); end if;
   end loop;
   select count(*),min(j) into alive,nextseat from generate_series(0,n-1) j where (ps->j->>'alive')::boolean;
   s:=s||jsonb_build_object('players',ps,'shots',null,'reveal',null);
   if alive=1 then return s||jsonb_build_object('phase','over','deadline',0,'winner',nextseat); end if;
   victim:=case when s#>>'{ev,devil}'='true' then prev else (item->>'p')::int end;
   select j into nextseat from generate_series(0,n-1) j where (ps->j->>'alive')::boolean order by (j-victim+n)%n limit 1;
   return gold.bar_round(s,nextseat);
  end if;
  if h='[]' then k:='liar'; else k:='play'; picks:=jsonb_build_array(gold.pick(jsonb_array_length(h))); end if;
 elsif s->>'phase'<>'play' or p->>'uid' is distinct from who then raise exception 'illegal'; end if;
 ev:=jsonb_build_object('n',expected+1,'p',i,'type',k);
 if k='play' and jsonb_typeof(picks)='array' and jsonb_array_length(picks) between 1 and 3 then
  if (select count(distinct value) from jsonb_array_elements(picks))<>jsonb_array_length(picks) then raise exception 'illegal'; end if;
  for item in select value from jsonb_array_elements(picks) loop
   if jsonb_typeof(item)<>'number' or item::text!~'^[0-5]$' or h->(item::int) is null then raise exception 'illegal'; end if;
   cards:=cards||(h->(item::int));
  end loop;
  for idx in select value::int from jsonb_array_elements(picks) order by 1 desc loop h:=h-idx; end loop;
  ps:=jsonb_set(ps,array[i::text,'hand'],h);
  select j into nextseat from generate_series(0,n-1) j where (ps->j->>'alive')::boolean order by (j-i+n-1)%n limit 1;
  ev:=ev||jsonb_build_object('count',jsonb_array_length(cards),'table',s->'table');
  msg:=(p->>'name')||' نزّل '||jsonb_array_length(cards)||' ورق';
  s:=s||jsonb_build_object('last',jsonb_build_object('p',i,'cards',cards),'turn',nextseat,
   'pile',(s->>'pile')::int+jsonb_array_length(cards),'deadline',ms+(s#>>'{cfg,turn}')::int*1000);
 elsif k='liar' and prev is not null then
  cards:=s#>'{last,cards}';
  select bool_or(c not in ('J',s->>'table')) into liar from jsonb_array_elements_text(cards)c;
  devil:=cards ? 'D';
  for j in 0..n-1 loop
   if (ps->j->>'alive')::boolean and (case when devil then j<>prev when liar then j=prev else j=i end) then
    pulls:=(ps->j->>'pulls')::int;
    shots:=shots||jsonb_build_object('p',j,'k',pulls,'dead',pulls=(ps->j->>'bullet')::int,'of',s#>'{cfg,chambers}');
    ps:=jsonb_set(ps,array[j::text,'pulls'],to_jsonb(pulls+1));
   end if;
  end loop;
  delay:=case when jsonb_array_length(shots)>1 then 3000 else 5600 end;
  ev:=ev||jsonb_build_object('t',prev,'devil',devil);
  msg:=(p->>'name')||' نادى كذّاب على '||(ps->prev->>'name')||case when devil then ' 😈 ورقة الشيطان!' when liar then ' وطلع كذّاب' else ' وطلع صادق' end;
  s:=s||jsonb_build_object('phase','reveal','shots',shots,'shotAt',ms,'shotMs',delay,
   'deadline',ms+4600+delay*jsonb_array_length(shots),
   'reveal',jsonb_build_object('p',prev,'caller',i,'cards',cards,'liar',liar,'devil',devil));
 else raise exception 'illegal'; end if;
 return s||jsonb_build_object('players',ps,'ev',ev,'log',
  (case when jsonb_array_length(s->'log')>=24 then (s->'log')-0 else s->'log' end)||jsonb_build_array(msg));
end $$;

create function gold.atrash_round(s jsonb) returns jsonb language plpgsql as $$
declare d jsonb:=s->'deck'; pair jsonb;
begin
 if d='[]' then
  select jsonb_agg(x order by gen_random_uuid()) into d from jsonb_array_elements($questions$[
      ["إيه أحسن حيوان تربيه في البيت؟", "إيه أطعم حيوان في الأكل؟"],
      ["أكلة نفسك فيها دلوقتي؟", "أكلة مستحيل تدوقها تاني؟"],
      ["تروح فين في إجازة الصيف؟", "تروح فين لو عايز تستخبى من الديّانة؟"],
      ["حاجة بتاخدها معاك البحر؟", "حاجة بتاخدها معاك الامتحان؟"],
      ["أحلى مشروب في الشتا؟", "أحلى مشروب في الصيف؟"],
      ["حاجة بتعملها أول ما تصحى؟", "حاجة بتعملها قبل ما تنام؟"],
      ["هدية تجيبها لصاحبك؟", "هدية تجيبها لحماتك؟"],
      ["حاجة تلاقيها في المطبخ؟", "حاجة تلاقيها في الحمّام؟"],
      ["أكتر حاجة بتفرّحك؟", "أكتر حاجة بتعصّبك؟"],
      ["حاجة بتتقال في الفرح؟", "حاجة بتتقال في الخناقة؟"],
      ["أحسن أكلة على الفطار؟", "أحسن أكلة على السحور؟"],
      ["كام ساعة بتنام في اليوم؟", "كام ساعة بتمسك الموبايل في اليوم؟"],
      ["محافظة نفسك تزورها؟", "محافظة نفسك تعيش فيها؟"],
      ["حاجة بتشتريها من السوبر ماركت؟", "حاجة بتشتريها من الصيدلية؟"],
      ["حلويات بتحبها؟", "حلويات بتتعمل في العيد؟"],
      ["وسيلة مواصلات بتحبها؟", "وسيلة مواصلات بتكرهها؟"],
      ["شغلانة كان نفسك فيها وإنت صغير؟", "شغلانة مستحيل تشتغلها؟"],
      ["حاجة بتخاف منها؟", "حاجة بتقرف منها؟"],
      ["بتعمل إيه لو النور قطع؟", "بتعمل إيه لو النت فصل؟"],
      ["كام جنيه تكفيك في خروجة؟", "كام جنيه تديها عيدية؟"],
      ["حاجة بتتاكل بالعيش؟", "حاجة بتتاكل بالمعلقة؟"],
      ["لعبة كنت بتلعبها في الشارع؟", "لعبة بتلعبها على الموبايل؟"],
      ["أول حاجة تعملها لو كسبت مليون جنيه؟", "أول حاجة تعملها لو خسرت كل فلوسك؟"],
      ["فاكهة صيفي بتحبها؟", "فاكهة شتوي بتحبها؟"]
    ]$questions$::jsonb)x;
 end if;
 pair:=d->0;
 if gold.pick(2)=1 then pair:=jsonb_build_array(pair->1,pair->0);end if;
 return s||jsonb_build_object('deck',d-0,'pair',pair,'phase','answer','round',(s->>'round')::int+1,
  'roundSeq',(s->>'roundSeq')::int+1,'deaf',gold.pick(jsonb_array_length(s->'players')),
  'answers','{}'::jsonb,'votes','{}'::jsonb,'order','[]'::jsonb,'since',s->'rev','deadline',gold.ms()+45000);
end $$;

create function gold.atrash_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare ps jsonb:='[]'; me int; p jsonb; j int; ph text:=s->>'phase'; secret int:=(s->>'deaf')::int;
 entries jsonb:='[]';
begin
 for p in select value from jsonb_array_elements(s->'players') loop
  j:=jsonb_array_length(ps);
  if p->>'uid'=who then me:=j;end if;
  ps:=ps||jsonb_build_object('name',p->'name','score',p->'score','done',case ph
    when 'answer' then (s->'answers') ? j::text when 'vote' then (s->'votes') ? j::text else false end);
 end loop;
 if me is null then raise exception 'not seated';end if;
 if ph in ('talk','vote','result') then
  for j in select value::int from jsonb_array_elements(s->'order') loop
   entries:=entries||jsonb_build_object('seat',j,'a',coalesce(s->'answers'->>j::text,'(ملحقش يجاوب)'));
  end loop;
 end if;
 return jsonb_build_object('phase',ph,'me',me,'players',ps,'round',s->'round','rounds',s->'rounds','manager',s->>'moderator'=who,'unranked',s->'unranked',
  'rev',s->'rev','roundSeq',s->'roundSeq','deadline',s->'deadline','answers',entries,
  'q',case when ph='answer' and me=secret then s#>'{pair,1}' when ph<>'over' then s#>'{pair,0}' end,
  'mine',s->'answers'->me::text,'vote',s->'votes'->me::text,
  'res',case when ph='result' then jsonb_build_object('deaf',secret,'q',s#>'{pair,1}','caught',s->'caught','count',s->'count') end);
end $$;

create function gold.atrash_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; ph text:=s->>'phase'; n int:=jsonb_array_length(ps);
 k text:=cmd->>'kind'; ms bigint:=gold.ms(); rev bigint:=(s->>'rev')::bigint; i int;
 secret int:=(s->>'deaf')::int; v text; total int; cnt jsonb:='[]'; high int:=0; caught boolean;
 auto boolean:=k='expire'; manager boolean:=who=s->>'moderator';
begin
 for j in 0..n-1 loop if ps->j->>'uid'=who then i:=j; end if; end loop;
 if i is null then raise exception 'not seated'; end if;
 if expected is null or (expected<>rev and not (expected between (s->>'since')::bigint and rev and
  ((ph='answer' and k='answer') or (ph='vote' and k='vote' and not ((s->'votes') ? i::text)))))
 then raise exception 'stale'; end if;
 if auto is distinct from (ms>=(s->>'deadline')::bigint) then raise exception 'illegal'; end if;
 s:=s||jsonb_build_object('rev',rev+1);
 if manager and k='skip' and ph in ('answer','talk','vote') then
  return gold.atrash_round(s||jsonb_build_object('round',(s->>'round')::int-1,'unranked',true));
 elsif ph='answer' and (k='answer' or auto) then
  if not auto then
   v:=btrim(cmd->>'v');
   if jsonb_typeof(cmd->'v') is distinct from 'string' or length(v) not between 1 and 40 or (s->'answers') ? i::text then raise exception 'illegal'; end if;
   s:=jsonb_set(s,array['answers',i::text],to_jsonb(v));
   if (select count(*) from jsonb_object_keys(s->'answers'))<n then return s; end if;
  end if;
  return s||jsonb_build_object('phase','talk','order',(select jsonb_agg(j order by gen_random_uuid()) from generate_series(0,n-1)j),'deadline',ms+180000);
 elsif ph='talk' and (auto or (manager and k='tovote')) then
  return s||jsonb_build_object('phase','vote','since',rev+1,'deadline',ms+90000);
 elsif ph='vote' and k='vote' and jsonb_typeof(cmd->'to')='number' and (cmd->>'to')::int between 0 and n-1 and (cmd->>'to')::int<>i then
  return jsonb_set(s,array['votes',i::text],cmd->'to');
 elsif ph='vote' and (auto or (manager and k='result' and (select count(*) from jsonb_object_keys(s->'votes'))=n)) then
  for j in 0..n-1 loop
   select count(*) into total from jsonb_each_text(s->'votes') where value=j::text;
   cnt:=cnt||to_jsonb(total); high:=greatest(high,total);
  end loop;
  caught:=high>0 and (cnt->>secret)::int=high and (select count(*) from jsonb_array_elements_text(cnt)where value=high::text)=1;
  for j in 0..n-1 loop
   ps:=jsonb_set(ps,array[j::text,'score'],to_jsonb((ps->j->>'score')::int+
    case when caught and j<>secret then 1 when not caught and j=secret then 2 else 0 end));
  end loop;
  return s||jsonb_build_object('phase','result','players',ps,'count',cnt,'caught',caught,'deadline',ms+30000);
 elsif ph='result' and (auto or (manager and k='next')) then
  if s->'round'=s->'rounds' then return s||'{"phase":"over","deadline":0}'::jsonb; end if;
  return gold.atrash_round(s);
 end if;
 raise exception 'illegal';
end $$;

-- Shared review: the reducer freezes the proposal and required seats.
-- A client can only confirm its own vote on the current proposal.
create function gold.review(s jsonb,who text,expected bigint,k text) returns jsonb language plpgsql as $$
declare proposal jsonb:=s->'review'; i int; votes jsonb:=proposal->'votes';
begin
 select j into i from generate_series(0,jsonb_array_length(s->'players')-1) j where s->'players'->j->>'uid'=who;
 if i is null or proposal is null or expected is null or expected not between (proposal->>'from')::bigint and (s->>'rev')::bigint
  or not (proposal->'required' @> jsonb_build_array(i)) or votes @> jsonb_build_array(i)
  or k is null or k not in ('confirm','deny') or gold.ms()>=(s->>'deadline')::bigint then raise exception 'illegal';end if;
 if k='deny' then return jsonb_set(s,'{review,denied}','true');end if;
 return jsonb_set(s,'{review,votes}',votes||to_jsonb(i));
end $$;

-- Original Arramooz and Ayaspell dictionary from kelma.html.
create table gold.words(word text primary key,egy boolean not null);
insert into gold.words select unnest(string_to_array($dict$آئل آبد آبق آبه آبي آتن آتى آتي آثر آثم آجر آجل آجن آخذ آخر آخى آدب آدم آذن آذى آرب آرق آري آزر آزف آزم آزى آسف آسن آسى آسي آفة آفل آكد آكر آكل آلة آلف آلم آلى آلي آمر آمس آمل آمن آنا آنث آنس آنض آنف آنق آنك آني آها آهة آهل آوى آيا آيب آية آيت آيل أإن أبأ أبا أبت أبث أبح أبد أبر أبز أبس أبش أبص أبض أبط أبق أبك أبل أبن أبه أبو أبى أبي أتا أتل أتم أتن أتى أتي أثأ أثا أثث أثر أثف أثل أثم أثى أجأ أجج أجد أجر أجش أجل أجم أجن أحب أحث أحد أحر أحس أحص أحط أحظ أحق أحك أحل أحم أحن أخا أخت أخذ أخر أخص أخف أخل أخن أخو أخي أدا أدب أدر أدق أدل أدم أدى أذج أذل أذن أذى أذي أرا أرب أرت أرث أرج أرخ أرد أرذ أرز أرس أرش أرض أرط أرف أرق أرك أرم أرن أري أزأ أزا أزب أزج أزح أزر أزف أزق أزك أزل أزم أزى أزي أسا أسد أسر أسس أسف أسك أسل أسن أسى أسي أشب أشت أشح أشد أشر أشع أشل أشم أشن أشى أشي أصا أصت أصح أصد أصر أصص أصل أصم أصي أضب أضج أضر أضل أضم أطر أطل أطم أطن أظل أعج أعد أعز أعف أعق أعم أعن أغا أغذ أغر أغز أغص أغط أغل أغم أغن أفب أفت أفج أفخ أفد أفر أفز أفف أفق أفك أفل أفن أفي أقة أقت أقر أقض أقط أقل أقى أكأ أكب أكد أكر أكف أكل أكم أكن أكى ألا ألب ألت ألث ألج ألح ألخ ألد ألذ ألز ألس ألف ألق ألك ألم ألن أله ألو ألى ألي أما أمة أمت أمج أمح أمد أمر أمس أمص أمض أمع أمل أمم أمن أمه أمو أمي أنا أنب أنة أنت أنث أنح أند أنس أنض أنف أنق أنك أنه أنى أني أهب أهر أهل أهم أهن أهو أهى أهي أوب أوت أوج أود أور أوز أوس أوف أوق أوك أول أوم أون أوه أوى أيا أية أيد أيس أيض أيك أيل أيم أين أيه أيي ؤخر إبر إبط إبل إتب إتش إثر إثم إحن إذا إذن إرب إرث إرم إزب إصر إفك إكس إلا إلف إلق إله إلى إلي إما إمع إنا إنس إنش إنك إنه إني إوز إيا إير إيف إيل إيه ابن است اسم بأج بأر بأز بأس بأش بأن بأه بأى بأي بؤر بؤس بؤل بإن بئر بئس باء باب بات باث باج باح باخ باد باذ بار باز باس باش باص باض باط باظ باع باغ باق باك بال بان باه باي ببر بتأ بتا بتة بتت بتر بتع بتك بتل بته بتي بثا بثر بثط بثع بثق بجا بجح بجد بجر بجس بجع بجل بجم بجن بحة بحت بحث بحح بحر بحز بحش بخا بخت بخر بخز بخس بخص بخع بخق بخل بخن بدء بدأ بدا بدح بدخ بدد بدر بدس بدع بدغ بدل بدن بده بدو بدي بذأ بذؤ بذئ بذا بذح بذخ بذر بذع بذل بذم بذه بذو بذي برء برأ برؤ برئ برا برت برث برج برح برد برر برز برس برش برص برض برع برغ برق برك برم برن بره برى بري بزا بزة بزج بزخ بزر بزع بزغ بزق بزل بزم بزي بسأ بسئ بسة بسر بسط بسق بسل بسم بشا بشت بشر بشع بشق بشك بشم بصا بصة بصر بصع بصق بصل بصم بضة بضع بضك بضم بطء بطأ بطؤ بطة بطح بطر بطش بطغ بطل بطم بطن بظا بظر بعا بعث بعج بعد بعر بعص بعض بعط بعق بعك بعل بعى بغت بغث بغر بغز بغش بغض بغل بغم بغى بغي بفي بقا بقت بقث بقر بقس بقط بقع بقل بقم بقى بقي بكأ بكؤ بكئ بكة بكت بكر بكس بكش بكع بكل بكم بكن بكى بكي بلا بلة بلت بلج بلح بلخ بلد بلص بلط بلع بلغ بلف بلق بلك بلل بلم بله بلى بلي بما بمن بنا بنت بنج بنح بند بنش بنط بنق بنك بنى بني بهأ بهؤ بهئ بها بهت بهث بهج بهر بهز بهس بهش بهص بهض بهظ بهق بهل بهم بهن بهو بهي بوأ بوب بوح بوخ بور بوز بوش بوص بوع بوغ بوق بول بوم بون بوه بوى بيت بيد بير بيض بيع بيل بين تأر تأز تأق تأى تئق تاء تاب تاج تاح تاخ تار تاز تاس تاع تاف تاق تاك تال تام تان تاه تبا تبت تبر تبع تبغ تبل تبن تتر تتك تتل تجر تحت تحف تحم تخت تخذ تخم ترب ترج ترح ترخ ترز ترس ترش ترص ترع ترف ترك تره ترى تسع تطا تعب تعر تعز تعس تعص تعل تعى تغا تغب تغر تغى تفئ تفث تفف تفل تفن تفه تقع تقو تقى تقي تكة تكك تلا تلة تلد تلع تلف تلك تلم تله تلو تلى تلي تمر تمش تمك تمم تمن تمه تنأ تنخ تنس تنك تنم تها تهم تهن توب توت توج تود توق توم توه توى توي تيس تيك تيل تيم تين تيه ثأج ثأر ثأى ثئب ثئد ثئط ثئي ثاء ثاب ثاخ ثار ثاع ثال ثبت ثبج ثبر ثبط ثبق ثبن ثبى ثتم ثتن ثجا ثجر ثجل ثجم ثحج ثخن ثدا ثدغ ثدق ثدن ثدى ثدي ثرا ثرب ثرد ثرط ثرع ثرغ ثرم ثرن ثرى ثري ثطأ ثطئ ثطا ثطع ثطي ثعب ثعر ثعط ثعل ثعم ثغا ثغب ثغر ثغم ثفأ ثفا ثفج ثفر ثفل ثفن ثفى ثقب ثقة ثقف ثقل ثكل ثكم ثكن ثلب ثلة ثلث ثلج ثلخ ثلد ثلط ثلع ثلغ ثلل ثلم ثمأ ثمة ثمج ثمد ثمر ثمغ ثمل ثمن ثنا ثنة ثنت ثنط ثنى ثني ثها ثهت ثوب ثوة ثور ثول ثوم ثوى ثوي ثيب ثيل ثيو جأب جأث جأج جأذ جأر جأش جأص جأف جأل جأى جئث جئر جئز جئل جئي جاء جاب جاج جاح جاخ جاد جار جاز جاس جاش جاض جاظ جاع جاف جاك جال جام جان جاه جاي جبأ جبئ جبا جبب جبة جبج جبح جبخ جبذ جبر جبز جبس جبش جبل جبن جبه جبى جتا جثا جثة جثط جثل جثم جثو جثى جحا جحد جحر جحس جحش جحظ جحف جحل جحم جحن جخا جخر جخف جدا جدب جدة جدث جدح جدد جدر جدس جدش جدع جدف جدل جدم جدى جدي جذا جذب جذذ جذر جذع جذف جذل جذم جذى جرأ جرؤ جرب جرة جرج جرح جرد جرذ جرر جرز جرس جرش جرض جرط جرع جرف جرل جرم جرن جرو جرى جري جزء جزأ جزئ جزة جزح جزر جزز جزع جزف جزل جزم جزى جسأ جسا جسد جسر جسع جسم جسي جشأ جشب جشة جشر جشع جشم جشن جصص جعا جعب جعة جعد جعر جعس جعظ جعف جعل جعم جفأ جفا جفت جفخ جفر جفس جفش جفظ جفع جفف جفل جفن جفو جفى جلأ جلا جلب جلة جلت جلح جلخ جلد جلز جلس جلط جلع جلغ جلف جلق جلل جلم جله جلى جلي جمئ جمة جمح جمخ جمد جمر جمس جمش جمع جمل جمم جمى جنأ جنئ جنب جنة جنح جند جنز جنس جنش جنف جنق جنك جنن جنى جني جهة جهث جهد جهر جهز جهش جهض جهل جهم جهن جهي جوب جوة جوت جوث جوخ جود جور جوز جوع جوف جوق جول جون جوى جوي جيب جيت جيد جير جيش جيف جيل جيم جين جيه حاء حاب حات حاث حاج حاد حاذ حار حاز حاس حاش حاص حاض حاط حاف حاق حاك حال حام حان حاي حبا حبب حبة حبج حبذ حبر حبس حبش حبض حبط حبق حبك حبل حبن حبو حبى حبي حتأ حتا حتة حتد حتر حتش حتف حتك حتل حتم حتن حتى حثا حثث حثر حثل حثم حثى حجأ حجئ حجا حجب حجة حجج حجر حجز حجل حجم حجن حجي حدأ حدئ حدا حدب حدة حدث حدج حدد حدر حدس حدق حدل حدم حدى حدي حذا حذر حذف حذق حذل حذم حذو حذى حذي حرا حرب حرة حرت حرث حرج حرح حرد حرر حرز حرس حرش حرص حرض حرف حرق حرك حرم حرن حرى حري حزأ حزا حزب حزر حزز حزق حزك حزم حزن حزى حسا حسب حسد حسر حسس حسف حسك حسل حسم حسن حسو حسى حسي حشأ حشا حشد حشر حشش حشط حشف حشك حشل حشم حشن حشو حشى حشي حصأ حصئ حصا حصب حصة حصد حصر حصص حصف حصل حصم حصن حصى حصي حضأ حضا حضب حضج حضر حضض حضل حضن حطأ حطا حطب حطة حطر حطط حطم حظا حظب حظر حظل حظي حفأ حفا حفت حفد حفر حفز حفس حفش حفص حفض حفظ حفف حفل حفن حفي حقا حقب حقة حقد حقر حقص حقط حقف حقق حقل حقن حقو حقى حقي حكأ حكة حكد حكر حكش حكل حكم حكى حكي حلأ حلئ حلا حلب حلة حلت حلج حلز حلس حلط حلف حلق حلك حلل حلم حلو حلى حلي حمأ حمئ حما حمة حمت حمد حمر حمز حمس حمش حمص حمض حمط حمق حمك حمل حمم حمو حمى حمي حنأ حنا حنب حنة حنث حنج حنذ حنر حنس حنش حنط حنف حنق حنك حنن حنو حنى حني حوة حوت حوج حود حور حوز حوس حوش حوص حوض حوط حوف حوق حوك حول حوم حوى حيا حية حيث حيد حير حيز حيص حيض حيف حيق حيك حيل حين حيي خاء خاب خات خار خاز خاس خاش خاص خاض خاط خاف خاق خال خام خان خبء خبأ خبئ خبا خبب خبت خبث خبج خبر خبز خبس خبش خبص خبط خبع خبق خبل خبن ختأ ختا ختر ختع ختل ختم ختن خثر خثم خثى خجأ خجئ خجل خجى خجي خدب خدة خدج خدد خدر خدش خدع خدف خدل خدم خدن خدى خذأ خذئ خذا خذع خذف خذق خذل خذم خذي خرء خرئ خرب خرت خرث خرج خرد خرز خرس خرش خرص خرط خرع خرف خرق خرك خرم خزا خزب خزج خزر خزع خزف خزق خزل خزم خزن خزى خزي خسأ خسئ خسة خسر خسس خسف خسق خسل خشا خشب خشت خشر خشع خشف خشل خشم خشن خشى خشي خصب خصر خصص خصف خصل خصم خصى خصي خضب خضة خضد خضر خضع خضف خضل خضم خضن خطأ خطئ خطا خطب خطة خطر خطط خطف خطل خطم خطو خطى خطي خظا خفأ خفا خفة خفت خفج خفد خفر خفس خفش خفض خفع خفف خفق خفى خفي خلأ خلا خلب خلة خلج خلد خلس خلص خلط خلع خلف خلق خلل خلو خلى خلي خمة خمج خمد خمر خمس خمش خمص خمط خمع خمل خمن خنأ خنا خنب خنة خنث خنز خنس خنط خنع خنف خنق خنى خني خوة خوث خوخ خوذ خور خوص خوض خوف خوق خول خون خوى خوي خيب خية خيت خير خيس خيش خيص خيط خيف خيل خيم دأب دأث دأظ دأك دأل دأم دأى دئب دئص دئض داء داب داث داج داح داخ داد دار داس داش داص داع داغ داف داق دال دام دان داه داو داي دبأ دبب دبة دبج دبح دبخ دبر دبس دبش دبغ دبق دبك دبل دبى دبي دثر دثط دثع دجا دجة دجج دجر دجل دجم دجن دجى دجي دحا دحب دحج دحر دحز دحس دحش دحص دحض دحق دحل دحم دحن دحى دخر دخس دخش دخص دخض دخل دخم دخن ددي درء درأ درب درة درج درح درد درر درز درس درش درص درع درف درق درك درم درن دره درى دري دزر دسا دست دسر دسس دسع دسق دسم دسى دشا دشت دشن دصق دعا دعب دعة دعت دعث دعج دعر دعز دعس دعص دعظ دعق دعك دعل دعم دعن دعي دغت دغر دغش دغص دغف دغل دغم دغن دفء دفأ دفؤ دفئ دفا دفة دفر دفس دفع دفف دفق دفل دفن دفي دقة دقر دقس دقع دقق دقل دقم دقن دقي دكأ دكة دكس دكع دكك دكل دكم دكن دلا دلب دلة دلث دلج دلح دلخ دلس دلص دلظ دلع دلغ دلف دلق دلك دلل دلم دله دلو دلى دمث دمج دمخ دمر دمس دمش دمص دمع دمغ دمق دمك دمل دمم دمن دمه دمى دمي دنأ دنؤ دنئ دنا دنح دنخ دنر دنس دنع دنف دنق دنن دنو دنى دني دها دهث دهر دهس دهش دهف دهق دهك دهم دهن دهو دهى دهي دوئ دوب دوت دوح دوخ دود دور دوس دوش دوغ دوف دوق دوك دول دوم دون دوى دوي ديب دية ديث ديخ دير ديس ديك ديل ديم دين ذأب ذأت ذأج ذأح ذأر ذأط ذأف ذأل ذأم ذأى ذؤب ذئب ذئج ذئر ذاب ذات ذاج ذاح ذاد ذار ذاط ذاع ذاف ذاق ذاك ذال ذام ذان ذبب ذبح ذبر ذبل ذجل ذحا ذحج ذحق ذحل ذحى ذخر ذرأ ذرئ ذرا ذرب ذرة ذرح ذرز ذرع ذرف ذرق ذرم ذرو ذرى ذري ذعت ذعج ذعر ذعط ذعف ذعق ذعن ذفر ذفط ذفف ذقط ذقن ذكا ذكر ذكو ذكى ذكي ذلة ذلج ذلغ ذلف ذلق ذلك ذلل ذلى ذمأ ذمة ذمت ذمر ذمط ذمل ذمم ذمه ذمى ذمي ذنب ذها ذهب ذهر ذهل ذهن ذوا ذوب ذود ذوط ذوق ذوو ذوى ذوي ذيب ذيت ذيد ذيل ذين رأب رأد رأس رأف رأم رأى رأي رؤد رؤس رؤف رؤى رئة رئد رئف رئم راء راب راث راج راح راخ راد راز راس راش راص راض راط راع راغ راف راق رال رام ران راه راي ربأ ربا ربب ربة ربت ربث ربج ربح ربخ ربد ربذ ربز ربس ربش ربص ربض ربط ربع ربغ ربق ربك ربل ربو ربى ربي رتأ رتا رتب رتة رتج رتخ رتع رتق رتك رتل رتم رتن رتو رتى رثأ رثا رثة رثد رثط رثع رثم رثى رثي رجا رجب رجة رجح رجد رجز رجس رجع رجف رجل رجم رجن رجى رجي رحا رحب رحض رحل رحم رحى رخا رخة رخص رخف رخم رخو رخى رخي ردء ردأ ردؤ ردة ردج ردح ردخ ردد ردس ردع ردغ ردف ردم ردن رده ردى ردي رذل رذم رذي رزء رزأ رزئ رزب رزة رزح رزخ رزز رزغ رزف رزق رزم رزن رزى رسا رسب رسح رسخ رسع رسغ رسف رسل رسم رسن رسو رسى رسي رشأ رشا رشة رشح رشد رشف رشق رشم رشن رشو رشى رصا رصد رصص رصع رصف رصن رضا رضب رضح رضخ رضد رضع رضف رضم رضن رضى رضي رطأ رطئ رطا رطب رطس رطل رطم رطن رطي رعا رعب رعث رعج رعد رعز رعس رعش رعص رعض رعظ رعف رعق رعل رعم رعن رعو رعى رعي رغا رغب رغث رغد رغس رغش رغف رغل رغم رغن رغى رفء رفأ رفا رفت رفث رفح رفد رفز رفس رفش رفض رفع رفغ رفق رفل رفه رفو رقأ رقا رقب رقة رقح رقد رقز رقش رقص رقط رقع رقق رقم رقن رقى رقي ركا ركب ركة ركح ركد ركز ركس ركض ركع ركك ركل ركم ركن رمأ رمة رمث رمج رمح رمد رمز رمس رمش رمص رمض رمط رمع رمغ رمق رمك رمل رمم رمه رمى رمي رنأ رنا رنة رنح رنخ رنع رنق رنم رنن رنو رنى رها رهب رهج رهد رهز رهس رهش رهص رهط رهف رهق رهك رهل رهن رهو روب روث روج روح رود روز روس روش روض روع روغ روف روق روك رول روم رون روى روي ريا ريب ريث ريح رير ريس ريش ريع ريف ريق ريل ريم رين ريو زأب زأت زأج زأد زأر زأط زأف زأك زأم زأى زئر زئم زاء زاب زات زاج زاح زاخ زاد زار زاط زاع زاغ زاف زاك زال زام زان زاي زبب زبد زبر زبط زبق زبل زبن زبى زجا زجج زجر زجل زجم زجى زحب زحر زحف زحك زحل زحم زحن زخة زخر زخف زخم زدا زدع زرب زرج زرح زرد زرر زرط زرع زرف زرق زرك زرم زرى زري زعا زعب زعج زعر زعط زعف زعق زعل زعم زغب زغد زغر زغف زغل زفة زفت زفد زفر زفن زفى زقا زقب زقح زقع زقف زقق زقم زقن زقى زكأ زكا زكب زكت زكر زكم زكن زكى زكي زلب زلة زلج زلح زلخ زلز زلط زلع زلغ زلف زلق زلل زلم زله زمت زمج زمخ زمر زمط زمع زمق زمك زمل زمم زمن زمه زنأ زنب زنة زنج زنح زنخ زند زنر زنف زنق زنك زنم زنى زها زهد زهر زهف زهق زهك زهل زهم زهن زهو زهى زهي زوج زود زور زوق زول زوم زون زوى زيا زيت زيج زيح زيد زير زيز زيغ زيف زيق زيل زيم زين زيى سأب سأت سأد سأر سأف سأل سأم سأى سؤر سؤف سؤل سئب سئد سئر سئس سئف سئم ساء ساب سات ساج ساح ساخ ساد سار ساس ساط ساع ساغ ساف ساق ساك سال سام سان ساو سبأ سبب سبة سبت سبج سبح سبخ سبد سبر سبس سبط سبع سبغ سبق سبك سبل سبه سبى سبي ستر ستف ستل سته سجا سجح سجد سجر سجس سجع سجف سجق سجل سجم سجن سجى سحا سحب سحت سحج سحر سحط سحف سحق سحل سحم سحن سحى سخأ سخا سخد سخر سخط سخف سخل سخم سخن سخو سخى سخي سدا سدب سدة سدج سدح سدد سدر سدس سدع سدف سدك سدل سدم سدن سدى سدي سذج سرأ سرا سرب سرة سرت سرج سرح سرد سرر سرس سرط سرع سرغ سرف سرق سرك سرم سرو سرى سري سطأ سطا سطح سطر سطع سطل سطم سطو سعة سعد سعر سعط سعف سعل سعم سعن سعى سعي سغب سغر سغل سغم سفا سفة سفت سفح سفد سفر سفط سفع سفق سفك سفل سفن سفه سفى سفي سقب سقت سقد سقر سقط سقع سقف سقل سقم سقى سقي سكب سكة سكت سكر سكع سكف سكك سكم سكن سكي سلأ سلا سلب سلة سلت سلج سلح سلخ سلس سلط سلع سلغ سلف سلق سلك سلم سلو سلى سلي سما سمة سمت سمج سمح سمخ سمد سمر سمط سمع سمق سمك سمل سمم سمن سمه سمو سمى سمي سنا سنة سنت سنج سنح سنخ سند سنط سنع سنف سنق سنم سنن سنه سنو سنى سني سها سهب سهج سهد سهر سهف سهك سهل سهم سهو سهى سوء سوأ سوا سوح سوخ سود سور سوس سوط سوغ سوف سوق سوك سول سوم سون سوى سوي سيء سيئ سيب سيث سيج سيح سيخ سيد سير سيس سيع سيغ سيف سيل سين شأز شأم شأن شأو شؤم شئز شئس شئف شاء شاب شاة شاج شاح شاخ شاد شاذ شار شاس شاش شاص شاط شاظ شاع شاف شاق شاك شال شام شان شاه شاي شبا شبب شبت شبث شبح شبر شبط شبع شبق شبك شبل شبم شبن شبه شتا شتت شتر شتع شتغ شتل شتم شتن شتى شثر شثل شثن شجا شجب شجة شجر شجع شجن شجو شجى شجي شحا شحب شحت شحج شحذ شحر شحط شحف شحك شحل شحم شحن شحى شحي شخب شخت شخر شخز شخس شخص شخط شخل شخم شدا شدة شدح شدخ شدد شدف شدق شدن شده شدو شدى شذا شذب شذذ شذر شذو شذي شرب شرة شرث شرج شرح شرخ شرد شرر شرز شرس شرش شرط شرع شرف شرق شرك شرم شرن شره شرو شرى شري شزا شزب شزر شزن شسب شست شسع شسف ششم شصا شصب شصر شصي شطأ شطب شطة شطح شطر شطس شطط شطع شطف شطم شطن شطي شظف شظى شظي شعا شعب شعث شعر شعط شعف شعل شعن شعي شغا شغب شغر شغز شغف شغل شغي شفا شفة شفت شفر شفز شفط شفع شفف شفق شفن شفه شفى شقأ شقا شقة شقح شقذ شقر شقع شقف شقق شقل شقن شقو شقي شكأ شكئ شكا شكة شكد شكر شكز شكس شكع شكك شكل شكم شكو شكي شلا شلة شلت شلح شلخ شلغ شلف شلق شلل شلن شلو شلى شمت شمج شمخ شمذ شمر شمز شمس شمص شمط شمظ شمع شمق شمل شمم شمي شنأ شنئ شنب شنث شنج شنر شنص شنع شنف شنق شنم شها شهب شهد شهر شهق شهل شهم شهو شهى شهي شوا شوب شوح شور شوس شوش شوص شوط شوع شوف شوق شوك شول شون شوه شوى شوي شيء شيأ شيب شية شيت شيح شيخ شيد شير شيش شيط شيع شيف شيق شيك شيم شين صأم صأى صؤل صئب صئك صئم صئي صاء صاب صات صاج صاح صاخ صاد صار صاص صاع صاغ صاف صاق صاك صال صام صان صبأ صبؤ صبا صبب صبح صبر صبع صبغ صبن صبو صبى صبي صتأ صتا صتع صته صحا صحب صحة صحح صحر صحف صحل صحم صحن صحو صحى صحي صخب صخد صخر صخف صخي صدأ صدؤ صدئ صدح صدد صدر صدع صدغ صدف صدق صدم صدى صدي صرا صرب صرة صرح صرخ صرد صرر صرط صرع صرف صرم صرى صري صعا صعب صعد صعر صعق صعل صغا صغر صغو صغي صفا صفة صفح صفد صفر صفع صفغ صفف صفق صفن صفو صفى صفي صقب صقر صقع صقل صكا صكم صلا صلب صلة صلت صلج صلح صلخ صلد صلع صلف صلق صلم صلى صلي صمأ صمة صمت صمح صمخ صمد صمر صمع صمغ صمل صمم صمى صنة صنج صنخ صنز صنع صنف صنق صنم صنو صها صهب صهد صهر صهل صهى صهي صوب صوة صوت صوح صور صوص صوغ صوف صول صوم صون صوى صوي صيت صيح صيد صير صيغ صيف صين ضأد ضأز ضأن ضأى ضؤل ضئط ضاء ضاب ضاج ضاح ضاد ضار ضاز ضاس ضاط ضاع ضاف ضاق ضاك ضال ضام ضان ضبأ ضبا ضبب ضبة ضبث ضبج ضبح ضبد ضبر ضبس ضبط ضبع ضبن ضبى ضجة ضجر ضجع ضجم ضحا ضحك ضحل ضحو ضحى ضحي ضخز ضخم ضدئ ضدن ضدي ضرأ ضرا ضرب ضرة ضرج ضرح ضرر ضرس ضرط ضرع ضرك ضرم ضرو ضرى ضري ضزن ضعا ضعة ضعز ضعط ضعف ضغا ضغب ضغث ضغط ضغل ضغم ضغن ضفا ضفة ضفد ضفر ضفز ضفس ضفط ضفع ضفف ضفق ضفن ضكز ضلة ضلع ضلل ضمة ضمج ضمخ ضمد ضمر ضمز ضمس ضمن ضمى ضمي ضنأ ضنئ ضنا ضنب ضنط ضنك ضنى ضني ضهب ضهت ضهد ضهر ضهز ضهس ضهل ضهى ضهي ضوء ضوأ ضوج ضور ضوط ضوع ضوى ضوي ضير ضيع ضيف ضيق ضيم طاء طاب طاح طاخ طاد طار طاس طاش طاط طاع طاف طاق طال طام طان طبا طبب طبج طبخ طبر طبز طبع طبق طبل طبن طبى طبي طثأ طثا طثر طجن طحا طحث طحر طحز طحس طحل طحن طحى طخا طخش طخم طرأ طرؤ طرا طرب طرة طرح طرد طرر طرز طرس طرش طرط طرف طرق طرم طرو طرى طري طسأ طسئ طسا طست طسع طسل طسم طسى طسي طشت طعج طعر طعز طعس طعل طعم طعن طغا طغر طغم طغى طغي طفئ طفا طفح طفذ طفر طفس طفش طفف طفق طفل طفن طفو طقة طقس طقم طلا طلب طلة طلث طلح طلس طلع طلغ طلق طلل طلم طله طلى طلي طما طمث طمح طمر طمس طمع طمغ طمل طمن طمو طمى طمي طنأ طنئ طنب طنح طنخ طنش طنف طنن طني طها طهر طهس طهش طهق طهل طهو طهى طهي طوب طوح طود طور طوس طوش طوع طوف طوق طول طوم طوى طوي طيب طية طيح طير طيش طيط طيع طيف طين ظأب ظأت ظأر ظأف ظئر ظاء ظاف ظبي ظرب ظرف ظرى ظري ظعن ظفر ظلة ظلع ظلف ظلل ظلم ظمء ظمأ ظمئ ظمى ظمي ظنة ظنن ظني ظهر عاب عاث عاج عاد عاذ عار عاز عاس عاش عاص عاض عاط عاف عاق عاك عال عام عان عاه عبء عبأ عبا عبت عبث عبد عبر عبس عبش عبط عبق عبك عبل عبم عبى عتا عتب عتد عتر عتف عتق عتك عتل عتم عتن عته عتو عتي عثا عثج عثر عثل عثم عثن عثى عثي عجا عجب عجة عجج عجر عجز عجس عجف عجق عجل عجم عجن عجي عدا عدة عدد عدر عدس عدف عدق عدك عدل عدم عدن عدو عدى عدي عذا عذب عذر عذف عذق عذل عذم عذو عذي عرا عرب عرة عرت عرج عرد عرر عرز عرس عرش عرص عرض عرط عرف عرق عرك عرم عرن عرى عري عزا عزب عزة عزت عزج عزد عزر عزز عزف عزق عزل عزم عزو عزى عزي عسا عسب عسة عسج عسد عسر عسس عسف عسق عسك عسل عسم عسن عسى عسي عشا عشب عشة عشد عشر عشز عشش عشط عشق عشم عشن عشو عشى عشي عصا عصب عصد عصر عصف عصل عصم عصى عصي عضا عضب عضة عضد عضر عضض عضل عضه عضو عطا عطب عطر عطس عطش عطف عطل عطن عطى عظا عظب عظة عظر عظل عظم عظى عظي عفا عفة عفت عفج عفد عفر عفس عفش عفص عفط عفق عفك عفل عفن عفه عفو عفى عفي عقا عقب عقد عقر عقص عقف عقل عقم عقى عكا عكب عكة عكد عكر عكز عكس عكش عكص عكظ عكف عكل عكم عكى علا علب علة علث علج علد علز علس علض علط علف علق علك علل علم علن عله علو على علي عما عمة عمت عمج عمد عمر عمس عمش عمط عمق عمل عمم عمن عمه عمى عمي عنا عنب عنة عنت عنج عنخ عند عنز عنس عنش عنف عنق عنك عنن عنه عنى عني عهب عهد عهر عهل عهن عوج عود عوذ عور عوز عوس عوص عوض عوف عوق عول عوم عون عوى عيا عيب عيث عيد عير عيش عيط عيف عيل عيم عين عيي غاب غات غاث غاج غار غاز غاش غاص غاض غاط غاظ غاف غاق غال غام غان غاو غاي غبأ غبب غبة غبث غبج غبر غبس غبش غبص غبط غبق غبن غبي غتل غتم غثر غثم غثى غثي غجر غدا غدة غدد غدر غدف غدق غدن غدو غدى غدي غذا غذم غذو غذى غرا غرب غرة غرث غرد غرر غرز غرس غرش غرض غرف غرق غرل غرم غرن غرو غرى غري غزا غزة غزر غزل غزو غزى غزي غسا غسر غسق غسل غسم غسن غسي غشا غشت غشش غشم غشى غشي غصب غصة غصص غصن غضا غضب غضة غضر غضض غضف غضن غضى غطا غطس غطش غطف غطل غطم غطى غفا غفر غفق غفل غفى غفي غلا غلب غلة غلت غلث غلج غلس غلط غلظ غلف غلق غلل غلم غلن غلو غلى غلي غما غمة غمت غمج غمد غمر غمز غمس غمش غمص غمض غمط غمق غمل غمم غمن غمى غمي غنة غنث غنج غنص غنض غنظ غنم غنى غني غهب غوث غور غوز غوص غوط غول غوى غوي غيب غية غيث غيد غير غيس غيض غيط غيظ غيل غيم غين فآض فآه فأب فأخ فأد فأر فأس فأف فأق فأل فأم فأن فأو فأى فأي فإذ فإن فإي فئة فئد فئق فاء فات فاج فاح فاخ فاد فار فاز فاس فاش فاص فاض فاظ فاع فاغ فاف فاق فاك فال فان فاه فاو فاي فبخ فبس فبك فبه فبي فتأ فتئ فتا فتة فتت فتح فتخ فتر فتش فتغ فتق فتك فتل فتن فته فتو فتى فتي فثأ فثئ فثج فثغ فثم فجأ فجئ فجا فجر فجس فجش فجع فجل فجم فجي فحا فحث فحج فحس فحش فحص فحض فحل فحم فحى فحي فخت فخج فخخ فخذ فخر فخز فخش فخم فدح فدخ فدر فدش فدع فدغ فدم فدن فدى فذا فذه فذو فذي فرأ فرب فرة فرت فرث فرج فرح فرخ فرد فرز فرس فرش فرص فرض فرط فرع فرغ فرق فرك فرم فرن فره فرو فرى فري فزة فزر فزع فسأ فسئ فسا فسج فسح فسخ فسد فسر فسق فسل فسو فشأ فشا فشة فشج فشح فشخ فشر فشع فشغ فشق فشك فشل فصة فصح فصخ فصد فصص فصع فصل فصم فصى فضا فضة فضح فضخ فضض فضع فضغ فضل فضى فضي فطأ فطئ فطا فطح فطر فطس فطم فطن فطه فظع فظل فعر فعل فعم فعن فغا فغر فغم فغي ففا ففو ففي فقء فقأ فقا فقح فقخ فقد فقر فقس فقش فقص فقط فقع فقم فقه فقي فكة فكر فكش فكع فكك فكل فكم فكن فكه فكي فلأ فلا فلة فلت فلج فلح فلخ فلذ فلز فلس فلط فلع فلغ فلق فلك فلل فلم فلن فله فلو فلى فلي فما فمذ فمع فمن فمي فنح فنخ فند فنس فنط فنع فنق فنك فنن فني فها فهب فهد فهر فهق فهل فهم فهن فهو فهي فوة فوت فوج فوح فود فور فوز فوض فوط فوف فوق فول فوم فون فوه فيء فيأ فيث فيح فيش فيض فيق فيك فيل فيم فين فيه فيي قأب قأى قئب قئم قاء قاب قات قاح قاخ قاد قار قاس قاش قاص قاض قاظ قاع قاف قاق قال قام قان قبا قبب قبة قبث قبج قبح قبر قبس قبص قبض قبط قبع قبل قبن قبو قبى قتا قتب قتة قتت قتد قتر قتع قتل قتم قتن قثا قثم قثى قحا قحب قحة قحث قحد قحر قحز قحص قحط قحف قحل قحم قخا قخر قدا قدة قدح قدد قدر قدس قدع قدف قدم قدو قدى قدي قذة قذذ قذر قذع قذف قذق قذل قذم قذى قذي قرء قرأ قرا قرب قرة قرت قرث قرح قرد قرر قرس قرش قرص قرض قرط قرظ قرع قرف قرق قرم قرن قره قرو قرى قري قزا قزب قزح قزز قزع قزل قزم قزي قسا قسب قسح قسر قسط قسم قسو قسى قسي قشا قشب قشة قشد قشر قشش قشط قشع قشف قشل قشم قصا قصب قصة قصد قصر قصص قصع قصف قصل قصم قصى قصي قضئ قضب قضة قضض قضع قضف قضم قضى قطا قطب قطة قطر قطط قطع قطف قطل قطم قطن قعا قعث قعد قعر قعز قعس قعش قعص قعط قعف قعم قعن قعي قفئ قفا قفة قفح قفخ قفد قفر قفز قفس قفش قفص قفط قفع قفف قفل قفن قفى قلا قلب قلة قلت قلح قلخ قلد قلز قلس قلش قلص قلع قلف قلق قلل قلم قلو قلى قلي قمأ قمؤ قما قمة قمح قمد قمر قمز قمس قمش قمص قمط قمع قمل قمم قمن قمه قمى قنأ قنئ قنا قنب قنة قنت قنح قند قنص قنط قنع قنف قنم قنن قنو قنى قها قهب قهد قهر قهز قهل قهم قهي قوب قوة قوت قود قور قوس قوش قوض قوط قوق قول قوم قوه قوى قوي قيء قيأ قيا قيح قيد قير قيس قيض قيظ قيف قيق قيل قيم قين كأب كأج كأد كأس كأش كأص كأل كأن كأى كأي كإن كئب كاء كاب كاح كاد كار كاز كاس كاش كاص كاع كاف كاك كال كام كان كاه كبا كبب كبة كبت كبث كبح كبد كبر كبس كبش كبع كبل كبن كبى كبي كتا كتب كتح كتع كتف كتل كتم كتن كته كتي كثأ كثب كثة كثج كثح كثر كثع كثف كثل كثم كجم كحب كحت كحث كحص كحل كخم كدأ كدئ كدج كدح كدد كدر كدس كدش كدع كدم كدن كده كدى كدي كذا كذب كذه كذي كرا كرب كرة كرث كرج كرح كرد كرر كرز كرس كرش كرص كرض كرظ كرع كرف كرك كرم كره كرو كرى كري كزب كزز كزم كزى كسأ كسا كسب كسح كسد كسر كسع كسف كسل كسم كسي كشأ كشئ كشا كشب كشة كشح كشد كشر كشط كشع كشف كشك كشم كصم كصى كظا كظب كظة كظر كظم كعا كعب كعر كعز كعك كعل كعم كفء كفأ كفؤ كفة كفت كفح كفخ كفر كفس كفف كفل كفن كفى كفي ككل كلأ كلئ كلا كلب كلة كلت كلح كلخ كلد كلز كلس كلع كلف كلك كلل كلم كله كلى كلي كمء كمأ كمئ كما كمة كمت كمح كمخ كمد كمر كمز كمس كمش كمع كمل كمم كمن كمه كمى كمي كنا كنب كنة كنت كند كنز كنس كنش كنظ كنع كنف كنه كنى كهب كهد كهر كهف كهل كهم كهن كهو كهي كوب كوة كوت كوخ كود كور كوز كوس كوش كوع كوك كول كوم كون كوه كوى كيب كية كيت كيح كيد كير كيس كيف كيل كيم كين كيه لآض لأط لأظ لأف لأم لأن لأى لأي لؤم لؤي لإن لئم لئن لاب لات لاث لاج لاح لاخ لاد لاذ لاز لاس لاص لاط لاظ لاع لاغ لاف لاق لاك لام لان لاه لاو لبأ لبؤ لبب لبة لبت لبث لبج لبح لبخ لبد لبز لبس لبط لبق لبك لبن لبى لبي لتأ لتب لتح لتد لتز لتم لته لتي لثأ لثة لثد لثغ لثق لثم لثى لثي لجأ لجئ لجب لجة لجج لجذ لجف لجم لجن لجي لحا لحب لحت لحج لحد لحز لحس لحص لحط لحظ لحف لحق لحك لحم لحن لحو لحى لحي لخا لخب لخص لخف لخم لخن لخى لخي لدة لدد لدس لدغ لدك لدم لدن لدى لدي لذا لذة لذج لذذ لذع لذم لذه لذى لذي لزأ لزب لزج لزق لزم لزن لسب لست لسد لسع لسم لسن لشا لصا لصب لصة لصص لصغ لصف لصق لصى لصي لضا لضم لطأ لطئ لطا لطث لطح لطخ لطس لطش لطع لطف لطم لطه لطى لطي لظل لظى لظي لعب لعث لعج لعز لعس لعص لعض لعط لعق لعل لعن لغا لغب لغة لغد لغز لغط لغف لغم لغو لغي لفأ لفئ لفا لفة لفت لفح لفخ لفظ لفع لفف لفق لفم لفي لقا لقب لقث لقح لقد لقز لقس لقص لقط لقع لقف لقم لقن لقى لقي لكء لكأ لكئ لكث لكح لكد لكز لكش لكع لكل لكم لكن لكي لمأ لما لمة لمج لمح لمخ لمز لمس لمص لمط لمظ لمع لمق لمك لمم لمن لمى لمي لنا لنش لها لهب لهث لهج لهد لهز لهس لهط لهع لهف لهق لهم لهن لهو لهى لهي لوت لوث لوج لوح لود لوذ لور لوز لوس لوط لوع لوف لوق لوك لوم لون لوه لوى لوي لية ليت ليث ليس ليغ ليف ليق ليل لين مآب مآل مأج مأد مأر مأس مأش مأق مأل مأن مأى مؤج مؤق مؤل مؤن مئر مئس مئق مئل ماء مات ماث ماج ماح ماخ ماد مار ماز ماس ماش ماص ماط ماع ماغ ماك مال مان ماه ماو ماي مبط متا متح متخ متد متر متش متع متك متل متن مته متى مثج مثد مثع مثل مثن مجج مجح مجد مجر مجز مجس مجع مجل مجم مجن محا محب محت محج محر محز محش محص محض محط محق محك محل محم محن محو محى محي مخا مخج مخخ مخر مخض مخط مخق مخل مخم مخن مخي مدب مدة مدح مدخ مدد مدر مدس مدش مدق مدك مدل مدن مده مدى مذح مذر مذع مذق مذل مذم مذى مرء مرأ مرؤ مرئ مرة مرت مرث مرج مرح مرخ مرد مرذ مرر مرز مرس مرش مرص مرض مرط مرع مرغ مرق مرن مره مرو مرى مري مزا مزة مزج مزح مزر مزع مزق مزن مزى مسأ مسا مسة مسح مسخ مسد مسر مسط مسك مسل مسم مسن مسى مشج مشح مشد مشر مشط مشظ مشع مشغ مشق مشك مشل مشن مشو مشى مشي مصب مصت مصح مصخ مصد مصر مصص مصط مصع مصف مصل مضا مضب مضج مضح مضر مضض مضغ مضف مضل مضى مضي مطأ مطا مطب مطح مطخ مطر مطس مطط مطع مطل مطه مطي مظع مظل معا معت معج معد معر معز معس معص معض معط معق معك معل معن معه معى معي مغا مغث مغد مغر مغس مغص مغط مغل مغم مغن مغى مفر مفض مفك مقا مقت مقد مقر مقس مقص مقط مقع مقل مقه مقى مكا مكب مكة مكت مكث مكد مكر مكس مكك مكل مكن مكو مكي ملء ملأ ملؤ ملئ ملا ملة ملث ملج ملح ملخ ملد ملذ ملز ملس ملش ملص ملط ملع ملف ملق ملك ملل ملم ملو ملى ملي مما ممر ممص ممض ممل ممن منأ منا منة منح منذ منش منع منك منن منه منى مني مها مهب مهج مهد مهر مهز مهف مهق مهك مهل مهم مهن مهو مهى موت موج مور موز مول موم مون موه ميت ميج ميح ميد مير ميز ميس ميط ميع ميل ميم مين نآة نأت نأث نأج نأد نأر نأش نأف نأل نأم نأى نأي نئف ناء ناب نات ناج ناح ناد نار ناس ناش ناص ناض ناط ناع ناف ناق ناك نال نام ناه ناي نبأ نبا نبب نبت نبث نبج نبح نبخ نبذ نبر نبز نبس نبش نبص نبض نبط نبع نبغ نبق نبك نبل نبه نبو نبي نتء نتأ نتا نتج نتح نتخ نتر نتس نتش نتض نتع نتغ نتف نتق نتك نتل نتن نثا نثج نثر نثط نثل نثم نثى نجأ نجا نجب نجث نجح نجخ نجد نجذ نجر نجز نجس نجش نجع نجف نجل نجم نجه نجو نجى نجي نحا نحب نحت نحر نحز نحس نحص نحض نحط نحف نحل نحم نحن نحو نحى نخا نخب نخج نخر نخز نخس نخش نخص نخع نخف نخل نخم نخى ندأ ندا ندب ندح ندخ ندد ندر ندس ندش ندص ندغ ندف ندل ندم نده ندى ندي نذخ نذر نذع نذل نرد نزأ نزا نزب نزة نزج نزح نزر نزع نزغ نزف نزق نزك نزل نزه نسء نسأ نسا نسب نسج نسح نسخ نسر نسع نسغ نسف نسق نسك نسل نسم نسى نسي نشء نشأ نشؤ نشا نشب نشج نشح نشد نشر نشز نشص نشط نشع نشغ نشف نشق نشل نشم نشن نشى نشي نصا نصب نصة نصت نصح نصر نصص نصع نصف نصل نصي نضا نضب نضج نضح نضخ نضد نضر نضض نضف نضل نضو نضى نطا نطب نطة نطح نطر نطس نطع نطف نطق نطل نظر نظف نظم نعا نعب نعت نعث نعج نعر نعس نعش نعص نعض نعظ نعق نعل نعم نعى نعي نغا نغب نغت نغر نغز نغش نغص نغض نغف نغق نغل نغم نغو نغى نغي نفا نفة نفت نفث نفج نفح نفخ نفد نفذ نفر نفز نفس نفش نفص نفض نفط نفع نفغ نفق نفل نفه نفى نفي نقا نقب نقة نقث نقح نقخ نقد نقذ نقر نقز نقس نقش نقص نقض نقط نقع نقف نقل نقم نقه نقى نقي نكء نكأ نكب نكت نكث نكح نكخ نكد نكر نكز نكس نكش نكص نكظ نكع نكف نكل نكه نكى نكي نما نمة نمر نمس نمش نمص نمط نمق نمل نمه نمو نمى نمي نهأ نهؤ نهئ نها نهب نهت نهج نهد نهر نهز نهس نهش نهض نهط نهف نهق نهك نهل نهم نهو نهى نهي نوء نوب نوت نوح نوخ نود نور نوس نوص نوط نوع نوف نوق نوك نول نوم نون نوه نوى نوي نيء نيب نية نيح نير نيس نيط نيع نيف نيق نيل نيه نيو هاء هاب هات هاث هاج هاد هار هاز هاس هاش هاص هاض هاط هاع هاف هاك هال هام هان هبا هبب هبة هبت هبث هبج هبد هبذ هبر هبز هبش هبص هبط هبع هبغ هبل هتأ هتئ هتا هتر هتش هتع هتف هتك هتل هتم هتن هثم هثى هجأ هجئ هجا هجب هجج هجد هجر هجس هجش هجص هجع هجف هجل هجم هجن هجو هجى هجي هدء هدأ هدئ هدب هدة هدج هدد هدر هدغ هدف هدك هدل هدم هدن هدى هدي هذأ هذئ هذا هذب هذر هذف هذم هذه هذى هذي هرأ هرئ هرا هرب هرة هرت هرج هرد هرز هرس هرش هرص هرض هرط هرع هرف هرق هرم هرى هري هزء هزأ هزؤ هزئ هزا هزة هزج هزر هزز هزع هزف هزق هزل هزم هسع هشر هشش هشم هصا هصر هصم هضب هضل هضم هطا هطر هطع هطف هطل هفا هفت هفك هقع هقف هقم هقى هكب هكر هكع هلا هلب هلت هلج هلد هلس هلع هلك هلل هلم هلن همأ هما همة همت همج همد همذ همر همز همس همش همط همع همغ همك همل همم همو هنأ هنؤ هنئ هنا هنب هنة هند هنع هنغ هنف هنق هنم هنو هني هوئ هوة هوج هود هور هوز هوس هوش هوع هوف هوك هول هوم هون هوى هوي هيأ هيا هيب هيت هيج هير هيش هيض هيط هيع هيغ هيف هيق هيل هيم هين هيو وآض وآه وأب وأخ وأد وأر وأص وأط وأف وأل وأم وأن وأى وأي وإذ وإن وإي وئب وات واد واط واق وام واه واو وبأ وبؤ وبئ وبخ وبد وبر وبس وبش وبص وبط وبغ وبق وبك وبل وبه وبي وتأ وتب وتح وتخ وتد وتر وتغ وتم وتن وته وتي وثأ وثئ وثب وثج وثر وثغ وثف وثق وثل وثم وثن وجأ وجب وجح وجد وجر وجز وجس وجع وجف وجق وجل وجم وجن وجه وجى وجي وحج وحد وحر وحش وحص وحف وحل وحم وحن وحى وحي وخد وخز وخش وخض وخط وخف وخم وخى وخي ودأ ودئ ودج ودر ودس ودع ودق ودك ودل ودن وده ودى ودي وذء وذأ وذا وذح وذر وذع وذف وذم وذه وذو وذى وذي ورأ ورب ورث ورخ ورد ورذ ورس ورش ورص ورض ورط ورع ورف ورق ورك ورل ورم ورن وره ورى وري وزأ وزب وزة وزر وزع وزغ وزف وزم وزن وزو وزى وسب وسج وسخ وسد وسط وسع وسق وسل وسم وسن وسى وشب وشج وشح وشر وشظ وشع وشغ وشق وشك وشل وشم وشى وشي وصئ وصب وصد وصر وصع وصف وصل وصم وصى وصي وضأ وضؤ وضب وضح وضخ وضر وضع وضف وضم وضن وطء وطأ وطؤ وطئ وطب وطح وطد وطر وطس وطش وطف وطم وطن وطى وظب وظف وظل وعب وعث وعد وعر وعز وعس وعظ وعف وعق وعك وعل وعم وعن وعى وعي وغب وغد وغر وغف وغل وغم وغى وغي وفا وفد وفر وفز وفض وفق وفل وفه وفو وفى وفي وقب وقة وقت وقح وقد وقذ وقر وقس وقش وقص وقط وقظ وقع وقف وقل وقم وقه وقى وقي وكب وكت وكح وكد وكر وكز وكس وكظ وكع وكف وكل وكم وكن وكى وكي ولا ولت ولث ولج ولح ولخ ولد ولذ ولس ولط ولع ولغ ولف ولق ولك ولم ولن وله ولو ولى ولي ومأ وما ومد ومذ ومز ومس ومض ومع ومق ومن ومه ونش ونك ونم ونى وني وهب وهت وهث وهج وهد وهر وهز وهس وهص وهط وهف وهق وهل وهم وهن وهو وهى وهي وول ويب ويح ويل وين يأس يئس ياء يان ياي يبب يبس يتم يتن يخت يدى يدي يرع يسر يشب يشم يصب يصف يعر يغر يفخ يفع يقظ يقن يلا يلق يمم يمن ينع يهم يود يوم$dict$,' ')),false on conflict do nothing;
insert into gold.words select unnest(string_to_array($dict$أوي إدا إدي إزي ابو اهو بوس تيت جدو طفي ظبط عمو غوش كحة كدا ليه مخه ميه نطط هيص$dict$,' ')),true on conflict do nothing;
revoke all on gold.words from public,anon,authenticated;

create function gold.kelma_start(ps jsonb,options jsonb,rev bigint) returns jsonb language plpgsql as $$
declare faces text[]; d jsonb:='[]'; a text; j int; h jsonb; w text; id int:=0;
begin
 if options is null or jsonb_array_length(options)<>2 or options->0 not in ('10','15','20','30','45','60') or
  jsonb_typeof(options->1)<>'boolean' then raise exception 'illegal';end if;
 select array_agg(key order by gen_random_uuid()) into faces
  from jsonb_each_text('{ "ا": 14, "ل": 13, "م": 13, "ر": 13, "ن": 11, "ب": 11, "و": 11, "ي": 11, "ع": 9, "د": 9, "س": 8, "ف": 8, "ه": 8, "ق": 8, "ت": 7, "ح": 7, "ك": 7, "أ": 7, "ج": 6, "ش": 5, "ط": 5, "خ": 4, "ص": 4, "ز": 4, "غ": 3, "ض": 3, "ة": 3, "ث": 2, "ذ": 2, "ى": 2, "ظ": 1, "ء": 1, "ئ": 1, "إ": 1, "آ": 1, "ؤ": 1 }') r cross join lateral generate_series(1,r.value::int);
 while cardinality(faces)>1 loop
  a:=faces[1]; faces:=faces[2:];j:=1;
  while faces[j]=a loop j:=j+1;end loop;
  exit when faces[j] is null;
  id:=id+1;
  d:=d||jsonb_build_object('id',id,'f',jsonb_build_array(a,faces[j]));
  faces:=faces[1:j-1]||faces[j+1:];
 end loop;
 select jsonb_agg(x order by gen_random_uuid()) into d from jsonb_array_elements(d)x;
 for i in 0..jsonb_array_length(ps)-1 loop
  h:='[]';
  for k in 1..7 loop h:=h||(d->0); d:=d-0;end loop;
  ps:=jsonb_set(ps,array[i::text,'hand'],h);
 end loop;
 for k in 1000..1004 loop d:=d||jsonb_build_object('id',k,'joker',true);end loop;
 select jsonb_agg(x order by gen_random_uuid()) into d from jsonb_array_elements(d)x;
 select x into w from unnest(string_to_array('قلم كلب بيت شمس قمر ولد درس بحر جمل ورد نهر باب عين نور فول عيش سهم ملح حبل تين موز دور ليل يوم فيل',' '))x order by gen_random_uuid() limit 1;
 return jsonb_build_object('players',ps,'rev',rev,'phase','play','gid',gen_random_uuid(),'time',options->0,'egy',options->1,
  'word',w,'hist',jsonb_build_array(w),'msg','الكلمة الأولى: '||w,'deck',d,'center','[null,null,null]'::jsonb,
  'used','[]'::jsonb,'turn',0,'n',1,'moderator',ps#>'{0,uid}','deadline',gold.ms()+(options->>0)::int*1000);
end $$;

create function gold.kelma_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare ps jsonb:='[]'; me int; p jsonb; h jsonb;
begin
 for p in select value from jsonb_array_elements(s->'players') loop
  if p->>'uid'=who then me:=jsonb_array_length(ps); h:=p->'hand';end if;
  ps:=ps||jsonb_build_object('name',p->'name','cards',jsonb_array_length(p->'hand'));
 end loop;
 if me is null then raise exception 'not seated';end if;
 return (s-array['players','deck','used','center','reject','review','moderator'])||
  jsonb_build_object('players',ps,'me',me,'hand',h,'manager',who=s->>'moderator',
   'deck',jsonb_array_length(s->'deck'),'reject',case when who=s->>'moderator' then s#>'{reject,word}' end,
   'review',case when s ? 'review' then jsonb_build_object('word',s#>'{reject,word}',
    'confirmed',(s#>'{review,votes}') @> jsonb_build_array(me)) end);
end $$;

create function gold.kelma_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
<<kelma_step>>
declare ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); i int:=(s->>'turn')::int;
 k text:=cmd->>'kind'; ms bigint:=gold.ms(); rev bigint:=(s->>'rev')::bigint; late boolean:=ms>=(s->>'deadline')::bigint;
 card jsonb; h jsonb; d jsonb:=s->'deck'; used jsonb:=s->'used'; history jsonb:=s->'hist';
 idx int; pos int; letter text; word text; apply boolean:=false; draw boolean:=false; msg text; r jsonb:=s->'reject';
begin
 if s->>'phase'<>'play' or k is null or late<>(k='expire') or not ps @> jsonb_build_array(jsonb_build_object('uid',who))
  then raise exception 'illegal';end if;
 if expected is distinct from rev and k not in ('confirm','deny') then raise exception 'stale';end if;
 if s ? 'review' then
  if not late then s:=gold.review(s,who,expected,k);end if;
  if late or s#>>'{review,denied}'='true' then
   s:=s-'reject'; msg:='الاعتراض ما اتقبلش';
  elsif (s#>'{review,votes}') @> (s#>'{review,required}') then
   i:=(r->>'seat')::int; pos:=(r->>'pos')::int; word:=r->>'word'; card:=r->'card';apply:=true;
   if r->>'drawn' is not null then
    select coalesce(jsonb_agg(x order by j),'[]') into h from jsonb_array_elements(ps->i->'hand') with ordinality t(x,j)
      where x->'id'<>r#>'{drawn,id}';
    ps:=jsonb_set(ps,array[i::text,'hand'],h);
    select jsonb_agg(x order by gen_random_uuid()) into d from jsonb_array_elements(d||(r->'drawn'))x;
   end if;
  else return s||jsonb_build_object('rev',rev+1);end if;
  s:=s-'review';
 elsif k='accept' and who=s->>'moderator' and r is not null then
  return s||jsonb_build_object('review',jsonb_build_object('from',rev+1,'votes','[]'::jsonb,
   'required',(select jsonb_agg(j) from generate_series(0,n-1)j)),'deadline',ms+30000,'rev',rev+1);
 else
  if not late and ps->i->>'uid'<>who then raise exception 'illegal';end if;
  s:=s-'reject';
  if k='play' then
   select x into card from jsonb_array_elements(ps->i->'hand') x where x->'id'=cmd->'card';
   pos:=(cmd->>'at')::int;
   letter:=case when card ? 'joker' then cmd->>'letter' else card->'f'->>(case when cmd->>'side'='1' then 1 else 0 end) end;
   if card is null or pos is null or pos not between 0 and 2 or letter is null or letter!~'^[ء-غف-ي]$'
     or substr(s->>'word',pos+1,1)=letter then raise exception 'illegal'; end if;
   word:=overlay(s->>'word' placing letter from pos+1 for 1);
   apply:=exists(select from gold.words w where w.word=kelma_step.word and (not w.egy or (s->>'egy')::boolean));
   draw:=not apply;
  elsif k in ('draw','expire') then draw:=true;
  else raise exception 'illegal'; end if;
  s:=s||jsonb_build_object('turn',(i+1)%n);
 end if;
 if draw then
  if d='[]' then
   select coalesce(jsonb_agg(x order by gen_random_uuid()),'[]') into d from jsonb_array_elements(used)x;
   used:='[]';
  end if;
  if d<>'[]' then ps:=jsonb_set(ps,array[i::text,'hand'],(ps->i->'hand')||(d->0));end if;
  if k='play' then
   s:=s||jsonb_build_object('reject',jsonb_build_object('seat',i,'word',word,'pos',pos,'card',card,'drawn',d->0));
   msg:='❌ «'||word||'» مش في القاموس';
  else msg:=case when late then '⏰ الوقت خلص' else (ps->i->>'name')||' سحب كارت' end;end if;
  d:=d-0;
 elsif apply then
  select j-1 into strict idx from jsonb_array_elements(ps->i->'hand') with ordinality f(x,j) where x=card;
  h:=(ps->i->'hand')-idx;
  ps:=jsonb_set(ps,array[i::text,'hand'],h);
  if s->'center'->pos<>'null' then used:=used||(s->'center'->pos);end if;
  history:=history||to_jsonb(word);
  if jsonb_array_length(history)>4 then history:=history-0;end if;
  s:=jsonb_set(s-'reject',array['center',pos::text],card)||jsonb_build_object('word',word,'hist',history);
  msg:='✅ '||(ps->i->>'name')||' كتب «'||word||'»';
  if h='[]' then s:=s||jsonb_build_object('phase','over','winner',i);end if;
 end if;
 return s||jsonb_build_object('rev',rev+1,'players',ps,'deck',d,'used',used,'msg',msg,'n',(s->>'n')::int+1,
  'deadline',case when s->>'phase'='over' then 0 else ms+(s->>'time')::int*1000 end);
end $$;

-- Team decisions are proposals. Votes represent teams, never caller-supplied IDs.
create function gold.team_vote(s jsonb,who text,expected bigint,k text) returns jsonb language plpgsql as $$
declare t int; rev bigint:=(s->>'rev')::bigint; review jsonb:=s->'review'; votes jsonb:=review->'votes';
begin
 select (p->>'t')::int into t from jsonb_array_elements(s->'players') p where p->>'uid'=who;
 if t is null or t not in (0,1) or k is null or k not in ('confirm','deny') or expected is null or
  expected not between (review->>'from')::bigint and rev or gold.ms()>=(s->>'deadline')::bigint or
  votes @> jsonb_build_array(t) then raise exception 'illegal';end if;
 if k='deny' then return jsonb_set(s,'{review,denied}','true');end if;
 return jsonb_set(s,'{review,votes}',votes||to_jsonb(t));
end $$;

create table gold.hive_questions(letter text,id int,content jsonb,primary key(letter,id));
revoke all on gold.hive_questions from public,anon,authenticated;
insert into gold.hive_questions select key,j,x from jsonb_each($hive${"أ":[["ما عاصمة اليونان؟","أثينا",1],["ما المحيط الذي يفصل أمريكا عن أوروبا؟","الأطلسي",1],["محافظة في صعيد مصر فيها السد العالي؟","أسوان",1],["حيوان بيتقال عليه ملك الغابة؟","أسد",1],["ما عاصمة تركيا؟","أنقرة",2],["العالم اللي صاغ نظرية النسبية؟","أينشتاين",2],["الدولة اللي عاصمتها بوينس آيرس؟","الأرجنتين",2],["أصغر قارة في العالم من حيث المساحة؟","أستراليا",2],["ما عاصمة هولندا؟","أمستردام",2],["ما عاصمة إريتريا؟","أسمرة",3],["ما عاصمة كازاخستان الحالية؟","أستانا",3],["العنصر الكيميائي اللي رمزه O؟","الأكسجين",3],["الملك الفرعوني اللي دعا لعبادة آتون؟","إخناتون",3]],"ب":[["ما عاصمة العراق؟","بغداد",1],["ما عاصمة ألمانيا؟","برلين",1],["طائر لا يطير ويعيش في القطب الجنوبي؟","البطريق",1],["فاكهة صيفي قشرتها خضرا وقلبها أحمر؟","بطيخ",1],["ما عاصمة البرازيل؟","برازيليا",2],["دولة أوروبية عاصمتها بروكسل؟","بلجيكا",2],["العالم المسلم صاحب كتاب «القانون المسعودي»؟","البيروني",2],["المحافظة المصرية اللي عاصمتها دمنهور؟","البحيرة",2],["ما عاصمة سلوفاكيا؟","براتيسلافا",3],["المدينة الأثرية المنحوتة في الصخر في الأردن؟","البتراء",3],["مخترع التليفون اللي اتسجلت البراءة باسمه (اسم العيلة)؟","بيل",3],["أعمق بحيرة في العالم، في سيبيريا؟","بايكال",3]],"ت":[["دولة عاصمتها أنقرة؟","تركيا",1],["زاحف ضخم فكه قوي وبيعيش في النيل؟","تمساح",1],["ثمرة النخلة اللي بنفطر عليها في رمضان؟","تمر",1],["دولة عربية في شمال أفريقيا عاصمتها بنفس اسمها تقريبًا وفيها قرطاج؟","تونس",1],["دولة آسيوية عاصمتها بانكوك؟","تايلاند",2],["الجهاز اللي بنقيس بيه درجة الحرارة؟","الترمومتر",2],["دولة أفريقية في وسط القارة عاصمتها إنجامينا؟","تشاد",2],["ملك فرعوني صغير اتلقت مقبرته كاملة تقريبًا سنة 1922؟","توت عنخ آمون",2],["ما عاصمة ألبانيا؟","تيرانا",3],["أعلى بحيرة صالحة للملاحة في العالم، بين بيرو وبوليفيا؟","تيتيكاكا",3],["ما عاصمة جورجيا؟","تبليسي",3],["الفرعون صاحب الانتصار في معركة مجدو؟","تحتمس الثالث",3]],"ث":[["حيوان مشهور بالمكر؟","ثعلب",1],["زاحف طويل بلا أرجل؟","ثعبان",1],["نبات ريحته قوية ورأسه متقسمة فصوص؟","ثوم",1],["ذكر البقر؟","ثور",1],["العدد اللي بييجي بعد سبعة؟","ثمانية",2],["الجهاز اللي بيحفظ الأكل ساقع، اسمه بالعربي؟","الثلاجة",2],["حاصل قسمة واحد على تلاتة اسمه إيه ككسر؟","ثلث",2],["القوم اللي اتبعت لهم سيدنا صالح؟","ثمود",3],["الصحابي الملقب بخطيب الأنصار؟","ثابت بن قيس",3],["جبل مشهور في مكة قريب من منى؟","ثبير",3]],"ج":[["حيوان لقبه سفينة الصحراء؟","جمل",1],["خضار برتقالي مشهور إنه مفيد للنظر؟","جزر",1],["المحافظة المصرية اللي فيها أهرامات خوفو وخفرع ومنقرع؟","الجيزة",1],["دولة عربية صغيرة في القرن الأفريقي على مدخل البحر الأحمر؟","جيبوتي",1],["دولة كاريبية عاصمتها كينغستون؟","جامايكا",2],["أكبر جزيرة في العالم؟","جرينلاند",2],["العالم المسلم الملقب بأبو الكيمياء، ... بن حيان؟","جابر",2],["المضيق اللي بيفصل المغرب عن إسبانيا؟","جبل طارق",3],["العالم الإيطالي اللي وجّه التلسكوب للسما واكتشف أقمار المشتري؟","جاليليو",3],["ما عاصمة جنوب السودان؟","جوبا",3],["مؤلف «رحلات جليفر»؟ قولوا اسمه الأول","جوناثان",3],["أكبر دولة عربية في المساحة؟","الجزائر",2]],"ح":[["أضخم الثدييات البحرية؟","الحوت",1],["طائر استخدموه زمان في نقل الرسائل؟","الحمام",1],["مدينة سورية مشهورة بقلعتها؟","حلب",1],["معدن بينجذب للمغناطيس وبيصدّي؟","الحديد",1],["المدينة السورية المشهورة بالنواعير؟","حماة",2],["الشاعر المصري الملقب بشاعر النيل؟","حافظ إبراهيم",2],["المعركة اللي انتصر فيها صلاح الدين على الصليبيين سنة 1187؟","حطين",2],["زاحف بيغيّر لونه على حسب المكان؟","الحرباء",2],["ملكة فرعونية بنت معبد الدير البحري؟","حتشبسوت",3],["صاحب أقدم قوانين مشهورة في بابل؟","حمورابي",3],["مدينة في العراق قريبة من آثار بابل ومركز محافظة بابل؟","الحلة",3],["الخليفة الفاطمي اللي لقبه «... بأمر الله» وليه جامع في شارع المعز؟","الحاكم",3]],"خ":[["ما عاصمة السودان؟","الخرطوم",1],["ملك فرعوني بنى الهرم الأكبر؟","خوفو",1],["خضار أخضر طويل بيدخل في السلطة وبيتخلل؟","خيار",1],["فاكهة صيفي قشرتها ناعمة بزغب وجواها نواية كبيرة؟","خوخ",1],["الرسم اللي بيوضح البلاد والبحار؟","الخريطة",2],["الملك الفرعوني صاحب الهرم الأوسط؟","خفرع",2],["المدينة الفلسطينية اللي فيها الحرم الإبراهيمي؟","الخليل",2],["الصحابي الملقب بسيف الله المسلول؟","خالد بن الوليد",2],["العالم المسلم اللي أسس علم الجبر؟","الخوارزمي",3],["الشاعرة العربية المشهورة برثاء أخوها صخر؟","الخنساء",3],["الواحة المصرية اللي عاصمة الوادي الجديد؟","الخارجة",3],["المسطح المائي اللي بتطل عليه الكويت وقطر والبحرين؟","الخليج العربي",3]],"د":[["ما عاصمة سوريا؟","دمشق",1],["ما عاصمة قطر؟","الدوحة",1],["حيوان بحري ذكي من الثدييات بينط فوق المية؟","الدولفين",1],["حيوان ضخم فروه تقيل وبيحب العسل؟","الدب",1],["دولة أوروبية عاصمتها كوبنهاجن؟","الدنمارك",2],["المحافظة المصرية المشهورة بصناعة الأثاث؟","دمياط",2],["عاصمة محافظة البحيرة؟","دمنهور",2],["العالم صاحب نظرية التطور؟","داروين",2],["عاصمة بنجلاديش؟","دكا",3],["ما عاصمة تنزانيا الرسمية؟","دودوما",3],["الروائي الإنجليزي صاحب «أوليفر تويست»؟","ديكنز",3],["ما عاصمة أيرلندا؟","دبلن",3]],"ذ":[["معدن أصفر ثمين؟","الذهب",1],["حيوان مفترس بيعوي ومن فصيلة الكلبيات؟","الذئب",1],["حشرة طايرة صغيرة بتقف على الأكل؟","ذبابة",1],["نبات من حبوبه بنعمل الفشار؟","الذرة",1],["عكس كلمة أنثى؟","ذكر",2],["الجزء اللي تحت الشفايف في الوش؟","الذقن",2],["عكس كلمة غباء؟","ذكاء",2],["لقب الصحابية أسماء بنت أبي بكر: ... النطاقين؟","ذات",3],["لقب سيدنا يونس عليه السلام: ... النون؟","ذو",3],["المعركة المشهورة اللي انتصر فيها العرب على الفرس: يوم ... قار؟","ذي",3],["السورة رقم 51 في ترتيب المصحف؟","الذاريات",3]],"ر":[["ما عاصمة السعودية؟","الرياض",1],["ما عاصمة إيطاليا؟","روما",1],["فاكهة مليانة حبوب حمرا ولها تاج؟","رمان",1],["مدينة مصرية اتلقى عندها الحجر اللي فك رموز الهيروغليفية؟","رشيد",1],["عاصمة المغرب؟","الرباط",2],["العضو المسؤول عن التنفس؟","الرئة",2],["المدينة الفلسطينية اللي فيها معبر بين غزة ومصر؟","رفح",2],["الملك الفرعوني صاحب معبد أبو سمبل؟","رمسيس الثاني",2],["عاصمة لاتفيا؟","ريجا",3],["عاصمة آيسلندا؟","ريكيافيك",3],["العالم المسلم الطبيب صاحب كتاب «الحاوي»؟","الرازي",3],["الرسام الهولندي صاحب لوحة «دورية الليل»؟","رامبرانت",3]],"ز":[["أطول حيوان على وجه الأرض؟","الزرافة",1],["شجرة مباركة بنعصر ثمارها زيت؟","الزيتون",1],["عاصمة محافظة الشرقية؟","الزقازيق",1],["حيوان أفريقي مخطط أبيض وأسود؟","الزيبرا",1],["دولة أفريقية عاصمتها لوساكا؟","زامبيا",2],["الهزة الأرضية العنيفة؟","زلزال",2],["الزعيم المصري قائد ثورة 1919؟","زغلول",2],["دولة أفريقية عاصمتها هراري؟","زيمبابوي",3],["العالم المصري الحاصل على نوبل في الكيمياء (اسم العيلة)؟","زويل",3],["جزيرة تابعة لتنزانيا مشهورة بالتوابل؟","زنجبار",3],["زوجة هارون الرشيد اللي اتسمت باسمها عين مية لسقاية الحجاج؟","زبيدة",3]],"س":[["دولة عاصمتها دمشق؟","سوريا",1],["محافظة في صعيد مصر بين أسيوط وقنا؟","سوهاج",1],["زاحف بطيء شايل بيته على ضهره؟","السلحفاة",1],["مدينة مصرية على البحر الأحمر عند المدخل الجنوبي للقناة؟","السويس",1],["دولة أوروبية عاصمتها ستوكهولم؟","السويد",2],["جزيرة ودولة في المحيط الهندي جنوب الهند، مشهورة بالشاي؟","سريلانكا",2],["شبه الجزيرة المصرية اللي فيها جبل الطور؟","سيناء",2],["عاصمة كوريا الجنوبية؟","سيول",3],["عاصمة تشيلي؟","سانتياغو",3],["النحوي الشهير صاحب «الكتاب»؟","سيبويه",3],["عاصمة البوسنة والهرسك؟","سراييفو",3]],"ش":[["أقرب نجم لكوكب الأرض؟","الشمس",1],["محافظة مصرية عاصمتها الزقازيق؟","الشرقية",1],["قرد من القردة العليا مشهور بالذكاء؟","الشمبانزي",1],["فاكهة صيفي صفرا من عيلة البطيخ وريحتها حلوة؟","شمام",1],["المدينة الإماراتية اللي بين دبي وعجمان؟","الشارقة",2],["المدينة السياحية المصرية في جنوب سيناء، ... الشيخ؟","شرم",2],["الشاعر الملقب بأمير الشعراء؟","شوقي",2],["ما فصل السنة اللي المطر فيه كتير؟","الشتاء",2],["الكاتب الإنجليزي صاحب مسرحية «هاملت»؟","شكسبير",3],["العالم الفرنسي اللي فك رموز الهيروغليفية؟","شامبليون",3],["الموسيقار البولندي المشهور بمقطوعات البيانو؟","شوبان",3],["السلطانة اللي حكمت مصر بعد وفاة الملك الصالح: ... الدر؟","شجر",3]],"ص":[["ما عاصمة اليمن؟","صنعاء",1],["طائر جارح بيستخدموه في الصيد؟","الصقر",1],["دولة آسيوية فيها السور العظيم؟","الصين",1],["مدينة ساحلية في جنوب لبنان؟","صيدا",1],["دولة أفريقية عاصمتها مقديشو؟","الصومال",2],["القائد اللي استرد القدس سنة 1187؟","صلاح الدين",2],["الاسم الشائع لجنوب مصر؟","الصعيد",2],["عاصمة بلغاريا؟","صوفيا",3],["دولة أوروبية عاصمتها بلجراد؟","صربيا",3],["المدينة اللبنانية القديمة المشهورة بصبغة الأرجوان؟","صور",3],["المدينة العمانية الساحلية في الشمال المرتبطة بالسندباد؟","صحار",3]],"ض":[["حيوان برمائي صوته نقيق؟","الضفدع",1],["حيوان مفترس صوته شبه الضحك؟","الضبع",1],["عكس كلمة قوي؟","ضعيف",1],["سنّة عريضة في آخر الفم بتطحن الأكل؟","ضرس",1],["العظمة اللي بتحمي القلب مع إخواتها في الصدر؟","ضلع",2],["عكس كلمة نفع؟","ضرر",2],["عكس كلمة واسع؟","ضيق",2],["الحرف اللي اللغة العربية بتتسمى بيه: لغة ال...؟","الضاد",3],["الزاحف الصحراوي المشهور بذيله الشوكي؟","الضب",3],["مبلغ بتحصّله الدولة على الدخل أو البضايع؟","ضريبة",3]],"ط":[["ما عاصمة اليابان؟","طوكيو",1],["ما عاصمة إيران؟","طهران",1],["مدينة مصرية فيها مسجد السيد البدوي؟","طنطا",1],["طائر مشهور بذيله الملون الكبير؟","الطاووس",1],["عاصمة ليبيا؟","طرابلس",2],["المدينة السعودية المشهورة بالورد؟","الطائف",2],["الأديب المصري الملقب بعميد الأدب العربي؟","طه حسين",2],["المدينة المغربية المطلة على مضيق جبل طارق؟","طنجة",2],["عاصمة أوزبكستان؟","طشقند",3],["القائد المسلم اللي فتح الأندلس، ... بن زياد؟","طارق",3],["الشاعر الجاهلي صاحب المعلقة، ... بن العبد؟","طرفة",3],["الاسم المصري القديم المعرّب لمدينة الأقصر؟","طيبة",3]],"ظ":[["حيوان رشيق من الغزلان؟","ظبي",1],["بينمو في أطراف الصوابع وبنقصّه؟","ظفر",1],["عكس كلمة النور؟","الظلام",1],["الجزء الخلفي من الجسم بين الرقبة والوسط؟","الظهر",1],["الحيز المعتم اللي بيعمله الجسم لما يحجب النور؟","ظل",2],["عكس كلمة العدل؟","الظلم",2],["عكس كلمة اختفاء؟","ظهور",2],["لقب حاكم مملوكي هو بيبرس: الملك ال...؟","الظاهر",3],["المحافظة العمانية اللي مركزها عبري: محافظة ال...؟","الظاهرة",3],["الإناء أو الغلاف اللي بنحط فيه الجواب؟","ظرف",3],["الشدة العالية من العطش؟","ظمأ",3]],"ع":[["ما عاصمة الأردن؟","عمّان",1],["كائن بثمان أرجل بينسج خيوط؟","العنكبوت",1],["سائل حلو بينتجه النحل؟","العسل",1],["طائر صغير بيزقزق؟","عصفور",1],["الدولة العربية اللي عاصمتها مسقط؟","عُمان",2],["المدينة اليمنية الساحلية المشهورة في الجنوب؟","عدن",2],["العالم المسلم اللي حاول الطيران، ... بن فرناس؟","عباس",2],["الأديب المصري صاحب «العبقريات»؟","العقاد",2],["المعركة اللي انتصر فيها المماليك على المغول سنة 1260؟","عين جالوت",3],["الميناء الأردني الوحيد على البحر الأحمر؟","العقبة",3],["الشاعر الفارس الجاهلي صاحب المعلقة المحب لعبلة؟","عنترة",3]],"غ":[["حيوان رشيق بيضرب بيه المثل في الجمال؟","الغزال",1],["طائر أسود صوته نعيق؟","الغراب",1],["دولة في غرب أفريقيا عاصمتها أكرا؟","غانا",1],["محافظة مصرية عاصمتها طنطا؟","الغربية",1],["المدينة الفلسطينية الساحلية على البحر المتوسط جنب الحدود المصرية؟","غزة",2],["المكان المليان شجر كتير متلاصق؟","غابة",2],["الفجوة أو الكهف في الجبل، زي حراء؟","غار",2],["دولة أفريقية عاصمتها كوناكري؟","غينيا",2],["المدينة الإسبانية آخر معقل للمسلمين في الأندلس؟","غرناطة",3],["الزعيم الهندي صاحب سياسة اللاعنف؟","غاندي",3],["دولة في أمريكا الوسطى عاصمتها بنفس اسمها تقريبًا؟","غواتيمالا",3]],"ف":[["دولة عاصمتها باريس؟","فرنسا",1],["أضخم حيوان بري؟","الفيل",1],["محافظة مصرية فيها بحيرة قارون؟","الفيوم",1],["حشرة بأجنحة ملونة جميلة؟","فراشة",1],["دولة آسيوية عاصمتها مانيلا؟","الفلبين",2],["دولة في أمريكا الجنوبية عاصمتها كاراكاس؟","فنزويلا",2],["النهر اللي بيمر بالعراق وسوريا مع دجلة؟","الفرات",2],["المدينة المغربية المشهورة بجامعة القرويين؟","فاس",2],["عاصمة النمسا؟","فيينا",3],["عاصمة ليتوانيا؟","فيلنيوس",3],["الفيلسوف المسلم الملقب بالمعلم الثاني؟","الفارابي",3],["الرسام الهولندي صاحب لوحة «ليلة النجوم»؟","فان جوخ",3]],"ق":[["ما عاصمة مصر؟","القاهرة",1],["التابع الطبيعي للأرض؟","القمر",1],["حيوان أليف صوته مواء؟","قطة",1],["محافظة في صعيد مصر فيها معبد دندرة؟","قنا",1],["الدولة العربية اللي عاصمتها الدوحة؟","قطر",2],["المدينة الفلسطينية اللي فيها المسجد الأقصى؟","القدس",2],["دولة جزيرة في البحر المتوسط عاصمتها نيقوسيا؟","قبرص",2],["السلطان المملوكي اللي هزم المغول في عين جالوت؟","قطز",2],["المدينة التونسية المشهورة بجامع عقبة بن نافع؟","القيروان",3],["المدينة الأندلسية المشهورة بمسجدها الكبير وكانت عاصمة الخلافة هناك؟","قرطبة",3],["القلعة المملوكية على البحر في الإسكندرية: قلعة ...؟","قايتباي",3],["مدينة جزائرية مشهورة بالجسور المعلقة؟","قسنطينة",3]],"ك":[["دولة خليجية اسم عاصمتها من نفس اسمها؟","الكويت",1],["حيوان أسترالي بينط وشايل صغيره في كيس؟","الكنغر",1],["فاكهة صغيرة حمرا مدورة بنواية، بنزين بيها التورتة؟","كرز",1],["ما عاصمة أوكرانيا؟","كييف",1],["الدولة اللي عاصمتها أوتاوا؟","كندا",2],["دولة أفريقية عاصمتها نيروبي؟","كينيا",2],["عاصمة أفغانستان؟","كابول",2],["عاصمة نيبال؟","كاتماندو",3],["العالم البولندي صاحب نظرية إن الشمس مركز المجموعة؟","كوبرنيكوس",3],["العنصر الكيميائي اللي رمزه S؟","الكبريت",3],["عاصمة أوغندا؟","كمبالا",3]],"ل":[["ما عاصمة بريطانيا؟","لندن",1],["دولة عربية عاصمتها بيروت؟","لبنان",1],["فاكهة حمضية صفرا حامضة؟","ليمون",1],["دولة عربية عاصمتها طرابلس؟","ليبيا",1],["المدينة السورية اللي فيها أكبر ميناء في البلد؟","اللاذقية",2],["العضو اللي بنتذوق بيه؟","اللسان",2],["الحجر الكريم اللي بيطلع من المحار؟","اللؤلؤ",2],["ما عاصمة البرتغال؟","لشبونة",2],["عاصمة بيرو؟","ليما",3],["عاصمة أنجولا؟","لواندا",3],["عاصمة توجو؟","لومي",3],["الرسام الإيطالي صاحب الموناليزا (اسمه الأول)؟","ليوناردو",3]],"م":[["ما عاصمة إسبانيا؟","مدريد",1],["ما عاصمة روسيا؟","موسكو",1],["محافظة مصرية لقبها عروس الصعيد؟","المنيا",1],["الكوكب المعروف بالكوكب الأحمر؟","المريخ",1],["دولة آسيوية عاصمتها كوالالمبور؟","ماليزيا",2],["الأديب المصري الحاصل على نوبل في الأدب، نجيب ...؟","محفوظ",2],["دولة بتحد الولايات المتحدة من الجنوب؟","المكسيك",2],["المضيق اللي بين اليمن وجيبوتي: باب ال...؟","المندب",2],["عاصمة الفلبين؟","مانيلا",3],["عاصمة بيلاروسيا؟","مينسك",3],["الرحالة البرتغالي اللي بدأ أول رحلة حول العالم؟","ماجلان",3],["العالمة اللي أخدت جايزة نوبل مرتين، ... كوري؟","ماري",3]],"ن":[["ما أطول نهر في أفريقيا؟","النيل",1],["أكبر طائر على الأرض، ما بيطيرش؟","النعامة",1],["حشرة بتعمل العسل؟","النحلة",1],["قط كبير مفترس فروه مخطط؟","نمر",1],["دولة أوروبية عاصمتها أوسلو؟","النرويج",2],["أكبر دولة أفريقية في عدد السكان؟","نيجيريا",2],["الملكة الفرعونية زوجة إخناتون المشهورة بتمثال رأسها؟","نفرتيتي",2],["العالم صاحب قوانين الحركة والجاذبية؟","نيوتن",2],["عاصمة النيجر؟","نيامي",3],["عاصمة قبرص؟","نيقوسيا",3],["الغاز اللي بيمثل أكبر نسبة في الهوا؟","النيتروجين",3],["ملك الحبشة اللي استقبل المسلمين المهاجرين (لقبه)؟","النجاشي",3]],"ه":[["أكبر محيطات العالم؟","الهادي",1],["دولة آسيوية عاصمتها نيودلهي؟","الهند",1],["طائر اتذكر في قصة سيدنا سليمان؟","الهدهد",1],["بناء فرعوني ضخم قاعدته مربعة وقمته مدببة؟","الهرم",1],["دولة أوروبية مشهورة بالطواحين والتوليب (اسمها الشائع)؟","هولندا",2],["المدينة اليابانية اللي اتضربت بأول قنبلة ذرية؟","هيروشيما",2],["دولة أوروبية عاصمتها بودابست؟","هنغاريا",2],["أخف غاز في الكون؟","الهيدروجين",2],["عاصمة فيتنام؟","هانوي",3],["عاصمة كوبا؟","هافانا",3],["الشاعر الإغريقي صاحب الإلياذة؟","هوميروس",3],["عاصمة فنلندا؟","هلسنكي",3]],"و":[["زهرة بترمز للحب؟","وردة",1],["مدينة مغربية قريبة من الحدود مع الجزائر؟","وجدة",1],["عاصمة ناميبيا؟","ويندهوك",1],["عكس كلمة «ضيّق»؟","واسع",1],["عاصمة الولايات المتحدة؟","واشنطن",2],["المنخفض بين جبلين أو هضبتين؟","وادي",2],["عاصمة بولندا؟","وارسو",2],["المكان في الصحرا اللي فيه مية وزرع؟","واحة",2],["عاصمة نيوزيلندا؟","ويلينغتون",3],["مخترع الآلة البخارية المحسنة (اسم العيلة)؟","وات",3],["المدينة الجزائرية الساحلية الكبيرة في الغرب؟","وهران",3],["الخليفة الأموي اللي في عهده اتفتحت الأندلس، ... بن عبد الملك؟","الوليد",3]],"ي":[["دولة عربية عاصمتها صنعاء؟","اليمن",1],["دولة آسيوية عاصمتها طوكيو؟","اليابان",1],["فاكهة شتوي من الحمضيات قشرتها بتتشال بسهولة؟","يوسفي",1],["زهرة بيضا ريحتها حلوة بتتزرع في البلكونات؟","الياسمين",1],["المدينة الفلسطينية الساحلية المشهورة بالبرتقال؟","يافا",2],["النبي اللي ابتلعه الحوت؟","يونس",2],["الدولة الأوروبية اللي عاصمتها أثينا؟","اليونان",2],["عاصمة أرمينيا؟","يريفان",3],["المعركة اللي انتصر فيها المسلمين على الروم سنة 636؟","اليرموك",3],["عاصمة الكاميرون؟","ياوندي",3],["المدينة السعودية الصناعية على البحر الأحمر؟","ينبع",3]]}$hive$) f
 cross join lateral jsonb_array_elements(f.value) with ordinality a(x,j);

create function gold.hive_board(s jsonb) returns jsonb language plpgsql as $$
declare n int:=(s->>'size')::int; cells jsonb;
begin
 select jsonb_agg(l) into cells from (select l from generate_series(1,2) j cross join
  (select distinct letter as l from gold.hive_questions) b order by j,gen_random_uuid() limit n*n) d;
 return s||jsonb_build_object('phase','pick','cells',cells,'owner',to_jsonb(array_fill(null::int,array[n*n])),
  'line','[]'::jsonb,'first',true,'cur',null,'deadline',0,'won',null);
end $$;

create function gold.hive_path(owners jsonb,n int,t int) returns jsonb language plpgsql as $$
declare queue int[]:='{}'; prev jsonb:='{}'; i int; x int; y int; j int; path jsonb:='[]';
begin
 for k in 0..n-1 loop
  i:=case when t=0 then k else k*n end;
  if owners->i=to_jsonb(t) then queue:=array_append(queue,i);prev:=prev||jsonb_build_object(i,-1);end if;
 end loop;
 while cardinality(queue)>0 loop
  i:=queue[1];queue:=queue[2:];x:=i%n;y:=i/n;
  if (t=0 and y=n-1) or (t=1 and x=n-1) then
   while i>=0 loop path:=path||to_jsonb(i);i:=(prev->>i::text)::int;end loop;
   return path;
  end if;
  for j in select b*n+a from (values (x-1,y),(x+1,y),(x-1+y%2,y-1),(x+y%2,y-1),
   (x-1+y%2,y+1),(x+y%2,y+1)) f(a,b) where a between 0 and n-1 and b between 0 and n-1 loop
   if owners->j=to_jsonb(t) and not (prev ? j::text) then
    queue:=array_append(queue,j);prev:=prev||jsonb_build_object(j,i);
   end if;
  end loop;
 end loop;
 return null;
end $$;

create function gold.hive_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare c jsonb:=s->'cur'; me int; ps jsonb:='[]'; p jsonb; manager boolean:=who=s->>'moderator';
begin
 for p in select value from jsonb_array_elements(s->'players') loop
  if p->>'uid'=who then me:=jsonb_array_length(ps);end if;
  ps:=ps||jsonb_build_object('name',p->'name','t',p->'t');
 end loop;
 if me is null then raise exception 'not seated';end if;
 if not manager and c<>'null' then
  c:=c-'a'; if c->>'open'='false' then c:=c-'q';end if;
 end if;
 return (s-array['players','cur','moderator','used'])||jsonb_build_object('players',ps,'cur',c,'me',me,'manager',manager);
end $$;

create function gold.hive_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
declare ph text:=s->>'phase'; ps jsonb:=s->'players'; k text:=cmd->>'kind'; me int; team int; t int;
 c jsonb:=s->'cur'; i int; n int:=(s->>'size')::int; rev bigint:=(s->>'rev')::bigint;
 manager boolean:=who=s->>'moderator'; approved boolean:=false; win int; line jsonb; val int;
 l text; lv int; question gold.hive_questions; used jsonb; score int;
begin
 select j,(ps->j->>'t')::int into me,team from generate_series(0,jsonb_array_length(ps)-1)j where ps->j->>'uid'=who;
 if me is null or ph not in ('ask','pick','round') then raise exception 'illegal';end if;
 if s ? 'review' then
  if k='expire' and expected=rev and gold.ms()>=(s->>'deadline')::bigint then
   return (s-'review')||jsonb_build_object('deadline',0,'rev',rev+1);
  end if;
  s:=gold.team_vote(s,who,expected,k);
  if s#>>'{review,denied}'='true' then return (s-'review')||jsonb_build_object('deadline',0,'rev',rev+1); end if;
  if jsonb_array_length(s#>'{review,votes}')<2 then return s||jsonb_build_object('rev',rev+1);end if;
  cmd:=s#>'{review,action}';k:=cmd->>'kind';approved:=true;
  s:=(s-'review')||'{"deadline":0}'::jsonb;
 elsif expected is distinct from rev then raise exception 'stale';end if;
 s:=s||jsonb_build_object('rev',rev+1);
 if jsonb_typeof(cmd->'i')='number' then i:=(cmd->>'i')::int;end if;
 if cmd->'t' in ('0','1') then t:=(cmd->>'t')::int;end if;
 if k='next' and manager and ph='round' then
  return gold.hive_board(s||jsonb_build_object('turn',(s->>'round')::int%2,'round',(s->>'round')::int+1));
 elsif k='buzz' and ph='ask' and team is not null and c->>'open'='true' and c->>'buzz' is null
  and not ((c->'out') @> jsonb_build_array(team)) and cmd->>'k'=c->>'k' then
  return jsonb_set(s,'{cur,buzz}',to_jsonb(me));
 elsif (k='pick' and ph='pick' and i between 0 and n*n-1 and s->'owner'->i='null'
  and (manager or (s->>'first'='false' and team=(s->>'turn')::int))) or (k='another' and manager and ph='ask') then
  if k='another' then i:=(c->>'i')::int;end if;
  l:=s->'cells'->>i; lv:=(s->>'level')::int; if lv=0 then lv:=1+gold.pick(3);end if;
  used:=coalesce(s->'used'->(l||lv),'[]');
  select * into strict question from gold.hive_questions q where q.letter=l and q.content->>2=lv::text
   order by (q.content->>0=coalesce(c->>'q','')), (used @> jsonb_build_array(q.id)),gen_random_uuid() limit 1;
  if used @> jsonb_build_array(question.id) then used:='[]';end if;
  s:=jsonb_set(s,array['used',l||lv],used||to_jsonb(question.id));
  return s||jsonb_build_object('phase','ask','cur',jsonb_build_object('i',i,'lv',lv,'q',question.content->0,'a',question.content->1,
   'open',false,'buzz',null,'out','[]'::jsonb,'k',i||':'||rev));
 elsif not manager and not approved then raise exception 'illegal';
 elsif k='open' and ph='ask' then return jsonb_set(s,'{cur,open}','true');
 elsif k='reopen' and ph='ask' then return jsonb_set(s,'{cur}',c||'{"open":true,"buzz":null,"out":[]}'::jsonb);
 elsif k='turn' and ph='pick' then return s||jsonb_build_object('turn',1-(s->>'turn')::int);
 elsif k in ('right','wrong','give','nobody') and ph='ask' then
  i:=(c->>'i')::int;
  if k in ('right','wrong') then t:=(ps->((c->>'buzz')::int)->>'t')::int;end if;
  if k<>'nobody' and t is null then raise exception 'illegal';end if;
 elsif k='paint' and ph in ('ask','pick') and i between 0 and n*n-1 then
  t:=case s->'owner'->>i when '0' then 1 when '1' then null else 0 end;
 elsif k='declare' and t is not null and s->>'auto'='false' and ph in ('ask','pick') then win:=t;
 else raise exception 'illegal';end if;
 if not approved then
  return s||jsonb_build_object('deadline',gold.ms()+30000,'review',jsonb_build_object('from',rev+1,
    'votes','[]'::jsonb,'action',jsonb_build_object('kind',k,'i',i,'t',t)));
 end if;
 if k='wrong' then return jsonb_set(s,'{cur}',c||jsonb_build_object('buzz',null,'out',(c->'out')||to_jsonb(t)));end if;
 if k='nobody' then return s||jsonb_build_object('phase','pick','cur',null,'turn',
  case when s->>'first'='true' then (s->>'turn')::int else 1-(s->>'turn')::int end);end if;
 if win is null then
  s:=jsonb_set(s,array['owner',i::text],coalesce(to_jsonb(t),'null'));
  if k<>'paint' then s:=s||jsonb_build_object('turn',t,'first',false);end if;
  if k<>'paint' or c->>'i'=i::text then s:=s||'{"phase":"pick","cur":null}'::jsonb;end if;
  if s->>'auto'='true' then
   for j in 0..1 loop
    line:=gold.hive_path(s->'owner',n,j);
    if line is not null then win:=j;exit;end if;
   end loop;
  end if;
 end if;
 if win is not null then
  score:=(s->'score'->>win)::int+1;
  s:=jsonb_set(s,array['score',win::text],to_jsonb(score))||
    jsonb_build_object('won',win,'line',coalesce(line,'[]'),'cur',null,'phase',case when score>=(s->>'rounds')::int then 'over' else 'round' end);
 end if;
 return s;
end $$;

create table gold.family_bank(id int primary key, q jsonb);
revoke all on gold.family_bank from public,anon,authenticated;
insert into gold.family_bank select j,x from jsonb_array_elements($family$[["اذكر حاجة بتعملها أول ما تصحى من النوم",[["أمسك الموبايل",38,"موبايل,فيس,تليفون,فون,فيسبوك,واتساب,نت"],["أغسل وشي",24,"وش,وجه,غسيل وش,حمام,تواليت"],["أصلي",13,"صلاة,صلا,فجر,صبح اصلي"],["أغسل سناني",10,"سنان,فرشة,معجون,اسنان"],["أشرب شاي أو قهوة",8,"شاي,قهوة,نسكافيه"],["أفطر",4,"فطار,افطار,اكل"],["أكمل نوم",3,"انام تاني,نام,نوم,ارجع انام,منبه"]]],["حاجة المصري مابيخرجش من البيت من غيرها",[["الموبايل",41,"تليفون,فون,محمول"],["الفلوس",26,"فلوس,محفظة,بوك,كاش"],["المفاتيح",18,"مفتاح,ميدالية"],["البطاقة",8,"هوية,رخصة,اثبات شخصية"],["السماعة",4,"هاندفري,ايربودز,سماعات"],["النضارة",3,"نظارة"]]],["أكلة المصريين بيحبوها على الفطار",[["الفول",45,"مدمس"],["الطعمية",27,"فلافل"],["البيض",13,"اومليت,بيض مقلي"],["الجبنة",9,"قريش,رومي"],["الفطير",4,"مشلتت,فطيرة"],["العسل والطحينة",2,"عسل,طحينة,حلاوة"]]],["حاجة بتحصل لما النور يقطع",[["ندور على الكشاف أو الشمع",34,"شمع,كشاف,فلاش,نور الموبايل"],["نقول يوووه وندعي على الكهربا",18,"زهق,نشتم,تذمر,يوه,نتضايق"],["النت يفصل",16,"واي فاي,راوتر,انترنت"],["نقعد مع بعض ونرغي",14,"كلام,لمة,حكاوي,رغي"],["نبص من البلكونة نشوف الجيران",11,"بلكونة,شباك,جيران"],["ننام",7,"نوم"]]],["اذكر حاجة بيعملها العريس قبل الفرح",[["يحلق ويظبط شعره",37,"حلاق,حلاقة,كوافير,دقن,شعر"],["يلبس البدلة",24,"بدلة,لبس"],["يجهز العربية",14,"عربية,زينة"],["يروح للعروسة",10,"يجيب العروسة,عروسة"],["يتوتر ويقلق",8,"توتر,قلق,خوف"],["ياخد شاور",7,"دش,حمام,استحمام"]]],["سبب بيخليك تتأخر على الشغل",[["الزحمة",43,"زحمة,مرور,طريق"],["النوم",31,"راحت عليا نومة,نمت,منبه,صحيت متأخر"],["المواصلات",15,"مترو,ميكروباص,اتوبيس,مواصلة"],["العربية عطلت",6,"عطل,كاوتش,عربية"],["العيال",3,"اولاد,مدرسة العيال,اطفال"]]],["حاجة دايمًا ضايعة في البيت",[["الريموت",46,"ريموت كنترول"],["المفاتيح",22,"مفتاح"],["الشراب",14,"شرابات,جورب,فردة شراب"],["الشاحن",10,"شاحن الموبايل"],["النضارة",5,"نظارة"],["المقص",3,"قصافة"]]],["اذكر حاجة بتتقدم للضيف",[["الشاي",40,"شاي"],["العصير",25,"حاجة ساقعة,بيبسي,كولا,مشروب"],["القهوة",14,"قهوة"],["الجاتوه",9,"حلويات,كيكة,تورتة,بسبوسة"],["الفاكهة",7,"فاكهه,بطيخ,مانجا"],["الأكل",5,"غدا,عشا,اكل"]]],["حاجة بتعملها في المصيف",[["تنزل البحر",45,"بحر,عوم,سباحة"],["تاكل فريسكا ودرة",17,"فريسكا,درة,جندوفلي,اكل"],["تتصور",14,"صور,تصوير,سيلفي"],["تقعد تحت الشمسية",11,"شمسية,شيزلونج,استرخاء"],["تلعب راكيت",8,"راكيت,كورة,لعب"],["تتمشى بالليل",5,"تمشية,خروج,مشي,فسحة"]]],["أكلة مصرية مشهورة",[["الكشري",44,"كشري"],["الملوخية",23,"ملوخيه"],["المحشي",19,"محشي,ورق عنب,كرنب"],["الفول والطعمية",8,"فول,طعمية,فلافل"],["الفتة",4,"فته"],["الحواوشي",2,"حواوشي"]]],["حاجة بتخلي الأم المصرية تزعق",[["البيت مش مترتب",33,"كركبة,بهدلة,ترتيب,نضافة,وساخة,اوضة"],["الموبايل طول اليوم",25,"موبايل,تليفون,بلايستيشن,لعب"],["المذاكرة",19,"مذاكرة,امتحانات,دراسة"],["محدش بيساعدها",11,"مساعدة,غسيل المواعين,مواعين"],["السهر",7,"سهر,تأخير برا,نوم متأخر"],["الأكل مابيتاكلش",5,"اكل,مش بتاكل"]]],["اذكر وسيلة مواصلات في مصر",[["الميكروباص",32,"ميكروباص,مشروع"],["المترو",28,"مترو انفاق"],["التوكتوك",19,"توك توك"],["الأتوبيس",11,"اتوبيس,باص"],["التاكسي",7,"تاكسي,اوبر,كريم"],["القطر",3,"قطار"]]],["حاجة بتعملها وانت مستني في طابور",[["تقلب في الموبايل",52,"موبايل,تليفون,فيسبوك,نت"],["تتخانق على الدور",17,"خناقة,دور,اتخانق"],["تتكلم مع اللي جنبك",14,"كلام,رغي,ادردش"],["تبص في الساعة",8,"ساعة,وقت"],["تتأفف وتزهق",6,"زهق,نفخ,ملل"],["تحاول تعدي قدام",3,"واسطة,اتخطى,ازوغ"]]],["حاجة بنشوفها في رمضان بس",[["الفانوس",36,"فانوس,فوانيس"],["المسلسلات",21,"مسلسل"],["موائد الرحمن",16,"مائدة رحمن,مائده,موايد"],["الكنافة والقطايف",14,"كنافة,قطايف"],["المسحراتي",9,"مسحراتي,طبلة"],["الزينة",4,"زينه رمضان"]]],["اذكر حاجة موجودة في أي مطبخ مصري",[["البوتاجاز",29,"بوتوجاز,فرن"],["التلاجة",25,"ثلاجة"],["الحلل",20,"حلة,طاسة,اواني"],["السكر",12,"سكر,ملح,بهارات"],["الكاتل",8,"براد,غلاية,كنكة"],["المعالق",6,"معلقة,سكينة,شوك,اطباق"]]],["حاجة بتعملها لو لقيت 200 جنيه في الشارع",[["أخدها وأفرح",37,"اخدها,احتفظ بيها,جيبي,اصرفها"],["أدور على صاحبها",30,"ارجعها,صاحبها,اسأل"],["أتبرع بيها",18,"صدقة,تبرع,فقير,جامع"],["أجيب أكل",10,"اكل,دليفري,حلويات"],["أسيبها مكانها",5,"اسيبها"]]],["حيوان بتشوفه في شوارع مصر",[["القطط",44,"قطة,بسة"],["الكلاب",33,"كلب"],["الحمير",12,"حمار"],["الحصان",7,"خيل,حنطور"],["المعيز والخرفان",4,"معزة,خروف,غنم"]]],["حاجة بتخلي موبايلك يفصل بسرعة",[["الألعاب",31,"لعبة,جيمز,ببجي"],["الفيديوهات",27,"فيديو,يوتيوب,تيك توك,ريلز"],["البطارية قديمة",19,"بطارية"],["النت والداتا",11,"نت,واي فاي,داتا"],["الإضاءة العالية",8,"سطوع,نور الشاشة,اضاءه"],["الكاميرا",4,"تصوير"]]],["اذكر حاجة الطالب بيعملها ليلة الامتحان",[["يذاكر على آخر لحظة",41,"مذاكرة,مراجعة,يذاكر"],["يسهر",22,"سهر,مينامش"],["يدعي ويصلي",15,"دعاء,صلاة"],["يشرب قهوة وشاي",10,"قهوة,شاي,نسكافيه"],["يعمل برشامة",8,"برشام,غش"],["ينام ويقول ربنا يسهل",4,"نوم,ينام"]]],["حاجة بتلاقيها على عربية في الشارع",[["التراب",31,"تراب,وساخة,غبار"],["ورقة إعلان",22,"اعلان,ورق دعاية,فلاير"],["قطة نايمة",18,"قطة,قطط"],["استيكر",14,"ملصق,لزق,صلي على النبي"],["مخالفة",9,"غرامة,كلبش"],["خربوش",6,"خدش,خبطة"]]],["فاكهة المصريين بيحبوها في الصيف",[["المانجا",47,"مانجو,منجة"],["البطيخ",33,"بطيخ"],["العنب",9,"عنب"],["الخوخ",6,"خوخ"],["التين",5,"تين شوكي"]]],["مهنة بتحتاجها في البيت لما حاجة تبوظ",[["السباك",38,"سباكة"],["الكهربائي",31,"كهربا,فني كهرباء"],["النجار",15,"نجارة"],["فني التكييف",8,"تكييف,تلاجة"],["النقاش",5,"دهان,محارة"],["الدش",3,"فني دش,رسيفر"]]],["حاجة بتعملها لما تزهق",[["أقلب في الموبايل",39,"موبايل,فيسبوك,تيك توك,نت"],["أنام",24,"نوم"],["أتفرج على فيلم أو مسلسل",16,"فيلم,مسلسل,تلفزيون"],["آكل",10,"اكل,تلاجة"],["أخرج",8,"خروج,اتمشى,قهوة"],["أكلم صاحبي",3,"مكالمة,اتصل,صحاب"]]],["اذكر لعبة بنلعبها في لمة العيلة",[["الكوتشينة",37,"كوتشينه,ورق"],["الدومينو",19,"ضومنة"],["الطاولة",15,"طاوله,نرد"],["بنك الحظ",12,"مونوبولي"],["أونو",10,"uno"],["الشطرنج",4,"شطرنج"],["أتوبيس كومبليت",3,"كومبليت,انسان حيوان جماد"]]],["حاجة بيتخانق عليها الإخوات",[["الريموت",34,"تلفزيون"],["الشاحن",25,"شحن,فيشة"],["الأكل",18,"اكل,حلويات,اخر حتة"],["اللبس",13,"هدوم,تيشيرت"],["الأوضة",6,"اوضه,سرير,مكان النوم"],["الحمام",4,"دخول الحمام"]]],["حاجة بتاخدها معاك وانت مسافر",[["الشنطة والهدوم",38,"هدوم,لبس,شنطة"],["الشاحن",23,"شاحن,باور بانك"],["الأكل",15,"سندوتشات,اكل,مياه"],["الفلوس",12,"فلوس,محفظة"],["البطاقة والباسبور",8,"بطاقة,باسبور,جواز سفر"],["فرشة السنان",4,"فرشة,معجون"]]],["اذكر مشروب سخن",[["الشاي",45,"شاي"],["القهوة",29,"قهوه"],["السحلب",12,"سحلب"],["النسكافيه",7,"نسكافه"],["الينسون",4,"ينسون,نعناع,اعشاب"],["الكاكاو",3,"هوت شوكليت"]]],["حاجة بتعملها قبل ما تنام",[["أقلب في الموبايل",48,"موبايل,تليفون,فيسبوك,تيك توك"],["أظبط المنبه",17,"منبه"],["أدخل الحمام",12,"حمام"],["أغسل سناني",10,"سنان,فرشة,معجون"],["أقرأ الأذكار وأصلي",9,"اذكار,صلاة,قران,دعاء"],["أشحن الموبايل",4,"شاحن,شحن"]]],["حاجة بتشتريها من البقال",[["العيش",24,"خبز"],["الجبنة",21,"جبن"],["الشيبسي",19,"شيبسي,بسكوت,شوكولاتة,حلويات"],["المياه والحاجة الساقعة",15,"مياه,بيبسي,ساقع"],["السكر والزيت",13,"سكر,زيت,رز,مكرونة"],["اللبن",8,"لبن,زبادي,حليب"]]],["حاجة بتقول إن العيد جه",[["تكبيرات العيد",36,"تكبير,تكبيرات"],["الكحك",27,"كعك,بسكوت,بيتيفور"],["العيدية",19,"عيديه,فلوس"],["اللبس الجديد",12,"لبس العيد,هدوم جديدة"],["صلاة العيد",6,"صلاة"]]],["اذكر حاجة بتخاف منها الستات غالبًا",[["الصراصير",48,"صرصار"],["الفيران",30,"فار"],["البرص",12,"سحلية,ابو بريص"],["الضلمة",6,"ظلام"],["الكلاب",4,"كلب"]]],["حاجة بيعملها الناس في الفرح",[["يرقصوا",42,"رقص"],["ياكلوا من البوفيه",24,"اكل,بوفيه,عشا"],["يتصوروا",17,"صور,تصوير,سيلفي"],["يباركوا للعرسان",10,"مباركة,سلام,تهنئة"],["ينقطوا",4,"نقوط,نقطة"],["ينتقدوا",3,"نم,رغي,كلام على العروسة"]]],["حاجة بتنساها وانت خارج وترجع لها",[["المفاتيح",35,"مفتاح"],["الموبايل",28,"تليفون"],["المحفظة",19,"فلوس,بوك"],["الشاحن",8,"شاحن"],["النضارة",6,"نظارة"],["أقفل البوتاجاز أو النور",4,"بوتاجاز,نور,غاز,مكواة"]]],["اذكر نادي كورة مصري",[["الأهلي",52,"اهلي"],["الزمالك",33,"زمالك"],["الإسماعيلي",7,"دراويش"],["المصري",4,"المصري البورسعيدي"],["بيراميدز",3,"بيرامدز"]]],["مكان المصريين بيتفسحوا فيه",[["القهوة",27,"كافيه,كوفي"],["المول",24,"مول,سينما"],["كورنيش النيل",19,"نيل,كورنيش,مركب,فلوكة"],["الجنينة",14,"حديقة,حديقة الحيوان,جنينه"],["البحر",10,"مصيف,اسكندرية,ساحل"],["الأهرامات",6,"هرم,متحف"]]],["حاجة بتعملها لما النت يفصل",[["أقفل الراوتر وأفتحه",36,"راوتر,ريستارت"],["أتصل بخدمة العملاء",23,"خدمة عملاء,شركة,اتصل"],["أشغل باقة الموبايل",18,"باقة,داتا,هوت سبوت"],["أنام",13,"نوم"],["أقعد مع أهلي",10,"اهلي,عيلة,كلام"]]],["اذكر حاجة في شنطة أي ست",[["الموبايل",25,"تليفون"],["الروج والمكياج",24,"روج,ميكب,مكياج"],["الفلوس",19,"محفظة"],["المناديل",14,"مناديل,منديل"],["المفاتيح",11,"مفتاح"],["البرفان",7,"برفيوم,عطر"]]],["حاجة بتحصل في أول يوم دراسة",[["التعرف على الصحاب",29,"صحاب,اصحاب,سلام"],["الزحمة",21,"مرور,زحمه"],["لبس جديد وشنطة جديدة",20,"لبس,شنطة,كشاكيل,ادوات"],["العيال تعيط",17,"عياط,بكاء"],["الصحيان بدري",13,"صحيان,منبه,نوم"]]],["سبب يخليك تقفل المكالمة بسرعة",[["الرصيد بيخلص",30,"رصيد,باقة"],["البطارية هتفصل",27,"بطارية,شحن"],["مشغول في الشغل",19,"شغل,مشغول,مدير"],["المكالمة مملة",14,"ملل,رغي,رخم"],["الأكل على النار",10,"اكل,طبخ,نار"]]],["حاجة بتعملها في يوم الإجازة",[["أنام كتير",41,"نوم,انام"],["أخرج مع صحابي",23,"خروج,خروجة,صحاب,قهوة,افسح"],["أتفرج على التلفزيون",15,"تلفزيون,فيلم,مسلسل,ماتش"],["أقعد على الموبايل",11,"موبايل,نت,فيسبوك"],["أروق البيت",6,"ترويق,تنضيف,غسيل"],["أزور العيلة",3,"زيارة,قرايب,اهلي"]]],["اذكر حاجة بتاكلها قدام الماتش",[["اللب",38,"لب,سوداني,مكسرات,تسالي"],["الشيبسي",27,"شيبسي,مقرمشات"],["الفشار",14,"بوب كورن"],["البيتزا والدليفري",11,"بيتزا,دليفري,سندوتشات"],["الكشري",6,"كشري"],["الحلويات",3,"حلويات,شوكولاتة"]]],["حاجة بتشربها في الصيف",[["عصير القصب",34,"قصب"],["المانجا",24,"مانجو,منجة,عصير"],["المياه الساقعة",19,"مياه,ميه,ماية"],["الحاجة الساقعة",12,"بيبسي,كولا,ساقع,ساقعة,صودا"],["التمر هندي",7,"تمر,تمرهندي,خروب,سوبيا"],["الكركديه",3,"كركديه"]]],["سبب يخلي الأب المصري يتنرفز",[["النور سايب والع",33,"نور,لمبة,لمض,كهربا"],["المصاريف",27,"فلوس,مصاريف,طلبات"],["التكييف شغال",15,"تكييف,مروحة"],["حد غير قناة التلفزيون",12,"ريموت,تلفزيون,قناة"],["الزحمة والسواقة",8,"زحمة,سواقة,مرور"],["الدوشة وهو نايم",4,"دوشة,صوت عالي,نوم"]]],["اذكر حاجة موجودة في الصالة",[["الأنتريه",34,"انتريه,كنبة,كرسي,ركنة"],["التلفزيون",31,"تلفزيون,شاشة"],["السجادة",14,"سجاد"],["الترابيزة",11,"ترابيزة,طقطوقة"],["النيش",6,"نيش"],["النجفة",3,"نجفة,ستارة"]]],["حاجة بتعملها لو جالك ضيوف فجأة",[["أروق البيت بسرعة",43,"ترويق,اروق,تنضيف,اخبي الكركبة"],["أغير هدومي",22,"هدوم,البس"],["أجهز حاجة يشربوها",18,"شاي,عصير,مشروب,ضيافة"],["أنزل أشتري حاجة",9,"اشتري,سوبر ماركت,حلويات,جاتوه"],["أعمل نفسي مش موجود",5,"اطنش,استخبى,مفتحش"],["أرحب بيهم",3,"ارحب,اهلا,سلام"]]],["اذكر أكلة بتتعمل في العزومات",[["المحشي",36,"محشي,ورق عنب,كرنب"],["الفراخ المحمرة",24,"فراخ,بط,حمام"],["اللحمة",15,"لحمة,كباب,كفتة"],["المكرونة بالبشاميل",13,"بشاميل,مكرونة"],["الملوخية",7,"ملوخية"],["الرز المعمر",4,"رز,معمر"]]],["حاجة بنعملها في شم النسيم",[["ناكل فسيخ ورنجة",49,"فسيخ,رنجة,ملوحة"],["نلون البيض",23,"بيض,تلوين"],["نروح الجنينة",18,"جنينة,حديقة,خروج,فسحة"],["ناكل بصل وخس",6,"بصل,خس,ملانة"],["نشم الهوا",4,"هوا,نيل,مركب"]]],["حاجة بتتعمل في عيد الأضحى",[["ندبح الأضحية",43,"دبح,اضحية,خروف"],["نصلي العيد",24,"صلاة,تكبير"],["ناكل فتة ولحمة",17,"فتة,لحمة,اكل,كبدة"],["نوزع اللحمة",9,"توزيع,نوزع,صدقة"],["نزور القرايب",5,"زيارة,قرايب,عيلة"]]],["اذكر حاجة الأم المصرية بتحتفظ بيها ومبترميهاش",[["الأكياس",40,"كيس,شنط بلاستيك"],["البرطمانات",25,"برطمان,ازاز"],["علب الجبنة والآيس كريم",20,"علبة,علب,ايس كريم"],["الهدوم القديمة",9,"هدوم,لبس"],["علبة البسكوت اللي فيها خياطة",4,"خياطة,ابرة,خيط"]]],["حاجة بتعملها وانت راكب المواصلات",[["أسمع أغاني",34,"اغاني,سماعة,مزيكا"],["أقلب في الموبايل",30,"موبايل,نت,فيسبوك"],["أنام",17,"نوم"],["أبص من الشباك",11,"شباك,طريق,اتفرج"],["ألم الأجرة",5,"اجرة,فلوس,باقي"],["أقرأ",3,"قراية,كتاب,قران"]]],["جملة بيقولها سواق الميكروباص",[["الأجرة يا جماعة",38,"اجرة,لم الاجرة"],["حد نازل",25,"نازل,نزول,المحطة"],["مفيش فكة",19,"فكة,فكه"],["اقفل الباب بالراحة",11,"باب,بالراحة,متهبدش"],["ادخل جوه واتزنق",7,"اتزنق,جوه,مكان"]]],["حاجة بتلاقيها على القهوة",[["الشيشة",33,"شيشة,شيشه,حجر"],["الشاي",27,"شاي,قهوة,مشروبات"],["الطاولة والدومينو",18,"طاولة,دومينو,كوتشينة"],["شاشة الماتش",13,"ماتش,تلفزيون,شاشة"],["القهوجي",6,"قهوجي"],["رجالة بتتكلم في السياسة والكورة",3,"كلام,رغي,رجالة"]]],["اذكر حاجة بتخاف منها وانت صغير",[["الضلمة",36,"ضلمة,ظلام"],["العفريت وأمنا الغولة",27,"عفريت,غولة,ابو رجل مسلوخة,بعبع"],["الحقنة",19,"حقن,دكتور"],["الكلاب",10,"كلب"],["المدرس",5,"مدرسة,ابلة,امتحان"]]],["لعبة كنا بنلعبها في الشارع",[["الكورة",35,"كورة,كرة"],["الاستغماية",25,"استغماية,استخباية"],["السبع طوبات",12,"طوبات,سبع طوبات"],["البلي",11,"بلي,بلية"],["نط الحبل والأولى",10,"حبل,الاولى,حجلة"],["صلح",5,"صلح,عسكر وحرامية,مساكة"]]],["حاجة بتشتريها من عربية في الشارع",[["الخضار والفاكهة",33,"خضار,فاكهة,طماطم,بطاطس"],["أنابيب البوتاجاز",26,"انبوبة,انابيب,غاز"],["غزل البنات",18,"غزل بنات"],["البطاطا المشوية",12,"بطاطا"],["الترمس والدرة",8,"ترمس,درة,حمص"],["الفول",3,"فول,بليلة"]]],["اذكر حاجة العروسة بتجيبها في جهازها",[["الأجهزة الكهربا",34,"تلاجة,غسالة,بوتاجاز,اجهزة"],["الأطقم والصيني",27,"صيني,اطقم,كوبيات,اطباق"],["الحلل",19,"حلة,اواني,طقم حلل"],["الهدوم",11,"لبس,هدوم,قمصان"],["المفروشات",9,"ملايات,فوط,مفرش,بطاطين"]]],["مصاريف بتكسر ضهر الأسرة المصرية",[["الدروس الخصوصية",37,"دروس,سنتر,مدرسة,تعليم"],["الأكل",28,"اكل,خضار,لحمة,سوبر ماركت"],["الفواتير",16,"كهربا,غاز,مياه,فاتورة,نت"],["الإيجار",10,"ايجار,قسط,اقساط"],["العلاج",6,"دوا,دكتور,علاج"],["اللبس",3,"لبس,هدوم"]]],["حاجة بتعملها لما يجيلك برد",[["أشرب حاجة سخنة",34,"ينسون,شوربة,شاي,ليمون,سخن"],["آخد دوا",27,"دوا,برشام,مضاد"],["أنام وأتغطى",20,"نوم,غطا,بطانية,سرير"],["أروح للدكتور",9,"دكتور,صيدلية"],["أشرب شوربة فراخ",7,"شوربه فراخ"],["أستخدم مناديل",3,"مناديل"]]],["اذكر حاجة بتقولها لما تتخبط",[["آه",39,"اه,اخ,اوف"],["يا ماما",25,"ماما,امي"],["يا رب",17,"ربنا"],["بسم الله",11,"سمي,حابس حابس"],["شتيمة",8,"اشتم,اتنرفز"]]],["سبب يخلي الناس تتخانق في الشارع",[["ركنة العربية",29,"ركنة,جراج,ركن"],["خبطة عربية",27,"خبطة,حادثة,تصادم"],["المعاكسة",18,"معاكسة,تحرش"],["الفلوس",13,"فلوس,باقي,اجرة"],["أولوية المرور",9,"سواقة,كلاكس,مرور,طريق"],["الدور في الطابور",4,"دور,طابور"]]],["حاجة بيعملها المصري لما العربية تعطل",[["يزقها",36,"زق,زقة"],["يتصل بالميكانيكي",31,"ميكانيكي,ونش,اتصل"],["يفتح الكبوت",21,"كبوت,موتور,يبص"],["يشتم حظه",8,"يشتم,يزعق"],["يركب مواصلات",4,"مواصلات,تاكسي"]]],["اذكر مدينة مصرية بنصيف فيها",[["إسكندرية",36,"اسكندرية,اسكندريه,عروس البحر"],["مطروح",22,"مرسى مطروح"],["الساحل الشمالي",16,"ساحل"],["شرم الشيخ",12,"شرم"],["رأس البر",7,"راس البر,جمصة"],["الغردقة",5,"غردقه"],["العين السخنة",2,"سخنة,سخنه"]]],["مكان أثري مشهور في مصر",[["الأهرامات",48,"اهرام,هرم"],["أبو الهول",19,"ابو الهول"],["معبد الكرنك",12,"كرنك,الاقصر"],["القلعة",10,"قلعة صلاح الدين"],["أبو سمبل",7,"ابو سمبل,اسوان"],["خان الخليلي",3,"خان,المعز,الحسين"]]],["اذكر حلوى مصرية أو شرقية",[["البسبوسة",31,"بسبوسه,هريسة"],["الكنافة",27,"كنافه"],["القطايف",16,"قطايف"],["أم علي",14,"ام علي"],["الرز بلبن",8,"رز بلبن,مهلبية"],["البقلاوة",4,"بقلاوة,جلاش"]]],["خضار بيتعمل منه محشي",[["الكرنب",36,"كرنب"],["الكوسة",24,"كوسه,كوسا"],["ورق العنب",21,"ورق عنب"],["الباذنجان",10,"بتنجان,بدنجان"],["الفلفل",7,"فلفل"],["الطماطم",2,"طماطم,قوطة"]]],["حاجة بتتحط على الكشري",[["الصلصة",34,"صلصه,طماطم"],["الشطة",25,"شطه"],["الدقة",22,"دقه,خل وتوم"],["التقلية",15,"تقليه,بصل محمر"],["الحمص",4,"حمص"]]],["اذكر حيوان بتشوفه في جنينة الحيوان",[["الأسد",39,"اسد,سبع"],["القرد",26,"قرود"],["الفيل",18,"فيل"],["الزرافة",10,"زرافه"],["النمر",4,"نمر,فهد"],["الدب",3,"دب"]]],["طير المصريين بيربوه",[["الحمام",39,"حمام,غية"],["الفراخ",30,"فراخ,كتاكيت"],["البط",15,"بط,وز"],["العصافير",11,"عصفور,كناريا"],["البغبغان",5,"ببغاء,بغبغان"]]],["لون عربيات بتشوفه كتير",[["الأبيض",37,"ابيض"],["الأسود",27,"اسود"],["الفضي",19,"فضي,رصاصي,رمادي"],["الأحمر",11,"احمر"],["الأزرق",5,"ازرق,كحلي"]]],["حاجة بتلبسها في الشتا",[["الجاكيت",37,"جاكت,بالطو,كوت"],["البلوفر",26,"بلوفر,سويتر,هودي,سويت شيرت"],["الشراب التقيل",14,"شراب,جزمة,بوت"],["الكوفية",11,"كوفية,سكارف"],["الأيس كاب",8,"ايس كاب,طاقية,زعبوط"],["الجوانتي",3,"جوانتي"]]],["حاجة بتعملها لما الجو يبقى حر قوي",[["آخد دش",34,"دش,استحمى,حمام"],["أشغل التكييف أو المروحة",31,"تكييف,مروحة"],["أشرب حاجة ساقعة",18,"ساقع,عصير,مياه,تلج"],["أنزل البحر",9,"بحر,مصيف,حمام سباحة"],["أقعد من غير هدوم تقيلة",5,"هدوم خفيفة,فانلة,اخفف"],["آكل آيس كريم",3,"ايس كريم,جيلاتي"]]],["حاجة بتحصل لما تمطر في مصر",[["الشوارع تغرق",48,"تغرق,غرق,مياه,بلاعات"],["الزحمة",21,"زحمه,مرور"],["النور يقطع",14,"نور,كهربا"],["الإجازة من المدرسة",9,"اجازة,مدرسة"],["الناس تدعي",5,"دعاء,ندعي"],["نصور المطر",3,"تصوير,صور"]]],["اذكر حاجة بتعملها في الحمام غير الاستحمام وقضاء الحاجة",[["أقلب في الموبايل",40,"موبايل"],["أغسل سناني",24,"سنان,فرشة"],["أحلق دقني",15,"حلاقة,دقن"],["أغني",13,"غنا,اغاني"],["أتوضى",8,"وضوء"]]],["حاجة بتلاقيها تحت السرير",[["التراب",34,"تراب"],["الشبشب",27,"شبشب,جزمة"],["فردة شراب ضايعة",19,"شراب,شرابات"],["الكراتين والشنط",13,"كرتونة,شنط"],["الفلوس الفكة",4,"فلوس,فكة"],["اللعب",3,"لعب,العاب"]]],["اذكر مهنة الأهل بيتمنوها لولادهم",[["دكتور",47,"طبيب,دكتورة,طب"],["مهندس",29,"هندسة,مهندسة"],["ظابط",13,"ضابط,ظابط"],["طيار",5,"طيارة"],["محامي أو قاضي",4,"محامي,قاضي,وكيل نيابة"],["مدرس",2,"معلم,مدرسة"]]],["حاجة بتعملها قبل ما تنزل من البيت",[["ألبس هدومي",30,"لبس,هدوم"],["أبص في المراية",23,"مراية,شعري,اسرح"],["أتأكد من المفاتيح والمحفظة",20,"مفاتيح,محفظة,موبايل"],["أحط برفان",14,"برفان,ريحة"],["أقفل النور والغاز",9,"نور,غاز,بوتاجاز"],["أفطر",4,"فطار,اكل"]]],["سبب بيخليك تعمل نفسك نايم",[["عشان مطلعش مشوار",39,"مشوار,طلبات,انزل اشتري"],["عشان الضيوف",23,"ضيوف,قرايب"],["عشان مساعدش في البيت",18,"مساعدة,تنضيف,مواعين"],["مش عايز أتكلم",12,"كلام,مكالمة"],["عشان المدرسة أو الشغل",8,"مدرسة,شغل,درس"]]],["حاجة بتزعلك من صاحبك",[["الكدب",33,"كدب"],["ميردش عليك",24,"ميردش,تجاهل,تطنيش"],["يتكلم من ورا ضهرك",21,"ورا ضهري,غيبة,نميمة"],["ياخد فلوس وميرجعهاش",12,"فلوس,سلف"],["يتأخر على الميعاد",7,"تأخير,يتأخر"],["ينسى عيد ميلادي",3,"عيد ميلاد"]]],["اذكر صفة بتحبها في صاحبك",[["جدع",38,"جدعنة,راجل"],["الأمانة",23,"امين,صادق,صدق"],["دمه خفيف",19,"خفة دم,بيضحك,فرفوش"],["الوفاء",11,"وفي,مخلص"],["كريم",6,"كرم,بيعزم"],["بيسمعني",3,"بيسمع,متفهم"]]],["حاجة بتعملها لو كسبت مليون جنيه",[["أشتري شقة",34,"شقة,بيت,فيلا,عقار"],["أشتري عربية",25,"عربية"],["أعمل مشروع",18,"مشروع,استثمار,تجارة"],["أسافر",11,"سفر,رحلة"],["أحج أو أعتمر",8,"حج,عمرة"],["أتبرع",4,"تبرع,صدقة"]]],["اذكر تطبيق على موبايل أي مصري",[["واتساب",35,"واتس,whatsapp"],["فيسبوك",28,"فيس,facebook"],["تيك توك",16,"تيكتوك,tiktok"],["يوتيوب",11,"youtube"],["انستجرام",6,"انستا,instagram"],["انستاباي",4,"انستا باي,instapay,فودافون كاش"]]],["حاجة بتزهقك على الفيسبوك",[["الإعلانات",38,"اعلان"],["الخناقات في الكومنتات",23,"خناقات,كومنتات,تعليقات"],["الأخبار الكدب",17,"اشاعات,اخبار"],["بوستات النكد",12,"نكد,حزن,شكوى"],["طلبات اللعب",6,"لعب,دعوات,تاجات"],["الناس اللي بتتفشخر",4,"فشخرة,منظرة,صور"]]],["اذكر حاجة بتاخدها معاك المدرسة",[["الشنطة",30,"حقيبة"],["الكتب والكشاكيل",29,"كتب,كشكول,كراسة"],["الأقلام",22,"قلم,جزلان,مقلمة"],["السندوتشات",12,"سندوتش,اكل,لانش"],["زمزمية المياه",5,"زمزمية,مياه"],["المصروف",2,"فلوس,مصروف"]]],["حاجة المدرس بيقولها في الفصل",[["اسكتوا",39,"سكوت,هس,بس"],["طلعوا الكشاكيل",21,"كشكول,كتاب,افتحوا"],["فين الواجب",20,"واجب"],["اطلع بره",12,"بره,اقف"],["مفهوم",8,"فاهمين,مفهوم"]]],["حاجة بتعملها في خطوبة",[["تلبيس الشبكة",44,"شبكة,دبلة,دبل,خاتم"],["الرقص",22,"رقص"],["الزغاريط",17,"زغروطة,زغاريد"],["التصوير",11,"تصوير,صور"],["قراية الفاتحة",6,"فاتحة"]]],["اذكر حاجة بتقدمها هدية",[["البرفان",31,"برفيوم,عطر"],["اللبس",24,"هدوم,قميص,تيشيرت"],["الورد",16,"ورد,بوكيه"],["الساعة",13,"ساعه"],["الشوكولاتة",11,"شيكولاتة,حلويات"],["الفلوس",5,"فلوس"]]],["حاجة بتعملها وانت متوتر",[["أقضم ضوافري",33,"ضوافر,اظافر"],["أهز رجلي",24,"رجلي,رجل"],["آكل كتير",18,"اكل,شوكولاتة"],["أدعي وأصلي",13,"دعاء,صلاة,استغفر"],["أتمشى رايح جاي",8,"امشي,اتمشى"],["أشرب قهوة",4,"قهوة,سجاير"]]],["اذكر حاجة صوتها بيزعج الجيران",[["الأغاني العالية",31,"اغاني,دي جي,سماعات"],["الشنيور",26,"شنيور,تصليحات,دق,شاكوش"],["العيال",18,"اطفال,عيال,لعب"],["الخناقات",14,"خناقة,زعيق"],["الكلاكس",7,"كلاكس,عربيات"],["الكلب",4,"كلاب,نباح"]]],["حاجة بتلاقيها في فرح شعبي",[["الدي جي",35,"دي جي,اغاني"],["الراقصة",19,"رقاصة"],["النقوط",18,"نقطة,نقوط"],["الكوشة",14,"كوشة,مسرح"],["الأنوار",9,"نور,لمض,فراشة"],["الشربات",5,"شربات,حاجة ساقعة"]]],["اذكر أكلة سريعة بتطلبها دليفري",[["البيتزا",33,"بيتزا"],["البرجر",26,"برجر,همبرجر"],["الفراخ المقلية",19,"بروستد,كرسبي,فراخ"],["الشاورما",15,"شاورما"],["الكشري",4,"كشري"],["الحواوشي",3,"حواوشي,كبدة,سجق"]]],["حاجة بتعملها لما الأكل يتحرق",[["أطلب دليفري",33,"دليفري,اطلب"],["أحاول أنقذه",27,"انقذ,اشيل المحروق,اصلحه"],["أرميه",19,"ارمي,زبالة"],["أقدمه عادي",12,"اقدمه,اكله,عادي"],["أفتح الشبابيك",9,"شباك,تهوية,ريحة"]]],["اذكر حاجة بتتباع في الصيدلية غير الدوا",[["المكياج وكريمات البشرة",29,"كريم,مكياج,تجميل"],["الشامبو",27,"شامبو,صابون"],["حفاضات الأطفال",21,"حفاضات,بامبرز,لبن اطفال"],["المعجون وفرشة السنان",13,"معجون,فرشة"],["المناديل",6,"مناديل"],["البرفان",4,"برفان,مزيل"]]],["حاجة بتخليك تضحك",[["النكتة",29,"نكت"],["فيلم كوميدي",27,"فيلم,مسرحية,كوميديا"],["صحابي",22,"صحاب,اصحاب"],["الميمز والفيديوهات",14,"ميمز,كوميكس,فيديو"],["وقعة حد",8,"وقعة,حد يقع,مقلب"]]],["اذكر ممثل كوميدي مصري",[["عادل إمام",39,"عادل امام,الزعيم"],["محمد هنيدي",21,"هنيدي"],["أحمد حلمي",19,"حلمي"],["محمد سعد",11,"اللمبي,محمد سعد"],["إسماعيل ياسين",7,"اسماعيل ياسين"],["أحمد مكي",3,"مكي,الكبير"]]],["اذكر مطرب أو مطربة مصرية",[["عمرو دياب",39,"عمرو دياب,الهضبة"],["أم كلثوم",24,"ام كلثوم,الست"],["تامر حسني",15,"تامر"],["شيرين",11,"شيرين"],["عبد الحليم",7,"عبدالحليم,حليم,العندليب"],["محمد منير",4,"منير,الكينج"]]],["حاجة بتعملها لو التلفزيون مفيهوش حاجة",[["أقلب في الموبايل",41,"موبايل,فيسبوك,نت"],["أنام",27,"نوم"],["أفتح يوتيوب أو نتفليكس",16,"يوتيوب,نتفليكس,منصات"],["أقعد مع العيلة",9,"عيلة,كلام,رغي"],["أطفيه وأخرج",7,"خروج,قهوة"]]],["اذكر حاجة بتبوظ في البيت المصري كتير",[["الحنفية",32,"حنفية,سباكة,خلاط"],["السخان",22,"سخان"],["الغسالة",17,"غسالة"],["اللمبة",14,"لمبة,نور,كوبس"],["التكييف",9,"تكييف,مروحة"],["السيفون",6,"سيفون"]]],["حاجة بتعملها في البلكونة",[["أنشر الغسيل",36,"غسيل,نشر"],["أشرب شاي",30,"شاي,قهوة"],["أتفرج على الشارع",19,"شارع,اتفرج,ابص"],["أسقي الزرع",9,"زرع,ورد"],["أشم هوا",6,"هوا"]]],["اذكر حاجة بتتشاف في السوق",[["الخضار",36,"خضار,طماطم,بطاطس"],["الفاكهة",24,"فاكهه"],["الزحمة",18,"زحمة,ناس"],["البياعين بينادوا",11,"بياع,نداء,صوت"],["الفصال",7,"فصال,مساومة"],["السمك والفراخ",4,"سمك,فراخ,لحمة"]]],["اذكر حاجة بتتحط على السفرة",[["العيش",34,"خبز"],["السلطة",27,"سلطه"],["المخلل",18,"طرشي,مخلل"],["الأطباق والمعالق",12,"طبق,معلقة,شوك"],["المياه",6,"ميه,ماية,كوباية"],["المناديل",3,"مناديل"]]],["حاجة بتعملها بعد الغدا",[["أنام",38,"نوم,تعسيلة,قيلولة"],["أشرب شاي",34,"شاي,قهوة"],["أغسل المواعين",12,"مواعين,اغسل الاطباق"],["أحلي",9,"حلويات,فاكهة"],["أتفرج على التلفزيون",5,"تلفزيون,مسلسل"]]],["اذكر نوع جبنة",[["الرومي",31,"رومي"],["القريش",25,"قريش"],["البيضا الفيتا",22,"فيتا,بيضا,براميلي"],["الشيدر",11,"شيدر"],["الموتزاريلا",7,"موتزاريلا,موزاريلا"],["المش",4,"مش قديم,المش"]]],["حاجة بتتعمل منها ساندوتشات للمدرسة",[["الجبنة",39,"جبن"],["اللانشون",24,"لانشون"],["المربى",14,"مربي,نوتيلا,شوكولاتة"],["البيض",11,"بيض"],["الحلاوة",8,"حلاوه,طحينة"],["الفول والطعمية",4,"فول,طعمية"]]],["اذكر حاجة لونها أحمر",[["الطماطم",30,"طماطم,قوطة"],["الدم",24,"دم"],["البطيخ",18,"بطيخ"],["الفراولة",14,"فراوله"],["تيشيرت الأهلي",9,"اهلي,فانلة"],["الورد",5,"ورد"]]],["حاجة ريحتها وحشة",[["الزبالة",42,"زبالة,قمامة"],["الشرابات",24,"شراب,جزمة,رجل"],["المجاري",17,"مجاري,صرف,بالوعة"],["العرق",9,"عرق"],["السمك",5,"سمك,فسيخ"],["البصل والتوم",3,"بصل,توم"]]],["اذكر حاجة بتتكسر بسهولة",[["الإزاز",37,"ازاز,زجاج,كوباية"],["البيض",28,"بيض"],["شاشة الموبايل",21,"شاشة,موبايل"],["الأطباق الصيني",9,"طبق,صيني"],["القلب",5,"قلب,خاطر"]]],["حاجة بتعملها في الأوتوبيس لو ست كبيرة طلعت",[["أقوم أقعدها مكاني",63,"اقوم,اقعدها,اديها الكرسي"],["أعمل نفسي نايم",19,"نايم,انام"],["أبص من الشباك",11,"شباك,ابص"],["أبص في الموبايل",5,"موبايل"],["أستنى حد غيري يقوم",2,"استنى,غيري"]]],["اذكر حاجة بيعملها البواب",[["ينضف السلم",33,"سلم,تنضيف,مسح"],["يشتري طلبات السكان",26,"طلبات,يشتري,سوبر ماركت"],["يغسل العربيات",19,"عربية,عربيات"],["يحرس العمارة",14,"حراسة,يحرس,امن"],["يلم الزبالة",5,"زبالة"],["ينقل أخبار السكان",3,"اخبار,نم,رغي"]]],["حاجة بتلاقيها على باب التلاجة",[["المغناطيس",47,"ماجنت,مغناطيس"],["أرقام الدليفري",23,"دليفري,ارقام,منيو"],["ورقة طلبات",15,"ورقة,طلبات"],["صور",9,"صورة,صور"],["استيكرات",6,"استيكر,ملصق"]]],["اذكر حاجة بتتحط في التلاجة",[["الأكل البايت",29,"اكل,طبيخ"],["المياه",27,"ميه,ازازة"],["الخضار والفاكهة",21,"خضار,فاكهة"],["الجبنة واللبن",13,"جبنة,لبن,زبادي"],["اللحمة والفراخ",7,"لحمة,فراخ,فريزر"],["الدوا",3,"دوا,علاج"]]],["حاجة بتعملها لما حد يغلط في النمرة",[["أقوله النمرة غلط",50,"غلط,النمرة غلط"],["أقفل على طول",26,"اقفل"],["أعمل بلوك",11,"بلوك,حظر"],["أهزر معاه",9,"اهزر,اشتغله,مقلب"],["مردش من الأساس",4,"مردش,مبردش,اطنش"]]],["اذكر حاجة بتخلي العيل الصغير يعيط",[["الجوع",29,"جوع,جعان,رضعة"],["عايز لعبة",24,"لعبة,حلويات,عايز حاجة"],["الحقنة",18,"دكتور,تطعيم"],["مامته تسيبه",15,"ماما,مامته,تمشي"],["النوم",9,"نوم,عايز ينام"],["وقعة",5,"وقع,اتخبط"]]],["حاجة بتسكت بيها طفل",[["الموبايل",43,"تليفون,كرتون,يوتيوب,فيديو"],["الحلويات",26,"شوكولاتة,مصاصة,حلاوة,بسكوت"],["اللعبة",15,"لعب"],["الببرونة",9,"رضعة,ببرونة,سكاتة"],["أشيله وأهزه",7,"اشيله,اهزه"]]],["اذكر حاجة بتتعمل في السبوع",[["هز الغربال",37,"غربال,منخل"],["الدق في الهون",25,"هون,دق"],["توزيع السبوع",19,"توزيع,مكسرات,فشار"],["الغنا",13,"حلقاتك,برجالاتك,اغاني,غنا"],["تخطية المولود",6,"يخطي,تخطية"]]],["حاجة بتعملها لو اتزنقت في أسانسير",[["أرن الجرس",34,"جرس,انذار"],["أتصل بحد",28,"اتصل,موبايل,تليفون"],["أنادي على البواب",21,"بواب,انادي,اصرخ,زعق"],["أخبط على الباب",10,"اخبط"],["أقرأ قرآن وأدعي",7,"قران,دعاء,شهادة"]]],["اذكر حاجة موجودة في أي عربية ملاكي",[["الكاسيت",26,"كاسيت,راديو,شاشة"],["المناديل",23,"مناديل"],["الاستبن",19,"استبن,كاوتش,عجلة"],["طفاية الحريق",14,"طفاية"],["معطر",12,"معطر,ريحة"],["الرخصة",5,"رخص,رخصة"]]],["سبب يخلي حد يستلف فلوس",[["الجواز",29,"جواز,فرح,شبكة"],["العلاج",26,"مرض,عملية,دكتور"],["آخر الشهر",22,"اخر الشهر,مرتب,مصاريف"],["شقة أو إيجار",13,"شقة,ايجار,قسط"],["المدارس",7,"مدارس,دروس"],["موبايل جديد",3,"موبايل"]]],["حاجة بتعملها يوم القبض",[["أسدد اللي عليا",34,"اسدد,ديون,سلف,اقساط"],["أدفع الفواتير",26,"فواتير,ايجار,كهربا"],["أخرج وأتفسح",19,"خروج,فسحة,خروجة"],["أجيب أكلة حلوة",14,"اكل,دليفري,كباب"],["أحوش جزء",7,"احوش,تحويش,جمعية"]]],["اذكر حاجة المصري بيعمل فيها جمعية",[["الجواز",39,"جواز,فرح,جهاز"],["شقة",24,"شقه,عقد,مقدم"],["عربية",17,"عربيه"],["موبايل",9,"تليفون"],["العمرة والحج",7,"عمرة,حج"],["المصيف",4,"مصيف"]]],["حاجة بتحصل في الأفلام العربي القديمة",[["البطل يغني",33,"يغني,اغنية"],["البطلة يغمى عليها",24,"يغمى,اغماء"],["خناقة وضرب",19,"خناقة,ضرب"],["سوء تفاهم",13,"سوء تفاهم"],["النهاية جواز",11,"جواز,فرح"]]],["اذكر مسلسل أو برنامج بيتجاب في رمضان",[["برامج المقالب",34,"مقالب,رامز"],["المسلسلات الكوميدي",26,"كوميدي,الكبير"],["الفوازير",19,"فوازير"],["المسلسلات الدرامي",13,"دراما,مسلسل"],["البرامج الدينية",8,"ديني,برنامج ديني"]]],["حاجة بتعملها قبل المغرب في رمضان",[["أحضر الأكل",39,"اكل,مطبخ,سفرة,طبخ"],["أدعي",22,"دعاء"],["أقرأ قرآن",17,"قران"],["أنام",13,"نوم"],["أشتري عصير ومخلل",9,"عصير,مخلل,قطايف,اشتري"]]],["اذكر مشروب رمضاني",[["قمر الدين",33,"قمر الدين,قمردين"],["التمر هندي",24,"تمر هندي,تمرهندي"],["السوبيا",19,"سوبيا"],["الخروب",11,"خروب"],["العرقسوس",9,"عرقسوس,عرق سوس"],["الكركديه",4,"كركديه"]]],["حاجة بيتعملها نص المصريين بالليل في الصيف",[["يقعدوا على القهوة",37,"قهوة,كافيه"],["يتمشوا",26,"تمشية,مشي,خروج"],["ياكلوا آيس كريم",18,"ايس كريم,درة"],["يقفوا في البلكونة",12,"بلكونة"],["يسهروا على الموبايل",7,"موبايل,سهر"]]],["اذكر حاجة بيتفرج عليها الراجل المصري",[["ماتش الكورة",58,"ماتش,كورة"],["الأخبار",19,"نشرة,اخبار"],["الأفلام الأكشن",13,"فيلم,اكشن"],["برامج التوك شو",6,"توك شو,برامج"],["المسلسلات",4,"مسلسل"]]],["حاجة بتعملها لو فريقك خسر",[["أزعل وأتضايق",32,"ازعل,زعل,نكد"],["أشتم اللعيبة والمدرب",27,"اشتم,مدرب,لعيبة"],["ألوم الحكم",21,"حكم,تحكيم"],["أقفل التلفزيون",11,"تلفزيون,اقفل"],["أقفل موبايلي من التريقة",9,"موبايل,تريقة"]]],["اذكر رياضة غير كرة القدم",[["السباحة",29,"سباحه,عوم"],["كرة السلة",22,"سلة,باسكت"],["كرة اليد",18,"هاند,يد"],["التنس",14,"تنس"],["الكاراتيه",11,"كاراتيه,كونغ فو,تايكوندو"],["الجيم والجري",6,"جيم,جري,حديد"]]],["حاجة بتقررها كل أول سنة ومبتعملهاش",[["أروح الجيم",39,"جيم,رياضة"],["أعمل دايت",31,"دايت,رجيم,اخس"],["أبطل سجاير",13,"سجاير,تدخين"],["أذاكر من أول السنة",10,"مذاكرة,اذاكر"],["أحوش فلوس",7,"احوش,تحويش"]]],["اذكر حاجة بتكسر بيها الدايت",[["الحلويات",41,"حلويات,كنافة,بسبوسة,شوكولاتة"],["المحشي",23,"محشي"],["البيتزا",14,"بيتزا,وجبات سريعة,برجر"],["العيش",11,"عيش,فينو"],["الحاجة الساقعة",7,"بيبسي,ساقع"],["المكرونة",4,"مكرونه,بشاميل"]]],["حاجة بتعملها لما تروح فرح ومتعرفش حد",[["أقعد على الموبايل",40,"موبايل"],["آكل",27,"اكل,بوفيه"],["أمشي بدري",18,"امشي,اروح"],["أتفرج",11,"اتفرج,ابص"],["أدور على حد أكلمه",4,"اكلم,اتعرف,كلام"]]],["اذكر حاجة بتحصل في عيد ميلاد",[["التورتة",39,"تورتة,جاتوه"],["الشمع",24,"شمع,شمعة"],["الهدايا",19,"هدية"],["الأغاني",11,"اغاني,غنا,رقص"],["البلالين",5,"بالون,بلالين,زينة"],["الدقيق والبيض",2,"دقيق,بيض"]]],["حاجة بتتقال في المكالمة قبل ما تقفل",[["سلام",36,"سلام,باي"],["خلي بالك من نفسك",22,"خلي بالك"],["عايز حاجة",21,"عايز حاجة,عاوز حاجة"],["سلملي على اللي عندك",14,"سلملي"],["لا إله إلا الله",7,"لا اله الا الله"]]],["اذكر حاجة بيعملها الحلاق غير الحلاقة",[["يرغي",42,"رغي,كلام,حكاوي"],["يعمل ماسك وتنضيف بشرة",23,"ماسك,بشرة,تنضيف"],["يشغل الماتش أو الأغاني",17,"ماتش,اغاني,تلفزيون"],["يسشور الشعر",12,"سشوار,استشوار"],["يصبغ",6,"صبغة"]]],["حاجة بتتصلح بدل ما تترمي في مصر",[["الموبايل",33,"تليفون"],["الجزمة",27,"جزمه,شنطة,جزمجي"],["الأجهزة الكهربا",22,"غسالة,تلاجة,تلفزيون,مروحة"],["الهدوم",13,"لبس,بنطلون,ترزي"],["الأثاث",5,"كرسي,موبيليا,سرير"]]],["اذكر حاجة بتتباع على الرصيف",[["الهدوم والشرابات",29,"هدوم,شراب"],["النضارات",23,"نضارة,نظارة"],["الإكسسوارات",19,"اكسسوار,ساعات,جرابات"],["الكتب",16,"كتب,جرايد"],["اللعب",8,"لعب,العاب"],["الفاكهة",5,"فاكهه,خضار"]]],["اذكر حاجة بتتعمل في أول الشهر",[["قبض المرتب",38,"قبض,مرتب"],["دفع الإيجار والفواتير",29,"ايجار,فواتير,كهربا"],["شرا طلبات البيت",19,"طلبات,تموين,سوبر ماركت"],["سداد الديون",9,"ديون,سلف,اقساط"],["خروجة",5,"خروج,فسحة"]]],["حاجة بتلاقيها في جيب البنطلون بعد الغسيل",[["الفلوس",44,"فلوس"],["المناديل",28,"مناديل,منديل"],["الورق والفواتير",15,"ورق,ورقة,ايصال"],["المفاتيح",8,"مفتاح"],["السماعة",5,"سماعة,ايربودز"]]],["اذكر حاجة بتعملها وانت مستني الأكل الدليفري",[["أبص على الساعة",30,"ساعة,وقت,اتابع"],["أقلب في الموبايل",28,"موبايل,نت"],["أتصل بالمطعم",22,"اتصل,مطعم"],["أجهز السفرة",13,"سفرة,اطباق"],["آكل حاجة خفيفة",7,"اكل,تصبيرة"]]],["حاجة بتخليك متعرفش تنام",[["التفكير",35,"تفكير,افكر,قلق"],["الحر",24,"حر,حرارة"],["الدوشة",19,"دوشة,صوت"],["الموبايل",14,"تليفون,نت"],["الناموس",8,"ناموس,دبان"]]],["اذكر حشرة بتضايقك في البيت",[["الناموس",41,"ناموس"],["الصراصير",30,"صرصار"],["الدبان",17,"دبان,ذباب"],["النمل",9,"نملة"],["البق",3,"بق"]]],["حاجة بتعملها لو لقيت صرصار في الأوضة",[["أضربه بالشبشب",45,"شبشب,اضربه,اقتله,اموته"],["أصرخ وأجري",27,"اصرخ,اجري,اهرب,صويت"],["أرشه بالمبيد",18,"مبيد,رش,بيروسول"],["أنادي حد يموته",7,"انادي,ماما,بابا"],["أقفل عليه الأوضة وأمشي",3,"اقفل,اسيب الاوضة"]]],["اذكر حاجة بتستخدمها الأم غير في الغرض بتاعها",[["الشبشب",52,"شبشب"],["الأكياس",18,"كيس"],["برطمان الصلصة",14,"برطمان,ازازة"],["علبة الجبنة",11,"علبة"],["الشراب القديم",5,"شراب,هدوم قديمة"]]],["حاجة بيتأخر فيها المصريين",[["المواعيد",33,"مواعيد,ميعاد,مقابلة"],["الشغل",29,"شغل,دوام"],["الأفراح",23,"فرح"],["النوم",10,"نوم,ينام"],["المدرسة",5,"مدرسة,جامعة"]]],["اذكر حاجة بتتقال للعيان",[["ألف سلامة",55,"الف سلامة,سلامتك"],["ربنا يشفيك",27,"يشفيك,شفاك"],["شد حيلك",10,"شد حيلك"],["متشوفش وحش",6,"متشوفش وحش,بعد الشر"],["خد بالك من صحتك",2,"صحتك"]]],["حاجة بتتقال للعريس",[["ألف مبروك",57,"مبروك"],["ربنا يتمم بخير",21,"يتمم"],["بالرفاء والبنين",11,"رفاء,بنين"],["عقبال ما نفرح بعيالك",7,"عيال,خلفة"],["شد حيلك",4,"شد حيلك"]]],["اذكر حاجة بتعملها في الطريق الطويل",[["أنام",38,"نوم"],["أسمع أغاني",29,"اغاني,مزيكا"],["آكل تسالي",15,"اكل,تسالي,لب,شيبسي"],["أرغي مع اللي جنبي",11,"رغي,كلام,حكاوي"],["أتفرج على الطريق",7,"طريق,شباك,اتفرج"]]],["حاجة بتحتاجها لما تروح البحر",[["المايوه",36,"مايوه"],["الشمسية",23,"شمسية"],["الفوطة",19,"فوطة,بشكير"],["كريم الشمس",14,"كريم,واقي"],["الأكل والمياه",8,"اكل,مياه,سندوتشات"]]],["اذكر حاجة بتتعمل منها شوربة",[["الفراخ",44,"فراخ"],["العدس",29,"عدس"],["لسان العصفور",15,"لسان عصفور"],["الخضار",8,"خضار"],["اللحمة",4,"لحمة,كوارع"]]],["حاجة بتضيع وقت المصريين",[["الموبايل",45,"سوشيال,فيسبوك,تيك توك"],["الزحمة",27,"مرور,مواصلات"],["القهوة",13,"كافيه"],["الطوابير والمصالح الحكومية",10,"طابور,مصلحة,ورق"],["التلفزيون",5,"مسلسلات,ماتشات"]]],["اذكر حاجة بتعملها لما تنسى الباسورد",[["أعمل نسيت كلمة السر",48,"نسيت,استرجاع,اغيرها,ريست"],["أجرب باسوردات تانية",31,"اجرب,احاول,تخمين"],["أسأل حد",11,"اسال"],["أعمل حساب جديد",7,"حساب جديد,اكونت"],["أسيبه وأقفل",3,"اسيبه,اقفل,خلاص"]]]]$family$) with ordinality t(x,j);

create function gold.tokens(t text) returns text[] language sql immutable as $$
 select coalesce(array_agg(w order by j),'{}') from regexp_split_to_table(
 regexp_replace(translate(lower(t),'أإآةىؤئـًٌٍَُِّْٰٕٖٜٟٓٔٗ٘ٙٚٛٝٞ','اااهيوي'),'[^ء-يa-z0-9 ]',' ','g'),' +') with ordinality t(w,j)
 where w<>'' and w<>all(string_to_array('في علي من مع او و يا انا هو هي اي حاجه ال ب ل عن',' '))
$$;
create function gold.variants(t text) returns text[] language plpgsql immutable as $$
declare h text[]:=array[t]; x text; v text; j int:=0; rule text;
begin
 foreach rule in array array['^و','^(بال|فال|عال|ال|لل)','^(هن|هي|هت|بن|بي|بت|ها|با|ح|ه|ب)(?=...)','^[ايتن](?=...)','(ات|ين|وا)$','(ي|ه)$'] loop
  j:=j+1;
  foreach x in array h loop
   v:=regexp_replace(x,rule,'');
   if length(v)>=(case when j=2 or (j=6 and length(t)<=3) then 2 else 3 end) and v<>all(h) then h:=array_append(h,v);end if;
  end loop;
 end loop;
 return h;
end $$;
create function gold.family_same(a text,b text) returns boolean language plpgsql immutable as $$
declare i int:=1;
begin
 if a=b or gold.variants(a)&&gold.variants(b) then return true;end if;
 a:=regexp_replace(a,'^ال',''); b:=regexp_replace(b,'^ال','');
 if abs(length(a)-length(b))>1 or least(length(a),length(b))<5 then return false;end if;
 while i<=length(a) and substr(a,i,1)=substr(b,i,1) loop i:=i+1;end loop;
 return substr(a,i+1)=substr(b,i+1) or substr(a,i)=substr(b,i+1) or substr(a,i+1)=substr(b,i);
end $$;
create function gold.family_match(txt text,answers jsonb) returns int language plpgsql immutable as $$
declare tokens text[]:=gold.tokens(txt); key text; words text[]; w text; ok boolean; best int[]; exacts int; pos int; result int:=-1;
begin
 for i in 0..jsonb_array_length(answers)-1 loop
  foreach key in array array_prepend(answers->i->>0,string_to_array(answers->i->>2,',')) loop
   words:=gold.tokens(key); if cardinality(words)=0 then continue;end if;
   pos:=99;exacts:=0;
   foreach w in array words loop
    ok:=false;
    for j in 1..cardinality(tokens) loop
     if gold.family_same(tokens[j],w) then
      pos:=least(pos,j);exacts:=exacts+(tokens[j]=w)::int;ok:=true;exit;
     end if;
    end loop;
    exit when not ok;
   end loop;
   if ok and (best is null or array[pos,-cardinality(words),-exacts]<best) then
    best:=array[pos,-cardinality(words),-exacts];result:=i;
   end if;
  end loop;
 end loop;
 return result;
end $$;
create function gold.family_duel(s jsonb) returns jsonb language plpgsql as $$
declare seats jsonb; duel jsonb:='[]'; offset_i int:=(s->>'round')::int-1+(s->>'pair')::int;
begin
 for t in 0..1 loop
  seats:=s->'teams'->t;
  duel:=duel||(seats->(offset_i%jsonb_array_length(seats)));
 end loop;
 return s||jsonb_build_object('duel',duel,'first',null,'turn',null,'phase',case when s->>'pair'='0' and s->>'judge'='host' then 'ready' else 'buzz' end);
end $$;
create function gold.family_round(s jsonb) returns jsonb language plpgsql as $$
declare d jsonb:=s->'deck'; q jsonb; rnd int:=(s->>'round')::int+1;
begin
 if d='[]' then select jsonb_agg(id order by gen_random_uuid()) into d from gold.family_bank;end if;
 select b.q into strict q from gold.family_bank b where id=(d->>0)::int;
 return gold.family_duel((s-'prev')||jsonb_build_object('round',rnd,'deck',d-0,'question',q,'mult',least(3,greatest(1,rnd-1)),
  'bank',0,'strikes',0,'pair',0,'ctrl',null,'said',null,'result',null,'sugg','{}'::jsonb,'open','[]'::jsonb,'deadline',0));
end $$;
create function gold.family_start(ps jsonb,opts jsonb,rev bigint) returns jsonb language plpgsql as $$
declare teams jsonb:='[]'; seats jsonb; caps jsonb:='[]'; c int;
begin
 if opts is null or jsonb_array_length(opts)<>4 or opts->>0 not in ('auto','host') or opts->>0 is null
  or opts->1 not in ('0','5','10','20','30','45') or jsonb_array_length(opts->2)<>jsonb_array_length(ps)
  or not ((opts->2) @> '[0,1]') or (opts->>0='host' and opts#>'{2,0}'<>'null') or
  exists(select from jsonb_array_elements(opts->2) x where x not in ('0','1','null'))
 then raise exception 'illegal';end if;
 for t in 0..1 loop
  select jsonb_agg(j order by j) into seats from generate_series(0,jsonb_array_length(ps)-1) j where opts->2->j=to_jsonb(t);
  teams:=teams||jsonb_build_array(seats);
  c:=(opts->3->>t)::int;
  caps:=caps||case when seats @> jsonb_build_array(c) then to_jsonb(c) else seats->0 end;
 end loop;
 select jsonb_agg(jsonb_build_object('uid',x->'uid','name',x->'name','t',opts->2->(j::int-1)) order by j)
 into ps from jsonb_array_elements(ps) with ordinality a(x,j);
 return gold.family_round(jsonb_build_object('players',ps,'teams',teams,'caps',caps,'rev',rev,'moderator',ps#>'{0,uid}',
  'round',0,'judge',opts->0,'time',opts->1,'fx','{"n":0}'::jsonb,'deck','[]'::jsonb,'score','[0,0]'::jsonb));
end $$;
create function gold.family_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare ps jsonb:='[]'; p jsonb; me int; manager boolean:=who=s->>'moderator'; boss boolean:=manager and s->>'judge'='host';
 board jsonb:='[]'; a jsonb:=s#>'{question,1}'; opened boolean; sugg jsonb; t int;
begin
 for p in select value from jsonb_array_elements(s->'players') loop
  if p->>'uid'=who then me:=jsonb_array_length(ps);t:=(p->>'t')::int;end if;
  ps:=ps||(p-'uid');
 end loop;
 if me is null then raise exception 'not seated';end if;
 for j in 0..jsonb_array_length(a)-1 loop
  opened:=(s->'open') @> jsonb_build_array(j);
  board:=board||case when boss or opened or s->>'phase' in ('roundEnd','over')
   then jsonb_build_object('label',a->j->0,'p',a->j->1,'open',opened) else '{"open":false}'::jsonb end;
 end loop;
 if s->>'phase'='steal' and t=1-(s->>'ctrl')::int then
  select coalesce(jsonb_agg(value),'[]') into sugg from jsonb_each(s->'sugg');
 end if;
 return (s-array['players','question','deck','first','prev','moderator','sugg','teams'])||
  jsonb_build_object('me',me,'manager',manager,'boss',boss,'players',ps,'board',board,'sugg',sugg,'canUndo',boss and s ? 'prev',
  'q',case when boss or s->>'phase'<>'ready' then s#>'{question,0}' end);
end $$;
create function gold.family_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
declare rev bigint:=(s->>'rev')::bigint; ph text:=s->>'phase'; k text:=cmd->>'kind'; ms bigint:=gold.ms();
 me int; team int; ps jsonb:=s->'players'; manager boolean:=who=s->>'moderator'; human boolean:=s->>'judge'='host';
 boss boolean:=manager and human; turn_i int:=(s->>'turn')::int; ctrl int:=(s->>'ctrl')::int;
 ans jsonb:=s#>'{question,1}'; idx int; txt text; next_phase text; deadline bigint:=0; award int;
 seats jsonb; points int; fx text; reason text; approved boolean:=false; expired boolean:=(s->>'deadline')::bigint between 1 and ms;
begin
 select j,(ps->j->>'t')::int into me,team from generate_series(0,jsonb_array_length(ps)-1) j where ps->j->>'uid'=who;
 if me is null or ph in ('lobby','over','cancelled') or k is null then raise exception 'illegal';end if;
 if s ? 'review' then
  if not (expired and k='expire' and rev=expected) then
   s:=gold.team_vote(s,who,expected,k);
   if s#>>'{review,denied}' is distinct from 'true' and jsonb_array_length(s#>'{review,votes}')<2 then
    return s||jsonb_build_object('rev',rev+1);
   end if;
  end if;
  if expired or s#>>'{review,denied}'='true' then
   return (s-'review')||jsonb_build_object('rev',rev+1,'deadline',case when (s->>'time')::int>0 and ph in ('face','play','steal') then ms+(s->>'time')::int*1000 else 0 end);
  end if;
  cmd:=s#>'{review,action}';k:=cmd->>'kind';s:=s-'review';approved:=true;
 elsif rev is distinct from expected or expired<>(k='expire') then raise exception 'stale';end if;
 if not approved and manager and ((k='judge' and boss and ph in ('face','play','steal')) or (k='undo' and boss and s ? 'prev')
  or (k='skip' and ph in ('face','play','steal','buzz')) or (k='change' and ph in ('ready','buzz'))) then
  if k='judge' and (jsonb_typeof(cmd->'i') is distinct from 'number' or (cmd->>'i')::int not between -1 and jsonb_array_length(ans)-1
    or (s->'open') @> jsonb_build_array(cmd->'i')) then raise exception 'illegal';end if;
  return s||jsonb_build_object('rev',rev+1,'deadline',ms+30000,'review',jsonb_build_object('votes','[]'::jsonb,'from',rev+1,
    'action',jsonb_build_object('kind',k,'i',case when k='judge' then cmd->'i' end)));
 end if;
 s:=s||jsonb_build_object('rev',rev+1);
 if k='undo' and approved then return (s->'prev')||jsonb_build_object('rev',rev+1,'moderator',s->'moderator','deadline',0);
 elsif k='open' and boss and ph='ready' then next_phase:='buzz';
 elsif k='buzz' and ph='buzz' and (s->'duel') @> jsonb_build_array(me) then turn_i:=me; next_phase:='face';fx:='buzz';
 elsif k='change' and approved then return gold.family_round(s||jsonb_build_object('round',(s->>'round')::int-1));
 elsif k='skip' and approved and ph='buzz' then return gold.family_duel(s||jsonb_build_object('deadline',0,'pair',(s->>'pair')::int+1));
 elsif k='next' and manager and ph='roundEnd' then
  if greatest((s#>>'{score,0}')::int,(s#>>'{score,1}')::int)>=300 or ((s->>'round')::int>=4 and s#>'{score,0}'<>s#>'{score,1}') then
   return s||jsonb_build_object('phase','over','won',case when s#>'{score,0}'>s#>'{score,1}' then 0 else 1 end);
  end if;
  return gold.family_round(s);
 elsif k='choose' and ph='choose' and (manager or s->'caps'->ctrl=to_jsonb(me)) and jsonb_typeof(cmd->'play')='boolean' then
  if cmd->>'play'='false' then ctrl:=1-ctrl;end if;
  turn_i:=(s->'duel'->>ctrl)::int;next_phase:='next';s:=s-'said'-'prev';
 elsif k='sugg' and ph='steal' and team=1-ctrl and length(btrim(cmd->>'text')) between 1 and 40 then
  return jsonb_set(s,array['sugg',me::text],jsonb_build_object('name',ps->me->'name','text',cmd->>'text'));
 elsif ph in ('face','play','steal') then
  if k='ans' and me=turn_i and jsonb_typeof(cmd->'text')='string' and length(btrim(cmd->>'text')) between 1 and 40 then
   txt:=btrim(cmd->>'text');
   if human then return s||jsonb_build_object('said',jsonb_build_object('name',ps->me->'name','text',txt,'team',team,'wait',true));end if;
   idx:=gold.family_match(txt,ans);
   if (s->'open') @> jsonb_build_array(idx) then return s||jsonb_build_object('said',jsonb_build_object('name',ps->me->'name','text',txt,'team',team,'dup',true));end if;
  elsif k='judge' and approved then
   idx:=(cmd->>'i')::int;txt:=case when s#>>'{said,wait}'='true' then s#>>'{said,text}' else '' end;
   s:=s||jsonb_build_object('prev',s-'prev');
  elsif (k='skip' and approved) or k='expire' then idx:=-1;txt:='';s:=s-'prev';
  else raise exception 'illegal';end if;
  s:=s||jsonb_build_object('said',jsonb_build_object('name',ps->turn_i->'name','text',txt,'ok',idx>=0,'team',ps->turn_i->'t'));
  if idx>=0 then
   s:=s||jsonb_build_object('open',(s->'open')||to_jsonb(idx),'bank',(s->>'bank')::int+case when ph='steal' then 0 else (ans->idx->>1)::int end);
   fx:='ding';
  else fx:='x';end if;
  if ph='face' then
   if s->>'first' is null and idx<>0 then
    s:=s||jsonb_build_object('first',jsonb_build_object('i',idx,'seat',turn_i));
    turn_i:=(s->'duel'->>(1-(ps->turn_i->>'t')::int))::int;next_phase:='face';
   elsif idx<0 and (s#>>'{first,i}')::int<0 then
    return gold.family_duel(s||jsonb_build_object('pair',(s->>'pair')::int+1,'deadline',0));
   else
    if idx<>0 and (idx<0 or (s#>>'{first,i}')::int between 0 and idx) then turn_i:=(s#>>'{first,seat}')::int;end if;
    ctrl:=(ps->turn_i->>'t')::int;turn_i:=null;next_phase:='choose';
   end if;
  elsif ph='steal' then
   award:=case when idx>=0 then 1-ctrl else ctrl end;reason:=case when idx>=0 then 'سرقة ناجحة!' else 'السرقة فشلت' end;
  elsif jsonb_array_length(s->'open')=jsonb_array_length(ans) then award:=ctrl;reason:='كشفوا اللوحة كلها';
  else
   if idx<0 and k<>'skip' then s:=s||jsonb_build_object('strikes',(s->>'strikes')::int+1);end if;
   if s->>'strikes'='3' then next_phase:='steal';turn_i:=(s->'caps'->>(1-ctrl))::int;else next_phase:='next';end if;
  end if;
 else raise exception 'illegal';end if;
 if award is not null then
  points:=(s->>'bank')::int*(s->>'mult')::int;
  s:=jsonb_set(s,array['score',award::text],to_jsonb((s->'score'->>award)::int+points))||
   jsonb_build_object('result',jsonb_build_object('team',award,'points',points,'why',reason));
  next_phase:='roundEnd';turn_i:=null;fx:='win';
 elsif next_phase='next' then
  seats:=s->'teams'->ctrl;
  select (j%jsonb_array_length(seats))::int into idx from jsonb_array_elements(seats) with ordinality f(x,j) where x=to_jsonb(turn_i);
  turn_i:=(seats->>idx)::int;next_phase:='play';
 end if;
 if next_phase in ('face','play','steal') and (s->>'time')::int>0 then
  deadline:=ms+(s->>'time')::int*case when next_phase='steal' then 3000 else 1000 end;
 end if;
 if fx is not null then s:=s||jsonb_build_object('fx',jsonb_build_object('type',fx,'n',rev+1,'x',greatest(1,(s->>'strikes')::int)));end if;
 return s||jsonb_build_object('ctrl',ctrl,'phase',next_phase,'turn',turn_i,'deadline',deadline);
end $$;

create function gold.dial_round(s jsonb,renew boolean=false) returns jsonb language plpgsql as $$
declare deck jsonb:=s->'deck'; t int:=(s->>'turn')::int; team jsonb; leader int; lead int;
begin
 if deck='[]' then select jsonb_agg(x order by gen_random_uuid()) into deck from jsonb_array_elements($pairs$[["الكل بيعمله", "محدش بيعمله"], ["مولّع", "متلّج"], ["أكلة تفتح النفس", "أكلة تسد النفس"], ["ببلاش تقريبًا", "يخرب بيتك"], ["سهلة", "مستحيلة"], ["فاكهة جامدة", "فاكهة أي كلام"], ["يفطّس ضحك", "دمه تقيل"], ["جدعنة", "تلزيق"], ["ذوق", "قلة ذوق"], ["روقان", "دوشة"], ["على الموضة", "من أيام جدو"], ["خروجة تحفة", "خروجة تقفّل"], ["أمان", "فيها موتك"], ["حلويات ملوكي", "حلويات غلابة"], ["عيدية تفرّح", "عيدية تكسف"], ["شغلانة مريّحة", "شغلانة تهد الحيل"], ["ريحة ترد الروح", "ريحة تقلب البطن"], ["مواصلة مريحة", "مواصلة عذاب"], ["نجم كبير", "محدش يعرفه"], ["إيده ماسكة", "إيده فرطة"], ["أكل بيت", "أكل شارع"], ["مصيف عالمي", "مصيف تعبان"], ["عادي تتأخر عليه", "ماينفعش تتأخر عليه"], ["أنتخة", "نشاط"], ["ينفع في الفرح", "مصيبة لو في الفرح"], ["حشو محشي جامد", "ماينفعش يتحشي"], ["يتاكل مع العيش", "مايتاكلش مع العيش"], ["حاجة تتقال لحماتك", "حاجة ماتتقالش لحماتك"], ["مسلسل رمضان أساسي", "ماحدش يتفرج عليه"], ["عذر مقنع", "عذر مفقوس"], ["سحور يسند", "سحور يعطّش"], ["زحمة موت", "فاضي خالص"], ["هدية تتشال", "هدية تتلف لحد تاني"], ["شعبي", "كلاس"], ["أم مصرية هتوافق", "أم مصرية هترمي الشبشب"]]$pairs$) x;end if;
 s:=s||jsonb_build_object('deck',deck-0,'pair',deck->0);
 if renew then return s;end if;
 if s->>'round'<>'0' then t:=1-t;end if;
 if jsonb_array_length(s->'teams'->t)<2 then t:=1-t;end if;
 team:=s->'teams'->t;lead:=(s->'lead'->>t)::int;
 leader:=(team->>(lead%jsonb_array_length(team)))::int;
 return jsonb_set(s,array['lead',t::text],to_jsonb(lead+1))||jsonb_build_object('leader',leader,'turn',t,
  'round',(s->>'round')::int+1,'phase','clue','target',10+gold.pick(161),'clue','','guesses','{}'::jsonb,
  'picked',null,'points',0,'deadline',gold.ms()+120000);
end $$;

create function gold.dial_start(ps jsonb,opts jsonb,rev bigint) returns jsonb language plpgsql as $$
declare teams jsonb:='[]'; seats jsonb; qualified int:=0;
begin
 if opts is null or jsonb_array_length(opts)<>jsonb_array_length(ps) or exists(select from jsonb_array_elements(opts)x where x not in ('0','1')) then raise exception 'illegal';end if;
 for t in 0..1 loop
  select coalesce(jsonb_agg(j order by j),'[]') into seats from generate_series(0,jsonb_array_length(ps)-1) j where opts->j=to_jsonb(t);
  teams:=teams||jsonb_build_array(seats);
  if jsonb_array_length(seats)>=2 then qualified:=qualified+1;end if;
 end loop;
 if qualified=0 then raise exception 'illegal';end if;
 select jsonb_agg(jsonb_build_object('uid',x->'uid','name',x->'name','t',opts->(j::int-1)) order by j)
 into ps from jsonb_array_elements(ps) with ordinality a(x,j);
 return gold.dial_round(jsonb_build_object('players',ps,'teams',teams,'rev',rev,'moderator',ps#>'{0,uid}',
  'gid',gen_random_uuid(),'round',0,'turn',0,'lead','[0,0]'::jsonb,'unranked',qualified<2,
  'deck','[]'::jsonb,'score','[0,0]'::jsonb));
end $$;
create function gold.dial_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare ps jsonb:='[]'; me int; p jsonb; done boolean:=s->>'phase' in ('reveal','over');
begin
 for p in select value from jsonb_array_elements(s->'players') loop
  if p->>'uid'=who then me:=jsonb_array_length(ps);end if;
  ps:=ps||jsonb_build_object('name',p->'name','team',p->'t','voted',(s->'guesses') ? jsonb_array_length(ps)::text);
 end loop;
 if me is null then raise exception 'not seated';end if;
 return (s-array['players','teams','lead','deck','target','guesses','moderator'])||
  jsonb_build_object('me',me,'manager',s->>'moderator'=who,'players',ps,'mine',s->'guesses'->me::text,
   'guesses',case when done then s->'guesses' end,'target',case when done or s->>'leader'=me::text then s->'target' end);
end $$;
create function gold.dial_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; k text:=cmd->>'kind'; ms bigint:=gold.ms(); rev bigint:=(s->>'rev')::bigint;
 me int; t int:=(s->>'turn')::int; ph text:=s->>'phase'; guesses jsonb:=s->'guesses'; manager boolean:=who=s->>'moderator';
 lead boolean; auto boolean:=k='expire'; picked int; d int; pts int; value_i int;
begin
 select j into me from generate_series(0,jsonb_array_length(ps)-1)j where ps->j->>'uid'=who;
 if me is null or ph not in ('clue','guess','reveal') or k is null or auto<>(ms>=(s->>'deadline')::bigint) then raise exception 'illegal';end if;
 if expected is null or (rev<>expected and not (ph='guess' and k='guess' and expected between (s->>'since')::bigint and rev and not (guesses ? me::text))) then raise exception 'stale';end if;
 lead:=me=(s->>'leader')::int;
 s:=s||jsonb_build_object('rev',rev+1);
 if manager and k='skip' and ph<>'reveal' then return gold.dial_round(s||'{"unranked":true}'::jsonb);
 elsif ph='clue' then
  if auto then return gold.dial_round(s);end if;
  if lead and k='pair' then return gold.dial_round(s,true);end if;
  if lead and k='clue' and jsonb_typeof(cmd->'text')='string' and length(btrim(cmd->>'text')) between 1 and 60 then
   return s||jsonb_build_object('phase','guess','clue',btrim(cmd->>'text'),'deadline',ms+120000,'since',rev+1);
  end if;
 elsif ph='guess' then
  if k='guess' and not lead and ps->me->'t'=to_jsonb(t) and jsonb_typeof(cmd->'value')='number' and (cmd->>'value')::numeric between 0 and 180 then
   value_i:=round((cmd->>'value')::numeric);
   guesses:=guesses||jsonb_build_object(me,value_i);s:=s||jsonb_build_object('guesses',guesses);
   if (select count(*) from jsonb_object_keys(guesses))<jsonb_array_length(s->'teams'->t)-1 then return s;end if;
  elsif not (auto or (k='force' and (manager or lead))) then raise exception 'illegal';end if;
  if guesses='{}' then
   if auto then return gold.dial_round(s);end if;
   raise exception 'illegal';
  end if;
  select x::int into picked from jsonb_object_keys(guesses)x order by gen_random_uuid() limit 1;
  d:=abs((guesses->>picked::text)::int-(s->>'target')::int);
  pts:=case when d<=4 then 4 when d<=12 then 3 when d<=20 then 2 else 0 end;
  return jsonb_set(s,array['score',t::text],to_jsonb((s->'score'->>t)::int+pts))||
   jsonb_build_object('points',pts,'picked',picked,'phase','reveal','deadline',ms+30000);
 elsif ph='reveal' and (auto or (k='next' and (manager or lead))) then
  if (s->'score'->>t)::int>=10 and jsonb_array_length(s->'teams'->(1-t))>=2 then
   return s||jsonb_build_object('phase','over','won',t,'deadline',0);
  end if;
  return gold.dial_round(s);
 end if;
 raise exception 'illegal';
end $$;

create function gold.letters_round(s jsonb) returns jsonb language plpgsql as $$
declare n int:=jsonb_array_length(s->'players'); pool jsonb:=s->'pool'; j int;
begin
 if pool='[]' then pool:=s->'cats';end if;
 j:=gold.pick(jsonb_array_length(pool));
 return s||jsonb_build_object('round',(s->>'round')::int+1,'pool',pool-j,'cat',pool->j,
  'turn',(s->>'round')::int%n,'alive',to_jsonb(array_fill(true,array[n])),'phase','play',
  'used','{}'::jsonb,'last',null,'hist','[]'::jsonb,'over',false,'finished',false,'endWhy','',
  'deadline',gold.ms()+1000*(s->>'secs')::int);
end $$;
create function gold.letters_start(ps jsonb,opts jsonb,rev bigint) returns jsonb language plpgsql as $$
begin
 if opts is null or jsonb_array_length(opts)<>3 or opts->0 not in ('3','5','7','10') or opts->1 not in ('5','7','10','15')
  or jsonb_array_length(opts->2) not between 1 and 500 or exists(select from jsonb_array_elements(opts->2)x
   where jsonb_typeof(x)<>'string' or length(x::text)>102) then raise exception 'illegal';end if;
 return gold.letters_round(jsonb_build_object('players',ps,'rev',rev,'round',0,'rounds',opts->0,'secs',opts->1,'cats',opts->2,
  'pool','[]'::jsonb,'moderator',ps#>'{0,uid}','pts',to_jsonb(array_fill(0,array[jsonb_array_length(ps)]))));
end $$;
create function gold.letters_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare me int;
begin
 select j into me from generate_series(0,jsonb_array_length(s->'players')-1)j where s->'players'->j->>'uid'=who;
 if me is null then raise exception 'not seated';end if;
 return (s-array['players','moderator','pool','cats','hist'])||jsonb_build_object('me',me,'manager',s->>'moderator'=who,
  'canUndo',s->'hist'<>'[]' and s->>'phase'<>'over',
  'players',(select jsonb_agg(jsonb_build_object('name',x->'name') order by j) from jsonb_array_elements(s->'players') with ordinality f(x,j)));
end $$;
create function gold.letters_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
declare k text:=cmd->>'kind'; ms bigint:=gold.ms(); rev bigint:=(s->>'rev')::bigint; manager boolean:=who=s->>'moderator';
 t int:=(s->>'turn')::int; n int:=jsonb_array_length(s->'players'); h jsonb:=s->'hist'; l text:=cmd->>'l'; reason text;
 done boolean; last_i int:=(s#>>'{last,p}')::int; used jsonb:=s->'used'; pts jsonb:=s->'pts'; alive jsonb:=s->'alive';
begin
 if expected is distinct from rev or s->>'phase' not in ('play','round') or k is null then raise exception 'stale';end if;
 if k='next' and manager and s->>'phase'='round' then return gold.letters_round(s||jsonb_build_object('rev',rev+1));end if;
 if k='undo' and manager and h<>'[]' then
  return (s||(h->-1))||jsonb_build_object('hist',h-(-1),'phase','play','over',false,'endWhy','','rev',rev+1,
   'deadline',ms+(s->>'secs')::int*1000,'unranked',true);
 end if;
 if s->>'phase'<>'play' or (k='expire')<>(ms>=(s->>'deadline')::bigint) then raise exception 'illegal';end if;
 h:=h||jsonb_build_object('used',used,'alive',alive,'pts',pts,'turn',t,'last',s->'last');
 if k='press' and s->'players'->t->>'uid'=who and jsonb_typeof(cmd->'l')='string' and l~'^[ابتثجحخدذرزسشصضطظعغفقكلمنهوي]$' and not (used ? l) then
  used:=used||jsonb_build_object(l,t);s:=s||jsonb_build_object('last',jsonb_build_object('p',t,'l',l));
  if (select count(*) from jsonb_object_keys(used))=28 then reason:='letters';end if;
 elsif k='reject' and manager and last_i is not null and alive->last_i='true' then
  alive:=jsonb_set(alive,array[last_i::text],'false');used:=used-(s#>>'{last,l}');s:=s||'{"last":null,"unranked":true}';
 elsif k='expire' then
  alive:=jsonb_set(alive,array[t::text],'false');s:=s||'{"last":null}';
 else raise exception 'illegal';end if;
 if (select count(*) from jsonb_array_elements(alive)x where x='true')=1 then reason:='win';end if;
 if reason is not null then
  for i in 0..n-1 loop
   if alive->i='true' then pts:=jsonb_set(pts,array[i::text],to_jsonb((pts->>i)::int+1));end if;
  end loop;
 elsif k<>'reject' then
  select j into t from generate_series(0,n-1)j where alive->j='true' order by (j-t+n-1)%n limit 1;
 end if;
 done:=reason is not null and s->'round'=s->'rounds';
 return s||jsonb_build_object('alive',alive,'used',used,'turn',t,'rev',rev+1,'pts',pts,'hist',h,
   'phase',case when done then 'over' when reason is not null then 'round' else 'play' end,'over',reason is not null,
   'finished',done,'endWhy',coalesce(reason,''),'deadline',case when reason is not null then 0 else ms+(s->>'secs')::int*1000 end);
end $$;

create function gold.pips(c text) returns int language sql immutable as $$
 select case when c~'^[0-6]{2}$' then left(c,1)::int+right(c,1)::int when c in ('wd','p4') then 20 else 10 end
$$;
create function gold.domino_round(s jsonb,starter int) returns jsonb language plpgsql as $$
declare d jsonb; ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); i int; h jsonb; board jsonb:='[]';
 chosen text; best int:=-1; value_i int; ev jsonb; c text; turn_i int:=starter;
begin
 select jsonb_agg(x order by gen_random_uuid()) into d from
 (select a::text||b::text x from generate_series(0,6)a cross join lateral generate_series(a,6)b
 union all select unnest(array['p2a','p2b','p4','ska','skb','rv','wd','st'])) tiles;
 for j in 0..n-1 loop
  h:='[]';
  for k in 1..7 loop
   c:=d->>0; h:=h||(d->0); d:=d-0;
   if starter<0 and c~'^[0-6]{2}$' then
    value_i:=case when left(c,1)=right(c,1) then 1000+left(c,1)::int else gold.pips(c)*10+right(c,1)::int end;
    if value_i>best then best:=value_i;chosen:=c;i:=j;end if;
   end if;
  end loop;
  ps:=jsonb_set(ps,array[j::text,'hand'],h);
 end loop;
 if starter<0 then
  starter:=i;turn_i:=(i+1)%n;
  ps:=jsonb_set(ps,array[i::text,'hand'],(ps->i->'hand')-chosen);
  board:=jsonb_build_array(jsonb_build_object('c',chosen,'l',left(chosen,1)::int,'r',right(chosen,1)::int));
  ev:=jsonb_build_object('type','start','p',i,'c',chosen);
 else ev:=jsonb_build_object('type','round','p',starter);end if;
 return s||jsonb_build_object('players',ps,'turn',turn_i,'round',(s->>'round')::int+1,'phase','play','stock',d,
  'dir',1,'board',board,'c0',0,'passes',0,'start',starter,'res',null,'drew',false,'nextStarter',-1,
  'ev',ev||jsonb_build_object('n',s->'rev'),'deadline',gold.ms()+(s#>>'{cfg,turn}')::int*1000,
  'log',jsonb_build_array('🔥 يبدأ الجولة '||(ps->starter->>'name')));
end $$;
create function gold.domino_start(ps jsonb,opts jsonb,rev bigint) returns jsonb language plpgsql as $$
declare n int:=jsonb_array_length(ps); teams boolean;
begin
 if n>4 or opts is null or jsonb_array_length(opts)<>4 or opts->0 not in ('100','150') or
  opts->1 not in ('"until"','"single"') or jsonb_typeof(opts->2)<>'boolean' or jsonb_typeof(opts->3)<>'number'
  or (opts->>3)::int not between 20 and 120 then raise exception 'illegal';end if;
 teams:=n=4 and (opts->>2)::boolean;
 return gold.domino_round(jsonb_build_object('gid',gen_random_uuid(),'rev',rev,'round',0,'players',ps,'teams',teams,
  'moderator',ps#>'{0,uid}','cfg',jsonb_build_object('target',opts->0,'draw',opts->1,'teams',teams,'turn',opts->3),
  'score',to_jsonb(array_fill(0,array[case when teams then 2 else n end]))),-1);
end $$;
create function gold.domino_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare ps jsonb:='[]'; me int; p jsonb; i int; h jsonb;
begin
 for p in select value from jsonb_array_elements(s->'players') loop
  i:=jsonb_array_length(ps);
  if p->>'uid'=who then me:=i;h:=p->'hand';end if;
  ps:=ps||jsonb_build_object('name',p->'name','n',jsonb_array_length(p->'hand'),'team',i%jsonb_array_length(s->'score'));
 end loop;
 if me is null then raise exception 'not seated';end if;
 return (s-array['players','moderator','stock'])||jsonb_build_object('me',me,'players',ps,'hand',h,
 'manager',s->>'moderator'=who,'stock',jsonb_array_length(s->'stock'));
end $$;
create function gold.domino_end(s jsonb,ws int) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); scores jsonb:=s->'score'; teams int:=jsonb_array_length(scores);
 totals int[]:=array_fill(0,array[teams]); hand_pts jsonb:='[]'; hands jsonb:='[]'; value_i int; best int;
 gain int:=0; wk int:=ws%teams; reason text:=case when ws<0 then 'block' else 'domino' end;
begin
 for i in 0..n-1 loop
  select coalesce(sum(gold.pips(x)),0) into value_i from jsonb_array_elements_text(ps->i->'hand')x;
  totals[i%teams+1]:=totals[i%teams+1]+value_i;hand_pts:=hand_pts||to_jsonb(value_i);
  hands:=hands||jsonb_build_array(ps->i->'hand');
 end loop;
 if ws<0 then
  select min(x) into best from unnest(totals)x;
  if cardinality(array_positions(totals,best))=1 then
   wk:=array_position(totals,best)-1;
   select j into ws from generate_series(0,n-1)j where j%teams=wk order by (hand_pts->>j)::int,j limit 1;
   select sum(x-best) into gain from unnest(totals)x;
  end if;
 else select sum(x)-totals[wk+1] into gain from unnest(totals)x;end if;
 if wk>=0 then scores:=jsonb_set(scores,array[wk::text],to_jsonb((scores->>wk)::int+gain));end if;
 return s||jsonb_build_object('score',scores,'deadline',0,'won',wk,'nextStarter',case when ws<0 then ((s->>'start')::int+1)%n else ws end,
  'phase',case when wk>=0 and (scores->>wk)::int>=(s#>>'{cfg,target}')::int then 'over' else 'roundEnd' end,
  'ev',jsonb_build_object('n',s->'rev','type','end','kind',reason,'wk',wk,'gain',gain),
  'res',jsonb_build_object('kind',reason,'wk',wk,'ws',ws,'gain',gain,'hands',hands,'pts',hand_pts));
end $$;
create function gold.domino_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); i int:=(s->>'turn')::int; dir int:=(s->>'dir')::int;
 h jsonb:=ps->i->'hand'; board jsonb:=s->'board'; d jsonb:=s->'stock'; k text:=cmd->>'kind'; c text:=cmd->>'c';
 side text:=case when cmd->>'end'='l' then 'l' else 'r' end; ms bigint:=gold.ms(); ev jsonb; auto boolean:=k='expire';
 l text:=board#>>'{0,l}'; r text:=board#>>'{-1,r}'; chosen text; tile jsonb; a int;b int;
 victim int:=(i+dir+n)%n; step int:=1; idx int; variant text; num int; passes int:=0; msg text; draw_ok boolean;
begin
 if expected is distinct from (s->>'rev')::bigint or k is null then raise exception 'stale';end if;
 s:=s||jsonb_build_object('rev',expected+1);
 if k='next' and s->>'phase'='roundEnd' and who in (s->>'moderator',ps->((s->>'nextStarter')::int)->>'uid') then
  return gold.domino_round(s,(s->>'nextStarter')::int);
 end if;
 if s->>'phase'<>'play' or auto<>(ms>=(s->>'deadline')::bigint) or (not auto and ps->i->>'uid'<>who) then raise exception 'illegal';end if;
 select x into chosen from jsonb_array_elements_text(h) with ordinality t(x,j)
  where x~'^[0-6]{2}$' and (board='[]' or position(l in x)>0 or position(r in x)>0) order by j limit 1;
 draw_ok:=chosen is null and d<>'[]' and board<>'[]' and (s#>>'{cfg,draw}'='until' or s->>'drew'='false');
 if auto then
  if chosen is not null then c:=chosen;k:='play';side:=case when position(r in c)>0 then 'r' else 'l' end;
  elsif draw_ok then k:='draw';
  elsif board='[]' then k:='empty';
  else k:='pass';end if;
 end if;
 ev:=jsonb_build_object('type',k,'p',i,'n',expected+1);
 msg:=ps->i->>'name';
 if k='draw' and draw_ok then
  ps:=jsonb_set(ps,array[i::text,'hand'],h||(d->(-1)));
  return s||jsonb_build_object('stock',d-(-1),'players',ps,'ev',ev,'drew',true,
   'deadline',case when auto then ms+8000 else (s->>'deadline')::bigint end);
 elsif k='pass' and not draw_ok and board<>'[]' and chosen is null then
  passes:=(s->>'passes')::int+1;msg:=msg||' مرّر';
 elsif k='empty' and auto then msg:=msg||' معندوش حجر بداية';
 elsif k in ('play','act') and h ? c then
  h:=h-c;
  if k='play' and c~'^[0-6]{2}$' then
   a:=left(c,1)::int;b:=right(c,1)::int;
   if board='[]' then side:='r';
   elsif side='l' and a=l::int or side='r' and b=r::int then idx:=a;a:=b;b:=idx;
   elsif side='l' and b<>l::int or side='r' and a<>r::int then raise exception 'illegal';end if;
   tile:=jsonb_build_object('c',c,'l',a,'r',b);ev:=ev||jsonb_build_object('c',c,'end',side);
   msg:=msg||' نزّل '||a||'|'||b;
  elsif k='act' and board<>'[]' and c!~'^[0-6]{2}$' then
   variant:=left(c,2);
   if variant in ('p2','p4','sk') then
    step:=2;
    for j in 1..(case variant when 'p2' then 2 when 'p4' then 4 else 0 end) loop
     exit when d='[]';
     ps:=jsonb_set(ps,array[victim::text,'hand'],(ps->victim->'hand')||(d->(-1)));d:=d-(-1);
    end loop;
   elsif variant='rv' then dir:=-dir;if n=2 then step:=0;end if;
   elsif variant='wd' and jsonb_typeof(cmd->'num')='number' and (cmd->>'num')::int between 0 and 6 then
    num:=(cmd->>'num')::int;
    tile:=jsonb_build_object('c','wd','l',case when side='l' then num else r::int end,'r',case when side='r' then num else l::int end,'w',1);
   elsif variant='st' and jsonb_typeof(cmd->'t')='number' and (cmd->>'t')::int between 0 and n-1 and (cmd->>'t')::int<>i then
    victim:=(cmd->>'t')::int;
    if ps->victim->'hand'='[]' then raise exception 'illegal';end if;
    idx:=gold.pick(jsonb_array_length(ps->victim->'hand'));
    h:=h||(ps->victim->'hand'->idx);
    ps:=jsonb_set(ps,array[victim::text,'hand'],(ps->victim->'hand')-idx);
   else raise exception 'illegal';end if;
   ev:=ev||jsonb_build_object('k',variant,'t',victim,'num',num);
   msg:=msg||' استخدم '||case variant when 'wd' then 'جوكر' when 'st' then 'سرقة' when 'rv' then 'عكس الاتجاه' when 'sk' then 'منع' when 'p2' then '+٢' else '+٤' end;
  else raise exception 'illegal';end if;
  if tile is not null then
   if side='l' then board:=tile||board;s:=s||jsonb_build_object('c0',(s->>'c0')::int+1);
   else board:=board||tile;end if;
  end if;
  ps:=jsonb_set(ps,array[i::text,'hand'],h);
 else raise exception 'illegal';end if;
 s:=s||jsonb_build_object('board',board,'players',ps,'stock',d,'passes',passes,'dir',dir,'turn',(i+dir*step+2*n)%n,
  'drew',false,'ev',ev,'deadline',ms+(s#>>'{cfg,turn}')::int*1000,
  'log',(case when jsonb_array_length(s->'log')>=25 then (s->'log')-0 else s->'log' end)||jsonb_build_array(msg));
 if h='[]' and k in ('play','act') then return gold.domino_end(s,i);end if;
 if passes>=n and d='[]' then return gold.domino_end(s,-1);end if;
 return s;
end $$;

-- المؤامرة. Only the current office holder can see policy cards.
create function gold.council_start(ps jsonb,o jsonb,rev bigint) returns jsonb language plpgsql as $$
declare n int:=jsonb_array_length(ps); evil int; roles jsonb; d jsonb; reds int;
begin
 if n not between 5 and 16 or jsonb_array_length(o)<>9 or o->>0 not in ('secret','public')
 or o->>2 not in ('none','auto','both','president','chancellor','two_governments')
 or exists(select from unnest(array[1,3,4,5,6,7]) i where jsonb_typeof(o->i) is distinct from 'boolean')
 or o->>8 is null or o->>0 is null or o->>2 is null then raise exception 'illegal';end if;
 evil:=case when o->>8='auto' then least(6,(n-1)/2) else greatest(1,least(n-1,(o->>8)::int)) end;
 select jsonb_agg(case when i=1 then 'criminal' when i<=evil then 'assistant'
 when i=evil+1 and n-evil>1 and (o->>7)::boolean then 'imposter' else 'citizen' end order by gen_random_uuid())
 into roles from generate_series(1,n)i;
 for i in 0..n-1 loop
  ps:=jsonb_set(ps,array[i::text],(ps->i)||jsonb_build_object('role',roles->i,'green',0,'alive',true));
 end loop;
 reds:=case when n<=8 then 11 when n<=10 then 13 when n<=12 then 15 else 17 end;
 select jsonb_agg(case when i<=reds then 'red' else 'green' end order by gen_random_uuid()) into d
 from generate_series(1,reds+case when n>12 then 7 else 6 end)i;
 return jsonb_build_object('players',ps,'deck',d,'discard','[]'::jsonb,'votes','{}'::jsonb,'opt',o,'phase','roles',
 'rev',rev,'step',rev,'moderator',ps#>>'{0,uid}','log','[]'::jsonb,'pres',-1,'chan',-1,'green',0,'red',0,'round',0,'fail',0,
 'govs','[]'::jsonb,'mvp',-1,'deadline',gold.ms()+60000);
end $$;

create function gold.council_choices(s jsonb,power text default null) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); rule text:=s#>>'{opt,2}'; bad jsonb:='[]'; a jsonb:='[]'; b jsonb:='[]';
begin
 if rule='auto' then rule:=case when n<=8 then 'chancellor' when n<=11 then 'both' else 'two_governments' end;end if;
 if power is null then
  if rule in ('chancellor','both','two_governments') then bad:=bad||jsonb_build_array(s#>'{govs,-1,chan}');end if;
  if rule in ('president','both','two_governments') then bad:=bad||jsonb_build_array(s#>'{govs,-1,pres}');end if;
  if rule='two_governments' then bad:=bad||jsonb_build_array(s#>'{govs,-2,pres}',s#>'{govs,-2,chan}');end if;
 end if;
 for i in 0..n-1 loop
  if ps->i->>'alive'='true' and i<>(s->>'pres')::int and not(coalesce(power,'')='investigate' and ps->i ? 'investigated') then
   a:=a||to_jsonb(i);
   if not bad @> to_jsonb(i) then b:=b||to_jsonb(i); end if;
  end if;
 end loop;
 return case when b='[]' then a else b end;
end $$;

create function gold.council_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; ph text:=s->>'phase'; me int; p jsonb; allies jsonb:='[]'; visible jsonb:='[]'; pres boolean;
begin
 for j in 0..jsonb_array_length(ps)-1 loop
  p:=ps->j;
  if p->>'uid'=who then me:=j;
  elsif p->>'role' in ('criminal','assistant') then allies:=allies||jsonb_build_object('name',p->>'name','boss',p->>'role'='criminal');end if;
  visible:=visible||jsonb_build_object('name',p->>'name','green',p->'green','alive',p->'alive',
   'role',case when ph='over' then p->'role' end,'voted',ph in ('vote','roles') and (s->'votes')?j::text,
   'vote',case when ph='vote' and s#>>'{opt,0}'='public' then s->'votes'->j::text end);
 end loop;
 if me is null then raise exception 'illegal';end if;
 pres:=me=(s->>'pres')::int;
 return jsonb_build_object('me',me,'manager',who=s->>'moderator','phase',ph,'rev',s->'rev','step',s->'step','deadline',s->'deadline',
 'round',s->'round','red',s->'red','green',s->'green','fail',s->'fail','pres',s->'pres','chan',s->'chan','last',s->'last',
 'mode',s#>'{opt,0}','mvp',s->'mvp','players',visible,'log',s->'log','eligible',case when ph='nominate' then gold.council_choices(s) end,
 'info',s->'info','result',case when ph='voteResult' then s->'result' end,'role',ps->me->'role',
 'allies',case when ps->me->>'role' in ('criminal','assistant') then allies else '[]'::jsonb end,
 'myVote',case when ph='vote' then s->'votes'->me::text end,
 'cards',case when (pres and ph='presCards') or (ph='chanCards' and me=(s->>'chan')::int) then s->'cards' end,
 'targets',case when pres and ph='power' then gold.council_choices(s,s#>>'{info,power}') end,
 'invCitizen',case when pres and ph='powerDone' and s#>>'{info,power}'='investigate' then s->'citizen' end,
 'peek',case when pres and ph='peek' then jsonb_build_array(s#>'{deck,0}',s#>'{deck,1}',s#>'{deck,2}') end);
end $$;

create function gold.council_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
declare
 ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); o jsonb:=s->'opt'; ph text:=s->>'phase'; k text:=coalesce(cmd->>'kind','');
 pr int:=(s->>'pres')::int; ch int:=(s->>'chan')::int; i int:=(cmd->>'i')::int; me int;
 boss boolean:=who=s->>'moderator'; expired boolean:=gold.ms()>=(s->>'deadline')::bigint;
 votes jsonb:=s->'votes'; tally jsonb:='[]'; yes int:=0; no int:=0; w int; ok boolean;
 d jsonb:=s->'deck'; pile jsonb:=s->'discard'; cards jsonb:=s->'cards'; c text;
 red int:=(s->>'red')::int; green int:=(s->>'green')::int; fail int:=(s->>'fail')::int;
 power text:=s#>>'{info,power}'; choices jsonb; winner text; msg text; mvp int:=-1; top int:=2; step bigint:=(s->>'step')::bigint;
begin
 for j in 0..n-1 loop if ps->j->>'uid'=who then me:=j;end if;end loop;
 if me is null or ph='over' or expected is distinct from (s->>'rev')::bigint or expired<>(k='expire') then raise exception 'illegal';end if;
 if expired then
  k:=case ph when 'roles' then 'force' when 'vote' then 'force' when 'nominate' then 'nominate'
     when 'power' then 'target' when 'presCards' then 'discard' when 'chanCards' then 'play' else 'next' end;
  if k in ('nominate','target') then
   select x::int into i from jsonb_array_elements_text(gold.council_choices(s,power)) t(x) order by gen_random_uuid() limit 1;
  elsif k in ('discard','play') then i:=0;end if;
 end if;
 if k='cancel' and boss and ph in ('nominate','vote','presCards','chanCards','power') then
  pile:=pile||coalesce(nullif(cards,'null'::jsonb),'[]');cards:=null;ph:='advance';s:=s||'{"unranked":true}'::jsonb;msg:='تم تخطي الحكومة، القعدة خارج الترتيب';
 elsif ph='roles' and (k='seen' or (k='force' and (boss or expired))) then
  if k='seen' and votes?me::text then raise exception 'illegal';end if;
  votes:=votes||jsonb_build_object(me,true);
  if k='force' or (select count(*) from jsonb_object_keys(votes))=n then ph:='advance'; end if;
 elsif ph='nominate' and k='nominate' and (me=pr or expired) and gold.council_choices(s) @> to_jsonb(i) then
  ch:=i;ph:='vote';votes:='{}';msg:='ترشيح '||(ps->ch->>'name')||' لمنصب المستشار';
 elsif ph='vote' and ((k='vote' and ps->me->>'alive'='true' and jsonb_typeof(cmd->'v')='boolean' and (not votes?me::text or o->>0='public')) or (k='force' and (boss or expired))) then
  if k='vote' then votes:=votes||jsonb_build_object(me,cmd->'v');
  elsif not expired then s:=s||'{"unranked":true}'::jsonb; end if;
  ok:=true;
  for j in 0..n-1 loop
   if ps->j->>'alive'='false' then continue;end if;
   if not votes?j::text then ok:=false;continue;end if;
   w:=case when j=(s->>'mvp')::int then 2 else 1 end;
   if (votes->>j::text)::boolean then yes:=yes+w;else no:=no+w;end if;
   tally:=tally||jsonb_build_object('i',j,'v',votes->j::text,'x2',w=2);
  end loop;
  if k='force' or ok then
   if tally='[]' and not expired then raise exception 'illegal';end if;
   ok:=yes>no or (yes=no and yes>0 and left(gen_random_uuid()::text,1)<'8');
   s:=s||jsonb_build_object('result',jsonb_build_object('yes',yes,'no',no,'list',tally,'ok',ok,'tie',yes=no));
   ph:='voteResult';msg:='موافق '||yes||' / رافض '||no;
  end if;
 elsif ph='presCards' and k='discard' and (me=pr or expired) and i between 0 and 2 then
  pile:=pile||(cards->i);cards:=cards-i;ph:='chanCards';
 elsif ph='chanCards' and k='play' and (me=ch or expired) and i between 0 and 1 then
  c:=cards->>i;pile:=pile||(cards-i);cards:=null;ph:='played';
  if c='green' then green:=green+1;ps:=jsonb_set(ps,array[ch::text,'green'],to_jsonb((ps->ch->>'green')::int+1));msg:='بطاقة خضراء';
  else red:=red+1;msg:='بطاقة حمراء';end if;
  s:=s||jsonb_build_object('last',c);
 elsif ph='power' and k='target' and (me=pr or expired) and gold.council_choices(s,power) @> to_jsonb(i) then
  ph:='powerDone';s:=jsonb_set(s,'{info,i}',to_jsonb(i));
  if power='investigate' then
   ps:=jsonb_set(ps,array[i::text,'investigated'],'true');s:=s||jsonb_build_object('citizen',ps->i->>'role' in ('citizen','imposter'));
  elsif power='execute' then
   ps:=jsonb_set(ps,array[i::text,'alive'],'false');
   if ps->i->>'role'='criminal' then winner:='citizens';msg:='تم إقصاء المجرم الأساسي';end if;
  end if;
 elsif k='next' and (boss or me=pr or expired) and ph in ('voteResult','chaos','played','peek','powerDone') then
  if ph='voteResult' and s#>>'{result,ok}'='true' then
   fail:=0;s:=s||jsonb_build_object('govs',(s->'govs')||jsonb_build_object('pres',pr,'chan',ch));
   if o->>6='true' and red>=3 and ps->ch->>'role'='criminal' then winner:='criminals';msg:='انتخاب المجرم الأساسي مستشارًا';
   else ph:='presCards';end if;
  elsif ph='voteResult' then
   fail:=fail+1;ph:='advance';
   if fail=2 then fail:=0;red:=red+1;ph:='chaos';s:=s||'{"last":"chaos"}';msg:='فشل التصويت مرتين';end if;
  elsif green>=5 or red>=6 then
   winner:=case when green>=5 then 'citizens' else 'criminals' end;msg:=case when green>=5 then 'خمس بطاقات خضراء' else 'ست بطاقات حمراء' end;
  elsif ph='played' and o->>3='true' and green=3 and not s?'peeked' then ph:='peek';s:=s||'{"peeked":true}';
  elsif ph='played' and s->>'last'='red' and red between 2 and 5 then
   power:=case red when 2 then 'investigate' when 3 then 'pick_president' else 'execute' end;
   ph:=case when gold.council_choices(s,power)='[]' then 'advance' else 'power' end;
   s:=s||jsonb_build_object('info',jsonb_build_object('power',power));
  else ph:='advance';end if;
  if ph in ('presCards','peek') then
   if jsonb_array_length(d)<3 then
    select jsonb_agg(x order by gen_random_uuid()) into d from jsonb_array_elements(d||pile)t(x);pile:='[]';
   end if;
   if ph='presCards' then cards:=jsonb_build_array(d->0,d->1,d->2);d:=d-0-0-0;end if;
  end if;
 else raise exception 'illegal';end if;
 if winner is not null then
  ph:='over';s:=s||jsonb_build_object('info',jsonb_build_object('winner',winner,'reason',msg));
 elsif ph='advance' then
  if s->>'phase'='powerDone' and power='pick_president' then pr:=(s#>>'{info,i}')::int;
  elsif o->>5='true' then
   select j into pr from generate_series(0,n-1) j where j<>pr and ps->j->>'alive'='true' order by gen_random_uuid() limit 1;
  else loop pr:=(pr+1)%n; exit when ps->pr->>'alive'='true';end loop;end if;
  ch:=-1;ph:='nominate';votes:='{}';
  s:=(s-'info'-'citizen')||jsonb_build_object('round',(s->>'round')::int+1,'pres',pr);
  if o->>4='true' then
   select x::int into ch from jsonb_array_elements_text(gold.council_choices(s)) t(x) order by gen_random_uuid() limit 1;ph:='vote';
  end if;
  msg:=coalesce(msg||' · ','')||'الرئيس '||(ps->pr->>'name');
 end if;
 if o->>1='true' then
  for j in 0..n-1 loop
   if ps->j->>'alive'='true' and (ps->j->>'green')::int>top then top:=(ps->j->>'green')::int;mvp:=j;end if;
  end loop;
 end if;
 if msg is not null then s:=jsonb_set(s,'{log}',(s->'log')||jsonb_build_object('t',msg,'type','gold'));end if;
 if ph<>s->>'phase' or k='cancel' then step:=expected+1;s:=s||jsonb_build_object('deadline',case when ph='over' then 0 else gold.ms()+60000 end);end if;
 return s||jsonb_build_object('phase',ph,'players',ps,'cards',cards,'deck',d,'discard',pile,'votes',votes,'rev',expected+1,
 'step',step,'pres',pr,'chan',ch,'green',green,'red',red,'fail',fail,'mvp',mvp);
end $$;

-- اقلب ٧. Only face-up cards and legal choices leave this schema.
create function gold.flip_score(p jsonb,o jsonb) returns int language sql immutable as $$
 with stats as (
  select sum((x->>'v')::int) filter(where x->>'t'='n') base,
    count(distinct x->'v') filter(where x->>'t'='n') nums,
    count(*) filter(where x->>'v'='x2') mult,
    count(*) filter(where x->>'v'='steal') kept,
    sum((x->>'v')::int) filter(where x->>'t'='m' and x->>'v'<>'x2') extra
  from jsonb_array_elements(p->'line') f(x))
 select case when p->>'status' in ('bust','out') then 0 else (
  coalesce(base,0)*case o->>'multMode' when 'additive' then 1+mult when 'cap2' then least(2,1+mult) else 2^mult end
  +coalesce(extra,0)+kept*(o->>'stealBonus')::int
  +case when nums>=(o->>'flipCount')::int then (o->>'flipBonus')::int else 0 end)::int end from stats
$$;

create function gold.flip_event(s jsonb,msg text,kind text,i int default null,c jsonb default null) returns jsonb language sql immutable as $$
 select s||jsonb_build_object('ev',jsonb_build_object('n',coalesce((s#>>'{ev,n}')::int,0)+1,'text',msg,'type',kind,'p',i,'card',c),
 'log',(case when jsonb_array_length(s->'log')>=12 then (s->'log')-0 else s->'log' end)||to_jsonb(msg))
$$;

create function gold.flip_drop(s jsonb,cards jsonb) returns jsonb language sql immutable as $$
 select jsonb_set(s,'{discard}',(s->'discard')||coalesce(jsonb_agg(x),'[]'))
 from jsonb_array_elements(cards) f(x)
 where s#>>'{cfg,rareLifecycle}'='alwaysInDeck' or x->>'v' not in ('steal','swap')
$$;

create function gold.flip_round(s jsonb) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); o jsonb:=s->'cfg'; p jsonb;
 dealer int:=((s->>'dealer')::int+1)%n; r int:=(s->>'round')::int+1; q jsonb:='[]'; d jsonb:=s->'deck';
 copies int:=case when o->>'doubleRare'='true' then (s->>'copies')::int else 1 end;
 entered boolean:=(s->>'rareInjected')::boolean; inject boolean; v text; best int:=0;
begin
 while ps->dealer?'removed' loop dealer:=(dealer+1)%n;end loop;
 for i in 0..n-1 loop
  p:=ps->i; best:=greatest(best,(p->>'total')::int);
  s:=gold.flip_drop(s,p->'line');
  for j in 1..(p->>'sc')::int loop s:=gold.flip_drop(s,'[{"t":"a","v":"sc"}]');end loop;
  ps:=jsonb_set(ps,array[i::text],p||jsonb_build_object('status',case when p?'removed' then 'out' else 'active' end,
   'line','[]'::jsonb,'flip7',false,'got',0,'sc',0));
  if not ps->((dealer+i+1)%n)?'removed' then
   q:=q||jsonb_build_object('k','deal','p',(dealer+i+1)%n);
  end if;
 end loop;
 inject:=((o->>'stealCount')::int+(o->>'swapCount')::int>0) and
  (not entered or o->>'rareLifecycle'='oncePerRound') and
  case when o->>'rareStartRound'='halfTarget' then entered or best*2>=(o->>'target')::int else r>=(o->>'rareStartRound')::int end;
 if inject then
  select coalesce(jsonb_agg(x),'[]') into d from jsonb_array_elements(d) f(x) where x->>'v' not in ('steal','swap');
  foreach v in array array['steal','swap'] loop
   for j in 1..copies*(o->>(v||'Count'))::int loop d:=d||jsonb_build_object('t','a','v',v);end loop;
  end loop;
 end if;
 if inject or r=1 then select jsonb_agg(x order by gen_random_uuid()) into d from jsonb_array_elements(d) f(x);end if;
 s:=s||jsonb_build_object('players',ps,'deck',d,'dealer',dealer,'round',r,'turn',dealer,'q',q,'phase','play',
  'wait',null,'deadline',gold.ms()+1000,'rareInjected',entered or inject);
 s:=gold.flip_event(s,'الجولة '||r||' · الموزّع '||(ps->dealer->>'name'),'turn');
 return case when inject then gold.flip_event(s,'دخلت الكروت النادرة للرزمة!','rare') else s end;
end $$;

create function gold.flip_start(ps jsonb,o jsonb,rev bigint) returns jsonb language plpgsql as $$
declare n int:=jsonb_array_length(ps); copies int; d jsonb:='[]'; v text; field text; vals jsonb;
 allowed constant jsonb:='{
  "flipCount":[5,6,7,8],"flipBonus":[0,10,15,20,25,30],"bustPenalty":[0,-10,-15],
  "tieBreak":["extraRound","sharedWin"],"turnSec":[0,15,20,30,45,60],"timeoutAction":["stay","hit"],
  "deckCopies":["auto",1,2],"includeZero":[true,false],"maxNum":[10,11,12],
  "stealCount":[0,1,2,3,4],"swapCount":[0,1,2,3,4],"doubleRare":[true,false],
  "rareStartRound":[1,2,3,4,5,"halfTarget"],"rareLifecycle":["oncePerMatch","oncePerRound","alwaysInDeck"],
  "stealBonus":[0,5,10,15],"modifiersEnabled":[true,false],"mod2":[0,1,2,3],"mod4":[0,1,2,3],
  "mod6":[0,1,2,3],"mod8":[0,1,2,3],"mod10":[0,1,2,3],"mult2Count":[0,1,2,3],
  "multMode":["exponential","additive","cap2"],"actionsEnabled":[true,false],
  "freezeCount":[0,1,2,3,4,5,6],"flip3Count":[0,1,2,3,4,5,6],"scCount":[0,1,2,3,4,5,6],
  "scStacking":["passExtra","allowStack"],"preset":["classic","turbo","chaos","pure","custom"]
 }';
begin
 if n not between 2 and 18 or jsonb_typeof(o) is distinct from 'object' or jsonb_typeof(o->'target') is distinct from 'number'
 or (o->>'target')::int not between 50 and 1000 or (o->>'target')::int%25<>0
 or exists(select from jsonb_object_keys(o) k where not allowed?k and k<>'target') then raise exception 'illegal';end if;
 for field,vals in select * from jsonb_each(allowed) loop
  if not exists(select from jsonb_array_elements(vals) x where x=o->field) then raise exception 'illegal';end if;
 end loop;
 copies:=case when o->>'deckCopies'='auto' then case when n>=7 then 2 else 1 end else (o->>'deckCopies')::int end;
 for k in 1..copies loop
  if o->>'includeZero'='true' then d:=d||'{"t":"n","v":0}'::jsonb;end if;
  for i in 1..(o->>'maxNum')::int loop
   for j in 1..i loop d:=d||jsonb_build_object('t','n','v',i);end loop;
  end loop;
  if o->>'modifiersEnabled'='true' then
   foreach v in array array['2','4','6','8','10','x2'] loop
    field:=case when v='x2' then 'mult2Count' else 'mod'||v end;
    for j in 1..(o->>field)::int loop
     d:=d||jsonb_build_object('t','m','v',case when v='x2' then to_jsonb(v) else to_jsonb(v::int) end);
    end loop;
   end loop;
  end if;
  if o->>'actionsEnabled'='true' then
   foreach v in array array['freeze','flip3','sc'] loop
    for j in 1..(o->>(v||'Count'))::int loop d:=d||jsonb_build_object('t','a','v',v);end loop;
   end loop;
  end if;
 end loop;
 if jsonb_array_length(d)<2*n then raise exception 'illegal';end if;
 select jsonb_agg((x-'hand'-'sets')||'{"total":0,"line":[],"sc":0}'::jsonb order by j) into ps
 from jsonb_array_elements(ps) with ordinality f(x,j);
 return gold.flip_round(jsonb_build_object('players',ps,'cfg',o,'moderator',ps#>>'{0,uid}','rev',rev,'round',0,
  'dealer',-1,'copies',copies,'deck',d,'rareInjected',false,'shuffles',0,'discard','[]'::jsonb,'log','[]'::jsonb));
end $$;

create function gold.flip_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; a jsonb:='[]'; me int; p jsonb;
begin
 for i in 0..jsonb_array_length(ps)-1 loop
  p:=ps->i;
  if p->>'uid'=who then me:=i;end if;
  a:=a||((p-'uid'-'bot')||jsonb_build_object('score',gold.flip_score(p,s->'cfg')));
 end loop;
 if me is null then raise exception 'illegal';end if;
 return jsonb_build_object('rev',s->'rev','step',s->'rev','me',me,'manager',s->>'moderator'=who,'phase',s->'phase',
 'players',a,'round',s->'round','dealer',s->'dealer','target',s#>'{cfg,target}','set',s->'cfg','wait',s->'wait',
 'copies',s->'copies','shuffles',s->'shuffles','deck',jsonb_array_length(s->'deck'),'deadline',s->'deadline',
 'winner',s->'winner','aborted',s->'aborted','unranked',s->'unranked','ev',s->'ev','log',s->'log');
end $$;

create function gold.flip_end(s jsonb) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; o jsonb:=s->'cfg'; p jsonb; task jsonb; got int; total int; top int:=-1; names text; ties int; won boolean;
begin
 for task in select value from jsonb_array_elements(s->'q') loop
  if task?'card' then s:=gold.flip_drop(s,jsonb_build_array(task->'card'));end if;
  if task?'held' then s:=gold.flip_drop(s,task->'held');end if;
 end loop;
 for i in 0..jsonb_array_length(ps)-1 loop
  p:=ps->i;total:=(p->>'total')::int;
  if p?'removed' then ps:=jsonb_set(ps,array[i::text,'got'],'0');continue;end if;
  got:=case when p->>'status'='bust' then greatest(-total,(o->>'bustPenalty')::int) else gold.flip_score(p,o) end;
  total:=total+got;
  ps:=jsonb_set(ps,array[i::text],p||jsonb_build_object('total',total,'got',got));
  if total>top then top:=total;names:=p->>'name';ties:=1;
  elsif total=top then names:=names||' و '||(p->>'name');ties:=ties+1;end if;
 end loop;
 won:=top>=(o->>'target')::int and (ties=1 or o->>'tieBreak'='sharedWin');
 return s||jsonb_build_object('players',ps,'q','[]'::jsonb,'wait',null,'deadline',0,'top',top,
 'phase',case when won then 'over' else 'roundEnd' end,'winner',case when won then names end);
end $$;

-- Resolves a number both on draw and on either side of an atomic swap.
create function gold.flip_number(s jsonb,i int,c jsonb) returns jsonb language plpgsql as $$
declare p jsonb:=s->'players'->i; dup boolean:=p->'line' @> jsonb_build_array(c); sc int:=(p->>'sc')::int;
 cnt int; result text:='card'; msg text:=(p->>'name')||' سحب '||(c->>'v');
begin
 if dup and sc>0 then
  p:=p||jsonb_build_object('sc',sc-1);
  s:=gold.flip_drop(s,jsonb_build_array(c,'{"t":"a","v":"sc"}'::jsonb));result:='save';msg:=msg||' · 💚 فرصة تانية أنقذته';
 else
  p:=jsonb_set(p,'{line}',(p->'line')||c);
  select count(distinct x->'v') into cnt from jsonb_array_elements(p->'line') f(x) where x->>'t'='n';
  if dup then p:=p||'{"status":"bust"}';result:='bust';msg:=msg||' مكرر واتحرق!';
  elsif cnt>=(s#>>'{cfg,flipCount}')::int then
   p:=p||'{"flip7":true}';result:='flip7';msg:='🎉 '||(p->>'name')||' قلب '||cnt||'! بونص '||(s#>>'{cfg,flipBonus}');
  end if;
 end if;
 return gold.flip_event(jsonb_set(s,array['players',i::text],p),msg,result,i,c);
end $$;

create function gold.flip_refill(s jsonb) returns jsonb language plpgsql as $$
declare d jsonb;
begin
 if s->'deck'='[]' and s->'discard'<>'[]' then
  select jsonb_agg(x order by gen_random_uuid()) into d from jsonb_array_elements(s->'discard') f(x);
  s:=s||jsonb_build_object('deck',d,'discard','[]'::jsonb,'shuffles',(s->>'shuffles')::int+1);
 end if;
 return s;
end $$;

create function gold.flip_target(s jsonb,actor int,t int,c jsonb) returns jsonb language plpgsql as $$
declare names text:=(s->'players'->actor->>'name')||' ← '||(s->'players'->t->>'name');msg text;
begin
 if c->>'v'='sc' then
  s:=jsonb_set(s,array['players',t::text,'sc'],'1');
  return gold.flip_event(s,'💚 فرصة تانية · '||names,'save',t,c);
 end if;
 s:=gold.flip_drop(s,jsonb_build_array(c));
 if c->>'v'='freeze' then
  s:=jsonb_set(s,array['players',t::text,'status'],'"froze"');msg:='❄️ تجميد';
 else
  s:=jsonb_set(s,'{q}',jsonb_build_array(jsonb_build_object('k','flip','p',t,'left',3,'held','[]'::jsonb))||(s->'q'));
  msg:='3️⃣ اسحب تلاتة';
 end if;
 return gold.flip_event(s,msg||' · '||names,'act',t,c);
end $$;

create function gold.flip_advance(s jsonb) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); task jsonb:=s#>'{q,0}'; k text:=task->>'k';
 i int:=(task->>'p')::int; p jsonb:=ps->i; b jsonb; c jsonb; v text; targets jsonb:='[]'; h jsonb:=coalesce(task->'held','[]');
 rest jsonb:='[]'; urgent jsonb:='[]'; sc int; msg text; left_n int;
begin
 if task is null then
  for j in 1..n loop
   i:=((s->>'turn')::int+j)%n;
   if ps->i->>'status'='active' then
    return s||jsonb_build_object('turn',i,'wait',jsonb_build_object('k','turn','p',i));
   end if;
  end loop;
  return gold.flip_end(s);
 end if;
 s:=s #- '{q,0}';
 if p->>'status'<>'active' then
  if k='act' then return gold.flip_drop(s,jsonb_build_array(task->'card'));end if;
  return gold.flip_drop(s,h);
 end if;
 if k='act' then
  c:=task->'card';v:=c->>'v';
  for j in 0..n-1 loop
   b:=ps->j;
   if b->>'status'<>'active' then continue;end if;
   if v='sc' and (b->>'sc')::int>0 then continue;end if;
   if v in ('steal','swap') then
    if i=j then continue;end if;
    if v='swap' and not (b->'line' @> '[{"t":"n"}]') then continue;end if;
    if v='steal' and (b->>'sc')::int=0 and not exists(select from jsonb_array_elements(b->'line') x where x->>'t'<>'n') then continue;end if;
   end if;
   targets:=targets||to_jsonb(j);
  end loop;
  if v='steal' and targets='[]' then
   return gold.flip_event(jsonb_set(s,array['players',i::text,'line'],(p->'line')||c),
    '🥷 '||(p->>'name')||' احتفظ بالسرقة · +'||(s#>>'{cfg,stealBonus}'),'special',i);
  elsif v='swap' and (targets='[]' or not (p->'line' @> '[{"t":"n"}]')) then
   return gold.flip_event(gold.flip_drop(s,jsonb_build_array(c)),'⇄ مفيش أرقام تتبدّل، الكارت اترمى','special');
  elsif targets='[]' then return gold.flip_drop(s,jsonb_build_array(c));
  elsif v not in ('steal','swap') and jsonb_array_length(targets)=1 then return gold.flip_target(s,i,(targets->>0)::int,c);
  end if;
  return jsonb_set(s,'{wait}',jsonb_build_object('p',i,'k',case when v in ('steal','swap') then v else 'target' end,'card',c,'targets',targets));
 end if;
 s:=gold.flip_refill(s);c:=s#>'{deck,-1}';
 if c is null then return gold.flip_end(gold.flip_event(gold.flip_drop(s,h),'كل الكروت على الترابيزة، الجولة خلصت','stay'));end if;
 s:=gold.flip_refill(s #- '{deck,-1}');v:=c->>'v';
 if c->>'t'='n' then
  s:=gold.flip_number(s,i,c);
  if s->'players'->i->>'flip7'='true' then return gold.flip_end(gold.flip_drop(s,h));end if;
  if s->'players'->i->>'status'='bust' then return gold.flip_drop(s,h);end if;
 elsif c->>'t'='m' then
  s:=jsonb_set(s,array['players',i::text,'line'],(p->'line')||c);
  s:=gold.flip_event(s,(p->>'name')||' خد '||case when v='x2' then '×2' else '+'||v end,'card',i,c);
 else
  msg:=case v when 'steal' then 'سرقة' when 'swap' then 'تبديل' when 'freeze' then 'تجميد' when 'sc' then 'فرصة تانية' else 'اسحب تلاتة' end;
  s:=gold.flip_event(s,(p->>'name')||' سحب «'||msg||'»','act',i,c);
  sc:=(p->>'sc')::int;
  if v='sc' and (sc=0 or s#>>'{cfg,scStacking}'='allowStack') then
   s:=jsonb_set(s,array['players',i::text,'sc'],to_jsonb(sc+1));
  elsif k='flip' and v in ('flip3','freeze') then h:=h||c;
  else urgent:=jsonb_build_array(jsonb_build_object('k','act','p',i,'card',c));end if;
 end if;
 if k='flip' then
  left_n:=(task->>'left')::int-1;
  if left_n>0 then rest:=jsonb_build_array(task||jsonb_build_object('left',left_n,'held',h));
  else
   for c in select value from jsonb_array_elements(h) loop
    rest:=rest||jsonb_build_object('k','act','p',i,'card',c);
   end loop;
  end if;
 end if;
 return jsonb_set(s,'{q}',urgent||rest||(s->'q'));
end $$;

-- Choose from face-up cards only, using the same risk and bonus weights as the table.
create function gold.flip_pick(s jsonb) returns jsonb language plpgsql as $$
declare w jsonb:=s->'wait'; k text:=w->>'k'; a jsonb:=s->'players'->((w->>'p')::int); b jsonb;
 t int; c jsonb; outgoing jsonb; val int; best int:=-10000; pick jsonb:='{"kind":"keep"}'; bonus int:=(s#>>'{cfg,stealBonus}')::int;
begin
 if k='target' then return jsonb_build_object('kind',k,'i',(w->'targets')->gold.pick(jsonb_array_length(w->'targets')));end if;
 if k='steal' then best:=bonus;end if;
 for t in select value::int from jsonb_array_elements_text(w->'targets') loop
  b:=s->'players'->t;
  for j in -1..jsonb_array_length(b->'line')-1 loop
   if j=-1 and (k='swap' or (b->>'sc')::int=0) then continue;end if;
   c:=case when j=-1 then '{"t":"a","v":"sc"}'::jsonb else b->'line'->j end;
   if k='steal' and c->>'t'<>'n' then
    val:=case c->>'v'
     when 'x2' then case when s#>>'{cfg,multMode}'='cap2' and a->'line' @> '[{"v":"x2"}]' then 0 else 14 end
     when 'sc' then case when (a->>'sc')::int>0 and s#>>'{cfg,scStacking}'<>'allowStack' then 0 else 11 end
     when 'steal' then bonus else (c->>'v')::int end;
    if val>best then best:=val;pick:=jsonb_build_object('kind',k,'i',t,'slot',j);end if;
   elsif k='swap' and c->>'t'='n' then
    for m in 0..jsonb_array_length(a->'line')-1 loop
     outgoing:=a->'line'->m;
     if outgoing->>'t'<>'n' then continue;end if;
     val:=(c->>'v')::int-(outgoing->>'v')::int;
     if ((a->'line')-m) @> jsonb_build_array(c) then val:=val-case when (a->>'sc')::int>0 then 30 else 200 end;end if;
     if ((b->'line')-j) @> jsonb_build_array(outgoing) then val:=val+case when (b->>'sc')::int>0 then 8 else 50 end;end if;
     if val>best then best:=val;pick:=jsonb_build_object('kind',k,'i',t,'slot',j,'own',m);end if;
    end loop;
   end if;
  end loop;
 end loop;
 return pick;
end $$;

create function gold.flip_choose(s jsonb,cmd jsonb) returns jsonb language plpgsql as $$
declare w jsonb:=s->'wait'; k text:=w->>'k'; i int:=(w->>'p')::int; t int; j int; m int;
 a jsonb:=s->'players'->i; b jsonb; incoming jsonb; outgoing jsonb; msg text; sc int;
begin
 s:=s||'{"wait":null}'::jsonb;
 if k='turn' then
  if cmd->>'kind'='hit' then return jsonb_set(s,'{q}',jsonb_build_array(jsonb_build_object('k','deal','p',i)));end if;
  if cmd->>'kind'='stay' then
   s:=jsonb_set(s,array['players',i::text,'status'],'"stay"');
   return gold.flip_event(s,'✋ '||(a->>'name')||' وقف ومعاه '||gold.flip_score(a,s->'cfg'),'stay',i);
  end if;
  raise exception 'illegal';
 end if;
 if k='steal' and cmd->>'kind'='keep' then
  return gold.flip_event(jsonb_set(s,array['players',i::text,'line'],(a->'line')||(w->'card')),
   '🥷 '||(a->>'name')||' احتفظ بالسرقة · +'||(s#>>'{cfg,stealBonus}'),'special',i);
 end if;
 if cmd->>'kind' is distinct from k or jsonb_typeof(cmd->'i') is distinct from 'number' or not (w->'targets' @> (cmd->'i')) then raise exception 'illegal';end if;
 t:=(cmd->>'i')::int;b:=s->'players'->t;
 if k='target' then return gold.flip_target(s,i,t,w->'card');end if;
 if jsonb_typeof(cmd->'slot') is distinct from 'number' then raise exception 'illegal';end if;
 j:=(cmd->>'slot')::int;
 if j<0 and not (j=-1 and k='steal' and (b->>'sc')::int>0) or j>=jsonb_array_length(b->'line') then raise exception 'illegal';end if;
 incoming:=case when j=-1 then '{"t":"a","v":"sc"}'::jsonb else b->'line'->j end;
 s:=gold.flip_drop(s,jsonb_build_array(w->'card'));
 if k='steal' and incoming->>'t'<>'n' then
  if j=-1 then
   s:=jsonb_set(s,array['players',t::text,'sc'],to_jsonb((b->>'sc')::int-1));
   sc:=(a->>'sc')::int;
   if sc>0 and s#>>'{cfg,scStacking}'='passExtra' then
    s:=jsonb_set(s,'{q}',jsonb_build_array(jsonb_build_object('k','act','p',i,'card',incoming))||(s->'q'));
   else s:=jsonb_set(s,array['players',i::text,'sc'],to_jsonb(sc+1));end if;
  else
   s:=jsonb_set(s,array['players',t::text,'line'],(b->'line')-j);
   s:=jsonb_set(s,array['players',i::text,'line'],(a->'line')||incoming);
  end if;
  msg:='🥷 '||(a->>'name')||' سرق '||case incoming->>'v' when 'sc' then 'فرصة تانية' when 'steal' then 'سرقة' when 'x2' then '×2' else '+'||(incoming->>'v') end||' من '||(b->>'name');
 elsif k='swap' and incoming->>'t'='n' and jsonb_typeof(cmd->'own')='number' then
  m:=(cmd->>'own')::int;outgoing:=a->'line'->m;
  if m<0 or outgoing->>'t' is distinct from 'n' then raise exception 'illegal';end if;
  s:=jsonb_set(s,array['players',t::text,'line'],(b->'line')-j);
  s:=jsonb_set(s,array['players',i::text,'line'],(a->'line')-m);
  msg:='⇄ '||(a->>'name')||' بدّل '||(outgoing->>'v')||' مع '||(incoming->>'v')||' بتاع '||(b->>'name');
  s:=gold.flip_number(s,i,incoming);
  if s#>>'{ev,type}'<>'card' then msg:=msg||' · '||(s#>>'{ev,text}');end if;
  s:=gold.flip_number(s,t,outgoing);
  if s#>>'{ev,type}'<>'card' then msg:=msg||' · '||(s#>>'{ev,text}');end if;
  if s->'players' @> '[{"flip7":true}]' or not (s->'players' @> '[{"status":"active"}]') then s:=gold.flip_end(s);end if;
 else raise exception 'illegal';end if;
 return gold.flip_event(s,msg,'special',i);
end $$;

create function gold.flip_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
declare w jsonb:=s->'wait'; k text:=cmd->>'kind'; boss boolean:=s->>'moderator'=who;
 due bigint:=(s->>'deadline')::bigint; expired boolean:=due>0 and gold.ms()>=due; timer int:=(s#>>'{cfg,turnSec}')::int;
begin
 if s->>'phase' not in ('play','roundEnd') or expected is distinct from (s->>'rev')::bigint or k is null
 or not (s->'players' @> jsonb_build_array(jsonb_build_object('uid',who))) then raise exception 'illegal';end if;
 s:=s||jsonb_build_object('rev',expected+1);
 if boss and k='abort' then
  return s||'{"phase":"over","unranked":true,"aborted":true,"wait":null,"deadline":0,"winner":"انتهت القعدة بدون نتيجة"}';
 end if;
 if s->>'phase'='roundEnd' then
  if k<>'next' or not (boss or who=s->'players'->((s->>'dealer')::int)->>'uid') then raise exception 'illegal';end if;
  return gold.flip_round(s);
 end if;
 if expired<>(k='expire') then raise exception 'illegal';end if;
 if w='null' then
  if not expired then raise exception 'illegal';end if;
  s:=gold.flip_advance(s);
 else
  if k='force' and boss and who<>s->'players'->((w->>'p')::int)->>'uid' then
   s:=s||'{"unranked":true}';
  elsif not expired and (k='force' or who<>s->'players'->((w->>'p')::int)->>'uid') then raise exception 'illegal';end if;
  if k in ('expire','force') then
   cmd:=case when w->>'k'<>'turn' then gold.flip_pick(s)
    when k='force' then '{"kind":"stay"}'::jsonb else jsonb_build_object('kind',s#>>'{cfg,timeoutAction}') end;
  end if;
  s:=gold.flip_choose(s,cmd);
 end if;
 if s->>'phase'='play' then
  if s->'wait'='null' then due:=gold.ms()+1000;
  elsif timer=0 then due:=0;
  else due:=gold.ms()+timer*1000;s:=jsonb_set(s,'{wait,endsAt}',to_jsonb(due));end if;
  s:=jsonb_set(s,'{deadline}',to_jsonb(due));
 end if;
 return s;
end $$;

-- المراحل العشرين. All card identifiers are generated by the server.
create function gold.p20_spec(i int) returns jsonb language sql immutable as $$
 select '[null,
 [["set",3],["set",3]],[["set",3],["run",4]],[["set",4],["run",4]],
 [["run",7]],[["run",8]],[["run",9]],[["set",4],["set",4]],[["color",7]],
 [["set",5],["set",2]],[["set",5],["set",3]],[["set",2],["set",2],["set",2]],
 [["set",3],["color",4]],[["evenColor",4],["set",3]],[["run",4],["run",4]],
 [["colorRun",4],["set",3]],[["color",4],["color",4]],[["colorRun",5]],
 [["rainbowSet",4],["run",4]],[["hi",6],["set",3]],[["colorRun",5],["set",4]]]'::jsonb->i
$$;
create function gold.p20_num(c text) returns int language sql immutable as $$
 select coalesce(substring(c from '^[rbgy]([1-9]|1[0-2])[ab](#2)?$')::int,0)
$$;
create function gold.p20_wild(c text) returns boolean language sql immutable as $$
 select c='X:goldWild:1' or c~'^W[1-8](#2)?$'
$$;
create function gold.p20_rare(c text) returns boolean language sql immutable as $$
 select c~'^X:(goldWild|chaos|recycle|genie|disguise|unlock):1$'
$$;
create function gold.p20_rank(t text,v int) returns boolean language sql immutable as $$
 select v between 1 and 12 and case t when 'hi' then v>=7 when 'lo' then v<=6
 when 'evenColor' then v%2=0 when 'oddColor' then v%2=1 else true end
$$;
create function gold.p20_pts(c text) returns int language sql immutable as $$
 select case when gold.p20_wild(c) or gold.p20_rare(c) then 25 when left(c,1) in ('X','S') then 15
 when gold.p20_num(c)>=10 then 10 else 5 end
$$;
create function gold.p20_owned(h jsonb,cs jsonb) returns boolean language sql immutable as $$
 select count(*)>0 and count(*)=count(distinct x) and bool_and(jsonb_typeof(x)='string' and h @> x)
 from jsonb_array_elements(cs) f(x)
$$;
create function gold.p20_group(spec jsonb,cs jsonb,st int,mask jsonb,seat int) returns jsonb language plpgsql as $$
declare t text:=spec->>0; n int:=(spec->>1)::int; run boolean:=t in ('run','colorRun'); same boolean:=t in ('set','rainbowSet');
 suit boolean:=t in ('color','evenColor','oddColor','colorRun'); c text; clr text; first_col text; rank int; v int;
 free text:='rbgy'; naturals jsonb:='{}'; wilds jsonb:='[]'; low int:=13; high int:=0; start_at int; item jsonb; result jsonb:='[]';
begin
 if n is null or jsonb_array_length(cs) is distinct from n or not gold.p20_owned(cs,cs) then raise exception 'illegal';end if;
 for c in select value from jsonb_array_elements_text(cs) loop
  if gold.p20_wild(c) then wilds:=wilds||to_jsonb(c);continue;end if;
  clr:=case when mask->>'card'=c then mask->>'color' else left(c,1) end;
  v:=gold.p20_num(c);
  if not gold.p20_rank(t,v) or (suit and clr<>first_col) or (same and v<>rank)
   or (t='rainbowSet' and position(clr in free)=0) or (run and naturals?v::text) then raise exception 'illegal';end if;
  first_col:=coalesce(first_col,clr);rank:=coalesce(rank,v);free:=replace(free,clr,'');
  naturals:=naturals||jsonb_build_object(v,c);low:=least(low,v);high:=greatest(high,v);
 end loop;
 if rank is null then raise exception 'illegal';end if;
 if run then
  start_at:=least(low,13-n);
  if high>=start_at+n then raise exception 'illegal';end if;
  if st between greatest(1,high-n+1) and start_at then start_at:=st;end if;
 end if;
 for j in 0..n-1 loop
  if run then
   v:=start_at+j;c:=naturals->>v::text;
   if c is null then c:=wilds->>0;wilds:=wilds-0;end if;
  else c:=cs->>j;v:=case when same then rank else gold.p20_num(c) end;end if;
  item:=jsonb_build_object('c',c,'v',v);
  if mask->>'card'=c then item:=item||jsonb_build_object('color',mask->>'color','masked',true);end if;
  if t='rainbowSet' and gold.p20_wild(c) then
   item:=item||jsonb_build_object('color',left(free,1));free:=substr(free,2);
  end if;
  if c='X:goldWild:1' then
   item:=item||jsonb_build_object('owner',seat,'rainbow',t='rainbowSet',
    'color',case when suit then first_col else coalesce(item->>'color','r') end,
    'v',case when v>0 then v when t='hi' then 7 when t='evenColor' then 2 else 1 end);
  end if;
  result:=result||item;
 end loop;
 return jsonb_strip_nulls(jsonb_build_object('t',t,'cards',result,'col',case when suit then first_col end,'v',case when same then rank end));
end $$;

create function gold.p20_fits(gr jsonb,c text) returns boolean language sql immutable as $$
 select gold.p20_rank(gr->>'t',gold.p20_num(c)) and (not gr?'col' or gr->>'col'=left(c,1))
 and (not gr?'v' or (gr->>'v')::int=gold.p20_num(c))
$$;
create function gold.p20_hit(gr jsonb,c text,side text,seat int) returns jsonb language plpgsql as $$
declare cards jsonb:=gr->'cards'; w boolean:=gold.p20_wild(c); val int:=gold.p20_num(c);
 lo int:=(cards#>>'{0,v}')::int-1; hi int:=(cards#>>'{-1,v}')::int+1; prepend boolean:=false; item jsonb;
begin
 if side not in ('lo','hi') or (not w and not gold.p20_fits(gr,c)) or cards @> jsonb_build_array(jsonb_build_object('c',c)) then return null;end if;
 if gr->>'t' in ('run','colorRun') then
  prepend:=case when w then coalesce(side='lo',hi>12) else val=lo end;
  if prepend and lo>=1 then val:=lo;
  elsif not prepend and hi<=12 and (w or val=hi) then val:=hi;
  else return null;end if;
 else val:=coalesce((gr->>'v')::int,val);end if;
 item:=jsonb_build_object('c',c,'v',val);
 if c='X:goldWild:1' then
  item:=item||jsonb_build_object('owner',seat,'rainbow',false,'color',coalesce(gr->>'col','r'),
   'v',case when val>0 then val when gr->>'t'='hi' then 7 when gr->>'t'='evenColor' then 2 else 1 end);
 end if;
 return jsonb_set(gr,'{cards}',case when prepend then jsonb_build_array(item)||cards else cards||item end);
end $$;

create function gold.p20_event(s jsonb,ev jsonb) returns jsonb language sql immutable as $$
 select s||jsonb_build_object('ev',jsonb_build_object('n',(s->>'rev')::bigint)||ev)
$$;
create function gold.p20_log(s jsonb,msg text) returns jsonb language sql immutable as $$
 select jsonb_set(s,'{log}',(case when jsonb_array_length(s->'log')>=25 then (s->'log')-0 else s->'log' end)||to_jsonb(msg))
$$;
create function gold.p20_notice(s jsonb,msg text,k text='',a int=-1,b int=-1,seats jsonb='[]') returns jsonb language sql immutable as $$
 select (gold.p20_log(s,msg)-'receipts')||jsonb_build_object('notice',jsonb_build_object(
 'n',coalesce((s#>>'{notice,n}')::int,0)+1,'text',msg,'kind',k,'from',a,'to',b,'seats',seats))
$$;
create function gold.p20_bin(s jsonb,c text) returns jsonb language sql immutable as $$
 select case when gold.p20_rare(c) then jsonb_set(s,'{retired}',(s->'retired')||to_jsonb(c))
 else jsonb_set(s,'{discard}',(s->'discard')||to_jsonb(c)) end
$$;
create function gold.p20_round(s jsonb) returns jsonb language plpgsql as $$
declare cfg jsonb:=s->'cfg'; d jsonb; h jsonb; ps jsonb:=s->'players'; us jsonb:=s->'units'; topcard text;
 r int:=(s->>'round')::int+1; first_seat int:=(s->>'starter')::int;
begin
 with base(id) as (
  select clr||v||cp from unnest(array['r','b','g','y']) clr,generate_series(1,12) v,unnest(array['a','b']) cp
  union all select 'W'||v from generate_series(1,8)v union all select 'S'||v from generate_series(1,4)v
 ), full_pack(id) as (
  select id from base union all select id||'#2' from base where cfg->>'multiplier'='2'
  union all select 'X:'||key||':'||j from jsonb_each_text(cfg->'cards'),lateral generate_series(1,value::int)j
 )
 select jsonb_agg(id order by gen_random_uuid()) into d from full_pack where not (s->'retired')?id;
 for i in 0..jsonb_array_length(ps)-1 loop
  if ps->i?'removed' then ps:=jsonb_set(ps,array[i::text,'hand'],'[]');continue;end if;
  select jsonb_agg(x order by j) into h from jsonb_array_elements(d) with ordinality f(x,j) where j<=10;
  ps:=jsonb_set(ps,array[i::text],(ps->i)||jsonb_build_object('hand',h,'skipped',false,'protected',false));
  d:=d-array(select jsonb_array_elements_text(h));
 end loop;
 select value into topcard from jsonb_array_elements_text(d) where left(value,1) not in ('S','X') limit 1;
 for j in 0..jsonb_array_length(us)-1 loop
  us:=jsonb_set(us,array[j::text],(us->j)||jsonb_build_object('done',false,'cur',us->j->'rem'->0));
 end loop;
 s:=(s-'receipts'-'notice')||jsonb_build_object('players',ps,'units',us,'stock',d-topcard,'discard',jsonb_build_array(topcard),
  'round',r,'turn',first_seat,'phase','play','step','draw','tab','[]'::jsonb,'dir',1,'used',false,'extra',false,
  'pending',null,'res',null,'deadline',gold.ms()+(cfg->>'turn')::int*1000);
 return gold.p20_log(gold.p20_event(s,'{"type":"round"}'),'🃏 الجولة '||r||' · '||(ps->first_seat->>'name')||' بيبدأ');
end $$;

create function gold.p20_start(ps jsonb,o jsonb,rev bigint) returns jsonb language plpgsql as $$
declare n int:=jsonb_array_length(ps); teams boolean; phases jsonb; us jsonb:='[]'; unit_key text; k text; qty int; val int;
 defaults jsonb:='{"steal":2,"swap":2,"shield":2,"spy":2,"magnet":2,"extra":1,"reverse":2,"sniper":1,"mirror":1,"bomb":2,
 "goldWild":1,"chaos":1,"recycle":1,"genie":1,"disguise":1,"unlock":1}';
begin
 if n not between 2 and 8 or jsonb_typeof(o) is distinct from 'object' or not o ?& array['mode','cards','order','pack','customPhases','float','dig','teams','turn']
 or exists(select from jsonb_object_keys(o)x where x not in ('mode','cards','order','pack','customPhases','float','dig','teams','turn'))
 or coalesce(o->>'mode','') not in ('classic','action','chaos','custom') or coalesce(o->>'order','') not in ('seq','any')
 or coalesce(o->>'pack','') not in ('master','all20','classic','shuffle10','quick5','custom')
 or exists(select from unnest(array['float','dig','teams']) f where jsonb_typeof(o->f)<>'boolean')
 or jsonb_typeof(o->'turn')<>'number' or (o->>'turn')::int not between 30 and 180 or (o->>'turn')::int%15<>0
 or jsonb_typeof(o->'cards')<>'object' or exists(select from jsonb_object_keys(o->'cards') x where not defaults?x)
 or jsonb_typeof(o->'customPhases')<>'array' then raise exception 'illegal';end if;
 for k,qty in select key,value::int from jsonb_each_text(defaults) loop
  if jsonb_typeof(o->'cards'->k) is distinct from 'number' then raise exception 'illegal';end if;
  val:=(o->'cards'->>k)::int;
  if val not between 0 and (case when gold.p20_rare('X:'||k||':1') then 1 else 4 end) or
   (o->>'mode'<>'custom' and val<>case when o->>'mode'='chaos' or (o->>'mode'='action' and not gold.p20_rare('X:'||k||':1')) then qty else 0 end)
  then raise exception 'illegal';end if;
 end loop;
 select jsonb_agg(j order by j) into phases from generate_series(1,20)j where o->'customPhases' @> to_jsonb(j);
 if phases is distinct from o->'customPhases' or phases is null then raise exception 'illegal';end if;
 if o->>'pack' in ('quick5','shuffle10') then
  select jsonb_agg(id order by pos) into phases from (select * from unnest(array[11,1,12,8,2,4,9,7,3,16,13,5,17,14,10,19,15,6,18,20])
   with ordinality f(id,pos) order by gen_random_uuid() limit case when o->>'pack'='quick5' then 5 else 10 end) selection;
 elsif o->>'pack'<>'custom' then
  select jsonb_agg(j order by j) into phases from generate_series(1,20) j where o->>'pack'='all20' or (o->>'pack'='classic')=(j<=10);
 end if;
 teams:=o->>'teams'='true' and n in (4,6);
 o:=o||jsonb_build_object('teams',teams,'multiplier',case when n>6 then 2 else 1 end,'phases',phases);
 for i in 0..n-1 loop
  unit_key:=case when teams then 'T'||(i%2) else 'P'||i end;
  ps:=jsonb_set(ps,array[i::text],((ps->i)-'sets')||jsonb_build_object('uk',unit_key));
  if not teams or i<2 then us:=us||jsonb_build_object('k',unit_key,'name',case when teams then 'فريق '||(i+1) else ps->i->>'name' end,'score',0,'rem',phases);end if;
 end loop;
 return gold.p20_round(jsonb_build_object('players',ps,'units',us,'cfg',o,'moderator',ps#>>'{0,uid}','gid',gen_random_uuid(),
  'teams',teams,'rev',rev,'round',0,'starter',0,'retired','[]'::jsonb,'log','[]'::jsonb,'mixes',0,'gc',0));
end $$;

-- Phase 10 shares the physical deck, groups, expansion and scoring with
-- Phase 20. Only the server may translate a range into a phase pack.
create function gold.p10_start(ps jsonb,o jsonb,rev bigint) returns jsonb language plpgsql as $$
declare phases jsonb; s jsonb; seconds int:=(o->>'turn')::int;
begin
 if coalesce(o->>'range','') not in ('all','odd','even') or o ?| array['pack','customPhases']
  or jsonb_typeof(o->'turn') is distinct from 'number' or seconds not between 30 and 180 then raise exception 'illegal';end if;
 select jsonb_agg(j order by j) into phases from generate_series(1,10) j
 where o->>'range'='all' or (o->>'range'='odd')=(j%2=1);
 s:=gold.p20_start(ps,(o-'range')||jsonb_build_object('pack','custom','customPhases',phases,'turn',90),rev);
 return s||jsonb_build_object('cfg',((s->'cfg')-'pack'-'customPhases')||jsonb_build_object('range',o->'range','turn',seconds),
  'classicSkip',not exists(select from jsonb_each_text(o->'cards') where value::int>0),'deadline',gold.ms()+seconds*1000);
end $$;

create function gold.p20_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; me int; p jsonb; players jsonb:='[]'; q jsonb:=s->'pending'; pending jsonb; preview jsonb:='[]';
begin
 for i in 0..jsonb_array_length(ps)-1 loop
  p:=ps->i;
  if p->>'uid'=who then me:=i;end if;
  players:=players||jsonb_build_object('name',p->'name','removed',p?'removed','n',case when p?'removed' then 0 else jsonb_array_length(p->'hand') end,'uk',p->'uk','skipped',p->'skipped','protected',p->'protected');
 end loop;
 if me is null then raise exception 'illegal';end if;
 if q<>'null' then
  pending:=jsonb_build_object('stage',q->'stage','kind',q->'kind','from',q->'from','to',coalesce(q->'to','-1'::jsonb),
    'until',s->'deadline','reflected',coalesce(q->'reflected','false'::jsonb),'seats',coalesce(q->'seats','[]'),
    'locked',coalesce((select jsonb_agg(j::int) from jsonb_object_keys(q->'choices')j),'[]'));
  if me=(q->>'from')::int and gold.ms()<(s->>'deadline')::bigint then
   if q->>'stage'='spy' then preview:=ps->((q->>'to')::int)->'hand';
   elsif q->>'stage'='genie' then preview:=q->'preview';end if;
  end if;
 end if;
 return jsonb_build_object('rev',s->'rev','gid',s->'gid','me',me,'manager',s->>'moderator'=who,'phase',s->'phase','step',s->'step',
 'aborted',s->'aborted','unranked',s->'unranked','cfg',s->'cfg','teams',s->'teams','players',players,'turn',s->'turn','round',s->'round','starter',s->'starter','units',s->'units',
 'tab',s->'tab','discard',s->'discard','stock',jsonb_array_length(s->'stock'),'dir',s->'dir','used',s->'used','extra',s->'extra',
 'pending',pending,'deadline',s->'deadline','mixes',s->'mixes','res',s->'res','log',s->'log','ev',s->'ev','notice',s->'notice',
 'hand',ps->me->'hand','preview',preview,'receipt',s->'receipts'->me::text);
end $$;

create function gold.p20_end(s jsonb,w int) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; us jsonb:=s->'units'; p jsonb; u jsonb; c text; k text; b int[]; total int;
 gain jsonb:='{}'; done jsonb:='{}'; curs jsonb:='{}'; pts jsonb:='[]'; breakdown jsonb:='[]';
 fin jsonb:='[]'; winners jsonb:='[]'; best int:=2147483647; j int;
begin
 for i in 0..jsonb_array_length(ps)-1 loop
  p:=ps->i;k:=p->>'uk';b:=array[0,0,0];
  for c in select value from jsonb_array_elements_text(p->'hand') loop
   j:=case when gold.p20_rare(c) then 3 when left(c,1)='X' then 2 else 1 end;
   if j=3 then s:=gold.p20_bin(s,c);end if;
   if not p?'removed' and k<>ps->w->>'uk' then b[j]:=b[j]+gold.p20_pts(c);end if;
  end loop;
  total:=b[1]+b[2]+b[3];gain:=gain||jsonb_build_object(k,coalesce((gain->>k)::int,0)+total);
  pts:=pts||to_jsonb(total);breakdown:=breakdown||jsonb_build_array(b);
 end loop;
 for c in select x->>'c' from jsonb_array_elements(s->'tab') g,lateral jsonb_array_elements(g->'cards') x where gold.p20_rare(x->>'c') loop
  s:=gold.p20_bin(s,c);
 end loop;
 for i in 0..jsonb_array_length(us)-1 loop
  u:=us->i;k:=u->>'k';done:=done||jsonb_build_object(k,u->'done');curs:=curs||jsonb_build_object(k,u->'cur');
  total:=(u->>'score')::int+(gain->>k)::int;u:=u||jsonb_build_object('score',total);
  if u->>'done'='true' and exists(select from jsonb_array_elements(ps)x where x->>'uk'=k and not x?'removed') then
   u:=jsonb_set(u,'{rem}',coalesce((select jsonb_agg(x order by pos) from jsonb_array_elements(u->'rem') with ordinality f(x,pos) where x<>u->'cur'),'[]'));
   if u->'rem'='[]' then
    fin:=fin||to_jsonb(k);
    if total<best then best:=total;winners:='[]';end if;
    if total=best then winners:=winners||to_jsonb(k);end if;
   end if;
  end if;
  us:=jsonb_set(us,array[i::text],u);
 end loop;
 s:=s||jsonb_build_object('units',us,'res',jsonb_build_object('w',w,'pts',pts,'breakdown',breakdown,'gain',gain,'done',done,'curs',curs,'fin',fin,'winners',winners),
  'phase',case when fin='[]' then 'roundEnd' else 'over' end,'deadline',0,'starter',(select ((s->>'starter')::int+offset_n)%jsonb_array_length(ps)
    from generate_series(1,jsonb_array_length(ps))offset_n where not ps->(((s->>'starter')::int+offset_n)%jsonb_array_length(ps))?'removed' order by offset_n limit 1));
 return gold.p20_log(gold.p20_event(s,jsonb_build_object('type','end','w',w)),'🏁 '||(ps->w->>'name')||' خلّص كروته');
end $$;

create function gold.p20_finish(s jsonb,again boolean=false) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); i int:=(s->>'turn')::int; j int; dir int:=(s->>'dir')::int;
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
 return s||jsonb_build_object('players',ps,'turn',i,'step','draw','extra',again,'used',false,'deadline',gold.ms()+(s#>>'{cfg,turn}')::int*1000);
end $$;

create function gold.p20_take(s jsonb,i int,n int) returns jsonb language plpgsql as $$
declare d jsonb:=s->'stock'; pile jsonb:=s->'discard'; h jsonb:=s->'players'->i->'hand';
begin
 for j in 1..greatest(1,n) loop
  if d='[]' and jsonb_array_length(pile)>1 then
   select jsonb_agg(x order by gen_random_uuid()) into d from jsonb_array_elements(pile-(-1)) x;
   pile:=jsonb_build_array(pile->-1);s:=gold.p20_log(s,'🔀 الكروت اتخلطت من جديد!')||jsonb_build_object('mixes',(s->>'mixes')::int+1);
  end if;
  if n=0 or d='[]' then exit;end if;
  h:=h||(d->0);d:=d-0;
 end loop;
 return jsonb_set(s,array['players',i::text,'hand'],h)||jsonb_build_object('stock',d,'discard',pile);
end $$;

create function gold.p20_lay(s jsonb,cmd jsonb) returns jsonb language plpgsql as $$
declare i int:=(s->>'turn')::int; p jsonb:=s->'players'->i; h jsonb:=p->'hand'; ui int:=substr(p->>'uk',2)::int;
 u jsonb:=s->'units'->ui; spec jsonb:=gold.p20_spec((u->>'cur')::int); tab jsonb:=s->'tab'; gr jsonb; part jsonb;
 cs jsonb:='[]'; slot int; mask jsonb:=cmd->'mask'; gc int:=(s->>'gc')::int; complete boolean;
begin
 if u->>'done'='true' or jsonb_typeof(cmd->'groups') is distinct from 'array' or cmd->'groups'='[]' then raise exception 'illegal';end if;
 if mask is not null then
  if s->>'used'='true' or mask->>'cost' is distinct from 'X:disguise:1' or not h?'X:disguise:1'
   or gold.p20_num(mask->>'card')=0 or coalesce(mask->>'color','') not in ('r','b','g','y') or left(mask->>'card',1)=mask->>'color'
  then raise exception 'illegal';end if;
  h:=h-'X:disguise:1';s:=gold.p20_notice(gold.p20_bin(s,'X:disguise:1'),'🎭 '||(p->>'name')||' غيّر لون كارت','disguise',i)||'{"used":true}';
 end if;
 for part in select value from jsonb_array_elements(cmd->'groups') loop
  slot:=(part->>'slot')::int;
  if jsonb_typeof(part->'slot') is distinct from 'number' or slot<0 or slot>=jsonb_array_length(spec)
   or exists(select from jsonb_array_elements(tab)x where x->'uk'=u->'k' and x->'slot'=part->'slot')
   or jsonb_typeof(part->'cards') is distinct from 'array' or not gold.p20_owned(h,part->'cards') then raise exception 'illegal';end if;
  gr:=gold.p20_group(spec->slot,part->'cards',(part->>'st')::int,mask,i);
  if u->>'cur'='16' and exists(select from jsonb_array_elements(tab)x where x->'uk'=u->'k' and x->'col'=gr->'col') then raise exception 'illegal';end if;
  gc:=gc+1;tab:=tab||(gr||jsonb_build_object('id','G'||gc,'slot',slot,'by',i,'uk',u->'k'));
  cs:=cs||(part->'cards');h:=h-array(select jsonb_array_elements_text(part->'cards'));
 end loop;
 complete:=(select count(*) from jsonb_array_elements(tab)x where x->'uk'=u->'k')=jsonb_array_length(spec);
 if (not complete and s->>'teams'='false') or (mask is not null and not cs?(mask->>'card')) or (h='[]' and s#>>'{cfg,float}'='false') then raise exception 'illegal';end if;
 s:=jsonb_set(jsonb_set(s,array['players',i::text,'hand'],h),array['units',ui::text,'done'],to_jsonb(complete))||jsonb_build_object('tab',tab,'gc',gc);
 s:=gold.p20_event(s,jsonb_build_object('type','lay','p',i,'uk',u->'k','ids',cs,'done',complete));
 s:=gold.p20_log(s,(p->>'name')||case when complete then ' نزّل المرحلة ' else ' نزّل جزء من المرحلة ' end||(u->>'cur'));
 return case when h='[]' then gold.p20_end(s,i) else s end;
end $$;

create function gold.p20_table(s jsonb,cmd jsonb) returns jsonb language plpgsql as $$
declare i int:=(s->>'turn')::int; p jsonb:=s->'players'->i; h jsonb:=p->'hand'; done boolean:=(s->'units'->(substr(p->>'uk',2)::int)->>'done')::boolean;
 k text:=cmd->>'kind'; gid text:=case when k='hit' then cmd->>'gid' else cmd->>'group' end; idx int; gr jsonb; t text; a jsonb;
 j int; m int; item jsonb; other jsonb; c text; v int; clr text; tmp jsonb; placed jsonb:='[]'; progress boolean; field text;
begin
 select (pos-1)::int,x into strict idx,gr from jsonb_array_elements(s->'tab') with ordinality f(x,pos) where x->>'id'=gid;
 t:=gr->>'t';a:=gr->'cards';
 if k='hit' then
  if not done or jsonb_typeof(cmd->'cards') is distinct from 'array' or not gold.p20_owned(h,cmd->'cards')
   or exists(select from jsonb_array_elements_text(cmd->'cards') x where gold.p20_num(x)=0 and not gold.p20_wild(x)) then raise exception 'illegal';end if;
  loop
   progress:=false;
   exit when jsonb_array_length(h)<=1 and s#>>'{cfg,float}'='false';
   for c in select x from jsonb_array_elements_text(cmd->'cards') with ordinality f(x,pos) where h?x order by gold.p20_wild(x),pos loop
    tmp:=gold.p20_hit(gr,c,cmd->>'end',i);
    if tmp is null and s->'cfg'?'range' and gold.p20_wild(c) then tmp:=gold.p20_hit(gr,c,null,i);end if;
    if tmp is not null then gr:=tmp;h:=h-c;placed:=placed||to_jsonb(c);progress:=true;exit;end if;
   end loop;
   exit when not progress;
  end loop;
  if placed='[]' then raise exception 'illegal';end if;
  s:=gold.p20_event(s,jsonb_build_object('type','hit','p',i,'gid',gid,'ids',placed));
  s:=gold.p20_log(s,'➕ '||(p->>'name')||' ضاف '||jsonb_array_length(placed)||' كارت');
 else
  select (pos-1)::int,x into strict j,item from jsonb_array_elements(a) with ordinality f(x,pos)
    where x->>'c'=case when k='assign' then 'X:goldWild:1' else cmd->>'wild' end;
  if k='assign' then
   if (item->>'owner')::int is distinct from i or item?'changed' or num_nonnulls(cmd->>'other',cmd->>'value',cmd->>'color')<>1 then raise exception 'illegal';end if;
   if cmd->>'other' is not null then
    select (pos-1)::int,x into strict m,other from jsonb_array_elements(a) with ordinality f(x,pos) where x->>'c'=cmd->>'other' and left(x->>'c',1)='W';
    if t in ('run','colorRun') then field:='v';
    elsif item->>'rainbow'='true' and other?'color' then field:='color';
    else raise exception 'illegal';end if;
    a:=jsonb_set(a,array[m::text,field],item->field);item:=jsonb_set(item,array[field],other->field);
   elsif cmd->>'color' is not null then
    clr:=cmd->>'color';
    if gr?'col' or item->>'rainbow'='true' or clr not in ('r','b','g','y') or item->>'color'=clr then raise exception 'illegal';end if;
    item:=item||jsonb_build_object('color',clr);
   else
    v:=(cmd->>'value')::int;
    if (s->'cfg'?'range' and t='run') or not gold.p20_rank(t,v) or gr?'v' or v=(item->>'v')::int then raise exception 'illegal';end if;
    if t in ('run','colorRun') and not ((j=0 and v=(a#>>'{-1,v}')::int+1) or
     (j=jsonb_array_length(a)-1 and v=(a#>>'{0,v}')::int-1)) then raise exception 'illegal';end if;
    item:=item||jsonb_build_object('v',v);
   end if;
   item:=item||'{"changed":true}';s:=gold.p20_notice(s,'🌈 '||(p->>'name')||' غيّر الجوكر الذهبي');
  else
   c:=cmd->>'give';
   if not done or left(item->>'c',1)<>'W' or c is null or not h?c or not gold.p20_fits(gr,c)
    or (t='rainbowSet' and item?'color' and left(c,1)<>item->>'color')
    or ((gr?'v' or t in ('run','colorRun')) and gold.p20_num(c)<>(item->>'v')::int) then raise exception 'illegal';end if;
   h:=(h-c)||(item->'c');item:=item||jsonb_build_object('c',c);
  end if;
  a:=jsonb_set(a,array[j::text],item);
  if t in ('run','colorRun') then select jsonb_agg(x order by (x->>'v')::int) into a from jsonb_array_elements(a)x;end if;
  gr:=jsonb_set(gr,'{cards}',a);
 end if;
 s:=jsonb_set(jsonb_set(s,array['players',i::text,'hand'],h),array['tab',idx::text],gr);
 return case when h='[]' then gold.p20_end(s,i) else s end;
exception when no_data_found then raise exception 'illegal';
end $$;

create function gold.p20_attack(s jsonb,q jsonb,check_defense boolean) returns jsonb language plpgsql as $$
declare i int:=(q->>'from')::int; j int:=(q->>'to')::int; a jsonb:=s->'players'->i; b jsonb:=s->'players'->j;
 h jsonb:=a->'hand'; target jsonb:=b->'hand'; k text:=q->>'kind'; received text; give text:=q->>'give'; msg text;
begin
 s:=jsonb_set(s,array['players',j::text,'protected'],'true')||jsonb_build_object('pending',q);
 if check_defense and exists(select from jsonb_array_elements_text(target) c where c like 'X:shield:%'
   or (c like 'X:mirror:%' and q->>'reflected'='false' and (k<>'swap' or jsonb_array_length(target)>1))) then
  return s||jsonb_build_object('pending',q||'{"stage":"defend"}','deadline',gold.ms()+6000);
 end if;
 if k='spy' then
  s:=gold.p20_notice(s,'👁 '||(a->>'name')||' استخدم الجاسوس على '||(b->>'name'),k,i,j);
  return s||jsonb_build_object('pending',q||'{"stage":"spy"}','deadline',gold.ms()+5000);
 elsif k='skip' then
  s:=jsonb_set(s,array['players',j::text,'skipped'],'true');
  s:=gold.p20_event(s,jsonb_build_object('type','discard','p',s->'turn','c',q->'cost','t',j));msg:=' منع ';
 elsif k='bomb' then
  s:=gold.p20_take(s,j,2);msg:=' رمى قنبلة على ';
 elsif k in ('steal','swap','sniper') then
  if k='swap' and (give is null or not h?give or target='[]') then return gold.p20_finish(s);end if;
  select x into received from jsonb_array_elements_text(target)x where k<>'sniper' or gold.p20_num(x)=(q->>'number')::int
   order by gen_random_uuid() limit 1;
  if received is not null then
   target:=target-received;
   if k='swap' then h:=h-give;target:=target||to_jsonb(give);end if;
   s:=jsonb_set(s,array['players',i::text,'hand'],h||to_jsonb(received));
   s:=jsonb_set(s,array['players',j::text,'hand'],target);
  end if;
  msg:=case k when 'steal' then ' سرق كارت من ' when 'swap' then ' بدّل كارت مع ' else ' طلب رقم '||(q->>'number')||' من ' end;
 else raise exception 'illegal';end if;
 msg:=(a->>'name')||msg||(b->>'name')||case when k='bomb' then ' · +٢' when k='sniper' then case when received is null then ' ومعهوش الرقم' else ' ونجح!' end else '' end;
 s:=gold.p20_notice(s,msg,k,i,j);
 if received is not null then
  s:=s||jsonb_build_object('receipts',jsonb_build_object(i,jsonb_build_object('gain',received,'lost',give),j,jsonb_build_object('gain',give,'lost',received)));
 end if;
 return gold.p20_finish(s);
end $$;

create function gold.p20_response(s jsonb,cmd jsonb,me int,idle boolean) returns jsonb language plpgsql as $$
declare q jsonb:=s->'pending'; stage text:=q->>'stage'; ps jsonb:=s->'players'; i int:=(q->>'from')::int;
 j int:=(q->>'to')::int; c text:=cmd->>'c'; give text:=cmd->>'give'; h jsonb:=ps->me->'hand'; cs jsonb:='[]'; seat int; d jsonb;
begin
 if stage='spy' then
  if not idle then raise exception 'illegal';end if;return gold.p20_finish(s);
 elsif stage='chaos' then
  if not idle then
   if not q->'seats' @> to_jsonb(me) or q->'choices'?me::text or c is null or not h?c then raise exception 'illegal';end if;
   q:=jsonb_set(q,array['choices',me::text],to_jsonb(c));
   if (select count(*) from jsonb_object_keys(q->'choices'))<jsonb_array_length(q->'seats') then return jsonb_set(s,'{pending}',q);end if;
  end if;
  for seat in select value::int from jsonb_array_elements_text(q->'seats') loop
   h:=ps->seat->'hand';c:=coalesce(q->'choices'->>seat::text,h->>gold.pick(jsonb_array_length(h)));
   ps:=jsonb_set(ps,array[seat::text,'hand'],h-c);cs:=cs||to_jsonb(c);
  end loop;
  for m in 0..jsonb_array_length(cs)-1 loop
   seat:=(q->'seats'->>m)::int;ps:=jsonb_set(ps,array[seat::text,'hand'],(ps->seat->'hand')||(cs->(m-1)));
  end loop;
  s:=gold.p20_notice(jsonb_set(s,'{players}',ps),'🌀 كل واحد استلم كارت جديد','chaos',-1,-1,q->'seats');
  return gold.p20_finish(s);
 elsif stage='genie' then
  if idle then c:=q->'preview'->>gold.pick(jsonb_array_length(q->'preview'));
  elsif me<>i or c is null or not q->'preview'?c then raise exception 'illegal';end if;
  select coalesce(jsonb_agg(x order by gen_random_uuid()),'[]') into d from jsonb_array_elements((q->'preview')-c)x;
  s:=jsonb_set(s,array['players',i::text,'hand'],(ps->i->'hand')||to_jsonb(c))||jsonb_build_object(
   'stock',d||(s->'stock'),'pending',null,'step','act','used',true,'deadline',greatest((q->>'resume')::bigint,gold.ms()+8000));
  return gold.p20_notice(gold.p20_event(s,jsonb_build_object('type','draw','p',i,'src','s','n',1)),
   '🧞 '||(ps->i->>'name')||' اختار كارت بالمارد','genie',i);
 end if;
 if stage<>'defend' or (not idle and me<>j) then raise exception 'illegal';end if;
 if idle or cmd->'pass'='true' then return gold.p20_attack(s,q,false);end if;
 if c is null or not h?c then raise exception 'illegal';end if;
 s:=gold.p20_bin(jsonb_set(s,array['players',j::text,'hand'],h-c),c);
 if c like 'X:shield:%' then
  return gold.p20_finish(gold.p20_notice(s,'🛡 '||(ps->j->>'name')||' صد الهجوم','shield',j));
 end if;
 if c not like 'X:mirror:%' or q->>'reflected'='true' then raise exception 'illegal';end if;
 if q->>'kind'='swap' then
  if give is null or give=c or not h?give then raise exception 'illegal';end if;
 else give:=null;end if;
 q:=q||jsonb_build_object('reflected',true,'from',j,'to',i,'give',give);
 return gold.p20_attack(gold.p20_notice(s,'🪞 '||(ps->j->>'name')||' عكس الهجوم','mirror',j,i),q,true);
end $$;

create function gold.p20_target(s jsonb,t int) returns boolean language sql immutable as $$
 select coalesce(t>=0 and t<jsonb_array_length(s->'players') and t<>(s->>'turn')::int
 and not s->'players'->t?'removed' and (s->'cfg'?'range' or s->'players'->t->'uk'<>s->'players'->((s->>'turn')::int)->'uk') and s->'players'->t->>'protected'='false'
 and s->'players'->t->'hand'<>'[]',false)
$$;

create function gold.p20_play(s jsonb,cmd jsonb) returns jsonb language plpgsql as $$
declare i int:=(s->>'turn')::int; ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); p jsonb:=ps->i; h jsonb:=p->'hand';
 pile jsonb:=s->'discard'; d jsonb:=s->'stock'; available int:=jsonb_array_length(d)+greatest(0,jsonb_array_length(pile)-1);
 c text:=cmd->>'c'; k text:=case when left(c,1)='S' then 'skip' else split_part(c,':',2) end;
 t int:=(cmd->>'t')::int; give text:=cmd->>'give'; pick text:=cmd->>'pick'; cs jsonb:=cmd->'cards'; x text; q jsonb; seats jsonb:='[]'; msg text;
begin
 if c is null or not h?c then raise exception 'illegal';end if;
 h:=h-c;s:=jsonb_set(s,array['players',i::text,'hand'],h);
 if k='skip' and s->'classicSkip'='true' then
  if cmd->>'kind'<>'discard' or s->>'step'<>'act' or jsonb_typeof(cmd->'t') is distinct from 'number'
   or t=i or t not between 0 and n-1 or ps->t?'removed' then raise exception 'illegal';end if;
  s:=jsonb_set(s,array['players',t::text,'skipped'],'true');
  s:=gold.p20_event(gold.p20_bin(s,c),jsonb_build_object('type','discard','p',i,'c',c,'t',t));
  return gold.p20_finish(gold.p20_log(s,'⛔ '||(p->>'name')||' منع '||(ps->t->>'name')));
 end if;
 if cmd->>'kind'='discard' and (k<>'skip' or cmd->'plain'='true') then
  if s->>'step'<>'act' or (k='skip' and exists(select from generate_series(0,n-1) j where gold.p20_target(s,j))) then raise exception 'illegal';end if;
  s:=gold.p20_event(gold.p20_bin(s,c),jsonb_build_object('type','discard','p',i,'c',c,'t',-1));
  return gold.p20_finish(s);
 end if;
 if k<>'skip' and (s->>'used'='true' or left(c,1)<>'X') then raise exception 'illegal';end if;
 if s->>'step'='draw' then
  if k='magnet' and exists(select from jsonb_array_elements_text(pile) with ordinality f(xv,pos) where pos>jsonb_array_length(pile)-5 and xv=pick) then
   s:=jsonb_set(s,array['players',i::text,'hand'],h||to_jsonb(pick))||jsonb_build_object('discard',pile-pick,'step','act','used',true);
   return gold.p20_notice(gold.p20_event(gold.p20_bin(s,c),jsonb_build_object('type','draw','p',i,'src','d','n',1)),'🧲 '||(p->>'name')||' اختار من الرمي');
  end if;
  if k<>'genie' or available=0 then raise exception 'illegal';end if;
  s:=gold.p20_take(gold.p20_bin(s,c),i,0);
  select jsonb_agg(z order by pos) into cs from jsonb_array_elements(s->'stock') with ordinality f(z,pos) where pos<=5;
  q:=jsonb_build_object('kind',k,'stage','genie','from',i,'resume',s->'deadline','preview',cs);
  return s||jsonb_build_object('pending',q,'deadline',least(gold.ms()+10000,case when s->'cfg'?'range' then (s->>'deadline')::bigint end),'stock',(s->'stock')-array(select jsonb_array_elements_text(cs)));
 end if;
 if k in ('skip','steal','swap','spy','sniper','bomb') then
  if not gold.p20_target(s,t) or jsonb_typeof(cmd->'t') is distinct from 'number' or (k='bomb' and available<2) then raise exception 'illegal';end if;
  if k='swap' and (give is null or not h?give) then raise exception 'illegal';end if;
  if k='sniper' and (jsonb_typeof(cmd->'number') is distinct from 'number' or (cmd->>'number')::int not between 1 and 12) then raise exception 'illegal';end if;
  q:=jsonb_build_object('kind',k,'from',i,'to',t,'cost',c,'give',case when k='swap' then give end,
   'number',case when k='sniper' then cmd->'number' end,'reflected',false);
  return gold.p20_attack(s,q,true);
 end if;
 if k='extra' and s->>'extra'='false' then msg:=' خد دور إضافي';
 elsif k='reverse' then s:=jsonb_set(s,'{dir}',to_jsonb(-(s->>'dir')::int));msg:=' عكس اتجاه اللعب';
 elsif k='chaos' then
  for j in 0..n-1 loop
   t:=(i+n+j*(s->>'dir')::int)%n;
   if not s->'players'->t?'removed' and s->'players'->t->'hand'<>'[]' then seats:=seats||to_jsonb(t);end if;
  end loop;
  if jsonb_array_length(seats)<2 then raise exception 'illegal';end if;
  q:=jsonb_build_object('kind',k,'stage','chaos','from',i,'seats',seats,'choices','{}'::jsonb,'base',s->'rev');
  return gold.p20_notice(gold.p20_bin(s,c),'🌀 الفوضى بدأت! اختار كارت تبعته للي بعده')||jsonb_build_object('pending',q,'deadline',gold.ms()+10000);
 elsif k='recycle' then
  if jsonb_typeof(cs) is distinct from 'array' or jsonb_array_length(cs)>least(3,available) or not gold.p20_owned(h,cs) then raise exception 'illegal';end if;
  s:=gold.p20_take(jsonb_set(s,array['players',i::text,'hand'],h-array(select jsonb_array_elements_text(cs))),i,jsonb_array_length(cs));
  for x in select value from jsonb_array_elements_text(cs) loop s:=gold.p20_bin(s,x);end loop;
  msg:=' بدّل '||jsonb_array_length(cs)||' كروت';
 elsif k='unlock' then s:=gold.p20_table(s,cmd);msg:=' فك الجوكر';
 else raise exception 'illegal';end if;
 return gold.p20_finish(gold.p20_notice(gold.p20_bin(s,c),(p->>'name')||msg,k,i),k='extra');
end $$;

create function gold.p20_draw(s jsonb,cmd jsonb) returns jsonb language plpgsql as $$
declare i int:=(s->>'turn')::int; src text:=cmd->>'src'; pile jsonb:=s->'discard'; h jsonb:=s->'players'->i->'hand';
 n int:=jsonb_array_length(pile); idx int; amount int:=1;
begin
 if src='stock' and (s->'stock'<>'[]' or n<>1) then
  s:=gold.p20_take(s,i,1);
  if n=0 and s->'players'->i->'hand'=h then return gold.p20_log(s||'{"step":"act"}','الكومتين فاضيين، العب وارمي من إيدك');end if;
  src:='s';
 else
  if src='dig' and s#>>'{cfg,dig}'='true' and jsonb_typeof(cmd->'k')='number' then
   idx:=(cmd->>'k')::int;
   if idx<0 or idx>=n or exists(select from jsonb_array_elements_text(pile) with ordinality f(c,pos) where pos>idx and left(c,1)='S') then raise exception 'illegal';end if;
  elsif src in ('stock','discard') and n>0 and (left(pile->>-1,1)<>'S' or (n=1 and s->'stock'='[]')) then idx:=n-1;
  else raise exception 'illegal';end if;
  amount:=n-idx;
  for j in idx..n-1 loop h:=h||(pile->j);end loop;
  select coalesce(jsonb_agg(x order by pos),'[]') into pile from jsonb_array_elements(pile) with ordinality f(x,pos) where pos<=idx;
  s:=jsonb_set(s,array['players',i::text,'hand'],h)||jsonb_build_object('discard',pile);src:='d';
  if amount>1 then s:=gold.p20_log(s,'📚 '||(s->'players'->i->>'name')||' خد '||amount||' كروت من الرمي');end if;
 end if;
 return gold.p20_event(s||'{"step":"act"}',jsonb_build_object('type','draw','p',i,'src',src,'n',amount));
end $$;

create function gold.p20_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; n int:=jsonb_array_length(ps); i int:=(s->>'turn')::int; me int; rev bigint:=(s->>'rev')::bigint;
 k text:=cmd->>'kind'; q jsonb:=s->'pending'; idle boolean:=k='expire'; ui int; u jsonb; c text; t int;
begin
 if s->>'phase' not in ('play','roundEnd') or k is null or expected is null then raise exception 'illegal';end if;
 select (pos-1)::int into me from jsonb_array_elements(ps) with ordinality f(x,pos) where x->>'uid'=who;
 if me is null then raise exception 'illegal';end if;
 if expected<>rev and not coalesce(q->>'stage'='chaos' and k='respond' and expected between (q->>'base')::bigint and rev,false) then raise exception 'stale';end if;
 s:=s||jsonb_build_object('rev',rev+1);
 if s->>'phase'='roundEnd' then
  if k='next' and (who=s->>'moderator' or me=(s->>'starter')::int) then return gold.p20_round(s);end if;
  raise exception 'illegal';
 end if;
 if idle<>(gold.ms()>=(s->>'deadline')::bigint) then raise exception 'illegal';end if;
 if q<>'null' then
  if not idle and k<>'respond' then raise exception 'illegal';end if;
  return gold.p20_response(s,cmd,me,idle);
 end if;
 if idle then
  if s->>'step'='draw' then
   return gold.p20_draw(s,'{"src":"stock"}')||jsonb_build_object('deadline',gold.ms()+8000);
  end if;
  select x into c from jsonb_array_elements_text(ps->i->'hand') with ordinality f(x,pos)
   order by case when gold.p20_num(x)>0 then 0 when gold.p20_wild(x) then 1 else 2 end,gold.p20_pts(x) desc,pos limit 1;
  select (i+n+j*(s->>'dir')::int)%n into t from generate_series(1,n-1)j where gold.p20_target(s,(i+n+j*(s->>'dir')::int)%n) order by j limit 1;
  return gold.p20_play(s,jsonb_build_object('kind','discard','c',c,'t',t,'plain',t is null));
 end if;
 if k='pick' and s#>>'{cfg,order}'='any' then
  ui:=substr(ps->me->>'uk',2)::int;u:=s->'units'->ui;
  if jsonb_typeof(cmd->'ph')='number' and u->'rem' @> (cmd->'ph') and not exists(select from jsonb_array_elements(s->'tab') x where x->'uk'=u->'k') then
   return jsonb_set(s,array['units',ui::text,'cur'],cmd->'ph');
  end if;
  raise exception 'illegal';
 end if;
 if me<>i then raise exception 'illegal';end if;
 if k='draw' and s->>'step'='draw' then return gold.p20_draw(s,cmd);end if;
 if k in ('discard','use') then return gold.p20_play(s,cmd);end if;
 if s->>'step'='act' then
  if k='lay' then return gold.p20_lay(s,cmd);end if;
  if k in ('assign','hit') then return gold.p20_table(s,cmd);end if;
 end if;
 raise exception 'illegal';
end $$;


-- Village: targets are zero-based seat numbers. Only the private projection
-- can reveal a living role, a submitted action or the mafia channel.
create function gold.village_phase(s jsonb,ph text,msg text) returns jsonb language plpgsql as $$
declare ts bigint:=gold.ms(); logs jsonb:=coalesce(s->'logs','[]');
begin
 if msg<>'' then
  logs:=(case when jsonb_array_length(logs)>=80 then logs-0 else logs end)||jsonb_build_object('text',msg,'time',to_char(now(),'HH24:MI'));
 end if;
 return s||jsonb_build_object('phase',ph,'started',ts,'logs',logs,'actions','{}'::jsonb,'votes','{}'::jsonb,
  'confirm','{}'::jsonb,'extended',false,'bonus',0,'alert',null,
  'announcement',jsonb_build_object('id',ts,'title',case ph when 'NIGHT' then 'حلّ الليل' when 'DISCUSSION' then 'تقرير الصباح' when 'over' then 'انتهت اللعبة 🏆' else 'التصويت' end,'text',msg),
  'deadline',case when ph='over' then 0 else ts+1000*(s->'timers'->>lower(ph))::int end);
end $$;

create function gold.village_start(ps jsonb,o jsonb,rev bigint) returns jsonb language plpgsql as $$
declare n int:=jsonb_array_length(ps); timers jsonb:=o->'timers'; cfg jsonb:=o->'roleConfig'; counts jsonb:=cfg->'counts';
 k text; qty int; roles text[]:='{}'; m int; r text;
begin
 if n not between 4 and 24 or ps @> '[{"bot":true}]' or jsonb_typeof(cfg->'isCustom') is distinct from 'boolean'
  or not coalesce((timers->>'night')::int between 15 and 180 and (timers->>'discussion')::int between 60 and 3600
  and (timers->>'voting')::int between 30 and 600,false) then raise exception 'illegal';end if;
 foreach k in array array['night','discussion','voting'] loop
  if jsonb_typeof(timers->k) is distinct from 'number' then raise exception 'illegal';end if;
 end loop;
 foreach k in array array['boss','mafia','silencer','doctor','seer','sniper','villager'] loop
  qty:=(counts->>k)::int;
  if jsonb_typeof(counts->k) is distinct from 'number' or qty not between 0 and (case when k in ('mafia','villager') then 12 else 3 end) then raise exception 'illegal';end if;
  roles:=roles||array_fill(k,array[qty]);
  if k='silencer' then m:=cardinality(roles);end if;
 end loop;
 if cfg->'isCustom'='true' then
  if m=0 or 2*m>=cardinality(roles) then raise exception 'illegal';end if;
  if roles[1]='silencer' then roles[1]:='boss';end if;
  roles:=roles[1:least(m,(n-1)/2)]||roles[m+1:];
 else
  roles:=array['boss','doctor','seer','sniper'];
  if n>=7 then roles:=roles||array['mafia'];end if;
  if n>=9 then roles:=roles||array['silencer'];end if;
 end if;
 select array_agg(coalesce(roles[j],'villager') order by gen_random_uuid()) into roles from generate_series(1,n) j;
 for i in 0..n-1 loop
  r:=roles[i+1];
  ps:=jsonb_set(ps,array[i::text],(ps->i)||jsonb_build_object('role',r,'team',case when r in ('boss','mafia','silencer') then 'mafia' else 'village' end,
    'isAlive',true,'isMuted',false,'isRevealedSeer',false,'usedGesture',false,'ammo',(r='sniper')::int,'last',-1));
 end loop;
 return gold.village_phase(jsonb_build_object('players',ps,'moderator',ps#>>'{0,uid}','rev',rev,'day',1,
 'timers',timers,'roleConfig',cfg,'chats','[]'::jsonb,'secret','[]'::jsonb),'NIGHT','اتوزّعت الأدوار سرًا. بدأ الليل الأول.');
end $$;

create function gold.village_killers(ps jsonb) returns boolean language sql immutable as $$
 select exists(select from jsonb_array_elements(ps) p where p->'isAlive'='true' and p->>'role' in ('boss','mafia'))
$$;
create function gold.village_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; me int; p jsonb; shown jsonb:='[]'; mafia boolean; reveal boolean;
begin
 select pos-1 into strict me from jsonb_array_elements(ps) with ordinality f(x,pos) where x->>'uid'=who;
 mafia:=ps->me->>'team'='mafia';
 for i in 0..jsonb_array_length(ps)-1 loop
  p:=ps->i;
  reveal:=me=i or s->>'phase'='over' or p->'isAlive'='false' or p->'isRevealedSeer'='true' or (mafia and p->>'team'='mafia');
  shown:=shown||jsonb_build_object('name',p->'name','isAlive',p->'isAlive','isMuted',p->'isMuted','usedGesture',p->'usedGesture',
   'isRevealedSeer',p->'isRevealedSeer','deathReason',p->'deathReason','role',case when reveal then p->>'role' else '' end,
   'team',case when reveal then p->>'team' else '' end);
 end loop;
 return (s-array['players','moderator','secret','actions'])||jsonb_build_object('players',shown,'me',me,'manager',s->>'moderator'=who,
 'ammo',ps->me->'ammo','last',ps->me->'last','submitted',s->'actions'?me::text,
 'killer',mafia and not gold.village_killers(ps),'secret',case when mafia then s->'secret' else '[]'::jsonb end);
end $$;

create function gold.village_resolve(s jsonb) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; a jsonb:=s->'actions'; night boolean:=s->>'phase'='NIGHT'; victim int; saved int[]:='{}'; shots int[]:='{}';
 masks int[]:='{}'; p jsonb; j int; r text; m int:=0; v int:=0; armed boolean:=false; win text; msg text:='';
 topvote int; runner int; skips int; killers boolean:=gold.village_killers(ps);
begin
 if night then
  select (a->>idx::text)::int into victim from generate_series(0,jsonb_array_length(ps)-1) idx
   where ps->idx->>'role'='boss' and a?idx::text order by (a->>idx::text)::int<0,idx limit 1;
  if victim is null then
   select (a->>idx::text)::int into victim from generate_series(0,jsonb_array_length(ps)-1) idx
    where (ps->idx->>'role'='mafia' or (not killers and ps->idx->>'role'='silencer')) and (a->>idx::text)::int>=0
    group by 1 order by count(*) desc,gen_random_uuid() limit 1;
  end if;
  if victim>=0 then shots:=array[victim];end if;
  for i in 0..jsonb_array_length(ps)-1 loop
   p:=ps->i;j:=(a->>i::text)::int;r:=p->>'role';
   if r='silencer' then ps:=jsonb_set(ps,array[i::text,'last'],to_jsonb(-1));end if;
   if j>=0 then
    if r='doctor' then saved:=saved||j;
    elsif r='sniper' then shots:=shots||j;ps:=jsonb_set(ps,array[i::text,'ammo'],'0');msg:='🎯 القناص ضرب. ';
    elsif r='silencer' and killers then masks:=masks||j;ps:=jsonb_set(ps,array[i::text,'last'],to_jsonb(j));end if;
   end if;
  end loop;
  if shots && saved then msg:=msg||'💉 الطبيب أنقذ الضحية. ';
  elsif cardinality(saved)>0 then msg:=msg||'الطبيب حمى شخص ما اتهاجمش. ';end if;
 else
  with tally as (select value::int target,sum(case when ps->key::int->'isRevealedSeer'='true' then 3 else 1 end) pts
    from jsonb_each_text(s->'votes') group by 1)
  select (array_agg(target order by pts desc) filter(where target>=0))[1],max(pts) filter(where target>=0),
    (array_agg(pts order by pts desc) filter(where target>=0))[2],max(pts) filter(where target=-1)
    into victim,topvote,runner,skips from tally;
  if topvote>greatest(coalesce(runner,0),coalesce(skips,0)) then shots:=array[victim];
  else msg:='التصويت انتهى بالتعادل أو التخطي. ';end if;
  s:=s||jsonb_build_object('day',(s->>'day')::int+1);
 end if;
 for i in 0..jsonb_array_length(ps)-1 loop
  p:=(ps->i)||'{"isMuted":false,"usedGesture":false}';
  if p->'isAlive'='true' then
   if i=any(shots) and not i=any(saved) then
    p:=p||jsonb_build_object('isAlive',false,'deathReason',case when night then 'قُتل في الليل 🔪' else 'أُعدم بالتصويت ⚖️' end);
    msg:=msg||(p->>'name')||' '||(p->>'deathReason')||'. ';
   else
    if i=any(masks) then p:=p||'{"isMuted":true}';msg:=msg||(p->>'name')||' ممنوع من الكلام. ';end if;
    if p->>'team'='mafia' then m:=m+1;else v:=v+1;end if;
    if p->'ammo'='1' then armed:=true;end if;
   end if;
  end if;
  ps:=jsonb_set(ps,array[i::text],p);
 end loop;
 s:=s||jsonb_build_object('players',ps);
 if m=0 then win:='village';elsif v=0 or (not armed and (m>v or v=1)) then win:='mafia';end if;
 if win is not null then
  return gold.village_phase(s||jsonb_build_object('won',win),'over',msg||case when win='village' then '🏆 فاز أهل القرية' else '🏆 فازت العصابة' end);
 end if;
 return gold.village_phase(s,case when night then 'DISCUSSION' else 'NIGHT' end,coalesce(nullif(msg,''),'الشمس طلعت ومحدش مات.'));
end $$;

create function gold.village_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; i int; p jsonb; alive int; r text; k text:=cmd->>'kind'; ph text:=s->>'phase';
 j int:=(cmd->>'target')::int; votes jsonb:=s->'votes'; a jsonb:=s->'actions'; conf jsonb:=s->'confirm'; ts bigint:=gold.ms();
 txt text:=trim(cmd->>'text'); path text; chats jsonb; killer boolean; msg text;
begin
 if expected is distinct from (s->>'rev')::bigint then raise exception 'stale';end if;
 if ph not in ('DISCUSSION','NIGHT','VOTING','over') then raise exception 'illegal';end if;
 select pos-1 into strict i from jsonb_array_elements(ps) with ordinality f(x,pos) where x->>'uid'=who;
 select count(*) into alive from jsonb_array_elements(ps)x where x->'isAlive'='true';
 p:=ps->i;r:=p->>'role';s:=s||jsonb_build_object('rev',expected+1);
 if ph<>'over' and ts>=(s->>'deadline')::bigint then
  if k is distinct from 'expire' then raise exception 'illegal';end if;
  if ph='DISCUSSION' then return gold.village_phase(s,'VOTING','بدأ التصويت');end if;
  return gold.village_resolve(s);
 end if;
 if k='hostExtendVote' and ph='VOTING' and s->>'moderator'=who and (s->>'bonus')::int<5 then
  return s||jsonb_build_object('deadline',(s->>'deadline')::bigint+60000,'bonus',(s->>'bonus')::int+1,
   'alert',jsonb_build_object('id',ts,'text','المدير زوّد دقيقة للتصويت'));
 end if;
 if ph<>'over' and p->'isAlive'<>'true' then raise exception 'illegal';end if;
 if k in ('chat','gesture') then
  if coalesce(length(txt),0) not between 1 and 180 then raise exception 'illegal';end if;
  path:=case when ph='NIGHT' then 'secret' else 'chats' end;
  if k='gesture' then
   if ph not in ('DISCUSSION','VOTING') or p->'isMuted'<>'true' or p->'usedGesture'='true'
    or txt not in ('أنا بريء والله! 👋','تم إسكاتي لأني كشفت خيطاً! 👀','انتبهوا للتصويت! 🤔') then raise exception 'illegal';end if;
   s:=jsonb_set(s,array['players',i::text,'usedGesture'],'true');
  elsif (ph='NIGHT' and p->>'team'<>'mafia') or (ph<>'over' and p->'isMuted'='true') then raise exception 'illegal';end if;
  chats:=s->path;
  return jsonb_set(s,array[path],(case when jsonb_array_length(chats)>=60 then chats-0 else chats end)||
   jsonb_build_object('sender',p->'name','text',txt,'channel',case when k='gesture' then k when ph='NIGHT' then 'mafia' else 'public' end));
 end if;
 if k in ('nightAction','dayVote') and (jsonb_typeof(cmd->'target') is distinct from 'number' or j< -1 or
   (j>=0 and ps->j->'isAlive' is distinct from 'true'::jsonb)) then raise exception 'illegal';end if;
 if ph='NIGHT' and k='nightAction' and not a?i::text then
  killer:=r in ('boss','mafia') or (r='silencer' and not gold.village_killers(ps));
  if j>=0 and (r in ('seer','villager') or (killer and ps->j->>'team'='mafia') or
    (r='sniper' and (j=i or p->'ammo'='0')) or (not killer and r='silencer' and (j=i or j=(p->>'last')::int))) then raise exception 'illegal';end if;
  a:=a||jsonb_build_object(i,j);
  if j>=0 and p->>'team'='mafia' then
   chats:=s->'secret';
   s:=jsonb_set(s,'{secret}',(case when jsonb_array_length(chats)>=60 then chats-0 else chats end)||
    jsonb_build_object('sender',p->'name','channel','mafia','text',(case when killer then 'اغتيال ' else 'إسكات ' end)||(ps->j->>'name')));
  end if;
  if (select count(*) from jsonb_object_keys(a))=alive then
   s:=s||jsonb_build_object('deadline',least((s->>'deadline')::bigint,greatest(ts+3000,(s->>'started')::bigint+7000)));
  end if;
  return s||jsonb_build_object('actions',a);
 elsif k='revealSeer' and ph in ('DISCUSSION','VOTING') and r='seer' and p->'isRevealedSeer'='false' then
  return gold.village_phase(jsonb_set(s,array['players',i::text,'isRevealedSeer'],'true'),ph,(p->>'name')||' كشف إنه الشيخ! صوته ×٣. بدأ الوقت من جديد.')||jsonb_build_object('bonus',s->'bonus');
 elsif k='skipDiscuss' and ph='DISCUSSION' then
  conf:=case when conf?i::text then conf-i::text else conf||jsonb_build_object(i,true) end;
  if (select count(*) from jsonb_object_keys(conf))>alive/2 then return gold.village_phase(s,'VOTING','الأغلبية اختارت تخطي النقاش');end if;
  return s||jsonb_build_object('confirm',conf);
 elsif ph='VOTING' then
  if k='dayVote' and j<>i and votes->i::text is distinct from to_jsonb(j) then
   if votes?i::text and (select count(*) from jsonb_object_keys(votes))=alive and s->'extended'='false' and (s->>'deadline')::bigint-ts<=60000 then
    s:=s||jsonb_build_object('deadline',(s->>'deadline')::bigint+60000,'extended',true,'alert',jsonb_build_object('id',ts,'text','اتغيّر صوت في آخر دقيقة، زوّدنا دقيقة'));
   end if;
   msg:=(p->>'name')||' صوّت لـ '||case when j=-1 then 'تخطي الإعدام' else ps->j->>'name' end;
   return jsonb_set(s,'{logs}',(case when jsonb_array_length(s->'logs')>=80 then (s->'logs')-0 else s->'logs' end)||jsonb_build_object('text',msg,'time',to_char(now(),'HH24:MI')))||jsonb_build_object('votes',votes||jsonb_build_object(i,j),'confirm','{}'::jsonb);
  elsif k='finishVote' and (select count(*) from jsonb_object_keys(votes))=alive and not conf?i::text then
   conf:=conf||jsonb_build_object(i,true);
   if (select count(*) from jsonb_object_keys(conf))=alive then return gold.village_resolve(s);end if;
   return s||jsonb_build_object('confirm',conf);
  end if;
 end if;
 raise exception 'illegal';
end $$;

create function gold.marsad_other(t text) returns text language sql immutable as $$
 select case t when 'red' then 'blue' else 'red' end
$$;
create function gold.marsad_fold(w text) returns text language sql immutable as $$
 select translate(regexp_replace(w,'[ًٌٍَُِّْٰٕٓٔـ]','','g'),'أإآٱةىؤئ','ااااهيوي')
$$;
create function gold.marsad_stem(w text) returns text language plpgsql immutable as $$
declare x text;
begin
 x:=regexp_replace(w,'^(وال|بال|كال|فال|لل|ال)','');
 if length(x)>=3 then w:=x; end if;
 x:=regexp_replace(w,'(ون|ين|ات|ان|ها|هم|كم|نا|ه|ي)$','');
 return case when length(x)>=3 then x else w end;
end $$;
create function gold.marsad_valid_clue(w text,board jsonb) returns boolean language plpgsql immutable as $$
declare a text:=gold.marsad_fold(w); b text;
begin
 if w is null or length(w)>40 or a collate "C" !~ '^[ء-غف-ي]{2,24}$' then return false; end if;
 for b in select gold.marsad_fold(c->>'word') from jsonb_array_elements(board) c where not (c->>'revealed')::boolean loop
  if strpos(a,b)>0 or strpos(b,a)>0 or strpos(gold.marsad_stem(a),gold.marsad_stem(b))>0
    or strpos(gold.marsad_stem(b),gold.marsad_stem(a))>0 then return false; end if;
 end loop;
 return true;
end $$;

-- Rejection sampling from uniform UUID bytes. Avoid both modulo bias and a
-- predictable SQL random() stream for the private permutation.
create function gold.marsad_pick(n int) returns int language plpgsql volatile as $$
declare x int;
begin
 loop
  x:=get_byte(uuid_send(gen_random_uuid()),0);
  if x < (256/n)*n then return x%n; end if;
 end loop;
end $$;
create function gold.marsad_start(ps jsonb,o jsonb,rev bigint) returns jsonb language plpgsql as $$
declare n int:=jsonb_array_length(ps); t text; job text; board jsonb;
 colors text[]:=array_fill('red'::text,array[8])||array_fill('blue'::text,array[8])||
               array_fill('neutral'::text,array[5])||array['beacon','beacon','beacon','eclipse'];
 j int; tmp text;
begin
 if n not between 4 and 16 or ps @> '[{"bot":true}]' or jsonb_array_length(o) is distinct from n then raise exception 'illegal';end if;
 for i in 0..n-1 loop
  t:=o->i->>0;job:=o->i->>1;
  if coalesce(t,'') not in ('red','blue') or coalesce(job,'') not in ('spymaster','operative') then raise exception 'illegal';end if;
  ps:=jsonb_set(ps,array[i::text],(ps->i)||jsonb_build_object('team',t,'role',job));
 end loop;
 foreach t in array array['red','blue'] loop
  if (select count(*) from jsonb_array_elements(ps)p where p->>'team'=t and p->>'role'='spymaster')<>1 or
   not exists(select from jsonb_array_elements(ps)p where p->>'team'=t and p->>'role'='operative') then raise exception 'illegal';end if;
 end loop;
 for i in reverse 25..2 loop
  j:=1+gold.marsad_pick(i);tmp:=colors[i];colors[i]:=colors[j];colors[j]:=tmp;
 end loop;
 select jsonb_agg(jsonb_build_object('index',i-1,'word',w,'color',null,'revealed',false) order by i) into board
  from (select w,row_number() over(order by gen_random_uuid()) i from unnest(string_to_array($words$قمر شمس نجم كوكب مذنب مجرة فجر غروب سحاب مطر برق رعد ريح ثلج قوس ضباب جبل وادي صحراء جزيرة شلال بحر موج نهر بحيرة شاطئ صخرة كهف بركان رمل لؤلؤ مرجان نخلة غابة صبار وردة شجرة زهرة قطن قمح زيتون تفاح رمان عنب موز بطيخ تين ليمون برتقال تمر عسل ملح فلفل قهوة شاي حليب جبن خبز كعكة سكر نعناع زعفران قرفة جمل حصان فيل زرافة ثعلب أسد نمر ذئب دب أرنب سلحفاة قرد غزال قنفذ دلفين حوت سمكة قرش أخطبوط تمساح صقر نسر حمامة عصفور طاووس بومة بطريق نحلة فراشة نملة عنكبوت تنين سفينة قارب مرساة ميناء طائرة صاروخ قطار سيارة دراجة عجلة جسر طريق نفق شارع مدينة قرية قلعة قصر برج منارة متحف مسرح مدرسة ملعب سوق مطار محطة حديقة فندق مطعم مستشفى مكتبة خيمة منزل باب نافذة سقف جدار كرسي طاولة سرير وسادة سجادة مرآة مصباح شمعة ساعة هاتف حاسوب شاشة لوحة كاميرا مذياع قلم دفتر كتاب رسالة جريدة خريطة بريد طابع صندوق مفتاح قفل حقيبة مظلة حذاء قميص قبعة خاتم تاج سلسلة ذهب فضة ماس عملة سيف درع سهم خوذة جيش ملك أمير فارس جندي بحار طبيب معلم مهندس طباخ رسام شاعر ساحر مهرج شرطي محامي بطل جاسوس ضيف صديق عائلة طفل مسافر عود ناي طبلة وتر لحن أغنية رقصة قصة فيلم صورة لون ظل ضوء صوت سر حلم ضحكة دمعة قلب عين وجه رأس يد قدم جناح ريشة كرة سباق شطرنج لعبة لغز هدية عيد حفلة وقت صيف شتاء ربيع خريف ليل نهار نار ماء هواء تراب زجاج خشب حديد ورق قماش حرير حبل إبرة خيط مطرقة مسمار مغناطيس بوصلة ميزان سلم دلو شبكة خلية بطارية عجين طبق ملعقة سكين كوب زجاجة$words$,' ')) w) x where i<=25;
 t:=case gold.marsad_pick(2) when 0 then 'red' else 'blue' end;
 return jsonb_build_object('players',ps,'rev',rev,'moderator',ps#>>'{0,uid}','phase','playing','stage','giving_clue',
  'board',board,'keycard',colors,'votes','{}'::jsonb,'current_turn',t,'current_clue',null,'deadline',gold.ms()+90000,
  'red_remaining',7,'blue_remaining',7,'log',jsonb_build_array(jsonb_build_object('kind','start','team',t)));
end $$;

create function gold.marsad_view(s jsonb,who text) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; i int; rows jsonb; suggestions jsonb;
begin
 select pos-1 into strict i from jsonb_array_elements(ps) with ordinality f(p,pos) where p->>'uid'=who;
 select jsonb_agg(jsonb_build_object('name',p->'name','team',p->'team','role',p->'role') order by pos)
 into rows from jsonb_array_elements(ps) with ordinality f(p,pos);
 if ps->i->'team'=s->'current_turn' then
  select jsonb_agg(jsonb_build_object('seat',key::int,'card_index',value,'clue_id',s#>'{current_clue,id}'))
  into suggestions from jsonb_each(s->'votes');
 end if;
 return (s-array['keycard','votes','moderator','players'])||jsonb_build_object('players',rows,'me',i,'manager',s->>'moderator'=who,
  'votes',coalesce(suggestions,'[]'))||case when ps->i->>'role'='spymaster' then jsonb_build_object('keycard',s->'keycard') else '{}'::jsonb end;
end $$;

create function gold.marsad_step(s jsonb,who text,expected bigint,cmd jsonb) returns jsonb language plpgsql as $$
declare i int; t text:=s->>'current_turn'; k text:=cmd->>'kind'; ph text:=s->>'stage'; p jsonb; guide boolean; active boolean;
 clue jsonb:=s->'current_clue'; j int:=(cmd->>'index')::int; n int:=(cmd->>'number')::int; w text:=cmd->>'word';
 ts bigint:=gold.ms(); dl bigint:=(s->>'deadline')::bigint; tries int; hits int; c text; side text; remain int; pass boolean:=false;
 ev jsonb:=jsonb_build_object('kind',k,'team',t); history jsonb;
begin
 if expected is distinct from (s->>'rev')::bigint then raise exception 'stale';end if;
 if s->>'phase'<>'playing' then raise exception 'illegal';end if;
 select pos-1,x into strict i,p from jsonb_array_elements(s->'players') with ordinality f(x,pos) where x->>'uid'=who;
 guide:=p->>'role'='spymaster';active:=p->>'team'=t;
 s:=s||jsonb_build_object('rev',expected+1);
 if ts>=dl then
  if k is distinct from 'expire' then raise exception 'illegal';end if;
  ev:=ev||'{"kind":"timeout"}';pass:=true;
 elsif k='clue' and active and guide and ph='giving_clue' then
  if jsonb_typeof(cmd->'word') is distinct from 'string' or jsonb_typeof(cmd->'number') is distinct from 'number'
    or n not between -1 and 9 or not gold.marsad_valid_clue(w,s->'board') then raise exception 'illegal';end if;
  clue:=jsonb_build_object('word',w,'number',n,'left',case when n>0 then n end,'guesses',0,'id',expected+1,'challenged',false);
  ph:='guessing';dl:=ts+120000;ev:=ev||jsonb_build_object('word',w,'number',n);
 elsif k='challenge' and not active and guide and ph='guessing' and clue->'guesses'='0' and clue->'challenged'='false' then
  clue:=clue||jsonb_build_object('challenged',true,'remaining',dl-ts);
  ph:='dispute';dl:=ts+30000;ev:=ev||jsonb_build_object('team',p->'team');
 elsif k in ('withdraw','uphold') and active and guide and ph='dispute' then
  pass:=k='withdraw';ph:='guessing';dl:=ts+(clue->>'remaining')::int;
 elsif active and not guide and ph='guessing' then
  if k='pass' and (clue->>'guesses')::int>0 then pass:=true;
  elsif k in ('vote','guess') and j between 0 and 24 and jsonb_typeof(cmd->'index')='number' and s->'board'->j->'revealed'='false' then
   if k='vote' then return jsonb_set(s,array['votes',i::text],to_jsonb(j));end if;
   c:=s->'keycard'->>j;
   s:=jsonb_set(s,array['board',j::text],(s->'board'->j)||jsonb_build_object('revealed',true,'color',c));
   s:=jsonb_set(s,'{votes}',coalesce((select jsonb_object_agg(key,value) from jsonb_each(s->'votes') where value<>to_jsonb(j)),'{}'));
   tries:=(clue->>'left')::int-(c<>'beacon')::int;
   hits:=coalesce((clue->>'hits')::int,0)+(c=t)::int;
   clue:=clue||jsonb_build_object('left',tries,'hits',hits,'guesses',(clue->>'guesses')::int+1);
   if c<>'neutral' then
    side:=case when c in ('red','blue') then c else t end;
    remain:=(s->>(side||'_remaining'))::int;
    remain:=case when c='eclipse' then least(7,remain+2) else greatest(0,remain-1-(c=t and hits=2)::int) end;
    s:=jsonb_set(s,array[side||'_remaining'],to_jsonb(remain));
    if remain=0 then s:=s||jsonb_build_object('won',side,'phase','over');end if;
   end if;
   pass:=(c<>t and c<>'beacon') or coalesce(tries=0,false);
   ev:=ev||jsonb_build_object('word',s->'board'->j->'word','color',c,'bonus',c=t and hits=2);
  else raise exception 'illegal';end if;
 else raise exception 'illegal';end if;
 if s->>'phase'='over' then ph:=null;dl:=0;
 elsif pass then
  ph:='giving_clue';t:=gold.marsad_other(t);clue:=null;dl:=ts+90000;
  s:=jsonb_set(s,'{votes}','{}');
 end if;
 history:=jsonb_build_array(ev)||(s->'log');
 return s||jsonb_build_object('stage',ph,'current_clue',clue,'current_turn',t,'deadline',dl,'log',history-80);
end $$;

-- Only gamiez_bind (service role) can call this. Keep seat indices stable
-- for queued cards, shared phases and existing table groups.
create function gold.remove_seat(s jsonb,title text,host text,target text) returns jsonb language plpgsql as $$
declare ps jsonb:=s->'players'; i int; w jsonb:=s->'wait'; flip boolean:=title='eqlib7';
 msg text; n int:=jsonb_array_length(ps); starter int:=(s->>'starter')::int;
begin
 if title not in ('eqlib7','phase10','phase20') or s->>'moderator' is distinct from host or host=target
  or s->>'phase' not in ('play','roundEnd') or s->'pending'<>'null' then raise exception 'illegal';end if;
 select pos-1 into i from jsonb_array_elements(ps) with ordinality f(p,pos)
  where p->>'uid'=target and not p?'removed';
 if i is null then raise exception 'illegal';end if;
 msg:='المدير طرد '||(ps->i->>'name')||' · الماتش خارج الترتيب';
 ps:=jsonb_set(ps,array[i::text],(ps->i)||'{"removed":true,"status":"out"}');
 s:=s||jsonb_build_object('players',ps,'unranked',true,'rev',(s->>'rev')::bigint+1);
 if (select count(distinct coalesce(p->>'uk',p->>'uid')) from jsonb_array_elements(ps)p where not p?'removed')<2 then
  return s||'{"phase":"over","aborted":true,"deadline":0,"wait":null,"res":null,"winner":"انتهت القعدة بدون نتيجة"}';
 end if;
 if flip then
  if (s->>'dealer')::int=i then
   for j in 1..n loop
    if not ps->((i+j)%n)?'removed' then s:=jsonb_set(s,'{dealer}',to_jsonb((i+j)%n));exit;end if;
   end loop;
  end if;
  if (w->>'p')::int=i or (w->'targets') @> to_jsonb(i) then
   -- Recompute the interrupted action's legal targets, or discard its
   -- physical card through flip_advance if the actor was removed.
   if w->'card' is not null then
    s:=jsonb_set(s,'{q}',jsonb_build_array(jsonb_build_object('k','act','p',w->'p','card',w->'card'))||(s->'q'));
   end if;
   s:=s||jsonb_build_object('wait',null,'deadline',gold.ms()+500);
  end if;
  return gold.flip_event(s,msg,'turn');
 end if;
 if starter=i then
  for j in 1..n loop
   if not ps->((i+j)%n)?'removed' then s:=jsonb_set(s,'{starter}',to_jsonb((i+j)%n));exit;end if;
  end loop;
 end if;
 if s->>'phase'='play' and (s->>'turn')::int=i then s:=gold.p20_finish(s);end if;
 return gold.p20_notice(s,msg);
end $$;

-- Bind each room to one engine at creation. Reuse the existing consent transaction.
drop function public.gamiez_bind;
drop function public.gamiez_ack;
drop function public.gamiez_pending;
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
   (case when title_key in ('village','marsad') then p->'team'=s->'won' when title_key='domino' then i%jsonb_array_length(s->'score')=(s->>'won')::int when title_key='muamara' then case p->>'role' when 'imposter' then (p->>'alive')::boolean when 'citizen' then s#>>'{info,winner}'='citizens' else s#>>'{info,winner}'='criminals' end when title_key='eqlib7' then p->'total'=s->'top' when title_key in ('phase10','phase20') then (s#>'{res,winners}')?(p->>'uk') when title_key='huroof' then (s->'pts'->>i)::int=best when title_key in ('aila','khalia','dmaghna-wahda') then p->'t'=s->'won' when title_key='atrash' then (p->>'score')::int=best when title_key='gold' then (scores->i->>'total')::int=best else i=(s->>'winner')::int end)::int)
  on conflict(title,uid) do update set played=gold.totals.played+1,wins=gold.totals.wins+excluded.wins,
   name=excluded.name,pending=true;
 end loop;
end $$;

-- Service-only. The Edge verifier derives all identity fields and roster from signed sessions and Firebase.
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
 if s->>'phase'<>'lobby' and not (s->'players' @> jsonb_build_array(jsonb_build_object('uid',firebase_uid,'bot',false)))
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

create or replace function public.gamiez_state(r uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare who text:=gold.identity(r); s jsonb;
begin
 if who is null then raise exception 'not seated'; end if;
 select rooms.s into strict s from gold.rooms rooms where id=r;
 if s->'players' @> jsonb_build_array(jsonb_build_object('uid',who,'removed',true)) then
  return jsonb_build_object('phase','removed','rev',s->'rev');
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r)='domino' then
  return gold.domino_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r)='muamara' then
  return gold.council_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r)='eqlib7' then
  return gold.flip_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r) in ('phase10','phase20') then
  return gold.p20_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r)='village' then
  return gold.village_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r)='marsad' then
  return gold.marsad_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r)='huroof' then
  return gold.letters_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r)='dmaghna-wahda' then
  return gold.dial_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r)='aila' then
  return gold.family_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r)='khalia' then
  return gold.hive_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r)='kelma' then
  return gold.kelma_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r)='atrash' then
  return gold.atrash_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r)='liarsbar' then
  return gold.bar_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if s->>'phase' not in ('lobby','cancelled') and (select title from gold.rooms where id=r)='moon' then
  return gold.moon_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 return gold.project(s,who)||jsonb_build_object('now',gold.ms());
end $$;

create or replace function public.gamiez_move(r uuid,expected bigint,cmd jsonb) returns jsonb
 language plpgsql security definer set search_path='' as $$
declare
 who text:=gold.identity(r); s jsonb; actor int; opts jsonb; m jsonb; k text; deadline bigint;
begin
 if who is null then raise exception 'not seated'; end if;
 select rooms.s into strict s from gold.rooms rooms where id=r for update;
 if s->'players' @> jsonb_build_array(jsonb_build_object('uid',who,'removed',true)) then raise exception 'removed';end if;
 if (select title from gold.rooms where id=r)='domino' then
  s:=gold.domino_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.domino_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if (select title from gold.rooms where id=r)='muamara' then
  s:=gold.council_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.council_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if (select title from gold.rooms where id=r)='eqlib7' then
  s:=gold.flip_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.flip_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if (select title from gold.rooms where id=r) in ('phase10','phase20') then
  s:=gold.p20_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.p20_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if (select title from gold.rooms where id=r)='village' then
  s:=gold.village_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.village_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if (select title from gold.rooms where id=r)='marsad' then
  s:=gold.marsad_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.marsad_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if (select title from gold.rooms where id=r)='huroof' then
  s:=gold.letters_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.letters_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if (select title from gold.rooms where id=r)='dmaghna-wahda' then
  s:=gold.dial_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.dial_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if (select title from gold.rooms where id=r)='aila' then
  s:=gold.family_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.family_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if (select title from gold.rooms where id=r)='khalia' then
  s:=gold.hive_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.hive_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if (select title from gold.rooms where id=r)='kelma' then
  s:=gold.kelma_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.kelma_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if (select title from gold.rooms where id=r)='atrash' then
  s:=gold.atrash_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.atrash_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if (select title from gold.rooms where id=r)='liarsbar' then
  s:=gold.bar_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.bar_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
 if (select title from gold.rooms where id=r)='moon' then
  s:=gold.moon_step(s,who,expected,cmd);
  perform gold.commit_state(r,s);
  return gold.moon_view(s,who)||jsonb_build_object('now',gold.ms());
 end if;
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
create or replace function public.gamiez_open() returns table(instance text) language sql security definer set search_path='' as $$
 select r.instance from gold.rooms r where r.s->>'phase' not in ('cancelled','over')
 and (r.s->>'phase'<>'lobby' or exists(select 1 from gold.links where room=r.id and expires>now()))
$$;
create or replace function public.gamiez_close(instance_key text) returns void language plpgsql security definer set search_path='' as $$
declare r gold.rooms;
begin
 select * into r from gold.rooms where instance=instance_key for update;
 if found and r.s->>'phase' not in ('cancelled','over') then
  perform gold.commit_state(r.id,jsonb_build_object('phase','cancelled','rev',(r.s->>'rev')::bigint+1));
 end if;
end $$;
create or replace function public.gamiez_pending() returns table(title text,uid text,name text,played bigint,wins bigint) language sql security definer set search_path='' as $$
 select t.title,t.uid,t.name,t.played,t.wins from gold.totals t where pending order by t.uid limit 50
$$;
create or replace function public.gamiez_ack(player text,version bigint,title_key text default 'gold') returns void language sql security definer set search_path='' as $$
 update gold.totals set pending=false where title=title_key and uid=player and played=version
$$;
revoke execute on all functions in schema gold from public,anon,authenticated;
grant execute on function gold.identity(uuid) to authenticated;
revoke execute on function public.gamiez_bind,public.gamiez_open,public.gamiez_close,public.gamiez_pending,public.gamiez_ack,public.gamiez_state,public.gamiez_move from anon,authenticated,public;
grant execute on function public.gamiez_bind,public.gamiez_open,public.gamiez_close,public.gamiez_pending,public.gamiez_ack to service_role;
grant execute on function public.gamiez_state,public.gamiez_move to authenticated;
commit;
