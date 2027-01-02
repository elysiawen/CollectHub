import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppError } from '../../src/main/errors'
import { downloadToPart } from '../../src/main/download/http'
import { registerAdapter } from '../../src/main/platforms'
import type { DownloadPlan, PlatformAdapter } from '../../src/main/platforms/types'
import { DownloadManager } from '../../src/main/services/downloads'
import type { Database } from '../../src/main/storage/client'
import { Store } from '../../src/main/storage/database'
import { LOCAL_STORAGE_METHODS } from '../../src/main/storage/protocol'
import { downloadContentSchema, preferencesPatchSchema } from '../../src/shared/preferences'

const request = vi.hoisted(() => vi.fn())
vi.mock('node:https', () => ({ request }))

const platform = 'douyin'
const accountId = 'test-account'
const onAuthRequired = vi.fn()
const responses = new Map<string, PassThrough>()
let root: string
let online: Store
let local: Store
let manager: DownloadManager
let concurrency: number
const busyOnce = new Set<string>()
const onClaim = vi.fn()

const plan = vi.fn(async (_accountId: string, workId: string): Promise<DownloadPlan> => ({
  platform,
  workId,
  meta: {
    dirPath: `douyin/99/${workId}`,
    title: workId, author: 'test', authorId: '99', authorSecUid: null, publishedAt: 1,
    coverUrl: null, mediaType: 'video', isLive: false, durationMs: null, stats: null,
    sourceUrl: null, tags: [], video: null
  },
  files: [{
    kind: 'video', indexNo: 0, baseName: 'video', defaultExt: 'mp4', url: workId,
    mimeType: 'video/mp4', sizeBytes: 6, width: null, height: null
  }]
}))

function start(...ids: string[]) {
  return manager.start({ accountId, items: ids.map((workId) => ({ platform, workId })) })
}

function task(taskId: string) {
  return online.call('downloadTask', { taskId })!
}

const wait = (check: () => void) => vi.waitFor(check, { interval: 10, timeout: 3000 })

beforeEach(() => {
  vi.clearAllMocks()
  request.mockReset()
  plan.mockReset()
  onClaim.mockReset()
  busyOnce.clear()
  responses.clear()
  root = mkdtempSync(join(tmpdir(), 'collecthub-downloads-'))
  online = new Store(join(root, 'online.db'))
  local = new Store(join(root, 'local.db'), 'local')
  local.call('localRootSet', { root })
  online.call('createAccount', { id: accountId, platform, name: 'test', now: Date.now() })
  const db = {
    async call(method: string, input: unknown) {
      if (busyOnce.delete(method)) throw new AppError('SQLITE_BUSY', '数据库被占用')
      const result = (LOCAL_STORAGE_METHODS.has(method) ? local : online).call(method, input)
      if (method === 'downloadClaimNext' && result) onClaim()
      return result
    }
  } as Database
  registerAdapter({ id: platform, buildDownloadPlan: plan, mediaHeaders: async () => ({}) } as unknown as PlatformAdapter)
  concurrency = 3
  manager = new DownloadManager({
    db, changed: vi.fn(), libraryChanged: vi.fn(), onAuthRequired,
    getDownloadRoot: () => root,
    getConcurrency: () => concurrency,
    getContentPrefs: () => downloadContentSchema.parse({})
  })
  // Keep the real .part stream, range handling, rename and SQLite updates.
  request.mockImplementation((id: string, options, callback) => {
    const response = new PassThrough()
    const resume = options.headers.Range === 'bytes=3-'
    Object.assign(response, {
      statusCode: resume ? 206 : 200,
      headers: resume ? { 'content-length': '3', 'content-range': 'bytes 3-5/6' } : { 'content-length': '6' }
    })
    return Object.assign(new EventEmitter(), {
      setTimeout: vi.fn(),
      destroy: vi.fn(),
      end() {
        responses.set(id, response)
        callback(response)
        if (!resume) response.write('abc')
      }
    })
  })
})

afterEach(async () => {
  await manager.shutdown()
  online.call('close')
  local.call('close')
  rmSync(root, { recursive: true, force: true })
})

