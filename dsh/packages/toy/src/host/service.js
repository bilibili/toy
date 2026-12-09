/**
 * The shared Host operations behind both the model-facing tools and the Web UI.
 *
 * Kept in plain ESM so the tool tests and the browser page exercise one
 * implementation. Safety invariant: `preparePublish` never adds `--yes`; only
 * `submitPublish` does, after the page/tool has obtained human confirmation,
 * and it refuses stale, foreign or package-changed pending intents.
 *
 * @module dsh-toy/service
 */

import { randomUUID } from 'node:crypto'

import { buildPublishIntent, describeIntent, normalizeHostPath } from '../argv.js'
import { ToyCli } from '../cli.js'
import { PendingStore } from '../pending.js'
import { packageFingerprint, precheck } from '../precheck.js'
import { createSkillManager } from './skills.js'

/** @param {string} kind @param {string} message @param {Record<string, unknown>} [extra] */
function failure(kind, message, extra = {}) {
  return { ok: false, error: { kind, message, ...extra } }
}

/**
 * CLI failure kinds that mean the platform certainly did not accept a submit:
 * the request was refused (business/permission/usage) or never left the host.
 * Anything else after `--yes` ran (connection loss, timeout, unparseable
 * output, generic CLI error) may have reached the platform.
 */
const NOT_SUBMITTED_KINDS = new Set(['business', 'permission-required', 'usage', 'needs-yes', 'login-expired', 'binary-missing'])

const UNKNOWN_SUBMIT_HINT = 'the submit may or may not have reached the platform; check My Toys or the review status before preparing it again, and do not resubmit blindly'

/**
 * Mark a failed submit with what happened to the pending intent.
 * @param {{ ok: false, error: { kind: string, message: string, hint?: string } }} result
 * @param {boolean} pendingRetained
 * @param {import('../shared/types.ts').SubmitOutcome} [outcome]
 */
function submitFailure(result, pendingRetained, outcome = 'not-submitted') {
  return { ...result, pendingRetained, outcome }
}

/**
 * Throw a CLI failure while keeping kind/code/hint for callers that classify
 * errors (the model tools read `.cliError`).
 * @param {{ error: { kind: string, message: string, code?: number, hint?: string } | null }} result
 * @param {string} fallbackMessage
 */
function throwCli(result, fallbackMessage) {
  const error = result.error ?? { kind: 'cli', message: fallbackMessage }
  return Object.assign(new Error(error.message ?? fallbackMessage), { cliError: error })
}

/** @param {unknown} value @param {number} fallback */
function intOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback
}

