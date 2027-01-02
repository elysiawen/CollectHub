import type { DatabaseSync } from 'node:sqlite'
import type {
  DownloadFileInfo,
  DownloadFolder,
  DownloadItemDetail,
  DownloadItemInfo,
  DownloadPage,
  DownloadTask,
  DownloadTaskItem,
  Filter,
  ItemRef,
  PlayerQueue,
  Query
} from '../../shared/contracts'
import { MAX_LIBRARY_YEAR, MAX_PLAYER_QUEUE, MIN_LIBRARY_YEAR } from '../../shared/contracts'
import { isAbsolute, join, relative as relativePath, resolve, sep } from 'node:path'
import { workRelativeDir } from '../../shared/libraryPaths'
import type { DownloadFileSpec, DownloadItemMetaInput, Inputs, WorkSeed } from './protocol'
import { AppError } from '../errors'

type Row = Record<string, any>

const publicationYear = "CAST(strftime('%Y',datetime(publishedAt,'unixepoch','localtime')) AS INTEGER)"
const publicationMonth = "CAST(strftime('%m',datetime(publishedAt,'unixepoch','localtime')) AS INTEGER)"
const validYear = `${publicationYear} BETWEEN ${MIN_LIBRARY_YEAR} AND ${MAX_LIBRARY_YEAR}`

const fileOrder = `CASE kind WHEN 'video' THEN 0 WHEN 'image' THEN 1 WHEN 'live' THEN 2 WHEN 'music' THEN 3 WHEN 'cover' THEN 4 ELSE 5 END`

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => '\\' + match)
}

function mapTask(row: Row): DownloadTask {
  return {
    id: String(row.id),
    accountId: String(row.accountId),
    platform: String(row.platform),
    source: row.source == null ? null : String(row.source),
    status: row.status,
    total: Number(row.total),
    pending: Number(row.pending),
    inflight: Number(row.inflight),
    success: Number(row.success),
    skipped: Number(row.skipped),
    failed: Number(row.failed),
    errorReason: row.errorReason == null ? null : String(row.errorReason),
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
    finishedAt: row.finishedAt == null ? null : Number(row.finishedAt)
  }
}

function mapTaskItem(row: Row): DownloadTaskItem {
  return {
    taskId: String(row.taskId),
    platform: String(row.platform),
    workId: String(row.workId),
    title: String(row.title ?? ''),
    coverUrl: row.coverUrl == null ? null : String(row.coverUrl),
    position: Number(row.position),
    status: row.status,
    reason: row.reason == null ? null : String(row.reason),
    errorCode: row.errorCode == null ? null : String(row.errorCode),
    updatedAt: Number(row.updatedAt)
  }
}

type PathResolver = (value: unknown) => string | null

function mapFile(row: Row, resolvePath?: PathResolver): DownloadFileInfo {
  const completed = row.status === 'completed'
  return {
    id: Number(row.id),
    platform: String(row.platform),
    workId: String(row.workId),
    kind: row.kind,
    indexNo: Number(row.indexNo),
    fileName: String(row.fileName),
    filePath: resolvePath ? (resolvePath(row.filePath) ?? '') : String(row.filePath),
    mimeType: row.mimeType == null ? null : String(row.mimeType),
    sizeBytes: row.sizeBytes == null ? null : Number(row.sizeBytes),
    downloadedBytes: Number(row.downloadedBytes ?? 0),
    width: row.width == null ? null : Number(row.width),
    height: row.height == null ? null : Number(row.height),
    status: row.status,
    error: row.error == null ? null : String(row.error),
    url: completed ? `collecthub://local/${row.id}` : null
  }
}

// local_files_key already orders each kind by indexNo. Look for an image only
// when there is no completed cover, without sorting every file in a gallery.
function firstFile(kind: 'cover' | 'image'): string {
  return `(SELECT f.id FROM local_files f WHERE f.platform=d.platform AND f.workId=d.workId
    AND f.kind='${kind}' AND f.status='completed' ORDER BY f.indexNo LIMIT 1)`
}

const localCoverFileSql = `COALESCE(${firstFile('cover')}, ${firstFile('image')})`

function mapItem(row: Row, resolveDir?: (row: Row) => string | null): DownloadItemInfo {
  const localCoverId = row.localCoverFileId
  return {
    platform: String(row.platform),
    workId: String(row.workId),
    title: String(row.title ?? ''),
    author: String(row.author ?? ''),
    authorId: String(row.authorId ?? ''),
    authorSecUid: row.authorSecUid == null ? null : String(row.authorSecUid),
    publishedAt: Number(row.publishedAt ?? 0),
    coverUrl: localCoverId != null ? `collecthub://local/${localCoverId}` : null,
    mediaType: row.mediaType === 'gallery' ? 'gallery' : 'video',
    isLive: !!row.isLive,
    durationMs: row.durationMs == null ? null : Number(row.durationMs),
    likeCount: row.likeCount == null ? null : Number(row.likeCount),
    commentCount: row.commentCount == null ? null : Number(row.commentCount),
    collectCount: row.collectCount == null ? null : Number(row.collectCount),
    shareCount: row.shareCount == null ? null : Number(row.shareCount),
    sourceUrl: row.sourceUrl == null ? null : String(row.sourceUrl),
    sourceAccountId: row.sourceAccountId == null ? null : String(row.sourceAccountId),
    sourceType: row.sourceType == null ? null : String(row.sourceType),
    status: row.status,
    dirPath: resolveDir ? resolveDir(row) : null,
    totalFiles: Number(row.totalFiles ?? 0),
    completedFiles: Number(row.completedFiles ?? 0),
    totalBytes: Number(row.totalBytes ?? 0),
    downloadedBytes: Number(row.downloadedBytes ?? 0),
    videoWidth: row.videoWidth == null ? null : Number(row.videoWidth),
    videoHeight: row.videoHeight == null ? null : Number(row.videoHeight),
    videoFps: row.videoFps == null ? null : Number(row.videoFps),
    videoBitrate: row.videoBitrate == null ? null : Number(row.videoBitrate),
    videoCodec: row.videoCodec == null ? null : String(row.videoCodec),
    qualityLabel: row.qualityLabel == null ? null : String(row.qualityLabel),
    errorReason: row.errorReason == null ? null : String(row.errorReason),
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
    completedAt: row.completedAt == null ? null : Number(row.completedAt)
  }
}

