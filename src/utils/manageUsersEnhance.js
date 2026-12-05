/**
 * ManageUsers Setup：全组织融合检索 + 在官方表格内用官方行结构展示命中用户。
 * SOQL 只在 background 由关键字拼出；content 克隆官方行并改写 Id/单元格，保留代理登录等入口。
 */

export const MANAGE_USERS_MSG_SOURCE = 'sf-ql-manage-users'
export const MANAGE_USERS_HOST_ID = 'sf-ql-manage-users-float'
export const MANAGE_USERS_ROW_FLAG = 'data-sf-ql-mu-filter'
export const MANAGE_USERS_SYNTH_FLAG = 'data-sf-ql-mu-synth'
export const MANAGE_USERS_ORIG_FLAG = 'data-sf-ql-mu-orig'
export const TOOL_FLOAT_RAIL_HOST_ID = 'sf-ql-tool-float-rail'
export const OBJECT_SEARCH_MODAL_HOST_ID = 'sf-ql-object-search-modal'
export const CHANGE_SET_HOST_ID = 'sf-ql-change-set-float'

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

/** 写入官方列表时尽量覆盖常见列；自定义列无法映射则清空，禁止残留模板用户值 */
const USER_SELECT_FIELDS = [
  'Id',
  'Name',
  'FirstName',
  'LastName',
  'Username',
  'Email',
  'Alias',
  'IsActive',
  'Title',
  'CompanyName',
  'Department',
  'Division',
  'Phone',
  'MobilePhone',
  'EmployeeNumber',
  'FederationIdentifier',
  'CommunityNickname',
  'Profile.Name',
  'UserRole.Name',
  'UserLicense.Name',
  'LastLoginDate',
  'LocaleSidKey',
  'LanguageLocaleKey',
  'TimeZoneSidKey',
  'Manager.Name'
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
    id === OBJECT_SEARCH_MODAL_HOST_ID ||
    id === CHANGE_SET_HOST_ID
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

function formatSfDateTime(value) {
  const s = String(value ?? '').trim()
  if (!s) return ''
  // Salesforce REST 常见 ISO；列表展示取本地可读的日期时间前缀即可
  const m = s.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/)
  if (m) return `${m[1]} ${m[2]}`
  return s
}

