import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

interface Pending {
  resolve: (data: Buffer) => void
  reject: (error: Error) => void
}

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, Pending>()

function failAll(error: Error): void {
  for (const entry of pending.values()) entry.reject(error)
  pending.clear()
  worker = null
}

function ensureWorker(): Worker {
  if (worker) return worker
  const created = new Worker(join(__dirname, 'heic-worker.cjs'))
  created.unref()
  created.on('message', (message: { id: number; ok: boolean; data?: Buffer; error?: string }) => {
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    if (message.ok && message.data) entry.resolve(Buffer.from(message.data))
    else entry.reject(new Error(message.error ?? 'HEIC decode failed'))
  })
  created.on('error', (error) => {
    if (worker === created) failAll(error instanceof Error ? error : new Error(String(error)))
  })
  created.on('exit', (code) => {
    if (worker === created)
      failAll(new Error(`HEIC decoder exited unexpectedly (code ${code})`))
  })
  worker = created
  return created
}

/** Decodes a HEIC buffer to JPEG off the main thread. */
export function decodeHeicInWorker(buffer: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    try {
      ensureWorker().postMessage({ id, buffer })
    } catch (error) {
      pending.delete(id)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}
