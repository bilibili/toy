import assert from 'node:assert/strict'
import { request as httpRequest } from 'node:http'
import { test } from 'node:test'

import { createMcpConfirmation, loopbackConfirmation } from '../src/confirmation.js'

const REQUEST = {
  toolName: 'toy_submit',
  header: 'Submit new Toy for review',
  question: 'Submit <demo> for review?',
  detail: 'Preview: https://example.com/preview/42',
  confirmLabel: 'Submit for review',
  cancelLabel: 'Not now',
  confirmDescription: 'Uploads and enters the review queue.',
  cancelDescription: 'Keeps the prepared preview; nothing is sent.',
}

test('loopback page shows host-side data, validates Host/Origin and approves once', async () => {
  let openedUrl = ''
  let releaseReady
  const ready = new Promise(resolve => { releaseReady = resolve })
  const pending = loopbackConfirmation(REQUEST, {
    timeoutMs: 5_000,
    openUrl: async url => {
      openedUrl = url
      releaseReady()
      return true
    },
  })
  await ready
  const url = new URL(openedUrl)
  assert.equal(url.hostname, '127.0.0.1')

  // Wrong Host header is rejected (DNS-rebinding/CSRF boundary).
  const badHostStatus = await new Promise((resolve, reject) => {
    const req = httpRequest(url, { headers: { host: 'evil.example' } }, res => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(badHostStatus, 403)

  const page = await fetch(url)
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.match(html, /Submit new Toy for review/)
  assert.match(html, /&lt;demo&gt;/)
  assert.doesNotMatch(html, /<demo>/)

  // Cross-origin POST is rejected.
  const badOrigin = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', Origin: 'https://evil.example' },
    body: 'decision=approve',
  })
  assert.equal(badOrigin.status, 403)

  const approved = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      Origin: url.origin,
      'Sec-Fetch-Site': 'same-origin',
    },
    body: 'decision=approve',
  })
  assert.equal(approved.status, 200)
  assert.deepEqual(await pending, { approved: true, answer: 'approve', channel: 'loopback-page' })

  // One-shot: the listener is gone after settling.
  await assert.rejects(fetch(url))
})

test('loopback page rejects wrong path and missing browser', async () => {
  let openedUrl = ''
  let releaseReady
  const ready = new Promise(resolve => { releaseReady = resolve })
  const pending = loopbackConfirmation(REQUEST, {
    timeoutMs: 5_000,
    openUrl: async url => {
      openedUrl = url
      releaseReady()
      return true
    },
  })
  await ready
  const url = new URL(openedUrl)
  const notFound = await fetch(new URL('/confirm/not-the-nonce', url.origin))
  assert.equal(notFound.status, 404)
  await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', Origin: url.origin, 'Sec-Fetch-Site': 'same-origin' },
    body: 'decision=cancel',
  })
  assert.deepEqual(await pending, { approved: false, answer: 'cancel', channel: 'loopback-page' })

  const unavailable = await loopbackConfirmation(REQUEST, {
    timeoutMs: 1_000,
    openUrl: async () => false,
  })
  assert.equal(unavailable, null)
})

test('elicitation is used when the client advertises it and fails closed otherwise', async () => {
  const requests = []
  const confirm = createMcpConfirmation({
    mode: 'auto',
    getClientCapabilities: () => ({ elicitation: {} }),
    sendRequest: async (method, params) => {
      requests.push({ method, params })
      return { action: 'accept', content: { confirm: true } }
    },
  })
  const result = await confirm(REQUEST, {})
  assert.equal(result.approved, true)
  assert.equal(result.channel, 'mcp-elicitation')
  assert.equal(requests[0].method, 'elicitation/create')
  assert.equal(requests[0].params.requestedSchema.type, 'object')

  let elicitations = 0
  const declined = await createMcpConfirmation({
    mode: 'auto',
    getClientCapabilities: () => ({ elicitation: {} }),
    sendRequest: async () => ({ action: 'accept', content: { confirm: false } }),
  })(REQUEST, {})
  assert.equal(declined.approved, false)

  const deny = createMcpConfirmation({
    mode: 'deny',
    getClientCapabilities: () => ({ elicitation: {} }),
    sendRequest: async () => {
      elicitations += 1
      return { action: 'accept', content: { confirm: true } }
    },
  })
  assert.equal(await deny(REQUEST, {}), null)
  assert.equal(elicitations, 0)

  const broken = await createMcpConfirmation({
    mode: 'elicitation',
    getClientCapabilities: () => undefined,
    sendRequest: async () => {
      throw new Error('no client support')
    },
  })(REQUEST, {})
  assert.equal(broken, null)
})
