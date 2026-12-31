import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import {
  AlertCircle,
  Bookmark,
  BookmarkX,
  ChevronLeft,
  ChevronRight,
  Copy,
  EyeOff,
  Heart,
  HeartOff,
  Info,
  ListVideo,
  Loader2,
  Maximize2,
  MessageCircle,
  Minimize2,
  Pause,
  Play,
  Repeat,
  Shuffle,
  SkipBack,
  SkipForward,
  UserRound,
  Volume2,
  VolumeX,
  X
} from 'lucide-react'
import type {
  DownloadItemDetail,
  MediaDetail,
  PlaybackPosition,
  PlayerQueue,
  WorkComment,
  WorkStats
} from '../../../shared/contracts'
import {
  keyLabel,
  playbackRates,
  shortcutActionIds,
  type PlaybackPreferences,
  type ShortcutAction
} from '../../../shared/preferences'
import { platformLabel } from '../../../shared/contracts'
import { call, errorMessage } from '../api'
import { patchPlaybackPreferences } from '../uiPrefs'
import { Dialog } from './Dialog'
import { GalleryTimeline, VideoTimeline, rangeFill, slideDurationMs } from './PlayerTimeline'
import {
  fileKindLabel,
  formatBytes,
  formatClock,
  formatDate,
  formatDateTime,
  formatDuration,
  formatNumber,
  formatRelativeTime,
  itemStatusLabel,
  workTypeLabel
} from '../format'

export interface QueueEntry {
  platform: string
  workId: string
  title: string
  author: string
  coverUrl: string | null
  accountId: string | null
  local?: boolean
  detail?: DownloadItemDetail
  interaction?: 'unlike' | 'unfavorite'
}

type Notify = (text: string, kind?: 'info' | 'error' | 'success') => void

interface PlayerTrack {
  platform: string
  workId: string
  title: string
  author: string
  authorId: string | null
  authorSecUid: string | null
  durationMs: number | null
  coverUrl: string | null
  publishedAt: number
  mediaType: 'video' | 'gallery'
  isLive: boolean
  videos: string[]
  images: { url: string | null; liveUrl: string | null }[]
  music: string | null
  tags: string[]
  stats: WorkStats | null
  progress: PlaybackPosition | null
  accountId: string | null
}

function fromMediaDetail(media: MediaDetail, accountId: string): PlayerTrack {
  return {
    platform: media.work.platform,
    workId: media.work.id,
    title: media.work.title || '未命名作品',
    author: media.work.author || '未知作者',
    authorId: media.work.authorId ?? null,
    authorSecUid: media.work.authorSecUid ?? null,
    durationMs: media.work.durationMs ?? null,
    coverUrl: media.work.coverUrl,
    publishedAt: media.work.publishedAt,
    mediaType: media.work.mediaType,
    isLive: media.work.isLive,
    videos: media.videos,
    images: media.images,
    music: media.music,
    tags: media.tags,
    stats: media.stats,
    progress: media.progress,
    accountId
  }
}

function fromLocalDetail(detail: DownloadItemDetail): PlayerTrack {
  const item = detail.item
  const completed = detail.files.filter((file) => file.status === 'completed' && file.url)
  const videos = completed.filter((file) => file.kind === 'video').map((file) => file.url!)
  const slides = new Map<number, PlayerTrack['images'][number]>()
  for (const file of completed) {
    if (file.kind !== 'image' && file.kind !== 'live') continue
    const slide = slides.get(file.indexNo) ?? { url: null, liveUrl: null }
    if (file.kind === 'image') slide.url = file.url
    else slide.liveUrl = file.url
    slides.set(file.indexNo, slide)
  }
  const images = [...slides.keys()].sort((a, b) => a - b).map((index) => slides.get(index)!)
  if (!videos.length && !images.length) {
    const cover = completed.find((file) => file.kind === 'cover')?.url
    if (cover) images.push({ url: cover, liveUrl: null })
  }
  const music = completed.find((file) => file.kind === 'music')?.url ?? null
  return {
    platform: item.platform,
    workId: item.workId,
    title: item.title || '未命名作品',
    author: item.author || '未知作者',
    authorId: item.authorId ?? null,
    authorSecUid: item.authorSecUid ?? null,
    durationMs: item.durationMs ?? null,
    coverUrl: item.coverUrl,
    publishedAt: item.publishedAt,
    mediaType: videos.length ? 'video' : 'gallery',
    isLive: item.isLive,
    videos,
    images,
    music,
    tags: item.tags ?? [],
    stats:
      item.likeCount != null
        ? {
            likeCount: item.likeCount,
            commentCount: item.commentCount ?? 0,
            collectCount: item.collectCount ?? 0,
            shareCount: item.shareCount ?? 0
          }
        : null,
    progress: detail.progress,
    accountId: null
  }
}

interface ReplyState {
  open: boolean
  items: WorkComment[]
  cursor: string | null
  loading: boolean
  error: string | null
}

