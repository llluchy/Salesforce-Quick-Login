/**
 * 改密 / 恢复重加密的门闩：先密文、后 Auth；禁止「库里明明有行却当成空表仍改 Auth」。
 */

export function assertEnvFetchComplete({ headCount, rows }) {
  const fetched = Array.isArray(rows) ? rows.length : 0
  const expected = Number(headCount)
  if (!Number.isFinite(expected) || expected < 0) {
    return { ok: false, reason: 'bad_count', headCount, fetched }
  }
  if (expected > 0 && fetched === 0) {
    return { ok: false, reason: 'empty_despite_count', headCount: expected, fetched }
  }
  if (expected !== fetched) {
    return { ok: false, reason: 'count_mismatch', headCount: expected, fetched }
  }
  return { ok: true, headCount: expected, fetched }
}

/** 仅当环境写回并抽检解密成功后才允许改 Auth */
export function canUpdateAuthPassword({ envWriteOk, verifyNewKeyOk }) {
  return envWriteOk === true && verifyNewKeyOk === true
}
