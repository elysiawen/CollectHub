import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Store } from '../../src/main/storage/database'
import type {
  Account,
  CollectionTask,
  DownloadFileInfo,
  DownloadFolder,
  DownloadItemDetail,
  DownloadItemInfo,
  DownloadPage,
  DownloadTask,
  DownloadTaskItem,
  FavoriteFolder,
  FavoritesTask,
  LibraryPage,
  Work
} from '../../src/shared/contracts'
import type { DownloadFileSpec, DownloadItemMetaInput } from '../../src/main/storage/protocol'
import { LOCAL_STORAGE_METHODS } from '../../src/main/storage/protocol'
import { shortcutActionIds } from '../../src/shared/preferences'

const REMOTE_ID = 'MS4wLjABAAAA_abcdefgh'
const dirs: string[] = []
const stores: TestStore[] = []

class TestStore {
  readonly online: Store
  readonly local: Store

  constructor(dir: string) {
    this.online = new Store(join(dir, 'online.sqlite'), 'online')
    this.local = new Store(join(dir, 'local.sqlite'), 'local')
    this.local.call('localRootSet', { root: resolve('/data/media') })
  }

  call(method: string, input?: any): any {
    if (method === 'query') {
      const page = this.online.call('query', input) as LibraryPage
      const keys = new Set(
        this.local.call('downloadedOf', {
          items: page.items.map((work) => ({ platform: work.platform, workId: work.id }))
        }) as string[]
      )
      page.items = page.items.map((work) => ({
        ...work,
        downloaded: keys.has(`${work.platform}:${work.id}`)
      }))
      return page
    }
    if (method === 'downloadItemDetail') {
      const detail = this.local.call(method, input) as {
        progress: unknown
      } | null
      if (detail) {
        detail.progress = this.online.call('playbackPosition', {
          platform: input.platform,
          workId: input.workId
        })
      }
      return detail
    }
    if (LOCAL_STORAGE_METHODS.has(method)) return this.local.call(method, input ?? {})
    return this.online.call(method, input)
  }

  close(): void {
    for (const store of [this.local, this.online]) {
      try {
        store.call('close')
      } catch {
        /* already closed */
      }
    }
  }
}

