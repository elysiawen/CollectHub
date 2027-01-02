import { randomUUID } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { DownloadContentPreferences } from '../../shared/preferences'
import type {
  DownloadFileInfo,
  DownloadProgressSummary,
  DownloadTask,
  DownloadTaskItem
} from '../../shared/contracts'
import { AppError } from '../errors'
import { downloadToPart, extensionForContentType } from '../download/http'
import { getAdapter } from '../platforms'
import type { PlatformAdapter, PlannedFile } from '../platforms/types'
import type { Database } from '../storage/client'
import type { Inputs, Replies } from '../storage/protocol'

type TaskOutcome =
  | { kind: 'ok' }
  | { kind: 'skipped' }
  | { kind: 'error'; reason: string; code: string }
  | { kind: 'stopped' }
  | { kind: 'needsAuth'; reason: string; code: string; accountId: string }

interface FileProgress {
  loaded: number
  total: number | null
}

interface FileSpec extends PlannedFile {
  fileName: string
  filePath: string
}

interface ActiveDownload {
  taskId: string
  controller: AbortController
  progress: Map<number, FileProgress>
}

function isDatabaseBusy(error: unknown): boolean {
  return error instanceof AppError && (error.code === 'SQLITE_BUSY' || error.code === 'SQLITE_LOCKED')
}

