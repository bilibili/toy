/**
 * Native tool-card builders (`dsh-go/view` via `presentationMeta`) for the
 * model-facing `toy_*` tools.
 *
 * Strictly pure, v1-compatible JSON component trees (`stack`, `row`, `metric`,
 * `keyValue`, `callout`, `list`, `text`), capped at 8 KiB so conversation logs
 * stay light. Hosts that do not understand `presentationMeta` ignore it.
 *
 * @module dsh-toy/tool-cards
 */

const DEFAULT_MAX_BYTES = 8 * 1024
const MAX_LIST_ITEMS = 10
const MAX_STATS_DAYS = 7

/**
 * Wrap a view builder for DSH's `output.presentationMeta` contract.
 * Never throws, strips `undefined`/non-finite values via JSON round-trip,
 * returns `{}` on failed/null views or payloads exceeding `maxBytes`.
 *
 * @template T
 * @param {(args: any, value: T) => Record<string, unknown> | null | undefined} build
 * @param {number} [maxBytes]
 * @returns {(args: any, value: T) => Record<string, unknown>}
 */
export function toolCard(build, maxBytes = DEFAULT_MAX_BYTES) {
  return (args, value) => {
    try {
      if (value === null || value === undefined || typeof value !== 'object') return {}
      if ('ok' in value && value.ok !== true) return {}
      const view = build(args, value)
      if (view === null || view === undefined || typeof view !== 'object') return {}
      const text = JSON.stringify(view)
      if (text === undefined || Buffer.byteLength(text, 'utf8') > maxBytes) return {}
      return { 'dsh-go/view': JSON.parse(text) }
    } catch {
      return {}
    }
  }
}

/** @param {unknown} value @param {number} [maxLen] */
function shortText(value, maxLen = 120) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed.length <= maxLen) return trimmed
  return `${trimmed.slice(0, maxLen - 1)}…`
}

/** @param {unknown} value */
function formatInt(value) {
  return typeof value === 'number' && Number.isFinite(value) ? String(Math.trunc(value)) : '0'
}

/**
 * Build a `dsh-go/view` card for `toy_account`.
 * @param {any} args
 * @param {any} value
 */
export function accountCardView(args, value) {
  if (args?.action === 'logout' || value.loggedIn === false) {
    const children = [
      {
        type: 'callout',
        tone: 'warn',
        text: args?.action === 'logout' ? '已退出 Toy 登录' : '当前未登录 Toy 账号',
      },
    ]
    if (typeof value.hint === 'string' && value.hint !== '') {
      children.push({ type: 'text', text: shortText(value.hint, 200), tone: 'muted' })
    }
    return {
      type: 'stack',
      title: args?.action === 'logout' ? 'Toy 账号 · 已登出' : 'Toy 账号 · 未登录',
      children,
    }
  }

  const name = shortText(value.user?.name, 48)
  const uid = value.user?.uid
  const pairs = []
  if (name !== '') pairs.push(['用户名', name])
  if (typeof uid === 'number' && Number.isFinite(uid) && uid > 0) pairs.push(['UID', String(uid)])
  if (typeof value.version === 'string' && value.version !== '') pairs.push(['CLI 版本', value.version])

  return {
    type: 'stack',
    title: name !== '' ? `Toy 账号 · ${name}` : 'Toy 账号 · 已登录',
    children: [
      { type: 'callout', tone: 'good', text: 'Toy 登录态有效' },
      ...(pairs.length > 0 ? [{ type: 'keyValue', items: pairs }] : []),
    ],
  }
}

/**
 * Build a `dsh-go/view` card for `toy_list`.
 * @param {any} _args
 * @param {any} value
 */
