export const LOGIN_GROUP_PREF = 'sfql_group_login_tabs'
const colors = ['blue', 'green', 'purple', 'orange', 'cyan', 'pink', 'yellow', 'red', 'grey']

function colorFor(title) {
  let hash = 0
  for (const char of title) hash = (Math.imul(hash, 31) + char.codePointAt(0)) >>> 0
  return colors[hash % colors.length]
}

async function findGroup(api, windowId, title) {
  // Chrome interprets title query parameters as patterns. Compare aliases literally.
  const groups = await api.tabGroups.query({ windowId })
  const matches = groups.filter(group => !group.shared && group.title === title)
  if (matches.length < 2) return matches[0]

  const tabs = await api.tabs.query({ windowId })
  const byId = new Map(matches.map(group => [group.id, group]))
  const first = tabs.filter(tab => byId.has(tab.groupId)).sort((a, b) => a.index - b.index)[0]
  return byId.get(first?.groupId)
}

export async function groupLoginTab(tab, alias, api = globalThis.chrome) {
  const title = typeof alias === 'string' ? alias.trim() : ''
  if (!title || !Number.isInteger(tab?.id) || !Number.isInteger(tab.windowId)) return
  try {
    if (!api?.tabs?.group || !api.tabGroups?.query || !api.tabGroups.update) return
    const { id, windowId } = tab
    if ((await api.storage.local.get(LOGIN_GROUP_PREF))[LOGIN_GROUP_PREF] !== true) return

    // The side panel and the service worker share the extension's Web Locks.
    await navigator.locks.request('sfql-login-tabs-' + windowId, async () => {
      const group = await findGroup(api, windowId, title)
      const current = await api.tabs.get(id)
      if (current.windowId !== windowId || current.pinned || current.groupId !== -1) return
      if (group) {
        await api.tabs.group({ tabIds: id, groupId: group.id })
        if (group.collapsed) await api.tabGroups.update(group.id, { collapsed: false })
        return
      }
      const groupId = await api.tabs.group({ tabIds: id, createProperties: { windowId } })
      await api.tabGroups.update(groupId, { title, color: colorFor(title) })
    })
  } catch {
    // A closed tab or unavailable API must never trigger a second login.
  }
}
