import { Fragment, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ListChecks,
  Loader2,
  Pause,
  Play,
  Plus,
  Square,
  X
} from 'lucide-react'
import { platformLabel, type Account } from '../../../shared/contracts'
import { FilterBar, type FilterOption, type Filters } from './FilterBar'
import { Pager } from './Pager'

export type Notify = (text: string, kind?: 'info' | 'error' | 'success') => void

export interface BrowserTask {
  id: string
  status: 'running' | 'paused' | 'stopped' | 'completed'
  reason: string | null
  errorCode?: string | null
  pages: number
  received: number
  added: number
  updatedAt: number
}

export type SortOption = { value: Filters['sort']; label: string }

export function PageHeader(props: {
  title: string
  subtitle: ReactNode
  status?: ReactNode
  actions?: ReactNode
  titleAccessory?: ReactNode
}) {
  return (
    <div className="page-header">
      <div>
        <div className="page-title-row">
          <h1 className="page-title">{props.title}</h1>
          {props.titleAccessory}
        </div>
        <p className="page-sub">{props.subtitle}</p>
      </div>
      {props.status}
      {props.actions ? <div className="header-actions">{props.actions}</div> : null}
    </div>
  )
}

export function EmptyState(props: {
  icon: ReactNode
  title?: ReactNode
  description?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="empty">
      {props.icon}
      {props.title ? <h3>{props.title}</h3> : null}
      {props.description ? <p>{props.description}</p> : null}
      {props.children}
    </div>
  )
}

export function AccountEmptyPage(props: {
  title: string
  subtitle: string
  icon: ReactNode
  description: string
  onAdd: () => void
}) {
  return (
    <div className="page">
      <PageHeader title={props.title} subtitle={props.subtitle} />
      <EmptyState
        icon={props.icon}
        title="还没有账号"
        description={props.description}
      >
        <button className="btn btn-primary" onClick={props.onAdd}>
          <Plus size={15} /> 添加账号
        </button>
      </EmptyState>
    </div>
  )
}

export function LoginBanner(props: {
  account: Account
  description: string
  onLogin: () => void
}) {
  return (
    <div className="banner warn">
      <AlertCircle size={16} />
      <span>{props.description}</span>
      <div className="banner-actions">
        <button className="btn btn-sm btn-primary" onClick={props.onLogin}>
          登录{platformLabel(props.account.platform)}
        </button>
      </div>
    </div>
  )
}

const dismissedStatuses = new Set<string>()

export function TaskStatusBanner(props: {
  kind: string
  accountId: string
  task: BrowserTask | null
  runningText: string
  pausedFallback: string
  stoppedFallback?: string
  completedFallback: string
}) {
  const [, setTick] = useState(0)
  const { task } = props
  if (!task) return null
  const statusKey = `${props.kind}:${props.accountId}:${task.id}:${task.status}`
  if (dismissedStatuses.has(statusKey)) return null
  const dismiss = () => {
    dismissedStatuses.add(statusKey)
    setTick((value) => value + 1)
  }
  const close = (
    <button className="banner-close" title="关闭提示" onClick={dismiss}>
      <X size={14} />
    </button>
  )
  const counts = `处理 ${task.pages} 页，接收 ${task.received} 条，新增 ${task.added} 条`
  return createPortal(
    <div className="task-toast" role="status">
      {task.status === 'running' ? (
        <div key={task.status} className="banner info">
          <Loader2 size={16} className="spin" />
          <span>
            {props.runningText}：已处理 {task.pages} 页 · 接收 {task.received} 条 · 新增{' '}
            {task.added} 条
          </span>
          {close}
        </div>
      ) : task.status === 'paused' || task.status === 'stopped' ? (
        <div key={task.status} className={`banner ${task.errorCode ? 'warn' : 'info'}`}>
          <AlertCircle size={16} />
          <span>
            {task.reason ??
              (task.status === 'paused'
                ? props.pausedFallback
                : (props.stoppedFallback ?? '任务已停止。'))}
            {task.reason ? `（已${counts}）` : ''}
          </span>
          {close}
        </div>
      ) : task.status === 'completed' ? (
        <div key={task.status} className="banner ok">
          <CheckCircle2 size={16} />
          <span>
            {task.reason ?? props.completedFallback}（共{counts}）
          </span>
          {close}
        </div>
      ) : null}
    </div>,
    document.body
  )
}

