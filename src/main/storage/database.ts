import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import type {
  DownloadFileInfo,
  DownloadFolder,
  DownloadItemDetail,
  DownloadItemInfo,
  DownloadPage,
  DownloadTask,
  DownloadTaskItem,
  InteractionTask,
  InteractionTaskItem
} from '../../shared/contracts'
import {
  LOCAL_STORAGE_METHODS,
  type Inputs,
  type Replies
} from './protocol'
import { AppError } from '../errors'
import { DownloadStore } from './downloads'
import { InteractionTaskStore } from './interactions'
import { migrate } from './schema'
import type { Row, StoreMode } from './base-store'
import { AccountStore, accountCommands } from './account-store'
import { CollectionStore, collectionCommands } from './collection-store'
import { LibraryStore, libraryCommands } from './library-store'
import { LocalLibraryStore, localCommands } from './local-store'
import { SettingsStore, settingsCommands } from './settings-store'
import {
  downloadCommands,
  interactionCommands,
  type StorageCommandMap
} from './command-registry'

export class Store {
  private readonly db: DatabaseSync
  private readonly mode: StoreMode
  private readonly file: string
  private readonly downloads: DownloadStore
  private readonly interactions: InteractionTaskStore
  private readonly tx: <T>(action: () => T) => T
  private readonly commands: StorageCommandMap

  constructor(file: string, mode: StoreMode = 'online') {
    this.mode = mode
    this.file = resolve(file)
    this.db = new DatabaseSync(file)
    this.tx = <T>(action: () => T): T => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const result = action()
        this.db.exec('COMMIT')
        return result
      } catch (error) {
        try {
          this.db.exec('ROLLBACK')
        } catch {
          /* the original failure is more useful */
        }
        throw error
      }
    }
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA temp_store=MEMORY;')
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;')
      migrate(this.db, mode)
      this.downloads = new DownloadStore(this.db, this.tx)
      this.interactions = new InteractionTaskStore(this.db, this.tx)
      const now = Date.now()
      if (mode === 'local') {
        this.db.prepare(`UPDATE local_files SET status='pending' WHERE status='downloading'`).run()
        this.db
          .prepare(`UPDATE local_items SET status='stopped', updatedAt=? WHERE status='downloading'`)
          .run(now)
      } else {
        this.db
          .prepare(
            `UPDATE collection_tasks SET status='paused', reason='应用退出或中断；可继续已保存进度。', errorCode='INTERRUPTED', updatedAt=? WHERE status='running'`
          )
          .run(now)
        this.db
          .prepare(
            `UPDATE saved_tasks SET status='paused', reason='应用退出或中断；可继续已保存进度。', errorCode='INTERRUPTED', updatedAt=? WHERE status='running'`
          )
          .run(now)
        this.db
          .prepare(
            `UPDATE download_tasks SET status='paused', errorReason='应用退出或中断；可继续已下载的进度。', updatedAt=? WHERE status IN ('waiting','running')`
          )
          .run(now)
        this.db.prepare(`UPDATE download_task_items SET status='pending' WHERE status='inflight'`).run()
        this.db
          .prepare(
            `UPDATE interaction_tasks SET status='paused', errorReason='应用退出或中断；可继续已取消的进度。', updatedAt=? WHERE status IN ('waiting','running')`
          )
          .run(now)
        this.db
          .prepare(
            `UPDATE interaction_task_items SET status='pending' WHERE status='inflight'`
          )
          .run()
      }
      const runtime = [this.db, this.mode, this.file, this.tx, this.downloads, this.interactions] as const
      const accounts = new AccountStore(...runtime)
      const collections = new CollectionStore(...runtime)
      const library = new LibraryStore(...runtime)
      const local = new LocalLibraryStore(...runtime)
      const settings = new SettingsStore(...runtime)
      this.commands = {
        sqliteVersion: () =>
          String((this.db.prepare('SELECT sqlite_version() AS v').get() as Row).v),
        close: () => {
          this.db.close()
          return null
        },
        ...accountCommands(accounts),
        ...collectionCommands(collections),
        ...libraryCommands(library),
        ...localCommands(local),
        ...settingsCommands(settings),
        ...downloadCommands(this.downloads),
        ...interactionCommands(this.interactions)
      }
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  call<K extends keyof Inputs>(method: K, input: Inputs[K]): Replies[K]
  call(method: string, input?: any): unknown
  call(method: string, input: any = {}): unknown {
    if (
      this.mode === 'local' &&
      method !== 'close' &&
      method !== 'sqliteVersion' &&
      !LOCAL_STORAGE_METHODS.has(method)
    )
      throw new AppError('INVALID_COMMAND', `本地库不支持的数据操作：${method}`)
    if (this.mode === 'online' && LOCAL_STORAGE_METHODS.has(method))
      throw new AppError('INVALID_COMMAND', `在线库不支持的数据操作：${method}`)
    const handler = this.commands[method]
    if (!handler) throw new AppError('INVALID_COMMAND', `不支持的数据操作：${method}`)
    return handler(input)
  }
}

export type {
  DownloadFileInfo,
  DownloadFolder,
  DownloadItemDetail,
  DownloadItemInfo,
  DownloadPage,
  DownloadTask,
  DownloadTaskItem,
  InteractionTask,
  InteractionTaskItem
}
