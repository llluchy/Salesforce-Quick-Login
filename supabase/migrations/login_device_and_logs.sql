-- ============================================================
-- 登录设备信息 + 登录日志（SQL-63）
-- ============================================================
-- 作用：
--   1) user_secrets 追加最近一次登录的可读设备快照（电脑/浏览器/IP/UA/时间）
--   2) 新建 login_logs：每次登录/解锁/即时注册写一条审计行
--   3) RLS：本人可读、本人可插入；无客户端 UPDATE/DELETE
--   4) purge_user_business_data 一并清理 login_logs
--
-- 说明：仓库备份 + 可 apply 的迁移。
-- ============================================================

-- ---------- user_secrets：最近登录设备快照 ----------
alter table public.user_secrets
  add column if not exists last_login_at timestamp with time zone null;

alter table public.user_secrets
  add column if not exists last_login_device text null;

alter table public.user_secrets
  add column if not exists last_login_browser text null;

alter table public.user_secrets
  add column if not exists last_login_ip text null;

alter table public.user_secrets
  add column if not exists last_login_user_agent text null;

comment on column public.user_secrets.last_login_at is '最近一次扩展账号登录/解锁成功时间';
comment on column public.user_secrets.last_login_device is '最近登录电脑/系统可读名（如 Windows 10/11、macOS）';
comment on column public.user_secrets.last_login_browser is '最近登录浏览器可读名（如 Chrome 120）';
comment on column public.user_secrets.last_login_ip is '最近登录公网 IP（客户端查询，可空）';
comment on column public.user_secrets.last_login_user_agent is '最近登录完整 User-Agent';

-- ---------- login_logs：登录审计 ----------
create table if not exists public.login_logs (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null,
  logged_at timestamp with time zone not null default now(),
  device text null,
  browser text null,
  ip text null,
  user_agent text null,
  -- device_code：历史兼容列；新逻辑不再写入（见 deprecate_device_code.sql）
  device_code text null,
  event_type text not null default 'login'::text,
  constraint login_logs_pkey primary key (id),
  constraint login_logs_user_id_fkey foreign key (user_id) references auth.users (id) on delete cascade,
  constraint login_logs_event_type_check check (
    event_type = any (array['login'::text, 'unlock'::text, 'signup'::text])
  )
);

create index if not exists login_logs_user_id_logged_at_idx
  on public.login_logs (user_id, logged_at desc);

comment on table public.login_logs is '扩展账号登录/解锁审计；仅本人可读，客户端插入';

alter table public.login_logs enable row level security;

drop policy if exists "login_logs_select_own" on public.login_logs;
create policy "login_logs_select_own" on public.login_logs
  as permissive for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "login_logs_insert_own" on public.login_logs;
create policy "login_logs_insert_own" on public.login_logs
  as permissive for insert to authenticated
  with check ((select auth.uid()) = user_id);

-- 表级授权：可读可插；禁止客户端改删（审计）
revoke all on table public.login_logs from public;
revoke all on table public.login_logs from anon;
grant select, insert on table public.login_logs to authenticated;
grant all on table public.login_logs to service_role;

-- ---------- purge：清业务数据时一并删登录日志（缺表跳过；不删 Auth）----------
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

  -- 重置业务偏好，保留 payment_choice，避免重复提醒语义混乱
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
