import { useEffect, useRef } from 'react'
import { requestThumbnail } from '../thumbnails/client'

export function LocalThumbnail(props: {
  url: string
  libraryId: string
  updatedAt: number
  onError: () => void
}) {
  const { url, libraryId, updatedAt } = props
  const ref = useRef<HTMLImageElement>(null)

  useEffect(() => {
    const img = ref.current!
    const root = img.closest('.page, .author-page')
    const id = url.slice('collecthub://local/'.length)
    const source = `collecthub://ui/thumbnail/${libraryId}/${id}?v=${updatedAt}`
    let disposed = false
    let visible = false
    let nearby = false
    let requested = 0
    let displayed = 0
    let objectUrl: string | undefined
    let cancel: (() => void) | undefined
    let timer: number | undefined

    const schedule = () => {
      if (disposed) return
      window.clearTimeout(timer)
      const pixels = img.clientWidth * window.devicePixelRatio
      const width = [256, 320, 384, 512].find((size) => size >= pixels) ?? 512
      if (requested && (requested !== width || !nearby)) {
        cancel?.()
        requested = 0
      }
      if (!nearby || displayed === width || requested === width) return
      // Skip rows crossed during a fling. Already displayed images stay mounted.
      timer = window.setTimeout(() => {
        requested = width
        cancel = requestThumbnail(source, width, visible, (image) => {
          requested = 0
          displayed = width
          if (objectUrl) URL.revokeObjectURL(objectUrl)
          objectUrl = image ? URL.createObjectURL(image) : undefined
          img.src = objectUrl ?? url + '?library=' + libraryId
        })
      }, visible ? 20 : 125)
    }

    const viewport = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting
      schedule()
    }, { root })
    const preload = new IntersectionObserver(([entry]) => {
      nearby = !!entry?.isIntersecting
      schedule()
    }, { root, rootMargin: '360px 0px' })
    const resize = new ResizeObserver(schedule)
    viewport.observe(img)
    preload.observe(img)
    resize.observe(img)
    window.addEventListener('resize', schedule)
    return () => {
      disposed = true
      viewport.disconnect()
      preload.disconnect()
      resize.disconnect()
      window.removeEventListener('resize', schedule)
      window.clearTimeout(timer)
      cancel?.()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      img.removeAttribute('src')
    }
  }, [url, libraryId, updatedAt])

  return <img ref={ref} alt="" decoding="async" draggable={false} onError={props.onError} />
}
