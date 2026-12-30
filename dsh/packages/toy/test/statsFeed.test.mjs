import assert from 'node:assert/strict'
import test from 'node:test'
import { loadToyStats, setStatsAccount } from '../src/client/statsFeed.ts'

function heldStats() {
  const calls = []
  let finish
  const first = new Promise((resolve) => { finish = resolve })
  return {
    calls,
    finish: () => finish({ id: 1, items: [] }),
    ns: {
      async stats(id, days) {
        calls.push([id, days])
        return id === 1 ? first : { id: 2, items: [] }
      },
    },
  }
}

test('loads stats for a newly listed Toy after an older feed request', async () => {
  setStatsAccount(451)
  const { calls, finish, ns } = heldStats()
  const before = loadToyStats(ns, [{ id: 1, title: 'A' }], 14)
  const progress = []
  const after = loadToyStats(ns, [{ id: 1, title: 'A' }, { id: 2, title: 'B' }], 14, (value) => progress.push(value))
  finish()
  assert.equal((await before).get(1)?.id, 1)
  const data = await after
  assert.equal(data.get(1)?.id, 1)
  assert.equal(data.get(2)?.id, 2)
  assert.deepEqual(calls, [[1, 14], [2, 14]])
  assert.deepEqual(progress.at(-1), { done: 2, total: 2, failed: 0 })
})

test('keeps reusing an in-flight feed for the same Toy list', async () => {
  setStatsAccount(452)
  const { calls, finish, ns } = heldStats()
  const first = loadToyStats(ns, [{ id: 1, title: 'A' }], 14)
  const second = loadToyStats(ns, [{ id: 1, title: 'A' }], 14)
  finish()
  assert.equal(await first, await second)
  assert.deepEqual(calls, [[1, 14]])
})

test('does not start a follow-up request after the account changes', async () => {
  setStatsAccount(453)
  const { calls, finish, ns } = heldStats()
  const first = loadToyStats(ns, [{ id: 1, title: 'A' }], 14)
  const second = loadToyStats(ns, [{ id: 1, title: 'A' }, { id: 2, title: 'B' }], 14)
  setStatsAccount(454)
  finish()
  await Promise.all([first, second])
  assert.deepEqual(calls, [[1, 14]])
})

test('counts only requested Toys in progress after the list is replaced', async () => {
  setStatsAccount(455)
  const { calls, finish, ns } = heldStats()
  const first = loadToyStats(ns, [{ id: 1, title: 'A' }], 14)
  const progress = []
  const second = loadToyStats(ns, [{ id: 2, title: 'B' }], 14, (value) => progress.push(value))
  finish()
  await first
  assert.equal((await second).get(2)?.id, 2)
  assert.deepEqual(calls, [[1, 14], [2, 14]])
  assert.deepEqual(progress.at(-1), { done: 1, total: 1, failed: 0 })
})