export function listCardView(_args, value) {
  const total = typeof value.total === 'number' ? value.total : 0
  const page = typeof value.page === 'number' ? value.page : 1
  const pages = typeof value.pages === 'number' ? value.pages : 1
  const items = Array.isArray(value.items) ? value.items : []
  const shown = items.slice(0, MAX_LIST_ITEMS).map(item => {
    const title = shortText(item?.title, 60) || `Toy #${item?.id ?? '?'}`
    const subtitle = shortText(item?.slug || item?.url || `ID ${item?.id ?? '?'}`, 80)
    const trailing = shortText(item?.status || item?.visibility || '', 24)
    return {
      title,
      ...(subtitle !== '' ? { subtitle } : {}),
      ...(trailing !== '' ? { trailing } : {}),
    }
  })

  const children = []
  if (shown.length === 0) {
    children.push({ type: 'text', text: '当前账号下还没有 Toy 作品', tone: 'muted' })
  } else {
    children.push({ type: 'list', items: shown })
    if (items.length > shown.length || value.hasNext === true) {
      children.push({
        type: 'text',
        text: `已显示本页前 ${shown.length} 条，共 ${total} 个（第 ${page}/${pages} 页）`,
        tone: 'muted',
      })
    }
  }

  return {
    type: 'stack',
    title: `我的 Toy · 共 ${total} 个（第 ${page}/${pages} 页）`,
    children,
  }
}

/**
 * Build a `dsh-go/view` card for `toy_stats`.
 * @param {any} _args
 * @param {any} value
 */
export function statsCardView(_args, value) {
  const id = value.id ?? '?'
  const days = Array.isArray(value.data?.items) ? value.data.items : []
  let totalPv = 0
  let totalUv = 0
  for (const day of days) {
    if (typeof day?.pv === 'number' && Number.isFinite(day.pv)) totalPv += day.pv
    if (typeof day?.uv === 'number' && Number.isFinite(day.uv)) totalUv += day.uv
  }
  const latest = days.length > 0 ? days[days.length - 1] : null
  const metrics = [
    { type: 'metric', label: '窗口 PV', value: formatInt(totalPv) },
    { type: 'metric', label: '窗口 UV', value: formatInt(totalUv) },
    ...(latest !== null ? [{ type: 'metric', label: shortText(latest.date, 16) || '最新 PV', value: formatInt(latest.pv) }] : []),
  ]

  const children = [{ type: 'row', children: metrics }]
  const dyn = value.data?.dyn_stat
  if (dyn && typeof dyn === 'object') {
    const pairs = []
    if (typeof dyn.like === 'number') pairs.push(['点赞', formatInt(dyn.like)])
    if (typeof dyn.favorite === 'number') pairs.push(['收藏', formatInt(dyn.favorite)])
    if (typeof dyn.comment === 'number') pairs.push(['评论', formatInt(dyn.comment)])
    if (typeof dyn.share === 'number') pairs.push(['分享', formatInt(dyn.share)])
    if (pairs.length > 0) children.push({ type: 'keyValue', items: pairs })
  }

  if (days.length > 0) {
    const recent = days.slice(-MAX_STATS_DAYS).reverse().map(day => ({
      title: shortText(day?.date, 20) || '—',
      trailing: `${formatInt(day?.pv)} PV / ${formatInt(day?.uv)} UV`,
    }))
    children.push({ type: 'list', items: recent })
  } else {
    children.push({ type: 'text', text: '该时间窗口内暂无访问记录', tone: 'muted' })
  }

  return {
    type: 'stack',
    title: `Toy #${id} 统计 · ${formatInt(totalPv)} PV / ${formatInt(totalUv)} UV`,
    children,
  }
}

/**
 * Build a `dsh-go/view` card for `toy_precheck`.
 * @param {any} _args
 * @param {any} value
 */
