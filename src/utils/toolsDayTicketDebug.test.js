import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

const DEBUG_KEYS = [
  'tempBadge',
  'title',
  'ariaLabel',
  'refresh',
  'validLabel',
  'validYes',
  'validNo',
  'expiresLabel',
  'ticketDateLabel',
  'deviceWarnLabel',
  'deviceWarnOn',
  'deviceWarnOff',
  'lastIssueLabel',
  'lastRevokeLabel',
  'lastAssertLabel',
  'eventLogLabel',
  'eventLogEmpty',
  'none'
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
    assert.deepEqual(
      normalizeToolsDayTicketDebug(null).events,
      []
    )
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
    assert.equal(await issueToolsDayTicket({ userId: 'user-a', storage }).then((t) => t.date), localCalendarDate())
  })

  it('keeps toolsDayTicketDebug i18n keys aligned and wires TEMP UI', () => {
    const locales = ['zh-CN', 'en', 'ja'].map((name) => ({
      name,
      messages: JSON.parse(readFileSync(resolve(root, `src/i18n/locales/${name}.json`), 'utf8'))
    }))
    const keys = Object.keys(locales[0].messages.toolsDayTicketDebug).sort()
    assert.deepEqual(keys, [...DEBUG_KEYS].sort())
    for (const loc of locales) {
      assert.deepEqual(
        Object.keys(loc.messages.toolsDayTicketDebug).sort(),
        keys,
        loc.name
      )
      for (const key of DEBUG_KEYS) {
        assert.ok(String(loc.messages.toolsDayTicketDebug[key]).trim().length > 0, `${loc.name}.${key}`)
      }
    }

    const vue = readFileSync(resolve(root, 'src/components/ToolsDayTicketDebug.vue'), 'utf8')
    assert.match(vue, /TEMPORARY/)
    assert.match(vue, /data-temp-tools-day-ticket-debug/)
    for (const key of DEBUG_KEYS) {
      assert.match(vue, new RegExp(`toolsDayTicketDebug\\.${key}`))
    }
    const template = vue.slice(vue.indexOf('<template>'), vue.indexOf('</template>'))
    assert.doesNotMatch(template, /[\u3400-\u9fff]/)

    const app = readFileSync(resolve(root, 'src/App.vue'), 'utf8')
    assert.match(app, /ToolsDayTicketDebug/)
    assert.match(app, /PanelTools variant="app"/)
  })
})
