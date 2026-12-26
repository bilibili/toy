/**
 * The `toy` CLI process boundary: resolve the binary, run an argv without a
 * shell, cap time and output, parse `--json`, and classify failures into
 * something a tool result can act on.
 *
 * Everything here is plain Node: the plugin is trusted host code, and the toy
 * binary talks to Bilibili over the network. The CLI is always invoked with an
 * argv array (never a shell string), so package paths and titles cannot turn
 * into shell syntax.
 *
 * @module dsh-toy/cli
 */

import { execFile, spawn } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

export const DEFAULT_TIMEOUT_MS = 60_000
export const DEFAULT_UPLOAD_TIMEOUT_MS = 600_000
export const DEFAULT_LOGIN_TIMEOUT_MS = 300_000
export const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024
const SCHEMA_TTL_MS = 10 * 60 * 1000
const ANSI_RE = /\u001b\[[0-9;]*m/g
/**
 * Environment variable names that look like credentials. Matching is by
 * underscore-delimited segment (plus AUTHTOKEN/AUTHKEY), so non-secret names
 * such as TOKENIZERS_PARALLELISM and AUTHOR are kept.
 */
const CREDENTIAL_ENV_RE = /(?:^|_)(?:KEY|PASSWORD|SECRET|TOKEN|CREDENTIALS?|COOKIE|AUTH)(?:$|_)|AUTH(?:TOKEN|KEY)/i

/**
 * Wording the platform uses when it refuses a publish because the account has
 * no Toy permission yet. Only applied to a business envelope, where the words
 * can only come from the server.
 */
const PERMISSION_RE = /权限|资格|白名单|forbidden|no permission|not authorized|not permitted/i

/**
 * The CLI's own pre-flight refusal. Deliberately Chinese-only: an English
 * `permission denied` in a plain message is almost always a local EACCES on a
 * file, and sending that author to the application page would be wrong.
 */
const PERMISSION_CLI_RE = /权限|资格|白名单/

/**
 * Where an author without permission applies. The client documents the same
 * URL as `TOY_LINKS.apply`; the host cannot import client code, so the literal
 * is repeated here and the hint below is what reaches the model tools.
 */
const PERMISSION_APPLY_URL = 'https://www.bilibili.com/toy/intro'

/** Actionable next step for a permission rejection, shared by every surface. */
const PERMISSION_HINT = `该账号可能还没有 Toy 权限；在 ${PERMISSION_APPLY_URL} 查看或申请，开通后再重试`

/**
 * @typedef {object} CliError
 * @property {'binary-missing' | 'timeout' | 'aborted' | 'output-limit' | 'login-expired' | 'permission-required' | 'business' | 'usage' | 'needs-yes' | 'invalid-output' | 'spawn' | 'cli'} kind
 * @property {string} message
 * @property {number} [code]
 * @property {string} [hint]
 */

/**
 * @typedef {object} CliResult
 * @property {boolean} ok
 * @property {number | null} exitCode
 * @property {unknown} data parsed JSON when available
 * @property {string} text raw stdout
 * @property {CliError | null} error
 */

/**
 * @param {string} text
 * @returns {string}
 */
function stripAnsi(text) {
  return text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(ANSI_RE, '')
}

/**
 * Extract the OAuth URL from `toy login` output.
 * Handles both plain URLs and OSC-8 terminal hyperlinks, preferring Bilibili
 * auth hosts or OAuth/login paths over unrelated docs/help links.
 * @param {string} text
 * @returns {string | undefined}
 */
export function extractOAuthUrl(text) {
  if (typeof text !== 'string' || text === '') return undefined
  const candidates = []
  // Check OSC-8 targets explicitly before stripping escape sequences, in case
  // a terminal line prints only a hyperlink without the raw URL fallback.
  for (const match of text.matchAll(/\u001b\]8;;(https?:\/\/[^\u0007\u001b\s]+)/g)) {
    candidates.push(match[1])
  }
  const plain = stripAnsi(text)
  for (const match of plain.matchAll(/https?:\/\/[^\s<>"'`\u0000-\u001f]+/g)) {
    candidates.push(match[0])
  }
  /** @type {URL[]} */
  const valid = []
  const seen = new Set()
  for (const raw of candidates) {
    const cleaned = raw.replace(/[),.;!?。，；！？）】》」]+$/, '')
    try {
      const parsed = new URL(cleaned)
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !seen.has(parsed.href)) {
        seen.add(parsed.href)
        valid.push(parsed)
      }
    } catch {
      // keep trying remaining candidates
    }
  }
  if (valid.length === 0) return undefined
  const authMatch = valid.find(url =>
    url.hostname === 'account.bilibili.com' ||
    url.hostname === 'passport.bilibili.com' ||
    /(?:oauth|login)/i.test(`${url.hostname}${url.pathname}`),
  )
  return (authMatch ?? valid[0]).href
}

