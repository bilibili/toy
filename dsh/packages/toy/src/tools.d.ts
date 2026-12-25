/**
 * Type face for `src/tools.js`: the model-facing tool registration, kept in
 * plain ESM so its existing tests keep exercising the JavaScript directly.
 */

import type { ToyService } from './host/service-api.ts'

/** Register the model-facing `toy_*` tools against the shared service. */
export function registerLaunchTools(ctx: unknown, service: ToyService): void


/** One likely Toy package found in a workspace. */
export interface WorkspacePackageCandidate {
  readonly path: string
  readonly kind: 'directory' | 'zip'
  readonly title: string
}

/** Bounded read-only discovery of likely Toy packages in a workspace. */
export function discoverWorkspacePackages(root: string): Promise<{
  cwd: string
  candidates: WorkspacePackageCandidate[]
  truncated: boolean
}>
