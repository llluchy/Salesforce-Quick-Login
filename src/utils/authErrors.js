/**
 * 将 Supabase Auth 英文错误转为当前语言可读文案。
 * @param {unknown} error
 * @param {(key: string) => string} translate vue-i18n / 项目 t
 */
export function localizeAuthErrorMessage(error, translate, fallback = 'auth.loginFailedGeneric') {
  const t = typeof translate === 'function' ? translate : (k) => k
  const raw = String(error?.message || error || '').trim()
  const code = String(error?.code || '').toLowerCase()
  const lower = raw.toLowerCase()

  if (
    code === 'invalid_credentials' ||
    lower.includes('invalid login credentials')
  ) {
    return t('auth.invalidCredentials')
  }

  if (
    code === 'email_not_confirmed' ||
    lower.includes('email not confirmed')
  ) {
    return t('auth.emailNotConfirmed')
  }

  if (
    code === 'user_already_exists' ||
    lower.includes('user already registered') ||
    lower.includes('already been registered')
  ) {
    return t('auth.emailAlreadyRegistered')
  }

  if (
    code === 'over_email_send_rate_limit' ||
    code === 'over_request_rate_limit' ||
    lower.includes('rate limit')
  ) {
    return t('auth.rateLimited')
  }

  if (code === 'email_address_invalid' || /invalid email|email address .*invalid/.test(lower)) {
    return t('auth.emailInvalid')
  }
  if (code === 'email_address_not_authorized' || /error sending (confirmation|recovery) (email|mail)|smtp error/.test(lower)) {
    return t('auth.mailFailed')
  }
  if (error?.name === 'AuthRetryableFetchError' || /failed to fetch|network request failed/.test(lower)) {
    return t('auth.requestUnknown')
  }

  // 我们自己 throw 的 Error（已 i18n、通常无 Auth code）原样返回
  if (!error?.code && raw) {
    return raw
  }

  return t(fallback)
}

// Keep sign-in compatible with existing accounts. New mail requests must use a
// dot-atom local part and DNS host labels. Syntax cannot prove that a mailbox exists.
export function isMailAddressValid(value) {
  if (typeof value !== 'string' || value.length > 254) return false
  const parts = value.split('@')
  if (parts.length !== 2) return false
  const [local, domain] = parts
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(local)) return false
  const labels = domain.split('.')
  return labels.length > 1 && !/^\d+$/.test(labels.at(-1)) &&
    labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
}
