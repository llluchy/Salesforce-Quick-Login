/**
 * 出站变更集助手：路径识别、添加页成员解析、内部清单、提交前补隐藏域。
 * 真相源是插件内部 List，不靠回推官方 checkbox；翻页时筛除已入清单项。
 * 不代点上传；失败时由 content 提示改用手点官方。
 */

export const CHANGE_SET_MSG_SOURCE = 'sf-ql-change-set'
export const CHANGE_SET_HOST_ID = 'sf-ql-change-set-float'
export const CHANGE_SET_ROW_FLAG = 'data-sf-ql-cs-filter'
export const CHANGE_SET_LISTED_FLAG = 'data-sf-ql-cs-listed'
export const CHANGE_SET_INJECT_FLAG = 'data-sf-ql-cs-inject'
export const TOOL_FLOAT_RAIL_HOST_ID = 'sf-ql-tool-float-rail'
export const MANAGE_USERS_HOST_ID = 'sf-ql-manage-users-float'
export const OBJECT_SEARCH_MODAL_HOST_ID = 'sf-ql-object-search-modal'

const ADD_BUTTON_RE =
  /add\s*to\s*change\s*set|添加到变更集|加入变更集|變更集に追加|変更セットに追加/i
const SELECT_ALL_RE = /^(select\s*all|全选|全選|すべて選択)$/i

