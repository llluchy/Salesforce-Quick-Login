/**
 * ManageUsers Setup：全组织融合检索 + 官方列表按 User Id 筛选。
 * SOQL 只在 background 由关键字拼出；content 用命中 Id 隐藏官方非命中行，保留行上操作。
 */

export const MANAGE_USERS_MSG_SOURCE = 'sf-ql-manage-users'
export const MANAGE_USERS_HOST_ID = 'sf-ql-manage-users-float'
export const MANAGE_USERS_ROW_FLAG = 'data-sf-ql-mu-filter'
export const TOOL_FLOAT_RAIL_HOST_ID = 'sf-ql-tool-float-rail'
export const OBJECT_SEARCH_MODAL_HOST_ID = 'sf-ql-object-search-modal'

export const USER_SEARCH_LIMIT = 200
export const USER_SEARCH_MAX_TOKENS = 6

/** 融合检索字段：每个关键字在这些字段任一命中即可 */
export const USER_SEARCH_FIELDS = [
  'Name',
  'Username',
  'Email',
  'Alias',
  'CommunityNickname',
  'Title',
  'Department',
  'CompanyName',
  'EmployeeNumber',
  'FederationIdentifier',
  'Profile.Name',
  'UserRole.Name'
]

const USER_SELECT_FIELDS = [
  'Id',
  'Name',
  'Username',
  'Email',
  'Alias',
  'IsActive',
  'Title',
  'Department',
  'Profile.Name',
  'UserRole.Name'
]

