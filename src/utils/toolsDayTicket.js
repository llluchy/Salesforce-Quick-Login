/**
 * 小工具自然日通行证（与主界面严检拆档）。
 *
 * 签发：当日首次付费门放行（已付费或开关 OFF）后写入。
 * 有效：本地自然日 + 同 userId；跨日自动失效。
 * 吊销：主窗口强制云检确认未付费/退款，或用户主动退出。
 * 设备/IP 不符：不吊销；仅打警告旗，小工具可继续用。
 *
 * TEMP: tools day ticket debug — issue/revoke/deviceWarn 会写滚动日志，便于页面浮栏诊断；拆除时去掉 debug import 与调用。
 */

import { localCalendarDate } from './dayUnlockKey.js'
import {
  logToolsDayTicketIssued,
  logToolsDayTicketRevoked,
  logToolsDeviceWarnChange
} from './toolsDayTicketDebug.js'

/** chrome.storage.local：{ date, userId, issuedAt } */
export const TOOLS_DAY_TICKET_KEY = '__sf_tools_day_ticket'

/** chrome.storage.local：设备/IP 不符后给小工具的警告旗（不停用） */
export const TOOLS_DEVICE_WARN_KEY = '__sf_tools_device_warn'

/**
 * @param {{ date?: string, userId?: string, issuedAt?: number } | null | undefined} ticket
 * @param {{ userId?: string | null, today?: string }} [opts]
 * @returns {boolean}
 */
export function isToolsDayTicketValid(ticket, opts = {}) {
  const today = opts.today || localCalendarDate()
  if (!ticket || typeof ticket !== 'object') return false
  if (typeof ticket.date !== 'string' || ticket.date !== today) return false
  if (typeof ticket.userId !== 'string' || !ticket.userId) return false
  if (opts.userId != null && opts.userId !== '' && String(opts.userId) !== ticket.userId) {
    return false
  }
  return true
}

function storageLocal(storage) {
  if (storage?.local) return storage.local
  if (typeof chrome !== 'undefined' && chrome.storage?.local) return chrome.storage.local
  return null
}

/**
 * @param {{ local?: { get: Function } } | null} [storage]
 */
export async function readToolsDayTicket(storage) {
  const local = storageLocal(storage)
  if (!local?.get) return null
  try {
    const data = await local.get(TOOLS_DAY_TICKET_KEY)
    const ticket = data?.[TOOLS_DAY_TICKET_KEY] || null
    return ticket && typeof ticket === 'object' ? ticket : null
  } catch {
    return null
  }
}

/**
 * @param {{
 *   userId: string,
 *   storage?: { local?: { set: Function } },
 *   now?: number,
 *   today?: string,
 *   reason?: string
 * }} opts
 */
export async function issueToolsDayTicket(opts = {}) {
  const userId = opts.userId ? String(opts.userId) : ''
  if (!userId) return null
  const local = storageLocal(opts.storage)
  if (!local?.set) return null
  const ticket = {
    date: opts.today || localCalendarDate(),
    userId,
    issuedAt: typeof opts.now === 'number' ? opts.now : Date.now()
  }
  try {
    await local.set({ [TOOLS_DAY_TICKET_KEY]: ticket })
    // TEMP: tools day ticket debug
    try {
      await logToolsDayTicketIssued({
        userId,
        reason: opts.reason || 'issue',
        storage: opts.storage,
        now: ticket.issuedAt
      })
    } catch {
      /* debug must not block */
    }
    return ticket
  } catch {
    return null
  }
}

/**
 * @param {{ local?: { remove: Function } } | null} [storage]
 * @param {string} [reason]
 */
export async function revokeToolsDayTicket(storage, reason = 'revoke') {
  const local = storageLocal(storage)
  if (!local?.remove) return
  try {
    await local.remove([TOOLS_DAY_TICKET_KEY, TOOLS_DEVICE_WARN_KEY])
    // TEMP: tools day ticket debug
    try {
      await logToolsDayTicketRevoked({ reason, storage })
    } catch {
      /* debug must not block */
    }
  } catch {
    /* ignore */
  }
}

/**
 * @param {{ local?: { get: Function } } | null} [storage]
 * @param {{ userId?: string | null, today?: string }} [opts]
 */
export async function hasValidToolsDayTicket(storage, opts = {}) {
  const ticket = await readToolsDayTicket(storage)
  return isToolsDayTicketValid(ticket, opts)
}

/**
 * @param {boolean} warn
 * @param {{ local?: { set: Function, remove: Function } } | null} [storage]
 */
export async function setToolsDeviceWarn(warn, storage) {
  const local = storageLocal(storage)
  if (!local) return
  try {
    if (warn) {
      if (local.set) {
        await local.set({
          [TOOLS_DEVICE_WARN_KEY]: {
            at: Date.now(),
            date: localCalendarDate()
          }
        })
      }
    } else if (local.remove) {
      await local.remove(TOOLS_DEVICE_WARN_KEY)
    }
    // TEMP: tools day ticket debug
    try {
      await logToolsDeviceWarnChange({ warn: warn === true, storage })
    } catch {
      /* debug must not block */
    }
  } catch {
    /* ignore */
  }
}

/**
 * @param {{ local?: { get: Function } } | null} [storage]
 * @param {string} [today]
 */
export async function readToolsDeviceWarn(storage, today = localCalendarDate()) {
  const local = storageLocal(storage)
  if (!local?.get) return false
  try {
    const data = await local.get(TOOLS_DEVICE_WARN_KEY)
    const row = data?.[TOOLS_DEVICE_WARN_KEY]
    if (!row || typeof row !== 'object') return false
    if (typeof row.date === 'string' && row.date !== today) return false
    return true
  } catch {
    return false
  }
}

/**
 * 主窗口强制云检后的票务副作用：已放行则签发；确认未付费则吊销。
 * 网络失败 / unknown_blocked 不吊销（小工具可续用当日票）。
 *
 * @param {{
 *   snapshot: object,
 *   userId?: string | null,
 *   force?: boolean,
 *   storage?: object
 * }} opts
 * @returns {Promise<'issued' | 'revoked' | 'kept' | 'noop'>}
 */
export async function syncToolsDayTicketFromMainGate(opts = {}) {
  const snapshot = opts.snapshot
  if (!snapshot || typeof snapshot !== 'object') return 'noop'

  const userId =
    opts.userId ||
    (snapshot.cacheUserId && snapshot.cacheUserId !== '__anon__'
      ? snapshot.cacheUserId
      : null)

  const definitive =
    snapshot.switchReadOk === true &&
    snapshot.billingReadOk !== false &&
    snapshot.fetchFailed !== true &&
    !snapshot.stickyAllow

  if (snapshot.access?.allow === true) {
    const id = userId || (await readToolsDayTicket(opts.storage))?.userId
    if (id) {
      await issueToolsDayTicket({
        userId: id,
        storage: opts.storage,
        reason: opts.force === true ? 'main_force_allow' : 'main_gate_allow'
      })
      return 'issued'
    }
    return 'noop'
  }

  // 仅主窗口强制云检确认未付费/退款时吊销
  if (
    opts.force === true &&
    definitive &&
    snapshot.switchEnabled === true &&
    snapshot.isPaid !== true
  ) {
    await revokeToolsDayTicket(
      opts.storage,
      snapshot.access?.reason === 'payment_required'
        ? 'main_force_unpaid'
        : `main_force_revoke:${snapshot.access?.reason || 'unpaid'}`
    )
    return 'revoked'
  }

  return 'kept'
}
