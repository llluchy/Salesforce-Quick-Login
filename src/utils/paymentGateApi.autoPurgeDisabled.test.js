import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  invokeEnsureOwnUnpaidGrace,
  invokeTryPurgeOwnDeactivated,
  loadPaymentGateSnapshot
} from './paymentGateApi.js'

describe('auto payment purge disabled', () => {
  it('invokeTryPurgeOwnDeactivated is a no-op stub', async () => {
    const result = await invokeTryPurgeOwnDeactivated({
      accessToken: 'x',
      fetchImpl: async () => {
        throw new Error('must not call network')
      }
    })
    assert.equal(result, false)
  })

  it('invokeEnsureOwnUnpaidGrace is a no-op stub', async () => {
    const result = await invokeEnsureOwnUnpaidGrace({
      accessToken: 'x',
      fetchImpl: async () => {
        throw new Error('must not call network')
      }
    })
    assert.deepEqual(result, { ok: false, reason: 'auto_purge_disabled' })
  })

  it('loadPaymentGateSnapshot does not call purge/grace RPCs', async () => {
    const calls = []
    const fetchImpl = async (url) => {
      calls.push(String(url))
      if (String(url).includes('/app_config')) {
        return new Response(JSON.stringify([{ key: 'payment_master', value: { enabled: true } }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      if (String(url).includes('/user_billing')) {
        return new Response(
          JSON.stringify([
            {
              is_paid: false,
              paid_at: null,
              deactivate_purged_at: null,
              pay_phase_started_at: null,
              unpaid_grace_expires_at: null,
              unpaid_purged_at: null
            }
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (String(url).includes('/user_metadata')) {
        return new Response(
          JSON.stringify([{ payment_choice: 'deactivate', payment_choice_at: 't0' }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      throw new Error('unexpected url ' + url)
    }

    let purged = false
    const snapshot = await loadPaymentGateSnapshot({
      force: true,
      accessToken: 'tok',
      userId: '00000000-0000-0000-0000-000000000099',
      isAuthed: true,
      fetchImpl,
      skipSideEffects: false,
      onPurged: async () => {
        purged = true
      }
    })

    assert.equal(snapshot.switchEnabled, true)
    assert.equal(snapshot.paymentChoice, 'deactivate')
    assert.equal(purged, false)
    assert.equal(calls.some((u) => u.includes('try_purge_own_deactivated')), false)
    assert.equal(calls.some((u) => u.includes('ensure_own_unpaid_grace')), false)
  })
})

describe('boot payment billing with session but locked', () => {
  function mockFetch({ isPaid = true } = {}) {
    const calls = []
    const fetchImpl = async (url) => {
      calls.push(String(url))
      if (String(url).includes('/app_config')) {
        return new Response(JSON.stringify([{ key: 'payment_master', value: { enabled: true } }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      if (String(url).includes('/user_billing')) {
        return new Response(
          JSON.stringify([
            {
              is_paid: isPaid,
              paid_at: isPaid ? '2026-01-01T00:00:00Z' : null,
              deactivate_purged_at: null,
              pay_phase_started_at: null,
              unpaid_grace_expires_at: null,
              unpaid_purged_at: null
            }
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (String(url).includes('/user_metadata')) {
        return new Response(JSON.stringify([{ payment_choice: null, payment_choice_at: null }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      throw new Error('unexpected url ' + url)
    }
    return { calls, fetchImpl }
  }

  it('fetches billing when accessToken present even if isAuthed=false', async () => {
    const { calls, fetchImpl } = mockFetch({ isPaid: true })
    const snapshot = await loadPaymentGateSnapshot({
      force: true,
      accessToken: 'tok',
      userId: '00000000-0000-0000-0000-000000000001',
      isAuthed: false,
      fetchImpl
    })

    assert.equal(snapshot.isPaid, true)
    assert.equal(snapshot.billingReadOk, true)
    assert.equal(snapshot.isAuthed, false)
    assert.equal(snapshot.access.requireLogin, true)
    assert.equal(snapshot.access.requirePayment, false)
    assert.equal(calls.some((u) => u.includes('/user_billing')), true)
  })

  it('without accessToken skips billing and marks unpaid', async () => {
    const { calls, fetchImpl } = mockFetch({ isPaid: true })
    const snapshot = await loadPaymentGateSnapshot({
      force: true,
      accessToken: null,
      userId: null,
      isAuthed: false,
      fetchImpl,
      storage: { local: { get: async () => ({}) }, session: null }
    })

    assert.equal(snapshot.isPaid, false)
    assert.equal(snapshot.billingReadOk, true)
    assert.equal(calls.some((u) => u.includes('/user_billing')), false)
  })
})