/**
 * The JSON documents the toy CLI answers with that are not objects or arrays:
 * Go marshals a nil slice as `null`, and a `--json` command may answer
 * `true`/`false`. Bare numbers and strings stay text-like on purpose, so a
 * prose answer that happens to look numeric is not taken for JSON.
 */
const JSON_LITERALS = new Set(['null', 'true', 'false'])

/**
 * Parse a CLI stdout that should be one JSON document.
 * @param {string} text
 * @returns {{ found: boolean, value: unknown }}
 */
export function parseJsonOutput(text) {
  const trimmed = stripAnsi(text).trim()
  if (trimmed === '') return { found: false, value: undefined }
  // A literal is a complete JSON document: `toy history` prints `null` when
  // there are no local records, so it must not be mistaken for a text answer.
  if (JSON_LITERALS.has(trimmed)) return { found: true, value: JSON.parse(trimmed) }
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return { found: false, value: undefined }
  try {
    return { found: true, value: JSON.parse(trimmed) }
  } catch {
    // Some build channels print a human line before the JSON document; fall
    // back to the last line that parses on its own.
    const lines = trimmed.split('\n').map(line => line.trim()).filter(Boolean)
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index]
      if (!line.startsWith('{') && !line.startsWith('[')) continue
      try {
        return { found: true, value: JSON.parse(line) }
      } catch {
        // keep looking
      }
    }
    return { found: false, value: undefined }
  }
}

/**
 * Classify a failed invocation.
 * @param {{ message: string, exitCode: number | null, timedOut: boolean, killed: boolean, aborted?: boolean, code?: string | null }} input
 * @returns {CliError}
 */
export function classifyFailure(input) {
  const raw = input.message.trim() || 'the toy CLI failed without a message'
  const message = raw.replace(/^error:\s*/i, '')
  if (input.aborted === true) {
    return { kind: 'aborted', message: 'the toy CLI call was cancelled' }
  }
  if (input.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return {
      kind: 'output-limit',
      message: 'the toy CLI produced more output than the plugin captures',
      hint: 'raise maxOutputBytes in the plugin config, or narrow the command',
    }
  }
  if (input.killed || input.timedOut) {
    return {
      kind: 'timeout',
      message: 'the toy CLI did not finish before the timeout',
      hint: 'large uploads can be slow; retry, and raise uploadTimeoutMs if it keeps happening',
    }
  }
  if (input.code === 'ENOENT') {
    return {
      kind: 'binary-missing',
      message: 'the toy CLI is not installed or not on PATH',
      hint: 'install it with: curl -fsSL https://boss.hdslb.com/toy-cli/toy/install.sh | bash — or set the `binary` config to its absolute path',
    }
  }
  if (/登录态已失效|尚未登录|请先执行\s*`?toy login`?|请执行\s*`?toy login`?/.test(message)) {
    return {
      kind: 'login-expired',
      message,
      hint: 'run toy_account action=login (opens the browser OAuth flow), then retry the original call once',
    }
  }
  const business = message.match(/status=(\d+)\s+code=(\d+)\s+message=(.*)/s)
  if (business !== null) {
    const code = Number(business[2])
    const detail = business[3].trim()
    // A permission rejection arrives as a business failure, but retrying it
    // never helps: it is fixed by applying for access. Classify it here so the
    // page and the model tools read the same answer.
    if (PERMISSION_RE.test(detail)) {
      return { kind: 'permission-required', code, message: detail, hint: PERMISSION_HINT }
    }
    return { kind: 'business', code, message: detail }
  }
  if (/unknown flag|accepts \d+ arg|required flag|unknown command|invalid argument/.test(message)) {
    return {
      kind: 'usage',
      message,
      hint: 'the local toy CLI may be older than this plugin expects; run `toy --help-json` or upgrade with `toy upgrade`',
    }
  }
  if (/非交互环境.*--yes|直接提交审核.*--yes/.test(message)) {
    return {
      kind: 'needs-yes',
      message,
      hint: 'this plugin submits only through toy_submit, after an explicit confirmation',
    }
  }
  // A CLI that refuses before reaching the platform still exits with the same
  // wording; classify it here rather than making every caller parse prose.
  if (PERMISSION_CLI_RE.test(message)) {
    return { kind: 'permission-required', message, hint: PERMISSION_HINT }
  }
  return { kind: 'cli', message }
}