it('defaults to serial, stores the chosen limit, and recovers all interrupted works on restart', async () => {
  expect(online.call('preferences', undefined)).toMatchObject({ parallelDownloads: false, downloadConcurrency: 3 })
  for (const value of [1, 2.5, 11])
    expect(preferencesPatchSchema.safeParse({ downloadConcurrency: value }).success).toBe(false)
  online.call('updatePreferences', { parallelDownloads: true, downloadConcurrency: 4 })
  const { id } = await start('1', '2', '3', '4')
  await wait(() => expect(responses.size).toBe(3))
  await manager.shutdown()
  online.call('downloadClaimNext', undefined)
  online.call('downloadClaimNext', undefined)
  expect(task(id).inflight).toBe(2)
  online.call('close')
  online = new Store(join(root, 'online.db'))
  expect(online.call('preferences', undefined)).toMatchObject({ parallelDownloads: true, downloadConcurrency: 4 })
  expect(task(id)).toMatchObject({ status: 'paused', pending: 4, inflight: 0 })
})

it('starts ten works and admits the eleventh when a slot opens', async () => {
  const patch = preferencesPatchSchema.parse({ parallelDownloads: true, downloadConcurrency: 10 })
  online.call('updatePreferences', patch)
  concurrency = online.call('preferences', undefined).downloadConcurrency
  const ids = Array.from({ length: 11 }, (_, i) => String(i + 1))
  const { id } = await start(...ids)
  await wait(() => expect(responses.size).toBe(10))
  expect(task(id)).toMatchObject({ inflight: 10, pending: 1 })
  expect(responses.has('11')).toBe(false)
  responses.get('1')!.end('def')
  await wait(() => expect(responses.has('11')).toBe(true))
  expect(task(id)).toMatchObject({ success: 1, inflight: 10, pending: 0 })
  for (const workId of ids.slice(1)) responses.get(workId)!.end('def')
  await wait(() => expect(task(id)).toMatchObject({ status: 'completed', success: 11, inflight: 0 }))
})

it('keeps a resumed task queued until one of the ten slots is free', async () => {
  concurrency = 10
  const ids = Array.from({ length: 10 }, (_, i) => String(i + 1))
  await start(...ids)
  await wait(() => expect(responses.size).toBe(10))
  const { id } = await start('11')
  await manager.control({ taskId: id, action: 'pause' })
  await manager.control({ taskId: id, action: 'resume' })
  expect(task(id)).toMatchObject({ status: 'waiting', inflight: 0, pending: 1 })
  responses.get('1')!.end('def')
  await wait(() => expect(responses.has('11')).toBe(true))
  expect(task(id)).toMatchObject({ status: 'running', inflight: 1, pending: 0 })
})

it('processes a pause between claims instead of filling all ten slots first', async () => {
  concurrency = 10
  let pause: Promise<unknown> | undefined
  onClaim.mockImplementationOnce(() => {
    const [current] = online.call('downloadTasks', undefined)
    pause = manager.control({ taskId: current!.id, action: 'pause' })
  })
  const { id } = await start(...Array.from({ length: 11 }, (_, i) => String(i + 1)))
  await wait(() => expect(pause).toBeDefined())
  await pause
  await wait(() => expect(task(id)).toMatchObject({ status: 'paused', pending: 11, inflight: 0 }))
  expect(onClaim).toHaveBeenCalledTimes(1)
  expect(request).not.toHaveBeenCalled()
})

it('honors a lower limit received while a claim is in flight', async () => {
  concurrency = 10
  onClaim.mockImplementation(() => {
    if (onClaim.mock.calls.length === 3) {
      concurrency = 2
      manager.wake()
    }
  })
  const { id } = await start('1', '2', '3')
  await wait(() => expect(responses.has('1') && responses.has('2')).toBe(true))
  expect(task(id)).toMatchObject({ inflight: 2, pending: 1 })
  expect(plan).toHaveBeenCalledTimes(2)
  responses.get('1')!.end('def')
  await wait(() => expect(responses.has('3')).toBe(true))
  expect(task(id)).toMatchObject({ inflight: 2, pending: 0, success: 1 })
})

