import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groupLoginTab, LOGIN_GROUP_PREF } from './loginTabGroup.js'

function fixture(enabled = true) {
  const groups = []
  const calls = []
  const tabs = [{ id: 1, windowId: 5, groupId: -1 }, { id: 2, windowId: 5, groupId: -1 }]
  const api = {
    storage: { local: { get: async () => ({ [LOGIN_GROUP_PREF]: enabled }) } },
    tabGroups: {
      query: async ({ windowId }) => groups.filter(g => g.windowId === windowId),
      update: async (id, changes) => Object.assign(groups.find(g => g.id === id), changes)
    },
    tabs: {
      query: async ({ windowId }) => tabs.filter(t => t.windowId === windowId),
      get: async id => tabs.find(t => t.id === id),
      group: async options => {
        calls.push(options)
        let id = options.groupId
        if (id === undefined) {
          id = groups.length + 100
          groups.push({ id, windowId: options.createProperties.windowId })
        }
        tabs.find(t => t.id === options.tabIds).groupId = id
        return id
      }
    }
  }
  return { api, calls, groups, tabs }
}

test('concurrent logins create one group and append by exact alias', async () => {
  const { api, calls, groups, tabs } = fixture()
  groups.push({ id: 7, windowId: 5, title: 'Dev1' })
  await Promise.all(tabs.map(tab => groupLoginTab(tab, ' Dev* ', api)))
  assert.equal(groups.length, 2)
  assert.equal(groups[1].title, 'Dev*')
  assert.equal(groups[1].windowId, 5)
  assert.ok(groups[1].color)
  assert.equal(calls[1].groupId, groups[1].id)
  assert.equal(tabs[0].groupId, tabs[1].groupId)
})

test('ignore shared and other-window groups, preserve color across new groups', async () => {
  const { api, groups, tabs } = fixture()
  groups.push({ id: 1, windowId: 5, title: '测试', shared: true })
  tabs[1].windowId = 6
  for (const tab of tabs) await groupLoginTab(tab, '测试', api)
  assert.deepEqual(groups.map(g => g.windowId), [5, 5, 6])
  assert.equal(groups[1].color, groups[2].color)
})

test('expand the leftmost matching group without changing its color', async () => {
  const { api, groups, tabs } = fixture()
  groups.push({ id: 8, windowId: 5, title: 'A' },
    { id: 9, windowId: 5, title: 'A', collapsed: true, color: 'green' })
  tabs.push({ index: 4, windowId: 5, groupId: 8 }, { index: 1, windowId: 5, groupId: 9 })
  await groupLoginTab(tabs[0], 'A', api)
  assert.equal(tabs[0].groupId, 9)
  assert.equal(groups[1].collapsed, false)
  assert.equal(groups[1].color, 'green')
})

test('off by default, skip empty aliases and tabs moved by the user, tolerate failures', async () => {
  const { api, calls, tabs } = fixture(null)
  const tab = { ...tabs[0] }
  await groupLoginTab(tab, 'A', api)
  api.storage.local.get = async () => ({ [LOGIN_GROUP_PREF]: true })
  await groupLoginTab(tab, '  ', api)
  tabs[0].windowId = 6
  await groupLoginTab(tab, 'A', api)
  tabs[0].windowId = 5
  api.tabGroups.query = async () => { throw new Error('unavailable') }
  await groupLoginTab(tab, 'A', api)
  await groupLoginTab(tab, 'A', {})
  assert.deepEqual(calls, [])
})
