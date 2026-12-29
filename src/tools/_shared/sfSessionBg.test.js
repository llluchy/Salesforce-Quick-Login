import assert from 'node:assert/strict'
import { test } from 'node:test'
import { discoverSfSessions, getSession, normalizeSfHostname } from './sfSessionBg.js'
import { pickEnvForPage, SfRestClient } from './sfApi.js'
import { toLightningHostname } from '../soql/objectDetailModel.js'
import { planPanelToolOpen } from '../../utils/panelTools.js'

const setup = 'acme--qa.sandbox.my.salesforce-setup.com'
const lightning = 'acme--qa.sandbox.lightning.force.com'
const api = 'acme--qa.sandbox.my.salesforce.com'
const tab = { id: 1, url: 'https://' + setup + '/lightning/setup/SetupOneHome/home' }

function mockBrowser(t, cookies) {
  const previous = globalThis.chrome
  t.after(() => { globalThis.chrome = previous })
  globalThis.chrome = {
    cookies: {
      getAll: async ({ domain }) => cookies.filter(c =>
        !domain || c.domain === domain || c.domain.endsWith('.' + domain)),
      get: async () => null
    },
    tabs: { query: async () => [tab], get: async () => tab }
  }
}

test('Setup, Lightning and My Domain share an API host and object links', () => {
  for (const host of [setup, lightning, api, '.' + setup, setup.toUpperCase() + '.mcas.ms']) {
    assert.equal(normalizeSfHostname(host), api)
    assert.equal(new SfRestClient({ hostname: host }).baseUrl, 'https://' + api)
    assert.equal(toLightningHostname(host), lightning)
  }
  assert.equal(normalizeSfHostname('acme.my.salesforce-setup.com'), 'acme.my.salesforce.com')
  assert.equal(normalizeSfHostname(setup + '.example.org'), setup + '.example.org')
})

test('Setup selects the exact sandbox when several orgs are open', async t => {
  mockBrowser(t, [
    { domain: 'acme--dev.sandbox.my.salesforce.com', value: 'dev!other' },
    { domain: setup, value: 'qa!setup' },
    { domain: lightning, value: 'qa!lightning' },
    { domain: '.' + api, value: 'qa!api' }
  ])
  const envs = await discoverSfSessions({ validate: false })
  assert.equal(envs.length, 2)
  for (const tool of ['apex-log', 'soql']) {
    const plan = planPanelToolOpen(tool, tab)
    const env = pickEnvForPage(envs, plan)
    assert.equal(env.hostname, api)
    assert.equal(env.sessionId, 'qa!api')
  }
  assert.equal(planPanelToolOpen('object-search', tab).type, 'open-object-search')
  assert.deepEqual(await getSession(setup), { key: 'qa!api', hostname: api })
})

test('Setup without an API cookie falls back to the same sandbox Lightning session', async t => {
  mockBrowser(t, [
    { domain: 'other.' + api, value: 'dev!other' },
    { domain: api, value: 'invalid' },
    { domain: lightning, value: 'qa!lightning' }
  ])
  assert.deepEqual(await getSession(setup), { key: 'qa!lightning', hostname: api })
})

test('Setup-only session stays discoverable through the API hostname', async t => {
  mockBrowser(t, [{ domain: setup, value: 'qa!setup' }])
  assert.deepEqual(await getSession(api), { key: 'qa!setup', hostname: api })
  assert.equal(await getSession('other--qa.sandbox.my.salesforce-setup.com'), null)
})
