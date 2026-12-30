import { useEffect, useState } from 'react'
import { Globe, GripVertical, LogIn, Pencil, Plus, RefreshCw, Trash2, Users } from 'lucide-react'
import type { Account, Snapshot } from '../../../shared/contracts'
import { platformLabel } from '../../../shared/contracts'
import { call, errorMessage } from '../api'
import { formatDateTime } from '../format'
import { AccountAvatar } from './AccountAvatar'
import { useAccountDrag } from './accountDrag'

type Notify = (text: string, kind?: 'info' | 'error' | 'success') => void

export function AccountsPage(props: {
  snapshot: Snapshot
  activeAccountId: string | null
  notify: Notify
  onAddAccount: () => void
  onLogin: (account: Account) => void
  onRename: (account: Account) => void
  onRemove: (account: Account) => void
  onReorderAccounts: (accountIds: string[]) => void
}) {
  const { snapshot, activeAccountId } = props
  const [counts, setCounts] = useState<Record<string, { likes: number; favorites: number }>>({})
  const [refreshingId, setRefreshingId] = useState<string | null>(null)
  const { dragClass, dragProps } = useAccountDrag(
    snapshot.accounts.map((account) => account.id),
    props.onReorderAccounts
  )

  const refreshProfile = async (account: Account) => {
    if (refreshingId) return
    setRefreshingId(account.id)
    try {
      await call('probeAccount', { accountId: account.id })
      props.notify('账号资料已刷新。', 'success')
    } catch (error) {
      props.notify(errorMessage(error, '刷新账号资料失败。'), 'error')
    } finally {
      setRefreshingId(null)
    }
  }

  const openBrowser = async (account: Account) => {
    try {
      await call('openAccountBrowser', { accountId: account.id })
    } catch (error) {
      props.notify(errorMessage(error, '打开内置浏览器失败。'), 'error')
    }
  }
  const accountIds = snapshot.accounts.map((account) => account.id).join(',')

  useEffect(() => {
    if (!snapshot.accounts.length) {
      setCounts({})
      return
    }
    let cancelled = false
    const load = async () => {
      const next: Record<string, { likes: number; favorites: number }> = {}
      await Promise.all(
        snapshot.accounts.map(async (account) => {
          try {
            const [likes, favorites] = await Promise.all([
              call('query', { scope: 'likes', accountId: account.id, offset: 0, limit: 1 }),
              call('query', { scope: 'favorites', accountId: account.id, offset: 0, limit: 1 })
            ])
            next[account.id] = { likes: likes.total, favorites: favorites.total }
          } catch {
            next[account.id] = { likes: 0, favorites: 0 }
          }
        })
      )
      if (!cancelled) setCounts(next)
    }
    void load()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    accountIds,
    snapshot.libraryRevision,
    snapshot.collection?.status,
    snapshot.collection?.updatedAt,
    snapshot.favorites?.status,
    snapshot.favorites?.updatedAt
  ])

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">账户管理</h1>
          <p className="page-sub">
            管理多平台账号。每个账号会在左侧以「平台 · 用户名」显示，展开即可查看该账号的喜欢、收藏与本地作品；已登录账号可打开内置浏览器浏览平台网页；全局本地库与下载任务由所有账号共享，删除账号时可选择保留其本地数据。
          </p>
        </div>
        <div className="header-actions">
          <button className="btn btn-primary" onClick={props.onAddAccount}>
            <Plus size={15} /> 添加账号
          </button>
        </div>
      </div>

      {snapshot.accounts.length ? (
        <div className="account-grid">
          {snapshot.accounts.map((account) => {
            const active = account.id === activeAccountId
            const verified = !!account.remoteId && account.lastVerifiedAt !== null
            const displayName = account.nickname || account.name
            const count = counts[account.id]
            return (
              <div
                className={`account-card ${active ? 'active' : ''} ${dragClass(account.id)}`}
                key={account.id}
                {...dragProps(account.id)}
              >
                <div className="account-card-head">
                  <GripVertical size={15} className="drag-grip" aria-hidden />
                  <AccountAvatar url={account.avatarUrl} label={platformLabel(account.platform)} large />
                  <div className="account-card-title">
                    <b className="ellipsis">
                      {platformLabel(account.platform)} · {displayName}
                    </b>
                    <span>{account.name}</span>
                  </div>
                  <span className={`tag-plain ${verified ? 'ok' : 'warn'}`}>
                    {verified ? '已登录' : account.remoteId ? '待登录' : '未登录'}
                  </span>
                </div>

                <div className="account-card-meta">
                  <div>
                    <span>平台</span>
                    <b>{platformLabel(account.platform)}</b>
                  </div>
                  <div>
                    <span>账号名称</span>
                    <b>{account.name}</b>
                  </div>
                  <div>
                    <span>平台昵称</span>
                    <b>{account.nickname || '—'}</b>
                  </div>
                  <div>
                    <span>喜欢 / 收藏</span>
                    <b>
                      {count ? (
                        <>
                          {count.likes} / {count.favorites}
                        </>
                      ) : (
                        '读取中…'
                      )}
                    </b>
                  </div>
                  <div>
                    <span>最近核验</span>
                    <b>{account.lastVerifiedAt ? formatDateTime(account.lastVerifiedAt) : '尚未核验'}</b>
                  </div>
                  <div>
                    <span>平台标识</span>
                    <b className="mono ellipsis" title={account.remoteId ?? undefined}>
                      {account.remoteId ?? '—'}
                    </b>
                  </div>
                </div>

                <div className="account-card-actions">
                  <div className="account-card-actions-main">
                    <button
                      className={`btn btn-sm ${verified ? '' : 'btn-primary'}`}
                      disabled={refreshingId === account.id}
                      onClick={() => props.onLogin(account)}
                      title={account.remoteId ? '清除该账号的 Cookie 和本地存储后重新登录' : '登录该账号'}
                    >
                      <LogIn size={14} /> {account.remoteId ? '重新登录' : '登录'}
                    </button>
                    <button
                      className={`btn btn-sm ${verified ? 'btn-primary' : ''}`}
                      disabled={!verified}
                      onClick={() => void openBrowser(account)}
                      title={verified ? '使用该账号打开内置浏览器浏览平台网页' : '请先登录该账号'}
                    >
                      <Globe size={14} /> 打开浏览器
                    </button>
                  </div>
                  <div className="account-card-actions-sub">
                    <button
                      className="btn btn-sm"
                      disabled={!verified || refreshingId === account.id}
                      onClick={() => void refreshProfile(account)}
                      title="刷新头像、昵称与核验时间"
                    >
                      <RefreshCw size={14} className={refreshingId === account.id ? 'spin' : ''} />{' '}
                      {refreshingId === account.id ? '刷新中…' : '刷新资料'}
                    </button>
                    <span className="account-card-actions-spacer" />
                    <button
                      className="btn btn-sm"
                      title="重命名账号"
                      onClick={() => props.onRename(account)}
                    >
                      <Pencil size={13} /> 重命名
                    </button>
                    <button
                      className="btn btn-sm btn-danger"
                      title="删除账号"
                      onClick={() => props.onRemove(account)}
                    >
                      <Trash2 size={13} /> 删除
                    </button>
                  </div>
                </div>
                {active ? <span className="account-card-current">当前选中</span> : null}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="empty">
          <Users size={32} />
          <h3>还没有添加账户</h3>
          <p>添加并登录一个抖音或小红书账号后，左侧边栏会出现「平台 · 用户名」，展开可以查看喜欢与收藏。</p>
          <button className="btn btn-primary" onClick={props.onAddAccount}>
            <Plus size={15} /> 添加账号
          </button>
        </div>
      )}
    </div>
  )
}
