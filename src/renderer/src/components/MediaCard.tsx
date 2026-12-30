import { useState, type MouseEvent, type ReactNode } from 'react'
import { Check, Image as ImageIcon, Play, Video } from 'lucide-react'
import { formatDate, formatDuration, workTypeLabel } from '../format'
import { LocalThumbnail } from './LocalThumbnail'

export function MediaCard(props: {
  coverUrl: string | null
  localCover?: { libraryId: string; updatedAt: number }
  mediaType: 'video' | 'gallery'
  isLive: boolean
  title: string
  author: string
  publishedAt: number
  durationMs?: number | null
  selected?: boolean
  selecting?: boolean
  onToggle?: () => void
  onOpen: () => void
  onAuthorClick?: () => void
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void
  tags?: ReactNode
  overlay?: ReactNode
  children?: ReactNode
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const coverKey = props.localCover
    ? [props.localCover.libraryId, props.coverUrl, props.localCover.updatedAt].join(':')
    : props.coverUrl
  const showCover = !!props.coverUrl && coverKey !== failedUrl
  const duration = formatDuration(props.durationMs ?? null)
  return (
    <div
      className={`media-card ${props.selecting && props.selected ? 'selected' : ''}`}
      onClick={props.selecting ? props.onToggle : props.onOpen}
      onContextMenu={props.onContextMenu}
      title={props.selecting ? '点击选择作品' : props.title || '未命名作品'}
    >
      <div className="media-cover">
        {showCover && props.localCover && props.coverUrl ? (
          <LocalThumbnail
            {...props.localCover}
            url={props.coverUrl}
            onError={() => setFailedUrl(coverKey)}
          />
        ) : showCover ? (
          <img
            src={props.coverUrl ?? undefined}
            alt=""
            loading="lazy"
            onError={() => setFailedUrl(props.coverUrl)}
          />
        ) : (
          <div className="placeholder">
            {props.mediaType === 'gallery' ? <ImageIcon size={30} /> : <Play size={30} />}
          </div>
        )}
        {props.selecting ? (
          <div
            className={`media-check ${props.selected ? 'checked' : ''}`}
            role="checkbox"
            aria-checked={!!props.selected}
            aria-label="选择作品"
            onClick={(event) => {
              event.stopPropagation()
              props.onToggle?.()
            }}
          >
            <Check size={14} strokeWidth={3} />
          </div>
        ) : null}
        <div className={`media-tags ${props.selecting ? 'with-check' : ''}`}>
          <span className="tag">
            {props.mediaType === 'gallery' ? <ImageIcon size={10} /> : <Video size={10} />}{' '}
            {workTypeLabel(props.mediaType, props.isLive)}
          </span>
          {props.tags}
        </div>
        {props.overlay ? <div className="media-bottom-left">{props.overlay}</div> : null}
        {duration ? <span className="media-duration">{duration}</span> : null}
      </div>
      <div className="media-body">
        <div className="media-title">{props.title || '未命名作品'}</div>
        <div className="media-meta">
          {props.onAuthorClick ? (
            <button
              type="button"
              className="media-author media-author-btn"
              title={`查看 @${props.author || '未知作者'} 的作者主页`}
              onClick={(event) => {
                event.stopPropagation()
                props.onAuthorClick?.()
              }}
            >
              @{props.author || '未知作者'}
            </button>
          ) : (
            <span className="media-author">@{props.author || '未知作者'}</span>
          )}
          <span className="nowrap">{formatDate(props.publishedAt)}</span>
        </div>
        {props.children}
      </div>
    </div>
  )
}