function createStore(): TestStore {
  const dir = mkdtempSync(join(tmpdir(), 'collecthub-test-'))
  dirs.push(dir)
  const store = new TestStore(dir)
  stores.push(store)
  return store
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeWork(id: string, title: string, publishedAt: number): Work {
  return {
    platform: 'douyin',
    id,
    title,
    author: '作者甲',
    authorId: '999900001111',
    authorSecUid: 'MS4wLjABAAAA_abcdefgh',
    publishedAt,
    coverUrl: 'https://p3.douyinpic.com/cover.jpg',
    mediaType: 'video',
    isLive: false,
    durationMs: 15000
  }
}

function setupAccount(store: TestStore, remoteId = REMOTE_ID): string {
  const accountId = randomUUID()
  store.call('createAccount', { id: accountId, platform: 'douyin', name: '主号', now: Date.now() })
  const bound = store.call('bindAccount', {
    accountId,
    remoteId,
    nickname: '测试昵称',
    avatarUrl: null,
    verifiedAt: Date.now()
  }) as Account
  expect(bound.remoteId).toBe(remoteId)
  return accountId
}

function queryInput(overrides: Record<string, unknown> = {}) {
  return {
    scope: 'likes',
    search: '',
    mediaType: 'all',
    year: null,
    month: null,
    sort: 'published',
    offset: 0,
    limit: 60,
    ...overrides
  }
}

describe('Store accounts and preferences', () => {
  it('creates, renames, switches and deletes accounts while keeping the download library', () => {
    const store = createStore()
    expect(typeof store.call('sqliteVersion')).toBe('string')
    const accountId = setupAccount(store)
    store.call('renameAccount', { accountId, name: '备用号' })
    const accounts = store.call('accounts') as Account[]
    expect(accounts).toHaveLength(1)
    expect(accounts[0]!.name).toBe('备用号')
    const defaults = store.call('preferences') as { closeToTray: boolean }
    expect(defaults.closeToTray).toBe(true)
    const prefs = store.call('updatePreferences', {
      downloadRoot: '/data/media',
      downloadContent: { cover: false, music: true },
      playback: { volume: 0.4, speed: 1.5, seekStep: 8, shortcuts: { mute: 'KeyB' } },
      closeToTray: false
    }) as {
      downloadRoot: string
      downloadContent: Record<string, boolean>
      playback: { volume: number; speed: number; seekStep: number; shortcuts: Record<string, string> }
      closeToTray: boolean
    }
    expect(prefs.downloadRoot).toBe('/data/media')
    expect(prefs.downloadContent.cover).toBe(false)
    expect(prefs.downloadContent.music).toBe(true)
    expect(prefs.closeToTray).toBe(false)
    expect(prefs.playback).toMatchObject({ volume: 0.4, speed: 1.5, seekStep: 8 })
    expect(prefs.playback.shortcuts.mute).toBe('KeyB')
    expect(() =>
      store.call('updatePreferences', { playback: { shortcuts: { mute: 'Space' } } })
    ).toThrow(/快捷键不能重复/)
    store.call('deleteAccount', { accountId })
    expect(store.call('accounts')).toEqual([])
    expect(store.call('setting', { key: `likeSeq:${accountId}` })).toBeNull()
    expect(store.call('setting', { key: 'activeAccountId' })).toBeNull()
  })

  it('persists custom account order and appends new accounts', () => {
    const store = createStore()
    const first = randomUUID()
    const second = randomUUID()
    const third = randomUUID()
    store.call('createAccount', { id: first, platform: 'douyin', name: '甲', now: 1000 })
    store.call('createAccount', { id: second, platform: 'douyin', name: '乙', now: 2000 })
    store.call('createAccount', { id: third, platform: 'xhs', name: '丙', now: 3000 })
    expect((store.call('accounts') as Account[]).map((account) => account.id)).toEqual([
      first,
      second,
      third
    ])

    const reordered = store.call('reorderAccounts', {
      accountIds: [third, first, second]
    }) as Account[]
    expect(reordered.map((account) => account.id)).toEqual([third, first, second])
    expect((store.call('accounts') as Account[]).map((account) => account.id)).toEqual([
      third,
      first,
      second
    ])

    const fourth = randomUUID()
    store.call('createAccount', { id: fourth, platform: 'pixiv', name: '丁', now: 4000 })
    expect((store.call('accounts') as Account[]).map((account) => account.id)).toEqual([
      third,
      first,
      second,
      fourth
    ])

    expect(() =>
      store.call('reorderAccounts', { accountIds: [first, first] })
    ).toThrow(/排序参数无效/)
    expect(() =>
      store.call('reorderAccounts', { accountIds: [first, randomUUID()] })
    ).toThrow(/排序参数无效/)
  })

  it('cleans legacy settings by key and prefix while keeping download settings', () => {
    const store = createStore()
    store.call('theme', { theme: 'dark' })
    store.call('updatePreferences', {
      downloadRoot: '/data/media',
      downloadContent: { cover: false },
      playback: { volume: 0.4, speed: 1.5, seekStep: 8, shortcuts: { mute: 'KeyB' } }
    })
    const result = store.call('settingsClean', {
      exactKeys: ['theme'],
      prefixes: ['playback.', 'shortcut.']
    }) as { removed: number }
    expect(result.removed).toBe(1 + 3 + shortcutActionIds.length)
    expect(store.call('setting', { key: 'theme' })).toBeNull()
    expect(store.call('setting', { key: 'playback.volume' })).toBeNull()
    expect(store.call('setting', { key: 'shortcut.mute' })).toBeNull()
    const prefs = store.call('preferences') as {
      downloadRoot: string
      downloadContent: Record<string, boolean>
      playback: { volume: number; speed: number; seekStep: number }
    }
    expect(prefs.playback).toMatchObject({ volume: 0.5, speed: 1, seekStep: 5 })
    expect(prefs.downloadRoot).toBe('/data/media')
    expect(prefs.downloadContent.cover).toBe(false)
    expect(store.call('settingsClean', {})).toEqual({ removed: 0 })
  })
})

describe('Store like collection', () => {
  it('collects pages, advances checkpoints, completes and prevents cursor reuse', () => {
    const store = createStore()
    const accountId = setupAccount(store)
    const taskId = randomUUID()
    let task = store.call('collectionCreate', { accountId, id: taskId, mode: 'full' }) as CollectionTask
    expect(task).toMatchObject({ status: 'running', phase: 'backfill', cursor: '0', pages: 0 })

    task = store.call('saveCollectionPage', {
      accountId,
      taskId,
      remoteId: REMOTE_ID,
      checkpointCursor: '0',
      requestCursor: '0',
      traversedCursors: ['0'],
      items: [makeWork('101', '第一条', 1700000000), makeWork('102', '第二条', 1700000100)],
      cursor: '500',
      hasMore: true
    }) as CollectionTask
    expect(task).toMatchObject({ pages: 1, received: 2, added: 2, cursor: '500', status: 'running' })
    expect(store.call('checkpoint', { accountId })).toEqual({ cursor: '500', hasMore: true })

    task = store.call('saveCollectionPage', {
      accountId,
      taskId,
      remoteId: REMOTE_ID,
      checkpointCursor: '500',
      requestCursor: '500',
      traversedCursors: ['500'],
      items: [makeWork('103', '第三条', 1700000200), makeWork('101', '第一条', 1700000000)],
      cursor: '0',
      hasMore: false
    }) as CollectionTask
    expect(task).toMatchObject({ pages: 2, received: 4, added: 3, status: 'completed', cursor: '0' })
    expect(store.call('checkpoint', { accountId })).toEqual({ cursor: '0', hasMore: false })

    const page = store.call(
      'query',
      queryInput({ scope: 'likes', accountId, limit: 10 })
    ) as LibraryPage
    expect(page.total).toBe(3)
    expect(page.items.map((work) => work.id)).toEqual(['103', '102', '101'])
    expect(page.items[0]!.downloaded).toBe(false)
    expect(page.items[0]!.firstSeen).toBeTypeOf('number')
    const byLike = queryInput({ accountId, sort: 'liked' })
    expect(
      (store.call('query', byLike) as LibraryPage).items.map((work) => work.id)
    ).toEqual(['101', '102', '103'])
    expect(
      (store.call('matchingWorks', byLike) as Work[]).map((work) => work.id)
    ).toEqual(['101', '102', '103'])
    expect(
      (
        store.call(
          'query',
          queryInput({ accountId, sort: 'liked', sortDir: 'asc' })
        ) as LibraryPage
      ).items.map((work) => work.id)
    ).toEqual(['103', '102', '101'])
    expect(
      (
        store.call(
          'query',
          queryInput({ accountId, sort: 'published', sortDir: 'asc' })
        ) as LibraryPage
      ).items.map((work) => work.id)
    ).toEqual(['101', '102', '103'])

    const searched = store.call(
      'query',
      queryInput({ scope: 'likes', accountId, search: '第二' })
    ) as LibraryPage
    expect(searched.items.map((work) => work.id)).toEqual(['102'])

    const published = new Date(1700000000 * 1000)
    const yearPage = store.call(
      'query',
      queryInput({
        scope: 'likes',
        accountId,
        year: published.getFullYear(),
        month: published.getMonth() + 1
      })
    ) as LibraryPage
    expect(yearPage.total).toBe(3)
    expect(yearPage.years).toEqual([published.getFullYear()])

    const works = store.call('matchingWorks', {
      scope: 'likes',
      accountId,
      search: '',
      mediaType: 'all',
      year: null,
      month: null,
      sort: 'published'
    }) as Work[]
    expect(works.map((work) => work.id)).toEqual(['103', '102', '101'])
  })

  it('blocks overlapping incremental scans and validates cursors and identity', () => {
    const store = createStore()
    const accountId = setupAccount(store)
    const fullId = randomUUID()
    store.call('collectionCreate', { accountId, id: fullId, mode: 'full' })
    store.call('saveCollectionPage', {
      accountId,
      taskId: fullId,
      remoteId: REMOTE_ID,
      checkpointCursor: '0',
      requestCursor: '0',
      traversedCursors: ['0'],
      items: [makeWork('101', '第一条', 1700000000), makeWork('102', '第二条', 1700000100)],
      cursor: '0',
      hasMore: false
    })

    const newId = randomUUID()
    const task = store.call('collectionCreate', {
      accountId,
      id: newId,
      mode: 'new'
    }) as CollectionTask
    expect(task).toMatchObject({ phase: 'head', cursor: '0', mode: 'new', status: 'running' })
    expect(() =>
      store.call('collectionCreate', { accountId, id: randomUUID(), mode: 'new' })
    ).toThrow(/TASK_INCOMPLETE|未完成/)

    expect(() =>
      store.call('saveCollectionPage', {
        accountId,
        taskId: newId,
        remoteId: REMOTE_ID,
        checkpointCursor: '0',
        requestCursor: '0',
        traversedCursors: ['0', '0'],
        items: [makeWork('103', '第三条', 1700000200)],
        cursor: '77',
        hasMore: true
      })
    ).toThrow(/CURSOR_STALLED|分页/)
    const still = store.call('collection', { accountId }) as CollectionTask
    expect(still.cursor).toBe('0')
    expect(() =>
      store.call('saveCollectionPage', {
        accountId,
        taskId: newId,
        remoteId: 'MS4wLjABAAAA_otheruser',
        checkpointCursor: '0',
        requestCursor: '0',
        traversedCursors: ['0'],
        items: [],
        cursor: '0',
        hasMore: false
      })
    ).toThrow(/IDENTITY_MISMATCH|账号/)
  })

  it('collects only new likes and stops at the first previously collected item', () => {
    const store = createStore()
    const accountId = setupAccount(store)
    const seedId = randomUUID()
    store.call('collectionCreate', { accountId, id: seedId, mode: 'full' })
    store.call('saveCollectionPage', {
      accountId,
      taskId: seedId,
      remoteId: REMOTE_ID,
      checkpointCursor: '0',
      requestCursor: '0',
      traversedCursors: ['0'],
      items: [makeWork('101', '第一条', 1700000000), makeWork('102', '第二条', 1700000100)],
      cursor: '0',
      hasMore: false
    })

    const newId = randomUUID()
    let task = store.call('collectionCreate', { accountId, id: newId, mode: 'new' }) as CollectionTask
    expect(task).toMatchObject({
      phase: 'head',
      cursor: '0',
      mode: 'new',
      status: 'running',
      backfillCursor: null
    })

    task = store.call('saveCollectionPage', {
      accountId,
      taskId: newId,
      remoteId: REMOTE_ID,
      checkpointCursor: '0',
      requestCursor: '0',
      traversedCursors: ['0'],
      items: [makeWork('103', '新作品', 1700000200)],
      cursor: '900',
      hasMore: true
    }) as CollectionTask
    expect(task).toMatchObject({ status: 'running', pages: 1, added: 1, cursor: '900' })

    task = store.call('saveCollectionPage', {
      accountId,
      taskId: newId,
      remoteId: REMOTE_ID,
      checkpointCursor: '900',
      requestCursor: '900',
      traversedCursors: ['900'],
      items: [makeWork('104', '新作品二', 1700000300), makeWork('101', '第一条', 1700000000)],
      cursor: '1000',
      hasMore: true
    }) as CollectionTask
    expect(task).toMatchObject({
      status: 'completed',
      phase: 'head',
      pages: 2,
      received: 3,
      added: 2,
      cursor: '0'
    })
    expect(task.reason).toContain('遇到已采集')
    const likes = store.call('query', queryInput({ accountId, sort: 'liked' })) as LibraryPage
    expect(likes.items.map((work) => work.id)).toEqual(['103', '104', '101', '102'])
    const oldestLikes = store.call(
      'query',
      queryInput({ accountId, sort: 'liked', sortDir: 'asc' })
    ) as LibraryPage
    expect(oldestLikes.items.map((work) => work.id)).toEqual(['102', '101', '104', '103'])
    // Legacy databases may hold the initial full scan in listRun 0.
    ;(store.online as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): unknown } } }).db
      .prepare('UPDATE account_items SET listRun=0 WHERE accountId=? AND workId IN (?,?)')
      .run(accountId, '101', '102')
    const legacyDesc = store.call('query', queryInput({ accountId, sort: 'liked' })) as LibraryPage
    expect(legacyDesc.items.map((work) => work.id)).toEqual(['103', '104', '101', '102'])
    const legacyAsc = store.call(
      'query',
      queryInput({ accountId, sort: 'liked', sortDir: 'asc' })
    ) as LibraryPage
    expect(legacyAsc.items.map((work) => work.id)).toEqual(['102', '101', '104', '103'])
    expect(store.call('checkpoint', { accountId })).toEqual({ cursor: '0', hasMore: false })
  })
})

