-- Apply once after disable_auto_payment_purge_manual_only. No backfill or scheduled jobs.
begin;
set local lock_timeout = '2s';
create schema sfql_ops;
revoke all on schema sfql_ops from public, anon, authenticated;
create table sfql_ops.release (
  revision bigint generated always as identity primary key,
  config jsonb not null, actor uuid, published_at timestamptz not null default now()
);
insert into sfql_ops.release(config) values
('{"mode":"free","planned":"2027-01-01T00:00:00+08:00","days":7,"survey":1,"early":false,"messages":{},"agreement":0,"required":false,"contact":"llluchy@outlook.com","reminders":[30,7,1]}');
create table sfql_ops.preview (
  uid uuid primary key, config jsonb not null, expires timestamptz not null
);
create table sfql_ops.responses (
  uid uuid, kind text, version int, answer text not null,
  answered_at timestamptz not null default now(), primary key(uid,kind,version)
);
create table sfql_ops.audit (
  id bigint generated always as identity primary key,
  actor uuid, uid uuid, action text not null, detail jsonb, happened_at timestamptz default now()
);
create table sfql_ops.events (
  event_id text primary key, intent text not null, session_id text, uid uuid not null, kind text not null,
  amount bigint, currency text, live boolean not null, happened_at timestamptz not null
);
create index on sfql_ops.events(uid,happened_at);
create table sfql_ops.checkout_hold(uid uuid primary key, until_at timestamptz not null);

-- A date in a survey never activates billing. The first activation and deadline
-- survive later text edits. Only administrators can change mode.
create function sfql_ops.snapshot(u uuid, simulate boolean) returns jsonb
language plpgsql stable set search_path='' as $$
declare
 r sfql_ops.release; c jsonb; test jsonb; b public.user_billing;
 started timestamptz; deadline timestamptz; registered timestamptz;
 clock_at timestamptz:=now(); paid boolean; state text; choice text; accepted boolean;
begin
 select * into r from sfql_ops.release order by revision desc limit 1;
 c:=r.config;
 select created_at into registered from auth.users where id=u;
 if registered is null then raise exception 'unknown_user'; end if;
 select * into b from public.user_billing where user_id=u;
 if simulate then
   select config into test from sfql_ops.preview where uid=u and expires>now();
 end if;
 if test is not null then
   clock_at:=(test->>'now')::timestamptz;
   registered:=clock_at-interval '10 years';
   c:=c||jsonb_build_object('mode',test->>'mode','planned',test->>'start','start',test->>'start','days',test->'days');
 end if;
 paid:=case when test is not null then (test->>'paid')::boolean
   else coalesce(b.is_paid and b.stripe_checkout_session_id like 'cs\_live\_%',false) end;
 if c->>'mode' in ('paid','scheduled') then started:=(c->>'start')::timestamptz; end if;
 if started is not null then deadline:=started+(c->>'days')::int*interval '24 hours'; end if;
 select answer into choice from sfql_ops.responses where uid=u and kind='survey' and version=(c->>'survey')::int;
 select exists(select 1 from sfql_ops.responses where uid=u and kind='agreement'
    and version=(c->>'agreement')::int) into accepted;
 state:=case
   when paid then 'paid'
   when test is null and (b.unpaid_purged_at is not null or b.deactivate_purged_at is not null) then 'cleared'
   when started is null or clock_at<started then c->>'mode'
   when registered>=started then 'new'
   when clock_at<deadline then 'frozen'
   else 'expired' end;
 return jsonb_build_object('revision',r.revision,'config',c,'state',state,'paid',paid,
  'deactivatePurgedAt',b.deactivate_purged_at,'unpaidPurgedAt',b.unpaid_purged_at,
  'uid',u,'preview',test is not null,'now',clock_at,'start',started,'deadline',deadline,
  'choice',choice,'accepted',accepted,'needsAgreement',(c->>'required')::boolean and not accepted and test is null,
  'canPay',test is null and not paid and (state in ('new','frozen','expired')
    or (state in ('scheduled','survey') and (c->>'early')::boolean)));
end $$;

create function public.sfql_status() returns jsonb language sql stable security definer
set search_path='' as $$ select sfql_ops.snapshot(auth.uid(),true) $$;

