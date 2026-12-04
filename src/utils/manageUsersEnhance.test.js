import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  isManageUsersPath,
  isSalesforceHost,
  tokenizeUserQuery,
  escapeSoqlLike,
  isUserId,
  buildUserSearchSoql,
  normalizeUserRecords,
  buildUserDetailPath,
  toUserSearchApiHost,
  normalizeUserIdKey,
  userIdsToKeySet,
  extractUserIdFromRow,
  applyRowVisibilityByIds,
  buildIdFilterMessage,
  isManageUsersIdFilterMessage,
  isExtensionOverlayHost,
  collectFilterableRows,
  shouldFilterDocumentInFrame,
  mapHeaderToField,
  userFieldValue,
  rewriteUserIdsInText,
  buildUsersReplaceMessage,
  isManageUsersUsersReplaceMessage,
  fillClonedUserRow,
  applyUsersListReplacement,
  clearUsersListReplacement,
  isLikelyActionCell,
  alignColumnMapToCells,
  USER_SEARCH_FIELDS,
  USER_SEARCH_MAX_TOKENS,
  MANAGE_USERS_ROW_FLAG,
  MANAGE_USERS_SYNTH_FLAG,
  MANAGE_USERS_ORIG_FLAG,
  MANAGE_USERS_HOST_ID,
  TOOL_FLOAT_RAIL_HOST_ID
} from './manageUsersEnhance.js'

describe('isManageUsersPath', () => {
  it('matches Lightning Setup ManageUsers routes', () => {
    assert.equal(isManageUsersPath('/lightning/setup/ManageUsers/home'), true)
    assert.equal(isManageUsersPath('/lightning/setup/ManageUsers/page'), true)
    assert.equal(isManageUsersPath('/lightning/setup/ManageUsers'), true)
    assert.equal(isManageUsersPath('/lightning/setup/ManageUsers/page?address=%2F005'), true)
  })

  it('rejects other setup and app paths', () => {
    assert.equal(isManageUsersPath('/lightning/setup/ObjectManager/home'), false)
    assert.equal(isManageUsersPath('/lightning/page/home'), false)
    assert.equal(isManageUsersPath('/005'), false)
    assert.equal(isManageUsersPath(''), false)
  })
})

describe('isSalesforceHost', () => {
  it('accepts common SF and setup hosts', () => {
    assert.equal(isSalesforceHost('acme.lightning.force.com'), true)
    assert.equal(isSalesforceHost('acme.my.salesforce.com'), true)
    assert.equal(isSalesforceHost('acme.salesforce-setup.com'), true)
    assert.equal(isSalesforceHost('acme.visualforce.com'), true)
  })

  it('rejects unrelated hosts', () => {
    assert.equal(isSalesforceHost('example.com'), false)
    assert.equal(isSalesforceHost(''), false)
  })
})

describe('toUserSearchApiHost', () => {
  it('maps setup domain to my.salesforce.com and leaves others', () => {
    assert.equal(toUserSearchApiHost('acme.my.salesforce-setup.com'), 'acme.my.salesforce.com')
    assert.equal(toUserSearchApiHost('acme.lightning.force.com'), 'acme.lightning.force.com')
  })
})

describe('tokenizeUserQuery', () => {
  it('splits on whitespace and dedupes case-insensitively', () => {
    assert.deepEqual(tokenizeUserQuery('  Alice   admin ALICE '), ['Alice', 'admin'])
    assert.deepEqual(tokenizeUserQuery(''), [])
    assert.deepEqual(tokenizeUserQuery(null), [])
  })

  it('caps token count', () => {
    const q = Array.from({ length: 20 }, (_, i) => `t${i}`).join(' ')
    assert.equal(tokenizeUserQuery(q).length, USER_SEARCH_MAX_TOKENS)
  })
})

