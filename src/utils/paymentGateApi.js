/**
 * 读收费总开关 / billing / choice；短 TTL 缓存（非真相源）。
 * 表结构对齐 payment-developer-plan；依赖 sibling PR 的 DDL 线上落地。
 * 永不把 Salesforce 会话经此通道同步到其他设备。
 */

import { SUPABASE_ANON_KEY, SUPABASE_URL } from './supabaseConfig.js'
import { STORAGE_KEY_SESSION } from './constants.js'
import { resolvePaymentAccess } from './paymentAccess.js'
import { ensureFreshSupabaseSession } from './supabaseSessionRefresh.js'

export const PAYMENT_MASTER_KEY = 'payment_master'
export const PAYMENT_GATE_CACHE_SESSION_KEY = 'sfql_payment_gate_cache'
export const PAYMENT_GATE_CACHE_TTL_MS = 120_000
/** 同日已放行后，瞬时网络失败可沿用「已允许」快照的最长窗口（不放行未付费/未登录） */
export const PAYMENT_GATE_STICKY_ALLOW_TTL_MS = 12 * 60 * 60 * 1000
export const PAYMENT_GATE_CACHE_ANON = '__anon__'

/** 缓存按用户隔离，避免已付费快照泄漏给下一账号。 */
export function paymentGateCacheUserKey(userId) {
  return userId ? String(userId) : PAYMENT_GATE_CACHE_ANON
}

export function paymentGateCacheMatchesUser(cache, userId) {
  if (!cache || typeof cache !== 'object') return false
  return cache.cacheUserId === paymentGateCacheUserKey(userId)
}

function toError(error) {
  if (error instanceof Error) return error
  const err = new Error(error?.message || 'payment gate request failed')
  if (error?.code) err.code = error.code
  if (error?.status) err.status = error.status
  return err
}

async function parseRest(res) {
  const text = await res.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  if (!res.ok) {
    throw toError({
      message: body?.message || body?.error || `HTTP ${res.status}`,
      code: body?.code,
      status: res.status
    })
  }
  return body
}

function restHeaders(accessToken) {
  const headers = {
    apikey: SUPABASE_ANON_KEY,
    Accept: 'application/json',
    'Content-Type': 'application/json'
  }
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  else headers.Authorization = `Bearer ${SUPABASE_ANON_KEY}`
  return headers
}

export function parsePaymentMasterEnabled(row) {
  const value = row?.value
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value.enabled === true
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return parsed?.enabled === true
    } catch {
      return false
    }
  }
  return false
}

/**
 * @param {{ supabaseUrl?: string, anonKey?: string, accessToken?: string | null, fetchImpl?: typeof fetch }} [options]
 */
export async function fetchPaymentMasterEnabled(options = {}) {
  const supabaseUrl = (options.supabaseUrl || SUPABASE_URL).replace(/\/$/, '')
  const fetchFn = options.fetchImpl || fetch
  const url =
    `${supabaseUrl}/rest/v1/app_config` +
    `?key=eq.${encodeURIComponent(PAYMENT_MASTER_KEY)}&select=key,value`
  const headers = {
    ...restHeaders(options.accessToken || null),
    apikey: options.anonKey || SUPABASE_ANON_KEY
  }
  if (!options.accessToken) {
    headers.Authorization = `Bearer ${options.anonKey || SUPABASE_ANON_KEY}`
  }
  const res = await fetchFn(url, { headers })
  const body = await parseRest(res)
  const row = Array.isArray(body) ? body[0] : body
  return parsePaymentMasterEnabled(row)
}

/**
 * @param {{ supabaseUrl?: string, anonKey?: string, accessToken: string, userId: string, fetchImpl?: typeof fetch }} options
 */
