import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  isOutboundChangeSetPath,
  isOutboundChangeSetClassicPath,
  shouldShowChangeSetAssistant,
  isChangeSetAddPage,
  shouldMutateChangeSetDocument,
  isSalesforceHost,
  tokenizeSearchQuery,
  rowMatchesQuery,
  memberFromCheckbox,
  collectChangeSetMembers,
  applyMemberRowFilter,
  applyChangeSetRowView,
  selectMatchingMembers,
  applySavedSelectionToPage,
  uncheckMembersOnPage,
  readCheckedMembers,
  mergeMemberSelections,
  inferCheckboxName,
  injectMissingSelectionFields,
  findChangeSetAddForm,
  findAddToChangeSetButton,
  trySubmitSelectedMembers,
  buildChangeSetMessage,
  isChangeSetMessage,
  isExtensionOverlayHost,
  CHANGE_SET_HOST_ID,
  CHANGE_SET_ROW_FLAG,
  CHANGE_SET_LISTED_FLAG,
  CHANGE_SET_INJECT_FLAG,
  normalizeMemberKey
} from './changeSetEnhance.js'

describe('change set path gates', () => {
  it('matches Lightning OutboundChangeSet routes', () => {
    assert.equal(isOutboundChangeSetPath('/lightning/setup/OutboundChangeSet/home'), true)
    assert.equal(isOutboundChangeSetPath('/lightning/setup/OutboundChangeSet/page'), true)
    assert.equal(isOutboundChangeSetPath('/lightning/setup/OutboundChangeSet'), true)
    assert.equal(isOutboundChangeSetPath('/lightning/setup/InboundChangeSet/home'), false)
    assert.equal(isOutboundChangeSetPath('/lightning/setup/ManageUsers/home'), false)
  })

  it('matches classic changemgmt pages', () => {
    assert.equal(
      isOutboundChangeSetClassicPath('/changemgmt/listOutboundChangeSet.apexp'),
      true
    )
    assert.equal(
      isOutboundChangeSetClassicPath('/changemgmt/outboundChangeSetDetailPage.apexp'),
      true
    )
    assert.equal(isOutboundChangeSetClassicPath('/changemgmt/addToChangeSet.apexp'), true)
    assert.equal(isOutboundChangeSetClassicPath('/changemgmt/listInboundChangeSet.apexp'), false)
  })

  it('detects add page from path or lightning address', () => {
    assert.equal(isChangeSetAddPage('/changemgmt/addToChangeSet.apexp?cid=0Af'), true)
    assert.equal(
      isChangeSetAddPage(
        '/lightning/setup/OutboundChangeSet/page?address=' +
          encodeURIComponent('/changemgmt/addToChangeSet.apexp?id=0Af')
      ),
      true
    )
    assert.equal(isChangeSetAddPage('/changemgmt/listOutboundChangeSet.apexp'), false)
  })

  it('shouldShowChangeSetAssistant covers LEX and classic outbound', () => {
    assert.equal(shouldShowChangeSetAssistant('/lightning/setup/OutboundChangeSet/home'), true)
    assert.equal(shouldShowChangeSetAssistant('/changemgmt/addToChangeSet.apexp'), true)
    assert.equal(shouldShowChangeSetAssistant('/lightning/setup/InboundChangeSet/home'), false)
  })

  it('mutates only addToChangeSet whitelist; never arbitrary Setup frames', () => {
    assert.equal(shouldMutateChangeSetDocument(false, '/anything'), false)
    assert.equal(shouldMutateChangeSetDocument(false, '/lightning/setup/ManageUsers/home'), false)
    assert.equal(
      shouldMutateChangeSetDocument(false, '/changemgmt/listOutboundChangeSet.apexp'),
      false
    )
    assert.equal(shouldMutateChangeSetDocument(false, '/changemgmt/addToChangeSet.apexp'), true)
    assert.equal(shouldMutateChangeSetDocument(true, '/changemgmt/addToChangeSet.apexp'), true)
    assert.equal(shouldMutateChangeSetDocument(true, '/lightning/setup/OutboundChangeSet/home'), false)
    assert.equal(
      shouldMutateChangeSetDocument(
        true,
        '/lightning/setup/OutboundChangeSet/page?address=' +
          encodeURIComponent('/changemgmt/addToChangeSet.apexp?id=0Af')
      ),
      false
    )
    assert.equal(
      shouldMutateChangeSetDocument(false, '/changemgmt/addToChangeSet.apexp?cid=0Af'),
      true
    )
  })

  it('accepts salesforce hosts', () => {
    assert.equal(isSalesforceHost('acme.my.salesforce-setup.com'), true)
    assert.equal(isSalesforceHost('example.com'), false)
  })
})

describe('search helpers', () => {
  it('tokenizes and matches row text', () => {
    assert.deepEqual(tokenizeSearchQuery('  Foo   bar FOO '), ['Foo', 'bar'])
    assert.equal(rowMatchesQuery('Account CustomField__c', 'account field'), true)
    assert.equal(rowMatchesQuery('Contact', 'account'), false)
    assert.equal(rowMatchesQuery('Anything', ''), true)
  })
})

