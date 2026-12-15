import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import {
  MCP_SCHEMA_ID,
  PLUGIN_SCHEMA_ID,
  REPO_ROOT,
  buildAgentPlugin,
  validateAgentPluginTree,
  validateMcpManifest,
  validatePluginManifest,
} from '../../../../scripts/build-agent-plugin.mjs'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))

test('repository root is a valid Agent Plugins 1.0.0 plugin', async () => {
  const result = await validateAgentPluginTree(REPO)
  assert.deepEqual(result.errors, [])
  assert.equal(result.plugin.$schema, PLUGIN_SCHEMA_ID)
  assert.equal(result.plugin.name, 'bilibili-toy')
  assert.equal(result.mcp.$schema, MCP_SCHEMA_ID)
  assert.equal(result.mcp.mcpServers.toy.type, 'stdio')
  assert.equal(result.mcp.mcpServers.toy.command, 'node')
  assert.deepEqual(result.mcp.mcpServers.toy.args, ['${PLUGIN_ROOT}/mcp/server.js'])
})

test('plugin.json validation enforces the closed schema and name rules', () => {
  const valid = {
    $schema: PLUGIN_SCHEMA_ID,
    name: 'bilibili-toy',
    version: '0.1.0',
    author: { name: 'bilibili', url: 'https://github.com/bilibili' },
    keywords: ['toy'],
  }
  assert.deepEqual(validatePluginManifest(valid), [])
  assert.ok(validatePluginManifest({ ...valid, name: 'Bad_Name' }).length > 0)
  assert.ok(validatePluginManifest({ ...valid, name: 'a--b' }).length > 0)
  assert.ok(validatePluginManifest({ ...valid, name: 'a..b' }).length > 0)
  assert.ok(validatePluginManifest({ ...valid, $schema: 'https://example.com/plugin.schema.json' }).length > 0)
  assert.ok(validatePluginManifest({ ...valid, extra: true }).length > 0)
  assert.ok(validatePluginManifest({ ...valid, author: { name: 'x', company: 'y' } }).length > 0)
  assert.ok(validatePluginManifest({ ...valid, keywords: 'toy' }).length > 0)
  assert.ok(validatePluginManifest([]).length > 0)
})

test('mcp.json validation requires stdio type and contained paths', () => {
  const base = {
    $schema: MCP_SCHEMA_ID,
    mcpServers: {
      toy: { type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/mcp/server.js'] },
    },
  }
  assert.deepEqual(validateMcpManifest(base, { root: '/plugin' }), [])

  const missingType = {
    $schema: MCP_SCHEMA_ID,
    mcpServers: { toy: { command: 'node', args: [] } },
  }
  assert.ok(validateMcpManifest(missingType).some(error => /type must be one of/.test(error)))

  const shellString = {
    $schema: MCP_SCHEMA_ID,
    mcpServers: { toy: { type: 'stdio', command: 'node ./mcp/server.js' } },
  }
  assert.ok(validateMcpManifest(shellString).some(error => /single executable token/.test(error)))

  const escape = {
    $schema: MCP_SCHEMA_ID,
    mcpServers: { toy: { type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/../outside.js'] } },
  }
  assert.ok(validateMcpManifest(escape, { root: '/plugin' }).some(error => /escapes the plugin root/.test(error)))

  const reservedEnv = {
    $schema: MCP_SCHEMA_ID,
    mcpServers: { toy: { type: 'stdio', command: 'node', env: { PLUGIN_ROOT: '/tmp' } } },
  }
  assert.ok(validateMcpManifest(reservedEnv).some(error => /must not define PLUGIN_ROOT/.test(error)))

  const wrongSchema = { ...base, $schema: PLUGIN_SCHEMA_ID }
  assert.ok(validateMcpManifest(wrongSchema).some(error => /\$schema must be/.test(error)))
  assert.ok(validateMcpManifest({ ...base, extra: true }).length > 0)
})

test('buildAgentPlugin assembles a clean release directory', async () => {
  const releaseRoot = join(REPO_ROOT, 'release')
  await mkdir(releaseRoot, { recursive: true })
  const dir = await mkdtemp(join(releaseRoot, 'test-build-'))
  try {
    const outDir = join(dir, 'bilibili-toy')
    const result = await buildAgentPlugin({
      root: REPO_ROOT,
      outDir,
      // Use the committed launcher in this test; CI uses the built bundle.
      serverFile: join(REPO_ROOT, 'mcp', 'server.js'),
    })
    assert.equal(result.version, '0.1.0')
    assert.deepEqual(result.files, ['LICENSE', 'mcp', 'mcp.json', 'plugin.json', 'skills'])

    const plugin = JSON.parse(await readFile(join(outDir, 'plugin.json'), 'utf8'))
    assert.equal(plugin.name, 'bilibili-toy')
    const mcp = JSON.parse(await readFile(join(outDir, 'mcp.json'), 'utf8'))
    assert.equal(mcp.mcpServers.toy.type, 'stdio')
    assert.match(await readFile(join(outDir, 'skills', 'toy', 'SKILL.md'), 'utf8'), /name:\s*toy/)
    assert.equal((await readFile(join(outDir, 'mcp', 'server.js'), 'utf8')).includes('main()'), true)
    assert.equal((await readFile(join(outDir, 'LICENSE'), 'utf8')).includes('MIT'), true)

    const checked = await validateAgentPluginTree(outDir)
    assert.deepEqual(checked.errors, [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('buildAgentPlugin refuses to delete directories outside release/', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-plugin-outside-'))
  try {
    const sentinel = join(dir, 'keep.txt')
    await writeFile(sentinel, 'keep')
    await assert.rejects(
      buildAgentPlugin({ root: REPO_ROOT, outDir: join(dir, 'plugin'), serverFile: join(REPO_ROOT, 'mcp', 'server.js') }),
      /refusing to build outside/,
    )
    assert.equal(await readFile(sentinel, 'utf8'), 'keep')
    await assert.rejects(
      buildAgentPlugin({ root: REPO_ROOT, outDir: join(REPO_ROOT, 'release'), serverFile: join(REPO_ROOT, 'mcp', 'server.js') }),
      /refusing to build outside/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('validateAgentPluginTree reports missing or invalid fixed paths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-plugin-invalid-'))
  try {
    await mkdir(join(dir, 'skills', 'bad'), { recursive: true })
    await writeFile(join(dir, 'plugin.json'), JSON.stringify({ $schema: PLUGIN_SCHEMA_ID, name: 'ok' }))
    await writeFile(join(dir, 'mcp.json'), JSON.stringify({ $schema: MCP_SCHEMA_ID, mcpServers: {} }))
    const result = await validateAgentPluginTree(dir)
    assert.ok(result.errors.some(error => /skills\/bad\/SKILL.md is missing/.test(error)))
    assert.ok(result.errors.some(error => /skills\/toy is required/.test(error)))
    assert.ok(result.errors.some(error => /mcp\/server\.js is missing/.test(error)))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
