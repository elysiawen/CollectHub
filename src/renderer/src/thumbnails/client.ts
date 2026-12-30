import ThumbnailWorker from './worker?sharedworker'
import { readLocalCoverConcurrency, subscribeLocalCoverConcurrency } from '../uiPrefs'

export type CoverSize = number | 'original'

export interface ThumbnailRequest {
  key: string
  requestId: number
  source: string
  width: CoverSize
  priority: 0 | 1
}

export type ThumbnailMessage = ThumbnailRequest | { concurrency: number } | {
  key: string
  requestId: number
  priority: 0 | 1 | null
}

type Listener = (image: Blob | null) => void
type Pending = { request: ThumbnailRequest; listeners: Map<Listener, boolean> }
const pending = new Map<string, Pending>()
let nextRequestId = 0
let worker: SharedWorker | undefined

function finish(key: string, image: Blob | null): void {
  const entry = pending.get(key)
  if (!entry) return
  pending.delete(key)
  for (const listener of entry.listeners.keys()) listener(image)
}

function connect(): MessagePort {
  if (!worker) {
    worker = new ThumbnailWorker()
    const { port } = worker
    port.onmessage = ({ data }) => {
      // A cancelled request may already have a response in transit.
      if (pending.get(data.key)?.request.requestId === data.requestId) finish(data.key, data.image)
    }
    let concurrency = readLocalCoverConcurrency()
    port.postMessage({ concurrency })
    const unsubscribe = subscribeLocalCoverConcurrency(() => {
      const next = readLocalCoverConcurrency()
      if (next === concurrency) return
      concurrency = next
      port.postMessage({ concurrency })
    })
    worker.onerror = () => {
      unsubscribe()
      port.close()
      worker = undefined
      for (const key of pending.keys()) finish(key, null)
    }
  }
  return worker.port
}

function updatePriority(entry: Pending): void {
  const { request, listeners } = entry
  const { key, requestId } = request
  if (pending.get(key) !== entry) return
  if (!listeners.size) {
    pending.delete(key)
    worker?.port.postMessage({ key, requestId, priority: null })
    return
  }
  const priority = Array.from(listeners.values()).includes(true) ? 0 : 1
  if (request.priority === priority) return
  request.priority = priority
  worker?.port.postMessage({ key, requestId, priority })
}

export function requestThumbnail(
  source: string,
  width: CoverSize,
  visible: boolean,
  listener: Listener
) {
  const key = source + '#' + width
  const existing = pending.get(key)
  const entry: Pending = existing ?? {
    request: { key, source, width, requestId: ++nextRequestId, priority: visible ? 0 : 1 },
    listeners: new Map()
  }
  entry.listeners.set(listener, visible)
  if (existing) {
    updatePriority(entry)
  } else {
    pending.set(key, entry)
    try {
      connect().postMessage(entry.request)
    } catch {
      finish(key, null)
    }
  }
  return {
    cancel() {
      entry.listeners.delete(listener)
      updatePriority(entry)
    },
    setVisible(next: boolean) {
      if (!entry.listeners.has(listener)) return
      entry.listeners.set(listener, next)
      updatePriority(entry)
    }
  }
}