it('shows a batch as queued when its only remaining work is busy in another task', async () => {
  concurrency = 10
  await start('1')
  await wait(() => expect(responses.has('1')).toBe(true))
  const { id } = await start('1', '2')
  await wait(() => expect(responses.has('2')).toBe(true))
  responses.get('2')!.end('def')
  await wait(() => expect(task(id).success).toBe(1))
  expect(task(id)).toMatchObject({ status: 'waiting', inflight: 0, pending: 1 })
  responses.get('1')!.end('def')
  await wait(() => expect(task(id)).toMatchObject({ status: 'completed', success: 1, skipped: 1 }))
  expect(request).toHaveBeenCalledTimes(2)
})

it('resumes all ten partial files at a lower limit without starting duplicate transfers', async () => {
  concurrency = 10
  const ids = Array.from({ length: 10 }, (_, i) => String(i + 1))
  const { id } = await start(...ids)
  await wait(() => {
    for (const workId of ids) {
      expect(statSync(join(root, 'douyin', '99', workId, 'video.mp4.part')).size).toBe(3)
    }
  })
  const previous = [...responses.values()]
  responses.clear()
  concurrency = 2
  manager.wake()
  await manager.control({ taskId: id, action: 'pause' })
  await manager.control({ taskId: id, action: 'resume' })
  expect(previous.every((response) => response.destroyed)).toBe(true)
  const duplicate = await start(...ids)
  for (let completed = 0; completed < ids.length; completed += 2) {
    await wait(() => expect(responses.size).toBe(2))
    expect(task(id)).toMatchObject({ success: completed, inflight: 2, pending: 8 - completed })
    for (const response of responses.values()) response.end('def')
    responses.clear()
  }
  await wait(() => expect(task(duplicate.id)).toMatchObject({ status: 'completed', skipped: 10 }))
  expect(task(id)).toMatchObject({ status: 'completed', success: 10, inflight: 0, pending: 0 })
  expect(request).toHaveBeenCalledTimes(20)
  for (const workId of ids) {
    expect(readFileSync(join(root, 'douyin', '99', workId, 'video.mp4'), 'utf8')).toBe('abcdef')
  }
})

it('applies a global limit across batches, adjusts live and skips duplicate work', async () => {
  concurrency = 1
  const first = await start('1', '2')
  const second = await start('1', '3', '4')
  await wait(() => expect(responses.has('1')).toBe(true))
  expect(task(first.id)).toMatchObject({ pending: 1, inflight: 1 })
  expect(task(second.id).status).toBe('waiting')
  concurrency = 3
  manager.wake()
  await wait(() => expect([...responses.keys()].sort()).toEqual(['1', '2', '3']))
  const summaries = manager.currentSummaries(online.call('downloadTasks', undefined))
  expect(summaries[first.id]).toMatchObject({ bytesDone: 6, bytesTotal: 12 })
  expect(summaries[second.id]).toMatchObject({ bytesDone: 3, bytesTotal: 6 })
  concurrency = 1
  manager.wake()
  responses.get('1')!.end('def')
  responses.get('2')!.end('def')
  await wait(() => expect(task(first.id).status).toBe('completed'))
  expect(task(second.id)).toMatchObject({ pending: 2, inflight: 1 })
  responses.get('3')!.end('def')
  await wait(() => expect(responses.has('4')).toBe(true))
  responses.get('4')!.end('def')
  await wait(() => expect(task(second.id)).toMatchObject({ status: 'completed', success: 2, skipped: 1 }))
  expect(request).toHaveBeenCalledTimes(4)
})

