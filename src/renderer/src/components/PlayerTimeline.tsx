import { useState, type CSSProperties } from 'react'
import { formatClock } from '../format'

export const slideDurationMs = 4500

export function rangeFill(percent: number): CSSProperties {
  return { '--fill': Math.min(100, Math.max(0, percent)) + '%' } as CSSProperties
}

export function VideoTimeline(props: {
  duration: number
  currentTime: number
  onSeek: (time: number) => void
}) {
  const { duration, currentTime, onSeek } = props
  const [preview, setPreview] = useState<number | null>(null)
  return (
    <div className="video-timeline" onPointerLeave={() => setPreview(null)}>
      {preview != null && duration > 0 && (
        <span className="seek-preview" style={{ left: 100 * preview + '%' }}>
          {formatClock(preview * duration)}
        </span>
      )}
      <input
        className="player-range"
        type="range"
        min={0}
        max={duration}
        step={0.05}
        value={Math.min(currentTime, duration)}
        style={rangeFill(duration > 0 ? 100 * currentTime / duration : 0)}
        onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          setPreview(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)))
        }}
        onChange={(event) => onSeek(Number(event.target.value))}
        onPointerUp={(event) => event.currentTarget.blur()}
        aria-label="播放进度"
        aria-valuetext={formatClock(currentTime)}
      />
    </div>
  )
}

export function GalleryTimeline(props: {
  count: number
  index: number
  advancing: boolean
  onSeek: (index: number) => void
}) {
  const { count, index, advancing, onSeek } = props
  if (!count) return null
  if (count > 30) {
    return (
      <input
        className="player-range"
        type="range"
        aria-label="图集进度"
        min={1}
        max={count}
        value={index + 1}
        style={rangeFill(100 * index / (count - 1))}
        onChange={(event) => onSeek(Number(event.target.value) - 1)}
        onPointerUp={(event) => event.currentTarget.blur()}
      />
    )
  }
  return (
    <div className="gallery-timeline" role="group" aria-label="图集进度">
      {Array.from({ length: count }, (_, i) => (
        <button
          key={i}
          className={i < index ? 'visited' : ''}
          aria-current={i === index ? 'step' : undefined}
          title={`第 ${i + 1} 张`}
          onClick={() => onSeek(i)}
        >
          <span>
            {i === index && advancing && <i style={{ animationDuration: slideDurationMs + 'ms' }} />}
          </span>
        </button>
      ))}
    </div>
  )
}
