import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { extractOAuthUrl } from '../src/cli.js'
import { createToyService, resolveConfig } from '../lib/index.js'

const FAKE_TOY = fileURLToPath(new URL('./fixtures/fake-toy.mjs', import.meta.url))

test('extractOAuthUrl extracts plain URLs, OSC-8 hyperlinks, and strips trailing punctuation', () => {
  const osc8 = '请打开：\n\u001b]8;;https://passport.bilibili.com/oauth?code=123\u0007点击打开\u001b]8;;\u0007\n'
  assert.equal(extractOAuthUrl(osc8), 'https://passport.bilibili.com/oauth?code=123')

  const plain = '请复制：https://passport.bilibili.com/login?token=abc)。'
  assert.equal(extractOAuthUrl(plain), 'https://passport.bilibili.com/login?token=abc')

  const docsFirst = '文档参考 https://www.bilibili.com/toy/docs\n请授权：\nhttps://account.bilibili.com/pc/account-pc/auth/oauth?state=1'
  assert.equal(extractOAuthUrl(docsFirst), 'https://account.bilibili.com/pc/account-pc/auth/oauth?state=1')

  assert.equal(extractOAuthUrl('no link here'), undefined)
})

test('startLogin streams authUrl before process exit, deduplicates concurrent calls, and completes', async () => {
  const url = 'https://passport.bilibili.com/oauth/authorize?client_id=test'
  const service = createToyService(
    resolveConfig({
      binary: FAKE_TOY,
      loginTimeoutMs: 10_000,
      env: {
        FAKE_TOY_LOGIN_URL: url,
        FAKE_TOY_LOGIN_WAIT_MS: '250',
      },
    }),
    { info() {}, warn() {} },
  )

  const started = await service.startLogin(false)
  assert.equal(started.ok, true)
  assert.equal(started.status, 'pending')
  assert.equal(started.authUrl, url)

  // Calling startLogin again while pending returns the same active session.
  const second = await service.startLogin(false)
  assert.equal(second.status, 'pending')
  assert.equal(second.authUrl, url)

  let finalState = await service.loginStatus()
  for (let i = 0; i < 30 && finalState.status === 'pending'; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 40))
    finalState = await service.loginStatus()
  }
  assert.equal(finalState.ok, true)
  assert.equal(finalState.status, 'succeeded')
  assert.equal(finalState.authUrl, url)
  assert.equal(finalState.account?.loggedIn, true)
  assert.equal(finalState.account?.user?.uid, 1)
})

test('cancelLogin terminates the pending login child process cleanly', async () => {
  const url = 'https://passport.bilibili.com/oauth/authorize?client_id=cancel-test'
  const service = createToyService(
    resolveConfig({
      binary: FAKE_TOY,
      loginTimeoutMs: 30_000,
      env: {
        FAKE_TOY_LOGIN_URL: url,
        FAKE_TOY_LOGIN_WAIT_MS: '15000',
      },
    }),
    { info() {}, warn() {} },
  )

  const started = await service.startLogin(true)
  assert.equal(started.status, 'pending')
  assert.equal(started.authUrl, url)

  const cancelled = await service.cancelLogin()
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal((await service.loginStatus()).status, 'cancelled')
})
