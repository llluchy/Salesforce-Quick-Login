import { PAYMENT_CONTACT_EMAILS } from './paymentContact.js'

/** storage / App 共用：避免文案里裸写 @ 触发 vue-i18n linked format */
export function decryptFailedMessage(t) {
  return t('toast.decryptFailed', {
    email1: PAYMENT_CONTACT_EMAILS[0],
    email2: PAYMENT_CONTACT_EMAILS[1]
  })
}

export function decryptCacheFallbackMessage(t) {
  return t('toast.decryptCacheFallback', {
    email1: PAYMENT_CONTACT_EMAILS[0],
    email2: PAYMENT_CONTACT_EMAILS[1]
  })
}
