import { useEffect, useRef, useState } from 'react'
import { RotateCcw, Search } from 'lucide-react'

export interface Filters {
  search: string
  platform: string
  accountId: string
  mediaType: 'all' | 'video' | 'gallery'
  year: number | 'unknown' | null
  month: number | null
  sort: 'published' | 'collected' | 'liked' | 'downloaded'
  sortDir: 'asc' | 'desc'
}

export const defaultFilters: Filters = {
  search: '',
  platform: '',
  accountId: '',
  mediaType: 'all',
  year: null,
  month: null,
  sort: 'published',
  sortDir: 'desc'
}

export function filtersToQuery(filters: Filters): Record<string, unknown> {
  return {
    ...(filters.platform ? { platform: filters.platform } : {}),
    ...(filters.accountId ? { accountId: filters.accountId } : {}),
    search: filters.search.trim(),
    mediaType: filters.mediaType,
    year: filters.year,
    month: filters.month,
    sort: filters.sort,
    sortDir: filters.sortDir
  }
}

export function isDefaultFilters(filters: Filters): boolean {
  return (
    !filters.search.trim() &&
    !filters.platform &&
    !filters.accountId &&
    filters.mediaType === 'all' &&
    filters.year === null &&
    filters.month === null &&
    filters.sort === 'published' &&
    filters.sortDir === 'desc'
  )
}

export interface FilterOption {
  value: string
  label: string
}

export function FilterBar(props: {
  filters: Filters
  onChange: (filters: Filters) => void
  years: number[]
  sortOptions: { value: Filters['sort']; label: string }[]
  platforms?: FilterOption[]
  accounts?: FilterOption[]
}) {
  const { filters, onChange } = props
  const [text, setText] = useState(filters.search)
  const onChangeRef = useRef(onChange)
  const filtersRef = useRef(filters)
  onChangeRef.current = onChange
  filtersRef.current = filters

  useEffect(() => {
    setText(filters.search)
  }, [filters.search])

  useEffect(() => {
    if (text === filters.search) return
    const timer = setTimeout(
      () => onChangeRef.current({ ...filtersRef.current, search: text }),
      320
    )
    return () => clearTimeout(timer)
  }, [text, filters.search])

  return (
    <div className="filter-bar">
      <div className="search">
        <Search size={15} />
        <input
          className="input"
          placeholder="搜索标题或作者…"
          value={text}
          maxLength={200}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <div className="filter-selects">
        {props.platforms?.length ? (
          <select
            className="select filter-platform"
            value={filters.platform}
            onChange={(event) => onChange({ ...filters, platform: event.target.value })}
            title="平台"
          >
            <option value="">全部平台</option>
            {props.platforms.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : null}
        {props.accounts?.length ? (
          <select
            className="select filter-account"
            value={filters.accountId}
            onChange={(event) => onChange({ ...filters, accountId: event.target.value })}
            title="来源账号"
          >
            <option value="">全部账号</option>
            {props.accounts.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : null}
        <select
          className="select"
          value={filters.mediaType}
          onChange={(event) =>
            onChange({ ...filters, mediaType: event.target.value as Filters['mediaType'] })
          }
          title="作品类型"
        >
          <option value="all">全部类型</option>
          <option value="video">视频</option>
          <option value="gallery">图集 / 实况</option>
        </select>
        <select
          className="select"
          value={filters.year === null ? '' : String(filters.year)}
          onChange={(event) => {
            const value = event.target.value
            onChange({
              ...filters,
              year: value === '' ? null : value === 'unknown' ? 'unknown' : Number(value)
            })
          }}
          title="发布年份"
        >
          <option value="">全部年份</option>
          {props.years.map((year) => (
            <option key={year} value={year}>
              {year} 年
            </option>
          ))}
          <option value="unknown">年份未知</option>
        </select>
        <select
          className="select"
          value={filters.month === null ? '' : String(filters.month)}
          onChange={(event) =>
            onChange({
              ...filters,
              month: event.target.value === '' ? null : Number(event.target.value)
            })
          }
          title="发布月份"
        >
          <option value="">全部月份</option>
          {Array.from({ length: 12 }, (_, index) => index + 1).map((month) => (
            <option key={month} value={month}>
              {month} 月
            </option>
          ))}
        </select>
        <select
          className="select"
          value={filters.sort}
          onChange={(event) =>
            onChange({ ...filters, sort: event.target.value as Filters['sort'] })
          }
          title="排序"
        >
          {props.sortOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <select
          className="select filter-sort-dir"
          value={filters.sortDir}
          onChange={(event) =>
            onChange({ ...filters, sortDir: event.target.value as Filters['sortDir'] })
          }
          title="排序方向"
          aria-label="排序方向"
        >
          <option value="desc">降序</option>
          <option value="asc">升序</option>
        </select>
        <button
          className="icon-btn filter-reset"
          title="重置筛选"
          onClick={() => onChange({ ...defaultFilters })}
        >
          <RotateCcw size={14} />
        </button>
      </div>
    </div>
  )
}
