/**
 * The consumer-facing home for signed-out users and signed-in accounts without
 * published Toys. Hero and permission actions live here; the public Toy-square
 * modules are shared with the creator home through `PlazaSections`.
 */

import { createElement as h } from 'react'
import type { ReactNode } from 'react'

import type { Failure } from './api.ts'
import type { Audience } from './audience.ts'
import type { Copy } from './i18n.ts'
import { TOY_LINKS } from './links.ts'
import { PlazaSections } from './PlazaSections.tsx'
import type { PlazaCategory, PlazaOfficialVideos, PlazaWeekly } from '../shared/types.ts'
import { Button, ExternalLink, Icon } from './ui.tsx'

export function ConsumerHome({
  copy,
  audience,
  onLogin,
  onStartAgent,
  weekly,
  videos,
  categories,
  busy,
  error,
  onRefresh,
  followSpace,
}: {
  readonly copy: Copy
  readonly audience: 'anonymous' | 'visitor'
  readonly onLogin: () => void
  readonly onStartAgent: (prompt: string) => void
  readonly weekly?: PlazaWeekly
  readonly videos?: PlazaOfficialVideos
  readonly categories?: readonly PlazaCategory[]
  readonly busy: boolean
  readonly error?: Failure
  readonly onRefresh: () => void
  readonly followSpace: string
}): ReactNode {
  const anonymous = audience === 'anonymous'
  return h(
    'div',
    { className: 'toy-home toy-consumer' },
    h(
      'section',
      { className: 'toy-consumer-hero' },
      h('div', { className: 'toy-hero-kicker' }, copy.homeKicker),
      h('h2', { className: 'toy-hero-title' }, copy.consumerTitle),
      h('p', { className: 'toy-hero-sub' }, anonymous ? copy.consumerSubAnonymous : copy.consumerSubVisitor),
      h(
        'div',
        { className: 'toy-hero-actions' },
        anonymous
          ? h(Button, { variant: 'primary', onClick: onLogin }, h(Icon, { name: 'login', size: 18 }), copy.login)
          : null,
        h(ExternalLink, { className: 'toy-btn', href: TOY_LINKS.square, label: copy.consumerSquareCta }),
        anonymous
          ? h(ExternalLink, { className: 'toy-btn', href: TOY_LINKS.apply, label: copy.consumerApplyCta })
          : h(ExternalLink, { className: 'toy-btn', href: TOY_LINKS.publish, label: copy.consumerCreateCta }),
      ),
    ),
    anonymous
      ? null
      : h(
          'section',
          { className: 'toy-consumer-permission' },
          h('div', { className: 'toy-consumer-permission-copy' },
            h('div', { className: 'toy-section-title' }, copy.consumerPermissionTitle),
            h('p', { className: 'toy-caption' }, copy.consumerPermissionBody),
          ),
          h(
            'div',
            { className: 'toy-consumer-permission-actions' },
            h(Button, { variant: 'primary', onClick: () => onStartAgent(copy.agentCreatePrompt) }, h(Icon, { name: 'chat' }), copy.homeAgentCreate),
            h(ExternalLink, { className: 'toy-btn', href: TOY_LINKS.publish, label: copy.consumerCreateCta }),
            h(ExternalLink, { className: 'toy-btn', href: TOY_LINKS.apply, label: copy.consumerApplyCta }),
          ),
        ),
    h(PlazaSections, {
      copy,
      ...(weekly === undefined ? {} : { weekly }),
      ...(videos === undefined ? {} : { videos }),
      ...(categories === undefined ? {} : { categories }),
      busy,
      ...(error === undefined ? {} : { error }),
      onRefresh,
      followSpace,
    }),
  )
}
