# 管理员控制台（无额外服务器）

静态页托管在现有 GitHub Pages；特权写操作走 Supabase Edge Function。**不要把 service_role / 管理员名单硬编码进扩展。**

| 组件 | 路径 / URL |
|------|------------|
| 页面 | [`admin.html`](./admin.html) → `https://llluchy.github.io/Salesforce-Quick-Login/admin.html` |
| 函数 | `supabase/functions/admin-console` |
| 核心操作 | 读 / 拨 `app_config.payment_master` |

## 鉴权

1. 页面用与扩展相同的 Supabase Auth（邮箱密码）登录，拿用户 JWT。
2. Edge Function 校验 JWT，再对照 Secrets 白名单：
   - `ADMIN_EMAILS`：逗号分隔邮箱（建议：`llluchy@outlook.com,llluchy@qq.com`）
   - `ADMIN_USER_IDS`：可选，逗号分隔 `auth.users.id`
3. 白名单为空 → 函数返回 `server_misconfigured`（失败关闭）。
4. 非白名单账号 → `403 forbidden`。
5. 通过后用 `SUPABASE_SERVICE_ROLE_KEY` 更新 `app_config`（客户端 RLS 仍为只读）。

与现有约定对齐：扩展内仍无管理 UI；普通用户不能改总开关。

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

3. `config.toml` 中 `admin-console` 保持 `verify_jwt = true`（网关先验 JWT；函数内再验白名单）。
4. 打开 `admin.html`，用白名单账号登录，确认能看到总开关状态，再在测试环境拨一次开关。
5. 本页**不要**挂到公开落地页导航；`robots` 已 `noindex`。

## MVP 范围 / 后续

当前：登录校验 + 查看 / 拨付费总开关。

可后续叠加（仍走同一函数 action）：`user_billing` 只读列表、停用选择查询、退款状态核对。退款本身仍在 Stripe Dashboard 发起，由现有 webhook 撤权。
