// ============================================
// 用户认证状态管理
// ============================================
// 职责：
// 1. 注册 / 登录 / 登出 / 修改密码 / 忘记密码
// 2. 派生并持有 AES 主密钥（CryptoKey, non-extractable）
// 3. 同步 Supabase session 到 chrome.storage.local（供 background.js 使用）
// 4. 暴露 currentUser / cryptoKey / isAuthed 响应式状态
// ============================================

import { ref, readonly } from 'vue'
import { getSupabase } from './useSupabase'
import { deriveKey, generateSalt, bytesToBase64, exportKeyToJwk, importKeyFromJwk } from '../utils/crypto'
import {
  collectLoginDeviceInfo,
  formatLoginDeviceSummary,
  isSameLoginDevice
} from '../utils/loginDeviceInfo'
import { SESSION_KEY_LOGGED_IN, STORAGE_KEY_SESSION } from '../utils/constants'
import {
  DAY_UNLOCK_STORAGE_KEY,
  SESSION_KEY_UNLOCK_DAY,
  isDayUnlockPackValid,
  isSameUnlockDay,
  localCalendarDate
} from '../utils/dayUnlockKey.js'
import {
  CRYPTO_KEY_STORAGE_KEY,
  SESSION_ACCOUNT_SECRET_KEYS,
  clearLocalAccountSecrets,
  scrubLocalBusinessAndMasterKey
} from '../utils/localAccountSecrets.js'
import {
  canUnlockWithKey,
  isTransientCloudKeyFailure,
  verifyCloudKey
} from '../utils/cloudKeyGate.js'
import { decryptFailedMessage } from '../utils/decryptToast.js'
import { signOutToolFloat } from '../utils/toolFloatPref.js'
import { refreshLocale, resetLocaleAfterLogout } from './useLocale.js'
import { WELCOME_PAGE_URL, RECOVERY_PAGE_URL } from '../utils/supabaseConfig'
import { t } from '../i18n'
import { carryTrashFlags } from '../utils/envTrash'
import { localizeAuthErrorMessage } from '../utils/authErrors'
import {
  decryptDiag,
  emailDomain,
  errMsg,
  errType,
  idSuffix
} from '../utils/decryptDiag'
import {
  assertEnvFetchComplete,
  canUpdateAuthPassword
} from '../utils/passwordReencrypt'
import {
  ensureUserAgreementFromAuthMeta,
  supabaseUserAgreementIo,
  writeUserAgreementOnce
} from '../utils/userAgreement'

const CRYPTO_KEY_KEY = CRYPTO_KEY_STORAGE_KEY
const LAST_LOGIN_DATE_KEY = '__sf_last_login_date'
const LOGIN_COUNT_KEY = '__sf_login_count'

const SESSION_KEY_USER_KEY_JWK = 'sf_userKeyJwk'

// ============================================
// 全局单例状态（多个组件共享同一份认证态）
// ============================================
const currentUser = ref(null)        // { id, email }
const cryptoKey = ref(null)          // CryptoKey（AES-256-GCM 主密钥）
const isAuthed = ref(false)
const isLoading = ref(false)
const authError = ref(null)
let _saltBytes = null                // 当前用户的 salt（Uint8Array，内存中）

// 标记是否已初始化 onAuthStateChange 监听
let _listenerInitialized = false

// ============================================
// 每日密码计数器（用于「每日至少输入一次密码」）
// ============================================
const UNLOCK_COUNT_KEY = '__sf_pwd_unlock_count'
const UNLOCK_DATE_KEY = '__sf_pwd_unlock_date'

/**
 * 读取浏览器存储（兼容 chrome.storage.local 和 localStorage）
 */
function getStorage() {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return {
      type: 'chrome',
      get: async (keys) => {
        const r = await chrome.storage.local.get(keys)
        return r
      },
      set: async (obj) => {
        await chrome.storage.local.set(obj)
      },
      remove: async (keys) => {
        await chrome.storage.local.remove(keys)
      }
    }
  }
  return {
    type: 'local',
    get: async (keys) => {
      const r = {}
      const keyArr = Array.isArray(keys) ? keys : [keys]
      for (const k of keyArr) {
        const v = localStorage.getItem(k)
        if (v !== null) {
          try { r[k] = JSON.parse(v) } catch { r[k] = v }
        }
      }
      return r
    },
    set: async (obj) => {
      for (const [k, v] of Object.entries(obj)) {
        try { localStorage.setItem(k, JSON.stringify(v)) } catch {}
      }
    },
    remove: async (keys) => {
      const keyArr = Array.isArray(keys) ? keys : [keys]
      for (const k of keyArr) {
        try { localStorage.removeItem(k) } catch {}
      }
    }
  }
}

/**
 * 读取每日解锁计数（自动处理跨天重置；按本地自然日）
 * @returns {Promise<{count: number, date: string, needPassword: boolean}>}
 */
async function getUnlockStatus() {
  const s = getStorage()
  const r = await s.get([UNLOCK_COUNT_KEY, UNLOCK_DATE_KEY])
  const today = localCalendarDate()
  const lastDate = r[UNLOCK_DATE_KEY] || null
  const lastCount = typeof r[UNLOCK_COUNT_KEY] === 'number' ? r[UNLOCK_COUNT_KEY] : 0

  if (!lastDate) {
    // 第一次使用，无记录
    return { count: 0, date: today, needPassword: true, isFirstTime: true }
  }
  if (lastDate !== today) {
    // 跨天，计数归零
    return { count: 0, date: today, needPassword: true, isFirstTime: false }
  }
  // 同一天
  return {
    count: lastCount,
    date: today,
    needPassword: lastCount <= 0,
    isFirstTime: false
  }
}

/**
 * 密码输入成功时调用：count + 1
 */
async function incrementUnlockCount() {
  const s = getStorage()
  const status = await getUnlockStatus()
  await s.set({
    [UNLOCK_COUNT_KEY]: status.count + 1,
    [UNLOCK_DATE_KEY]: status.date
  })
}

/**
 * 登出时清除解锁记录
 */
async function clearUnlockRecord() {
  const s = getStorage()
  await s.set({
    [UNLOCK_COUNT_KEY]: 0,
    [UNLOCK_DATE_KEY]: '',
    [LAST_LOGIN_DATE_KEY]: '',
    [LOGIN_COUNT_KEY]: 0
  })
  await clearDayUnlockKey()
}

/**
 * 付费制：禁止把无限期主密钥 JWK 落到 chrome.storage.local。
 * 历史残留一律清掉，避免「本地错钥 → 写回云端」。
 * 当日解锁包装走 DAY_UNLOCK_STORAGE_KEY，不走本键。
 */
async function clearCryptoKey() {
  const s = getStorage()
  if (typeof s.remove === 'function') {
    await s.remove(CRYPTO_KEY_KEY)
    return
  }
  await s.set({ [CRYPTO_KEY_KEY]: null })
}

/**
 * 写入仅当日有效的派生密钥包装（不落环境密文）。
 * 供同日再次打开插件免密；跨本地自然日失效。
 */
async function saveDayUnlockKey(key) {
  if (!key) return
  try {
    const jwk = await exportKeyToJwk(key)
    const s = getStorage()
    await s.set({
      [DAY_UNLOCK_STORAGE_KEY]: {
        date: localCalendarDate(),
        jwk
      }
    })
  } catch (e) {
    logError('保存当日解锁包装失败', e)
  }
}

