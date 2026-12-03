// ============================================
// 当日解锁材料（仅自然日有效，不落环境密文）
// ============================================
// 付费制禁止把主密钥/环境密文当成 durable 本地缓存。
// 这里只允许「今日已验证」所需的轻量日界标记 + 仅当日有效的派生密钥包装，
// 供同日再次打开插件时免密；跨自然日（本地时区 0 点）即失效并清除。

/** chrome.storage.local：{ date: 'YYYY-MM-DD', jwk }，仅当日有效 */
export const DAY_UNLOCK_STORAGE_KEY = '__sf_day_unlock'

/** chrome.storage.session：与 sf_userKeyJwk 配对的本地日历日 */
export const SESSION_KEY_UNLOCK_DAY = 'sf_unlock_day'

/**
 * 用户本地时区的自然日 YYYY-MM-DD（非 UTC）。
 * @param {Date} [d]
 * @returns {string}
 */
export function localCalendarDate(d = new Date()) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * @param {{ date?: string, jwk?: object } | null | undefined} pack
 * @param {string} [today]
 * @returns {boolean}
 */
export function isDayUnlockPackValid(pack, today = localCalendarDate()) {
  return !!(pack && pack.jwk && typeof pack.date === 'string' && pack.date === today)
}

/**
 * @param {string | null | undefined} day
 * @param {string} [today]
 * @returns {boolean}
 */
export function isSameUnlockDay(day, today = localCalendarDate()) {
  return typeof day === 'string' && day.length > 0 && day === today
}
