import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Download,
  FolderOpen,
  Images,
  ListChecks,
  Loader2,
  Play,
  RotateCcw,
  Search,
  Trash2
} from 'lucide-react'
import {
  type AuthorProfile,
  type AuthorTarget,
  type DownloadItemInfo,
  type DownloadPage,
  type LibraryPage,
  type Snapshot,
  type Work
} from '../../../shared/contracts'
import { call, errorMessage } from '../api'
import { ContextMenu } from './ContextMenu'
import { Dialog } from './Dialog'
import { defaultFilters, filtersToQuery, type Filters } from './FilterBar'
import { EmptyState, LibraryResults, type Notify } from './LibraryUI'
import { AuthorHeader } from './AuthorHeader'
import { AuthorTools } from './AuthorTools'
import { AuthorWork } from './AuthorWork'
import type { QueueEntry } from './Player'
import { readAuthorProfileOnline, useLocalCoverMode } from '../uiPrefs'
import { readViewState, useRestoreScroll, writeViewState } from '../viewState'

const PAGE_SIZE = 50
const MAX_QUEUE = 2000

type Tab = 'online' | 'local'

function keyOfWork(work: Work): string {
  return `${work.platform}:${work.id}`
}

function keyOfItem(item: DownloadItemInfo): string {
  return `${item.platform}:${item.workId}`
}

function onlineEntry(work: Work, accountId: string): QueueEntry {
  return {
    platform: work.platform,
    workId: work.id,
    title: work.title,
    author: work.author,
    coverUrl: work.coverUrl,
    accountId
  }
}

function capQueue(entries: QueueEntry[], index: number): { entries: QueueEntry[]; index: number } {
  if (entries.length <= MAX_QUEUE) return { entries, index }
  const start = Math.max(0, Math.min(index - Math.floor(MAX_QUEUE / 2), entries.length - MAX_QUEUE))
  return { entries: entries.slice(start, start + MAX_QUEUE), index: index - start }
}

