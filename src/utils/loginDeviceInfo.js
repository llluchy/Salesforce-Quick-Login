// ============================================
// 登录设备信息采集（可读 OS / 浏览器 / IP）
// ============================================
// 用于 user_secrets 最近登录快照与 login_logs 审计行。
// IP 经公共查询接口获取；失败时留空，不阻断登录。
// ============================================

const IPIFY_URL = 'https://api.ipify.org?format=json'
const IP_TIMEOUT_MS = 2500

const OS_LABELS = {
  mac: 'macOS',
  win: 'Windows',
  linux: 'Linux',
  cros: 'Chrome OS',
  android: 'Android',
  openbsd: 'OpenBSD',
  fuchsia: 'Fuchsia'
}

/**
 * 从 User-Agent 解析可读浏览器名（含主版本号）。
 * @param {string} [ua]
 * @returns {string|null}
 */
export function parseBrowserLabel(ua) {
  const s = String(ua || '').trim()
  if (!s) return null

  const edge = s.match(/\bEdg(?:e|A|iOS)?\/(\d+)/i)
  if (edge) return `Edge ${edge[1]}`

  const opera = s.match(/\b(?:OPR|Opera)\/(\d+)/i)
  if (opera) return `Opera ${opera[1]}`

  const firefox = s.match(/\bFirefox\/(\d+)/i)
  if (firefox) return `Firefox ${firefox[1]}`

  const chrome = s.match(/\bChrome\/(\d+)/i)
  if (chrome && !/\bEdg(?:e|A|iOS)?\//i.test(s) && !/\bOPR\//i.test(s)) {
    return `Chrome ${chrome[1]}`
  }

  const safari = s.match(/\bVersion\/(\d+).+Safari\//i)
  if (safari && !/\bChrome\//i.test(s)) return `Safari ${safari[1]}`

  if (/Safari\//i.test(s) && !/\bChrome\//i.test(s)) return 'Safari'
  if (/Chrome\//i.test(s)) return 'Chrome'
  return null
}

/**
 * 从 UA / platformInfo 解析可读电脑/系统名。
 * @param {string} [ua]
 * @param {{ os?: string }|null} [platformInfo] chrome.runtime.getPlatformInfo 结果
 * @returns {string|null}
 */
export function parseDeviceLabel(ua, platformInfo = null) {
  const osKey = platformInfo?.os
  if (osKey && OS_LABELS[osKey]) {
    if (osKey === 'win') {
      const s = String(ua || '')
      if (/Windows NT 10\.0/i.test(s)) return 'Windows 10/11'
      if (/Windows NT 6\.3/i.test(s)) return 'Windows 8.1'
      if (/Windows NT 6\.1/i.test(s)) return 'Windows 7'
      return 'Windows'
    }
    if (osKey === 'mac') {
      const m = String(ua || '').match(/Mac OS X (\d+[._]\d+)/i)
      if (m) return `macOS ${m[1].replace('_', '.')}`
      return 'macOS'
    }
    return OS_LABELS[osKey]
  }

  const s = String(ua || '')
  if (/Windows NT 10\.0/i.test(s)) return 'Windows 10/11'
  if (/Windows/i.test(s)) return 'Windows'
  if (/Mac OS X/i.test(s) || /Macintosh/i.test(s)) return 'macOS'
  if (/CrOS/i.test(s)) return 'Chrome OS'
  if (/Android/i.test(s)) return 'Android'
  if (/iPhone|iPad|iPod/i.test(s)) return 'iOS'
  if (/Linux/i.test(s)) return 'Linux'
  return null
}

/**
 * @returns {Promise<{ os?: string }|null>}
 */
async function readPlatformInfo() {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.getPlatformInfo) {
      return await new Promise((resolve) => {
        try {
          chrome.runtime.getPlatformInfo((info) => resolve(info || null))
        } catch {
          resolve(null)
        }
      })
    }
  } catch {
    /* ignore */
  }
  return null
}

/**
 * 查询公网 IP；超时或失败返回 null。
 * @returns {Promise<string|null>}
 */
export async function fetchClientIp(fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') return null
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = setTimeout(() => {
    try { ctrl?.abort() } catch { /* ignore */ }
  }, IP_TIMEOUT_MS)
  try {
    const res = await fetchImpl(IPIFY_URL, {
      method: 'GET',
      signal: ctrl?.signal,
      cache: 'no-store'
    })
    if (!res?.ok) return null
    const data = await res.json()
    const ip = typeof data?.ip === 'string' ? data.ip.trim() : ''
    return ip || null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 采集一次登录可用的设备快照。
 * @returns {Promise<{ device: string|null, browser: string|null, ip: string|null, userAgent: string|null }>}
 */
export async function collectLoginDeviceInfo(options = {}) {
  const ua =
    typeof options.userAgent === 'string'
      ? options.userAgent
      : (typeof navigator !== 'undefined' ? navigator.userAgent : '') || ''

  const platformInfo =
    options.platformInfo !== undefined
      ? options.platformInfo
      : await readPlatformInfo()

  const ip =
    options.ip !== undefined
      ? options.ip
      : await fetchClientIp(options.fetchImpl)

  return {
    device: parseDeviceLabel(ua, platformInfo),
    browser: parseBrowserLabel(ua),
    ip: ip || null,
    userAgent: ua || null
  }
}

function normLabel(value) {
  const s = typeof value === 'string' ? value.trim() : ''
  return s || null
}

/**
 * 浏览器族名（去掉主版本号），避免自动升级误判为异地登录。
 * 例：`Chrome 120` → `chrome`
 * @param {string|null|undefined} label
 * @returns {string|null}
 */
export function browserFamily(label) {
  const s = normLabel(label)
  if (!s) return null
  return s.replace(/\s+\d+(?:\.\d+)*$/u, '').toLowerCase() || null
}

/**
 * 判断两次登录是否同一设备环境（电脑/OS + 浏览器族 + IP）。
 * - 服务端尚无任何上次快照：视为同设备（首次 / 旧数据）
 * - 仅比较上次有值的字段；当前 IP 取失败时不因 IP 判异地
 * @param {{ device?: string|null, browser?: string|null, ip?: string|null }|null|undefined} previous
 * @param {{ device?: string|null, browser?: string|null, ip?: string|null }|null|undefined} current
 * @returns {boolean}
 */
export function isSameLoginDevice(previous, current) {
  const prev = previous || {}
  const curr = current || {}
  const prevDevice = normLabel(prev.device)
  const prevBrowser = normLabel(prev.browser)
  const prevIp = normLabel(prev.ip)

  if (!prevDevice && !prevBrowser && !prevIp) return true

  if (prevDevice && prevDevice !== normLabel(curr.device)) return false
  if (prevBrowser && browserFamily(prevBrowser) !== browserFamily(curr.browser)) return false
  if (prevIp && normLabel(curr.ip) && prevIp !== normLabel(curr.ip)) return false
  return true
}

/**
 * 把上次登录快照格式成一句可读摘要（缺字段自动跳过）。
 * @param {{ device?: string|null, browser?: string|null, ip?: string|null }|null|undefined} snapshot
 * @returns {string}
 */
export function formatLoginDeviceSummary(snapshot) {
  const parts = []
  const device = normLabel(snapshot?.device)
  const browser = normLabel(snapshot?.browser)
  const ip = normLabel(snapshot?.ip)
  if (device) parts.push(device)
  if (browser) parts.push(browser)
  if (ip) parts.push(ip)
  return parts.join(' · ')
}
