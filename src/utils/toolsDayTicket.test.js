import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { localCalendarDate } from './dayUnlockKey.js'
import {
  TOOLS_DAY_TICKET_KEY,
  TOOLS_DEVICE_WARN_KEY,
  hasValidToolsDayTicket,
  isToolsDayTicketValid,
  issueToolsDayTicket,
  readToolsDayTicket,
  readToolsDeviceWarn,
  revokeToolsDayTicket,
  setToolsDeviceWarn,
  syncToolsDayTicketFromMainGate
} from './toolsDayTicket.js'
import { PAYMENT_GATE_REASONS, resolvePaymentAccess } from './paymentAccess.js'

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

describe('toolsDayTicket', () => {
  it('isToolsDayTicketValid requires today + userId', () => {
    const today = localCalendarDate()
    assert.equal(isToolsDayTicketValid(null), false)
    assert.equal(isToolsDayTicketValid({ date: today }), false)
    assert.equal(
      isToolsDayTicketValid({ date: today, userId: 'u1' }),
      true
    )
    assert.equal(
      isToolsDayTicketValid({ date: today, userId: 'u1' }, { userId: 'u2' }),
      false
    )
    assert.equal(
      isToolsDayTicketValid({ date: '1999-01-01', userId: 'u1' }),
      false
    )
  })

  it('expires the ticket at the scheduled cutoff even on the same day', async () => {
    const storage = createMemoryStorage()
    const snapshot = {
      fetchedAt: Date.now() - 2000,
      policy: { state: 'scheduled', now: '2027-01-01T00:00:00Z', start: '2027-01-01T00:00:01Z' }
    }
    const ticket = await issueToolsDayTicket({ snapshot, userId: 'user-a', storage })
    assert.equal(ticket.expires, snapshot.fetchedAt + 1000)
    assert.equal(await hasValidToolsDayTicket(storage), false)
  })

  it('issue / read / revoke round-trip', async () => {
    const storage = createMemoryStorage()
    const ticket = await issueToolsDayTicket({ userId: 'user-a', storage })
    assert.equal(ticket.userId, 'user-a')
    assert.equal(ticket.date, localCalendarDate())
    assert.equal(await hasValidToolsDayTicket(storage, { userId: 'user-a' }), true)
    assert.deepEqual(await readToolsDayTicket(storage), ticket)
    await revokeToolsDayTicket(storage)
    assert.equal(await hasValidToolsDayTicket(storage), false)
    assert.equal(storage.local.data[TOOLS_DAY_TICKET_KEY], undefined)
    assert.equal(storage.local.data[TOOLS_DEVICE_WARN_KEY], undefined)
  })

  it('device warn is same-day only', async () => {
    const storage = createMemoryStorage()
    await setToolsDeviceWarn(true, storage)
    assert.equal(await readToolsDeviceWarn(storage), true)
    storage.local.data[TOOLS_DEVICE_WARN_KEY] = { at: 1, date: '1999-01-01' }
    assert.equal(await readToolsDeviceWarn(storage), false)
  })

  it('main force unpaid revokes; network failure keeps ticket', async () => {
    const storage = createMemoryStorage()
    await issueToolsDayTicket({ userId: 'user-a', storage })

    const kept = await syncToolsDayTicketFromMainGate({
      storage,
      force: true,
      userId: 'user-a',
      snapshot: {
        switchEnabled: true,
        switchReadOk: false,
        billingReadOk: false,
        fetchFailed: true,
        isPaid: false,
        access: resolvePaymentAccess({
          switchEnabled: true,
          isAuthed: true,
          isPaid: false,
          fetchFailed: true
        })
      }
    })
    assert.equal(kept, 'kept')
    assert.equal(await hasValidToolsDayTicket(storage, { userId: 'user-a' }), true)

    const revoked = await syncToolsDayTicketFromMainGate({
      storage,
      force: true,
      userId: 'user-a',
      snapshot: {
        switchEnabled: true,
        switchReadOk: true,
        billingReadOk: true,
        fetchFailed: false,
        isPaid: false,
        access: resolvePaymentAccess({
          switchEnabled: true,
          isAuthed: true,
          isPaid: false
        })
      }
    })
    assert.equal(revoked, 'revoked')
    assert.equal(await hasValidToolsDayTicket(storage), false)
    assert.equal(
      resolvePaymentAccess({
        switchEnabled: true,
        isAuthed: true,
        isPaid: false
      }).reason,
      PAYMENT_GATE_REASONS.PAYMENT_REQUIRED
    )
  })

  it('non-force unpaid does not revoke', async () => {
    const storage = createMemoryStorage()
    await issueToolsDayTicket({ userId: 'user-a', storage })
    const result = await syncToolsDayTicketFromMainGate({
      storage,
      force: false,
      userId: 'user-a',
      snapshot: {
        switchEnabled: true,
        switchReadOk: true,
        billingReadOk: true,
        fetchFailed: false,
        isPaid: false,
        access: resolvePaymentAccess({
          switchEnabled: true,
          isAuthed: true,
          isPaid: false
        })
      }
    })
    assert.equal(result, 'kept')
    assert.equal(await hasValidToolsDayTicket(storage, { userId: 'user-a' }), true)
  })

  it('allow issues ticket', async () => {
    const storage = createMemoryStorage()
    const result = await syncToolsDayTicketFromMainGate({
      storage,
      force: true,
      userId: 'user-b',
      snapshot: {
        switchEnabled: true,
        switchReadOk: true,
        billingReadOk: true,
        fetchFailed: false,
        isPaid: true,
        cacheUserId: 'user-b',
        access: resolvePaymentAccess({
          switchEnabled: true,
          isAuthed: true,
          isPaid: true
        })
      }
    })
    assert.equal(result, 'issued')
    assert.equal(await hasValidToolsDayTicket(storage, { userId: 'user-b' }), true)
  })
})