it('aborts only the selected task and resumes from flushed byte offsets even on immediate resume', async () => {
  const first = await start('1', '2')
  const second = await start('3', '4')
  const part = (id: string) => join(root, 'douyin', '99', id, 'video.mp4.part')
  await wait(() => {
    expect(responses.size).toBe(3)
    for (const id of ['1', '2']) expect(statSync(part(id)).size).toBe(3)
  })
  const previous = [responses.get('1')!, responses.get('2')!]
  await manager.control({ taskId: first.id, action: 'pause' })
  await manager.control({ taskId: first.id, action: 'resume' })
  expect(previous.every((response) => response.destroyed)).toBe(true)
  expect(responses.get('3')!.destroyed).toBe(false)
  await manager.control({ taskId: second.id, action: 'stop' })
  await wait(() => expect(task(second.id)).toMatchObject({ status: 'stopped', inflight: 0, pending: 0 }))
  expect(online.call('downloadTaskItems', { taskId: second.id }).map((i) => i.status)).toEqual(['stopped', 'stopped'])
  await wait(() => {
    for (const id of ['1', '2']) expect(previous).not.toContain(responses.get(id))
  })
  for (const id of ['1', '2']) responses.get(id)!.end('def')
  await wait(() => expect(task(first.id)).toMatchObject({ status: 'completed', success: 2 }))
  for (const id of ['1', '2']) expect(readFileSync(join(root, 'douyin', '99', id, 'video.mp4'), 'utf8')).toBe('abcdef')
})

it('counts a gallery as one slot and resumes only the unfinished files', async () => {
  concurrency = 2
  const gallery = await plan(accountId, '1')
  const image = gallery.files[0]!
  gallery.meta.mediaType = 'gallery'
  gallery.files = [1, 2, 3, 4].map((indexNo) => ({
    ...image, kind: 'image', defaultExt: 'jpg', mimeType: 'image/jpeg', indexNo,
    baseName: `image_${indexNo}`, url: `img${indexNo}`
  }))
  plan.mockResolvedValueOnce(gallery)
  const { id } = await start('1', '2', '3')
  await wait(() => expect([...responses.keys()].sort()).toEqual(['2', 'img1', 'img2', 'img3']))
  expect(task(id)).toMatchObject({ inflight: 2, pending: 1 })
  responses.get('img1')!.end('def')
  await wait(() => {
    for (const index of [2, 3, 4]) {
      expect(statSync(join(root, 'douyin', '99', '1', `image_${index}.jpg.part`)).size).toBe(3)
    }
    expect(statSync(join(root, 'douyin', '99', '2', 'video.mp4.part')).size).toBe(3)
  })
  await manager.control({ taskId: id, action: 'pause' })
  await wait(() => expect(task(id)).toMatchObject({ inflight: 0, pending: 3 }))
  const files = local.call('downloadFilesByItem', { platform, workId: '1' })
  expect(files.map((file) => file.status)).toEqual(['completed', 'pending', 'pending', 'pending'])
  expect(files.map((file) => file.downloadedBytes)).toEqual([6, 3, 3, 3])
  responses.clear()
  plan.mockResolvedValueOnce(gallery)
  await manager.control({ taskId: id, action: 'resume' })
  await wait(() => expect([...responses.keys()].sort()).toEqual(['2', 'img2', 'img3', 'img4']))
  for (const response of responses.values()) response.end('def')
  await wait(() => expect(responses.has('3')).toBe(true))
  responses.get('3')!.end('def')
  await wait(() => expect(task(id)).toMatchObject({ status: 'completed', success: 3 }))
})

it('releases a slot on pause even while a platform is still preparing a download', async () => {
  concurrency = 1
  let finishPlan!: (value: DownloadPlan) => void
  const pending = new Promise<DownloadPlan>((resolve) => { finishPlan = resolve })
  const original = await plan(accountId, '1')
  plan.mockReturnValueOnce(pending)
  const first = await start('1')
  try {
    await wait(() => expect(plan).toHaveBeenCalledTimes(2))
    const second = await start('2')
    await manager.control({ taskId: first.id, action: 'pause' })
    await wait(() => expect(responses.has('2')).toBe(true))
    expect(task(first.id)).toMatchObject({ pending: 1, inflight: 0, status: 'paused' })
    responses.get('2')!.end('def')
    await wait(() => expect(task(second.id).status).toBe('completed'))
  } finally {
    finishPlan(original)
  }
  await manager.shutdown()
  expect(responses.has('1')).toBe(false)
})

