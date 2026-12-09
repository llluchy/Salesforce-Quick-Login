/**
 * Service Worker / 工具窗侧：用 refresh_token 静默续期 `__sf_supabase_session`。
 * Side Panel 关掉后 supabase-js autoRefresh 停转，过期 access_token 会把付费门 / 浮动栏打成「暂时不可用」。
 */

import { STORAGE_KEY_SESSION } from './constants.js'
import { SUPABASE_ANON_KEY, SUPABASE_URL } from './supabaseConfig.js'

/** access_token 距过期少于此阈值则先刷（毫秒） */
export const SESSION_REFRESH_SKEW_MS = 60_000

/**
 * @param {object | null | undefined} session
 * @param {number} [now]
 * @param {number} [skewMs]
 */
export function sessionAccessTokenNeedsRefresh(
  session,
  now = Date.now(),
  skewMs = SESSION_REFRESH_SKEW_MS
) {
  if (!session?.access_token || !session?.refresh_token) return false
  const expiresAtSec = Number(session.expires_at)
  if (!Number.isFinite(expiresAtSec) || expiresAtSec <= 0) {
    // 无 expires_at 时不强制刷；留给 401 后再刷
    return false
  }
  return expiresAtSec * 1000 <= now + skewMs
}

function toError(error) {
  if (error instanceof Error) return error
  const err = new Error(error?.message || 'session refresh failed')
  if (error?.status) err.status = error.status
  return err
}

/**
 * 调用 GoTrue refresh；成功则写回 chrome.storage.local（若提供 storage）。
 * @param {{
 *   session?: object | null,
 *   storage?: { local?: { get?: Function, set?: Function } },
 *   supabaseUrl?: string,
 *   anonKey?: string,
 *   fetchImpl?: typeof fetch,
 *   force?: boolean
 * }} [options]
 * @returns {Promise<object | null>} 刷新后的 session；无需刷或失败返回原 session / null
 */
export async function ensureFreshSupabaseSession(options = {}) {
  const storage = options.storage || (typeof chrome !== 'undefined' ? chrome.storage : null)
  const fetchFn = options.fetchImpl || fetch
  const supabaseUrl = (options.supabaseUrl || SUPABASE_URL).replace(/\/$/, '')
  const anonKey = options.anonKey || SUPABASE_ANON_KEY

  let session = options.session || null
  if (!session) {
    try {
      const data = await storage?.local?.get?.(STORAGE_KEY_SESSION)
      session = data?.[STORAGE_KEY_SESSION] || null
    } catch {
      session = null
    }
  }

  if (!session?.refresh_token) return session

  const force = options.force === true
  if (!force && !sessionAccessTokenNeedsRefresh(session)) {
    return session
  }

  const url = `${supabaseUrl}/auth/v1/token?grant_type=refresh_token`
  let res
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({ refresh_token: session.refresh_token })
    })
  } catch {
    return session
  }

  const text = await res.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }

  if (!res.ok || !body?.access_token) {
    // refresh_token 真正失效时保留旧 session，由上层按 401 / SIGNED_OUT 处理
    return session
  }

  const next = {
    ...session,
    access_token: body.access_token,
    refresh_token: body.refresh_token || session.refresh_token,
    expires_in: body.expires_in,
    expires_at:
      typeof body.expires_at === 'number'
        ? body.expires_at
        : Math.floor(Date.now() / 1000) + (Number(body.expires_in) || 3600),
    token_type: body.token_type || session.token_type || 'bearer',
    user: body.user || session.user
  }

  try {
    if (storage?.local?.set) {
      await storage.local.set({ [STORAGE_KEY_SESSION]: next })
    }
  } catch {
    /* ignore persist errors; still return refreshed token for this call */
  }

  return next
}

export function sessionRefreshError(status, message) {
  return toError({ status, message })
}
