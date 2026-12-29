/** Setup 与 Lightning 使用同一个 My Domain API 主机，保留完整的 Sandbox 前缀。 */
export function normalizeSfHostname(host) {
  if (!host) return host
  return String(host).trim().toLowerCase()
    .replace(/^\./, '')
    .replace(/\.mcas\.ms$/, '')
    .replace(/\.my\.salesforce-setup\.com$/, '.my.salesforce.com')
    .replace(/\.lightning\.force\./, '.my.salesforce.')
}
