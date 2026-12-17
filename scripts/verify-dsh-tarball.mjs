#!/usr/bin/env node
/**
 * Verify a packed `@bilibili/dsh-toy` tarball is self-contained:
 *   - no private workspace package (or workspace/file/link specifier) in its
 *     runtime dependencies/peerDependencies/optionalDependencies;
 *   - the built host entry exists, is packaged and does not import toy-core or
 *     toy-mcp at runtime;
 *   - required bundle assets are present.
 *
 * Usage: node scripts/verify-dsh-tarball.mjs <tgz-or-directory>
 */

import { execFileSync } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const PRIVATE_PACKAGES = new Set(['@bilibili/toy-core', '@bilibili/toy-mcp'])
const REQUIRED_FILES = [
  'package/package.json',
  'package/lib/index.js',
  'package/lib/client.js',
  'package/lib/typert.host.js',
  'package/lib/typert.remote-client.js',
  'package/cordis.patch.yml',
  'package/locale/en.json',
  'package/locale/zh.json',
  'package/icon.png',
]

function fail(message) {
  process.stderr.write(`dsh tarball verification failed: ${message}\n`)
  process.exit(1)
}

const target = process.argv[2]
if (target === undefined || target === '') {
  process.stderr.write('usage: node scripts/verify-dsh-tarball.mjs <tgz-or-directory>\n')
  process.exit(2)
}
const resolved = resolve(target)
let tgz
try {
  const info = statSync(resolved)
  if (info.isDirectory()) {
    const matches = readdirSync(resolved).filter(name => name.endsWith('.tgz'))
    if (matches.length !== 1) fail(`expected exactly one .tgz in ${resolved}, found ${matches.length}`)
    tgz = join(resolved, matches[0])
  } else {
    tgz = resolved
  }
} catch (error) {
  fail(`cannot read ${resolved}: ${error instanceof Error ? error.message : String(error)}`)
}

const tgzDir = dirname(tgz)
const tgzName = basename(tgz)
const readMember = path => execFileSync('tar', ['-xOf', tgzName, path], {
  cwd: tgzDir,
  encoding: 'utf8',
  maxBuffer: 16 * 1024 * 1024,
})
let pkg
try {
  pkg = JSON.parse(readMember('package/package.json'))
} catch (error) {
  fail(`cannot parse package/package.json from tarball: ${error instanceof Error ? error.message : String(error)}`)
}
if (pkg.name !== '@bilibili/dsh-toy') fail(`unexpected package name ${JSON.stringify(pkg.name)}`)
if (pkg.private === true) fail('package.json must not be private')

for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
  const deps = pkg[field]
  if (deps === undefined) continue
  if (deps === null || typeof deps !== 'object' || Array.isArray(deps)) fail(`${field} must be an object`)
  for (const [name, spec] of Object.entries(deps)) {
    if (PRIVATE_PACKAGES.has(name)) fail(`${field} contains private package ${name}`)
    if (typeof spec === 'string' && (/^(?:workspace|file|link):/.test(spec) || spec === '0.0.0')) {
      fail(`${field}.${name} has non-publishable specifier ${JSON.stringify(spec)}`)
    }
  }
}

let listing
try {
  listing = execFileSync('tar', ['-tzf', tgzName], { cwd: tgzDir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split(/\r?\n/)
} catch (error) {
  fail(`cannot list tarball: ${error instanceof Error ? error.message : String(error)}`)
}
for (const required of REQUIRED_FILES) {
  if (!listing.includes(required)) fail(`missing required file ${required}`)
}

let host
try {
  host = readMember('package/lib/index.js')
} catch (error) {
  fail(`cannot read package/lib/index.js: ${error instanceof Error ? error.message : String(error)}`)
}
if (/(?:from\s+|import\s*\(\s*)['"]@bilibili\/(?:toy-core|toy-mcp)(?:\/|['"])/.test(host)) {
  fail('lib/index.js imports a private workspace package at runtime')
}

process.stdout.write(`dsh tarball OK: ${tgz}\n`)