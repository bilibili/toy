// @ts-nocheck
/**
 * Conversation-level confirmation card for a prepared Toy publish.
 *
 * The card is admitted from a model-authored `action-card` block (see
 * skills/toy/SKILL.md); it is not a replacement for `toy_submit`. Clicking
 * "submit review" is the explicit user confirmation, so the host handler runs
 * the same pending-intent submit path and records the outcome.
 *
 * The action-cards service is optional: older DSH hosts still get the normal
 * tool + workbench flow.
 */

export const TOY_PUBLISH_CARD = 'bilibili_toy_submit'

/** Small local validator; avoids adding a runtime zod dependency to the bundle. */
const detailsSchema = {
  safeParse(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { success: false, error: 'details must be an object' }
    }
    const pendingId = value.pendingId
    const title = value.title
    const summary = value.summary
    const previewUrl = value.previewUrl
    const action = value.action
    if (typeof pendingId !== 'string' || pendingId === '') {
      return { success: false, error: 'pendingId is required' }
    }
    if (typeof title !== 'string' || title.trim() === '') {
      return { success: false, error: 'title is required' }
    }
    if (typeof summary !== 'string') return { success: false, error: 'summary must be a string' }
    if (previewUrl !== undefined && typeof previewUrl !== 'string') {
      return { success: false, error: 'previewUrl must be a string' }
    }
    if (action !== undefined && action !== 'create' && action !== 'update') {
      return { success: false, error: 'action must be create or update' }
    }
    return {
      success: true,
      data: {
        pendingId,
        title: title.trim(),
        summary,
        ...(previewUrl === undefined || previewUrl === '' ? {} : { previewUrl }),
        ...(action === undefined ? {} : { action }),
      },
    }
  },
}

/**
 * Register the Toy confirmation card when the host provides action cards.
 * @param ctx Host context.
 * @param service Toy host service.
 * @returns the registration disposer, or undefined when action cards are unavailable.
 */
export function registerToyPublishCard(ctx, service) {
  const actionCards = typeof ctx.get === 'function' ? ctx.get('actionCards') : undefined
  if (actionCards === undefined || typeof actionCards.register !== 'function') return undefined
  return actionCards.register({
    action: TOY_PUBLISH_CARD,
    details: detailsSchema,
    // Submitting is a write and must be refused in a read-only session.
    verbs: { submit: { writes: true } },
    openPhases: ['failed', 'unconfirmed'],
    statusGuidance: 'Clicking Submit Toy in the card starts the prepared review submission; a failed card keeps the pending preview when the platform still allows retry.',
    statusFields: ['title', 'previewUrl', 'action', 'message'],
    dismissal: (proposal) => ({
      title: proposal.details.title,
      ...(proposal.details.previewUrl === undefined ? {} : { previewUrl: proposal.details.previewUrl }),
      ...(proposal.details.action === undefined ? {} : { action: proposal.details.action }),
    }),
    act: async (agent, proposal, verb) => {
      if (verb !== 'submit') return { status: 'refused', reason: 'unavailable' }
      const details = proposal.details
      let result
      try {
        result = await service.submitPublish(details.pendingId, String(agent.id))
      } catch (error) {
        return { status: 'refused', reason: error instanceof Error ? error.message : 'submit-failed' }
      }
      const phase = result.ok ? 'submitted' : 'failed'
      const data = {
        title: details.title,
        ...(details.previewUrl === undefined ? {} : { previewUrl: details.previewUrl }),
        ...(details.action === undefined ? {} : { action: details.action }),
        ...(result.status === undefined ? {} : { status: result.status }),
        ...(result.id === undefined ? {} : { id: result.id }),
        message: result.ok ? 'Submitted for review' : result.error?.message ?? 'Submission failed',
      }
      const decision = { cardId: proposal.cardId, action: proposal.action, phase, data }
      actionCards.record(agent, decision)
      return { status: 'settled', decision }
    },
  })
}
