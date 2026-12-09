/**
 * 付费制门闩：主密钥必须能解开云端密文，才允许解锁进主页 / 写回 environments。
 * 禁止「本地残留密钥 / 未校验密钥」盖写云端。
 */

import {
  decryptDiag,
  errMsg,
  idSuffix
} from './decryptDiag.js'

/**
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {CryptoKey} key
 * @returns {Promise<{ ok: boolean, reason: string, error?: string, tried?: number }>}
 */
export async function verifyCloudKey(supabase, key) {
  if (!supabase || !key) {
    decryptDiag('verify_key_skip', { reason: !supabase ? 'no_client' : 'no_key' })
    return { ok: false, reason: 'no_client' }
  }
  const { data, error } = await supabase
    .from('environments')
    .select('id, username')
    .eq('is_deleted', false)
    .limit(8)
  if (error) {
    decryptDiag('verify_key_query_failed', { errMsg: error.message, errCode: error.code || null })
    return { ok: false, reason: 'query_failed', error: error.message }
  }
  if (!data?.length) {
    decryptDiag('verify_key_empty', { rowCount: 0 })
    return { ok: true, reason: 'empty' }
  }

  const { decryptField } = await import('./crypto.js')
  let tried = 0
  const failSamples = []
  for (const row of data) {
    if (!row?.username) continue
    tried += 1
    try {
      await decryptField(row.username, key, {
        envId: row.id,
        field: 'username',
        quiet: true
      })
      decryptDiag('verify_key_matched', {
        tried,
        sampleIdSuffix: idSuffix(row.id),
        rowCount: data.length
      })
      return { ok: true, reason: 'matched' }
    } catch (e) {
      if (failSamples.length < 3) {
        failSamples.push({
          envIdSuffix: idSuffix(row.id),
          errMsg: errMsg(e)
        })
      }
    }
  }
  if (tried === 0) {
    decryptDiag('verify_key_no_ciphertext', { rowCount: data.length })
    return { ok: true, reason: 'no_ciphertext' }
  }
  decryptDiag('verify_key_decrypt_failed', {
    tried,
    rowCount: data.length,
    failSamples
  })
  return { ok: false, reason: 'decrypt_failed', tried }
}

/** 解锁进主页：必须明确通过云端抽检 */
export function canUnlockWithKey(verifyResult) {
  return verifyResult?.ok === true
}

/**
 * 网络/权限导致抽检失败：不能当「钥错」，也不该毁掉当日解锁包装。
 * 同日已验过钥后，遇此情况应静默续用，避免误踢未登录。
 */
export function isTransientCloudKeyFailure(verifyResult) {
  return verifyResult?.ok === false && verifyResult?.reason === 'query_failed'
}

/** 写回云端：同样必须能解现有密文（空库放行） */
export function canWriteWithKey(verifyResult) {
  return verifyResult?.ok === true
}