describe('Store favorites and folders', () => {
  it('moves through all -> folders -> folder stages and tracks membership', () => {
    const store = createStore()
    const accountId = setupAccount(store)
    const taskId = randomUUID()
    let task = store.call('favoritesCreate', { accountId, id: taskId }) as FavoritesTask
    expect(task).toMatchObject({ stage: 'all', status: 'running', cursor: '0' })

    task = store.call('favoritesSavePage', {
      accountId,
      taskId,
      remoteId: REMOTE_ID,
      stage: 'all',
      folderId: null,
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '0',
      hasMore: false,
      items: [makeWork('201', '收藏一', 1700000300), makeWork('202', '收藏二', 1700000400)]
    }) as FavoritesTask
    expect(task).toMatchObject({ stage: 'folders', added: 2, received: 2 })

    task = store.call('favoritesSavePage', {
      accountId,
      taskId,
      remoteId: REMOTE_ID,
      stage: 'folders',
      folderId: null,
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '0',
      hasMore: false,
      folders: [
        { id: '55', title: '壁纸', remoteCount: 1, coverUrl: null },
        { id: '66', title: '音乐', remoteCount: 1, coverUrl: null }
      ]
    }) as FavoritesTask
    expect(task).toMatchObject({
      stage: 'folder',
      folderId: '55',
      folderTitle: '壁纸',
      foldersTotal: 2,
      foldersDone: 0
    })

    task = store.call('favoritesSavePage', {
      accountId,
      taskId,
      remoteId: REMOTE_ID,
      stage: 'folder',
      folderId: '55',
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '0',
      hasMore: false,
      items: [makeWork('201', '收藏一', 1700000300), makeWork('203', '收藏三', 1700000500)]
    }) as FavoritesTask
    expect(task).toMatchObject({ stage: 'folder', folderId: '66', foldersDone: 1 })

    task = store.call('favoritesSavePage', {
      accountId,
      taskId,
      remoteId: REMOTE_ID,
      stage: 'folder',
      folderId: '66',
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '0',
      hasMore: false,
      items: [makeWork('202', '收藏二', 1700000400)]
    }) as FavoritesTask
    expect(task).toMatchObject({ status: 'completed', foldersDone: 2, folderId: null })

    const folders = store.call('favoriteFolders', { accountId }) as FavoriteFolder[]
    expect(folders).toEqual([
      {
        id: '55',
        title: '壁纸',
        remoteCount: 1,
        localCount: 2,
        coverUrl: null
      },
      {
        id: '66',
        title: '音乐',
        remoteCount: 1,
        localCount: 1,
        coverUrl: null
      }
    ])

    const all = store.call(
      'query',
      queryInput({ scope: 'favorites', accountId, sort: 'collected' })
    ) as LibraryPage
    expect(all.total).toBe(3)
    expect(all.items.map((work) => work.id)).toEqual(['201', '202', '203'])
    const byFolder = queryInput({ scope: 'folder', accountId, folderId: '55', sort: 'collected' })
    expect(
      (store.call('query', byFolder) as LibraryPage).items.map((work) => work.id)
    ).toEqual(['201', '203'])
    const folderPage = store.call(
      'query',
      queryInput({ scope: 'folder', accountId, folderId: '55' })
    ) as LibraryPage
    expect(folderPage.items.map((work) => work.id)).toEqual(['203', '201'])
    const folderAsc = store.call(
      'query',
      queryInput({ scope: 'folder', accountId, folderId: '55', sort: 'collected', sortDir: 'asc' })
    ) as LibraryPage
    expect(folderAsc.items.map((work) => work.id)).toEqual(['203', '201'])
    const folderDesc = store.call(
      'query',
      queryInput({ scope: 'folder', accountId, folderId: '55', sort: 'collected', sortDir: 'desc' })
    ) as LibraryPage
    expect(folderDesc.items.map((work) => work.id)).toEqual(['201', '203'])
    const favoritesPublishedAsc = store.call(
      'query',
      queryInput({ scope: 'favorites', accountId, sort: 'published', sortDir: 'asc' })
    ) as LibraryPage
    expect(favoritesPublishedAsc.items.map((work) => work.id)).toEqual(['201', '202', '203'])

    const nextTaskId = randomUUID()
    let nextTask = store.call('favoritesCreate', { accountId, id: nextTaskId }) as FavoritesTask
    nextTask = store.call('favoritesSavePage', {
      accountId,
      taskId: nextTaskId,
      remoteId: REMOTE_ID,
      stage: 'all',
      folderId: null,
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '0',
      hasMore: false,
      items: [makeWork('201', '收藏一', 1700000300)]
    }) as FavoritesTask
    expect(nextTask.stage).toBe('folders')
    nextTask = store.call('favoritesSavePage', {
      accountId,
      taskId: nextTaskId,
      remoteId: REMOTE_ID,
      stage: 'folders',
      folderId: null,
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '0',
      hasMore: false,
      folders: [
        { id: '55', title: '壁纸', remoteCount: 2, coverUrl: null },
        { id: '66', title: '音乐', remoteCount: 1, coverUrl: null }
      ]
    }) as FavoritesTask
    expect(nextTask).toMatchObject({
      stage: 'folder',
      folderId: '55',
      foldersTotal: 2,
      foldersDone: 0,
      added: 0
    })
  })

  it('collects only new favorites and stops at the first previously collected item', () => {
    const store = createStore()
    const accountId = setupAccount(store)
    const seedId = randomUUID()
    store.call('favoritesCreate', { accountId, id: seedId })
    store.call('favoritesSavePage', {
      accountId,
      taskId: seedId,
      remoteId: REMOTE_ID,
      stage: 'all',
      folderId: null,
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '0',
      hasMore: false,
      items: [makeWork('201', '收藏一', 1700000300), makeWork('202', '收藏二', 1700000400)]
    })

    const newId = randomUUID()
    let task = store.call('favoritesCreate', {
      accountId,
      id: newId,
      stage: 'new'
    }) as FavoritesTask
    expect(task).toMatchObject({ stage: 'new', status: 'running', cursor: '0' })

    task = store.call('favoritesSavePage', {
      accountId,
      taskId: newId,
      remoteId: REMOTE_ID,
      stage: 'new',
      folderId: null,
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '500',
      hasMore: true,
      items: [makeWork('203', '新收藏', 1700000500)]
    }) as FavoritesTask
    expect(task).toMatchObject({ stage: 'new', status: 'running', pages: 1, added: 1, cursor: '500' })

    task = store.call('favoritesSavePage', {
      accountId,
      taskId: newId,
      remoteId: REMOTE_ID,
      stage: 'new',
      folderId: null,
      requestCursor: '500',
      traversedCursors: ['500'],
      cursor: '900',
      hasMore: true,
      items: [makeWork('204', '新收藏二', 1700000600), makeWork('201', '收藏一', 1700000300)]
    }) as FavoritesTask
    expect(task).toMatchObject({
      stage: 'new',
      status: 'completed',
      pages: 2,
      received: 3,
      added: 2,
      cursor: '0'
    })
    expect(task.reason).toContain('遇到已收藏')

    const all = store.call(
      'query',
      queryInput({ scope: 'favorites', accountId, sort: 'collected' })
    ) as LibraryPage
    expect(all.total).toBe(4)
    expect(all.items.map((work) => work.id)).toEqual(['203', '204', '201', '202'])
    const oldest = store.call(
      'query',
      queryInput({ scope: 'favorites', accountId, sort: 'collected', sortDir: 'asc' })
    ) as LibraryPage
    expect(oldest.items.map((work) => work.id)).toEqual(['202', '201', '204', '203'])
    const publishedAsc = store.call(
      'query',
      queryInput({ scope: 'favorites', accountId, sort: 'published', sortDir: 'asc' })
    ) as LibraryPage
    expect(publishedAsc.items.map((work) => work.id)).toEqual(['201', '202', '203', '204'])
  })
})