export async function fetchOwnBillingSnapshot(options) {
  const supabaseUrl = (options.supabaseUrl || SUPABASE_URL).replace(/\/$/, '')
  const fetchFn = options.fetchImpl || fetch
  const headers = {
    ...restHeaders(options.accessToken),
    apikey: options.anonKey || SUPABASE_ANON_KEY
  }

  const billingUrl =
    `${supabaseUrl}/rest/v1/user_billing` +
    `?user_id=eq.${encodeURIComponent(options.userId)}` +
    `&select=is_paid,paid_at,deactivate_purged_at,pay_phase_started_at,unpaid_grace_expires_at,unpaid_purged_at`

  const metaUrl =
    `${supabaseUrl}/rest/v1/user_metadata` +
    `?user_id=eq.${encodeURIComponent(options.userId)}` +
    `&select=payment_choice,payment_choice_at`

  const [billingRes, metaRes] = await Promise.all([
    fetchFn(billingUrl, { headers }),
    fetchFn(metaUrl, { headers })
  ])

  const billingBody = await parseRest(billingRes)
  const metaBody = await parseRest(metaRes)
  const billing = Array.isArray(billingBody) ? billingBody[0] : billingBody
  const meta = Array.isArray(metaBody) ? metaBody[0] : metaBody

  return {
    isPaid: billing?.is_paid === true,
    paidAt: billing?.paid_at || null,
    deactivatePurgedAt: billing?.deactivate_purged_at || null,
    payPhaseStartedAt: billing?.pay_phase_started_at || null,
    unpaidGraceExpiresAt: billing?.unpaid_grace_expires_at || null,
    unpaidPurgedAt: billing?.unpaid_purged_at || null,
    paymentChoice: meta?.payment_choice ?? null,
    paymentChoiceAt: meta?.payment_choice_at || null
  }
}

/**
 * @deprecated 2026-12-07 自动清数据已禁用。保留导出以免旧调用方崩溃；恒不发请求。
 */
export async function invokeTryPurgeOwnDeactivated() {
  return false
}

/**
 * @deprecated 2026-12-07 自动宽限起算已禁用。保留导出以免旧调用方崩溃；恒不发请求。
 */
export async function invokeEnsureOwnUnpaidGrace() {
  return { ok: false, reason: 'auto_purge_disabled' }
}

export async function readPaymentGateSessionCache(storageSession, userId) {
  if (!storageSession?.get) return null
  try {
    const data = await storageSession.get(PAYMENT_GATE_CACHE_SESSION_KEY)
    const cache = data?.[PAYMENT_GATE_CACHE_SESSION_KEY] || null
    if (!paymentGateCacheMatchesUser(cache, userId)) return null
    return cache
  } catch {
    return null
  }
}

export async function writePaymentGateSessionCache(storageSession, snapshot, userId) {
  if (!storageSession?.set) return
  try {
    await storageSession.set({
      [PAYMENT_GATE_CACHE_SESSION_KEY]: {
        ...snapshot,
        cacheUserId: paymentGateCacheUserKey(userId),
        fetchedAt: Date.now()
      }
    })
  } catch {
    /* ignore */
  }
}

/** 登出 / 换账号时清掉门闩缓存，防止 paid 泄漏。 */
export async function clearPaymentGateSessionCache(storageSession) {
  if (!storageSession?.remove) return
  try {
    await storageSession.remove(PAYMENT_GATE_CACHE_SESSION_KEY)
  } catch {
    /* ignore */
  }
}

export function isPaymentGateCacheFresh(cache, now = Date.now(), ttlMs = PAYMENT_GATE_CACHE_TTL_MS) {
  if (!cache || typeof cache.fetchedAt !== 'number') return false
  return now - cache.fetchedAt < ttlMs
}

/**
 * 仅复用「此前已放行」的同用户快照，覆盖 token/网络瞬时失败。
 * 未付费 / 未登录 / 空壳失败快照一律不粘。
 */
export function isPaymentGateStickyAllow(cache, now = Date.now(), ttlMs = PAYMENT_GATE_STICKY_ALLOW_TTL_MS) {
  if (!cache || typeof cache.fetchedAt !== 'number') return false
  if (cache.switchReadOk !== true || cache.billingReadOk === false) return false
  if (cache.access?.allow !== true) return false
  if (cache.fetchFailed === true) return false
  return now - cache.fetchedAt < ttlMs
}

function billingFromCache(cache) {
  return {
    isPaid: cache?.isPaid === true,
    paidAt: null,
    deactivatePurgedAt: cache?.deactivatePurgedAt || null,
    payPhaseStartedAt: null,
    unpaidGraceExpiresAt: cache?.unpaidGraceExpiresAt || null,
    unpaidPurgedAt: cache?.unpaidPurgedAt || null,
    paymentChoice: cache?.paymentChoice ?? null,
    paymentChoiceAt: null
  }
}

