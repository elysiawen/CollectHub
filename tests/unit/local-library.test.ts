import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Store } from '../../src/main/storage/database'
import { localLibraryLocation } from '../../src/main/storage/client'

const dirs: string[] = []
const stores: { close(): void }[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'collecthub-local-'))
  dirs.push(dir)
  return dir
}

function openLocal(file: string): Store {
  const store = new Store(file, 'local')
  stores.push({
    close: () => {
      try {
        store.call('close')
      } catch {
        /* already closed */
      }
    }
  })
  return store
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('local library split storage', () => {
  it('places the local database inside the download directory', () => {
    const userData = join(tmpdir(), 'collecthub-user-data')
    const root = join(tmpdir(), 'MyLibrary')
    const location = localLibraryLocation(root, userData)
    expect(location.dir).toBe(resolve(root))
    expect(location.file).toBe(join(resolve(root), 'local-library.db'))
    const fallback = localLibraryLocation(null, userData)
    expect(fallback.file).toBe(join(userData, 'local-library', 'local-library.db'))
  })

  it('stores tags in a shared dictionary and prunes unused entries on delete', () => {
    const file = join(tempDir(), 'local-library.db')
    const store = openLocal(file)
    const now = Date.now()
    const meta = (title: string, tags: string[]) => ({
      title,
      author: '作者',
      authorId: 'author-1',
      authorSecUid: null,
      publishedAt: 1700000000,
      coverUrl: null,
      mediaType: 'gallery' as const,
      isLive: false,
      durationMs: null,
      likeCount: null,
      commentCount: null,
      collectCount: null,
      shareCount: null,
      sourceUrl: null,
      sourceType: null,
      videoWidth: null,
      videoHeight: null,
      videoFps: null,
      videoBitrate: null,
      videoCodec: null,
      qualityLabel: null,
      tags
    })
    for (const [workId, tags] of [
      ['101', ['旅行', '摄影', '旅行']],
      ['102', ['旅行', '美食']]
    ] as const) {
      store.call('downloadSaveItemMeta', {
        platform: 'xhs',
        workId,
        sourceAccountId: 'acc-1',
        meta: meta(workId, [...tags]),
        now
      })
    }
    const tagsOf = (workId: string) =>
      (
        store.call('downloadItemDetail', { platform: 'xhs', workId }) as {
          item: { tags: string[] }
        }
      ).item.tags
    expect(tagsOf('101')).toEqual(['摄影', '旅行'])
    expect(tagsOf('102')).toEqual(['旅行', '美食'])
    const raw = new DatabaseSync(file, { readOnly: true })
    try {
      expect(raw.prepare('SELECT count(*) AS n FROM local_tags').get()).toEqual({ n: 3 })
      expect(raw.prepare('SELECT count(*) AS n FROM local_work_tags').get()).toEqual({ n: 4 })
    } finally {
      raw.close()
    }
    store.call('downloadDeleteItem', { platform: 'xhs', workId: '101' })
    const afterFirst = new DatabaseSync(file, { readOnly: true })
    try {
      expect(afterFirst.prepare('SELECT count(*) AS n FROM local_tags').get()).toEqual({ n: 2 })
    } finally {
      afterFirst.close()
    }
    store.call('downloadDeleteItem', { platform: 'xhs', workId: '102' })
    const afterSecond = new DatabaseSync(file, { readOnly: true })
    try {
      expect(afterSecond.prepare('SELECT count(*) AS n FROM local_tags').get()).toEqual({ n: 0 })
      expect(afterSecond.prepare('SELECT count(*) AS n FROM local_work_tags').get()).toEqual({
        n: 0
      })
    } finally {
      afterSecond.close()
    }
  })

  it('backs up account info and deletes all local data of an account', () => {
    const file = join(tempDir(), 'local-library.db')
    const store = openLocal(file)
    const now = Date.now()
    store.call('localRootSet', { root: tempDir() })
    store.call('localAccountSync', {
      accounts: [
        {
          accountId: 'acc-1',
          platform: 'douyin',
          name: '主号',
          nickname: '昵称',
          avatarUrl: 'https://example.com/avatar.png',
          remoteId: 'remote-1',
          updatedAt: now
        }
      ]
    })
    for (const [platform, workId, sourceAccountId] of [
      ['douyin', '101', 'acc-1'],
      ['douyin', '102', 'acc-1'],
      ['douyin', '103', 'acc-2']
    ] as const) {
      store.call('downloadEnsureItem', {
        platform,
        workId,
        sourceAccountId,
        sourceType: 'likes',
        now,
        seed: null
      })
    }
    store.call('downloadFolderChange', { action: 'create', name: '分组' })
    const folders = store.call('downloadFolders', {}) as { id: number }[]
    store.call('downloadAddToFolder', {
      items: [
        { platform: 'douyin', workId: '101' },
        { platform: 'douyin', workId: '103' }
      ],
      folderIds: [folders[0]!.id]
    })
    expect(store.call('localAccountSummary', { accountId: 'acc-1' })).toEqual({
      count: 2,
      totalBytes: 0
    })
    expect(store.call('localAccounts', undefined)).toEqual([
      expect.objectContaining({
        accountId: 'acc-1',
        nickname: '昵称',
        avatarUrl: 'https://example.com/avatar.png',
        itemCount: 2
      })
    ])
    expect(store.call('localAccount', { accountId: 'acc-1' })).toEqual(
      expect.objectContaining({ accountId: 'acc-1', itemCount: 2 })
    )
    expect(store.call('localAccount', { accountId: 'missing' })).toBeNull()

    const removed = store.call('localAccountDeleteData', { accountId: 'acc-1' }) as {
      dirs: { workId: string; dirPath: string | null }[]
      filePaths: string[]
    }
    expect(removed.dirs.map((entry) => entry.workId).sort()).toEqual(['101', '102'])
    expect(removed.filePaths).toEqual([])
    expect(store.call('downloadItem', { platform: 'douyin', workId: '101' })).toBeNull()
    expect(store.call('downloadItem', { platform: 'douyin', workId: '103' })).not.toBeNull()
    expect(store.call('localAccounts', undefined)).toEqual([])
    expect(store.call('localAccountSummary', { accountId: 'acc-1' })).toEqual({
      count: 0,
      totalBytes: 0
    })
    const afterFolders = store.call('downloadFolders', {
      platform: 'douyin',
      workId: '103'
    }) as { count: number; included: boolean }[]
    expect(afterFolders[0]!.count).toBe(1)
    expect(afterFolders[0]!.included).toBe(true)
  })

  it('uses completed downloaded files as local cover images', () => {
    const store = openLocal(join(tempDir(), 'covers.db'))
    const root = tempDir()
    const now = Date.now()
    store.call('localRootSet', { root })
    store.call('downloadEnsureItem', {
      platform: 'pixiv',
      workId: '200',
      sourceAccountId: 'acc-1',
      sourceType: 'favorites',
      now,
      seed: {
        platform: 'pixiv',
        workId: '200',
        title: '封面作品',
        author: '作者',
        authorId: 'author-1',
        authorSecUid: null,
        publishedAt: 1700000000,
        coverUrl: 'https://i.pximg.net/cover.jpg',
        mediaType: 'gallery',
        isLive: false,
        durationMs: null,
        likeCount: null,
        commentCount: null,
        collectCount: null,
        shareCount: null
      }
    })
    const saved = store.call('downloadSaveFiles', {
      platform: 'pixiv',
      workId: '200',
      files: [
        {
          kind: 'image',
          indexNo: 1,
          fileName: 'image_01.jpg',
          filePath: 'pixiv/author-1/200/image_01.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 100,
          width: 100,
          height: 100
        },
        {
          kind: 'cover',
          indexNo: 0,
          fileName: 'cover.jpg',
          filePath: 'pixiv/author-1/200/cover.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 10,
          width: 100,
          height: 100
        }
      ]
    }) as { id: number; kind: string; fileName: string; filePath: string }[]
    const image = saved.find((file) => file.kind === 'image')!
    const cover = saved.find((file) => file.kind === 'cover')!
    const readCover = () => {
      const item = store.call('downloadItem', { platform: 'pixiv', workId: '200' }) as {
        coverUrl: string | null
      }
      const page = store.call('downloadQuery', {
        scope: 'downloads',
        search: '',
        mediaType: 'all',
        year: null,
        month: null,
        sort: 'published',
        offset: 0,
        limit: 60
      }) as { items: { coverUrl: string | null }[] }
      return { detail: item.coverUrl, list: page.items[0]?.coverUrl }
    }
    expect(readCover()).toEqual({ detail: null, list: null })
    store.call('downloadFileComplete', {
      fileId: image.id,
      fileName: image.fileName,
      filePath: image.filePath,
      mimeType: 'image/jpeg',
      sizeBytes: 100,
      now
    })
    expect(readCover()).toEqual({
      detail: `collecthub://local/${image.id}`,
      list: `collecthub://local/${image.id}`
    })
    store.call('downloadFileComplete', {
      fileId: cover.id,
      fileName: cover.fileName,
      filePath: cover.filePath,
      mimeType: 'image/jpeg',
      sizeBytes: 10,
      now
    })
    expect(readCover()).toEqual({
      detail: `collecthub://local/${cover.id}`,
      list: `collecthub://local/${cover.id}`
    })
  })

  it('keeps year choices across pages and refreshes them after changes from either connection', () => {
    const file = join(tempDir(), 'local-library.db')
    const store = openLocal(file)
    const query = (offset: number, year: number | null = null) => store.call('downloadQuery', {
      scope: 'downloads', search: '', mediaType: 'all', year, month: null,
      sort: 'published', sortDir: 'desc', offset, limit: 1
    })
    const external = new DatabaseSync(file)
    try {
      external.exec(`INSERT INTO local_items(platform,workId,status,createdAt,updatedAt,publishedAt)
        VALUES ('pixiv','1','completed',1,1,1700000000), ('pixiv','2','completed',2,2,1650000000)`)
      expect(query(0).years).toEqual([2023, 2022])
      expect(query(1).items[0]?.workId).toBe('2')
      expect(query(0, 2022).years).toEqual([2023, 2022])
      external.exec(`UPDATE local_items SET publishedAt=1580000000 WHERE workId='2'`)
      expect(query(1).years).toEqual([2023, 2020])
      store.call('downloadDeleteItem', { platform: 'pixiv', workId: '1' })
      expect(query(0).years).toEqual([2020])
    } finally {
      external.close()
    }
  })

  it('migrates local databases to add account snapshots', () => {
    const sourceFile = join(tempDir(), 'local-library.db')
    const source = openLocal(sourceFile)
    source.call('close')
    const raw = new DatabaseSync(sourceFile)
    try {
      raw.exec('DROP TABLE local_accounts; PRAGMA user_version=2;')
    } finally {
      raw.close()
    }
    const migrated = openLocal(sourceFile)
    migrated.call('localAccountSync', {
      accounts: [
        {
          accountId: 'acc-legacy',
          platform: 'xhs',
          name: '旧库账号',
          nickname: null,
          avatarUrl: null,
          remoteId: null,
          updatedAt: 1000
        }
      ]
    })
    expect(migrated.call('localAccounts', undefined)).toEqual([
      expect.objectContaining({ accountId: 'acc-legacy', itemCount: 0 })
    ])

  })
})