async function clearDayUnlockKey() {
  const s = getStorage()
  if (typeof s.remove === 'function') {
    await s.remove(DAY_UNLOCK_STORAGE_KEY)
    return
  }
  await s.set({ [DAY_UNLOCK_STORAGE_KEY]: null })
}

/**
 * 从 session（优先）或 local 当日包装恢复密钥；跨日或无效则清掉并返回 null。
 * @returns {Promise<CryptoKey|null>}
 */
async function loadSameDayUnlockKey() {
  const today = localCalendarDate()

  // 1) chrome.storage.session：面板关闭后仍在，浏览器进程结束才清
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.session) {
      const sess = await chrome.storage.session.get([
        SESSION_KEY_USER_KEY_JWK,
        SESSION_KEY_UNLOCK_DAY
      ])
      const day = sess?.[SESSION_KEY_UNLOCK_DAY]
      const jwk = sess?.[SESSION_KEY_USER_KEY_JWK]
      if (jwk && isSameUnlockDay(day, today)) {
        return await importKeyFromJwk(jwk)
      }
      if (day && !isSameUnlockDay(day, today)) {
        await chrome.storage.session.remove([
          SESSION_KEY_USER_KEY_JWK,
          SESSION_KEY_UNLOCK_DAY,
          SESSION_KEY_LOGGED_IN
        ])
      }
    }
  } catch (e) {
    logError('读取 session 当日密钥失败', e)
  }

  // 2) 仅当日有效的 local 包装（覆盖「关浏览器后再开」同日场景）
  try {
    const s = getStorage()
    const r = await s.get([DAY_UNLOCK_STORAGE_KEY])
    const pack = r?.[DAY_UNLOCK_STORAGE_KEY]
    if (isDayUnlockPackValid(pack, today)) {
      return await importKeyFromJwk(pack.jwk)
    }
    if (pack) {
      await clearDayUnlockKey()
    }
  } catch (e) {
    logError('读取当日解锁包装失败', e)
  }

  return null
}

/**
 * 导出当前 userKey 到 chrome.storage.session（供工具页 / 同日免密）
 * Side Panel 关闭后 session 仍然存在（内存存储，浏览器关闭才清除）
 */
async function exportUserKeyToSession() {
  if (!cryptoKey.value) {
    return
  }
  try {
    const jwk = await exportKeyToJwk(cryptoKey.value)
    if (typeof chrome !== 'undefined' && chrome.storage?.session) {
      const payload = {
        [SESSION_KEY_USER_KEY_JWK]: jwk,
        [SESSION_KEY_UNLOCK_DAY]: localCalendarDate(),
        [SESSION_KEY_LOGGED_IN]: true
      }
      await chrome.storage.session.set(payload)
    }
  } catch (e) {
    logError('导出 userKey 到 session 失败', e)
  }
}

/**
 * 清除 session storage 中的 userKey（登出时调用）
 */
async function clearSessionKeys() {
  if (typeof chrome !== 'undefined' && chrome.storage?.session) {
    await chrome.storage.session.remove(SESSION_ACCOUNT_SECRET_KEYS)
    log('session storage 已清除')
  }
}

// ============================================
// 最近登录设备快照（同设备判断：电脑/OS + 浏览器 + IP）
// device_code 已废弃，不再读写
// ============================================

/**
 * 读取 user_secrets 上的最近登录设备快照
 * @returns {Promise<{ device: string|null, browser: string|null, ip: string|null, userAgent: string|null, at: string|null }|null>}
 */
async function fetchLastLoginSnapshot(userId) {
  const supabase = getSupabase()
  if (!supabase) throw new Error(t('auth.supabaseNotInit'))

  const { data, error } = await supabase
    .from('user_secrets')
    .select('last_login_device, last_login_browser, last_login_ip, last_login_user_agent, last_login_at')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) {
    // 旧库尚未加 last_login_* 列：当作无快照，不阻断会话
    if (error.code === '42703') {
      log('last_login_* 列不存在，跳过设备快照读取')
      return null
    }
    logError('读取最近登录设备失败', error)
    return null
  }
  if (!data) return null
  return {
    device: data.last_login_device || null,
    browser: data.last_login_browser || null,
    ip: data.last_login_ip || null,
    userAgent: data.last_login_user_agent || null,
    at: data.last_login_at || null
  }
}

/**
 * 写入最近登录设备快照到 user_secrets（不再写 device_code）
 * @param {string} userId
 * @param {{ device: string|null, browser: string|null, ip: string|null, userAgent: string|null }} deviceInfo
 */
async function updateLastLoginSnapshot(userId, deviceInfo) {
  const supabase = getSupabase()
  if (!supabase) throw new Error(t('auth.supabaseNotInit'))
  if (!deviceInfo) return false

  const patch = {
    last_login_at: new Date().toISOString(),
    last_login_device: deviceInfo.device,
    last_login_browser: deviceInfo.browser,
    last_login_ip: deviceInfo.ip,
    last_login_user_agent: deviceInfo.userAgent
  }

  const { data: updateData, error: updateError } = await supabase
    .from('user_secrets')
    .update(patch)
    .eq('user_id', userId)
    .select('user_id, last_login_at')

  if (updateError) {
    logError('update 最近登录设备失败', updateError)
    if (updateError.code === '42703') {
      log('last_login_* 列不存在，跳过设备快照更新')
    }
    return false
  }

  if (!updateData || updateData.length === 0) {
    logError('update 最近登录设备未命中任何行（可能 RLS 阻止了 UPDATE，或 user_id 不存在）', {
      userId
    })
    return false
  }

  log('最近登录设备已更新', {
    device: deviceInfo.device,
    browser: deviceInfo.browser,
    hasIp: !!deviceInfo.ip
  })
  return true
}

/**
 * 登录/解锁成功后：更新 user_secrets 设备快照，并写入 login_logs。
 * 失败只记日志，不阻断主流程。
 * @param {string} userId
 * @param {'login'|'unlock'|'signup'} eventType
 */
async function recordAuthDeviceAndLog(userId, eventType) {
  try {
    const supabase = getSupabase()
    if (!supabase || !userId) return

    const deviceInfo = await collectLoginDeviceInfo()
    await updateLastLoginSnapshot(userId, deviceInfo)

    const { error } = await supabase.from('login_logs').insert({
      user_id: userId,
      device: deviceInfo.device,
      browser: deviceInfo.browser,
      ip: deviceInfo.ip,
      user_agent: deviceInfo.userAgent,
      event_type: eventType
    })
    if (error) {
      logError('写入 login_logs 失败', error)
      return
    }
    log('已记录登录设备与 login_logs', {
      eventType,
      device: deviceInfo.device,
      browser: deviceInfo.browser,
      hasIp: !!deviceInfo.ip
    })
  } catch (e) {
    logError('记录登录设备信息失败', e)
  }
}

/**
 * 检查当前设备是否与服务端最近登录快照一致。
 * @returns {Promise<{ matched: boolean, previous: object|null, current: object|null }>}
 */