async function readStoredSession(storage) {
  try {
    const data = await storage?.local?.get?.(STORAGE_KEY_SESSION)
    return data?.[STORAGE_KEY_SESSION] || null
  } catch {
    return null
  }
}

async function fetchGateParts({
  accessToken,
  userId,
  supabaseUrl,
  anonKey,
  fetchImpl
}) {
  const masterPromise = fetchPaymentMasterEnabled({
    accessToken,
    supabaseUrl,
    anonKey,
    fetchImpl
  }).then(
    (enabled) => ({ ok: true, enabled }),
    (error) => ({ ok: false, error })
  )
  const billingPromise =
    accessToken && userId
      ? fetchOwnBillingSnapshot({
          accessToken,
          userId,
          supabaseUrl,
          anonKey,
          fetchImpl
        }).then(
          (row) => ({ ok: true, row }),
          (error) => ({ ok: false, error })
        )
      : Promise.resolve({ ok: true, row: null, skipped: true })

  return Promise.all([masterPromise, billingPromise])
}

function isUnauthorizedGateError(error) {
  return error?.status === 401 || error?.code === 'PGRST301'
}

/**
 * 组装完整门闩快照（background / Vue / 工具窗共用）。
 * 读开关失败：优先同用户 last-known-good；否则 fail-closed（不把失败当成开关 OFF）。
 * 同日已放行后：先静默刷 token，再在瞬时失败时粘住「已允许」快照，避免误报暂时不可用。
 */