/**
 * Spawn a streaming `toy login` child process so the Host can surface the
 * OAuth URL immediately instead of blocking until the browser flow finishes.
 * @param {string} binary
 * @param {readonly string[]} argv
 * @param {{ timeoutMs?: number, cwd?: string, env?: NodeJS.ProcessEnv, maxOutputBytes?: number, onUrl?: (url: string) => void }} [options]
 * @returns {{ cancel: () => void, done: Promise<CliResult> }}
 */
export function spawnToyLogin(binary, argv, options = {}) {
  const maxBuffer = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS
  let child = null
  let cancelled = false
  let settled = false
  let timer = null
  let killTimer = null

  const stopProcess = () => {
    if (child === null || child.exitCode !== null || child.signalCode !== null) return
    try {
      child.kill('SIGTERM')
    } catch {
      return
    }
    killTimer = setTimeout(() => {
      if (child !== null && child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
      }
    }, 1500)
    killTimer.unref?.()
  }

  const done = new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let bytes = 0
    let timedOut = false
    let exceeded = false
    let emittedUrl = false

    const finish = result => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      if (killTimer !== null) clearTimeout(killTimer)
      resolve(result)
    }

    const inspectChunk = chunk => {
      if (emittedUrl) return
      const url = extractOAuthUrl(`${stdout}\n${stderr}`)
      if (url !== undefined) {
        emittedUrl = true
        options.onUrl?.(url)
      }
      void chunk
    }

    const appendChunk = (target, chunk) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      bytes += Buffer.byteLength(text, 'utf8')
      if (bytes > maxBuffer) {
        exceeded = true
        stopProcess()
        return target
      }
      return target + text
    }

    try {
      const call = invocation(binary, argv)
      child = spawn(call.command, call.argv, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      const code = /** @type {{ code?: string }} */ (error).code ?? null
      finish({
        ok: false,
        exitCode: null,
        data: undefined,
        text: '',
        error: classifyFailure({
          message: String(error instanceof Error ? error.message : error),
          exitCode: null,
          timedOut: false,
          killed: false,
          aborted: cancelled,
          code,
        }),
      })
      return
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        stopProcess()
      }, timeoutMs)
      timer.unref?.()
    }

    child.stdout?.on('data', chunk => {
      stdout = appendChunk(stdout, chunk)
      inspectChunk(chunk)
    })
    child.stderr?.on('data', chunk => {
      stderr = appendChunk(stderr, chunk)
      inspectChunk(chunk)
    })

    child.on('error', error => {
      finish({
        ok: false,
        exitCode: null,
        data: undefined,
        text: stripAnsi(stdout).trim(),
        error: classifyFailure({
          message: String(error.message ?? error),
          exitCode: null,
          timedOut: false,
          killed: false,
          aborted: cancelled,
          code: /** @type {{ code?: string }} */ (error).code ?? null,
        }),
      })
    })

    child.on('close', exitCode => {
      const outText = stripAnsi(stdout).trim()
      const errText = stripAnsi(stderr).trim()
      if (!cancelled && !timedOut && !exceeded && exitCode === 0) {
        const parsed = parseJsonOutput(stdout)
        finish({ ok: true, exitCode: 0, data: parsed.found ? parsed.value : undefined, text: outText, error: null })
        return
      }
      const message = (errText || outText || `toy login exited with code ${exitCode ?? 'null'}`).slice(0, 2000)
      finish({
        ok: false,
        exitCode: typeof exitCode === 'number' ? exitCode : null,
        data: undefined,
        text: outText,
        error: classifyFailure({
          message,
          exitCode: typeof exitCode === 'number' ? exitCode : null,
          timedOut,
          killed: timedOut,
          aborted: cancelled,
          code: exceeded ? 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' : null,
        }),
      })
    })
  })

  return {
    cancel() {
      if (cancelled || settled) return
      cancelled = true
      stopProcess()
    },
    done,
  }
}

