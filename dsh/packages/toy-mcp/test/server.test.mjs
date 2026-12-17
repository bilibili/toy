import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { after, test } from 'node:test'

import { createToyService } from '@bilibili/toy-core'
import { createMcpConnection } from '../src/server.js'

const SERVER = fileURLToPath(new URL('../src/server.js', import.meta.url))
const FAKE_TOY = fileURLToPath(new URL('../../toy/test/fixtures/fake-toy.mjs', import.meta.url))
const TOOL_NAMES = [
  'toy_account',
  'toy_history',
  'toy_list',
  'toy_precheck',
  'toy_publish',
  'toy_run',
  'toy_stats',
  'toy_submit',
]

const cleanup = []
after(async () => {
  for (const dir of cleanup) await rm(dir, { recursive: true, force: true })
})

async function tempDir(prefix = 'toy-mcp-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  cleanup.push(dir)
  return dir
}

async function goodPackage() {
  const dir = await tempDir('toy-mcp-pkg-')
  await writeFile(join(dir, 'index.html'), '<!doctype html><html><head><title>Toy</title></head><body><script src="./app.js"></script></body></html>')
  await writeFile(join(dir, 'app.js'), 'console.log(1)')
  return dir
}

class RpcClient {
  constructor({ input, output, onProtocolLine }) {
    this.output = output
    this.nextId = 1
    this.pending = new Map()
    this.clientRequests = []
    this.protocolLines = []
    this.lines = createInterface({ input, crlfDelay: Infinity })
    this.lines.on('line', line => {
      if (line.trim() === '') return
      this.protocolLines.push(line)
      onProtocolLine?.(line)
      let message
      try {
        message = JSON.parse(line)
      } catch {
        for (const pending of this.pending.values()) pending.reject(new Error(`non-JSON stdout line: ${line.slice(0, 120)}`))
        this.pending.clear()
        return
      }
      if (message.id !== undefined && message.method === undefined) {
        const pending = this.pending.get(message.id)
        if (pending === undefined) return
        this.pending.delete(message.id)
        if (message.error !== undefined) pending.reject(new Error(message.error.message ?? 'JSON-RPC error'))
        else pending.resolve(message.result)
        return
      }
      if (message.method !== undefined && message.id !== undefined) {
        this.clientRequests.push(message)
        this.output.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} })}\n`)
      }
    })
  }

  request(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.output.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  notify(method, params = {}) {
    this.output.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }

  async initialize() {
    const result = await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'toy-mcp-test', version: '1.0.0' },
    })
    this.notify('notifications/initialized')
    return result
  }

  close() {
    try { this.lines.close() } catch { /* ignore */ }
  }
}

async function spawnServer(env = {}) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, TOY_BINARY: FAKE_TOY, TOY_MCP_CONFIRMATION: 'deny', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
  child.on('exit', code => {
    for (const pending of client.pending.values()) pending.reject(new Error(`server exited (${code}): ${stderr}`))
  })
  const client = new RpcClient({ input: child.stdout, output: child.stdin })
  await client.initialize()
  return {
    child,
    client,
    stderr: () => stderr,
    async close() {
      client.close()
      child.kill()
      await new Promise(resolve => child.once('exit', resolve))
    },
  }
}

function toolResult(response) {
  assert.ok(Array.isArray(response?.content), 'tools/call returns content blocks')
  return JSON.parse(response.content[0].text)
}

async function readArgv(log) {
  try {
    return (await readFile(log, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line))
  } catch {
    return []
  }
}

test('stdio server lists the shared toy_* tools and runs read-only calls cleanly', async () => {
  const server = await spawnServer()
  try {
    const listed = await server.client.request('tools/list')
    assert.deepEqual(listed.tools.map(tool => tool.name).sort(), TOOL_NAMES)
    for (const tool of listed.tools) {
      assert.equal(typeof tool.description, 'string')
      assert.equal(tool.inputSchema.type, 'object')
    }

    const list = toolResult(await server.client.request('tools/call', { name: 'toy_list', arguments: {} }))
    assert.equal(list.ok, true)
    assert.equal(list.total, 1)
    assert.equal(list.items[0].id, 42)

    const ran = toolResult(await server.client.request('tools/call', { name: 'toy_run', arguments: { command: ['whoami'] } }))
    assert.equal(ran.ok, true)
    assert.deepEqual(ran.data, { uid: 1, name: 'tester' })

    const refused = toolResult(await server.client.request('tools/call', { name: 'toy_run', arguments: { command: ['create', 'x'] } }))
    assert.equal(refused.ok, false)
    assert.equal(refused.error.kind, 'read-only-violation')

    // Every stdout line was valid JSON-RPC.
    for (const line of server.client.protocolLines) JSON.parse(line)
    assert.equal(server.stderr().includes('toy-mcp] toy'), false)
  } finally {
    await server.close()
  }
})

test('stdio server fails closed when no confirmation channel is configured', async () => {
  const dir = await tempDir()
  const log = join(dir, 'argv.log')
  const server = await spawnServer({ FAKE_TOY_LOG: log })
  try {
    const packageDir = await goodPackage()
    const published = toolResult(await server.client.request('tools/call', {
      name: 'toy_publish',
      arguments: { action: 'create', path: packageDir, title: 'Demo', slug: 'demo-toy' },
    }))
    assert.equal(published.ok, true)
    assert.equal(typeof published.pending_id, 'string')
    assert.ok(published.preview_url.includes('preview'))

    let argv = await readArgv(log)
    assert.equal(argv.length, 1)
    assert.equal(argv[0].includes('--yes'), false)

    const submitted = toolResult(await server.client.request('tools/call', {
      name: 'toy_submit',
      arguments: { pending_id: published.pending_id },
    }))
    assert.equal(submitted.ok, false)
    assert.equal(submitted.error.kind, 'confirmation-unavailable')
    argv = await readArgv(log)
    assert.equal(argv.length, 1, 'no submit ran without a confirmation channel')

    const cleared = toolResult(await server.client.request('tools/call', {
      name: 'toy_history',
      arguments: { clear: true },
    }))
    assert.equal(cleared.ok, false)
    assert.equal(cleared.error.kind, 'confirmation-unavailable')
    argv = await readArgv(log)
    assert.equal(argv.some(entry => entry[0] === 'history'), false)
  } finally {
    await server.close()
  }
})

async function inProcessConnection(confirmation) {
  const dir = await tempDir()
  const log = join(dir, 'argv.log')
  const toServer = new PassThrough()
  const fromServer = new PassThrough()
  const config = {
    binary: FAKE_TOY,
    timeoutMs: 5_000,
    uploadTimeoutMs: 5_000,
    loginTimeoutMs: 5_000,
    maxOutputBytes: 8 * 1024 * 1024,
    precheck: 'block',
    pendingTtlMs: 1_800_000,
    env: { FAKE_TOY_LOG: log },
    envScrubPrefixes: [],
  }
  const service = createToyService(config, { info() {}, warn() {} })
  const connection = createMcpConnection({
    input: toServer,
    output: fromServer,
    service,
    confirmation,
    ownerId: 'test-mcp-owner',
  })
  const client = new RpcClient({ input: fromServer, output: toServer })
  await client.initialize()
  return {
    client,
    connection,
    log,
    async close() {
      client.close()
      connection.close()
    },
  }
}

test('in-process MCP confirmation port gates submit and keeps the pending intent on refusal', async () => {
  const confirmations = []
  let approve = false
  const harness = await inProcessConnection(async request => {
    confirmations.push(request)
    return { approved: approve, answer: approve ? 'approve' : 'cancel', channel: 'mcp-elicitation' }
  })
  try {
    const packageDir = await goodPackage()
    const published = toolResult(await harness.client.request('tools/call', {
      name: 'toy_publish',
      arguments: { action: 'create', path: packageDir, title: 'Demo', slug: 'demo-toy' },
    }))
    assert.equal(published.ok, true)

    const refused = toolResult(await harness.client.request('tools/call', {
      name: 'toy_submit',
      arguments: { pending_id: published.pending_id },
    }))
    assert.equal(refused.ok, false)
    assert.equal(refused.cancelled, true)
    assert.equal(confirmations.length, 1)
    assert.equal(confirmations[0].header, 'Submit new Toy for review')
    assert.match(confirmations[0].question, /Submitting uploads the package/)
    assert.match(confirmations[0].detail, /Preview: /)
    let argv = await readArgv(harness.log)
    assert.equal(argv.length, 1)
    assert.equal(argv[0].includes('--yes'), false)

    approve = true
    const submitted = toolResult(await harness.client.request('tools/call', {
      name: 'toy_submit',
      arguments: { pending_id: published.pending_id },
    }))
    assert.equal(submitted.ok, true)
    assert.equal(submitted.submitted, true)
    assert.equal(confirmations.length, 2)
    argv = await readArgv(harness.log)
    assert.equal(argv.length, 2)
    assert.equal(argv[1].includes('--yes'), true)
    assert.deepEqual(argv[1].filter(token => token !== '--yes'), argv[0])
  } finally {
    await harness.close()
  }
})

test('initialize only echoes supported protocol versions and negotiates unknown ones down', async () => {
  async function initializeWith(protocolVersion) {
    const toServer = new PassThrough()
    const fromServer = new PassThrough()
    const connection = createMcpConnection({
      input: toServer,
      output: fromServer,
      service: {},
      confirmation: async () => null,
    })
    const client = new RpcClient({ input: fromServer, output: toServer })
    try {
      return await client.request('initialize', {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: 'negotiation-test', version: '1.0.0' },
      })
    } finally {
      client.close()
      connection.close()
    }
  }
  assert.equal((await initializeWith('2025-03-26')).protocolVersion, '2025-03-26')
  assert.equal((await initializeWith('2099-01-01')).protocolVersion, '2025-06-18')
  assert.equal((await initializeWith('')).protocolVersion, '2025-06-18')
})

test('in-process streaming login returns the auth URL instead of blocking the tool call', async () => {
  const dir = await tempDir()
  const log = join(dir, 'argv.log')
  const toServer = new PassThrough()
  const fromServer = new PassThrough()
  const config = {
    binary: FAKE_TOY,
    timeoutMs: 1_000,
    uploadTimeoutMs: 1_000,
    loginTimeoutMs: 2_000,
    maxOutputBytes: 8 * 1024 * 1024,
    precheck: 'block',
    pendingTtlMs: 1_800_000,
    env: {
      FAKE_TOY_LOG: log,
      FAKE_TOY_LOGIN_URL: 'https://account.bilibili.com/pc/account-pc/auth/oauth?state=1',
      FAKE_TOY_LOGIN_WAIT_MS: '150',
    },
    envScrubPrefixes: [],
  }
  const service = createToyService(config, { info() {}, warn() {} })
  const connection = createMcpConnection({ input: toServer, output: fromServer, service, confirmation: async () => null })
  const client = new RpcClient({ input: fromServer, output: toServer })
  try {
    await client.initialize()
    const started = toolResult(await client.request('tools/call', {
      name: 'toy_account',
      arguments: { action: 'login', noOpen: true },
    }))
    assert.equal(started.ok, true)
    assert.equal(started.status, 'pending')
    assert.equal(started.authUrl, 'https://account.bilibili.com/pc/account-pc/auth/oauth?state=1')
    assert.match(started.next, /action=status/)
  } finally {
    client.close()
    connection.close()
  }
})