/** @param {unknown} value */
function httpsUrl(value) {
  return typeof value === 'string' && value !== '' ? value.replace(/^http:\/\//, 'https://') : undefined
}

/** @param {unknown} data @param {string} command */
function plazaShapeError(data, command) {
  return Object.assign(
    new Error(`toy CLI did not return plaza data for \`${command}\`; upgrade the CLI to >= v0.8.1`),
    { cliError: { kind: 'cli', message: 'the installed toy CLI does not support plaza data', hint: 'run `toy upgrade` on the host, then refresh' } },
  )
}

/**
 * Largest `toy mylist --size` the platform honours. Any larger value comes back
 * echoing the requested `ps` while containing at most the default 20 items, so
 * a caller that trusts `size` believes it has the whole list. Clamp the request
 * instead, so `size`, `pages` and `hasNext` stay honest.
 */
export const MAX_PAGE_SIZE = 50

/** Map the server's uppercase visibility enum to the lowercase create flag. */
function normalizeVisibility(value) {
  if (typeof value !== 'string') return null
  return value.toLowerCase().replaceAll('_', '-')
}

/** Resolve a CLI action link against the public site; reject unsafe schemes. */
function normalizeActionUrl(value) {
  if (typeof value !== 'string' || value === '') return undefined
  try {
    const url = new URL(value, 'https://www.bilibili.com')
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

/**
 * Server-defined notification categories, deduped by value and kept in the
 * server's display order. Invalid entries are dropped rather than surfaced.
 */
function normalizeCategories(list) {
  if (!Array.isArray(list)) return undefined
  const seen = new Set()
  const categories = []
  for (const entry of list) {
    if (!entry || !Number.isInteger(entry.value) || entry.value <= 0 || typeof entry.name !== 'string') continue
    if (seen.has(entry.value)) continue
    seen.add(entry.value)
    categories.push({ value: entry.value, name: entry.name })
  }
  return categories
}

/** @param {string} url */
function slugFromUrl(url) {
  if (typeof url !== 'string') return null
  const match = url.match(/\/toy\/([^/]+)\//)
  return match === null ? null : match[1]
}

/** @param {any} item */
function toToySummary(item) {
  return {
    id: Number(item.id),
    title: typeof item.title === 'string' ? item.title : '',
    ...(typeof item.url === 'string' ? { url: item.url } : {}),
    ...(typeof slugFromUrl(item.url) === 'string' ? { slug: slugFromUrl(item.url) } : {}),
    ...(typeof item.status === 'string' ? { status: item.status } : {}),
    ...(normalizeVisibility(item.visibility) === null ? {} : { visibility: normalizeVisibility(item.visibility) }),
    ...(typeof item.category === 'string' ? { category: item.category } : {}),
    ...(typeof item.theme === 'string' ? { theme: item.theme } : {}),
    ...(typeof item.watermark_enabled === 'boolean' ? { watermark: item.watermark_enabled } : {}),
    ...(typeof item.poster_url === 'string' ? { posterUrl: item.poster_url } : {}),
    ...(typeof item.icon_url === 'string' ? { iconUrl: item.icon_url } : {}),
    ...(typeof item.ctime === 'number' ? { ctime: item.ctime } : {}),
    ...(typeof item.mtime === 'number' ? { mtime: item.mtime } : {}),
  }
}

/** @param {{ error: { kind: string, message: string, code?: number, hint?: string } | null }} result @param {Record<string, unknown>} [extra] */
function fromCliFailure(result, extra = {}) {
  const error = result.error ?? { kind: 'cli', message: 'the toy CLI failed' }
  return failure(error.kind, error.message, {
    ...(error.code === undefined ? {} : { code: error.code }),
    ...(error.hint === undefined ? {} : { hint: error.hint }),
    ...extra,
  })
}

/** Parse the Chinese/English `toy upgrade --check` text into version fields. */
function parseUpgradeCheck(text) {
  const current = text.match(/(?:当前版本|current(?: version)?)[：:]\s*(v?[0-9][\w.+-]*)/i)?.[1]
  const latest = text.match(/(?:最新版本|latest(?: version)?)[：:]\s*(v?[0-9][\w.+-]*)/i)?.[1]
  const upToDate = /(?:已是最新|already up[ -]?to[ -]?date)/i.test(text) || (current !== undefined && current === latest)
  return {
    ...(current === undefined ? {} : { current }),
    ...(latest === undefined ? {} : { latest }),
    upToDate,
    detail: text.trim(),
  }
}

/** Pull the version token out of `toy version` output. */
function parseVersionText(text) {
  return text.match(/\bv?\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?\b/)?.[0]
}

/**
 * Best-effort lookup of one Toy in `mylist` for readable confirmation copy.
 * Never fails the calling operation.
 * @param {ToyCli} cli
 * @param {number} id
 * @param {AbortSignal} [signal]
 */
async function findToy(cli, id, signal) {
  try {
    for (let page = 1; page <= 3; page += 1) {
      const result = await cli.runJson(['mylist', '--page', String(page), '--size', '50'], { signal })
      if (!result.ok) return null
      const items = Array.isArray(result.data?.list) ? result.data.list : []
      const hit = items.find(item => Number(item?.id) === id)
      if (hit !== undefined) {
        return {
          id: Number(hit.id),
          title: typeof hit.title === 'string' ? hit.title : undefined,
          url: typeof hit.url === 'string' ? hit.url : undefined,
          slug: slugFromUrl(hit.url) ?? undefined,
          status: typeof hit.status === 'string' ? hit.status : undefined,
        }
      }
      const total = Number(result.data?.total ?? 0)
      const size = Number(result.data?.ps ?? 50)
      if (page * size >= total) return null
    }
  } catch {
    return null
  }
  return null
}

/**
 * Resolve the leading command path of an argv against the live schema.
 * A flag or unknown positional stops the path; a deeper command name after
 * that point is rejected (it would let a write subcommand slip past the
 * read-only check).
 * @param {{ commands: Map<string, any> }} schema
 * @param {readonly string[]} tokens
 */
function parseCommandPath(schema, tokens) {
  const isCommandPrefix = candidate =>
    schema.commands.has(candidate) || [...schema.commands.keys()].some(key => key.startsWith(`${candidate} `))
  /** @type {string[]} */
  const pathTokens = []
  let index = 0
  for (; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.startsWith('-')) break
    const candidate = [...pathTokens, token].join(' ')
    if (!isCommandPrefix(candidate)) break
    pathTokens.push(token)
  }
  if (pathTokens.length === 0) {
    if (index < tokens.length && tokens[index].startsWith('-')) {
      return { error: 'command must start with a command name (put flags after the command path)' }
    }
    const names = [...schema.commands.keys()].filter(key => !key.includes(' ')).sort()
    return { error: `unknown toy command ${JSON.stringify(tokens[0])}; known commands: ${names.join(', ')}` }
  }
  for (const token of tokens.slice(index)) {
    if (token.startsWith('-')) continue
    const deeper = `${pathTokens.join(' ')} ${token}`
    if ([...schema.commands.keys()].some(key => key === deeper || key.startsWith(`${deeper} `))) {
      return { error: `subcommand ${JSON.stringify(token)} must come directly after the command path; flags cannot be interleaved (got ${JSON.stringify(tokens.join(' '))})` }
    }
  }
  const path = pathTokens.join(' ')
  const command = schema.commands.get(path)
  if (command === undefined) {
    const options = [...schema.commands.keys()].filter(key => key.startsWith(`${path} `)).sort()
    return { error: `incomplete toy command ${JSON.stringify(path)}; finish it with one of: ${options.join(', ')}` }
  }
  return { path, command, index }
}

/**
 * Validate a `toy_run` argv against the live `--help-json` schema.
 * @param {ToyCli} cli
 * @param {readonly string[]} tokens
 * @param {AbortSignal} [signal]
 */
async function validateReadOnlyCommand(cli, tokens, signal) {
  if (tokens.length === 0) return { error: 'command needs at least one token, e.g. ["mylist"]' }
  if (tokens.some(token => token === '--yes' || token.startsWith('--yes='))) {
    return { error: '--yes is never accepted by toy_run; submitting for review goes through toy_submit' }
  }
  const shortFlag = tokens.find(token => token.startsWith('-') && !token.startsWith('--') && token !== '-')
  if (shortFlag !== undefined) return { error: `short flags are not supported by toy_run: ${shortFlag}` }
  let schema
  try {
    schema = await cli.schema({ signal })
  } catch (error) {
    return { error: `could not read \`toy --help-json\`: ${error instanceof Error ? error.message : String(error)}` }
  }
  const parsed = parseCommandPath(schema, tokens)
  if ('error' in parsed) return parsed
  const { path, command } = parsed
  if (command.writes === true) {
    return { error: `\`toy ${path}\` writes online state; use the dedicated tools (toy_publish/toy_submit) so the preview and confirmation gates apply` }
  }
  if (/(^| )(login|logout|upgrade)$/.test(path) || path.endsWith(' clear')) {
    return { error: `\`toy ${path}\` is not available through toy_run; use toy_account or toy_history` }
  }
  if (command.annotations?.risk !== undefined) {
    return { error: `\`toy ${path}\` is marked as ${String(command.annotations.risk)}; it is not available through the read-only passthrough` }
  }
  const allowedFlags = new Set((schema.globalFlags ?? []).map(flag => flag.name))
  for (const flag of Array.isArray(command.flags) ? command.flags : []) {
    if (typeof flag?.name === 'string') allowedFlags.add(flag.name)
  }
  for (const token of tokens) {
    if (!token.startsWith('--')) continue
    const name = token.slice(2).split('=')[0]
    if (!allowedFlags.has(name)) {
      return { error: `unknown flag --${name} for \`toy ${path}\`; allowed: ${[...allowedFlags].sort().map(flag => `--${flag}`).join(', ') || '(none)'}` }
    }
  }
  return { argv: tokens }
}

/**
 * Validate `help: true` argv: the command must resolve and no write argument is
 * forwarded — only the command path reaches the CLI.
 * @param {ToyCli} cli
 * @param {readonly string[]} tokens
 * @param {AbortSignal} [signal]
 */
async function validateHelpCommand(cli, tokens, signal) {
  if (tokens.some(token => token === '--yes' || token.startsWith('--yes='))) {
    return { error: '--yes is not meaningful with help=true' }
  }
  if (tokens.length === 0) return { argv: tokens }
  let schema
  try {
    schema = await cli.schema({ signal })
  } catch (error) {
    return { error: `could not read \`toy --help-json\`: ${error instanceof Error ? error.message : String(error)}` }
  }
  const parsed = parseCommandPath(schema, tokens.filter(token => token !== '--help-json'))
  if ('error' in parsed) return parsed
  const extraArguments = tokens.slice(parsed.index).filter(token => !token.startsWith('-'))
  if (extraArguments.length > 0) {
    return { error: `help=true takes only the command path (and flags), not arguments: ${JSON.stringify(extraArguments)}` }
  }
  return { argv: parsed.path.split(' ') }
}

/**
 * Create the shared operations for one plugin instance.
 * @param {import('./service-api.ts').ToyServiceConfig} config
 * @param {import('./service-api.ts').ToyLogger} [logger]
 */
export function createToyService(config, logger = {}) {
  const cli = new ToyCli(config, logger)
  const pending = new PendingStore({ ttlMs: config.pendingTtlMs })
  // Skill management: `npx skills` owns ~/.agents/skills (the paths dsh
  // scans); the bundle does not ship its own copy.
  const skill = createSkillManager({
    ...(config.agentsHome === undefined || config.agentsHome === '' ? {} : { agentsHome: config.agentsHome }),
    ...(config.skillAgent === undefined || config.skillAgent === '' ? {} : { agent: config.skillAgent }),
    ...(config.skillTimeoutMs === undefined ? {} : { timeoutMs: config.skillTimeoutMs }),
  })
  /** One-shot tickets for the destructive local history clear (Remote-safe). */
  const historyClearTickets = new Map()
  const HISTORY_CLEAR_TTL_MS = 2 * 60 * 1000
  /** Active or latest streaming login session (single-flight). */
  let loginSession = {
    state: /** @type {import('../shared/types.ts').LoginSessionState} */ ({ ok: true, status: 'idle' }),
    cancel: /** @type {(() => void) | null} */ (null),
    done: /** @type {Promise<void> | null} */ (null),
    id: 0,
  }

  /** Resolve the binary, reporting a structured error instead of throwing. */
  async function binaryPath() {
    try {
      return { binary: await cli.resolveBinary() }
    } catch (error) {
      return {
        binary: '',
        error: {
          kind: 'binary-missing',
          message: error instanceof Error ? error.message : String(error),
          hint: error instanceof Error && error.message.includes('configured')
            ? 'fix the `binary` config path, or clear it to use PATH / ~/.local/bin/toy'
            : 'install with `curl -fsSL https://boss.hdslb.com/toy-cli/toy/install.sh | bash`, then refresh',
        },
      }
    }
  }

  return {
    /** Bundled vs managed skill state for the page's skill card. */
    async skillStatus() {
      return await skill.status()
    },

    /** Run the fixed `npx skills add/update` after the page's confirmation. */
    async installSkill() {
      return await skill.install()
    },

    /**
     * Account state: logged-in user, resolved binary, CLI version.
     * @returns {Promise<import('../shared/types.ts').AccountView>}
     */
    async account() {
      const resolved = await binaryPath()
      if (resolved.error !== undefined) return { ok: false, loggedIn: false, binary: '', error: resolved.error }
      let version
      try {
        version = (await cli.schema()).version ?? undefined
      } catch {
        version = undefined
      }
      const result = await cli.whoami()
      if (!result.ok) {
        if (result.error?.kind === 'login-expired') {
          return {
            ok: true,
            loggedIn: false,
            binary: resolved.binary,
            ...(version === undefined ? {} : { version }),
            hint: '在宿主机执行 toy login（或点登录按钮），完成后重试',
          }
        }
        return {
          ok: false,
          loggedIn: false,
          binary: resolved.binary,
          ...(version === undefined ? {} : { version }),
          error: { kind: result.error?.kind ?? 'cli', message: result.error?.message ?? 'whoami failed', ...(result.error?.hint === undefined ? {} : { hint: result.error.hint }) },
        }
      }
      const user = result.data
      return {
        ok: true,
        loggedIn: true,
        binary: resolved.binary,
        ...(version === undefined ? {} : { version }),
        user: { uid: Number(user?.uid ?? 0), name: String(user?.name ?? '') },
      }
    },


    /** Read-only `toy upgrade --check`; the page decides whether to confirm. */
    async cliUpdateCheck() {
      const result = await cli.runText(['upgrade', '--check'], { timeoutMs: Math.max(config.timeoutMs, 120_000) })
      if (!result.ok) {
        return {
          ok: false,
          upToDate: false,
          detail: result.text.trim(),
          error: { kind: result.error?.kind ?? 'cli', message: result.error?.message ?? 'upgrade --check failed', ...(result.error?.hint === undefined ? {} : { hint: result.error.hint }) },
        }
      }
      return { ok: true, ...parseUpgradeCheck(result.text) }
    },

    /** Replace the host's toy binary after the page's explicit confirmation. */
    async upgradeCli() {
      const result = await cli.runText(['upgrade'], { timeoutMs: Math.max(config.uploadTimeoutMs, 300_000) })
      if (!result.ok) {
        return {
          ok: false,
          output: result.text.trim(),
          error: { kind: result.error?.kind ?? 'cli', message: result.error?.message ?? 'toy upgrade failed', ...(result.error?.hint === undefined ? {} : { hint: result.error.hint }) },
        }
      }
      cli.schemaCache = null
      let version
      try {
        const versionResult = await cli.runText(['version'])
        if (versionResult.ok) version = parseVersionText(versionResult.text)
      } catch {
        version = undefined
      }
      return { ok: true, ...(version === undefined ? {} : { version }), output: result.text.trim() }
    },

    /**
     * Start the browser OAuth flow on the host.
     * @param {boolean} noOpen
     */
    async login(noOpen) {
      const argv = noOpen ? ['login', '--no-open'] : ['login']
      const result = await cli.runText(argv, { timeoutMs: config.loginTimeoutMs })
      if (!result.ok) {
        return { ok: false, loggedIn: false, binary: await cli.resolveBinary().catch(() => ''), error: { kind: result.error?.kind ?? 'cli', message: result.error?.message ?? 'login failed', ...(result.error?.hint === undefined ? {} : { hint: result.error.hint }) } }
      }
      const check = await this.account()
      if (check.loggedIn) return { ...check, output: result.text }
      return { ...check, output: result.text, hint: check.hint ?? '登录已完成但会话尚未生效，请稍后刷新' }
    },

    /**
     * Start a streaming OAuth login session and return once the URL arrives
     * (or after a brief wait if the CLI finishes or stays silent).
     * @param {boolean} noOpen
     * @returns {Promise<import('../shared/types.ts').LoginSessionState>}
     */
    async startLogin(noOpen) {
      if (loginSession.state.status === 'pending') {
        return { ...loginSession.state }
      }
      const sessionId = loginSession.id + 1
      let resolveReady
      const ready = new Promise(resolve => { resolveReady = resolve })
      const finishReady = () => { resolveReady?.() }
      const argv = noOpen ? ['login', '--no-open'] : ['login']

      loginSession = {
        id: sessionId,
        state: { ok: true, status: 'pending' },
        cancel: null,
        done: null,
      }

      const spawned = await cli.startLogin(argv, {
        timeoutMs: config.loginTimeoutMs,
        onUrl(url) {
          if (loginSession.id !== sessionId || loginSession.state.status !== 'pending') return
          loginSession.state = { ...loginSession.state, authUrl: url }
          finishReady()
        },
      })

      if (loginSession.id !== sessionId) {
        spawned.cancel()
        return { ...loginSession.state }
      }

      loginSession.cancel = spawned.cancel
      const donePromise = spawned.done.then(async result => {
        if (loginSession.id !== sessionId) return
        loginSession.cancel = null
        if (loginSession.state.status === 'cancelled' || result.error?.kind === 'aborted') {
          loginSession.state = { ok: false, status: 'cancelled' }
          finishReady()
          return
        }
        const authUrl = loginSession.state.authUrl
        if (!result.ok) {
          loginSession.state = {
            ok: false,
            status: 'failed',
            ...(authUrl === undefined ? {} : { authUrl }),
            error: {
              kind: result.error?.kind ?? 'cli',
              message: result.error?.message ?? 'login failed',
              ...(result.error?.hint === undefined ? {} : { hint: result.error.hint }),
            },
          }
          finishReady()
          return
        }
        const check = await this.account()
        if (loginSession.id !== sessionId) return
        if (check.loggedIn) {
          loginSession.state = {
            ok: true,
            status: 'succeeded',
            ...(authUrl === undefined ? {} : { authUrl }),
            account: { ...check, output: result.text },
          }
        } else {
          const fallbackAccount = {
            ...check,
            output: result.text,
            hint: check.hint ?? '登录已完成但会话尚未生效，请稍后刷新',
          }
          loginSession.state = check.error !== undefined
            ? { ok: false, status: 'failed', ...(authUrl === undefined ? {} : { authUrl }), account: fallbackAccount, error: check.error }
            : { ok: true, status: 'succeeded', ...(authUrl === undefined ? {} : { authUrl }), account: fallbackAccount }
        }
        finishReady()
      })
      loginSession.done = donePromise

      const waitTimer = setTimeout(finishReady, 3000)
      waitTimer.unref?.()
      await ready
      clearTimeout(waitTimer)
      return { ...loginSession.state }
    },

    /**
     * Poll the active or most recent streaming OAuth login session.
     * @returns {Promise<import('../shared/types.ts').LoginSessionState>}
     */
    async loginStatus() {
      return { ...loginSession.state }
    },

    /**
     * Cancel an active streaming OAuth login session and terminate its child process.
     * @returns {Promise<import('../shared/types.ts').LoginSessionState>}
     */
    async cancelLogin() {
      if (loginSession.state.status === 'pending') {
        const cancel = loginSession.cancel
        const done = loginSession.done
        loginSession.state = { ok: false, status: 'cancelled' }
        loginSession.cancel = null
        cancel?.()
        await done
      }
      return { ...loginSession.state }
    },

    /** Clear the local session. */
    async logout() {
      if (loginSession.state.status === 'pending') {
        await this.cancelLogin()
      }
      const result = await cli.runText(['logout'])
      if (!result.ok) {
        return { ok: false, loggedIn: false, binary: await cli.resolveBinary().catch(() => ''), error: { kind: result.error?.kind ?? 'cli', message: result.error?.message ?? 'logout failed', ...(result.error?.hint === undefined ? {} : { hint: result.error.hint }) } }
      }
      return { ok: true, loggedIn: false, binary: await cli.resolveBinary().catch(() => ''), output: result.text }
    },

    /**
     * One page of my Toys.
     * @param {number} page
     * @param {number} size clamped to {@link MAX_PAGE_SIZE}
     * @returns {Promise<import('../shared/types.ts').ToyListPage>}
     */
    async listToys(page, size) {
      const pageNumber = intOr(page, 1)
      const requested = intOr(size, 20)
      if (pageNumber < 1) throw new Error('page must be >= 1')
      if (requested < 1) throw new Error('size must be >= 1')
      const pageSize = Math.min(requested, MAX_PAGE_SIZE)
      const result = await cli.runJson(['mylist', '--page', String(pageNumber), '--size', String(pageSize)])
      if (!result.ok) throw throwCli(result, 'mylist failed')
      const data = result.data ?? {}
      const list = Array.isArray(data.list) ? data.list : []
      const servedPage = Number(data.pn)
      const reportedPage = Number.isFinite(servedPage) && servedPage >= 1 ? servedPage : pageNumber
      const servedSize = Number(data.ps)
      const reportedSize = Number.isFinite(servedSize) && servedSize > 0 ? servedSize : pageSize
      // pn/ps describe the page the CLI actually served, so the next call and
      // the pager must be computed from them, never from the request.
      const rawTotal = Number(data.total)
      const knownTotal = Number.isFinite(rawTotal) && rawTotal >= 0 ? rawTotal : undefined
      // Without a total, a full page is the only hint that more may follow:
      // treating the item count as the total would call a truncated list
      // complete, which is the bug this paging exists to prevent.
      const hasNext = list.length > 0 && (knownTotal === undefined
        ? list.length >= reportedSize
        : reportedPage * reportedSize < knownTotal)
      return {
        total: knownTotal ?? list.length,
        page: reportedPage,
        size: reportedSize,
        pages: knownTotal === undefined
          ? Math.max(1, reportedPage + (hasNext ? 1 : 0))
          : Math.max(1, Math.ceil(knownTotal / reportedSize)),
        hasNext,
        items: list.map(toToySummary),
      }
    },

    /**
     * Creator notifications. Read-only: the CLI never clears the platform's
     * unread badge, so this panel cannot either.
     * @param {number} category 0 all; other numbers come from the feed's categories
     * @returns {Promise<import('../shared/types.ts').NotifyFeed>}
     */
    async notifications(category = 0) {
      const requested = intOr(category, 0)
      // Upper bound is the server's: categories are defined there, not here.
      if (requested < 0) throw new Error('category must not be negative')
      const argv = ['notify', '--size', '50']
      if (requested > 0) argv.push('--category', String(requested))
      const result = await cli.runJson(argv)
      if (!result.ok) throw throwCli(result, 'notify failed')
      const data = result.data ?? {}
      const items = Array.isArray(data.items) ? data.items : []
      const feedUrl = normalizeActionUrl(data.notification_url)
      return {
        items: items.map((item) => {
          const actionUrl = normalizeActionUrl(item.action_url)
          return {
            id: Number(item.id ?? 0),
            category: Number(item.category ?? 0),
            ...(typeof item.origin === 'number' ? { origin: item.origin } : {}),
            ...(typeof item.template_code === 'string' ? { templateCode: item.template_code } : {}),
            title: typeof item.title === 'string' ? item.title : '',
            ...(typeof item.body === 'string' ? { body: item.body } : {}),
            ...(typeof item.action_text === 'string' ? { actionText: item.action_text } : {}),
            ...(actionUrl === undefined ? {} : { actionUrl }),
            ...(typeof item.ctime === 'number' ? { time: item.ctime } : {}),
          }
        }),
        ...(typeof data.new_count === 'number' ? { newCount: data.new_count } : {}),
        ...(typeof data.has_more === 'boolean' ? { hasMore: data.has_more } : {}),
        ...(feedUrl === undefined ? {} : { notificationUrl: feedUrl }),
        ...(Array.isArray(data.categories) ? { categories: normalizeCategories(data.categories) } : {}),
      }
    },

    /**
     * Public weekly issue from the Toy square.
     * @returns {Promise<import('../shared/types.ts').PlazaWeekly>}
     */
    async plazaWeekly() {
      const result = await cli.runJson(['plaza', 'weekly'])
      if (!result.ok) throw throwCli(result, 'plaza weekly failed')
      const data = result.data ?? {}
      if (typeof data.edition_no !== 'number' || !Array.isArray(data.items)) throw plazaShapeError(data, 'plaza weekly')
      const items = data.items.map((item) => {
        const author = item.user_info ?? {}
        const posterUrl = httpsUrl(item.poster_url)
        return {
          id: Number(item.id ?? 0),
          title: typeof item.title === 'string' ? item.title : '',
          ...(posterUrl === undefined ? {} : { posterUrl }),
          url: typeof item.url === 'string' ? item.url : '',
          ...(typeof author.mid === 'number' ? { authorMid: author.mid } : {}),
          ...(typeof author.name === 'string' ? { authorName: author.name } : {}),
          ...(typeof item.category === 'string' ? { category: item.category } : {}),
          ...(typeof item.play_count === 'number' ? { playCount: item.play_count } : {}),
          ...(typeof item.version === 'number' ? { version: item.version } : {}),
        }
      })
      return {
        editionNo: data.edition_no,
        ...(typeof data.status === 'string' ? { status: data.status } : {}),
        ...(typeof data.published_at === 'number' ? { publishedAt: data.published_at } : {}),
        itemCount: typeof data.item_count === 'number' ? data.item_count : items.length,
        items,
      }
    },

    /**
     * Latest videos from the official Toy account.
     * @param {number} [limit]
     * @returns {Promise<import('../shared/types.ts').PlazaOfficialVideos>}
     */
    async plazaOfficialVideos(limit = 10) {
      const requested = intOr(limit, 10)
      if (requested < 1) throw new Error('limit must be >= 1')
      const result = await cli.runJson(['plaza', 'official-videos', '--limit', String(Math.min(requested, 50))])
      if (!result.ok) throw throwCli(result, 'plaza official-videos failed')
      const data = result.data ?? {}
      // v0.8.1+ reports the official account as `official_mid`.
      const officialMid = data.official_mid
      if (typeof officialMid !== 'number' || !Number.isFinite(officialMid) || officialMid <= 0 || !Array.isArray(data.list)) {
        throw plazaShapeError(data, 'plaza official-videos')
      }
      return {
        officialMid,
        page: typeof data.pn === 'number' ? data.pn : 1,
        pageSize: typeof data.ps === 'number' ? data.ps : Math.min(requested, 50),
        hasMore: data.has_more === true,
        items: data.list.map((video) => {
          const cover = httpsUrl(video.cover)
          return {
            aid: Number(video.aid ?? 0),
            bvid: typeof video.bvid === 'string' ? video.bvid : '',
            title: typeof video.title === 'string' ? video.title : '',
            ...(cover === undefined ? {} : { cover }),
            duration: typeof video.duration === 'number' ? video.duration : 0,
            viewCount: typeof video.view_count === 'number' ? video.view_count : 0,
            publishedAt: typeof video.published_at === 'number' ? video.published_at : 0,
            url: typeof video.url === 'string' ? video.url : `https://www.bilibili.com/video/${video.bvid ?? ''}`,
          }
        }),
      }
    },

    /**
     * Category dictionary for the square filters.
     * @returns {Promise<readonly import('../shared/types.ts').PlazaCategory[]>}
     */
    async plazaCategories() {
      const result = await cli.runJson(['plaza', 'categories'])
      if (!result.ok) throw throwCli(result, 'plaza categories failed')
      const data = result.data ?? {}
      if (!Array.isArray(data.list)) throw plazaShapeError(data, 'plaza categories')
      return data.list
        .filter((item) => typeof item.code === 'string' && typeof item.label === 'string')
        .map((item) => ({ code: item.code, label: item.label }))
    },

    /**
     * One Toy's stats.
     * @param {number} id
     * @param {{ days?: number, start?: string, end?: string }} window
     * @returns {Promise<import('../shared/types.ts').ToyStats>}
     */
    async stats(id, window) {
      const toyId = intOr(id, 0)
      if (toyId <= 0) throw new Error('id must be a positive Toy id')
      const argv = ['stats', String(toyId)]
      const DATE = /^\d{4}-\d{2}-\d{2}$/
      if (typeof window.days === 'number' && window.days > 0) {
        if (window.days > 90) throw new Error('days must be between 1 and 90')
        argv.push('--days', String(intOr(window.days, 7)))
      } else if (typeof window.start === 'string' && window.end !== undefined) {
        if (!DATE.test(window.start) || !DATE.test(window.end)) throw new Error('start/end must be YYYY-MM-DD')
        argv.push('--start', window.start, '--end', window.end)
      }
      const result = await cli.runJson(argv)
      if (!result.ok) throw throwCli(result, 'stats failed')
      const data = result.data ?? {}
      const items = Array.isArray(data.items) ? data.items : []
      const dyn = data.dyn_stat ?? {}
      return {
        id: Number(data.id ?? toyId),
        items: items.map(item => ({
          date: String(item.date ?? ''),
          pv: Number(item.pv ?? 0),
          uv: Number(item.uv ?? 0),
          ...(typeof (item.retention_1d ?? item.uv_retained_1d) === 'number' ? { retention: Number(item.retention_1d ?? item.uv_retained_1d) } : {}),
        })),
        ...(Object.keys(dyn).length === 0 ? {} : {
          dynStat: {
            ...(typeof dyn.like === 'number' ? { like: dyn.like } : {}),
            ...(typeof dyn.favorite === 'number' ? { favorite: dyn.favorite } : {}),
            ...(typeof dyn.comment === 'number' ? { comment: dyn.comment } : {}),
            ...(typeof dyn.share === 'number' ? { share: dyn.share } : {}),
          },
        }),
      }
    },

    /**
     * Local publish/update history.
     * @param {string} [path]
     * @returns {Promise<readonly import('../shared/types.ts').HistoryRecord[]>}
     */
    async history(path = '') {
      const argv = ['history']
      if (path !== '') {
        if (path.startsWith('-')) throw new Error('path must not start with "-"')
        if (path === 'clear') throw new Error('use the clear control to delete local history')
        argv.push(path)
      }
      const result = await cli.runJson(argv)
      if (!result.ok) throw throwCli(result, 'history failed')
      const records = Array.isArray(result.data) ? result.data : []
      return records.map(record => ({
        ...(typeof record.id === 'number' ? { id: record.id } : {}),
        ...(typeof record.title === 'string' ? { title: record.title } : {}),
        ...(typeof record.path === 'string' ? { path: record.path } : {}),
        ...(typeof record.slug === 'string' ? { slug: record.slug } : {}),
        ...(typeof record.action === 'string' ? { action: record.action } : {}),
        ...(typeof record.time === 'string' ? { time: record.time } : {}),
        ...(typeof record.visibility === 'string' ? { visibility: record.visibility } : {}),
        ...(typeof record.cli_version === 'string' ? { cliVersion: record.cli_version } : {}),
      }))
    },

    /** Host paths from the local history, newest first. */
    async historyPaths() {
      const records = await this.history('')
      const seen = new Set()
      const paths = []
      for (const record of records) {
        if (record.path === undefined || record.path === '' || seen.has(record.path)) continue
        seen.add(record.path)
        paths.push(record.path)
      }
      return paths
    },

    /**
     * Issue a one-shot ticket for the destructive local history clear. The Web
     * page asks only after its typed confirmation; the ticket keeps a stray
     * single Remote call from wiping local history.
     * @param {string} ownerId
     */
    async prepareHistoryClear(ownerId) {
      const now = Date.now()
      for (const [token, ticket] of historyClearTickets) {
        if (ticket.expiresAt <= now) historyClearTickets.delete(token)
      }
      const ticket = { ownerId, expiresAt: now + HISTORY_CLEAR_TTL_MS }
      const token = randomUUID()
      historyClearTickets.set(token, ticket)
      return { ok: true, token, expiresAt: new Date(ticket.expiresAt).toISOString() }
    },

    /**
     * Consume a history-clear ticket and clear local records.
     * @param {string} token
     * @param {string} ownerId
     */
    async clearHistory(token, ownerId) {
      const ticket = historyClearTickets.get(token)
      if (ticket === undefined || ticket.ownerId !== ownerId || ticket.expiresAt <= Date.now()) {
        historyClearTickets.delete(token)
        return failure('confirmation-required', 'the history clear ticket is missing, expired, or belongs to another session')
      }
      historyClearTickets.delete(token)
      const result = await cli.run(['history', 'clear', '--yes'])
      if (!result.ok) return fromCliFailure(result)
      return { ok: true, output: typeof result.text === 'string' ? result.text : JSON.stringify(result.data ?? '') }
    },

    /**
     * Local package precheck; never uploads.
     * @param {import('./service-api.ts').PrecheckInput} input
     * @returns {Promise<import('../shared/types.ts').ToyPrecheck>}
     */
    async precheck(input) {
      const normalizedPath = normalizeHostPath(input.path)
      if (typeof normalizedPath !== 'string' || normalizedPath === '') throw new Error('path is required')
      const poster = normalizeHostPath(input.poster)
      const icon = normalizeHostPath(input.icon)
      const result = await precheck(normalizedPath, {
        ...(poster === undefined ? {} : { poster }),
        ...(icon === undefined ? {} : { icon }),
        ...(input.slug === undefined ? {} : { slug: input.slug }),
        ...(input.requireRootIndex === undefined ? {} : { requireRootIndex: input.requireRootIndex }),
      })
      return {
        ok: result.ok,
        kind: result.kind,
        errors: result.errors,
        warnings: result.warnings,
        findings: result.findings.map(finding => ({ severity: finding.severity, file: finding.file, message: finding.message })),
      }
    },

    /**
     * Upload once for a preview (path input) or plan a metadata-only update.
     * Never adds `--yes`.
     * @param {import('../shared/types.ts').PublishInput} input
     * @param {string} ownerId
     * @returns {Promise<import('../shared/types.ts').PublishPreparation>}
     */
    async preparePublish(input, ownerId) {
      const prepared = buildPublishIntent(input)
      if ('error' in prepared) return failure('invalid-argument', prepared.error)
      const { intent } = prepared

      /** @type {import('../shared/types.ts').ToyPrecheck | undefined} */
      let report
      if (intent.path !== null && config.precheck !== 'off') {
        const checked = await this.precheck({
          path: intent.path,
          ...(typeof input.poster === 'string' ? { poster: input.poster } : {}),
          ...(typeof input.icon === 'string' ? { icon: input.icon } : {}),
          ...(typeof input.slug === 'string' ? { slug: input.slug } : {}),
        })
        report = checked
        if (checked.errors > 0 && config.precheck === 'block') {
          return { ok: false, stage: 'blocked', precheck: checked, error: { kind: 'precheck-blocked', message: 'the local package precheck found blocking problems; nothing was uploaded', hint: 'fix the ERROR findings, or set precheck to warn/off' } }
        }
      }

      const numericId = intent.id === null ? null : Number(intent.id)
      const target = numericId === null ? undefined : (await findToy(cli, numericId)) ?? { id: numericId }

      // Fingerprint BEFORE the upload: the stored value must describe exactly
      // the bytes handed to the preview. A later edit then fails the submit
      // check instead of silently being submitted.
      let fingerprint
      if (intent.path !== null) {
        try {
          fingerprint = await packageFingerprint(intent.path)
        } catch (error) {
          return failure(
            'package-unreadable',
            `could not fingerprint the package before uploading: ${error instanceof Error ? error.message : String(error)}`,
            { hint: 'check the path and filesystem permissions, then prepare the publish again' },
          )
        }
      }

      // Poster/icon are separate files the CLI re-reads on submit: fingerprint
      // them too, so a cover swapped after the preview (or after a
      // metadata-only plan) is refused instead of silently submitted.
      /** @type {{ field: 'poster' | 'icon', path: string, fingerprint: string }[]} */
      const assets = []
      for (const file of intent.files) {
        try {
          assets.push({ field: file.field, path: file.path, fingerprint: await packageFingerprint(file.path) })
        } catch (error) {
          return failure(
            'asset-unreadable',
            `could not fingerprint the ${file.field} file before preparing: ${error instanceof Error ? error.message : String(error)}`,
            { hint: `check the ${file.field} path and filesystem permissions, then prepare the publish again` },
          )
        }
      }

      let previewUrl
      if (intent.hasPackage) {
        const result = await cli.runJson(intent.argv, { timeoutMs: config.uploadTimeoutMs })
        if (!result.ok) return { ...fromCliFailure(result), stage: 'preview' }
        previewUrl = typeof result.data?.preview_url === 'string' ? result.data.preview_url : undefined
        if (previewUrl === undefined) {
          return failure('invalid-output', 'the toy CLI did not return a preview_url; nothing was submitted. Check `toy upgrade` if this persists.')
        }
      }

      const summary = describeIntent(intent, { target })
      const stored = pending.create({
        ownerId,
        argv: intent.argv,
        action: intent.action,
        previewUrl: previewUrl ?? null,
        summary,
        targetId: numericId === null ? null : String(numericId),
        title: intent.title,
        slug: intent.slug,
        path: intent.path,
        fingerprint: fingerprint ?? null,
        assets,
      })

      return {
        ok: true,
        stage: previewUrl === undefined ? 'planned' : 'preview',
        pendingId: stored.token,
        ...(previewUrl === undefined ? {} : { previewUrl }),
        summary,
        action: intent.action,
        changes: intent.changes,
        ...(target === undefined ? {} : { target }),
        ...(report === undefined ? {} : { precheck: report }),
        expiresAt: new Date(stored.expiresAt).toISOString(),
      }
    },

    /**
     * Read a pending intent without consuming it (the tool half builds its
     * confirmation prompt from this).
     * @param {string} pendingId
     * @param {string} ownerId
     */
    async inspectPending(pendingId, ownerId) {
      const intent = pending.peek(pendingId)
      if (intent === undefined || intent.ownerId !== ownerId) return null
      return {
        pendingId: intent.token,
        summary: intent.summary,
        ...(intent.previewUrl === null ? {} : { previewUrl: intent.previewUrl }),
        action: intent.action,
        ...(intent.path === null ? {} : { path: intent.path }),
        ...(intent.targetId === null ? {} : { targetId: intent.targetId }),
        ...(intent.title === null ? {} : { title: intent.title }),
        ...(intent.slug === null ? {} : { slug: intent.slug }),
        ...(intent.fingerprint === null ? {} : { fingerprint: intent.fingerprint }),
        expiresAt: new Date(intent.expiresAt).toISOString(),
      }
    },

    /**
     * Submit a prepared publish with `--yes`. Callers must have obtained the
     * human confirmation already; this enforces the content and ownership
     * invariants.
     * @param {string} pendingId
     * @param {string} ownerId
     * @returns {Promise<import('../shared/types.ts').SubmitResult>}
     */
    async submitPublish(pendingId, ownerId) {
      const existing = pending.peek(pendingId)
      if (existing === undefined) return submitFailure(failure('unknown-pending', 'unknown or already used pending id; prepare the publish again'), false)
      if (existing.ownerId !== ownerId) return submitFailure(failure('foreign-pending', 'this pending intent belongs to another session'), false)
      // Refusals before `pending.take` keep the intent live (pendingRetained).
      if (existing.path !== null) {
        if (existing.fingerprint === null) {
          return submitFailure(failure('package-unverified', 'this pending intent has no package fingerprint, so its content cannot be verified; prepare the publish again'), true)
        }
        let current
        try {
          current = await packageFingerprint(existing.path)
        } catch {
          return submitFailure(failure('package-missing', `the package path ${existing.path} is no longer readable; prepare the publish again`), true)
        }
        if (current !== existing.fingerprint) {
          return submitFailure(failure('package-changed', `the package at ${existing.path} changed after the preview was created; prepare the publish again and re-check the new preview`), true)
        }
      }
      // Checked before the token is consumed: a refused submit keeps the
      // intent, and `--yes` never runs with a poster/icon the user did not see.
      for (const asset of existing.assets) {
        let current
        try {
          current = await packageFingerprint(asset.path)
        } catch {
          return submitFailure(failure('asset-missing', `the ${asset.field} file ${asset.path} is no longer readable; prepare the publish again`), true)
        }
        if (current !== asset.fingerprint) {
          return submitFailure(failure('asset-changed', `the ${asset.field} file ${asset.path} changed after the publish was prepared; prepare the publish again and re-check it`), true)
        }
      }
      const taken = pending.take(pendingId, ownerId)
      if ('error' in taken) return submitFailure(failure(taken.kind === 'expired' ? 'expired-pending' : taken.kind, taken.error), false)
      // From here the one-shot token is consumed: a failure never makes it
      // submittable again, and the caller must not retry with it.
      const result = await cli.runJson([...taken.intent.argv, '--yes'], { timeoutMs: config.uploadTimeoutMs })
      if (!result.ok) {
        const failed = fromCliFailure(result)
        const outcome = NOT_SUBMITTED_KINDS.has(failed.error.kind) ? 'not-submitted' : 'unknown'
        // A generic "retry" hint (e.g. for a timeout) is wrong after `--yes`
        // may have gone through: replace it with the reconcile instruction.
        const settled = outcome === 'unknown' ? { ...failed, error: { ...failed.error, hint: UNKNOWN_SUBMIT_HINT } } : failed
        return { ...submitFailure(settled, false, outcome), previewUrl: taken.intent.previewUrl ?? undefined }
      }
      const data = result.data ?? {}
      return {
        ok: true,
        submitted: true,
        ...(data.id === undefined ? (taken.intent.targetId === null ? {} : { id: Number(taken.intent.targetId) }) : { id: Number(data.id) }),
        ...(typeof data.status === 'string' ? { status: data.status } : {}),
        ...(typeof data.preview_url === 'string' ? { previewUrl: data.preview_url } : (taken.intent.previewUrl === null ? {} : { previewUrl: taken.intent.previewUrl })),
        action: taken.intent.action,
      }
    },

    /**
     * Drop a pending intent the caller abandoned.
     * @param {string} pendingId
     * @param {string} ownerId
     */
    async cancelPending(pendingId, ownerId) {
      return pending.cancel(pendingId, ownerId)
    },

    /**
     * Run one validated read-only `toy` command (the `toy_run` tool).
     * @param {readonly string[]} command
     * @param {boolean} help
     * @param {AbortSignal} [signal]
     * @returns {Promise<import('./service-api.ts').ReadOnlyRun>}
     */
    async runReadOnly(command, help, signal) {
      const tokens = Array.isArray(command) ? command.map(String) : []
      if (tokens.length === 0) return failure('invalid-argument', 'command must be a non-empty array, e.g. ["mylist"]')
      if (help === true) {
        const withoutHelp = tokens.filter(token => token !== '--help-json')
        const validated = await validateHelpCommand(cli, withoutHelp, signal)
        if ('error' in validated) return failure('read-only-violation', validated.error)
        const result = await cli.runJson([...validated.argv, '--help-json'], { signal })
        if (!result.ok) return fromCliFailure(result)
        return { ok: true, help: result.data }
      }
      const valid = await validateReadOnlyCommand(cli, tokens, signal)
      if ('error' in valid) return failure('read-only-violation', valid.error)
      const result = await cli.runJson(valid.argv, { signal })
      if (!result.ok) return fromCliFailure(result)
      return { ok: true, command: valid.argv.join(' '), data: result.data }
    },
  }
}
