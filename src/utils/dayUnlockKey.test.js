import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DAY_UNLOCK_STORAGE_KEY,
  SESSION_KEY_UNLOCK_DAY,
  isDayUnlockPackValid,
  isSameUnlockDay,
  localCalendarDate
} from './dayUnlockKey.js'

describe('dayUnlockKey', () => {
  it('localCalendarDate 使用本地日历而非 UTC ISO', () => {
    const localMidnight = new Date(2026, 11, 3, 0, 30, 0) // 本地 2026-12-03 00:30
    assert.equal(localCalendarDate(localMidnight), '2026-12-03')
    // UTC 可能仍是 12-02，本地仍应是 12-03
    assert.notEqual(localCalendarDate(localMidnight), undefined)
  })

  it('isDayUnlockPackValid 仅当日 jwk 有效', () => {
    const today = localCalendarDate()
    assert.equal(isDayUnlockPackValid({ date: today, jwk: { k: 'x' } }, today), true)
    assert.equal(isDayUnlockPackValid({ date: '1999-01-01', jwk: { k: 'x' } }, today), false)
    assert.equal(isDayUnlockPackValid({ date: today }, today), false)
    assert.equal(isDayUnlockPackValid(null, today), false)
  })

  it('isSameUnlockDay 匹配本地日', () => {
    const today = localCalendarDate()
    assert.equal(isSameUnlockDay(today, today), true)
    assert.equal(isSameUnlockDay('', today), false)
    assert.equal(isSameUnlockDay(null, today), false)
  })

  it('存储键稳定', () => {
    assert.equal(DAY_UNLOCK_STORAGE_KEY, '__sf_day_unlock')
    assert.equal(SESSION_KEY_UNLOCK_DAY, 'sf_unlock_day')
  })
})