async function checkDeviceMatch(userId) {
  const previous = await fetchLastLoginSnapshot(userId)
  // 服务端无任何快照时不拉公网 IP，避免启动多等一轮超时
  const needIp = !!(previous?.ip)
  const current = await collectLoginDeviceInfo(needIp ? {} : { ip: null })
  const matched = isSameLoginDevice(previous, current)
  log('设备环境检查结果', {
    matched,
    previous: previous
      ? { device: previous.device, browser: previous.browser, hasIp: !!previous.ip }
      : null,
    current: { device: current.device, browser: current.browser, hasIp: !!current.ip }
  })
  return { matched, previous, current }
}

/**
 * 获取今日登录/解锁状态（本地自然日）
 * @returns {Promise<{needPassword: boolean, count: number}>}
 */
async function getDailyLoginStatus() {
  const s = getStorage()
  const r = await s.get([LAST_LOGIN_DATE_KEY, LOGIN_COUNT_KEY])
  const today = localCalendarDate()
  const lastDate = r[LAST_LOGIN_DATE_KEY] || ''
  const count = typeof r[LOGIN_COUNT_KEY] === 'number' ? r[LOGIN_COUNT_KEY] : 0

  if (lastDate !== today) {
    return { needPassword: true, count: 0, reset: true }
  }
  return { needPassword: count <= 0, count, reset: false }
}

/**
 * 记录登录/解锁（count + 1），并同步解锁日界标记
 */
async function recordLogin() {
  const s = getStorage()
  const today = localCalendarDate()
  const status = await getDailyLoginStatus()
  const nextCount = status.count + 1
  await s.set({
    [LAST_LOGIN_DATE_KEY]: today,
    [LOGIN_COUNT_KEY]: nextCount,
    [UNLOCK_DATE_KEY]: today,
    [UNLOCK_COUNT_KEY]: nextCount
  })
}

// ============================================
// 内部辅助
// ============================================

const TAG = '[Supabase/Auth]'

function log(action, detail) {
}

function logError(action, err) {
}

/**
 * 从 Supabase 拉取用户 salt
 * 若不存在（首次注册后登录）则返回 null
 *
 * 防御性设计：
 * - salt 列应为 TEXT 类型，存储 base64 字符串
 * - 若列被误建为 BYTEA，Supabase 可能返回 hex 格式 \x...，此处做回退解码
 */
async function fetchUserSalt(userId) {
  const supabase = getSupabase()
  if (!supabase) throw new Error(t('auth.supabaseNotInit'))

  decryptDiag('salt_fetch_start', { userIdSuffix: idSuffix(userId) })
  const { data, error } = await supabase
    .from('user_secrets')
    .select('salt')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) {
    decryptDiag('salt_fetch_error', {
      userIdSuffix: idSuffix(userId),
      errMsg: error.message,
      errCode: error.code || null
    })
    throw new Error(t('auth.readSaltFailed', { msg: error.message }))
  }
  if (!data || !data.salt) {
    decryptDiag('salt_missing', { userIdSuffix: idSuffix(userId), hasRow: !!data })
    return null
  }

  const raw = data.salt

  // 防御性：检查类型
  if (typeof raw !== 'string') {
    decryptDiag('salt_type_bad', {
      userIdSuffix: idSuffix(userId),
      saltType: typeof raw
    })
    logError('salt 类型异常', { type: typeof raw, value: raw })
    throw new Error(
      `salt 类型异常：期望字符串，实际为 ${typeof raw}。` +
      '请在 Supabase 控制台检查 user_secrets 表的 salt 列类型是否为 TEXT。'
    )
  }

  // 尝试 1：标准 base64 解码（TEXT 列的正常情况）

  try {
    const binary = atob(raw)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    decryptDiag('salt_ok', {
      userIdSuffix: idSuffix(userId),
      saltEncoding: 'base64',
      saltBytes: bytes.length,
      saltB64Len: raw.length
    })
    return bytes
  } catch (atobErr) {
    // 尝试 2：hex 格式回退（BYTEA 列的 \x... 格式）
    if (raw.startsWith('\\x')) {
      try {
        const hex = raw.slice(2)
        const bytes = new Uint8Array(hex.length / 2)
        for (let i = 0; i < hex.length; i += 2) {
          bytes[i / 2] = parseInt(hex.substr(i, 2), 16)
        }
        log('salt 以 hex 格式解码成功', { length: bytes.length })
        decryptDiag('salt_ok', {
          userIdSuffix: idSuffix(userId),
          saltEncoding: 'hex',
          saltBytes: bytes.length,
          saltRawLen: raw.length
        })
        return bytes
      } catch (hexErr) {
        logError('salt hex 解码也失败', hexErr)
      }
    }

    // 尝试 3：JSON Buffer 格式（BYTEA 列被 Supabase 序列化为 {"type":"Buffer","data":[...]}）
    if (raw.startsWith('{')) {
      try {
        const parsed = JSON.parse(raw)
        if (parsed.type === 'Buffer' && Array.isArray(parsed.data)) {
          const bytes = new Uint8Array(parsed.data)
          log('salt 以 JSON Buffer 格式解码成功', { length: bytes.length })
          decryptDiag('salt_ok', {
            userIdSuffix: idSuffix(userId),
            saltEncoding: 'json_buffer',
            saltBytes: bytes.length,
            saltRawLen: raw.length
          })
          return bytes
        }
      } catch (jsonErr) {
        logError('salt JSON Buffer 解码也失败', jsonErr)
      }
    }

    decryptDiag('salt_decode_fail', {
      userIdSuffix: idSuffix(userId),
      saltRawLen: raw.length,
      startsWithHex: raw.startsWith('\\x'),
      startsWithJson: raw.startsWith('{'),
      errMsg: atobErr.message
    })
    logError('salt 解码失败', {
      saltPreview: raw.substring(0, 40),
      length: raw.length,
      error: atobErr.message
    })
    throw new Error(
      `salt 格式无法识别（长度 ${raw.length}）。` +
      '可能原因：1) 数据库中 salt 列类型不是 TEXT；2) 数据在传输中被篡改。' +
      '请在 Supabase 控制台检查 user_secrets 表的 salt 值。'
    )
  }
}

/**
 * 为新用户创建 salt 并写入 user_secrets 表
 */
async function createUserSalt(userId) {
  const supabase = getSupabase()
  if (!supabase) throw new Error(t('auth.supabaseNotInit'))

  const salt = generateSalt()
  const saltB64 = bytesToBase64(salt)

  const { error } = await supabase
    .from('user_secrets')
    .insert({ user_id: userId, salt: saltB64 })

  if (error) {
    // 可能是并发注册时另一个会话已创建，再次拉取
    if (error.code === '23505') {
      return await fetchUserSalt(userId)
    }
    throw new Error(t('auth.saveSaltFailed', { msg: error.message }))
  }

  return salt
}

/**
 * 同步 session 到 chrome.storage.local（供 background.js 使用）
 */
async function syncSessionToBg(session) {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [STORAGE_KEY_SESSION]: session })
      log('session 已同步到 chrome.storage.local')
    }
  } catch (e) {
    logError('同步 session 到 background 失败', e)
  }
}

/**
 * 从 chrome.storage.local 清除 session
 */
async function clearSessionFromBg() {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.remove(STORAGE_KEY_SESSION)
    }
  } catch (e) {
    logError('清除 background session 失败', e)
  }
}

/**
 * 初始化 onAuthStateChange 监听（仅一次）
 * 把 session 持久化到 chrome.storage.local
 */
