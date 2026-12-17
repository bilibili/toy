/**
 * Human confirmation for the MCP adapter.
 *
 * Two transports are supported:
 *   1. MCP elicitation (`elicitation/create`) when the client advertises the
 *      `elicitation` capability;
 *   2. a loopback-only confirmation page opened in the user's browser when no
 *      elicitation capability is available.
 *
 * Security invariants: no approval is inferred from the model's own words; the
 * loopback nonce/URL never appears in tool output, stdout or logs; the page
 * renders only host-side request data; POSTs are checked against Host/Origin/
 * Sec-Fetch-Site; the listener binds 127.0.0.1 only, is one-shot and expires.
 * Any unavailable/failed channel returns null so the core fails closed.
 */

import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'

const MAX_BODY_BYTES = 4096
export const DEFAULT_CONFIRM_TIMEOUT_MS = 120_000

/** @param {unknown} value */
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char])
}

/**
 * Open a URL in the user's default browser.
 * @param {string} url
 * @returns {Promise<boolean>}
 */
export function openInBrowser(url) {
  return new Promise(resolve => {
    let command
    let args
    if (process.platform === 'win32') {
      command = 'cmd'
      args = ['/c', 'start', '', url]
    } else if (process.platform === 'darwin') {
      command = 'open'
      args = [url]
    } else {
      command = 'xdg-open'
      args = [url]
    }
    let child
    try {
      child = spawn(command, args, { stdio: 'ignore', windowsHide: true, detached: true })
    } catch {
      resolve(false)
      return
    }
    let settled = false
    const settle = value => {
      if (settled) return
      settled = true
      resolve(value)
    }
    child.once('error', () => settle(false))
    child.once('spawn', () => {
      child.unref?.()
      settle(true)
    })
  })
}

function pageHtml(request) {
  const detail = request.detail === undefined ? '' : `<p class="detail">${escapeHtml(request.detail)}</p>`
  const confirmDescription = request.confirmDescription === undefined
    ? ''
    : `<span class="hint">${escapeHtml(request.confirmDescription)}</span>`
  const cancelDescription = request.cancelDescription === undefined
    ? ''
    : `<span class="hint">${escapeHtml(request.cancelDescription)}</span>`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(request.header)}</title>
