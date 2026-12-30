export const DEFAULT_COVER_CONCURRENCY = 5
export const coverConcurrencyOptions = Array.from({ length: 10 }, (_, index) => index + 1)

export function isCoverConcurrency(value: unknown): value is number {
  return typeof value === 'number' && coverConcurrencyOptions.includes(value)
}
