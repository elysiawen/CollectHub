import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { BookmarkX, Download, HeartOff, Play, Plus, Shuffle } from 'lucide-react'
import {
  platformLabel,
  type Account,
  type LibraryPage,
  type Snapshot,
  type Work
} from '../../../shared/contracts'
import { call, errorMessage } from '../api'
import { ContextMenu } from './ContextMenu'
import { Dialog } from './Dialog'
import { defaultFilters, filtersToQuery, isDefaultFilters, type Filters } from './FilterBar'
import {
  AccountEmptyPage,
  CollectionActions,
  EmptyState,
  LibraryResults,
  ListToolbar,
  LoginBanner,
  PageHeader,
  TaskStatusBanner,
  type BrowserTask,
  type Notify,
  type SortOption
} from './LibraryUI'
import { WorkCard } from './WorkCard'
import type { QueueEntry } from './Player'
import { readViewState, useRestoreScroll, writeViewState } from '../viewState'

const PAGE_SIZE = 60

function entryOf(
  work: Work,
  accountId: string,
  interaction: 'unlike' | 'unfavorite'
): QueueEntry {
  return {
    platform: work.platform,
    workId: work.id,
    title: work.title,
    author: work.author,
    coverUrl: work.coverUrl,
    accountId,
    interaction
  }
}