describe('Store author scope', () => {
  it('filters collected works by account and supports all accounts', () => {
    const store = createStore()
    const accountId = setupAccount(store)
    const otherAccountId = setupAccount(store, 'MS4wLjABAAAA_otheruser')
    const taskA = randomUUID()
    const taskB = randomUUID()

    store.call('collectionCreate', { accountId, id: taskA, mode: 'full' })
    store.call('saveCollectionPage', {
      accountId,
      taskId: taskA,
      remoteId: REMOTE_ID,
      checkpointCursor: '0',
      requestCursor: '0',
      traversedCursors: ['0'],
      items: [makeWork('601', '甲号喜欢', 1700001000)],
      cursor: '0',
      hasMore: false
    })
    store.call('collectionCreate', { accountId: otherAccountId, id: taskB, mode: 'full' })
    store.call('saveCollectionPage', {
      accountId: otherAccountId,
      taskId: taskB,
      remoteId: 'MS4wLjABAAAA_otheruser',
      checkpointCursor: '0',
      requestCursor: '0',
      traversedCursors: ['0'],
      items: [makeWork('602', '乙号喜欢', 1700002000)],
      cursor: '0',
      hasMore: false
    })

    const onlyA = store.call(
      'query',
      queryInput({ scope: 'author', platform: 'douyin', authorId: '999900001111', accountId })
    ) as LibraryPage
    expect(onlyA.items.map((work) => work.id)).toEqual(['601'])
    expect(onlyA.total).toBe(1)

    const all = store.call(
      'query',
      queryInput({ scope: 'author', platform: 'douyin', authorId: '999900001111' })
    ) as LibraryPage
    expect(all.items.map((work) => work.id)).toEqual(['602', '601'])
    expect(all.total).toBe(2)
    expect(all.years).toContain(2023)

    const other = store.call(
      'query',
      queryInput({
        scope: 'author',
        platform: 'douyin',
        authorId: '999900001111',
        accountId: otherAccountId
      })
    ) as LibraryPage
    expect(other.items.map((work) => work.id)).toEqual(['602'])
  })
})

