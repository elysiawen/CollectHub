import type { Account } from '../../shared/contracts'
import { AppError } from '../errors'
import { BaseStore, mapAccount } from './base-store'
import type { StorageCommandMap } from './command-registry'
import type { Inputs } from './protocol'

export class AccountStore extends BaseStore {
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

  setAccountVerification(accountId: string, verifiedAt: number | null): number | null {
    return this.tx(() => {
      const previous = this.account(accountId).lastVerifiedAt
      this.db.prepare('UPDATE accounts SET lastVerifiedAt=? WHERE id=?').run(verifiedAt, accountId)
      return previous
    })
  }

  bindAccount(input: Inputs['bindAccount']): Account {
    const account = this.account(input.accountId)
    if (input.expectedVerifiedAt !== undefined && input.expectedVerifiedAt !== account.lastVerifiedAt)
      throw new AppError('CANCELLED', '登录状态已变化，本次资料刷新已取消。')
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
}

export function accountCommands(store: AccountStore): StorageCommandMap {
  return {
    accounts: () => store.accounts(),
    reorderAccounts: (input) => store.reorderAccounts(input),
    account: (input) => store.account(input.accountId),
    createAccount: (input) => store.createAccount(input),
    renameAccount: (input) => store.renameAccount(input),
    deleteAccount: (input) => store.deleteAccount(input),
    setAccountVerification: (input) => store.setAccountVerification(input.accountId, input.verifiedAt),
    bindAccount: (input) => store.bindAccount(input),
    orphanSettingsClean: (input) => store.orphanSettingsClean(input)
  }
}