export class DownloadStore {
  private downloadRoot: string | null = null
  private yearCache?: { key: string; years: number[] }

  constructor(
    private readonly db: DatabaseSync,
    private readonly transaction: <T>(action: () => T) => T
  ) {}

  setDownloadRoot(root: string | null): void {
    const trimmed = root?.trim()
    this.downloadRoot = trimmed ? resolve(trimmed) : null
  }

  private storedPath(value: unknown): string | null {
    if (value == null) return null
    const raw = String(value)
    if (!raw) return null
    if (this.downloadRoot && isAbsolute(raw)) {
      const rel = relativePath(this.downloadRoot, resolve(raw))
      if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return rel.split(sep).join('/')
    }
    if (!isAbsolute(raw)) return raw.replace(/\\/g, '/').replace(/^\.\/+/, '')
    return raw
  }

  private absolutePath(value: unknown): string | null {
    if (value == null) return null
    const raw = String(value)
    if (!raw) return null
    if (isAbsolute(raw)) return raw
    if (!this.downloadRoot) return raw
    return join(this.downloadRoot, ...raw.split('/'))
  }

  private itemDirPath(row: Row): string | null {
    const relative = workRelativeDir(
      String(row.platform),
      row.authorId == null ? '' : String(row.authorId),
      String(row.workId)
    )
    return this.absolutePath(relative)
  }

  private task(taskId: string): DownloadTask {
    const row = this.db.prepare('SELECT * FROM download_tasks WHERE id=?').get(taskId)
    if (!row) throw new AppError('TASK_NOT_FOUND', '下载任务不存在或已清除。')
    return mapTask(row as Row)
  }

  createTask(input: {
    id: string
    accountId: string
    platform: string
    source: string | null
    items: { platform: string; workId: string; title?: string; coverUrl?: string | null }[]
    now: number
  }): DownloadTask {
    return this.transaction(() => {
      const seen = new Set<string>()
      const items: { platform: string; workId: string; title?: string; coverUrl?: string | null }[] = []
      for (const item of input.items) {
        const key = `${item.platform}:${item.workId}`
        if (seen.has(key)) continue
        seen.add(key)
        items.push(item)
      }
      if (!items.length) throw new AppError('INVALID_INPUT', '请选择要下载的作品。')
      this.db
        .prepare(
          `INSERT INTO download_tasks(id, accountId, platform, source, status, total, pending, inflight, success, skipped, failed, errorReason, createdAt, updatedAt, finishedAt)
           VALUES(?,?,?,?,'waiting',?,?,0,0,0,0,NULL,?,?,NULL)`
        )
        .run(input.id, input.accountId, input.platform, input.source, items.length, items.length, input.now, input.now)
      const insertItem = this.db.prepare(
        `INSERT INTO download_task_items(taskId, platform, workId, title, coverUrl, position, status, reason, errorCode, updatedAt)
         VALUES(?,?,?,?,?,?,'pending',NULL,NULL,?)`
      )
      items.forEach((item, index) => {
        insertItem.run(
          input.id,
          item.platform,
          item.workId,
          item.title ?? '',
          item.coverUrl ?? null,
          index + 1,
          input.now
        )
      })
      return this.task(input.id)
    })
  }

  tasks(): DownloadTask[] {
    return (this.db.prepare('SELECT * FROM download_tasks ORDER BY createdAt DESC, rowid DESC').all() as Row[]).map(mapTask)
  }

  getTask(taskId: string): DownloadTask | null {
    const row = this.db.prepare('SELECT * FROM download_tasks WHERE id=?').get(taskId) as Row | undefined
    return row ? mapTask(row) : null
  }

  taskItems(taskId: string): DownloadTaskItem[] {
    return (
      this.db.prepare('SELECT * FROM download_task_items WHERE taskId=? ORDER BY position').all(taskId) as Row[]
    ).map(mapTaskItem)
  }

  nextTask(): DownloadTask | null {
    const row = this.db
      .prepare(
        `SELECT * FROM download_tasks WHERE status IN ('waiting','running') AND (pending+inflight)>0
         ORDER BY createdAt ASC, rowid ASC LIMIT 1`
      )
      .get() as Row | undefined
    return row ? mapTask(row) : null
  }

  recoverTasks(now: number): void {
    this.transaction(() => {
      const interrupted = this.db.prepare(`SELECT id FROM download_tasks
        WHERE status IN ('running','waiting') OR inflight>0 OR (status='stopped' AND pending>0)
        UNION SELECT taskId FROM download_task_items WHERE status='inflight'`).all()
      this.db.prepare(`UPDATE download_tasks SET status='paused',
        errorReason='应用退出或中断；可继续已下载的进度。', updatedAt=?
        WHERE status IN ('waiting','running')`).run(now)
      this.db.exec(`UPDATE download_task_items SET status='stopped', reason='已停止。', errorCode='STOPPED'
        WHERE status IN ('pending','inflight') AND taskId IN (SELECT id FROM download_tasks WHERE status='stopped');
        UPDATE download_task_items SET status='pending' WHERE status='inflight';`)
      for (const row of interrupted) this.syncTask(String(row.id), now)
    })
  }