describe('Store interaction removals', () => {
  it('removes one like only from the selected account and keeps favorites intact', () => {
    const store = createStore()
    const accountId = setupAccount(store)
    const otherAccountId = setupAccount(store, 'MS4wLjABAAAA_otheruser')
    const taskId = randomUUID()
    const otherTaskId = randomUUID()
    const favoritesTaskId = randomUUID()

    store.call('collectionCreate', { accountId, id: taskId, mode: 'full' })
    store.call('saveCollectionPage', {
      accountId,
      taskId,
      remoteId: REMOTE_ID,
      checkpointCursor: '0',
      requestCursor: '0',
      traversedCursors: ['0'],
      items: [makeWork('301', '喜欢一', 1700000000), makeWork('302', '喜欢二', 1700000100)],
      cursor: '0',
      hasMore: false
    })
    store.call('collectionCreate', {
      accountId: otherAccountId,
      id: otherTaskId,
      mode: 'full'
    })
    store.call('saveCollectionPage', {
      accountId: otherAccountId,
      taskId: otherTaskId,
      remoteId: 'MS4wLjABAAAA_otheruser',
      checkpointCursor: '0',
      requestCursor: '0',
      traversedCursors: ['0'],
      items: [makeWork('301', '喜欢一', 1700000000)],
      cursor: '0',
      hasMore: false
    })
    store.call('favoritesCreate', { accountId, id: favoritesTaskId })
    store.call('favoritesSavePage', {
      accountId,
      taskId: favoritesTaskId,
      remoteId: REMOTE_ID,
      stage: 'all',
      folderId: null,
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '0',
      hasMore: false,
      items: [makeWork('301', '喜欢一', 1700000000)]
    })

    expect(
      store.call('accountItemRemove', { accountId, platform: 'douyin', workId: '301' })
    ).toEqual({ removed: 1 })
    expect(
      store.call('accountItemRemove', { accountId, platform: 'douyin', workId: '301' })
    ).toEqual({ removed: 0 })

    const likes = store.call(
      'query',
      queryInput({ scope: 'likes', accountId, sort: 'liked' })
    ) as LibraryPage
    expect(likes.items.map((work) => work.id)).toEqual(['302'])
    const otherLikes = store.call(
      'query',
      queryInput({ scope: 'likes', accountId: otherAccountId })
    ) as LibraryPage
    expect(otherLikes.items.map((work) => work.id)).toEqual(['301'])
    const favorites = store.call(
      'query',
      queryInput({ scope: 'favorites', accountId })
    ) as LibraryPage
    expect(favorites.items.map((work) => work.id)).toEqual(['301'])
  })

  it('removes one favorite from every folder and keeps other accounts and likes intact', () => {
    const store = createStore()
    const accountId = setupAccount(store)
    const otherAccountId = setupAccount(store, 'MS4wLjABAAAA_otheruser')
    const likesTaskId = randomUUID()
    const favoritesTaskId = randomUUID()
    const otherFavoritesTaskId = randomUUID()

    store.call('collectionCreate', { accountId, id: likesTaskId, mode: 'full' })
    store.call('saveCollectionPage', {
      accountId,
      taskId: likesTaskId,
      remoteId: REMOTE_ID,
      checkpointCursor: '0',
      requestCursor: '0',
      traversedCursors: ['0'],
      items: [makeWork('401', '作品一', 1700000000)],
      cursor: '0',
      hasMore: false
    })
    store.call('favoritesCreate', { accountId, id: favoritesTaskId })
    store.call('favoritesSavePage', {
      accountId,
      taskId: favoritesTaskId,
      remoteId: REMOTE_ID,
      stage: 'all',
      folderId: null,
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '0',
      hasMore: false,
      items: [makeWork('401', '作品一', 1700000000), makeWork('402', '作品二', 1700000100)]
    })
    store.call('favoritesSavePage', {
      accountId,
      taskId: favoritesTaskId,
      remoteId: REMOTE_ID,
      stage: 'folders',
      folderId: null,
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '0',
      hasMore: false,
      folders: [
        { id: '55', title: '壁纸', remoteCount: 2, coverUrl: null },
        { id: '66', title: '音乐', remoteCount: 1, coverUrl: null }
      ]
    })
    store.call('favoritesSavePage', {
      accountId,
      taskId: favoritesTaskId,
      remoteId: REMOTE_ID,
      stage: 'folder',
      folderId: '55',
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '0',
      hasMore: false,
      items: [makeWork('401', '作品一', 1700000000), makeWork('402', '作品二', 1700000100)]
    })
    store.call('favoritesSavePage', {
      accountId,
      taskId: favoritesTaskId,
      remoteId: REMOTE_ID,
      stage: 'folder',
      folderId: '66',
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '0',
      hasMore: false,
      items: [makeWork('401', '作品一', 1700000000)]
    })
    store.call('favoritesCreate', { accountId: otherAccountId, id: otherFavoritesTaskId })
    store.call('favoritesSavePage', {
      accountId: otherAccountId,
      taskId: otherFavoritesTaskId,
      remoteId: 'MS4wLjABAAAA_otheruser',
      stage: 'all',
      folderId: null,
      requestCursor: '0',
      traversedCursors: ['0'],
      cursor: '0',
      hasMore: false,
      items: [makeWork('401', '作品一', 1700000000)]
    })

    expect(
      store.call('savedItemRemove', { accountId, platform: 'douyin', workId: '401' })
    ).toEqual({ removed: 3 })
    expect(
      store.call('savedItemRemove', { accountId, platform: 'douyin', workId: '401' })
    ).toEqual({ removed: 0 })

    const favorites = store.call(
      'query',
      queryInput({ scope: 'favorites', accountId })
    ) as LibraryPage
    expect(favorites.items.map((work) => work.id)).toEqual(['402'])
    const wallpaper = store.call(
      'query',
      queryInput({ scope: 'folder', accountId, folderId: '55' })
    ) as LibraryPage
    expect(wallpaper.items.map((work) => work.id)).toEqual(['402'])
    const music = store.call(
      'query',
      queryInput({ scope: 'folder', accountId, folderId: '66' })
    ) as LibraryPage
    expect(music.items).toEqual([])
    const otherFavorites = store.call(
      'query',
      queryInput({ scope: 'favorites', accountId: otherAccountId })
    ) as LibraryPage
    expect(otherFavorites.items.map((work) => work.id)).toEqual(['401'])
    const likes = store.call(
      'query',
      queryInput({ scope: 'likes', accountId })
    ) as LibraryPage
    expect(likes.items.map((work) => work.id)).toEqual(['401'])
  })
})

