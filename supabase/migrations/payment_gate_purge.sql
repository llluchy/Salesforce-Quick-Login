-- ============================================================
-- 收费门 + 业务表 RLS（workstream 4）
-- ============================================================
-- 依赖（sibling PR，线上需先或同批 apply）：
--   - public.app_config（payment_master）
--   - public.user_metadata.payment_choice / payment_choice_at
--   - public.user_billing（is_paid、宽限与 purge 时间戳）
--
-- 冲突说明：若 sibling 迁移已创建同名对象，本文件用 IF NOT EXISTS /
--   OR REPLACE；合并时以「功能等价」为准手工去重。
--
-- ★ 2026-12-07：自动/定时清数据已废弃。路径 A/B、每日批、宽限打戳
--   在本文件中保留为 no-op，真正清数据仅走
--   admin_manual_purge_user_data（见 disable_auto_payment_purge_manual_only.sql）。
--   禁止再挂 payment-purge-daily cron。
-- ============================================================

-- ---------- 依赖桩（幂等；sibling 已建则跳过）----------
create table if not exists public.app_config (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz null default now(),
  updated_by uuid null references auth.users (id)
);

alter table public.app_config enable row level security;

drop policy if exists "app_config_select_all" on public.app_config;
create policy "app_config_select_all" on public.app_config
  as PERMISSIVE for SELECT to anon, authenticated
  using (true);
-- 无 INSERT/UPDATE/DELETE 策略：仅 service_role / Dashboard 可写

insert into public.app_config (key, value)
values ('payment_master', '{"enabled": false}'::jsonb)
on conflict (key) do nothing;

alter table public.user_metadata
  add column if not exists payment_choice text null,
  add column if not exists payment_choice_at timestamptz null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'user_metadata_payment_choice_check'
  ) then
    alter table public.user_metadata
      add constraint user_metadata_payment_choice_check
      check (payment_choice is null or payment_choice in ('continue', 'deactivate'));
  end if;
end $$;

create table if not exists public.user_billing (
  user_id uuid primary key references auth.users (id) on delete cascade,
  is_paid boolean not null default false,
  paid_at timestamptz null,
  stripe_customer_id text null,
  stripe_checkout_session_id text null,
  deactivate_purged_at timestamptz null,
  pay_phase_started_at timestamptz null,
  unpaid_grace_expires_at timestamptz null,
  unpaid_purged_at timestamptz null,
  created_at timestamptz null default now(),
  updated_at timestamptz null default now()
);

alter table public.user_billing enable row level security;

drop policy if exists "user_billing_select_own" on public.user_billing;
create policy "user_billing_select_own" on public.user_billing
  as PERMISSIVE for SELECT to authenticated
  using (auth.uid() = user_id);
-- 用户无 INSERT/UPDATE：Webhook / 批处理 / 触发器用 service_role

-- ---------- 辅助：总开关是否 ON ----------
create or replace function public.is_payment_master_enabled()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select coalesce(
    (select (value->>'enabled')::boolean
     from public.app_config
     where key = 'payment_master'),
    false
  );
$function$;

-- 显式收回 named role（Supabase CREATE 时 ALTER DEFAULT PRIVILEGES 会授给 anon/authenticated）
revoke all on function public.is_payment_master_enabled() from public;
revoke all on function public.is_payment_master_enabled() from anon;
revoke all on function public.is_payment_master_enabled() from authenticated;
grant execute on function public.is_payment_master_enabled() to anon, authenticated, service_role;

-- ---------- 辅助：当前用户是否已付费（收费阶段业务表 RLS）----------
create or replace function public.payment_business_access_allowed()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select case
    when not public.is_payment_master_enabled() then true
    when auth.uid() is null then false
    when exists (
      select 1 from public.user_billing b
      where b.user_id = auth.uid() and b.is_paid = true
    ) then true
    else false
  end;
$function$;

revoke all on function public.payment_business_access_allowed() from public;
revoke all on function public.payment_business_access_allowed() from anon;
revoke all on function public.payment_business_access_allowed() from authenticated;
grant execute on function public.payment_business_access_allowed() to authenticated, service_role;

