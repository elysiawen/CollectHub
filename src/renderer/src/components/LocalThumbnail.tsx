import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { DownloadItemInfo } from '../../../shared/contracts'
import type { LocalCoverMode } from '../uiPrefs'
import { requestThumbnail, type CoverSize } from '../thumbnails/client'

function thumbnailWidth(img: HTMLImageElement): number {
  const pixels = img.clientWidth * window.devicePixelRatio
  return [256, 320, 384, 512].find((width) => width >= pixels) ?? 512
}

export function LocalThumbnail(props: {
  url: string
  libraryId: string
  updatedAt: number
  mediaType: DownloadItemInfo['mediaType']
  mode: LocalCoverMode
  fallback: ReactNode
}) {
  const { url, libraryId, updatedAt } = props
  const mode = props.mediaType === 'video' ? 'original' : props.mode
  const id = url.slice('collecthub://local/'.length)
  const source = `collecthub://ui/thumbnail/${libraryId}/${id}?v=${updatedAt}`
  return (
    <ThumbnailImage
      key={source + '#' + mode}
      source={source}
      originalUrl={url + '?library=' + libraryId}
      mode={mode}
      fallback={props.fallback}
    />
  )
}

function ThumbnailImage({ source, originalUrl, mode, fallback }: {
  source: string
  originalUrl: string
  mode: LocalCoverMode
  fallback: ReactNode
}) {
  const [failed, setFailed] = useState(false)
  const ref = useRef<HTMLImageElement>(null)

  useEffect(() => {
    const img = ref.current
    if (!img) return
    const root = img.closest('.page, .author-page')
    let disposed = false
    let visible = false
    let nearby = false
    let requested: CoverSize | undefined
    let displayed: CoverSize | undefined
    let objectUrl: string | undefined
    let request: ReturnType<typeof requestThumbnail> | undefined
    let timer: number | undefined

    const schedule = () => {
      if (disposed) return
      window.clearTimeout(timer)
      const width = mode === 'thumbnail' ? thumbnailWidth(img) : mode
      if (requested && (requested !== width || !nearby)) {
        request?.cancel()
        request = undefined
        requested = undefined
      }
      if (!nearby || displayed === width || requested === width) return
      // Skip rows crossed during a fling. Already displayed images stay mounted.
      timer = window.setTimeout(() => {
        requested = width
        request = requestThumbnail(source, width, visible, (image) => {
          requested = undefined
          request = undefined
          displayed = width
          if (objectUrl) URL.revokeObjectURL(objectUrl)
          objectUrl = image ? URL.createObjectURL(image) : undefined
          img.src = objectUrl ?? originalUrl
        })
      }, visible ? 20 : 125)
    }

    const viewport = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting
      request?.setVisible(visible)
      schedule()
    }, { root })
    const preload = new IntersectionObserver(([entry]) => {
      nearby = !!entry?.isIntersecting
      schedule()
    }, { root, rootMargin: '360px 0px' })
    const resize = mode === 'thumbnail' ? new ResizeObserver(schedule) : null
    viewport.observe(img)
    preload.observe(img)
    resize?.observe(img)
    if (resize) window.addEventListener('resize', schedule)
    return () => {
      disposed = true
      viewport.disconnect()
      preload.disconnect()
      resize?.disconnect()
      window.removeEventListener('resize', schedule)
      window.clearTimeout(timer)
      request?.cancel()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      img.removeAttribute('src')
    }
  }, [source, originalUrl, mode, failed])

  if (failed) return fallback
  return <img ref={ref} alt="" decoding="async" draggable={false} onError={() => setFailed(true)} />
}
