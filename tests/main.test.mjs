import assert from 'node:assert/strict'
import test from 'node:test'

import { doCheckin, fetchPoints, diagnoseCookie, RAILGUN_DOMAIN } from '../main.js'

const jsonResponse = (payload, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: '',
  json: async () => payload,
})

test('domain is fixed to railgun.info', () => {
  assert.equal(RAILGUN_DOMAIN, 'railgun.info')
})

test('checkin posts only the token, no challenge/proof', async () => {
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    return jsonResponse({ code: 0, points: 2, message: 'Checkin! Got 2 Points' })
  }
  const result = await doCheckin(RAILGUN_DOMAIN, { cookie: 'koa:sess=x; koa:sess.sig=y' })
  assert.equal(result.code, 0)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://railgun.info/api/user/checkin')
  assert.deepEqual(JSON.parse(calls[0].options.body), { token: 'railgun.info' })
})

test('fetchPoints reads points and checkedIn', async () => {
  globalThis.fetch = async (url) => {
    assert.equal(url, 'https://railgun.info/api/user/points')
    return jsonResponse({ code: 0, points: 42, streak: 3, checkedIn: true, history: [] })
  }
  const data = await fetchPoints(RAILGUN_DOMAIN, {})
  assert.equal(data.points, 42)
  assert.equal(data.checkedIn, true)
})

test('cookie diagnosis requires the koa pair', () => {
  assert.deepEqual(diagnoseCookie('koa:sess=x; koa:sess.sig=y').missing, [])
  assert.deepEqual(diagnoseCookie('gld:sess=x; gld:sess.sig=y').missing, [
    'koa:sess',
    'koa:sess.sig',
  ])
})