const USER_ID_RE = /^005[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/
const USER_ID_IN_TEXT_RE = /005[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?/g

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

/** Setup 域（*.my.salesforce-setup.com）的 API 会话在对应 my.salesforce.com 上 */
export function toUserSearchApiHost(hostname) {
  return String(hostname ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.salesforce-setup\.com$/, '.salesforce.com')
}

/** 空白分词、去重（不区分大小写），最多 USER_SEARCH_MAX_TOKENS 个 */
export function tokenizeUserQuery(query) {
  const parts = String(query ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  const seen = new Set()
  const out = []
  for (const p of parts) {
    const key = p.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(p)
    if (out.length >= USER_SEARCH_MAX_TOKENS) break
  }
  return out
}

/** SOQL 字符串字面量 + LIKE 通配转义 */
export function escapeSoqlLike(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
}

export function isUserId(token) {
  return USER_ID_RE.test(String(token ?? ''))
}

/**
 * 15 位前缀用于匹配（忽略 18 位校验段大小写差异）。
 * @returns {string}
 */
export function normalizeUserIdKey(id) {
  const s = String(id ?? '').trim()
  if (s.length < 15) return s.toLowerCase()
  return s.slice(0, 15).toLowerCase()
}

/**
 * 每个关键字：任一字段 LIKE %kw% 即命中；多个关键字之间 AND。
 * 不过滤 IsActive，含停用用户。空查询返回 ''。
 */
export function buildUserSearchSoql(query, { limit = USER_SEARCH_LIMIT } = {}) {
  const tokens = tokenizeUserQuery(query)
  if (!tokens.length) return ''
  const groups = tokens.map((token) => {
    const like = `'%${escapeSoqlLike(token)}%'`
    const ors = USER_SEARCH_FIELDS.map((f) => `${f} LIKE ${like}`)
    if (isUserId(token)) ors.push(`Id = '${token}'`)
    return `(${ors.join(' OR ')})`
  })
  const n = Math.max(1, Math.min(Number(limit) || USER_SEARCH_LIMIT, 2000))
  return (
    `SELECT ${USER_SELECT_FIELDS.join(', ')} FROM User` +
    ` WHERE ${groups.join(' AND ')}` +
    ` ORDER BY Name ASC LIMIT ${n + 1}`
  )
}

/** REST query 结果 → 规范化记录；启用用户排前，同组保持原顺序 */
export function normalizeUserRecords(records, { limit = USER_SEARCH_LIMIT } = {}) {
  const list = Array.isArray(records) ? records : []
  const users = list
    .filter((r) => r && r.Id)
    .map((r) => ({
      id: String(r.Id),
      name: r.Name || '',
      username: r.Username || '',
      email: r.Email || '',
      alias: r.Alias || '',
      isActive: r.IsActive !== false,
      title: r.Title || '',
      department: r.Department || '',
      profile: r.Profile?.Name || '',
      role: r.UserRole?.Name || ''
    }))
  const truncated = users.length > limit
  const kept = users.slice(0, limit)
  const active = kept.filter((u) => u.isActive)
  const inactive = kept.filter((u) => !u.isActive)
  return { users: [...active, ...inactive], truncated }
}

/** 命中用户 → Id key 集合（15 位小写） */
export function userIdsToKeySet(users) {
  const set = new Set()
  const list = Array.isArray(users) ? users : []
  for (const u of list) {
    const id = u && (u.id || u.Id)
    if (!id) continue
    const key = normalizeUserIdKey(id)
    if (key) set.add(key)
  }
  return set
}

/** Setup 内打开用户详情（经典详情页嵌在 Lightning Setup 中） */
export function buildUserDetailPath(userId) {
  const id = String(userId ?? '')
  if (!/^[a-zA-Z0-9]{15,18}$/.test(id)) return ''
  const address = encodeURIComponent(`/${id}?noredirect=1&isUserEntityOverride=1`)
  return `/lightning/setup/ManageUsers/page?address=${address}`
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
 * 从行内链接 / data-* 提取 User Id（005…）。
 * @param {Element} row
 * @returns {string} 原始 Id 或 ''
 */
export function extractUserIdFromRow(row) {
  if (!row || row.nodeType !== 1) return ''

  const attrNames = [
    'data-row-key-value',
    'data-recordid',
    'data-record-id',
    'data-id',
    'data-seid',
    'id'
  ]
  for (const name of attrNames) {
    try {
      const v = row.getAttribute?.(name)
      if (v && isUserId(v)) return v
    } catch {
      /* ignore */
    }
  }

  try {
    const withAttr = row.querySelector?.(
      '[data-row-key-value],[data-recordid],[data-record-id],[data-id],[data-seid]'
    )
    if (withAttr) {
      for (const name of attrNames) {
        const v = withAttr.getAttribute?.(name)
        if (v && isUserId(v)) return v
      }
    }
  } catch {
    /* ignore */
  }

  const hrefs = []
  try {
    const anchors = row.querySelectorAll?.('a[href]') || []
    for (const a of anchors) {
      const href = a.getAttribute('href') || ''
      if (href) hrefs.push(href)
    }
  } catch {
    /* ignore */
  }

  for (const href of hrefs) {
    const m = String(href).match(/\/(005[a-zA-Z0-9]{12,15})\b/)
    if (m && isUserId(m[1])) return m[1]
  }

  try {
    const text = row.innerHTML || row.textContent || ''
    USER_ID_IN_TEXT_RE.lastIndex = 0
    const m = String(text).match(USER_ID_IN_TEXT_RE)
    if (m) {
      for (const cand of m) {
        if (isUserId(cand)) return cand
      }
    }
  } catch {
    /* ignore */
  }

  return ''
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
 * 按命中 Id 集合显示/隐藏官方行；allowedKeys === null 表示清除筛选。
 * 无法解析 Id 的行：筛选激活时保留显示（避免误伤非用户行）。
 * @param {HTMLTableRowElement[]} rows
 * @param {Set<string>|null} allowedKeys normalizeUserIdKey 集合；null = 清除
 * @returns {{ matched: number, hidden: number, total: number, unknown: number }}
 */
export function applyRowVisibilityByIds(rows, allowedKeys) {
  const list = Array.isArray(rows) ? rows : []
  const filtering = allowedKeys instanceof Set
  let matched = 0
  let hidden = 0
  let unknown = 0

  for (const row of list) {
    if (!row || !row.style) continue
    if (!filtering) {
      if (row.getAttribute?.(MANAGE_USERS_ROW_FLAG) === '1') {
        row.style.removeProperty('display')
        row.removeAttribute(MANAGE_USERS_ROW_FLAG)
      }
      matched += 1
      continue
    }

    const rawId = extractUserIdFromRow(row)
    if (!rawId) {
      unknown += 1
      // 无 Id：不隐藏，避免误伤操作列/分组行
      if (row.getAttribute?.(MANAGE_USERS_ROW_FLAG) === '1') {
        row.style.removeProperty('display')
        row.removeAttribute(MANAGE_USERS_ROW_FLAG)
      }
      continue
    }

    const key = normalizeUserIdKey(rawId)
    const show = allowedKeys.has(key)
    if (show) {
      matched += 1
      if (row.getAttribute?.(MANAGE_USERS_ROW_FLAG) === '1') {
        row.style.removeProperty('display')
        row.removeAttribute(MANAGE_USERS_ROW_FLAG)
      }
    } else {
      hidden += 1
      row.style.display = 'none'
      row.setAttribute?.(MANAGE_USERS_ROW_FLAG, '1')
    }
  }

  return { matched, hidden, total: list.length, unknown }
}

export function clearRowVisibility(rows) {
  return applyRowVisibilityByIds(rows, null)
}

/**
 * @param {{ ids: string[]|null, requestId?: string }} opts
 * ids === null → 清除筛选
 */
export function buildIdFilterMessage({ ids, requestId } = {}) {
  return {
    source: MANAGE_USERS_MSG_SOURCE,
    action: 'filterByIds',
    ids: ids == null ? null : (Array.isArray(ids) ? ids.map(String) : []),
    requestId: requestId || `${Date.now()}`
  }
}

export function buildFilterResultMessage({ requestId, matched, hidden, total, unknown, frameHref }) {
  return {
    source: MANAGE_USERS_MSG_SOURCE,
    action: 'filterResult',
    requestId,
    matched: matched || 0,
    hidden: hidden || 0,
    total: total || 0,
    unknown: unknown || 0,
    frameHref: frameHref || ''
  }
}

export function isManageUsersIdFilterMessage(data) {
  return !!(data && data.source === MANAGE_USERS_MSG_SOURCE && data.action === 'filterByIds')
}

export function isManageUsersFilterResultMessage(data) {
  return !!(data && data.source === MANAGE_USERS_MSG_SOURCE && data.action === 'filterResult')
}