describe('member selection merge', () => {
  it('merges by value and supports removals', () => {
    const a = mergeMemberSelections(
      [{ value: 'A', label: 'Alpha', name: 'ids' }],
      [{ value: 'B', label: 'Beta', name: 'ids' }, { value: 'A', label: 'Alpha2', name: 'ids' }]
    )
    assert.equal(a.length, 2)
    assert.equal(a.find((m) => m.value === 'A').label, 'Alpha2')
    const b = mergeMemberSelections(a, [], { removeValues: ['B'] })
    assert.deepEqual(
      b.map((m) => m.value),
      ['A']
    )
    assert.equal(normalizeMemberKey('AbC'), 'abc')
  })
})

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
    }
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
    ownerDocument: null,
    style: styleBag(),
    textContent: opts.textContent || '',
    value: opts.value,
    name: opts.name || '',
    type: opts.type,
    checked: !!opts.checked,
    form: opts.form || null,
    clickCalled: false,
    getAttribute(name) {
      if (name === 'name' && opts.name != null) return opts.name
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
    closest(sel) {
      let n = el
      while (n) {
        if (sel === 'tr' && n.tagName === 'TR') return n
        if (sel === 'form' && n.tagName === 'FORM') return n
        n = n.parentElement
      }
      return null
    },
    querySelectorAll(sel) {
      const out = []
      const visit = (node) => {
        if (!node || node.nodeType !== 1) return
        if (sel === 'form' && node.tagName === 'FORM') out.push(node)
        if (sel === `[${CHANGE_SET_INJECT_FLAG}="1"]` && node.getAttribute(CHANGE_SET_INJECT_FLAG) === '1') {
          out.push(node)
        }
        for (const c of node.children || []) visit(c)
      }
      for (const c of children) visit(c)
      return out
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null
    },
    dispatchEvent() {
      return true
    },
    click() {
      el.clickCalled = true
    },
    _attrs: attrs
  }
  return el
}

function buildAddPage() {
  const doc = {
    createElement(tag) {
      const el = mkEl(tag)
      el.ownerDocument = doc
      return el
    }
  }
  const form = mkEl('form')
  form.ownerDocument = doc
  const table = mkEl('table')
  const rows = []
  const checkboxes = []
  for (const [value, label] of [
    ['Account', 'Account CustomObject'],
    ['Contact', 'Contact CustomObject'],
    ['MyClass', 'MyClass ApexClass']
  ]) {
    const tr = mkEl('tr')
    Object.defineProperty(tr, 'textContent', {
      get() {
        return label
      },
      configurable: true
    })
    const td = mkEl('td')
    const cb = mkEl('input', {
      type: 'checkbox',
      name: 'ids',
      value,
      form
    })
    cb.ownerDocument = doc
    td.appendChild(cb)
    const td2 = mkEl('td', { textContent: label })
    tr.appendChild(td)
    tr.appendChild(td2)
    table.appendChild(tr)
    rows.push(tr)
    checkboxes.push(cb)
  }
  form.appendChild(table)
  const btn = mkEl('input', { type: 'submit', value: 'Add to Change Set' })
  form.appendChild(btn)
  const root = mkEl('div')
  root.appendChild(form)
  root.ownerDocument = doc
  return { root, form, checkboxes, rows, btn, doc }
}

