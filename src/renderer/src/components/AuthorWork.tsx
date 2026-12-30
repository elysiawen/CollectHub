import { useState } from 'react'
import { LocalThumbnail } from './LocalThumbnail'
import { Check, CircleCheck, Ellipsis, Images, Play, ScanLine } from 'lucide-react'
import type { DownloadItemInfo, Work } from '../../../shared/contracts'
import { formatDate, formatDuration, itemStatusLabel, workTypeLabel } from '../format'

export function AuthorWork(props: {
  entry: Work | DownloadItemInfo
  libraryId?: string
  selecting: boolean
  selected: boolean
  onClick: () => void
  onMenu: (x: number, y: number) => void
}) {
  const { entry, selected, selecting, onMenu } = props
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const local = 'workId' in entry ? entry : null
  const coverKey = local && props.libraryId
    ? [props.libraryId, local.coverUrl, local.updatedAt].join(':')
    : entry.coverUrl
  const pending = local && local.status !== 'completed'
  const type = workTypeLabel(entry.mediaType, entry.isLive)
  const video = entry.mediaType === 'video'
  const Icon = video ? Play : entry.isLive ? ScanLine : Images
  const title = entry.title || '未命名作品'
  const downloaded = 'downloaded' in entry && entry.downloaded

  return (
    <article
      className="author-work"
      onContextMenu={(event) => {
        event.preventDefault()
        onMenu(event.clientX, event.clientY)
      }}
    >
      <button
        className="author-work-open"
        title={title}
        onClick={props.onClick}
        aria-pressed={selecting ? selected : undefined}
      >
        <span className="author-cover">
          {local?.coverUrl && props.libraryId && coverKey !== failedUrl ? (
            <LocalThumbnail
              url={local.coverUrl}
              libraryId={props.libraryId}
              updatedAt={local.updatedAt}
              onError={() => setFailedUrl(coverKey)}
            />
          ) : entry.coverUrl && coverKey !== failedUrl ? (
            <img
              src={entry.coverUrl}
              alt=""
              loading="lazy"
              draggable={false}
              onError={() => setFailedUrl(entry.coverUrl)}
            />
          ) : (
            <Icon className="author-no-cover" size={32} strokeWidth={1.25} />
          )}
          {selecting && <span className="author-tick">{selected && <Check size={16} />}</span>}
          <span className="author-kind" aria-label={type} title={type}>
            <Icon size={15} fill={video ? 'currentColor' : 'none'} />
            {video ? formatDuration(entry.durationMs) : entry.isLive && '实况'}
          </span>
          {pending && (
            <>
              <span className="author-download-state">{itemStatusLabel(local.status)}</span>
              {local.totalFiles > 0 && (
                <progress
                  aria-label="下载进度"
                  value={local.totalBytes ? local.downloadedBytes : local.completedFiles}
                  max={local.totalBytes || local.totalFiles}
                />
              )}
            </>
          )}
        </span>
        <span className="author-work-title">{title}</span>
        <span className="author-work-meta">
          {formatDate(entry.publishedAt).replaceAll('-', '.')}
          {downloaded && <span><CircleCheck size={13} /> 已下载</span>}
        </span>
      </button>
      {!selecting && (
        <button
          className="author-more"
          title="更多操作"
          aria-label={`更多操作 · ${title}`}
          onClick={(event) => {
            const bounds = event.currentTarget.getBoundingClientRect()
            onMenu(bounds.left, bounds.bottom)
          }}
        >
          <Ellipsis size={17} />
        </button>
      )}
    </article>
  )
}
