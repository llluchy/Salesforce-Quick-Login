import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createI18n } from 'vue-i18n'
import zhCN from '../i18n/locales/zh-CN.json' with { type: 'json' }
import en from '../i18n/locales/en.json' with { type: 'json' }
import ja from '../i18n/locales/ja.json' with { type: 'json' }
import { decryptFailedMessage } from './decryptToast.js'
import { PAYMENT_CONTACT_EMAILS } from './paymentContact.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'i18n', 'locales')

describe('decryptFailed toast copy', () => {
  for (const locale of ['zh-CN', 'en', 'ja']) {
    it(`${locale} uses email placeholders and avoids raw @ in source`, () => {
      const json = JSON.parse(readFileSync(join(root, `${locale}.json`), 'utf8'))
      const msg = json.toast.decryptFailed
      assert.equal(typeof msg, 'string')
      assert.match(msg, /\{email1\}/)
      assert.match(msg, /\{email2\}/)
      assert.equal(/llluchy@/.test(msg), false)
      assert.equal(/密码不正确|Incorrect password|パスワードが正しくありません/.test(msg), false)
    })
  }

  it('compiles with vue-i18n and injects contact emails', () => {
    const i18n = createI18n({
      legacy: false,
      locale: 'zh-CN',
      messages: { 'zh-CN': zhCN, en, ja }
    })
    const msg = decryptFailedMessage(i18n.global.t)
    assert.match(msg, new RegExp(PAYMENT_CONTACT_EMAILS[0].replace('.', '\\.')))
    assert.match(msg, new RegExp(PAYMENT_CONTACT_EMAILS[1].replace('.', '\\.')))
    assert.equal(msg.includes('{email1}'), false)
  })
})
