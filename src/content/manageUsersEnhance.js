/**
 * ManageUsers Setup：可开关浮动检索面板，经 background 用当前 Org 会话查全量 User。
 * 只在顶层帧挂 Shadow 宿主，不改官方 DOM；关键字由 background 拼 SOQL，sid 不回到页面。
 */
import {
  MANAGE_USERS_HOST_ID,
  buildUserDetailPath,
  isManageUsersPath,
  isSalesforceHost
} from '../utils/manageUsersEnhance.js'

;(function manageUsersEnhance() {
  'use strict'

  if (window !== window.top) return
  if (window.__sfManageUsersEnhanceInjected) return
  window.__sfManageUsersEnhanceInjected = true

  const SEARCH_DEBOUNCE_MS = 400

  let lastPath = ''
  let panelHost = null
  let statusEl = null
  let resultsEl = null
  let inputEl = null
  let panelOpen = false
  let searchSeq = 0
  let debounceTimer = null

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

  function clearResults() {
    if (resultsEl) resultsEl.replaceChildren()
  }

  function renderUsers(users) {
    if (!resultsEl) return
    const frag = document.createDocumentFragment()
    for (const u of users) {
      const li = document.createElement('li')
      li.className = 'item'

      const top = document.createElement('div')
      top.className = 'line1'
      const href = buildUserDetailPath(u.id)
      const name = document.createElement(href ? 'a' : 'span')
      name.className = 'name'
      name.textContent = u.name || u.username || u.id
      if (href) {
        name.href = href
        name.target = '_top'
      }
      top.appendChild(name)
      if (!u.isActive) {
        const badge = document.createElement('span')
        badge.className = 'badge'
        badge.textContent = t('manageUsersSearchInactive')
        top.appendChild(badge)
      }
      li.appendChild(top)

      const line2 = [u.username, u.email && u.email !== u.username ? u.email : '', u.alias]
        .filter(Boolean)
        .join(' · ')
      if (line2) {
        const el = document.createElement('div')
        el.className = 'meta'
        el.textContent = line2
        li.appendChild(el)
      }
      const line3 = [u.profile, u.role, u.title, u.department].filter(Boolean).join(' · ')
      if (line3) {
        const el = document.createElement('div')
        el.className = 'meta sub'
        el.textContent = line3
        li.appendChild(el)
      }
      frag.appendChild(li)
    }
    resultsEl.replaceChildren(frag)
  }

  async function runSearch(query) {
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    const seq = ++searchSeq
    const q = String(query || '').trim()
    if (!q) {
      clearResults()
      setStatus('')
      return
    }
    setStatus(t('manageUsersSearchLoading'))
    const res = await sendMsg({ action: 'sfSearchUsers', hostname: location.hostname, query: q })
    if (seq !== searchSeq) return
    if (!res?.success) {
      clearResults()
      setStatus(errorText(res))
      return
    }
    const users = Array.isArray(res.users) ? res.users : []
    renderUsers(users)
    if (!users.length) {
      setStatus(t('manageUsersSearchNoMatch'))
    } else if (res.truncated) {
      setStatus(t('manageUsersSearchTruncated', [String(users.length)]))
    } else {
      setStatus(t('manageUsersSearchCount', [String(users.length)]))
    }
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
    // 只卸本功能宿主，绝不碰通用浮动栏 / 其它 sf-ql 节点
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
    panelHost = null
    statusEl = null
    resultsEl = null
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
    resultsEl = shadow.querySelector('.results')
    inputEl = search

    label.textContent = t('manageUsersFilterLabel')
    search.placeholder = t('manageUsersFilterPlaceholder')
    search.setAttribute('aria-label', t('manageUsersFilterLabel'))
    searchBtn.textContent = t('manageUsersFilterButton')
    clearBtn.textContent = t('manageUsersFilterClear')
    closeBtn.textContent = t('manageUsersFilterClose')
    closeBtn.setAttribute('aria-label', t('manageUsersFilterClose'))
    resultsEl.setAttribute('aria-label', t('manageUsersFilterLabel'))
    toggle.textContent = t('manageUsersFilterToggle')
    toggle.setAttribute('aria-controls', 'sf-ql-mu-panel')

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
    if (!isSalesforceHost(location.hostname)) return
    if (!isManageUsersPath(currentPath())) {
      if (panelHost) removePanel()
      return
    }

    const existing = document.getElementById(MANAGE_USERS_HOST_ID)
    if (existing) {
      panelHost = existing
      if (!existing.shadowRoot) return
      const root = existing.shadowRoot
      statusEl = root.querySelector('.status')
      resultsEl = root.querySelector('.results')
      inputEl = root.querySelector('.search')
      const shell = root.querySelector('.shell')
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
          width: min(460px, 88vw);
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
        }
        .status:empty { display: none; }
        .results {
          flex: 1 1 100%;
          list-style: none;
          margin: 0;
          padding: 0;
          max-height: min(420px, 55vh);
          overflow-y: auto;
          border-top: 1px solid #e2e8f0;
        }
        .results:empty { display: none; }
        .item {
          padding: 8px 2px;
          border-bottom: 1px solid #f1f5f9;
        }
        .item:last-child { border-bottom: none; }
        .line1 {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .name {
          font-size: 13px;
          font-weight: 600;
          color: #0b5cab;
          text-decoration: none;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        a.name:hover { text-decoration: underline; }
        .badge {
          flex: none;
          font-size: 11px;
          padding: 1px 6px;
          border-radius: 999px;
          background: #f1f5f9;
          color: #64748b;
          border: 1px solid #e2e8f0;
        }
        .meta {
          font-size: 12px;
          color: #475569;
          margin-top: 2px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .meta.sub { color: #94a3b8; }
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
          <ul class="results"></ul>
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
    if (!isSalesforceHost(location.hostname)) return
    const path = currentPath()
    if (path === lastPath && panelHost && document.getElementById(MANAGE_USERS_HOST_ID)) {
      return
    }
    lastPath = path
    if (isManageUsersPath(path)) ensurePanel()
    else if (panelHost) removePanel()
  }

  syncRoute()
  setInterval(syncRoute, 800)
  document.addEventListener('DOMContentLoaded', syncRoute, { once: true })
  window.addEventListener('popstate', syncRoute)
})()
