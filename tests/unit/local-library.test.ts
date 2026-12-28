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

  it('imports a local database, replaces current records and resolves relative paths', () => {
    const sourceDir = tempDir()
    const sourceFile = join(sourceDir, 'local-library.db')
    const source = openLocal(sourceFile)
    const now = Date.now()
    source.call('localRootSet', { root: '/old-root' })
    source.call('downloadEnsureItem', {
      platform: 'douyin',
      workId: '101',
      sourceAccountId: 'acc-1',
      sourceType: 'likes',
      now,
      seed: {
        platform: 'douyin',
        workId: '101',
        title: '来源作品',
        author: '作者',
        authorId: 'author-1',
        authorSecUid: null,
        publishedAt: 1700000000,
        coverUrl: null,
        mediaType: 'video',
        isLive: false,
        durationMs: 12000,
        likeCount: null,
        commentCount: null,
        collectCount: null,
        shareCount: null
      }
    })
    source.call('downloadSaveFiles', {
      platform: 'douyin',
      workId: '101',
      files: [
        {
          kind: 'video',
          indexNo: 0,
          fileName: 'video.mp4',
          filePath: '/old-root/douyin/author-1/101/video.mp4',
          mimeType: 'video/mp4',
          sizeBytes: 1000,
          width: 1920,
          height: 1080
        }
      ]
    })
    const files = source.call('downloadFilesByItem', {
      platform: 'douyin',
      workId: '101'
    }) as { id: number }[]
    source.call('downloadFileComplete', {
      fileId: files[0]!.id,
      fileName: 'video.mp4',
      filePath: '/old-root/douyin/author-1/101/video.mp4',
      mimeType: 'video/mp4',
      sizeBytes: 1000,
      now
    })
    source.call('downloadUpdateItemStatus', {
      platform: 'douyin',
      workId: '101',
      status: 'completed',
      now
    })
    source.call('downloadFolderChange', { action: 'create', name: '收藏夹分组' })
    const folders = source.call('downloadFolders', {}) as { id: number }[]
    source.call('downloadAddToFolder', {
      items: [{ platform: 'douyin', workId: '101' }],
      folderIds: [folders[0]!.id]
    })
    const destFile = join(tempDir(), 'local-library.db')
    const dest = openLocal(destFile)
    dest.call('localRootSet', { root: '/new-root' })
    dest.call('downloadEnsureItem', {
      platform: 'douyin',
      workId: '999',
      sourceAccountId: 'acc-old',
      sourceType: 'likes',
      now,
      seed: null
    })
    const result = dest.call('localLibraryImport', { file: sourceFile }) as {
      items: number
      files: number
      folders: number
    }
    expect(result).toEqual({ items: 1, files: 1, folders: 1 })
    expect(dest.call('downloadItem', { platform: 'douyin', workId: '999' })).toBeNull()

    const detail = dest.call('downloadItemDetail', {
      platform: 'douyin',
      workId: '101'
    }) as {
      item: { title: string; status: string; folderIds: number[] }
      files: { status: string; fileName: string; filePath: string }[]
      progress: unknown
    }
    expect(detail.item.title).toBe('来源作品')
    expect(detail.item.status).toBe('completed')
    expect(detail.item.folderIds).toEqual([folders[0]!.id])
    expect(detail.files).toHaveLength(1)
    expect(detail.files[0]!.filePath).toBe(
      join(resolve('/new-root'), 'douyin', 'author-1', '101', 'video.mp4')
    )
    expect(detail.progress).toBeNull()
    const raw = new DatabaseSync(destFile, { readOnly: true })
    try {
      const row = raw.prepare("SELECT filePath FROM local_files WHERE workId='101'").get() as {
        filePath: string
      }
      expect(row.filePath).toBe('douyin/author-1/101/video.mp4')
    } finally {
      raw.close()
    }
    expect(dest.call('downloadedOf', { items: [{ platform: 'douyin', workId: '101' }] })).toEqual([
      'douyin:101'
    ])
    expect(() => dest.call('downloadTasks', {})).toThrow(/本地库不支持的数据操作/)
  })

  it('rejects unsupported or current database files', () => {
    const dir = tempDir()
    const target = openLocal(join(dir, 'local-library.db'))
    const other = new Store(join(dir, 'online.sqlite'), 'online')
    stores.push({
      close: () => {
        try {
          other.call('close')
        } catch {
          /* already closed */
        }
      }
    })
    expect(() => target.call('localLibraryImport', { file: join(dir, 'online.sqlite') })).toThrow(
      /不是受支持的 CollectHub 本地库数据库/
    )
    expect(() =>
      target.call('localLibraryImport', { file: join(dir, 'local-library.db') })
    ).toThrow(/无需导入/)
    expect(() => target.call('localLibraryImport', { file: join(dir, 'missing.db') })).toThrow(
      /找不到所选本地库文件/
    )
  })
})