describe('DOM member collect / filter / select', () => {
  it('collects members and skips overlay hosts', () => {
    const { root, checkboxes } = buildAddPage()
    const overlay = mkEl('div', { attrs: { id: CHANGE_SET_HOST_ID } })
    overlay.id = CHANGE_SET_HOST_ID
    const badCb = mkEl('input', { type: 'checkbox', name: 'ids', value: 'Hidden' })
    overlay.appendChild(badCb)
    root.appendChild(overlay)
    assert.equal(isExtensionOverlayHost(overlay), true)
    const { members } = collectChangeSetMembers(root)
    assert.equal(members.length, 3)
    assert.equal(members[0].value, 'Account')
    assert.equal(memberFromCheckbox(checkboxes[0]).name, 'ids')
  })

  it('filters rows by keyword and clears filter', () => {
    const { root, rows } = buildAddPage()
    const r1 = applyMemberRowFilter(root, 'apex')
    assert.equal(r1.matched, 1)
    assert.equal(r1.hidden, 2)
    assert.equal(rows[0].style.display, 'none')
    assert.equal(rows[0].getAttribute(CHANGE_SET_ROW_FLAG), '1')
    assert.equal(rows[2].style.display, '')
    const r2 = applyMemberRowFilter(root, '')
    assert.equal(r2.hidden, 0)
    assert.equal(rows[0].getAttribute(CHANGE_SET_ROW_FLAG), null)
  })

  it('hides internal-list members without re-checking them', () => {
    const { root, rows, checkboxes } = buildAddPage()
    checkboxes[0].checked = true
    const stats = applyChangeSetRowView(root, {
      query: '',
      listedValues: [{ value: 'Account', label: 'Account', name: 'ids' }]
    })
    assert.equal(stats.listedHidden, 1)
    assert.equal(rows[0].style.display, 'none')
    assert.equal(rows[0].getAttribute(CHANGE_SET_LISTED_FLAG), '1')
    assert.equal(checkboxes[0].checked, false)
    assert.equal(rows[1].style.display, '')
    assert.equal(rows[2].style.display, '')

    const restored = applyChangeSetRowView(root, { query: '', listedValues: [] })
    assert.equal(restored.listedHidden, 0)
    assert.equal(rows[0].getAttribute(CHANGE_SET_LISTED_FLAG), null)
    assert.equal(rows[0].style.display, '')
  })

  it('combines keyword filter with listed-member hiding', () => {
    const { root, rows } = buildAddPage()
    const stats = applyChangeSetRowView(root, {
      query: 'CustomObject',
      listedValues: ['Contact']
    })
    assert.equal(stats.listedHidden, 1)
    assert.equal(stats.matched, 1)
    assert.equal(rows[0].style.display, '')
    assert.equal(rows[1].getAttribute(CHANGE_SET_LISTED_FLAG), '1')
    assert.equal(rows[2].style.display, 'none')
    assert.equal(rows[2].getAttribute(CHANGE_SET_ROW_FLAG), '1')
  })

  it('selectMatchingMembers checks visible matches', () => {
    const { root, checkboxes } = buildAddPage()
    const selected = selectMatchingMembers(root, 'Contact')
    assert.equal(selected.length, 1)
    assert.equal(selected[0].value, 'Contact')
    assert.equal(checkboxes[1].checked, true)
    assert.equal(checkboxes[0].checked, false)
  })

  it('uncheckMembersOnPage clears official checks', () => {
    const { root, checkboxes } = buildAddPage()
    checkboxes[0].checked = true
    checkboxes[2].checked = true
    assert.equal(uncheckMembersOnPage(root, ['Account']), 1)
    assert.equal(checkboxes[0].checked, false)
    assert.equal(checkboxes[2].checked, true)
    assert.equal(uncheckMembersOnPage(root), 1)
    assert.equal(checkboxes[2].checked, false)
  })

  it('applies saved selection and reads checked members', () => {
    const { root, checkboxes } = buildAddPage()
    const r = applySavedSelectionToPage(root, ['MyClass', 'Account'])
    assert.equal(r.applied, 2)
    assert.equal(checkboxes[0].checked, true)
    assert.equal(checkboxes[2].checked, true)
    const checked = readCheckedMembers(root)
    assert.deepEqual(
      checked.map((m) => m.value).sort(),
      ['Account', 'MyClass']
    )
  })
})

describe('inject and submit', () => {
  it('infers checkbox name and injects missing values as hidden inputs', () => {
    const { root, form, checkboxes } = buildAddPage()
    checkboxes[0].checked = true
    assert.equal(inferCheckboxName([{ name: 'ids' }, { name: 'ids' }, { name: 'other' }]), 'ids')
    const selected = [
      { value: 'Account', label: 'Account', name: 'ids' },
      { value: 'OffPage1', label: 'Off 1', name: 'ids' },
      { value: 'OffPage2', label: 'Off 2', name: 'ids' }
    ]
    const result = injectMissingSelectionFields(form, selected, root)
    assert.equal(result.checkboxName, 'ids')
    assert.equal(result.injected, 2)
    assert.equal(result.skippedExisting, 1)
    const injected = form.querySelectorAll(`[${CHANGE_SET_INJECT_FLAG}="1"]`)
    assert.equal(injected.length, 2)
    assert.deepEqual(
      injected.map((el) => el.value).sort(),
      ['OffPage1', 'OffPage2']
    )
    assert.equal(findChangeSetAddForm(root), form)
  })

  it('finds add button and trySubmitSelectedMembers clicks it', () => {
    const { root, btn } = buildAddPage()
    assert.equal(findAddToChangeSetButton(root), btn)
    const result = trySubmitSelectedMembers(root, [
      { value: 'Account', label: 'Account', name: 'ids' },
      { value: 'Remote', label: 'Remote', name: 'ids' }
    ])
    assert.equal(result.ok, true)
    assert.equal(result.injected, 1)
    assert.equal(btn.clickCalled, true)
  })

  it('returns empty reason when nothing selected', () => {
    const { root } = buildAddPage()
    assert.equal(trySubmitSelectedMembers(root, []).reason, 'empty')
  })
})

describe('messages', () => {
  it('builds and detects change set messages', () => {
    const msg = buildChangeSetMessage('syncListFilter', { members: [] })
    assert.equal(isChangeSetMessage(msg), true)
    assert.equal(isChangeSetMessage(msg, 'syncListFilter'), true)
    assert.equal(isChangeSetMessage(msg, 'other'), false)
    assert.equal(isChangeSetMessage({ source: 'x' }), false)
  })
})