export function WorkBrowserPage(props: {
  account: Account | null
  snapshot: Snapshot
  notify: Notify
  onPlay: (entries: QueueEntry[], startIndex: number) => void
  onOpenAccountDialog: () => void

  title: string
  subtitle: string
  loadingLabel: string
  noAccountIcon: ReactNode
  noAccountDescription: string

  kind: 'likes' | 'favorites'
  scope: 'likes' | 'favorites' | 'folder'
  folderId?: string | null
  source: string
  sortOptions: SortOption[]
  task: BrowserTask | null
  runningText: string
  pausedFallback: string
  stoppedFallback?: string
  completedFallback: string
  subtitleExtra?: (page: LibraryPage | null) => string
  loginDescription: (account: Account) => string
  emptyIcon: ReactNode
  emptyTitle: (isDefault: boolean) => string
  emptyDescription: (isDefault: boolean) => string
  emptyShowActions?: boolean
  sidebar?: ReactNode
  titleAccessory?: ReactNode

  startTask: (mode: 'new' | 'full') => Promise<void>
  controlTask: (action: 'pause' | 'resume' | 'stop') => Promise<void>
  login: () => Promise<void>
}) {
  const { account, snapshot, notify, onPlay } = props
  const accountId = account?.id ?? null
  const scopeKey = `${props.scope}:${props.folderId ?? ''}`
  const viewKey = `${props.kind}:${accountId ?? ''}:${scopeKey}`
  const [filters, setFilters] = useState<Filters>(
    () => readViewState<{ filters: Filters }>(viewKey).filters ?? defaultFilters
  )
  const [offset, setOffset] = useState(() => readViewState(viewKey).offset ?? 0)
  const [data, setData] = useState<LibraryPage | null>(null)
  const [dataIdentity, setDataIdentity] = useState('')
  const [loading, setLoading] = useState(true)
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [multiSelect, setMultiSelect] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; work: Work } | null>(null)
  const [interactConfirm, setInteractConfirm] = useState<{
    work: Work
    action: 'unlike' | 'unfavorite'
  } | null>(null)
  const [batchInteractConfirm, setBatchInteractConfirm] = useState(false)
  const pageRef = useRef<HTMLDivElement>(null)
  const filterKey = useMemo(() => JSON.stringify(filtersToQuery(filters)), [filters])
  const identityKey = `${accountId ?? ''}|${scopeKey}|${filterKey}|${offset}`
  const interactionAction = props.scope === 'likes' ? 'unlike' : 'unfavorite'
  const canInteract =
    account?.platform === 'douyin' ||
    account?.platform === 'xhs' ||
    (account?.platform === 'pixiv' && interactionAction === 'unfavorite')
  const scopeFields =
    props.scope === 'folder' && props.folderId
      ? { scope: 'folder' as const, folderId: props.folderId }
      : props.scope === 'folder'
        ? { scope: 'favorites' as const }
        : { scope: props.scope }

  const previousViewKeyRef = useRef(viewKey)
  useEffect(() => {
    if (previousViewKeyRef.current === viewKey) return
    previousViewKeyRef.current = viewKey
    const saved = readViewState<{ filters: Filters; offset: number }>(viewKey)
    setFilters(saved.filters ?? defaultFilters)
    setOffset(saved.offset ?? 0)
    setSelection(new Set())
    setMultiSelect(false)
    setData(null)
    setMenu(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewKey])

  useEffect(() => {
    if (!accountId) {
      setData(null)
      setDataIdentity('')
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    const requestedIdentity = identityKey
    call('query', {
      ...scopeFields,
      accountId,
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
        setData(page)
        setDataIdentity(requestedIdentity)
      })
      .catch((error) => {
        if (!cancelled) {
          setData(null)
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
  }, [accountId, scopeKey, filterKey, offset, props.task?.updatedAt, snapshot.libraryRevision])

  const visibleData = dataIdentity === identityKey ? data : null
  const displayLoading = loading || (!!accountId && dataIdentity !== identityKey)
  useRestoreScroll(viewKey, pageRef, !!visibleData)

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

  const changeFilters = (next: Filters) => {
    setFilters(next)
    setOffset(0)
    setSelection(new Set())
    writeViewState(viewKey, { filters: next, offset: 0, scrollTop: 0 })
  }

  const toggle = (id: string) => {
    setSelection((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const pageIds = visibleData?.items.map((work) => work.id) ?? []
  const allSelected = pageIds.length > 0 && pageIds.every((id) => selection.has(id))

  const toggleSelectPage = () => {
    setSelection((previous) => {
      const next = new Set(previous)
      if (allSelected) pageIds.forEach((id) => next.delete(id))
      else pageIds.forEach((id) => next.add(id))
      return next
    })
  }

  const downloadSelected = () => {
    if (!account || !selection.size) return
    void run('download-selected', async () => {
      const items = [...selection].map((workId) => ({ platform: account.platform, workId }))
      await call('downloadStart', { accountId: account.id, source: props.source, items })
      notify(`已创建下载任务（${items.length} 个作品），可前往本地库查看进度。`, 'success')
      setSelection(new Set())
    })
  }

  const interactSelected = () => {
    if (!account || !selection.size || !canInteract) return
    void run('interaction-selected', async () => {
      const items = [...selection].map((workId) => ({
        platform: account.platform,
        workId
      }))
      await call('interactionStart', {
        accountId: account.id,
        action: interactionAction,
        source: props.source,
        items
      })
      setBatchInteractConfirm(false)
      setSelection(new Set())
      setMultiSelect(false)
      notify(
        `已创建${interactionAction === 'unlike' ? '取消喜欢' : '取消收藏'}任务（${items.length} 个作品），可前往任务中心查看进度。`,
        'success'
      )
    })
  }

  const downloadAll = () => {
    if (!account) return
    void run('download-all', async () => {
      const works = await call('matchingWorks', {
        ...scopeFields,
        accountId: account.id,
        ...filtersToQuery(filters)
      })
      if (!works.length) {
        notify('当前筛选下没有可下载的作品。', 'info')
        return
      }
      await call('downloadStart', {
        accountId: account.id,
        source: props.source,
        items: works.map((work) => ({ platform: work.platform, workId: work.id }))
      })
      notify(`已创建下载任务（${works.length} 个作品），已下载过的会自动跳过。`, 'success')
    })
  }

  const downloadOne = (work: Work) => {
    if (!account) return
    void run('download-one', async () => {
      await call('downloadStart', {
        accountId: account.id,
        source: props.source,
        items: [{ platform: work.platform, workId: work.id }]
      })
      notify('已创建下载任务（1 个作品），可前往本地库查看进度。', 'success')
    })
  }

  const interact = (work: Work, action: 'unlike' | 'unfavorite') => {
    if (!account) return
    void run(action, async () => {
      const result =
        action === 'unlike'
          ? await call('unlikeWork', { accountId: account.id, workId: work.id })
          : await call('unfavoriteWork', { accountId: account.id, workId: work.id })
      setInteractConfirm(null)
      notify(
        result.changed
          ? action === 'unlike'
            ? '已取消喜欢。'
            : '已取消收藏。'
          : action === 'unlike'
            ? '该作品当前未点赞，已同步本地记录。'
            : '该作品当前未收藏，已同步本地记录。',
        'success'
      )
    })
  }

  const openAuthor = (work: Work) => {
    if (!account) return
    void call('openAuthor', {
      platform: work.platform,
      authorId: work.authorId,
      author: work.author,
      authorSecUid: work.authorSecUid ?? null,
      workId: work.id,
      accountId: account.id
    }).catch((error) => notify(errorMessage(error), 'error'))
  }

  const shufflePlay = () => {
    if (!account) return
    void run('play', async () => {
      const works = await call('matchingWorks', {
        ...scopeFields,
        accountId: account.id,
        ...filtersToQuery(filters)
      })
      if (!works.length) {
        notify('当前筛选下没有可播放的作品。', 'info')
        return
      }
      const shuffled = [...works]
      for (let index = shuffled.length - 1; index > 0; index -= 1) {
        const swap = Math.floor(Math.random() * (index + 1))
        const a = shuffled[index]!
        shuffled[index] = shuffled[swap]!
        shuffled[swap] = a
      }
      onPlay(shuffled.map((work) => entryOf(work, account.id, interactionAction)), 0)
    })
  }

  const openWork = async (work: Work) => {
    if (!account) return
    try {
      const works = await call('matchingWorks', {
        ...scopeFields,
        accountId: account.id,
        ...filtersToQuery(filters)
      })
      const index = works.findIndex((item) => item.id === work.id)
      const queue = index >= 0 ? works : (visibleData?.items ?? [work])
      onPlay(
        queue.map((item) => entryOf(item, account.id, interactionAction)),
        Math.max(0, index)
      )
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  if (!account) {
    return (
      <AccountEmptyPage
        title={props.title}
        subtitle={props.subtitle}
        icon={props.noAccountIcon}
        description={props.noAccountDescription}
        onAdd={props.onOpenAccountDialog}
      />
    )
  }

  const unfinished = props.task && props.task.status !== 'completed'
  const isDefault = isDefaultFilters(filters)
  const subtitle = (
    <>
      {platformLabel(account.platform)}账号「{account.name}
      {account.nickname && account.nickname !== account.name ? ` · ${account.nickname}` : ''}」
      {props.subtitleExtra ? props.subtitleExtra(visibleData) : ''}
    </>
  )
  const empty = (
    <EmptyState
      icon={props.emptyIcon}
      title={props.emptyTitle(isDefault)}
      description={props.emptyDescription(isDefault)}
    >
      {props.emptyShowActions !== false && account.remoteId && !unfinished ? (
        <div className="empty-actions">
          <button
            className="btn"
            disabled={busy === 'collect'}
            onClick={() => void run('collect', () => props.startTask('new'))}
          >
            <Plus size={14} /> 采集新增
          </button>
          <button
            className="btn btn-primary"
            disabled={busy === 'collect'}
            onClick={() => void run('collect', () => props.startTask('full'))}
          >
            <Play size={14} /> 全量采集
          </button>
        </div>
      ) : null}
    </EmptyState>
  )

  return (
    <div
      className="page"
      ref={pageRef}
      onScroll={(event) => writeViewState(viewKey, { scrollTop: event.currentTarget.scrollTop })}
    >
      <PageHeader
        title={props.title}
        subtitle={subtitle}
        titleAccessory={props.titleAccessory}
        status={
          <TaskStatusBanner
            kind={props.kind}
            accountId={account.id}
            task={props.task}
            runningText={props.runningText}
            pausedFallback={props.pausedFallback}
            stoppedFallback={props.stoppedFallback}
            completedFallback={props.completedFallback}
          />
        }
        actions={
          <CollectionActions
            account={account}
            task={props.task}
            disabled={busy === 'collect'}
            onLogin={() => void run('login', props.login)}
            onStart={(mode) => void run('collect', () => props.startTask(mode))}
            onControl={(action) => void run('collect', () => props.controlTask(action))}
          />
        }
      />

      {!account.remoteId ? (
        <LoginBanner
          account={account}
          description={props.loginDescription(account)}
          onLogin={() => void run('login', props.login)}
        />
      ) : null}

      {account.remoteId ? (
        <div className={props.sidebar ? 'two-col' : ''}>
          {props.sidebar}
          <div className="content-col">
            <ListToolbar
              filters={filters}
              onChange={changeFilters}
              years={visibleData?.years ?? []}
              sortOptions={props.sortOptions}
              total={visibleData?.total ?? 0}
              multiSelect={multiSelect}
              pageCount={pageIds.length}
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
                <>
                  <button
                    className="btn btn-sm"
                    disabled={busy === 'play' || !visibleData?.total}
                    onClick={() => void shufflePlay()}
                  >
                    <Shuffle size={14} /> 随机播放
                  </button>
                  <button
                    className="btn btn-sm btn-primary"
                    disabled={!visibleData?.total || busy === 'download-all'}
                    onClick={() => void downloadAll()}
                  >
                    <Download size={14} /> 下载当前列表
                    {visibleData?.total ? ` (${visibleData.total})` : ''}
                  </button>
                </>
              }
              selectedActions={
                <>
                  <button
                    className="btn btn-sm"
                    disabled={busy === 'download-selected'}
                    onClick={() => void downloadSelected()}
                  >
                    <Download size={14} /> 下载所选 ({selection.size})
                  </button>
                  {canInteract ? (
                    <button
                      className="btn btn-sm btn-danger"
                      disabled={busy === 'interaction-selected'}
                      onClick={() => setBatchInteractConfirm(true)}
                    >
                      {interactionAction === 'unlike' ? (
                        <HeartOff size={14} />
                      ) : (
                        <BookmarkX size={14} />
                      )}
                      {interactionAction === 'unlike' ? '取消所选喜欢' : '取消所选收藏'} (
                      {selection.size})
                    </button>
                  ) : null}
                </>
              }
            />

            <LibraryResults
              loading={displayLoading}
              items={visibleData?.items ?? null}
              total={visibleData?.total ?? 0}
              offset={offset}
              limit={PAGE_SIZE}
              loadingLabel={props.loadingLabel}
              getKey={(work) => `${work.platform}:${work.id}`}
              renderItem={(work) => (
                <WorkCard
                  work={work}
                  selected={selection.has(work.id)}
                  selecting={multiSelect}
                  onToggle={() => toggle(work.id)}
                  onOpen={() => void openWork(work)}
                  onAuthorClick={(target) => openAuthor(target)}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    setMenu({ x: event.clientX, y: event.clientY, work })
                  }}
                />
              )}
              empty={empty}
              onPageChange={(next) => {
                setOffset(next)
                setSelection(new Set())
                writeViewState(viewKey, { offset: next, scrollTop: 0 })
              }}
            />
          </div>
        </div>
      ) : null}

      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          height={canInteract ? 100 : 56}
          onClose={() => setMenu(null)}
        >
          <button
            className="context-item"
            disabled={busy === 'download-one'}
            onClick={() => {
              const work = menu.work
              setMenu(null)
              downloadOne(work)
            }}
          >
            <Download size={14} /> 下载
          </button>
          {canInteract ? (
            <button
              className="context-item"
              disabled={busy === interactionAction}
              onClick={() => {
                const work = menu.work
                setMenu(null)
                setInteractConfirm({ work, action: interactionAction })
              }}
            >
              {interactionAction === 'unlike' ? <HeartOff size={14} /> : <BookmarkX size={14} />}
              {interactionAction === 'unlike' ? '取消喜欢' : '取消收藏'}
            </button>
          ) : null}
        </ContextMenu>
      ) : null}

      {interactConfirm ? (
        <Dialog
          variant="confirm"
          title={interactConfirm.action === 'unlike' ? '取消喜欢' : '取消收藏'}
          danger
          confirmLabel={interactConfirm.action === 'unlike' ? '取消喜欢' : '取消收藏'}
          busy={busy === interactConfirm.action}
          onConfirm={() => interact(interactConfirm.work, interactConfirm.action)}
          onClose={() => setInteractConfirm(null)}
        >
          {interactConfirm.action === 'unlike'
            ? `将在${platformLabel(account?.platform ?? '')}中取消喜欢「${interactConfirm.work.title || interactConfirm.work.id}」。本地只会从喜欢列表移除，不会删除已下载文件。`
            : `将在${platformLabel(account?.platform ?? '')}中取消收藏「${interactConfirm.work.title || interactConfirm.work.id}」。本地会从收藏和所有收藏夹中移除，不会删除已下载文件。`}
        </Dialog>
      ) : null}

      {batchInteractConfirm ? (
        <Dialog
          variant="confirm"
          title={interactionAction === 'unlike' ? '批量取消喜欢' : '批量取消收藏'}
          danger
          confirmLabel="创建取消任务"
          busy={busy === 'interaction-selected'}
          onConfirm={() => interactSelected()}
          onClose={() => setBatchInteractConfirm(false)}
        >
          将在{platformLabel(account?.platform ?? '')}中处理已选的 {selection.size} 个作品。
          {interactionAction === 'unlike'
            ? '本地只会从喜欢列表移除；'
            : '本地会从收藏和所有收藏夹中移除；'}
          取消任务会在后台串行执行，可前往任务中心查看进度，且不会删除已下载文件。
        </Dialog>
      ) : null}
    </div>
  )
}
