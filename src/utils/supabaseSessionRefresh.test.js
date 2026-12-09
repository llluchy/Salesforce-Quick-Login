import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ensureFreshSupabaseSession,
  sessionAccessTokenNeedsRefresh
} from './supabaseSessionRefresh.js'

describe('supabaseSessionRefresh', () => {
  it('detects near-expiry access tokens', () => {
    const now = 1_700_000_000_000
    assert.equal(
      sessionAccessTokenNeedsRefresh(
        {
          access_token: 'a',
          refresh_token: 'r',
          expires_at: Math.floor(now / 1000) - 10
        },
        now
      ),
      true
    )
    assert.equal(
      sessionAccessTokenNeedsRefresh(
        {
          access_token: 'a',
          refresh_token: 'r',
          expires_at: Math.floor(now / 1000) + 3600
        },
        now
      ),
      false
    )
    assert.equal(sessionAccessTokenNeedsRefresh({ access_token: 'a' }, now), false)
  })

  it('refreshes and persists session when forced', async () => {
    const store = {
      [Symbol.for('session')]: null
    }
    const storage = {
      local: {
        get: async () => ({
          __sf_supabase_session: {
            access_token: 'old',
            refresh_token: 'rt',
            expires_at: Math.floor(Date.now() / 1000) - 5,
            user: { id: 'u1', email: 'a@b.c' }
          }
        }),
        set: async (obj) => {
          store.saved = obj.__sf_supabase_session
        }
      }
    }

    const fetchImpl = async (url, init) => {
      assert.match(String(url), /grant_type=refresh_token/)
      assert.equal(init.method, 'POST')
      const body = JSON.parse(init.body)
      assert.equal(body.refresh_token, 'rt')
      return new Response(
        JSON.stringify({
          access_token: 'new',
          refresh_token: 'rt2',
          expires_in: 3600,
          user: { id: 'u1', email: 'a@b.c' }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const next = await ensureFreshSupabaseSession({
      storage,
      fetchImpl,
      supabaseUrl: 'https://example.supabase.co',
      anonKey: 'anon',
      force: true
    })

    assert.equal(next.access_token, 'new')
    assert.equal(next.refresh_token, 'rt2')
    assert.equal(store.saved.access_token, 'new')
  })

  it('keeps old session when refresh HTTP fails', async () => {
    const session = {
      access_token: 'old',
      refresh_token: 'rt',
      expires_at: Math.floor(Date.now() / 1000) - 5,
      user: { id: 'u1' }
    }
    const next = await ensureFreshSupabaseSession({
      session,
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: 'invalid' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        }),
      supabaseUrl: 'https://example.supabase.co',
      anonKey: 'anon',
      force: true
    })
    assert.equal(next.access_token, 'old')
  })
})
