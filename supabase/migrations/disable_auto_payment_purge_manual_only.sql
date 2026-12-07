-- ============================================================
-- 收费清数据：禁止自动/定时删除；仅管理员手动清业务数据
-- ============================================================
-- 背景（2026-12-07）：开发与生产同一环境，禁止「开关打开后自动删 /
--   宽限到期批删 / 停用即自清」。改为管理台选用户 → 强确认 → 手动清。
--
-- 覆盖：
--   1) 加固 purge_user_business_data（缺表跳过；不删 auth.users）
--   2) 新增 admin_manual_purge_user_data（仅 service_role）
--   3) 自动路径 RPC 一律 no-op（即使旧客户端仍调用也不清数据）
--   4) 若曾挂 payment-purge-daily cron，卸载
-- ============================================================

-- ---------- 共用删除清单：仅业务表；Auth 账号保留 ----------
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

  -- 缺表（未 apply schema 片段）时跳过，避免整段失败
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

  -- 重置业务偏好；保留 payment_choice / 协议时间；不删 user_metadata 行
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

revoke all on function public.purge_user_business_data(uuid) from public;
revoke all on function public.purge_user_business_data(uuid) from anon;
revoke all on function public.purge_user_business_data(uuid) from authenticated;
grant execute on function public.purge_user_business_data(uuid) to service_role;

-- ---------- 管理员手动清：不依赖总开关；不清 Auth；不放开 RLS ----------
create or replace function public.admin_manual_purge_user_data(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_exists boolean := false;
begin
  if p_user_id is null then
    raise exception 'p_user_id required';
  end if;

  select exists(select 1 from auth.users where id = p_user_id) into v_exists;
  if not v_exists then
    return jsonb_build_object('ok', false, 'error', 'user_not_found');
  end if;

  perform public.purge_user_business_data(p_user_id);

  -- 写入 purge 戳，便于扩展侧识别「云端业务已空」；保留 is_paid / Stripe 字段
  if to_regclass('public.user_billing') is not null then
    insert into public.user_billing (user_id)
    values (p_user_id)
    on conflict (user_id) do nothing;

    update public.user_billing
    set
      deactivate_purged_at = coalesce(deactivate_purged_at, now()),
      unpaid_purged_at = coalesce(unpaid_purged_at, now()),
      unpaid_grace_expires_at = null,
      pay_phase_started_at = null,
      updated_at = now()
    where user_id = p_user_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'user_id', p_user_id,
    'auth_user_deleted', false,
    'purged_at', now()
  );
end;
$function$;

revoke all on function public.admin_manual_purge_user_data(uuid) from public;
revoke all on function public.admin_manual_purge_user_data(uuid) from anon;
revoke all on function public.admin_manual_purge_user_data(uuid) from authenticated;
grant execute on function public.admin_manual_purge_user_data(uuid) to service_role;

-- ---------- 自动路径一律禁用（旧客户端 / 旧 cron / 误 apply 也不清）----------
create or replace function public.purge_deactivated_user_data(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  -- 已禁用：停用即自动清不再执行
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
  -- 已禁用：登录用户不可再自触发 purge
  return false;
end;
$function$;

revoke all on function public.try_purge_own_deactivated() from public;
revoke all on function public.try_purge_own_deactivated() from anon;
revoke all on function public.try_purge_own_deactivated() from authenticated;
-- 保留 authenticated 可调用以免旧客户端 404；恒返回 false
grant execute on function public.try_purge_own_deactivated() to authenticated;

create or replace function public.ensure_own_unpaid_grace()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  -- 已禁用：不再自动起算宽限（宽限批删的前置）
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
  -- 已禁用：宽限到期不清数据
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
  -- 已禁用：每日批处理不再删任何用户数据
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
  -- 已禁用：开关翻 ON 不再批量打宽限戳
  return 0;
end;
$function$;

revoke all on function public.stamp_unpaid_grace_for_pay_phase(integer) from public;
revoke all on function public.stamp_unpaid_grace_for_pay_phase(integer) from anon;
revoke all on function public.stamp_unpaid_grace_for_pay_phase(integer) from authenticated;
grant execute on function public.stamp_unpaid_grace_for_pay_phase(integer) to service_role;

-- ---------- 卸载可能存在的自动清 cron（幂等）----------
do $$
begin
  if exists (
    select 1
    from pg_extension
    where extname = 'pg_cron'
  ) and to_regclass('cron.job') is not null then
    begin
      perform cron.unschedule(j.jobid)
      from cron.job j
      where j.jobname = 'payment-purge-daily'
         or j.command ilike '%run_payment_purge_daily%'
         or j.command ilike '%purge_unpaid_expired%'
         or j.command ilike '%purge_deactivated_user_data%'
         or j.command ilike '%stamp_unpaid_grace_for_pay_phase%';
    exception
      when others then
        raise notice 'cron unschedule skipped: %', sqlerrm;
    end;
  end if;
end $$;
