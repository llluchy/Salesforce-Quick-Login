import { SESSION_KEY_LOGGED_IN, STORAGE_KEY_SESSION } from './constants.js'
import {
  DAY_UNLOCK_STORAGE_KEY,
  isDayUnlockPackValid,
  isSameUnlockDay,
  localCalendarDate,
  SESSION_KEY_UNLOCK_DAY
} from './dayUnlockKey.js'
import { hasValidToolsDayTicket } from './toolsDayTicket.js'
import { SUPABASE_ANON_KEY, SUPABASE_URL } from './supabaseConfig.js'
import { ensureFreshSupabaseSession } from './supabaseSessionRefresh.js'
import {
  clearSessionOverride,
  createUserMetadataRestIo,
  readOrInsertShowToolFloat,
  setLoggedOutVisible,
  signOutToolFloat
} from './toolFloatPref.js'

const ACTIONS = new Set([
  'getToolFloatVisible',
  'setToolFloatSession',
  'applyToolFloatCloud',
  'toolFloatSignedOut',
  'publishToolFloatVisibility'
])

const FLOAT_TAB_URLS = [
  'https://*.salesforce.com/*',
  'https://*.force.com/*',
  'https://*.my.salesforce.com/*',
  'https://*.my.site.com/*',
  'https://*.cloudforce.com/*',
  'https://*.salesforce-setup.com/*',
  'https://*.visualforce.com/*'
]

export async function broadcastToolFloatVisibility(visible) {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return
  let tabs = []
  try {
    tabs = await chrome.tabs.query({ url: FLOAT_TAB_URLS })
  } catch {
    return
  }
  await Promise.all(tabs.map((tab) => {
    if (tab?.id == null) return Promise.resolve()
    try {
      const sent = chrome.tabs.sendMessage(tab.id, {
        action: 'toolFloatVisibility',
        visible: visible === true
      })
      if (sent && typeof sent.catch === 'function') return sent.catch(() => {})
    } catch {
      /* 标签没有 content script */
    }
    return Promise.resolve()
  }))
}

function isUnauthorized(error) {
  return error?.status === 401 || error?.code === 'PGRST301'
}

