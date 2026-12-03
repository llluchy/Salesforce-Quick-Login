import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  nextRailVisibleFromSyncResponse,
  mergeToolFloatVisibleWithGate
} from './toolFloatRailSync.js'

describe('nextRailVisibleFromSyncResponse', () => {
  it('keeps previous when response fails or empty', () => {
    assert.equal(nextRailVisibleFromSyncResponse(true, null), true)
    assert.equal(nextRailVisibleFromSyncResponse(true, { success: false }), true)
    assert.equal(nextRailVisibleFromSyncResponse(true, { success: false, error: 'channel' }), true)
    assert.equal(nextRailVisibleFromSyncResponse(false, { success: false }), false)
  })

  it('adopts definitive success visibility', () => {
    assert.equal(nextRailVisibleFromSyncResponse(false, { success: true, visible: true }), true)
    assert.equal(nextRailVisibleFromSyncResponse(true, { success: true, visible: false }), false)
  })
})

describe('mergeToolFloatVisibleWithGate', () => {
  it('passes through when preference hidden or gate ok', () => {
    assert.deepEqual(mergeToolFloatVisibleWithGate({ success: true, visible: false }, { ok: false, decision: 'need-login' }), {
      success: true,
      visible: false
    })
    assert.deepEqual(mergeToolFloatVisibleWithGate({ success: true, visible: true }, { ok: true }), {
      success: true,
      visible: true
    })
  })

  it('force-hides only on definitive need-login / need-payment', () => {
    const base = { success: true, visible: true, source: 'cloud' }
    assert.equal(
      mergeToolFloatVisibleWithGate(base, { ok: false, decision: 'need-login', reason: 'login_required' }).visible,
      false
    )
    assert.equal(
      mergeToolFloatVisibleWithGate(base, { ok: false, decision: 'need-payment', reason: 'payment_required' }).visible,
      false
    )
  })

  it('keeps preference visible on gate fetch failure / uncertain block', () => {
    const base = { success: true, visible: true, source: 'cloud' }
    const uncertain = mergeToolFloatVisibleWithGate(base, {
      ok: false,
      decision: 'blocked',
      reason: 'switch_fetch_failed'
    })
    assert.equal(uncertain.visible, true)
    assert.equal(uncertain.paymentGateUncertain, true)

    const thrownShape = mergeToolFloatVisibleWithGate(base, null)
    assert.equal(thrownShape.visible, true)
  })
})
