import test from 'node:test'
import assert from 'node:assert/strict'
import { TOY_PUBLISH_CARD, registerToyPublishCard } from '../lib/index.js'

test('registers a Toy publish confirmation action card', async () => {
  let kind
  const records = []
  const ctx = { get: name => name === 'actionCards' ? { register: value => { kind = value; return () => {} }, record: (...args) => records.push(args) } : undefined }
  const service = { submitPublish: async (pendingId, ownerId) => ({ ok: true, id: 42, status: 'pending', action: 'create', pendingId, ownerId }) }
  const dispose = registerToyPublishCard(ctx, service)
  assert.equal(typeof dispose, 'function')
  assert.equal(kind.action, TOY_PUBLISH_CARD)
  assert.equal(kind.verbs.submit.writes, true)
  const parsed = kind.details.safeParse({ pendingId: 'p1', title: 'Demo', summary: 'Ready', previewUrl: 'https://example.com/p', action: 'create' })
  assert.equal(parsed.success, true)
  const result = await kind.act({ id: 'agent-1' }, { cardId: 'card-1', action: TOY_PUBLISH_CARD, details: parsed.data }, 'submit')
  assert.equal(result.status, 'settled')
  assert.equal(result.decision.phase, 'submitted')
  assert.equal(result.decision.data.id, 42)
  assert.equal(records.length, 1)
})

test('rejects missing card details and unknown card verbs', async () => {
  let kind
  const records = []
  const ctx = { get: name => name === 'actionCards' ? { register: value => { kind = value; return () => {} }, record: (...args) => records.push(args) } : undefined }
  registerToyPublishCard(ctx, { submitPublish: async () => ({ ok: true }) })
  assert.equal(kind.details.safeParse({}).success, false)
  const result = await kind.act({ id: 'agent-1' }, { cardId: 'card-1', action: TOY_PUBLISH_CARD, details: { pendingId: 'p1', title: 'Demo', summary: '' } }, 'unknown')
  assert.equal(result.status, 'refused')
})
