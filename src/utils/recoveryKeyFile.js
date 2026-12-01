/**
 * 解析恢复密钥文件内容（与 docs/recover.html 保持一致）。
 * 支持：v2 { key, x, y }、key 内嵌 JSON、顶层 { d, x, y }。
 */
export function parseRecoveryKeyFile(data) {
  if (!data || typeof data !== 'object') throw new Error('文件不是 JSON 对象')
  if (data.d && (data.x || data.y || data.crv || data.kty)) {
    return { d: data.d, x: data.x || null, y: data.y || null }
  }
  if (typeof data.key === 'string') {
    const trimmed = data.key.trim()
    if (trimmed.startsWith('{')) {
      try {
        const inner = JSON.parse(trimmed)
        if (inner && inner.d) {
          return { d: inner.d, x: inner.x || data.x || null, y: inner.y || data.y || null }
        }
      } catch {
        /* fall through */
      }
    }
    return { d: data.key, x: data.x || null, y: data.y || null }
  }
  throw new Error('文件格式不正确，未找到密钥数据')
}
