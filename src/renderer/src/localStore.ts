const PREFIX = 'collecthub:v1:'

export function readLocal<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(PREFIX + key)
    if (raw === null) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function writeLocal(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify(value))
  } catch {
    /* localStorage 不可用或空间不足时忽略 */
  }
}

export function mergeLocal(key: string, patch: Record<string, unknown>): void {
  const current = readLocal<unknown>(key, null)
  const base = current && typeof current === 'object' && !Array.isArray(current) ? current : {}
  writeLocal(key, { ...base, ...patch })
}
