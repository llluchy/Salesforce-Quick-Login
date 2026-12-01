import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseRecoveryKeyFile } from './recoveryKeyFile.js'

describe('parseRecoveryKeyFile', () => {
  it('parses v2 download shape', () => {
    const r = parseRecoveryKeyFile({
      type: 'salesforce-quick-login-recovery-key',
      version: 2,
      key: 'abcD',
      x: 'xx',
      y: 'yy'
    })
    assert.deepEqual(r, { d: 'abcD', x: 'xx', y: 'yy' })
  })

  it('parses nested JSON in key', () => {
    const r = parseRecoveryKeyFile({
      key: JSON.stringify({ d: 'ddd', x: '1', y: '2' })
    })
    assert.deepEqual(r, { d: 'ddd', x: '1', y: '2' })
  })

  it('parses top-level d/x/y', () => {
    const r = parseRecoveryKeyFile({ d: 'onlyd', x: 'x', y: 'y', kty: 'EC' })
    assert.equal(r.d, 'onlyd')
  })
})
