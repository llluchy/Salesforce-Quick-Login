import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  canUnlockWithKey,
  canWriteWithKey,
  isTransientCloudKeyFailure
} from './cloudKeyGate.js'

describe('cloudKeyGate', () => {
  it('allows unlock/write only when verify ok', () => {
    assert.equal(canUnlockWithKey({ ok: true, reason: 'matched' }), true)
    assert.equal(canUnlockWithKey({ ok: true, reason: 'empty' }), true)
    assert.equal(canUnlockWithKey({ ok: false, reason: 'decrypt_failed' }), false)
    assert.equal(canUnlockWithKey({ ok: false, reason: 'query_failed' }), false)
    assert.equal(canUnlockWithKey(null), false)

    assert.equal(canWriteWithKey({ ok: true, reason: 'matched' }), true)
    assert.equal(canWriteWithKey({ ok: false, reason: 'decrypt_failed' }), false)
  })

  it('marks query_failed as transient (do not wipe same-day unlock)', () => {
    assert.equal(isTransientCloudKeyFailure({ ok: false, reason: 'query_failed' }), true)
    assert.equal(isTransientCloudKeyFailure({ ok: false, reason: 'decrypt_failed' }), false)
    assert.equal(isTransientCloudKeyFailure({ ok: true, reason: 'matched' }), false)
    assert.equal(isTransientCloudKeyFailure(null), false)
  })
})