function CommentItem(props: {
  comment: WorkComment
  replies?: ReplyState
  onToggleReplies: () => void
  onLoadMoreReplies: () => void
}) {
  const { comment, replies } = props
  const replyLabel = comment.replies === null ? '查看回复' : `查看 ${comment.replies} 条回复`
  const images = comment.attachments
    .flat()
    .filter((source) => source.type === 'image')
    .slice(0, 4)
  return (
    <div className="comment">
      {comment.avatarUrl ? (
        <img className="comment-avatar" src={comment.avatarUrl} alt="" loading="lazy" />
      ) : (
        <div className="comment-avatar"><UserRound size={14} /></div>
      )}
      <div className="comment-main">
        <div className="comment-author">{comment.author}</div>
        <div className="comment-text">{comment.text}</div>
        {images.length ? (
          <div className="comment-attachments">
            {images.map((image) => (
              <img key={image.url} src={image.url} alt="" loading="lazy" />
            ))}
          </div>
        ) : null}
        <div className="comment-meta">
          <span>{formatRelativeTime(comment.publishedAt)}</span>
          {comment.likes > 0 ? <span className="comment-likes"><Heart size={12} /> {formatNumber(comment.likes)}</span> : null}
          {comment.replies !== 0 ? (
            <button className="link-btn" onClick={props.onToggleReplies}>
              {replies?.open ? '收起回复' : replyLabel}
            </button>
          ) : null}
        </div>
        {replies?.open ? (
          <div className="comment-replies">
            {replies.items.map((reply) => (
              <div key={reply.id} className="comment">
                {reply.avatarUrl ? (
                  <img className="comment-avatar" src={reply.avatarUrl} alt="" loading="lazy" />
                ) : (
                  <div className="comment-avatar"><UserRound size={14} /></div>
                )}
                <div className="comment-main">
                  <div className="comment-author">{reply.author}</div>
                  <div className="comment-text">{reply.text}</div>
                  <div className="comment-meta">
                    <span>{formatRelativeTime(reply.publishedAt)}</span>
                    {reply.likes > 0 ? <span className="comment-likes"><Heart size={12} /> {formatNumber(reply.likes)}</span> : null}
                  </div>
                </div>
              </div>
            ))}
            {replies.loading ? (
              <div className="comment-meta">
                <Loader2 size={12} className="spin" /> 正在加载回复…
              </div>
            ) : null}
            {replies.error ? <div className="comment-meta">{replies.error}</div> : null}
            {replies.cursor && !replies.loading ? (
              <button className="link-btn" onClick={props.onLoadMoreReplies}>
                {replies.error ? '重试' : '加载更多回复'}
              </button>
            ) : null}
            {!replies.loading && !replies.items.length && !replies.error ? (
              <div className="comment-meta">暂无可见回复</div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function CommentsPanel(props: { accountId: string; workId: string }) {
  const { accountId, workId } = props
  const [items, setItems] = useState<WorkComment[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [hasMore, setHasMore] = useState(true)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [replies, setReplies] = useState<Record<string, ReplyState>>({})
  const loadingRef = useRef(false)
  const loadRef = useRef<(nextCursor: string) => Promise<void>>(async () => undefined)

  loadRef.current = async (nextCursor: string) => {
    if (loadingRef.current) return
    loadingRef.current = true
    setLoading(true)
    setError(null)
    try {
      const page = await call('comments', { accountId, workId, cursor: nextCursor })
      setItems((previous) => {
        const ids = new Set(previous.map((comment) => comment.id))
        return [...previous, ...page.items.filter((comment) => !ids.has(comment.id))]
      })
      setCursor(page.nextCursor)
      setHasMore(!!page.nextCursor)
    } catch (err) {
      setError(errorMessage(err, '评论加载失败，请稍后重试。'))
    } finally {
      loadingRef.current = false
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadRef.current('0')
  }, [])

  const loadMore = () => {
    if (!loadingRef.current && hasMore && cursor) void loadRef.current(cursor)
  }

  const fetchReplies = async (commentId: string, nextCursor: string) => {
    setReplies((previous) => ({
      ...previous,
      [commentId]: {
        open: true,
        items: previous[commentId]?.items ?? [],
        cursor: nextCursor,
        loading: true,
        error: null
      }
    }))
    try {
      const page = await call('comments', { accountId, workId, commentId, cursor: nextCursor })
      setReplies((previous) => {
        const current = previous[commentId]
        if (!current) return previous
        const ids = new Set(current.items.map((reply) => reply.id))
        return {
          ...previous,
          [commentId]: {
            ...current,
            items: [...current.items, ...page.items.filter((reply) => !ids.has(reply.id))],
            cursor: page.nextCursor,
            loading: false,
            error: null
          }
        }
      })
    } catch (err) {
      setReplies((previous) => {
        const current = previous[commentId]
        if (!current) return previous
        return {
          ...previous,
          [commentId]: {
            ...current,
            loading: false,
            error: errorMessage(err, '回复加载失败。')
          }
        }
      })
    }
  }

  const toggleReplies = (commentId: string) => {
    if (!replies[commentId]) {
      void fetchReplies(commentId, '0')
      return
    }
    setReplies((previous) => {
      const current = previous[commentId]
      if (!current) return previous
      return { ...previous, [commentId]: { ...current, open: !current.open } }
    })
  }

  return (
    <div
      className="comments-scroll"
      onScroll={(event) => {
        const el = event.currentTarget
        if (el.scrollTop + el.clientHeight >= el.scrollHeight - 100) loadMore()
      }}
    >
      {items.length ? (
        <div className="comments-list">
          {items.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              replies={replies[comment.id]}
              onToggleReplies={() => toggleReplies(comment.id)}
              onLoadMoreReplies={() => {
                const state = replies[comment.id]
                if (state && state.cursor && !state.loading)
                  void fetchReplies(comment.id, state.cursor)
              }}
            />
          ))}
        </div>
      ) : !loading && !error ? (
        <div className="comments-empty">还没有可见的评论。</div>
      ) : null}
      {loading ? (
        <div className="comments-empty">
          <Loader2 size={16} className="spin" /> 正在加载评论…
        </div>
      ) : null}
      {error ? (
        <div className="comments-empty">
          {error}
          <div style={{ marginTop: 8 }}>
            <button className="player-pill" onClick={() => void loadRef.current(cursor ?? '0')}>
              重试
            </button>
          </div>
        </div>
      ) : null}
      {hasMore && !loading && !error && items.length ? (
        <div className="comments-empty">
          <button className="player-pill" onClick={loadMore}>
            加载更多评论
          </button>
        </div>
      ) : null}
    </div>
  )
}

export function Player(props: {
  entries: QueueEntry[]
  startIndex: number
  localQueue?: Promise<PlayerQueue | null>
  playback: PlaybackPreferences
  onClose: () => void
  notify: Notify
}) {
  const { playback, onClose, notify, localQueue } = props
  const [entries, setEntries] = useState(props.entries)
  const [queuePending, setQueuePending] = useState(!!localQueue)
  const pendingSteps = useRef<(-1 | 1)[]>([])
  const pendingAdvance = useRef(false)
  const libraryId = props.entries[props.startIndex]?.detail?.libraryId
  const [order, setOrder] = useState<number[]>(() => entries.map((_, index) => index))
  const [cursor, setCursor] = useState(() =>
    Math.max(0, Math.min(entries.length - 1, props.startIndex))
  )
  const [track, setTrack] = useState<PlayerTrack | null>(null)
  const [videoSourceIndex, setVideoSourceIndex] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [playing, setPlaying] = useState(playback.autoplay)
  const [muted, setMuted] = useState(false)
  const [volume, setVolume] = useState(playback.volume)
  const [speed, setSpeed] = useState(playback.speed)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [clean, setClean] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [controlsVisible, setControlsVisible] = useState(true)
  const [sidePanel, setSidePanel] = useState<'playlist' | 'comments' | 'info' | null>(null)
  const [closingPanel, setClosingPanel] = useState<'playlist' | 'comments' | 'info' | null>(null)
  const [continuous, setContinuous] = useState(playback.continuous)
  const [slideIndex, setSlideIndex] = useState(0)
  const [shuffleOn, setShuffleOn] = useState(false)
  const [localDetails, setLocalDetails] = useState<Record<string, DownloadItemDetail>>(() => {
    const initial = props.entries[props.startIndex]
    return initial?.detail ? { [`${initial.platform}:${initial.workId}`]: initial.detail } : {}
  })
  const [loadedImage, setLoadedImage] = useState<string | null>(null)
  const [failedImage, setFailedImage] = useState<string | null>(null)
  const [imageReloadKey, setImageReloadKey] = useState(0)
  const [interactConfirm, setInteractConfirm] = useState<{
    action: 'unlike' | 'unfavorite'
    accountId: string
    workId: string
    platform: string
    title: string
    key: string
  } | null>(null)
  const [interacting, setInteracting] = useState(false)
  const [interactionDone, setInteractionDone] = useState<Set<string>>(() => new Set())

  const rootRef = useRef<HTMLDivElement | null>(null)
  const hudTimerRef = useRef<number | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const liveRef = useRef<HTMLVideoElement | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const trackRef = useRef<PlayerTrack | null>(null)
  const valuesRef = useRef({ seconds: 0, slide: 0, musicSeconds: 0 })
  const preloadedRef = useRef<Set<string>>(new Set())
  const prefetchedTracksRef = useRef<Map<string, PlayerTrack>>(new Map())
  const volumeSaveTimerRef = useRef<number | null>(null)
  const pendingVolumeRef = useRef<number | null>(null)
  const currentItemRef = useRef<HTMLButtonElement | null>(null)
  const sideBodyRef = useRef<HTMLDivElement | null>(null)
  const closePanelTimerRef = useRef<number | null>(null)

  const toggleSidePanel = (panel: 'playlist' | 'comments' | 'info') => {
    if (sidePanel === panel) {
      if (closingPanel) return
      setClosingPanel(panel)
      closePanelTimerRef.current = window.setTimeout(() => {
        closePanelTimerRef.current = null
        setClosingPanel(null)
        setSidePanel(null)
      }, 210)
      return
    }
    if (closePanelTimerRef.current !== null) window.clearTimeout(closePanelTimerRef.current)
    closePanelTimerRef.current = null
    setClosingPanel(null)
    setSidePanel(panel)
  }

  const closeSidePanel = () => {
    if (!sidePanel || closingPanel) return
    setClosingPanel(sidePanel)
    closePanelTimerRef.current = window.setTimeout(() => {
      closePanelTimerRef.current = null
      setClosingPanel(null)
      setSidePanel(null)
    }, 210)
  }

  useEffect(() => {
    if (!sidePanel) {
      if (closePanelTimerRef.current !== null) window.clearTimeout(closePanelTimerRef.current)
      closePanelTimerRef.current = null
      setClosingPanel(null)
    }
  }, [sidePanel])

  useEffect(() => {
    return () => {
      if (closePanelTimerRef.current !== null) window.clearTimeout(closePanelTimerRef.current)
    }
  }, [])

  const currentEntry = entries[order[cursor] ?? -1] ?? null

  const scrollCurrentIntoView = useCallback((align: 'center' | 'nearest') => {
    const container = sideBodyRef.current
    const item = currentItemRef.current
    if (!container || !item) return
    const box = container.getBoundingClientRect()
    const rect = item.getBoundingClientRect()
    if (align === 'center') {
      container.scrollTop += rect.top - box.top - (box.height - rect.height) / 2
    } else if (rect.top < box.top) {
      container.scrollTop += rect.top - box.top
    } else if (rect.bottom > box.bottom) {
      container.scrollTop += rect.bottom - box.bottom
    }
  }, [])

  useEffect(() => {
    if (sidePanel !== 'playlist') return
    scrollCurrentIntoView('center')
  }, [sidePanel, scrollCurrentIntoView])

  useEffect(() => {
    if (sidePanel !== 'playlist') return
    scrollCurrentIntoView('nearest')
  }, [cursor, sidePanel, scrollCurrentIntoView])
  const currentInteractionKey = currentEntry
    ? `${currentEntry.accountId ?? ''}:${currentEntry.platform}:${currentEntry.workId}`
    : ''
  const currentImage = track?.images[slideIndex]
  const slideUrl = currentImage?.url ?? currentImage?.liveUrl
  const imageKey = slideUrl ? `${slideUrl}|${imageReloadKey}` : ''
  const currentImageFailed = !!imageKey && failedImage === imageKey
  const currentImageReady =
    !!imageKey &&
    !currentImageFailed &&
    (loadedImage === imageKey || (!!currentImage?.url && preloadedRef.current.has(currentImage.url)))
  const currentImageLoading = !!imageKey && !currentImageFailed && !currentImageReady
  const hudInteractive =
    !!track && playing && !clean && !sidePanel && !loading && !loadError && !!currentEntry

  const armHudHide = useCallback((delay: number) => {
    if (hudTimerRef.current !== null) window.clearTimeout(hudTimerRef.current)
    hudTimerRef.current = window.setTimeout(() => {
      hudTimerRef.current = null
      setControlsVisible(false)
    }, delay)
  }, [])

  const wakeControls = useCallback(() => {
    setControlsVisible(true)
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current)
      hudTimerRef.current = null
    }
    if (hudInteractive) armHudHide(2600)
  }, [hudInteractive, armHudHide])

  useEffect(() => {
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current)
      hudTimerRef.current = null
    }
    setControlsVisible(true)
    if (hudInteractive) armHudHide(2600)
    return () => {
      if (hudTimerRef.current !== null) {
        window.clearTimeout(hudTimerRef.current)
        hudTimerRef.current = null
      }
    }
  }, [hudInteractive, cursor, reloadKey, armHudHide])

  const persistVolume = useCallback((next: number) => {
    patchPlaybackPreferences({ volume: next })
  }, [])

  useEffect(() => {
    patchPlaybackPreferences({ volume })
  }, [volume])

  const queueVolumeSave = useCallback(
    (next: number) => {
      pendingVolumeRef.current = next
      if (volumeSaveTimerRef.current !== null) window.clearTimeout(volumeSaveTimerRef.current)
      volumeSaveTimerRef.current = window.setTimeout(() => {
        volumeSaveTimerRef.current = null
        const value = pendingVolumeRef.current
        pendingVolumeRef.current = null
        if (value !== null) persistVolume(value)
      }, 300)
    },
    [persistVolume]
  )

  const flushVolumeSave = useCallback(() => {
    if (volumeSaveTimerRef.current !== null) {
      window.clearTimeout(volumeSaveTimerRef.current)
      volumeSaveTimerRef.current = null
    }
    const value = pendingVolumeRef.current
    pendingVolumeRef.current = null
    if (value !== null) persistVolume(value)
  }, [persistVolume])

  const saveVolumeNow = useCallback(
    (next: number) => {
      if (volumeSaveTimerRef.current !== null) {
        window.clearTimeout(volumeSaveTimerRef.current)
        volumeSaveTimerRef.current = null
      }
      pendingVolumeRef.current = null
      persistVolume(next)
    },
    [persistVolume]
  )

  useEffect(() => {
    window.addEventListener('beforeunload', flushVolumeSave)
    return () => {
      window.removeEventListener('beforeunload', flushVolumeSave)
      flushVolumeSave()
    }
  }, [flushVolumeSave])

  const saveNow = useCallback(() => {
    const current = trackRef.current
    if (!current || current.mediaType !== 'video') return
    const position = {
      seconds: valuesRef.current.seconds,
      slide: 0,
      musicSeconds: 0
    }
    void call('savePlayback', {
      platform: current.platform,
      workId: current.workId,
      position
    }).catch(() => undefined)
  }, [])

  const seekVideo = (time: number) => {
    const video = videoRef.current
    if (!video) return
    const limit = Number.isFinite(video.duration) ? video.duration : 0
    const next = Math.max(0, limit > 0 ? Math.min(limit, time) : time)
    try {
      video.currentTime = next
    } catch {
      /* ignore seek before metadata */
    }
    valuesRef.current.seconds = next
    setCurrentTime(next)
  }

  const setSlide = (next: number) => {
    const current = trackRef.current
    if (!current || current.mediaType !== 'gallery') return
    if (next < 0 || next >= current.images.length) return
    valuesRef.current.slide = next
    setSlideIndex(next)
    saveNow()
  }

  const restartEntry = () => {
    if (videoRef.current) seekVideo(0)
    else setSlide(0)
    setPlaying(true)
  }

  const applyQueue = useEffectEvent((queue: PlayerQueue | null) => {
    setQueuePending(false)
    const initial = props.entries[props.startIndex]
    const current = queue?.entries[queue.startIndex]
    const matches = current && initial && current.platform === initial.platform && current.workId === initial.workId
    const list = queue && matches ? queue : { entries: props.entries, startIndex: props.startIndex }
    setEntries(list.entries)
    setOrder(list.entries.map((_, index) => index))
    const start = list.startIndex
    const last = list.entries.length - 1
    if (pendingAdvance.current && !pendingSteps.current.length && playing && continuous) {
      pendingSteps.current.push(1)
    }
    pendingAdvance.current = false
    let position = start
    for (const step of pendingSteps.current) {
      position = Math.max(0, Math.min(position + step, last))
    }
    setCursor(position)
    if (position === start) {
      if (position === 0 && pendingSteps.current.at(-1) === -1) restartEntry()
      if (position === last && pendingSteps.current.at(-1) === 1) setPlaying(false)
    }
    pendingSteps.current = []
  })

  useEffect(() => {
    if (!localQueue) return
    let cancelled = false
    void localQueue.then((queue) => {
      if (!cancelled) applyQueue(queue)
    })
    return () => { cancelled = true }
  }, [localQueue])

  const goToPosition = (position: number) => {
    if (position < 0 || position >= order.length) return
    saveNow()
    setCursor(position)
  }

  const nextEntry = () => {
    if (queuePending) {
      pendingSteps.current.push(1)
      return
    }
    if (cursor + 1 < order.length) goToPosition(cursor + 1)
    else setPlaying(false)
  }

  const prevEntry = () => {
    if (queuePending) {
      pendingSteps.current.push(-1)
      return
    }
    if (cursor > 0) {
      goToPosition(cursor - 1)
      return
    }
    restartEntry()
  }

  const handleEnded = () => {
    if (!continuous) setPlaying(false)
    else if (queuePending) pendingAdvance.current = true
    else nextEntry()
  }

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      void rootRef.current?.requestFullscreen().catch(() => notify('无法进入全屏。', 'error'))
    } else {
      void document.exitFullscreen().catch(() => undefined)
    }
  }

  const cycleSpeed = () => {
    const index = playbackRates.indexOf(speed)
    const next = playbackRates[(index + 1) % playbackRates.length] ?? 1
    setSpeed(next)
  }

  const toggleShuffle = () => {
    const currentOriginal = order[cursor] ?? 0
    if (shuffleOn) {
      setOrder(entries.map((_, index) => index))
      setCursor(currentOriginal)
      setShuffleOn(false)
      return
    }
    const rest = entries.map((_, index) => index).filter((index) => index !== currentOriginal)
    for (let i = rest.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1))
      const a = rest[i]!
      const b = rest[j]!
      rest[i] = b
      rest[j] = a
    }
    setOrder([currentOriginal, ...rest])
    setCursor(0)
    setShuffleOn(true)
  }

  const confirmInteraction = async () => {
    const target = interactConfirm
    if (!target || interacting) return
    setInteracting(true)
    try {
      const result =
        target.action === 'unlike'
          ? await call('unlikeWork', {
              accountId: target.accountId,
              workId: target.workId
            })
          : await call('unfavoriteWork', {
              accountId: target.accountId,
              workId: target.workId
            })
      setInteractionDone((previous) => new Set(previous).add(target.key))
      setInteractConfirm(null)
      notify(
        result.changed
          ? target.action === 'unlike'
            ? '已取消喜欢。'
            : '已取消收藏。'
          : target.action === 'unlike'
            ? '该作品当前未点赞，已同步本地记录。'
            : '该作品当前未收藏，已同步本地记录。',
        'success'
      )
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setInteracting(false)
    }
  }

  const handleAction = (action: ShortcutAction) => {
    switch (action) {
      case 'playPause':
        if (track && !loadError) setPlaying((value) => !value)
        break
      case 'previous':
        prevEntry()
        break
      case 'next':
        nextEntry()
        break
      case 'seekBack':
        if (track?.mediaType === 'gallery') setSlide(slideIndex - 1)
        else if (videoRef.current)
          seekVideo(Math.max(0, videoRef.current.currentTime - playback.seekStep))
        break
      case 'seekForward':
        if (track?.mediaType === 'gallery') setSlide(slideIndex + 1)
        else if (videoRef.current)
          seekVideo(videoRef.current.currentTime + playback.seekStep)
        break
      case 'volumeUp': {
        const next = Math.min(1, Math.round((volume + 0.05) * 100) / 100)
        setVolume(next)
        if (next > 0) setMuted(false)
        saveVolumeNow(next)
        break
      }
      case 'volumeDown': {
        const next = Math.max(0, Math.round((volume - 0.05) * 100) / 100)
        setVolume(next)
        saveVolumeNow(next)
        break
      }
      case 'mute':
        setMuted((value) => !value)
        break
      case 'fullscreen':
        toggleFullscreen()
        break
      case 'clean':
        setClean((value) => !value)
        break
      case 'playlist':
        toggleSidePanel('playlist')
        break
      case 'comments':
        if (track?.accountId) toggleSidePanel('comments')
        break
      case 'continuous':
        setContinuous((value) => !value)
        break
    }
  }

  // Load current entry into a normalized track.
  useEffect(() => {
    if (!currentEntry) {
      setTrack(null)
      return
    }
    let cancelled = false
    saveNow()
    trackRef.current = null
    setTrack(null)
    setLoadError(null)
    setLoading(true)
    setVideoSourceIndex(0)
    setSlideIndex(0)
    setCurrentTime(0)
    setDuration(0)
    setPlaying(playback.autoplay)
    setSidePanel((panel) => (panel === 'comments' && !currentEntry.accountId ? null : panel))
    const entry = currentEntry
    const apply = (next: PlayerTrack) => {
      trackRef.current = next
      const resumeSeconds = next.mediaType === 'video' ? (next.progress?.seconds ?? 0) : 0
      valuesRef.current = {
        seconds: resumeSeconds,
        slide: 0,
        musicSeconds: 0
      }
      setSlideIndex(0)
      setCurrentTime(resumeSeconds)
      setTrack(next)
    }
    if (entry.detail && reloadKey === 0) {
      apply(fromLocalDetail(entry.detail))
      setLoading(false)
      return
    }
    const prefetched = prefetchedTracksRef.current.get(`${entry.platform}:${entry.workId}`)
    if (prefetched) {
      prefetchedTracksRef.current.delete(`${entry.platform}:${entry.workId}`)
      apply(prefetched)
      setLoading(false)
      return
    }
    if (!entry.accountId) {
      call('downloadItem', { platform: entry.platform, workId: entry.workId, libraryId })
        .then((detail) => {
          if (cancelled) return
          setLocalDetails((previous) => ({
            ...previous,
            [`${entry.platform}:${entry.workId}`]: detail
          }))
          apply(fromLocalDetail(detail))
          setLoading(false)
        })
        .catch((error) => {
          if (cancelled) return
          setLoading(false)
          setLoadError(errorMessage(error, '无法读取本地作品文件，可能已被删除或尚未完成下载。'))
        })
      return () => {
        cancelled = true
      }
    }
    const accountId = entry.accountId
    call('media', { accountId, workId: entry.workId })
      .then((media) => {
        if (cancelled) return
        apply(fromMediaDetail(media, accountId))
        setLoading(false)
      })
      .catch((error) => {
        if (cancelled) return
        setLoading(false)
        setLoadError(errorMessage(error, '无法加载作品，请检查登录状态或稍后重试。'))
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentEntry?.platform, currentEntry?.workId, reloadKey])

  // Apply playback properties to whichever media elements are mounted.
  useEffect(() => {
    const video = videoRef.current
    const live = liveRef.current
    const audio = audioRef.current
    const mixing = !!(track?.mediaType === 'gallery' && track.music && track.images[slideIndex]?.liveUrl)
    const apply = (element: HTMLMediaElement | null, factor: number, rate: number) => {
      if (!element) return
      element.muted = muted
      element.volume = Math.max(0, Math.min(1, volume * factor))
      try {
        element.playbackRate = rate
      } catch {
        /* ignore */
      }
    }
    apply(video, 1, speed)
    apply(live, mixing ? 0.8 : 1, speed)
    apply(audio, mixing ? 0.5 : 1, 1)
    const elements = [video, live, audio].filter((item): item is HTMLMediaElement => !!item)
    if (playing) elements.forEach((element) => void element.play().catch(() => undefined))
    else elements.forEach((element) => element.pause())
  }, [track, slideIndex, playing, speed, volume, muted, imageReloadKey, videoSourceIndex])

  // Preload the next gallery image while the current one is being viewed.
  useEffect(() => {
    if (!track || track.mediaType !== 'gallery') return
    const url = track.images[slideIndex + 1]?.url
    if (!url || preloadedRef.current.has(url)) return
    let cancelled = false
    const img = new Image()
    img.onload = () => {
      if (!cancelled) preloadedRef.current.add(url)
    }
    img.src = url
    return () => {
      cancelled = true
      img.onload = null
    }
  }, [track, slideIndex])

  // Preload the next work's detail and media while continuous playback is on.
  useEffect(() => {
    if (!continuous) return
    const nextIndex = order[cursor + 1]
    const nextEntry = nextIndex === undefined ? null : entries[nextIndex]
    if (!nextEntry) return
    const cacheKey = `${nextEntry.platform}:${nextEntry.workId}`
    let cancelled = false
    let preloadImg: HTMLImageElement | null = null
    let preloadVideo: HTMLVideoElement | null = null

    const remember = (next: PlayerTrack) => {
      prefetchedTracksRef.current.set(cacheKey, next)
      if (prefetchedTracksRef.current.size > 12) {
        const oldest = prefetchedTracksRef.current.keys().next().value
        if (oldest && oldest !== cacheKey) prefetchedTracksRef.current.delete(oldest)
      }
    }

    const preloadMedia = (next: PlayerTrack) => {
      if (cancelled) return
      if (next.mediaType === 'gallery') {
        const url = next.images[0]?.url
        if (!url || preloadedRef.current.has(url)) return
        const img = new Image()
        img.onload = () => {
          if (!cancelled) preloadedRef.current.add(url)
        }
        img.src = url
        preloadImg = img
        return
      }
      const url = next.videos[0]
      if (!url) return
      const video = document.createElement('video')
      video.preload = 'auto'
      video.muted = true
      video.src = url
      video.load()
      preloadVideo = video
    }

    const cached = prefetchedTracksRef.current.get(cacheKey)
    if (cached) {
      preloadMedia(cached)
    } else if (nextEntry.detail) {
      preloadMedia(fromLocalDetail(nextEntry.detail))
    } else if (!nextEntry.accountId) {
      call('downloadItem', { platform: nextEntry.platform, workId: nextEntry.workId, libraryId })
        .then((detail) => {
          if (cancelled) return
          setLocalDetails((previous) => ({ ...previous, [cacheKey]: detail }))
          const next = fromLocalDetail(detail)
          remember(next)
          preloadMedia(next)
        })
        .catch(() => undefined)
    } else {
      const accountId = nextEntry.accountId
      call('media', { accountId, workId: nextEntry.workId })
        .then((media) => {
          if (cancelled) return
          const next = fromMediaDetail(media, accountId)
          remember(next)
          preloadMedia(next)
        })
        .catch(() => undefined)
    }

    return () => {
      cancelled = true
      if (preloadImg) preloadImg.onload = null
      if (preloadVideo) {
        preloadVideo.removeAttribute('src')
        preloadVideo.load()
      }
    }
  }, [continuous, cursor, order, entries, libraryId])

  // Read the latest queue without restarting the current slide's timer when it arrives.
  const advanceSlide = useEffectEvent(() => {
    if (track && slideIndex + 1 < track.images.length) setSlide(slideIndex + 1)
    else handleEnded()
  })

  useEffect(() => {
    if (!track || track.mediaType !== 'gallery' || !playing || loading || loadError) return
    if (!track.images.length) return
    if (!currentImageReady) return
    const timer = setTimeout(advanceSlide, slideDurationMs)
    return () => clearTimeout(timer)
  }, [track, slideIndex, playing, loading, loadError, currentImageReady])

  // Periodic progress persistence.
  useEffect(() => {
    if (!track) return
    const timer = setInterval(() => saveNow(), 3000)
    return () => clearInterval(timer)
  }, [track, saveNow])

  useEffect(() => () => saveNow(), [saveNow])

  useEffect(() => {
    const handler = () => setFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', handler)
    return () => document.removeEventListener('fullscreenchange', handler)
  }, [])

  // Keyboard shortcuts (re-bound each render so closures stay current).
  useEffect(() => {
    const reverse: Record<string, ShortcutAction> = {}
    for (const id of shortcutActionIds) {
      const key = playback.shortcuts[id]
      if (key && key !== 'None') reverse[key] = id
    }
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable))
        return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      wakeControls()
      if (event.code === 'Escape') {
        event.preventDefault()
        if (clean) setClean(false)
        else onClose()
        return
      }
      const action = reverse[event.code]
      if (action) {
        event.preventDefault()
        handleAction(action)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  })

  if (!currentEntry) return null

  const hint = (label: string, action: ShortcutAction) => {
    const key = playback.shortcuts[action]
    return key === 'None' ? label : label + ' (' + keyLabel(key) + ')'
  }

  const onVideoMetadata = () => {
    const video = videoRef.current
    if (!video) return
    const nextDuration = Number.isFinite(video.duration) ? video.duration : 0
    setDuration(nextDuration)
    const resume = valuesRef.current.seconds
    if (resume > 1 && nextDuration > 0 && resume < nextDuration - 1.5) {
      try {
        video.currentTime = resume
      } catch {
        /* ignore */
      }
      setCurrentTime(resume)
    }
    try {
      video.playbackRate = speed
    } catch {
      /* ignore */
    }
  }

  const onVideoTimeUpdate = () => {
    const video = videoRef.current
    if (!video) return
    const next = video.currentTime
    valuesRef.current.seconds = next
    setCurrentTime(next)
  }

  const onAudioMetadata = () => {
    const audio = audioRef.current
    if (!audio) return
    const resume = valuesRef.current.musicSeconds
    if (resume > 1 && (!Number.isFinite(audio.duration) || resume < audio.duration - 1)) {
      try {
        audio.currentTime = resume
      } catch {
        /* ignore */
      }
    }
  }

  const onAudioTimeUpdate = () => {
    const audio = audioRef.current
    if (audio) valuesRef.current.musicSeconds = audio.currentTime
  }

  const localDetail = currentEntry
    ? (localDetails[`${currentEntry.platform}:${currentEntry.workId}`] ??
      currentEntry.detail ??
      null)
    : null

  return (
    <div
      ref={rootRef}
      className={`player ${clean ? 'player-clean' : ''} ${
        controlsVisible ? '' : 'player-hud-hidden'
      }`}
      data-panel={!clean && !closingPanel && (track || sidePanel === 'playlist') ? sidePanel : undefined}
      onFocus={wakeControls}
      onPointerMove={wakeControls}
      onPointerDown={wakeControls}
      onWheel={wakeControls}
      onPointerLeave={() => {
        if (hudInteractive) armHudHide(400)
      }}
    >
      <div
        className="player-stage"
        onClick={() => {
          if (!track || loading || loadError) return
          setPlaying((value) => !value)
        }}
        onDoubleClick={() => toggleFullscreen()}
      >
        {track?.mediaType === 'gallery' && currentImageReady && currentImage?.url && !clean && (
          <img className="player-ambient" src={currentImage.url} alt="" draggable={false} />
        )}
        {loading ? (
          <div className="player-msg">
            <Loader2 size={26} className="spin" />
            <span>正在加载作品…</span>
          </div>
        ) : null}
        {loadError && !loading ? (
          <div className="player-msg">
            <AlertCircle size={26} />
            <span>{loadError}</span>
            <button
              className="player-pill"
              onClick={(event) => {
                event.stopPropagation()
                setReloadKey((value) => value + 1)
              }}
            >
              重试
            </button>
            <small>按 Esc 关闭播放器</small>
          </div>
        ) : null}
        {track && !loading && !loadError && track.mediaType === 'video' ? (
          track.videos[videoSourceIndex] ? (
            <video
              key={`video-${track.platform}-${track.workId}-${videoSourceIndex}`}
              ref={videoRef}
              className="stage-video"
              src={track.videos[videoSourceIndex]}
              poster={track.coverUrl ?? undefined}
              playsInline
              onLoadedMetadata={onVideoMetadata}
              onTimeUpdate={onVideoTimeUpdate}
              onEnded={handleEnded}
              onError={() => {
                if (videoSourceIndex + 1 < track.videos.length) {
                  setVideoSourceIndex((index) => index + 1)
                  return
                }
                setLoadError('视频播放失败，可能需要登录 / 验证，或作品链接已失效。')
              }}
            />
          ) : (
            <div className="player-msg">
              <AlertCircle size={26} />
              <span>没有可播放的视频地址。</span>
            </div>
          )
        ) : null}
        {track && !loading && !loadError && track.mediaType === 'gallery' ? (
          track.images.length ? (
            <div className="gallery-stage">
              {currentImage?.url && (
                <img
                  key={imageKey}
                  className={`gallery-image ${currentImageReady ? '' : 'is-hidden'}`}
                  src={currentImage.url}
                  alt=""
                  draggable={false}
                  onLoad={() => {
                    if (currentImage.url) preloadedRef.current.add(currentImage.url)
                    setLoadedImage(imageKey)
                  }}
                  onError={() => setFailedImage(imageKey)}
                />
              )}
              {currentImageLoading ? (
                <div className="player-msg gallery-image-msg">
                  <Loader2 size={24} className="spin" />
                  <span>正在加载图片…</span>
                </div>
              ) : null}
              {currentImageFailed ? (
                <div className="player-msg gallery-image-msg">
                  <AlertCircle size={24} />
                  <span>{currentImage?.url ? '图片加载失败，可能图片较大或链接已失效。' : '实况视频加载失败。'}</span>
                  <button
                    className="player-pill"
                    onClick={(event) => {
                      event.stopPropagation()
                      if (currentImage?.url) preloadedRef.current.delete(currentImage.url)
                      setFailedImage(null)
                      setImageReloadKey((value) => value + 1)
                      if (!currentEntry.accountId) setReloadKey((value) => value + 1)
                    }}
                  >
                    重试
                  </button>
                </div>
              ) : null}
              {currentImage?.liveUrl ? (
                <video
                  key={currentImage.url ? currentImage.liveUrl : imageKey}
                  ref={liveRef}
                  className="live-video"
                  src={currentImage.liveUrl}
                  playsInline
                  loop
                  muted
                  onLoadedData={() => {
                    if (!currentImage.url) setLoadedImage(imageKey)
                  }}
                  onError={() => {
                    if (!currentImage.url) setFailedImage(imageKey)
                    else if (liveRef.current) liveRef.current.style.display = 'none'
                  }}
                />
              ) : null}
            </div>
          ) : (
            <div className="player-msg">
              <AlertCircle size={26} />
              <span>没有可显示的图片。</span>
            </div>
          )
        ) : null}
        {track && track.mediaType === 'gallery' && track.music ? (
          <audio
            ref={audioRef}
            src={track.music}
            loop
            onLoadedMetadata={onAudioMetadata}
            onTimeUpdate={onAudioTimeUpdate}
          />
        ) : null}
      </div>

      {track?.mediaType === 'gallery' && track.images.length > 1 && (
        <div className="gallery-arrows" inert={clean}>
          <button
            className="icon-btn"
            title={hint('上一张', 'seekBack')}
            disabled={slideIndex === 0}
            onClick={() => setSlide(slideIndex - 1)}
          >
            <ChevronLeft size={24} />
          </button>
          <button
            className="icon-btn"
            title={hint('下一张', 'seekForward')}
            disabled={slideIndex >= track.images.length - 1}
            onClick={() => setSlide(slideIndex + 1)}
          >
            <ChevronRight size={24} />
          </button>
        </div>
      )}

      {track ? (
        <div className="player-top" inert={clean}>
          <div className="player-title-wrap">
            <div className="player-title ellipsis" title={track.title}>{track.title || '未命名作品'}</div>
            <div className="player-sub">
              <span className="player-author ellipsis" title={track.author}>@{track.author || '未知作者'}</span>
              <span>{platformLabel(track.platform)}</span>
              <span>{workTypeLabel(track.mediaType, track.isLive)}</span>
              {!track.accountId && <span>本地文件</span>}
              {track.publishedAt > 0 && <span className="player-date">{formatDate(track.publishedAt)}</span>}
            </div>
          </div>
          <div className="player-top-actions">
            {track.stats && (
              <div className="player-stats">
                <span title="喜欢"><Heart size={15} />{formatNumber(track.stats.likeCount)}</span>
                <span title="收藏"><Bookmark size={15} />{formatNumber(track.stats.collectCount)}</span>
              </div>
            )}
            {track.accountId && (
              <button
                className="icon-btn comment-toggle"
                aria-pressed={sidePanel === 'comments'}
                title={hint('评论', 'comments')}
                onClick={() => toggleSidePanel('comments')}
              >
                <MessageCircle size={18} />
                {track.stats && <span>{formatNumber(track.stats.commentCount)}</span>}
              </button>
            )}
            {currentEntry?.interaction &&
            currentEntry.accountId &&
            (currentEntry.platform === 'douyin' ||
              currentEntry.platform === 'xhs' ||
              (currentEntry.platform === 'pixiv' &&
                currentEntry.interaction === 'unfavorite')) &&
            !interactionDone.has(currentInteractionKey) ? (
              <button
                className="icon-btn"
                title={currentEntry.interaction === 'unlike' ? '取消喜欢' : '取消收藏'}
                onClick={() => {
                  const action = currentEntry.interaction
                  const accountId = currentEntry.accountId
                  if (!action || !accountId) return
                  setInteractConfirm({
                    action,
                    accountId,
                    workId: currentEntry.workId,
                    platform: currentEntry.platform,
                    title: currentEntry.title || track.title || '未命名作品',
                    key: currentInteractionKey
                  })
                }}
              >
                {currentEntry.interaction === 'unlike' ? (
                  <HeartOff size={16} />
                ) : (
                  <BookmarkX size={16} />
                )}
              </button>
            ) : null}
            <button
              className="icon-btn"
              aria-pressed={sidePanel === 'info'}
              title="作品信息"
              onClick={() => toggleSidePanel('info')}
            >
              <Info size={18} />
            </button>
          </div>
        </div>
      ) : null}

      {track && !loadError && (
        <div className="player-controls" inert={clean}>
          {track.mediaType === 'video' ? (
            <VideoTimeline duration={duration} currentTime={currentTime} onSeek={seekVideo} />
          ) : (
            <GalleryTimeline
              key={track.workId}
              count={track.images.length}
              index={slideIndex}
              advancing={playing && currentImageReady}
              onSeek={setSlide}
            />
          )}
          <div className="player-bottom-row">
            <div className="player-group player-sound">
              <button
                className="icon-btn"
                title={hint(muted ? '取消静音' : '静音', 'mute')}
                aria-pressed={muted}
                onClick={() => setMuted((value) => !value)}
              >
                {muted || volume === 0 ? <VolumeX size={19} /> : <Volume2 size={19} />}
              </button>
              <input
                className="player-range player-volume"
                type="range"
                aria-label="音量"
                min={0}
                max={1}
                step={0.05}
                value={volume}
                style={rangeFill(volume * 100)}
                onChange={(event) => {
                  const next = Number(event.target.value)
                  setVolume(next)
                  if (next > 0) setMuted(false)
                  queueVolumeSave(next)
                }}
                onPointerUp={(event) => {
                  event.currentTarget.blur()
                  flushVolumeSave()
                }}
                onKeyUp={flushVolumeSave}
                onBlur={flushVolumeSave}
                title={`音量 ${Math.round(volume * 100)}%`}
              />
              <span className="player-counter">
                {track.mediaType === 'video' ? (
                  <><b>{formatClock(currentTime)}</b> / {formatClock(duration)}</>
                ) : (
                  <><b>{currentImage ? slideIndex + 1 : 0}</b> / {track.images.length} 张</>
                )}
              </span>
            </div>
            <div className="player-group player-transport">
              <button className="icon-btn" title={hint('上一条', 'previous')} onClick={prevEntry}>
                <SkipBack size={19} fill="currentColor" />
              </button>
              <button
                className="icon-btn play-toggle"
                title={hint(playing ? '暂停' : '播放', 'playPause')}
                onClick={() => setPlaying((value) => !value)}
              >
                {playing ? <Pause size={21} fill="currentColor" /> : <Play size={21} fill="currentColor" />}
              </button>
              <button className="icon-btn" title={hint('下一条', 'next')} onClick={nextEntry}>
                <SkipForward size={19} fill="currentColor" />
              </button>
            </div>
            <div className="player-group player-options">
              <button className="player-speed" title="切换倍速" onClick={cycleSpeed}>
                {speed}×
              </button>
              <button
                className="icon-btn continuous-toggle"
                aria-pressed={continuous}
                title={hint(continuous ? '关闭连播' : '开启连播', 'continuous')}
                onClick={() => setContinuous((value) => !value)}
              >
                <Repeat size={18} /> <span>连播</span>
              </button>
              <button
                className="icon-btn"
                aria-pressed={sidePanel === 'playlist'}
                title={hint('播放列表', 'playlist')}
                onClick={() => toggleSidePanel('playlist')}
              >
                <ListVideo size={21} />
              </button>
              <button className="icon-btn" title={hint('清屏', 'clean')} onClick={() => setClean(true)}>
                <EyeOff size={18} />
              </button>
              <button
                className="icon-btn"
                title={hint(fullscreen ? '退出全屏' : '全屏', 'fullscreen')}
                onClick={toggleFullscreen}
              >
                {fullscreen ? <Minimize2 size={19} /> : <Maximize2 size={19} />}
              </button>
            </div>
          </div>
        </div>
      )}

      {clean && (
        <div className="player-clean-hint">
          清屏模式 · 按 {playback.shortcuts.clean === 'None' ? '' : keyLabel(playback.shortcuts.clean) + ' 或 '}Esc 退出
        </div>
      )}

      {sidePanel === 'playlist' ? (
        <aside className={`player-side${closingPanel === 'playlist' ? ' closing' : ''}`}>
          <div className="player-side-head">
            <span>播放列表 <small>{queuePending ? '加载中…' : `${cursor + 1} / ${order.length}`}</small></span>
            <div className="row-gap">
              <button
                className={`player-pill ${shuffleOn ? 'on' : ''}`}
                title="随机播放"
                disabled={queuePending}
                onClick={toggleShuffle}
              >
                <Shuffle size={13} /> 随机
              </button>
              <button className="icon-btn sm" title="关闭侧栏" onClick={closeSidePanel}>
                <X size={14} />
              </button>
            </div>
          </div>
          <div className="player-side-body" ref={sideBodyRef}>
            {order.length ? (
              order.map((entryIndex, position) => {
                const entry = entries[entryIndex]
                if (!entry) return null
                return (
                  <button
                    key={`${entry.platform}:${entry.workId}:${position}`}
                    ref={position === cursor ? currentItemRef : undefined}
                    className={`playlist-item ${position === cursor ? 'current' : ''}`}
                    aria-current={position === cursor ? 'true' : undefined}
                    title={entry.title}
                    onClick={() => goToPosition(position)}
                  >
                    <span className="playlist-position">
                      {position === cursor ? <Play size={13} fill="currentColor" /> : position + 1}
                    </span>
                    {entry.coverUrl ? (
                      <img className="playlist-thumb" src={entry.coverUrl} alt="" loading="lazy" />
                    ) : (
                      <div className="playlist-thumb">
                        <Play size={14} />
                      </div>
                    )}
                    <span className="t">
                      <span className="ellipsis">{entry.title || '未命名作品'}</span>
                      <span className="playlist-author ellipsis">
                        @{entry.author || '未知作者'}
                        {entry.local || entry.detail ? ' · 本地' : ''}
                      </span>
                    </span>
                  </button>
                )
              })
            ) : (
              <div className="playlist-empty">播放列表为空</div>
            )}
          </div>
        </aside>
      ) : null}

      {sidePanel === 'comments' && track?.accountId ? (
        <aside className={`player-side${closingPanel === 'comments' ? ' closing' : ''}`}>
          <div className="player-side-head">
            <span>评论 {track.stats && <small>{formatNumber(track.stats.commentCount)}</small>}</span>
            <button className="icon-btn sm" title="关闭侧栏" onClick={closeSidePanel}>
              <X size={14} />
            </button>
          </div>
          <CommentsPanel
            key={`${track.platform}:${track.accountId}:${track.workId}`}
            accountId={track.accountId}
            workId={track.workId}
          />
        </aside>
      ) : null}

      {sidePanel === 'info' && track ? (
        <aside className={`player-side${closingPanel === 'info' ? ' closing' : ''}`}>
          <div className="player-side-head">
            <span>作品信息</span>
            <button className="icon-btn sm" title="关闭侧栏" onClick={closeSidePanel}>
              <X size={14} />
            </button>
          </div>
          <div className="player-side-body player-info">
            <div className="info-title">{track.title || '未命名作品'}</div>
            {track.stats && (
              <dl className="info-stats">
                <div><dt>喜欢</dt><dd>{formatNumber(track.stats.likeCount)}</dd></div>
                <div><dt>评论</dt><dd>{formatNumber(track.stats.commentCount)}</dd></div>
                <div><dt>收藏</dt><dd>{formatNumber(track.stats.collectCount)}</dd></div>
                <div><dt>分享</dt><dd>{formatNumber(track.stats.shareCount)}</dd></div>
              </dl>
            )}
            <div className="info-block">
              <div className="info-row">
                <span>作者</span>
                <b>
                  @{track.author || '未知作者'}
                  {track.authorId ? <small>ID: {track.authorId}</small> : null}
                </b>
              </div>
              <div className="info-row">
                <span>平台 / 类型</span>
                <b>
                  {platformLabel(track.platform)} · {workTypeLabel(track.mediaType, track.isLive)}
                </b>
              </div>
              <div className="info-row">
                <span>作品 ID</span>
                <b className="mono">{track.workId}</b>
              </div>
              <div className="info-row">
                <span>发布时间</span>
                <b>{formatDate(track.publishedAt)}</b>
              </div>
              {track.durationMs ? (
                <div className="info-row">
                  <span>时长</span>
                  <b>{formatDuration(track.durationMs)}</b>
                </div>
              ) : null}
              {track.tags.length ? (
                <div className="info-row">
                  <span>标签</span>
                  <b>{track.tags.map((tag) => `#${tag}`).join(' ')}</b>
                </div>
              ) : null}
            </div>

            {localDetail ? (
              <>
                <div className="info-section-title">本地文件</div>
                <div className="info-block">
                  {localDetail.item.qualityLabel || localDetail.item.videoWidth ? (
                    <div className="info-row">
                      <span>视频画质</span>
                      <b>
                        {localDetail.item.qualityLabel ? `${localDetail.item.qualityLabel} · ` : ''}
                        {localDetail.item.videoWidth && localDetail.item.videoHeight
                          ? `${localDetail.item.videoWidth}×${localDetail.item.videoHeight}`
                          : ''}
                        {localDetail.item.videoFps ? ` · ${localDetail.item.videoFps} fps` : ''}
                        {localDetail.item.videoBitrate
                          ? ` · ${Math.round(localDetail.item.videoBitrate / 1000)} kbps`
                          : ''}
                        {localDetail.item.videoCodec ? ` · ${localDetail.item.videoCodec}` : ''}
                      </b>
                    </div>
                  ) : null}
                  <div className="info-row">
                    <span>下载状态</span>
                    <b>
                      {itemStatusLabel(localDetail.item.status)} · {localDetail.item.completedFiles}/
                      {localDetail.item.totalFiles} 文件 ·{' '}
                      <span className="nowrap">{formatBytes(localDetail.item.downloadedBytes)}</span>
                    </b>
                  </div>
                  {localDetail.item.completedAt ? (
                    <div className="info-row">
                      <span>下载时间</span>
                      <b>{formatDateTime(localDetail.item.completedAt)}</b>
                    </div>
                  ) : null}
                  {localDetail.item.errorReason ? (
                    <div className="info-row">
                      <span>错误</span>
                      <b className="dl-error">{localDetail.item.errorReason}</b>
                    </div>
                  ) : null}
                  {localDetail.item.dirPath ? (
                    <div className="info-row">
                      <span>保存目录</span>
                      <b className="info-path">{localDetail.item.dirPath}</b>
                    </div>
                  ) : null}
                </div>
                <div className="info-section-title">文件（{localDetail.files.length}）</div>
                <div className="info-files">
                  {localDetail.files.length ? (
                    localDetail.files.map((file) => (
                      <div className="info-file" key={file.id}>
                        <span className="info-file-kind">
                          {fileKindLabel(file.kind, file.indexNo)}
                        </span>
                        <span className="info-file-name ellipsis" title={file.fileName}>
                          {file.fileName}
                        </span>
                        <span className="muted">
                          {formatBytes(file.sizeBytes ?? file.downloadedBytes)}
                        </span>
                      </div>
                    ))
                  ) : (
                    <div className="muted">还没有文件记录。</div>
                  )}
                </div>
              </>
            ) : null}

            <div className="info-actions">
              <button
                className="player-pill"
                onClick={() => {
                  void call('copyWorkLink', { platform: track.platform, workId: track.workId })
                    .then(() => notify('作品链接已复制。', 'success'))
                    .catch((error) => notify(errorMessage(error), 'error'))
                }}
              >
                <Copy size={13} /> 复制作品链接
              </button>
              <button
                className="player-pill"
                disabled={!track.authorSecUid}
                title={
                  track.authorSecUid
                    ? '复制作者主页链接'
                    : '缺少作者主页标识：联网打开一次该作品或重新下载后即可复制'
                }
                onClick={() => {
                  if (!track.authorSecUid) return
                  void call('copyAuthorLink', {
                    platform: track.platform,
                    secUid: track.authorSecUid
                  })
                    .then(() => notify('作者主页链接已复制。', 'success'))
                    .catch((error) => notify(errorMessage(error), 'error'))
                }}
              >
                <UserRound size={13} /> 复制作者主页
              </button>
            </div>
          </div>
        </aside>
      ) : null}

      {interactConfirm ? (
        <Dialog
          variant="confirm"
          title={interactConfirm.action === 'unlike' ? '取消喜欢' : '取消收藏'}
          danger
          confirmLabel={interactConfirm.action === 'unlike' ? '取消喜欢' : '取消收藏'}
          busy={interacting}
          zIndex={110}
          onConfirm={() => void confirmInteraction()}
          onClose={() => setInteractConfirm(null)}
        >
          {interactConfirm.action === 'unlike'
            ? `将在${platformLabel(interactConfirm.platform)}中取消喜欢「${interactConfirm.title}」。本地只会从喜欢列表移除，不会删除已下载文件。`
            : `将在${platformLabel(interactConfirm.platform)}中取消收藏「${interactConfirm.title}」。本地会从收藏和所有收藏夹中移除，不会删除已下载文件。`}
        </Dialog>
      ) : null}
    </div>
  )
}
