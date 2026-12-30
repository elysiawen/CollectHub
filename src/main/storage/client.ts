import { Worker } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, rmSync, rmdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { LOCAL_STORAGE_METHODS, type Inputs, type Replies } from './protocol'
import { AppError } from '../errors'

export interface LocalLibraryLocation {
  dir: string
  file: string
}

/**
 * The local library database lives inside the download directory itself
 * (for example F:\ce\local-library.db), so the folder and its database can be
 * copied or re-imported together after moving to another computer.
 */
export function localLibraryLocation(
  downloadRoot: string | null | undefined,
  userData: string
): LocalLibraryLocation {
  const root = downloadRoot?.trim()
  if (!root) {
    const dir = join(userData, 'local-library')
    return { dir, file: join(dir, 'local-library.db') }
  }
  const dir = resolve(root)
  return { dir, file: join(dir, 'local-library.db') }
}

export class WorkerDatabase {
  private readonly worker: Worker
  private next = 0
  private failed = false
  private readonly pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>()
  readonly ready: Promise<void>

  constructor(file: string, mode: 'online' | 'local' = 'online') {
    this.worker = new Worker(join(__dirname, 'database-worker.cjs'), {
      workerData: { file, mode }
    })
    this.ready = new Promise((resolve, reject) => {
      this.worker.on('message', (message) => {
        if ('ready' in message) {
          message.ready ? resolve() : reject(new AppError('STORAGE_ERROR', message.error))
          return
        }
        const pending = this.pending.get(message.id)
        if (!pending) return
        this.pending.delete(message.id)
        message.ok
          ? pending.resolve(message.data)
          : pending.reject(new AppError(message.error.code, message.error.message, message.error.detail))
      })
      const fail = () => {
        if (this.failed) return
        this.failed = true
        const error = new AppError('STORAGE_ERROR', '数据库工作线程已停止，操作未完成。')
        reject(error)
        for (const pending of this.pending.values()) pending.reject(error)
        this.pending.clear()
      }
      this.worker.on('error', fail)
      this.worker.on('exit', fail)
    })
  }

  async call<K extends keyof Inputs>(method: K, input: Inputs[K]): Promise<Replies[K]> {
    await this.ready
    if (this.failed) throw new AppError('STORAGE_ERROR', '数据库不可用，请重新启动应用。')
    return new Promise((resolve, reject) => {
      const id = ++this.next
      this.pending.set(id, { resolve, reject })
      this.worker.postMessage({ id, method, input })
    })
  }

  async close(): Promise<void> {
    try {
      await this.call('close', undefined)
    } finally {
      await this.worker.terminate().catch(() => undefined)
    }
  }
}

/**
 * Split storage facade: accounts, collections, settings, playback progress and
 * download tasks stay in the main database. The local-library database inside
 * the download directory stores only local files and their metadata/folders.
 */
export class Database {
  private readonly main: WorkerDatabase
  private local: WorkerDatabase | null = null
  private localFile: string | null = null
  private localRoot: string | null = null
  private libraryId = ''

  get localLibraryId(): string {
    return this.libraryId
  }

  constructor(file: string) {
    this.main = new WorkerDatabase(file, 'online')
  }

  async initializeLocal(userData: string): Promise<void> {
    const prefs = await this.main.call('preferences', undefined)
    await this.syncLocalLibraryLocation(prefs.downloadRoot, userData)
  }

  localFilePath(): string | null {
    return this.localFile
  }

  private async openLocal(file: string): Promise<void> {
    await this.closeLocal()
    const absolute = resolve(file)
    mkdirSync(dirname(absolute), { recursive: true })
    const worker = new WorkerDatabase(absolute, 'local')
    try {
      await worker.ready
    } catch (error) {
      await worker.close().catch(() => undefined)
      throw error
    }
    this.local = worker
    this.localFile = absolute
    this.libraryId = randomUUID()
  }

  private async closeLocal(): Promise<void> {
    const worker = this.local
    this.libraryId = ''
    this.local = null
    this.localFile = null
    if (worker) await worker.close().catch(() => undefined)
  }

  private async applyLocalRoot(root: string | null | undefined): Promise<void> {
    this.localRoot = root?.trim() || null
    await this.local?.call('localRootSet', { root: this.localRoot })
  }

  async syncLocalLibraryLocation(
    downloadRoot: string | null | undefined,
    userData: string
  ): Promise<void> {
    const target = localLibraryLocation(downloadRoot, userData).file
    if (this.localFile === target) {
      await this.applyLocalRoot(downloadRoot)
      return
    }
    if (this.local && this.localFile && !existsSync(target)) {
      const oldFile = this.localFile
      const previousRoot = this.localRoot
      mkdirSync(dirname(target), { recursive: true })
      await this.closeLocal()
      try {
        for (const suffix of ['', '-wal', '-shm']) {
          if (existsSync(oldFile + suffix)) copyFileSync(oldFile + suffix, target + suffix)
        }
        await this.openLocal(target)
        await this.applyLocalRoot(downloadRoot)
      } catch (error) {
        for (const suffix of ['', '-wal', '-shm']) {
          try {
            if (existsSync(target + suffix)) rmSync(target + suffix, { force: true })
          } catch {
            /* ignore cleanup errors */
          }
        }
        try {
          await this.openLocal(oldFile)
          await this.applyLocalRoot(previousRoot)
        } catch {
          /* keep the original failure */
        }
        throw error
      }
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          if (existsSync(oldFile + suffix)) rmSync(oldFile + suffix, { force: true })
        } catch {
          /* ignore cleanup errors */
        }
      }
      try {
        rmdirSync(dirname(oldFile))
      } catch {
        /* directory not empty or already gone */
      }
      await this.applyLocalRoot(downloadRoot)
      return
    }
    const previousFile = this.localFile
    const previousRoot = this.localRoot
    try {
      await this.openLocal(target)
    } catch (error) {
      if (previousFile) {
        try {
          await this.openLocal(previousFile)
          await this.applyLocalRoot(previousRoot)
        } catch {
          /* 保留打开目标本地库失败时的原始错误 */
        }
      }
      throw error
    }
    await this.applyLocalRoot(downloadRoot)
  }

  async call<K extends keyof Inputs>(method: K, input: Inputs[K]): Promise<Replies[K]> {
    if (LOCAL_STORAGE_METHODS.has(method as string)) {
      if (!this.local)
        throw new AppError('STORAGE_ERROR', '本地库数据库尚未就绪，请重新启动应用。')
      return this.local.call(method, input)
    }
    return this.main.call(method, input)
  }

  async close(): Promise<void> {
    const local = this.local
    this.local = null
    this.localFile = null
    this.localRoot = null
    await Promise.allSettled([
      local ? local.close() : Promise.resolve(),
      this.main.close()
    ])
  }
}
