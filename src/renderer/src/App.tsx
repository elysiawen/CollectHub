import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Info, Loader2 } from 'lucide-react'
import { PLATFORMS, platformLabel, type Account, type Snapshot, type Theme } from '../../shared/contracts'
import { call, errorMessage } from './api'
import iconUrl from './assets/icon.png'
import { Sidebar, type PageId } from './components/Sidebar'
import { TitleBar } from './components/TitleBar'
import { AccountsPage } from './components/AccountsPage'
import { LikesPage } from './components/LikesPage'
import { FavoritesPage } from './components/FavoritesPage'
import { LocalLibraryPage } from './components/LocalLibraryPage'
import { TasksPage } from './components/TasksPage'
import { SettingsPage } from './components/SettingsPage'
import type { QueueEntry } from './components/Player'
import { Dialog } from './components/Dialog'
import { formatBytes } from './format'
import { readLocal, writeLocal } from './localStore'
import {
  readCloseToTray,
  readTheme,
  writeCloseToTray,
  writeTheme
} from './uiPrefs'

type ToastKind = 'info' | 'success' | 'error'
interface Toast {
  id: number
  kind: ToastKind
  text: string
}

type Notify = (text: string, kind?: ToastKind) => void

const PAGE_IDS: PageId[] = ['accounts', 'likes', 'favorites', 'local', 'tasks', 'settings']
const storedExpandedAccounts = readLocal<unknown>('ui.expandedAccounts', null)

function initialPage(): PageId {
  const stored = readLocal<unknown>('ui.page', null)
  if (typeof stored !== 'string') return 'accounts'
  if (PAGE_IDS.includes(stored as PageId)) return stored as PageId
  if (/^local:.+$/.test(stored)) return stored as PageId
  return 'accounts'
}

function initialExpandedAccounts(): Set<string> {
  if (!Array.isArray(storedExpandedAccounts)) return new Set()
  return new Set(
    storedExpandedAccounts.filter((value): value is string => typeof value === 'string')
  )
}

function AddAccountDialog(props: {
  busy: boolean
  onClose: () => void
  onSubmit: (name: string, platform: string) => void
}) {
  const [name, setName] = useState('')
  const [platform, setPlatform] = useState('douyin')
  const trimmed = name.trim()
  return (
    <Dialog
      title="添加账号"
      busy={props.busy}
      onClose={props.onClose}
      footer={
        <>
          <button className="btn" onClick={props.onClose} disabled={props.busy}>
            取消
          </button>
          <button
            className="btn btn-primary"
            disabled={props.busy || !trimmed}
            onClick={() => trimmed && props.onSubmit(trimmed, platform)}
          >
            {props.busy ? '创建中…' : '创建并登录'}
          </button>
        </>
      }
    >
      <div className="modal-desc">
        选择平台并给账号取一个本地显示名称，创建后会立即打开{platformLabel(platform)}登录窗口。每个账号使用独立的登录分区，数据互不干扰；侧边栏会按「平台 · 用户名」展示该账号。
      </div>
      <div className="field">
        <label>平台</label>
        <div className="segmented">
          {PLATFORMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={platform === item.id ? 'active' : ''}
              disabled={props.busy}
              onClick={() => setPlatform(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label>账号名称</label>
        <input
          className="input"
          autoFocus
          maxLength={40}
          value={name}
          placeholder="例如：主号"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && trimmed && !props.busy)
              props.onSubmit(trimmed, platform)
          }}
        />
      </div>
    </Dialog>
  )
}