create function public.sfql_respond(kind text, answer text, revision bigint) returns void
language plpgsql security definer set search_path='' as $$
declare s jsonb:=sfql_ops.snapshot(auth.uid(),true); v int;
begin
 if revision is distinct from (s->>'revision')::bigint or (s->>'preview')::boolean then raise exception 'refresh_required'; end if;
 if kind='survey' and answer in ('continue','deactivate') and s->>'state' in ('survey','scheduled') then
   v:=(s#>>'{config,survey}')::int;
   insert into sfql_ops.responses values(auth.uid(),kind,v,answer,now())
    on conflict on constraint responses_pkey do update set answer=excluded.answer,answered_at=now();
 elsif kind='agreement' and answer in ('zh-CN','en','ja') and (s#>>'{config,agreement}')::int>0 then
   v:=(s#>>'{config,agreement}')::int;
   insert into sfql_ops.responses values(auth.uid(),kind,v,answer,now()) on conflict do nothing;
 else raise exception 'invalid_response'; end if;
end $$;

-- Serialize opening Checkout with manual cleanup. Never extend a paid entitlement here.
create function public.sfql_begin_checkout() returns boolean language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid();
begin
 perform pg_advisory_xact_lock(hashtextextended(u::text,1));
 if not (sfql_ops.snapshot(u,true)->>'canPay')::boolean then return false; end if;
 insert into sfql_ops.checkout_hold values(u,now()+interval '26 hours')
 on conflict(uid) do update set until_at=excluded.until_at;
 return true;
end $$;

create function public.sfql_guest_gate() returns boolean language sql stable security definer
set search_path='' as $$
 select (config->>'required')::boolean or coalesce((config->>'start')::timestamptz<=now(),false)
 from sfql_ops.release order by revision desc limit 1
$$;
revoke all on function public.sfql_guest_gate() from public;
grant execute on function public.sfql_guest_gate() to authenticated,anon;

-- Record and apply each verified Stripe event in one transaction. A refund
-- belongs to its payment intent, even when delivered after a repurchase.
create function public.sfql_payment_event(e jsonb) returns boolean language plpgsql
 security definer set search_path='' as $$
declare
 u uuid:=(e->>'uid')::uuid; pi text:=e->>'intent'; sid text:=e->>'session';
 op text:=e->>'kind'; real_payment boolean:=(e->>'live')::boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended(u::text,1));
 insert into sfql_ops.events values(e->>'id',pi,sid,u,op,(e->>'amount')::bigint,e->>'currency',
   real_payment,to_timestamp((e->>'created')::bigint)) on conflict do nothing;
 if not found or not real_payment then return false; end if;
 if op='checkout.session.completed' then
   if sid is null or sid not like 'cs\_live\_%' or (e->>'amount')::int is distinct from 500
      or e->>'currency' is distinct from 'cny' then raise exception 'invalid_checkout'; end if;
   if exists(select 1 from sfql_ops.events where intent=pi and live and kind<>op) then return false; end if;
   update public.user_billing set is_paid=false,paid_at=null
     where user_id=u and is_paid and stripe_checkout_session_id like 'cs\_test\_%';
   return public.claim_payment_from_stripe(u,sid,e->>'customer');
 end if;
 if exists(select 1 from public.user_billing b join sfql_ops.events a on a.uid=b.user_id
     where b.user_id=u and a.intent=pi and a.live and a.kind='checkout.session.completed'
     and b.stripe_checkout_session_id=a.session_id) then
   return public.revoke_payment_from_stripe(u,e->>'refund');
 end if;
 return false;
end $$;

create function public.sfql_admin(actor uuid, action text, payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 u uuid:=nullif(payload->>'uid','')::uuid; r sfql_ops.release; c jsonb:=payload->'config';
 result jsonb; s jsonb; b public.user_billing; started timestamptz; lang text;
begin
 if actor is null then raise exception 'actor_required'; end if;
 perform pg_advisory_xact_lock(785113);
 select * into r from sfql_ops.release order by revision desc limit 1;
 if action='settings' then
   return to_jsonb(r)||jsonb_build_object('audit',(select jsonb_agg(a) from
    (select z.actor,z.uid,z.action as operation,z.happened_at from sfql_ops.audit z order by id desc limit 30) a),
    'stats',(select jsonb_build_object('users',count(*),'paid',count(*) filter(where is_paid and stripe_checkout_session_id like 'cs\_live\_%')) from public.user_billing),
    'survey',(select jsonb_object_agg(answer,total) from (select answer,count(*) total from sfql_ops.responses
      where kind='survey' and version=(r.config->>'survey')::int group by answer) q));
 elsif action='publish' then
   if (payload->>'revision')::bigint is distinct from r.revision then raise exception 'stale_revision'; end if;
   if not coalesce(c->>'mode' in ('free','survey','scheduled','paid') and (c->>'days')::int between 1 and 365
      and (c->>'survey')::int >= (r.config->>'survey')::int and (c->>'agreement')::int >= (r.config->>'agreement')::int
      and isfinite((c->>'planned')::timestamptz) and jsonb_typeof(c->'messages')='object'
      and jsonb_typeof(c->'early')='boolean' and jsonb_typeof(c->'required')='boolean'
      and jsonb_typeof(c->'reminders')='array' and length(c::text)<50000
      and c->>'contact' ~ '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+[.][A-Za-z]+$',false)
      then raise exception 'invalid_config'; end if;
   if exists(select 1 from jsonb_array_elements(c->'reminders') d
      where jsonb_typeof(d)<>'number' or d::text !~ '^[1-9][0-9]{0,3}$') then raise exception 'invalid_reminders'; end if;
   foreach lang in array array['zh-CN','en','ja'] loop
     if c->'messages' ? lang then
       if jsonb_typeof(c#>array['messages',lang])<>'object' or exists(
         select 1 from jsonb_each(c#>array['messages',lang]) where jsonb_typeof(value)<>'string')
         then raise exception 'invalid_text'; end if;
     end if;
     if (c->>'required')::boolean and ((c->>'agreement')::int<1 or coalesce(trim(c#>>array['messages',lang,'agreement']),'')='') then raise exception 'agreement_missing'; end if;
     if (c->>'agreement')::int=(r.config->>'agreement')::int and (c#>>array['messages',lang,'agreement']) is distinct from
       (r.config#>>array['messages',lang,'agreement']) then raise exception 'increment_agreement_version'; end if;
   end loop;
   if c->>'mode' in ('scheduled','paid') and (r.config->>'start')::timestamptz<=now()
     and (c->>'planned')::timestamptz is distinct from (r.config->>'planned')::timestamptz
     then raise exception 'already_activated'; end if;
   c:=c-'start';
   if c->>'mode' in ('paid','scheduled') then
     if r.config->>'start' is not null and (r.config->>'start')::timestamptz<=now() then
       started:=(r.config->>'start')::timestamptz;
       if (c->>'days')::int<(r.config->>'days')::int then raise exception 'cannot_shorten'; end if;
     elsif c->>'mode'='paid' then started:=now();
     else
       started:=(c->>'planned')::timestamptz;
       if started<=now() then raise exception 'future_date_required'; end if;
     end if;
     c:=c||jsonb_build_object('start',started);
   end if;
   insert into sfql_ops.release(config,actor) values(c,actor) returning revision into r.revision;
   result:=jsonb_build_object('revision',r.revision);
 elsif action='preview' then
   if not coalesce(c->>'mode' in ('free','survey','paid','scheduled') and (c->>'days')::int between 1 and 365
      and isfinite((c->>'start')::timestamptz) and isfinite((c->>'now')::timestamptz)
      and jsonb_typeof(c->'paid')='boolean',false) then raise exception 'invalid_preview'; end if;
   if u is distinct from actor then raise exception 'self_only'; end if;
   insert into sfql_ops.preview values(u,c,now()+interval '1 hour')
    on conflict(uid) do update set config=excluded.config,expires=excluded.expires;
 elsif action='end_preview' then
   delete from sfql_ops.preview where uid=u and uid=actor;
 elsif action='statuses' then
   return (select jsonb_object_agg(k, jsonb_build_object('state',v->'state','choice',v->'choice','deadline',v->'deadline'))
    from (select k,sfql_ops.snapshot(k::uuid,false) as v from jsonb_array_elements_text(payload->'ids') k) list);
 elsif action='detail' then
   s:=sfql_ops.snapshot(u,false);
   return jsonb_build_object('state',s->'state','choice',s->'choice','deadline',s->'deadline',
    'accepted',s->'accepted','preview',(sfql_ops.snapshot(u,true)->'preview'),
    'pending',exists(select 1 from sfql_ops.checkout_hold h where h.uid=u and h.until_at>now()),
    'environments',(select count(*) from public.environments where user_id=u),
    'groups',(select count(*) from public.groups where user_id=u),
    'shares',(select count(*) from public.env_shares where owner_user_id=u),
    'queries',(select count(*) from public.saved_soql_queries where user_id=u),
    'logs',(select count(*) from public.login_logs where user_id=u),
    'history',(select jsonb_agg(e order by happened_at desc) from sfql_ops.events e where e.uid=u),
    'agreements',(select jsonb_agg(a) from sfql_ops.responses a where a.uid=u and kind='agreement'));
 elsif action='cleanup' then
   perform pg_advisory_xact_lock(hashtextextended(u::text,1));
   select * into strict b from public.user_billing where user_id=u for update;
   s:=sfql_ops.snapshot(u,false);
   if b.is_paid or s->>'state' is distinct from 'expired' or (sfql_ops.snapshot(u,true)->>'preview')::boolean
    or exists(select 1 from sfql_ops.checkout_hold h where h.uid=u and h.until_at>now())
    or exists(select 1 from sfql_ops.events e where e.uid=u and e.live and e.kind='checkout.session.completed')
    or payload->>'confirm_phrase' is distinct from 'DELETE'
    or not exists(select 1 from auth.users where id=u and lower(email)=lower(trim(payload->>'confirm_email')))
    then raise exception 'protected_account'; end if;
   result:=public.admin_manual_purge_user_data(u);
   if result->>'ok' is distinct from 'true' then raise exception 'cleanup_failed'; end if;
   delete from sfql_ops.responses a where a.uid=u and a.kind='survey';
 else raise exception 'invalid_action'; end if;
 insert into sfql_ops.audit(actor,uid,action,detail) values(actor,u,action,result);
 return coalesce(result,'{"ok":true}');
end $$;

revoke all on function public.sfql_status(), public.sfql_respond(text,text,bigint),public.sfql_begin_checkout(),
 public.sfql_payment_event(jsonb),public.sfql_admin(uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.sfql_status(), public.sfql_respond(text,text,bigint),public.sfql_begin_checkout() to authenticated;
grant execute on function public.sfql_admin(uuid,text,jsonb),public.sfql_payment_event(jsonb) to service_role;
commit;