describe('Store download library', () => {
  const meta: DownloadItemMetaInput = {
    title: '第一条',
    author: '作者甲',
    authorId: '999900001111',
    authorSecUid: 'MS4wLjABAAAA_abcdefgh',
    publishedAt: 1700000000,
    coverUrl: 'https://p3.douyinpic.com/cover.jpg',
    mediaType: 'video',
    isLive: false,
    durationMs: 15000,
    likeCount: 12,
    commentCount: 3,
    collectCount: 4,
    shareCount: 5,
    sourceUrl: 'https://www.douyin.com/video/101',
    sourceType: 'likes',
    videoWidth: 1920,
    videoHeight: 1080,
    videoFps: 60,
    videoBitrate: 5000,
    videoCodec: 'H.265',
    qualityLabel: '原画 1080p 60fps H.265',
    tags: ['旅行', '美食']
  }

  const files: DownloadFileSpec[] = [
    {
      kind: 'video',
      indexNo: 0,
      fileName: 'video.mp4',
      filePath: join(resolve('/data/media'), 'douyin', '999900001111', '101', 'video.mp4'),
      mimeType: 'video/mp4',
      sizeBytes: 1000,
      width: 1920,
      height: 1080
    },
    {
      kind: 'cover',
      indexNo: 0,
      fileName: 'cover.jpg',
      filePath: join(resolve('/data/media'), 'douyin', '999900001111', '101', 'cover.jpg'),
      mimeType: 'image/jpeg',
      sizeBytes: 100,
      width: null,
      height: null
    }
  ]

  it('snapshots metadata, tracks files, keeps completed files and manages folders', () => {
    const store = createStore()
    const accountId = setupAccount(store)
    const now = Date.now()
    const likesId = randomUUID()
    store.call('collectionCreate', { accountId, id: likesId, mode: 'full' })
    store.call('saveCollectionPage', {
      accountId,
      taskId: likesId,
      remoteId: REMOTE_ID,
      checkpointCursor: '0',
      requestCursor: '0',
      traversedCursors: ['0'],
      items: [makeWork('101', '第一条', 1700000000), makeWork('102', '第二条', 1700000100)],
      cursor: '0',
      hasMore: false
    })

    const taskId = randomUUID()
    const task = store.call('downloadCreateTask', {
      id: taskId,
      accountId,
      platform: 'douyin',
      source: 'likes',
      items: [
        { platform: 'douyin', workId: '101', title: '第一条' },
        { platform: 'douyin', workId: '102', title: '第二条' },
        { platform: 'douyin', workId: '101', title: '第一条' }
      ],
      now
    }) as DownloadTask
    expect(task).toMatchObject({ status: 'waiting', total: 2, pending: 2, success: 0 })
    const items = store.call('downloadTaskItems', { taskId }) as DownloadTaskItem[]
    expect(items.map((item) => item.workId)).toEqual(['101', '102'])
    expect(items[0]!.title).toBe('第一条')

    store.call('downloadUpdateTask', { taskId, status: 'running' })
    store.call('downloadTaskItemStatus', { taskId, platform: 'douyin', workId: '101', status: 'inflight' })
    store.call('downloadSaveItemMeta', {
      platform: 'douyin',
      workId: '101',
      sourceAccountId: accountId,
      sourceType: 'likes',
      meta,
      now
    })
    const saved = store.call('downloadSaveFiles', {
      platform: 'douyin',
      workId: '101',
      files
    }) as DownloadFileInfo[]
    expect(saved.map((file) => file.kind)).toEqual(['video', 'cover'])
    expect(saved[0]).toMatchObject({
      fileName: 'video.mp4',
      filePath: join(resolve('/data/media'), 'douyin', '999900001111', '101', 'video.mp4'),
      status: 'pending',
      downloadedBytes: 0,
      url: null
    })

    store.call('downloadFileProgress', {
      fileId: saved[0]!.id,
      downloadedBytes: 500,
      sizeBytes: 1000,
      status: 'downloading'
    })
    let item = store.call('downloadItem', { platform: 'douyin', workId: '101' }) as DownloadItemInfo
    expect(item).toMatchObject({
      status: 'downloading',
      totalFiles: 2,
      completedFiles: 0,
      totalBytes: 1100,
      downloadedBytes: 500,
      tags: ['旅行', '美食'],
      videoCodec: 'H.265',
      qualityLabel: '原画 1080p 60fps H.265'
    })

    store.call('downloadFileComplete', {
      fileId: saved[0]!.id,
      fileName: 'video.mp4',
      filePath: join(resolve('/data/media'), 'douyin', '999900001111', '101', 'video.mp4'),
      mimeType: 'video/mp4',
      sizeBytes: 1000,
      now
    })
    item = store.call('downloadItem', { platform: 'douyin', workId: '101' }) as DownloadItemInfo
    expect(item).toMatchObject({ completedFiles: 1, totalFiles: 2, downloadedBytes: 1000 })
    const completedFiles = store.call('downloadFilesByItem', {
      platform: 'douyin',
      workId: '101'
    }) as DownloadFileInfo[]
    expect(completedFiles[0]).toMatchObject({
      kind: 'video',
      status: 'completed',
      url: 'collecthub://local/' + saved[0]!.id
    })

    const resaved = store.call('downloadSaveFiles', {
      platform: 'douyin',
      workId: '101',
      files: [
        { ...files[0]!, fileName: 'other.mp4', filePath: '/other/video.mp4', sizeBytes: 50 },
        { ...files[1]!, sizeBytes: 200 }
      ]
    }) as DownloadFileInfo[]
    const videoFile = resaved.find((file) => file.kind === 'video')!
    expect(videoFile.filePath).toBe(
      join(resolve('/data/media'), 'douyin', '999900001111', '101', 'video.mp4')
    )
    expect(videoFile.sizeBytes).toBe(1000)
    expect(videoFile.status).toBe('completed')
    const coverFile = resaved.find((file) => file.kind === 'cover')!
    expect(coverFile.sizeBytes).toBe(200)
    expect(coverFile.status).toBe('pending')

    store.call('downloadFileFailed', { fileId: coverFile.id, error: 'network down' })
    store.call('downloadFileReset', { fileId: coverFile.id })
    const resetCover = (store.call('downloadFilesByItem', {
      platform: 'douyin',
      workId: '101'
    }) as DownloadFileInfo[]).find((file) => file.kind === 'cover')!
    expect(resetCover).toMatchObject({ status: 'pending', downloadedBytes: 0, error: null })

    store.call('downloadUpdateItemStatus', {
      platform: 'douyin',
      workId: '101',
      status: 'completed',
      now
    })
    store.call('downloadTaskItemStatus', { taskId, platform: 'douyin', workId: '101', status: 'completed' })

    store.call('downloadFolderChange', { action: 'create', name: '壁纸' })
    const folders = store.call('downloadFolders') as DownloadFolder[]
    expect(folders).toHaveLength(1)
    expect(folders[0]).toMatchObject({ title: '壁纸', count: 0 })
    store.call('downloadAddToFolder', {
      items: [{ platform: 'douyin', workId: '101' }],
      folderIds: [folders[0]!.id]
    })
    const foldersForWork = store.call('downloadFolders', {
      platform: 'douyin',
      workId: '101'
    }) as DownloadFolder[]
    expect(foldersForWork[0]).toMatchObject({ count: 1, included: true })

    const page = store.call(
      'downloadQuery',
      queryInput({
        scope: 'downloads',
        folderId: String(folders[0]!.id),
        search: '第一',
        sort: 'downloaded'
      })
    ) as DownloadPage
    expect(page.total).toBe(1)
    expect(page.items[0]).toMatchObject({
      workId: '101',
      title: '第一条',
      status: 'completed',
      mediaType: 'video',
      sourceType: 'likes'
    })
    const withFolders = store.call('downloadItem', { platform: 'douyin', workId: '101' }) as DownloadItemInfo
    expect(withFolders.folderIds).toEqual([folders[0]!.id])
    expect(withFolders.tags).toEqual(['旅行', '美食'])

    store.call('savePlayback', {
      platform: 'douyin',
      workId: '101',
      position: { seconds: 12.5, slide: 0, musicSeconds: 3 }
    })
    const detail = store.call('downloadItemDetail', {
      platform: 'douyin',
      workId: '101'
    }) as DownloadItemDetail
    expect(detail.accountName).toBeNull()
    expect(detail.progress).toEqual({ seconds: 12.5, slide: 0, musicSeconds: 3 })
    expect(detail.files).toHaveLength(2)

    const deleted = store.call('downloadDeleteItem', { platform: 'douyin', workId: '101' }) as {
      dirPath: string
      filePaths: string[]
    }
    expect(deleted.dirPath).toBe(join(resolve('/data/media'), 'douyin', '999900001111', '101'))
    expect(deleted.filePaths.sort()).toEqual([
      join(resolve('/data/media'), 'douyin', '999900001111', '101', 'cover.jpg'),
      join(resolve('/data/media'), 'douyin', '999900001111', '101', 'video.mp4')
    ])
    expect(store.call('downloadItem', { platform: 'douyin', workId: '101' })).toBeNull()
  })

  it('recalculates task states and clears finished history', () => {
    const store = createStore()
    const accountId = setupAccount(store)
    const taskId = randomUUID()
    const now = Date.now()
    store.call('downloadCreateTask', {
      id: taskId,
      accountId,
      platform: 'douyin',
      source: 'favorites',
      items: [
        { platform: 'douyin', workId: '301' },
        { platform: 'douyin', workId: '302' }
      ],
      now
    })
    store.call('downloadUpdateTask', { taskId, status: 'running' })
    store.call('downloadTaskItemStatus', { taskId, platform: 'douyin', workId: '301', status: 'completed' })
    store.call('downloadTaskItemStatus', {
      taskId,
      platform: 'douyin',
      workId: '302',
      status: 'failed',
      reason: '网络失败',
      errorCode: 'DOWNLOAD_NETWORK'
    })
    const partial = store.call('downloadRecalcTask', { taskId, now }) as DownloadTask
    expect(partial).toMatchObject({ status: 'partial', success: 1, failed: 1, pending: 0, inflight: 0 })
    expect(partial.errorReason).toContain('失败')

    store.call('downloadTaskItemStatus', { taskId, platform: 'douyin', workId: '302', status: 'pending' })
    const waiting = store.call('downloadUpdateTask', { taskId, status: 'running' }) as DownloadTask
    expect(waiting.status).toBe('running')
    store.call('downloadTaskItemStatus', { taskId, platform: 'douyin', workId: '302', status: 'skipped' })
    const completed = store.call('downloadRecalcTask', { taskId, now }) as DownloadTask
    expect(completed).toMatchObject({ status: 'completed', success: 1, skipped: 1, failed: 0 })

    store.call('downloadClearTasks')
    expect(store.call('downloadTasks')).toEqual([])

    const pausedId = randomUUID()
    const waitingId = randomUUID()
    store.call('downloadCreateTask', {
      id: pausedId,
      accountId,
      platform: 'douyin',
      source: 'likes',
      items: [{ platform: 'douyin', workId: '401' }],
      now
    })
    store.call('downloadUpdateTask', { taskId: pausedId, status: 'paused' })
    const stillPaused = store.call('downloadUpdateTask', {
      taskId: pausedId,
      status: 'running',
      expectStatus: 'waiting'
    }) as DownloadTask
    expect(stillPaused.status).toBe('paused')
    store.call('downloadCreateTask', {
      id: waitingId,
      accountId,
      platform: 'douyin',
      source: 'likes',
      items: [{ platform: 'douyin', workId: '402' }],
      now: now + 10
    })
    const picked = store.call('downloadNextTask') as DownloadTask | null
    expect(picked?.id).toBe(waitingId)
    expect((store.call('downloadNextTask') as DownloadTask | null)?.id ?? null).toBe(waitingId)
    store.call('downloadUpdateTask', { taskId: waitingId, status: 'paused' })
    expect(store.call('downloadNextTask')).toBeNull()
  })
})
