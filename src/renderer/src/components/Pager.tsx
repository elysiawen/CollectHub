export function Pager(props: {
  total: number
  offset: number
  limit: number
  onChange: (offset: number) => void
}) {
  if (props.total <= props.limit) return null
  const page = Math.floor(props.offset / props.limit) + 1
  const pages = Math.max(1, Math.ceil(props.total / props.limit))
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
    </div>
  )
}
