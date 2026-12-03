/**
 * The consumer-facing home for signed-out users and signed-in accounts without
 * published Toys. The weekly square issue and the official-account videos are
 * read from the public `toy plaza` commands on every load; only the account
 * entry point and permission copy are static.
 */

import { createElement as h } from 'react'
import type { ReactNode } from 'react'

import type { Failure } from './api.ts'
import type { Audience } from './audience.ts'
import type { Copy } from './i18n.ts'
import { TOY_LINKS } from './links.ts'
import type { PlazaCategory, PlazaOfficialVideos, PlazaWeekly } from '../shared/types.ts'
import { Button, Empty, ExternalLink, FailureBanner, Icon } from './ui.tsx'

function formatCount(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value < 0) return '—'
  if (value >= 10000) return `${(value / 10000).toFixed(1).replace(/\.0$/, '')}w`
  return String(value)
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.round(seconds)
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return `${minutes}:${String(rest).padStart(2, '0')}`
}

function formatPublished(unix: number): string {
  if (!Number.isFinite(unix) || unix <= 0) return '—'
  const date = new Date(unix * 1000)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${month}-${day}`
}

function weeklySkeleton(): ReactNode {
  return h(
    'div',
    { className: 'toy-weekly-scroller', 'aria-hidden': true },
    Array.from({ length: 5 }, (_unused, index) =>
      h(
        'div',
        { key: String(index), className: 'toy-square-card toy-square-card-skeleton' },
        h('span', { className: 'toy-skeleton toy-square-cover' }),
        h('span', { className: 'toy-square-info' },
          h('span', { className: 'toy-square-body' },
            h('span', { className: 'toy-skeleton toy-skeleton-line', style: { width: '82%' } }),
            h('span', { className: 'toy-skeleton toy-skeleton-line', style: { width: '56%' } }),
          ),
        ),
      ),
    ),
  )
}

function videoSkeleton(): ReactNode {
  return h(
    'div',
    { className: 'toy-video-grid', 'aria-hidden': true },
    Array.from({ length: 5 }, (_unused, index) =>
      h(
        'div',
        { key: String(index), className: 'toy-video-card toy-video-card-skeleton' },
        h('span', { className: 'toy-skeleton toy-video-cover' }),
        h('span', { className: 'toy-skeleton toy-skeleton-line', style: { width: '88%' } }),
        h('span', { className: 'toy-skeleton toy-skeleton-line', style: { width: '60%' } }),
      ),
    ),
  )
}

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
  const hasData = weekly !== undefined || videos !== undefined
  const categoryLabel = (code: string | undefined): string => {
    if (code === undefined || code === '') return ''
    return categories?.find((item) => item.code === code)?.label ?? code
  }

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
    error !== undefined && hasData
      ? h(
          'div',
          { className: 'toy-consumer-warning' },
          h(Icon, { name: 'info', size: 14 }),
          h('span', { className: 'toy-caption' }, copy.consumerPartialError),
        )
      : null,
    error !== undefined && !hasData
      ? h(
          'section',
          { className: 'toy-consumer-section' },
          h(FailureBanner, { failure: error, copy }),
          h(Button, { onClick: onRefresh, disabled: busy }, h(Icon, { name: 'refresh' }), copy.refresh),
        )
      : null,
    h(
      'section',
      { className: 'toy-consumer-section' },
      h(
        'div',
        { className: 'toy-consumer-head' },
        h('div', {},
          h('div', { className: 'toy-section-title' }, weekly !== undefined && weekly.editionNo > 0 ? copy.consumerWeeklyNo(weekly.editionNo) : copy.consumerWeekly),
          h('div', { className: 'toy-caption' }, copy.consumerWeeklyHint),
        ),
        h(
          'div',
          { className: 'toy-consumer-actions' },
          h(Button, { size: 'sm', onClick: onRefresh, disabled: busy, title: copy.refresh }, h(Icon, { name: 'refresh' }), busy ? copy.loading : copy.refresh),
          h(ExternalLink, { className: 'toy-btn', href: TOY_LINKS.square, label: copy.consumerViewAll }),
        ),
      ),
      busy && weekly === undefined
        ? weeklySkeleton()
        : weekly !== undefined && weekly.items.length > 0
          ? h(
              'div',
              { className: 'toy-weekly-scroller' },
              weekly.items.map((toy) =>
                h(
                  'a',
                  { key: `${toy.id}:${toy.url}`, className: 'toy-square-card', href: toy.url, target: '_blank', rel: 'noreferrer' },
                  h('span', { className: 'toy-square-cover' },
                    toy.posterUrl === undefined ? null : h('img', { src: toy.posterUrl, alt: toy.title, loading: 'lazy', referrerPolicy: 'no-referrer' }),
                  ),
                  h('span', { className: 'toy-square-info' },
                    toy.posterUrl === undefined ? null : h('img', { className: 'toy-square-bg', src: toy.posterUrl, alt: '', 'aria-hidden': true, loading: 'lazy', referrerPolicy: 'no-referrer' }),
                    h('span', { className: 'toy-square-tint', 'aria-hidden': true }),
                    h('span', { className: 'toy-square-body' },
                      h('span', { className: 'toy-square-title', title: toy.title }, toy.title),
                      h('span', { className: 'toy-square-meta' },
                        [categoryLabel(toy.category), toy.authorName ?? '', copy.consumerPlays(formatCount(toy.playCount))].filter((part) => part !== '').join(' · '),
                      ),
                    ),
                  ),
                ),
              ),
            )
          : h(Empty, {}, copy.consumerWeeklyEmpty),
    ),
    h(
      'section',
      { className: 'toy-consumer-section' },
      h(
        'div',
        { className: 'toy-consumer-head' },
        h('div', {},
          h('div', { className: 'toy-section-title' }, copy.consumerVideos),
          h('div', { className: 'toy-caption' }, copy.consumerVideosHint),
        ),
        h(ExternalLink, { className: 'toy-btn', href: followSpace, label: copy.consumerFollow }),
      ),
      busy && videos === undefined
        ? videoSkeleton()
        : videos !== undefined && videos.items.length > 0
          ? h(
              'div',
              { className: 'toy-video-grid' },
              videos.items.map((video) =>
                h(
                  'a',
                  { key: video.bvid !== '' ? video.bvid : `${video.aid}:${video.url}`, className: 'toy-video-card', href: video.url, target: '_blank', rel: 'noreferrer' },
                  h('span', { className: 'toy-video-cover' },
                    video.cover === undefined ? null : h('img', { src: video.cover, alt: video.title, loading: 'lazy', referrerPolicy: 'no-referrer' }),
                    formatDuration(video.duration) === '' ? null : h('span', { className: 'toy-video-duration' }, formatDuration(video.duration)),
                  ),
                  h('span', { className: 'toy-video-title', title: video.title }, video.title),
                  h('span', { className: 'toy-video-meta' }, copy.consumerViews(formatCount(video.viewCount)), h('span', {}, ' · '), formatPublished(video.publishedAt)),
                ),
              ),
            )
          : h(Empty, {}, copy.consumerVideosEmpty),
    ),
  )
}