export function precheckCardView(_args, value) {
  const errors = typeof value.errors === 'number' ? value.errors : 0
  const warnings = typeof value.warnings === 'number' ? value.warnings : 0
  const kind = shortText(value.kind, 16) || 'package'
  const findings = Array.isArray(value.findings) ? value.findings : []
  const tone = errors > 0 ? 'bad' : warnings > 0 ? 'warn' : 'good'
  const summary = errors > 0
    ? `预检发现 ${errors} 个阻断错误，需先修复再上传`
    : warnings > 0
      ? `预检通过（含 ${warnings} 条警告）`
      : '本地包预检通过，可继续生成预览'

  const children = [
    { type: 'callout', tone, text: summary },
    {
      type: 'row',
      children: [
        { type: 'metric', label: '错误', value: formatInt(errors), tone: errors > 0 ? 'bad' : 'good' },
        { type: 'metric', label: '警告', value: formatInt(warnings), tone: warnings > 0 ? 'warn' : 'info' },
        { type: 'metric', label: '包类型', value: kind },
      ],
    },
  ]

  if (findings.length > 0) {
    children.push({
      type: 'list',
      items: findings.slice(0, MAX_LIST_ITEMS).map(item => ({
        title: shortText(item?.message, 90) || '问题',
        ...(typeof item?.file === 'string' && item.file !== '' ? { subtitle: shortText(item.file, 60) } : {}),
        trailing: shortText(item?.severity, 12) || 'WARN',
        tone: item?.severity === 'ERROR' ? 'bad' : 'warn',
      })),
    })
  }

  return {
    type: 'stack',
    title: errors > 0 ? `包预检 · ${errors} 个错误` : warnings > 0 ? `包预检 · 通过（${warnings} 条警告）` : '包预检 · 通过',
    children,
  }
}

/**
 * Build a `dsh-go/view` card for `toy_publish` (preview / planned only).
 * @param {any} _args
 * @param {any} value
 */
export function publishCardView(_args, value) {
  const actionLabel = value.action === 'update' ? '更新' : '发布'
  const previewUrl = typeof value.preview_url === 'string' && value.preview_url !== '' ? value.preview_url : ''
  const targetTitle = shortText(value.target?.title || value.target?.slug || '', 60)
  const pairs = [['操作', actionLabel], ['阶段', previewUrl !== '' ? '已生成预览（未提交审核）' : '已规划变更（未提交）']]
  if (targetTitle !== '') pairs.push(['目标', targetTitle])
  if (typeof value.expires_at === 'string' && value.expires_at !== '') pairs.push(['预览有效期', shortText(value.expires_at, 32)])
  if (previewUrl !== '') pairs.push(['预览链接', shortText(previewUrl, 120)])

  const children = [
    {
      type: 'callout',
      tone: 'info',
      text: previewUrl !== '' ? '预览已就绪，请先打开试玩确认后再提交审核' : '元数据变更已规划，确认后可提交审核',
    },
    { type: 'keyValue', items: pairs },
  ]
  if (typeof value.summary === 'string' && value.summary !== '') {
    children.push({ type: 'text', text: shortText(value.summary, 180) })
  }
  if (previewUrl !== '') {
    children.push({ type: 'text', text: `预览地址：\`${previewUrl}\``, tone: 'muted' })
  }

  return {
    type: 'stack',
    title: targetTitle !== '' ? `预览准备 · ${targetTitle}` : `预览准备 · ${actionLabel}`,
    children,
  }
}

/**
 * Build a `dsh-go/view` card for `toy_submit`.
 * @param {any} _args
 * @param {any} value
 */
export function submitCardView(_args, value) {
  const actionLabel = value.action === 'update' ? '更新' : '发布'
  const pairs = [['操作', actionLabel]]
  if (value.id !== null && value.id !== undefined) pairs.push(['Toy ID', String(value.id)])
  if (typeof value.status === 'string' && value.status !== '') pairs.push(['审核状态', shortText(value.status, 32)])
  if (typeof value.preview_url === 'string' && value.preview_url !== '') pairs.push(['链接', shortText(value.preview_url, 120)])

  return {
    type: 'stack',
    title: value.id !== null && value.id !== undefined ? `已提交审核 · #${value.id}` : `已提交${actionLabel}审核`,
    children: [
      { type: 'callout', tone: 'good', text: '已提交平台审核，通过后将在 Toy 页面生效' },
      { type: 'keyValue', items: pairs },
    ],
  }
}
