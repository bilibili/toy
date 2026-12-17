#!/usr/bin/env node
/**
 * Validate the root Agent Plugins 1.0.0 manifest/tree and assemble a clean
 * release directory containing:
 *
 *   plugin.json, mcp.json, skills/toy/**, mcp/server.js (bundled), LICENSE
 *
 * The repository root itself is a valid source tree (with the `mcp/server.js`
 * launcher); the release archive replaces that launcher with the self-contained
 * bundle built from `@bilibili/toy-mcp`.
 *
 * Usage:
 *   node scripts/build-agent-plugin.mjs --check
 *   node scripts/build-agent-plugin.mjs --version
 *   node scripts/build-agent-plugin.mjs --out release/bilibili-toy
 */

import { chmod, copyFile, cp, lstat, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PLUGIN_SCHEMA_ID = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
export const MCP_SCHEMA_ID = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json'
export const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

const PLUGIN_FIELDS = new Set(['$schema', 'name', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords', 'extensions'])
const AUTHOR_FIELDS = new Set(['name', 'email', 'url'])
const NAME_RE = /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/
const WINDOWS_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/** @param {unknown} value */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** @param {string} path @param {string} base */
function insideRoot(path, base) {
  const rel = relative(base, path)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

/** @param {unknown} value @param {string} label */
function validateString(value, label, errors) {
  if (typeof value !== 'string') {
    errors.push(`${label} must be a string`)
    return false
  }
  return true
}

/**
 * Validate a `plugin.json` value against the Agent Plugins 1.0.0 manifest rules.
 * @param {unknown} manifest
 * @returns {string[]} errors
 */
export function validatePluginManifest(manifest) {
  const errors = []
  if (!isPlainObject(manifest)) return ['plugin.json must be a JSON object']
  for (const key of Object.keys(manifest)) {
    if (!PLUGIN_FIELDS.has(key)) errors.push(`plugin.json has unknown top-level field ${JSON.stringify(key)}`)
  }
  if (manifest.$schema !== PLUGIN_SCHEMA_ID) {
    errors.push(`plugin.json $schema must be ${PLUGIN_SCHEMA_ID}`)
  }
  if (typeof manifest.name !== 'string') {
    errors.push('plugin.json name is required and must be a string')
  } else {
    if (manifest.name.length < 1 || manifest.name.length > 64) errors.push('plugin.json name must be 1-64 characters')
    if (!NAME_RE.test(manifest.name)) errors.push(`plugin.json name ${JSON.stringify(manifest.name)} does not match the allowed pattern`)
  }
  for (const key of ['version', 'description', 'homepage', 'repository', 'license']) {
    if (manifest[key] !== undefined) validateString(manifest[key], `plugin.json ${key}`, errors)
  }
  if (manifest.author !== undefined) {
    if (!isPlainObject(manifest.author)) {
      errors.push('plugin.json author must be an object')
    } else {
      for (const [key, value] of Object.entries(manifest.author)) {
        if (!AUTHOR_FIELDS.has(key)) errors.push(`plugin.json author has unknown field ${JSON.stringify(key)}`)
        else validateString(value, `plugin.json author.${key}`, errors)
      }
    }
  }
  if (manifest.keywords !== undefined) {
    if (!Array.isArray(manifest.keywords) || manifest.keywords.some(item => typeof item !== 'string')) {
      errors.push('plugin.json keywords must be an array of strings')
    }
  }
  if (manifest.extensions !== undefined) {
    if (!isPlainObject(manifest.extensions)) {
      errors.push('plugin.json extensions must be an object')
    } else {
      for (const [namespace, value] of Object.entries(manifest.extensions)) {
        if (!isPlainObject(value)) errors.push(`plugin.json extensions.${namespace} must be an object`)
      }
    }
  }
  return errors
}

/**
 * Validate a `mcp.json` value against the Agent Plugins 1.0.0 MCP rules.
 * @param {unknown} manifest
 * @param {{ root?: string }} [options]
 * @returns {string[]} errors
 */
export function validateMcpManifest(manifest, options = {}) {
  const errors = []
  if (!isPlainObject(manifest)) return ['mcp.json must be a JSON object']
  for (const key of Object.keys(manifest)) {
    if (key !== '$schema' && key !== 'mcpServers') errors.push(`mcp.json has unknown top-level field ${JSON.stringify(key)}`)
  }
  if (manifest.$schema !== MCP_SCHEMA_ID) {
    errors.push(`mcp.json $schema must be ${MCP_SCHEMA_ID}`)
  }
  if (!isPlainObject(manifest.mcpServers)) {
    errors.push('mcp.json mcpServers must be an object')
    return errors
  }

  const root = options.root === undefined ? undefined : resolve(options.root)
  const checkContainedPath = (raw, label) => {
    const expanded = raw
      .replaceAll('${PLUGIN_ROOT}', root ?? '/__plugin_root__')
      .replaceAll('${PLUGIN_DATA}', root === undefined ? '/__plugin_data__' : join(root, '.plugin-data'))
    const absolute = resolve(root ?? '/', expanded)
    if (root !== undefined && !insideRoot(absolute, root)) {
      errors.push(`${label} escapes the plugin root: ${JSON.stringify(raw)}`)
    }
  }

  for (const [name, server] of Object.entries(manifest.mcpServers)) {
    const label = `mcp.json mcpServers.${name}`
    if (!isPlainObject(server)) {
      errors.push(`${label} must be an object`)
      continue
    }
    if (server.type === 'stdio') {
      const allowed = new Set(['type', 'command', 'args', 'env', 'cwd'])
      for (const key of Object.keys(server)) {
        if (!allowed.has(key)) errors.push(`${label} has unknown field ${JSON.stringify(key)} for type stdio`)
      }
      if (typeof server.command !== 'string' || server.command === '') {
        errors.push(`${label}.command is required and must be a non-empty string`)
      } else {
        if (/\s/.test(server.command)) errors.push(`${label}.command must be a single executable token, not a shell string`)
        if ((server.command.includes('/') || server.command.includes('\\')) && !server.command.startsWith('./')) {
          errors.push(`${label}.command must be a bare name or a ./ relative path`)
        }
        if (server.command.includes('..')) errors.push(`${label}.command must not contain ".."`)
        if (server.command.includes('${')) errors.push(`${label}.command must not contain placeholders`)
      }
      if (server.args !== undefined) {
        if (!Array.isArray(server.args) || server.args.some(item => typeof item !== 'string')) {
          errors.push(`${label}.args must be an array of strings`)
        } else {
          for (const arg of server.args) {
            if (arg.includes('${PLUGIN_ROOT}') || arg.includes('${PLUGIN_DATA}') || arg.startsWith('./')) {
              checkContainedPath(arg.startsWith('./') && root !== undefined ? join(root, arg) : arg, `${label}.args`)
            }
          }
        }
      }
      if (server.env !== undefined) {
        if (!isPlainObject(server.env)) {
          errors.push(`${label}.env must be an object of strings`)
        } else {
          for (const [key, value] of Object.entries(server.env)) {
            if (key === 'PLUGIN_ROOT' || key === 'PLUGIN_DATA') errors.push(`${label}.env must not define ${key}`)
            if (typeof value !== 'string') errors.push(`${label}.env.${key} must be a string`)
            else if (root !== undefined && (value.includes('${PLUGIN_ROOT}') || value.includes('${PLUGIN_DATA}') || value.startsWith('./'))) {
              checkContainedPath(value.startsWith('./') ? join(root, value) : value, `${label}.env.${key}`)
            }
          }
        }
      }
      if (server.cwd !== undefined) {
        if (typeof server.cwd !== 'string' || !(
          server.cwd.startsWith('./') ||
          server.cwd === '${PLUGIN_ROOT}' || server.cwd.startsWith('${PLUGIN_ROOT}/') ||
          server.cwd === '${PLUGIN_DATA}' || server.cwd.startsWith('${PLUGIN_DATA}/')
        )) {
          errors.push(`${label}.cwd must be ./, ${'${PLUGIN_ROOT}'} or ${'${PLUGIN_DATA}'} rooted`)
        } else if (root !== undefined) {
          checkContainedPath(server.cwd.startsWith('./') ? join(root, server.cwd) : server.cwd, `${label}.cwd`)
        }
      }
    } else if (server.type === 'streamable-http' || server.type === 'sse') {
      const allowed = new Set(['type', 'url', 'headers'])
      for (const key of Object.keys(server)) {
        if (!allowed.has(key)) errors.push(`${label} has unknown field ${JSON.stringify(key)} for type ${server.type}`)
      }
      if (typeof server.url !== 'string') {
        errors.push(`${label}.url is required and must be a string`)
      } else {
        try {
          const url = new URL(server.url)
          if (url.protocol !== 'http:' && url.protocol !== 'https:') errors.push(`${label}.url must be http(s)`)
          if (url.username !== '' || url.password !== '') errors.push(`${label}.url must not include userinfo`)
          if (url.hash !== '') errors.push(`${label}.url must not include a fragment`)
          if (url.protocol === 'http:' && !WINDOWS_HTTP_HOSTS.has(url.hostname)) errors.push(`${label}.url must use HTTPS unless loopback`)
        } catch {
          errors.push(`${label}.url must be an absolute URL`)
        }
      }
      if (server.headers !== undefined) {
        if (!isPlainObject(server.headers)) {
          errors.push(`${label}.headers must be an object of strings`)
        } else {
          const seen = new Set()
          for (const [key, value] of Object.entries(server.headers)) {
            const lower = key.toLowerCase()
            if (seen.has(lower)) errors.push(`${label}.headers has duplicate header ${JSON.stringify(key)}`)
            seen.add(lower)
            if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key)) errors.push(`${label}.headers has invalid header name ${JSON.stringify(key)}`)
            if (typeof value !== 'string') errors.push(`${label}.headers.${key} must be a string`)
            else if (value.includes('${')) errors.push(`${label}.headers must not contain placeholders`)
          }
        }
      }
    } else {
      errors.push(`${label}.type must be one of "stdio", "streamable-http" or "sse"`)
    }
  }
  return errors
}

async function parseJsonFile(file, label) {
  const text = await readFile(file, 'utf8')
  try {
    return { value: JSON.parse(text), errors: [] }
  } catch (error) {
    return { value: undefined, errors: [`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`] }
  }
}

async function validateSkillDir(skillDir, errors, label) {
  const skillFile = join(skillDir, 'SKILL.md')
  try {
    const info = await lstat(skillFile)
    if (!info.isFile()) {
      errors.push(`${label}/SKILL.md must be a regular file`)
      return
    }
  } catch {
    errors.push(`${label}/SKILL.md is missing`)
    return
  }
  const text = await readFile(skillFile, 'utf8')
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (match === null) {
    errors.push(`${label}/SKILL.md must start with YAML frontmatter`)
    return
  }
  const frontmatter = match[1]
  const name = frontmatter.match(/^name:\s*(.+?)\s*$/m)?.[1]?.replace(/^['"]|['"]$/g, '')
  const description = frontmatter.match(/^description:\s*(.+?)\s*$/m)?.[1]
  if (name === undefined || name === '') errors.push(`${label}/SKILL.md frontmatter is missing name`)
  if (description === undefined || description === '') errors.push(`${label}/SKILL.md frontmatter is missing description`)
  const dirName = skillDir.split(/[\\/]/).pop()
  if (name !== undefined && name !== dirName) errors.push(`${label}/SKILL.md name ${JSON.stringify(name)} must match directory ${JSON.stringify(dirName)}`)
}

/**
 * Validate the plugin directory (manifest, fixed paths, skill and MCP entry).
 * @param {string} root
 * @param {{ serverFile?: string }} [options]
 * @returns {Promise<{ errors: string[], plugin?: any, mcp?: any, version?: string }>}
 */
export async function validateAgentPluginTree(root, options = {}) {
  const errors = []
  const pluginFile = join(root, 'plugin.json')
  const mcpFile = join(root, 'mcp.json')
  const serverFile = options.serverFile ?? join(root, 'mcp', 'server.js')

  for (const [file, label] of [[pluginFile, 'plugin.json'], [mcpFile, 'mcp.json']]) {
    try {
      const info = await lstat(file)
      if (!info.isFile()) errors.push(`${label} must be a regular file`)
    } catch {
      errors.push(`${label} is missing`)
    }
  }

  let plugin
  let mcp
  if (errors.length === 0) {
    const parsedPlugin = await parseJsonFile(pluginFile, 'plugin.json')
    const parsedMcp = await parseJsonFile(mcpFile, 'mcp.json')
    errors.push(...parsedPlugin.errors, ...parsedMcp.errors)
    plugin = parsedPlugin.value
    mcp = parsedMcp.value
    if (plugin !== undefined) errors.push(...validatePluginManifest(plugin))
    if (mcp !== undefined) errors.push(...validateMcpManifest(mcp, { root }))
  }

  let skillsDir
  try {
    skillsDir = await stat(join(root, 'skills'))
    if (!skillsDir.isDirectory()) errors.push('skills must be a directory')
  } catch {
    errors.push('skills directory is missing')
  }
  if (skillsDir?.isDirectory() === true) {
    const entries = await readdir(join(root, 'skills'), { withFileTypes: true })
    const skillDirs = entries.filter(entry => entry.isDirectory())
    if (skillDirs.length === 0) errors.push('skills/ has no skill directories')
    for (const entry of skillDirs) {
      await validateSkillDir(join(root, 'skills', entry.name), errors, `skills/${entry.name}`)
    }
    if (!skillDirs.some(entry => entry.name === 'toy')) errors.push('skills/toy is required')
  }

  try {
    const info = await lstat(serverFile)
    if (!info.isFile()) errors.push('mcp/server.js must be a regular file')
  } catch {
    errors.push('mcp/server.js is missing')
  }

  return {
    errors,
    ...(plugin === undefined ? {} : { plugin }),
    ...(mcp === undefined ? {} : { mcp }),
    ...(typeof plugin?.version === 'string' ? { version: plugin.version } : {}),
  }
}

/**
 * Assemble a clean release plugin directory.
 * @param {{ root?: string, outDir: string, serverFile?: string }} options
 */
export async function buildAgentPlugin(options) {
  const root = resolve(options.root ?? REPO_ROOT)
  const outDir = resolve(options.outDir)
  const releaseRoot = join(root, 'release')
  // The build replaces outDir recursively; keep the target strictly inside
  // <repo>/release so a typo like `--out ..` can never delete an arbitrary
  // directory.
  if (outDir === root || outDir === releaseRoot || !insideRoot(outDir, releaseRoot)) {
    throw new Error(`refusing to build outside ${releaseRoot}/<name>: ${outDir}`)
  }
  const serverFile = resolve(options.serverFile ?? join(root, 'dsh', 'packages', 'toy-mcp', 'dist', 'server.js'))

  const source = await validateAgentPluginTree(root)
  if (source.errors.length > 0) throw new Error(`source tree is invalid:\n${source.errors.join('\n')}`)
  try {
    const info = await lstat(serverFile)
    if (!info.isFile()) throw new Error('not a regular file')
  } catch {
    throw new Error(`bundled MCP server is missing at ${serverFile}; run \`pnpm --dir dsh --filter @bilibili/toy-mcp build\` first`)
  }

  await rm(outDir, { recursive: true, force: true })
  await mkdir(outDir, { recursive: true })
  await copyFile(join(root, 'plugin.json'), join(outDir, 'plugin.json'))
  await copyFile(join(root, 'mcp.json'), join(outDir, 'mcp.json'))
  await cp(join(root, 'skills'), join(outDir, 'skills'), { recursive: true })
  await mkdir(join(outDir, 'mcp'), { recursive: true })
  await copyFile(serverFile, join(outDir, 'mcp', 'server.js'))
  try { await chmod(join(outDir, 'mcp', 'server.js'), 0o755) } catch { /* ok on Windows */ }
  try {
    await copyFile(join(root, 'LICENSE'), join(outDir, 'LICENSE'))
  } catch {
    // LICENSE is optional for the runtime; the repo always has one.
  }

  const built = await validateAgentPluginTree(outDir)
  if (built.errors.length > 0) throw new Error(`built plugin is invalid:\n${built.errors.join('\n')}`)
  return {
    outDir,
    version: built.version,
    files: (await readdir(outDir)).sort(),
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--version')) {
    const parsed = JSON.parse(await readFile(join(REPO_ROOT, 'plugin.json'), 'utf8'))
    process.stdout.write(`${String(parsed.version ?? '')}\n`)
    return
  }
  if (args.includes('--out')) {
    const index = args.indexOf('--out')
    const out = args[index + 1]
    if (out === undefined || out === '') {
      process.stderr.write('--out needs a directory\n')
      process.exitCode = 2
      return
    }
    const result = await buildAgentPlugin({ root: REPO_ROOT, outDir: resolve(process.cwd(), out) })
    process.stdout.write(`built ${result.outDir} (${result.files.join(', ')})\n`)
    return
  }
  if (args.includes('--check') || args.length === 0) {
    const result = await validateAgentPluginTree(REPO_ROOT)
    if (result.errors.length > 0) {
      process.stderr.write(`agent plugin validation failed:\n${result.errors.map(error => `- ${error}`).join('\n')}\n`)
      process.exitCode = 1
      return
    }
    process.stdout.write(`agent plugin OK: ${result.plugin.name}@${result.version ?? '0.0.0'}\n`)
    return
  }
  process.stderr.write('usage: node scripts/build-agent-plugin.mjs [--check | --version | --out release/<name>]\n')
  process.exitCode = 2
}

const entry = process.argv[1] === undefined ? '' : resolve(process.argv[1])
if (resolve(fileURLToPath(import.meta.url)) === entry) {
  await main()
}
