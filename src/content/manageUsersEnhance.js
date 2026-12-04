/**
 * ManageUsers Setup：浮动检索框 + 全组织 SOQL 融合查询。
 * 命中后在官方表格容器内用官方行结构渲染结果（克隆行并改写 Id/单元格），
 * 保留代理登录/重置密码等入口；顶层不改壳层表格 DOM。
 */
import {
  MANAGE_USERS_HOST_ID,
  MANAGE_USERS_MSG_SOURCE,
  applyUsersListReplacement,
  buildFilterResultMessage,
  buildUsersReplaceMessage,
  isManageUsersFilterResultMessage,
  isManageUsersPath,
  isManageUsersUsersReplaceMessage,
  isSalesforceHost,
  shouldFilterDocumentInFrame
} from '../utils/manageUsersEnhance.js'

;(function manageUsersEnhance() {
  'use strict'

  if (window.__sfManageUsersEnhanceInjected) return
  window.__sfManageUsersEnhanceInjected = true

  const isTop = window === window.top
  const SEARCH_DEBOUNCE_MS = 400
  const AGGREGATE_WAIT_MS = 450
  const MUTATION_REAPPLY_MS = 280

  let lastPath = ''
  let panelHost = null
  let statusEl = null
  let inputEl = null
  let panelOpen = false
  let searchSeq = 0
  let debounceTimer = null

  // 顶层聚合子帧结果
  let pendingRequestId = ''
  let lastHandledRequestId = ''
  let aggregate = null
  let aggregateTimer = null
  let lastOrgMatchCount = 0
  let lastTruncated = false

  // 子帧：当前生效的用户替换 + MutationObserver
  let activeUsers = null // object[]|null；null = 无替换
  let activeFilterRequestId = ''
  let mutationObserver = null
  let mutationTimer = null
  let applyingReplacement = false
  let suppressMutationUntil = 0

  function t(key, substitutions) {
    try {
      return chrome.i18n.getMessage(key, substitutions) || key
    } catch {
      return key
    }
  }

  function currentPath() {
    try {
      return location.pathname || ''
    } catch {
      return ''
    }
  }

  function sendMsg(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ success: false, error: chrome.runtime.lastError.message })
            return
          }
          resolve(response || { success: false, error: '' })
        })
      } catch (e) {
        resolve({ success: false, error: e?.message || String(e) })
      }
    })
  }

  function errorText(res) {
    const err = String(res?.error || '')
    if (err === 'need-login') return t('paymentNeedLogin')
    if (err === 'need-payment') return t('paymentNeedPayment')
    if (err === 'blocked') return t('paymentBlocked')
    if (res?.code === 'NO_SESSION') return t('manageUsersSearchNoSession')
    return t('manageUsersSearchFailed', [err])
  }

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text || ''
  }

  function relayToChildFrames(message) {
    const frames = document.querySelectorAll('iframe')
    for (const frame of frames) {
      try {
        frame.contentWindow?.postMessage(message, '*')
      } catch {
        /* 跨域 postMessage 仍可发送；contentWindow 缺失则跳过 */
      }
    }
  }

  function applyLocalUsersReplace(users) {
    if (!shouldFilterDocumentInFrame(isTop)) {
      return { matched: 0, hidden: 0, total: 0, unknown: 0, mode: 'none' }
    }
    const root = document.documentElement || document.body
    if (!root) return { matched: 0, hidden: 0, total: 0, unknown: 0, mode: 'none' }
    applyingReplacement = true
    // 替换会改 DOM，短时抑制 MutationObserver，避免删插合成行死循环
    suppressMutationUntil = Date.now() + MUTATION_REAPPLY_MS + 120
    try {
      activeUsers = users == null ? null : users
      return applyUsersListReplacement(root, users)
    } finally {
      applyingReplacement = false
    }
  }

  function reportResult(requestId, stats) {
    const payload = buildFilterResultMessage({
      requestId,
      matched: stats.matched,
      hidden: stats.hidden,
      total: stats.total,
      unknown: stats.unknown,
      mode: stats.mode,
      frameHref: (() => {
        try {
          return String(location.href || '')
        } catch {
          return ''
        }
      })()
    })
    try {
      if (!isTop && window.top) {
        window.top.postMessage(payload, '*')
      }
    } catch {
      /* 跨域顶层不可写时忽略；本帧替换已完成 */
    }
    return payload
  }

  function ensureMutationObserver() {
    if (isTop || mutationObserver) return
    const root = document.documentElement || document.body
    if (!root || typeof MutationObserver !== 'function') return
    mutationObserver = new MutationObserver(() => {
      if (applyingReplacement || Date.now() < suppressMutationUntil) return
      if (!Array.isArray(activeUsers) || !activeUsers.length) return
      if (mutationTimer) clearTimeout(mutationTimer)
      mutationTimer = setTimeout(() => {
        mutationTimer = null
        if (applyingReplacement || Date.now() < suppressMutationUntil) return
        if (!Array.isArray(activeUsers) || !activeUsers.length) return
        const stats = applyLocalUsersReplace(activeUsers)
        if (activeFilterRequestId) reportResult(activeFilterRequestId, stats)
      }, MUTATION_REAPPLY_MS)
    })
    try {
      mutationObserver.observe(root, { childList: true, subtree: true })
    } catch {
      mutationObserver = null
    }
  }

  function onUsersReplaceMessage(data) {
    if (!isManageUsersUsersReplaceMessage(data)) return
    if (data.requestId && data.requestId === lastHandledRequestId) return
    if (data.requestId) lastHandledRequestId = data.requestId

    if (isTop) {
      relayToChildFrames(data)
      return
    }

    activeFilterRequestId = data.requestId || ''
    const stats = applyLocalUsersReplace(data.users)
    reportResult(data.requestId, stats)
    ensureMutationObserver()
    relayToChildFrames(data)
  }

  function onFilterResult(data) {
    if (!aggregate || data.requestId !== pendingRequestId) return
    aggregate.matched += Number(data.matched) || 0
    aggregate.hidden += Number(data.hidden) || 0
    aggregate.total += Number(data.total) || 0
    if (data.mode === 'replaced') aggregate.replaced = true
    aggregate.replies += 1
    renderStatusFromAggregate()
  }

  function renderStatusFromAggregate() {
    if (!statusEl || !aggregate) return
    if (lastOrgMatchCount <= 0) {
      setStatus(t('manageUsersSearchNoMatch'))
      return
    }
    if (aggregate.total <= 0 && !aggregate.replaced) {
      setStatus(t('manageUsersSearchNoOfficialRows', [String(lastOrgMatchCount)]))
      return
    }
    if (aggregate.matched <= 0 && !aggregate.replaced) {
      setStatus(t('manageUsersSearchNoOfficialRows', [String(lastOrgMatchCount)]))
      return
    }
    const shown = Math.max(aggregate.matched, 0)
    if (lastTruncated) {
      setStatus(
        t('manageUsersSearchAppliedTruncated', [
          String(lastOrgMatchCount),
          String(shown || lastOrgMatchCount)
        ])
      )
      return
    }
    setStatus(
      t('manageUsersSearchApplied', [
        String(lastOrgMatchCount),
        String(shown || lastOrgMatchCount)
      ])
    )
  }

  function broadcastUsersReplace(users, requestId) {
    pendingRequestId = requestId
    aggregate = { matched: 0, hidden: 0, total: 0, replies: 0, replaced: false }
    if (aggregateTimer) clearTimeout(aggregateTimer)
    lastHandledRequestId = ''
    const message = buildUsersReplaceMessage({ users, requestId })
    onUsersReplaceMessage(message)
    aggregateTimer = setTimeout(() => {
      renderStatusFromAggregate()
    }, AGGREGATE_WAIT_MS)
  }

  function clearOfficialReplaceQuietly() {
    lastOrgMatchCount = 0
    lastTruncated = false
    const requestId = `clear_${Date.now()}`
    broadcastUsersReplace(null, requestId)
  }

  async function runSearch(query) {
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    const seq = ++searchSeq
    const q = String(query || '').trim()
    if (!q) {
      clearOfficialReplaceQuietly()
      setStatus(t('manageUsersSearchCleared'))
      return
    }
    setStatus(t('manageUsersSearchLoading'))
    const res = await sendMsg({ action: 'sfSearchUsers', hostname: location.hostname, query: q })
    if (seq !== searchSeq) return
    if (!res?.success) {
      clearOfficialReplaceQuietly()
      setStatus(errorText(res))
      return
    }
    const users = Array.isArray(res.users) ? res.users : []
    lastOrgMatchCount = users.length
    lastTruncated = !!res.truncated
    if (!users.length) {
      // 无命中：恢复官方列表，勿把整表藏空
      broadcastUsersReplace(null, `empty_${Date.now()}`)
      setStatus(t('manageUsersSearchNoMatch'))
      return
    }
    const requestId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    broadcastUsersReplace(users, requestId)
  }

  function scheduleSearch(query) {
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      runSearch(query)
    }, SEARCH_DEBOUNCE_MS)
  }

  function setPanelOpen(open) {
    panelOpen = !!open
    if (!panelHost || !panelHost.shadowRoot) return
    const root = panelHost.shadowRoot
    const shell = root.querySelector('.shell')
    const toggle = root.querySelector('[data-act="toggle"]')
    if (shell) shell.dataset.open = panelOpen ? '1' : '0'
    if (toggle) {
      const label = panelOpen ? t('manageUsersFilterClose') : t('manageUsersFilterOpen')
      toggle.setAttribute('aria-expanded', panelOpen ? 'true' : 'false')
      toggle.title = label
      toggle.setAttribute('aria-label', label)
    }
    if (panelOpen && inputEl) {
      try {
        inputEl.focus({ preventScroll: true })
      } catch {
        /* ignore */
      }
    }
  }

  function removePanel() {
    const host =
      (panelHost && panelHost.id === MANAGE_USERS_HOST_ID && panelHost) ||
      document.getElementById(MANAGE_USERS_HOST_ID)
    if (host && host.id === MANAGE_USERS_HOST_ID) {
      try {
        host.remove()
      } catch {
        /* ignore */
      }
    }
    searchSeq++
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = null
    if (aggregateTimer) clearTimeout(aggregateTimer)
    aggregateTimer = null
    clearOfficialReplaceQuietly()
    panelHost = null
    statusEl = null
    inputEl = null
    panelOpen = false
  }

  function wirePanel(shadow) {
    const toggle = shadow.querySelector('[data-act="toggle"]')
    const closeBtn = shadow.querySelector('[data-act="close"]')
    const search = shadow.querySelector('.search')
    const searchBtn = shadow.querySelector('[data-act="search"]')
    const clearBtn = shadow.querySelector('[data-act="clear"]')
    const label = shadow.querySelector('.label')
    statusEl = shadow.querySelector('.status')
    inputEl = search

    label.textContent = t('manageUsersFilterLabel')
    search.placeholder = t('manageUsersFilterPlaceholder')
    search.setAttribute('aria-label', t('manageUsersFilterLabel'))
    searchBtn.textContent = t('manageUsersFilterButton')
    clearBtn.textContent = t('manageUsersFilterClear')
    closeBtn.textContent = t('manageUsersFilterClose')
    closeBtn.setAttribute('aria-label', t('manageUsersFilterClose'))
    toggle.textContent = t('manageUsersFilterToggle')
    toggle.setAttribute('aria-controls', 'sf-ql-mu-panel')
    setStatus(t('manageUsersFilterHint'))

    const stop = (e) => {
      e.preventDefault()
      e.stopPropagation()
    }
    toggle.addEventListener('click', (e) => {
      stop(e)
      setPanelOpen(!panelOpen)
    })
    closeBtn.addEventListener('click', (e) => {
      stop(e)
      setPanelOpen(false)
    })
    searchBtn.addEventListener('click', (e) => {
      stop(e)
      runSearch(search.value)
    })
    clearBtn.addEventListener('click', (e) => {
      stop(e)
      search.value = ''
      runSearch('')
    })
    search.addEventListener('input', () => scheduleSearch(search.value))
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        runSearch(search.value)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        setPanelOpen(false)
      }
    })
  }

  function ensurePanel() {
    if (!isTop) return
    if (!isSalesforceHost(location.hostname)) return
    if (!isManageUsersPath(currentPath())) {
      if (panelHost) removePanel()
      return
    }

    const existing = document.getElementById(MANAGE_USERS_HOST_ID)
    if (existing) {
      panelHost = existing
      existing.style.top = '172px'
      existing.style.right = '48px'
      existing.style.left = 'auto'
      if (!existing.shadowRoot) return
      const root = existing.shadowRoot
      statusEl = root.querySelector('.status')
      inputEl = root.querySelector('.search')
      const shell = root.querySelector('.shell')
      if (shell) shell.style.alignItems = 'flex-end'
      panelOpen = !!(shell && shell.dataset.open === '1')
      return
    }

    const host = document.createElement('div')
    host.id = MANAGE_USERS_HOST_ID
    host.setAttribute('data-sf-ql', 'manage-users-float')
    host.style.cssText = [
      'all: initial',
      'position: fixed',
      'top: 172px',
      'right: 48px',
      'left: auto',
      'z-index: 2147482800',
      'pointer-events: none',
      'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
    ].join(';')

    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; }
        .shell {
          pointer-events: none;
          display: flex;
          flex-direction: column;
          align-items: flex-end;
          gap: 8px;
        }
        .toggle {
          pointer-events: auto;
          height: 32px;
          padding: 0 12px;
          border-radius: 999px;
          border: 1px solid #0288d1;
          background: #0288d1;
          color: #fff;
          font-size: 12px;
          font-weight: 700;
          letter-spacing: 0.02em;
          cursor: pointer;
          box-shadow: 0 6px 16px rgba(2, 136, 209, 0.28);
        }
        .toggle:hover { filter: brightness(1.04); }
        .panel {
          pointer-events: auto;
          display: none;
          flex-wrap: wrap;
          align-items: center;
          gap: 8px;
          padding: 10px 12px;
          background: #ffffff;
          border: 1px solid #c9d3e0;
          border-radius: 10px;
          box-shadow: 0 8px 24px rgba(15, 23, 42, 0.12);
          color: #0f172a;
          min-width: min(420px, 88vw);
          max-width: min(520px, 92vw);
        }
        .shell[data-open="1"] .panel { display: flex; }
        .header {
          flex: 1 1 100%;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .label {
          font-size: 12px;
          font-weight: 700;
          color: #334155;
          white-space: nowrap;
        }
        .close {
          height: 28px;
          padding: 0 10px;
          border-radius: 8px;
          border: 1px solid #cbd5e1;
          background: #fff;
          color: #475569;
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
        }
        .close:hover { background: #f8fafc; }
        .search {
          flex: 1 1 160px;
          min-width: 140px;
          height: 32px;
          padding: 0 10px;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          font-size: 13px;
          outline: none;
        }
        .search:focus { border-color: #0288d1; box-shadow: 0 0 0 2px rgba(2, 136, 209, 0.18); }
        .btn {
          height: 32px;
          padding: 0 12px;
          border-radius: 8px;
          border: 1px solid #0288d1;
          background: #0288d1;
          color: #fff;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
        }
        .btn.secondary {
          background: #fff;
          color: #0288d1;
        }
        .btn:hover { filter: brightness(1.03); }
        .status {
          flex: 1 1 100%;
          font-size: 12px;
          color: #64748b;
          line-height: 1.35;
          min-height: 16px;
        }
        .status:empty { display: none; }
      </style>
      <div class="shell" data-open="0">
        <button type="button" class="toggle" data-act="toggle"></button>
        <div class="panel" id="sf-ql-mu-panel" part="panel" role="dialog" aria-modal="false">
          <div class="header">
            <span class="label"></span>
            <button type="button" class="close" data-act="close"></button>
          </div>
          <input class="search" type="search" autocomplete="off" spellcheck="false" />
          <button type="button" class="btn primary" data-act="search"></button>
          <button type="button" class="btn secondary" data-act="clear"></button>
          <div class="status" aria-live="polite"></div>
        </div>
      </div>
    `

    wirePanel(shadow)

    const mount = () => {
      if (!document.documentElement || document.getElementById(MANAGE_USERS_HOST_ID)) return
      document.documentElement.appendChild(host)
    }
    if (document.documentElement) mount()
    else document.addEventListener('DOMContentLoaded', mount, { once: true })

    panelHost = host
    setPanelOpen(false)
  }

  function syncRoute() {
    if (!isTop) return
    if (!isSalesforceHost(location.hostname)) return
    const path = currentPath()
    if (path === lastPath && panelHost && document.getElementById(MANAGE_USERS_HOST_ID)) {
      return
    }
    lastPath = path
    if (isManageUsersPath(path)) ensurePanel()
    else if (panelHost) removePanel()
  }

  window.addEventListener('message', (event) => {
    const data = event.data
    if (!data || data.source !== MANAGE_USERS_MSG_SOURCE) return
    if (isManageUsersUsersReplaceMessage(data)) {
      onUsersReplaceMessage(data)
      return
    }
    if (isTop && isManageUsersFilterResultMessage(data)) {
      onFilterResult(data)
    }
  })

  if (isTop) {
    syncRoute()
    setInterval(syncRoute, 800)
    document.addEventListener('DOMContentLoaded', syncRoute, { once: true })
    window.addEventListener('popstate', syncRoute)
  } else {
    ensureMutationObserver()
  }
})()