/** 扩展自建表层宿主：遍历表格时跳过 */
export function isExtensionOverlayHost(node) {
  if (!node || node.nodeType !== 1) return false
  const id = node.id || ''
  if (
    id === CHANGE_SET_HOST_ID ||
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

function normalizePath(pathname) {
  if (!pathname || typeof pathname !== 'string') return ''
  return pathname.split('?')[0].split('#')[0]
}

/** Lightning Setup：出站变更集壳层 */
export function isOutboundChangeSetPath(pathname) {
  const path = normalizePath(pathname)
  return /\/lightning\/setup\/OutboundChangeSet(\/|$)/i.test(path)
}

/** 经典 / VF 出站相关页 */
export function isOutboundChangeSetClassicPath(pathname) {
  const path = normalizePath(pathname)
  return /\/changemgmt\/(listOutboundChangeSet|outboundChangeSetDetailPage|addToChangeSet)\.apexp/i.test(
    path
  )
}

/** 顶层是否应挂助手条（Lightning 出站 或 经典出站页） */
export function shouldShowChangeSetAssistant(pathname) {
  return isOutboundChangeSetPath(pathname) || isOutboundChangeSetClassicPath(pathname)
}

/** 是否「添加组件」页（含子帧经典 URL / Lightning address 参数） */
export function isChangeSetAddPage(pathnameOrHref) {
  const s = String(pathnameOrHref || '')
  if (/addToChangeSet\.apexp/i.test(s)) return true
  try {
    const u = new URL(s, 'https://example.invalid')
    const address = u.searchParams.get('address') || ''
    if (/addToChangeSet\.apexp/i.test(decodeURIComponent(address))) return true
  } catch {
    /* ignore */
  }
  return false
}

/**
 * 仅允许在出站 Change Set「添加组件」白名单页改勾选/过滤。
 * - 任意帧：路径必须是 addToChangeSet（含 LEX address 参数）
 * - Lightning Setup 顶层壳即使 URL 带 address=addToChangeSet 也不改壳 DOM（真表在子帧）
 * - 非添加页（含其它 Setup / ManageUsers / 出站列表详情）一律 false，避免全站误勾
 */
export function shouldMutateChangeSetDocument(isTopFrame, pathnameOrHref) {
  const href = pathnameOrHref || ''
  if (!isChangeSetAddPage(href)) return false
  if (isTopFrame && isOutboundChangeSetPath(normalizePath(href))) return false
  return true
}

export function tokenizeSearchQuery(query) {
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
    if (out.length >= 8) break
  }
  return out
}

export function rowMatchesQuery(rowText, query) {
  const tokens = tokenizeSearchQuery(query)
  if (!tokens.length) return true
  const hay = String(rowText ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
  if (!hay) return false
  return tokens.every((t) => hay.includes(t.toLowerCase()))
}

export function normalizeMemberKey(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
}

/**
 * @typedef {{ value: string, label: string, name: string }} ChangeSetMember
 */

/**
 * 从行内勾选框解析成员；跳过全选框。
 * @param {Element} checkbox
 * @returns {ChangeSetMember|null}
 */
export function memberFromCheckbox(checkbox) {
  if (!checkbox || checkbox.type !== 'checkbox') return null
  const value = String(checkbox.value ?? '').trim()
  if (!value || value === 'on') return null
  const name = String(checkbox.name || checkbox.getAttribute?.('name') || '').trim()
  if (!name) return null
  let label = ''
  try {
    const row = checkbox.closest?.('tr')
    if (row) {
      label = String(row.textContent || '')
        .replace(/\s+/g, ' ')
        .trim()
    }
  } catch {
    label = ''
  }
  if (!label) label = value
  // 全选行：文案极短且匹配 select all
  if (SELECT_ALL_RE.test(label) || SELECT_ALL_RE.test(value)) return null
  return { value, label, name }
}

/**
 * 收集添加页可勾选成员行（深度遍历，跳过扩展 overlay）。
 * @param {ParentNode} root
 * @returns {{ members: ChangeSetMember[], checkboxes: Element[] }}
 */
export function collectChangeSetMembers(root) {
  const members = []
  const checkboxes = []
  const seen = new Set()

  function visit(node) {
    if (!node || seen.has(node)) return
    if (node.nodeType === 1) {
      seen.add(node)
      if (isExtensionOverlayHost(node)) return
      if (node.tagName === 'INPUT' && String(node.type || '').toLowerCase() === 'checkbox') {
        const m = memberFromCheckbox(node)
        if (m) {
          members.push(m)
          checkboxes.push(node)
        }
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
  return { members, checkboxes }
}

function toValueKeySet(values) {
  const want = new Set()
  for (const v of values || []) {
    const raw = typeof v === 'object' && v ? v.value : v
    const key = normalizeMemberKey(raw)
    if (key) want.add(key)
  }
  return want
}

function setRowHidden(row, hidden, flag) {
  if (!row || !row.style) return
  if (hidden) {
    row.style.display = 'none'
    row.setAttribute?.(flag, '1')
  } else if (row.getAttribute?.(flag) === '1') {
    row.style.removeProperty('display')
    row.removeAttribute(flag)
  }
}

/**
 * 取消官方勾选（不删内部清单）。用于入清单后清掉页面勾、或提交前整理。
 * @param {ParentNode} root
 * @param {Iterable<string>|ChangeSetMember[]|null} [values] 空/省略 = 本页全部成员
 * @returns {number} 取消勾选的数量
 */
export function uncheckMembersOnPage(root, values) {
  const limit = values == null ? null : toValueKeySet(values)
  const { checkboxes, members } = collectChangeSetMembers(root)
  let n = 0
  for (let i = 0; i < checkboxes.length; i++) {
    const cb = checkboxes[i]
    const member = members[i]
    if (!cb || !member) continue
    if (limit && !limit.has(normalizeMemberKey(member.value))) continue
    if (!cb.checked) continue
    try {
      cb.checked = false
      cb.dispatchEvent?.(new Event('change', { bubbles: true }))
      n += 1
    } catch {
      try {
        cb.checked = false
        n += 1
      } catch {
        /* ignore */
      }
    }
  }
  return n
}

/**
 * 按关键字 + 内部清单显示/隐藏成员行。
 * 已在清单中的行一律筛除（用户只看到未选过的）；关键字再筛剩余行。
 * @param {ParentNode} root
 * @param {{ query?: string, listedValues?: Iterable<string>|ChangeSetMember[] }} [opts]
 * @returns {{ matched: number, hidden: number, listedHidden: number, total: number }}
 */
export function applyChangeSetRowView(root, opts = {}) {
  const query = opts.query ?? ''
  const listed = toValueKeySet(opts.listedValues)
  const { checkboxes, members } = collectChangeSetMembers(root)
  const filtering = String(query || '').trim().length > 0
  let matched = 0
  let hidden = 0
  let listedHidden = 0

  for (let i = 0; i < checkboxes.length; i++) {
    const cb = checkboxes[i]
    const member = members[i]
    let row = null
    try {
      row = cb?.closest?.('tr')
    } catch {
      row = null
    }
    const inList = !!(member && listed.has(normalizeMemberKey(member.value)))
    if (inList) {
      listedHidden += 1
      hidden += 1
      if (cb?.checked) {
        try {
          cb.checked = false
        } catch {
          /* ignore */
        }
      }
      if (row?.style) {
        row.style.display = 'none'
        row.setAttribute?.(CHANGE_SET_LISTED_FLAG, '1')
        row.removeAttribute?.(CHANGE_SET_ROW_FLAG)
      }
      continue
    }
    if (row?.getAttribute?.(CHANGE_SET_LISTED_FLAG) === '1') {
      row.removeAttribute(CHANGE_SET_LISTED_FLAG)
      row.style.removeProperty('display')
    }
    if (!row || !row.style) {
      if (!filtering) matched += 1
      else matched += 1
      continue
    }
    if (!filtering) {
      setRowHidden(row, false, CHANGE_SET_ROW_FLAG)
      matched += 1
      continue
    }
    const text = String(row.textContent || '')
    if (rowMatchesQuery(text, query)) {
      matched += 1
      setRowHidden(row, false, CHANGE_SET_ROW_FLAG)
    } else {
      hidden += 1
      setRowHidden(row, true, CHANGE_SET_ROW_FLAG)
    }
  }

  return { matched, hidden, listedHidden, total: checkboxes.length }
}

/**
 * 按关键字显示/隐藏成员行；query 空则清除关键字过滤（不影响清单筛除，请用 applyChangeSetRowView）。
 * @returns {{ matched: number, hidden: number, total: number }}
 */
export function applyMemberRowFilter(root, query) {
  const stats = applyChangeSetRowView(root, { query, listedValues: [] })
  return { matched: stats.matched, hidden: stats.hidden, total: stats.total }
}

/**
 * 勾选当前页命中关键字（或全部可见）的成员，并返回新勾上的成员。
 * @param {ParentNode} root
 * @param {string} query 空 = 当前可见行全选
 * @returns {ChangeSetMember[]}
 */
export function selectMatchingMembers(root, query) {
  const { checkboxes, members } = collectChangeSetMembers(root)
  const selected = []
  for (let i = 0; i < checkboxes.length; i++) {
    const cb = checkboxes[i]
    const member = members[i]
    if (!member) continue
    let row = null
    try {
      row = cb.closest?.('tr')
    } catch {
      row = null
    }
    if (row?.style?.display === 'none') continue
    const text = row ? String(row.textContent || '') : member.label
    if (String(query || '').trim() && !rowMatchesQuery(text, query)) continue
    try {
      if (!cb.checked) {
        cb.checked = true
        cb.dispatchEvent?.(new Event('change', { bubbles: true }))
        cb.dispatchEvent?.(new Event('click', { bubbles: true }))
      } else {
        cb.checked = true
      }
    } catch {
      try {
        cb.checked = true
      } catch {
        /* ignore */
      }
    }
    selected.push(member)
  }
  return selected
}

/**
 * 按已保存的 value 集合，把当前页对应勾选框勾上。
 * @param {ParentNode} root
 * @param {Iterable<string>|Set<string>|string[]} values
 * @returns {{ applied: number, total: number }}
 */
export function applySavedSelectionToPage(root, values) {
  const want = new Set()
  for (const v of values || []) {
    const key = normalizeMemberKey(v)
    if (key) want.add(key)
  }
  if (!want.size) return { applied: 0, total: 0 }
  const { checkboxes, members } = collectChangeSetMembers(root)
  let applied = 0
  for (let i = 0; i < checkboxes.length; i++) {
    const cb = checkboxes[i]
    const member = members[i]
    if (!member) continue
    if (!want.has(normalizeMemberKey(member.value))) continue
    try {
      if (!cb.checked) {
        cb.checked = true
        cb.dispatchEvent?.(new Event('change', { bubbles: true }))
      } else {
        cb.checked = true
      }
      applied += 1
    } catch {
      try {
        cb.checked = true
        applied += 1
      } catch {
        /* ignore */
      }
    }
  }
  return { applied, total: want.size }
}

/**
 * 读取当前页已勾选成员。
 * @param {ParentNode} root
 * @returns {ChangeSetMember[]}
 */
export function readCheckedMembers(root) {
  const { checkboxes, members } = collectChangeSetMembers(root)
  const out = []
  for (let i = 0; i < checkboxes.length; i++) {
    if (checkboxes[i]?.checked) out.push(members[i])
  }
  return out.filter(Boolean)
}

/**
 * 合并成员列表（按 value 去重，后者覆盖 label）。
 * @param {ChangeSetMember[]} existing
 * @param {ChangeSetMember[]} incoming
 * @param {{ removeValues?: string[] }} [opts]
 */
export function mergeMemberSelections(existing, incoming, opts = {}) {
  const map = new Map()
  for (const m of Array.isArray(existing) ? existing : []) {
    if (!m?.value) continue
    map.set(normalizeMemberKey(m.value), {
      value: String(m.value),
      label: String(m.label || m.value),
      name: String(m.name || '')
    })
  }
  for (const m of Array.isArray(incoming) ? incoming : []) {
    if (!m?.value) continue
    map.set(normalizeMemberKey(m.value), {
      value: String(m.value),
      label: String(m.label || m.value),
      name: String(m.name || map.get(normalizeMemberKey(m.value))?.name || '')
    })
  }
  for (const v of opts.removeValues || []) {
    map.delete(normalizeMemberKey(v))
  }
  return [...map.values()]
}

/**
 * 找添加表单：优先含成员勾选框的 form。
 * @param {ParentNode} root
 * @returns {HTMLFormElement|null}
 */
export function findChangeSetAddForm(root) {
  const { checkboxes } = collectChangeSetMembers(root)
  for (const cb of checkboxes) {
    try {
      const form = cb.form || cb.closest?.('form')
      if (form) return form
    } catch {
      /* ignore */
    }
  }
  try {
    const forms = root.querySelectorAll?.('form') || []
    if (forms.length === 1) return forms[0]
  } catch {
    /* ignore */
  }
  return null
}

/**
 * 找「添加到变更集」按钮（input/button/a）。
 * @param {ParentNode} root
 * @returns {Element|null}
 */
export function findAddToChangeSetButton(root) {
  const candidates = []
  function visit(node) {
    if (!node || node.nodeType !== 1) return
    if (isExtensionOverlayHost(node)) return
    const tag = node.tagName
    if (tag === 'INPUT' || tag === 'BUTTON' || tag === 'A') {
      const type = String(node.type || '').toLowerCase()
      if (tag === 'INPUT' && type && !/^(submit|button|image)$/i.test(type)) {
        /* skip */
      } else {
        const label = [
          node.value,
          node.textContent,
          node.getAttribute?.('title'),
          node.getAttribute?.('aria-label')
        ]
          .filter(Boolean)
          .join(' ')
        if (ADD_BUTTON_RE.test(label)) candidates.push(node)
      }
    }
    if (node.shadowRoot) visit(node.shadowRoot)
    const children = node.children
    if (children) {
      for (let i = 0; i < children.length; i++) visit(children[i])
    }
  }
  visit(root)
  return candidates[0] || null
}

/**
 * 推断勾选框 name（多数行共用同一 name）。
 * @param {ChangeSetMember[]} members
 */
export function inferCheckboxName(members) {
  const counts = new Map()
  for (const m of members || []) {
    const n = String(m?.name || '').trim()
    if (!n) continue
    counts.set(n, (counts.get(n) || 0) + 1)
  }
  let best = ''
  let bestN = 0
  for (const [n, c] of counts) {
    if (c > bestN) {
      best = n
      bestN = c
    }
  }
  return best
}

/**
 * 提交前：为不在当前页的已选成员注入同名隐藏域（官方只提交当前页勾选）。
 * @param {HTMLFormElement} form
 * @param {ChangeSetMember[]} selectedMembers
 * @param {ParentNode} root 用于探测当前页已存在的 value
 * @returns {{ injected: number, checkboxName: string, skippedExisting: number }}
 */
export function injectMissingSelectionFields(form, selectedMembers, root) {
  if (!form) {
    return { injected: 0, checkboxName: '', skippedExisting: 0 }
  }
  const list = Array.isArray(selectedMembers) ? selectedMembers.filter((m) => m?.value) : []
  const { members: pageMembers } = collectChangeSetMembers(root || form)
  const pageValues = new Set(pageMembers.map((m) => normalizeMemberKey(m.value)))
  let checkboxName = inferCheckboxName(pageMembers)
  if (!checkboxName) checkboxName = inferCheckboxName(list)
  if (!checkboxName) {
    return { injected: 0, checkboxName: '', skippedExisting: 0 }
  }

  // 清掉上次注入
  try {
    const old = form.querySelectorAll?.(`[${CHANGE_SET_INJECT_FLAG}="1"]`) || []
    for (const el of [...old]) {
      try {
        el.remove()
      } catch {
        try {
          el.parentNode?.removeChild?.(el)
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }

  let injected = 0
  let skippedExisting = 0
  for (const m of list) {
    const key = normalizeMemberKey(m.value)
    if (pageValues.has(key)) {
      skippedExisting += 1
      continue
    }
    try {
      const input = form.ownerDocument.createElement('input')
      input.type = 'hidden'
      input.name = checkboxName
      input.value = m.value
      input.setAttribute(CHANGE_SET_INJECT_FLAG, '1')
      form.appendChild(input)
      injected += 1
    } catch {
      /* ignore */
    }
  }
  return { injected, checkboxName, skippedExisting }
}

/**
 * 按内部清单驱动官方添加（仅提交瞬间）：
 * 当前页命中项临时勾上 + 跨页项注入隐藏域 + 点官方按钮。
 * 不把官方 checkbox 当作跨页真相源。
 * @returns {{ ok: boolean, reason: string, injected: number, applied: number, selectedCount: number }}
 */
export function trySubmitSelectedMembers(root, selectedMembers) {
  const list = Array.isArray(selectedMembers) ? selectedMembers.filter((m) => m?.value) : []
  if (!list.length) {
    return { ok: false, reason: 'empty', injected: 0, applied: 0, selectedCount: 0 }
  }
  // 提交瞬间驱动当前页勾选；清单本身仍是唯一真相源
  const apply = applySavedSelectionToPage(
    root,
    list.map((m) => m.value)
  )
  const form = findChangeSetAddForm(root)
  if (!form) {
    return {
      ok: false,
      reason: 'no-form',
      injected: 0,
      applied: apply.applied,
      selectedCount: list.length
    }
  }
  const { injected } = injectMissingSelectionFields(form, list, root)
  const btn = findAddToChangeSetButton(root)
  if (!btn) {
    return {
      ok: false,
      reason: 'no-button',
      injected,
      applied: apply.applied,
      selectedCount: list.length
    }
  }
  try {
    if (typeof btn.click === 'function') btn.click()
    else if (form.requestSubmit) form.requestSubmit(btn)
    else form.submit()
  } catch {
    try {
      form.submit()
    } catch {
      return {
        ok: false,
        reason: 'submit-failed',
        injected,
        applied: apply.applied,
        selectedCount: list.length
      }
    }
  }
  return {
    ok: true,
    reason: '',
    injected,
    applied: apply.applied,
    selectedCount: list.length
  }
}

export function buildChangeSetMessage(action, payload = {}) {
  return {
    source: CHANGE_SET_MSG_SOURCE,
    action,
    ...payload
  }
}

export function isChangeSetMessage(data, action) {
  if (!data || data.source !== CHANGE_SET_MSG_SOURCE) return false
  if (action) return data.action === action
  return typeof data.action === 'string'
}
