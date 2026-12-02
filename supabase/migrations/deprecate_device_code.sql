-- ============================================
-- deprecate_device_code
-- ============================================
-- 同设备判断已改为 last_login_device / last_login_browser / last_login_ip。
-- 不 drop column：保留历史 login_logs / user_secrets 中的旧值，避免丢审计数据。
-- 客户端已停止读写这两列。
-- ============================================

comment on column public.user_secrets.device_code is
  'DEPRECATED: unused by clients; same-device check uses last_login_device/browser/ip. Kept for historical rows.';

comment on column public.login_logs.device_code is
  'DEPRECATED: no longer written by clients; kept for historical audit rows.';
