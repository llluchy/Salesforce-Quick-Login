/**
 * ManageUsers Setup 页全量用户检索：纯函数，供 content script / background 与单测共用。
 * SOQL 只在 background 由关键字拼出，content 不能传入任意语句。
 */

export const MANAGE_USERS_HOST_ID = 'sf-ql-manage-users-float'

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

/** REST query 结果 → 面板展示用记录；启用用户排前，同组保持原顺序 */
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

/** Setup 内打开用户详情（经典详情页嵌在 Lightning Setup 中） */
export function buildUserDetailPath(userId) {
  const id = String(userId ?? '')
  if (!/^[a-zA-Z0-9]{15,18}$/.test(id)) return ''
  const address = encodeURIComponent(`/${id}?noredirect=1&isUserEntityOverride=1`)
  return `/lightning/setup/ManageUsers/page?address=${address}`
}
