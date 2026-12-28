import { useEffect, useRef, useState } from 'react'
import { Bookmark, Folder } from 'lucide-react'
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

const SORT_OPTIONS: SortOption[] = [
  { value: 'published', label: '按发布时间' },
  { value: 'collected', label: '按收藏先后' }
]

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
  const folderViewKey = `favorites-folder:${accountId ?? ''}`
  const [folderId, setFolderId] = useState<string | null>(
    () => readViewState<{ folderId: string | null }>(folderViewKey).folderId ?? null
  )
  const previousAccountRef = useRef(accountId)

  const changeFolder = (next: string | null) => {
    setFolderId(next)
    writeViewState(folderViewKey, { folderId: next })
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
    (!['xiaohongshu', 'pixiv'].includes(account.platform) || folders.length > 0)
  const stageText =
    task?.stage === 'new'
      ? '采集新增收藏'
      : task?.stage === 'all'
        ? '同步全部收藏'
        : task?.stage === 'folders'
          ? '同步收藏夹列表'
          : `同步收藏夹「${task?.folderTitle ?? ''}」（${task?.foldersDone ?? 0}/${task?.foldersTotal ?? 0}）`

  const sidebar = showFolders ? (
    <div className="side-list">
      <div className="side-list-head">
        <span>收藏夹</span>
        <span>{folders.length ? `${folders.length} 个` : ''}</span>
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
      sidebar={sidebar}
      startTask={startTask}
      controlTask={controlTask}
      login={login}
    />
  )
}
