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
  USER_SEARCH_FIELDS,
  USER_SEARCH_MAX_TOKENS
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
