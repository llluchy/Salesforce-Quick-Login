/**
 * ManageUsers Setup 页本地筛选：纯函数，供 content script 与单测共用。
 * 只处理已渲染 DOM 文本，不发起网络请求、不读凭证。
 */

export const MANAGE_USERS_MSG_SOURCE = 'sf-ql-manage-users'
export const MANAGE_USERS_HOST_ID = 'sf-ql-manage-users-float'
export const MANAGE_USERS_ROW_FLAG = 'data-sf-ql-mu-filter'
export const TOOL_FLOAT_RAIL_HOST_ID = 'sf-ql-tool-float-rail'
export const OBJECT_SEARCH_MODAL_HOST_ID = 'sf-ql-object-search-modal'

/** 扩展自建表层宿主：筛选时必须跳过，避免误改/触发壳层重建。 */
export function isExtensionOverlayHost(node) {
  if (!node || node.nodeType !== 1) return false
  const id = node.id || ''
  if (
    id === MANAGE_USERS_HOST_ID ||
    id === TOOL_FLOAT_RAIL_HOST_ID ||
    id === OBJECT_SEARCH_MODAL_HOST_ID
  ) {
    return true
  }
  try {
    if (node.getAttribute && node.getAttribute('data-sf-ql')) return true
  } catch {
    /* ignore */
  }
  return false
}

/**
 * 是否在本帧对 document 做行筛选。
 * 顶层 Lightning 壳禁止筛选，以免 SPA 重建摘掉通用浮动栏。
 */
export function shouldFilterDocumentInFrame(isTopFrame) {
  return isTopFrame !== true
}

/** Lightning Setup：/lightning/setup/ManageUsers 及其子路径 */
export function isManageUsersPath(pathname) {
  if (!pathname || typeof pathname !== 'string') return false
  const path = pathname.split('?')[0].split('#')[0]
  return /\/lightning\/setup\/ManageUsers(\/|$)/i.test(path)
}

export function isSalesforceHost(hostname) {
  if (!hostname) return false
  const h = String(hostname).toLowerCase()
  return (
    h.endsWith('.salesforce.com') ||
    h.endsWith('.force.com') ||
    h.endsWith('.cloudforce.com') ||
    h.endsWith('.my.site.com') ||
    h.endsWith('.salesforce-setup.com') ||
    h.endsWith('.visualforce.com') ||
    h === 'salesforce.com' ||
    h === 'force.com'
  )
}

export function normalizeFilterQuery(query) {
  return String(query ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

export function rowMatchesQuery(rowText, query) {
  const q = normalizeFilterQuery(query)
  if (!q) return true
  const text = String(rowText ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
  return text.includes(q)
}

/**
 * 判断 tr 是否像数据行（有 td，且非表头）。
 */
export function isFilterableTableRow(tr) {
  if (!tr || tr.tagName !== 'TR') return false
  if (tr.closest('thead')) return false
  if (tr.querySelector('th') && !tr.querySelector('td')) return false
  const cells = tr.querySelectorAll('td')
  if (cells.length < 2) return false
  const text = (tr.textContent || '').replace(/\s+/g, ' ').trim()
  if (text.length < 2) return false
  return true
}

/**
 * 深度遍历（含 open ShadowRoot）收集可筛选行。
 * 跳过扩展自建 overlay 宿主及其子树，避免误伤浮动栏等。
 * @param {ParentNode} root
 * @returns {HTMLTableRowElement[]}
 */
export function collectFilterableRows(root) {
  const rows = []
  const seen = new Set()

  function visit(node) {
    if (!node || seen.has(node)) return
    if (node.nodeType === 1) {
      seen.add(node)
      if (isExtensionOverlayHost(node)) return
      if (node.tagName === 'TR' && isFilterableTableRow(node)) {
        rows.push(node)
      }
      if (node.shadowRoot) visit(node.shadowRoot)
      const children = node.children
      if (children) {
        for (let i = 0; i < children.length; i++) visit(children[i])
      }
      return
    }
    if (node.nodeType === 11) {
      // DocumentFragment / ShadowRoot
      const children = node.children
      if (children) {
        for (let i = 0; i < children.length; i++) visit(children[i])
      }
    }
  }

  visit(root)
  return rows
}

/**
 * 按查询显示/隐藏行；空查询恢复全部。
 * @returns {{ matched: number, hidden: number, total: number }}
 */
export function applyRowVisibility(rows, query) {
  const list = Array.isArray(rows) ? rows : []
  const q = normalizeFilterQuery(query)
  let matched = 0
  let hidden = 0

  for (const row of list) {
    if (!row || !row.style) continue
    const text = row.textContent || ''
    const show = rowMatchesQuery(text, q)
    if (show) {
      matched += 1
      if (row.getAttribute(MANAGE_USERS_ROW_FLAG) === '1') {
        row.style.removeProperty('display')
        row.removeAttribute(MANAGE_USERS_ROW_FLAG)
      }
    } else {
      hidden += 1
      row.style.display = 'none'
      row.setAttribute(MANAGE_USERS_ROW_FLAG, '1')
    }
  }

  return { matched, hidden, total: list.length }
}

export function clearRowVisibility(rows) {
  return applyRowVisibility(rows, '')
}

export function buildFilterMessage(query, requestId) {
  return {
    source: MANAGE_USERS_MSG_SOURCE,
    action: 'filter',
    query: String(query ?? ''),
    requestId: requestId || `${Date.now()}`
  }
}

export function buildFilterResultMessage({ requestId, matched, hidden, total, frameHref }) {
  return {
    source: MANAGE_USERS_MSG_SOURCE,
    action: 'filterResult',
    requestId,
    matched: matched || 0,
    hidden: hidden || 0,
    total: total || 0,
    frameHref: frameHref || ''
  }
}

export function isManageUsersFilterMessage(data) {
  return !!(data && data.source === MANAGE_USERS_MSG_SOURCE && data.action === 'filter')
}

export function isManageUsersFilterResultMessage(data) {
  return !!(data && data.source === MANAGE_USERS_MSG_SOURCE && data.action === 'filterResult')
}