/** REST query 结果 → 规范化记录；启用用户排前，同组保持原顺序 */
export function normalizeUserRecords(records, { limit = USER_SEARCH_LIMIT } = {}) {
  const list = Array.isArray(records) ? records : []
  const users = list
    .filter((r) => r && r.Id)
    .map((r) => ({
      id: String(r.Id),
      name: r.Name || '',
      firstName: r.FirstName || '',
      lastName: r.LastName || '',
      username: r.Username || '',
      email: r.Email || '',
      alias: r.Alias || '',
      isActive: r.IsActive !== false,
      title: r.Title || '',
      company: r.CompanyName || '',
      department: r.Department || '',
      division: r.Division || '',
      phone: r.Phone || '',
      mobile: r.MobilePhone || '',
      employeeNumber: r.EmployeeNumber || '',
      federationId: r.FederationIdentifier || '',
      nickname: r.CommunityNickname || '',
      profile: r.Profile?.Name || '',
      role: r.UserRole?.Name || '',
      license: r.UserLicense?.Name || '',
      lastLogin: formatSfDateTime(r.LastLoginDate),
      locale: r.LocaleSidKey || '',
      language: r.LanguageLocaleKey || '',
      timeZone: r.TimeZoneSidKey || '',
      manager: r.Manager?.Name || ''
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

/** 表头文案 → 可填充字段；无法识别返回 ''（自定义列清空，避免残留模板用户数据） */
const HEADER_FIELD_RULES = [
  { field: 'action', re: /^(action|actions|操作|動作|アクション)/i },
  // First/Last 须排在通用 Name 之前
  { field: 'firstName', re: /first\s*name|^名$|^名字$/i },
  { field: 'lastName', re: /last\s*name|^姓$|^姓氏$/i },
  { field: 'name', re: /^(full\s*)?name$|姓名|氏名|^名前$|全名|フルネーム/i },
  { field: 'username', re: /user\s*name|用户名|使用者名稱|ユーザ名|使用者名/i },
  { field: 'email', re: /e-?mail|邮件|郵件|メール|电子邮箱|電子郵件/i },
  { field: 'alias', re: /^alias$|别名|別名/i },
  { field: 'isActive', re: /^(active|activated)$|启用|啟用|有効|有效/i },
  { field: 'title', re: /^title$|职称|職稱|タイトル|职务|職務/i },
  { field: 'company', re: /company|公司|会社|カンパニー|公司名/i },
  { field: 'department', re: /department|部门|部門|部署/i },
  { field: 'division', re: /division|分部|事業部|ディビジョン/i },
  { field: 'profile', re: /profile|简档|設定檔|プロファイル|配置文件/i },
  { field: 'role', re: /^(user\s*)?role$|角色|ロール|役割/i },
  { field: 'license', re: /license|许可|許可|ライセンス/i },
  { field: 'phone', re: /^phone$|电话|電話|電話番号/i },
  { field: 'mobile', re: /mobile|手机|手機|携帯|モバイル/i },
  { field: 'employeeNumber', re: /employee\s*(number|num|no\.?)|员工编号|員工編號|社員番号/i },
  { field: 'federationId', re: /federation|联合标识|聯合識別|フェデレーション/i },
  { field: 'nickname', re: /nick\s*name|社区昵称|コミュニティユーザ名|ニックネーム/i },
  { field: 'lastLogin', re: /last\s*login|上次登录|最后登录|最終ログイン/i },
  { field: 'locale', re: /^locale$|区域设置|地區設定|ロケール/i },
  { field: 'language', re: /^language$|语言|語言|言語/i },
  { field: 'timeZone', re: /time\s*zone|时区|時區|タイムゾーン/i },
  { field: 'manager', re: /^manager$|经理|マネージャー|上司/i }
]

export function mapHeaderToField(headerText) {
  const text = String(headerText ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return ''
  for (const rule of HEADER_FIELD_RULES) {
    if (rule.re.test(text)) return rule.field
  }
  return ''
}

/** 规范化用户记录上的展示字段 */
export function userFieldValue(user, field) {
  if (!user || !field) return ''
  if (field === 'isActive') {
    if (user.isActive === false) return '0'
    if (user.isActive === true) return '1'
    return ''
  }
  const v = user[field]
  return v == null ? '' : String(v)
}

/**
 * 把字符串里模板 User Id（15/18）全部换成目标 Id。
 * 先换 18 位再换 15 位，避免半截替换。
 */
export function rewriteUserIdsInText(text, fromId, toId) {
  const src = String(text ?? '')
  const from = String(fromId ?? '').trim()
  const to = String(toId ?? '').trim()
  if (!src || !from || !to || from.length < 15 || to.length < 15) return src
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const from18 = from.length >= 18 ? from.slice(0, 18) : ''
  const from15 = from.slice(0, 15)
  const to18 = to.length >= 18 ? to.slice(0, 18) : to
  const to15 = to.slice(0, 15)
  let out = src
  // 先 18 再 15，避免半截；gi 覆盖 URL 中偶发大小写差异
  if (from18) out = out.replace(new RegExp(esc(from18), 'gi'), to18)
  out = out.replace(new RegExp(esc(from15), 'gi'), to15)
  return out
}

const REWRITABLE_ATTRS = [
  'href',
  'data-row-key-value',
  'data-recordid',
  'data-record-id',
  'data-id',
  'data-seid',
  'data-userid',
  'data-user-id',
  'id',
  'name',
  'value',
  'onclick',
  'title',
  'aria-label'
]

/**
 * 深度改写节点属性/文本中的模板 User Id（跳过扩展 overlay）。
 * @param {Element} root
 * @param {string} fromId
 * @param {string} toId
 */
export function rewriteUserIdsInElement(root, fromId, toId) {
  if (!root || root.nodeType !== 1) return
  if (isExtensionOverlayHost(root)) return

  for (const attr of REWRITABLE_ATTRS) {
    try {
      const v = root.getAttribute?.(attr)
      if (v == null || v === '') continue
      const next = rewriteUserIdsInText(v, fromId, toId)
      if (next !== v) root.setAttribute(attr, next)
    } catch {
      /* ignore */
    }
  }

  // 无元素子节点时改写自身文本（纯文本单元格）
  try {
    if (!root.children || root.children.length === 0) {
      const txt = root.textContent
      if (txt && /005[a-zA-Z0-9]{12}/.test(txt)) {
        const next = rewriteUserIdsInText(txt, fromId, toId)
        if (next !== txt) root.textContent = next
      }
    }
  } catch {
    /* ignore */
  }

  try {
    if (root.shadowRoot) rewriteUserIdsInElement(root.shadowRoot, fromId, toId)
  } catch {
    /* ignore */
  }

  try {
    const children = root.children
    if (children) {
      for (let i = 0; i < children.length; i++) {
        rewriteUserIdsInElement(children[i], fromId, toId)
      }
    }
  } catch {
    /* ignore */
  }
}

/**
 * 从 thead / 首行 th 解析列字段映射；无表头时返回空映射（仅改写 Id）。
 * @param {HTMLTableElement} table
 * @returns {string[]} 与 td 下标对齐的 field 名
 */
export function buildColumnFieldMap(table) {
  const map = []
  if (!table) return map
  let headers = []
  try {
    const thead = table.querySelector?.('thead')
    if (thead) {
      const row = thead.querySelector?.('tr')
      if (row) headers = [...(row.querySelectorAll?.('th,td') || [])]
    }
  } catch {
    headers = []
  }
  if (!headers.length) {
    try {
      const first = table.querySelector?.('tr')
      if (first) headers = [...(first.querySelectorAll?.('th') || [])]
    } catch {
      headers = []
    }
  }
  for (const cell of headers) {
    const text = (cell?.textContent || cell?.getAttribute?.('title') || '').replace(/\s+/g, ' ').trim()
    map.push(mapHeaderToField(text))
  }
  return map
}

function setCellDisplayValue(cell, value) {
  if (!cell) return
  try {
    const link = cell.querySelector?.('a')
    if (link) {
      link.textContent = value
      return
    }
  } catch {
    /* fall through */
  }
  try {
    const imgs = cell.querySelectorAll?.('img') || []
    if (imgs.length && (value === '0' || value === '1' || value === '')) {
      for (const img of imgs) {
        const src = img.getAttribute?.('src') || ''
        if (!src) continue
        if (value === '1') {
          img.setAttribute('src', src.replace(/checkbox_unchecked/i, 'checkbox_checked'))
        } else if (value === '0') {
          img.setAttribute('src', src.replace(/checkbox_checked/i, 'checkbox_unchecked'))
        }
      }
      if (value === '0' || value === '1') return
    }
  } catch {
    /* fall through */
  }
  try {
    cell.textContent = value
  } catch {
    /* ignore */
  }
}

/** 操作列：代理登录 / 编辑 / 重置密码等，只改 Id 不改结构 */
export function isLikelyActionCell(cell) {
  if (!cell) return false
  try {
    const anchors = cell.querySelectorAll?.('a[href]') || []
    for (const a of anchors) {
      const href = String(a.getAttribute?.('href') || '')
      if (
        /servlet\.su|resetPassword|changepassword|UserEdit|\/secur\//i.test(href) ||
        /\/e(\?|$)/.test(href)
      ) {
        return true
      }
    }
  } catch {
    /* ignore */
  }
  try {
    const text = String(cell.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
    if (
      /^(edit(\s*\/\s*login)?|login|重置(密码)?|編集|ログイン|代理ログイン|パスワード)/i.test(
        text
      )
    ) {
      return true
    }
  } catch {
    /* ignore */
  }
  return false
}

/** 行首勾选框等控件列：保留结构 */
export function isLikelyControlCell(cell) {
  if (!cell) return false
  try {
    const inputs = cell.querySelectorAll?.('input') || []
    if (!inputs.length) return false
    const text = String(cell.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
    return text.length < 2
  } catch {
    return false
  }
}

/**
 * 表头列数与 td 不对齐时（常见：行首多一列勾选框），插入空映射对齐。
 * @param {string[]} columnMap
 * @param {Element[]} cells
 */
export function alignColumnMapToCells(columnMap, cells) {
  const map = Array.isArray(columnMap) ? [...columnMap] : []
  const list = Array.isArray(cells) ? cells : []
  if (!list.length) return map
  if (isLikelyControlCell(list[0]) && map[0] && map[0] !== '') {
    map.unshift('')
  }
  // 首格是操作、map 却以 name 等数据字段开头时，在前补 action
  if (
    !map[0] &&
    isLikelyActionCell(list[0]) &&
    !isLikelyControlCell(list[0])
  ) {
    map[0] = 'action'
  } else if (
    map[0] &&
    map[0] !== 'action' &&
    isLikelyActionCell(list[0]) &&
    !isLikelyControlCell(list[0])
  ) {
    map.unshift('action')
  }
  return map
}

function collectRowDataCells(row) {
  let cells = []
  try {
    cells = [...(row.querySelectorAll?.(':scope > td') || [])]
  } catch {
    cells = []
  }
  if (!cells.length) {
    try {
      cells = [...(row.querySelectorAll?.('td') || [])]
    } catch {
      cells = []
    }
  }
  if (!cells.length) {
    try {
      cells = [...(row.children || [])].filter((c) => c && c.tagName === 'TD')
    } catch {
      cells = []
    }
  }
  return cells
}

/**
 * 克隆官方行后：改写 Id，并按列映射用该用户真实 SOQL 字段填充。
 * 无法可靠映射的列必须清空（禁止残留模板行上他人姓名/邮箱/简档等）。
 * action / 控件列只改 Id，保留官方操作入口结构。
 */
export function fillClonedUserRow(row, { templateUserId, user, columnMap } = {}) {
  if (!row || !user?.id || !templateUserId) return row
  rewriteUserIdsInElement(row, templateUserId, user.id)

  const cells = collectRowDataCells(row)
  const fields = alignColumnMapToCells(columnMap, cells)

  for (let i = 0; i < cells.length; i++) {
    const field = fields[i] || ''
    const cell = cells[i]
    if (field === 'action' || (!field && isLikelyActionCell(cell))) continue
    if (!field && isLikelyControlCell(cell)) continue
    if (!field) {
      // 自定义/未识别列：清空展示，勿留下模板用户的值
      setCellDisplayValue(cell, '')
      continue
    }
    const value = userFieldValue(user, field)
    setCellDisplayValue(cell, value)
  }

  // 姓名链接：若有详情路径则指向 Setup 用户详情
  try {
    const nameIdx = fields.findIndex((f) => f === 'name' || f === 'firstName' || f === 'lastName')
    const nameCell = nameIdx >= 0 ? cells[nameIdx] : null
    const anchor = nameCell?.querySelector?.('a[href]')
    if (anchor) {
      const detail = buildUserDetailPath(user.id)
      if (detail) {
        const classic = `/${user.id}`
        const href = anchor.getAttribute('href') || ''
        if (/\/lightning\/setup\/ManageUsers/i.test(href)) {
          anchor.setAttribute('href', detail)
        } else if (/005[a-zA-Z0-9]{12}/.test(href) || href.startsWith('/')) {
          anchor.setAttribute('href', classic)
        }
      }
    }
  } catch {
    /* ignore */
  }

  try {
    row.setAttribute?.(MANAGE_USERS_SYNTH_FLAG, '1')
    row.style?.removeProperty?.('display')
    if (row.getAttribute?.(MANAGE_USERS_ROW_FLAG) === '1') {
      row.removeAttribute(MANAGE_USERS_ROW_FLAG)
    }
    if (row.getAttribute?.(MANAGE_USERS_ORIG_FLAG) === '1') {
      row.removeAttribute(MANAGE_USERS_ORIG_FLAG)
    }
  } catch {
    /* ignore */
  }
  return row
}

function rowParentTable(row) {
  try {
    return row?.closest?.('table') || null
  } catch {
    return null
  }
}

/**
 * 在文档中找「最像用户列表」的表格：含可解析 User Id 的数据行最多者。
 * @returns {{ table: Element, body: Element, dataRows: Element[], templateRow: Element, templateUserId: string, columnMap: string[] } | null}
 */
export function findUsersTableContext(root) {
  const rows = collectFilterableRows(root)
  if (!rows.length) return null

  /** @type {Map<Element, Element[]>} */
  const byTable = new Map()
  for (const row of rows) {
    const table = rowParentTable(row)
    if (!table || isExtensionOverlayHost(table)) continue
    if (!byTable.has(table)) byTable.set(table, [])
    byTable.get(table).push(row)
  }
  if (!byTable.size) return null

  let best = null
  for (const [table, dataRows] of byTable) {
    // 合成行不参与模板选择；官方原行（含已隐藏）才可作克隆源
    const officialRows = dataRows.filter(
      (row) => row.getAttribute?.(MANAGE_USERS_SYNTH_FLAG) !== '1'
    )
    let withId = 0
    let templateRow = null
    let templateUserId = ''
    for (const row of officialRows) {
      const id = extractUserIdFromRow(row)
      if (!id) continue
      withId += 1
      if (!templateRow) {
        templateRow = row
        templateUserId = id
      }
    }
    if (!templateRow) continue
    const score = withId * 10 + officialRows.length
    if (!best || score > best.score) {
      best = { table, dataRows: officialRows, templateRow, templateUserId, score }
    }
  }
  if (!best) return null

  let body = null
  try {
    body = best.templateRow.parentElement || best.table.querySelector?.('tbody') || best.table
  } catch {
    body = best.table
  }
  const columnMap = buildColumnFieldMap(best.table)
  return {
    table: best.table,
    body,
    dataRows: best.dataRows,
    templateRow: best.templateRow,
    templateUserId: best.templateUserId,
    columnMap
  }
}

function listDirectChildRows(body) {
  const out = []
  try {
    const children = body?.children || []
    for (let i = 0; i < children.length; i++) {
      const el = children[i]
      if (el && el.tagName === 'TR') out.push(el)
    }
  } catch {
    /* ignore */
  }
  return out
}

/**
 * 用命中用户替换官方表当前页数据视图（隐藏原行 + 插入克隆行）。
 * users === null → 清除替换，恢复原行。
 * @returns {{ matched: number, hidden: number, total: number, unknown: number, mode: 'replaced'|'cleared'|'none' }}
 */
export function applyUsersListReplacement(root, users) {
  const empty = { matched: 0, hidden: 0, total: 0, unknown: 0, mode: 'none' }
  if (!root) return empty

  if (users == null) {
    return clearUsersListReplacement(root)
  }

  const list = Array.isArray(users) ? users.filter((u) => u && u.id) : []
  const ctx = findUsersTableContext(root)
  if (!ctx) return { ...empty, mode: 'none' }

  const { body, dataRows, templateRow, templateUserId, columnMap } = ctx

  // 去掉上次合成行
  for (const row of listDirectChildRows(body)) {
    if (row.getAttribute?.(MANAGE_USERS_SYNTH_FLAG) === '1') {
      try {
        row.remove()
      } catch {
        try {
          row.parentNode?.removeChild?.(row)
        } catch {
          /* ignore */
        }
      }
    }
  }

  // 隐藏官方原行（含无 Id 行，避免与合成结果混排）
  let hidden = 0
  for (const row of dataRows) {
    if (row.getAttribute?.(MANAGE_USERS_SYNTH_FLAG) === '1') continue
    try {
      row.style.display = 'none'
      row.setAttribute?.(MANAGE_USERS_ORIG_FLAG, '1')
      hidden += 1
    } catch {
      /* ignore */
    }
  }

  // 官方分页区可能仍显示「第 x 页」——不自动翻页；合成行覆盖当前数据视图
  for (const user of list) {
    let clone
    try {
      clone = templateRow.cloneNode(true)
    } catch {
      continue
    }
    fillClonedUserRow(clone, { templateUserId, user, columnMap })
    try {
      body.appendChild(clone)
    } catch {
      /* ignore */
    }
  }

  return {
    matched: list.length,
    hidden,
    total: dataRows.length,
    unknown: 0,
    mode: 'replaced'
  }
}

/** 移除合成行并恢复被隐藏的官方原行 */
export function clearUsersListReplacement(root) {
  const rows = collectFilterableRows(root)
  const tables = new Set()
  for (const row of rows) {
    const table = rowParentTable(row)
    if (table) tables.add(table)
  }
  // 也扫带标记的行（合成行可能已被判定为 filterable）
  const allMarked = []
  function visit(node) {
    if (!node || node.nodeType !== 1) return
    if (isExtensionOverlayHost(node)) return
    try {
      if (
        node.tagName === 'TR' &&
        (node.getAttribute?.(MANAGE_USERS_SYNTH_FLAG) === '1' ||
          node.getAttribute?.(MANAGE_USERS_ORIG_FLAG) === '1')
      ) {
        allMarked.push(node)
      }
    } catch {
      /* ignore */
    }
    try {
      if (node.shadowRoot) visit(node.shadowRoot)
    } catch {
      /* ignore */
    }
    const children = node.children
    if (children) {
      for (let i = 0; i < children.length; i++) visit(children[i])
    }
  }
  visit(root)

  let removed = 0
  let restored = 0
  for (const row of allMarked) {
    if (row.getAttribute?.(MANAGE_USERS_SYNTH_FLAG) === '1') {
      try {
        row.remove()
        removed += 1
      } catch {
        try {
          row.parentNode?.removeChild?.(row)
          removed += 1
        } catch {
          /* ignore */
        }
      }
      continue
    }
    if (row.getAttribute?.(MANAGE_USERS_ORIG_FLAG) === '1') {
      try {
        row.style.removeProperty('display')
        row.removeAttribute(MANAGE_USERS_ORIG_FLAG)
        if (row.getAttribute?.(MANAGE_USERS_ROW_FLAG) === '1') {
          row.style.removeProperty('display')
          row.removeAttribute(MANAGE_USERS_ROW_FLAG)
        }
        restored += 1
      } catch {
        /* ignore */
      }
    }
  }

  // 兼容：若仍有旧版 Id 筛选残留，一并清除
  applyRowVisibilityByIds(collectFilterableRows(root), null)

  return {
    matched: restored,
    hidden: 0,
    total: restored + removed,
    unknown: 0,
    mode: 'cleared'
  }
}

/**
 * @param {{ users: object[]|null, requestId?: string }} opts
 * users === null → 清除替换
 */
export function buildUsersReplaceMessage({ users, requestId } = {}) {
  return {
    source: MANAGE_USERS_MSG_SOURCE,
    action: 'replaceByUsers',
    users: users == null ? null : (Array.isArray(users) ? users : []),
    requestId: requestId || `${Date.now()}`
  }
}

/**
 * @param {{ ids: string[]|null, requestId?: string }} opts
 * ids === null → 清除筛选（旧协议，保留兼容）
 */
export function buildIdFilterMessage({ ids, requestId } = {}) {
  return {
    source: MANAGE_USERS_MSG_SOURCE,
    action: 'filterByIds',
    ids: ids == null ? null : (Array.isArray(ids) ? ids.map(String) : []),
    requestId: requestId || `${Date.now()}`
  }
}

export function buildFilterResultMessage({
  requestId,
  matched,
  hidden,
  total,
  unknown,
  frameHref,
  mode
}) {
  return {
    source: MANAGE_USERS_MSG_SOURCE,
    action: 'filterResult',
    requestId,
    matched: matched || 0,
    hidden: hidden || 0,
    total: total || 0,
    unknown: unknown || 0,
    frameHref: frameHref || '',
    mode: mode || ''
  }
}

export function isManageUsersUsersReplaceMessage(data) {
  return !!(data && data.source === MANAGE_USERS_MSG_SOURCE && data.action === 'replaceByUsers')
}

export function isManageUsersIdFilterMessage(data) {
  return !!(data && data.source === MANAGE_USERS_MSG_SOURCE && data.action === 'filterByIds')
}

export function isManageUsersFilterResultMessage(data) {
  return !!(data && data.source === MANAGE_USERS_MSG_SOURCE && data.action === 'filterResult')
}
