/**
 * 页面浮动栏可见性同步纯函数（content / 单测共用）。
 * 避免通道抖动或读门失败把已显示的栏卸掉。
 */

/**
 * 根据 getToolFloatVisible 响应当前回显状态。
 * - success + visible:true/false → 采用服务端/合成结果
 * - 失败 / 空响应 → 保持 previous（勿因 lastError 卸栏）
 * @param {boolean} previousVisible
 * @param {{ success?: boolean, visible?: boolean } | null | undefined} res
 * @returns {boolean}
 */
export function nextRailVisibleFromSyncResponse(previousVisible, res) {
  if (!res || res.success !== true) return previousVisible === true
  return res.visible === true
}

/**
 * 将偏好可见性与收费门结果合并。
 * 仅在明确 need-login / need-payment 时强制隐藏；
 * 读门失败或不确定 blocked 时保留偏好（点击入口仍走 assertPaymentToolsAllowed）。
 * @param {{ success?: boolean, visible?: boolean }} base
 * @param {{ ok?: boolean, decision?: string, reason?: string } | null | undefined} gate
 */
export function mergeToolFloatVisibleWithGate(base, gate) {
  if (!base?.success) return base
  if (base.visible !== true) return { ...base }
  if (!gate || gate.ok === true) return { ...base }

  const decision = gate.decision || ''
  if (decision === 'need-login' || decision === 'need-payment') {
    return {
      ...base,
      visible: false,
      paymentBlocked: true,
      paymentReason: gate.reason || decision
    }
  }

  return {
    ...base,
    paymentGateUncertain: true,
    paymentReason: gate.reason || decision || 'switch_fetch_failed'
  }
}
