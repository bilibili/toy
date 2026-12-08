import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { createToyService, registerLaunchTools, resolveConfig } from '../lib/index.js'
import {
  accountCardView,
  listCardView,
  precheckCardView,
  publishCardView,
  statsCardView,
  submitCardView,
  toolCard,
} from '../src/tool-cards.js'

const FAKE_TOY = fileURLToPath(new URL('./fixtures/fake-toy.mjs', import.meta.url))

test('toolCard wraps valid views, drops failed results, and enforces the 8 KiB cap', () => {
  const wrap = toolCard((_args, value) => ({
    type: 'stack',
    title: 'Test',
    children: [{ type: 'text', text: value.text, extra: undefined }],
  }))

  assert.deepEqual(wrap({}, { ok: false, error: { kind: 'cli', message: 'boom' } }), {})
  const wrapped = wrap({}, { ok: true, text: 'hello' })
  assert.equal(wrapped['dsh-go/view'].type, 'stack')
  assert.equal('extra' in wrapped['dsh-go/view'].children[0], false)

  const oversized = wrap({}, { ok: true, text: 'x'.repeat(9000) })
  assert.deepEqual(oversized, {})
})

test('all core card builders produce compact JSON views under 8 KiB', () => {
  const samples = [
    accountCardView({ action: 'status' }, { ok: true, loggedIn: true, version: 'v0.8.1', user: { uid: 1, name: 'tester' } }),
    accountCardView({ action: 'logout' }, { ok: true, loggedIn: false }),
    listCardView({}, {
      ok: true,
      total: 25,
      page: 1,
      pages: 3,
      hasNext: true,
      items: Array.from({ length: 20 }, (_, i) => ({
        id: i + 1,
        title: `Toy ${i + 1}`,
        slug: `toy-${i + 1}`,
        status: 'published',
      })),
    }),
    statsCardView({}, {
      ok: true,
      id: 42,
      data: {
        items: [{ date: '2026-12-06', pv: 100, uv: 50 }, { date: '2026-12-07', pv: 150, uv: 80 }],
        dyn_stat: { like: 10, favorite: 5, comment: 2, share: 3 },
      },
    }),
    precheckCardView({}, {
      ok: true,
      kind: 'dir',
      errors: 1,
      warnings: 1,
      findings: [
        { severity: 'ERROR', file: 'index.html', message: 'root-relative path' },
        { severity: 'WARN', file: 'app.js', message: 'missing source' },
      ],
    }),
    publishCardView({}, {
      ok: true,
      action: 'create',
      stage: 'preview',
      preview_url: 'https://www.bilibili.com/toy/preview/demo/index.html',
      target: { title: 'Demo Toy' },
      summary: 'Create Demo Toy',
      expires_at: '2026-12-08T16:00:00Z',
    }),
    submitCardView({}, {
      ok: true,
      submitted: true,
      id: 42,
      action: 'create',
      status: 'reviewing',
      preview_url: 'https://www.bilibili.com/toy/demo/index.html',
    }),
  ]

  for (const view of samples) {
    assert.equal(view.type, 'stack')
    assert.ok(typeof view.title === 'string' && view.title.length > 0)
    assert.ok(Buffer.byteLength(JSON.stringify(view), 'utf8') < 8 * 1024)
  }
})

test('registered tools emit dsh-go/view presentationMeta for successful calls', async () => {
  const definitions = new Map()
  const ctx = {
    tools: { register: def => { definitions.set(def.name, def); return () => {} } },
    get: () => undefined,
    logger: { info() {}, warn() {} },
  }
  registerLaunchTools(ctx, createToyService(resolveConfig({ binary: FAKE_TOY }), ctx.logger))

  for (const name of ['toy_account', 'toy_list', 'toy_stats', 'toy_precheck', 'toy_publish', 'toy_submit']) {
    assert.equal(typeof definitions.get(name)?.output?.presentationMeta, 'function', `${name} has presentationMeta`)
  }

  const accountResult = await definitions.get('toy_account').execute({ action: 'status' }, { agent: { id: 'a1' } })
  const meta = definitions.get('toy_account').output.presentationMeta({ action: 'status' }, accountResult)
  assert.equal(meta['dsh-go/view']?.type, 'stack')
})
