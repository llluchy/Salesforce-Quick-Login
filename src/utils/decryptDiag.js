/**
 * 解密诊断日志（可安全贴给支持方）。
 * 禁止输出：明文密码、完整密文、完整 salt 原文、CryptoKey/JWK。
 */
export const DECRYPT_DIAG_PREFIX = '[SFQL-decrypt]'

export function idSuffix(id, keep = 8) {
  if (!id || typeof id !== 'string') return null
  return id.length <= keep ? id : id.slice(-keep)
}

export function emailDomain(email) {
  if (!email || typeof email !== 'string') return null
  const i = email.lastIndexOf('@')
  return i >= 0 ? email.slice(i + 1) : null
}

/** 密文字段元信息：不输出 iv/ct 内容 */
export function cipherMeta(value) {
  if (value === null || value === undefined) {
    return { empty: true, kind: 'nullish' }
  }
  if (value === '') {
    return { empty: true, kind: 'empty_string' }
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    const hasIv = !!value.iv
    const hasCt = !!value.ct
    return {
      empty: false,
      kind: 'object',
      hasIv,
      hasCt,
      ivLen: hasIv ? String(value.iv).length : 0,
      ctLen: hasCt ? String(value.ct).length : 0
    }
  }
  if (typeof value !== 'string') {
    return { empty: false, kind: typeof value }
  }
  const rawLen = value.length
  if (value === '[]') {
    return { empty: true, kind: 'empty_json_array', rawLen }
  }
  try {
    const parsed = JSON.parse(value)
    if (parsed && typeof parsed === 'object') {
      const hasIv = !!parsed.iv
      const hasCt = !!parsed.ct
      return {
        empty: false,
        kind: 'json',
        hasIv,
        hasCt,
        ivLen: hasIv ? String(parsed.iv).length : 0,
        ctLen: hasCt ? String(parsed.ct).length : 0,
        rawLen
      }
    }
    return { empty: false, kind: 'json_other', rawLen }
  } catch {
    return { empty: false, kind: 'non_json_string', rawLen }
  }
}

export function decryptDiag(event, detail = {}) {
  try {
    // 单行前缀便于控制台过滤；detail 可展开
    console.info(DECRYPT_DIAG_PREFIX, event, detail)
  } catch {
    /* ignore */
  }
}

export function errType(err) {
  if (!err) return 'unknown'
  if (err instanceof Error) return err.name || 'Error'
  return typeof err
}

export function errMsg(err) {
  if (!err) return null
  if (err instanceof Error) return err.message || String(err)
  return String(err)
}