function respondWithRange(range: string, body: string) {
  request.mockImplementationOnce((_id, _options, callback) => {
    const response = Object.assign(new PassThrough(), {
      statusCode: 206,
      headers: { 'content-range': range, 'content-length': String(body.length) }
    })
    return Object.assign(new EventEmitter(), {
      setTimeout: vi.fn(), destroy: vi.fn(),
      end() {
        callback(response)
        response.end(body)
      }
    })
  })
}

it('restarts from zero when the server returns the whole file on resume', async () => {
  const partPath = join(root, 'restart.part')
  writeFileSync(partPath, 'abc')
  respondWithRange('bytes 0-5/6', 'abcdef')
  const result = await downloadToPart({ url: '1', headers: {}, partPath, signal: new AbortController().signal })
  expect(result.bytes).toBe(6)
  expect(readFileSync(partPath, 'utf8')).toBe('abcdef')
})

it('rejects overlapping ranges and keeps the original part intact', async () => {
  const partPath = join(root, 'overlap.part')
  writeFileSync(partPath, 'abc')
  respondWithRange('bytes 2-5/6', 'cdef')
  await expect(downloadToPart({ url: '1', headers: {}, partPath, signal: new AbortController().signal }))
    .rejects.toMatchObject({ code: 'DOWNLOAD_HTTP' })
  expect(readFileSync(partPath, 'utf8')).toBe('abc')
})

it('fetches the remaining ranges before marking a capped response complete', async () => {
  const partPath = join(root, 'ranges.part')
  respondWithRange('bytes 0-1/6', 'ab')
  respondWithRange('bytes 2-3/6', 'cd')
  respondWithRange('bytes 4-5/6', 'ef')
  const result = await downloadToPart({ url: '1', headers: {}, partPath, signal: new AbortController().signal })
  expect(result.bytes).toBe(6)
  expect(request.mock.calls.map((call) => call[1].headers.Range)).toEqual(['bytes=0-', 'bytes=2-', 'bytes=4-'])
  expect(readFileSync(partPath, 'utf8')).toBe('abcdef')
})

it('retries a locked queue or completion write without downloading the file twice', async () => {
  concurrency = 1
  const first = await start('1')
  await wait(() => expect(responses.has('1')).toBe(true))
  const next = await start('2')
  busyOnce.add('downloadFinishItem')
  busyOnce.add('downloadClaimNext')
  responses.get('1')!.end('def')
  await wait(() => expect(task(first.id)).toMatchObject({ status: 'completed', inflight: 0 }))
  await wait(() => expect(responses.has('2')).toBe(true))
  busyOnce.add('downloadFileComplete')
  responses.get('2')!.end('def')
  await wait(() => expect(task(next.id)).toMatchObject({ status: 'completed', inflight: 0 }))
  expect(request).toHaveBeenCalledTimes(2)
})

it('pauses the batch once for verification and retries only failures', async () => {
  const auth = new AppError('VERIFICATION_REQUIRED', 'verify')
  plan.mockRejectedValueOnce(auth).mockRejectedValueOnce(auth)
  const { id } = await start('1', '2')
  await wait(() => expect(task(id)).toMatchObject({ status: 'paused', inflight: 0, pending: 2 }))
  expect(onAuthRequired).toHaveBeenCalledExactlyOnceWith(accountId, 'verification')
  plan.mockReset().mockRejectedValueOnce(new AppError('DOWNLOAD_EMPTY', 'empty'))
  await manager.control({ taskId: id, action: 'resume' })
  await wait(() => expect(responses.has('2')).toBe(true))
  responses.get('2')!.end('def')
  await wait(() => expect(task(id)).toMatchObject({ status: 'partial', failed: 1, success: 1 }))
  await manager.control({ taskId: id, action: 'retry' })
  await wait(() => expect(responses.has('1')).toBe(true))
  responses.get('1')!.end('def')
  await wait(() => expect(task(id)).toMatchObject({ status: 'completed', failed: 0, success: 2 }))
  expect(request).toHaveBeenCalledTimes(2)
})