/**
 * On Windows, script binaries (the test fixture, or a JS launcher) cannot be
 * spawned directly from their shebang. Run them with the current Node binary.
 * @param {string} binary
 * @param {readonly string[]} argv
 * @returns {{ command: string, argv: string[] }}
 */
function invocation(binary, argv) {
  if (process.platform === 'win32' && /\.(?:mjs|cjs|js)$/i.test(binary)) {
    return { command: process.execPath, argv: [binary, ...argv] }
  }
  return { command: binary, argv: [...argv] }
}

/**
 * Run a resolved binary with an argv array.
 * @param {string} binary
 * @param {readonly string[]} argv
 * @param {{ timeoutMs?: number, cwd?: string, env?: NodeJS.ProcessEnv, signal?: AbortSignal, maxOutputBytes?: number }} [options]
 * @returns {Promise<CliResult>}
 */
export async function execToy(binary, argv, options = {}) {
  const maxBuffer = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
  const call = invocation(binary, argv)
  return await new Promise(resolve => {
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      resolve(result)
    }
    const child = execFile(
      call.command,
      call.argv,
      {
        cwd: options.cwd,
        env: options.env ?? process.env,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer,
        signal: options.signal,
        windowsHide: true,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        const out = stdout ?? ''
        const errText = stripAnsi(stderr ?? '').trim()
        const outText = stripAnsi(out).trim()
        if (error === null || error === undefined) {
          const parsed = parseJsonOutput(out)
          finish({ ok: true, exitCode: 0, data: parsed.found ? parsed.value : undefined, text: outText, error: null })
          return
        }
        const killed = Boolean(error.killed)
        const timedOut = killed || error.code === 'ETIMEDOUT'
        // A non-envelope gateway failure can dump a whole HTML page (~6KB);
        // keep the tool result readable and never echo that back untrimmed.
        const message = (errText || outText || String(error.message ?? error)).slice(0, 2000)
        const failure = classifyFailure({
          message,
          exitCode: typeof error.code === 'number' ? error.code : null,
          timedOut,
          killed: killed && !/登录态已失效/.test(message),
          aborted: options.signal?.aborted === true && !/登录态已失效/.test(message),
          code: typeof error.code === 'string' ? error.code : null,
        })
        finish({
          ok: false,
          exitCode: typeof error.code === 'number' ? error.code : null,
          data: undefined,
          text: outText,
          error: failure,
        })
      },
    )
    child.on('error', error => {
      const failure = classifyFailure({
        message: String(error.message ?? error),
        exitCode: null,
        timedOut: false,
        killed: false,
        aborted: options.signal?.aborted === true,
        code: /** @type {{ code?: string }} */ (error).code ?? null,
      })
      finish({ ok: false, exitCode: null, data: undefined, text: '', error: failure })
    })
  })
}

/** Where to get the CLI; shared by the error hint, the README and the UI. */
export const INSTALL_URL = 'https://boss.hdslb.com/toy-cli/toy/install.sh'
export const INSTALL_COMMAND = `curl -fsSL ${INSTALL_URL} | bash`

/**
 * The hint shown wherever the binary cannot be found.
 * @param {string} [configured]
 * @returns {string}
 */
