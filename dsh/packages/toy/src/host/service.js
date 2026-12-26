/**
 * DSH adapter for the harness-neutral Toy service: adds the DSH skill manager
 * on top of `@bilibili/toy-core` and keeps DSH's env scrub policy.
 */

import { createToyService as createCoreToyService, MAX_PAGE_SIZE } from '@bilibili/toy-core'
import { createSkillManager } from './skills.js'

export { MAX_PAGE_SIZE }

/**
 * Create the DSH Host operations for one plugin instance.
 * @param {any} config resolved DSH configuration
 * @param {any} [logger]
 */
export function createToyService(config, logger = {}) {
  const core = createCoreToyService({
    ...config,
    envScrubPrefixes: ['DSH_'],
  }, logger)
  const skill = createSkillManager({
    ...(config.agentsHome === undefined || config.agentsHome === '' ? {} : { agentsHome: config.agentsHome }),
    ...(config.skillAgent === undefined || config.skillAgent === '' ? {} : { agent: config.skillAgent }),
    ...(config.skillTimeoutMs === undefined ? {} : { timeoutMs: config.skillTimeoutMs }),
  })
  return {
    ...core,
    async skillStatus() {
      return await skill.status()
    },
    async installSkill() {
      return await skill.install()
    },
  }
}
