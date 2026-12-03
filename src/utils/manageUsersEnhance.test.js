import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  isManageUsersPath,
  isSalesforceHost,
  normalizeFilterQuery,
  rowMatchesQuery,
  isFilterableTableRow,
  applyRowVisibility,
  buildFilterMessage,
  isManageUsersFilterMessage,
  isExtensionOverlayHost,
  collectFilterableRows,
  shouldFilterDocumentInFrame,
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

describe('row filter helpers', () => {
  it('normalizes and matches query against row text', () => {
    assert.equal(normalizeFilterQuery('  Foo  BAR '), 'foo bar')
    assert.equal(rowMatchesQuery('Alice Admin alice@acme.com', 'alice'), true)
    assert.equal(rowMatchesQuery('Alice Admin alice@acme.com', 'zzz'), false)
    assert.equal(rowMatchesQuery('Alice', ''), true)
  })

  it('applyRowVisibility hides and restores rows', () => {
    const mk = (text) => {
      const style = {}
      const attrs = new Map()
      return {
        textContent: text,
        style: {
          display: '',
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
        _attrs: attrs,
        _style: style
      }
    }
    const a = mk('Alice Admin')
    const b = mk('Bob User')
    const r1 = applyRowVisibility([a, b], 'bob')
    assert.equal(r1.matched, 1)
    assert.equal(r1.hidden, 1)
    assert.equal(a._style.display, 'none')
    assert.equal(a.getAttribute(MANAGE_USERS_ROW_FLAG), '1')
    assert.notEqual(b.getAttribute(MANAGE_USERS_ROW_FLAG), '1')

    const r2 = applyRowVisibility([a, b], '')
    assert.equal(r2.matched, 2)
    assert.equal(r2.hidden, 0)
    assert.equal(a.getAttribute(MANAGE_USERS_ROW_FLAG), null)
    assert.equal(a._style.display, '')
  })
})

describe('filter messages', () => {
  it('builds and detects filter messages', () => {
    const msg = buildFilterMessage('alice', 'r1')
    assert.equal(isManageUsersFilterMessage(msg), true)
    assert.equal(msg.query, 'alice')
    assert.equal(isManageUsersFilterMessage({ source: 'other' }), false)
  })
})

describe('isFilterableTableRow', () => {
  it('requires td cells and skips thead-only headers', () => {
    assert.equal(isFilterableTableRow(null), false)
    assert.equal(
      isFilterableTableRow({
        tagName: 'TR',
        closest: () => null,
        querySelector: (sel) => (sel === 'th' ? {} : null),
        querySelectorAll: () => [],
        textContent: 'Name'
      }),
      false
    )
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