export function CollectionActions(props: {
  account: Account
  task: BrowserTask | null
  disabled: boolean
  onLogin: () => void
  onStart: (mode: 'new' | 'full') => void
  onControl: (action: 'pause' | 'resume' | 'stop') => void
}) {
  const { account, task, disabled } = props
  if (!account.remoteId) {
    return (
      <button className="btn btn-primary" onClick={props.onLogin}>
        登录{platformLabel(account.platform)}
      </button>
    )
  }
  const running = task?.status === 'running'
  const unfinished = task && task.status !== 'completed'
  if (running) {
    return (
      <>
        <button className="btn btn-sm" disabled={disabled} onClick={() => props.onControl('pause')}>
          <Pause size={14} /> 暂停
        </button>
        <button
          className="btn btn-sm btn-danger"
          disabled={disabled}
          onClick={() => props.onControl('stop')}
        >
          <Square size={13} /> 停止
        </button>
      </>
    )
  }
  if (unfinished) {
    return (
      <>
        <button
          className="btn btn-primary btn-sm"
          disabled={disabled}
          onClick={() => props.onControl('resume')}
        >
          <Play size={14} /> 继续采集
        </button>
        <button
          className="btn btn-sm btn-danger"
          disabled={disabled}
          onClick={() => props.onControl('stop')}
        >
          <Square size={13} /> 停止
        </button>
      </>
    )
  }
  return (
    <>
      <button className="btn btn-sm" disabled={disabled} onClick={() => props.onStart('new')}>
        <Plus size={14} /> 采集新增
      </button>
      <button
        className="btn btn-primary btn-sm"
        disabled={disabled}
        onClick={() => props.onStart('full')}
      >
        <Play size={14} /> 全量采集
      </button>
    </>
  )
}

export function ListToolbar(props: {
  filters: Filters
  onChange: (filters: Filters) => void
  years: number[]
  sortOptions: SortOption[]
  platforms?: FilterOption[]
  accounts?: FilterOption[]
  total: number
  multiSelect: boolean
  pageCount: number
  allSelected: boolean
  selectedCount: number
  onToggleSelectPage: () => void
  onEnterSelect: () => void
  onExitSelect: () => void
  idleActions?: ReactNode
  selectedActions?: ReactNode
}) {
  return (
    <div className={`library-toolbar ${props.multiSelect ? 'is-selecting' : ''}`}>
      <FilterBar
        filters={props.filters}
        onChange={props.onChange}
        years={props.years}
        sortOptions={props.sortOptions}
        platforms={props.platforms}
        accounts={props.accounts}
      />
      <div className={`toolbar-row ${props.multiSelect ? 'selecting' : ''}`}>
        <div className="toolbar-info">
          {props.multiSelect ? (
            <>
              <span className="selection-dot" />
              <span>
                已选 <b>{props.selectedCount}</b> 个 / 本页 {props.pageCount} 个
              </span>
            </>
          ) : (
            <span>共 {props.total} 个作品</span>
          )}
        </div>
        <div className="toolbar-actions">
          {props.multiSelect ? (
            <>
              <button
                className="btn btn-sm"
                disabled={!props.pageCount}
                onClick={props.onToggleSelectPage}
              >
                {props.allSelected ? '取消全选' : '全选本页'}
              </button>
              {props.selectedCount > 0 ? props.selectedActions : null}
              <button className="btn btn-sm btn-primary" onClick={props.onExitSelect}>
                <Check size={14} /> 完成
              </button>
            </>
          ) : (
            <>
              <button
                className="btn btn-sm"
                disabled={!props.pageCount}
                onClick={props.onEnterSelect}
              >
                <ListChecks size={14} /> 多选
              </button>
              {props.idleActions}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export function LibraryResults<T>(props: {
  loading: boolean
  items: T[] | null
  total: number
  offset: number
  limit: number
  loadingLabel: string
  getKey: (item: T) => string
  renderItem: (item: T) => ReactNode
  empty: ReactNode
  onPageChange: (offset: number) => void
}) {
  if (props.loading && !props.items) {
    return (
      <EmptyState icon={<Loader2 className="spin" size={24} />}>
        <span>{props.loadingLabel}</span>
      </EmptyState>
    )
  }
  if (!props.items || !props.items.length) return <>{props.empty}</>
  return (
    <>
      <div className="grid-cards">
        {props.items.map((item) => (
          <Fragment key={props.getKey(item)}>{props.renderItem(item)}</Fragment>
        ))}
      </div>
      <Pager
        total={props.total}
        offset={props.offset}
        limit={props.limit}
        onChange={props.onPageChange}
      />
    </>
  )
}
