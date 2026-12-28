import { randomUUID } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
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
import { sleep } from './retry'

type TaskOutcome =
  | { kind: 'ok' }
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

export class DownloadManager {
  private loopRunning = false
  private loopPromise: Promise<void> | null = null
  private disposed = false
  private activeTaskId: string | null = null
  private controlIntent: 'pause' | 'stop' | null = null
  private itemAbort: AbortController | null = null
  private progress = new Map<number, FileProgress>()
  private summary: DownloadProgressSummary | null = null
  private baseBytes = { done: 0, total: 0 }
  private counts = { total: 0, done: 0, failed: 0 }
  private lastDbProgressAt = new Map<number, number>()
  private lastNotifyAt = 0

  constructor(
    private readonly deps: {
      db: Database
      changed: () => void
      libraryChanged: () => void
      getDownloadRoot: () => string | null
      getContentPrefs: () => DownloadContentPreferences
      onAuthRequired: (accountId: string, kind: 'login' | 'verification') => void
    }
  ) {}

  currentSummary(taskId: string | null): DownloadProgressSummary | null {
    if (!this.summary || !taskId || this.summary.taskId !== taskId) return null
    return this.summary
  }

  wake(): void {
    if (this.disposed || this.loopRunning) return
    this.loopRunning = true
    this.loopPromise = this.loop()
      .catch((error) =>
        console.error('[CollectHub] download loop failed:', error instanceof Error ? error.message : error)
      )
      .finally(() => {
        this.loopRunning = false
        this.loopPromise = null
      })
  }

  async shutdown(): Promise<void> {
    this.disposed = true
    this.controlIntent = 'stop'
    this.itemAbort?.abort()
    await this.loopPromise?.catch(() => undefined)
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
    this.deps.changed()
    return task
  }

  async control(input: {
    taskId: string
    action: 'pause' | 'resume' | 'stop' | 'retry'
  }): Promise<DownloadTask> {
    const task = await this.deps.db.call('downloadTask', { taskId: input.taskId })
    if (!task) throw new AppError('TASK_NOT_FOUND', '下载任务不存在或已清除。')
    if (input.action === 'pause') {
      if (task.status !== 'running' && task.status !== 'waiting')
        throw new AppError('INVALID_INPUT', '当前任务不在运行中，无需暂停。')
      const updated = await this.deps.db.call('downloadUpdateTask', {
        taskId: task.id,
        status: 'paused',
        errorReason: null
      })
      if (this.activeTaskId === task.id) {
        this.controlIntent = this.controlIntent ?? 'pause'
        this.itemAbort?.abort()
      }
      this.deps.changed()
      return updated
    }
    if (input.action === 'stop') {
      if (['completed', 'partial', 'failed', 'stopped'].includes(task.status))
        throw new AppError('INVALID_INPUT', '任务已经结束。')
      const updated = await this.deps.db.call('downloadUpdateTask', {
        taskId: task.id,
        status: 'stopped',
        finishedAt: Date.now()
      })
      const items = await this.deps.db.call('downloadTaskItems', { taskId: task.id })
      for (const item of items) {
        if (item.status === 'pending' || item.status === 'inflight') {
          await this.deps.db.call('downloadTaskItemStatus', {
            taskId: task.id,
            platform: item.platform,
            workId: item.workId,
            status: 'stopped',
            reason: '已停止。',
            errorCode: 'STOPPED'
          })
          const itemRecord = await this.deps.db.call('downloadItem', {
            platform: item.platform,
            workId: item.workId
          })
          if (itemRecord && (itemRecord.status === 'queued' || itemRecord.status === 'downloading'))
            await this.deps.db.call('downloadUpdateItemStatus', {
              platform: item.platform,
              workId: item.workId,
              status: 'stopped',
              errorReason: null,
              now: Date.now()
            })
        }
      }
      if (this.activeTaskId === task.id) {
        this.controlIntent = 'stop'
        this.itemAbort?.abort()
      }
      await this.deps.db.call('downloadRecalcTask', { taskId: task.id, now: Date.now() })
      this.deps.changed()
      return (await this.deps.db.call('downloadTask', { taskId: task.id })) ?? updated
    }
    if (input.action === 'resume') {
      if (task.status === 'paused') {
        const updated = await this.deps.db.call('downloadUpdateTask', {
          taskId: task.id,
          status: 'running',
          errorReason: null
        })
        this.wake()
        this.deps.changed()
        return updated
      }
      if (task.status === 'waiting') {
        this.wake()
        return task
      }
      throw new AppError('INVALID_INPUT', '只有已暂停的任务可以继续。')
    }
    if (task.status === 'partial' || task.status === 'failed') {
      const items = await this.deps.db.call('downloadTaskItems', { taskId: task.id })
      for (const item of items) {
        if (item.status === 'failed')
          await this.deps.db.call('downloadTaskItemStatus', {
            taskId: task.id,
            platform: item.platform,
            workId: item.workId,
            status: 'pending',
            reason: null,
            errorCode: null
          })
      }
      await this.deps.db.call('downloadUpdateTask', {
        taskId: task.id,
        status: 'waiting',
        errorReason: null,
        finishedAt: null
      })
      await this.deps.db.call('downloadRecalcTask', { taskId: task.id, now: Date.now() })
      this.wake()
      this.deps.changed()
      return (await this.deps.db.call('downloadTask', { taskId: task.id })) ?? task
    }
    throw new AppError('INVALID_INPUT', '当前任务没有可重试的失败条目。')
  }