export function binaryMissingHint(configured = '') {
  if (configured !== '') {
    return `the configured \`binary\` path is not executable: ${configured}. Fix the path or clear it to use PATH / ~/.local/bin/toy`
  }
  return `install the toy CLI with: ${INSTALL_COMMAND} — it installs to ~/.local/bin/toy; then try again`
}

/**
 * Find the toy binary: an explicit config path, then PATH, then the install
 * script's default location. An explicit config path is strict: a typo must
 * not silently fall back to a different binary.
 * @param {string} configured
 * @returns {Promise<string>}
 */
/** Candidate executables for a platform, in resolution order. */
export function binaryCandidates(platform = process.platform, env = process.env, home = homedir()) {
  const names = platform === 'win32' ? ['toy.exe', 'toy.cmd', 'toy.bat'] : ['toy']
  const separator = platform === 'win32' ? ';' : ':'
  const candidates = []
  for (const dir of (env.PATH ?? env.Path ?? '').split(separator)) {
    if (dir === '') continue
    for (const name of names) candidates.push(join(dir, name))
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA
    if (typeof localAppData === 'string' && localAppData !== '') {
      candidates.push(join(localAppData, 'Programs', 'toy', 'toy.exe'))
    }
  } else {
    candidates.push(join(home, '.local', 'bin', 'toy'))
  }
  return candidates
}

export async function resolveToyBinary(configured = '') {
  if (configured !== '') {
    try {
      await access(configured, constants.X_OK)
      return configured
    } catch {
      throw new Error(`the toy CLI configured at \`binary\` is not executable: ${configured}`)
    }
  }
  for (const candidate of binaryCandidates()) {
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      // try the next candidate
    }
  }
  const where = process.platform === 'win32' ? 'PATH or %LOCALAPPDATA%\\Programs\\toy' : 'PATH or ~/.local/bin/toy'
  throw new Error(`the toy CLI was not found on ${where}. ${binaryMissingHint()}`)
}

/**
 * Flatten `toy --help-json` into path -> command records.
 * @param {unknown} schema
 * @returns {{ version: string | null, commands: Map<string, any>, globalFlags: any[] }}
 */
export function flattenSchema(schema) {
  /** @type {Map<string, any>} */
  const commands = new Map()
  const walk = nodes => {
    if (!Array.isArray(nodes)) return
    for (const node of nodes) {
      if (node === null || typeof node !== 'object') continue
      const path = Array.isArray(node.path) ? node.path.join(' ') : ''
      if (path !== '') commands.set(path, node)
      walk(node.subcommands)
    }
  }
  walk(schema?.commands)
  const version = typeof schema?.version === 'string' ? schema.version : null
  const globalFlags = Array.isArray(schema?.global_flags) ? schema.global_flags : []
  return { version, commands, globalFlags }
}

/**
 * The CLI boundary every tool shares.
 */
export class ToyCli {
  /**
   * @param {{ binary?: string, timeoutMs?: number, uploadTimeoutMs?: number, loginTimeoutMs?: number, maxOutputBytes?: number, env?: Record<string, string>, envScrubPrefixes?: readonly string[] }} config
   * @param {{ info?: (message: string) => void, warn?: (message: string) => void }} [logger]
   */
  constructor(config = {}, logger = {}) {
    this.config = config
    this.logger = logger
    /** @type {string | null} */
    this.binary = null
    /** @type {{ at: number, version: string | null, commands: Map<string, any> } | null} */
    this.schemaCache = null
  }

  /** @returns {Promise<string>} */
  async resolveBinary() {
    if (this.binary !== null) return this.binary
    this.binary = await resolveToyBinary(this.config.binary ?? '')
    return this.binary
  }

