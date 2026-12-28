export function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatDate(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return '时间未知'
  const date = new Date(seconds * 1000)
  if (Number.isNaN(date.getTime())) return '时间未知'
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

export function formatDateTime(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return '时间未知'
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return '时间未知'
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

export function formatRelativeTime(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return ''
  const now = Date.now() / 1000
  const diff = now - seconds
  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} 天前`
  return formatDate(seconds)
}

export function formatBytes(bytes: number | null | undefined): string {
  const value = Number(bytes ?? 0)
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function formatClock(seconds: number | null | undefined): string {
  const value = Math.max(0, Math.floor(Number(seconds ?? 0)))
  const h = Math.floor(value / 3600)
  const m = Math.floor((value % 3600) / 60)
  const s = value % 60
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`
}

export function formatDuration(ms: number | null | undefined): string {
  const value = Number(ms ?? 0)
  if (!Number.isFinite(value) || value <= 0) return ''
  const total = Math.round(value / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${pad2(s)}`
}

export function formatNumber(value: number | null | undefined): string {
  const number = Number(value ?? 0)
  if (!Number.isFinite(number) || number <= 0) return '0'
  if (number >= 100_000_000) return `${(number / 100_000_000).toFixed(1)} 亿`
  if (number >= 10_000) return `${(number / 10_000).toFixed(1)} 万`
  return String(Math.round(number))
}

export function workTypeLabel(mediaType: string, isLive: boolean): string {
  if (mediaType === 'gallery') return isLive ? '实况图集' : '图集'
  return '视频'
}

export function sourceLabel(source: string | null | undefined): string {
  if (!source) return '手动'
  if (source === 'likes') return '喜欢列表'
  if (source === 'favorites') return '收藏列表'
  if (source.startsWith('folder:')) return `收藏夹：${source.slice(7)}`
  return source
}

export function downloadStatusLabel(status: string): string {
  const map: Record<string, string> = {
    waiting: '排队中',
    running: '下载中',
    paused: '已暂停',
    stopped: '已停止',
    completed: '已完成',
    partial: '部分完成',
    failed: '失败',
    queued: '排队中',
    downloading: '下载中',
    pending: '等待中',
    inflight: '下载中',
    skipped: '已跳过',
    stopped_item: '已停止'
  }
  return map[status] ?? status
}

export function interactionStatusLabel(status: string): string {
  const map: Record<string, string> = {
    waiting: '排队中',
    running: '处理中',
    paused: '已暂停',
    stopped: '已停止',
    completed: '已完成',
    partial: '部分完成',
    failed: '失败'
  }
  return map[status] ?? status
}

export function interactionItemStatusLabel(status: string): string {
  const map: Record<string, string> = {
    pending: '等待中',
    inflight: '处理中',
    completed: '已完成',
    skipped: '已跳过',
    failed: '失败',
    stopped: '已停止'
  }
  return map[status] ?? status
}

export function itemStatusLabel(status: string): string {
  const map: Record<string, string> = {
    queued: '排队中',
    downloading: '下载中',
    completed: '已完成',
    partial: '部分完成',
    failed: '失败',
    stopped: '已停止',
    pending: '等待中',
    inflight: '下载中',
    skipped: '已跳过'
  }
  return map[status] ?? status
}

export function fileKindLabel(kind: string, indexNo: number): string {
  switch (kind) {
    case 'video':
      return '视频'
    case 'image':
      return `图片 ${pad2(indexNo)}`
    case 'live':
      return `实况 ${pad2(indexNo)}`
    case 'music':
      return '背景音乐'
    case 'cover':
      return '封面'
    case 'archive':
      return '动图压缩包'
    default:
      return kind
  }
}