  private notify(): void {
    const now = Date.now()
    if (now - this.lastNotifyAt < 250) return
    this.lastNotifyAt = now
    this.deps.changed()
  }

  private async syncCounts(taskId: string): Promise<void> {
    const task = await this.deps.db.call('downloadTask', { taskId })
    if (!task) return
    this.counts = { total: task.total, done: task.success + task.skipped, failed: task.failed }
    this.recomputeSummary(taskId)
  }

  private recomputeSummary(taskId: string): void {
    let done = this.baseBytes.done
    let total = this.baseBytes.total
    for (const prog of this.progress.values()) {
      done += prog.loaded
      if (prog.total != null) total += prog.total
      else total += prog.loaded
    }
    this.summary = {
      taskId,
      itemsTotal: this.counts.total,
      itemsDone: this.counts.done,
      itemsFailed: this.counts.failed,
      bytesDone: done,
      bytesTotal: Math.max(total, done)
    }
  }

  private async loop(): Promise<void> {
    try {
      while (!this.disposed) {
        const task = await this.deps.db.call('downloadNextTask', undefined)
        if (!task) {
          this.activeTaskId = null
          this.summary = null
          this.deps.changed()
          break
        }
        this.activeTaskId = task.id
        if (task.status === 'paused') {
          this.deps.changed()
          break
        }
        if (task.status === 'waiting') {
          const promoted = await this.deps.db.call('downloadUpdateTask', {
            taskId: task.id,
            status: 'running',
            expectStatus: 'waiting'
          })
          if (promoted.status !== 'running') continue
          await this.prepareTask(task.id)
          this.deps.changed()
          continue
        }
        this.controlIntent = null
        const items = await this.deps.db.call('downloadTaskItems', { taskId: task.id })
        const next = items.find((item) => item.status === 'pending')
        if (!next) {
          const fresh = await this.deps.db.call('downloadTask', { taskId: task.id })
          if (fresh && fresh.status === 'running')
            await this.deps.db.call('downloadRecalcTask', { taskId: task.id, now: Date.now() })
          this.summary = null
          this.deps.changed()
          continue
        }
        await this.deps.db.call('downloadTaskItemStatus', {
          taskId: task.id,
          platform: next.platform,
          workId: next.workId,
          status: 'inflight',
          reason: null,
          errorCode: null
        })
        await this.syncCounts(task.id)
        this.deps.changed()
        this.progress.clear()
        this.baseBytes = { done: 0, total: 0 }
        const outcome = await this.processItem(task, next)
        this.progress.clear()
        this.itemAbort = null
        this.deps.libraryChanged()
        if (this.disposed) break
        if (outcome.kind === 'stopped') {
          const intent = this.controlIntent
          this.controlIntent = null
          if (intent === 'stop') {
            await this.deps.db.call('downloadTaskItemStatus', {
              taskId: task.id,
              platform: next.platform,
              workId: next.workId,
              status: 'stopped',
              reason: '已停止。',
              errorCode: 'STOPPED'
            })
            await this.deps.db.call('downloadUpdateItemStatus', {
              platform: next.platform,
              workId: next.workId,
              status: 'stopped',
              errorReason: null,
              now: Date.now()
            })
          } else {
            await this.deps.db.call('downloadTaskItemStatus', {
              taskId: task.id,
              platform: next.platform,
              workId: next.workId,
              status: 'pending',
              reason: null,
              errorCode: null
            })
            await this.deps.db.call('downloadUpdateItemStatus', {
              platform: next.platform,
              workId: next.workId,
              status: 'stopped',
              errorReason: null,
              now: Date.now()
            })
          }
          await this.deps.db.call('downloadRecalcTask', { taskId: task.id, now: Date.now() })
          this.summary = null
          this.deps.changed()
          continue
        }
        if (outcome.kind === 'needsAuth') {
          await this.deps.db.call('downloadTaskItemStatus', {
            taskId: task.id,
            platform: next.platform,
            workId: next.workId,
            status: 'pending',
            reason: outcome.reason,
            errorCode: outcome.code
          })
          await this.deps.db.call('downloadRecalcTask', { taskId: task.id, now: Date.now() })
          await this.deps.db.call('downloadUpdateTask', {
            taskId: task.id,
            status: 'paused',
            errorReason: '需要登录或完成验证后继续下载。'
          })
          this.summary = null
          this.deps.changed()
          this.deps.onAuthRequired(
            outcome.accountId,
            outcome.code === 'VERIFICATION_REQUIRED' ? 'verification' : 'login'
          )
          break
        }
        await this.deps.db.call('downloadTaskItemStatus', {
          taskId: task.id,
          platform: next.platform,
          workId: next.workId,
          status: outcome.kind === 'ok' ? 'completed' : 'failed',
          reason: outcome.kind === 'error' ? outcome.reason : null,
          errorCode: outcome.kind === 'error' ? outcome.code : null
        })
        await this.deps.db.call('downloadRecalcTask', { taskId: task.id, now: Date.now() })
        this.summary = null
        this.deps.changed()
      }
    } finally {
      this.activeTaskId = null
      this.itemAbort = null
      this.summary = null
    }
  }