function ensureListener() {
  if (_listenerInitialized) return
  const supabase = getSupabase()
  if (!supabase) return

  supabase.auth.onAuthStateChange((event, session) => {
    log('auth state changed', { event, hasSession: !!session })

    // 仅真正登出才清解锁材料。瞬时 !session（含 INITIAL_SESSION 竞态）不得清
    // sf_isLoggedIn / 当日包装，否则同日浮动栏与工具会被误踢成未登录。
    if (event === 'SIGNED_OUT') {
      currentUser.value = null
      cryptoKey.value = null
      _saltBytes = null
      isAuthed.value = false
      clearSessionFromBg()
      clearSessionKeys()
      void clearLocalAccountSecrets()
      return
    }

    if (!session) {
      log('auth 瞬时无 session（非 SIGNED_OUT），保留同日解锁材料', { event })
      return
    }

    if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'INITIAL_SESSION') {
      if (session.user) {
        currentUser.value = {
          id: session.user.id,
          email: session.user.email
        }
        syncSessionToBg(session)
      }
    }
  })
  _listenerInitialized = true
}

// ============================================
// 对外 API
// ============================================

/**
 * 注册
 * 流程：
 * 1. 生成 salt + EC P-256 密钥对
 * 2. 用公钥加密密码（用于密码恢复）
 * 3. supabase.auth.signUp({email, password, emailRedirectTo: welcome.html?rk=d})
 * 4. INSERT user_secrets（salt + 公钥 + 加密密码）
 * 5. 邮件确认后跳转 welcome.html 显示恢复密钥；即时登录则用 chrome.tabs.create 打开
 */
async function signUp({ email, password, agreementAcceptedAt }) {
  authError.value = null
  isLoading.value = true
  try {
    const supabase = getSupabase()
    if (!supabase) throw new Error(t('auth.supabaseNotInit'))

    const agreementAt =
      typeof agreementAcceptedAt === 'string' && agreementAcceptedAt.trim()
        ? agreementAcceptedAt.trim()
        : null
    if (!agreementAt) {
      throw new Error(t('auth.agreementRequired'))
    }

    // 先生成 EC 密钥对 + salt + 加密密码
    const {
      generateRecoveryKeyPair, exportPublicKeyJwk, exportPrivateKeyD,
      encryptWithPublicKey, generateSalt, bytesToBase64, deriveKey
    } = await import('../utils/crypto')

    const salt = generateSalt()
    const saltB64 = bytesToBase64(salt)
    const keyPair = await generateRecoveryKeyPair()
    const encryptedPassword = await encryptWithPublicKey(password, keyPair.publicKey)
    const publicKeyJwk = await exportPublicKeyJwk(keyPair.publicKey)
    const privateKeyD = await exportPrivateKeyD(keyPair.privateKey)

    // 将所有数据打包为单个 base64url 参数传给 welcome.html
    // （多参数在 Supabase redirect 链路中可能被截断，单参数更可靠）
    const payload = JSON.stringify({
      rk: privateKeyD,                          // 私钥 {d, x, y}
      salt: saltB64,                             // PBKDF2 salt
      rp: encryptedPassword,                     // 公钥加密后的密码
      rpk: publicKeyJwk                          // 公钥 JWK JSON
    })
    // base64url 编码（避免 +/= 字符在 URL 中被误处理）
    const payloadB64 = btoa(payload).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
    const welcomeUrl = `${WELCOME_PAGE_URL}?d=${payloadB64}`

    log('注册', { email })
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: welcomeUrl,
        // 邮件确认路径：先写入 auth.user_metadata，欢迎页 / 首次登录再落到 user_metadata
        data: { user_agreement_accepted_at: agreementAt }
      }
    })

    if (error) throw error

    // 无即时 session（需邮件确认）时无法写入 user_secrets（外键/RLS），改由 welcome.html 首次访问创建。
    // 有即时 session 时在下方写入，并带 hash 打开欢迎页，供确认按钮标记 recovery_key_shown。

    if (data.session && data.user) {
      log('注册即登录（无邮件确认）')
      _saltBytes = salt
      cryptoKey.value = await deriveKey(password, salt, true)
      currentUser.value = { id: data.user.id, email: data.user.email }
      isAuthed.value = true
      ensureListener()
      syncSessionToBg(data.session)
      await scrubLocalBusinessAndMasterKey()
      await clearCryptoKey()
      await recordLogin()
      await saveDayUnlockKey(cryptoKey.value)
      await exportUserKeyToSession()

      // 即时登录：先落 user_secrets（shown=false），确认保存后由 welcome 写成 true
      const { error: secretErr } = await supabase
        .from('user_secrets')
        .upsert({
          user_id: data.user.id,
          salt: saltB64,
          recovery_password: encryptedPassword,
          recovery_public_key: publicKeyJwk,
          recovery_key_shown: false
        }, { onConflict: 'user_id' })
      if (secretErr) {
        logError('注册写 user_secrets 失败', secretErr)
        throw secretErr
      }

      await recordAuthDeviceAndLog(data.user.id, 'signup')

      try {
        await writeUserAgreementOnce(
          supabaseUserAgreementIo(supabase),
          data.user.id,
          agreementAt
        )
      } catch (e) {
        logError('注册写用户协议失败', e)
        throw e
      }

      // 打开 welcome.html 显示恢复密钥（附带 session，供确认时写 recovery_key_shown）
      const welcomeWithSession = appendAuthHashToUrl(welcomeUrl, data.session)
      if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
        chrome.tabs.create({ url: welcomeWithSession })
      } else {
        window.open(welcomeWithSession, '_blank')
      }

      try { await refreshLocale() } catch { /* 语言失败不挡住注册 */ }
      return { needsEmailConfirm: false }
    }

    log('注册成功，等待邮件确认（恢复密钥将在确认邮件链接中展示）')
    return { needsEmailConfirm: true }
  } catch (e) {
    logError('注册失败', e)
    const message = localizeAuthErrorMessage(e, t)
    authError.value = message
    throw new Error(message)
  } finally {
    isLoading.value = false
  }
}

/** 把注册时写入 auth 的协议同意落到 public.user_metadata（幂等）。 */
async function syncUserAgreementFromAuthUser(user) {
  if (!user?.id) return
  const supabase = getSupabase()
  if (!supabase) return
  try {
    await ensureUserAgreementFromAuthMeta(supabaseUserAgreementIo(supabase), user)
  } catch (e) {
    logError('同步用户协议失败', e)
  }
}

/**
 * 登录
 * 流程：
 * 1. supabase.auth.signInWithPassword
 * 2. 拉 user_secrets.salt
 * 3. 用 password + salt 派生 AES 主密钥
 * 4. 触发 onAuthStateChange（在 ensureListener 中处理状态）
 */