export function createToolFloatMessageHandler(options = {}) {
  const storage = options.storage || chrome.storage
  const broadcast = options.broadcast || broadcastToolFloatVisibility
  const ioForSession = options.ioForSession || ((session) => createUserMetadataRestIo({
    supabaseUrl: options.supabaseUrl || SUPABASE_URL,
    anonKey: options.anonKey || SUPABASE_ANON_KEY,
    accessToken: session.access_token,
    fetchImpl: options.fetchImpl
  }))

  async function hydrateSessionUnlockFlag() {
    try {
      if (!storage.session?.set) return
      await storage.session.set({
        [SESSION_KEY_LOGGED_IN]: true,
        [SESSION_KEY_UNLOCK_DAY]: localCalendarDate()
      })
    } catch {
      /* session 写失败不挡判定 */
    }
  }

  /**
   * 扩展已解锁：session 旗 或 当日 local 解锁包装（浏览器重启后 session 清空但同日仍免密）。
   * 不削弱日界/密码验钥：包装仅在当日成功验钥后写入。
   */
  async function isExtensionUnlocked() {
    try {
      const area = storage.session
      if (area?.get) {
        const data = await area.get([SESSION_KEY_LOGGED_IN, SESSION_KEY_UNLOCK_DAY])
        if (data?.[SESSION_KEY_LOGGED_IN] === true) {
          const day = data?.[SESSION_KEY_UNLOCK_DAY]
          // 有日标记则须仍是今天；无日标记（旧会话）仍认旗，由 Side Panel 日界清理兜底
          if (!day || isSameUnlockDay(day)) return true
        }
      }
      const local = await storage.local.get(DAY_UNLOCK_STORAGE_KEY)
      if (isDayUnlockPackValid(local?.[DAY_UNLOCK_STORAGE_KEY])) {
        await hydrateSessionUnlockFlag()
        return true
      }
      return false
    } catch {
      return false
    }
  }

  async function resolveAuth() {
    const data = await storage.local.get(STORAGE_KEY_SESSION)
    let session = data?.[STORAGE_KEY_SESSION]
    if (!session?.access_token || !session?.user?.id) return null
    // 仅有持久 Supabase session 不够：侧栏停在解锁页且无当日包装时不算已登录
    if (!(await isExtensionUnlocked())) return null
    // 静默续期，避免过期 token 把已解锁用户打成 loginRequired
    try {
      session = await ensureFreshSupabaseSession({
        session,
        storage,
        supabaseUrl: options.supabaseUrl || SUPABASE_URL,
        anonKey: options.anonKey || SUPABASE_ANON_KEY,
        fetchImpl: options.fetchImpl
      }) || session
    } catch {
      /* keep original */
    }
    return session
  }

  async function getVisible() {
    const auth = await resolveAuth()
    // 未登录 / 未解锁：若仍有小工具当日票（如设备不符硬拦主界面后），继续画栏
    if (!auth) {
      if (await hasValidToolsDayTicket(storage)) {
        return {
          success: true,
          visible: true,
          source: 'tools_day_ticket',
          loginRequired: false
        }
      }
      return { success: true, visible: false, source: 'session', loginRequired: true }
    }
    try {
      const visible = await readOrInsertShowToolFloat(ioForSession(auth), auth.user.id)
      await clearSessionOverride(storage.session)
      return { success: true, visible, source: 'cloud' }
    } catch (error) {
      if (isUnauthorized(error) && auth.refresh_token) {
        try {
          const refreshed = await ensureFreshSupabaseSession({
            session: auth,
            storage,
            supabaseUrl: options.supabaseUrl || SUPABASE_URL,
            anonKey: options.anonKey || SUPABASE_ANON_KEY,
            fetchImpl: options.fetchImpl,
            force: true
          })
          if (refreshed?.access_token) {
            const visible = await readOrInsertShowToolFloat(
              ioForSession(refreshed),
              refreshed.user?.id || auth.user.id
            )
            await clearSessionOverride(storage.session)
            return { success: true, visible, source: 'cloud' }
          }
        } catch {
          /* fall through */
        }
        // 已解锁但 token 刷失败：勿报 loginRequired（content 会卸栏）；当同步失败保留上次可见性
        return { success: false, error: error?.message || String(error), source: 'cloud' }
      }
      if (isUnauthorized(error)) {
        return { success: true, visible: false, source: 'session', loginRequired: true }
      }
      return { success: false, error: error?.message || String(error), source: 'cloud' }
    }
  }

  /** 解锁/启动后把当前偏好广播给已开 SF 页，避免必须拨设置开关才出现 */
  async function publishVisibility() {
    const result = await getVisible()
    if (result.success && !result.loginRequired && typeof result.visible === 'boolean') {
      await broadcast(result.visible)
    }
    return result
  }

  async function setSession(visible) {
    const auth = await resolveAuth()
    if (auth) return getVisible()
    // 未登录可改 session 偏好，但对外可见性始终 false
    await setLoggedOutVisible(storage.session, visible === true)
    return { success: true, visible: false, source: 'session', loginRequired: true }
  }

  async function applyCloud(visible) {
    await clearSessionOverride(storage.session)
    return { success: true, visible: visible === true, source: 'cloud' }
  }

  async function signedOut() {
    await signOutToolFloat(storage.session)
    // 登出后强制隐藏浮动栏并广播
    return { success: true, visible: false, source: 'session', loginRequired: true }
  }

  function handleToolFloatMessage(request, _sender, sendResponse) {
    const action = request?.action
    if (!ACTIONS.has(action)) return false

    const run = async () => {
      if (action === 'getToolFloatVisible') return getVisible()
      if (action === 'publishToolFloatVisibility') return publishVisibility()
      if (action === 'setToolFloatSession') {
        const result = await setSession(request.visible)
        if (result.success) await broadcast(result.visible)
        return result
      }
      if (action === 'applyToolFloatCloud') {
        const result = await applyCloud(request.visible)
        if (result.success) await broadcast(result.visible)
        return result
      }
      const result = await signedOut()
      if (result.success) await broadcast(result.visible)
      return result
    }

    run()
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ success: false, error: error?.message || String(error) }))
    return true
  }

  handleToolFloatMessage.getVisible = getVisible
  handleToolFloatMessage.setSession = setSession
  handleToolFloatMessage.applyCloud = applyCloud
  handleToolFloatMessage.signedOut = signedOut
  handleToolFloatMessage.publishVisibility = publishVisibility
  return handleToolFloatMessage
}
