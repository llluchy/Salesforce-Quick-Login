/**
 * background 第二道门：openToolWindow / 对象搜索 / 浮动栏可见性。
 */

import { STORAGE_KEY_SESSION } from './constants.js'
import { loadPaymentGateSnapshot } from './paymentGateApi.js'
import { planPaymentToolGate, resolvePaymentAccess } from './paymentAccess.js'
import { mergeToolFloatVisibleWithGate } from './toolFloatRailSync.js'
import { raceWithTimeout, safeSendResponse } from './extensionMessaging.js'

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

  async function assertToolsAllowedOnce() {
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
        return { ok: true, snapshot, decision }
      }
      return {
        ok: false,
        snapshot,
        decision,
        success: false,
        error: decision,
        reason: snapshot.access?.reason || decision
      }
    } catch (error) {
      // 工具入口：读门异常一律 fail-closed，不可当开关 OFF
      return {
        ok: false,
        snapshot: null,
        decision: 'blocked',
        success: false,
        error: 'blocked',
        reason: error?.message || 'switch_fetch_failed'
      }
    }
  }

  /**
   * @param {{ timeoutMs?: number }} [opts]
   */
  async function assertToolsAllowed(opts = {}) {
    const timeoutMs =
      typeof opts.timeoutMs === 'number' ? opts.timeoutMs : defaultAssertTimeoutMs
    return raceWithTimeout(assertToolsAllowedOnce(), timeoutMs, () => ({
      ok: false,
      snapshot: null,
      decision: 'blocked',
      success: false,
      error: 'blocked',
      reason: 'gate_timeout'
    }))
  }

  function handlePaymentGateMessage(request, _sender, sendResponse) {
    const action = request?.action
    if (!PAYMENT_GATE_ACTIONS.has(action)) return false

    const run = async () => {
      if (action === 'refreshPaymentGate') {
        const snapshot = await resolveSnapshot(true)
        return { success: true, ...snapshot }
      }
      const snapshot = await resolveSnapshot(false)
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
 * 浮动栏绘制只跟 getVisible（解锁 + 云端/会话偏好）。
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