export function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [theme, setTheme] = useState<Theme>(readTheme)
  const [closeToTray, setCloseToTray] = useState(readCloseToTray)
  const [page, setPageState] = useState<PageId>(initialPage)
  const [expandedAccounts, setExpandedAccounts] = useState<Set<string>>(initialExpandedAccounts)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [addOpen, setAddOpen] = useState(false)
  const [reloginTarget, setReloginTarget] = useState<Account | null>(null)
  const [renameTarget, setRenameTarget] = useState<Account | null>(null)
  const [removeTarget, setRemoveTarget] = useState<Account | null>(null)
  const [removeSummary, setRemoveSummary] = useState<{ count: number; totalBytes: number } | null>(
    null
  )
  const [removeDeleteLocal, setRemoveDeleteLocal] = useState(false)
  const [dialogBusy, setDialogBusy] = useState(false)
  const [pendingAccountId, setPendingAccountId] = useState<string | null>(null)
  const toastSeq = useRef(0)
  const removeRequestSeq = useRef(0)
  const expandedInit = useRef(Array.isArray(storedExpandedAccounts))

  const setPage = useCallback((next: PageId) => {
    setPageState(next)
    writeLocal('ui.page', next)
  }, [])

  const notify: Notify = useCallback((text, kind = 'info') => {
    const id = (toastSeq.current += 1)
    setToasts((previous) => [...previous.slice(-3), { id, kind, text }])
    setTimeout(
      () => setToasts((previous) => previous.filter((toast) => toast.id !== id)),
      kind === 'error' ? 6000 : 3800
    )
  }, [])

  useEffect(() => {
    let alive = true
    call('snapshot', {})
      .then((next) => {
        if (alive) setSnapshot(next)
      })
      .catch((error) => {
        notify(errorMessage(error, '无法连接后台服务，请重启应用。'), 'error')
      })
    const off = window.collecthub.onChanged(() => {
      void call('snapshot', {})
        .then((next) => setSnapshot(next))
        .catch(() => undefined)
    })
    return () => {
      alive = false
      off()
    }
  }, [notify])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    writeTheme(theme)
  }, [theme])

  useEffect(() => {
    writeCloseToTray(closeToTray)
    void call('closeToTray', { enabled: closeToTray }).catch(() => undefined)
  }, [closeToTray])

  const snapshotLoaded = snapshot !== null
  useEffect(() => {
    if (!snapshotLoaded) return
    writeLocal('ui.expandedAccounts', [...expandedAccounts])
  }, [snapshotLoaded, expandedAccounts])

  const accounts = snapshot?.accounts ?? []
  const localAccounts = snapshot?.localAccounts ?? []
  const accountIds = accounts.map((account) => account.id).join(',')
  const expandableIdsKey = [
    ...accounts.map((account) => account.id),
    ...localAccounts
      .filter((account) => account.itemCount > 0)
      .map((account) => account.accountId)
  ].join(',')

  // Expand the active account on first load; prune removed accounts.
  useEffect(() => {
    if (!snapshot) return
    if (!expandedInit.current && accounts.length) {
      expandedInit.current = true
      const first = snapshot.activeAccountId ?? accounts[0]?.id
      if (first) setExpandedAccounts(new Set([first]))
    }
    setExpandedAccounts((previous) => {
      if (!previous.size) return previous
      const existing = new Set(accounts.map((account) => account.id))
      for (const local of localAccounts) {
        if (local.itemCount > 0) existing.add(local.accountId)
      }
      let changed = false
      const next = new Set<string>()
      for (const id of previous) {
        if (existing.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : previous
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountIds, expandableIdsKey])

  const snapshotActiveId = snapshot?.activeAccountId ?? null
  useEffect(() => {
    if (pendingAccountId && snapshotActiveId === pendingAccountId) setPendingAccountId(null)
  }, [snapshotActiveId, pendingAccountId])

  const effectiveActiveId =
    pendingAccountId && accounts.some((account) => account.id === pendingAccountId)
      ? pendingAccountId
      : snapshotActiveId
  const activeAccount =
    accounts.find((account) => account.id === effectiveActiveId) ?? accounts[0] ?? null
  const activeAccountId = activeAccount?.id ?? null

  useEffect(() => {
    if (activeAccount?.platform === 'pixiv' && page === 'likes') setPage('favorites')
  }, [activeAccount?.platform, page])

  useEffect(() => {
    if (!snapshot || !page.startsWith('local:')) return
    const scopedId = page.slice('local:'.length)
    const live = snapshot.accounts.some((account) => account.id === scopedId)
    const archived = snapshot.localAccounts.some(
      (account) => account.accountId === scopedId && account.itemCount > 0
    )
    if (!live && !archived) setPage('local')
  }, [snapshot, page, setPage])

  const switchTo = async (accountId: string) => {
    if (accountId === activeAccountId) return
    setPendingAccountId(accountId)
    try {
      await call('switchAccount', { accountId })
    } catch (error) {
      setPendingAccountId(null)
      throw error
    }
  }

  const handleToggleAccount = (accountId: string) => {
    if (
      accountId !== activeAccountId &&
      accounts.some((account) => account.id === accountId)
    ) {
      void switchTo(accountId).catch((error) => notify(errorMessage(error), 'error'))
    }
    setExpandedAccounts((previous) => {
      const next = new Set(previous)
      if (next.has(accountId)) next.delete(accountId)
      else next.add(accountId)
      return next
    })
  }

  const handleOpenAccountPage = async (
    account: Account,
    target: 'likes' | 'favorites' | 'local'
  ) => {
    const previousPage = page
    setExpandedAccounts((previous) => new Set(previous).add(account.id))
    setPage(target === 'local' ? `local:${account.id}` : target)
    if (account.id === activeAccountId) return
    setPendingAccountId(account.id)
    try {
      await call('switchAccount', { accountId: account.id })
    } catch (error) {
      setPendingAccountId(null)
      setPage(previousPage)
      notify(errorMessage(error), 'error')
    }
  }

  const handleLogin = async (account: Account) => {
    try {
      await call('login', { accountId: account.id })
      notify(`已打开${platformLabel(account.platform)}登录窗口，请在窗口中完成登录。`, 'info')
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  const confirmRelogin = async () => {
    if (!reloginTarget || dialogBusy) return
    setDialogBusy(true)
    try {
      await call('relogin', { accountId: reloginTarget.id })
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setReloginTarget(null)
      setDialogBusy(false)
    }
  }

  const handleAddAccount = async (name: string, platform: string) => {
    setDialogBusy(true)
    try {
      const account = await call('createAccount', { platform, name })
      setAddOpen(false)
      setExpandedAccounts((previous) => new Set(previous).add(account.id))
      setPage('accounts')
      await call('login', { accountId: account.id })
      notify(
        `账号已创建并显示在侧边栏，请在打开的${platformLabel(platform)}窗口中完成登录。`,
        'info'
      )
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setDialogBusy(false)
    }
  }

  const handleReorderAccounts = (accountIds: string[]) => {
    setSnapshot((previous) => {
      if (!previous) return previous
      const byId = new Map(previous.accounts.map((account) => [account.id, account]))
      const next = accountIds
        .map((id) => byId.get(id))
        .filter((account): account is Account => !!account)
      if (
        next.length !== previous.accounts.length ||
        new Set(accountIds).size !== previous.accounts.length
      )
        return previous
      return { ...previous, accounts: next }
    })
    void call('reorderAccounts', { accountIds }).catch((error) => {
      notify(errorMessage(error), 'error')
      void call('snapshot', {})
        .then((next) => setSnapshot(next))
        .catch(() => undefined)
    })
  }

  const handleRename = async (name: string) => {
    if (!renameTarget) return
    setDialogBusy(true)
    try {
      await call('renameAccount', { accountId: renameTarget.id, name })
      notify('账号已重命名。', 'success')
      setRenameTarget(null)
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setDialogBusy(false)
    }
  }

  const openRemoveDialog = (account: Account) => {
    const seq = (removeRequestSeq.current += 1)
    setRemoveTarget(account)
    setRemoveSummary(null)
    setRemoveDeleteLocal(false)
    void call('accountLocalSummary', { accountId: account.id })
      .then((summary) => {
        if (removeRequestSeq.current === seq) setRemoveSummary(summary)
      })
      .catch(() => {
        if (removeRequestSeq.current === seq) setRemoveSummary({ count: 0, totalBytes: 0 })
      })
  }

  const closeRemoveDialog = () => {
    if (dialogBusy) return
    removeRequestSeq.current += 1
    setRemoveTarget(null)
    setRemoveSummary(null)
    setRemoveDeleteLocal(false)
  }

  const handleRemove = async () => {
    if (!removeTarget) return
    setDialogBusy(true)
    try {
      const keptLocalData = !!removeSummary && removeSummary.count > 0 && !removeDeleteLocal
      await call('removeAccount', {
        accountId: removeTarget.id,
        deleteLocalData: removeDeleteLocal
      })
      notify(
        keptLocalData ? '账号已删除，该账号的本地数据已保留。' : '账号已删除。',
        'success'
      )
      setRemoveTarget(null)
      setRemoveSummary(null)
      setRemoveDeleteLocal(false)
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setDialogBusy(false)
    }
  }

  const openPlayer = useCallback(async (entries: QueueEntry[], startIndex: number) => {
    if (!entries.length) return
    const maxQueue = 2000
    let queue = entries
    let index = Math.max(0, Math.min(startIndex, entries.length - 1))
    if (queue.length > maxQueue) {
      const from = Math.max(0, Math.min(index - Math.floor(maxQueue / 2), queue.length - maxQueue))
      queue = queue.slice(from, from + maxQueue)
      index -= from
    }
    try {
      await call('openPlayer', {
        entries: queue.map((entry) => ({
          platform: entry.platform,
          workId: entry.workId,
          title: entry.title,
          author: entry.author,
          coverUrl: entry.coverUrl,
          accountId: entry.accountId,
          local: !entry.accountId,
          ...(entry.interaction ? { interaction: entry.interaction } : {})
        })),
        startIndex: index
      })
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }, [notify])

  const cancelAuth = async () => {
    try {
      await call('cancelAuth', {})
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  if (!snapshot) {
    return (
      <div className="desktop-shell">
        <TitleBar title="CollectHub" />
        <div className="onboarding">
          <div className="onboarding-card">
            <img className="brand-mark" src={iconUrl} alt="" draggable={false} />
            <h1>CollectHub</h1>
            <p style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
              <Loader2 size={16} className="spin" /> 正在启动本地服务…
            </p>
          </div>
        </div>
      </div>
    )
  }

  const auth = snapshot.authentication
  const authAccount = auth ? snapshot.accounts.find((item) => item.id === auth.accountId) : null
  const authLabel = platformLabel(authAccount?.platform ?? snapshot.platform)

  return (
    <div className="desktop-shell">
      <TitleBar title="CollectHub" />
      <div className="app">
      <Sidebar
        snapshot={snapshot}
        activeAccountId={activeAccountId}
        page={page}
        expandedAccounts={expandedAccounts}
        onToggleAccount={handleToggleAccount}
        onOpenAccountPage={(account, target) => void handleOpenAccountPage(account, target)}
        onPage={setPage}
        onAddAccount={() => setAddOpen(true)}
        onReorderAccounts={handleReorderAccounts}
      />
      <main className="main">
        {auth ? (
          <div className="main-banner-wrap">
            <div className="auth-banner">
              <div className="row">
                {auth.status === 'failed' ? (
                  <AlertTriangle size={16} />
                ) : (
                  <Loader2 size={16} className="spin" />
                )}
                <div>
                  <div className="title">
                    {auth.kind === 'login' ? `${authLabel}登录` : `需要完成${authLabel}验证`}
                  </div>
                  <div>{auth.message}</div>
                </div>
                <div className="row-gap" style={{ marginLeft: 'auto' }}>
                  {auth.status === 'failed' ? (
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() => {
                        const account = snapshot.accounts.find((item) => item.id === auth.accountId)
                        if (account) void handleLogin(account)
                        else notify('请先添加账号后再登录。', 'info')
                      }}
                    >
                      重试登录
                    </button>
                  ) : null}
                  <button className="btn btn-sm" onClick={() => void cancelAuth()}>
                    取消
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}
        <div
          key={
            page === 'likes' || page === 'favorites'
              ? `${page}:${activeAccountId ?? ''}`
              : page
          }
          className="page-stage"
        >
          {page === 'accounts' ? (
            <AccountsPage
              snapshot={snapshot}
              activeAccountId={activeAccountId}
              notify={notify}
              onAddAccount={() => setAddOpen(true)}
              onLogin={(account) => {
                if (account.remoteId) setReloginTarget(account)
                else void handleLogin(account)
              }}
              onRename={(account) => setRenameTarget(account)}
              onRemove={openRemoveDialog}
              onReorderAccounts={handleReorderAccounts}
            />
          ) : null}
          {page === 'likes' ? (
            <LikesPage
              snapshot={snapshot}
              account={activeAccount}
              notify={notify}
              onPlay={openPlayer}
              onOpenAccountDialog={() => setAddOpen(true)}
            />
          ) : null}
          {page === 'favorites' ? (
            <FavoritesPage
              snapshot={snapshot}
              account={activeAccount}
              notify={notify}
              onPlay={openPlayer}
              onOpenAccountDialog={() => setAddOpen(true)}
            />
          ) : null}
          {page === 'local' ? (
            <LocalLibraryPage snapshot={snapshot} notify={notify} onPlay={openPlayer} />
          ) : null}
          {page.startsWith('local:')
            ? (() => {
                const scopedId = page.slice('local:'.length)
                const live = snapshot.accounts.find((account) => account.id === scopedId)
                const archived = localAccounts.find(
                  (account) => account.accountId === scopedId && account.itemCount > 0
                )
                const lockedAccount = live
                  ? {
                      id: live.id,
                      platform: live.platform,
                      label: live.nickname || live.name,
                      archived: false
                    }
                  : archived
                    ? {
                        id: archived.accountId,
                        platform: archived.platform,
                        label: archived.nickname || archived.name,
                        archived: true
                      }
                    : null
                return lockedAccount ? (
                  <LocalLibraryPage
                    snapshot={snapshot}
                    notify={notify}
                    onPlay={openPlayer}
                    lockedAccount={lockedAccount}
                  />
                ) : null
              })()
            : null}
          {page === 'tasks' ? <TasksPage snapshot={snapshot} notify={notify} /> : null}
          {page === 'settings' ? (
            <SettingsPage
              snapshot={snapshot}
              notify={notify}
              theme={theme}
              onThemeChange={setTheme}
              closeToTray={closeToTray}
              onCloseToTrayChange={setCloseToTray}
            />
          ) : null}
        </div>
      </main>

      {addOpen ? (
        <AddAccountDialog
          busy={dialogBusy}
          onClose={() => setAddOpen(false)}
          onSubmit={(name, platform) => void handleAddAccount(name, platform)}
        />
      ) : null}

      {reloginTarget ? (
        <Dialog
          variant="confirm"
          title="确认重新登录？"
          danger
          confirmLabel="清除并重新登录"
          busy={dialogBusy}
          onConfirm={() => void confirmRelogin()}
          onClose={() => setReloginTarget(null)}
        >
          <div style={{ overflowWrap: 'anywhere' }}>
            将关闭{platformLabel(reloginTarget.platform)}账号「{reloginTarget.name}」的内置浏览器，
            清除该账号在本机的 Cookie 和本地存储（localStorage）。
          </div>
          <div style={{ marginTop: 10 }}>
            清除后需要重新登录原账号，正在进行的在线任务可能中断。喜欢、收藏和已下载的作品都会保留。
          </div>
        </Dialog>
      ) : null}

      {renameTarget ? (
        <Dialog
          variant="prompt"
          title="重命名账号"
          label="账号名称"
          defaultValue={renameTarget.name}
          busy={dialogBusy}
          onConfirm={(name) => void handleRename(name)}
          onClose={() => setRenameTarget(null)}
        />
      ) : null}

      {removeTarget ? (
        <Dialog
          variant="confirm"
          title="删除账号"
          danger
          confirmLabel={removeDeleteLocal ? '删除账号及本地数据' : '删除账号'}
          busy={dialogBusy}
          onConfirm={() => void handleRemove()}
          onClose={closeRemoveDialog}
        >
          <div>
            确定删除账号「{removeTarget.name}」吗？该账号的喜欢 / 收藏列表、采集记录、下载与取消任务记录以及登录状态会从本机移除。
            {removeSummary && removeSummary.count > 0
              ? `该账号在本地库中有 ${removeSummary.count} 个下载作品${
                  removeSummary.totalBytes > 0
                    ? `（约 ${formatBytes(removeSummary.totalBytes)}）`
                    : ''
                }，不勾选下方选项时会保留并继续显示在侧边栏。`
              : ''}
          </div>
          {removeSummary && removeSummary.count > 0 ? (
            <label className="check-row" style={{ marginTop: 10, alignItems: 'flex-start' }}>
              <input
                type="checkbox"
                checked={removeDeleteLocal}
                disabled={dialogBusy}
                onChange={(event) => setRemoveDeleteLocal(event.target.checked)}
              />
              <span>同时删除该账号的本地数据（含磁盘上已下载的作品文件，无法恢复）</span>
            </label>
          ) : null}
        </Dialog>
      ) : null}

      <div className="toast-wrap">
        {toasts.map((toast) => (
          <div className={`toast toast-${toast.kind}`} key={toast.id}>
            {toast.kind === 'error' ? (
              <AlertTriangle size={15} />
            ) : toast.kind === 'success' ? (
              <CheckCircle2 size={15} />
            ) : (
              <Info size={15} />
            )}
            <span>{toast.text}</span>
          </div>
        ))}
      </div>
      </div>
    </div>
  )
}