  claimNext(): { task: DownloadTask; item: DownloadTaskItem } | null {
    return this.transaction(() => {
      const tasks = this.db.prepare(`SELECT id FROM download_tasks
        WHERE status IN ('waiting','running') AND pending>0 ORDER BY createdAt, rowid`)
      // Keep the work reserved across tasks until its last file writer has closed.
      const next = this.db.prepare(`SELECT * FROM download_task_items i
        WHERE i.taskId=? AND i.status='pending' AND NOT EXISTS (
          SELECT 1 FROM download_task_items busy WHERE busy.status='inflight'
            AND busy.platform=i.platform AND busy.workId=i.workId
        ) ORDER BY i.position LIMIT 1`)
      for (const task of tasks.all()) {
        const id = String(task.id)
        const row = next.get(id) as Row | undefined
        if (!row) continue
        const item = this.taskItemStatus({ ...mapTaskItem(row), status: 'inflight', reason: null, errorCode: null })
        this.db.prepare(`UPDATE download_tasks SET status='running', pending=pending-1,
          inflight=inflight+1, updatedAt=? WHERE id=?`).run(item.updatedAt, id)
        return { task: this.task(item.taskId), item }
      }
      return null
    })
  }

  controlTask(input: Inputs['downloadControlTask']): DownloadTask {
    return this.transaction(() => {
      const { taskId, action } = input
      const task = this.task(taskId)
      const now = Date.now()
      if (action === 'pause') {
        if (task.status !== 'running' && task.status !== 'waiting')
          throw new AppError('INVALID_INPUT', '当前任务不在运行中，无需暂停。')
        return this.updateTask({ taskId, status: 'paused', errorReason: input.errorReason ?? null })
      }
      if (action === 'resume') {
        if (task.status === 'waiting') return task
        if (task.status !== 'paused')
          throw new AppError('INVALID_INPUT', '只有已暂停的任务可以继续。')
        return this.updateTask({ taskId, status: task.inflight ? 'running' : 'waiting', errorReason: null })
      }
      if (action === 'stop') {
        if (!['waiting', 'running', 'paused'].includes(task.status))
          throw new AppError('INVALID_INPUT', '任务已经结束。')
        this.db.prepare(`UPDATE download_task_items SET status='stopped', reason='已停止。',
          errorCode='STOPPED', updatedAt=? WHERE taskId=? AND status='pending'`).run(now, taskId)
        this.updateTask({ taskId, status: 'stopped', finishedAt: now, errorReason: null })
      } else {
        if (task.status !== 'partial' && task.status !== 'failed')
          throw new AppError('INVALID_INPUT', '当前任务没有可重试的失败条目。')
        this.db.prepare(`UPDATE download_task_items SET status='pending', reason=NULL,
          errorCode=NULL, updatedAt=? WHERE taskId=? AND status='failed'`).run(now, taskId)
        this.updateTask({ taskId, status: 'waiting', errorReason: null, finishedAt: null })
      }
      return this.syncTask(taskId, now)
    })
  }

  finishItem(input: Inputs['downloadFinishItem']): DownloadTask {
    return this.transaction(() => {
      const task = this.task(input.taskId)
      const stopped = task.status === 'stopped' && input.status === 'pending'
      const status = stopped ? 'stopped' : input.status
      const now = Date.now()
      const result = this.db.prepare(`UPDATE download_task_items SET status=?, reason=?, errorCode=?, updatedAt=?
        WHERE taskId=? AND platform=? AND workId=? AND status='inflight'`).run(
        status, stopped ? '已停止。' : input.reason, stopped ? 'STOPPED' : input.errorCode,
        now, task.id, input.platform, input.workId
      )
      if (!result.changes) return task
      if (task.inflight === 1 && !task.pending && status !== 'pending') return this.syncTask(task.id, now)
      this.db.prepare(`UPDATE download_tasks SET
        status=CASE WHEN inflight=1 AND status='running' THEN 'waiting' ELSE status END,
        inflight=inflight-1, pending=pending+?,
        success=success+?, skipped=skipped+?, failed=failed+?, updatedAt=? WHERE id=?`).run(
        Number(status === 'pending'), Number(status === 'completed'), Number(status === 'skipped'),
        Number(status === 'failed'), now, task.id
      )
      return this.task(task.id)
    })
  }

  updateTask(input: {
    taskId: string
    status?: DownloadTask['status']
    errorReason?: string | null
    finishedAt?: number | null
    expectStatus?: DownloadTask['status']
  }): DownloadTask {
    const task = this.task(input.taskId)
    const status = input.status ?? task.status
    const errorReason =
      input.errorReason === undefined ? task.errorReason : input.errorReason
    const finishedAt = input.finishedAt === undefined ? task.finishedAt : input.finishedAt
    if (input.expectStatus) {
      this.db
        .prepare(
          `UPDATE download_tasks SET status=?, errorReason=?, finishedAt=?, updatedAt=? WHERE id=? AND status=?`
        )
        .run(status, errorReason, finishedAt, Date.now(), input.taskId, input.expectStatus)
    } else {
      this.db
        .prepare(
          `UPDATE download_tasks SET status=?, errorReason=?, finishedAt=?, updatedAt=? WHERE id=?`
        )
        .run(status, errorReason, finishedAt, Date.now(), input.taskId)
    }
    return this.task(input.taskId)
  }

