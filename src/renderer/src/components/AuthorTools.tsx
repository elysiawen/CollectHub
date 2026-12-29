import { useEffect, useEffectEvent, useState, type ReactNode } from 'react'
import { ChevronDown, CircleUserRound, RotateCcw, Search, SlidersHorizontal, X } from 'lucide-react'
import type { Account, AuthorTarget } from '../../../shared/contracts'
import { defaultFilters, type Filters } from './FilterBar'

function AuthorSearch(props: { value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(props.value)
  const submit = useEffectEvent(props.onChange)
  useEffect(() => setText(props.value), [props.value])
  useEffect(() => {
    if (text === props.value) return
    const timer = setTimeout(() => submit(text), 300)
    return () => clearTimeout(timer)
  }, [text, props.value])

  return (
    <label className="author-search">
      <Search size={16} />
      <input
        type="search"
        aria-label="搜索作品"
        placeholder="搜索作品"
        maxLength={200}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
    </label>
  )
}

export function AuthorTools(props: {
  tab: AuthorTarget['tab']
  onTab: (tab: AuthorTarget['tab']) => void
  total: number | undefined
  accounts: Account[]
  accountId: string
  onAccount: (accountId: string) => void
  filters: Filters
  onChange: (filters: Filters) => void
  years: number[]
  selecting: boolean
  children: ReactNode
}) {
  const { tab, filters, onChange, accounts, accountId, selecting } = props
  const filtered = filters.mediaType !== 'all' || filters.year !== null ||
    filters.month !== null || filters.sort !== 'published'
  const currentAccount = accounts.find((account) => account.id === accountId)
  const years = new Set(props.years)
  if (typeof filters.year === 'number') years.add(filters.year)

  return (
    <div className="author-tools">
      <nav aria-label="作品来源">
        {(['online', 'local'] as const).map((source) => (
          <button
            key={source}
            aria-pressed={source === tab}
            onClick={() => props.onTab(source)}
          >
            {source === 'online' ? '已采集' : '本地作品'}
            {source === tab && props.total != null && <span>{props.total}</span>}
          </button>
        ))}
      </nav>
      <div className="author-actions" key={tab}>
        {!selecting && (
          <>
            {tab === 'online' && accounts.length > 0 && (
              <label className="author-account" title={currentAccount?.name || '全部账号'}>
                <CircleUserRound size={16} />
                <span>{currentAccount?.name || '全部账号'}</span>
                <ChevronDown size={13} />
                <select
                  aria-label="采集账号"
                  value={accountId}
                  onChange={(event) => props.onAccount(event.target.value)}
                >
                  <option value="">全部账号</option>
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>{account.name}</option>
                  ))}
                </select>
              </label>
            )}
            <AuthorSearch
              value={filters.search}
              onChange={(search) => onChange({ ...filters, search })}
            />
            <button
              className="author-tool author-filter-toggle"
              popoverTarget="author-filters"
              data-active={filtered}
              title="筛选与排序"
            >
              <SlidersHorizontal size={15} /> 筛选
            </button>
            <div id="author-filters" popover="auto">
              <div className="author-filter-heading">
                <strong>筛选与排序</strong>
                <button
                  title="关闭筛选"
                  popoverTarget="author-filters"
                  popoverTargetAction="hide"
                >
                  <X size={16} />
                </button>
              </div>
              <label>
                作品类型
                <select
                  value={filters.mediaType}
                  onChange={(event) => onChange({ ...filters, mediaType: event.target.value as Filters['mediaType'] })}
                >
                  <option value="all">全部类型</option>
                  <option value="video">视频</option>
                  <option value="gallery">图集 / 实况</option>
                </select>
              </label>
              <label>
                排序方式
                <select
                  value={filters.sort}
                  onChange={(event) => onChange({ ...filters, sort: event.target.value as Filters['sort'] })}
                >
                  <option value="published">按发布时间</option>
                  {tab === 'online' ? (
                    <option value="collected">按采集先后</option>
                  ) : (
                    <option value="downloaded">按下载时间</option>
                  )}
                </select>
              </label>
              <label>
                发布年份
                <select
                  value={filters.year ?? ''}
                  onChange={(event) => {
                    const value = event.target.value
                    const year = value === 'unknown' ? value : Number(value) || null
                    onChange({ ...filters, year })
                  }}
                >
                  <option value="">全部年份</option>
                  {[...years].map((year) => <option key={year} value={year}>{year} 年</option>)}
                  <option value="unknown">年份未知</option>
                </select>
              </label>
              <label>
                发布月份
                <select
                  value={filters.month ?? ''}
                  onChange={(event) => onChange({ ...filters, month: Number(event.target.value) || null })}
                >
                  <option value="">全部月份</option>
                  {Array.from({ length: 12 }, (_, i) => (
                    <option key={i} value={i + 1}>{i + 1} 月</option>
                  ))}
                </select>
              </label>
              <button className="author-tool" onClick={() => onChange(defaultFilters)}>
                <RotateCcw size={14} /> 重置筛选
              </button>
              <button className="author-tool primary" popoverTarget="author-filters" popoverTargetAction="hide">
                完成
              </button>
            </div>
          </>
        )}
        {props.children}
      </div>
    </div>
  )
}
