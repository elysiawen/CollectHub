import ThumbnailWorker from './worker?sharedworker'

export interface ThumbnailRequest {
  key: string
  source: string
  width: number
  priority: 0 | 1 | null
}

type Listener = (image: Blob | null) => void
const pending = new Map<string, Set<Listener>>()
let worker: SharedWorker | undefined

function finish(key: string, image: Blob | null): void {
  const listeners = pending.get(key)
  pending.delete(key)
  if (listeners) for (const listener of listeners) listener(image)
}

function connect(): MessagePort {
  if (!worker) {
    worker = new ThumbnailWorker()
    worker.port.onmessage = ({ data }) => finish(data.key, data.image)
    worker.onerror = () => {
      worker?.port.close()
      worker = undefined
      for (const key of pending.keys()) finish(key, null)
    }
  }
  return worker.port
}

export function requestThumbnail(source: string, width: number, visible: boolean, listener: Listener) {
  const key = source + '#' + width
  const request: ThumbnailRequest = { key, source, width, priority: visible ? 0 : 1 }
  const listeners = pending.get(key) ?? new Set<Listener>()
  listeners.add(listener)
  pending.set(key, listeners)
  try {
    connect().postMessage(request)
  } catch {
    finish(key, null)
  }
  return () => {
    if (!listeners.delete(listener) || listeners.size || pending.get(key) !== listeners) return
    pending.delete(key)
    worker?.port.postMessage({ ...request, priority: null })
  }
}
