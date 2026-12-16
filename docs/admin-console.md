# 管理员控制台（无额外服务器）

静态页托管在现有 GitHub Pages；特权写操作走 Supabase Edge Function。**不要把 service_role / 管理员名单硬编码进扩展。**

| 组件 | 路径 / URL |
|------|------------|
| 页面 | [`admin.html`](./admin.html) → `https://llluchy.github.io/Salesforce-Quick-Login/admin.html` |
| 函数 | `supabase/functions/admin-console` |
| 核心操作 | 版本化收费计划、调查、协议、模拟、用户详情及手动清理 |

## 新版使用顺序

1. 现有数据库在已有手动清理迁移的基础上执行一次 `saved_soql_queries.sql`（已建表则跳过），再执行一次 `operations_v2.sql`。新建数据库从 schema.sql 建好查询表后不要重复建表。保留旧版 `device_code` 和注册触发器。
2. 部署三个 Edge Functions，保持 `stripe-webhook` 的 JWT 校验关闭，另两个开启。部署静态页和扩展前先核对 `sfql_guest_gate()` 的结果为 false。新版初始免费，旧开关不影响新版。不要重新执行历史清理脚本。
3. 在管理员页使用账号模拟，模拟时间和日期输入框都按照浏览器时区解释。模拟只覆盖当前管理员自己的扩展账号，在当前管理员的一小时测试窗口内，模拟的收费状态优先，无法提交正式签署或付款。结束模拟并刷新侧栏检查真实状态。
4. 选择调查并发布可收集意向。用户通过账号菜单改选。提前付款需要显式勾选。调查模式下计划日期只用于显示，过期不会开启收费。提醒天数按到计划时间剩余的 24 小时段向上取整。同设备同版本同提醒节点仅提示一次。
5. 定时启用要求未来时间。立即启用从数据库当前时间开始。生效后一律按实际生效时刻计算付款期，默认 168 小时。既有未付款用户冻结期间可通过账号菜单导出备份。过期后停止服务，人工清理前仍可付款恢复。生效后注册的新用户直接要求付款。已付费权益只认正式订单。需要暂停时发布免费模式，再次启用会重新起算。
6. 协议正文每次变更递增版本，强制同意要求三种语言均有正文。新版协议登录后生效，注册页原有基础协议仍保留。公告及提示按纯文本显示。金额固定为人民币 5 元，修改金额须同时调整 Stripe、数据库、后端和三语价格。
7. 清理前核对详情，手输邮箱和 DELETE。服务端仅允许清理已过期、未清理、未付费且不在测试中的用户。结账启动后保护 26 小时，有正式付款完成事件的账号（含退款）保留供人工核实。清理不会注销认证账号。管理员操作记录在 sfql_ops.audit，已发布配置按版本保存在 sfql_ops.release。

旧客户端仍能按其原有权限访问原有表。新版访问控制由客户端和运营接口实施，未修改原有业务表的 RLS。已打开的工具窗应关闭后重开。状态与工具票最长缓存一分钟，已知的生效或到期时间更早时以该时间为准。

## 鉴权

1. 页面用与扩展相同的 Supabase Auth（邮箱密码）登录，拿用户 JWT。
2. Edge Function 校验 JWT，再对照 Secrets 白名单：
   - `ADMIN_EMAILS`：逗号分隔邮箱（建议：`llluchy@outlook.com,llluchy@qq.com`）
   - `ADMIN_USER_IDS`：可选，逗号分隔 `auth.users.id`
3. 白名单为空 → 函数返回 `server_misconfigured`（失败关闭）。
4. 非白名单账号 → `403 forbidden`。
5. 通过后用 `SUPABASE_SERVICE_ROLE_KEY` 调用 `sfql_admin`，服务端复核清理条件后才调用 `admin_manual_purge_user_data`（客户端 RLS 仍禁止普通用户互删）。

与现有约定对齐：扩展内仍无管理 UI；普通用户不能改总开关、不能清他人数据。

## Actions

| action | 作用 |
|--------|------|
| `whoami` | 校验白名单 |
| `settings` / `publish` | 查看或发布配置，版本冲突时先刷新 |
| `preview` / `end_preview` | 当前管理员账号模拟一小时。不能创建订单、提交调查或写入协议 |
| `detail` | 数据数量、付款事件、协议历史、清理保护状态 |
| `get_payment_master` / `set_payment_master` | 仅旧开发版兼容。新版不读取此开关 |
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
5. 打开 `admin.html`，用白名单账号登录：确认收费模式、用户列表、清理保护，勿用真实用户测试删除。
6. 本页**不要**挂到公开落地页导航；`robots` 已 `noindex`。

## 自动清数据（已禁用）

- 客户端不再调用 `try_purge_own_deactivated` / `ensure_own_unpaid_grace`。
- 服务端对应 RPC 与 `run_payment_purge_daily` / `stamp_unpaid_grace_for_pay_phase` 恒为 no-op。
- **禁止**挂 `payment-purge-daily` cron。
