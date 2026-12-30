import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Download,
  Folder,
  FolderOpen,
  FolderPlus,
  Info,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Trash2
} from 'lucide-react'
import {
  PLATFORMS,
  platformLabel,
  type DownloadFolder,
  type DownloadItemDetail,
  type DownloadItemInfo,
  type DownloadPage,
  type Snapshot
} from '../../../shared/contracts'
import { call, errorMessage } from '../api'
import { useLocalCoverMode, type LocalCoverMode } from '../uiPrefs'
import {
  fileKindLabel,
  formatBytes,
  formatDate,
  formatDateTime,
  formatDuration,
  formatNumber,
  itemStatusLabel,
  workTypeLabel
} from '../format'
import { ContextMenu } from './ContextMenu'
import { MediaCard } from './MediaCard'
import { Dialog } from './Dialog'
import { defaultFilters, filtersToQuery, isDefaultFilters, type Filters } from './FilterBar'
import {
  EmptyState,
  LibraryResults,
  ListToolbar,
  PageHeader,
  type SortOption
} from './LibraryUI'
import type { QueueEntry } from './Player'
import { readViewState, useRestoreScroll, writeViewState } from '../viewState'

const PAGE_SIZE = 50
const SORT_OPTIONS: SortOption[] = [
  { value: 'downloaded', label: '按下载时间' },
  { value: 'published', label: '按发布时间' }
]
const PLATFORM_OPTIONS = PLATFORMS.map((platform) => ({
  value: platform.id,
  label: platformLabel(platform.id)
}))

type Notify = (text: string, kind?: 'info' | 'error' | 'success') => void

function keyOf(item: { platform: string; workId: string }): string {
  return `${item.platform}:${item.workId}`
}

type LocalMenu = { x: number; y: number; item: DownloadItemInfo }

const LocalWorkCard = memo(function LocalWorkCard(props: {
  item: DownloadItemInfo
  libraryId?: string
  coverMode: LocalCoverMode
  selected: boolean
  selecting: boolean
  toggle: (item: DownloadItemInfo) => void
  play: (item: DownloadItemInfo) => void
  openAuthor: (item: DownloadItemInfo) => void
  setMenu: (menu: LocalMenu) => void
}) {
  const { item } = props
  const pct =
    item.totalBytes > 0
      ? Math.max(0, Math.min(100, (item.downloadedBytes / item.totalBytes) * 100))
      : 0
  return (
    <MediaCard
      coverUrl={item.coverUrl}
      localCover={props.libraryId
        ? { libraryId: props.libraryId, updatedAt: item.updatedAt, mode: props.coverMode }
        : undefined}
      mediaType={item.mediaType}
      isLive={item.isLive}
      title={item.title}
      author={item.author}
      publishedAt={item.publishedAt}
      durationMs={item.durationMs}
      selected={props.selected}
      selecting={props.selecting}
      onToggle={() => props.toggle(item)}
      onOpen={() => void props.play(item)}
      onAuthorClick={() => props.openAuthor(item)}
      onContextMenu={(event) => {
        event.preventDefault()
        props.setMenu({ x: event.clientX, y: event.clientY, item })
      }}
      overlay={
        item.status !== 'completed' ? (
          <span className={`status-pill status-${item.status}`}>
            {itemStatusLabel(item.status)}
          </span>
        ) : null
      }
    >
      {item.status !== 'completed' && item.totalFiles > 0 ? (
        <div className="progress">
          <span style={{ width: `${pct}%` }} />
        </div>
      ) : null}
      {item.errorReason ? (
        <div className="media-meta dl-error" title={item.errorReason}>
          <span className="media-author">{item.errorReason}</span>
        </div>
      ) : null}
    </MediaCard>
  )
})

export interface LockedLocalAccount {
  id: string
  platform: string
  label: string
  archived: boolean
}

