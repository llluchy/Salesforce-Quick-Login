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
  USER_SEARCH_FIELDS,
  USER_SEARCH_MAX_TOKENS,
  MANAGE_USERS_ROW_FLAG,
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
    assert.match(soql, /^SELECT Id, Name, Username, Email/)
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
      { Id: '0052', Name: 'Amy', Username: 'amy@x', IsActive: true, UserRole: { Name: 'CEO' } },
      { Id: '0053', Name: 'Bob', IsActive: true }
    ]
    const { users, truncated } = normalizeUserRecords(records, { limit: 2 })
    assert.equal(truncated, true)
    assert.deepEqual(
      users.map((u) => u.id),
      ['0052', '0051']
    )
    assert.equal(users[0].role, 'CEO')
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
