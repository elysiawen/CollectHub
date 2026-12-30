import { DatabaseSync } from 'node:sqlite'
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
  Filter,
  InteractionTask,
  InteractionTaskItem,
  LibraryPage,
  PlaybackPosition,
  Query,
  Theme,
  Work
} from '../../shared/contracts'
import { MAX_LIBRARY_YEAR, MIN_LIBRARY_YEAR } from '../../shared/contracts'
import {
  downloadContentSchema,
  playbackPreferencesSchema,
  shortcutActions,
  shortcutActionIds,
  themeSchema,
  type AppPreferences
} from '../../shared/preferences'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { LOCAL_STORAGE_METHODS, type PreferencesUpdate, type WorkSeed } from './protocol'
import { AppError } from '../errors'
import { DownloadStore } from './downloads'
import { InteractionTaskStore } from './interactions'

const SCHEMA_VERSION = 1
const LOCAL_SCHEMA_VERSION = 2
const validCursor = (cursor: string): boolean => /^[A-Za-z0-9_=\-+/:.]{1,300}$/.test(cursor)

const workYear = "CAST(strftime('%Y',w.publishedAt,'unixepoch','localtime') AS INTEGER)"
const workMonth = "CAST(strftime('%m',w.publishedAt,'unixepoch','localtime') AS INTEGER)"
const validWorkYear = `${workYear} BETWEEN ${MIN_LIBRARY_YEAR} AND ${MAX_LIBRARY_YEAR}`

const interactionSchema = `
CREATE TABLE IF NOT EXISTS interaction_tasks (
  id TEXT PRIMARY KEY,
  accountId TEXT NOT NULL,
  platform TEXT NOT NULL,
  action TEXT NOT NULL,
  source TEXT,
  status TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  pending INTEGER NOT NULL DEFAULT 0,
  inflight INTEGER NOT NULL DEFAULT 0,
  success INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  errorReason TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  finishedAt INTEGER
);
CREATE INDEX IF NOT EXISTS interaction_tasks_queue
  ON interaction_tasks(status, createdAt, id);
CREATE TABLE IF NOT EXISTS interaction_task_items (
  taskId TEXT NOT NULL REFERENCES interaction_tasks(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  coverUrl TEXT,
  position INTEGER NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  errorCode TEXT,
  updatedAt INTEGER NOT NULL,
  PRIMARY KEY(taskId, platform, workId),
  UNIQUE(taskId, position)
);
CREATE INDEX IF NOT EXISTS interaction_task_items_status
  ON interaction_task_items(taskId, status, position);
`

const onlineSchema = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  remoteId TEXT,
  nickname TEXT,
  avatarUrl TEXT,
  createdAt INTEGER NOT NULL,
  lastVerifiedAt INTEGER,
  UNIQUE(platform, remoteId)
);

CREATE TABLE works (
  platform TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  authorId TEXT NOT NULL DEFAULT '',
  authorSecUid TEXT,
  xsecToken TEXT,
  publishedAt INTEGER NOT NULL DEFAULT 0,
  coverUrl TEXT,
  mediaType TEXT NOT NULL DEFAULT 'video',
  isLive INTEGER NOT NULL DEFAULT 0,
  durationMs INTEGER,
  likeCount INTEGER,
  commentCount INTEGER,
  collectCount INTEGER,
  shareCount INTEGER,
  PRIMARY KEY(platform, id)
);
CREATE INDEX works_published ON works(publishedAt DESC, platform, id);
CREATE TABLE work_tags (
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY(platform, workId, tag)
);

CREATE TABLE account_items (
  accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  firstSeen INTEGER NOT NULL,
  likeOrder INTEGER NOT NULL DEFAULT 0,
  listRun INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(accountId, workId)
);
CREATE INDEX account_items_work ON account_items(platform, workId);
CREATE INDEX account_items_collected ON account_items(accountId, firstSeen DESC, workId DESC);
CREATE INDEX account_items_order ON account_items(accountId, listRun DESC, likeOrder);

