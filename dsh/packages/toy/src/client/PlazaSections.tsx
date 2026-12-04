/**
 * The public Toy-square modules (weekly picks + official-account videos).
 *
 * Shared by the consumer home and the creator home so both audiences see the
 * same live `toy plaza` data. The modules own their loading, empty and partial
 * failure states; the surrounding page owns the hero and account actions.
 */

import { createElement as h } from 'react'
import type { ReactNode } from 'react'

import { formatCount } from './api.ts'
import type { Failure } from './api.ts'
import type { Copy } from './i18n.ts'
import { TOY_LINKS } from './links.ts'
import type { PlazaCategory, PlazaOfficialVideos, PlazaWeekly } from '../shared/types.ts'
import { Button, Empty, ExternalLink, FailureBanner, Icon } from './ui.tsx'

/** Only http(s) links are clickable; the plaza payload comes from the server. */
function safeLink(value: string): string | undefined {
  if (value === '') return undefined
  try {
    const url = new URL(value, 'https://www.bilibili.com')
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.round(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function formatPublished(unix: number): string {
  if (!Number.isFinite(unix) || unix <= 0) return '—'
  const date = new Date(unix * 1000)
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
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

export function PlazaSections({
  copy,
  weekly,
  videos,
  categories,
  busy,
  error,
  onRefresh,
  followSpace,
}: {
  readonly copy: Copy
  readonly weekly?: PlazaWeekly
  readonly videos?: PlazaOfficialVideos
  readonly categories?: readonly PlazaCategory[]
  readonly busy: boolean
  readonly error?: Failure
  readonly onRefresh: () => void
  readonly followSpace: string
}): ReactNode {
  const hasData = weekly !== undefined || videos !== undefined
  const categoryLabel = (code: string | undefined): string => {
    if (code === undefined || code === '') return ''
    return categories?.find((item) => item.code === code)?.label ?? code
  }

  return h(
    'div',
    { className: 'toy-plaza-sections' },
    error !== undefined && !hasData
      ? h(
          'section',
          { className: 'toy-consumer-section' },
          h(FailureBanner, { failure: error, copy }),
          h(Button, { onClick: onRefresh, disabled: busy }, h(Icon, { name: 'refresh' }), copy.refresh),
        )
      : null,
    error !== undefined && hasData
      ? h(
          'div',
          { className: 'toy-consumer-warning' },
          h(Icon, { name: 'info', size: 14 }),
          h('span', { className: 'toy-caption' }, copy.consumerPartialError),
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
                  { key: `${toy.id}:${toy.url}`, className: 'toy-square-card', href: safeLink(toy.url), target: '_blank', rel: 'noreferrer' },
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
                  { key: video.bvid !== '' ? video.bvid : `${video.aid}:${video.url}`, className: 'toy-video-card', href: safeLink(video.url), target: '_blank', rel: 'noreferrer' },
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
