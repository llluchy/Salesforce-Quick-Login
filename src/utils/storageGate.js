/**
 * 存储层收费门：读/写是否应被客户端提前拦住。
 * 写：未付费 / 门闩失败都挡。
 * 读：仅明确未付费/未登录挡；门闩网络失败放行，交给 RLS。
 */
export function allowStorageAccess(snapshot, { forWrite = false } = {}) {
  if (!snapshot || snapshot.access?.allow !== false) {
    return { ok: true, degraded: false }
  }
  if (!forWrite && snapshot.fetchFailed === true) {
    return { ok: true, degraded: true }
  }
  return { ok: false, degraded: false }
}