describe('escapeSoqlLike', () => {
  it('escapes quotes, backslashes and LIKE wildcards', () => {
    assert.equal(escapeSoqlLike("o'neil"), "o\\'neil")
    assert.equal(escapeSoqlLike('a\\b'), 'a\\\\b')
    assert.equal(escapeSoqlLike('50%_x'), '50\\%\\_x')
  })
})

describe('buildUserSearchSoql', () => {
  it('returns empty for blank query', () => {
    assert.equal(buildUserSearchSoql('   '), '')
  })

  it('ORs every field per token and ANDs tokens, without IsActive filter', () => {
    const soql = buildUserSearchSoql('alice admin', { limit: 50 })
    assert.match(soql, /^SELECT Id, Name, FirstName, LastName, Username, Email/)
    assert.match(soql, /Profile\.Name, UserRole\.Name, UserLicense\.Name/)
    assert.match(soql, /FROM User WHERE \(/)
    assert.match(soql, /\) AND \(/)
    for (const f of USER_SEARCH_FIELDS) {
      assert.ok(soql.includes(`${f} LIKE '%alice%'`), f)
      assert.ok(soql.includes(`${f} LIKE '%admin%'`), f)
    }
    assert.ok(!/WHERE[^]*IsActive\s*=/.test(soql))
    assert.match(soql, /ORDER BY Name ASC LIMIT 51$/)
  })

  it('adds exact Id match for user ids', () => {
    assert.equal(isUserId('005000000000001'), true)
    assert.equal(isUserId('005000000000001AAA'), true)
    assert.equal(isUserId('001000000000001'), false)
    const soql = buildUserSearchSoql('005000000000001AAA')
    assert.ok(soql.includes("Id = '005000000000001AAA'"))
  })

  it('keeps injected quotes inside the literal', () => {
    const soql = buildUserSearchSoql("x' OR Name != '")
    assert.ok(soql.includes("LIKE '%x\\'%'"))
    assert.ok(!soql.includes("LIKE '%x'%'"))
  })
})

describe('normalizeUserRecords', () => {
  it('maps fields, puts active first and reports truncation', () => {
    const records = [
      { Id: '0051', Name: 'Zed', IsActive: false, Profile: { Name: 'Std' } },
      {
        Id: '0052',
        Name: 'Amy',
        FirstName: 'Amy',
        LastName: 'Lee',
        Username: 'amy@x',
        IsActive: true,
        CompanyName: 'Acme',
        UserRole: { Name: 'CEO' },
        UserLicense: { Name: 'Salesforce' },
        LastLoginDate: '2026-12-01T08:30:00.000+0000',
        Manager: { Name: 'Boss' }
      },
      { Id: '0053', Name: 'Bob', IsActive: true }
    ]
    const { users, truncated } = normalizeUserRecords(records, { limit: 2 })
    assert.equal(truncated, true)
    assert.deepEqual(
      users.map((u) => u.id),
      ['0052', '0051']
    )
    assert.equal(users[0].role, 'CEO')
    assert.equal(users[0].firstName, 'Amy')
    assert.equal(users[0].lastName, 'Lee')
    assert.equal(users[0].company, 'Acme')
    assert.equal(users[0].license, 'Salesforce')
    assert.equal(users[0].lastLogin, '2026-12-01 08:30')
    assert.equal(users[0].manager, 'Boss')
    assert.equal(users[1].profile, 'Std')
    assert.equal(users[1].isActive, false)
  })

  it('tolerates bad input', () => {
    assert.deepEqual(normalizeUserRecords(null), { users: [], truncated: false })
  })
})

describe('buildUserDetailPath', () => {
  it('builds setup detail path for valid ids only', () => {
    assert.equal(
      buildUserDetailPath('005000000000001AAA'),
      '/lightning/setup/ManageUsers/page?address=%2F005000000000001AAA%3Fnoredirect%3D1%26isUserEntityOverride%3D1'
    )
    assert.equal(buildUserDetailPath('bad id'), '')
  })
})

describe('user id keys and row extraction', () => {
  it('normalizes 15/18 ids to the same key', () => {
    assert.equal(normalizeUserIdKey('005000000000001AAA'), normalizeUserIdKey('005000000000001'))
    assert.deepEqual(
      [...userIdsToKeySet([{ id: '005000000000001AAA' }, { id: '005000000000001' }])],
      [normalizeUserIdKey('005000000000001')]
    )
  })

  it('extracts id from href and data attributes', () => {
    const rowFromHref = {
      nodeType: 1,
      getAttribute: () => null,
      querySelector: () => null,
      querySelectorAll: (sel) =>
        sel === 'a[href]'
          ? [{ getAttribute: () => '/005000000000001AAA?noredirect=1' }]
          : [],
      textContent: 'Alice',
      innerHTML: ''
    }
    assert.equal(extractUserIdFromRow(rowFromHref), '005000000000001AAA')

    const rowFromData = {
      nodeType: 1,
      getAttribute: (name) => (name === 'data-row-key-value' ? '005000000000002AAA' : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      textContent: '',
      innerHTML: ''
    }
    assert.equal(extractUserIdFromRow(rowFromData), '005000000000002AAA')
  })
})

describe('applyRowVisibilityByIds', () => {
  function mkRow(id, text) {
    const style = { display: '' }
    const attrs = new Map()
    return {
      textContent: text,
      innerHTML: id ? `<a href="/${id}">${text}</a>` : text,
      style: {
        removeProperty(k) {
          if (k === 'display') style.display = ''
        },
        set display(v) {
          style.display = v
        },
        get display() {
          return style.display
        }
      },
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null
      },
      setAttribute(name, value) {
        attrs.set(name, value)
      },
      removeAttribute(name) {
        attrs.delete(name)
      },
      nodeType: 1,
      querySelector: () => null,
      querySelectorAll: (sel) =>
        sel === 'a[href]' && id ? [{ getAttribute: () => `/${id}` }] : [],
      _style: style,
      _attrs: attrs
    }
  }

  it('hides non-matching ids and restores on clear', () => {
    const a = mkRow('005000000000001AAA', 'Alice')
    const b = mkRow('005000000000002AAA', 'Bob')
    const keys = userIdsToKeySet([{ id: '005000000000002AAA' }])
    const r1 = applyRowVisibilityByIds([a, b], keys)
    assert.equal(r1.matched, 1)
    assert.equal(r1.hidden, 1)
    assert.equal(a._style.display, 'none')
    assert.equal(a.getAttribute(MANAGE_USERS_ROW_FLAG), '1')
    assert.notEqual(b.getAttribute(MANAGE_USERS_ROW_FLAG), '1')

    const r2 = applyRowVisibilityByIds([a, b], null)
    assert.equal(r2.matched, 2)
    assert.equal(r2.hidden, 0)
    assert.equal(a.getAttribute(MANAGE_USERS_ROW_FLAG), null)
    assert.equal(a._style.display, '')
  })

  it('keeps rows without parseable id visible while filtering', () => {
    const orphan = mkRow('', 'Misc')
    const r = applyRowVisibilityByIds([orphan], userIdsToKeySet([{ id: '005000000000001AAA' }]))
    assert.equal(r.unknown, 1)
    assert.equal(r.hidden, 0)
    assert.equal(orphan._style.display, '')
  })
})

describe('filter messages', () => {
  it('builds and detects id filter messages', () => {
    const msg = buildIdFilterMessage({ ids: ['0051'], requestId: 'r1' })
    assert.equal(isManageUsersIdFilterMessage(msg), true)
    assert.deepEqual(msg.ids, ['0051'])
    assert.equal(isManageUsersIdFilterMessage({ source: 'other' }), false)
    assert.equal(buildIdFilterMessage({ ids: null }).ids, null)
  })
})

describe('shouldFilterDocumentInFrame', () => {
  it('skips top Lightning shell and allows child frames', () => {
    assert.equal(shouldFilterDocumentInFrame(true), false)
    assert.equal(shouldFilterDocumentInFrame(false), true)
  })
})

describe('extension overlay host skip', () => {
  it('detects known float hosts', () => {
    assert.equal(isExtensionOverlayHost({ nodeType: 1, id: MANAGE_USERS_HOST_ID, getAttribute: () => null }), true)
    assert.equal(isExtensionOverlayHost({ nodeType: 1, id: TOOL_FLOAT_RAIL_HOST_ID, getAttribute: () => null }), true)
    assert.equal(
      isExtensionOverlayHost({
        nodeType: 1,
        id: '',
        getAttribute: (name) => (name === 'data-sf-ql' ? 'tool-float-rail' : null)
      }),
      true
    )
    assert.equal(isExtensionOverlayHost({ nodeType: 1, id: 'other', getAttribute: () => null }), false)
  })

  it('collectFilterableRows skips overlay host subtrees', () => {
    const overlayRow = {
      nodeType: 1,
      tagName: 'TR',
      id: '',
      getAttribute: () => null,
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: () => [{}, {}],
      textContent: 'Hidden In Overlay',
      children: [],
      shadowRoot: null
    }
    const overlay = {
      nodeType: 1,
      tagName: 'DIV',
      id: TOOL_FLOAT_RAIL_HOST_ID,
      getAttribute: () => 'tool-float-rail',
      children: [overlayRow],
      shadowRoot: null
    }
    const pageRow = {
      nodeType: 1,
      tagName: 'TR',
      id: '',
      getAttribute: () => null,
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: () => [{}, {}],
      textContent: 'Alice Admin',
      children: [],
      shadowRoot: null
    }
    const root = {
      nodeType: 1,
      tagName: 'DIV',
      id: '',
      getAttribute: () => null,
      children: [overlay, pageRow],
      shadowRoot: null
    }
    const rows = collectFilterableRows(root)
    assert.equal(rows.length, 1)
    assert.equal(rows[0], pageRow)
  })
})

describe('header / field helpers for official row fill', () => {
  it('maps localized headers to fields', () => {
    assert.equal(mapHeaderToField('Full Name'), 'name')
    assert.equal(mapHeaderToField('姓名'), 'name')
    assert.equal(mapHeaderToField('First Name'), 'firstName')
    assert.equal(mapHeaderToField('Last Name'), 'lastName')
    assert.equal(mapHeaderToField('Username'), 'username')
    assert.equal(mapHeaderToField('用户名'), 'username')
    assert.equal(mapHeaderToField('Email'), 'email')
    assert.equal(mapHeaderToField('操作'), 'action')
    assert.equal(mapHeaderToField('Action'), 'action')
    assert.equal(mapHeaderToField('Profile'), 'profile')
    assert.equal(mapHeaderToField('简档'), 'profile')
    assert.equal(mapHeaderToField('Company'), 'company')
    assert.equal(mapHeaderToField('User License'), 'license')
    assert.equal(mapHeaderToField('Last Login'), 'lastLogin')
    assert.equal(mapHeaderToField('Custom Col'), '')
    // Active 不误伤 Inactive 整词以外的列名时仍按列头精确匹配
    assert.equal(mapHeaderToField('Active'), 'isActive')
    assert.equal(mapHeaderToField('Inactive Flag'), '')
  })

  it('reads user field values including active flag', () => {
    assert.equal(userFieldValue({ name: 'A', isActive: true }, 'name'), 'A')
    assert.equal(userFieldValue({ isActive: false }, 'isActive'), '0')
    assert.equal(userFieldValue({ isActive: true }, 'isActive'), '1')
    assert.equal(userFieldValue({ company: 'Acme' }, 'company'), 'Acme')
    assert.equal(userFieldValue(null, 'name'), '')
  })

  it('rewrites 15/18 user ids in urls and attributes', () => {
    const from = '005000000000001AAA'
    const to = '005000000000099BBB'
    assert.equal(
      rewriteUserIdsInText(`/servlet/servlet.su?suorgadminid=${from}&retURL=/${from}`, from, to),
      `/servlet/servlet.su?suorgadminid=${to}&retURL=/${to}`
    )
    // 仅 15 位模板
    assert.equal(
      rewriteUserIdsInText(`/005000000000001/e`, '005000000000001', '005000000000099'),
      '/005000000000099/e'
    )
  })
})

describe('users replace messages', () => {
  it('builds and detects replaceByUsers messages', () => {
    const msg = buildUsersReplaceMessage({
      users: [{ id: '0051', name: 'A' }],
      requestId: 'r1'
    })
    assert.equal(isManageUsersUsersReplaceMessage(msg), true)
    assert.equal(msg.users[0].id, '0051')
    assert.equal(buildUsersReplaceMessage({ users: null }).users, null)
    assert.equal(isManageUsersUsersReplaceMessage({ source: 'other' }), false)
  })
})

describe('fillClonedUserRow and list replacement', () => {
  function styleBag() {
    const state = { display: '' }
    return {
      removeProperty(k) {
        if (k === 'display') state.display = ''
      },
      set display(v) {
        state.display = v
      },
      get display() {
        return state.display
      },
      _state: state
    }
  }

  function mkEl(tag, opts = {}) {
    const attrs = new Map(Object.entries(opts.attrs || {}))
    const children = []
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      children,
      parentNode: null,
      parentElement: null,
      shadowRoot: null,
      style: styleBag(),
      textContent: opts.textContent || '',
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null
      },
      setAttribute(name, value) {
        attrs.set(name, String(value))
      },
      removeAttribute(name) {
        attrs.delete(name)
      },
      appendChild(child) {
        children.push(child)
        child.parentNode = el
        child.parentElement = el
        return child
      },
      remove() {
        if (!this.parentNode) return
        const list = this.parentNode.children
        const idx = list.indexOf(this)
        if (idx >= 0) list.splice(idx, 1)
        this.parentNode = null
        this.parentElement = null
      },
      cloneNode() {
        const cloned = mkEl(tag, {
          textContent: this.textContent,
          attrs: Object.fromEntries(attrs)
        })
        for (const child of children) {
          cloned.appendChild(child.cloneNode(true))
        }
        return cloned
      },
      querySelector(sel) {
        const all = this.querySelectorAll(sel)
        return all[0] || null
      },
      querySelectorAll(sel) {
        const out = []
        const visit = (node) => {
          if (!node || node.nodeType !== 1) return
          if (sel === 'a' || sel === 'a[href]') {
            if (node.tagName === 'A') out.push(node)
          } else if (sel === 'td') {
            if (node.tagName === 'TD') out.push(node)
          } else if (sel === ':scope > td') {
            /* handled via children filter in fill */
          } else if (sel === 'th,td') {
            if (node.tagName === 'TH' || node.tagName === 'TD') out.push(node)
          } else if (sel === 'thead') {
            if (node.tagName === 'THEAD') out.push(node)
          } else if (sel === 'tr') {
            if (node.tagName === 'TR') out.push(node)
          } else if (sel === 'th') {
            if (node.tagName === 'TH') out.push(node)
          } else if (sel === 'tbody') {
            if (node.tagName === 'TBODY') out.push(node)
          } else if (sel === 'img') {
            if (node.tagName === 'IMG') out.push(node)
          }
          for (const c of node.children || []) visit(c)
        }
        if (sel === ':scope > td') {
          return children.filter((c) => c.tagName === 'TD')
        }
        for (const c of children) visit(c)
        return out
      },
      closest(sel) {
        let n = el
        while (n) {
          if (sel === 'table' && n.tagName === 'TABLE') return n
          if (sel === 'thead' && n.tagName === 'THEAD') return n
          n = n.parentElement
        }
        return null
      },
      _attrs: attrs
    }
    return el
  }

  function buildClassicUsersTable() {
    const table = mkEl('table')
    const thead = mkEl('thead')
    const headRow = mkEl('tr')
    for (const label of ['Action', 'Full Name', 'Username', 'Email', 'Custom Col']) {
      const th = mkEl('th', { textContent: label })
      headRow.appendChild(th)
    }
    thead.appendChild(headRow)
    table.appendChild(thead)

    const tbody = mkEl('tbody')
    const row = mkEl('tr', { attrs: { 'data-row-key-value': '005000000000001AAA' } })
    const action = mkEl('td')
    const login = mkEl('a', {
      attrs: {
        href: '/servlet/servlet.su?suorgadminid=005000000000001AAA&retURL=%2F005'
      },
      textContent: 'Login'
    })
    action.appendChild(login)
    const nameTd = mkEl('td')
    const nameA = mkEl('a', {
      attrs: { href: '/005000000000001AAA' },
      textContent: 'Alice'
    })
    nameTd.appendChild(nameA)
    const userTd = mkEl('td', { textContent: 'alice@x' })
    const emailTd = mkEl('td', { textContent: 'alice@x.com' })
    const customTd = mkEl('td', { textContent: 'Alice-Only-Custom' })
    row.appendChild(action)
    row.appendChild(nameTd)
    row.appendChild(userTd)
    row.appendChild(emailTd)
    row.appendChild(customTd)
    // patch row methods used by isFilterableTableRow / extractUserIdFromRow
    const rowCells = [action, nameTd, userTd, emailTd, customTd]
    row.querySelector = (sel) => {
      if (sel === 'th') return null
      if (sel === 'a[href]' || sel === 'a') return nameA
      if (sel === '[data-row-key-value],[data-recordid],[data-record-id],[data-id],[data-seid]') {
        return row
      }
      return null
    }
    row.querySelectorAll = (sel) => {
      if (sel === 'td' || sel === ':scope > td') return rowCells
      if (sel === 'a[href]') return [login, nameA]
      if (sel === 'img') return []
      return []
    }
    row.closest = (sel) => {
      if (sel === 'thead') return null
      if (sel === 'table') return table
      return null
    }
    Object.defineProperty(row, 'textContent', {
      get() {
        return 'Login Alice alice@x alice@x.com Alice-Only-Custom'
      },
      configurable: true
    })
    tbody.appendChild(row)
    table.appendChild(tbody)
    return { table, tbody, row, login, nameA, userTd, emailTd, customTd, action }
  }

  it('fillClonedUserRow rewrites login href and fills known columns from SOQL user', () => {
    const { row } = buildClassicUsersTable()
    const clone = row.cloneNode(true)
    const filled = fillClonedUserRow(clone, {
      templateUserId: '005000000000001AAA',
      user: {
        id: '005000000000099BBB',
        name: 'Bob',
        username: 'bob@x',
        email: 'bob@x.com',
        isActive: true
      },
      columnMap: ['action', 'name', 'username', 'email', '']
    })
    assert.equal(filled.getAttribute(MANAGE_USERS_SYNTH_FLAG), '1')
    assert.equal(filled.getAttribute('data-row-key-value'), '005000000000099BBB')
    const cells = filled.querySelectorAll(':scope > td')
    assert.equal(cells[1].querySelector('a').textContent, 'Bob')
    assert.equal(cells[2].textContent, 'bob@x')
    assert.equal(cells[3].textContent, 'bob@x.com')
    // 自定义列不得残留模板用户 Alice 的值
    assert.equal(cells[4].textContent, '')
    assert.ok(isLikelyActionCell(cells[0]))
    const hrefs = filled.querySelectorAll('a[href]').map((a) => a.getAttribute('href') || '')
    assert.ok(
      hrefs.some((h) => /005000000000099/.test(h)),
      `expected rewritten login/detail href, got ${JSON.stringify(hrefs)}`
    )
    assert.ok(!hrefs.some((h) => /005000000000001/.test(h)))
  })

  it('clears unmapped cells when columnMap is empty (no frankenstein template data)', () => {
    const { row } = buildClassicUsersTable()
    const clone = row.cloneNode(true)
    fillClonedUserRow(clone, {
      templateUserId: '005000000000001AAA',
      user: { id: '005000000000099BBB', name: 'Bob', username: 'bob@x', email: 'bob@x.com' },
      columnMap: []
    })
    const cells = clone.querySelectorAll(':scope > td')
    // 操作列保留登录入口（仅改 Id）
    assert.ok(isLikelyActionCell(cells[0]))
    assert.match(cells[0].querySelector('a').getAttribute('href') || '', /005000000000099/)
    // 无表头映射时姓名/用户名/邮箱/自定义一律清空，禁止 Alice 残留
    assert.equal(cells[1].querySelector('a').textContent, '')
    assert.equal(cells[2].textContent, '')
    assert.equal(cells[3].textContent, '')
    assert.equal(cells[4].textContent, '')
    assert.ok(!String(cells[1].querySelector('a').textContent || '').includes('Alice'))
  })

  it('alignColumnMapToCells inserts action when first cell is actions', () => {
    const action = mkEl('td')
    const login = mkEl('a', {
      attrs: { href: '/servlet/servlet.su?suorgadminid=005xxx' },
      textContent: 'Login'
    })
    action.appendChild(login)
    const nameTd = mkEl('td', { textContent: 'X' })
    const aligned = alignColumnMapToCells(['name', 'username'], [action, nameTd])
    assert.deepEqual(aligned, ['action', 'name', 'username'])
  })

  it('applyUsersListReplacement hides originals and appends synth rows with real fields', () => {
    const { table, tbody, row } = buildClassicUsersTable()
    const root = mkEl('div')
    root.appendChild(table)

    assert.equal(row.tagName, 'TR')
    assert.equal(row.closest('thead'), null)
    assert.ok(row.querySelectorAll('td').length >= 2)

    const users = [
      { id: '005000000000099BBB', name: 'Bob', username: 'bob@x', email: 'bob@x.com', isActive: true },
      { id: '005000000000088CCC', name: 'Cara', username: 'cara@x', email: 'cara@x.com', isActive: true }
    ]
    const r1 = applyUsersListReplacement(root, users)
    assert.equal(r1.mode, 'replaced')
    assert.equal(r1.matched, 2)
    assert.equal(row.getAttribute(MANAGE_USERS_ORIG_FLAG), '1')
    assert.equal(row.style.display, 'none')
    const synth = [...tbody.children].filter((c) => c.getAttribute(MANAGE_USERS_SYNTH_FLAG) === '1')
    assert.equal(synth.length, 2)
    const firstCells = synth[0].querySelectorAll(':scope > td')
    assert.equal(firstCells[1].querySelector('a').textContent, 'Bob')
    assert.equal(firstCells[2].textContent, 'bob@x')
    assert.equal(firstCells[3].textContent, 'bob@x.com')
    assert.equal(firstCells[4].textContent, '')
    assert.ok(!String(firstCells[1].querySelector('a').textContent || '').includes('Alice'))

    const r2 = clearUsersListReplacement(root)
    assert.equal(r2.mode, 'cleared')
    assert.equal(row.getAttribute(MANAGE_USERS_ORIG_FLAG), null)
    assert.equal(row.style.display, '')
    assert.equal(
      [...tbody.children].filter((c) => c.getAttribute(MANAGE_USERS_SYNTH_FLAG) === '1').length,
      0
    )
  })
})
