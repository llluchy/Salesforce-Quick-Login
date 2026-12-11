import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { describe, it } from 'node:test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { localCalendarDate } from './dayUnlockKey.js'
import {
  TOOLS_DAY_TICKET_DEBUG_KEY,
  TOOLS_DAY_TICKET_DEBUG_TEMP,
  appendToolsDayTicketDebugEvent,
  logToolsDayTicketAssert,
  logToolsDayTicketIssued,
  logToolsDayTicketRevoked,
  normalizeToolsDayTicketDebug,
  readToolsDayTicketDebug,
  toolsDayTicketExpiryMs
} from './toolsDayTicketDebug.js'
import {
  issueToolsDayTicket,
  revokeToolsDayTicket,
  setToolsDeviceWarn
} from './toolsDayTicket.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/** chrome.i18n / CONTENT_I18N flat keys for page float-rail TEMP debug */
const DEBUG_MSG_KEYS = [
  'toolsDayTicketDebugTempBadge',
  'toolsDayTicketDebugTitle',
  'toolsDayTicketDebugAriaLabel',
  'toolsDayTicketDebugRefresh',
  'toolsDayTicketDebugValidLabel',
  'toolsDayTicketDebugValidYes',
  'toolsDayTicketDebugValidNo',
  'toolsDayTicketDebugExpiresLabel',
  'toolsDayTicketDebugTicketDateLabel',
  'toolsDayTicketDebugDeviceWarnLabel',
  'toolsDayTicketDebugDeviceWarnOn',
  'toolsDayTicketDebugDeviceWarnOff',
  'toolsDayTicketDebugLastIssueLabel',
  'toolsDayTicketDebugLastRevokeLabel',
  'toolsDayTicketDebugLastAssertLabel',
  'toolsDayTicketDebugEventLogLabel',
  'toolsDayTicketDebugEventLogEmpty',
  'toolsDayTicketDebugNone'
]

function createMemoryStorage(initial = {}) {
  const data = { ...initial }
  return {
    local: {
      data,
      async get(keys) {
        if (keys == null) return { ...data }
        const list = Array.isArray(keys) ? keys : [keys]
        const out = {}
        for (const key of list) {
          if (Object.prototype.hasOwnProperty.call(data, key)) out[key] = data[key]
        }
        return out
      },
      async set(obj) {
        Object.assign(data, obj)
      },
      async remove(keys) {
        const list = Array.isArray(keys) ? keys : [keys]
        for (const key of list) delete data[key]
      }
    }
  }
}

describe('toolsDayTicketDebug', () => {
  it('marks itself temporary for later removal', () => {
    assert.equal(TOOLS_DAY_TICKET_DEBUG_TEMP, true)
    assert.equal(TOOLS_DAY_TICKET_DEBUG_KEY, '__sf_tools_day_ticket_debug')
  })

  it('computes local midnight expiry for ticket date', () => {
    const ms = toolsDayTicketExpiryMs('2026-12-11')
    const d = new Date(ms)
    assert.equal(d.getFullYear(), 2026)
    assert.equal(d.getMonth(), 11)
    assert.equal(d.getDate(), 12)
    assert.equal(d.getHours(), 0)
    assert.equal(d.getMinutes(), 0)
  })

  it('appends events and tracks last issue/revoke/assert', async () => {
    const storage = createMemoryStorage()
    await logToolsDayTicketIssued({
      storage,
      userId: 'u1',
      reason: 'test_issue',
      now: 1000
    })
    await logToolsDayTicketAssert({
      storage,
      ok: true,
      reason: 'tools_day_ticket',
      via: 'tools_day_ticket',
      now: 2000
    })
    await logToolsDayTicketRevoked({
      storage,
      reason: 'main_force_unpaid',
      now: 3000
    })
    await appendToolsDayTicketDebugEvent({
      storage,
      type: 'info',
      message: 'manual',
      at: 4000
    })

    const row = await readToolsDayTicketDebug(storage)
    assert.equal(row.lastIssue?.reason, 'test_issue')
    assert.equal(row.lastRevoke?.reason, 'main_force_unpaid')
    assert.equal(row.lastAssert?.ok, true)
    assert.equal(row.events.length, 4)
    assert.equal(row.events[3].message, 'manual')
    assert.deepEqual(normalizeToolsDayTicketDebug(null).events, [])
  })

  it('issue / revoke / device warn write debug log via ticket helpers', async () => {
    const storage = createMemoryStorage()
    await issueToolsDayTicket({
      userId: 'user-a',
      storage,
      reason: 'unit_issue',
      now: 50
    })
    await setToolsDeviceWarn(true, storage)
    await revokeToolsDayTicket(storage, 'unit_revoke')

    const row = await readToolsDayTicketDebug(storage)
    assert.ok(row.events.some((e) => e.message === 'issue:unit_issue'))
    assert.ok(row.events.some((e) => e.message === 'device_warn:on'))
    assert.ok(row.events.some((e) => e.message === 'revoke:unit_revoke'))
    assert.equal(row.lastIssue?.userId, 'user-a')
    assert.equal(row.lastRevoke?.reason, 'unit_revoke')
    assert.equal(row.lastDeviceWarn?.warn, true)
    assert.equal(
      await issueToolsDayTicket({ userId: 'user-a', storage }).then((t) => t.date),
      localCalendarDate()
    )
  })

  it('wires TEMP debug on page float rail (not Side Panel) with i18n', () => {
    assert.equal(existsSync(resolve(root, 'src/components/ToolsDayTicketDebug.vue')), false)

    const app = readFileSync(resolve(root, 'src/App.vue'), 'utf8')
    assert.doesNotMatch(app, /ToolsDayTicketDebug/)
    assert.match(app, /PanelTools variant="app"/)

    for (const name of ['zh-CN', 'en', 'ja']) {
      const messages = JSON.parse(readFileSync(resolve(root, `src/i18n/locales/${name}.json`), 'utf8'))
      assert.equal(messages.toolsDayTicketDebug, undefined, `${name} vue locale should drop panel debug keys`)
    }

    const chromeLocales = ['zh_CN', 'en', 'ja'].map((name) => ({
      name,
      messages: JSON.parse(readFileSync(resolve(root, `public/_locales/${name}/messages.json`), 'utf8'))
    }))
    for (const loc of chromeLocales) {
      for (const key of DEBUG_MSG_KEYS) {
        assert.ok(loc.messages[key], `${loc.name}.${key}`)
        assert.ok(String(loc.messages[key].message || '').trim().length > 0, `${loc.name}.${key} message`)
      }
    }

    const content = readFileSync(resolve(root, 'content.js'), 'utf8')
    assert.match(content, /TEMPORARY/)
    assert.match(content, /data-temp-tools-day-ticket-debug="1"/)
    assert.match(content, /TOOLS_DAY_TICKET_DEBUG_KEY/)
    assert.match(content, /refreshToolsDayDebugPanel/)
    assert.match(content, /onToolsDayDebugStorageChanged/)
    assert.match(content, /\.rail-wrap/)
    for (const key of DEBUG_MSG_KEYS) {
      assert.match(content, new RegExp(key))
    }
    // 浮栏 DOM 文案走 label()/CONTENT_I18N，模板不硬编码中文
    const asideMatch = content.match(
      /<aside\s+[\s\S]*?data-temp-tools-day-ticket-debug="1"[\s\S]*?<\/aside>/
    )
    assert.ok(asideMatch, 'debug aside present')
    assert.doesNotMatch(asideMatch[0], /[\u3400-\u9fff]/)
  })
})
