import { useEffect, useRef, useState } from 'react'
import { Bookmark, ChevronDown, Folder, Pin, PinOff } from 'lucide-react'
import {
  platformLabel,
  type Account,
  type FavoriteFolder,
  type Snapshot
} from '../../../shared/contracts'
import { call } from '../api'
import type { Notify, SortOption } from './LibraryUI'
import { WorkBrowserPage } from './WorkBrowserPage'
import type { QueueEntry } from './Player'
import { readViewState, writeViewState } from '../viewState'
import { readLocal, writeLocal } from '../localStore'

const SORT_OPTIONS: SortOption[] = [
  { value: 'published', label: '按发布时间' },
  { value: 'collected', label: '按收藏先后' }
]

function FolderSelect(props: {
  folders: FavoriteFolder[]
  folderId: string | null
  totalAll: number
  onChange: (next: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const current = props.folderId
    ? props.folders.find((folder) => folder.id === props.folderId) ?? null
    : null
  const label = props.folderId ? (current?.title ?? '收藏夹') : '全部收藏'
  const count = props.folderId ? current?.localCount : props.totalAll
  const options = [
    { id: null as string | null, title: '全部收藏', count: props.totalAll },
    ...props.folders.map((folder) => ({
      id: folder.id as string | null,
      title: folder.title,
      count: folder.localCount
    }))
  ]

  return (
    <div className="folder-select" ref={rootRef}>
      <button
        type="button"
        className={`folder-select-btn ${open ? 'open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Bookmark size={14} />
        <span className="folder-select-label">{label}</span>
        {count !== undefined ? <span className="folder-select-count">{count}</span> : null}
        <ChevronDown size={14} className="folder-select-arrow" />
      </button>
      {open ? (
        <div className="folder-select-menu" role="listbox" aria-label="收藏夹">
          {options.map((option) => {
            const active = option.id === props.folderId
            return (
              <button
                key={option.id ?? '__all'}
                type="button"
                role="option"
                aria-selected={active}
                className={`folder-select-item ${active ? 'active' : ''}`}
                onClick={() => {
                  props.onChange(option.id)
                  setOpen(false)
                }}
              >
                {option.id === null ? <Bookmark size={14} /> : <Folder size={14} />}
                <span className="folder-select-title">{option.title}</span>
                {option.count !== undefined ? (
                  <span className="folder-select-count">{option.count}</span>
                ) : null}
              </button>
            )
          })}
          {!props.folders.length ? (
            <div className="folder-select-empty">同步后会在这里显示收藏夹</div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function FavoritesPage(props: {
  snapshot: Snapshot
  account: Account | null
  notify: Notify
  onPlay: (entries: QueueEntry[], startIndex: number) => void
  onOpenAccountDialog: () => void
}) {
  const { snapshot, account, notify, onPlay, onOpenAccountDialog } = props
  const accountId = account?.id ?? null
  const task =
    accountId && snapshot.favorites?.accountId === accountId ? snapshot.favorites : null
  const [folders, setFolders] = useState<FavoriteFolder[]>([])
  const [totalAll, setTotalAll] = useState(0)
  const [foldersLoaded, setFoldersLoaded] = useState(false)
  const [pinned, setPinned] = useState(() => readLocal<unknown>('favoritesFolderPinned', false) === true)
  const folderViewKey = `favorites-folder:${accountId ?? ''}`
  const [folderId, setFolderId] = useState<string | null>(
    () => readViewState<{ folderId: string | null }>(folderViewKey).folderId ?? null
  )
  const previousAccountRef = useRef(accountId)

  const changeFolder = (next: string | null) => {
    setFolderId(next)
    writeViewState(folderViewKey, { folderId: next })
  }

  const changePinned = (next: boolean) => {
    setPinned(next)
    writeLocal('favoritesFolderPinned', next)
  }

  useEffect(() => {
    if (previousAccountRef.current === accountId) return
    previousAccountRef.current = accountId
    setFolders([])
    setFoldersLoaded(false)
    setTotalAll(0)
    setFolderId(readViewState<{ folderId: string | null }>(folderViewKey).folderId ?? null)
  }, [accountId, folderViewKey])

  useEffect(() => {
    if (!accountId) {
      setFolders([])
      setTotalAll(0)
      return
    }
    let cancelled = false
    call('favoriteFolders', { accountId })
      .then((list) => {
        if (!cancelled) {
          setFolders(list)
          setFoldersLoaded(true)
        }
      })
      .catch(() => {
        if (!cancelled) setFoldersLoaded(true)
      })
    call('query', { scope: 'favorites', accountId, offset: 0, limit: 1 })
      .then((page) => {
        if (!cancelled) setTotalAll(page.total)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [accountId, task?.updatedAt, snapshot.libraryRevision])

  useEffect(() => {
    if (foldersLoaded && folderId && !folders.some((folder) => folder.id === folderId)) {
      changeFolder(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [foldersLoaded, folders, folderId])

  const startTask = async (mode: 'new' | 'full') => {
    if (!account) return
    await call('favoritesStart', {
      accountId: account.id,
      mode: mode === 'new' ? 'new' : 'sync'
    })
    notify(
      mode === 'new'
        ? '已开始采集新增收藏，遇到已收藏作品后会自动停止。'
        : '已开始全量采集收藏，进度会实时更新。',
      'info'
    )
  }

  const controlTask = async (action: 'pause' | 'resume' | 'stop') => {
    if (!account || !task) return
    await call('favoritesControl', { accountId: account.id, taskId: task.id, action })
    if (action === 'stop') notify('已停止同步，已同步的收藏已保留。', 'info')
  }

  const login = async () => {
    if (!account) return
    await call('login', { accountId: account.id })
    notify(`已打开${platformLabel(account.platform)}登录窗口，请在窗口中完成登录。`, 'info')
  }

  const showFolders =
    !!account &&
    (!['xhs', 'pixiv'].includes(account.platform) || folders.length > 0)
  const stageText =
    task?.stage === 'new'
      ? '采集新增收藏'
      : task?.stage === 'all'
        ? '同步全部收藏'
        : task?.stage === 'folders'
          ? '同步收藏夹列表'
          : `同步收藏夹「${task?.folderTitle ?? ''}」（${task?.foldersDone ?? 0}/${task?.foldersTotal ?? 0}）`

  const folderSidebar =
    showFolders && pinned ? (
      <div className="side-list">
        <div className="side-list-head">
          <span>收藏夹</span>
          <div className="row-gap">
            <span>{folders.length ? `${folders.length} 个` : ''}</span>
            <button
              type="button"
              className="icon-btn sm"
              title="取消固定，改回顶部下拉"
              onClick={() => changePinned(false)}
            >
              <PinOff size={13} />
            </button>
          </div>
        </div>
        <button
          className={`side-list-item ${folderId === null ? 'active' : ''}`}
          onClick={() => changeFolder(null)}
        >
          <Bookmark size={14} />
          <span className="side-list-title">全部收藏</span>
          <span className="side-list-count">{totalAll}</span>
        </button>
        {folders.map((folder) => (
          <button
            key={folder.id}
            className={`side-list-item ${folderId === folder.id ? 'active' : ''}`}
            onClick={() => changeFolder(folder.id)}
            title={`${folder.title}（平台显示 ${folder.remoteCount} 个）`}
          >
            <Folder size={14} />
            <span className="side-list-title">{folder.title}</span>
            <span className="side-list-count">{folder.localCount}</span>
          </button>
        ))}
        {!folders.length ? (
          <div className="side-list-head" style={{ paddingTop: 6 }}>
            同步后会在这里显示收藏夹
          </div>
        ) : null}
      </div>
    ) : null

  const folderSelect =
    showFolders && !pinned ? (
      <div className="folder-select-row">
        <FolderSelect
          folders={folders}
          folderId={folderId}
          totalAll={totalAll}
          onChange={changeFolder}
        />
        <button
          type="button"
          className="icon-btn sm"
          title="固定到侧栏"
          onClick={() => changePinned(true)}
        >
          <Pin size={13} />
        </button>
      </div>
    ) : null

  const folderTitle = folders.find((folder) => folder.id === folderId)?.title ?? folderId

  return (
    <WorkBrowserPage
      account={account}
      snapshot={snapshot}
      notify={notify}
      onPlay={onPlay}
      onOpenAccountDialog={onOpenAccountDialog}
      title="收藏"
      subtitle="同步并浏览账号的收藏与收藏夹。"
      loadingLabel="正在加载收藏列表…"
      noAccountIcon={<Bookmark size={32} />}
      noAccountDescription="先添加并登录一个账号，再开始同步收藏。"
      kind="favorites"
      scope={folderId ? 'folder' : 'favorites'}
      folderId={folderId}
      source={folderId ? `folder:${folderTitle ?? ''}` : 'favorites'}
      sortOptions={SORT_OPTIONS}
      task={task}
      runningText={`正在${stageText}`}
      pausedFallback="同步已暂停。"
      stoppedFallback="同步已停止。"
      completedFallback="收藏与收藏夹已同步完成。"
      subtitleExtra={() => (folders.length ? ` · 共 ${folders.length} 个收藏夹` : '')}
      loginDescription={(account) =>
        `该账号尚未登录${platformLabel(account.platform)}，完成登录后才能同步收藏。`
      }
      emptyIcon={<Bookmark size={30} />}
      emptyTitle={(isDefault) =>
        folderId
          ? '该收藏夹暂无本地作品'
          : isDefault
            ? '还没有同步过收藏'
            : '没有符合条件的作品'
      }
      emptyDescription={(isDefault) =>
        isDefault && !folderId
          ? '点击“全量采集”拉取全部收藏内容，或点“采集新增”只检查新增。'
          : '换个关键词或筛选条件试试。'
      }
      emptyShowActions={!folderId}
      sidebar={folderSidebar}
      titleAccessory={folderSelect}
      startTask={startTask}
      controlTask={controlTask}
      login={login}
    />
  )
}