async function signIn({ email, password }) {
  authError.value = null
  isLoading.value = true
  try {
    const supabase = getSupabase()
    if (!supabase) throw new Error(t('auth.supabaseNotInit'))

    log('登录', { email })
    decryptDiag('signin_start', {
      emailDomain: emailDomain(email),
      passwordLen: password ? String(password).length : 0
    })
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) {
      decryptDiag('signin_auth_fail', {
        emailDomain: emailDomain(email),
        errMsg: error.message,
        errStatus: error.status || null
      })
      throw error
    }
    if (!data.session || !data.user) {
      decryptDiag('signin_no_session', { emailDomain: emailDomain(email) })
      throw new Error(t('auth.loginNoSession'))
    }
    decryptDiag('signin_auth_ok', { userIdSuffix: idSuffix(data.user.id) })

    // 拉 salt
    let salt = await fetchUserSalt(data.user.id)
    let saltCreated = false
    if (!salt) {
      // salt 不存在：可能是注册时未创建（如通过 OAuth 注册或其他途径）
      // 此时为新用户首次登录，创建 salt
      log('salt 不存在，自动创建')
      decryptDiag('signin_salt_create', { userIdSuffix: idSuffix(data.user.id) })
      salt = await createUserSalt(data.user.id)
      saltCreated = true
    }

    _saltBytes = salt
    const derivedKey = await deriveKey(password, salt, true)
    decryptDiag('signin_key_derived', {
      userIdSuffix: idSuffix(data.user.id),
      saltBytes: salt.length,
      saltCreated,
      keyAlgo: derivedKey?.algorithm?.name || null
    })
    const decryptCheck = await verifyUnlockKey(derivedKey)
    throwIfCloudKeyNotUsable(decryptCheck)
    cryptoKey.value = derivedKey
    currentUser.value = { id: data.user.id, email: data.user.email }
    isAuthed.value = true
    ensureListener()
    await syncSessionToBg(data.session)
    await scrubLocalBusinessAndMasterKey()
    await clearCryptoKey()
    await recordLogin()
    await saveDayUnlockKey(cryptoKey.value)
    await exportUserKeyToSession()
    // 设备日志 / 恢复密钥迁移 / 协议同步 / 语言：互不阻塞关键路径
    await Promise.all([
      recordAuthDeviceAndLog(data.user.id, 'login'),
      migrateRecoveryKeyIfNeeded(data.user.id, password),
      syncUserAgreementFromAuthUser(data.user),
      refreshLocale().catch(() => {})
    ])
    decryptDiag('signin_done', {
      userIdSuffix: idSuffix(data.user.id),
      decryptOk: decryptCheck.ok,
      decryptReason: decryptCheck.reason || null,
      saltCreated
    })
    log('登录成功', { userId: data.user.id, email: data.user.email })
    return { success: true, decryptOk: decryptCheck.ok, decryptReason: decryptCheck.reason || null }
  } catch (e) {
    decryptDiag('signin_error', { errType: errType(e), errMsg: errMsg(e) })
    logError('登录失败', e)
    const message = localizeAuthErrorMessage(e, t)
    authError.value = message
    throw new Error(message)
  } finally {
    isLoading.value = false
  }
}

/**
 * 登出
 */
async function resetToolFloatAfterLogout() {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    const res = await new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ action: 'toolFloatSignedOut' }, (response) => {
          void chrome.runtime.lastError
          resolve(response || null)
        })
      } catch {
        resolve(null)
      }
    })
    if (res?.success) return
  }
  if (typeof chrome !== 'undefined' && chrome.storage?.session) {
    await signOutToolFloat(chrome.storage.session)
  }
}

async function signOut() {
  isLoading.value = true
  try {
    // 主动退出：吊销小工具当日票（设备不符路径不走这里，票可保留）
    try {
      const { revokeToolsDayTicket } = await import('../utils/toolsDayTicket.js')
      await revokeToolsDayTicket(undefined, 'sign_out')
    } catch { /* ignore */ }
    // 先丢掉后台手里的登录副本和浮动栏会话覆盖，再结束 Supabase session。
    // 这样退出后的读取不会把云端 show_tool_float 抄进 session。
    await clearSessionFromBg()
    await resetToolFloatAfterLogout()
    await resetLocaleAfterLogout()
    const supabase = getSupabase()
    if (supabase) {
      await supabase.auth.signOut()
    }
  } catch (e) {
    logError('登出失败', e)
  } finally {
    await resetToolFloatAfterLogout()
    await resetLocaleAfterLogout()
    currentUser.value = null
    cryptoKey.value = null
    _saltBytes = null
    isAuthed.value = false
    isLoading.value = false
    await clearLocalAccountSecrets()
    await clearSessionFromBg()
    await clearUnlockRecord()
    await clearCryptoKey()
    await clearSessionKeys()
    log('已登出')
  }
}

/**
 * 启动时恢复 Auth session。
 * 1. 读 Supabase session
 * 2. 用 last_login_device/browser/ip 检查是否同设备环境
 * 3. 清掉 durable 环境密文镜像 / 旧版无限期主密钥
 * 4. 同日免密：内存密钥 → session 当日 JWK → 仅当日有效的 local 包装（均须能解云端）
 * 不恢复环境密文本地缓存；跨本地自然日清除当日包装并要求再输一次密码。
 * @returns {Promise<{hasSession: boolean, hasKey: boolean, needPassword: boolean, deviceMismatch: boolean}>}
 */
