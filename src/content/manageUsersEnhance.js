/**
 * ManageUsers Setup：顶栏检索 + 各帧本地筛选已渲染用户行。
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
  isSalesforceHost
} from '../utils/manageUsersEnhance.js'

;(function manageUsersEnhance() {
  'use strict'

  if (window.__sfManageUsersEnhanceInjected) return
  window.__sfManageUsersEnhanceInjected = true

  const isTop = window === window.top
  let lastPath = ''
  let barHost = null
  let statusEl = null
  let inputEl = null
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
    return String(fallback).replace(/\$1/g, arr[0] != null ? String(arr[0]) : '')
  }

  function currentPath() {
    try {
      return location.pathname || ''
    } catch {
      return ''
    }
  }

  function applyLocalFilter(query, requestId) {
    const root = document.documentElement || document.body
    if (!root) {
      return { matched: 0, hidden: 0, total: 0 }
    }
    const rows = collectFilterableRows(root)
    return applyRowVisibility(rows, query)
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

    const stats = applyLocalFilter(data.query, data.requestId)
    if (isTop) {
      onFilterResult(
        buildFilterResultMessage({
          requestId: data.requestId,
          matched: stats.matched,
          hidden: stats.hidden,
          total: stats.total,
          frameHref: location.href
        })
      )
    } else {
      reportResult(data.requestId, stats)
    }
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

  function removeBar() {
    if (barHost && barHost.parentNode) barHost.parentNode.removeChild(barHost)
    barHost = null
    statusEl = null
    inputEl = null
    // 离开页面时恢复各帧已隐藏的行
    clearFiltersQuietly()
  }

  function ensureBar() {
    if (!isTop) return
    if (!isSalesforceHost(location.hostname)) return
    if (!isManageUsersPath(currentPath())) {
      if (barHost) removeBar()
      return
    }

    const existing = document.getElementById(MANAGE_USERS_HOST_ID)
    if (existing) {
      barHost = existing
      if (!existing.shadowRoot) return
      statusEl = existing.shadowRoot.querySelector('.status')
      inputEl = existing.shadowRoot.querySelector('.search')
      return
    }

    const host = document.createElement('div')
    host.id = MANAGE_USERS_HOST_ID
    host.setAttribute('data-sf-ql', 'manage-users-bar')
    host.style.cssText = [
      'all: initial',
      'position: fixed',
      'top: 12px',
      'left: 50%',
      'transform: translateX(-50%)',
      'z-index: 2147482800',
      'pointer-events: none',
      'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
    ].join(';')

    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; }
        .bar {
          pointer-events: auto;
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 8px;
          padding: 8px 10px;
          background: #ffffff;
          border: 1px solid #c9d3e0;
          border-radius: 10px;
          box-shadow: 0 8px 24px rgba(15, 23, 42, 0.12);
          color: #0f172a;
          min-width: min(520px, 92vw);
          max-width: 92vw;
        }
        .label {
          font-size: 12px;
          font-weight: 700;
          color: #334155;
          white-space: nowrap;
        }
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
      <div class="bar" part="bar">
        <span class="label"></span>
        <input class="search" type="search" autocomplete="off" spellcheck="false" />
        <button type="button" class="btn primary" data-act="search"></button>
        <button type="button" class="btn secondary" data-act="clear"></button>
        <div class="status" aria-live="polite"></div>
      </div>
    `

    const label = shadow.querySelector('.label')
    const search = shadow.querySelector('.search')
    const searchBtn = shadow.querySelector('[data-act="search"]')
    const clearBtn = shadow.querySelector('[data-act="clear"]')
    statusEl = shadow.querySelector('.status')
    inputEl = search

    label.textContent = t('manageUsersFilterLabel', '用户列表筛选')
    search.placeholder = t('manageUsersFilterPlaceholder', '在已显示的用户中筛选…')
    searchBtn.textContent = t('manageUsersFilterButton', '检索')
    clearBtn.textContent = t('manageUsersFilterClear', '清除')
    statusEl.textContent = t(
      'manageUsersFilterHint',
      '仅筛选本页已加载且你可见的行，不会请求 Salesforce 或绕过权限'
    )

    const doSearch = () => runFilter(search.value)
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
      }
    })

    const mount = () => {
      if (!document.documentElement || document.getElementById(MANAGE_USERS_HOST_ID)) return
      document.documentElement.appendChild(host)
    }
    if (document.documentElement) mount()
    else document.addEventListener('DOMContentLoaded', mount, { once: true })

    barHost = host
  }

  function syncRoute() {
    if (!isTop) return
    if (!isSalesforceHost(location.hostname)) return
    const path = currentPath()
    if (path === lastPath && barHost && document.getElementById(MANAGE_USERS_HOST_ID)) {
      return
    }
    lastPath = path
    if (isManageUsersPath(path)) ensureBar()
    else if (barHost) removeBar()
  }

  // 子帧：只负责收消息做本地筛选；顶层额外做路由挂卸
  if (isTop) {
    syncRoute()
    setInterval(syncRoute, 800)
    document.addEventListener('DOMContentLoaded', syncRoute, { once: true })
    window.addEventListener('popstate', syncRoute)
  }
})()
