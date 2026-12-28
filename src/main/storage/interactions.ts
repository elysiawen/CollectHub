import type { DatabaseSync } from 'node:sqlite'
import type {
  InteractionAction,
  InteractionTask,
  InteractionTaskItem
} from '../../shared/contracts'
import { AppError } from '../errors'

type Row = Record<string, any>

function mapTask(row: Row): InteractionTask {
  return {
    id: String(row.id),
    accountId: String(row.accountId),
    platform: String(row.platform),
    action: row.action === 'unlike' ? 'unlike' : 'unfavorite',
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

function mapTaskItem(row: Row): InteractionTaskItem {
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

export class InteractionTaskStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly transaction: <T>(action: () => T) => T
  ) {}

  private task(taskId: string): InteractionTask {
    const row = this.db.prepare('SELECT * FROM interaction_tasks WHERE id=?').get(taskId)
    if (!row) throw new AppError('TASK_NOT_FOUND', '取消任务不存在或已清除。')
    return mapTask(row as Row)
  }

  createTask(input: {
    id: string
    accountId: string
    platform: string
    action: InteractionAction
    source: string | null
    items: { platform: string; workId: string; title?: string; coverUrl?: string | null }[]
    now: number
  }): InteractionTask {
    return this.transaction(() => {
      const seen = new Set<string>()
      const items: { platform: string; workId: string; title?: string; coverUrl?: string | null }[] = []
      for (const item of input.items) {
        const key = `${item.platform}:${item.workId}`
        if (seen.has(key)) continue
        seen.add(key)
        items.push(item)
      }
      if (!items.length) throw new AppError('INVALID_INPUT', '请选择要取消的作品。')
      this.db
        .prepare(
          `INSERT INTO interaction_tasks(id, accountId, platform, action, source, status, total, pending, inflight, success, skipped, failed, errorReason, createdAt, updatedAt, finishedAt)
           VALUES(?,?,?,?,?,'waiting',?,?,0,0,0,0,NULL,?,?,NULL)`
        )
        .run(
          input.id,
          input.accountId,
          input.platform,
          input.action,
          input.source,
          items.length,
          items.length,
          input.now,
          input.now
        )
      const insertItem = this.db.prepare(
        `INSERT INTO interaction_task_items(taskId, platform, workId, title, coverUrl, position, status, reason, errorCode, updatedAt)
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

  tasks(): InteractionTask[] {
    return (
      this.db
        .prepare('SELECT * FROM interaction_tasks ORDER BY createdAt DESC, rowid DESC')
        .all() as Row[]
    ).map(mapTask)
  }

  getTask(taskId: string): InteractionTask | null {
    const row = this.db
      .prepare('SELECT * FROM interaction_tasks WHERE id=?')
      .get(taskId) as Row | undefined
    return row ? mapTask(row) : null
  }

  taskItems(taskId: string): InteractionTaskItem[] {
    return (
      this.db
        .prepare('SELECT * FROM interaction_task_items WHERE taskId=? ORDER BY position')
        .all(taskId) as Row[]
    ).map(mapTaskItem)
  }

  nextTask(): InteractionTask | null {
    const row = this.db
      .prepare(
        `SELECT * FROM interaction_tasks WHERE status IN ('waiting','running') AND (pending+inflight)>0
         ORDER BY createdAt ASC, rowid ASC LIMIT 1`
      )
      .get() as Row | undefined
    return row ? mapTask(row) : null
  }

  updateTask(input: {
    taskId: string
    status?: InteractionTask['status']
    errorReason?: string | null
    finishedAt?: number | null
    expectStatus?: InteractionTask['status']
  }): InteractionTask {
    const task = this.task(input.taskId)
    const status = input.status ?? task.status
    const errorReason =
      input.errorReason === undefined ? task.errorReason : input.errorReason
    const finishedAt = input.finishedAt === undefined ? task.finishedAt : input.finishedAt
    if (input.expectStatus) {
      this.db
        .prepare(
          `UPDATE interaction_tasks SET status=?, errorReason=?, finishedAt=?, updatedAt=? WHERE id=? AND status=?`
        )
        .run(status, errorReason, finishedAt, Date.now(), input.taskId, input.expectStatus)
    } else {
      this.db
        .prepare(
          `UPDATE interaction_tasks SET status=?, errorReason=?, finishedAt=?, updatedAt=? WHERE id=?`
        )
        .run(status, errorReason, finishedAt, Date.now(), input.taskId)
    }
    return this.task(input.taskId)
  }

  taskItemStatus(input: {
    taskId: string
    platform: string
    workId: string
    status: InteractionTaskItem['status']
    reason?: string | null
    errorCode?: string | null
  }): InteractionTaskItem {
    this.db
      .prepare(
        `UPDATE interaction_task_items SET status=?, reason=?, errorCode=?, updatedAt=? WHERE taskId=? AND platform=? AND workId=?`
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
      .prepare(
        'SELECT * FROM interaction_task_items WHERE taskId=? AND platform=? AND workId=?'
      )
      .get(input.taskId, input.platform, input.workId) as Row | undefined
    if (!row) throw new AppError('TASK_NOT_FOUND', '取消任务条目不存在。')
    return mapTaskItem(row)
  }

  recalcTask(taskId: string, now: number): InteractionTask {
    return this.transaction(() => {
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
           FROM interaction_task_items WHERE taskId=?`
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
      if (status === 'running' && pending + inflight === 0) {
        if (failed > 0) {
          status = success + skipped > 0 ? 'partial' : 'failed'
          errorReason = `${failed} 个作品取消失败，可重试失败项。`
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
          `UPDATE interaction_tasks SET status=?, total=?, pending=?, inflight=?, success=?, skipped=?, failed=?, errorReason=?, finishedAt=?, updatedAt=? WHERE id=?`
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
    })
  }

  clearTasks(): null {
    this.db
      .prepare(
        `DELETE FROM interaction_tasks WHERE status IN ('completed','partial','failed','stopped')`
      )
      .run()
    return null
  }
}