  private async prepareTask(taskId: string): Promise<void> {
    const items = await this.deps.db.call('downloadTaskItems', { taskId })
    for (const item of items) {
      if (item.status !== 'pending') continue
      try {
        const detail = await this.deps.db.call('downloadItemDetail', {
          platform: item.platform,
          workId: item.workId
        })
        if (
          detail &&
          detail.item.status === 'completed' &&
          detail.files.length > 0 &&
          detail.files.every(
            (file) => file.status === 'completed' && !!file.filePath && existsSync(file.filePath)
          )
        )
          await this.deps.db.call('downloadTaskItemStatus', {
            taskId,
            platform: item.platform,
            workId: item.workId,
            status: 'skipped',
            reason: '已下载，自动跳过。',
            errorCode: null
          })
      } catch {
        /* keep pending; processItem reports the concrete failure */
      }
    }
    await this.deps.db.call('downloadRecalcTask', { taskId, now: Date.now() })
  }

  private async failItem(item: DownloadTaskItem, error: unknown): Promise<TaskOutcome> {
    const failure =
      error instanceof AppError ? error : new AppError('INTERNAL_ERROR', '下载过程中发生错误。')
    await this.deps.db
      .call('downloadUpdateItemStatus', {
        platform: item.platform,
        workId: item.workId,
        status: 'failed',
        errorReason: failure.message,
        now: Date.now()
      })
      .catch(() => undefined)
    return { kind: 'error', reason: failure.message, code: failure.code }
  }

