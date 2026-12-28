import { randomUUID } from 'node:crypto'
import type {
  InteractionAction,
  InteractionTask,
  InteractionTaskItem
} from '../../shared/contracts'
import { AppError } from '../errors'
import type { Database } from '../storage/client'

type InteractionOutcome =
  | { kind: 'ok'; changed: boolean }
  | { kind: 'error'; reason: string; code: string }
  | { kind: 'auth'; reason: string; code: string; accountId: string }
  | { kind: 'pause'; reason: string; code: string }

function supportsInteraction(platform: string, action: InteractionAction): boolean {
  if (platform === 'pixiv' && action === 'unlike') return false
  return platform === 'douyin' || platform === 'xhs' || platform === 'pixiv'
}

export class InteractionTaskManager {
  private loopRunning = false
  private loopPromise: Promise<void> | null = null
  private disposed = false

  constructor(
    private readonly deps: {
      db: Database
      changed: () => void
      onAuthRequired: (accountId: string, kind: 'login' | 'verification') => void
      perform: (
        accountId: string,
        workId: string,
        action: InteractionAction
      ) => Promise<{ changed: boolean }>
    }
  ) {}

  wake(): void {
    if (this.disposed || this.loopRunning) return
    this.loopRunning = true
    this.loopPromise = this.loop()
      .catch((error) =>
        console.error(
          '[CollectHub] interaction loop failed:',
          error instanceof Error ? error.message : error
        )
      )
      .finally(() => {
        this.loopRunning = false
        this.loopPromise = null
      })
  }

  async shutdown(): Promise<void> {
    this.disposed = true
    await this.loopPromise?.catch(() => undefined)
  }

