import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  BookmarkX,
  ChevronDown,
  ChevronRight,
  Download,
  HeartOff,
  History,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Square,
  Trash2
} from 'lucide-react'
import type {
  DownloadTask,
  DownloadTaskItem,
  InteractionTask,
  InteractionTaskItem,
  Snapshot
} from '../../../shared/contracts'
import { call, errorMessage } from '../api'
import {
  downloadStatusLabel,
  formatBytes,
  formatDateTime,
  formatNumber,
  interactionItemStatusLabel,
  interactionStatusLabel,
  itemStatusLabel,
  sourceLabel
} from '../format'
import { Dialog } from './Dialog'

type Notify = (text: string, kind?: 'info' | 'error' | 'success') => void
type TaskMode = 'download' | 'interaction'
type ControlAction = 'pause' | 'resume' | 'stop' | 'retry'
type TaskSummary = Pick<
  DownloadTask | InteractionTask,
  'id' | 'status' | 'finishedAt' | 'total' | 'success' | 'skipped' | 'failed'
>

const TERMINAL_STATUSES = ['completed', 'partial', 'failed', 'stopped']

export function TasksPage(props: { snapshot: Snapshot; notify: Notify }) {
  const { snapshot, notify } = props
  const [mode, setMode] = useState<TaskMode>(() => {
    const downloadAt = snapshot.downloadTask?.updatedAt ?? 0
    const interactionAt = snapshot.interactionTask?.updatedAt ?? 0
    return interactionAt > downloadAt ? 'interaction' : 'download'
  })

  const [tasks, setTasks] = useState<DownloadTask[]>([])
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [items, setItems] = useState<DownloadTaskItem[]>([])
  const [interactionTasks, setInteractionTasks] = useState<InteractionTask[]>([])
  const [interactionExpandedId, setInteractionExpandedId] = useState<string | null>(null)
  const [interactionItems, setInteractionItems] = useState<InteractionTaskItem[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState<TaskMode | null>(null)
  const autoExpanded = useRef(false)
  const interactionAutoExpanded = useRef(false)

  useEffect(() => {
    let cancelled = false
    call('downloadTasks', {})
      .then((list) => {
        if (cancelled) return
        setTasks(list)
        if (!autoExpanded.current && list.length) {
          autoExpanded.current = true
          setExpandedId(list[0]?.id ?? null)
        }
      })
      .catch((error) => {
        if (!cancelled) notify(errorMessage(error), 'error')
      })
    return () => {
      cancelled = true
    }
  }, [snapshot.libraryRevision, snapshot.downloadTask?.updatedAt, notify])

  useEffect(() => {
    let cancelled = false
    call('interactionTasks', {})
      .then((list) => {
        if (cancelled) return
        setInteractionTasks(list)
        if (!interactionAutoExpanded.current && list.length) {
          interactionAutoExpanded.current = true
          setInteractionExpandedId(list[0]?.id ?? null)
        }
      })
      .catch((error) => {
        if (!cancelled) notify(errorMessage(error), 'error')
      })
    return () => {
      cancelled = true
    }
  }, [snapshot.libraryRevision, snapshot.interactionTask?.updatedAt, notify])

  useEffect(() => {
    if (!expandedId) {
      setItems([])
      return
    }
    let cancelled = false
    call('downloadTaskItems', { taskId: expandedId })
      .then((list) => {
        if (!cancelled) setItems(list)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [expandedId, tasks, snapshot.downloadTask?.updatedAt, snapshot.libraryRevision])

  useEffect(() => {
    if (!interactionExpandedId) {
      setInteractionItems([])
      return
    }
    let cancelled = false
    call('interactionTaskItems', { taskId: interactionExpandedId })
      .then((list) => {
        if (!cancelled) setInteractionItems(list)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [
    interactionExpandedId,
    interactionTasks,
    snapshot.interactionTask?.updatedAt,
    snapshot.libraryRevision
  ])

  const controlDownload = async (task: DownloadTask, action: ControlAction) => {
    setBusy(`${task.id}:${action}`)
    try {
      await call('downloadControl', { taskId: task.id, action })
      notify(action === 'retry' ? '已重新排队失败的条目。' : '任务状态已更新。', 'info')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const controlInteraction = async (task: InteractionTask, action: ControlAction) => {
    setBusy(`${task.id}:${action}`)
    try {
      await call('interactionControl', { taskId: task.id, action })
      notify(action === 'retry' ? '已重新排队失败的条目。' : '任务状态已更新。', 'info')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const clearHistory = async (target: TaskMode) => {
    setBusy(`clear-${target}`)
    try {
      if (target === 'download') {
        await call('downloadClearHistory', {})
        notify('已清理已结束的下载任务记录。', 'success')
        setExpandedId(null)
        setTasks(await call('downloadTasks', {}))
      } else {
        await call('interactionClearHistory', {})
        notify('已清理已结束的取消任务记录。', 'success')
        setInteractionExpandedId(null)
        setInteractionTasks(await call('interactionTasks', {}))
      }
      setConfirmClear(null)
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const progressOf = (task: TaskSummary): number => {
    if (!task.total) return 0
    return Math.max(
      0,
      Math.min(100, ((task.success + task.skipped + task.failed) / task.total) * 100)
    )
  }

  const controlActions = (
    task: TaskSummary,
    onControl: (action: ControlAction) => void
  ): ReactNode => {
    const running = task.status === 'running' || task.status === 'waiting'
    if (running)
      return (
        <>
          <button
            className="btn btn-sm"
            disabled={!!busy}
            onClick={() => onControl('pause')}
          >
            <Pause size={14} /> 暂停
          </button>
          <button
            className="btn btn-sm btn-danger"
            disabled={!!busy}
            onClick={() => onControl('stop')}
          >
            <Square size={13} /> 停止
          </button>
        </>
      )
    if (task.status === 'paused')
      return (
        <>
          <button
            className="btn btn-sm btn-primary"
            disabled={!!busy}
            onClick={() => onControl('resume')}
          >
            <Play size={14} /> 继续
          </button>
          <button
            className="btn btn-sm btn-danger"
            disabled={!!busy}
            onClick={() => onControl('stop')}
          >
            <Square size={13} /> 停止
          </button>
        </>
      )
    if (task.status === 'partial' || task.status === 'failed')
      return (
        <button
          className="btn btn-sm btn-primary"
          disabled={!!busy}
          onClick={() => onControl('retry')}
        >
          <RotateCcw size={14} /> 重试失败项
        </button>
      )
    return (
      <span className="muted" style={{ fontSize: 12 }}>
        {task.finishedAt ? `结束于 ${formatDateTime(task.finishedAt)}` : '已结束'}
      </span>
    )
  }

  const progress = snapshot.downloadProgress
  const finishedDownloadCount = tasks.filter((task) =>
    TERMINAL_STATUSES.includes(task.status)
  ).length
  const finishedInteractionCount = interactionTasks.filter((task) =>
    TERMINAL_STATUSES.includes(task.status)
  ).length
  const finishedCount =
    mode === 'download' ? finishedDownloadCount : finishedInteractionCount
  const downloadActive =
    snapshot.downloadTask?.status === 'running' || snapshot.downloadTask?.status === 'waiting'
  const interactionActive =
    snapshot.interactionTask?.status === 'running' ||
    snapshot.interactionTask?.status === 'waiting'

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">任务中心</h1>
          <p className="page-sub">
            统一查看下载与取消任务，支持暂停、继续、停止、失败重试与历史记录。
          </p>
        </div>
        <div className="header-actions">
          <button
            className="btn btn-sm btn-danger"
            disabled={!finishedCount || busy === `clear-${mode}`}
            onClick={() => setConfirmClear(mode)}
          >
            <Trash2 size={14} /> 清理历史
          </button>
        </div>
      </div>

      <div className="segmented" style={{ marginBottom: 14 }}>
        <button
          className={mode === 'download' ? 'active' : ''}
          onClick={() => setMode('download')}
        >
          <Download size={14} /> 下载任务
        </button>
        <button
          className={mode === 'interaction' ? 'active' : ''}
          onClick={() => setMode('interaction')}
        >
          <HeartOff size={14} /> 取消任务
        </button>
      </div>

      {mode === 'download' ? (
        !tasks.length ? (
          <div className="empty">
            <Download size={32} />
            <h3>还没有下载任务</h3>
            <p>在喜欢、收藏或本地库中勾选作品后点击下载，任务会出现在这里。</p>
          </div>
        ) : (
          tasks.map((task) => {
            const isExpanded = expandedId === task.id
            const live = progress && progress.taskId === task.id && task.status === 'running'
            return (
              <div className="task-card" key={task.id}>
                <div className="task-head">
                  <div className="task-title">
                    <button
                      className="icon-btn sm"
                      onClick={() => {
                        const next = isExpanded ? null : task.id
                        setExpandedId(next)
                        if (next !== expandedId) setItems([])
                      }}
                      title={isExpanded ? '收起条目' : '展开条目'}
                    >
                      {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                    </button>
                    <span className={`status-dot ${task.status}`} />
                    <span>{downloadStatusLabel(task.status)}</span>
                    <span className="tag">{sourceLabel(task.source)}</span>
                    <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
                      创建于 {formatDateTime(task.createdAt)}
                    </span>
                  </div>
                  <div className="task-actions">
                    {controlActions(task, (action) => void controlDownload(task, action))}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div className="progress">
                    <span style={{ width: `${progressOf(task)}%` }} />
                  </div>
                  {live ? (
                    <span className="muted nowrap">
                      {formatBytes(progress.bytesDone)}
                      {progress.bytesTotal > 0
                        ? ` / ${formatBytes(progress.bytesTotal)}`
                        : ''}
                    </span>
                  ) : null}
                </div>

                <div className="task-meta">
                  <span>
                    进度 {task.success + task.skipped + task.failed} / {task.total}
                  </span>
                  <span>成功 {task.success}</span>
                  <span>跳过 {task.skipped}</span>
                  <span>失败 {task.failed}</span>
                  {live ? (
                    <span>
                      条目 {progress.itemsDone + progress.itemsFailed}/{progress.itemsTotal}
                    </span>
                  ) : null}
                  {task.errorReason ? (
                    <span className="dl-error">{task.errorReason}</span>
                  ) : null}
                </div>

                {isExpanded ? (
                  <div className="task-items">
                    {items.length ? (
                      items.slice(0, 300).map((item) => (
                        <div
                          className="task-item-row"
                          key={`${item.platform}:${item.workId}`}
                        >
                          <span
                            className={`status-dot ${
                              item.status === 'inflight' ? 'inflight' : item.status
                            }`}
                          />
                          <span className="t" title={item.title || item.workId}>
                            {item.title || item.workId}
                          </span>
                          <span className="nowrap">{itemStatusLabel(item.status)}</span>
                          {item.reason ? (
                            <span className="dl-error nowrap" title={item.reason}>
                              {item.reason}
                            </span>
                          ) : null}
                        </div>
                      ))
                    ) : (
                      <div className="muted">正在加载任务条目…</div>
                    )}
                    {items.length > 300 ? (
                      <div className="muted">
                        仅显示前 300 条，共 {formatNumber(items.length)}{' '}
                        条；完整列表保存在数据库中。
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })
        )
      ) : !interactionTasks.length ? (
        <div className="empty">
          <HeartOff size={32} />
          <h3>还没有取消任务</h3>
          <p>
            在喜欢或收藏列表中多选作品后点击取消所选喜欢/取消所选收藏，任务会出现在这里。
          </p>
        </div>
      ) : (
        interactionTasks.map((task) => {
          const isExpanded = interactionExpandedId === task.id
          const ActionIcon = task.action === 'unlike' ? HeartOff : BookmarkX
          return (
            <div className="task-card" key={task.id}>
              <div className="task-head">
                <div className="task-title">
                  <button
                    className="icon-btn sm"
                    onClick={() => {
                      const next = isExpanded ? null : task.id
                      setInteractionExpandedId(next)
                      if (next !== interactionExpandedId) setInteractionItems([])
                    }}
                    title={isExpanded ? '收起条目' : '展开条目'}
                  >
                    {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                  </button>
                  <span className={`status-dot ${task.status}`} />
                  <span>{interactionStatusLabel(task.status)}</span>
                  <span className="tag">
                    <ActionIcon size={12} />
                    {task.action === 'unlike' ? '取消喜欢' : '取消收藏'}
                  </span>
                  <span className="tag">{sourceLabel(task.source)}</span>
                  <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
                    创建于 {formatDateTime(task.createdAt)}
                  </span>
                </div>
                <div className="task-actions">
                  {controlActions(task, (action) =>
                    void controlInteraction(task, action)
                  )}
                </div>
              </div>

              <div className="progress">
                <span style={{ width: `${progressOf(task)}%` }} />
              </div>

              <div className="task-meta">
                <span>
                  进度 {task.success + task.skipped + task.failed} / {task.total}
                </span>
                <span>成功 {task.success}</span>
                <span>跳过 {task.skipped}</span>
                <span>失败 {task.failed}</span>
                {task.errorReason ? (
                  <span className="dl-error">{task.errorReason}</span>
                ) : null}
              </div>

              {isExpanded ? (
                <div className="task-items">
                  {interactionItems.length ? (
                    interactionItems.slice(0, 300).map((item) => (
                      <div
                        className="task-item-row"
                        key={`${item.platform}:${item.workId}`}
                      >
                        <span
                          className={`status-dot ${
                            item.status === 'inflight' ? 'inflight' : item.status
                          }`}
                        />
                        <span className="t" title={item.title || item.workId}>
                          {item.title || item.workId}
                        </span>
                        <span className="nowrap">
                          {interactionItemStatusLabel(item.status)}
                        </span>
                        {item.reason ? (
                          <span className="dl-error nowrap" title={item.reason}>
                            {item.reason}
                          </span>
                        ) : null}
                      </div>
                    ))
                  ) : (
                    <div className="muted">正在加载任务条目…</div>
                  )}
                  {interactionItems.length > 300 ? (
                    <div className="muted">
                      仅显示前 300 条，共 {formatNumber(interactionItems.length)}{' '}
                      条；完整列表保存在数据库中。
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        })
      )}

      {confirmClear ? (
        <Dialog
          variant="confirm"
          title={confirmClear === 'download' ? '清理下载历史任务' : '清理取消历史任务'}
          danger
          confirmLabel="清理历史"
          busy={busy === `clear-${confirmClear}`}
          onConfirm={() => void clearHistory(confirmClear)}
          onClose={() => setConfirmClear(null)}
        >
          {confirmClear === 'download'
            ? `将删除已结束（完成 / 部分完成 / 失败 / 停止）的 ${finishedDownloadCount} 条下载任务记录；正在运行或暂停的任务、本地库中的作品与本地文件不会被删除。`
            : `将删除已结束（完成 / 部分完成 / 失败 / 停止）的 ${finishedInteractionCount} 条取消任务记录；正在运行或暂停的任务和已下载文件不会被删除。`}
        </Dialog>
      ) : null}

      <div
        className="muted"
        style={{
          marginTop: 8,
          fontSize: 12,
          display: 'flex',
          gap: 8,
          alignItems: 'center',
          flexWrap: 'wrap'
        }}
      >
        <History size={13} /> 任务记录保存在本地数据库中。
        {downloadActive ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Loader2 size={12} className="spin" /> 下载进行中…
          </span>
        ) : null}
        {interactionActive ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Loader2 size={12} className="spin" /> 取消任务进行中…
          </span>
        ) : null}
      </div>
    </div>
  )
}
