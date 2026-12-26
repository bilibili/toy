/**
 * DSH adapter for the harness-neutral model tool contract in
 * `@bilibili/toy-core/tools`.
 *
 * The core owns the tool definitions, result shapes, publish/submit/history
 * safety orchestration and confirmation request; this module only registers
 * them on DSH's tool registry, maps the confirmation port to DSH's question UI
 * / approval seam, and attaches `dsh-go/view` presentation metadata.
 *
 * @module dsh-toy/tools
 */

import { createToyToolHandlers } from '@bilibili/toy-core/tools'
import {
  accountCardView,
  listCardView,
  precheckCardView,
  publishCardView,
  statsCardView,
  submitCardView,
  toolCard,
} from './tool-cards.js'

const TOOL_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

/** @param {(args: any, value: any) => Record<string, unknown> | null | undefined} build */
function outputWithCard(build) {
  return {
    ...TOOL_OUTPUT,
    presentationMeta: toolCard(build),
  }
}

const CARD_VIEWS = {
  toy_account: accountCardView,
  toy_list: listCardView,
  toy_stats: statsCardView,
  toy_precheck: precheckCardView,
  toy_publish: publishCardView,
  toy_submit: submitCardView,
}

/** @param {string} name */
function outputFor(name) {
  const card = CARD_VIEWS[name]
  return card === undefined ? TOOL_OUTPUT : outputWithCard(card)
}

/**
 * Ask the user a question, preferring the question UI and falling back to the
 * approval seam. Returns null when no answerer exists (the caller must fail
 * closed).
 * @param {any} ctx
 * @param {{ agent?: { id: string }, signal?: AbortSignal, callId?: string }} exec
 * @param {{ toolName: string, header: string, question: string, detail?: string, options: readonly { label: string, description?: string }[] }} request
 * @returns {Promise<{ approved: boolean, answer: string | null, channel: 'question' | 'approval', outcome?: string } | null>}
 */
async function askUser(ctx, exec, request) {
  const agent = exec.agent
  if (agent === undefined) return null

  const questions = /** @type {any} */ (ctx.get('userQuestions'))
  if (questions !== undefined && typeof questions?.ask === 'function') {
    try {
      const response = await questions.ask({
        agent,
        questions: [{
          id: 'confirm',
          header: request.header,
          question: request.question,
          ...(request.detail === undefined ? {} : { detail: request.detail }),
          options: request.options.map(option => ({
            label: option.label,
            ...(option.description === undefined ? {} : { description: option.description }),
          })),
        }],
        signal: exec.signal,
      })
      const selected = response?.answers?.find(item => item.id === 'confirm')?.selected ?? []
      const answer = Array.isArray(selected) && selected.length > 0 ? selected[0] : null
      const confirmLabel = request.options[0]?.label
      return { approved: answer !== null && answer === confirmLabel, answer, channel: 'question' }
    } catch (error) {
      // An aborted turn must cancel the tool, not silently fall through to a
      // second prompt.
      if (error?.name === 'ASK_ABORTED' || error?.code === 'ASK_ABORTED' || /ASK_ABORTED/.test(String(error?.message ?? ''))) {
        throw error
      }
      // Otherwise fall through to the approval seam.
    }
  }

  const approval = /** @type {any} */ (ctx.get('approval'))
  if (approval !== undefined && typeof approval?.request === 'function') {
    try {
      const outcome = await approval.request({
        agent,
        toolName: request.toolName,
        callId: exec.callId,
        reason: request.question,
        displayReason: {
          en: `${request.header}: ${request.question.split('\n')[0]}`,
          zh: `${request.header}：${request.question.split('\n')[0]}`,
        },
        signal: exec.signal,
      })
      return { approved: outcome === 'allowed-once', answer: null, channel: 'approval', outcome }
    } catch {
      return null
    }
  }

  return null
}

/**
 * Register every model-facing tool on the calling context.
 *
 * @param {any} ctx cordis context; needs `tools` and (for confirmations)
 *   `userQuestions` / `approval`.
 * @param {any} service the shared Host service (`createToyService(...)`).
 */
export function registerLaunchTools(ctx, service) {
  const logger = ctx.logger ?? {}
  const tools = createToyToolHandlers({ service, logger })

  for (const definition of tools.definitions) {
    ctx.tools.register({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
      output: outputFor(definition.name),
      execute: async (args, exec = {}) => {
        const ownerId = String(exec?.agent?.id ?? 'unknown-agent')
        const confirm = async request => await askUser(ctx, exec, {
          toolName: request.toolName,
          header: request.header,
          question: request.question,
          ...(request.detail === undefined ? {} : { detail: request.detail }),
          options: [
            {
              label: request.confirmLabel,
              ...(request.confirmDescription === undefined ? {} : { description: request.confirmDescription }),
            },
            {
              label: request.cancelLabel,
              ...(request.cancelDescription === undefined ? {} : { description: request.cancelDescription }),
            },
          ],
        })
        return await tools.execute(definition.name, args ?? {}, {
          ownerId,
          ...(exec?.signal === undefined ? {} : { signal: exec.signal }),
          confirm,
        })
      },
    })
  }
}
