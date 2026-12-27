import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Store } from '../../src/main/storage/database'
import type { Database } from '../../src/main/storage/client'
import type { PlatformAdapter } from '../../src/main/platforms/types'
import { CollectionService } from '../../src/main/services/collection'
import { FavoritesService } from '../../src/main/services/favorites'
import type { CollectionTask, FavoritesTask, Work } from '../../src/shared/contracts'

const REMOTE_IDS = ['MS4wLjABAAAA_account_a', 'MS4wLjABAAAA_account_b']
const dirs: string[] = []
const stores: Store[] = []

function createStore(): Store {
  const dir = mkdtempSync(join(tmpdir(), 'collecthub-services-'))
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

function makeWork(id: string, title: string): Work {
  return {
    platform: 'douyin',
    id,
    title,
    author: '作者',
    authorId: '999900001111',
    authorSecUid: 'MS4wLjABAAAA_abcdefgh',
    publishedAt: 1700000000,
    coverUrl: null,
    mediaType: 'video',
    isLive: false,
    durationMs: 15000
  }
}

function setupAccounts(store: Store): string[] {
  return REMOTE_IDS.map((remoteId, index) => {
    const accountId = randomUUID()
    store.call('createAccount', {
      id: accountId,
      platform: 'douyin',
      name: `账号${index + 1}`,
      now: Date.now()
    })
    store.call('bindAccount', {
      accountId,
      remoteId,
      nickname: `昵称${index + 1}`,
      avatarUrl: null,
      verifiedAt: Date.now()
    })
    return accountId
  })
}

function createAdapter(accountIds: string[]): PlatformAdapter {
  const prefixOf = (accountId: string) => {
    const index = accountIds.indexOf(accountId)
    return `${index + 1}000`
  }
  return {
    id: 'douyin',
    label: '抖音',
    mediaReferer: 'https://www.douyin.com/',
    engineState: () => ({ status: 'ready', accountId: null }),
    ensure: async () => undefined,
    show: async () => undefined,
    hide: async () => undefined,
    release: () => undefined,
    cancel: () => undefined,
    setInteraction: () => undefined,
    setAttentionHandler: () => undefined,
    pageState: async () => ({ ready: true, captcha: false }),
    clearStorage: async () => undefined,
    fetchIdentity: async () => ({ remoteId: REMOTE_IDS[0]!, nickname: '昵称', avatarUrl: null }),
    fetchLikesPage: async (accountId, _remoteId, cursor) => {
      const prefix = prefixOf(accountId)
      await delay(20)
      if (cursor === '0')
        return {
          items: [makeWork(`${prefix}1`, '第一条')],
          cursor: '500',
          hasMore: true
        }
      return {
        items: [makeWork(`${prefix}2`, '第二条')],
        cursor: '0',
        hasMore: false
      }
    },
    fetchFavoritesPage: async (accountId) => {
      const prefix = prefixOf(accountId)
      await delay(20)
      return {
        items: [makeWork(`${prefix}3`, '收藏作品')],
        cursor: '0',
        hasMore: false
      }
    },
    fetchFoldersPage: async () => {
      await delay(20)
      return {
        folders: [{ id: '55', title: '我的收藏夹', remoteCount: 1, coverUrl: null }],
        cursor: '0',
        hasMore: false
      }
    },
    fetchFolderItemsPage: async (accountId) => {
      const prefix = prefixOf(accountId)
      await delay(20)
      return {
        items: [makeWork(`${prefix}3`, '收藏作品')],
        cursor: '0',
        hasMore: false
      }
    },
    fetchMedia: async () => {
      throw new Error('not used')
    },
    fetchComments: async () => ({ items: [], nextCursor: null }),
    buildDownloadPlan: async () => {
      throw new Error('not used')
    },
    mediaHeaders: async () => ({})
  }
}

function wrapStore(store: Store): Database {
  return {
    call: async (method: string, input: unknown) => store.call(method, input)
  } as unknown as Database
}

describe('CollectionService multi-account concurrency', () => {
  it('keeps both accounts running when two collections start together', async () => {
    const store = createStore()
    const [accountA, accountB] = setupAccounts(store)
    const adapter = createAdapter([accountA!, accountB!])
    const service = new CollectionService({
      adapter,
      db: wrapStore(store),
      changed: () => undefined,
      onAuthRequired: () => undefined
    })

    const taskA = await service.start(accountA!, 'full')
    const taskB = await service.start(accountB!, 'full')
    expect(taskA.status).toBe('running')
    expect(taskB.status).toBe('running')

    const doneA = await waitFor(() => {
      const task = store.call('collection', { accountId: accountA }) as CollectionTask | null
      return task?.status === 'completed' ? task : null
    })
    const doneB = await waitFor(() => {
      const task = store.call('collection', { accountId: accountB }) as CollectionTask | null
      return task?.status === 'completed' ? task : null
    })
    expect(doneA).toMatchObject({ pages: 2, added: 2, status: 'completed' })
    expect(doneB).toMatchObject({ pages: 2, added: 2, status: 'completed' })
  })

  it('pausing one account does not stop the other account collection', async () => {
    const store = createStore()
    const [accountA, accountB] = setupAccounts(store)
    const adapter = createAdapter([accountA!, accountB!])
    const service = new CollectionService({
      adapter,
      db: wrapStore(store),
      changed: () => undefined,
      onAuthRequired: () => undefined
    })

    const taskA = await service.start(accountA!, 'full')
    await service.start(accountB!, 'full')
    const paused = await service.control(accountA!, taskA.id, 'pause')
    expect(paused?.status).toBe('paused')

    const doneB = await waitFor(() => {
      const task = store.call('collection', { accountId: accountB }) as CollectionTask | null
      return task?.status === 'completed' ? task : null
    })
    expect(doneB).toMatchObject({ pages: 2, added: 2, status: 'completed' })
    const taskAState = store.call('collection', { accountId: accountA }) as CollectionTask | null
    expect(taskAState?.status).toBe('paused')
  })
})

describe('FavoritesService multi-account concurrency', () => {
  it('syncs favorites for two accounts at the same time', async () => {
    const store = createStore()
    const [accountA, accountB] = setupAccounts(store)
    const adapter = createAdapter([accountA!, accountB!])
    const service = new FavoritesService({
      adapter,
      db: wrapStore(store),
      changed: () => undefined,
      onAuthRequired: () => undefined
    })

    const taskA = await service.start(accountA!)
    const taskB = await service.start(accountB!)
    expect(taskA.status).toBe('running')
    expect(taskB.status).toBe('running')

    const doneA = await waitFor(() => {
      const task = store.call('favorites', { accountId: accountA }) as FavoritesTask | null
      return task?.status === 'completed' ? task : null
    })
    const doneB = await waitFor(() => {
      const task = store.call('favorites', { accountId: accountB }) as FavoritesTask | null
      return task?.status === 'completed' ? task : null
    })
    expect(doneA).toMatchObject({ stage: 'folder', status: 'completed', foldersTotal: 1, foldersDone: 1 })
    expect(doneB).toMatchObject({ stage: 'folder', status: 'completed', foldersTotal: 1, foldersDone: 1 })
  })
})
