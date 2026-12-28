import { randomUUID } from 'node:crypto'
import type { CollectionTask } from '../../shared/contracts'
import { AppError } from '../errors'
import type { PlatformAdapter } from '../platforms/types'
import type { Database } from '../storage/client'
import { sleep, withRetry } from './retry'

interface ActiveRun {
  taskId: string
  generation: number
}

export class CollectionService {
  private readonly active = new Map<string, ActiveRun>()
  private generation = 0

  constructor(
    private readonly deps: {
      adapter: PlatformAdapter
      db: Database
      changed: () => void
      onAuthRequired: (accountId: string, kind: 'login' | 'verification') => void
    }
  ) {}

  async start(accountId: string, mode: 'new' | 'full'): Promise<CollectionTask> {
    const account = await this.deps.db.call('account', { accountId })
    if (!account.remoteId)
      throw new AppError('AUTH_REQUIRED', '请先登录该账号，再采集喜欢列表。')
    const task = await this.deps.db.call('collectionCreate', {
      accountId,
      id: randomUUID(),
      mode
    })
    if (task.status === 'running' && this.active.get(accountId)?.taskId !== task.id)
      this.launch(accountId, task.id)
    this.deps.changed()
    return task
  }

  async control(
    accountId: string,
    taskId: string,
    action: 'pause' | 'resume' | 'stop'
  ): Promise<CollectionTask | null> {
    const task = await this.deps.db.call('collection', { accountId })
    if (!task || task.id !== taskId)
      throw new AppError('TASK_NOT_FOUND', '采集任务不存在或已被替换。')
    if (action === 'resume') return this.start(accountId, 'full')
    if (action === 'stop') {
      if (this.active.has(accountId)) {
        this.active.delete(accountId)
        this.deps.adapter.cancel(accountId)
      }
      await this.deps.db.call('collectionAbort', { accountId, taskId })
      this.deps.changed()
      return null
    }
    const updated = await this.deps.db.call('collectionUpdate', {
      accountId,
      taskId,
      status: 'paused',
      reason: '已手动暂停，进度已保存。',
      errorCode: null
    })
    if (this.active.has(accountId)) {
      this.active.delete(accountId)
      this.deps.adapter.cancel(accountId)
    }
    this.deps.changed()
    return updated
  }

  private launch(accountId: string, taskId: string): void {
    this.generation += 1
    const generation = this.generation
    this.active.set(accountId, { taskId, generation })
    void this.run(accountId, taskId, generation)
    this.deps.changed()
  }

  private isActive(accountId: string, taskId: string, generation: number): boolean {
    const active = this.active.get(accountId)
    return active?.taskId === taskId && active.generation === generation
  }

  private async run(accountId: string, taskId: string, generation: number): Promise<void> {
    const isActive = () => this.isActive(accountId, taskId, generation)
    try {
      while (isActive()) {
        const task = await this.deps.db.call('collection', { accountId })
        if (!task || task.id !== taskId || task.status !== 'running') break
        const account = await this.deps.db.call('account', { accountId })
        if (!account.remoteId) throw new AppError('AUTH_REQUIRED', '请先登录该账号。')
        const anchor = task.cursor
        const page = await withRetry(
          () => this.deps.adapter.fetchLikesPage(accountId, account.remoteId!, anchor),
          isActive
        )
        if (!isActive()) break
        const saved = await this.deps.db.call('saveCollectionPage', {
          accountId,
          taskId,
          remoteId: account.remoteId,
          checkpointCursor: anchor,
          requestCursor: anchor,
          traversedCursors: [anchor],
          items: page.items,
          cursor: page.cursor,
          hasMore: page.hasMore
        })
        this.deps.changed()
        if (saved.status !== 'running') break
        await sleep(450 + Math.floor(Math.random() * 450))
      }
    } catch (error) {
      if (isActive()) await this.fail(accountId, taskId, error)
    } finally {
      if (this.active.get(accountId)?.generation === generation) {
        this.active.delete(accountId)
        this.deps.changed()
      }
    }
  }

  cancel(): void {
    if (!this.active.size) return
    this.active.clear()
    this.deps.adapter.cancel()
  }

  cancelAccount(accountId: string): void {
    if (!this.active.has(accountId)) return
    this.active.delete(accountId)
    this.deps.adapter.cancel(accountId)
  }

  private async fail(accountId: string, taskId: string, error: unknown): Promise<void> {
    const failure =
      error instanceof AppError
        ? error
        : new AppError('INTERNAL_ERROR', '采集过程中发生错误，已暂停并保留断点。')
    const needsAuth = failure.code === 'AUTH_REQUIRED' || failure.code === 'VERIFICATION_REQUIRED'
    const message = needsAuth ? `${failure.message} 进度已保存。` : `${failure.message} 已暂停并保留断点。`
    await this.deps.db
      .call('collectionUpdate', {
        accountId,
        taskId,
        status: 'paused',
        reason: message,
        errorCode: failure.code
      })
      .catch(() => undefined)
    this.deps.changed()
    if (needsAuth)
      this.deps.onAuthRequired(accountId, failure.code === 'VERIFICATION_REQUIRED' ? 'verification' : 'login')
  }
}
