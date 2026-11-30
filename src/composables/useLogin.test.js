import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

describe('useLogin session reuse', () => {
  it('does not call reuseSfSessionLogin; always uses SOAP / form login', () => {
    const src = readFileSync(resolve(root, 'src/composables/useLogin.js'), 'utf8')
    assert.equal(src.includes('reuseSfSessionLogin'), false)
    assert.equal(src.includes('tryReuseExistingSession'), false)
    assert.match(src, /action:\s*'soapLogin'/)
    assert.match(src, /action:\s*'formPostLogin'/)
  })

  it('background no longer handles reuseSfSessionLogin', () => {
    const src = readFileSync(resolve(root, 'background.js'), 'utf8')
    assert.equal(src.includes('reuseSfSessionLogin'), false)
    assert.equal(src.includes('handleReuseSfSessionLogin'), false)
  })
})
