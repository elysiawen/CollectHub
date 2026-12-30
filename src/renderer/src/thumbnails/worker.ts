import type { CoverSize, ThumbnailMessage } from './client'
import { DEFAULT_COVER_CONCURRENCY, isCoverConcurrency } from './concurrency'

// Keep the LRU in JS memory. Chromium can page long-lived Blob storage to disk.
type Preview = { version: string; bytes: ArrayBuffer; type: string }
type Job = {
  source: string
  width: CoverSize
  clients: Map<MessagePort, { requestId: number; priority: 0 | 1 }>
  controller?: AbortController
}

const CACHE_LIMIT = 256 * 1024 * 1024
const MAX_PASSTHROUGH_BYTES = 256 * 1024
const cache = new Map<string, Preview>()
const jobs = new Map<string, Job>()
let cacheBytes = 0
let active = 0
let concurrency = DEFAULT_COVER_CONCURRENCY

function remember(key: string, preview: Preview): void {
  const previous = cache.get(key)
  if (previous) cacheBytes -= previous.bytes.byteLength
  cache.delete(key)
  cache.set(key, preview)
  cacheBytes += preview.bytes.byteLength
  while (cacheBytes > CACHE_LIMIT || cache.size > 2000) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cacheBytes -= cache.get(oldest)!.bytes.byteLength
    cache.delete(oldest)
  }
}

async function isStaticImage(source: Blob): Promise<boolean> {
  if (source.type === 'image/jpeg') return true

  // The local protocol sends non-JPEG files as application/octet-stream.
  const bytes = new Uint8Array(await source.slice(0, 41).arrayBuffer())
  const header = String.fromCharCode(...bytes)
  if (header.startsWith('RIFF') && header.startsWith('WEBP', 8)) {
    const chunk = header.slice(12, 16)
    if (chunk === 'VP8X') return bytes.length >= 21 && (bytes[20]! & 0x02) === 0
    return chunk === 'VP8 ' || chunk === 'VP8L'
  }
  // A PNG with IDAT immediately after IHDR (8 + 25 bytes, then 4 for length)
  // cannot be animated. Keep the thumbnail path for other chunk layouts.
  return header.startsWith('\x89PNG\r\n\x1a\n') && header.startsWith('IDAT', 37)
}

async function resize(source: Blob, width: number): Promise<Blob> {
  const bitmap = await createImageBitmap(source)
  try {
    // CSS already centres and crops the cover. Bound both texture size and cache cost.
    if (
      source.size <= MAX_PASSTHROUGH_BYTES &&
      Math.max(bitmap.width, bitmap.height) <= width * 2 &&
      bitmap.width * bitmap.height <= width * width * 2 &&
      (await isStaticImage(source))
    ) {
      return source
    }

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
  const source = await response.blob()
  if (!job.clients.size) return null
  const image = job.width === 'original' ? source : await resize(source, job.width)
  const version = response.headers.get('X-File-Version')
  if (version && image.size <= CACHE_LIMIT && job.clients.size) {
    const bytes = await image.arrayBuffer()
    if (job.clients.size) remember(key, { version, bytes, type: image.type })
  }
  return image
}

function pump(): void {
  while (active < concurrency) {
    let next: [string, Job] | undefined
    for (const entry of jobs) {
      if (entry[1].controller) continue
      next ??= entry
      if (Array.from(entry[1].clients.values()).some((client) => client.priority === 0)) {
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
        for (const [port, { requestId }] of job.clients) port.postMessage({ key, requestId, image })
        pump()
      })
  }
}

function removeClient(key: string, job: Job, port: MessagePort): void {
  if (!job.clients.delete(port) || job.clients.size) return
  jobs.delete(key)
  job.controller?.abort()
}

// A shared worker keeps both the decode budget and the LRU common to all windows.
self.addEventListener('connect', (event) => {
  const port = (event as MessageEvent).ports[0]!
  port.addEventListener('close', () => {
    for (const [key, job] of jobs) removeClient(key, job, port)
  })
  port.onmessage = ({ data }: MessageEvent<ThumbnailMessage>) => {
    if ('concurrency' in data) {
      if (!isCoverConcurrency(data.concurrency) || concurrency === data.concurrency) return
      concurrency = data.concurrency
      pump()
      return
    }
    const { key, requestId, priority } = data
    let job = jobs.get(key)
    if (!('source' in data)) {
      const client = job?.clients.get(port)
      if (!job || !client || client.requestId !== requestId) return
      if (priority === null) removeClient(key, job, port)
      else client.priority = priority
      return
    }
    if (!job) {
      job = { source: data.source, width: data.width, clients: new Map() }
      jobs.set(key, job)
    }
    job.clients.set(port, { requestId, priority: data.priority })
    pump()
  }
})