async function getSession() {
  const supabase = getSupabase()
  if (!supabase) {
    return { hasSession: false, hasKey: false, needPassword: true, deviceMismatch: false }
  }

  try {
    const { data, error } = await supabase.auth.getSession()
    if (error) {
      logError('getSession 失败', error)
      return { hasSession: false, hasKey: false, needPassword: true, deviceMismatch: false }
    }

    if (!data?.session?.user) {
      log('无持久 session')
      await scrubLocalBusinessAndMasterKey({ includeDayUnlock: true })
      return { hasSession: false, hasKey: false, needPassword: true, deviceMismatch: false }
    }

    log('发现持久 session', { userId: data.session.user.id, email: data.session.user.email })
    currentUser.value = {
      id: data.session.user.id,
      email: data.session.user.email
    }
    ensureListener()
    await syncSessionToBg(data.session)

    // 设备校验（可能含公网 IP）与本地日界/当日包装读取并行，缩短冷启动串行尾巴
    const [deviceCheck, dailyStatus, sameDayKeyEarly] = await Promise.all([
      checkDeviceMatch(data.session.user.id),
      getDailyLoginStatus(),
      loadSameDayUnlockKey()
    ])
    log('今日登录状态', dailyStatus)

    if (!deviceCheck.matched) {
      log('登录设备环境不匹配，强制下线')
      // 主界面硬拦；小工具当日票不在 clearLocalAccountSecrets 内，保留并只打警告
      try {
        const { setToolsDeviceWarn } = await import('../utils/toolsDayTicket.js')
        await setToolsDeviceWarn(true)
      } catch { /* ignore */ }
      try {
        await clearSessionFromBg()
        await resetLocaleAfterLogout()
        await supabase.auth.signOut()
      } catch (e) {
        logError('设备不匹配时登出失败', e)
      }
      currentUser.value = null
      cryptoKey.value = null
      _saltBytes = null
      isAuthed.value = false
      await clearLocalAccountSecrets()
      await clearSessionFromBg()
      await clearUnlockRecord()
      await clearCryptoKey()
      await clearSessionKeys()
      // 登出清理后再钉一次警告旗（防并发覆盖）
      try {
        const { setToolsDeviceWarn } = await import('../utils/toolsDayTicket.js')
        await setToolsDeviceWarn(true)
      } catch { /* ignore */ }
      const previousSummary = formatLoginDeviceSummary(deviceCheck.previous)
      authError.value = previousSummary
        ? t('auth.deviceMismatchWithDetail', { detail: previousSummary })
        : t('auth.deviceMismatch')
      return { hasSession: false, hasKey: false, needPassword: true, deviceMismatch: true }
    }

    // 语言刷新与密钥校验可重叠；失败不挡解锁
    const localePromise = refreshLocale().catch(() => {})

    const applyRestoredKey = async (key, source, verifyReason) => {
      try {
        _saltBytes = await fetchUserSalt(data.session.user.id)
      } catch (e) {
        logError('恢复 salt 失败', e)
      }
      cryptoKey.value = key
      isAuthed.value = true
      // 清环境密文 durable 镜像与旧无限期主密钥；保留当日包装与 session 钥
      await scrubLocalBusinessAndMasterKey({ includeSession: false })
      await clearCryptoKey()
      await saveDayUnlockKey(key)
      await exportUserKeyToSession()
      decryptDiag('session_day_key_ok', {
        userIdSuffix: idSuffix(data.session.user.id),
        source,
        verifyReason: verifyReason || null
      })
    }

    /**
     * @returns {'ok' | 'soft_ok' | 'reject'}
     * soft_ok：同日已验过钥，云端抽检仅网络失败 → 续用当日包装，不销毁、不踢未登录
     */
    const acceptRestoredKey = async (key, source, { allowSoft = false } = {}) => {
      let check = await verifyUnlockKey(key)
      if (!canUnlockWithKey(check) && isTransientCloudKeyFailure(check)) {
        // 瞬时失败再试一次，避免一次抖动毁掉同日会话
        try {
          await new Promise((r) => setTimeout(r, 250))
        } catch { /* ignore */ }
        check = await verifyUnlockKey(key)
      }
      if (canUnlockWithKey(check)) {
        await applyRestoredKey(key, source, check.reason)
        return 'ok'
      }
      if (allowSoft && isTransientCloudKeyFailure(check)) {
        // 当日包装本身只在当日验钥成功后写入；网络抽检失败不等于钥错
        await applyRestoredKey(key, `${source}_soft`, check.reason)
        decryptDiag('session_day_key_soft_ok', {
          userIdSuffix: idSuffix(data.session.user.id),
          source,
          verifyReason: check.reason || null
        })
        return 'soft_ok'
      }
      decryptDiag('session_day_key_rejected', {
        userIdSuffix: idSuffix(data.session.user.id),
        source,
        verifyReason: check.reason || null
      })
      return 'reject'
    }

    // 1) 同页内存仍持有密钥
    if (cryptoKey.value) {
      const mem = await acceptRestoredKey(cryptoKey.value, 'memory', {
        allowSoft: !dailyStatus.needPassword || !!sameDayKeyEarly
      })
      if (mem === 'ok' || mem === 'soft_ok') {
        await localePromise
        return { hasSession: true, hasKey: true, needPassword: false, deviceMismatch: false }
      }
      cryptoKey.value = null
      isAuthed.value = false
    }

    // 2) 同自然日：session / 当日 local 包装（须能解云端；不恢复环境密文）
    const sameDayKey = sameDayKeyEarly
    if (sameDayKey) {
      const day = await acceptRestoredKey(sameDayKey, 'same_day', { allowSoft: true })
      if (day === 'ok' || day === 'soft_ok') {
        // 日界标记可能因旧版本缺失，补记但不强依赖
        if (dailyStatus.needPassword) {
          try { await recordLogin() } catch { /* ignore */ }
        }
        await localePromise
        return { hasSession: true, hasKey: true, needPassword: false, deviceMismatch: false }
      }
      // 仅钥错才清当日包装；网络失败上面已 soft_ok，不会落到此
      await clearDayUnlockKey()
    }

    // 3) 无可用当日密钥 → 要求密码；清 session 明文残留与过期日包装
    await scrubLocalBusinessAndMasterKey({ includeSession: true, includeDayUnlock: true })
    await localePromise
    decryptDiag('session_require_password', {
      userIdSuffix: idSuffix(data.session.user.id),
      dailyNeedPassword: !!dailyStatus.needPassword
    })
    log('有 Auth session，但须密码派生主密钥（无有效当日包装）')
    return { hasSession: true, hasKey: false, needPassword: true, deviceMismatch: false }

  } catch (e) {
    logError('getSession 异常', e)
    return { hasSession: false, hasKey: false, needPassword: true, deviceMismatch: false }
  }
}

/**
 * 用云端密文校验密钥是否正确。
 * - matched / empty / no_ciphertext：通过
 * - decrypt_failed：密钥不对（须清当日包装）
 * - query_failed：网络/权限问题，不能当「通过」，但也不是钥错（同日可 soft 续用）
 */
async function verifyUnlockKey(key) {
  return verifyCloudKey(getSupabase(), key)
}

function throwIfCloudKeyNotUsable(check) {
  if (canUnlockWithKey(check)) return
  if (check?.reason === 'decrypt_failed') {
    throw new Error(decryptFailedMessage(t))
  }
  throw new Error(t('auth.unlockVerifyFailed'))
}

async function unlockWithPassword(password) {
  if (!currentUser.value) throw new Error(t('auth.noCurrentUser'))
  authError.value = null
  isLoading.value = true
  try {
    const supabase = getSupabase()
    if (!supabase) throw new Error(t('auth.supabaseNotInit'))

    const email = currentUser.value.email
    if (!email) throw new Error(t('auth.noCurrentUser'))
    const userId = currentUser.value.id
    decryptDiag('unlock_start', {
      userIdSuffix: idSuffix(userId),
      emailDomain: emailDomain(email),
      passwordLen: password ? String(password).length : 0
    })

    // 用 Auth 校验密码（不要用环境密文反推：密文损坏/密钥不匹配 ≠ 登录密码错）
    const { data: authData, error: authErr } = await supabase.auth.signInWithPassword({
      email,
      password
    })
    if (authErr) {
      decryptDiag('unlock_auth_fail', {
        userIdSuffix: idSuffix(userId),
        emailDomain: emailDomain(email),
        errMsg: authErr.message,
        errStatus: authErr.status || null
      })
      throw new Error(localizeAuthErrorMessage(authErr, t))
    }
    decryptDiag('unlock_auth_ok', {
      userIdSuffix: idSuffix(authData?.user?.id || userId),
      hasSession: !!authData?.session
    })
    if (authData?.session) {
      await syncSessionToBg(authData.session)
    }

    // 拉 salt 并派生加解密密钥
    let salt = await fetchUserSalt(currentUser.value.id)
    if (!salt) {
      // salt 丢失，无法解密旧数据
      throw new Error(t('auth.saltMissingDecrypt'))
    }

    _saltBytes = salt
    const key = await deriveKey(password, salt, true)
    decryptDiag('unlock_key_derived', {
      userIdSuffix: idSuffix(userId),
      saltBytes: salt.length,
      keyAlgo: key?.algorithm?.name || null
    })
    // Auth 已验密：仍必须能解云端（或空库），禁止错钥进主页后 saveEnvironments 盖写。
    const decryptCheck = await verifyUnlockKey(key)
    throwIfCloudKeyNotUsable(decryptCheck)
    cryptoKey.value = key
    isAuthed.value = true
    await scrubLocalBusinessAndMasterKey()
    await clearCryptoKey()
    await recordLogin()
    await saveDayUnlockKey(key)
    await exportUserKeyToSession()
    await Promise.all([
      recordAuthDeviceAndLog(currentUser.value.id, 'unlock'),
      migrateRecoveryKeyIfNeeded(currentUser.value.id, password),
      refreshLocale().catch(() => {})
    ])
    decryptDiag('unlock_done', {
      userIdSuffix: idSuffix(userId),
      decryptOk: decryptCheck.ok,
      decryptReason: decryptCheck.reason || null
    })
    log('解锁成功（用密码派生密钥）', { decryptOk: decryptCheck.ok, decryptReason: decryptCheck.reason })
    return {
      success: true,
      decryptOk: decryptCheck.ok,
      decryptReason: decryptCheck.reason || null
    }
  } catch (e) {
    decryptDiag('unlock_error', { errType: errType(e), errMsg: errMsg(e) })
    logError('解锁失败', e)
    authError.value = e.message || String(e)
    throw e
  } finally {
    isLoading.value = false
  }
}

