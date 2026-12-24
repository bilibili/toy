/**
 * @bilibili/dsh-toy — browser half.
 *
 * Mounts the generated Remote contribution and contributes:
 * - a sidebar icon (`sidebar.panellist`, id `toy-publisher`);
 * - the matching full page in the main column (`main`, key `toy-publisher`);
 * - a compact account summary on the bundle's own Plugins page
 *   (`plugins.bundle.config`, keyed by the bundle package name).
 *
 * The full page lives in `./ToyPanel.tsx`, the summary in `./BundleSummary.tsx`.
 */

import { createElement as h } from 'react'
import type { ReactNode } from 'react'

import remote from '@bilibili/dsh-toy/remote'

import type { ToyNamespace } from './api.ts'
import { bindLocale } from './i18n.ts'
import { ToyBundleSummary } from './BundleSummary.tsx'
import { ToyMark } from './ToyMark.tsx'
import { ToyPanel } from './ToyPanel.tsx'
import { ToyActionCard } from './ToyActionCard.tsx'

/** Plugin name, matching the host half and the bundle row. */
export const name = 'toy-client'

/** `remote` and `slots` must exist before apply runs. */
export const inject = ['remote', 'slots']

/** Bundle package name: the key of `plugins.bundle.config`. */
const PACKAGE_NAME = '@bilibili/dsh-toy'
/** Panel id shared by the sidebar entry and the main panel. */
const PANEL_ID = 'toy-publisher'

interface SlotRegistration {
  readonly name: string
  readonly key?: string
  readonly id?: string
  readonly order?: number
  readonly label?: string | (() => string)
}

interface SlotsService {
  inject(slot: string, contribute: () => unknown): void
  register(registration: SlotRegistration, component: (props: any) => ReactNode): () => void
}

interface LayoutService {
  selectPanel(panelId: string): void
}

/** The shell's new-session entry point; it can prefill the composer. */
interface UiWorkspaceService {
  startSession(workspaceId?: string, options?: { readonly prompt?: string }): void
}

interface ActionCardsService {
  register(descriptor: { readonly action: string; readonly locale: string; readonly Body: (props: any) => ReactNode }): () => void
}

interface ClientContext {
  readonly remote: { $mount(info: unknown): Promise<() => void> }
  readonly slots: SlotsService
  get(serviceKey: string): unknown
  effect(dispose: () => void | (() => void), label?: string): void
}

/**
 * A shortcut from the bundle's Plugins page to the full panel.
 *
 * The layout service is resolved lazily at click time: `apply` may run before
 * the shell provides `layout`, but by the time a user clicks the button it is
 * always there. Without it the shortcut is a harmless no-op.
 */
/** Open a new chat with the Toy skill prompt already in the composer. */
export function resolveStartAgent(ctx: ClientContext): (prompt: string) => boolean {
  return (prompt: string): boolean => {
    try {
      const workspace = ctx.get('uiWorkspace') as Partial<UiWorkspaceService> | undefined
      if (workspace?.startSession === undefined) {
        void navigator.clipboard?.writeText(prompt)
        return false
      }
      // DSH applies `prompt` to the new or reused blank Session. When that
      // Session already holds a draft the shell preserves it and skips the
      // prompt; the plugin never clears a user's draft.
      workspace.startSession(undefined, { prompt })
      return true
    } catch {
      void navigator.clipboard?.writeText(prompt)
      return false
    }
  }
}

function resolveOpenPanel(ctx: ClientContext): () => void {
  return () => {
    try {
      const layout = ctx.get('layout') as Partial<LayoutService> | undefined
      layout?.selectPanel?.(PANEL_ID)
    } catch {
      // The main key is not mounted (e.g. the panel was disabled): ignore.
    }
  }
}

/** Mount the Remote contribution and register the panel + bundle page. */
export async function apply(ctx: ClientContext): Promise<void> {
  const disposeMount = await ctx.remote.$mount(remote as unknown)
  ctx.effect(() => disposeMount, 'toy: remote mount')

  // The locale service is optional: without it the copy falls back to the
  // browser language. The context is kept so a service registered after this
  // plugin is still sampled; the copy hooks re-render on a language switch.
  ctx.effect(() => bindLocale(ctx), 'toy: locale binding')

  // Optional DSH action-card body; older hosts without actionCards skip it.
  const registerCardBody = (scope: typeof ctx): void => {
    try {
      const cards = scope.get('actionCards') as Partial<ActionCardsService> | undefined
      if (cards?.register !== undefined) {
        scope.effect(() => cards.register!({ action: 'bilibili_toy_submit', locale: 'actionCards', Body: ToyActionCard }), 'toy: publish action card body')
      }
    } catch {
      // Action cards are an enhancement; the normal workbench/tool flow remains.
    }
  }
  const injectActionCards = (ctx as { inject?: (deps: string[], callback: (scope: typeof ctx) => void) => void }).inject
  if (typeof injectActionCards === 'function') injectActionCards.call(ctx, ['actionCards'], registerCardBody)
  else registerCardBody(ctx)

  const namespace = ctx.get('remote.toyPublisher')
  if (namespace === undefined) {
    throw new Error('toy: the Remote namespace did not register after $mount')
  }
  const ns = namespace as ToyNamespace
  const onOpenPanel = resolveOpenPanel(ctx)
  const startAgent = resolveStartAgent(ctx)

  ctx.slots.inject('main', () =>
    ctx.slots.register({ name: 'main', key: PANEL_ID }, () => h(ToyPanel, { ns, startAgent })),
  )
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 0, label: () => 'bilibili Toy' }, ToyMark),
  )
  ctx.slots.inject('plugins.bundle.config', () =>
    ctx.slots.register(
      { name: 'plugins.bundle.config', key: PACKAGE_NAME },
      (props) => {
        const view = (props as { readonly view?: 'summary' | 'page' }).view ?? 'page'
        return h(ToyBundleSummary, { ns, view, onOpenPanel })
      },
    ),
  )
}