  async start(input: {
    accountId: string
    action: InteractionAction
    source?: string
    items: { platform: string; workId: string }[]
  }): Promise<InteractionTask> {
    const account = await this.deps.db.call('account', { accountId: input.accountId })
    if (!supportsInteraction(account.platform, input.action))
      throw new AppError(
        'INVALID_COMMAND',
        account.platform === 'pixiv'
          ? 'Pixiv 暂不支持取消喜欢。'
          : '当前平台暂不支持此操作。'
      )
    if (!account.remoteId)
      throw new AppError('AUTH_REQUIRED', '请先登录并核验该账号。')
    if (input.items.some((item) => item.platform !== account.platform))
      throw new AppError('INVALID_INPUT', '只能取消当前账号对应平台的作品。')

    const seeds = await this.deps.db.call('workSeeds', { items: input.items })
    const seedMap = new Map(seeds.map((seed) => [`${seed.platform}:${seed.workId}`, seed]))
    const task = await this.deps.db.call('interactionCreateTask', {
      id: randomUUID(),
      accountId: account.id,
      platform: account.platform,
      action: input.action,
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
  }): Promise<InteractionTask> {
    const task = await this.deps.db.call('interactionTask', { taskId: input.taskId })
    if (!task) throw new AppError('TASK_NOT_FOUND', '取消任务不存在或已清除。')

    if (input.action === 'pause') {
      if (task.status !== 'running' && task.status !== 'waiting')
        throw new AppError('INVALID_INPUT', '当前任务不在运行中，无需暂停。')
      const updated = await this.deps.db.call('interactionUpdateTask', {
        taskId: task.id,
        status: 'paused',
        errorReason: null
      })
      this.deps.changed()
      return updated
    }

    if (input.action === 'stop') {
      if (['completed', 'partial', 'failed', 'stopped'].includes(task.status))
        throw new AppError('INVALID_INPUT', '任务已经结束。')
      const updated = await this.deps.db.call('interactionUpdateTask', {
        taskId: task.id,
        status: 'stopped',
        finishedAt: Date.now()
      })
      const items = await this.deps.db.call('interactionTaskItems', { taskId: task.id })
      for (const item of items) {
        if (item.status === 'pending' || item.status === 'inflight')
          await this.deps.db.call('interactionTaskItemStatus', {
            taskId: task.id,
            platform: item.platform,
            workId: item.workId,
            status: 'stopped',
            reason: '已停止。',
            errorCode: 'STOPPED'
          })
      }
      await this.deps.db.call('interactionRecalcTask', {
        taskId: task.id,
        now: Date.now()
      })
      this.deps.changed()
      return (
        (await this.deps.db.call('interactionTask', { taskId: task.id })) ?? updated
      )
    }

    if (input.action === 'resume') {
      if (task.status === 'paused') {
        await this.deps.db.call('interactionUpdateTask', {
          taskId: task.id,
          status: 'running',
          errorReason: null
        })
        const updated = await this.deps.db.call('interactionRecalcTask', {
          taskId: task.id,
          now: Date.now()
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
      const items = await this.deps.db.call('interactionTaskItems', { taskId: task.id })
      for (const item of items) {
        if (item.status === 'failed')
          await this.deps.db.call('interactionTaskItemStatus', {
            taskId: task.id,
            platform: item.platform,
            workId: item.workId,
            status: 'pending',
            reason: null,
            errorCode: null
          })
      }
      await this.deps.db.call('interactionUpdateTask', {
        taskId: task.id,
        status: 'waiting',
        errorReason: null,
        finishedAt: null
      })
      await this.deps.db.call('interactionRecalcTask', {
        taskId: task.id,
        now: Date.now()
      })
      this.wake()
      this.deps.changed()
      return (await this.deps.db.call('interactionTask', { taskId: task.id })) ?? task
    }

    throw new AppError('INVALID_INPUT', '当前任务没有可重试的失败条目。')
  }

  private async runItem(
    task: InteractionTask,
    item: InteractionTaskItem
  ): Promise<InteractionOutcome> {
    try {
      const result = await this.deps.perform(task.accountId, item.workId, task.action)
      return { kind: 'ok', changed: result.changed }
    } catch (error) {
      const failure =
        error instanceof AppError
          ? error
          : new AppError('INTERNAL_ERROR', '取消过程中发生错误。')
      if (
        failure.code === 'AUTH_REQUIRED' ||
        failure.code === 'VERIFICATION_REQUIRED'
      )
        return {
          kind: 'auth',
          reason: failure.message,
          code: failure.code,
          accountId: task.accountId
        }
      if (
        failure.code === 'UPSTREAM_RISK_CONTROL' ||
        failure.code === 'RATE_LIMITED'
      )
        return { kind: 'pause', reason: failure.message, code: failure.code }
      return { kind: 'error', reason: failure.message, code: failure.code }
    }
  }

  private async loop(): Promise<void> {
    try {
      while (!this.disposed) {
        const task = await this.deps.db.call('interactionNextTask', undefined)
        if (!task) {
          this.deps.changed()
          break
        }
        if (task.status === 'waiting') {
          const promoted = await this.deps.db.call('interactionUpdateTask', {
            taskId: task.id,
            status: 'running',
            expectStatus: 'waiting'
          })
          if (promoted.status !== 'running') continue
          this.deps.changed()
          continue
        }

        const items = await this.deps.db.call('interactionTaskItems', { taskId: task.id })
        const next = items.find((item) => item.status === 'pending')
        if (!next) {
          const fresh = await this.deps.db.call('interactionTask', { taskId: task.id })
          if (fresh && fresh.status === 'running')
            await this.deps.db.call('interactionRecalcTask', {
              taskId: task.id,
              now: Date.now()
            })
          this.deps.changed()
          continue
        }

        await this.deps.db.call('interactionTaskItemStatus', {
          taskId: task.id,
          platform: next.platform,
          workId: next.workId,
          status: 'inflight',
          reason: null,
          errorCode: null
        })
        this.deps.changed()

        const outcome = await this.runItem(task, next)
        if (this.disposed) break
        const latest = await this.deps.db.call('interactionTask', { taskId: task.id })
        if (!latest) {
          this.deps.changed()
          break
        }

        if (outcome.kind === 'auth' || outcome.kind === 'pause') {
          if (latest.status === 'stopped') {
            await this.deps.db.call('interactionTaskItemStatus', {
              taskId: task.id,
              platform: next.platform,
              workId: next.workId,
              status: 'stopped',
              reason: '已停止。',
              errorCode: 'STOPPED'
            })
            await this.deps.db.call('interactionRecalcTask', {
              taskId: task.id,
              now: Date.now()
            })
            this.deps.changed()
            break
          }
          await this.deps.db.call('interactionTaskItemStatus', {
            taskId: task.id,
            platform: next.platform,
            workId: next.workId,
            status: 'pending',
            reason: outcome.reason,
            errorCode: outcome.code
          })
          await this.deps.db.call('interactionRecalcTask', {
            taskId: task.id,
            now: Date.now()
          })
          await this.deps.db.call('interactionUpdateTask', {
            taskId: task.id,
            status: 'paused',
            errorReason:
              outcome.kind === 'auth'
                ? '需要登录或完成验证后继续取消。'
                : '触发平台风控或限流，任务已暂停；请稍后继续。'
          })
          this.deps.changed()
          if (outcome.kind === 'auth')
            this.deps.onAuthRequired(
              outcome.accountId,
              outcome.code === 'VERIFICATION_REQUIRED' ? 'verification' : 'login'
            )
          break
        }

        const status =
          outcome.kind === 'ok'
            ? outcome.changed
              ? 'completed'
              : 'skipped'
            : 'failed'
        const reason =
          outcome.kind === 'error'
            ? outcome.reason
            : outcome.kind === 'ok' && !outcome.changed
              ? task.action === 'unlike'
                ? '当前未点赞，已跳过。'
                : '当前未收藏，已跳过。'
              : null
        await this.deps.db.call('interactionTaskItemStatus', {
          taskId: task.id,
          platform: next.platform,
          workId: next.workId,
          status,
          reason,
          errorCode: outcome.kind === 'error' ? outcome.code : null
        })
        await this.deps.db.call('interactionRecalcTask', {
          taskId: task.id,
          now: Date.now()
        })
        this.deps.changed()
      }
    } finally {
      /* loop state is reset by wake() */
    }
  }
}