// Only race platform lookups. File writers must finish closing before a slot is reused.
async function awaitPreparation<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([request, cancelled])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export class DownloadManager {
  private readonly active = new Map<ActiveDownload, Promise<void>>()
  private queue = Promise.resolve()
  private claimQueued = false
  private disposed = false
  private retryTimer?: ReturnType<typeof setTimeout>
  revision = 0
  private lastNotifyAt = 0

  constructor(
    private readonly deps: {
      db: Database
      changed: () => void
      libraryChanged: () => void
      getDownloadRoot: () => string | null
      getConcurrency: () => number
      getContentPrefs: () => DownloadContentPreferences
      onAuthRequired: (accountId: string, kind: 'login' | 'verification') => void
    }
  ) {}

  currentSummaries(tasks: DownloadTask[]): Record<string, DownloadProgressSummary> {
    const summaries: Record<string, DownloadProgressSummary> = {}
    for (const task of tasks) {
      if (task.status !== 'running' || !task.inflight) continue
      let bytesDone = 0
      let bytesTotal = 0
      for (const download of this.active.keys()) {
        if (download.taskId !== task.id) continue
        for (const file of download.progress.values()) {
          bytesDone += file.loaded
          bytesTotal += Math.max(file.loaded, file.total ?? 0)
        }
      }
      summaries[task.id] = {
        taskId: task.id,
        itemsTotal: task.total,
        itemsDone: task.success + task.skipped,
        itemsFailed: task.failed,
        bytesDone,
        bytesTotal
      }
    }
    return summaries
  }

  private taskChanged(): void {
    this.revision += 1
    this.deps.changed()
  }

  // Serialize claims and controls only. File transfers run outside this queue.
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation)
    this.queue = result.then(() => undefined, () => undefined)
    return result
  }

  // SQLite has rolled back a busy transaction. Retry the write, never the network transfer.
  private async write<K extends keyof Inputs>(method: K, input: Inputs[K]): Promise<Replies[K]> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.deps.db.call(method, input)
      } catch (error) {
        if (!isDatabaseBusy(error) || this.disposed) throw error
        if (attempt >= 3 && method !== 'downloadFinishItem' && method !== 'downloadFileComplete') throw error
        await sleep(Math.min(100 * attempt, 1000))
      }
    }
  }

  wake(): void {
    if (this.disposed || this.claimQueued) return
    this.claimQueued = true
    void this.enqueue(async () => {
      this.claimQueued = false
      if (this.disposed || this.active.size >= this.deps.getConcurrency()) return
      const next = await this.deps.db.call('downloadClaimNext', undefined)
      if (!next) return
      // Preferences can change while the storage worker is reserving the next work.
      if (this.disposed || this.active.size >= this.deps.getConcurrency()) {
        await this.write('downloadFinishItem', {
          taskId: next.task.id,
          platform: next.item.platform,
          workId: next.item.workId,
          status: 'pending',
          reason: null,
          errorCode: null
        })
        this.taskChanged()
        return
      }
      const download: ActiveDownload = {
        taskId: next.task.id,
        controller: new AbortController(),
        progress: new Map()
      }
      const done = this.run(download, next.task, next.item)
        .catch((error) => console.error('[CollectHub] download item failed:', error))
        .finally(() => {
          this.active.delete(download)
          this.taskChanged()
          this.wake()
        })
      this.active.set(download, done)
      this.taskChanged()
      // Give queued pause and stop requests a turn before reserving another work.
      if (this.active.size < this.deps.getConcurrency()) this.wake()
    }).catch((error) => {
      if (isDatabaseBusy(error)) {
        if (!this.disposed && !this.retryTimer) {
          this.retryTimer = setTimeout(() => {
            this.retryTimer = undefined
            this.wake()
          }, 500)
        }
        return
      }
      console.error('[CollectHub] download queue failed:', error)
    })
  }

  async shutdown(): Promise<void> {
    this.disposed = true
    clearTimeout(this.retryTimer)
    for (const download of this.active.keys()) download.controller.abort()
    await this.queue
    await Promise.all(this.active.values())
  }

  async start(input: {
    accountId: string
    source?: string
    items: { platform: string; workId: string }[]
  }): Promise<DownloadTask> {
    const account = await this.deps.db.call('account', { accountId: input.accountId })
    const seeds = await this.deps.db.call('workSeeds', { items: input.items })
    const seedMap = new Map(seeds.map((seed) => [`${seed.platform}:${seed.workId}`, seed]))
    const task = await this.deps.db.call('downloadCreateTask', {
      id: randomUUID(),
      accountId: account.id,
      platform: account.platform,
      source: input.source ?? null,
      items: input.items.map((item) => {
        const seed = seedMap.get(`${item.platform}:${item.workId}`)
        return {
          ...item,
          title: seed?.title ?? '',
          coverUrl: seed?.coverUrl ?? null
        }
      }),
      now: Date.now()
    })
    this.wake()
    this.taskChanged()
    return task
  }

  control(input: Inputs['downloadControlTask']): Promise<DownloadTask> {
    return this.enqueue(() => this.applyControl(input))
  }

  private async applyControl(input: Inputs['downloadControlTask']): Promise<DownloadTask> {
    const task = await this.write('downloadControlTask', input)
    if (input.action === 'pause' || input.action === 'stop') {
      for (const download of this.active.keys()) {
        if (download.taskId === task.id) download.controller.abort()
      }
    }
    this.taskChanged()
    this.wake()
    return task
  }

  private notify(): void {
    const now = Date.now()
    if (now - this.lastNotifyAt < 250) return
    this.lastNotifyAt = now
    this.deps.changed()
  }

  private async run(download: ActiveDownload, task: DownloadTask, item: DownloadTaskItem): Promise<void> {
    const { signal } = download.controller
    let outcome = await this.processItem(download, task, item).catch((error) =>
      signal.aborted ? { kind: 'stopped' as const } : this.failItem(item, error)
    )
    if (outcome.kind === 'needsAuth') {
      const auth = outcome
      await this.enqueue(async () => {
        if (signal.aborted) return
        await this.applyControl({
          taskId: task.id,
          action: 'pause',
          errorReason: '需要登录或完成验证后继续下载。'
        })
        this.deps.onAuthRequired(
          auth.accountId,
          auth.code === 'VERIFICATION_REQUIRED' ? 'verification' : 'login'
        )
      }).catch(async (error) => {
        if (!signal.aborted) outcome = await this.failItem(item, error)
      })
    }
    if (outcome.kind === 'stopped' || outcome.kind === 'needsAuth') {
      await this.write('downloadUpdateItemStatus', {
        platform: item.platform,
        workId: item.workId,
        status: 'stopped',
        errorReason: null,
        now: Date.now()
      }).catch(() => undefined)
    }
    if (outcome.kind !== 'skipped') this.deps.libraryChanged()
    const status = {
      ok: 'completed',
      skipped: 'skipped',
      error: 'failed',
      stopped: 'pending',
      needsAuth: 'pending'
    } as const
    await this.write('downloadFinishItem', {
      taskId: task.id,
      platform: item.platform,
      workId: item.workId,
      status: status[outcome.kind],
      reason: outcome.kind === 'skipped' ? '已下载，自动跳过。' : 'reason' in outcome ? outcome.reason : null,
      errorCode: 'code' in outcome ? outcome.code : null
    })
  }

  private async failItem(item: DownloadTaskItem, error: unknown): Promise<TaskOutcome> {
    const failure =
      error instanceof AppError ? error : new AppError('INTERNAL_ERROR', '下载过程中发生错误。')
    await this.write('downloadUpdateItemStatus', {
      platform: item.platform,
      workId: item.workId,
      status: 'failed',
      errorReason: failure.message,
      now: Date.now()
    }).catch(() => undefined)
    return { kind: 'error', reason: failure.message, code: failure.code }
  }

  private async processItem(
    download: ActiveDownload,
    task: DownloadTask,
    item: DownloadTaskItem
  ): Promise<TaskOutcome> {
    const { signal } = download.controller
    const detail = await this.deps.db.call('downloadItemDetail', {
      platform: item.platform,
      workId: item.workId
    })
    if (
      detail?.item.status === 'completed' && detail.files.length > 0 &&
      detail.files.every((file) => file.status === 'completed' && file.filePath && existsSync(file.filePath))
    ) return { kind: 'skipped' }
    if (signal.aborted) return { kind: 'stopped' }
    const root = this.deps.getDownloadRoot()
    if (!root)
      return this.failItem(item, new AppError('DOWNLOAD_ROOT_MISSING', '尚未设置下载目录，请在设置中选择。'))
    let account = await this.deps.db
      .call('account', { accountId: task.accountId })
      .catch(() => null)
    if (!account || account.platform !== item.platform) {
      const accounts = await this.deps.db.call('accounts', undefined)
      account = accounts.find((candidate) => candidate.platform === item.platform) ?? null
    }
    if (!account)
      return this.failItem(
        item,
        new AppError(
          'ACCOUNT_NOT_FOUND',
          '该平台还没有可用账号，请先添加并登录后再继续下载该作品。'
        )
      )
    const accountId = account.id as string
    const [seed] = await this.deps.db.call('workSeeds', {
      items: [{ platform: item.platform, workId: item.workId }]
    })
    await this.write('downloadEnsureItem', {
      platform: item.platform,
      workId: item.workId,
      sourceAccountId: accountId,
      sourceType: task.source,
      seed: seed ?? null,
      now: Date.now()
    })
    let adapter: PlatformAdapter
    try {
      adapter = getAdapter(item.platform)
    } catch {
      return this.failItem(item, new AppError('DOWNLOAD_PLATFORM', '该平台暂不支持下载。'))
    }
    if (signal.aborted) return { kind: 'stopped' }

    let plan
    try {
      plan = await awaitPreparation(
        adapter.buildDownloadPlan(accountId, item.workId, this.deps.getContentPrefs(), signal),
        signal
      )
    } catch (error) {
      if (signal.aborted) return { kind: 'stopped' }
      if (
        error instanceof AppError &&
        (error.code === 'AUTH_REQUIRED' || error.code === 'VERIFICATION_REQUIRED')
      )
        return { kind: 'needsAuth', reason: error.message, code: error.code, accountId }
      return this.failItem(item, error)
    }
    if (signal.aborted) return { kind: 'stopped' }

    const absDir = join(root, ...plan.meta.dirPath.split('/'))
    try {
      await fs.mkdir(absDir, { recursive: true })
    } catch {
      return this.failItem(
        item,
        new AppError('DOWNLOAD_IO', '无法创建下载目录，请检查磁盘空间与权限。')
      )
    }
    try {
      await this.write('downloadSaveItemMeta', {
        platform: item.platform,
        workId: item.workId,
        sourceAccountId: accountId,
        now: Date.now(),
        meta: {
          title: plan.meta.title,
          author: plan.meta.author,
          authorId: plan.meta.authorId,
          authorSecUid: plan.meta.authorSecUid,
          publishedAt: plan.meta.publishedAt,
          coverUrl: plan.meta.coverUrl,
          mediaType: plan.meta.mediaType,
          isLive: plan.meta.isLive,
          durationMs: plan.meta.durationMs,
          likeCount: plan.meta.stats?.likeCount ?? null,
          commentCount: plan.meta.stats?.commentCount ?? null,
          collectCount: plan.meta.stats?.collectCount ?? null,
          shareCount: plan.meta.stats?.shareCount ?? null,
          sourceUrl: plan.meta.sourceUrl,
          sourceType: task.source,
          videoWidth: plan.meta.video?.width ?? null,
          videoHeight: plan.meta.video?.height ?? null,
          videoFps: plan.meta.video?.fps ?? null,
          videoBitrate: plan.meta.video?.bitrate ?? null,
          videoCodec: plan.meta.video?.codec ?? null,
          qualityLabel: plan.meta.video?.qualityLabel ?? null,
          tags: plan.meta.tags
        }
      })
    } catch (error) {
      return this.failItem(item, error)
    }

    const specs: FileSpec[] = plan.files.map((file) => ({
      ...file,
      fileName: `${file.baseName}.${file.defaultExt}`,
      filePath: join(absDir, `${file.baseName}.${file.defaultExt}`)
    }))
    let files: DownloadFileInfo[]
    try {
      files = await this.write('downloadSaveFiles', {
        platform: item.platform,
        workId: item.workId,
        files: specs.map((spec) => ({
          kind: spec.kind,
          indexNo: spec.indexNo,
          fileName: spec.fileName,
          filePath: spec.filePath,
          mimeType: spec.mimeType,
          sizeBytes: spec.sizeBytes,
          width: spec.width,
          height: spec.height
        }))
      })
    } catch (error) {
      return this.failItem(item, error)
    }
    let resetAny = false
    for (const file of files) {
      if (file.status === 'completed' && (!file.filePath || !existsSync(file.filePath))) {
        await this.deps.db.call('downloadFileReset', { fileId: file.id })
        resetAny = true
      }
    }
    if (resetAny)
      files = await this.deps.db.call('downloadFilesByItem', {
        platform: item.platform,
        workId: item.workId
      })

    for (const file of files) {
      download.progress.set(file.id, {
        loaded: file.status === 'completed' ? file.sizeBytes ?? file.downloadedBytes : file.downloadedBytes,
        total: file.sizeBytes
      })
    }
    const specMap = new Map(specs.map((spec) => [`${spec.kind}:${spec.indexNo}`, spec]))
    const queue = files.filter((file) => file.status !== 'completed')
    const errors: AppError[] = []
    const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length) {
        if (signal.aborted) return
        const file = queue.shift()!
        const spec = specMap.get(`${file.kind}:${file.indexNo}`)
        if (!spec) {
          const failure = new AppError('DOWNLOAD_EMPTY', '下载计划已变化，未找到对应文件。')
          errors.push(failure)
          await this.write('downloadFileFailed', { fileId: file.id, error: failure.message })
          continue
        }
        try {
          await this.downloadFile(download, accountId, file, spec, adapter)
        } catch (error) {
          if (signal.aborted) {
            const part = await fs.stat(file.filePath + '.part').catch(() => null)
            await this.write('downloadFileProgress', {
              fileId: file.id,
              downloadedBytes: part?.size ?? 0,
              status: 'pending'
            })
            return
          }
          if (error instanceof AppError && error.code === 'CANCELLED') return
          errors.push(error instanceof AppError ? error : new AppError('DOWNLOAD_NETWORK', '文件下载失败。'))
        }
      }
    })
    const results = await Promise.allSettled(workers)
    const failure = results.find((result) => result.status === 'rejected')
    if (failure) throw failure.reason

    const finalFiles = await this.deps.db.call('downloadFilesByItem', {
      platform: item.platform,
      workId: item.workId
    })
    const pendingFiles = finalFiles.filter((file) => file.status !== 'completed')
    if (signal.aborted && pendingFiles.length) return { kind: 'stopped' }
    if (!pendingFiles.length) {
      await this.write('downloadUpdateItemStatus', {
        platform: item.platform,
        workId: item.workId,
        status: 'completed',
        errorReason: null,
        now: Date.now()
      })
      return { kind: 'ok' }
    }
    const reason = errors[0]?.message ?? pendingFiles[0]?.error ?? '部分文件未能下载完成。'
    const code = errors[0]?.code ?? 'DOWNLOAD_NETWORK'
    const completedAny = finalFiles.some((file) => file.status === 'completed')
    await this.write('downloadUpdateItemStatus', {
      platform: item.platform,
      workId: item.workId,
      status: completedAny ? 'partial' : 'failed',
      errorReason: reason,
      now: Date.now()
    })
    return { kind: 'error', reason, code }
  }

  private async downloadFile(
    download: ActiveDownload,
    accountId: string,
    file: DownloadFileInfo,
    spec: FileSpec,
    adapter: PlatformAdapter
  ): Promise<void> {
    const { signal } = download.controller
    let lastDbProgressAt = 0
    const partPath = `${file.filePath}.part`
    let existing = 0
    try {
      existing = (await fs.stat(partPath)).size
    } catch {
      existing = 0
    }
    download.progress.set(file.id, { loaded: existing, total: file.sizeBytes ?? null })
    signal.throwIfAborted()
    const headers = await awaitPreparation(adapter.mediaHeaders(accountId, spec.url), signal)
    const maxAttempts = 3
    let result
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (signal.aborted)
        throw new AppError('CANCELLED', '已暂停或停止。')
      try {
        result = await downloadToPart({
          url: spec.url,
          headers,
          partPath,
          signal,
          onProgress: (progress) => {
            download.progress.set(file.id, {
              loaded: progress.loaded,
              total: progress.total ?? file.sizeBytes ?? null
            })
            this.notify()
            const now = Date.now()
            if (now - lastDbProgressAt > 1200) {
              lastDbProgressAt = now
              void this.deps.db
                .call('downloadFileProgress', {
                  fileId: file.id,
                  downloadedBytes: progress.loaded,
                  sizeBytes: progress.total,
                  mimeType: spec.mimeType,
                  status: 'downloading'
                })
                .catch(() => undefined)
            }
          }
        })
        break
      } catch (error) {
        if (signal.aborted) throw error
        const failure = error instanceof AppError ? error : new AppError('DOWNLOAD_NETWORK', '文件下载失败。')
        if (failure.code === 'CANCELLED') throw failure
        if (failure.code === 'DOWNLOAD_IO' || /HTTP 4\d\d/.test(failure.message) || attempt + 1 === maxAttempts) {
          await this.write('downloadFileFailed', { fileId: file.id, error: failure.message })
          throw failure
        }
        await sleep(1200 * (attempt + 1), undefined, { signal })
      }
    }
    if (!result) throw new AppError('DOWNLOAD_NETWORK', '文件下载失败。')
    const ext = extensionForContentType(result.contentType, spec.defaultExt)
    const finalName = `${spec.baseName}.${ext}`
    const finalPath = join(dirname(file.filePath), finalName)
    try {
      await fs.rename(partPath, finalPath)
    } catch {
      const failure = new AppError('DOWNLOAD_IO', '无法保存下载文件，请检查文件占用与目录权限。')
      await this.write('downloadFileFailed', { fileId: file.id, error: failure.message })
      throw failure
    }
    download.progress.set(file.id, { loaded: result.bytes, total: result.bytes })
    await this.write('downloadFileComplete', {
      fileId: file.id,
      fileName: finalName,
      filePath: finalPath,
      mimeType: result.contentType ?? spec.mimeType,
      sizeBytes: result.bytes,
      now: Date.now()
    })
    this.notify()
  }
}
