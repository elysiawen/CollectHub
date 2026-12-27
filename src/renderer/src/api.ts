import type { Command, Outputs } from '../../shared/contracts'

export class InvokeError extends Error {
  code: string
  retryAt?: number
  constructor(code: string, message: string, retryAt?: number) {
    super(message)
    this.code = code
    this.retryAt = retryAt
  }
}

export async function call<K extends Command>(
  command: K,
  input: Record<string, unknown> = {}
): Promise<Outputs[K]> {
  const result = await window.collecthub.invoke(command, input as never)
  if (!result.ok) throw new InvokeError(result.error.code, result.error.message, result.error.retryAt)
  return result.data
}

export function errorMessage(error: unknown, fallback = '操作未完成，请重试。'): string {
  if (error instanceof Error && error.message) return error.message
  return fallback
}

export function errorCode(error: unknown): string {
  return error instanceof InvokeError ? error.code : ''
}
