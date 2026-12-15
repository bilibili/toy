#!/usr/bin/env node
/**
 * Harness-neutral stdio MCP server for the Toy CLI.
 *
 * Exposes the same eight `toy_*` tools as the DSH plugin through the shared
 * `@bilibili/toy-core` contract. Tool results are the same JSON payloads the
 * DSH plugin returns; confirmation is delegated to the MCP client (elicitation)
 * or a loopback-only browser page when the client cannot elicit.
 *
 * stdout is reserved for newline-delimited JSON-RPC; diagnostics go to stderr.
 */

import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'

import {
  DEFAULT_LOGIN_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_PENDING_TTL_MS,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_UPLOAD_TIMEOUT_MS,
  createToyService,
  createToyToolHandlers,
} from '@bilibili/toy-core'

import { createMcpConfirmation, DEFAULT_CONFIRM_TIMEOUT_MS, openInBrowser } from './confirmation.js'

export const SERVER_NAME = 'bilibili-toy'
export const SERVER_VERSION = '0.1.0'
export const DEFAULT_PROTOCOL_VERSION = '2025-06-18'
/** MCP protocol revisions this server understands; unknown client versions negotiate down to the default. */
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']

/**
 * Resolve the MCP server configuration from environment variables.
 * @param {Record<string, string | undefined>} env
 */
export function resolveMcpConfig(env = process.env) {
  const positive = (name, fallback) => {
    const raw = env[name]
    if (raw === undefined || raw === '') return fallback
    const value = Number(raw)
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback
  }
  const precheck = env.TOY_PRECHECK === 'warn' || env.TOY_PRECHECK === 'off' ? env.TOY_PRECHECK : 'block'
  return {
    binary: typeof env.TOY_BINARY === 'string' ? env.TOY_BINARY : '',
    timeoutMs: positive('TOY_TIMEOUT_MS', DEFAULT_TIMEOUT_MS),
    uploadTimeoutMs: positive('TOY_UPLOAD_TIMEOUT_MS', DEFAULT_UPLOAD_TIMEOUT_MS),
    loginTimeoutMs: positive('TOY_LOGIN_TIMEOUT_MS', DEFAULT_LOGIN_TIMEOUT_MS),
    maxOutputBytes: positive('TOY_MAX_OUTPUT_BYTES', DEFAULT_MAX_OUTPUT_BYTES),
    precheck,
    pendingTtlMs: positive('TOY_PENDING_TTL_MS', DEFAULT_PENDING_TTL_MS),
    env: {},
    envScrubPrefixes: /** @type {string[]} */ ([]),
  }
}

/**
 * @param {ReturnType<typeof resolveMcpConfig>} config
 * @param {Record<string, string | undefined>} env
 */
export function resolveConfirmationMode(config, env = process.env) {
  void config
  const raw = env.TOY_MCP_CONFIRMATION
  if (raw === 'auto' || raw === 'elicitation' || raw === 'loopback' || raw === 'deny') return raw
  return 'auto'
}

function rpcError(code, message) {
  const error = new Error(message)
  return Object.assign(error, { jsonRpcError: { code, message } })
}

/**
 * Wire one MCP stdio connection.
 *
 * @param {{
 *   input: NodeJS.ReadableStream,
 *   output: NodeJS.WritableStream,
 *   service: any,
 *   logger?: { info?: (message: string) => void, warn?: (message: string) => void },
 *   version?: string,
 *   ownerId?: string,
 *   confirmation?: (request: any, context?: { signal?: AbortSignal }) => Promise<any>,
 *   createConfirmation?: (services: {
 *     getClientCapabilities: () => Record<string, unknown> | undefined,
 *     sendRequest: (method: string, params: Record<string, unknown>, options?: { signal?: AbortSignal, timeoutMs?: number }) => Promise<any>,
 *     logger: { info?: (message: string) => void, warn?: (message: string) => void },
 *   }) => (request: any, context?: { signal?: AbortSignal }) => Promise<any>,
 * }} options
 */
