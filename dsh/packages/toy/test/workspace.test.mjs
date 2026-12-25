import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverWorkspacePackages } from '../lib/index.js'

test('discovers Toy package candidates in the current workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'toy-workspace-'))
  try {
    await writeFile(join(root, 'index.html'), '<h1>root</h1>')
    await mkdir(join(root, 'demo'))
    await writeFile(join(root, 'demo', 'index.html'), '<h1>demo</h1>')
    await writeFile(join(root, 'release.zip'), 'zip')
    await mkdir(join(root, 'node_modules'))
    await writeFile(join(root, 'node_modules', 'index.html'), 'ignored')
    const found = await discoverWorkspacePackages(root)
    assert.ok(found.candidates.some(item => item.path === '.' && item.kind === 'directory'))
    assert.ok(found.candidates.some(item => item.path === 'demo' && item.kind === 'directory'))
    assert.ok(found.candidates.some(item => item.path === 'release.zip' && item.kind === 'zip'))
    assert.ok(!found.candidates.some(item => item.path.includes('node_modules')))
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('workspace scanner returns no candidates for an empty workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'toy-workspace-empty-'))
  try {
    const found = await discoverWorkspacePackages(root)
    assert.deepEqual(found.candidates, [])
    assert.equal(found.truncated, false)
  } finally { await rm(root, { recursive: true, force: true }) }
})
