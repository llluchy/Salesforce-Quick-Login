/**
 * ManageUsers Setup：可开关浮动检索面板 + 各帧本地筛选已渲染用户行。
 * 默认只显示小入口，打开后才展示检索区；表层 Shadow 浮动，不嵌入官方 DOM。
 * 不读 Cookie/凭证，不调 Salesforce API，不写 Org 数据。
 */
import {
  MANAGE_USERS_HOST_ID,
  MANAGE_USERS_MSG_SOURCE,
  applyRowVisibility,
  buildFilterMessage,
  buildFilterResultMessage,
  collectFilterableRows,
  isManageUsersFilterMessage,
  isManageUsersFilterResultMessage,
  isManageUsersPath,
  isSalesforceHost,
  shouldFilterDocumentInFrame
} from '../utils/manageUsersEnhance.js'

;(function manageUsersEnhance() {
  'use strict'

  if (window.__sfManageUsersEnhanceInjected) return
  window.__sfManageUsersEnhanceInjected = true

  const isTop = window === window.top
  let lastPath = ''
  let panelHost = null
  let statusEl = null
  let inputEl = null
  let panelOpen = false
  let pendingRequestId = ''
  let lastHandledRequestId = ''
  let aggregate = null
  let aggregateTimer = null

  function t(key, fallback, substitutions) {
    try {
      const msg = chrome.i18n.getMessage(key, substitutions)
      if (msg) return msg
    } catch {
      /* ignore */
    }
    if (substitutions == null) return fallback
    const arr = Array.isArray(substitutions) ? substitutions : [substitutions]
    let out = String(fallback)
    arr.forEach((v, i) => {
      out = out.replace(new RegExp(`\\$${i + 1}`, 'g'), v != null ? String(v) : '')
    })
    return out
  }

  function currentPath() {
    try {
      return location.pathname || ''
    } catch {
      return ''
    }
  }

  function applyLocalFilter(query) {
    const root = document.documentElement || document.body
    if (!root) {
      return { matched: 0, hidden: 0, total: 0 }
    }
    const rows = collectFilterableRows(root)
    return applyRowVisibility(rows, query)
  }

  /**
   * 顶层 Lightning 壳不要改表格 DOM（易触发 SPA 重建、摘掉通用浮动栏）。
   * 只向子帧广播；子帧 content script 负责本地筛选。
   */
  function applyFilterInThisFrame(query) {
    if (!shouldFilterDocumentInFrame(isTop)) {
      return { matched: 0, hidden: 0, total: 0 }
    }
    return applyLocalFilter(query)
  }

  function reportResult(requestId, stats) {
    const payload = buildFilterResultMessage({
      requestId,
      matched: stats.matched,
      hidden: stats.hidden,
      total: stats.total,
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
      /* 跨域顶层不可写时忽略；本帧筛选已完成 */
    }
    return payload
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

  function onFilterMessage(data) {
    if (!isManageUsersFilterMessage(data)) return
    // 顶层广播 + 子帧再接力时，同一 requestId 只处理一次，避免重复计数
    if (data.requestId && data.requestId === lastHandledRequestId) return
    if (data.requestId) lastHandledRequestId = data.requestId

    if (isTop) {
      // 顶层只转发，不改壳层 DOM
      relayToChildFrames(data)
      return
    }
    const stats = applyFilterInThisFrame(data.query)
    reportResult(data.requestId, stats)
    relayToChildFrames(data)
  }

  window.addEventListener('message', (event) => {
    const data = event.data
    if (!data || data.source !== MANAGE_USERS_MSG_SOURCE) return
    if (isManageUsersFilterMessage(data)) {
      onFilterMessage(data)
      return
    }
    if (isTop && isManageUsersFilterResultMessage(data)) {
      onFilterResult(data)
    }
  })

  function onFilterResult(data) {
    if (!aggregate || data.requestId !== pendingRequestId) return
    aggregate.matched += Number(data.matched) || 0
    aggregate.hidden += Number(data.hidden) || 0
    aggregate.total += Number(data.total) || 0
    aggregate.replies += 1
    renderStatusFromAggregate()
  }

  function renderStatusFromAggregate() {
    if (!statusEl || !aggregate) return
    if (aggregate.total <= 0) {
      statusEl.textContent = t(
        'manageUsersFilterNoRows',
        '当前可见区域未找到可筛选的用户行（列表可能仍在加载，或位于扩展未注入的跨域帧）'
      )
      return
    }
    statusEl.textContent = t(
      'manageUsersFilterStatus',
      '显示 $1 / $2 行（仅本机已加载列表）',
      [String(aggregate.matched), String(aggregate.total)]
    )
  }

  function runFilter(query) {
    const requestId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    pendingRequestId = requestId
    aggregate = { matched: 0, hidden: 0, total: 0, replies: 0 }
    if (aggregateTimer) clearTimeout(aggregateTimer)
    const message = buildFilterMessage(query, requestId)
    onFilterMessage(message)
    aggregateTimer = setTimeout(() => {
      renderStatusFromAggregate()
    }, 350)
  }

  function clearFiltersQuietly() {
    const requestId = `clear_${Date.now()}`
    lastHandledRequestId = ''
    pendingRequestId = requestId
    aggregate = null
    const message = buildFilterMessage('', requestId)
    onFilterMessage(message)
  }

  function setPanelOpen(open) {
    panelOpen = !!open
    if (!panelHost || !panelHost.shadowRoot) return
    const root = panelHost.shadowRoot
    const shell = root.querySelector('.shell')
    const toggle = root.querySelector('[data-act="toggle"]')
    if (shell) shell.dataset.open = panelOpen ? '1' : '0'
    if (toggle) {
      toggle.setAttribute('aria-expanded', panelOpen ? 'true' : 'false')
      toggle.title = panelOpen
        ? t('manageUsersFilterClose', '关闭筛选')
        : t('manageUsersFilterOpen', '打开用户筛选')
      toggle.setAttribute(
        'aria-label',
        panelOpen
          ? t('manageUsersFilterClose', '关闭筛选')
          : t('manageUsersFilterOpen', '打开用户筛选')
      )
    }
    if (panelOpen && inputEl) {
      try {
        inputEl.focus({ preventScroll: true })
      } catch {
        try {
          inputEl.focus()
        } catch {
          /* ignore */
        }
      }
    }
  }

  function removePanel() {
    // 只卸本功能宿主，绝不碰通用浮动栏 / 其它 sf-ql 节点
    const host =
      (panelHost && panelHost.id === MANAGE_USERS_HOST_ID && panelHost) ||
      document.getElementById(MANAGE_USERS_HOST_ID)
    if (host && host.id === MANAGE_USERS_HOST_ID) {
      try {
        host.remove()
      } catch {
        try {
          if (host.parentNode) host.parentNode.removeChild(host)
        } catch {
          /* ignore */
        }
      }
    }
    panelHost = null
    statusEl = null
    inputEl = null
    panelOpen = false
    // 离开页面时恢复各帧已隐藏的行（顶层只广播，不改壳层）
    clearFiltersQuietly()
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

    label.textContent = t('manageUsersFilterLabel', '用户列表筛选')
    search.placeholder = t('manageUsersFilterPlaceholder', '在已显示的用户中筛选…')
    searchBtn.textContent = t('manageUsersFilterButton', '检索')
    clearBtn.textContent = t('manageUsersFilterClear', '清除')
    closeBtn.textContent = t('manageUsersFilterClose', '关闭')
    closeBtn.setAttribute('aria-label', t('manageUsersFilterClose', '关闭筛选'))
    statusEl.textContent = t(
      'manageUsersFilterHint',
      '仅筛选本页已加载且你可见的行，不会请求 Salesforce 或绕过权限'
    )
    toggle.textContent = t('manageUsersFilterToggle', '筛选')
    toggle.title = t('manageUsersFilterOpen', '打开用户筛选')
    toggle.setAttribute('aria-label', t('manageUsersFilterOpen', '打开用户筛选'))
    toggle.setAttribute('aria-expanded', 'false')
    toggle.setAttribute('aria-controls', 'sf-ql-mu-panel')

    const doSearch = () => runFilter(search.value)
    toggle.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      setPanelOpen(!panelOpen)
    })
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      setPanelOpen(false)
    })
    searchBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      doSearch()
    })
    clearBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      search.value = ''
      runFilter('')
      statusEl.textContent = t('manageUsersFilterCleared', '已恢复显示本页已加载的行')
    })
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        doSearch()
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
      // 幂等纠正位置（右侧，相对旧左上再下移约 100px）
      existing.style.top = '172px'
      existing.style.right = '48px'
      existing.style.left = 'auto'
      if (!existing.shadowRoot) return
      statusEl = existing.shadowRoot.querySelector('.status')
      inputEl = existing.shadowRoot.querySelector('.search')
      const shell = existing.shadowRoot.querySelector('.shell')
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

  // 子帧：只负责收消息做本地筛选；顶层额外做路由挂卸
  if (isTop) {
    syncRoute()
    setInterval(syncRoute, 800)
    document.addEventListener('DOMContentLoaded', syncRoute, { once: true })
    window.addEventListener('popstate', syncRoute)
  }
})()
