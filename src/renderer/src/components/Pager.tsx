import { useEffect, useState } from 'react'

export function Pager(props: {
  total: number
  offset: number
  limit: number
  onChange: (offset: number) => void
}) {
  const page = Math.floor(props.offset / props.limit) + 1
  const pages = Math.max(1, Math.ceil(props.total / props.limit))
  const [draft, setDraft] = useState(String(page))

  useEffect(() => {
    setDraft(String(page))
  }, [page])

  if (props.total <= props.limit) return null

  function jump() {
    const parsed = Number.parseInt(draft, 10)
    if (!Number.isFinite(parsed)) {
      setDraft(String(page))
      return
    }
    const target = Math.min(pages, Math.max(1, parsed))
    setDraft(String(target))
    if (target !== page) props.onChange((target - 1) * props.limit)
  }

  return (
    <div className="pager">
      <button
        className="btn btn-sm btn-ghost"
        disabled={page <= 1}
        onClick={() => props.onChange((page - 2) * props.limit)}
      >
        上一页
      </button>
      <span>
        第 {page} / {pages} 页 · 共 {props.total} 条
      </span>
      <button
        className="btn btn-sm btn-ghost"
        disabled={page >= pages}
        onClick={() => props.onChange(page * props.limit)}
      >
        下一页
      </button>
      <label className="pager-jump">
        跳至
        <input
          inputMode="numeric"
          value={draft}
          onChange={(event) => setDraft(event.target.value.replace(/[^\d]/g, ''))}
          onKeyDown={(event) => {
            if (event.key === 'Enter') jump()
          }}
          onBlur={(event) => {
            const next = event.relatedTarget
            if (next instanceof HTMLElement && next.closest('.pager')) return
            jump()
          }}
          aria-label="跳转到指定页"
        />
        / {pages} 页
      </label>
    </div>
  )
}
