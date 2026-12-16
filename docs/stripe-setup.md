# Stripe 一次性付款（¥5 CNY）— 密钥与上线步骤

本页只写运维步骤与环境变量。**不要把任何密钥提交进 git。**

新版先应用运营迁移，详见 [管理台说明](admin-console.md)。结账前验证 Stripe 价格为一次性人民币 500 分。签名验证后由 `sfql_payment_event` 在同一事务记录和应用事件。重复事件按事件 ID 去重，退款按原支付意图匹配。测试事件只写历史，不改变正式权益。测试账号通过管理员模拟验证解锁界面。历史测试账单不迁移为正式权益。收款记录从新版部署后开始积累，不要将多个退款事件金额重复加总。

关联代码：`supabase/functions/create-checkout`、`supabase/functions/stripe-webhook`、`supabase/migrations/user_billing.sql`、`supabase/migrations/revoke_payment_from_stripe.sql`。

## 环境变量（Edge Functions）

在 Supabase Dashboard → Edge Functions → Secrets（或 CLI `supabase secrets set`）配置：

| 变量 | 用途 | 是否进扩展包 |
|------|------|--------------|
| `STRIPE_SECRET_KEY` | Stripe API 密钥（测试 `sk_test_…` / 正式 `sk_live_…`） | **禁止** |
| `STRIPE_WEBHOOK_SECRET` | Webhook 签名密钥（`whsec_…`） | **禁止** |
| `STRIPE_PRICE_ID` | 一次性 ¥5 CNY 的 Price ID（`price_…`） | **禁止** |
| `SUPABASE_SERVICE_ROLE_KEY` | 仅 `stripe-webhook` 调 `claim_payment_from_stripe` / `revoke_payment_from_stripe` | **禁止**（扩展只用 anon） |
| `SUPABASE_URL` | 项目 URL（函数运行时常已注入） | 扩展已有公开 URL |
| `SUPABASE_ANON_KEY` | `create-checkout` 校验用户 JWT（常已注入） | 扩展已有 anon |
| `CHECKOUT_SUCCESS_URL` | Stripe 成功回跳（**非必须体验**；有无皆可，扩展靠查 `is_paid`）。未设时代码默认：`https://llluchy.github.io/Salesforce-Quick-Login/welcome` | 可选 |
| `CHECKOUT_CANCEL_URL` | 取消回跳；未设时与成功回跳相同（同上欢迎页） | 可选 |

扩展包内**只**使用已有的 `SUPABASE_URL` + anon key；**不得**放入 secret / webhook secret / service_role / Price 密钥。

## Edge Function：JWT 与签名

仓库 `supabase/config.toml` 已为 **`stripe-webhook` 设置 `verify_jwt = false`**。

- Stripe 回调**没有**用户 JWT。若网关仍校验 JWT，所有 Webhook 在进函数前就是 **401**，`is_paid` 永远写不上。
- **必须**对该函数关闭 JWT 校验（CLI 部署会读 `config.toml`；若用 Dashboard 部署，在该函数设置里关掉「Verify JWT」）。
- `create-checkout` 保持 `verify_jwt = true`（扩展带用户 JWT）。
- Webhook 鉴权靠函数内 **`Stripe-Signature` + `STRIPE_WEBHOOK_SECRET`**（Deno 下用 `constructEventAsync`）。

## Stripe Dashboard（个人或公司账户均可）

1. 创建 Product：一次性付款，价格 **¥5 CNY**（`mode=payment` 对应 Price）。
2. 复制 Price ID → `STRIPE_PRICE_ID`。
3. 部署 Edge Functions 后，Webhook 端点指向：  
   `https://<project-ref>.supabase.co/functions/v1/stripe-webhook`  
   事件至少勾选：  
   - `checkout.session.completed`（付款成功 → `is_paid=true`）  
   - `charge.refunded`（退款 → `is_paid=false`）  
   - 建议同时勾选 `refund.created`、`charge.refund.updated`（幂等，与 `charge.refunded` 互补）  
   **再次确认**该函数 `verify_jwt = false`。
4. 复制 Signing secret → `STRIPE_WEBHOOK_SECRET`。
5. 测试模式与正式模式密钥分开；上线前用测试卡走通再切 live。

## 线上库（需所有者批准后再做）

批准后建议顺序：

1. 在 SQL Editor 执行 `supabase/migrations/user_billing.sql`（或等价 apply）。
2. 执行 `supabase/migrations/revoke_payment_from_stripe.sql`（加 `refunded_at` + `revoke_payment_from_stripe` RPC）。
3. 确认 RLS：authenticated 只能 `SELECT` 自己的 `user_billing`；不能自行改 `is_paid`；不能调用 revoke/claim RPC。
4. 部署 `create-checkout` 与 `stripe-webhook`（含 `config.toml` 的 JWT 设置），并设置上表 Secrets。
5. 配置 Stripe Webhook 指向 webhook 函数 URL（含退款事件）。
6. 在调查模式允许提前付款后，用测试环境 Checkout 确认事件标为「测试」，正式权益保持不变。正式权益的写入及撤销应在隔离环境验证。
   已付费账号再调 `create-checkout` 应返回 `already_paid`（409），不会再开 Session。
7. **退款测通**：在 Stripe Dashboard 对一笔测试付款点 Refund → Webhook 触发后查 `user_billing.is_paid=false` 且 `refunded_at` 有值；扩展再打开按未付费处理。

## 纠纷 / Webhook 延迟

扩展内同时展示联系邮箱：`llluchy@outlook.com`、`llluchy@qq.com`。不做应用内「恢复购买」或人工标记付费 UI。所有者在 Stripe 发起退款后，Webhook 会自动取消该账号付费授权。