  taskItemStatus(input: {
    taskId: string
    platform: string
    workId: string
    status: DownloadTaskItem['status']
    reason?: string | null
    errorCode?: string | null
  }): DownloadTaskItem {
    this.db
      .prepare(
        `UPDATE download_task_items SET status=?, reason=?, errorCode=?, updatedAt=? WHERE taskId=? AND platform=? AND workId=?`
      )
      .run(
        input.status,
        input.reason ?? null,
        input.errorCode ?? null,
        Date.now(),
        input.taskId,
        input.platform,
        input.workId
      )
    const row = this.db
      .prepare('SELECT * FROM download_task_items WHERE taskId=? AND platform=? AND workId=?')
      .get(input.taskId, input.platform, input.workId) as Row | undefined
    if (!row) throw new AppError('TASK_NOT_FOUND', '下载条目不存在。')
    return mapTaskItem(row)
  }

  recalcTask(taskId: string, now: number): DownloadTask {
    return this.transaction(() => this.syncTask(taskId, now))
  }

  private syncTask(taskId: string, now: number): DownloadTask {
    const task = this.task(taskId)
    const counts = this.db
      .prepare(
        `SELECT count(*) AS total,
          COALESCE(sum(status='pending'),0) AS pending,
          COALESCE(sum(status='inflight'),0) AS inflight,
          COALESCE(sum(status='completed'),0) AS success,
          COALESCE(sum(status='skipped'),0) AS skipped,
          COALESCE(sum(status='failed'),0) AS failed,
          COALESCE(sum(status='stopped'),0) AS stopped
         FROM download_task_items WHERE taskId=?`
      )
      .get(taskId) as Row
    const pending = Number(counts.pending)
    const inflight = Number(counts.inflight)
    const success = Number(counts.success)
    const skipped = Number(counts.skipped)
    const failed = Number(counts.failed)
    let status = task.status
    let finishedAt = task.finishedAt
    let errorReason = task.errorReason
    if ((status === 'running' || status === 'paused') && pending + inflight === 0) {
      if (failed > 0) {
        status = success + skipped > 0 ? 'partial' : 'failed'
        errorReason = `${failed} 个作品下载失败，可重试失败项。`
      } else if (counts.stopped > 0) {
        status = 'stopped'
      } else {
        status = 'completed'
        errorReason = null
      }
      finishedAt = now
    }
    this.db
      .prepare(
        `UPDATE download_tasks SET status=?, total=?, pending=?, inflight=?, success=?, skipped=?, failed=?, errorReason=?, finishedAt=?, updatedAt=? WHERE id=?`
      )
      .run(
        status,
        Number(counts.total),
        pending,
        inflight,
        success,
        skipped,
        failed,
        errorReason,
        finishedAt,
        now,
        taskId
      )
    return this.task(taskId)
  }

  clearTasks(): null {
    this.db
      .prepare(`DELETE FROM download_tasks WHERE inflight=0 AND status IN ('completed','partial','failed','stopped')`)
      .run()
    return null
  }

