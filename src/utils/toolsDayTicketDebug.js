/**
 * TEMPORARY debug observability for tools day ticket.
 * 临时：网页右侧浮动三钮旁诊断区数据源（content.js）；诊断结束后整文件可删，并拆掉 UI / 打点调用。
 */

import { localCalendarDate } from './dayUnlockKey.js'

/** chrome.storage.local：滚动事件 + 最近签发/吊销/放行拒绝摘要 */
export const TOOLS_DAY_TICKET_DEBUG_KEY = '__sf_tools_day_ticket_debug'

/** 便于全文搜「临时 debug」后拆除 */
export const TOOLS_DAY_TICKET_DEBUG_TEMP = true

const MAX_EVENTS = 40

function storageLocal(storage) {
  if (storage?.local) return storage.local
  if (typeof chrome !== 'undefined' && chrome.storage?.local) return chrome.storage.local
  return null
}

/**
 * 本地自然日票过期时刻：次日 00:00:00.000（本地时区）。
 * @param {string} [dateYmd] YYYY-MM-DD
 * @returns {number} epoch ms
 */
export function toolsDayTicketExpiryMs(dateYmd = localCalendarDate()) {
  if (typeof dateYmd !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateYmd)) {
    const d = new Date()
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime()
  }
  const [y, m, day] = dateYmd.split('-').map((n) => Number(n))
  return new Date(y, m - 1, day + 1, 0, 0, 0, 0).getTime()
}

/**
 * @param {unknown} row
 * @returns {{
 *   events: Array<{ at: number, type: string, message: string, detail?: string }>,
 *   lastIssue?: { at: number, reason: string, userId?: string } | null,
 *   lastRevoke?: { at: number, reason: string } | null,
 *   lastAssert?: { at: number, ok: boolean, reason: string, via?: string } | null,
 *   lastDeviceWarn?: { at: number, warn: boolean } | null
 * }}
 */
export function normalizeToolsDayTicketDebug(row) {
  const empty = {
    events: [],
    lastIssue: null,
    lastRevoke: null,
    lastAssert: null,
    lastDeviceWarn: null
  }
  if (!row || typeof row !== 'object') return empty
  const events = Array.isArray(row.events)
    ? row.events
        .filter((e) => e && typeof e === 'object' && typeof e.at === 'number' && typeof e.message === 'string')
        .map((e) => ({
          at: e.at,
          type: typeof e.type === 'string' ? e.type : 'info',
          message: String(e.message),
          detail: typeof e.detail === 'string' ? e.detail : undefined
        }))
    : []
  return {
    events,
    lastIssue: row.lastIssue && typeof row.lastIssue === 'object' ? row.lastIssue : null,
    lastRevoke: row.lastRevoke && typeof row.lastRevoke === 'object' ? row.lastRevoke : null,
    lastAssert: row.lastAssert && typeof row.lastAssert === 'object' ? row.lastAssert : null,
    lastDeviceWarn:
      row.lastDeviceWarn && typeof row.lastDeviceWarn === 'object' ? row.lastDeviceWarn : null
  }
}

/**
 * @param {{ local?: { get: Function } } | null} [storage]
 */
export async function readToolsDayTicketDebug(storage) {
  const local = storageLocal(storage)
  if (!local?.get) return normalizeToolsDayTicketDebug(null)
  try {
    const data = await local.get(TOOLS_DAY_TICKET_DEBUG_KEY)
    return normalizeToolsDayTicketDebug(data?.[TOOLS_DAY_TICKET_DEBUG_KEY])
  } catch {
    return normalizeToolsDayTicketDebug(null)
  }
}

/**
 * @param {{
 *   type?: string,
 *   message: string,
 *   detail?: string,
 *   at?: number,
 *   patch?: object,
 *   storage?: object
 * }} opts
 */
export async function appendToolsDayTicketDebugEvent(opts = {}) {
  const local = storageLocal(opts.storage)
  if (!local?.get || !local?.set) return null
  const at = typeof opts.at === 'number' ? opts.at : Date.now()
  const message = opts.message != null ? String(opts.message) : ''
  if (!message) return null
  try {
    const prev = await readToolsDayTicketDebug(opts.storage)
    const event = {
      at,
      type: typeof opts.type === 'string' ? opts.type : 'info',
      message,
      detail: opts.detail != null ? String(opts.detail) : undefined
    }
    const events = [...prev.events, event].slice(-MAX_EVENTS)
    const next = {
      ...prev,
      ...(opts.patch && typeof opts.patch === 'object' ? opts.patch : {}),
      events
    }
    await local.set({ [TOOLS_DAY_TICKET_DEBUG_KEY]: next })
    try {
      // eslint-disable-next-line no-console
      console.info('[SFQL toolsDayTicket debug]', event.type, event.message, event.detail || '')
    } catch {
      /* ignore */
    }
    return next
  } catch {
    return null
  }
}

/**
 * @param {{ userId?: string, reason?: string, storage?: object, now?: number }} opts
 */
export async function logToolsDayTicketIssued(opts = {}) {
  const reason = opts.reason || 'issued'
  const at = typeof opts.now === 'number' ? opts.now : Date.now()
  return appendToolsDayTicketDebugEvent({
    storage: opts.storage,
    at,
    type: 'issue',
    message: `issue:${reason}`,
    detail: opts.userId ? `userId=${opts.userId}` : undefined,
    patch: {
      lastIssue: { at, reason, userId: opts.userId ? String(opts.userId) : undefined }
    }
  })
}

/**
 * @param {{ reason?: string, storage?: object, now?: number }} opts
 */
export async function logToolsDayTicketRevoked(opts = {}) {
  const reason = opts.reason || 'revoked'
  const at = typeof opts.now === 'number' ? opts.now : Date.now()
  return appendToolsDayTicketDebugEvent({
    storage: opts.storage,
    at,
    type: 'revoke',
    message: `revoke:${reason}`,
    patch: {
      lastRevoke: { at, reason }
    }
  })
}

/**
 * @param {{ ok: boolean, reason?: string, via?: string, storage?: object, now?: number }} opts
 */
export async function logToolsDayTicketAssert(opts = {}) {
  const ok = opts.ok === true
  const reason = opts.reason || (ok ? 'allowed' : 'denied')
  const via = opts.via || ''
  const at = typeof opts.now === 'number' ? opts.now : Date.now()
  return appendToolsDayTicketDebugEvent({
    storage: opts.storage,
    at,
    type: ok ? 'allow' : 'deny',
    message: `assert:${ok ? 'allow' : 'deny'}:${reason}`,
    detail: via ? `via=${via}` : undefined,
    patch: {
      lastAssert: { at, ok, reason, via: via || undefined }
    }
  })
}

/**
 * @param {{ warn: boolean, storage?: object, now?: number }} opts
 */
export async function logToolsDeviceWarnChange(opts = {}) {
  const warn = opts.warn === true
  const at = typeof opts.now === 'number' ? opts.now : Date.now()
  return appendToolsDayTicketDebugEvent({
    storage: opts.storage,
    at,
    type: 'device_warn',
    message: warn ? 'device_warn:on' : 'device_warn:off',
    patch: {
      lastDeviceWarn: { at, warn }
    }
  })
}