export function LocalLibraryPage(props: {
  snapshot: Snapshot
  notify: Notify
  onPlay: (entries: QueueEntry[], startIndex: number) => void
  lockedAccount?: LockedLocalAccount | null
}) {
  const { snapshot, notify, onPlay, lockedAccount = null } = props
  const coverMode = useLocalCoverMode()
  const viewKey = lockedAccount ? `local:${lockedAccount.id}` : 'local'
  const [folders, setFolders] = useState<DownloadFolder[]>([])
  const [folderId, setFolderId] = useState<number | null>(
    () => readViewState<{ folderId: number | null }>(viewKey).folderId ?? null
  )
  const [filters, setFilters] = useState<Filters>(() => {
    const stored = readViewState<{ filters: Filters }>(viewKey).filters ?? defaultFilters
    return lockedAccount ? { ...stored, accountId: lockedAccount.id } : stored
  })
  const [offset, setOffset] = useState(() => readViewState(viewKey).offset ?? 0)
  const [rawData, setRawData] = useState<DownloadPage | null>(null)
  const [dataIdentity, setDataIdentity] = useState('')
  const [loading, setLoading] = useState(true)
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [multiSelect, setMultiSelect] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [menu, setMenu] = useState<LocalMenu | null>(null)
  const pageRef = useRef<HTMLDivElement>(null)

  const [detail, setDetail] = useState<DownloadItemDetail | null>(null)
  const [detailFolders, setDetailFolders] = useState<DownloadFolder[]>([])
  const [detailLoading, setDetailLoading] = useState(false)

  const [folderPrompt, setFolderPrompt] = useState<
    { mode: 'create' } | { mode: 'rename'; folder: DownloadFolder } | null
  >(null)
  const [folderDelete, setFolderDelete] = useState<DownloadFolder | null>(null)
  const [deleteTargets, setDeleteTargets] = useState<DownloadItemInfo[] | null>(null)
  const [manageFolders, setManageFolders] = useState(false)

  const [addTargets, setAddTargets] = useState<DownloadItemInfo[] | null>(null)
  const [addChecks, setAddChecks] = useState<Set<number>>(new Set())
  const [initialChecks, setInitialChecks] = useState<Set<number>>(new Set())
  const [addNewName, setAddNewName] = useState('')

  const filterKey = useMemo(() => JSON.stringify(filtersToQuery(filters)), [filters])
  const identityKey = `${folderId ?? ''}|${filterKey}|${offset}`
  const accountOptions = useMemo(() => {
    const liveIds = new Set(snapshot.accounts.map((account) => account.id))
    const options = snapshot.accounts.map((account) => ({
      value: account.id,
      label: `${account.nickname || account.name}（${platformLabel(account.platform)}）`
    }))
    for (const account of snapshot.localAccounts) {
      if (liveIds.has(account.accountId) || account.itemCount <= 0) continue
      options.push({
        value: account.accountId,
        label: `${account.nickname || account.name}（${platformLabel(account.platform)} · 仅本地）`
      })
    }
    return options
  }, [snapshot.accounts, snapshot.localAccounts])

  const refreshFolders = async () => {
    try {
      const list = await call('downloadFolders', {})
      setFolders(list)
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    void call('downloadFolders', {})
      .then((list) => {
        setFolders(list)
        setFolderId((current) => {
          if (current === null || list.some((folder) => folder.id === current)) return current
          writeViewState(viewKey, { folderId: null, offset: 0, scrollTop: 0 })
          return null
        })
      })
      .catch(() => undefined)
  }, [snapshot.libraryRevision])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    const requestedIdentity = identityKey
    call('downloadQuery', {
      scope: 'downloads',
      ...(folderId ? { folderId: String(folderId) } : {}),
      ...filtersToQuery(filters),
      offset,
      limit: PAGE_SIZE
    })
      .then((page) => {
        if (cancelled) return
        if (page.items.length === 0 && offset > 0 && offset >= page.total) {
          const nextOffset = Math.max(
            0,
            Math.floor(Math.max(0, page.total - 1) / PAGE_SIZE) * PAGE_SIZE
          )
          if (nextOffset !== offset) {
            setOffset(nextOffset)
            writeViewState(viewKey, { offset: nextOffset, scrollTop: 0 })
            return
          }
        }
        setRawData((previous) => {
          if (!previous || previous.libraryId !== page.libraryId) return page
          const existing = new Map(previous.items.map((item) => [keyOf(item), item]))
          const items = page.items.map((item) => {
            const old = existing.get(keyOf(item))
            if (!old) return item
            const keys = Object.keys(item) as (keyof DownloadItemInfo)[]
            return keys.every((field) => old[field] === item[field]) ? old : item
          })
          return { ...page, items }
        })
        setDataIdentity(requestedIdentity)
      })
      .catch((error) => {
        if (!cancelled) {
          setRawData(null)
          setDataIdentity(requestedIdentity)
          notify(errorMessage(error), 'error')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderId, filterKey, offset, snapshot.libraryRevision])

  const data = dataIdentity === identityKey ? rawData : null
  const displayLoading = loading || dataIdentity !== identityKey
  useRestoreScroll(viewKey, pageRef, !!data)

  const changeFolder = (next: number | null) => {
    setFolderId(next)
    setOffset(0)
    setSelection(new Set())
    writeViewState(viewKey, { folderId: next, offset: 0, scrollTop: 0 })
  }

  const changeFilters = (next: Filters) => {
    const normalized = lockedAccount ? { ...next, accountId: lockedAccount.id } : next
    setFilters(normalized)
    setOffset(0)
    setSelection(new Set())
    writeViewState(viewKey, { filters: normalized, offset: 0, scrollTop: 0 })
  }

  useEffect(() => {
    if (lockedAccount || !filters.accountId) return
    if (accountOptions.some((option) => option.value === filters.accountId)) return
    changeFilters({ ...filters, accountId: '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountOptions, filters.accountId, lockedAccount])

  const openFolder = async (item: { platform: string; workId: string }) => {
    try {
      await call('downloadOpenFolder', refOf(item))
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  // Background task snapshots replace the accounts array even when only progress changed.
  const latestSnapshot = useRef(snapshot)
  useLayoutEffect(() => {
    latestSnapshot.current = snapshot
  }, [snapshot])

  const openAuthor = useCallback((item: DownloadItemInfo) => {
    const current = latestSnapshot.current
    const platformAccounts = current.accounts.filter((account) => account.platform === item.platform)
    const activeAccountId =
      platformAccounts.find((account) => account.id === current.activeAccountId)?.id ?? null
    const sourceAccountId =
      item.sourceAccountId && platformAccounts.some((account) => account.id === item.sourceAccountId)
        ? item.sourceAccountId
        : null
    const accountId = activeAccountId ?? sourceAccountId ?? platformAccounts[0]?.id ?? null
    void call('openAuthor', {
      platform: item.platform,
      authorId: item.authorId,
      author: item.author,
      authorSecUid: item.authorSecUid ?? null,
      workId: item.workId,
      accountId,
      tab: 'local'
    }).catch((error) => notify(errorMessage(error), 'error'))
  }, [notify])

  const openDownloadRoot = async () => {
    try {
      await call('openFolder', { target: 'download' })
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  const openDetail = async (item: DownloadItemInfo) => {
    setDetailLoading(true)
    try {
      const [loaded, list] = await Promise.all([
        call('downloadItem', { platform: item.platform, workId: item.workId }),
        call('downloadFolders', { platform: item.platform, workId: item.workId })
      ])
      setDetail(loaded)
      setDetailFolders(list)
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setDetailLoading(false)
    }
  }

  const refreshDetail = async (platform: string, workId: string) => {
    try {
      const [loaded, list] = await Promise.all([
        call('downloadItem', { platform, workId }),
        call('downloadFolders', { platform, workId })
      ])
      setDetail(loaded)
      setDetailFolders(list)
    } catch {
      /* ignore */
    }
  }

  const queryLocalItems = useCallback(async (): Promise<DownloadItemInfo[]> => {
    const items: DownloadItemInfo[] = []
    let nextOffset = 0
    while (true) {
      const page = await call('downloadQuery', {
        scope: 'downloads',
        ...(folderId ? { folderId: String(folderId) } : {}),
        ...filtersToQuery(filters),
        offset: nextOffset,
        limit: 120
      })
      items.push(...page.items)
      nextOffset += page.items.length
      if (!page.items.length || nextOffset >= page.total) break
    }
    return items
  }, [folderId, filters])

  const playLocalItem = useCallback(async (item: DownloadItemInfo) => {
    try {
      const loaded = await call('downloadItem', { platform: item.platform, workId: item.workId })
      const playable = loaded.files.some(
        (file) =>
          file.status === 'completed' &&
          file.url &&
          ['video', 'image', 'live', 'cover'].includes(file.kind)
      )
      if (!playable) {
        const hasArchive = loaded.files.some(
          (file) => file.status === 'completed' && file.kind === 'archive'
        )
        notify(
          hasArchive
            ? '动图压缩包已下载，但暂不支持直接播放，请在本地库右键打开文件夹查看。'
            : '该作品还没有可播放的本地文件。',
          'info'
        )
        return
      }
      let queue: DownloadItemInfo[] = []
      try {
        queue = (await queryLocalItems()).filter((entry) => entry.completedFiles > 0)
      } catch {
        queue = []
      }
      const isCurrent = (entry: DownloadItemInfo) =>
        entry.platform === item.platform && entry.workId === item.workId
      let startIndex = queue.findIndex(isCurrent)
      if (startIndex < 0) {
        queue = [item, ...queue]
        startIndex = 0
      }
      onPlay(
        queue.map((entry) => ({
          platform: entry.platform,
          workId: entry.workId,
          title: entry.title,
          author: entry.author,
          coverUrl: entry.coverUrl,
          accountId: null,
          local: true,
          ...(isCurrent(entry) ? { detail: loaded } : {})
        })),
        startIndex
      )
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }, [notify, onPlay, queryLocalItems])

  const redownload = async (items: DownloadItemInfo[]) => {
    if (lockedAccount?.archived) {
      notify('该账号已删除，无法重新下载本地作品。', 'error')
      return
    }
    const liveIds = new Set(snapshot.accounts.map((account) => account.id))
    const accountId =
      items.find((item) => item.sourceAccountId && liveIds.has(item.sourceAccountId))
        ?.sourceAccountId ??
      snapshot.accounts.find((account) =>
        items.some((item) => item.platform === account.platform)
      )?.id ??
      null
    if (!accountId) {
      notify('请先添加并登录一个对应平台的账号，再重新下载作品。', 'error')
      return
    }
    setBusy('redownload')
    try {
      await call('downloadStart', {
        accountId,
        source: 'library',
        items: items.map((item) => ({ platform: item.platform, workId: item.workId }))
      })
      notify(`已创建下载任务（${items.length} 个作品），已完整的文件会自动跳过。`, 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTargets?.length) return
    const targets = deleteTargets
    setBusy('delete')
    let deleted = 0
    const errors: string[] = []
    for (const target of targets) {
      try {
        await call('downloadDelete', { platform: target.platform, workId: target.workId })
        deleted += 1
      } catch (error) {
        errors.push(errorMessage(error))
      }
    }
    setDeleteTargets(null)
    setSelection(new Set())
    if (
      detail &&
      targets.some(
        (target) =>
          target.platform === detail.item.platform && target.workId === detail.item.workId
      )
    )
      setDetail(null)
    if (errors.length) {
      notify(`已删除 ${deleted} 个，${errors.length} 个删除失败：${errors[0]}`, 'error')
    } else {
      notify(
        targets.length > 1
          ? `已删除 ${deleted} 个本地作品的文件与记录。`
          : '已删除本地文件与下载记录。',
        'success'
      )
    }
    setBusy(null)
  }

  const toggle = useCallback((item: DownloadItemInfo) => {
    const key = keyOf(item)
    setSelection((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const pageItems = data?.items ?? []
  const allSelected = pageItems.length > 0 && pageItems.every((item) => selection.has(keyOf(item)))
  const selectedItems = pageItems.filter((item) => selection.has(keyOf(item)))

  const toggleSelectPage = () => {
    setSelection((previous) => {
      const next = new Set(previous)
      if (allSelected) pageItems.forEach((item) => next.delete(keyOf(item)))
      else pageItems.forEach((item) => next.add(keyOf(item)))
      return next
    })
  }

  const openAddModal = async (items: DownloadItemInfo[]) => {
    if (!items.length) return
    try {
      const list =
        items.length === 1 && items[0]
          ? await call('downloadFolders', { platform: items[0].platform, workId: items[0].workId })
          : await call('downloadFolders', {})
      setFolders(list)
      const included = new Set(
        items.length === 1 ? list.filter((folder) => folder.included).map((folder) => folder.id) : []
      )
      setInitialChecks(included)
      setAddChecks(new Set(included))
      setAddNewName('')
      setAddTargets(items)
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  const confirmAddToFolder = async () => {
    if (!addTargets || !addTargets.length) return
    const refs = addTargets.map(refOf)
    setBusy('folders')
    try {
      const removedFolders = [...initialChecks].filter((id) => !addChecks.has(id))
      for (const id of removedFolders) {
        await call('downloadRemoveFromFolder', { folderId: id, items: refs })
      }
      const newFolder = addNewName.trim()
      if (addChecks.size || newFolder) {
        await call('downloadAddToFolder', {
          items: refs,
          folderIds: [...addChecks],
          ...(newFolder ? { newFolder } : {})
        })
      }
      notify('分组已更新。', 'success')
      setAddTargets(null)
      await refreshFolders()
      if (detail) await refreshDetail(detail.item.platform, detail.item.workId)
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const confirmFolderPrompt = async (name: string) => {
    if (!folderPrompt) return
    setBusy('folder')
    try {
      if (folderPrompt.mode === 'create') {
        await call('downloadFolderChange', { action: 'create', name })
        notify(`已创建分组「${name}」。`, 'success')
      } else {
        await call('downloadFolderChange', {
          action: 'rename',
          folderId: folderPrompt.folder.id,
          name
        })
        notify('分组已重命名。', 'success')
      }
      setFolderPrompt(null)
      await refreshFolders()
      if (detail) await refreshDetail(detail.item.platform, detail.item.workId)
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const confirmFolderDelete = async () => {
    if (!folderDelete) return
    setBusy('folder')
    try {
      await call('downloadFolderChange', { action: 'delete', folderId: folderDelete.id })
      notify(`已删除分组「${folderDelete.title}」，作品仍保留在本地库中。`, 'success')
      if (folderId === folderDelete.id) changeFolder(null)
      setFolderDelete(null)
      await refreshFolders()
      if (detail) await refreshDetail(detail.item.platform, detail.item.workId)
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const memberFolders = detailFolders.filter((folder) => folder.included)
  const addHasRemovals = [...initialChecks].some((id) => !addChecks.has(id))
  const addHasChanges = addChecks.size > 0 || !!addNewName.trim() || addHasRemovals

  return (
    <div
      className="page local-library"
      ref={pageRef}
      onScroll={(event) => writeViewState(viewKey, { scrollTop: event.currentTarget.scrollTop })}
    >
      <PageHeader
        title={lockedAccount ? `${lockedAccount.label} · 本地` : '本地库'}
        subtitle={
          lockedAccount
            ? lockedAccount.archived
              ? '账号已删除，仅保留该账号下载的本地作品。'
              : '仅显示该账号下载的本地作品。'
            : '全局本地库，跨账号共享。'
        }
        actions={
          <>
            <button className="btn btn-sm" onClick={() => void openDownloadRoot()}>
              <FolderOpen size={14} /> 打开下载目录
            </button>
            <button className="btn btn-sm" onClick={() => setManageFolders(true)}>
              <Folder size={14} /> 管理分组
            </button>
          </>
        }
      />

      <div className="chip-row">
        <button
          className={`chip ${folderId === null ? 'active' : ''}`}
          onClick={() => changeFolder(null)}
        >
          全部
        </button>
        {folders.map((folder) => (
          <button
            key={folder.id}
            className={`chip ${folderId === folder.id ? 'active' : ''}`}
            onClick={() => changeFolder(folder.id)}
            title={folder.title}
          >
            {folder.title} <span className="chip-count">{folder.count}</span>
          </button>
        ))}
        {!folders.length ? (
          <span className="muted" style={{ fontSize: 12 }}>
            还没有分组，点击右上角“新建分组”来整理下载的作品。
          </span>
        ) : null}
      </div>

      <ListToolbar
        filters={filters}
        onChange={changeFilters}
        years={data?.years ?? []}
        sortOptions={SORT_OPTIONS}
        platforms={lockedAccount ? undefined : PLATFORM_OPTIONS}
        accounts={lockedAccount ? undefined : accountOptions}
        total={data?.total ?? 0}
        multiSelect={multiSelect}
        pageCount={pageItems.length}
        allSelected={allSelected}
        selectedCount={selectedItems.length}
        onToggleSelectPage={toggleSelectPage}
        onEnterSelect={() => {
          setSelection(new Set())
          setMultiSelect(true)
        }}
        onExitSelect={() => {
          setMultiSelect(false)
          setSelection(new Set())
        }}
        selectedActions={
          <>
            <button className="btn btn-sm" onClick={() => void openAddModal(selectedItems)}>
              <FolderPlus size={14} /> 加入分组 ({selectedItems.length})
            </button>
            <button
              className="btn btn-sm"
              disabled={busy === 'redownload' || lockedAccount?.archived}
              title={lockedAccount?.archived ? '账号已删除，无法重新下载本地作品' : undefined}
              onClick={() => void redownload(selectedItems)}
            >
              <RotateCcw size={14} /> 重新下载所选 ({selectedItems.length})
            </button>
            <button
              className="btn btn-sm btn-danger"
              disabled={busy === 'delete'}
              onClick={() => setDeleteTargets(selectedItems)}
            >
              <Trash2 size={14} /> 删除所选 ({selectedItems.length})
            </button>
          </>
        }
      />

      <LibraryResults
        loading={displayLoading}
        items={data?.items ?? null}
        total={data?.total ?? 0}
        offset={offset}
        limit={PAGE_SIZE}
        loadingLabel="正在加载本地库…"
        getKey={keyOf}
        onPageChange={(next) => {
          setOffset(next)
          setSelection(new Set())
          writeViewState(viewKey, { offset: next, scrollTop: 0 })
        }}
        renderItem={(item) => (
          <LocalWorkCard
            item={item}
            libraryId={data?.libraryId}
            coverMode={coverMode}
            selected={selection.has(keyOf(item))}
            selecting={multiSelect}
            toggle={toggle}
            play={playLocalItem}
            openAuthor={openAuthor}
            setMenu={setMenu}
          />
        )}
        empty={
          <EmptyState
            icon={<Download size={32} />}
            title={
              folderId
                ? '该分组暂无作品'
                : isDefaultFilters({ ...filters, accountId: '' })
                  ? lockedAccount
                    ? '该账号还没有本地作品'
                    : '本地库还是空的'
                  : '没有符合条件的下载作品'
            }
            description={
              folderId
                ? '可以在喜欢、收藏或本地库中把作品加入这个分组。'
                : lockedAccount
                  ? '下载该账号的作品后会显示在这里。'
                  : '在喜欢或收藏页面勾选作品，点击“下载”即可保存最高画质文件到这里。'
            }
          />
        }
      />

      {detail || detailLoading ? (
        <Dialog
          title={detail ? detail.item.title || '作品详情' : '正在加载…'}
          onClose={() => {
            setDetail(null)
            setDetailLoading(false)
          }}
          wide
          footer={
            detail ? (
              <>
                <button
                  className="btn btn-danger"
                  onClick={() => setDeleteTargets([detail.item])}
                >
                  <Trash2 size={14} /> 删除文件
                </button>
                <button className="btn" onClick={() => void openAddModal([detail.item])}>
                  <FolderPlus size={14} /> 管理分组
                </button>
                <button className="btn" onClick={() => void openFolder(detail.item)}>
                  <FolderOpen size={14} /> 打开文件夹
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    setDetail(null)
                    setDetailLoading(false)
                  }}
                >
                  关闭
                </button>
                <button
                  className="btn btn-primary"
                  onClick={() => void playLocalItem(detail.item)}
                >
                  <Play size={14} /> 播放 / 预览
                </button>
              </>
            ) : null
          }
        >
          {detail ? (
            <div className="detail-grid">
              <div className="detail-row">
                <span>作者</span>
                <b>
                  @{detail.item.author || '未知作者'}
                  <span className="muted">（ID: {detail.item.authorId}）</span>
                  {' · '}
                  <button
                    className="link-btn"
                    disabled={!detail.item.authorSecUid}
                    title={
                      detail.item.authorSecUid
                        ? '复制作者主页链接'
                        : '缺少作者主页标识：重新下载该作品后即可复制'
                    }
                    onClick={() => {
                      if (!detail.item.authorSecUid) return
                      void call('copyAuthorLink', {
                        platform: detail.item.platform,
                        secUid: detail.item.authorSecUid
                      })
                        .then(() => notify('作者主页链接已复制。', 'success'))
                        .catch((error) => notify(errorMessage(error), 'error'))
                    }}
                  >
                    复制作者主页
                  </button>
                  {' · '}
                  <button
                    className="link-btn"
                    title="在新窗口查看该作者已采集与已下载的作品"
                    onClick={() => openAuthor(detail.item)}
                  >
                    查看作者主页
                  </button>
                </b>
              </div>
              <div className="detail-row">
                <span>类型 / 发布时间</span>
                <b>
                  {workTypeLabel(detail.item.mediaType, detail.item.isLive)} ·{' '}
                  {formatDate(detail.item.publishedAt)}
                  {detail.item.durationMs ? ` · 时长 ${formatDuration(detail.item.durationMs)}` : ''}
                </b>
              </div>
              <div className="detail-row">
                <span>状态</span>
                <b>{itemStatusLabel(detail.item.status)}</b>
              </div>
              {detail.item.qualityLabel || detail.item.videoWidth ? (
                <div className="detail-row">
                  <span>视频画质</span>
                  <b>
                    {detail.item.qualityLabel ? `${detail.item.qualityLabel} · ` : ''}
                    {detail.item.videoWidth && detail.item.videoHeight
                      ? `${detail.item.videoWidth}×${detail.item.videoHeight}`
                      : '未知分辨率'}
                    {detail.item.videoFps ? ` · ${detail.item.videoFps} fps` : ''}
                    {detail.item.videoBitrate
                      ? ` · ${Math.round(detail.item.videoBitrate / 1000)} kbps`
                      : ''}
                    {detail.item.videoCodec ? ` · ${detail.item.videoCodec}` : ''}
                  </b>
                </div>
              ) : null}
              {detail.item.likeCount != null ? (
                <div className="detail-row">
                  <span>互动数据</span>
                  <b>
                    赞 {formatNumber(detail.item.likeCount)} · 评 {formatNumber(detail.item.commentCount)} ·
                    藏 {formatNumber(detail.item.collectCount)} · 转 {formatNumber(detail.item.shareCount)}
                  </b>
                </div>
              ) : null}
              <div className="detail-row">
                <span>来源</span>
                <b>
                  {detail.accountName ? `账号「${detail.accountName}」 · ` : ''}
                  {detail.item.sourceType ?? '未知'}
                  {detail.item.sourceUrl ? (
                    <>
                      {' · '}
                      <button
                        className="link-btn"
                        onClick={() => {
                          void call('copyWorkLink', {
                            platform: detail.item.platform,
                            workId: detail.item.workId
                          })
                            .then(() => notify('作品链接已复制。', 'success'))
                            .catch((error) => notify(errorMessage(error), 'error'))
                        }}
                      >
                        复制链接
                      </button>
                    </>
                  ) : null}
                </b>
              </div>
              <div className="detail-row">
                <span>下载时间</span>
                <b>
                  {formatDateTime(detail.item.completedAt ?? detail.item.updatedAt)}
                  {detail.item.completedAt ? '' : '（未完成）'}
                </b>
              </div>
              {detail.item.dirPath ? (
                <div className="detail-row">
                  <span>保存目录</span>
                  <b className="detail-path" title={detail.item.dirPath}>
                    {detail.item.dirPath}
                  </b>
                </div>
              ) : null}
              {detail.item.tags && detail.item.tags.length ? (
                <div className="detail-row">
                  <span>标签</span>
                  <b>{detail.item.tags.map((tag) => `#${tag}`).join(' ')}</b>
                </div>
              ) : null}
              <div className="detail-row">
                <span>分组</span>
                <b>
                  {memberFolders.length
                    ? memberFolders.map((folder) => folder.title).join('、')
                    : '未分组'}
                </b>
              </div>
              {detail.item.errorReason ? (
                <div className="detail-row">
                  <span>错误</span>
                  <b className="dl-error">{detail.item.errorReason}</b>
                </div>
              ) : null}
              <div className="detail-files">
                <div className="side-list-head" style={{ padding: '4px 0 6px' }}>
                  文件（{detail.files.length}）
                </div>
                {detail.files.map((file) => (
                  <div className="detail-file-row" key={file.id}>
                    <span className="detail-file-name" title={file.fileName}>
                      {fileKindLabel(file.kind, file.indexNo)} · {file.fileName}
                    </span>
                    <span className="muted">
                      {formatBytes(file.sizeBytes ?? file.downloadedBytes)}
                    </span>
                    <span className={`status-pill status-${file.status}`}>
                      {itemStatusLabel(file.status)}
                    </span>
                  </div>
                ))}
                {!detail.files.length ? <div className="muted">还没有文件记录。</div> : null}
              </div>
            </div>
          ) : (
            <div className="empty" style={{ padding: '24px 0' }}>
              <Loader2 className="spin" size={22} />
            </div>
          )}
        </Dialog>
      ) : null}

      {manageFolders ? (
        <Dialog title="管理分组" onClose={() => setManageFolders(false)}>
          <div className="modal-desc">分组仅影响本地库的整理方式，删除分组不会删除作品或本地文件。</div>
          {folders.length ? (
            <div className="check-list" style={{ maxHeight: 320 }}>
              {folders.map((folder) => (
                <div className="side-folder-row" key={folder.id}>
                  <div className="side-list-item">
                    <Folder size={14} />
                    <span className="side-list-title">{folder.title}</span>
                    <span className="side-list-count">{folder.count}</span>
                  </div>
                  <div className="folder-btns">
                    <button
                      className="btn btn-xs"
                      onClick={() => setFolderPrompt({ mode: 'rename', folder })}
                    >
                      重命名
                    </button>
                    <button
                      className="btn btn-xs btn-danger"
                      onClick={() => setFolderDelete(folder)}
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty" style={{ padding: '18px 0' }}>
              <Folder size={24} />
              <span>还没有分组</span>
            </div>
          )}
          <div className="modal-row">
            <button className="btn" onClick={() => setManageFolders(false)}>
              关闭
            </button>
            <button
              className="btn btn-primary"
              onClick={() => {
                setManageFolders(false)
                setFolderPrompt({ mode: 'create' })
              }}
            >
              <Plus size={14} /> 新建分组
            </button>
          </div>
        </Dialog>
      ) : null}

      {folderPrompt ? (
        <Dialog
          variant="prompt"
          title={folderPrompt.mode === 'create' ? '新建分组' : '重命名分组'}
          label="分组名称"
          defaultValue={folderPrompt.mode === 'rename' ? folderPrompt.folder.title : ''}
          placeholder="例如：壁纸 / 音乐 / 待看"
          busy={busy === 'folder'}
          onConfirm={(name) => void confirmFolderPrompt(name)}
          onClose={() => setFolderPrompt(null)}
        />
      ) : null}

      {folderDelete ? (
        <Dialog
          variant="confirm"
          title="删除分组"
          danger
          confirmLabel="删除分组"
          busy={busy === 'folder'}
          onConfirm={() => void confirmFolderDelete()}
          onClose={() => setFolderDelete(null)}
        >
          确定删除分组「{folderDelete.title}」吗？其中的 {folderDelete.count} 个作品仍会保留在本地库和磁盘中。
        </Dialog>
      ) : null}

      {deleteTargets?.length ? (
        <Dialog
          variant="confirm"
          title={deleteTargets.length > 1 ? '批量删除本地文件' : '删除本地文件'}
          danger
          confirmLabel={
            deleteTargets.length > 1
              ? `删除 ${deleteTargets.length} 个作品`
              : '删除文件与记录'
          }
          busy={busy === 'delete'}
          onConfirm={() => void confirmDelete()}
          onClose={() => setDeleteTargets(null)}
        >
          {deleteTargets.length > 1
            ? `确定删除选中的 ${deleteTargets.length} 个作品吗？这会删除磁盘上的作品文件夹与下载记录（无法恢复），但不会影响喜欢 / 收藏列表中的原始记录。`
            : `确定删除作品「${deleteTargets[0]?.title || deleteTargets[0]?.workId}」吗？这会删除磁盘上的作品文件夹与下载记录（无法恢复），但不会影响喜欢 / 收藏列表中的原始记录。`}
        </Dialog>
      ) : null}

      {addTargets ? (
        <Dialog
          title={addTargets.length === 1 ? '管理分组' : `加入分组（${addTargets.length} 个作品）`}
          busy={busy === 'folders'}
          onClose={() => setAddTargets(null)}
          footer={
            <>
              <button className="btn" onClick={() => setAddTargets(null)} disabled={busy === 'folders'}>
                取消
              </button>
              <button
                className="btn btn-primary"
                disabled={busy === 'folders' || !addHasChanges}
                onClick={() => void confirmAddToFolder()}
              >
                {busy === 'folders' ? '保存中…' : '保存分组'}
              </button>
            </>
          }
        >
          <div className="modal-desc">
            {addTargets.length === 1
              ? '勾选要加入的分组，取消勾选则从该分组移出。'
              : '所选作品会加入勾选的分组，新建分组会同时创建并加入。'}
          </div>
          {folders.length ? (
            <div className="check-list">
              {folders.map((folder) => (
                <label className="check-row" key={folder.id}>
                  <input
                    type="checkbox"
                    checked={addChecks.has(folder.id)}
                    onChange={() =>
                      setAddChecks((previous) => {
                        const next = new Set(previous)
                        if (next.has(folder.id)) next.delete(folder.id)
                        else next.add(folder.id)
                        return next
                      })
                    }
                  />
                  <span>{folder.title}</span>
                  <span className="count">{folder.count}</span>
                </label>
              ))}
            </div>
          ) : (
            <div className="modal-desc">还没有分组，可以在下方直接新建。</div>
          )}
          <div className="field" style={{ marginTop: 12 }}>
            <label>新建分组（可选）</label>
            <input
              className="input"
              maxLength={40}
              value={addNewName}
              placeholder="输入新分组名称，保存时自动创建并加入"
              onChange={(event) => setAddNewName(event.target.value)}
            />
          </div>
        </Dialog>
      ) : null}

      {menu ? (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          <button
            className="context-item"
            disabled={menu.item.completedFiles === 0}
            onClick={() => {
              setMenu(null)
              void playLocalItem(menu.item)
            }}
          >
            <Play size={14} /> 播放 / 预览
          </button>
          <button
            className="context-item"
            onClick={() => {
              setMenu(null)
              void openDetail(menu.item)
            }}
          >
            <Info size={14} /> 作品信息
          </button>
          <button
            className="context-item"
            disabled={!menu.item.dirPath}
            onClick={() => {
              setMenu(null)
              void openFolder(menu.item)
            }}
          >
            <FolderOpen size={14} /> 打开文件夹
          </button>
          <button
            className="context-item"
            onClick={() => {
              setMenu(null)
              void openAddModal([menu.item])
            }}
          >
            <FolderPlus size={14} /> 加入 / 移出分组
          </button>
          <button
            className="context-item"
            disabled={busy === 'redownload' || lockedAccount?.archived}
            title={lockedAccount?.archived ? '账号已删除，无法重新下载本地作品' : undefined}
            onClick={() => {
              setMenu(null)
              void redownload([menu.item])
            }}
          >
            <RotateCcw size={14} /> 重新下载
          </button>
          <div className="context-sep" />
          <button
            className="context-item danger"
            onClick={() => {
              setDeleteTargets([menu.item])
              setMenu(null)
            }}
          >
            <Trash2 size={14} /> 删除本地文件与记录
          </button>
        </ContextMenu>
      ) : null}
    </div>
  )
}

function refOf(item: { platform: string; workId: string }): { platform: string; workId: string } {
  return { platform: item.platform, workId: item.workId }
}
