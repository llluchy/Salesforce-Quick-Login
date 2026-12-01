import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  collectLoginDeviceInfo,
  fetchClientIp,
  parseBrowserLabel,
  parseDeviceLabel
} from './loginDeviceInfo.js'

describe('parseBrowserLabel', () => {
  it('parses Chrome / Edge / Firefox / Safari', () => {
    assert.equal(
      parseBrowserLabel(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      ),
      'Chrome 120'
    )
    assert.equal(
      parseBrowserLabel(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0'
      ),
      'Edge 120'
    )
    assert.equal(
      parseBrowserLabel(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:121.0) Gecko/20100101 Firefox/121.0'
      ),
      'Firefox 121'
    )
    assert.equal(
      parseBrowserLabel(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15'
      ),
      'Safari 17'
    )
  })

  it('returns null for empty UA', () => {
    assert.equal(parseBrowserLabel(''), null)
    assert.equal(parseBrowserLabel(null), null)
  })
})

describe('parseDeviceLabel', () => {
  it('prefers chrome platformInfo', () => {
    assert.equal(
      parseDeviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', { os: 'win' }),
      'Windows 10/11'
    )
    assert.equal(parseDeviceLabel('', { os: 'linux' }), 'Linux')
    assert.equal(parseDeviceLabel('Macintosh', { os: 'mac' }), 'macOS')
  })

  it('falls back to UA', () => {
    assert.equal(
      parseDeviceLabel('Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36'),
      'Chrome OS'
    )
    assert.equal(parseDeviceLabel('iPhone'), 'iOS')
  })
})

describe('fetchClientIp / collectLoginDeviceInfo', () => {
  it('returns null when fetch fails', async () => {
    const ip = await fetchClientIp(async () => {
      throw new Error('network')
    })
    assert.equal(ip, null)
  })

  it('collects device snapshot with injected deps', async () => {
    const info = await collectLoginDeviceInfo({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      platformInfo: { os: 'win' },
      ip: '203.0.113.10'
    })
    assert.deepEqual(info, {
      device: 'Windows 10/11',
      browser: 'Chrome 120',
      ip: '203.0.113.10',
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    })
  })
})
