import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { assertEnvFetchComplete, canUpdateAuthPassword } from './passwordReencrypt.js'

describe('passwordReencrypt gates', () => {
  it('blocks Auth when cloud has rows but fetch returned empty', () => {
    const r = assertEnvFetchComplete({ headCount: 7, rows: [] })
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'empty_despite_count')
  })

  it('blocks Auth on count mismatch', () => {
    const r = assertEnvFetchComplete({ headCount: 7, rows: [{}, {}] })
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'count_mismatch')
  })

  it('allows empty account', () => {
    assert.equal(assertEnvFetchComplete({ headCount: 0, rows: [] }).ok, true)
  })

  it('requires env write + new-key verify before Auth', () => {
    assert.equal(canUpdateAuthPassword({ envWriteOk: true, verifyNewKeyOk: true }), true)
    assert.equal(canUpdateAuthPassword({ envWriteOk: true, verifyNewKeyOk: false }), false)
    assert.equal(canUpdateAuthPassword({ envWriteOk: false, verifyNewKeyOk: true }), false)
  })
})
