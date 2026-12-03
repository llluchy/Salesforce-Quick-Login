// 管理员控制台 API：校验用户 JWT + ADMIN_EMAILS / ADMIN_USER_IDS 白名单，
// 用 service_role 读写 app_config.payment_master。密钥仅环境变量，不进 git。
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1'

const PAYMENT_MASTER_KEY = 'payment_master'

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (req.method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405)
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const supabaseAnon = Deno.env.get('SUPABASE_ANON_KEY')
    const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    const adminEmails = parseList(Deno.env.get('ADMIN_EMAILS'))
    const adminUserIds = parseList(Deno.env.get('ADMIN_USER_IDS'))

    if (!supabaseUrl || !supabaseAnon || !serviceRole) {
      return json({ error: 'server_misconfigured' }, 500)
    }
    if (adminEmails.size === 0 && adminUserIds.size === 0) {
      console.error('[admin-console] ADMIN_EMAILS / ADMIN_USER_IDS empty')
      return json({ error: 'server_misconfigured' }, 500)
    }

    const authHeader = req.headers.get('Authorization')
    if (!authHeader?.startsWith('Bearer ')) {
      return json({ error: 'unauthorized' }, 401)
    }

    const userClient = createClient(supabaseUrl, supabaseAnon, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    })

    const { data: userData, error: userError } = await userClient.auth.getUser()
    if (userError || !userData?.user?.id) {
      return json({ error: 'unauthorized' }, 401)
    }

    const user = userData.user
    const email = (user.email || '').trim().toLowerCase()
    const isAdmin =
      (email && adminEmails.has(email)) || adminUserIds.has(user.id)
    if (!isAdmin) {
      return json({ error: 'forbidden' }, 403)
    }

    let body: Record<string, unknown> = {}
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return json({ error: 'invalid_json' }, 400)
    }

    const action = typeof body.action === 'string' ? body.action : ''
    const admin = createClient(supabaseUrl, serviceRole, {
      auth: { persistSession: false, autoRefreshToken: false },
    })

    if (action === 'get_payment_master') {
      const row = await readPaymentMaster(admin)
      if (row.error) return json({ error: row.error }, 500)
      return json(row)
    }

    if (action === 'set_payment_master') {
      if (typeof body.enabled !== 'boolean') {
        return json({ error: 'invalid_enabled' }, 400)
      }
      const result = await setPaymentMaster(admin, body.enabled, user.id)
      if (result.error) {
        console.error('[admin-console] set_payment_master failed', result.error)
        return json({ error: 'update_failed' }, 500)
      }
      return json(result.data)
    }

    if (action === 'whoami') {
      return json({
        user_id: user.id,
        email: user.email || null,
        admin: true,
      })
    }

    return json({ error: 'unknown_action' }, 400)
  } catch (e) {
    console.error('[admin-console]', e)
    return json({ error: 'internal_error' }, 500)
  }
})

function parseList(raw: string | null | undefined): Set<string> {
  if (!raw) return new Set()
  return new Set(
    raw
      .split(/[,;\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  )
}

function parseEnabled(value: unknown): boolean {
  if (value == null) return false
  let obj: unknown = value
  if (typeof value === 'string') {
    try {
      obj = JSON.parse(value)
    } catch {
      return false
    }
  }
  if (obj == null || typeof obj !== 'object' || Array.isArray(obj)) return false
  return (obj as { enabled?: unknown }).enabled === true
}

async function readPaymentMaster(admin: ReturnType<typeof createClient>) {
  const { data, error } = await admin
    .from('app_config')
    .select('key, value, updated_at, updated_by')
    .eq('key', PAYMENT_MASTER_KEY)
    .maybeSingle()

  if (error) {
    console.error('[admin-console] read failed', error)
    return { error: 'read_failed' }
  }

  return {
    key: PAYMENT_MASTER_KEY,
    enabled: parseEnabled(data?.value),
    updated_at: data?.updated_at ?? null,
    updated_by: data?.updated_by ?? null,
  }
}

async function setPaymentMaster(
  admin: ReturnType<typeof createClient>,
  enabled: boolean,
  updatedBy: string,
) {
  const { data, error } = await admin
    .from('app_config')
    .update({
      value: { enabled },
      updated_by: updatedBy,
      updated_at: new Date().toISOString(),
    })
    .eq('key', PAYMENT_MASTER_KEY)
    .select('key, value, updated_at, updated_by')
    .maybeSingle()

  if (error) return { error, data: null }
  if (!data) {
    return { error: { message: 'payment_master row missing' }, data: null }
  }

  return {
    error: null,
    data: {
      key: PAYMENT_MASTER_KEY,
      enabled: parseEnabled(data.value),
      updated_at: data.updated_at ?? null,
      updated_by: data.updated_by ?? null,
    },
  }
}

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
