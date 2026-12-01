import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'i18n', 'locales')

describe('decryptFailed toast copy', () => {
  for (const locale of ['zh-CN', 'en', 'ja']) {
    it(`${locale} does not tell users the password is wrong`, () => {
      const json = JSON.parse(readFileSync(join(root, `${locale}.json`), 'utf8'))
      const msg = json.toast.decryptFailed
      assert.equal(typeof msg, 'string')
      assert.match(msg, /llluchy@outlook\.com/)
      assert.match(msg, /llluchy@qq\.com/)
      assert.equal(/密码不正确|Incorrect password|パスワードが正しくありません/.test(msg), false)
    })
  }
})
