import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  nextRailVisibleFromSyncResponse,
  mergeToolFloatVisibleWithGate,
  shouldRemountRail
} from './toolFloatRailSync.js'

describe('shouldRemountRail', () => {
  it('remounts when unknown or visible, not when explicitly hidden', () => {
    assert.equal(shouldRemountRail(null), true)
    assert.equal(shouldRemountRail(true), true)
    assert.equal(shouldRemountRail(false), false)
  })
})

describe('nextRailVisibleFromSyncResponse', () => {
  it('on failure prefers show unless previous was explicit false', () => {
    assert.equal(nextRailVisibleFromSyncResponse(null, null), true)
    assert.equal(nextRailVisibleFromSyncResponse(true, { success: false }), true)
    assert.equal(nextRailVisibleFromSyncResponse(false, { success: false }), false)
  })

  it('adopts definitive success visibility', () => {
    assert.equal(nextRailVisibleFromSyncResponse(false, { success: true, visible: true }), true)
    assert.equal(nextRailVisibleFromSyncResponse(true, { success: true, visible: false }), false)
    assert.equal(nextRailVisibleFromSyncResponse(null, { success: true, visible: true }), true)
  })

  it('keeps showing on loginRequired jitter when already visible', () => {
    assert.equal(
      nextRailVisibleFromSyncResponse(true, { success: true, visible: false, loginRequired: true }),
      true
    )
    assert.equal(
      nextRailVisibleFromSyncResponse(false, { success: true, visible: false, loginRequired: true }),
      false
    )
    // 冷注入未知态不要钉死 false，等解锁后同步/广播
    assert.equal(
      nextRailVisibleFromSyncResponse(null, { success: true, visible: false, loginRequired: true }),
      null
    )
  })
})

describe('mergeToolFloatVisibleWithGate', () => {
  it('does not force-hide display for need-login / need-payment (click still gated)', () => {
    const base = { success: true, visible: true, source: 'cloud' }
    assert.equal(mergeToolFloatVisibleWithGate(base, { ok: false, decision: 'need-login' }).visible, true)
    assert.equal(mergeToolFloatVisibleWithGate(base, { ok: false, decision: 'need-payment' }).visible, true)
    assert.deepEqual(mergeToolFloatVisibleWithGate({ success: true, visible: false }, { ok: false, decision: 'need-login' }), {
      success: true,
      visible: false
    })
  })
})
