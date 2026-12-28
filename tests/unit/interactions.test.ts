import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Store } from '../../src/main/storage/database'
import type { Database } from '../../src/main/storage/client'
import { AppError } from '../../src/main/errors'
import { InteractionTaskManager } from '../../src/main/services/interactions'
import type {
  InteractionTask,
  InteractionTaskItem
} from '../../src/shared/contracts'

const dirs: string[] = []
const stores: Store[] = []

function createStore(): Store {
  const dir = mkdtempSync(join(tmpdir(), 'collecthub-interactions-'))
  dirs.push(dir)
  const store = new Store(join(dir, 'test.sqlite'))
  stores.push(store)
  return store
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.call('close')
    } catch {
      /* already closed */
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor<T>(check: () => T | null, timeout = 4000): Promise<T> {
  const startedAt = Date.now()
  for (;;) {
    const value = check()
    if (value) return value
    if (Date.now() - startedAt > timeout) throw new Error('等待任务状态超时')
    await delay(10)
  }
}

function setupAccount(store: Store): string {
  const accountId = randomUUID()
  store.call('createAccount', {
    id: accountId,
    platform: 'douyin',
    name: '主号',
    now: Date.now()
  })
  store.call('bindAccount', {
    accountId,
    remoteId: 'MS4wLjABAAAA_account_a',
    nickname: '测试账号',
    avatarUrl: null,
    verifiedAt: Date.now()
  })
  return accountId
}

function wrapStore(store: Store): Database {
  return {
    call: async (method: string, input: unknown) => store.call(method, input)
  } as unknown as Database
}

describe('InteractionTaskManager', () => {
  it('runs a batch serially and records success, skip and failure', async () => {
    const store = createStore()
    const accountId = setupAccount(store)
    const calls: string[] = []
    const manager = new InteractionTaskManager({
      db: wrapStore(store),
      changed: () => undefined,
      onAuthRequired: () => undefined,
      perform: async (_accountId, workId) => {
        calls.push(workId)
        await delay(5)
        if (workId === '103')
          throw new AppError('INTERACTION_FAILED', '模拟取消失败。')
        return { changed: workId !== '102' }
      }
    })

    try {
      const task = await manager.start({
        accountId,
        action: 'unlike',
        source: 'likes',
        items: [
          { platform: 'douyin', workId: '101' },
          { platform: 'douyin', workId: '102' },
          { platform: 'douyin', workId: '103' },
          { platform: 'douyin', workId: '101' }
        ]
      })
      expect(task).toMatchObject({
        status: 'waiting',
        action: 'unlike',
        total: 3,
        pending: 3
      })

      const done = await waitFor(() => {
        const current = store.call('interactionTask', {
          taskId: task.id
        }) as InteractionTask
        return current.status === 'partial' ? current : null
      })
      expect(done).toMatchObject({
        total: 3,
        pending: 0,
        inflight: 0,
        success: 1,
        skipped: 1,
        failed: 1
      })
      expect(calls).toEqual(['101', '102', '103'])

      const items = store.call('interactionTaskItems', {
        taskId: task.id
      }) as InteractionTaskItem[]
      expect(items.map((item) => [item.workId, item.status])).toEqual([
        ['101', 'completed'],
        ['102', 'skipped'],
        ['103', 'failed']
      ])
      expect(items[1]?.reason).toContain('未点赞')
      expect(items[2]?.reason).toBe('模拟取消失败。')
    } finally {
      await manager.shutdown()
    }
  })

  it('pauses after the current item and resumes the remaining queue', async () => {
    const store = createStore()
    const accountId = setupAccount(store)
    let releaseFirst!: () => void
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let startedFirst!: () => void
    const firstStarted = new Promise<void>((resolve) => {
      startedFirst = resolve
    })
    const calls: string[] = []
    const manager = new InteractionTaskManager({
      db: wrapStore(store),
      changed: () => undefined,
      onAuthRequired: () => undefined,
      perform: async (_accountId, workId) => {
        calls.push(workId)
        if (workId === '201') {
          startedFirst()
          await firstBlocked
        }
        return { changed: true }
      }
    })

    try {
      const task = await manager.start({
        accountId,
        action: 'unfavorite',
        items: [
          { platform: 'douyin', workId: '201' },
          { platform: 'douyin', workId: '202' }
        ]
      })
      await firstStarted
      await manager.control({ taskId: task.id, action: 'pause' })
      expect(
        (store.call('interactionTask', { taskId: task.id }) as InteractionTask).status
      ).toBe('paused')
      releaseFirst()

      await waitFor(() => {
        const current = store.call('interactionTask', {
          taskId: task.id
        }) as InteractionTask
        return current.inflight === 0 && current.pending === 1 ? current : null
      })
      expect(calls).toEqual(['201'])

      await manager.control({ taskId: task.id, action: 'resume' })
      const done = await waitFor(() => {
        const current = store.call('interactionTask', {
          taskId: task.id
        }) as InteractionTask
        return current.status === 'completed' ? current : null
      })
      expect(done).toMatchObject({ success: 2, failed: 0 })
      expect(calls).toEqual(['201', '202'])
    } finally {
      await manager.shutdown()
    }
  })

  it('retries only failed items', async () => {
    const store = createStore()
    const accountId = setupAccount(store)
    const attempts = new Map<string, number>()
    const manager = new InteractionTaskManager({
      db: wrapStore(store),
      changed: () => undefined,
      onAuthRequired: () => undefined,
      perform: async (_accountId, workId) => {
        const count = (attempts.get(workId) ?? 0) + 1
        attempts.set(workId, count)
        if (workId === '301' && count === 1)
          throw new AppError('INTERACTION_FAILED', '首次失败。')
        return { changed: true }
      }
    })

    try {
      const task = await manager.start({
        accountId,
        action: 'unlike',
        items: [
          { platform: 'douyin', workId: '301' },
          { platform: 'douyin', workId: '302' }
        ]
      })
      await waitFor(() => {
        const current = store.call('interactionTask', {
          taskId: task.id
        }) as InteractionTask
        return current.status === 'partial' ? current : null
      })

      await manager.control({ taskId: task.id, action: 'retry' })
      const done = await waitFor(() => {
        const current = store.call('interactionTask', {
          taskId: task.id
        }) as InteractionTask
        return current.status === 'completed' ? current : null
      })
      expect(done).toMatchObject({ success: 2, failed: 0 })
      expect(attempts.get('301')).toBe(2)
      expect(attempts.get('302')).toBe(1)
    } finally {
      await manager.shutdown()
    }
  })

  it('finishes a paused task when its last item completed before resuming', async () => {
    const store = createStore()
    const accountId = setupAccount(store)
    let releaseItem!: () => void
    const itemBlocked = new Promise<void>((resolve) => {
      releaseItem = resolve
    })
    let startedItem!: () => void
    const itemStarted = new Promise<void>((resolve) => {
      startedItem = resolve
    })
    const manager = new InteractionTaskManager({
      db: wrapStore(store),
      changed: () => undefined,
      onAuthRequired: () => undefined,
      perform: async () => {
        startedItem()
        await itemBlocked
        return { changed: true }
      }
    })

    try {
      const task = await manager.start({
        accountId,
        action: 'unfavorite',
        items: [{ platform: 'douyin', workId: '401' }]
      })
      await itemStarted
      await manager.control({ taskId: task.id, action: 'pause' })
      releaseItem()
      await waitFor(() => {
        const current = store.call('interactionTask', {
          taskId: task.id
        }) as InteractionTask
        return current.status === 'paused' &&
          current.inflight === 0 &&
          current.success === 1
          ? current
          : null
      })

      const resumed = await manager.control({ taskId: task.id, action: 'resume' })
      expect(resumed.status).toBe('completed')
      expect(resumed.success).toBe(1)
    } finally {
      await manager.shutdown()
    }
  })

  it('does not turn a stopped task into paused when the in-flight item needs auth', async () => {
    const store = createStore()
    const accountId = setupAccount(store)
    let releaseItem!: () => void
    const itemBlocked = new Promise<void>((resolve) => {
      releaseItem = resolve
    })
    let startedItem!: () => void
    const itemStarted = new Promise<void>((resolve) => {
      startedItem = resolve
    })
    let authRequests = 0
    const manager = new InteractionTaskManager({
      db: wrapStore(store),
      changed: () => undefined,
      onAuthRequired: () => {
        authRequests += 1
      },
      perform: async () => {
        startedItem()
        await itemBlocked
        throw new AppError('AUTH_REQUIRED', '登录失效。')
      }
    })

    try {
      const task = await manager.start({
        accountId,
        action: 'unlike',
        items: [{ platform: 'douyin', workId: '501' }]
      })
      await itemStarted
      await manager.control({ taskId: task.id, action: 'stop' })
      releaseItem()
      await delay(50)

      const current = store.call('interactionTask', {
        taskId: task.id
      }) as InteractionTask
      expect(current.status).toBe('stopped')
      expect(authRequests).toBe(0)
    } finally {
      await manager.shutdown()
    }
  })
})
