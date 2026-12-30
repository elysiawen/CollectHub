import type { LocalAccount } from '../../shared/contracts'
import { AppError } from '../errors'
import type { LocalAccountSnapshot } from './protocol'
import { BaseStore, type Row } from './base-store'
import type { StorageCommandMap } from './command-registry'

function mapLocalAccount(row: Row): LocalAccount {
  return {
    accountId: String(row.accountId),
    platform: String(row.platform),
    name: String(row.name),
    nickname: row.nickname == null ? null : String(row.nickname),
    avatarUrl: row.avatarUrl == null ? null : String(row.avatarUrl),
    updatedAt: Number(row.updatedAt ?? 0),
    itemCount: Number(row.itemCount ?? 0)
  }
}

export class LocalLibraryStore extends BaseStore {
  localRootSet(input: { root: string | null }): null {
    if (this.mode !== 'local') throw new AppError('INVALID_COMMAND', '仅本地库支持设置下载目录。')
    this.downloads.setDownloadRoot(input.root)
    return null
  }

  localAccountSync(input: { accounts: LocalAccountSnapshot[] }): null {
    if (this.mode !== 'local') throw new AppError('INVALID_COMMAND', '仅本地库支持备份账号信息。')
    return this.tx(() => {
      const statement = this.db.prepare(
        `INSERT INTO local_accounts(accountId, platform, name, nickname, avatarUrl, remoteId, updatedAt)
         VALUES(?,?,?,?,?,?,?)
         ON CONFLICT(accountId) DO UPDATE SET
           platform=excluded.platform,
           name=excluded.name,
           nickname=excluded.nickname,
           avatarUrl=excluded.avatarUrl,
           remoteId=excluded.remoteId,
           updatedAt=excluded.updatedAt`
      )
      for (const account of input.accounts) {
        statement.run(
          account.accountId,
          account.platform,
          account.name,
          account.nickname,
          account.avatarUrl,
          account.remoteId,
          account.updatedAt
        )
      }
      return null
    })
  }

  localAccounts(): LocalAccount[] {
    if (this.mode !== 'local') throw new AppError('INVALID_COMMAND', '仅本地库支持备份账号信息。')
    return this.rows(
      `SELECT a.accountId, a.platform, a.name, a.nickname, a.avatarUrl, a.updatedAt,
         (SELECT count(*) FROM local_items d WHERE d.sourceAccountId=a.accountId) AS itemCount
       FROM local_accounts a
       ORDER BY a.updatedAt DESC, a.accountId ASC`
    ).map(mapLocalAccount)
  }

  localAccount(input: { accountId: string }): LocalAccount | null {
    if (this.mode !== 'local') throw new AppError('INVALID_COMMAND', '仅本地库支持备份账号信息。')
    const row = this.row(
      `SELECT a.accountId, a.platform, a.name, a.nickname, a.avatarUrl, a.updatedAt,
         (SELECT count(*) FROM local_items d WHERE d.sourceAccountId=a.accountId) AS itemCount
       FROM local_accounts a WHERE a.accountId=?`,
      input.accountId
    )
    return row ? mapLocalAccount(row) : null
  }

  localAccountSummary(input: { accountId: string }): { count: number; totalBytes: number } {
    if (this.mode !== 'local') throw new AppError('INVALID_COMMAND', '仅本地库支持备份账号信息。')
    const row = this.row(
      `SELECT count(*) AS total, COALESCE(SUM(downloadedBytes), 0) AS bytes
       FROM local_items WHERE sourceAccountId=?`,
      input.accountId
    ) as Row
    return { count: Number(row.total), totalBytes: Number(row.bytes) }
  }

  localAccountDeleteData(input: {
    accountId: string
  }): { dirs: { workId: string; dirPath: string | null }[]; filePaths: string[] } {
    if (this.mode !== 'local') throw new AppError('INVALID_COMMAND', '仅本地库支持备份账号信息。')
    return this.downloads.deleteByAccountSource(input.accountId)
  }
}

export function localCommands(store: LocalLibraryStore): StorageCommandMap {
  return {
    localRootSet: (input) => store.localRootSet(input),
    localAccountSync: (input) => store.localAccountSync(input),
    localAccounts: () => store.localAccounts(),
    localAccount: (input) => store.localAccount(input),
    localAccountSummary: (input) => store.localAccountSummary(input),
    localAccountDeleteData: (input) => store.localAccountDeleteData(input)
  }
}
