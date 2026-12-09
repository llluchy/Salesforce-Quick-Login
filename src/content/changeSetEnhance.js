/**
 * 出站变更集 Setup：浮动助手条 + 添加页跨页勾选保留 / 关键字筛选 / 一次提交。
 * 顶层挂条；子帧（及纯经典顶层）负责读勾选、过滤、注入隐藏域并点官方「添加到变更集」。
 */
import {
  CHANGE_SET_HOST_ID,
  CHANGE_SET_MSG_SOURCE,
  applyMemberRowFilter,
  applySavedSelectionToPage,
  buildChangeSetMessage,
  collectChangeSetMembers,
  isChangeSetAddPage,
  isChangeSetMessage,
  isSalesforceHost,
  mergeMemberSelections,
  readCheckedMembers,
  selectMatchingMembers,
  shouldMutateChangeSetDocument,
  shouldShowChangeSetAssistant,
  trySubmitSelectedMembers
} from '../utils/changeSetEnhance.js'
import {
  normalizeExtensionMessageError,
  sendExtensionMessage
} from '../utils/extensionMessaging.js'

;(function changeSetEnhance() {
  'use strict'

  if (window.__sfChangeSetEnhanceInjected) return
  window.__sfChangeSetEnhanceInjected = true

  const isTop = window === window.top
  const SEARCH_DEBOUNCE_MS = 320
  const ROUTE_POLL_MS = 800
  const SELECTION_SYNC_MS = 500

  let lastPath = ''
  let panelHost = null
  let statusEl = null
  let inputEl = null
  let countEl = null
  let panelOpen = false
  let debounceTimer = null
  let selectionTimer = null

  /** @type {{ value: string, label: string, name: string }[]} */
  let selectedMembers = []
  let lastQuery = ''
  let pageIsAdd = false
  let suppressNotifyUntil = 0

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

  function currentHref() {
    try {
      return String(location.href || '')
    } catch {
      return ''
    }
  }

  function sendMsg(payload) {
    return sendExtensionMessage(payload)
  }

  function errorText(res) {
    const err = normalizeExtensionMessageError(res?.error || res?.reason || '')
    if (err === 'need-login') return t('paymentNeedLogin')
    if (err === 'need-payment') return t('paymentNeedPayment')
    if (err === 'blocked') return t('paymentBlocked')
    if (err === 'channel') return t('changeSetMessageChannelError')
    return t('changeSetAssistFailed', [err || 'unknown'])
  }

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text || ''
  }

  function setCountLabel() {
    if (!countEl) return
    countEl.textContent = t('changeSetSelectedCount', [String(selectedMembers.length)])
  }

  function canMutateHere() {
    return shouldMutateChangeSetDocument(isTop, currentHref() || currentPath())
  }

  function detectAddPage() {
    return isChangeSetAddPage(currentHref()) || isChangeSetAddPage(currentPath())
  }

  function relayToChildFrames(message) {
    const frames = document.querySelectorAll('iframe')
    for (const frame of frames) {
      try {
        frame.contentWindow?.postMessage(message, '*')
      } catch {
        /* ignore */
      }
    }
  }

  function postToTop(message) {
    try {
      if (!isTop && window.top) window.top.postMessage(message, '*')
    } catch {
      /* ignore */
    }
  }

  function broadcast(message) {
    if (isTop) {
      relayToChildFrames(message)
      onLocalMessage(message)
      return
    }
    postToTop(message)
  }

  function updateSelected(members, { replace = false, removeValues = [] } = {}) {
    selectedMembers = replace
      ? mergeMemberSelections([], members)
      : mergeMemberSelections(selectedMembers, members, { removeValues })
    setCountLabel()
  }

  function assistantActive() {
    return shouldShowChangeSetAssistant(currentPath()) || shouldShowChangeSetAssistant(currentHref())
  }

  function syncSelectionDown() {
    // 离开出站 Change Set 路由后禁止向任意帧回推勾选
    if (isTop && !assistantActive()) return
    const msg = buildChangeSetMessage('syncSelection', {
      members: selectedMembers,
      query: lastQuery
    })
    relayToChildFrames(msg)
    if (canMutateHere()) onSyncSelection(msg)
  }

  function onSyncSelection(data) {
    if (!canMutateHere()) return
    suppressNotifyUntil = Date.now() + 700
    if (Array.isArray(data.members)) {
      // 子帧只应用勾选；顶层 selectedMembers 仍是真相源
      applySavedSelectionToPage(
        document.documentElement || document.body,
        data.members.map((m) => m.value)
      )
    }
    if (typeof data.query === 'string') {
      applyMemberRowFilter(document.documentElement || document.body, data.query)
    }
  }

  function reportPageState(opts = {}) {
    if (!canMutateHere()) return
    const root = document.documentElement || document.body
    if (!root) return
    const { members: pageMembers } = collectChangeSetMembers(root)
    const checked = readCheckedMembers(root)
    const payload = buildChangeSetMessage('pageState', {
      isAddPage: detectAddPage(),
      checked,
      pageValues: pageMembers.map((m) => m.value),
      userChange: !!opts.userChange,
      href: currentHref()
    })
    if (isTop) onPageState(payload)
    else postToTop(payload)
  }

  function onPageState(data) {
    if (!isTop) return
    // 非出站 Change Set 页忽略子帧上报，避免 Setup 全站回推勾选
    if (!assistantActive()) return
    if (data.isAddPage) pageIsAdd = true
    const checked = Array.isArray(data.checked) ? data.checked : []
    const pageValues = Array.isArray(data.pageValues) ? data.pageValues : []
    // 仅在用户改勾选时按本页差分删除；Mutation/翻页上报只合并已勾并回推，避免未回填前误删
    if (data.userChange) {
      const checkedKeys = new Set(checked.map((m) => String(m?.value || '')))
      const removeValues = pageValues.filter((v) => v && !checkedKeys.has(v))
      updateSelected(checked, { removeValues })
    } else if (checked.length) {
      updateSelected(checked)
    }
    syncSelectionDown()
    refreshHint()
  }

  function refreshHint() {
    if (!statusEl) return
    if (!pageIsAdd && !detectAddPage()) {
      setStatus(t('changeSetAssistantHintList'))
      return
    }
    if (!selectedMembers.length) {
      setStatus(t('changeSetAssistantHintAdd'))
      return
    }
    setStatus(t('changeSetSelectedReady', [String(selectedMembers.length)]))
  }

  function applySearchLocal(query) {
    if (!canMutateHere()) return { matched: 0, hidden: 0, total: 0 }
    const root = document.documentElement || document.body
    return applyMemberRowFilter(root, query)
  }

  function runSearch(query) {
    lastQuery = String(query || '').trim()
    const msg = buildChangeSetMessage('applySearch', { query: lastQuery })
    if (isTop) {
      relayToChildFrames(msg)
      if (canMutateHere()) {
        const stats = applySearchLocal(lastQuery)
        if (!lastQuery) setStatus(t('changeSetSearchCleared'))
        else if (stats.total <= 0) setStatus(t('changeSetNoRows'))
        else setStatus(t('changeSetSearchMatched', [String(stats.matched), String(stats.total)]))
      } else if (!lastQuery) {
        setStatus(t('changeSetSearchCleared'))
      } else {
        setStatus(t('changeSetSearchSent'))
      }
      return
    }
    const stats = applySearchLocal(lastQuery)
    postToTop(
      buildChangeSetMessage('searchResult', {
        matched: stats.matched,
        total: stats.total,
        query: lastQuery
      })
    )
  }

  function scheduleSearch(query) {
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      runSearch(query)
    }, SEARCH_DEBOUNCE_MS)
  }

  function selectMatches() {
    const msg = buildChangeSetMessage('selectMatches', { query: lastQuery })
    if (isTop) {
      relayToChildFrames(msg)
      if (canMutateHere()) {
        suppressNotifyUntil = Date.now() + 700
        const picked = selectMatchingMembers(document.documentElement || document.body, lastQuery)
        updateSelected(picked)
        setStatus(t('changeSetSelectMatched', [String(picked.length)]))
        syncSelectionDown()
      } else {
        setStatus(t('changeSetSelectSent'))
      }
      return
    }
    if (!canMutateHere()) return
    suppressNotifyUntil = Date.now() + 700
    const picked = selectMatchingMembers(document.documentElement || document.body, lastQuery)
    postToTop(buildChangeSetMessage('membersSelected', { members: picked }))
  }

  function clearSelection() {
    selectedMembers = []
    setCountLabel()
    const msg = buildChangeSetMessage('clearSelection')
    if (isTop) {
      relayToChildFrames(msg)
      if (canMutateHere()) clearLocalChecks()
      setStatus(t('changeSetSelectionCleared'))
      return
    }
    clearLocalChecks()
  }

  function clearLocalChecks() {
    if (!canMutateHere()) return
    const root = document.documentElement || document.body
    const { checkboxes } = collectChangeSetMembers(root)
    for (const cb of checkboxes) {
      if (!cb?.checked) continue
      try {
        cb.checked = false
        cb.dispatchEvent?.(new Event('change', { bubbles: true }))
      } catch {
        /* ignore */
      }
    }
    applyMemberRowFilter(root, '')
  }

  async function addSelected() {
    if (!isTop) return
    if (!selectedMembers.length) {
      setStatus(t('changeSetNothingSelected'))
      return
    }
    setStatus(t('changeSetAdding'))
    const gate = await sendMsg({ action: 'sfChangeSetAssistGate' })
    if (!gate?.success) {
      setStatus(errorText(gate))
      return
    }
    const msg = buildChangeSetMessage('submitSelected', { members: selectedMembers })
    relayToChildFrames(msg)
    if (canMutateHere()) {
      const result = trySubmitSelectedMembers(
        document.documentElement || document.body,
        selectedMembers
      )
      handleSubmitResult(result)
      return
    }
    // 等待子帧回报；超时则提示手点
    const pendingLabel = t('changeSetAdding')
    setTimeout(() => {
      if (statusEl && statusEl.textContent === pendingLabel) {
        setStatus(t('changeSetAddFallback'))
      }
    }, 1800)
  }

  function handleSubmitResult(result) {
    if (!result) {
      setStatus(t('changeSetAddFallback'))
      return
    }
    if (result.ok) {
      setStatus(
        t('changeSetAddTriggered', [String(result.selectedCount), String(result.injected)])
      )
      return
    }
    if (result.reason === 'empty') {
      setStatus(t('changeSetNothingSelected'))
      return
    }
    setStatus(t('changeSetAddFallback'))
  }

  function onLocalMessage(data) {
    if (!isChangeSetMessage(data)) return
    switch (data.action) {
      case 'syncSelection':
        onSyncSelection(data)
        break
      case 'applySearch':
        if (canMutateHere()) applySearchLocal(data.query || '')
        break
      case 'selectMatches':
        if (canMutateHere()) {
          suppressNotifyUntil = Date.now() + 700
          const picked = selectMatchingMembers(
            document.documentElement || document.body,
            data.query || ''
          )
          postToTop(buildChangeSetMessage('membersSelected', { members: picked }))
        }
        break
      case 'clearSelection':
        suppressNotifyUntil = Date.now() + 700
        clearLocalChecks()
        break
      case 'submitSelected':
        if (canMutateHere()) {
          suppressNotifyUntil = Date.now() + 700
          const result = trySubmitSelectedMembers(
            document.documentElement || document.body,
            Array.isArray(data.members) ? data.members : []
          )
          postToTop(buildChangeSetMessage('submitResult', { result }))
        }
        break
      case 'pageState':
        onPageState(data)
        break
      case 'membersSelected':
        if (isTop && assistantActive() && Array.isArray(data.members)) {
          updateSelected(data.members)
          setStatus(t('changeSetSelectMatched', [String(data.members.length)]))
          syncSelectionDown()
        }
        break
      case 'searchResult':
        if (isTop) {
          if (!data.query) setStatus(t('changeSetSearchCleared'))
          else if (!data.total) setStatus(t('changeSetNoRows'))
          else setStatus(t('changeSetSearchMatched', [String(data.matched), String(data.total)]))
        }
        break
      case 'submitResult':
        if (isTop) handleSubmitResult(data.result)
        break
      default:
        break
    }
  }

  let checkboxWatchStarted = false
  let checkboxMutationObserver = null
  let checkboxChangeHandler = null

  function stopCheckboxWatch() {
    checkboxWatchStarted = false
    if (selectionTimer) {
      clearTimeout(selectionTimer)
      selectionTimer = null
    }
    if (checkboxMutationObserver) {
      try {
        checkboxMutationObserver.disconnect()
      } catch {
        /* ignore */
      }
      checkboxMutationObserver = null
    }
    if (checkboxChangeHandler) {
      try {
        document.removeEventListener('change', checkboxChangeHandler, true)
      } catch {
        /* ignore */
      }
      checkboxChangeHandler = null
    }
  }

  function watchCheckboxChanges() {
    if (!canMutateHere()) {
      stopCheckboxWatch()
      return
    }
    if (checkboxWatchStarted) return
    const root = document.documentElement || document.body
    if (!root || typeof MutationObserver !== 'function') return
    checkboxWatchStarted = true
    const notify = (userChange) => {
      if (!canMutateHere()) return
      if (Date.now() < suppressNotifyUntil) return
      if (selectionTimer) clearTimeout(selectionTimer)
      selectionTimer = setTimeout(() => {
        selectionTimer = null
        if (!canMutateHere()) return
        if (Date.now() < suppressNotifyUntil) return
        pageIsAdd = detectAddPage()
        reportPageState({ userChange: !!userChange })
      }, SELECTION_SYNC_MS)
    }
    checkboxChangeHandler = (e) => {
      const tEl = e.target
      if (tEl && tEl.tagName === 'INPUT' && String(tEl.type || '').toLowerCase() === 'checkbox') {
        notify(true)
      }
    }
    document.addEventListener('change', checkboxChangeHandler, true)
    try {
      checkboxMutationObserver = new MutationObserver(() => notify(false))
      checkboxMutationObserver.observe(root, { childList: true, subtree: true })
    } catch {
      checkboxMutationObserver = null
    }
    // 初次：先向顶层要汇总勾选，再上报
    setTimeout(() => {
      if (!canMutateHere()) return
      if (!isTop) postToTop(buildChangeSetMessage('requestSelection'))
      notify(false)
    }, 300)
  }

  function setPanelOpen(open) {
    panelOpen = !!open
    if (!panelHost || !panelHost.shadowRoot) return
    const root = panelHost.shadowRoot
    const shell = root.querySelector('.shell')
    const toggle = root.querySelector('[data-act="toggle"]')
    if (shell) shell.dataset.open = panelOpen ? '1' : '0'
    if (toggle) {
      const label = panelOpen ? t('changeSetFilterClose') : t('changeSetFilterOpen')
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
      (panelHost && panelHost.id === CHANGE_SET_HOST_ID && panelHost) ||
      document.getElementById(CHANGE_SET_HOST_ID)
    if (host && host.id === CHANGE_SET_HOST_ID) {
      try {
        host.remove()
      } catch {
        /* ignore */
      }
    }
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = null
    panelHost = null
    statusEl = null
    inputEl = null
    countEl = null
    panelOpen = false
  }

  function wirePanel(shadow) {
    const toggle = shadow.querySelector('[data-act="toggle"]')
    const closeBtn = shadow.querySelector('[data-act="close"]')
    const search = shadow.querySelector('.search')
    const searchBtn = shadow.querySelector('[data-act="search"]')
    const selectBtn = shadow.querySelector('[data-act="select"]')
    const addBtn = shadow.querySelector('[data-act="add"]')
    const clearBtn = shadow.querySelector('[data-act="clear"]')
    const label = shadow.querySelector('.label')
    statusEl = shadow.querySelector('.status')
    countEl = shadow.querySelector('.count')
    inputEl = search

    label.textContent = t('changeSetFilterLabel')
    search.placeholder = t('changeSetFilterPlaceholder')
    search.setAttribute('aria-label', t('changeSetFilterLabel'))
    searchBtn.textContent = t('changeSetFilterButton')
    selectBtn.textContent = t('changeSetSelectMatches')
    addBtn.textContent = t('changeSetAddSelected')
    clearBtn.textContent = t('changeSetFilterClear')
    closeBtn.textContent = t('changeSetFilterClose')
    closeBtn.setAttribute('aria-label', t('changeSetFilterClose'))
    toggle.textContent = t('changeSetFilterToggle')
    toggle.setAttribute('aria-controls', 'sf-ql-cs-panel')
    setCountLabel()
    refreshHint()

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
    selectBtn.addEventListener('click', (e) => {
      stop(e)
      lastQuery = String(search.value || '').trim()
      selectMatches()
    })
    addBtn.addEventListener('click', (e) => {
      stop(e)
      addSelected()
    })
    clearBtn.addEventListener('click', (e) => {
      stop(e)
      search.value = ''
      lastQuery = ''
      clearSelection()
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
    if (!shouldShowChangeSetAssistant(currentPath())) {
      if (panelHost) removePanel()
      return
    }

    const existing = document.getElementById(CHANGE_SET_HOST_ID)
    if (existing) {
      panelHost = existing
      existing.style.top = '220px'
      existing.style.right = '48px'
      existing.style.left = 'auto'
      if (!existing.shadowRoot) return
      const root = existing.shadowRoot
      statusEl = root.querySelector('.status')
      inputEl = root.querySelector('.search')
      countEl = root.querySelector('.count')
      const shell = root.querySelector('.shell')
      if (shell) shell.style.alignItems = 'flex-end'
      panelOpen = !!(shell && shell.dataset.open === '1')
      setCountLabel()
      return
    }

    const host = document.createElement('div')
    host.id = CHANGE_SET_HOST_ID
    host.setAttribute('data-sf-ql', 'change-set-float')
    host.style.cssText = [
      'all: initial',
      'position: fixed',
      'top: 220px',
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
          border: 1px solid #0f766e;
          background: #0f766e;
          color: #fff;
          font-size: 12px;
          font-weight: 700;
          letter-spacing: 0.02em;
          cursor: pointer;
          box-shadow: 0 6px 16px rgba(15, 118, 110, 0.28);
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
          min-width: min(440px, 88vw);
          max-width: min(540px, 92vw);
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
        .search:focus { border-color: #0f766e; box-shadow: 0 0 0 2px rgba(15, 118, 110, 0.18); }
        .btn {
          height: 32px;
          padding: 0 12px;
          border-radius: 8px;
          border: 1px solid #0f766e;
          background: #0f766e;
          color: #fff;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
        }
        .btn.secondary {
          background: #fff;
          color: #0f766e;
        }
        .btn:hover { filter: brightness(1.03); }
        .count {
          flex: 1 1 100%;
          font-size: 12px;
          font-weight: 600;
          color: #0f766e;
        }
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
        <div class="panel" id="sf-ql-cs-panel" part="panel" role="dialog" aria-modal="false">
          <div class="header">
            <span class="label"></span>
            <button type="button" class="close" data-act="close"></button>
          </div>
          <input class="search" type="search" autocomplete="off" spellcheck="false" />
          <button type="button" class="btn primary" data-act="search"></button>
          <button type="button" class="btn secondary" data-act="select"></button>
          <button type="button" class="btn primary" data-act="add"></button>
          <button type="button" class="btn secondary" data-act="clear"></button>
          <div class="count" aria-live="polite"></div>
          <div class="status" aria-live="polite"></div>
        </div>
      </div>
    `

    wirePanel(shadow)

    const mount = () => {
      if (!document.documentElement || document.getElementById(CHANGE_SET_HOST_ID)) return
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
    if (path === lastPath && panelHost && document.getElementById(CHANGE_SET_HOST_ID)) {
      return
    }
    lastPath = path
    if (shouldShowChangeSetAssistant(path)) {
      pageIsAdd = detectAddPage()
      ensurePanel()
      if (canMutateHere()) watchCheckboxChanges()
      else stopCheckboxWatch()
      // 向子帧要状态（仅添加页子帧会响应 mutate）
      relayToChildFrames(buildChangeSetMessage('requestPageState'))
    } else {
      // 离开出站 Change Set：卸条、清空选择、停观察、禁止再回推
      if (panelHost) removePanel()
      selectedMembers = []
      lastQuery = ''
      pageIsAdd = false
      stopCheckboxWatch()
    }
  }

  window.addEventListener('message', (event) => {
    const data = event.data
    if (!isChangeSetMessage(data)) return
    if (data.action === 'requestPageState') {
      if (canMutateHere()) reportPageState({ userChange: false })
      return
    }
    if (data.action === 'requestSelection' && isTop) {
      if (assistantActive()) syncSelectionDown()
      return
    }
    onLocalMessage(data)
  })

  if (isTop) {
    syncRoute()
    setInterval(syncRoute, ROUTE_POLL_MS)
    document.addEventListener('DOMContentLoaded', syncRoute, { once: true })
    window.addEventListener('popstate', syncRoute)
    if (canMutateHere()) watchCheckboxChanges()
  } else if (canMutateHere()) {
    // 子帧：仅添加组件白名单页才观察/上报/回推勾选
    watchCheckboxChanges()
    setTimeout(reportPageState, 400)
  }
})()