<style>
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; padding: 2rem; background: #f5f6f8; color: #1c1e21; }
  main { max-width: 42rem; margin: 0 auto; background: #fff; border: 1px solid #e3e5e8; border-radius: 10px; padding: 1.5rem 1.75rem; }
  h1 { font-size: 1.2rem; margin: 0 0 1rem; }
  .question { white-space: pre-wrap; }
  .detail { color: #555; word-break: break-word; }
  .actions { display: flex; gap: .75rem; margin-top: 1.5rem; flex-wrap: wrap; }
  button { font: inherit; padding: .55rem 1rem; border-radius: 7px; border: 1px solid #c9ccd1; background: #fff; cursor: pointer; }
  button.primary { background: #1f6feb; border-color: #1f6feb; color: #fff; }
  .hint { display: block; font-size: .8rem; color: #666; margin-top: .2rem; }
</style>
</head>
<body>
<main>
  <h1>${escapeHtml(request.header)}</h1>
  <p class="question">${escapeHtml(request.question)}</p>
  ${detail}
  <form method="POST">
    <div class="actions">
      <button class="primary" type="submit" name="decision" value="approve">${escapeHtml(request.confirmLabel)}${confirmDescription}</button>
      <button type="submit" name="decision" value="cancel">${escapeHtml(request.cancelLabel)}${cancelDescription}</button>
    </div>
  </form>
</main>
</body>
</html>`
}

function resultHtml(approved) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Toy</title></head><body style="font:15px system-ui,sans-serif;padding:2rem"><p>${approved ? 'Approved. You can close this tab.' : 'Cancelled. You can close this tab.'}</p></body></html>`
}

/**
 * Run one loopback confirmation.
 * @param {{
 *   header: string, question: string, detail?: string,
 *   confirmLabel: string, cancelLabel: string,
 *   confirmDescription?: string, cancelDescription?: string,
 * }} request
 * @param {{ timeoutMs?: number, openUrl?: (url: string) => Promise<boolean> | boolean, signal?: AbortSignal, logger?: { warn?: (message: string) => void } }} [options]
 * @returns {Promise<{ approved: boolean, answer: string | null, channel: 'loopback-page', outcome?: string } | null>}
 */
export async function loopbackConfirmation(request, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONFIRM_TIMEOUT_MS
  const openUrl = options.openUrl ?? openInBrowser
  const logger = options.logger ?? {}
  const nonce = randomBytes(24).toString('hex')
  const path = `/confirm/${nonce}`

  /** @type {ReturnType<typeof createServer>} */
  const server = createServer((req, res) => {
    /** @param {number} status @param {Record<string, string>} headers @param {string} body */
    const reply = (status, headers, body) => {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
        ...headers,
      })
      res.end(body)
    }

    const host = req.headers.host
    if (host !== expectedHost) {
      reply(403, {}, 'Forbidden')
      return
    }
    const pathname = new URL(req.url ?? '/', expectedOrigin).pathname
    if (pathname !== path) {
      reply(404, {}, 'Not found')
      return
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      reply(200, {}, pageHtml(request))
      return
    }
    if (req.method !== 'POST') {
      reply(405, { Allow: 'GET, POST' }, 'Method not allowed')
      return
    }
    const origin = req.headers.origin
    if (origin !== undefined && origin !== expectedOrigin) {
      reply(403, {}, 'Forbidden')
      return
    }
    const fetchSite = req.headers['sec-fetch-site']
    if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      reply(403, {}, 'Forbidden')
      return
    }
    let body = ''
    let bytes = 0
    req.on('data', chunk => {
      bytes += chunk.length
      if (bytes > MAX_BODY_BYTES) {
        req.destroy()
        return
      }
      body += chunk.toString('utf8')
    })
    req.on('end', () => {
      if (settled) {
        reply(410, {}, 'This confirmation is no longer valid.')
        return
      }
      const decision = new URLSearchParams(body).get('decision')
      if (decision !== 'approve' && decision !== 'cancel') {
        reply(400, {}, 'Invalid decision')
        return
      }
      settle({ approved: decision === 'approve', answer: decision, channel: 'loopback-page' })
      reply(200, {}, resultHtml(decision === 'approve'))
    })
  })

  let settled = false
  let timer = null
  let onAbort = null
  let expectedHost = ''
  let expectedOrigin = ''

  /** @param {{ approved: boolean, answer: string | null, channel: 'loopback-page', outcome?: string } | null} result */
  let resolveResult
  const result = new Promise(resolve => { resolveResult = resolve })

  const settle = value => {
    if (settled) return
    settled = true
    if (timer !== null) clearTimeout(timer)
    if (onAbort !== null && options.signal !== undefined) options.signal.removeEventListener('abort', onAbort)
    try { server.close() } catch { /* ignore */ }
    resolveResult(value)
  }

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve(undefined))
    })
  } catch (error) {
    logger.warn?.(`toy-mcp: could not start the local confirmation server: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
  const address = server.address()
  if (address === null || typeof address === 'string') {
    try { server.close() } catch { /* ignore */ }
    return null
  }
  expectedHost = `127.0.0.1:${address.port}`
  expectedOrigin = `http://${expectedHost}`

  if (options.signal?.aborted === true) {
    try { server.close() } catch { /* ignore */ }
    return { approved: false, answer: null, channel: 'loopback-page', outcome: 'aborted' }
  }
  if (options.signal !== undefined) {
    onAbort = () => settle({ approved: false, answer: null, channel: 'loopback-page', outcome: 'aborted' })
    options.signal.addEventListener('abort', onAbort, { once: true })
  }
  timer = setTimeout(() => {
    settle({ approved: false, answer: null, channel: 'loopback-page', outcome: 'timeout' })
  }, timeoutMs)
  timer.unref?.()

  let opened
  try {
    opened = await openUrl(`${expectedOrigin}${path}`)
  } catch {
    opened = false
  }
  if (opened === false) {
    settle(null)
  }
  return await result
}

/**
 * Ask via MCP elicitation when the client supports it.
 * @param {string} method
 * @param {Record<string, unknown>} params
 * @param {(method: string, params: Record<string, unknown>, options?: { signal?: AbortSignal, timeoutMs?: number }) => Promise<any>} sendRequest
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} options
 */
async function elicitationConfirm(method, params, sendRequest, options = {}) {
  let response
  try {
    response = await sendRequest(method, params, options)
  } catch {
    return null
  }
  if (response === null || typeof response !== 'object') return null
  const action = response.action
  if (action === 'accept' && response.content?.confirm === true) {
    return { approved: true, answer: 'approve', channel: 'mcp-elicitation' }
  }
  return {
    approved: false,
    answer: action === 'decline' || action === 'cancel' ? action : null,
    channel: 'mcp-elicitation',
    outcome: action === 'accept' ? 'declined' : String(action ?? 'no answer'),
  }
}

/**
 * Create the confirmation port used by the MCP tool handlers.
 * @param {{
 *   mode?: 'auto' | 'elicitation' | 'loopback' | 'deny',
 *   getClientCapabilities: () => Record<string, unknown> | undefined,
 *   sendRequest: (method: string, params: Record<string, unknown>, options?: { signal?: AbortSignal, timeoutMs?: number }) => Promise<any>,
 *   timeoutMs?: number,
 *   openUrl?: (url: string) => Promise<boolean> | boolean,
 *   logger?: { warn?: (message: string) => void },
 * }} options
 */
export function createMcpConfirmation(options) {
  const mode = options.mode ?? 'auto'
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONFIRM_TIMEOUT_MS
  const logger = options.logger ?? {}

  /**
   * @param {{ header: string, question: string, detail?: string, confirmLabel: string, cancelLabel: string, confirmDescription?: string, cancelDescription?: string }} request
   * @param {{ signal?: AbortSignal }} [context]
   */
  return async function confirm(request, context = {}) {
    if (mode === 'deny') return null
    const usesElicitation = mode === 'elicitation' || (mode === 'auto' && options.getClientCapabilities()?.elicitation !== undefined)
    if (usesElicitation) {
      const detail = request.detail === undefined ? '' : `\n\n${request.detail}`
      const description = request.confirmDescription === undefined
        ? 'Approve this action.'
        : `${request.confirmDescription} Select true to approve, false to decline.`
      return await elicitationConfirm('elicitation/create', {
        message: `${request.header}\n\n${request.question}${detail}`,
        requestedSchema: {
          type: 'object',
          properties: {
            confirm: {
              type: 'boolean',
              title: request.confirmLabel,
              description,
            },
          },
          required: ['confirm'],
        },
      }, options.sendRequest, { timeoutMs, ...(context.signal === undefined ? {} : { signal: context.signal }) })
    }
    if (mode === 'elicitation') return null
    return await loopbackConfirmation(request, {
      timeoutMs,
      ...(options.openUrl === undefined ? {} : { openUrl: options.openUrl }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
      logger,
    })
  }
}