export function createMcpConnection(options) {
  const { input, output, service } = options
  const logger = options.logger ?? {}
  const version = options.version ?? SERVER_VERSION
  const ownerId = options.ownerId ?? `mcp-${randomUUID()}`
  const tools = createToyToolHandlers({ service, logger })

  const write = message => {
    try {
      output.write(`${JSON.stringify(message)}\n`)
    } catch (error) {
      logger.warn?.(`toy-mcp: failed to write a JSON-RPC message: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** @type {Record<string, unknown> | undefined} */
  let clientCapabilities
  let protocolVersion = DEFAULT_PROTOCOL_VERSION
  let nextServerRequestId = 1
  let closed = false
  const pendingServerRequests = new Map()
  const activeCalls = new Map()

  /**
   * Send a server-to-client JSON-RPC request (used for MCP elicitation).
   * @param {string} method
   * @param {Record<string, unknown>} params
   * @param {{ signal?: AbortSignal, timeoutMs?: number }} [requestOptions]
   */
  function sendRequest(method, params, requestOptions = {}) {
    return new Promise((resolve, reject) => {
      if (closed) {
        reject(new Error('connection is closed'))
        return
      }
      const id = `toy-mcp-${nextServerRequestId++}`
      const timeoutMs = requestOptions.timeoutMs ?? DEFAULT_CONFIRM_TIMEOUT_MS
      let timer = null
      let onAbort = null
      const cleanup = () => {
        if (timer !== null) clearTimeout(timer)
        if (onAbort !== null && requestOptions.signal !== undefined) {
          requestOptions.signal.removeEventListener('abort', onAbort)
        }
        pendingServerRequests.delete(id)
      }
      /** @param {any} error */
      const fail = error => {
        cleanup()
        reject(error)
      }
      if (requestOptions.signal?.aborted === true) {
        reject(new Error('aborted'))
        return
      }
      if (timeoutMs > 0) {
        timer = setTimeout(() => fail(new Error('request timed out')), timeoutMs)
        timer.unref?.()
      }
      if (requestOptions.signal !== undefined) {
        onAbort = () => fail(new Error('aborted'))
        requestOptions.signal.addEventListener('abort', onAbort, { once: true })
      }
      pendingServerRequests.set(id, {
        resolve: value => { cleanup(); resolve(value) },
        reject: error => fail(error),
      })
      write({ jsonrpc: '2.0', id, method, params })
    })
  }

  const confirmation = options.confirmation
    ?? options.createConfirmation?.({
      getClientCapabilities: () => clientCapabilities,
      sendRequest,
      logger,
    })
    ?? (async () => null)

  /** @param {any} message */
  function resolveServerResponse(message) {
    const pending = pendingServerRequests.get(String(message.id))
    if (pending === undefined) return
    if (message.error !== undefined) {
      pending.reject(new Error(typeof message.error?.message === 'string' ? message.error.message : 'client returned an error'))
    } else {
      pending.resolve(message.result)
    }
  }

  /**
   * @param {string} method
   * @param {Record<string, any>} params
   * @param {string | number} id
   */
  async function dispatch(method, params, id) {
    if (method === 'initialize') {
      clientCapabilities = params.capabilities !== null && typeof params.capabilities === 'object' ? params.capabilities : {}
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
      protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL_VERSION
      return {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version },
        instructions: 'Tools for the Bilibili Toy creator CLI. Call toy_publish to prepare a preview, then toy_submit after the human confirms.',
      }
    }
    if (method === 'ping') return {}
    if (method === 'tools/list') {
      return {
        tools: tools.definitions.map(definition => ({
          name: definition.name,
          description: definition.description,
          inputSchema: definition.parameters,
        })),
      }
    }
    if (method === 'tools/call') {
      const name = params.name
      if (typeof name !== 'string' || !tools.definitions.some(definition => definition.name === name)) {
        throw rpcError(-32602, `unknown tool ${JSON.stringify(name)}`)
      }
      const args = params.arguments
      if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) {
        throw rpcError(-32602, 'tool arguments must be an object')
      }
      const controller = new AbortController()
      const callKey = String(id)
      activeCalls.set(callKey, controller)
      try {
        const value = await tools.execute(name, args ?? {}, {
          ownerId,
          signal: controller.signal,
          streamingLogin: true,
          confirm: request => confirmation(request, { signal: controller.signal }),
        })
        const isError = value !== null && typeof value === 'object' && value.ok === false
        return {
          content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
          ...(isError ? { isError: true } : {}),
        }
      } catch (error) {
        const failureValue = {
          ok: false,
          error: { kind: 'internal', message: error instanceof Error ? error.message : String(error) },
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(failureValue, null, 2) }],
          isError: true,
        }
      } finally {
        activeCalls.delete(callKey)
      }
    }
    throw rpcError(-32601, `Method not found: ${method}`)
  }

  /** @param {any} message */
  async function handleMessage(message) {
    if (message === null || typeof message !== 'object' || Array.isArray(message)) {
      write({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } })
      return
    }
    if (typeof message.method !== 'string') {
      if (message.id !== undefined) resolveServerResponse(message)
      return
    }
    if (message.id === undefined) {
      if (message.method === 'notifications/cancelled') {
        const requestId = message.params?.requestId
        if (requestId !== undefined) activeCalls.get(String(requestId))?.abort()
      }
      // notifications/initialized and other notifications need no reply.
      return
    }
    try {
      const result = await dispatch(message.method, message.params !== null && typeof message.params === 'object' ? message.params : {}, message.id)
      if (!closed) write({ jsonrpc: '2.0', id: message.id, result })
    } catch (error) {
      if (closed) return
      const errorBody = error?.jsonRpcError ?? {
        code: -32603,
        message: error instanceof Error ? error.message : String(error),
      }
      write({ jsonrpc: '2.0', id: message.id, error: errorBody })
    }
  }

  const lines = createInterface({ input, crlfDelay: Infinity })
  lines.on('line', line => {
    const trimmed = line.trim()
    if (trimmed === '') return
    let message
    try {
      message = JSON.parse(trimmed)
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }
    void handleMessage(message)
  })
  lines.on('close', () => {
    if (!closed) close()
  })

  function close() {
    if (closed) return
    closed = true
    try { lines.close() } catch { /* ignore */ }
    for (const controller of activeCalls.values()) controller.abort()
    activeCalls.clear()
    for (const pending of pendingServerRequests.values()) pending.reject(new Error('connection closed'))
    pendingServerRequests.clear()
  }

  return {
    close,
    sendRequest,
    getClientCapabilities: () => clientCapabilities,
    getOwnerId: () => ownerId,
    tools,
  }
}

/**
 * Run the stdio server on process.stdin/process.stdout.
 */
export function main() {
  const stderrLogger = {
    info: message => { process.stderr.write(`[toy-mcp] ${message}\n`) },
    warn: message => { process.stderr.write(`[toy-mcp] ${message}\n`) },
  }
  const config = resolveMcpConfig(process.env)
  const mode = resolveConfirmationMode(config, process.env)
  let confirmationTimeoutMs = DEFAULT_CONFIRM_TIMEOUT_MS
  const rawTimeout = process.env.TOY_MCP_CONFIRM_TIMEOUT_MS
  if (rawTimeout !== undefined && rawTimeout !== '') {
    const parsed = Number(rawTimeout)
    if (Number.isFinite(parsed) && parsed > 0) confirmationTimeoutMs = Math.trunc(parsed)
  }
  const service = createToyService(config, stderrLogger)
  const connection = createMcpConnection({
    input: process.stdin,
    output: process.stdout,
    service,
    logger: stderrLogger,
    createConfirmation: ({ getClientCapabilities, sendRequest, logger }) => createMcpConfirmation({
      mode,
      getClientCapabilities,
      sendRequest,
      timeoutMs: confirmationTimeoutMs,
      openUrl: openInBrowser,
      logger,
    }),
  })
  const shutdown = () => {
    connection.close()
    void service.cancelLogin?.().catch(() => {})
  }
  process.once('SIGINT', () => { shutdown(); process.exitCode = 0 })
  process.once('SIGTERM', () => { shutdown(); process.exitCode = 0 })
  process.stdin.once('end', shutdown)
  return connection
}

const entry = process.argv[1] === undefined ? '' : pathToFileURL(process.argv[1]).href
if (import.meta.url === entry) {
  main()
}
