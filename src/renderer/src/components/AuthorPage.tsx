import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BadgeCheck,
  Copy,
  Download,
  FolderOpen,
  Info,
  MapPin,
  Play,
  RotateCcw,
  Trash2,
  UserRound
} from 'lucide-react'
import {
  platformLabel,
  type AuthorProfile,
  type AuthorTarget,
  type DownloadItemInfo,
  type DownloadPage,
  type LibraryPage,
  type Snapshot,
  type Work
} from '../../../shared/contracts'
import { call, errorMessage } from '../api'
import { formatNumber, itemStatusLabel } from '../format'
import { ContextMenu } from './ContextMenu'
import { Dialog } from './Dialog'
import { defaultFilters, filtersToQuery, type Filters } from './FilterBar'
import {
  EmptyState,
  LibraryResults,
  ListToolbar,
  type Notify,
  type SortOption
} from './LibraryUI'
import { MediaCard } from './MediaCard'
import type { QueueEntry } from './Player'
import { readAuthorProfileOnline } from '../uiPrefs'
import { readViewState, useRestoreScroll, writeViewState } from '../viewState'

const PAGE_SIZE = 48
const MAX_QUEUE = 2000

const ONLINE_SORT_OPTIONS: SortOption[] = [
  { value: 'published', label: '按发布时间' },
  { value: 'collected', label: '按采集先后' }
]
const LOCAL_SORT_OPTIONS: SortOption[] = [
  { value: 'downloaded', label: '按下载时间' },
  { value: 'published', label: '按发布时间' }
]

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
  const accountId = target.accountId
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
  const [counts, setCounts] = useState<{ online?: number; local?: number }>({})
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
  const [avatarBroken, setAvatarBroken] = useState(false)
  const [bannerBroken, setBannerBroken] = useState(false)
  const pageRef = useRef<HTMLDivElement>(null)
  const [onlineEnabled] = useState(readAuthorProfileOnline)
  const authorName = profile?.nickname || target.author
  const displayName = authorName || '未知作者'

  useEffect(() => {
    let alive = true
    setProfile(null)
    setProfileLoaded(false)
    setAvatarBroken(false)
    setBannerBroken(false)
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
    target.accountId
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
  const accountName = snapshot?.accounts.find((account) => account.id === accountId)?.name ?? null
  const scopeAccountName = scopedAccount
    ? (platformAccounts.find((account) => account.id === scopedAccount)?.name ?? null)
    : null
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
    setCounts((previous) => ({ ...previous, online: undefined }))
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
        setCounts((previous) => ({ ...previous, [tab]: page.total }))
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
  }, [tab, scopedAccount, filterKey, offset, revision, target.platform, target.authorId, target.author])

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
    setCounts((previous) => ({ ...previous, online: undefined }))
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

  const tabs = (
    <div className="author-tabs">
      <div className="author-tab-list" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'online'}
          className={`author-tab ${tab === 'online' ? 'active' : ''}`}
          onClick={() => changeTab('online')}
        >
          已采集作品
          {counts.online != null ? <span className="author-tab-count">{counts.online}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'local'}
          className={`author-tab ${tab === 'local' ? 'active' : ''}`}
          onClick={() => changeTab('local')}
        >
          本地作品
          {counts.local != null ? <span className="author-tab-count">{counts.local}</span> : null}
        </button>
      </div>
      {tab === 'online' && platformAccounts.length > 0 ? (
        <label className="author-scope" title="选择要查看的采集账号">
          <span>采集账号</span>
          <select
            className="select author-scope-select"
            value={scopedAccount}
            onChange={(event) => changeOnlineAccount(event.target.value)}
          >
            <option value="">全部账号</option>
            {platformAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </div>
  )

  const toolbar = (
    <ListToolbar
      filters={filters}
      onChange={changeFilters}
      years={tab === 'online' ? (onlineData?.years ?? []) : (localData?.years ?? [])}
      sortOptions={tab === 'online' ? ONLINE_SORT_OPTIONS : LOCAL_SORT_OPTIONS}
      total={total}
      multiSelect={multiSelect}
      pageCount={pageKeys.length}
      allSelected={allSelected}
      selectedCount={selection.size}
      onToggleSelectPage={toggleSelectPage}
      onEnterSelect={() => {
        setSelection(new Set())
        setMultiSelect(true)
      }}
      onExitSelect={() => {
        setMultiSelect(false)
        setSelection(new Set())
      }}
      idleActions={
        tab === 'online' ? (
          <button
            className="btn btn-sm btn-primary"
            disabled={!actionAccountId || !total || busy === 'download-all'}
            onClick={() => void downloadAll()}
          >
            <Download size={14} /> 下载当前列表{total ? ` (${total})` : ''}
          </button>
        ) : null
      }
      selectedActions={
        tab === 'online' ? (
          <button
            className="btn btn-sm btn-primary"
            disabled={!actionAccountId || busy === 'download'}
            onClick={() => void downloadWorks(selectedWorks)}
          >
            <Download size={14} /> 下载所选 ({selectedWorks.length})
          </button>
        ) : (
          <>
            <button
              className="btn btn-sm"
              disabled={busy === 'redownload'}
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
        )
      }
    />
  )

  const empty =
    tab === 'online' ? (
      <EmptyState
        icon={<UserRound size={30} />}
        title="还没有采集到该作者的作品"
        description={
          scopedAccount
            ? `账号「${scopeAccountName ?? accountName ?? '当前账号'}」的喜欢或收藏列表里还没有该作者的作品，可以先在喜欢 / 收藏页采集，或切换到其他账号 / 全部账号查看。`
            : '所有已添加账号的喜欢或收藏列表里都还没有该作者的作品，可以先在喜欢 / 收藏页采集。'
        }
      />
    ) : (
      <EmptyState
        icon={<Download size={30} />}
        title="还没有下载该作者的作品"
        description="在已采集作品中下载后，会出现在这里。"
      />
    )

  const avatarUrl = avatarBroken ? null : (profile?.avatarUrl ?? null)
  const bannerUrl = bannerBroken ? null : (profile?.bannerUrl ?? null)
  const initial = displayName.trim().slice(0, 1).toUpperCase() || '?'
  const stats: { label: string; value: string }[] = [
    { label: '作品', value: profile?.workCount != null ? formatNumber(profile.workCount) : '—' },
    { label: '粉丝', value: profile?.followerCount != null ? formatNumber(profile.followerCount) : '—' },
    { label: '关注', value: profile?.followingCount != null ? formatNumber(profile.followingCount) : '—' },
    { label: '获赞', value: profile?.likeCount != null ? formatNumber(profile.likeCount) : '—' }
  ]
  const hasRemoteProfile =
    !!profile &&
    (!!profile.avatarUrl ||
      !!profile.bannerUrl ||
      !!profile.signature ||
      !!profile.location ||
      profile.workCount != null ||
      profile.followerCount != null ||
      profile.followingCount != null ||
      profile.likeCount != null)
  const compactHero = !onlineEnabled || (profileLoaded && !hasRemoteProfile)
  const localStats: { label: string; value: string }[] = []
  if (counts.online != null)
    localStats.push({ label: '已采集作品', value: formatNumber(counts.online) })
  if (counts.local != null) localStats.push({ label: '本地作品', value: formatNumber(counts.local) })

  return (
    <div
      className="page author-page"
      ref={pageRef}
      onScroll={(event) => writeViewState(viewKey, { scrollTop: event.currentTarget.scrollTop })}
    >
      <section
        className={`author-hero ${compactHero ? 'is-compact' : ''}`}
        data-platform={target.platform}
      >
        <div className="author-banner">
          {bannerUrl ? (
            <img
              className="author-banner-img"
              src={bannerUrl}
              alt=""
              onError={() => setBannerBroken(true)}
            />
          ) : null}
          <div className="author-banner-shade" />
        </div>
        <div className="author-hero-body">
          <div className="author-avatar">
            {avatarUrl ? (
              <img src={avatarUrl} alt="" onError={() => setAvatarBroken(true)} />
            ) : (
              <span className="author-avatar-fallback">{initial}</span>
            )}
          </div>
          <div className="author-main">
            <div className="author-name-row">
              <h1 className="author-name">{displayName}</h1>
              <span className="author-platform-chip">{platformLabel(target.platform)}</span>
              {profile?.verified ? (
                <span className="author-verified" title="平台认证作者">
                  <BadgeCheck size={14} /> 已认证
                </span>
              ) : null}
              {compactHero ? (
                <span
                  className="author-local-chip"
                  title={
                    onlineEnabled
                      ? '未获取到平台作者资料，当前仅显示本地数据。'
                      : '设置中已关闭「联网获取作者资料」，当前仅显示本地数据。'
                  }
                >
                  <Info size={12} /> 本地数据
                </span>
              ) : null}
            </div>
            <div className="author-subline">
              {authorName ? <span>@{authorName}</span> : null}
              {target.authorId ? <span>ID {target.authorId}</span> : null}
              {profile?.location ? (
                <span className="author-location">
                  <MapPin size={12} /> {profile.location}
                </span>
              ) : null}
            </div>
            {profile?.signature ? <p className="author-bio">{profile.signature}</p> : null}
          </div>
          <div className="author-hero-actions">
            {target.authorSecUid ? (
              <button className="btn btn-sm author-copy-btn" onClick={copyAuthorLink}>
                <Copy size={13} /> 复制作者主页
              </button>
            ) : null}
          </div>
        </div>
        <div className="author-stats-bar">
          {compactHero ? (
            <>
              {localStats.map((stat) => (
                <div className="author-stat" key={stat.label}>
                  <b>{stat.value}</b>
                  <span>{stat.label}</span>
                </div>
              ))}
              <span className="author-local-note">
                <Info size={13} />
                {onlineEnabled
                  ? '未获取到平台资料，当前仅使用本地数据'
                  : '已关闭联网获取作者资料，当前仅使用本地数据'}
              </span>
            </>
          ) : (
            stats.map((stat) => (
              <div className="author-stat" key={stat.label}>
                <b>{stat.value}</b>
                <span>{stat.label}</span>
              </div>
            ))
          )}
        </div>
      </section>

      {tabs}
      {toolbar}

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
          if ('workId' in entry) {
            const item = entry
            const pct =
              item.totalBytes > 0
                ? Math.max(0, Math.min(100, (item.downloadedBytes / item.totalBytes) * 100))
                : 0
            return (
              <MediaCard
                coverUrl={item.coverUrl}
                mediaType={item.mediaType}
                isLive={item.isLive}
                title={item.title}
                author={authorName || item.author}
                publishedAt={item.publishedAt}
                durationMs={item.durationMs}
                selected={selection.has(key)}
                selecting={multiSelect}
                onToggle={() => toggle(key)}
                onOpen={() => void openLocal(item)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  setMenu({ x: event.clientX, y: event.clientY, item })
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
              </MediaCard>
            )
          }
          const work = entry
          return (
            <MediaCard
              coverUrl={work.coverUrl}
              mediaType={work.mediaType}
              isLive={work.isLive}
              title={work.title}
              author={authorName || work.author}
              publishedAt={work.publishedAt}
              durationMs={work.durationMs}
              selected={selection.has(key)}
              selecting={multiSelect}
              onToggle={() => toggle(key)}
              onOpen={() => void openOnline(work)}
              onContextMenu={(event) => {
                event.preventDefault()
                setMenu({ x: event.clientX, y: event.clientY, work })
              }}
              tags={work.downloaded ? <span className="tag ok">已下载</span> : null}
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

      <div className="author-foot muted">
        <Info size={13} /> 已采集作品可按账号筛选；本地作品为该平台下所有已下载到本机的内容。
      </div>
    </div>
  )
}