  private async processItem(task: DownloadTask, item: DownloadTaskItem): Promise<TaskOutcome> {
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
    await this.deps.db.call('downloadEnsureItem', {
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
    this.itemAbort = new AbortController()
    const signal = this.itemAbort.signal
    if (this.controlIntent) return { kind: 'stopped' }

    let plan
    try {
      plan = await adapter.buildDownloadPlan(
        accountId,
        item.workId,
        this.deps.getContentPrefs()
      )
    } catch (error) {
      if (this.controlIntent) return { kind: 'stopped' }
      if (
        error instanceof AppError &&
        (error.code === 'AUTH_REQUIRED' || error.code === 'VERIFICATION_REQUIRED')
      )
        return { kind: 'needsAuth', reason: error.message, code: error.code, accountId }
      return this.failItem(item, error)
    }
    if (this.controlIntent) return { kind: 'stopped' }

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
      await this.deps.db.call('downloadSaveItemMeta', {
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
      files = await this.deps.db.call('downloadSaveFiles', {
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

    this.baseBytes = { done: 0, total: 0 }
    for (const file of files) {
      if (file.status === 'completed') {
        const size = file.sizeBytes ?? file.downloadedBytes
        this.baseBytes.done += size
        this.baseBytes.total += size
      }
    }
    const specMap = new Map(specs.map((spec) => [`${spec.kind}:${spec.indexNo}`, spec]))
    const queue = files.filter((file) => file.status !== 'completed')
    const errors: AppError[] = []
    const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length) {
        if (this.controlIntent || signal.aborted) return
        const file = queue.shift()!
        const spec = specMap.get(`${file.kind}:${file.indexNo}`)
        if (!spec) {
          const failure = new AppError('DOWNLOAD_EMPTY', '下载计划已变化，未找到对应文件。')
          errors.push(failure)
          await this.deps.db.call('downloadFileFailed', { fileId: file.id, error: failure.message })
          continue
        }
        try {
          await this.downloadFile(task, accountId, file, spec, adapter, signal)
        } catch (error) {
          if (this.controlIntent || signal.aborted) return
          if (error instanceof AppError && error.code === 'CANCELLED') return
          errors.push(error instanceof AppError ? error : new AppError('DOWNLOAD_NETWORK', '文件下载失败。'))
        }
      }
    })
    await Promise.all(workers)
    if (this.controlIntent) return { kind: 'stopped' }

    const finalFiles = await this.deps.db.call('downloadFilesByItem', {
      platform: item.platform,
      workId: item.workId
    })
    const pendingFiles = finalFiles.filter((file) => file.status !== 'completed')
    if (!pendingFiles.length) {
      await this.deps.db.call('downloadUpdateItemStatus', {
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
    await this.deps.db.call('downloadUpdateItemStatus', {
      platform: item.platform,
      workId: item.workId,
      status: completedAny ? 'partial' : 'failed',
      errorReason: reason,
      now: Date.now()
    })
    return { kind: 'error', reason, code }
  }

  private async downloadFile(
    task: DownloadTask,
    accountId: string,
    file: DownloadFileInfo,
    spec: FileSpec,
    adapter: PlatformAdapter,
    signal: AbortSignal
  ): Promise<void> {
    const partPath = `${file.filePath}.part`
    let existing = 0
    try {
      existing = (await fs.stat(partPath)).size
    } catch {
      existing = 0
    }
    this.progress.set(file.id, { loaded: existing, total: file.sizeBytes ?? null })
    this.recomputeSummary(task.id)
    const headers = await adapter.mediaHeaders(accountId, spec.url)
    const maxAttempts = 3
    let lastError: AppError | null = null
    let contentType: string | null = spec.mimeType ?? null
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (this.controlIntent || signal.aborted)
        throw new AppError('CANCELLED', '已暂停或停止。')
      try {
        const result = await downloadToPart({
          url: spec.url,
          headers,
          partPath,
          signal,
          onProgress: (progress) => {
            this.progress.set(file.id, {
              loaded: progress.loaded,
              total: progress.total ?? file.sizeBytes ?? null
            })
            this.recomputeSummary(task.id)
            this.notify()
            const now = Date.now()
            const last = this.lastDbProgressAt.get(file.id) ?? 0
            if (now - last > 1200) {
              this.lastDbProgressAt.set(file.id, now)
              void this.deps.db
                .call('downloadFileProgress', {
                  fileId: file.id,
                  downloadedBytes: progress.loaded,
                  sizeBytes: progress.total,
                  mimeType: contentType,
                  status: 'downloading'
                })
                .catch(() => undefined)
            }
          }
        })
        contentType = result.contentType ?? spec.mimeType
        const ext = extensionForContentType(result.contentType, spec.defaultExt)
        const finalName = `${spec.baseName}.${ext}`
        const finalPath = join(dirname(file.filePath), finalName)
        if (finalPath !== partPath) {
          try {
            await fs.rename(partPath, finalPath)
          } catch {
            await fs.unlink(finalPath).catch(() => undefined)
            try {
              await fs.rename(partPath, finalPath)
            } catch {
              await fs.copyFile(partPath, finalPath)
              await fs.unlink(partPath).catch(() => undefined)
            }
          }
        }
        const size = result.bytes
        this.progress.delete(file.id)
        this.baseBytes.done += size
        this.baseBytes.total += size
        await this.deps.db.call('downloadFileComplete', {
          fileId: file.id,
          fileName: finalName,
          filePath: finalPath,
          mimeType: result.contentType ?? spec.mimeType,
          sizeBytes: size,
          now: Date.now()
        })
        this.recomputeSummary(task.id)
        this.notify()
        return
      } catch (error) {
        const failure =
          error instanceof AppError ? error : new AppError('DOWNLOAD_NETWORK', '文件下载失败。')
        if (failure.code === 'CANCELLED' || this.controlIntent || signal.aborted)
          throw new AppError('CANCELLED', '已暂停或停止。')
        lastError = failure
        if (failure.code === 'DOWNLOAD_IO' || /HTTP 4\d\d/.test(failure.message)) break
        if (attempt + 1 < maxAttempts) await sleep(1200 * (attempt + 1))
      }
    }
    this.progress.delete(file.id)
    this.recomputeSummary(task.id)
    const message = lastError?.message ?? '文件下载失败。'
    await this.deps.db.call('downloadFileFailed', { fileId: file.id, error: message })
    throw new AppError(lastError?.code ?? 'DOWNLOAD_NETWORK', message)
  }
}
