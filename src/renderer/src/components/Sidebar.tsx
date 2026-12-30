import {
  Bookmark,
  ChevronRight,
  Download,
  GripVertical,
  Heart,
  ListVideo,
  Plus,
  Settings,
  Users
} from 'lucide-react'
import type { Account, Snapshot } from '../../../shared/contracts'
import { platformLabel } from '../../../shared/contracts'
import iconUrl from '../assets/icon.png'
import { AccountAvatar } from './AccountAvatar'
import { useAccountDrag } from './accountDrag'

export type PageId =
  | 'accounts'
  | 'likes'
  | 'favorites'
  | 'local'
  | `local:${string}`
  | 'tasks'
  | 'settings'

const ACCOUNT_TABS: { id: 'likes' | 'favorites' | 'local'; label: string; icon: typeof Heart }[] = [
  { id: 'likes', label: '喜欢', icon: Heart },
  { id: 'favorites', label: '收藏', icon: Bookmark },
  { id: 'local', label: '本地', icon: Download }
]

export function Sidebar(props: {
  snapshot: Snapshot
  activeAccountId: string | null
  page: PageId
  expandedAccounts: Set<string>
  onToggleAccount: (accountId: string) => void
  onOpenAccountPage: (account: Account, target: 'likes' | 'favorites' | 'local') => void
  onPage: (page: PageId) => void
  onAddAccount: () => void
  onReorderAccounts: (accountIds: string[]) => void
}) {
  const { snapshot, page, activeAccountId, expandedAccounts } = props
  const dots: Partial<Record<PageId, boolean>> = {
    likes: snapshot.collection?.status === 'running',
    favorites: snapshot.favorites?.status === 'running',
    tasks:
      snapshot.downloadTask?.status === 'running' ||
      snapshot.downloadTask?.status === 'waiting' ||
      snapshot.interactionTask?.status === 'running' ||
      snapshot.interactionTask?.status === 'waiting'
  }
  const accounts = snapshot.accounts
  const liveIds = new Set(accounts.map((account) => account.id))
  const localOrphans = snapshot.localAccounts.filter(
    (account) => account.itemCount > 0 && !liveIds.has(account.accountId)
  )
  const { dragClass, dragProps } = useAccountDrag(
    accounts.map((account) => account.id),
    props.onReorderAccounts
  )

  return (
    <aside className="sidebar">
      <div className="brand">
        <img className="brand-mark" src={iconUrl} alt="" draggable={false} />
        <div>
          <div className="brand-name">CollectHub</div>
          <div className="brand-sub">多平台收藏与下载</div>
        </div>
      </div>

      <nav className="nav">
        <button
          className={`nav-item ${page === 'local' ? 'active' : ''}`}
          onClick={() => props.onPage('local')}
        >
          <Download size={17} />
          本地库
        </button>
      </nav>

      <div className="sidebar-divider" />

      <div className="account-tree-wrap">
        <div className="account-tree-head">
          <span>我的账户</span>
          <button className="icon-btn sm" title="添加账号" onClick={props.onAddAccount}>
            <Plus size={14} />
          </button>
        </div>
        <div className="account-tree">
          {accounts.map((account) => {
            const open = expandedAccounts.has(account.id)
            const active = account.id === activeAccountId
            const loginHint = !account.remoteId ? '未登录' : account.lastVerifiedAt === null ? '待登录' : ''
            const displayName = account.nickname || account.name
            return (
              <div
                className={`account-node ${dragClass(account.id)}`}
                key={account.id}
                {...dragProps(account.id)}
              >
                <button
                  className={`account-toggle ${open ? 'open' : ''} ${active ? 'active' : ''}`}
                  onClick={() => props.onToggleAccount(account.id)}
                  title={`${platformLabel(account.platform)} · ${displayName}${
                    loginHint ? `（${loginHint}）` : ''
                  }`}
                >
                  <GripVertical size={13} className="drag-grip" aria-hidden />
                  <AccountAvatar url={account.avatarUrl} label={platformLabel(account.platform)} />
                  <span className="account-name ellipsis">
                    {platformLabel(account.platform)} · {displayName}
                  </span>
                  {loginHint ? <span className="account-unlogged" title={loginHint} /> : null}
                  <ChevronRight size={14} className="chevron" />
                </button>
                {open ? (
                  <div className="account-children">
                    {ACCOUNT_TABS.filter((tab) => account.platform !== 'pixiv' || tab.id !== 'likes').map((tab) => {
                      const Icon = tab.icon
                      const tabActive =
                        tab.id === 'local' ? page === `local:${account.id}` : active && page === tab.id
                      return (
                        <button
                          key={tab.id}
                          className={`nav-subitem ${tabActive ? 'active' : ''}`}
                          onClick={() => props.onOpenAccountPage(account, tab.id)}
                        >
                          <Icon size={14} />
                          {tab.label}
                          {active && dots[tab.id] ? <span className="nav-dot" /> : null}
                        </button>
                      )
                    })}
                  </div>
                ) : null}
              </div>
            )
          })}
          {localOrphans.map((account) => {
            const open = expandedAccounts.has(account.accountId)
            const displayName = account.nickname || account.name
            const localPage: PageId = `local:${account.accountId}`
            return (
              <div className="account-node account-node-orphan" key={account.accountId}>
                <button
                  className={`account-toggle ${open ? 'open' : ''}`}
                  onClick={() => props.onToggleAccount(account.accountId)}
                  title={`${platformLabel(account.platform)} · ${displayName}（账号已删除，仅保留本地数据）`}
                >
                  <span className="drag-grip-spacer" aria-hidden />
                  <AccountAvatar url={account.avatarUrl} label={platformLabel(account.platform)} />
                  <span className="account-name ellipsis">
                    {platformLabel(account.platform)} · {displayName}
                  </span>
                  <span className="account-orphan-badge">仅本地</span>
                  <ChevronRight size={14} className="chevron" />
                </button>
                {open ? (
                  <div className="account-children">
                    <button
                      className={`nav-subitem ${page === localPage ? 'active' : ''}`}
                      onClick={() => props.onPage(localPage)}
                    >
                      <Download size={14} /> 本地
                    </button>
                  </div>
                ) : null}
              </div>
            )
          })}
          {!accounts.length && !localOrphans.length ? (
            <div className="account-tree-empty">
              还没有账户，点击右上角 + 添加一个，这里会按「平台 · 用户名」显示。
            </div>
          ) : null}
        </div>
      </div>

      <nav className="nav">
        <button
          className={`nav-item ${page === 'accounts' ? 'active' : ''}`}
          onClick={() => props.onPage('accounts')}
        >
          <Users size={17} />
          账户管理
          {accounts.length ? <span className="nav-count">{accounts.length}</span> : null}
        </button>
        <button
          className={`nav-item ${page === 'tasks' ? 'active' : ''}`}
          onClick={() => props.onPage('tasks')}
        >
          <ListVideo size={17} />
          任务中心
          {dots.tasks ? <span className="nav-dot" /> : null}
        </button>
        <button
          className={`nav-item ${page === 'settings' ? 'active' : ''}`}
          onClick={() => props.onPage('settings')}
        >
          <Settings size={17} />
          设置
        </button>
      </nav>

      <div className="sidebar-foot">
        <span>本地 SQLite 存储</span>
        <span>v{snapshot.version}</span>
      </div>
    </aside>
  )
}