  /**
   * Environment for the toy process: the ambient environment minus credentials.
   * The core strips anything that looks like a secret; an adapter may pass
   * extra harness prefixes to scrub (DSH passes `DSH_`).
   * @returns {NodeJS.ProcessEnv}
   */
  environment() {
    const prefixes = this.config.envScrubPrefixes ?? []
    /** @type {NodeJS.ProcessEnv} */
    const scrubbed = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (prefixes.some(prefix => key.startsWith(prefix))) continue
      if (CREDENTIAL_ENV_RE.test(key)) continue
      scrubbed[key] = value
    }
    return { ...scrubbed, ...(this.config.env ?? {}) }
  }

  /**
   * @param {readonly string[]} argv
   * @param {{ timeoutMs?: number, cwd?: string, signal?: AbortSignal, json?: boolean }} [options]
   * @returns {Promise<CliResult>}
   */
  async run(argv, options = {}) {
    let binary
    try {
      binary = await this.resolveBinary()
    } catch (error) {
      return {
        ok: false,
        exitCode: null,
        data: undefined,
        text: '',
        error: {
          kind: 'binary-missing',
          message: error instanceof Error ? error.message : String(error),
          hint: binaryMissingHint(this.config.binary ?? ''),
        },
      }
    }
    const wantsJson = options.json !== false
    const finalArgv = wantsJson && !argv.includes('--json') ? [...argv, '--json'] : [...argv]
    return await execToy(binary, finalArgv, {
      timeoutMs: options.timeoutMs ?? this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      cwd: options.cwd,
      env: this.environment(),
      signal: options.signal,
      maxOutputBytes: this.config.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
    })
  }

  /**
   * Run a command that must answer with JSON; a text answer is an error.
   * @param {readonly string[]} argv
   * @param {{ timeoutMs?: number, cwd?: string, signal?: AbortSignal }} [options]
   * @returns {Promise<CliResult>}
   */
  async runJson(argv, options = {}) {
    const result = await this.run(argv, options)
    if (!result.ok) return result
    if (result.data === undefined) {
      return {
        ...result,
        ok: false,
        error: {
          kind: 'invalid-output',
          message: `expected a JSON document from \`toy ${argv[0]}\`, got: ${result.text.slice(0, 200)}`,
          hint: 'run toy_account action=login if the CLI printed an HTML gateway page',
        },
      }
    }
    return result
  }

  /**
   * Run a human-facing command (login/logout/version) where JSON is not offered.
   * @param {readonly string[]} argv
   * @param {{ timeoutMs?: number }} [options]
   * @returns {Promise<CliResult>}
   */
  async runText(argv, options = {}) {
    return await this.run(argv, { ...options, json: false })
  }

  /**
   * Start `toy login` with live stdout/stderr URL streaming.
   * @param {readonly string[]} argv
   * @param {{ timeoutMs?: number, onUrl?: (url: string) => void }} [options]
   * @returns {Promise<{ cancel: () => void, done: Promise<CliResult> }>}
   */
  async startLogin(argv, options = {}) {
    let binary
    try {
      binary = await this.resolveBinary()
    } catch (error) {
      return {
        cancel() {},
        done: Promise.resolve({
          ok: false,
          exitCode: null,
          data: undefined,
          text: '',
          error: {
            kind: 'binary-missing',
            message: error instanceof Error ? error.message : String(error),
            hint: binaryMissingHint(this.config.binary ?? ''),
          },
        }),
      }
    }
    return spawnToyLogin(binary, argv, {
      timeoutMs: options.timeoutMs ?? this.config.loginTimeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS,
      env: this.environment(),
      maxOutputBytes: this.config.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
      onUrl: options.onUrl,
    })
  }

  /**
   * `toy --help-json`, cached for a few minutes.
   * @param {{ force?: boolean, signal?: AbortSignal }} [options]
   */
  async schema(options = {}) {
    const now = Date.now()
    if (options.force !== true && this.schemaCache !== null && now - this.schemaCache.at < SCHEMA_TTL_MS) {
      return this.schemaCache
    }
    const result = await this.runJson(['--help-json'], { signal: options.signal })
    if (!result.ok) throw Object.assign(new Error(result.error?.message ?? 'toy --help-json failed'), { cliError: result.error })
    const flattened = flattenSchema(result.data)
    this.schemaCache = { at: now, ...flattened }
    return this.schemaCache
  }

  /**
   * Read-only account probe; never throws on a login miss.
   * @param {{ signal?: AbortSignal }} [options]
   */
  async whoami(options = {}) {
    return await this.runJson(['whoami'], { signal: options.signal })
  }
}
