export function sanitizePathSegment(value: string, fallback = 'unknown'): string {
  const clean = value
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64)
  if (!clean) return fallback
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean)) return `_${clean}`
  return clean
}

export function workRelativeDir(
  platform: string,
  authorId: string | null | undefined,
  workId: string
): string {
  return `${platform}/${sanitizePathSegment(authorId ?? '', 'unknown')}/${workId}`
}
