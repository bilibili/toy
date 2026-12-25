/**
 * Body for the optional Toy publish confirmation card.
 *
 * The card is created from an `action-card` block written by the model after
 * `toy_publish` returns a pending id. Its frame supplies title/brief/summary;
 * this body renders the preview link and the explicit "submit review" action.
 */
import { createElement as h, useState } from 'react'
import type { ReactNode } from 'react'

interface CardProps {
  readonly proposal: { readonly details?: Record<string, unknown> }
  readonly decision?: { readonly phase?: string; readonly data?: Record<string, unknown> }
  readonly summary?: ReactNode
  readonly fallback?: ReactNode
  readonly act: (verb: string, payload?: Record<string, unknown>) => Promise<{ readonly status: string } | undefined>
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function ToyActionCard(props: CardProps): ReactNode {
  const details = props.proposal?.details
  const pendingId = text(details?.pendingId)
  if (pendingId === '') return props.fallback ?? null
  const previewUrl = text(details?.previewUrl)
  const title = text(details?.title)
  const summary = text(details?.summary)
  const zh = typeof navigator !== 'undefined' && String(navigator.language).toLowerCase().startsWith('zh')
  const phase = props.decision?.phase
  const data = props.decision?.data ?? {}
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const run = async (verb: string): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await props.act(verb)
      if (result === undefined) setError(zh ? '操作结果未知，请刷新会话后重试。' : 'The result is unknown. Refresh the session and try again.')
      else if (result.status === 'refused') setError(zh ? '操作被拒绝，请重新准备预览。' : 'The operation was refused. Prepare a fresh preview.')
      else if (result.status === 'unconfirmed') setError(zh ? '结果未确认，请检查提交状态后再试。' : 'The outcome is unconfirmed. Check the submit status before retrying.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const submitted = phase === 'submitted'
  const failed = phase === 'failed' || phase === 'unconfirmed'
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
    props.summary,
    title === '' ? null : h('div', { style: { fontSize: 12, fontWeight: 600 } }, title),
    summary === '' ? null : h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #666)', lineHeight: 1.55 } }, summary),
    previewUrl === ''
      ? null
      : h(
          'a',
          { href: previewUrl, target: '_blank', rel: 'noreferrer', style: { fontSize: 12, color: 'var(--dsw-alias-brand-primary, #111)' } },
          zh ? '打开预览 ↗' : 'Open preview ↗',
        ),
    submitted
      ? h('div', { role: 'status', style: { fontSize: 12 } }, zh ? '已提交审核' : 'Submitted for review')
      : failed
        ? h('div', { role: 'status', style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary, #c00)' } }, text(data.message) || (zh ? '提交失败，可重试' : 'Submission failed; retry is available'))
        : null,
    error === '' ? null : h('div', { role: 'alert', style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary, #c00)' } }, error),
    submitted
      ? null
      : h(
          'div',
          { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
          h(
            'button',
            {
              type: 'button',
              disabled: busy,
              onClick: () => void run('submit'),
              style: { border: 0, borderRadius: 8, padding: '6px 12px', background: 'var(--dsw-alias-button-primary-fill, #111)', color: 'var(--dsw-alias-label-primary-foreground, #fff)', fontSize: 12, fontWeight: 600, cursor: busy ? 'default' : 'pointer', opacity: busy ? .55 : 1 },
            },
            busy ? (zh ? '提交中…' : 'Submitting…') : failed ? (zh ? '重试提交审核' : 'Retry submit') : (zh ? '提交审核' : 'Submit review'),
          ),
          h(
            'button',
            {
              type: 'button',
              disabled: busy,
              onClick: () => void run('dismiss'),
              style: { border: '1px solid var(--dsw-alias-border-l2, #ddd)', borderRadius: 8, padding: '6px 12px', background: 'transparent', color: 'inherit', fontSize: 12, cursor: busy ? 'default' : 'pointer', opacity: busy ? .55 : 1 },
            },
            zh ? '暂不提交' : 'Not now',
          ),
        ),
  )
}
