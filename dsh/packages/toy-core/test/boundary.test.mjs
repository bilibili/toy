import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const SRC = fileURLToPath(new URL('../src', import.meta.url))

const files = (await readdir(SRC)).filter(name => name.endsWith('.js'))

test('toy-core only imports itself and Node built-ins', async () => {
  const forbidden = []
  for (const name of files) {
    const text = await readFile(join(SRC, name), 'utf8')
    for (const match of text.matchAll(/\b(?:from|import)\s+['"]([^'"]+)['"]/g)) {
      const specifier = match[1]
      if (specifier.startsWith('node:') || specifier.startsWith('./') || specifier.startsWith('../')) continue
      forbidden.push(`${name}: ${specifier}`)
    }
  }
  assert.deepEqual(forbidden, [], `toy-core must not depend on a harness or UI:\n${forbidden.join('\n')}`)
})

test('toy-core source never mentions DSH or React as a dependency', async () => {
  for (const name of files) {
    const text = await readFile(join(SRC, name), 'utf8')
    assert.doesNotMatch(text, /@deepseek-ai\//, `${name} must not reference @deepseek-ai`)
    assert.doesNotMatch(text, /from ['"]react/, `${name} must not import React`)
  }
})
