import type { ThumbnailRequest } from './client'

// Keep the LRU in JS memory. Chromium can page long-lived Blob storage to disk.
type Preview = { version: string; bytes: ArrayBuffer; type: string }
type Job = {
  source: string
  width: number
  clients: Map<MessagePort, number>
  controller?: AbortController
}

const cache = new Map<string, Preview>()
const jobs = new Map<string, Job>()
let cacheBytes = 0
let active = 0

function remember(key: string, preview: Preview): void {
  const previous = cache.get(key)
  if (previous) cacheBytes -= previous.bytes.byteLength
  cache.delete(key)
  cache.set(key, preview)
  cacheBytes += preview.bytes.byteLength
  while (cacheBytes > 256 * 1024 * 1024 || cache.size > 2000) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cacheBytes -= cache.get(oldest)!.bytes.byteLength
    cache.delete(oldest)
  }
}

async function resize(source: Blob, width: number): Promise<Blob> {
  const bitmap = await createImageBitmap(source)
  try {
    // Both galleries use a centred cover crop (3:4 and 4:5). Keep enough for either.
    const cropWidth = Math.min(bitmap.width, Math.ceil(bitmap.height * 4 / 5))
    const cropHeight = Math.min(bitmap.height, Math.ceil(bitmap.width * 4 / 3))
    const scale = Math.min(1, width / cropWidth)
    const canvas = new OffscreenCanvas(Math.round(cropWidth * scale), Math.round(cropHeight * scale))
    // Keep large source textures off the compositor's GPU during scrolling.
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    ctx.imageSmoothingQuality = 'medium'
    ctx.drawImage(
      bitmap,
      (bitmap.width - cropWidth) / 2, (bitmap.height - cropHeight) / 2,
      cropWidth, cropHeight,
      0, 0, canvas.width, canvas.height
    )
    const type = source.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp'
    return canvas.convertToBlob({ type, quality: 0.88 })
  } finally {
    bitmap.close()
  }
}

async function load(key: string, job: Job): Promise<Blob | null> {
  const cached = cache.get(key)
  const url = new URL(job.source)
  if (cached) url.searchParams.set('known', cached.version)
  const response = await fetch(url, { cache: 'no-store', signal: job.controller?.signal })
  if (!response.ok || !job.clients.size) return null
  if (response.status === 204 && cached) {
    remember(key, cached)
    return new Blob([cached.bytes], { type: cached.type })
  }
  const bytes = await response.blob()
  if (!job.clients.size) return null
  const image = await resize(bytes, job.width)
  const version = response.headers.get('X-File-Version')
  if (version) {
    const bytes = await image.arrayBuffer()
    if (job.clients.size) remember(key, { version, bytes, type: image.type })
  }
  return image
}

function pump(): void {
  while (active < 3) {
    let next: [string, Job] | undefined
    for (const entry of jobs) {
      if (entry[1].controller) continue
      next ??= entry
      if (Array.from(entry[1].clients.values()).includes(0)) {
        next = entry
        break
      }
    }
    if (!next) return
    const [key, job] = next
    job.controller = new AbortController()
    active++
    void load(key, job)
      .catch(() => null)
      .then((image) => {
        if (jobs.get(key) === job) jobs.delete(key)
        active--
        for (const port of job.clients.keys()) port.postMessage({ key, image })
        pump()
      })
  }
}

// A shared worker keeps both the decode budget and the LRU common to all windows.
self.addEventListener('connect', (event) => {
  const port = (event as MessageEvent).ports[0]!
  port.onmessage = ({ data }: MessageEvent<ThumbnailRequest>) => {
    const { key, source, width, priority } = data
    let job = jobs.get(key)
    if (priority === null) {
      job?.clients.delete(port)
      if (job && !job.clients.size) {
        jobs.delete(key)
        job.controller?.abort()
      }
      return
    }
    if (!job) {
      job = { source, width, clients: new Map() }
      jobs.set(key, job)
    }
    job.clients.set(port, priority)
    pump()
  }
})