CREATE TABLE checkpoints (
  accountId TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  cursor TEXT NOT NULL,
  hasMore INTEGER NOT NULL,
  listRun INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE collection_tasks (
  accountId TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL,
  mode TEXT NOT NULL,
  phase TEXT NOT NULL,
  status TEXT NOT NULL,
  cursor TEXT NOT NULL,
  backfillCursor TEXT,
  pages INTEGER NOT NULL DEFAULT 0,
  received INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  errorCode TEXT,
  updatedAt INTEGER NOT NULL,
  listRun INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE collection_cursors (
  taskId TEXT NOT NULL REFERENCES collection_tasks(id) ON DELETE CASCADE,
  phase TEXT NOT NULL,
  cursor TEXT NOT NULL,
  PRIMARY KEY(taskId, phase, cursor)
);

CREATE TABLE saved_items (
  accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  firstSeen INTEGER NOT NULL,
  listRun INTEGER NOT NULL DEFAULT 0,
  favoriteOrder INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(accountId, workId)
);
CREATE INDEX saved_items_work ON saved_items(platform, workId);
CREATE INDEX saved_items_order ON saved_items(accountId, listRun DESC, favoriteOrder);

CREATE TABLE saved_folders (
  accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  remoteCount INTEGER NOT NULL DEFAULT 0,
  coverUrl TEXT,
  seenRun TEXT NOT NULL,
  PRIMARY KEY(accountId, id)
);

CREATE TABLE saved_members (
  accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  folderId TEXT NOT NULL,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  seenRun TEXT NOT NULL,
  folderOrder INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(accountId, folderId, workId)
);
CREATE INDEX saved_members_work ON saved_members(platform, workId);
CREATE INDEX saved_members_order ON saved_members(accountId, folderId, folderOrder);

CREATE TABLE saved_tasks (
  accountId TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL,
  stage TEXT NOT NULL,
  folderId TEXT,
  cursor TEXT NOT NULL,
  status TEXT NOT NULL,
  pages INTEGER NOT NULL DEFAULT 0,
  received INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  errorCode TEXT,
  updatedAt INTEGER NOT NULL,
  listRun INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE saved_jobs (
  taskId TEXT NOT NULL REFERENCES saved_tasks(id) ON DELETE CASCADE,
  folderId TEXT NOT NULL,
  position INTEGER NOT NULL,
  cursor TEXT NOT NULL DEFAULT '0',
  completed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(taskId, folderId)
);
CREATE TABLE saved_cursors (
  taskId TEXT NOT NULL REFERENCES saved_tasks(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  cursor TEXT NOT NULL,
  PRIMARY KEY(taskId, scope, cursor)
);

CREATE TABLE playback_progress (
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  seconds REAL NOT NULL DEFAULT 0,
  slide INTEGER NOT NULL DEFAULT 0,
  musicSeconds REAL NOT NULL DEFAULT 0,
  updatedAt INTEGER NOT NULL,
  PRIMARY KEY(platform, workId)
);

CREATE TABLE download_tasks (
  id TEXT PRIMARY KEY,
  accountId TEXT NOT NULL,
  platform TEXT NOT NULL,
  source TEXT,
  status TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  pending INTEGER NOT NULL DEFAULT 0,
  inflight INTEGER NOT NULL DEFAULT 0,
  success INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  errorReason TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  finishedAt INTEGER
);
CREATE TABLE download_task_items (
  taskId TEXT NOT NULL REFERENCES download_tasks(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  coverUrl TEXT,
  position INTEGER NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  errorCode TEXT,
  updatedAt INTEGER NOT NULL,
  PRIMARY KEY(taskId, platform, workId),
  UNIQUE(taskId, position)
);
${interactionSchema}
`

const localSchema = `
CREATE TABLE local_items (
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  authorId TEXT NOT NULL DEFAULT '',
  authorSecUid TEXT,
  publishedAt INTEGER NOT NULL DEFAULT 0,
  coverUrl TEXT,
  mediaType TEXT NOT NULL DEFAULT 'video',
  isLive INTEGER NOT NULL DEFAULT 0,
  durationMs INTEGER,
  likeCount INTEGER,
  commentCount INTEGER,
  collectCount INTEGER,
  shareCount INTEGER,
  sourceUrl TEXT,
  sourceAccountId TEXT,
  sourceType TEXT,
  status TEXT NOT NULL,
  totalFiles INTEGER NOT NULL DEFAULT 0,
  completedFiles INTEGER NOT NULL DEFAULT 0,
  totalBytes INTEGER NOT NULL DEFAULT 0,
  downloadedBytes INTEGER NOT NULL DEFAULT 0,
  videoWidth INTEGER,
  videoHeight INTEGER,
  videoFps INTEGER,
  videoBitrate INTEGER,
  videoCodec TEXT,
  qualityLabel TEXT,
  errorReason TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  completedAt INTEGER,
  PRIMARY KEY(platform, workId)
);
CREATE INDEX local_items_updated ON local_items(updatedAt DESC, workId DESC);
CREATE INDEX local_items_published ON local_items(publishedAt DESC, workId DESC);

CREATE TABLE local_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  kind TEXT NOT NULL,
  indexNo INTEGER NOT NULL DEFAULT 0,
  fileName TEXT NOT NULL,
  filePath TEXT NOT NULL,
  mimeType TEXT,
  sizeBytes INTEGER,
  downloadedBytes INTEGER NOT NULL DEFAULT 0,
  width INTEGER,
  height INTEGER,
  status TEXT NOT NULL,
  error TEXT,
  createdAt INTEGER NOT NULL,
  completedAt INTEGER
);
CREATE UNIQUE INDEX local_files_key ON local_files(platform, workId, kind, indexNo);

CREATE TABLE local_folders (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL UNIQUE);
CREATE TABLE local_members (
  folderId INTEGER NOT NULL REFERENCES local_folders(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  PRIMARY KEY(folderId, platform, workId)
);
CREATE INDEX local_members_work ON local_members(platform, workId);
CREATE TABLE local_tags (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE local_work_tags (
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  tagId INTEGER NOT NULL REFERENCES local_tags(id) ON DELETE CASCADE,
  PRIMARY KEY(platform, workId, tagId)
) WITHOUT ROWID;
CREATE INDEX local_work_tags_tag ON local_work_tags(tagId, platform, workId);
`

const localTables = [
  'local_items',
  'local_files',
  'local_folders',
  'local_members',
  'local_tags',
  'local_work_tags'
] as const

const localCopyColumns: Record<(typeof localTables)[number], string> = {
  local_items:
    'platform, workId, title, author, authorId, authorSecUid, publishedAt, coverUrl, mediaType, isLive, durationMs, likeCount, commentCount, collectCount, shareCount, sourceUrl, sourceAccountId, sourceType, status, totalFiles, completedFiles, totalBytes, downloadedBytes, videoWidth, videoHeight, videoFps, videoBitrate, videoCodec, qualityLabel, errorReason, createdAt, updatedAt, completedAt',
  local_files:
    'id, platform, workId, kind, indexNo, fileName, filePath, mimeType, sizeBytes, downloadedBytes, width, height, status, error, createdAt, completedAt',
  local_folders: 'id, title',
  local_members: 'folderId, platform, workId',
  local_tags: 'id, name',
  local_work_tags: 'platform, workId, tagId'
}

type Row = Record<string, any>

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => '\\' + match)
}

function mapAccount(row: Row): Account {
  return {
    id: String(row.id),
    platform: String(row.platform),
    name: String(row.name),
    remoteId: row.remoteId == null ? null : String(row.remoteId),
    nickname: row.nickname == null ? null : String(row.nickname),
    avatarUrl: row.avatarUrl == null ? null : String(row.avatarUrl),
    createdAt: Number(row.createdAt),
    lastVerifiedAt: row.lastVerifiedAt == null ? null : Number(row.lastVerifiedAt)
  }
}

function mapWork(row: Row): Work {
  return {
    platform: String(row.platform),
    id: String(row.id),
    title: String(row.title ?? ''),
    author: String(row.author ?? ''),
    authorId: String(row.authorId ?? ''),
    authorSecUid: row.authorSecUid == null ? null : String(row.authorSecUid),
    publishedAt: Number(row.publishedAt ?? 0),
    coverUrl: row.coverUrl == null ? null : String(row.coverUrl),
    mediaType: row.mediaType === 'gallery' ? 'gallery' : 'video',
    isLive: !!row.isLive,
    durationMs: row.durationMs == null ? null : Number(row.durationMs),
    ...(row.xsecToken == null ? {} : { xsecToken: String(row.xsecToken) }),
    ...(row.firstSeen === undefined ? {} : { firstSeen: Number(row.firstSeen) }),
    ...(row.downloaded === undefined ? {} : { downloaded: !!row.downloaded })
  }
}

export class Store {
  private readonly db: DatabaseSync
  private readonly mode: 'online' | 'local'
  private readonly file: string
  private readonly downloads: DownloadStore
  private readonly interactions: InteractionTaskStore
  private readonly tx: <T>(action: () => T) => T

  constructor(file: string, mode: 'online' | 'local' = 'online') {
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
      const version = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
      const expectedVersion = mode === 'local' ? LOCAL_SCHEMA_VERSION : SCHEMA_VERSION
      if (version.user_version > expectedVersion)
        throw new Error('Database version is newer than this application')
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;')
      if (version.user_version < expectedVersion) {
        this.db.exec('BEGIN IMMEDIATE')
        try {
          if (version.user_version === 0) {
            this.db.exec(mode === 'local' ? localSchema : onlineSchema)
          } else if (mode === 'local' && version.user_version < 2) {
            // Unreleased: reset tag storage to the normalized schema without migrating old tags.
            this.db.exec(`
              DROP TABLE IF EXISTS local_tags;
              CREATE TABLE local_tags (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL UNIQUE
              );
              CREATE TABLE local_work_tags (
                platform TEXT NOT NULL,
                workId TEXT NOT NULL,
                tagId INTEGER NOT NULL REFERENCES local_tags(id) ON DELETE CASCADE,
                PRIMARY KEY(platform, workId, tagId)
              ) WITHOUT ROWID;
              CREATE INDEX local_work_tags_tag ON local_work_tags(tagId, platform, workId);
            `)
          }
          this.db.exec(`PRAGMA user_version=${expectedVersion}`)
          this.db.exec('COMMIT')
        } catch (error) {
          try {
            this.db.exec('ROLLBACK')
          } catch {
            /* keep original error */
          }
          throw error
        }
      }
      if (mode === 'online') this.db.exec(interactionSchema)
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
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private row(sql: string, ...params: (string | number | null)[]): Row | undefined {
    return this.db.prepare(sql).get(...params) as Row | undefined
  }

  private rows(sql: string, ...params: (string | number | null)[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[]
  }

  private setting(key: string): string | null {
    const row = this.row('SELECT value FROM settings WHERE key=?', key)
    return row ? String(row.value) : null
  }

  private setSetting(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO settings(key, value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key, value)
  }

  private deleteSetting(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key=?').run(key)
  }

  private boolSetting(key: string, fallback: boolean): boolean {
    const value = this.setting(key)
    return value === null ? fallback : value === '1'
  }

  private numSetting(key: string, fallback: number): number {
    const value = this.setting(key)
    if (value === null) return fallback
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }

  private account(accountId: string): Account {
    const row = this.row('SELECT * FROM accounts WHERE id=?', accountId)
    if (!row) throw new AppError('ACCOUNT_NOT_FOUND', '账号不存在，请重新选择。')
    return mapAccount(row)
  }

  private saveWork(work: Work): void {
    this.db
      .prepare(
        `INSERT INTO works(platform, id, title, author, authorId, authorSecUid, xsecToken, publishedAt, coverUrl, mediaType, isLive, durationMs)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(platform, id) DO UPDATE SET
          title=excluded.title, author=excluded.author,
          authorId=CASE WHEN excluded.authorId<>'' THEN excluded.authorId ELSE works.authorId END,
          authorSecUid=COALESCE(excluded.authorSecUid, works.authorSecUid),
          xsecToken=COALESCE(excluded.xsecToken, works.xsecToken),
          publishedAt=excluded.publishedAt,
          coverUrl=COALESCE(excluded.coverUrl, works.coverUrl),
          mediaType=excluded.mediaType, isLive=excluded.isLive,
          durationMs=COALESCE(works.durationMs, excluded.durationMs)`
      )
      .run(
        work.platform,
        work.id,
        work.title,
        work.author,
        work.authorId ?? '',
        work.authorSecUid ?? null,
        work.xsecToken ?? null,
        work.publishedAt,
        work.coverUrl,
        work.mediaType,
        work.isLive ? 1 : 0,
        work.durationMs ?? null
      )
  }

  // ---------------------------------------------------------------- accounts

  accounts(): Account[] {
    const list = this.rows('SELECT * FROM accounts ORDER BY createdAt ASC, id ASC').map(mapAccount)
    const raw = this.setting('accountOrder')
    if (!raw) return list
    let order: unknown
    try {
      order = JSON.parse(raw)
    } catch {
      return list
    }
    if (!Array.isArray(order)) return list
    const position = new Map<string, number>()
    for (const id of order) {
      if (typeof id === 'string' && !position.has(id)) position.set(id, position.size)
    }
    return [...list].sort((a, b) => {
      const ai = position.get(a.id)
      const bi = position.get(b.id)
      if (ai === undefined && bi === undefined) return 0
      if (ai === undefined) return 1
      if (bi === undefined) return -1
      return ai - bi
    })
  }

  reorderAccounts(input: { accountIds: string[] }): Account[] {
    return this.tx(() => {
      const known = new Set(this.rows('SELECT id FROM accounts').map((row) => String(row.id)))
      const seen = new Set<string>()
      for (const id of input.accountIds) {
        if (!known.has(id) || seen.has(id))
          throw new AppError('INVALID_INPUT', '账号排序参数无效。')
        seen.add(id)
      }
      this.setSetting('accountOrder', JSON.stringify(input.accountIds))
      return this.accounts()
    })
  }

  createAccount(input: { id: string; platform: string; name: string; now: number }): Account {
    this.db
      .prepare('INSERT INTO accounts(id, platform, name, createdAt) VALUES(?,?,?,?)')
      .run(input.id, input.platform, input.name, input.now)
    return this.account(input.id)
  }

  renameAccount(input: { accountId: string; name: string }): Account {
    this.account(input.accountId)
    this.db.prepare('UPDATE accounts SET name=? WHERE id=?').run(input.name, input.accountId)
    return this.account(input.accountId)
  }

  deleteAccount(input: { accountId: string }): null {
    this.account(input.accountId)
    return this.tx(() => {
      this.db.prepare('DELETE FROM accounts WHERE id=?').run(input.accountId)
      this.deleteSetting(`likeSeq:${input.accountId}`)
      const activeAccountId = this.setting('activeAccountId')
      if (activeAccountId === input.accountId) {
        const next = this.accounts()[0]
        if (next) this.setSetting('activeAccountId', next.id)
        else this.deleteSetting('activeAccountId')
      }
      this.db
        .prepare(
          'DELETE FROM download_task_items WHERE taskId IN (SELECT id FROM download_tasks WHERE accountId=?)'
        )
        .run(input.accountId)
      this.db.prepare('DELETE FROM download_tasks WHERE accountId=?').run(input.accountId)
      this.db
        .prepare(
          'DELETE FROM interaction_task_items WHERE taskId IN (SELECT id FROM interaction_tasks WHERE accountId=?)'
        )
        .run(input.accountId)
      this.db.prepare('DELETE FROM interaction_tasks WHERE accountId=?').run(input.accountId)
      return null
    })
  }

  bindAccount(input: {
    accountId: string
    remoteId: string
    nickname: string
    avatarUrl: string | null
    verifiedAt: number
  }): Account {
    const account = this.account(input.accountId)
    if (account.remoteId && account.remoteId !== input.remoteId)
      throw new AppError('IDENTITY_MISMATCH', '当前登录的账号不是这个账号，请切换回原账号后重试。')
    const duplicate = this.row(
      'SELECT id FROM accounts WHERE platform=? AND remoteId=? AND id<>?',
      account.platform,
      input.remoteId,
      account.id
    )
    if (duplicate)
      throw new AppError('DUPLICATE_ACCOUNT', '这个账号已经添加过了，请切换到已有账号。')
    this.db
      .prepare(
        'UPDATE accounts SET remoteId=?, nickname=?, avatarUrl=?, lastVerifiedAt=? WHERE id=?'
      )
      .run(input.remoteId, input.nickname, input.avatarUrl, input.verifiedAt, account.id)
    return this.account(account.id)
  }

  // ------------------------------------------------------------- preferences

  preferences(): AppPreferences {
    const downloadContent = downloadContentSchema.parse({
      video: this.boolSetting('download.video', true),
      images: this.boolSetting('download.images', true),
      liveVideos: this.boolSetting('download.liveVideos', true),
      music: this.boolSetting('download.music', true),
      cover: this.boolSetting('download.cover', true)
    })
    const shortcuts: Record<string, string> = {}
    for (const id of shortcutActionIds) shortcuts[id] = this.setting(`shortcut.${id}`) ?? shortcutActions[id].key
    const base = {
      volume: this.numSetting('playback.volume', 0.5),
      speed: this.numSetting('playback.speed', 1),
      continuous: this.boolSetting('playback.continuous', true),
      autoplay: this.boolSetting('playback.autoplay', true),
      seekStep: Math.round(this.numSetting('playback.seekStep', 5)),
      shortcuts
    }
    const parsed = playbackPreferencesSchema.safeParse(base)
    const playback = parsed.success
      ? parsed.data
      : playbackPreferencesSchema.parse({ ...base, shortcuts: undefined })
    return {
      downloadRoot: this.setting('downloadRoot') ?? '',
      downloadContent,
      playback,
      closeToTray: this.boolSetting('window.closeToTray', true)
    }
  }

  updatePreferences(patch: PreferencesUpdate): AppPreferences {
    if (patch.downloadRoot !== undefined) {
      const root = patch.downloadRoot.trim()
      if (root) this.setSetting('downloadRoot', root)
      else this.deleteSetting('downloadRoot')
    }
    if (patch.closeToTray !== undefined)
      this.setSetting('window.closeToTray', patch.closeToTray ? '1' : '0')
    if (patch.downloadContent) {
      for (const key of ['video', 'images', 'liveVideos', 'music', 'cover'] as const) {
        const value = patch.downloadContent[key]
        if (value !== undefined) this.setSetting(`download.${key}`, value ? '1' : '0')
      }
    }
    if (patch.playback) {
      const p = patch.playback
      if (p.volume !== undefined) this.setSetting('playback.volume', String(p.volume))
      if (p.speed !== undefined) this.setSetting('playback.speed', String(p.speed))
      if (p.continuous !== undefined) this.setSetting('playback.continuous', p.continuous ? '1' : '0')
      if (p.autoplay !== undefined) this.setSetting('playback.autoplay', p.autoplay ? '1' : '0')
      if (p.seekStep !== undefined) this.setSetting('playback.seekStep', String(p.seekStep))
      if (p.shortcuts) {
        const current = this.preferences().playback.shortcuts as Record<string, string>
        const merged: Record<string, string> = { ...current }
        for (const [id, key] of Object.entries(p.shortcuts)) {
          if (!shortcutActionIds.includes(id as never)) throw new AppError('INVALID_INPUT', '不支持的自定义快捷键。')
          merged[id] = key ?? 'None'
        }
        const values = Object.values(merged).filter((key) => key !== 'None')
        if (new Set(values).size !== values.length)
          throw new AppError('INVALID_INPUT', '快捷键不能重复，请先调整冲突的按键。')
        const valid = playbackPreferencesSchema.safeParse({
          ...this.preferences().playback,
          shortcuts: merged
        })
        if (!valid.success) throw new AppError('INVALID_INPUT', '快捷键设置无效。')
        for (const [id, key] of Object.entries(merged)) this.setSetting(`shortcut.${id}`, key)
      }
    }
    return this.preferences()
  }

  // ---------------------------------------------------------------- likes

  checkpoint(accountId: string): { cursor: string; hasMore: boolean } | null {
    const row = this.row('SELECT cursor, hasMore FROM checkpoints WHERE accountId=?', accountId)
    return row ? { cursor: String(row.cursor), hasMore: !!row.hasMore } : null
  }

  collection(accountId: string): CollectionTask | null {
    const row = this.row('SELECT * FROM collection_tasks WHERE accountId=?', accountId)
    if (!row) return null
    return {
      id: String(row.id),
      accountId: String(row.accountId),
      platform: String(row.platform),
      mode: row.mode,
      phase: row.phase,
      status: row.status,
      cursor: String(row.cursor),
      backfillCursor: row.backfillCursor == null ? null : String(row.backfillCursor),
      pages: Number(row.pages),
      received: Number(row.received),
      added: Number(row.added),
      reason: row.reason == null ? null : String(row.reason),
      errorCode: row.errorCode == null ? null : String(row.errorCode),
      updatedAt: Number(row.updatedAt)
    }
  }

  private requireCollection(accountId: string, taskId: string): CollectionTask {
    const task = this.collection(accountId)
    if (!task || task.id !== taskId) throw new AppError('TASK_NOT_FOUND', '采集任务不存在或已被替换。')
    return task
  }

  collectionCreate(input: { accountId: string; id: string; mode: 'new' | 'full' }): CollectionTask {
    return this.tx(() => {
      const account = this.account(input.accountId)
      const previous = this.collection(input.accountId)
      const now = Date.now()
      if (input.mode === 'full' && previous && previous.status !== 'completed') {
        this.db
          .prepare(
            `UPDATE collection_tasks SET status='running', reason=NULL, errorCode=NULL, updatedAt=? WHERE accountId=? AND id=?`
          )
          .run(now, input.accountId, previous.id)
        return this.collection(input.accountId)!
      }
      if (input.mode !== 'full' && previous && previous.status !== 'completed')
        throw new AppError('TASK_INCOMPLETE', '请先继续或停止未完成的采集任务，再开始新的采集。')
      const saved = this.checkpoint(input.accountId)
      const phase = input.mode === 'new' ? 'head' : 'backfill'
      const cursor = phase === 'backfill' && saved?.hasMore ? saved.cursor : '0'
      const run =
        cursor === '0'
          ? this.nextListRun('account_items', input.accountId)
          : Number(
              this.row('SELECT listRun FROM checkpoints WHERE accountId=?', input.accountId)!.listRun
            )
      this.db.prepare('DELETE FROM collection_tasks WHERE accountId=?').run(input.accountId)
      this.db
        .prepare(
          `INSERT INTO collection_tasks(accountId, id, platform, mode, phase, status, cursor, updatedAt, listRun)
           VALUES(?,?,?,?,?,'running',?,?,?)`
        )
        .run(input.accountId, input.id, account.platform, input.mode, phase, cursor, now, run)
      return this.collection(input.accountId)!
    })
  }

  collectionAbort(input: { accountId: string; taskId: string }): null {
    this.db
      .prepare('DELETE FROM collection_tasks WHERE accountId=? AND id=?')
      .run(input.accountId, input.taskId)
    return null
  }

  collectionUpdate(input: {
    accountId: string
    taskId: string
    status: CollectionTask['status']
    reason: string | null
    errorCode?: string | null
  }): CollectionTask {
    return this.tx(() => {
      const task = this.requireCollection(input.accountId, input.taskId)
      if (input.status === 'paused' && task.status !== 'running') return task
      if (input.status === 'running' && task.status === 'completed')
        throw new AppError('NO_MORE', '本轮任务已经结束，可使用采集新增检查新增。')
      if (task.status !== 'completed')
        this.db
          .prepare(
            `UPDATE collection_tasks SET status=?, reason=?, errorCode=?, updatedAt=? WHERE accountId=? AND id=?`
          )
          .run(input.status, input.reason, input.errorCode ?? null, Date.now(), input.accountId, input.taskId)
      return this.collection(input.accountId)!
    })
  }

  // A fresh scan starts at the top. Subsequent pages keep its run and API order.
  private nextListRun(table: 'account_items' | 'saved_items', accountId: string): number {
    const row = this.row(`SELECT MAX(listRun) AS latest FROM ${table} WHERE accountId=?`, accountId)
    return Number(row?.latest ?? 0) + 1
  }

  private saveListItems(
    account: Account,
    items: Work[],
    now: number,
    source: 'likes' | 'favorites',
    mode: 'full' | 'new' | 'folder'
  ): { added: number; known: number } {
    const likes = source === 'likes'
    const table = likes ? 'account_items' : 'saved_items'
    const order = likes ? 'likeOrder' : 'favoriteOrder'
    const tasks = likes ? 'collection_tasks' : 'saved_tasks'
    // Works discovered only through folders belong after synced favorites.
    const run =
      mode === 'folder'
        ? 0
        : Number(this.row(`SELECT listRun FROM ${tasks} WHERE accountId=?`, account.id)!.listRun)
    const last = this.row(
      `SELECT MAX(${order}) AS position FROM ${table} WHERE accountId=? AND listRun=?`,
      account.id,
      run
    )
    let position = Number(last?.position ?? 0)
    let added = 0
    let known = 0
    const insert = this.db.prepare(
      `INSERT INTO ${table}(accountId, platform, workId, firstSeen, listRun, ${order})
       VALUES(?,?,?,?,?,?) ON CONFLICT(accountId, workId) DO NOTHING`
    )
    const refresh =
      mode === 'full' && run > 0
        ? this.db.prepare(
            `UPDATE ${table} SET listRun=?, ${order}=? WHERE accountId=? AND workId=? AND listRun<?`
          )
        : null
    const seen = new Set<string>()
    for (const item of items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      this.saveWork(item)
      position += 1
      const result = insert.run(account.id, account.platform, item.id, now, run, position)
      if (result.changes) added += 1
      else {
        known += 1
        refresh?.run(run, position, account.id, item.id, run)
      }
    }
    return { added, known }
  }

  saveCollectionPage(input: {
    accountId: string
    taskId: string
    remoteId: string
    checkpointCursor: string
    requestCursor: string
    traversedCursors: string[]
    items: Work[]
    cursor: string
    hasMore: boolean
  }): CollectionTask {
    return this.tx(() => {
      const account = this.account(input.accountId)
      if (!account.remoteId || account.remoteId !== input.remoteId)
        throw new AppError('IDENTITY_MISMATCH', '登录的账号与当前账号不一致，请重新登录该账号。')
      const task = this.requireCollection(input.accountId, input.taskId)
      const anchor = input.checkpointCursor
      const cursors = input.traversedCursors
      if (task.status !== 'running' || task.cursor !== anchor)
        throw new AppError('CANCELLED', '任务已暂停或断点已变化，本页未保存。')
      if (
        !cursors.length ||
        cursors.length > 6 ||
        cursors[0] !== anchor ||
        cursors.at(-1) !== input.requestCursor ||
        new Set(cursors).size !== cursors.length ||
        cursors.some((cursor) => !validCursor(cursor) || this.usedCursor(task.id, task.phase, cursor))
      )
        throw new AppError('CURSOR_STALLED', '分页探查路径无效或出现循环，原断点未推进。')
      if (
        input.hasMore &&
        (!input.items.length ||
          cursors.includes(input.cursor) ||
          this.usedCursor(task.id, task.phase, input.cursor))
      )
        throw new AppError('CURSOR_STALLED', '出现重复游标或异常空页，已暂停且未推进断点。')
      const insertCursor = this.db.prepare('INSERT INTO collection_cursors VALUES(?,?,?)')
      for (const cursor of cursors) insertCursor.run(task.id, task.phase, cursor)
      const now = Date.now()
      const result = this.saveListItems(account, input.items, now, 'likes', task.mode)
      let phase = task.phase
      let cursor = input.cursor
      let status: CollectionTask['status'] = 'running'
      let reason: string | null = null
      if (task.phase === 'head') {
        if (result.known > 0) {
          status = 'completed'
          reason =
            result.added > 0
              ? '已采集新增内容，遇到已采集过的作品后停止。'
              : '没有新增内容，已遇到已采集过的作品。'
          cursor = '0'
        } else if (!input.hasMore) {
          status = 'completed'
          reason = '平台已返回列表末尾，没有更多新增。'
          cursor = '0'
        }
      } else {
        this.db
          .prepare(
            `INSERT INTO checkpoints(accountId, cursor, hasMore, listRun)
             SELECT accountId, ?, ?, listRun FROM collection_tasks WHERE accountId=?
             ON CONFLICT(accountId) DO UPDATE SET cursor=excluded.cursor, hasMore=excluded.hasMore,
               listRun=excluded.listRun`
          )
          .run(input.hasMore ? input.cursor : '0', input.hasMore ? 1 : 0, input.accountId)
        if (!input.hasMore) {
          status = 'completed'
          reason = '平台已返回列表末尾。'
          cursor = '0'
        }
      }
      this.db
        .prepare(
          `UPDATE collection_tasks SET phase=?, cursor=?, status=?, pages=pages+1, received=received+?, added=added+?,
            reason=?, errorCode=NULL, updatedAt=? WHERE accountId=? AND id=?`
        )
        .run(
          phase,
          cursor,
          status,
          input.items.length,
          result.added,
          reason,
          now,
          input.accountId,
          task.id
        )
      return this.collection(input.accountId)!
    })
  }

  private usedCursor(taskId: string, phase: string, cursor: string): boolean {
    return !!this.row(
      'SELECT 1 FROM collection_cursors WHERE taskId=? AND phase=? AND cursor=?',
      taskId,
      phase,
      cursor
    )
  }

  private usedSavedCursor(taskId: string, scope: string, cursor: string): boolean {
    return !!this.row(
      'SELECT 1 FROM saved_cursors WHERE taskId=? AND scope=? AND cursor=?',
      taskId,
      scope,
      cursor
    )
  }

  // -------------------------------------------------------------- favorites

  favorites(accountId: string): FavoritesTask | null {
    const row = this.row('SELECT * FROM saved_tasks WHERE accountId=?', accountId)
    if (!row) return null
    const counts = this.row(
      `SELECT count(*) AS foldersTotal, COALESCE(sum(completed),0) AS foldersDone FROM saved_jobs WHERE taskId=?`,
      String(row.id)
    ) as Row
    let folderTitle: string | null = null
    if (row.folderId) {
      const folder = this.row(
        'SELECT title FROM saved_folders WHERE accountId=? AND id=?',
        accountId,
        String(row.folderId)
      )
      folderTitle = folder ? String(folder.title) : null
    }
    return {
      id: String(row.id),
      accountId: String(row.accountId),
      platform: String(row.platform),
      stage: row.stage,
      folderId: row.folderId == null ? null : String(row.folderId),
      folderTitle,
      cursor: String(row.cursor),
      status: row.status,
      pages: Number(row.pages),
      received: Number(row.received),
      added: Number(row.added),
      foldersDone: Number(counts.foldersDone),
      foldersTotal: Number(counts.foldersTotal),
      reason: row.reason == null ? null : String(row.reason),
      errorCode: row.errorCode == null ? null : String(row.errorCode),
      updatedAt: Number(row.updatedAt)
    }
  }

  private requireFavorites(accountId: string, taskId: string): FavoritesTask {
    const task = this.favorites(accountId)
    if (!task || task.id !== taskId) throw new AppError('TASK_NOT_FOUND', '收藏同步任务不存在或已被替换。')
    return task
  }

  favoritesCreate(input: { accountId: string; id: string; stage?: 'all' | 'new' }): FavoritesTask {
    return this.tx(() => {
      const account = this.account(input.accountId)
      const run = this.nextListRun('saved_items', input.accountId)
      this.db.prepare('DELETE FROM saved_tasks WHERE accountId=?').run(input.accountId)
      this.db
        .prepare(
          `INSERT INTO saved_tasks(accountId, id, platform, stage, folderId, cursor, status, updatedAt, listRun)
           VALUES(?,?,?,?,NULL,'0','running',?,?)`
        )
        .run(input.accountId, input.id, account.platform, input.stage ?? 'all', Date.now(), run)
      return this.favorites(input.accountId)!
    })
  }

  favoritesAbort(input: { accountId: string; taskId: string }): null {
    this.db
      .prepare('DELETE FROM saved_tasks WHERE accountId=? AND id=?')
      .run(input.accountId, input.taskId)
    return null
  }

  favoritesUpdate(input: {
    accountId: string
    taskId: string
    status: FavoritesTask['status']
    reason: string | null
    errorCode?: string | null
  }): FavoritesTask {
    return this.tx(() => {
      const task = this.requireFavorites(input.accountId, input.taskId)
      if (input.status === 'paused' && task.status !== 'running') return task
      if (input.status === 'running' && task.status === 'completed')
        throw new AppError('NO_MORE', '本轮收藏采集已经完成，可使用采集新增检查新增。')
      if (task.status !== 'completed')
        this.db
          .prepare(
            `UPDATE saved_tasks SET status=?, reason=?, errorCode=?, updatedAt=? WHERE accountId=? AND id=?`
          )
          .run(input.status, input.reason, input.errorCode ?? null, Date.now(), input.accountId, input.taskId)
      return this.favorites(input.accountId)!
    })
  }

  private nextJob(taskId: string): { folderId: string; cursor: string } | null {
    const row = this.row(
      'SELECT folderId, cursor FROM saved_jobs WHERE taskId=? AND completed=0 ORDER BY position ASC LIMIT 1',
      taskId
    )
    return row ? { folderId: String(row.folderId), cursor: String(row.cursor) } : null
  }

  favoritesSavePage(input: {
    accountId: string
    taskId: string
    remoteId: string
    stage: 'all' | 'new' | 'folders' | 'folder'
    folderId: string | null
    requestCursor: string
    cursor: string
    hasMore: boolean
    items?: Work[]
    folders?: { id: string; title: string; remoteCount: number; coverUrl?: string | null }[]
    traversedCursors?: string[]
  }): FavoritesTask {
    return this.tx(() => {
      const account = this.account(input.accountId)
      if (!account.remoteId || account.remoteId !== input.remoteId)
        throw new AppError('IDENTITY_MISMATCH', '登录的账号与当前账号不一致，请重新登录该账号。')
      const task = this.requireFavorites(input.accountId, input.taskId)
      if (task.status !== 'running') throw new AppError('CANCELLED', '任务已暂停或停止，本页未保存。')
      if (
        task.stage !== input.stage ||
        (input.stage === 'folder' && task.folderId !== input.folderId)
      )
        throw new AppError('CANCELLED', '收藏同步阶段已变化，本页未保存。')
      const scope = `${input.stage}:${input.folderId ?? ''}`
      const cursors = input.traversedCursors ?? [input.requestCursor]
      if (
        !cursors.length ||
        cursors.length > 6 ||
        cursors[0] !== task.cursor ||
        cursors.at(-1) !== input.requestCursor ||
        new Set(cursors).size !== cursors.length ||
        cursors.some(
          (cursor) => !validCursor(cursor) || this.usedSavedCursor(task.id, scope, cursor)
        )
      )
        throw new AppError('CURSOR_STALLED', '收藏分页探查路径无效或出现循环，原断点未推进。')
      const listed =
        input.stage === 'folders' ? (input.folders?.length ?? 0) : (input.items?.length ?? 0)
      if (
        input.hasMore &&
        (!listed ||
          cursors.includes(input.cursor) ||
          this.usedSavedCursor(task.id, scope, input.cursor))
      )
        throw new AppError('CURSOR_STALLED', '收藏分页出现重复游标或异常空页，已暂停且未推进断点。')
      const insertCursor = this.db.prepare('INSERT INTO saved_cursors VALUES(?,?,?)')
      for (const cursor of cursors) insertCursor.run(task.id, scope, cursor)
      const now = Date.now()
      let added = 0
      let received = 0
      let stage = input.stage
      let folderId = input.folderId
      let cursor = input.cursor
      let status: FavoritesTask['status'] = 'running'
      let reason: string | null = null

      if (input.stage === 'all') {
        const items = input.items ?? []
        received = items.length
        added = this.saveListItems(account, items, now, 'favorites', 'full').added
        if (!input.hasMore) {
          stage = 'folders'
          cursor = '0'
          folderId = null
        }
      } else if (input.stage === 'new') {
        const items = input.items ?? []
        received = items.length
        const saved = this.saveListItems(account, items, now, 'favorites', 'new')
        added = saved.added
        if (saved.known > 0 || !input.hasMore) {
          status = 'completed'
          cursor = '0'
          reason =
            saved.known > 0
              ? added > 0
                ? '已采集新增收藏，遇到已收藏作品后停止。'
                : '没有新增收藏，已遇到已收藏作品。'
              : '平台已返回列表末尾，没有更多新增。'
        }
      } else if (input.stage === 'folders') {
        const folders = input.folders ?? []
        received = folders.length
        const findFolder = this.db.prepare('SELECT 1 FROM saved_folders WHERE accountId=? AND id=?')
        const upsertFolder = this.db.prepare(
          `INSERT INTO saved_folders(accountId, id, title, remoteCount, coverUrl, seenRun) VALUES(?,?,?,?,?,?)
           ON CONFLICT(accountId, id) DO UPDATE SET
            title=excluded.title, remoteCount=excluded.remoteCount,
            coverUrl=COALESCE(excluded.coverUrl, saved_folders.coverUrl), seenRun=excluded.seenRun`
        )
        const maxPosition = Number(
          (this.row('SELECT COALESCE(max(position),0) AS m FROM saved_jobs WHERE taskId=?', task.id) as Row).m
        )
        let position = maxPosition
        const insertJob = this.db.prepare(
          `INSERT OR IGNORE INTO saved_jobs(taskId, folderId, position, cursor, completed) VALUES(?,?,?,'0',0)`
        )
        const jobExists = this.db.prepare('SELECT 1 FROM saved_jobs WHERE taskId=? AND folderId=?')
        const seenThisPage = new Set<string>()
        for (const folder of folders) {
          if (seenThisPage.has(folder.id)) continue
          seenThisPage.add(folder.id)
          if (!findFolder.get(account.id, folder.id)) added += 1
          if (!jobExists.get(task.id, folder.id)) {
            position += 1
            insertJob.run(task.id, folder.id, position)
          }
          upsertFolder.run(
            account.id,
            folder.id,
            folder.title,
            folder.remoteCount,
            folder.coverUrl ?? null,
            task.id
          )
        }
        if (!input.hasMore) {
          this.db
            .prepare(
              'DELETE FROM saved_members WHERE accountId=? AND folderId NOT IN (SELECT id FROM saved_folders WHERE accountId=? AND seenRun=?)'
            )
            .run(account.id, account.id, task.id)
          this.db.prepare('DELETE FROM saved_folders WHERE accountId=? AND seenRun<>?').run(account.id, task.id)
          this.db
            .prepare(
              'DELETE FROM saved_jobs WHERE taskId=? AND folderId NOT IN (SELECT id FROM saved_folders WHERE accountId=?)'
            )
            .run(task.id, account.id)
          const next = this.nextJob(task.id)
          if (next) {
            stage = 'folder'
            folderId = next.folderId
            cursor = next.cursor
          } else {
            status = 'completed'
            folderId = null
            cursor = '0'
            reason = '收藏与收藏夹已同步完成。'
          }
        }
      } else {
        const items = input.items ?? []
        const folder = input.folderId!
        received = items.length
        added = this.saveListItems(account, items, now, 'favorites', 'folder').added
        const insertMember = this.db.prepare(
          `INSERT INTO saved_members(accountId, folderId, platform, workId, seenRun, folderOrder)
           VALUES(?,?,?,?,?,?) ON CONFLICT(accountId, folderId, workId) DO UPDATE SET
             seenRun=excluded.seenRun, platform=excluded.platform, folderOrder=excluded.folderOrder
           WHERE saved_members.seenRun<>excluded.seenRun`
        )
        for (const [index, item] of items.entries()) {
          insertMember.run(account.id, folder, account.platform, item.id, task.id, task.received + index)
        }
        this.db
          .prepare('UPDATE saved_jobs SET cursor=? WHERE taskId=? AND folderId=?')
          .run(input.cursor, task.id, folder)
        if (!input.hasMore) {
          this.db
            .prepare('UPDATE saved_jobs SET completed=1, cursor=? WHERE taskId=? AND folderId=?')
            .run(input.cursor, task.id, folder)
          this.db
            .prepare('DELETE FROM saved_members WHERE accountId=? AND folderId=? AND seenRun<>?')
            .run(account.id, folder, task.id)
          const next = this.nextJob(task.id)
          if (next) {
            stage = 'folder'
            folderId = next.folderId
            cursor = next.cursor
          } else {
            status = 'completed'
            folderId = null
            cursor = '0'
            reason = '收藏与收藏夹已同步完成。'
          }
        }
      }
      this.db
        .prepare(
          `UPDATE saved_tasks SET stage=?, folderId=?, cursor=?, status=?, pages=pages+1, received=received+?,
            added=added+?, reason=?, errorCode=NULL, updatedAt=? WHERE accountId=? AND id=?`
        )
        .run(stage, folderId, cursor, status, received, added, reason, now, account.id, task.id)
      return this.favorites(account.id)!
    })
  }

  favoriteFolders(accountId: string): FavoriteFolder[] {
    return this.rows(
      `SELECT f.id, f.title, f.remoteCount, f.coverUrl,
        (SELECT count(*) FROM saved_members m WHERE m.accountId=f.accountId AND m.folderId=f.id) AS localCount
       FROM saved_folders f WHERE f.accountId=? ORDER BY f.title, f.id`,
      accountId
    ).map((row) => ({
      id: String(row.id),
      title: String(row.title),
      remoteCount: Number(row.remoteCount),
      localCount: Number(row.localCount),
      coverUrl: row.coverUrl == null ? null : String(row.coverUrl)
    }))
  }

  accountItemRemove(input: {
    accountId: string
    platform: string
    workId: string
  }): { removed: number } {
    if (this.mode !== 'online') throw new AppError('INVALID_COMMAND', '仅在线库支持修改喜欢列表。')
    const result = this.db
      .prepare('DELETE FROM account_items WHERE accountId=? AND platform=? AND workId=?')
      .run(input.accountId, input.platform, input.workId)
    return { removed: Number(result.changes) }
  }

  savedItemRemove(input: {
    accountId: string
    platform: string
    workId: string
  }): { removed: number } {
    if (this.mode !== 'online') throw new AppError('INVALID_COMMAND', '仅在线库支持修改收藏列表。')
    return this.tx(() => {
      const members = this.db
        .prepare('DELETE FROM saved_members WHERE accountId=? AND platform=? AND workId=?')
        .run(input.accountId, input.platform, input.workId)
      const items = this.db
        .prepare('DELETE FROM saved_items WHERE accountId=? AND platform=? AND workId=?')
        .run(input.accountId, input.platform, input.workId)
      return { removed: Number(members.changes) + Number(items.changes) }
    })
  }

  // --------------------------------------------------------------- queries

  private buildWorkScope(input: Filter): {
    from: string
    where: string[]
    params: (string | number)[]
    firstSeen: string
  } {
    const where: string[] = []
    const params: (string | number)[] = []
    let from: string
    let firstSeen = 'ai.firstSeen'
    if (input.scope === 'likes') {
      if (!input.accountId) throw new AppError('INVALID_INPUT', '缺少账号参数。')
      from = 'FROM account_items ai JOIN works w ON w.platform=ai.platform AND w.id=ai.workId'
      where.push('ai.accountId=?')
      params.push(input.accountId)
    } else if (input.scope === 'favorites') {
      if (!input.accountId) throw new AppError('INVALID_INPUT', '缺少账号参数。')
      from = 'FROM saved_items si JOIN works w ON w.platform=si.platform AND w.id=si.workId'
      where.push('si.accountId=?')
      params.push(input.accountId)
      firstSeen = 'si.firstSeen'
    } else if (input.scope === 'folder') {
      if (!input.accountId || !input.folderId) throw new AppError('INVALID_INPUT', '缺少收藏夹参数。')
      from = `FROM saved_members sm JOIN works w ON w.platform=sm.platform AND w.id=sm.workId
        LEFT JOIN saved_items si ON si.accountId=sm.accountId AND si.workId=sm.workId`
      where.push('sm.accountId=?', 'sm.folderId=?')
      params.push(input.accountId, input.folderId)
      firstSeen = 'COALESCE(si.firstSeen,0)'
    } else if (input.scope === 'author') {
      if (!input.platform) throw new AppError('INVALID_INPUT', '缺少平台参数。')
      const authorId = (input.authorId ?? '').trim()
      const authorName = (input.author ?? '').trim()
      if (!authorId && !authorName) throw new AppError('INVALID_INPUT', '缺少作者参数。')
      const accountClause = input.accountId ? ' WHERE accountId=?' : ''
      from = `FROM works w JOIN (
        SELECT platform, workId, MIN(firstSeen) AS firstSeen FROM (
          SELECT platform, workId, firstSeen FROM account_items${accountClause}
          UNION ALL
          SELECT platform, workId, firstSeen FROM saved_items${accountClause}
        ) GROUP BY platform, workId
      ) c ON c.platform=w.platform AND c.workId=w.id`
      if (input.accountId) params.push(input.accountId, input.accountId)
      where.push('w.platform=?')
      params.push(input.platform)
      if (authorId) {
        where.push('w.authorId=?')
        params.push(authorId)
      } else {
        where.push('w.author=?')
        params.push(authorName)
      }
      firstSeen = 'c.firstSeen'
    } else {
      throw new AppError('INVALID_INPUT', '不支持的查询范围。')
    }
    if (input.search.trim()) {
      where.push("(w.title LIKE ? ESCAPE '\\' OR w.author LIKE ? ESCAPE '\\')")
      const like = `%${escapeLike(input.search.trim())}%`
      params.push(like, like)
    }
    if (input.author) {
      where.push('w.author=?')
      params.push(input.author)
    }
    if (input.mediaType === 'video') where.push("w.mediaType='video'")
    if (input.mediaType === 'gallery') where.push("w.mediaType='gallery'")
    return { from, where, params, firstSeen }
  }

  private orderFor(input: Filter, firstSeen: string): string {
    const asc = input.sortDir === 'asc'
    if (input.scope === 'likes' && input.sort === 'liked')
      return asc
        ? 'ai.listRun ASC, ai.likeOrder DESC, w.id ASC'
        : 'ai.listRun DESC, ai.likeOrder ASC, w.id DESC'
    if (input.scope === 'favorites' && input.sort === 'collected')
      return asc
        ? 'si.listRun ASC, si.favoriteOrder DESC, w.id ASC'
        : 'si.listRun DESC, si.favoriteOrder ASC, w.id DESC'
    if (input.scope === 'folder' && input.sort === 'collected')
      return asc ? 'sm.folderOrder DESC, w.id ASC' : 'sm.folderOrder ASC, w.id DESC'
    if (input.sort === 'collected' || input.sort === 'liked')
      return asc ? `${firstSeen} ASC, w.id ASC` : `${firstSeen} DESC, w.id DESC`
    return asc ? 'w.publishedAt ASC, w.id ASC' : 'w.publishedAt DESC, w.id DESC'
  }

  private applyTimeFilters(
    input: Filter,
    where: string[],
    params: (string | number)[]
  ): void {
    if (input.year === 'unknown') where.push(`NOT (${validWorkYear})`)
    else if (typeof input.year === 'number') {
      where.push(`${workYear}=?`)
      params.push(input.year)
    }
    if (input.month != null) {
      where.push(`${workMonth}=?`)
      params.push(input.month)
    }
  }

  query(input: Query): LibraryPage {
    const base = this.buildWorkScope(input)
    if (input.accountId) this.account(input.accountId)
    const where = [...base.where]
    const params = [...base.params]
    this.applyTimeFilters(input, where, params)
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const total = Number(
      (this.row(`SELECT count(*) AS n ${base.from} ${whereSql}`, ...params) as Row).n
    )
    const select = `SELECT w.platform, w.id, w.title, w.author, w.authorId, w.authorSecUid, w.xsecToken, w.publishedAt, w.coverUrl, w.mediaType, w.isLive, w.durationMs,
      ${base.firstSeen} AS firstSeen`
    const order = this.orderFor(input, base.firstSeen)
    const items = this.rows(
      `${select} ${base.from} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`,
      ...params,
      input.limit,
      input.offset
    ).map(mapWork)
    const yearWhere = [...base.where, validWorkYear]
    const years = this.rows(
      `SELECT DISTINCT ${workYear} AS y ${base.from} WHERE ${yearWhere.join(' AND ')} ORDER BY y DESC`,
      ...base.params
    ).map((row) => Number(row.y))
    return { items, total, years }
  }

  matchingWorks(input: Filter): Work[] {
    const base = this.buildWorkScope(input)
    if (input.accountId) this.account(input.accountId)
    const where = [...base.where]
    const params = [...base.params]
    this.applyTimeFilters(input, where, params)
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const select = `SELECT w.platform, w.id, w.title, w.author, w.authorId, w.authorSecUid, w.xsecToken, w.publishedAt, w.coverUrl, w.mediaType, w.isLive, w.durationMs,
      ${base.firstSeen} AS firstSeen`
    const order = this.orderFor(input, base.firstSeen)
    return this.rows(`${select} ${base.from} ${whereSql} ORDER BY ${order} LIMIT 200000`, ...params).map(mapWork)
  }

  workCover(input: { platform: string; workId: string; coverUrl: string }): { updated: boolean } {
    const result = this.db
      .prepare('UPDATE works SET coverUrl=? WHERE platform=? AND id=?')
      .run(input.coverUrl, input.platform, input.workId)
    return { updated: Number(result.changes) > 0 }
  }

  workToken(input: { platform: string; workId: string }): string | null {
    const row = this.row(
      'SELECT xsecToken FROM works WHERE platform=? AND id=?',
      input.platform,
      input.workId
    )
    return row?.xsecToken == null ? null : String(row.xsecToken)
  }

  saveWorkToken(input: { platform: string; workId: string; token: string }): null {
    this.db
      .prepare('UPDATE works SET xsecToken=? WHERE platform=? AND id=?')
      .run(input.token, input.platform, input.workId)
    return null
  }

  workSeeds(input: { items: { platform: string; workId: string }[] }): WorkSeed[] {
    const statement = this.db.prepare(
      `SELECT platform, id, title, author, authorId, authorSecUid, publishedAt, coverUrl, mediaType, isLive, durationMs,
        likeCount, commentCount, collectCount, shareCount
       FROM works WHERE platform=? AND id=?`
    )
    const seeds: WorkSeed[] = []
    for (const item of input.items) {
      const row = statement.get(item.platform, item.workId) as Row | undefined
      if (!row) continue
      seeds.push({
        platform: String(row.platform),
        workId: String(row.id),
        title: String(row.title ?? ''),
        author: String(row.author ?? ''),
        authorId: String(row.authorId ?? ''),
        authorSecUid: row.authorSecUid == null ? null : String(row.authorSecUid),
        publishedAt: Number(row.publishedAt ?? 0),
        coverUrl: row.coverUrl == null ? null : String(row.coverUrl),
        mediaType: row.mediaType === 'gallery' ? 'gallery' : 'video',
        isLive: !!row.isLive,
        durationMs: row.durationMs == null ? null : Number(row.durationMs),
        likeCount: row.likeCount == null ? null : Number(row.likeCount),
        commentCount: row.commentCount == null ? null : Number(row.commentCount),
        collectCount: row.collectCount == null ? null : Number(row.collectCount),
        shareCount: row.shareCount == null ? null : Number(row.shareCount)
      })
    }
    return seeds
  }

  workListKind(input: { accountId: string; workId: string }): 'likes' | 'favorites' | null {
    if (
      this.row(
        'SELECT 1 FROM saved_items WHERE accountId=? AND workId=?',
        input.accountId,
        input.workId
      )
    )
      return 'favorites'
    if (
      this.row(
        'SELECT 1 FROM account_items WHERE accountId=? AND workId=?',
        input.accountId,
        input.workId
      )
    )
      return 'likes'
    return null
  }

  // ------------------------------------------------------------ local library

  localLibraryImport(input: { file: string }): {
    items: number
    files: number
    folders: number
  } {
    if (this.mode !== 'local') throw new AppError('INVALID_COMMAND', '本地库导入只能在本地库上执行。')
    const source = resolve(input.file)
    if (!existsSync(source))
      throw new AppError('INVALID_INPUT', '找不到所选本地库文件，请确认文件未被移动或删除。')
    if (source === this.file)
      throw new AppError('INVALID_INPUT', '当前正在使用的就是这个本地库文件，无需导入。')
    let attached = false
    try {
      this.db.prepare('ATTACH DATABASE ? AS imported').run(source)
      attached = true
      const tables = new Set(
        (
          this.db
            .prepare("SELECT name FROM imported.sqlite_master WHERE type='table'")
            .all() as Row[]
        ).map((row) => String(row.name))
      )
      for (const table of localTables) {
        if (!tables.has(table))
          throw new AppError('INVALID_INPUT', '所选文件不是受支持的 CollectHub 本地库数据库。')
        const columns = localCopyColumns[table]
          .split(',')
          .map((column) => column.trim())
        const present = new Set(
          (
            this.db.prepare(`PRAGMA imported.table_info(${table})`).all() as Row[]
          ).map((row) => String(row.name))
        )
        if (columns.some((column) => !present.has(column)))
          throw new AppError('INVALID_INPUT', '所选文件不是受支持的 CollectHub 本地库数据库。')
      }
      this.tx(() => {
        for (const table of [
          'local_members',
          'local_folders',
          'local_work_tags',
          'local_tags',
          'local_files',
          'local_items'
        ] as const) {
          this.db.exec(`DELETE FROM ${table}`)
        }
        this.db.exec(
          "DELETE FROM sqlite_sequence WHERE name IN ('local_files','local_folders')"
        )
        for (const table of [
          'local_items',
          'local_folders',
          'local_files',
          'local_members',
          'local_tags',
          'local_work_tags'
        ] as const) {
          const columns = localCopyColumns[table]
          this.db.exec(
            `INSERT INTO ${table} (${columns}) SELECT ${columns} FROM imported.${table}`
          )
        }
        const now = Date.now()
        this.db.prepare(`UPDATE local_files SET status='pending' WHERE status='downloading'`).run()
        this.db
          .prepare(`UPDATE local_items SET status='stopped', updatedAt=? WHERE status='downloading'`)
          .run(now)
      })
      const count = (table: string): number =>
        Number((this.row(`SELECT count(*) AS n FROM ${table}`) as Row).n)
      return {
        items: count('local_items'),
        files: count('local_files'),
        folders: count('local_folders')
      }
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError('INVALID_INPUT', '导入本地库失败，所选文件可能已损坏或格式不受支持。')
    } finally {
      if (attached) {
        try {
          this.db.exec('DETACH DATABASE imported')
        } catch {
          /* ignore detach errors */
        }
      }
    }
  }

  localRootSet(input: { root: string | null }): null {
    if (this.mode !== 'local') throw new AppError('INVALID_COMMAND', '仅本地库支持设置下载目录。')
    this.downloads.setDownloadRoot(input.root)
    return null
  }

  localAccountClear(input: { accountId: string }): null {
    if (this.mode !== 'local') throw new AppError('INVALID_COMMAND', '仅本地库支持清理账号来源。')
    this.downloads.clearAccountSource(input.accountId)
    return null
  }

  orphanSettingsClean(input: { accountIds: string[] }): { removed: number } {
    if (this.mode !== 'online') throw new AppError('INVALID_COMMAND', '仅在线库支持清理过期设置。')
    const keep = new Set(input.accountIds)
    let removed = 0
    return this.tx(() => {
      for (const row of this.rows("SELECT key FROM settings WHERE key LIKE 'likeSeq:%'")) {
        const key = String(row.key)
        if (keep.has(key.slice('likeSeq:'.length))) continue
        this.deleteSetting(key)
        removed += 1
      }
      const activeAccountId = this.setting('activeAccountId')
      if (activeAccountId && !keep.has(activeAccountId)) {
        const next = this.accounts()[0]
        if (next) this.setSetting('activeAccountId', next.id)
        else this.deleteSetting('activeAccountId')
        removed += 1
      }
      return { removed }
    })
  }

  settingsClean(input: { exactKeys?: string[]; prefixes?: string[] }): { removed: number } {
    if (this.mode !== 'online') throw new AppError('INVALID_COMMAND', '仅在线库支持清理过期设置。')
    const exact = new Set(input.exactKeys ?? [])
    const prefixes = input.prefixes ?? []
    if (exact.size === 0 && prefixes.length === 0) return { removed: 0 }
    let removed = 0
    return this.tx(() => {
      for (const row of this.rows('SELECT key FROM settings')) {
        const key = String(row.key)
        if (!exact.has(key) && !prefixes.some((prefix) => key.startsWith(prefix))) continue
        this.deleteSetting(key)
        removed += 1
      }
      return { removed }
    })
  }

  // -------------------------------------------------------------- playback

  playbackPosition(input: { platform: string; workId: string }): PlaybackPosition | null {
    const row = this.row(
      'SELECT seconds, slide, musicSeconds FROM playback_progress WHERE platform=? AND workId=?',
      input.platform,
      input.workId
    )
    return row
      ? { seconds: Number(row.seconds), slide: Number(row.slide), musicSeconds: Number(row.musicSeconds) }
      : null
  }

  savePlayback(input: {
    platform: string
    workId: string
    position: PlaybackPosition
  }): null {
    this.db
      .prepare(
        `INSERT INTO playback_progress(platform, workId, seconds, slide, musicSeconds, updatedAt) VALUES(?,?,?,?,?,?)
         ON CONFLICT(platform, workId) DO UPDATE SET seconds=excluded.seconds, slide=excluded.slide, musicSeconds=excluded.musicSeconds, updatedAt=excluded.updatedAt`
      )
      .run(
        input.platform,
        input.workId,
        input.position.seconds,
        input.position.slide,
        input.position.musicSeconds,
        Date.now()
      )
    return null
  }

  // -------------------------------------------------------------- dispatch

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
    switch (method) {
      case 'sqliteVersion':
        return String((this.row('SELECT sqlite_version() AS v') as Row).v)
      case 'close':
        this.db.close()
        return null

      case 'accounts':
        return this.accounts()
      case 'reorderAccounts':
        return this.reorderAccounts(input)
      case 'account':
        return this.account(input.accountId)
      case 'createAccount':
        return this.createAccount(input)
      case 'renameAccount':
        return this.renameAccount(input)
      case 'deleteAccount':
        return this.deleteAccount(input)
      case 'bindAccount':
        return this.bindAccount(input)
      case 'preferences':
        return this.preferences()
      case 'updatePreferences':
        return this.updatePreferences(input)
      case 'setting': {
        if (input.value === undefined) return this.setting(input.key)
        if (input.value === null) this.deleteSetting(input.key)
        else this.setSetting(input.key, String(input.value))
        return null
      }
      case 'theme': {
        const theme = themeSchema.parse(input.theme) as Theme
        this.setSetting('theme', theme)
        return null
      }

      case 'checkpoint':
        return this.checkpoint(input.accountId)
      case 'collection':
        return this.collection(input.accountId)
      case 'collectionCreate':
        return this.collectionCreate(input)
      case 'collectionUpdate':
        return this.collectionUpdate(input)
      case 'collectionAbort':
        return this.collectionAbort(input)
      case 'saveCollectionPage':
        return this.saveCollectionPage(input)

      case 'favorites':
        return this.favorites(input.accountId)
      case 'favoritesCreate':
        return this.favoritesCreate(input)
      case 'favoritesUpdate':
        return this.favoritesUpdate(input)
      case 'favoritesAbort':
        return this.favoritesAbort(input)
      case 'favoritesSavePage':
        return this.favoritesSavePage(input)
      case 'favoriteFolders':
        return this.favoriteFolders(input.accountId)
      case 'accountItemRemove':
        return this.accountItemRemove(input)
      case 'savedItemRemove':
        return this.savedItemRemove(input)

      case 'query':
        return this.query(input)
      case 'matchingWorks':
        return this.matchingWorks(input)
      case 'workCover':
        return this.workCover(input)
      case 'workToken':
        return this.workToken(input)
      case 'saveWorkToken':
        return this.saveWorkToken(input)
      case 'workListKind':
        return this.workListKind(input)
      case 'workSeeds':
        return this.workSeeds(input)
      case 'localRootSet':
        return this.localRootSet(input)
      case 'localAccountClear':
        return this.localAccountClear(input)
      case 'orphanSettingsClean':
        return this.orphanSettingsClean(input)
      case 'settingsClean':
        return this.settingsClean(input)
      case 'workType': {
        const row = this.row(
          'SELECT mediaType FROM works WHERE platform=? AND id=?',
          input.platform,
          input.workId
        )
        return row ? { mediaType: row.mediaType === 'gallery' ? 'gallery' : 'video' } : null
      }

      case 'playbackPosition':
        return this.playbackPosition(input)
      case 'savePlayback':
        return this.savePlayback(input)
      case 'downloadedOf':
        return this.downloads.downloadedOf(input.items)
      case 'localLibraryImport':
        return this.localLibraryImport(input)

      case 'downloadCreateTask':
        return this.downloads.createTask(input)
      case 'downloadTasks':
        return this.downloads.tasks()
      case 'downloadTask':
        return this.downloads.getTask(input.taskId)
      case 'downloadTaskItems':
        return this.downloads.taskItems(input.taskId)
      case 'downloadNextTask':
        return this.downloads.nextTask()
      case 'downloadUpdateTask':
        return this.downloads.updateTask(input)
      case 'downloadTaskItemStatus':
        return this.downloads.taskItemStatus(input)
      case 'downloadRecalcTask':
        return this.downloads.recalcTask(input.taskId, input.now)
      case 'downloadClearTasks':
        return this.downloads.clearTasks()
      case 'interactionCreateTask':
        return this.interactions.createTask(input)
      case 'interactionTasks':
        return this.interactions.tasks()
      case 'interactionTask':
        return this.interactions.getTask(input.taskId)
      case 'interactionTaskItems':
        return this.interactions.taskItems(input.taskId)
      case 'interactionNextTask':
        return this.interactions.nextTask()
      case 'interactionUpdateTask':
        return this.interactions.updateTask(input)
      case 'interactionTaskItemStatus':
        return this.interactions.taskItemStatus(input)
      case 'interactionRecalcTask':
        return this.interactions.recalcTask(input.taskId, input.now)
      case 'interactionClearTasks':
        return this.interactions.clearTasks()
      case 'downloadSaveItemMeta':
        return this.downloads.saveItemMeta(input.platform, input.workId, input.sourceAccountId, input.meta, input.now)
      case 'downloadEnsureItem':
        return this.downloads.ensureItem(
          input.platform,
          input.workId,
          input.sourceAccountId,
          input.sourceType,
          input.now,
          input.seed ?? null
        )
      case 'downloadFileReset':
        return this.downloads.resetFile(input.fileId)
      case 'downloadSaveFiles':
        return this.downloads.saveFiles(input.platform, input.workId, input.files)
      case 'downloadFilesByItem':
        return this.downloads.filesByItem(input.platform, input.workId)
      case 'downloadFileProgress':
        return this.downloads.fileProgress(input)
      case 'downloadFileComplete':
        return this.downloads.fileComplete(input)
      case 'downloadFileFailed':
        return this.downloads.fileFailed(input.fileId, input.error)
      case 'downloadUpdateItemStatus':
        return this.downloads.updateItemStatus(input)
      case 'downloadQuery':
        return this.downloads.query(input)
      case 'downloadItem':
        return this.downloads.item(input.platform, input.workId)
      case 'downloadItemDetail':
        return this.downloads.itemDetail(input.platform, input.workId)
      case 'downloadDeleteItem':
        return this.downloads.deleteItem(input.platform, input.workId)
      case 'downloadFileById':
        return this.downloads.fileById(input.fileId)
      case 'downloadFolders':
        return this.downloads.folders(input.workId, input.platform)
      case 'downloadFolderChange':
        return this.downloads.changeFolder(input)
      case 'downloadAddToFolder':
        return this.downloads.addToFolder(input)
      case 'downloadRemoveFromFolder':
        return this.downloads.removeFromFolder(input)
      default:
        throw new AppError('INVALID_COMMAND', `不支持的数据操作：${method}`)
    }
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
