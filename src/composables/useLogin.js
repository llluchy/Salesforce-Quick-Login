import { groupLoginTab } from '../utils/loginTabGroup.js'
import { TYPE_URLS } from '../utils/constants'
import { t } from '../i18n'

const isChromeExt = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage

function buildFrontdoorUrl(serverUrl, sessionId) {
  const domainMatch = serverUrl.match(/https:\/\/[^/]+/)
  if (!domainMatch) {
    throw new Error(t('login.cannotParseUrl'))
  }
  const domain = domainMatch[0]
  return `${domain}/secur/frontdoor.jsp?sid=${encodeURIComponent(sessionId)}&retURL=%2Flightning%2Fpage%2Fhome`
}

function hostnameFromServerUrl(serverUrl) {
  try {
    return new URL(serverUrl.match(/https:\/\/[^/]+/)?.[0] || serverUrl).hostname
  } catch {
    return ''
  }
}

function orgIdFromSessionId(sessionId) {
  const sid = String(sessionId || '')
  if (!sid.includes('!')) return ''
  return sid.split('!')[0]
}

function parseSOAPResponse(xmlText) {
  try {
    const parser = new DOMParser()
    const xmlDoc = parser.parseFromString(xmlText, 'text/xml')
    const sessionIdEl = xmlDoc.querySelector('sessionId')
    const serverUrlEl = xmlDoc.querySelector('serverUrl')
    if (sessionIdEl && serverUrlEl) {
      return {
        sessionId: sessionIdEl.textContent,
        serverUrl: serverUrlEl.textContent
      }
    }
    const faultstring = xmlDoc.querySelector('faultstring')
    if (faultstring) {
      const msg = faultstring.textContent
      if (msg.includes('MFA') || msg.includes('Multi-Factor') || msg.includes('multi-factor')) {
        throw new Error(t('login.mfaManual'))
      }
      if (msg.includes('Invalid username') || msg.includes('Invalid password')) {
        throw new Error(t('login.badCredentials'))
      }
      throw new Error(msg)
    }
  } catch (e) {
    if (e instanceof Error) throw e
  }
  return null
}

function sendMessage(payload) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(payload, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ success: false, error: chrome.runtime.lastError.message })
          return
        }
        resolve(response)
      })
    } catch (e) {
      resolve({ success: false, error: e?.message || String(e) })
    }
  })
}

export function useLogin() {
  const getLoginUrl = (env) => {
    if (env.type === 'custom') {
      return env.customUrl || TYPE_URLS.production
    }
    return TYPE_URLS[env.type] || TYPE_URLS.production
  }

  const getSoapUrl = (env) => {
    const loginUrl = getLoginUrl(env)
    const domainMatch = loginUrl.match(/https?:\/\/[^/]+/)
    if (!domainMatch) {
      throw new Error(t('login.badUrl'))
    }
    const domain = domainMatch[0]
    return `${domain}/services/Soap/c/64.0/`
  }

  const login = async (env) => {
    if (!env.username || !env.password) {
      throw new Error(t('login.missingInfo'))
    }

    if (!isChromeExt) {
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve({ success: true, mock: true })
        }, 500)
      })
    }

    // 始终走 SOAP / 表单登录。不复用浏览器里残留的 sid：
    // 会话过期后 Cookie 仍可能在，alive 探测会误判，导致只开首页却停在登录页。
    const soapResponse = await sendMessage({
      action: 'soapLogin',
      type: env.type,
      url: env.customUrl,
      username: env.username,
      password: env.password
    })

    const soapOk = soapResponse && typeof soapResponse === 'object' && soapResponse.success
    if (soapOk) {
      try {
        const result = parseSOAPResponse(soapResponse.xmlText)
        if (result) {
          const frontdoorUrl = buildFrontdoorUrl(result.serverUrl, result.sessionId)
          const tab = await chrome.tabs.create({ url: frontdoorUrl })
          void groupLoginTab(tab, env.alias)
          return {
            success: true,
            method: 'soap',
            hostname: hostnameFromServerUrl(result.serverUrl),
            orgId: orgIdFromSessionId(result.sessionId)
          }
        }
      } catch {
        // fall through to form post
      }
    }

    return new Promise((resolve, reject) => {
      fallbackToFormPost(env, resolve, reject)
    })
  }

  const fallbackToFormPost = (env, resolve, reject) => {
    const loginUrl = getLoginUrl(env)

    chrome.runtime.sendMessage({
      action: 'formPostLogin',
      alias: env.alias,
      loginUrl,
      username: env.username,
      password: env.password,
      totpCode: env.totpCode || null
    }, (response) => {
      if (response && response.success) {
        resolve({ success: true, method: 'formPost' })
      } else {
        reject(response ? response.error : t('login.formLoginFailed'))
      }
    })
  }

  const fillTotpCode = async (code) => {
    if (isChromeExt) {
      return new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({
          action: 'fillTotpCode',
          code: code
        }, (response) => {
          if (response && response.success) {
            resolve(response)
          } else {
            reject(response ? response.error : 'Failed to fill TOTP')
          }
        })
      })
    } else {
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve({ success: true, mock: true })
        }, 200)
      })
    }
  }

  return {
    getLoginUrl,
    login,
    fillTotpCode
  }
}