  saveItemMeta(
    platform: string,
    workId: string,
    sourceAccountId: string,
    meta: DownloadItemMetaInput,
    now: number
  ): null {
    return this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO local_items(
            platform, workId, title, author, authorId, authorSecUid, publishedAt, coverUrl, mediaType, isLive, durationMs,
            likeCount, commentCount, collectCount, shareCount, sourceUrl, sourceAccountId, sourceType, status,
            videoWidth, videoHeight, videoFps, videoBitrate, videoCodec, qualityLabel, errorReason, createdAt, updatedAt, completedAt)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'downloading',?,?,?,?,?,?,NULL,?,?,NULL)
           ON CONFLICT(platform, workId) DO UPDATE SET
            title=excluded.title, author=excluded.author, authorId=excluded.authorId,
            authorSecUid=COALESCE(excluded.authorSecUid, local_items.authorSecUid), publishedAt=excluded.publishedAt,
            coverUrl=excluded.coverUrl, mediaType=excluded.mediaType, isLive=excluded.isLive, durationMs=excluded.durationMs,
            likeCount=excluded.likeCount, commentCount=excluded.commentCount, collectCount=excluded.collectCount, shareCount=excluded.shareCount,
            sourceUrl=excluded.sourceUrl, sourceAccountId=excluded.sourceAccountId, sourceType=excluded.sourceType,
            status='downloading',
            videoWidth=excluded.videoWidth, videoHeight=excluded.videoHeight, videoFps=excluded.videoFps,
            videoBitrate=excluded.videoBitrate, videoCodec=excluded.videoCodec, qualityLabel=excluded.qualityLabel,
            errorReason=NULL, updatedAt=excluded.updatedAt`
        )
        .run(
          platform,
          workId,
          meta.title,
          meta.author,
          meta.authorId,
          meta.authorSecUid,
          meta.publishedAt,
          meta.coverUrl,
          meta.mediaType,
          meta.isLive ? 1 : 0,
          meta.durationMs,
          meta.likeCount,
          meta.commentCount,
          meta.collectCount,
          meta.shareCount,
          meta.sourceUrl,
          sourceAccountId,
          meta.sourceType,
          meta.videoWidth,
          meta.videoHeight,
          meta.videoFps,
          meta.videoBitrate,
          meta.videoCodec,
          meta.qualityLabel,
          now,
          now
        )
      this.db.prepare('DELETE FROM local_work_tags WHERE platform=? AND workId=?').run(platform, workId)
      const insertTag = this.db.prepare('INSERT OR IGNORE INTO local_tags(name) VALUES(?)')
      const selectTag = this.db.prepare('SELECT id FROM local_tags WHERE name=?')
      const linkTag = this.db.prepare(
        'INSERT OR IGNORE INTO local_work_tags(platform, workId, tagId) VALUES(?,?,?)'
      )
      for (const tag of meta.tags.slice(0, 100)) {
        const name = tag.slice(0, 100)
        insertTag.run(name)
        const row = selectTag.get(name) as { id: number } | undefined
        if (row) linkTag.run(platform, workId, row.id)
      }
      return null
    })
  }

  ensureItem(
    platform: string,
    workId: string,
    sourceAccountId: string,
    sourceType: string | null,
    now: number,
    seed?: WorkSeed | null
  ): null {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO local_items(
          platform, workId, title, author, authorId, authorSecUid, publishedAt, coverUrl, mediaType, isLive, durationMs,
          likeCount, commentCount, collectCount, shareCount, sourceAccountId, sourceType, status, createdAt, updatedAt)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?)`
      )
      .run(
        platform,
        workId,
        seed?.title ?? '',
        seed?.author ?? '',
        seed?.authorId ?? '',
        seed?.authorSecUid ?? null,
        seed?.publishedAt ?? 0,
        seed?.coverUrl ?? null,
        seed?.mediaType === 'gallery' ? 'gallery' : 'video',
        seed?.isLive ? 1 : 0,
        seed?.durationMs ?? null,
        seed?.likeCount ?? null,
        seed?.commentCount ?? null,
        seed?.collectCount ?? null,
        seed?.shareCount ?? null,
        sourceAccountId,
        sourceType,
        now,
        now
      )
    return null
  }

  resetFile(fileId: number): null {
    this.db
      .prepare(
        `UPDATE local_files SET status='pending', downloadedBytes=0, completedAt=NULL, error=NULL WHERE id=?`
      )
      .run(fileId)
    return null
  }

  saveFiles(platform: string, workId: string, files: DownloadFileSpec[]): DownloadFileInfo[] {
    return this.transaction(() => {
      const existing = this.db
        .prepare('SELECT * FROM local_files WHERE platform=? AND workId=?')
        .all(platform, workId) as Row[]
      const keyOf = (kind: string, indexNo: number) => `${kind}:${indexNo}`
      const wanted = new Set(files.map((file) => keyOf(file.kind, file.indexNo)))
      for (const row of existing) {
        if (!wanted.has(keyOf(String(row.kind), Number(row.indexNo))))
          this.db.prepare('DELETE FROM local_files WHERE id=?').run(Number(row.id))
      }
      const byKey = new Map(existing.map((row) => [keyOf(String(row.kind), Number(row.indexNo)), row]))
      const now = Date.now()
      for (const file of files) {
        const row = byKey.get(keyOf(file.kind, file.indexNo))
        const filePath = this.storedPath(file.filePath) ?? file.filePath
        if (!row) {
          this.db
            .prepare(
              `INSERT INTO local_files(platform, workId, kind, indexNo, fileName, filePath, mimeType, sizeBytes, downloadedBytes, width, height, status, error, createdAt, completedAt)
               VALUES(?,?,?,?,?,?,?,?,0,?,?,'pending',NULL,?,NULL)`
            )
            .run(
              platform,
              workId,
              file.kind,
              file.indexNo,
              file.fileName,
              filePath,
              file.mimeType,
              file.sizeBytes,
              file.width,
              file.height,
              now
            )
          continue
        }
        if (row.status === 'completed') {
          // Completed files are the source of truth: keep their stored path and size.
          continue
        }
        const samePath = String(row.filePath) === filePath
        this.db
          .prepare(
            `UPDATE local_files SET fileName=?, filePath=?, mimeType=COALESCE(?, mimeType), sizeBytes=COALESCE(?, sizeBytes),
              width=?, height=?, status='pending', downloadedBytes=?, error=NULL, completedAt=NULL WHERE id=?`
          )
          .run(
            file.fileName,
            filePath,
            file.mimeType,
            file.sizeBytes,
            file.width,
            file.height,
            samePath ? Number(row.downloadedBytes ?? 0) : 0,
            Number(row.id)
          )
      }
      this.syncItemTotals(platform, workId, now)
      return this.filesByItem(platform, workId)
    })
  }

  private syncItemTotals(platform: string, workId: string, now: number): void {
    this.db
      .prepare(
        `UPDATE local_items SET
          totalFiles=(SELECT count(*) FROM local_files f WHERE f.platform=local_items.platform AND f.workId=local_items.workId),
          completedFiles=(SELECT count(*) FROM local_files f WHERE f.platform=local_items.platform AND f.workId=local_items.workId AND f.status='completed'),
          totalBytes=(SELECT COALESCE(sum(COALESCE(f.sizeBytes,0)),0) FROM local_files f WHERE f.platform=local_items.platform AND f.workId=local_items.workId),
          downloadedBytes=(SELECT COALESCE(sum(CASE WHEN f.status='completed' THEN COALESCE(f.sizeBytes, f.downloadedBytes, 0) ELSE f.downloadedBytes END),0) FROM local_files f WHERE f.platform=local_items.platform AND f.workId=local_items.workId),
          updatedAt=?
         WHERE platform=? AND workId=?`
      )
      .run(now, platform, workId)
  }

  filesByItem(platform: string, workId: string): DownloadFileInfo[] {
    return (
      this.db
        .prepare(`SELECT * FROM local_files WHERE platform=? AND workId=? ORDER BY ${fileOrder}, indexNo`)
        .all(platform, workId) as Row[]
    ).map((row) => mapFile(row, (value) => this.absolutePath(value)))
  }

  fileProgress(input: {
    fileId: number
    downloadedBytes: number
    sizeBytes?: number | null
    mimeType?: string | null
    status?: DownloadFileInfo['status']
    error?: string | null
  }): null {
    const row = this.db.prepare('SELECT platform, workId FROM local_files WHERE id=?').get(input.fileId) as
      | Row
      | undefined
    this.db
      .prepare(
        `UPDATE local_files SET downloadedBytes=?, sizeBytes=COALESCE(?, sizeBytes), mimeType=COALESCE(?, mimeType),
          status=COALESCE(?, status), error=COALESCE(?, error) WHERE id=?`
      )
      .run(
        input.downloadedBytes,
        input.sizeBytes ?? null,
        input.mimeType ?? null,
        input.status ?? null,
        input.error ?? null,
        input.fileId
      )
    if (row) this.syncItemTotals(String(row.platform), String(row.workId), Date.now())
    return null
  }

  fileComplete(input: {
    fileId: number
    fileName: string
    filePath: string
    mimeType: string | null
    sizeBytes: number
    now: number
  }): null {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT platform, workId FROM local_files WHERE id=?').get(input.fileId) as
        | Row
        | undefined
      if (!row) return null
      this.db
        .prepare(
          `UPDATE local_files SET fileName=?, filePath=?, mimeType=COALESCE(?, mimeType), sizeBytes=?, downloadedBytes=?,
            status='completed', error=NULL, completedAt=? WHERE id=?`
        )
        .run(
          input.fileName,
          this.storedPath(input.filePath) ?? input.filePath,
          input.mimeType,
          input.sizeBytes,
          input.sizeBytes,
          input.now,
          input.fileId
        )
      this.syncItemTotals(String(row.platform), String(row.workId), input.now)
      return null
    })
  }

  fileFailed(fileId: number, error: string): null {
    this.db.prepare(`UPDATE local_files SET status='failed', error=? WHERE id=?`).run(error.slice(0, 500), fileId)
    return null
  }

  updateItemStatus(input: {
    platform: string
    workId: string
    status: DownloadItemInfo['status']
    errorReason?: string | null
    now: number
  }): null {
    this.db
      .prepare(
        `UPDATE local_items SET status=?, errorReason=?, completedAt=CASE WHEN ?='completed' THEN ? ELSE completedAt END, updatedAt=? WHERE platform=? AND workId=?`
      )
      .run(
        input.status,
        input.errorReason ?? null,
        input.status,
        input.now,
        input.now,
        input.platform,
        input.workId
      )
    return null
  }

  item(platform: string, workId: string): DownloadItemInfo | null {
    const row = this.db
      .prepare(
        `SELECT d.*, ${localCoverFileSql} AS localCoverFileId FROM local_items d WHERE d.platform=? AND d.workId=?`
      )
      .get(platform, workId) as Row | undefined
    if (!row) return null
    const item = mapItem(row, (source) => this.itemDirPath(source))
    item.tags = (
      this.db
        .prepare(
          `SELECT t.name AS tag
           FROM local_work_tags wt
           JOIN local_tags t ON t.id = wt.tagId
           WHERE wt.platform=? AND wt.workId=?
           ORDER BY t.name`
        )
        .all(platform, workId) as Row[]
    ).map((tag) => String(tag.tag))
    item.folderIds = (
      this.db
        .prepare('SELECT folderId FROM local_members WHERE platform=? AND workId=? ORDER BY folderId')
        .all(platform, workId) as Row[]
    ).map((folder) => Number(folder.folderId))
    return item
  }

  itemDetail(platform: string, workId: string): DownloadItemDetail | null {
    const item = this.item(platform, workId)
    if (!item) return null
    return {
      item,
      files: this.filesByItem(platform, workId),
      progress: null,
      accountName: null
    }
  }

  downloadedOf(items: { platform: string; workId: string }[]): string[] {
    const statement = this.db.prepare(
      "SELECT 1 FROM local_items WHERE platform=? AND workId=? AND status='completed'"
    )
    return items
      .filter((item) => statement.get(item.platform, item.workId))
      .map((item) => `${item.platform}:${item.workId}`)
  }

  private publicationYears(clauses: string[], params: (string | number)[]): number[] {
    // Pagination, sort direction and the selected year/month don't affect the choices.
    // total_changes tracks this connection, data_version tracks other writers.
    const version = this.db
      .prepare('SELECT total_changes() AS changes, data_version FROM pragma_data_version')
      .get()
    const key = JSON.stringify([version, clauses, params])
    if (this.yearCache?.key === key) return this.yearCache.years
    const where = [...clauses, validYear].join(' AND ')
    const rows = this.db.prepare(
      `SELECT DISTINCT ${publicationYear} AS y FROM local_items d WHERE ${where} ORDER BY y DESC`
    ).all(...params)
    const years = rows.map((row) => Number(row.y))
    this.yearCache = { key, years }
    return years
  }

  private libraryFilter(input: Filter, includeYears: boolean) {
    const clauses: string[] = []
    const params: (string | number)[] = []
    if (input.folderId) {
      clauses.push(
        'EXISTS(SELECT 1 FROM local_members m WHERE m.platform=d.platform AND m.workId=d.workId AND m.folderId=?)'
      )
      params.push(input.folderId)
    }
    if (input.platform) {
      clauses.push('d.platform=?')
      params.push(input.platform)
    }
    if (input.accountId) {
      clauses.push('d.sourceAccountId=?')
      params.push(input.accountId)
    }
    if (input.search.trim()) {
      clauses.push("(d.title LIKE ? ESCAPE '\\' OR d.author LIKE ? ESCAPE '\\')")
      const like = `%${escapeLike(input.search.trim())}%`
      params.push(like, like)
    }
    if (input.authorId) {
      clauses.push('d.authorId=?')
      params.push(input.authorId)
    } else if (input.author) {
      clauses.push('d.author=?')
      params.push(input.author)
    }
    if (input.mediaType === 'video') clauses.push("d.mediaType='video'")
    if (input.mediaType === 'gallery') clauses.push("d.mediaType='gallery'")
    const years = includeYears ? this.publicationYears(clauses, params) : []
    if (input.year === 'unknown') clauses.push(`NOT (${validYear})`)
    else if (typeof input.year === 'number') {
      clauses.push(`${publicationYear}=?`)
      params.push(input.year)
    }
    if (input.month != null) {
      clauses.push(`${publicationMonth}=?`)
      params.push(input.month)
    }
    const time = input.sort === 'downloaded' ? 'COALESCE(d.completedAt, d.updatedAt)' : 'd.publishedAt'
    const ascending = input.sortDir === 'asc'
    const orderBy = (asc: boolean) => {
      const dir = asc ? 'ASC' : 'DESC'
      return `${time} ${dir}, d.workId ${dir}, d.platform ${dir}`
    }
    return { clauses, params, years, time, ascending, orderBy }
  }

  query(input: Query): DownloadPage {
    const { clauses, params, years, ascending, orderBy } = this.libraryFilter(input, true)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const total = Number(
      (this.db.prepare(`SELECT count(*) AS n FROM local_items d ${where}`).get(...params) as Row).n
    )
    const rows = this.db
      .prepare(
        `SELECT d.*, ${localCoverFileSql} AS localCoverFileId FROM local_items d ${where} ORDER BY ${orderBy(ascending)} LIMIT ? OFFSET ?`
      )
      .all(...params, input.limit, input.offset) as Row[]
    return {
      items: rows.map((row) => mapItem(row, (source) => this.itemDirPath(source))),
      total,
      years
    }
  }

  playerQueue(input: Filter, item: ItemRef): PlayerQueue | null {
    const { clauses, params, time, ascending, orderBy } = this.libraryFilter(input, false)
    // A finished soundtrack or archive alone cannot advance the player.
    clauses.push(`EXISTS (
      SELECT 1 FROM local_files f WHERE f.platform=d.platform AND f.workId=d.workId
        AND f.status='completed' AND f.kind IN ('video','image','live','cover')
    )`)
    const where = clauses.join(' AND ')
    const anchor = this.db.prepare(
      `SELECT ${time} AS sortTime FROM local_items d WHERE d.platform=? AND d.workId=? AND ${where}`
    ).get(item.platform, item.workId, ...params)
    if (!anchor) return null

    // Seek from the clicked work in both directions. Fill unused slots at either edge.
    const key = `(${time}, d.workId, d.platform)`
    const before = `${key} ${ascending ? '<' : '>'} (?, ?, ?)`
    const after = `${key} ${ascending ? '>=' : '<='} (?, ?, ?)`
    const bindings = [...params, Number(anchor.sortTime), item.workId, item.platform]
    const preceding = this.db.prepare(`
      SELECT count(*) AS n FROM (
        SELECT 1 FROM local_items d WHERE ${where} AND ${before}
        ORDER BY ${orderBy(!ascending)} LIMIT ?
      )`).get(...bindings, Math.floor(MAX_PLAYER_QUEUE / 2))
    const read = (condition: string, asc: boolean, limit: number) => this.db.prepare(`
      SELECT d.platform, d.workId, d.title, d.author, ${localCoverFileSql} AS coverId
      FROM local_items d WHERE ${where} AND ${condition}
      ORDER BY ${orderBy(asc)} LIMIT ?`).all(...bindings, limit)
    const following = read(after, ascending, MAX_PLAYER_QUEUE - Number(preceding?.n))
    const previous = read(before, !ascending, MAX_PLAYER_QUEUE - following.length)
    const entries = previous.reverse().concat(following).map((row) => ({
      platform: String(row.platform),
      workId: String(row.workId),
      title: String(row.title),
      author: String(row.author),
      coverUrl: row.coverId == null ? null : `collecthub://local/${row.coverId}`,
      accountId: null,
      local: true
    }))
    return { entries, startIndex: previous.length }
  }

  deleteItem(platform: string, workId: string): { dirPath: string | null; filePaths: string[] } {
    return this.transaction(() => {
      const row = this.db
        .prepare('SELECT platform, authorId, workId FROM local_items WHERE platform=? AND workId=?')
        .get(platform, workId) as Row | undefined
      const files = this.db
        .prepare('SELECT filePath FROM local_files WHERE platform=? AND workId=?')
        .all(platform, workId) as Row[]
      this.db.prepare('DELETE FROM local_files WHERE platform=? AND workId=?').run(platform, workId)
      this.db.prepare('DELETE FROM local_work_tags WHERE platform=? AND workId=?').run(platform, workId)
      this.db
        .prepare('DELETE FROM local_tags WHERE id NOT IN (SELECT DISTINCT tagId FROM local_work_tags)')
        .run()
      this.db.prepare('DELETE FROM local_members WHERE platform=? AND workId=?').run(platform, workId)
      this.db.prepare('DELETE FROM local_items WHERE platform=? AND workId=?').run(platform, workId)
      return {
        dirPath: row ? this.itemDirPath(row) : null,
        filePaths: files.map((file) => this.absolutePath(file.filePath) ?? String(file.filePath))
      }
    })
  }

  fileById(fileId: number): DownloadFileInfo | null {
    const row = this.db.prepare('SELECT * FROM local_files WHERE id=?').get(fileId) as Row | undefined
    return row ? mapFile(row, (value) => this.absolutePath(value)) : null
  }

  folders(workId?: string, platform?: string): DownloadFolder[] {
    const rows = this.db
      .prepare(
        `SELECT f.id, f.title,
          (SELECT count(*) FROM local_members m WHERE m.folderId=f.id) AS count,
          CASE WHEN ? <> '' THEN EXISTS(SELECT 1 FROM local_members x WHERE x.folderId=f.id AND x.platform=? AND x.workId=?) ELSE 0 END AS included
         FROM local_folders f ORDER BY f.title, f.id`
      )
      .all(workId ?? '', platform ?? '', workId ?? '') as Row[]
    return rows.map((row) => ({
      id: Number(row.id),
      title: String(row.title),
      count: Number(row.count),
      included: !!row.included
    }))
  }

  changeFolder(
    input:
      | { action: 'create'; name: string }
      | { action: 'rename'; folderId: number; name: string }
      | { action: 'delete'; folderId: number }
  ): null {
    const { action } = input
    if (action === 'delete') {
      const result = this.db.prepare('DELETE FROM local_folders WHERE id=?').run(input.folderId)
      if (!result.changes) throw new AppError('INVALID_INPUT', '分组已不存在，请刷新后重试。')
      return null
    }
    const existing = this.db.prepare('SELECT id FROM local_folders WHERE title=?').get(input.name) as Row | undefined
    if (action === 'create') {
      if (existing) throw new AppError('INVALID_INPUT', '已有同名分组。')
      this.db.prepare('INSERT INTO local_folders(title) VALUES(?)').run(input.name)
      return null
    }
    if (existing && Number(existing.id) !== input.folderId) throw new AppError('INVALID_INPUT', '已有同名分组。')
    const result = this.db.prepare('UPDATE local_folders SET title=? WHERE id=?').run(input.name, input.folderId)
    if (!result.changes) throw new AppError('INVALID_INPUT', '分组已不存在，请刷新后重试。')
    return null
  }

  addToFolder(input: {
    items: { platform: string; workId: string }[]
    folderIds: number[]
    newFolder?: string
  }): { count: number } {
    return this.transaction(() => {
      const seen = new Set<string>()
      const items = input.items.filter((item) => {
        const key = `${item.platform}:${item.workId}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      const folderIds = new Set(input.folderIds)
      if (input.newFolder) {
        this.db
          .prepare('INSERT INTO local_folders(title) VALUES(?) ON CONFLICT(title) DO NOTHING')
          .run(input.newFolder)
        const row = this.db.prepare('SELECT id FROM local_folders WHERE title=?').get(input.newFolder) as Row
        folderIds.add(Number(row.id))
      }
      if (!folderIds.size) throw new AppError('INVALID_INPUT', '请选择或新建一个分组。')
      const findItem = this.db.prepare('SELECT 1 FROM local_items WHERE platform=? AND workId=?')
      for (const item of items) {
        if (!findItem.get(item.platform, item.workId))
          throw new AppError('WORK_NOT_FOUND', '部分作品不在下载库中，请刷新后重试。')
      }
      const findFolder = this.db.prepare('SELECT 1 FROM local_folders WHERE id=?')
      for (const folderId of folderIds) {
        if (!findFolder.get(folderId)) throw new AppError('INVALID_INPUT', '分组已变化，请刷新后重试。')
      }
      const insert = this.db.prepare(
        'INSERT OR IGNORE INTO local_members(folderId, platform, workId) VALUES(?,?,?)'
      )
      for (const folderId of folderIds) {
        for (const item of items) insert.run(folderId, item.platform, item.workId)
      }
      return { count: items.length }
    })
  }

  deleteByAccountSource(accountId: string): {
    dirs: { workId: string; dirPath: string | null }[]
    filePaths: string[]
  } {
    return this.transaction(() => {
      const items = this.db
        .prepare('SELECT platform, authorId, workId FROM local_items WHERE sourceAccountId=?')
        .all(accountId) as Row[]
      const files = this.db
        .prepare(
          `SELECT f.filePath FROM local_files f
           JOIN local_items d ON d.platform=f.platform AND d.workId=f.workId
           WHERE d.sourceAccountId=?`
        )
        .all(accountId) as Row[]
      if (items.length) {
        const scope =
          '(platform, workId) IN (SELECT platform, workId FROM local_items WHERE sourceAccountId=?)'
        this.db.prepare(`DELETE FROM local_files WHERE ${scope}`).run(accountId)
        this.db.prepare(`DELETE FROM local_work_tags WHERE ${scope}`).run(accountId)
        this.db.prepare(`DELETE FROM local_members WHERE ${scope}`).run(accountId)
        this.db.prepare('DELETE FROM local_items WHERE sourceAccountId=?').run(accountId)
        this.db
          .prepare('DELETE FROM local_tags WHERE id NOT IN (SELECT DISTINCT tagId FROM local_work_tags)')
          .run()
      }
      this.db.prepare('DELETE FROM local_accounts WHERE accountId=?').run(accountId)
      return {
        dirs: items.map((row) => ({ workId: String(row.workId), dirPath: this.itemDirPath(row) })),
        filePaths: files.map((file) => this.absolutePath(file.filePath) ?? String(file.filePath))
      }
    })
  }

  removeFromFolder(input: {
    folderId: number
    items: { platform: string; workId: string }[]
  }): { removed: number } {
    return this.transaction(() => {
      const remove = this.db.prepare(
        'DELETE FROM local_members WHERE folderId=? AND platform=? AND workId=?'
      )
      let removed = 0
      for (const item of input.items) {
        const result = remove.run(input.folderId, item.platform, item.workId)
        removed += Number(result.changes)
      }
      return { removed }
    })
  }
}
