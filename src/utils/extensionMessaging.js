/**
 * content ↔ background 消息：端口保活、SW 冷启动重试、超时与安全 reply。
 * 避免「The message port closed before a response was received.」把 raw 英文丢到 UI。
 */

export const MESSAGE_PORT_CLOSED_RE =
  /message port closed before a response was received|asynchronous response by returning true/i

export const EXTENSION_MESSAGE_TIMEOUT_MS = 10_000
export const EXTENSION_MESSAGE_RETRY_DELAY_MS = 80

/** @param {unknown} error */
export function isMessagePortClosedError(error) {
  const msg =
    typeof error === 'string'
      ? error
      : error && typeof error === 'object' && 'message' in error
        ? String(error.message || '')
        : ''
  return MESSAGE_PORT_CLOSED_RE.test(msg)
}

/** 把 chrome lastError / 超时归一成 content 可 i18n 的 error 码 */
export function normalizeExtensionMessageError(error, fallback = 'blocked') {
  const msg = typeof error === 'string' ? error : error?.message || String(error || '')
  if (!msg) return fallback
  if (isMessagePortClosedError(msg)) return 'channel'
  if (msg === 'timeout' || msg === 'message_timeout' || msg === 'gate_timeout') return 'channel'
  return msg
}

/**
 * 限时 Promise；超时 resolve 默认值（不 reject，保证 sendResponse 总能走到）。
 * @template T
 * @param {Promise<T>} promise
 * @param {number} timeoutMs
 * @param {() => T} onTimeout
 * @returns {Promise<T>}
 */
export function raceWithTimeout(promise, timeoutMs, onTimeout) {
  if (!timeoutMs || timeoutMs <= 0) return promise
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(onTimeout())
    }, timeoutMs)
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/**
 * 安全调用 sendResponse（页面已关 / 重复 reply 不抛）。
 * @param {(payload: unknown) => void} sendResponse
 * @param {unknown} payload
 */
export function safeSendResponse(sendResponse, payload) {
  if (typeof sendResponse !== 'function') return
  try {
    sendResponse(payload)
  } catch {
    /* ignore */
  }
  try {
    void globalThis.chrome?.runtime?.lastError
  } catch {
    /* ignore */
  }
}

/**
 * 异步处理后 reply，并同步 return true 给 onMessage（调用方须 `return` 本函数结果）。
 * @param {(payload: unknown) => void} sendResponse
 * @param {() => Promise<unknown>} work
 * @returns {true}
 */
export function replyAsync(sendResponse, work) {
  Promise.resolve()
    .then(() => work())
    .then((result) => safeSendResponse(sendResponse, result))
    .catch((error) =>
      safeSendResponse(sendResponse, {
        success: false,
        error: error?.message || String(error || 'unknown')
      })
    )
  return true
}

/**
 * content / 工具页 → background：回调式 sendMessage + 端口关闭重试 + 客户端超时。
 * @param {object} payload
 * @param {{
 *   retries?: number,
 *   timeoutMs?: number,
 *   retryDelayMs?: number,
 *   sendMessage?: Function,
 *   getLastError?: () => { message?: string } | null | undefined,
 *   delay?: (ms: number) => Promise<void>
 * }} [options]
 */
export function sendExtensionMessage(payload, options = {}) {
  const retries = options.retries ?? 1
  const timeoutMs = options.timeoutMs ?? EXTENSION_MESSAGE_TIMEOUT_MS
  const retryDelayMs = options.retryDelayMs ?? EXTENSION_MESSAGE_RETRY_DELAY_MS
  const delay =
    options.delay ||
    ((ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms)
      }))
  const sendMessage =
    options.sendMessage ||
    ((msg, cb) => {
      globalThis.chrome.runtime.sendMessage(msg, cb)
    })
  const getLastError =
    options.getLastError ||
    (() => {
      try {
        return globalThis.chrome?.runtime?.lastError
      } catch {
        return null
      }
    })

  function attempt(remaining) {
    return new Promise((resolve) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        resolve({ success: false, error: 'timeout', reason: 'message_timeout' })
      }, timeoutMs)

      const finish = (result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }

      try {
        sendMessage(payload, (response) => {
          const err = getLastError()?.message
          if (err) {
            if (remaining > 0 && isMessagePortClosedError(err)) {
              clearTimeout(timer)
              settled = true
              delay(retryDelayMs)
                .then(() => attempt(remaining - 1))
                .then(resolve)
              return
            }
            finish({
              success: false,
              error: normalizeExtensionMessageError(err),
              reason: isMessagePortClosedError(err) ? 'message_port_closed' : err
            })
            return
          }
          finish(response || { success: false, error: '' })
        })
      } catch (e) {
        const msg = e?.message || String(e)
        if (remaining > 0 && isMessagePortClosedError(msg)) {
          clearTimeout(timer)
          settled = true
          delay(retryDelayMs)
            .then(() => attempt(remaining - 1))
            .then(resolve)
          return
        }
        finish({
          success: false,
          error: normalizeExtensionMessageError(msg),
          reason: msg
        })
      }
    })
  }

  return attempt(retries)
}
