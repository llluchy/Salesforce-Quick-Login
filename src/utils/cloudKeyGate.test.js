import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { canUnlockWithKey, canWriteWithKey } from './cloudKeyGate.js'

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
})
