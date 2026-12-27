import { AppError } from '../errors'

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const immediateCodes = new Set([
  'AUTH_REQUIRED',
  'VERIFICATION_REQUIRED',
  'IDENTITY_MISMATCH',
  'DUPLICATE_ACCOUNT',
  'CONTENT_UNAVAILABLE',
  'UPSTREAM_CHANGED',
  'CURSOR_STALLED',
  'INVALID_INPUT',
  'ACCOUNT_NOT_FOUND',
  'CANCELLED',
  'STORAGE_ERROR'
])

export async function withRetry<T>(
  action: () => Promise<T>,
  isActive: () => boolean,
  attempts = 3
): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (!isActive()) throw new AppError('CANCELLED', '任务已停止。')
    try {
      return await action()
    } catch (error) {
      lastError = error
      const code = error instanceof AppError ? error.code : ''
      if (immediateCodes.has(code)) throw error
      if (attempt + 1 >= attempts) throw error
      if (code === 'PAGE_CHANGED') {
        await sleep(1200)
      } else {
        await sleep(1500 * (attempt + 1) + Math.floor(Math.random() * 500))
      }
      if (!isActive()) throw new AppError('CANCELLED', '任务已停止。')
    }
  }
  throw lastError
}
