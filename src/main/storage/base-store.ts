import type { DatabaseSync } from 'node:sqlite'
import type { Account, Work } from '../../shared/contracts'
import { AppError } from '../errors'
import type { DownloadStore } from './downloads'
import type { InteractionTaskStore } from './interactions'

export type Row = Record<string, any>
export type StoreMode = 'online' | 'local'

export function mapAccount(row: Row): Account {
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

export abstract class BaseStore {
  constructor(
    protected readonly db: DatabaseSync,
    protected readonly mode: StoreMode,
    protected readonly file: string,
    protected readonly tx: <T>(action: () => T) => T,
    protected readonly downloads: DownloadStore,
    protected readonly interactions: InteractionTaskStore
  ) {}

  protected row(sql: string, ...params: (string | number | null)[]): Row | undefined {
    return this.db.prepare(sql).get(...params) as Row | undefined
  }

  protected rows(sql: string, ...params: (string | number | null)[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[]
  }

  protected setting(key: string): string | null {
    const row = this.row('SELECT value FROM settings WHERE key=?', key)
    return row ? String(row.value) : null
  }

  protected setSetting(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO settings(key, value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key, value)
  }

  protected deleteSetting(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key=?').run(key)
  }

  protected boolSetting(key: string, fallback: boolean): boolean {
    const value = this.setting(key)
    return value === null ? fallback : value === '1'
  }

  protected numSetting(key: string, fallback: number): number {
    const value = this.setting(key)
    if (value === null) return fallback
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }

  account(accountId: string): Account {
    const row = this.row('SELECT * FROM accounts WHERE id=?', accountId)
    if (!row) throw new AppError('ACCOUNT_NOT_FOUND', '账号不存在，请重新选择。')
    return mapAccount(row)
  }

  protected saveWork(work: Work): void {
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
}
