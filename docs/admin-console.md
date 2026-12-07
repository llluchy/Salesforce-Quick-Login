# 管理员控制台（无额外服务器）

静态页托管在现有 GitHub Pages；特权写操作走 Supabase Edge Function。**不要把 service_role / 管理员名单硬编码进扩展。**

| 组件 | 路径 / URL |
|------|------------|
| 页面 | [`admin.html`](./admin.html) → `https://llluchy.github.io/Salesforce-Quick-Login/admin.html` |
| 函数 | `supabase/functions/admin-console` |
| 核心操作 | 读 / 拨 `app_config.payment_master`；用户列表；**手动**清用户业务数据 |

## 鉴权

1. 页面用与扩展相同的 Supabase Auth（邮箱密码）登录，拿用户 JWT。
2. Edge Function 校验 JWT，再对照 Secrets 白名单：
   - `ADMIN_EMAILS`：逗号分隔邮箱（建议：`llluchy@outlook.com,llluchy@qq.com`）
   - `ADMIN_USER_IDS`：可选，逗号分隔 `auth.users.id`
3. 白名单为空 → 函数返回 `server_misconfigured`（失败关闭）。
4. 非白名单账号 → `403 forbidden`。
5. 通过后用 `SUPABASE_SERVICE_ROLE_KEY` 更新 `app_config` / 调用 `admin_manual_purge_user_data`（客户端 RLS 仍禁止普通用户互删）。

与现有约定对齐：扩展内仍无管理 UI；普通用户不能改总开关、不能清他人数据。

## Actions

| action | 作用 |
|--------|------|
| `whoami` | 校验白名单 |
| `get_payment_master` / `set_payment_master` | 读 / 拨付费总开关（**不会**触发自动清数据） |
| `list_users` | 分页列出 Auth 用户（邮箱、id、付费/选择/已清标记） |
| `purge_user_data` | 强确认后手动清该用户业务数据；需 `user_id` + `confirm_email` + `confirm_phrase=DELETE` |

手动清覆盖（存在则删）：`environments`、`groups`、`env_shares`、`saved_soql_queries`、`login_logs`、`user_secrets`；并重置 `user_metadata` 业务偏好。**不删除** `auth.users`、`user_billing` 付费记录、`app_config`。

## 上线步骤（所有者）

1. 部署函数：

```bash
supabase functions deploy admin-console --project-ref ulcqqmhykqxdpcoveidf
```

2. 设置 Secrets（可与 Stripe 共用已有 `SUPABASE_SERVICE_ROLE_KEY`）：

```bash
supabase secrets set ADMIN_EMAILS="llluchy@outlook.com,llluchy@qq.com"
# 可选：ADMIN_USER_IDS="<uuid>"
```

3. 确认已 apply 迁移 `disable_auto_payment_purge_manual_only`（禁用自动清 + 提供 `admin_manual_purge_user_data`）。
4. `config.toml` 中 `admin-console` 保持 `verify_jwt = true`。
5. 打开 `admin.html`，用白名单账号登录：确认总开关、用户列表、强确认删除。
6. 本页**不要**挂到公开落地页导航；`robots` 已 `noindex`。

## 自动清数据（已禁用）

- 客户端不再调用 `try_purge_own_deactivated` / `ensure_own_unpaid_grace`。
- 服务端对应 RPC 与 `run_payment_purge_daily` / `stamp_unpaid_grace_for_pay_phase` 恒为 no-op。
- **禁止**挂 `payment-purge-daily` cron。