-- ---------- 共用删除清单（仅手动清调用；见 admin_manual_purge_user_data）----------
create or replace function public.purge_user_business_data(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if p_user_id is null then
    raise exception 'p_user_id required';
  end if;

  if to_regclass('public.environments') is not null then
    delete from public.environments where user_id = p_user_id;
  end if;
  if to_regclass('public.groups') is not null then
    delete from public.groups where user_id = p_user_id;
  end if;
  if to_regclass('public.env_shares') is not null then
    delete from public.env_shares where owner_user_id = p_user_id;
  end if;
  if to_regclass('public.saved_soql_queries') is not null then
    delete from public.saved_soql_queries where user_id = p_user_id;
  end if;
  if to_regclass('public.login_logs') is not null then
    delete from public.login_logs where user_id = p_user_id;
  end if;
  if to_regclass('public.user_secrets') is not null then
    delete from public.user_secrets where user_id = p_user_id;
  end if;

  if to_regclass('public.user_metadata') is not null then
    update public.user_metadata
    set
      show_tool_float = true,
      ui_locale = 'system',
      updated_at = now()
    where user_id = p_user_id;
  end if;
end;
$function$;

-- service_role only：禁止 anon/authenticated 经 REST RPC 跨用户清数据
revoke all on function public.purge_user_business_data(uuid) from public;
revoke all on function public.purge_user_business_data(uuid) from anon;
revoke all on function public.purge_user_business_data(uuid) from authenticated;
grant execute on function public.purge_user_business_data(uuid) to service_role;

-- ---------- 自动路径（已禁用 no-op；清数据仅管理员手动）----------
create or replace function public.purge_deactivated_user_data(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  return false;
end;
$function$;

revoke all on function public.purge_deactivated_user_data(uuid) from public;
revoke all on function public.purge_deactivated_user_data(uuid) from anon;
revoke all on function public.purge_deactivated_user_data(uuid) from authenticated;
grant execute on function public.purge_deactivated_user_data(uuid) to service_role;

create or replace function public.try_purge_own_deactivated()
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  return false;
end;
$function$;

revoke all on function public.try_purge_own_deactivated() from public;
revoke all on function public.try_purge_own_deactivated() from anon;
revoke all on function public.try_purge_own_deactivated() from authenticated;
grant execute on function public.try_purge_own_deactivated() to authenticated;

create or replace function public.ensure_own_unpaid_grace()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  return jsonb_build_object('ok', false, 'reason', 'auto_purge_disabled');
end;
$function$;

revoke all on function public.ensure_own_unpaid_grace() from public;
revoke all on function public.ensure_own_unpaid_grace() from anon;
revoke all on function public.ensure_own_unpaid_grace() from authenticated;
grant execute on function public.ensure_own_unpaid_grace() to authenticated;

create or replace function public.purge_unpaid_expired_user_data(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  return false;
end;
$function$;

revoke all on function public.purge_unpaid_expired_user_data(uuid) from public;
revoke all on function public.purge_unpaid_expired_user_data(uuid) from anon;
revoke all on function public.purge_unpaid_expired_user_data(uuid) from authenticated;
grant execute on function public.purge_unpaid_expired_user_data(uuid) to service_role;

create or replace function public.run_payment_purge_daily(p_limit integer default 500)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  return jsonb_build_object(
    'ok', true,
    'skipped', true,
    'reason', 'auto_purge_disabled',
    'deactivate_purged', 0,
    'unpaid_purged', 0
  );
end;
$function$;

revoke all on function public.run_payment_purge_daily(integer) from public;
revoke all on function public.run_payment_purge_daily(integer) from anon;
revoke all on function public.run_payment_purge_daily(integer) from authenticated;
grant execute on function public.run_payment_purge_daily(integer) to service_role;

create or replace function public.stamp_unpaid_grace_for_pay_phase(p_limit integer default 5000)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  return 0;
end;
$function$;

revoke all on function public.stamp_unpaid_grace_for_pay_phase(integer) from public;
revoke all on function public.stamp_unpaid_grace_for_pay_phase(integer) from anon;
revoke all on function public.stamp_unpaid_grace_for_pay_phase(integer) from authenticated;
grant execute on function public.stamp_unpaid_grace_for_pay_phase(integer) to service_role;

-- ---------- RLS 收紧：业务表在收费阶段要求 is_paid ----------
-- environments
drop policy if exists "env_delete" on public.environments;
drop policy if exists "env_insert" on public.environments;
drop policy if exists "env_select" on public.environments;
drop policy if exists "env_update" on public.environments;
create policy "env_delete" on public.environments
  as PERMISSIVE for DELETE to public
  using (auth.uid() = user_id and public.payment_business_access_allowed());
create policy "env_insert" on public.environments
  as PERMISSIVE for INSERT to public
  with check (auth.uid() = user_id and public.payment_business_access_allowed());
create policy "env_select" on public.environments
  as PERMISSIVE for SELECT to public
  using (auth.uid() = user_id and public.payment_business_access_allowed());
create policy "env_update" on public.environments
  as PERMISSIVE for UPDATE to public
  using (auth.uid() = user_id and public.payment_business_access_allowed())
  with check (auth.uid() = user_id and public.payment_business_access_allowed());

-- groups
drop policy if exists "grp_delete" on public.groups;
drop policy if exists "grp_insert" on public.groups;
drop policy if exists "grp_select" on public.groups;
drop policy if exists "grp_update" on public.groups;
create policy "grp_delete" on public.groups
  as PERMISSIVE for DELETE to public
  using (auth.uid() = user_id and public.payment_business_access_allowed());
create policy "grp_insert" on public.groups
  as PERMISSIVE for INSERT to public
  with check (auth.uid() = user_id and public.payment_business_access_allowed());
create policy "grp_select" on public.groups
  as PERMISSIVE for SELECT to public
  using (auth.uid() = user_id and public.payment_business_access_allowed());
create policy "grp_update" on public.groups
  as PERMISSIVE for UPDATE to public
  using (auth.uid() = user_id and public.payment_business_access_allowed())
  with check (auth.uid() = user_id and public.payment_business_access_allowed());

-- env_shares
drop policy if exists "用户管理自己创建的分享" on public.env_shares;
create policy "用户管理自己创建的分享" on public.env_shares
  as PERMISSIVE for ALL to public
  using (auth.uid() = owner_user_id and public.payment_business_access_allowed())
  with check (auth.uid() = owner_user_id and public.payment_business_access_allowed());

-- saved_soql_queries
drop policy if exists "saved_soql_select" on public.saved_soql_queries;
drop policy if exists "saved_soql_insert" on public.saved_soql_queries;
drop policy if exists "saved_soql_update" on public.saved_soql_queries;
drop policy if exists "saved_soql_delete" on public.saved_soql_queries;
create policy "saved_soql_select" on public.saved_soql_queries
  as PERMISSIVE for SELECT to authenticated
  using (auth.uid() = user_id and public.payment_business_access_allowed());
create policy "saved_soql_insert" on public.saved_soql_queries
  as PERMISSIVE for INSERT to authenticated
  with check (auth.uid() = user_id and public.payment_business_access_allowed());
create policy "saved_soql_update" on public.saved_soql_queries
  as PERMISSIVE for UPDATE to authenticated
  using (auth.uid() = user_id and public.payment_business_access_allowed())
  with check (auth.uid() = user_id and public.payment_business_access_allowed());
create policy "saved_soql_delete" on public.saved_soql_queries
  as PERMISSIVE for DELETE to authenticated
  using (auth.uid() = user_id and public.payment_business_access_allowed());

-- ============================================================
-- 线上 apply 步骤
-- ============================================================
-- 1) 执行本文件（收费门 RLS）+ disable_auto_payment_purge_manual_only.sql。
-- 2) 确认 app_config / user_billing / payment_choice 已存在。
-- 3) 禁止挂 payment-purge-daily 或任何自动清数据 cron。
-- 4) 清数据仅通过管理台 / admin-console → admin_manual_purge_user_data。
-- ============================================================
