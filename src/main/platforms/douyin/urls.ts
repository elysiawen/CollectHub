const hosts = [
  'douyin.com',
  'douyinpic.com',
  'douyincdn.com',
  'douyinstatic.com',
  'douyinvod.com',
  'byteimg.com',
  'ibytedtos.com',
  'bytecdn.cn',
  'bytedance.com',
  'bytedance.net',
  'pstatp.com',
  'snssdk.com',
  'bytegoofy.com'
]

export function safeMediaUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 16_384) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
    return hosts.some((host) => url.hostname === host || url.hostname.endsWith('.' + host)) ? url.href : null
  } catch {
    return null
  }
}

export function urls(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map(safeMediaUrl).filter((url): url is string => !!url))]
}

export function first(value: unknown): string | null {
  return urls(value)[0] ?? null
}

export function last(value: unknown): string | null {
  const list = urls(value)
  return list.length ? list[list.length - 1]! : null
}