export function AuthorPage(props: {
  target: AuthorTarget
  snapshot: Snapshot | null
  notify: Notify
  onPlay: (entries: QueueEntry[], startIndex: number) => void
}) {
  const { target, snapshot, notify, onPlay } = props
  const authorKey = target.authorId || target.author
  const viewPrefix = `author:${target.platform}:${authorKey}`
  const [tab, setTab] = useState<Tab>(target.tab)
  const [onlineAccount, setOnlineAccount] = useState<string>(() =>
    target.tab === 'local' ? '' : (target.accountId ?? '')
  )
  const [filters, setFilters] = useState<Filters>(
    () =>
      readViewState<{ filters: Filters }>(`${viewPrefix}:${target.tab}`).filters ?? defaultFilters
  )
  const [offset, setOffset] = useState(
    () => readViewState(`${viewPrefix}:${target.tab}`).offset ?? 0
  )
  const [online, setOnline] = useState<LibraryPage | null>(null)
  const [local, setLocal] = useState<DownloadPage | null>(null)
  const [identity, setIdentity] = useState('')
  const [loading, setLoading] = useState(true)
  const [retry, setRetry] = useState(0)
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [multiSelect, setMultiSelect] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [menu, setMenu] = useState<{
    x: number
    y: number
    work?: Work
    item?: DownloadItemInfo
  } | null>(null)
  const [deleteTargets, setDeleteTargets] = useState<DownloadItemInfo[] | null>(null)
  const [profile, setProfile] = useState<AuthorProfile | null>(null)
  const [profileLoaded, setProfileLoaded] = useState(false)
  const pageRef = useRef<HTMLElement>(null)
  const [onlineEnabled] = useState(readAuthorProfileOnline)
  const coverMode = useLocalCoverMode()
  const authorName = profile?.nickname || target.author

  useEffect(() => {
    let alive = true
    setProfile(null)
    setProfileLoaded(false)
    call('authorProfile', {
      platform: target.platform,
      authorId: target.authorId,
      authorSecUid: target.authorSecUid,
      authorName: target.author,
      workId: target.workId,
      accountId: target.accountId,
      online: onlineEnabled
    })
      .then((data) => {
        if (alive) setProfile(data)
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setProfileLoaded(true)
      })
    return () => {
      alive = false
    }
  }, [
    target.platform,
    target.authorId,
    target.author,
    target.authorSecUid,
    target.workId,
    target.accountId,
    onlineEnabled
  ])

  const filterKey = useMemo(() => JSON.stringify(filtersToQuery(filters)), [filters])
  const viewKey = `${viewPrefix}:${tab}`
  const revision = snapshot?.libraryRevision ?? 0
  const platformAccounts = useMemo(
    () => (snapshot?.accounts ?? []).filter((account) => account.platform === target.platform),
    [snapshot?.accounts, target.platform]
  )
  const scopedAccount =
    onlineAccount && snapshot && !platformAccounts.some((account) => account.id === onlineAccount)
      ? ''
      : onlineAccount
  const identityKey = `${tab}|${scopedAccount}|${filterKey}|${offset}`
  const fallbackAccountId =
    target.accountId &&
    (!snapshot || platformAccounts.some((account) => account.id === target.accountId))
      ? target.accountId
      : null
  const actionAccountId =
    scopedAccount ||
    fallbackAccountId ||
    platformAccounts.find((account) => account.id === snapshot?.activeAccountId)?.id ||
    platformAccounts[0]?.id ||
    null

  useEffect(() => {
    if (!snapshot || !onlineAccount) return
    if (platformAccounts.some((account) => account.id === onlineAccount)) return
    setOnlineAccount('')
    writeViewState(`${viewPrefix}:online`, { offset: 0, scrollTop: 0 })
    if (tab !== 'online') return
    setOffset(0)
    setSelection(new Set())
    setMultiSelect(false)
  }, [snapshot, platformAccounts, onlineAccount, tab, viewPrefix])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    const requested = identityKey
    const scope = {
      ...filtersToQuery(filters),
      platform: target.platform,
      ...(target.authorId ? { authorId: target.authorId } : { author: target.author })
    }
    const request =
      tab === 'online'
        ? call('query', {
            scope: 'author',
            ...(scopedAccount ? { accountId: scopedAccount } : {}),
            ...scope,
            offset,
            limit: PAGE_SIZE
          })
        : call('downloadQuery', { scope: 'downloads', ...scope, offset, limit: PAGE_SIZE })
    request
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
        if (tab === 'online') setOnline(page as LibraryPage)
        else setLocal(page as DownloadPage)
        setIdentity(requested)
      })
      .catch((error) => {
        if (cancelled) return
        if (tab === 'online') setOnline(null)
        else setLocal(null)
        setIdentity(requested)
        notify(errorMessage(error), 'error')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, scopedAccount, filterKey, offset, revision, retry, target.platform, target.authorId, target.author])

  const visible = identity === identityKey
  const onlineData = tab === 'online' && visible ? online : null
  const localData = tab === 'local' && visible ? local : null
  const items: (Work | DownloadItemInfo)[] | null =
    tab === 'online' ? (onlineData?.items ?? null) : (localData?.items ?? null)
  const total = tab === 'online' ? (onlineData?.total ?? 0) : (localData?.total ?? 0)
  const displayLoading = loading || identity !== identityKey
  useRestoreScroll(viewKey, pageRef, visible && !!items)

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key)
    try {
      await action()
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const changeTab = (next: Tab) => {
    if (next === tab) return
    setTab(next)
    const saved = readViewState<{ filters: Filters; offset: number }>(`${viewPrefix}:${next}`)
    setFilters(saved.filters ?? defaultFilters)
    setOffset(saved.offset ?? 0)
    setSelection(new Set())
    setMultiSelect(false)
    setMenu(null)
  }

  const changeFilters = (next: Filters) => {
    setFilters(next)
    setOffset(0)
    setSelection(new Set())
    writeViewState(viewKey, { filters: next, offset: 0, scrollTop: 0 })
  }

  const changeOnlineAccount = (next: string) => {
    if (next === onlineAccount) return
    setOnlineAccount(next)
    setOffset(0)
    setSelection(new Set())
    setMultiSelect(false)
    setMenu(null)
    writeViewState(viewKey, { offset: 0, scrollTop: 0 })
  }

  const pageKeys =
    tab === 'online'
      ? (onlineData?.items ?? []).map(keyOfWork)
      : (localData?.items ?? []).map(keyOfItem)
  const allSelected = pageKeys.length > 0 && pageKeys.every((key) => selection.has(key))

  const toggle = (key: string) => {
    setSelection((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggleSelectPage = () => {
    setSelection((previous) => {
      const next = new Set(previous)
      if (allSelected) pageKeys.forEach((key) => next.delete(key))
      else pageKeys.forEach((key) => next.add(key))
      return next
    })
  }

  const selectedWorks = (onlineData?.items ?? []).filter((work) => selection.has(keyOfWork(work)))
  const selectedItems = (localData?.items ?? []).filter((item) => selection.has(keyOfItem(item)))

  const openOnline = async (work: Work) => {
    if (!actionAccountId) {
      notify('请先添加并登录一个该平台的账号，再播放作品。', 'error')
      return
    }
    try {
      const works = await call('matchingWorks', {
        scope: 'author',
        ...(scopedAccount ? { accountId: scopedAccount } : {}),
        ...filtersToQuery(filters),
        platform: target.platform,
        ...(target.authorId ? { authorId: target.authorId } : { author: target.author })
      })
      const index = works.findIndex((item) => item.platform === work.platform && item.id === work.id)
      const queue = index >= 0 ? works : [work]
      const capped = capQueue(
        queue.map((item) => ({
          ...onlineEntry(item, actionAccountId),
          author: authorName || item.author
        })),
        Math.max(0, index)
      )
      onPlay(capped.entries, capped.index)
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  const queryAllLocal = async (): Promise<DownloadItemInfo[]> => {
    const list: DownloadItemInfo[] = []
    let nextOffset = 0
    while (true) {
      const page = await call('downloadQuery', {
        scope: 'downloads',
        ...filtersToQuery(filters),
        platform: target.platform,
        ...(target.authorId ? { authorId: target.authorId } : { author: target.author }),
        offset: nextOffset,
        limit: 120
      })
      list.push(...page.items)
      nextOffset += page.items.length
      if (!page.items.length || nextOffset >= page.total) break
    }
    return list
  }

  const openLocal = async (item: DownloadItemInfo) => {
    try {
      const detail = await call('downloadItem', {
        platform: item.platform,
        workId: item.workId
      })
      const playable = detail.files.some(
        (file) =>
          file.status === 'completed' &&
          file.url &&
          ['video', 'image', 'live', 'cover'].includes(file.kind)
      )
      if (!playable) {
        notify(
          detail.files.some((file) => file.status === 'completed' && file.kind === 'archive')
            ? '动图压缩包已下载，但暂不支持直接播放，请右键打开文件夹查看。'
            : '该作品还没有可播放的本地文件。',
          'info'
        )
        return
      }
      let queue: DownloadItemInfo[] = []
      try {
        queue = (await queryAllLocal()).filter((entry) => entry.completedFiles > 0)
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
      const entries = queue.map((entry) => ({
        platform: entry.platform,
        workId: entry.workId,
        title: entry.title,
        author: authorName || entry.author,
        coverUrl: entry.coverUrl,
        accountId: null,
        local: true
      }))
      const capped = capQueue(entries, startIndex)
      onPlay(capped.entries, capped.index)
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  const downloadWorks = (works: Work[]) => {
    if (!actionAccountId || !works.length) return
    void run('download', async () => {
      await call('downloadStart', {
        accountId: actionAccountId,
        source: `作者：${authorName || target.authorId}`.slice(0, 200),
        items: works.map((work) => ({ platform: work.platform, workId: work.id }))
      })
      notify(`已创建下载任务（${works.length} 个作品），可前往本地库查看进度。`, 'success')
      setSelection(new Set())
    })
  }

  const downloadAll = () => {
    if (!actionAccountId) return
    void run('download-all', async () => {
      const works = await call('matchingWorks', {
        scope: 'author',
        ...(scopedAccount ? { accountId: scopedAccount } : {}),
        ...filtersToQuery(filters),
        platform: target.platform,
        ...(target.authorId ? { authorId: target.authorId } : { author: target.author })
      })
      if (!works.length) {
        notify('当前筛选下没有可下载的作品。', 'info')
        return
      }
      await call('downloadStart', {
        accountId: actionAccountId,
        source: `作者：${authorName || target.authorId}`.slice(0, 200),
        items: works.map((work) => ({ platform: work.platform, workId: work.id }))
      })
      notify(`已创建下载任务（${works.length} 个作品），已下载过的会自动跳过。`, 'success')
    })
  }

  const downloadAccountId = (list: DownloadItemInfo[]): string | null => {
    const validIds = new Set(platformAccounts.map((account) => account.id))
    const source = list.find(
      (item) => item.sourceAccountId && validIds.has(item.sourceAccountId)
    )
    if (source?.sourceAccountId) return source.sourceAccountId
    if (fallbackAccountId) return fallbackAccountId
    return (
      platformAccounts.find((account) => account.id === snapshot?.activeAccountId)?.id ??
      platformAccounts[0]?.id ??
      null
    )
  }

  const redownload = (list: DownloadItemInfo[]) => {
    if (!list.length) return
    const sourceAccountId = downloadAccountId(list)
    if (!sourceAccountId) {
      notify('请先添加并登录一个对应平台的账号，再重新下载作品。', 'error')
      return
    }
    void run('redownload', async () => {
      await call('downloadStart', {
        accountId: sourceAccountId,
        source: 'author',
        items: list.map((item) => ({ platform: item.platform, workId: item.workId }))
      })
      notify(`已创建下载任务（${list.length} 个作品），已完整的文件会自动跳过。`, 'success')
      setSelection(new Set())
    })
  }

  const openFolder = async (item: DownloadItemInfo) => {
    try {
      await call('downloadOpenFolder', { platform: item.platform, workId: item.workId })
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  const confirmDelete = async () => {
    if (!deleteTargets?.length) return
    const targets = deleteTargets
    setBusy('delete')
    let deleted = 0
    const errors: string[] = []
    for (const item of targets) {
      try {
        await call('downloadDelete', { platform: item.platform, workId: item.workId })
        deleted += 1
      } catch (error) {
        errors.push(errorMessage(error))
      }
    }
    setDeleteTargets(null)
    setSelection(new Set())
    if (errors.length) {
      notify(`已删除 ${deleted} 个，${errors.length} 个删除失败：${errors[0]}`, 'error')
    } else {
      notify(`已删除 ${deleted} 个本地作品的文件与记录。`, 'success')
    }
    setBusy(null)
  }

  const copyAuthorLink = () => {
    if (!target.authorSecUid) return
    void call('copyAuthorLink', { platform: target.platform, secUid: target.authorSecUid })
      .then(() => notify('作者主页链接已复制。', 'success'))
      .catch((error) => notify(errorMessage(error), 'error'))
  }

  const filtered = !!filters.search.trim() || filters.mediaType !== 'all' ||
    filters.year !== null || filters.month !== null
  const selectedCount = tab === 'online' ? selectedWorks.length : selectedItems.length
  const exitSelection = () => {
    setMultiSelect(false)
    setSelection(new Set())
  }
  const actions = multiSelect ? (
    <>
      <span className="author-selected">已选 {selectedCount} / {pageKeys.length}</span>
      <button className="author-tool" disabled={!pageKeys.length} onClick={toggleSelectPage}>
        {allSelected ? '取消全选' : '全选本页'}
      </button>
      {tab === 'online' ? (
        <button
          className="author-tool primary"
          disabled={!actionAccountId || !selectedCount || !!busy}
          onClick={() => downloadWorks(selectedWorks)}
        >
          <Download size={15} /> 下载所选
        </button>
      ) : (
        <>
          <button
            className="author-tool"
            disabled={!selectedCount || !!busy}
            onClick={() => redownload(selectedItems)}
          >
            <RotateCcw size={15} /> 重新下载
          </button>
          <button
            className="author-tool danger"
            disabled={!selectedCount || !!busy}
            onClick={() => setDeleteTargets(selectedItems)}
          >
            <Trash2 size={15} /> 删除所选
          </button>
        </>
      )}
      <button className="author-tool" onClick={exitSelection}>完成</button>
    </>
  ) : (
    <>
      <button className="author-tool" disabled={!pageKeys.length} onClick={() => setMultiSelect(true)}>
        <ListChecks size={16} /> 多选
      </button>
      {tab === 'online' && (
        <button
          className="author-tool primary"
          title={actionAccountId ? `下载当前列表中的 ${total} 个作品` : '请先添加平台账号'}
          disabled={!actionAccountId || !total || !!busy}
          onClick={downloadAll}
        >
          {busy === 'download-all' ? <Loader2 className="spin" size={15} /> : <Download size={15} />}
          {filtered ? '下载筛选结果' : '全部下载'}
        </button>
      )}
    </>
  )

  let empty
  if (visible && !items && !loading) {
    empty = (
      <EmptyState icon={<AlertCircle size={28} />} title="作品加载失败">
        <button className="author-tool" onClick={() => setRetry((n) => n + 1)}>重新加载</button>
      </EmptyState>
    )
  } else if (filtered) {
    empty = (
      <EmptyState icon={<Search size={28} />} title="没有符合条件的作品">
        <button className="author-tool" onClick={() => changeFilters(defaultFilters)}>清除筛选</button>
      </EmptyState>
    )
  } else if (tab === 'local') {
    empty = (
      <EmptyState icon={<FolderOpen size={30} />} title="还没有下载这位作者的作品">
        <button className="author-tool" onClick={() => changeTab('online')}>查看已采集作品</button>
      </EmptyState>
    )
  } else {
    empty = (
      <EmptyState icon={<Images size={30} />} title="还没有采集到这位作者的作品">
        {scopedAccount ? (
          <button className="author-tool" onClick={() => changeOnlineAccount('')}>查看全部账号</button>
        ) : (
          <span>在喜欢或收藏页采集后，作品会显示在这里。</span>
        )}
      </EmptyState>
    )
  }

  return (
    <main
      className="author-page"
      ref={pageRef}
      onScroll={(event) => writeViewState(viewKey, { scrollTop: event.currentTarget.scrollTop })}
    >
      <AuthorHeader
        target={target}
        profile={profile}
        loading={onlineEnabled && !profileLoaded}
        online={onlineEnabled}
        onCopy={copyAuthorLink}
      />
      <AuthorTools
        tab={tab}
        onTab={changeTab}
        total={items ? total : undefined}
        accounts={platformAccounts}
        accountId={scopedAccount}
        onAccount={changeOnlineAccount}
        filters={filters}
        onChange={changeFilters}
        years={onlineData?.years ?? localData?.years ?? []}
        selecting={multiSelect}
      >
        {actions}
      </AuthorTools>
      <section className="author-gallery" aria-label="作者作品" aria-busy={displayLoading}>
        <LibraryResults
          loading={displayLoading}
          items={items}
          total={total}
          offset={offset}
          limit={PAGE_SIZE}
          loadingLabel={tab === 'online' ? '正在加载已采集作品…' : '正在加载本地作品…'}
          getKey={(entry) => ('workId' in entry ? keyOfItem(entry) : keyOfWork(entry))}
          renderItem={(entry) => {
            const key = 'workId' in entry ? keyOfItem(entry) : keyOfWork(entry)
            return (
              <AuthorWork
                libraryId={localData?.libraryId}
                coverMode={coverMode}
                entry={entry}
                selected={selection.has(key)}
                selecting={multiSelect}
                onClick={() => {
                  if (multiSelect) toggle(key)
                  else if ('workId' in entry) void openLocal(entry)
                  else void openOnline(entry)
                }}
                onMenu={(x, y) => setMenu('workId' in entry ? { x, y, item: entry } : { x, y, work: entry })}
              />
            )
          }}
          empty={empty}
          onPageChange={(next) => {
            setOffset(next)
            setSelection(new Set())
            writeViewState(viewKey, { offset: next, scrollTop: 0 })
          }}
        />
      </section>

      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          height={menu.item ? 200 : 56}
        >
          {menu.work ? (
            <button
              className="context-item"
              disabled={!actionAccountId || busy === 'download'}
              onClick={() => {
                const work = menu.work!
                setMenu(null)
                downloadWorks([work])
              }}
            >
              <Download size={14} /> 下载
            </button>
          ) : null}
          {menu.item ? (
            <>
              <button
                className="context-item"
                disabled={menu.item.completedFiles === 0}
                onClick={() => {
                  const item = menu.item!
                  setMenu(null)
                  void openLocal(item)
                }}
              >
                <Play size={14} /> 播放 / 预览
              </button>
              <button
                className="context-item"
                onClick={() => {
                  const item = menu.item!
                  setMenu(null)
                  void openFolder(item)
                }}
              >
                <FolderOpen size={14} /> 打开文件夹
              </button>
              <button
                className="context-item"
                disabled={busy === 'redownload'}
                onClick={() => {
                  const item = menu.item!
                  setMenu(null)
                  redownload([item])
                }}
              >
                <RotateCcw size={14} /> 重新下载
              </button>
              <div className="context-sep" />
              <button
                className="context-item danger"
                onClick={() => {
                  const item = menu.item!
                  setMenu(null)
                  setDeleteTargets([item])
                }}
              >
                <Trash2 size={14} /> 删除本地文件与记录
              </button>
            </>
          ) : null}
        </ContextMenu>
      ) : null}

      {deleteTargets?.length ? (
        <Dialog
          variant="confirm"
          title={deleteTargets.length > 1 ? '批量删除本地文件' : '删除本地文件'}
          danger
          confirmLabel={
            deleteTargets.length > 1 ? `删除 ${deleteTargets.length} 个作品` : '删除文件与记录'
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
    </main>
  )
}
