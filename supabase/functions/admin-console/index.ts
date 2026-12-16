// 管理员控制台 API：校验用户 JWT + ADMIN_EMAILS / ADMIN_USER_IDS 白名单，
// 用 service_role 读写 app_config.payment_master，并支持手动清用户业务数据。
// 密钥仅环境变量，不进 git。不删 auth.users；普通用户经 RLS 不能互删。
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1'

const PAYMENT_MASTER_KEY = 'payment_master'
const MAX_LIST_PAGE_SIZE = 200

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

    if (['settings','publish','preview','end_preview','detail'].includes(action)) {
      const {data,error} = await admin.rpc('sfql_admin',{actor:user.id,action,payload:body})
      if (error) return json({error:error.message},400)
      return json(data)
    }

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

    if (action === 'list_users') {
      const page = clampInt(body.page, 1, 1, 1000)
      const perPage = clampInt(body.per_page, 50, 1, MAX_LIST_PAGE_SIZE)
      const result = await listUsers(admin, page, perPage)
      if (result.error) {
        console.error('[admin-console] list_users failed', result.error)
        return json({ error: 'list_users_failed' }, 500)
      }
      const rows = result.data!.users
      if (rows.length) {
        const {data,error}=await admin.rpc('sfql_admin',{actor:user.id,action:'statuses',payload:{ids:rows.map(r=>r.id)}})
        if (error) return json({error:'statuses_unavailable'},500)
        for (const row of rows) Object.assign(row,data[row.id])
      }
      return json(result.data!)
    }

    if (action === 'purge_user_data') {
      const userId = typeof body.user_id === 'string' ? body.user_id.trim() : ''
      const confirmEmail =
        typeof body.confirm_email === 'string' ? body.confirm_email.trim().toLowerCase() : ''
      const confirmPhrase =
        typeof body.confirm_phrase === 'string' ? body.confirm_phrase.trim() : ''

      if (!userId) return json({ error: 'invalid_user_id' }, 400)
      if (!confirmEmail) return json({ error: 'confirm_email_required' }, 400)
      if (confirmPhrase !== 'DELETE') return json({ error: 'confirm_phrase_required' }, 400)

      const result = await purgeUserBusinessData(admin, userId, confirmEmail, user.id)
      if (result.error) {
        const status =
          result.error === 'email_mismatch' ||
          result.error === 'user_not_found' ||
          result.error === 'invalid_user_id'
            ? 400
            : 500
        if (status >= 500) {
          console.error('[admin-console] purge_user_data failed', result.error, result.detail)
        }
        return json({ error: result.error }, status)
      }
      return json(result.data!)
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

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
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

async function readPaymentMaster(admin: SupabaseClient) {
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
  admin: SupabaseClient,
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

async function listUsers(
  admin: SupabaseClient,
  page: number,
  perPage: number,
) {
  const { data: authData, error: authError } = await admin.auth.admin.listUsers({
    page,
    perPage,
  })
  if (authError) return { error: authError, data: null }

  const users = authData?.users || []
  const ids = users.map((u) => u.id).filter(Boolean)

  let billingById = new Map<string, Record<string, unknown>>()
  let metaById = new Map<string, Record<string, unknown>>()

  if (ids.length > 0) {
    const [billingRes, metaRes] = await Promise.all([
      admin
        .from('user_billing')
        .select(
          'user_id,is_paid,paid_at,refunded_at,deactivate_purged_at,unpaid_purged_at,unpaid_grace_expires_at',
        )
        .in('user_id', ids),
      admin
        .from('user_metadata')
        .select('user_id,payment_choice,payment_choice_at')
        .in('user_id', ids),
    ])

    if (billingRes.error) return { error: billingRes.error, data: null }
    if (metaRes.error) return { error: metaRes.error, data: null }

    billingById = new Map((billingRes.data || []).map((row) => [row.user_id, row]))
    metaById = new Map((metaRes.data || []).map((row) => [row.user_id, row]))
  }

  return {
    error: null,
    data: {
      page,
      per_page: perPage,
      users: users.map((u) => {
        const billing = billingById.get(u.id) || null
        const meta = metaById.get(u.id) || null
        return {
          id: u.id,
          email: u.email || null,
          created_at: u.created_at || null,
          last_sign_in_at: u.last_sign_in_at || null,
          is_paid: billing?.is_paid === true,
          paid_at: billing?.paid_at ?? null,
          refunded_at: billing?.refunded_at ?? null,
          payment_choice: meta?.payment_choice ?? null,
          payment_choice_at: meta?.payment_choice_at ?? null,
          deactivate_purged_at: billing?.deactivate_purged_at ?? null,
          unpaid_purged_at: billing?.unpaid_purged_at ?? null,
          unpaid_grace_expires_at: billing?.unpaid_grace_expires_at ?? null,
        }
      }),
    },
  }
}

async function purgeUserBusinessData(
  admin: SupabaseClient,
  userId: string,
  confirmEmail: string,
  actor: string,
) {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    return { error: 'invalid_user_id', detail: null, data: null }
  }

  const { data: authUser, error: getErr } = await admin.auth.admin.getUserById(userId)
  if (getErr || !authUser?.user) {
    return { error: 'user_not_found', detail: getErr, data: null }
  }

  const actualEmail = (authUser.user.email || '').trim().toLowerCase()
  if (!actualEmail || actualEmail !== confirmEmail) {
    return { error: 'email_mismatch', detail: null, data: null }
  }

  const { data, error } = await admin.rpc('sfql_admin', {
    actor,action:'cleanup',payload:{uid:userId,confirm_email:confirmEmail,confirm_phrase:'DELETE'},
  })
  if (error) return { error: 'purge_failed', detail: error, data: null }

  const payload =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : { ok: true, user_id: userId, auth_user_deleted: false }

  return {
    error: null,
    detail: null,
    data: {
      ...payload,
      email: actualEmail,
      auth_user_deleted: false,
    },
  }
}

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
