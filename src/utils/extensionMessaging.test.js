import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  isMessagePortClosedError,
  normalizeExtensionMessageError,
  raceWithTimeout,
  replyAsync,
  safeSendResponse,
  sendExtensionMessage
} from './extensionMessaging.js'
import {
  ASSERT_TOOLS_ALLOWED_TIMEOUT_MS,
  createPaymentGateMessageHandler
} from './paymentGateController.js'
import { PAYMENT_GATE_REASONS } from './paymentAccess.js'

describe('extensionMessaging', () => {
  it('detects chrome port-closed lastError text', () => {
    assert.equal(
      isMessagePortClosedError('The message port closed before a response was received.'),
      true
    )
    assert.equal(
      isMessagePortClosedError(
        'A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received'
      ),
      true
    )
    assert.equal(isMessagePortClosedError('need-payment'), false)
  })

  it('normalizes port closed / timeout to channel', () => {
    assert.equal(
      normalizeExtensionMessageError(
        'The message port closed before a response was received.'
      ),
      'channel'
    )
    assert.equal(normalizeExtensionMessageError('timeout'), 'channel')
    assert.equal(normalizeExtensionMessageError('gate_timeout'), 'channel')
    assert.equal(normalizeExtensionMessageError('need-login'), 'need-login')
  })

  it('raceWithTimeout resolves onTimeout when work hangs', async () => {
    const result = await raceWithTimeout(
      new Promise(() => {}),
      20,
      () => ({ ok: false, reason: 'gate_timeout' })
    )
    assert.deepEqual(result, { ok: false, reason: 'gate_timeout' })
  })

  it('raceWithTimeout prefers fast success', async () => {
    const result = await raceWithTimeout(
      Promise.resolve({ ok: true }),
      50,
      () => ({ ok: false })
    )
    assert.deepEqual(result, { ok: true })
  })

  it('safeSendResponse swallows throw', () => {
    assert.doesNotThrow(() =>
      safeSendResponse(() => {
        throw new Error('gone')
      }, { ok: true })
    )
  })

  it('replyAsync returns true and eventually calls sendResponse', async () => {
    let payload = null
    const ret = replyAsync(
      (value) => {
        payload = value
      },
      async () => ({ success: true, n: 1 })
    )
    assert.equal(ret, true)
    await new Promise((r) => setTimeout(r, 0))
    assert.deepEqual(payload, { success: true, n: 1 })
  })

  it('sendExtensionMessage retries once on port closed then succeeds', async () => {
    let calls = 0
    const res = await sendExtensionMessage(
      { action: 'sfChangeSetAssistGate' },
      {
        retries: 1,
        timeoutMs: 500,
        retryDelayMs: 1,
        delay: async () => {},
        getLastError: () =>
          calls === 1
            ? { message: 'The message port closed before a response was received.' }
            : null,
        sendMessage: (_payload, cb) => {
          calls += 1
          if (calls === 1) cb()
          else cb({ success: true })
        }
      }
    )
    assert.equal(calls, 2)
    assert.deepEqual(res, { success: true })
  })

  it('sendExtensionMessage maps lingering port closed to channel', async () => {
    const res = await sendExtensionMessage(
      { action: 'sfChangeSetAssistGate' },
      {
        retries: 0,
        timeoutMs: 200,
        getLastError: () => ({
          message: 'The message port closed before a response was received.'
        }),
        sendMessage: (_payload, cb) => cb()
      }
    )
    assert.equal(res.success, false)
    assert.equal(res.error, 'channel')
    assert.equal(res.reason, 'message_port_closed')
  })

  it('sendExtensionMessage times out when callback never fires', async () => {
    const res = await sendExtensionMessage(
      { action: 'ping' },
      {
        retries: 0,
        timeoutMs: 25,
        sendMessage: () => {},
        getLastError: () => null
      }
    )
    assert.equal(res.success, false)
    assert.equal(res.error, 'timeout')
    assert.equal(res.reason, 'message_timeout')
  })
})

describe('assertToolsAllowed timeout', () => {
  it('exposes default timeout constant', () => {
    assert.ok(ASSERT_TOOLS_ALLOWED_TIMEOUT_MS >= 1000)
  })

  it('returns gate_timeout when snapshot hang exceeds limit', async () => {
    const handler = createPaymentGateMessageHandler({
      assertTimeoutMs: 30,
      storage: {
        local: {
          get: async () =>
            new Promise(() => {
              /* hang */
            })
        },
        session: {
          get: async () => ({}),
          set: async () => {}
        }
      },
      fetchImpl: async () =>
        new Promise(() => {
          /* hang */
        })
    })
    const gate = await handler.assertToolsAllowed()
    assert.equal(gate.ok, false)
    assert.equal(gate.decision, 'blocked')
    assert.equal(gate.reason, 'gate_timeout')
  })

  it('still proceeds when switch is off and snapshot is fast', async () => {
    const handler = createPaymentGateMessageHandler({
      assertTimeoutMs: 1000,
      storage: {
        local: {
          get: async () => ({}),
          set: async () => {},
          remove: async () => {}
        },
        session: {
          get: async () => ({}),
          set: async () => {}
        }
      },
      fetchImpl: async (url) => {
        if (String(url).includes('app_config')) {
          return {
            ok: true,
            status: 200,
            async text() {
              return JSON.stringify([{ key: 'payment_master', value: { enabled: false } }])
            }
          }
        }
        return {
          ok: true,
          status: 200,
          async text() {
            return '[]'
          }
        }
      }
    })
    const gate = await handler.assertToolsAllowed()
    assert.equal(gate.ok, true)
    assert.equal(gate.decision, 'proceed')
    assert.equal(gate.snapshot?.access?.reason, PAYMENT_GATE_REASONS.ALLOWED)
  })

  it('proceeds via tools day ticket without cloud when ticket is valid', async () => {
    const { localCalendarDate } = await import('./dayUnlockKey.js')
    const { TOOLS_DAY_TICKET_KEY } = await import('./toolsDayTicket.js')
    const today = localCalendarDate()
    let fetchCalls = 0
    const localData = {
      [TOOLS_DAY_TICKET_KEY]: { date: today, userId: 'ticket-user', issuedAt: 1 }
    }
    const handler = createPaymentGateMessageHandler({
      assertTimeoutMs: 1000,
      storage: {
        local: {
          get: async (keys) => {
            const list = keys == null ? Object.keys(localData) : Array.isArray(keys) ? keys : [keys]
            const out = {}
            for (const key of list) {
              if (Object.prototype.hasOwnProperty.call(localData, key)) out[key] = localData[key]
            }
            return out
          },
          set: async (obj) => Object.assign(localData, obj),
          remove: async () => {}
        },
        session: {
          get: async () => ({}),
          set: async () => {}
        }
      },
      fetchImpl: async () => {
        fetchCalls += 1
        throw new Error('network should not be required')
      }
    })
    const gate = await handler.assertToolsAllowed()
    assert.equal(gate.ok, true)
    assert.equal(gate.decision, 'proceed')
    assert.equal(gate.via, 'tools_day_ticket')
    assert.equal(fetchCalls, 0)
  })

})