export async function loadPaymentGateSnapshot(options = {}) {
  const storage = options.storage || (typeof chrome !== 'undefined' ? chrome.storage : null)
  const force = options.force === true
  const sessionStore = storage?.session
  const skipSessionRefresh = options.skipSessionRefresh === true

  let accessToken = options.accessToken || null
  let userId = options.userId || null
  let isAuthed = options.isAuthed
  let storedSession = null

  if (accessToken == null || userId == null || !skipSessionRefresh) {
    storedSession = await readStoredSession(storage)
    if (accessToken == null || userId == null) {
      if (storedSession?.access_token && storedSession?.user?.id) {
        accessToken = storedSession.access_token
        userId = storedSession.user.id
      }
    }
  }

  if (!skipSessionRefresh && (accessToken || storedSession?.refresh_token)) {
    const refreshed = await ensureFreshSupabaseSession({
      session: storedSession || (accessToken
        ? { access_token: accessToken, user: userId ? { id: userId } : undefined }
        : null),
      storage,
      supabaseUrl: options.supabaseUrl,
      anonKey: options.anonKey,
      fetchImpl: options.fetchImpl,
      force: false
    })
    if (refreshed?.access_token) {
      accessToken = refreshed.access_token
      userId = refreshed.user?.id || userId
      storedSession = refreshed
    }
  }

  if (typeof isAuthed !== 'boolean') {
    isAuthed = !!(accessToken && userId)
  }

  if (!force && sessionStore) {
    const cached = await readPaymentGateSessionCache(sessionStore, userId)
    // billingReadOk 缺省视为 true（兼容旧缓存）；显式 false 则不可复用
    if (
      isPaymentGateCacheFresh(cached) &&
      cached.switchReadOk === true &&
      cached.billingReadOk !== false
    ) {
      return { ...cached, fromCache: true }
    }
  }

  const runFetch = (token) =>
    fetchGateParts({
      accessToken: token,
      userId,
      supabaseUrl: options.supabaseUrl,
      anonKey: options.anonKey,
      fetchImpl: options.fetchImpl
    })

  let [masterResult, billingResult] = await runFetch(accessToken)

  // 401：强制刷一次 refresh_token 再重试（Side Panel 关闭后最常见）
  const unauthorized =
    (!masterResult.ok && isUnauthorizedGateError(masterResult.error)) ||
    (!billingResult.ok && !billingResult.skipped && isUnauthorizedGateError(billingResult.error))
  if (!skipSessionRefresh && unauthorized && storedSession?.refresh_token) {
    const refreshed = await ensureFreshSupabaseSession({
      session: storedSession,
      storage,
      supabaseUrl: options.supabaseUrl,
      anonKey: options.anonKey,
      fetchImpl: options.fetchImpl,
      force: true
    })
    if (refreshed?.access_token && refreshed.access_token !== accessToken) {
      accessToken = refreshed.access_token
      userId = refreshed.user?.id || userId
      storedSession = refreshed
      ;[masterResult, billingResult] = await runFetch(accessToken)
    }
  }

  let switchEnabled = false
  let switchReadOk = false
  let billing = {
    isPaid: false,
    paidAt: null,
    deactivatePurgedAt: null,
    payPhaseStartedAt: null,
    unpaidGraceExpiresAt: null,
    unpaidPurgedAt: null,
    paymentChoice: null,
    paymentChoiceAt: null
  }
  let fetchFailed = false

  const staleCache = sessionStore
    ? await readPaymentGateSessionCache(sessionStore, userId)
    : null

  if (masterResult.ok) {
    switchEnabled = masterResult.enabled === true
    switchReadOk = true
  } else {
    // 不得把失败当成 OFF。
    // 1) 未过期且已知 ON → 继续付费判断
    // 2) 同用户「已放行」粘性快照 → 瞬时失败不踢成暂时不可用
    // 3) 否则 fail-closed
    const freshOn =
      isPaymentGateCacheFresh(staleCache) &&
      staleCache?.switchReadOk === true &&
      staleCache.switchEnabled === true
    if (freshOn) {
      switchEnabled = true
      switchReadOk = true
      billing = billingFromCache(staleCache)
    } else if (isPaymentGateStickyAllow(staleCache)) {
      return { ...staleCache, fromCache: true, stickyAllow: true }
    } else {
      fetchFailed = true
      switchEnabled = true
    }
  }

  if (!billingResult.skipped && !fetchFailed) {
    if (billingResult.ok && billingResult.row) {
      billing = billingResult.row
    } else if (!billingResult.ok) {
      if (isPaymentGateStickyAllow(staleCache)) {
        return { ...staleCache, fromCache: true, stickyAllow: true }
      }
      if (switchEnabled) fetchFailed = true
    }
  }

  if (fetchFailed && isPaymentGateStickyAllow(staleCache)) {
    return { ...staleCache, fromCache: true, stickyAllow: true }
  }

  const access = resolvePaymentAccess({
    switchEnabled,
    isAuthed,
    isPaid: billing.isPaid === true,
    fetchFailed
  })

  const billingReadOk = billingResult.skipped === true || billingResult.ok === true

  const snapshot = {
    switchEnabled,
    switchReadOk,
    billingReadOk,
    isAuthed,
    isPaid: billing.isPaid === true,
    paymentChoice: billing.paymentChoice,
    deactivatePurgedAt: billing.deactivatePurgedAt,
    unpaidGraceExpiresAt: billing.unpaidGraceExpiresAt,
    unpaidPurgedAt: billing.unpaidPurgedAt,
    fetchFailed,
    access,
    cacheUserId: paymentGateCacheUserKey(userId),
    fetchedAt: Date.now(),
    fromCache: false
  }

  // 仅在成功读到开关且 billing 未失败时写入缓存，避免把「跳过/失败」空壳当成 last-known-good
  if (sessionStore && switchReadOk && !fetchFailed && billingReadOk) {
    await writePaymentGateSessionCache(sessionStore, snapshot, userId)
  }

  // 2026-12-07：禁止客户端自动 purge / 自动宽限起算。
  // 清业务数据仅管理台手动触发（admin_manual_purge_user_data）。
  // onPurged / skipSideEffects 保留参数兼容，不再有自动副作用。

  return snapshot
}

/** 打开 Checkout（由 sibling「付费状态」PR 提供 Edge Function；此处只调）。 */
export async function createCheckoutSession(options) {
  const supabaseUrl = (options.supabaseUrl || SUPABASE_URL).replace(/\/$/, '')
  const fetchFn = options.fetchImpl || fetch
  const res = await fetchFn(`${supabaseUrl}/functions/v1/create-checkout`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.accessToken}`,
      apikey: options.anonKey || SUPABASE_ANON_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({})
  })
  const body = await parseRest(res)
  if (!body?.url) throw toError({ message: 'checkout url missing', status: 502 })
  return body
}
