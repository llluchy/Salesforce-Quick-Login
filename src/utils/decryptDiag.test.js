import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DECRYPT_DIAG_PREFIX,
  cipherMeta,
  emailDomain,
  idSuffix
} from './decryptDiag.js'

describe('decryptDiag helpers', () => {
  it('masks ids and emails safely', () => {
    assert.equal(idSuffix('7dc87e7d-4a14-4f83-a36c-bc35179818b2'), '179818b2')
    assert.equal(idSuffix('short'), 'short')
    assert.equal(emailDomain('liu.yudong@itforce.co.jp'), 'itforce.co.jp')
    assert.equal(DECRYPT_DIAG_PREFIX, '[SFQL-decrypt]')
  })

  it('describes ciphertext without leaking payload', () => {
    const ct = 'ZGVmZ2hpamtsbW5vcA=='
    const meta = cipherMeta(JSON.stringify({ iv: 'YWJj', ct }))
    assert.equal(meta.kind, 'json')
    assert.equal(meta.hasIv, true)
    assert.equal(meta.hasCt, true)
    assert.equal(meta.ivLen > 0, true)
    assert.equal(JSON.stringify(meta).includes(ct), false)
    assert.deepEqual(cipherMeta(null), { empty: true, kind: 'nullish' })
    assert.deepEqual(cipherMeta(''), { empty: true, kind: 'empty_string' })
  })
})