/**
 * 修改密码（先密文后 Auth，避免「能登录却解不开」）
 * 1. head count + 全量拉取，数量必须一致
 * 2. 旧密钥抽检解密 → 重加密 → upsert
 * 3. 再用新密钥从云端抽检解密
 * 4. 仅当以上成功才 updateUser(password)
 * 5. 若 Auth 失败：尽力用旧密钥写回密文（best-effort 回滚）
 */
async function changePassword({ oldPassword, newPassword }) {
  if (!currentUser.value) throw new Error(t('auth.notLoggedIn'))
  if (!oldPassword || !newPassword) throw new Error(t('auth.passwordEmpty'))
  if (oldPassword === newPassword) throw new Error(t('auth.passwordSameAsOld'))

  authError.value = null
  isLoading.value = true
  let reencryptedWithNewKey = false
  let oldKey = null
  let newKey = null
  let envRows = []
  try {
    const supabase = getSupabase()
    if (!supabase) throw new Error(t('auth.supabaseNotInit'))

    log('开始修改密码流程')
    decryptDiag('change_password_start', { userIdSuffix: idSuffix(currentUser.value.id) })

    if (!_saltBytes) {
      _saltBytes = await fetchUserSalt(currentUser.value.id)
      if (!_saltBytes) throw new Error(t('auth.saltMissingChange'))
    }
    oldKey = await deriveKey(oldPassword, _saltBytes, true)

    const { count: headCount, error: countErr } = await supabase
      .from('environments')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', currentUser.value.id)
    if (countErr) throw new Error(t('auth.fetchEnvsFailed', { msg: countErr.message }))

    const { data, error: envErr } = await supabase
      .from('environments')
      .select('*')
      .eq('user_id', currentUser.value.id)
    if (envErr) throw new Error(t('auth.fetchEnvsFailed', { msg: envErr.message }))
    envRows = data || []

    const completeness = assertEnvFetchComplete({ headCount: headCount || 0, rows: envRows })
    if (!completeness.ok) {
      decryptDiag('change_password_count_incomplete', completeness)
      throw new Error(t('auth.envCountIncomplete', {
        expected: completeness.headCount,
        fetched: completeness.fetched
      }))
    }

    const { decryptEnv, decryptField, reencryptEnvs } = await import('../utils/crypto')
    if (envRows.length > 0) {
      try {
        await decryptEnv(envRows[0], oldKey)
      } catch {
        throw new Error(t('auth.oldPasswordWrong'))
      }
    }

    newKey = await deriveKey(newPassword, _saltBytes, true)

    let envWriteOk = true
    let verifyNewKeyOk = true
    if (envRows.length > 0) {
      const newEnvRows = carryTrashFlags(envRows, await reencryptEnvs(envRows, oldKey, newKey))
      const { error: envUpdateErr } = await supabase
        .from('environments').upsert(newEnvRows, { onConflict: 'id' })
      if (envUpdateErr) throw new Error(t('auth.updateEnvsFailed', { msg: envUpdateErr.message }))
      reencryptedWithNewKey = true
      envWriteOk = true

      const probeId = envRows[0].id
      const { data: probeRow, error: probeErr } = await supabase
        .from('environments')
        .select('id, username')
        .eq('id', probeId)
        .maybeSingle()
      if (probeErr || !probeRow) {
        verifyNewKeyOk = false
      } else {
        try {
          await decryptField(probeRow.username, newKey, { envId: probeId, field: 'username', quiet: true })
          verifyNewKeyOk = true
        } catch {
          verifyNewKeyOk = false
        }
      }
      if (!canUpdateAuthPassword({ envWriteOk, verifyNewKeyOk })) {
        decryptDiag('change_password_verify_failed', { probeIdSuffix: idSuffix(probeId) })
        // 抽检失败：尽力写回旧密文，避免停在「新密文 + 旧 Auth」
        try {
          const rolled = carryTrashFlags(envRows, await reencryptEnvs(
            (await supabase.from('environments').select('*').eq('user_id', currentUser.value.id)).data || envRows,
            newKey,
            oldKey
          ))
          await supabase.from('environments').upsert(rolled, { onConflict: 'id' })
          reencryptedWithNewKey = false
        } catch (rollErr) {
          logError('改密抽检失败后回滚密文失败', rollErr)
        }
        throw new Error(t('auth.envReencryptVerifyFailed'))
      }
    }

    const { error: pwdErr } = await supabase.auth.updateUser({ password: newPassword })
    if (pwdErr) {
      decryptDiag('change_password_auth_fail', { errMsg: pwdErr.message })
      if (reencryptedWithNewKey && oldKey && newKey && envRows.length > 0) {
        try {
          const { data: latest } = await supabase
            .from('environments')
            .select('*')
            .eq('user_id', currentUser.value.id)
          const rows = latest || envRows
          const rolled = carryTrashFlags(rows, await reencryptEnvs(rows, newKey, oldKey))
          await supabase.from('environments').upsert(rolled, { onConflict: 'id' })
          reencryptedWithNewKey = false
          decryptDiag('change_password_rollback_ok', { count: rolled.length })
        } catch (rollErr) {
          logError('Auth 失败后回滚密文失败', rollErr)
          throw new Error(t('auth.authUpdateFailedAfterReencrypt', { msg: pwdErr.message }))
        }
      }
      throw new Error(t('auth.changeAuthPasswordFailed', { msg: pwdErr.message }))
    }

    cryptoKey.value = newKey
    await clearCryptoKey()
    await saveDayUnlockKey(newKey)
    await exportUserKeyToSession()

    try {
      const { data: secretRow } = await supabase
        .from('user_secrets')
        .select('recovery_public_key')
        .eq('user_id', currentUser.value.id)
        .maybeSingle()

      if (secretRow?.recovery_public_key) {
        const { importPublicKeyFromJwk, encryptWithPublicKey } = await import('../utils/crypto')
        const publicKey = await importPublicKeyFromJwk(secretRow.recovery_public_key)
        const encryptedPassword = await encryptWithPublicKey(newPassword, publicKey)
        await supabase
          .from('user_secrets')
          .update({ recovery_password: encryptedPassword })
          .eq('user_id', currentUser.value.id)
      }
    } catch (e) {
      logError('更新 recovery_password 失败（不影响改密码主流程）', e)
    }

    decryptDiag('change_password_done', { envCount: envRows.length })
    log('修改密码完成')
    return { success: true }
  } catch (e) {
    logError('修改密码失败', e)
    authError.value = e.message || String(e)
    throw e
  } finally {
    isLoading.value = false
  }
}

