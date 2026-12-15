import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ToyCli } from '../src/cli.js'

test('environment() removes credential-like variables without over-matching', () => {
  const values = {
    DEEPSEEK_API_KEY: 'secret',
    MY_API_TOKEN: 'secret',
    AWS_SECRET_ACCESS_KEY: 'secret',
    DB_PASSWORD: 'secret',
    GOOGLE_APPLICATION_CREDENTIALS: '/secret.json',
    SESSION_COOKIE: 'secret',
    BASIC_AUTH: 'secret',
    NPM_AUTHTOKEN: 'secret',
    TOKENIZERS_PARALLELISM: 'false',
    AUTHOR: 'someone',
    TOY_KEEP: 'yes',
  }
  const saved = {}
  for (const [key, value] of Object.entries(values)) {
    saved[key] = process.env[key]
    process.env[key] = value
  }
  try {
    const env = new ToyCli({ env: { TOY_EXPLICIT: '1' }, envScrubPrefixes: ['DSH_'] }).environment()
    for (const key of [
      'DEEPSEEK_API_KEY',
      'MY_API_TOKEN',
      'AWS_SECRET_ACCESS_KEY',
      'DB_PASSWORD',
      'GOOGLE_APPLICATION_CREDENTIALS',
      'SESSION_COOKIE',
      'BASIC_AUTH',
      'NPM_AUTHTOKEN',
    ]) {
      assert.equal(env[key], undefined, `${key} must be scrubbed`)
    }
    assert.equal(env.TOKENIZERS_PARALLELISM, 'false')
    assert.equal(env.AUTHOR, 'someone')
    assert.equal(env.TOY_KEEP, 'yes')
    assert.equal(env.TOY_EXPLICIT, '1')
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('environment() scrubs adapter-supplied prefixes', () => {
  const saved = process.env.DSH_TEST_VAR
  process.env.DSH_TEST_VAR = 'must-not-leak'
  try {
    assert.equal(new ToyCli({ envScrubPrefixes: ['DSH_'] }).environment().DSH_TEST_VAR, undefined)
    assert.equal(new ToyCli().environment().DSH_TEST_VAR, 'must-not-leak')
  } finally {
    if (saved === undefined) delete process.env.DSH_TEST_VAR
    else process.env.DSH_TEST_VAR = saved
  }
})