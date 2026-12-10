/**
 * 页面浮动栏可见性同步纯函数（content / 单测共用）。
 * 避免通道抖动或读门失败把已显示的栏卸掉。
 */

/**
 * @param {boolean | null} railVisible null=未知，true=应显示，false=明确隐藏
 * @returns {boolean}
 */
export function shouldRemountRail(railVisible) {
  // 仅在明确 false 时不补挂；未知也要补挂，避免初值卡住永不显示
  return railVisible !== false
}

/**
 * 根据 getToolFloatVisible 响应当前回显状态。
 * - success + visible → 采用结果
 * - success + loginRequired 且当前已显示 → 保持显示（防误判/抖动卸栏；登出靠广播 false）
 * - success + loginRequired 且未知（null）→ 保持 null（勿钉死 false；等解锁广播/下次同步）
 * - success + loginRequired 且已明确 false → 保持 false
 * - 失败 / 空响应 → 已明确 false 保持 false；否则倾向显示（null/true → true）
 * @param {boolean | null} previousVisible
 * @param {{ success?: boolean, visible?: boolean, loginRequired?: boolean } | null | undefined} res
 * @returns {boolean | null}
 */
export function nextRailVisibleFromSyncResponse(previousVisible, res) {
  if (!res || res.success !== true) {
    if (previousVisible === false) return false
    return true
  }
  if (res.visible !== true && res.loginRequired) {
    if (previousVisible === true) return true
    if (previousVisible === false) return false
    return null
  }
  return res.visible === true
}

/**
 * 浮动栏「是否绘制」不再合成收费门：偏好/解锁态由 getVisible 决定；
 * 点击工具入口仍走 assertPaymentToolsAllowed。
 * 保留此函数供单测与兼容调用；对显示路径应直接返回 base。
 * @param {{ success?: boolean, visible?: boolean }} base
 * @param {{ ok?: boolean, decision?: string, reason?: string } | null | undefined} _gate
 */
export function mergeToolFloatVisibleWithGate(base, _gate) {
  if (!base?.success) return base
  return { ...base }
}