/**
 * 全量重加密（不修改 Auth 密码）
 * 仍强制 head count 与拉取行数一致，避免「空结果」误当无数据成功返回
 */
async function reencryptAll(password) {
  if (!currentUser.value) throw new Error(t('auth.notLoggedIn'))
  if (!password) throw new Error(t('auth.passwordEmpty'))

  authError.value = null
  isLoading.value = true
  try {
    const supabase = getSupabase()
    if (!supabase) throw new Error(t('auth.supabaseNotInit'))

    log('开始全量重加密')

    if (!_saltBytes) {
      _saltBytes = await fetchUserSalt(currentUser.value.id)
      if (!_saltBytes) throw new Error(t('auth.saltMissingReencrypt'))
    }

    const key = await deriveKey(password, _saltBytes, true)

    const { count: headCount, error: countErr } = await supabase
      .from('environments')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', currentUser.value.id)
    if (countErr) throw new Error(t('auth.fetchEnvsFailed', { msg: countErr.message }))

    const { data: envRows, error: envErr } = await supabase
      .from('environments')
      .select('*')
      .eq('user_id', currentUser.value.id)
    if (envErr) throw new Error(t('auth.fetchEnvsFailed', { msg: envErr.message }))
    const rows = envRows || []

    const completeness = assertEnvFetchComplete({ headCount: headCount || 0, rows })
    if (!completeness.ok) {
      decryptDiag('reencrypt_all_count_incomplete', completeness)
      throw new Error(t('auth.envCountIncomplete', {
        expected: completeness.headCount,
        fetched: completeness.fetched
      }))
    }

    if (rows.length > 0) {
      try {
        const { decryptEnv } = await import('../utils/crypto')
        await decryptEnv(rows[0], key)
      } catch {
        throw new Error(t('auth.passwordWrong'))
      }

      const { reencryptEnvs, decryptField } = await import('../utils/crypto')
      const newEnvRows = carryTrashFlags(rows, await reencryptEnvs(rows, key, key))
      const { error: envUpdateErr } = await supabase
        .from('environments').upsert(newEnvRows, { onConflict: 'id' })
      if (envUpdateErr) throw new Error(t('auth.updateEnvsFailed', { msg: envUpdateErr.message }))

      const probeId = rows[0].id
      const { data: probeRow, error: probeErr } = await supabase
        .from('environments')
        .select('id, username')
        .eq('id', probeId)
        .maybeSingle()
      if (probeErr || !probeRow) {
        throw new Error(t('auth.envReencryptVerifyFailed'))
      }
      try {
        await decryptField(probeRow.username, key, { envId: probeId, field: 'username', quiet: true })
      } catch {
        throw new Error(t('auth.envReencryptVerifyFailed'))
      }
    }

    cryptoKey.value = key
    await clearCryptoKey()
    await saveDayUnlockKey(key)
    await exportUserKeyToSession()
    log('全量重加密完成')
    return { success: true }
  } catch (e) {
    logError('全量重加密失败', e)
    authError.value = e.message || String(e)
    throw e
  } finally {
    isLoading.value = false
  }
}

/**
 * 给 welcome/recover 页 URL 附上当前 session hash，供页面 setSession 后写库。
 * 邮件确认跳转本身会带 hash；扩展内 chrome.tabs.create 必须手动附上。
 */
function appendAuthHashToUrl(url, session) {
  if (!session?.access_token) return url
  const hash = new URLSearchParams({
    access_token: session.access_token,
    refresh_token: session.refresh_token || '',
    type: 'signup'
  })
  const base = String(url).split('#')[0]
  return `${base}#${hash.toString()}`
}

/**
 * 旧用户迁移：若无 recovery 密钥则自动生成
 * 在 signIn / unlockWithPassword 成功后调用
 * @param {string} userId - 用户 ID
 * @param {string} password - 当前明文密码（用于加密）
 */
async function migrateRecoveryKeyIfNeeded(userId, password) {
  try {
    const supabase = getSupabase()
    if (!supabase) return

    const { data: secretRow } = await supabase
      .from('user_secrets')
      .select('recovery_password')
      .eq('user_id', userId)
      .maybeSingle()

    if (!secretRow || secretRow.recovery_password) return

    // 无 recovery 密钥，自动生成
    const {
      generateRecoveryKeyPair, exportPublicKeyJwk, exportPrivateKeyD, encryptWithPublicKey
    } = await import('../utils/crypto')

    const keyPair = await generateRecoveryKeyPair()
    const encryptedPassword = await encryptWithPublicKey(password, keyPair.publicKey)
    const publicKeyJwk = await exportPublicKeyJwk(keyPair.publicKey)
    const privateKeyD = await exportPrivateKeyD(keyPair.privateKey)

    await supabase
      .from('user_secrets')
      .update({
        recovery_password: encryptedPassword,
        recovery_public_key: publicKeyJwk,
        recovery_key_shown: false
      })
      .eq('user_id', userId)

    // 打开 welcome.html 显示恢复密钥（附带 session，确认时写 recovery_key_shown）
    const { data: sessionData } = await supabase.auth.getSession()
    const welcomeUrl = appendAuthHashToUrl(
      `${WELCOME_PAGE_URL}?rk=${encodeURIComponent(privateKeyD)}`,
      sessionData?.session
    )
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      chrome.tabs.create({ url: welcomeUrl })
    } else {
      window.open(welcomeUrl, '_blank')
    }
    log('旧用户迁移：已生成恢复密钥并打开展示页面')
  } catch (e) {
    logError('旧用户迁移生成恢复密钥失败', e)
  }
}

/**
 * 获取当前用户的 salt（供加解密使用）
 */
function getSalt() {
  return _saltBytes
}

/**
 * 发送密码恢复邮件（Reset Password 模板）
 * 用户点击邮件中的链接后跳转到最新 GitHub Pages 的 recover.html，携带 session token
 */
async function sendRecoveryEmail(email) {
  authError.value = null
  try {
    const supabase = getSupabase()
    if (!supabase) throw new Error(t('auth.supabaseNotInit'))

    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: RECOVERY_PAGE_URL
    })
    if (error) throw error
    log('恢复邮件已发送', { email, redirectTo: RECOVERY_PAGE_URL })
    return { success: true }
  } catch (e) {
    logError('发送恢复邮件失败', e)
    authError.value = e.message || String(e)
    throw e
  }
}

/**
 * 获取原始 CryptoKey（不经过 readonly Proxy，避免 Web Crypto API 拒绝）
 */
export function getCryptoKeyRaw() {
  return cryptoKey.value
}

// ============================================
// 导出 composable
// ============================================
export function useAuth() {
  return {
    currentUser: readonly(currentUser),
    isAuthed: readonly(isAuthed),
    isLoading: readonly(isLoading),
    authError: readonly(authError),

    signUp,
    signIn,
    signOut,
    getSession,
    unlockWithPassword,
    changePassword,
    reencryptAll,
    sendRecoveryEmail,
    getSalt,
    getCryptoKeyRaw,
    getDailyLoginStatus,
    getUnlockStatus
  }
}
