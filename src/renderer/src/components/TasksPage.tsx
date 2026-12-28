import { useEffect, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Download,
  History,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Square,
  Trash2
} from 'lucide-react'
import type { DownloadTask, DownloadTaskItem, Snapshot } from '../../../shared/contracts'
import { call, errorMessage } from '../api'
import {
  downloadStatusLabel,
  formatBytes,
  formatDateTime,
  formatNumber,
  itemStatusLabel,
  sourceLabel
} from '../format'
import { Dialog } from './Dialog'

type Notify = (text: string, kind?: 'info' | 'error' | 'success') => void

export function TasksPage(props: { snapshot: Snapshot; notify: Notify }) {
  const { snapshot, notify } = props
  const [tasks, setTasks] = useState<DownloadTask[]>([])
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [items, setItems] = useState<DownloadTaskItem[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const autoExpanded = useRef(false)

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

  const control = async (task: DownloadTask, action: 'pause' | 'resume' | 'stop' | 'retry') => {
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

  const clearHistory = async () => {
    setBusy('clear')
    try {
      await call('downloadClearHistory', {})
      notify('已清理已结束的下载任务记录。', 'success')
      setConfirmClear(false)
      setExpandedId(null)
      setTasks(await call('downloadTasks', {}))
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const progress = snapshot.downloadProgress
  const finishedCount = tasks.filter((task) =>
    ['completed', 'partial', 'failed', 'stopped'].includes(task.status)
  ).length

  const taskProgress = (task: DownloadTask): number => {
    if (!task.total) return 0
    return Math.max(
      0,
      Math.min(100, ((task.success + task.skipped + task.failed) / task.total) * 100)
    )
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">下载任务</h1>
          <p className="page-sub">
            查看下载队列与历史任务，支持暂停、继续、停止与失败重试（并发 3 个文件）。
          </p>
        </div>
        <div className="header-actions">
          <button
            className="btn btn-sm btn-danger"
            disabled={!finishedCount || busy === 'clear'}
            onClick={() => setConfirmClear(true)}
          >
            <Trash2 size={14} /> 清理历史
          </button>
        </div>
      </div>

      {!tasks.length ? (
        <div className="empty">
          <Download size={32} />
          <h3>还没有下载任务</h3>
          <p>在喜欢、收藏或本地库中勾选作品后点击下载，任务会出现在这里。</p>
        </div>
      ) : (
        tasks.map((task) => {
          const isExpanded = expandedId === task.id
          const live = progress && progress.taskId === task.id && task.status === 'running'
          const running = task.status === 'running' || task.status === 'waiting'
          const stopped = ['completed', 'partial', 'failed', 'stopped'].includes(task.status)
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
                  {running ? (
                    <>
                      <button
                        className="btn btn-sm"
                        disabled={!!busy}
                        onClick={() => void control(task, 'pause')}
                      >
                        <Pause size={14} /> 暂停
                      </button>
                      <button
                        className="btn btn-sm btn-danger"
                        disabled={!!busy}
                        onClick={() => void control(task, 'stop')}
                      >
                        <Square size={13} /> 停止
                      </button>
                    </>
                  ) : task.status === 'paused' ? (
                    <>
                      <button
                        className="btn btn-sm btn-primary"
                        disabled={!!busy}
                        onClick={() => void control(task, 'resume')}
                      >
                        <Play size={14} /> 继续
                      </button>
                      <button
                        className="btn btn-sm btn-danger"
                        disabled={!!busy}
                        onClick={() => void control(task, 'stop')}
                      >
                        <Square size={13} /> 停止
                      </button>
                    </>
                  ) : task.status === 'partial' || task.status === 'failed' ? (
                    <button
                      className="btn btn-sm btn-primary"
                      disabled={!!busy}
                      onClick={() => void control(task, 'retry')}
                    >
                      <RotateCcw size={14} /> 重试失败项
                    </button>
                  ) : (
                    <span className="muted" style={{ fontSize: 12 }}>
                      {task.finishedAt ? `结束于 ${formatDateTime(task.finishedAt)}` : '已结束'}
                    </span>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div className="progress">
                  <span style={{ width: `${stopped ? 100 : taskProgress(task)}%` }} />
                </div>
                {live ? (
                  <span className="muted nowrap">
                    {formatBytes(progress.bytesDone)}
                    {progress.bytesTotal > 0 ? ` / ${formatBytes(progress.bytesTotal)}` : ''}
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
                {task.errorReason ? <span className="dl-error">{task.errorReason}</span> : null}
              </div>

              {isExpanded ? (
                <div className="task-items">
                  {items.length ? (
                    items.slice(0, 300).map((item) => (
                      <div className="task-item-row" key={`${item.platform}:${item.workId}`}>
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
                      仅显示前 300 条，共 {formatNumber(items.length)} 条；完整列表保存在数据库中。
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
          title="清理历史任务"
          danger
          confirmLabel="清理历史"
          busy={busy === 'clear'}
          onConfirm={() => void clearHistory()}
          onClose={() => setConfirmClear(false)}
        >
          将删除已结束（完成 / 部分完成 / 失败 / 停止）的 {finishedCount} 条任务记录；正在运行或暂停的任务、本地库中的作品与本地文件不会被删除。
        </Dialog>
      ) : null}

      <div className="muted" style={{ marginTop: 8, fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
        <History size={13} /> 任务记录保存在本地数据库中。
        {snapshot.downloadTask?.status === 'running' || snapshot.downloadTask?.status === 'waiting' ? (
          <>
            <Loader2 size={12} className="spin" /> 下载进行中…
          </>
        ) : null}
      </div>
    </div>
  )
}
