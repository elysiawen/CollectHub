import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppError } from '../../src/main/errors'
import { Store } from '../../src/main/storage/database'
import type { Database } from '../../src/main/storage/client'
import type { PlatformAdapter } from '../../src/main/platforms/types'
import { AuthService } from '../../src/main/services/auth'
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

describe('Account relogin', () => {
  it('clears before opening the login window and keeps the original identity bound', async () => {
    const store = createStore()
    const ids = setupAccounts(store)
    const accountId = ids[0]!
    const other = store.call('account', { accountId: ids[1]! })
    const adapter = createAdapter(ids)
    const events: string[] = []
    adapter.release = (id) => { events.push(`release ${id}`) }
    adapter.show = async (id) => { events.push(`show ${id}`) }
    const auth = new AuthService({ adapter, db: wrapStore(store), changed: () => {} })
    vi.useFakeTimers()
    try {
      await auth.relogin(accountId, async (id) => {
        events.push(`clear ${id}`)
        await auth.start(id, 'verification')
      })
      expect(events).toEqual([`release ${accountId}`, `clear ${accountId}`, `show ${accountId}`])
      expect(store.call('account', { accountId })).toMatchObject({
        remoteId: REMOTE_IDS[0], lastVerifiedAt: null
      })
      const originalIdentity = adapter.fetchIdentity
      adapter.fetchIdentity = async () => ({ remoteId: REMOTE_IDS[1]!, nickname: '其他账号', avatarUrl: null })
      await vi.advanceTimersByTimeAsync(700)
      expect(auth.getState()?.code).toBe('IDENTITY_MISMATCH')
      expect(store.call('account', { accountId }).lastVerifiedAt).toBeNull()
      adapter.fetchIdentity = originalIdentity
      await vi.advanceTimersByTimeAsync(3000)
      expect(auth.getState()).toBeNull()
      expect(store.call('account', { accountId }).lastVerifiedAt).toBeGreaterThan(0)
      expect(store.call('account', { accountId: ids[1]! })).toEqual(other)
    } finally {
      auth.cancel()
      vi.useRealTimers()
    }
  })

  it('stops on a storage failure and allows a fresh retry', async () => {
    const store = createStore()
    const ids = setupAccounts(store)
    const adapter = createAdapter(ids)
    const show = vi.spyOn(adapter, 'show')
    const auth = new AuthService({ adapter, db: wrapStore(store), changed: () => {} })
    const clear = vi.fn().mockRejectedValueOnce(new Error('clear failed')).mockResolvedValueOnce(undefined)
    const previous = store.call('account', { accountId: ids[0]! })
    await expect(auth.relogin(ids[0]!, clear)).rejects.toThrow('clear failed')
    expect(store.call('account', { accountId: ids[0]! })).toEqual(previous)
    expect(show).not.toHaveBeenCalled()
    expect(auth.getState()).toBeNull()
    await auth.relogin(ids[0]!, clear)
    auth.cancel()
    expect(show).toHaveBeenCalledExactlyOnceWith(ids[0])
  })

  it('rejects a stale profile refresh that finishes after the login data was cleared', () => {
    const store = createStore()
    const accountId = setupAccounts(store)[0]!
    const previous = store.call('setAccountVerification', { accountId, verifiedAt: null })
    expect(() => store.call('bindAccount', {
      accountId,
      remoteId: REMOTE_IDS[0]!,
      nickname: '旧资料',
      avatarUrl: null,
      expectedVerifiedAt: previous,
      verifiedAt: Date.now()
    })).toThrow('登录状态已变化')
    expect(store.call('account', { accountId }).lastVerifiedAt).toBeNull()
  })

  it('keeps a cancelled login window hidden if loading finishes late', async () => {
    const store = createStore()
    const ids = setupAccounts(store)
    const adapter = createAdapter(ids)
    const auth = new AuthService({ adapter, db: wrapStore(store), changed: () => {} })
    let visible = false
    adapter.show = async () => {
      await Promise.resolve()
      visible = true
    }
    adapter.hide = async () => { visible = false }
    const pending = auth.start(ids[0]!, 'login')
    auth.cancel()
    await pending
    expect(visible).toBe(false)
    expect(auth.getState()).toBeNull()
  })

  it('preserves another login when clearing fails', async () => {
    const store = createStore()
    const ids = setupAccounts(store)
    const adapter = createAdapter(ids)
    const auth = new AuthService({ adapter, db: wrapStore(store), changed: () => {} })
    try {
      await auth.start(ids[1]!, 'verification')
      const previous = auth.getState()
      await expect(auth.relogin(ids[0]!, async () => {
        throw new Error('clear failed')
      })).rejects.toThrow('clear failed')
      expect(auth.getState()).toEqual(previous)
    } finally {
      auth.cancel()
    }
  })

  it('resumes verification after a storage error without clearing login data again', async () => {
    const store = createStore()
    const ids = setupAccounts(store)
    const accountId = ids[0]!
    const adapter = createAdapter(ids)
    vi.spyOn(adapter, 'fetchIdentity').mockRejectedValueOnce(new AppError('STORAGE_ERROR', '读取失败'))
    const clear = vi.fn().mockResolvedValue(undefined)
    const auth = new AuthService({ adapter, db: wrapStore(store), changed: () => {} })
    vi.useFakeTimers()
    try {
      await auth.relogin(accountId, clear)
      await vi.advanceTimersByTimeAsync(700)
      expect(auth.getState()?.code).toBe('STORAGE_ERROR')
      await auth.start(accountId, 'login')
      await vi.advanceTimersByTimeAsync(700)
      expect(auth.getState()).toBeNull()
      expect(store.call('account', { accountId }).lastVerifiedAt).toBeGreaterThan(0)
      expect(clear).toHaveBeenCalledTimes(1)
    } finally {
      auth.cancel()
      vi.useRealTimers()
    }
  })
})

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
