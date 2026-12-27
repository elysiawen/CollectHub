export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly detail?: string,
    public readonly retryAt?: number
  ) {
    super(message)
  }
}

export function publicError(error: unknown): { code: string; message: string; retryAt?: number } {
  if (error instanceof AppError)
    return {
      code: error.code,
      message: error.message,
      ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt })
    }
  console.error('[CollectHub] Unexpected operation failure', error instanceof Error ? error.name : 'unknown')
  return { code: 'INTERNAL_ERROR', message: '操作未完成，请重试；本地数据不会因此重置。' }
}
