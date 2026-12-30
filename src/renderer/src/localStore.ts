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

export function writeLocal(key: string, value: unknown): boolean {
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

export function mergeLocal(key: string, patch: Record<string, unknown>): void {
  const current = readLocal<unknown>(key, null)
  const base = current && typeof current === 'object' && !Array.isArray(current) ? current : {}
  writeLocal(key, { ...base, ...patch })
}
