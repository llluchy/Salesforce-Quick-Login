/**
 * background 第二道门：openToolWindow / 对象搜索 / 浮动栏可见性。
 * 小工具认自然日票；主界面严检在 usePaymentGate(force) 侧吊销。
 */

import { STORAGE_KEY_SESSION } from './constants.js'
import { loadPaymentGateSnapshot } from './paymentGateApi.js'
import { planPaymentToolGate, resolvePaymentAccess } from './paymentAccess.js'
import { mergeToolFloatVisibleWithGate } from './toolFloatRailSync.js'
import { raceWithTimeout, safeSendResponse } from './extensionMessaging.js'
import {
  hasValidToolsDayTicket,
  isToolsDayTicketValid,
  issueToolsDayTicket,
  readToolsDeviceWarn,
  readToolsDayTicket
} from './toolsDayTicket.js'
import { logToolsDayTicketAssert } from './toolsDayTicketDebug.js'

export const PAYMENT_GATE_ACTIONS = new Set([
  'getPaymentAccess',
  'refreshPaymentGate'
])

/** assertToolsAllowed 默认上限：避免 SW fetch 挂死导致 message port 提前关闭 */
export const ASSERT_TOOLS_ALLOWED_TIMEOUT_MS = 8_000

export function createPaymentGateMessageHandler(options = {}) {
  const storage = options.storage || (typeof chrome !== 'undefined' ? chrome.storage : null)
  const defaultAssertTimeoutMs =
    typeof options.assertTimeoutMs === 'number'
      ? options.assertTimeoutMs
      : ASSERT_TOOLS_ALLOWED_TIMEOUT_MS

  async function resolveSnapshot(force = false) {
    return loadPaymentGateSnapshot({
      storage,
      force,
      supabaseUrl: options.supabaseUrl,
      anonKey: options.anonKey,
      fetchImpl: options.fetchImpl,
      skipSideEffects: options.skipSideEffects === true
    })
  }

  async function readSessionUserId() {
    try {
      const data = await storage?.local?.get?.(STORAGE_KEY_SESSION)
      return data?.[STORAGE_KEY_SESSION]?.user?.id || null
    } catch {
      return null
    }
  }

  async function toolsTicketGate() {
    const userId = await readSessionUserId()
    const ticket = await readToolsDayTicket(storage)
    const ok = userId
      ? isToolsDayTicketValid(ticket, { userId })
      : isToolsDayTicketValid(ticket)
    if (!ok) return null
    const deviceWarn = await readToolsDeviceWarn(storage)
    return {
      ok: true,
      snapshot: null,
      decision: 'proceed',
      via: 'tools_day_ticket',
      deviceWarn: deviceWarn === true,
      ticket
    }
  }

  async function maybeIssueFromSnapshot(snapshot, reason = 'payment_gate_allow') {
    if (snapshot?.access?.allow !== true) return
    const uid =
      snapshot.cacheUserId && snapshot.cacheUserId !== '__anon__'
        ? snapshot.cacheUserId
        : await readSessionUserId()
    if (uid) await issueToolsDayTicket({ userId: uid, storage, reason })
  }

  // TEMP: tools day ticket debug — assert 放行/拒绝打点
  async function logAssertResult(result) {
    try {
      if (!result || typeof result !== 'object') return
      await logToolsDayTicketAssert({
        ok: result.ok === true,
        reason: result.reason || result.decision || (result.ok ? 'allowed' : 'denied'),
        via: result.via || '',
        storage
      })
    } catch {
      /* debug must not block */
    }
  }

  async function assertToolsAllowedOnce() {
    const ticketHit = await toolsTicketGate()
    if (ticketHit) {
      await logAssertResult({ ...ticketHit, reason: 'tools_day_ticket' })
      return ticketHit
    }

    let snapshot
    try {
      snapshot = await resolveSnapshot(false)
      let decision = planPaymentToolGate(snapshot.access)
      // 瞬时 blocked：强制再读一次（内部会刷 token + 粘性已放行缓存）
      if (decision === 'blocked') {
        try {
          snapshot = await resolveSnapshot(true)
          decision = planPaymentToolGate(snapshot.access)
        } catch {
          /* keep first */
        }
      }
      if (decision === 'proceed') {
        await maybeIssueFromSnapshot(snapshot, 'assert_payment_gate')
        const allowed = { ok: true, snapshot, decision, via: 'payment_gate', reason: 'payment_gate' }
        await logAssertResult(allowed)
        return allowed
      }
      // 云检失败但可能已有票（竞态）：再认一次
      const again = await toolsTicketGate()
      if (again) {
        await logAssertResult({ ...again, reason: 'tools_day_ticket_race' })
        return again
      }
      const denied = {
        ok: false,
        snapshot,
        decision,
        success: false,
        error: decision,
        reason: snapshot.access?.reason || decision
      }
      await logAssertResult(denied)
      return denied
    } catch (error) {
      const again = await toolsTicketGate()
      if (again) {
        await logAssertResult({ ...again, reason: 'tools_day_ticket_after_error' })
        return again
      }
      // 工具入口：无票时读门异常一律 fail-closed
      const denied = {
        ok: false,
        snapshot: null,
        decision: 'blocked',
        success: false,
        error: 'blocked',
        reason: error?.message || 'switch_fetch_failed'
      }
      await logAssertResult(denied)
      return denied
    }
  }

  /**
   * @param {{ timeoutMs?: number }} [opts]
   */
  async function assertToolsAllowed(opts = {}) {
    const timeoutMs =
      typeof opts.timeoutMs === 'number' ? opts.timeoutMs : defaultAssertTimeoutMs
    // 先认票再进可能挂起的云检；超时回调必须同步，避免二次 await storage 再挂死
    return raceWithTimeout(assertToolsAllowedOnce(), timeoutMs, () => {
      const timedOut = {
        ok: false,
        snapshot: null,
        decision: 'blocked',
        success: false,
        error: 'blocked',
        reason: 'gate_timeout'
      }
      // 超时路径不可 await；fire-and-forget 打点
      void logAssertResult(timedOut)
      return timedOut
    })
  }

  function handlePaymentGateMessage(request, _sender, sendResponse) {
    const action = request?.action
    if (!PAYMENT_GATE_ACTIONS.has(action)) return false

    const run = async () => {
      if (action === 'refreshPaymentGate') {
        const snapshot = await resolveSnapshot(true)
        // 工具侧 refresh 不吊销当日票；放行时签发
        await maybeIssueFromSnapshot(snapshot, 'tools_refresh_allow')
        return { success: true, ...snapshot }
      }

      // getPaymentAccess：优先当日票，避免 content 反复刷云
      const sessionUserId = await readSessionUserId()
      if (await hasValidToolsDayTicket(storage, { userId: sessionUserId || undefined })) {
        const deviceWarn = await readToolsDeviceWarn(storage)
        return {
          success: true,
          allow: true,
          reason: 'allowed',
          switchEnabled: true,
          isAuthed: !!sessionUserId,
          isPaid: true,
          via: 'tools_day_ticket',
          deviceWarn: deviceWarn === true,
          access: resolvePaymentAccess({
            switchEnabled: true,
            isAuthed: true,
            isPaid: true
          })
        }
      }
      // 无 session 但票仍在（设备不符清 session 后）
      if (!sessionUserId && (await hasValidToolsDayTicket(storage))) {
        const deviceWarn = await readToolsDeviceWarn(storage)
        return {
          success: true,
          allow: true,
          reason: 'allowed',
          switchEnabled: true,
          isAuthed: false,
          isPaid: true,
          via: 'tools_day_ticket',
          deviceWarn: deviceWarn === true,
          access: resolvePaymentAccess({
            switchEnabled: true,
            isAuthed: true,
            isPaid: true
          })
        }
      }

      const snapshot = await resolveSnapshot(false)
      await maybeIssueFromSnapshot(snapshot, 'get_payment_access_allow')
      return {
        success: true,
        allow: snapshot.access?.allow === true,
        reason: snapshot.access?.reason,
        switchEnabled: snapshot.switchEnabled,
        isAuthed: snapshot.isAuthed,
        isPaid: snapshot.isPaid,
        access: snapshot.access
      }
    }

    run()
      .then((result) => safeSendResponse(sendResponse, result))
      .catch((error) =>
        safeSendResponse(sendResponse, {
          success: false,
          allow: false,
          error: error?.message || String(error),
          access: resolvePaymentAccess({
            switchEnabled: true,
            isAuthed: false,
            isPaid: false,
            fetchFailed: true
          })
        })
      )
    return true
  }

  handlePaymentGateMessage.assertToolsAllowed = assertToolsAllowed
  handlePaymentGateMessage.resolveSnapshot = resolveSnapshot
  return handlePaymentGateMessage
}

/**
 * 浮动栏绘制只跟 getVisible（解锁 + 云端/会话偏好 / 当日小工具票）。
 * 收费门不参与「是否画栏」——避免 need-login 误判导致栏完全不出现；
 * 点击 Apex/SOQL/对象 仍走 assertPaymentToolsAllowed。
 */
export async function resolveToolFloatVisibleWithPaymentGate(getVisible, _assertToolsAllowed) {
  const base = await getVisible()
  return mergeToolFloatVisibleWithGate(base, { ok: true })
}

export async function readLocalSession(storage) {
  const store = storage || chrome.storage
  const data = await store.local.get(STORAGE_KEY_SESSION)
  return data?.[STORAGE_KEY_SESSION] || null
}
