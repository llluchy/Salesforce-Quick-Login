import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { allowStorageAccess } from './storageGate.js'

describe('allowStorageAccess', () => {
  it('allows when gate says allow', () => {
    assert.deepEqual(
      allowStorageAccess({ access: { allow: true } }, { forWrite: true }),
      { ok: true, degraded: false }
    )
  })

  it('blocks unpaid writes and reads', () => {
    const snap = { access: { allow: false }, fetchFailed: false }
    assert.equal(allowStorageAccess(snap, { forWrite: true }).ok, false)
    assert.equal(allowStorageAccess(snap, { forWrite: false }).ok, false)
  })

  it('lets reads through when gate fetch failed (RLS decides)', () => {
    const snap = { access: { allow: false }, fetchFailed: true }
    assert.deepEqual(allowStorageAccess(snap, { forWrite: false }), {
      ok: true,
      degraded: true
    })
    assert.equal(allowStorageAccess(snap, { forWrite: true }).ok, false)
  })
})
