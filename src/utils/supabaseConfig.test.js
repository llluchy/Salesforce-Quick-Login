import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { RECOVERY_PAGE_URL, WELCOME_PAGE_URL } from './supabaseConfig.js'

describe('supabaseConfig pages URLs', () => {
  it('points welcome/recovery to current GitHub Pages repo path', () => {
    assert.match(WELCOME_PAGE_URL, /^https:\/\/llluchy\.github\.io\/Salesforce-Quick-Login\/welcome\.html$/)
    assert.match(RECOVERY_PAGE_URL, /^https:\/\/llluchy\.github\.io\/Salesforce-Quick-Login\/recover\.html$/)
    assert.equal(WELCOME_PAGE_URL.includes('salesforce-login-extension-vue'), false)
    assert.equal(RECOVERY_PAGE_URL.includes('salesforce-login-extension-vue'), false)
  })
})
