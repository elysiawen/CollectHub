import { request as httpsRequest } from 'node:https'
import { createWriteStream, promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { AppError } from '../errors'

const REDIRECTS = new Set([301, 302, 303, 307, 308])

function headerValue(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null
  return value ?? null
}

export interface ProbeResult {
  status: number
  finalUrl: string
  totalSize: number | null
  contentType: string | null
}

/** Range: bytes=0-0 probe that resolves the final CDN URL and total size. */
export function probeUrl(
  url: string,
  headers: Record<string, string>,
  redirects = 5
): Promise<ProbeResult> {
  return new Promise((resolve, reject) => {
    let settled = false
    const done = (fn: () => void) => {
      if (settled) return
      settled = true
      fn()
    }
    const attempt = (current: string, left: number) => {
      const req = httpsRequest(
        current,
        { method: 'GET', headers: { ...headers, Range: 'bytes=0-0', Accept: '*/*' } },
        (res) => {
          const status = res.statusCode ?? 0
          const location = headerValue(res.headers.location)
          if (REDIRECTS.has(status) && location && left > 0) {
            res.resume()
            try {
              attempt(new URL(location, current).toString(), left - 1)
            } catch (error) {
              done(() => reject(error))
            }
            return
          }
          const contentRange = headerValue(res.headers['content-range'])
          let totalSize: number | null = null
          const match = contentRange?.match(/\/(\d+)\s*$/)
          if (match) totalSize = Number(match[1])
          else if (status === 200 && res.headers['content-length']) {
            const length = Number(headerValue(res.headers['content-length']))
            if (Number.isFinite(length)) totalSize = length
          }
          res.destroy()
          done(() =>
            resolve({
              status,
              finalUrl: current,
              totalSize: totalSize && Number.isFinite(totalSize) && totalSize > 0 ? totalSize : null,
              contentType: headerValue(res.headers['content-type'])
            })
          )
        }
      )
      req.setTimeout(20_000, () => req.destroy(new Error('TIMEOUT')))
      req.on('error', (error) => done(() => reject(error)))
      req.end()
    }
    attempt(url, redirects)
  })
}

export interface DownloadProgress {
  loaded: number
  total: number | null
}

export interface DownloadAttemptResult {
  bytes: number
  totalBytes: number | null
  contentType: string | null
  finalUrl: string
}

/** Streams one file into `partPath`, resuming from its current size when present. */
export async function downloadToPart(options: {
  url: string
  headers: Record<string, string>
  partPath: string
  signal: AbortSignal
  onProgress?: (progress: DownloadProgress) => void
  redirects?: number
}): Promise<DownloadAttemptResult> {
  await fs.mkdir(dirname(options.partPath), { recursive: true })
  let existing = 0
  try {
    existing = (await fs.stat(options.partPath)).size
  } catch {
    existing = 0
  }
  return new Promise<DownloadAttemptResult>((resolve, reject) => {
    let settled = false
    let req: ReturnType<typeof httpsRequest> | null = null
    let res: import('node:http').IncomingMessage | null = null
    let stream: ReturnType<typeof createWriteStream> | null = null
    let restartOn416 = existing > 0
    let writeFailed = false

    const cleanup = () => {
      options.signal.removeEventListener('abort', onAbort)
      if (req) req.destroy()
      if (res) res.destroy()
      if (stream) stream.destroy()
    }
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      cleanup()
      fn()
    }
    const onAbort = () => {
      finish(() => reject(new AppError('CANCELLED', '下载已暂停或取消。')))
    }
    if (options.signal.aborted) {
      reject(new AppError('CANCELLED', '下载已暂停或取消。'))
      return
    }
    options.signal.addEventListener('abort', onAbort, { once: true })

    const attempt = async (current: string, left: number, startOffset: number) => {
      if (settled) return
      const request = httpsRequest(
        current,
        {
          method: 'GET',
          headers: { ...options.headers, Range: `bytes=${startOffset}-`, Accept: '*/*' }
        },
        async (response) => {
          res = response
          const status = response.statusCode ?? 0
          const location = headerValue(response.headers.location)
          if (REDIRECTS.has(status) && location && left > 0) {
            response.resume()
            try {
              await attempt(new URL(location, current).toString(), left - 1, startOffset)
            } catch (error) {
              finish(() => reject(error))
            }
            return
          }
          if (status === 416 && restartOn416) {
            restartOn416 = false
            response.resume()
            await fs.unlink(options.partPath).catch(() => undefined)
            try {
              await attempt(current, left, 0)
            } catch (error) {
              finish(() => reject(error))
            }
            return
          }
          if (status !== 200 && status !== 206) {
            response.resume()
            finish(() =>
              reject(new AppError('DOWNLOAD_HTTP', `文件下载失败（HTTP ${status}）。`, 'http.status'))
            )
            return
          }
          const contentType = headerValue(response.headers['content-type'])
          const contentRange = headerValue(response.headers['content-range'])
          const rangeMatch = contentRange?.match(/\/(\d+)\s*$/)
          const lengthHeader = Number(headerValue(response.headers['content-length']) ?? '')
          const append = status === 206 && startOffset > 0
          const offset = append ? startOffset : 0
          const total =
            rangeMatch && Number.isFinite(Number(rangeMatch[1]))
              ? Number(rangeMatch[1])
              : Number.isFinite(lengthHeader) && lengthHeader > 0
                ? offset + lengthHeader
                : null
          const target = options.partPath
          stream = createWriteStream(target, { flags: append ? 'a' : 'w' })
          let loaded = offset
          options.onProgress?.({ loaded, total })
          stream.on('error', () => {
            writeFailed = true
            response.destroy()
            finish(() => reject(new AppError('DOWNLOAD_IO', '写入下载文件失败，请检查磁盘空间与权限。')))
          })
          response.on('error', (error) => {
            if (writeFailed) return
            finish(() => reject(new AppError('DOWNLOAD_NETWORK', `下载连接中断：${error.message}`)))
          })
          response.on('data', (chunk: Buffer) => {
            loaded += chunk.length
            options.onProgress?.({ loaded, total })
          })
          response.on('aborted', () => {
            if (writeFailed) return
            finish(() => reject(new AppError('DOWNLOAD_NETWORK', '下载连接被中断，可继续重试。')))
          })
          response.pipe(stream)
          stream.on('finish', () => {
            if (writeFailed) return
            const bytes = stream?.bytesWritten ?? 0
            finish(() =>
              resolve({
                bytes: append ? offset + bytes : bytes,
                totalBytes: total,
                contentType,
                finalUrl: current
              })
            )
          })
        }
      )
      req = request
      request.setTimeout(30_000, () => request.destroy(new Error('TIMEOUT')))
      request.on('error', (error) => {
        if (settled || writeFailed || req !== request) return
        finish(() =>
          reject(
            new AppError(
              'DOWNLOAD_NETWORK',
              error.message === 'TIMEOUT' ? '下载连接超时，可继续重试。' : `下载失败：${error.message}`
            )
          )
        )
      })
      request.end()
    }
    void attempt(options.url, options.redirects ?? 5, existing).catch((error) => {
      cleanup()
      finish(() => reject(error))
    })
  })
}

export function extensionForContentType(contentType: string | null, fallback: string): string {
  if (!contentType) return fallback
  const type = contentType.split(';')[0]!.trim().toLowerCase()
  const map: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/avif': 'avif',
    'image/heic': 'heic',
    'image/gif': 'gif',
    'video/mp4': 'mp4',
    'video/quicktime': 'mov',
    'video/webm': 'webm',
    'audio/mpeg': 'mp3',
    'audio/mp4': 'm4a',
    'audio/aac': 'aac',
    'audio/ogg': 'ogg',
    'audio/wav': 'wav',
    'application/zip': 'zip',
    'application/octet-stream': fallback
  }
  if (map[type]) return map[type]!
  if (type === 'image') return 'jpg'
  return fallback
}
