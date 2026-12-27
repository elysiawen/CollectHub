import { last, urls } from './urls'

type Obj = Record<string, any>

const object = (value: unknown): Obj =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : {}
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const finite = (value: unknown, fallback = 0): number => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

export interface VideoCandidate {
  url: string
  width: number
  height: number
  fps: number
  bitrate: number
  dataSize: number
  gearName: string
  codec: string
}

export function videoCodec(rateRaw: unknown): string {
  const rate = object(rateRaw)
  const gear = text(rate.gear_name).toLowerCase()
  if (
    rate.is_bytevc1 === 1 ||
    rate.is_h265 === 1 ||
    rate.is_hevc === 1 ||
    /bytevc1|h\.?265|hevc/.test(gear)
  )
    return 'H.265'
  if (/h\.?264|avc/.test(gear) || rate.is_bytevc1 === 0 || rate.is_h265 === 0) return 'H.264'
  return 'unknown'
}

function rank(candidate: VideoCandidate): [number, number, number, number] {
  return [Math.max(candidate.width, candidate.height), candidate.fps, candidate.bitrate, candidate.dataSize]
}

function compareRank(a: VideoCandidate, b: VideoCandidate): number {
  const left = rank(a)
  const right = rank(b)
  for (let index = 0; index < left.length; index += 1) {
    const diff = left[index]! - right[index]!
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * Highest-quality video stream, mirroring DouK-Downloader's rule:
 * largest edge -> FPS -> bitrate -> file size. Codec is not restricted.
 */
export function pickBestVideo(videoRaw: unknown): VideoCandidate | null {
  const video = object(videoRaw)
  const candidates: VideoCandidate[] = []
  for (const raw of Array.isArray(video.bit_rate) ? video.bit_rate : []) {
    const rate = object(raw)
    const playAddr = object(rate.play_addr)
    const url = last(playAddr.url_list)
    if (!url) continue
    const width = finite(playAddr.width, finite(rate.width))
    const height = finite(playAddr.height, finite(rate.height))
    if (width <= 0 || height <= 0) continue
    candidates.push({
      url,
      width: Math.round(width),
      height: Math.round(height),
      fps: finite(rate.FPS, finite(rate.fps)),
      bitrate: finite(rate.bit_rate, finite(rate.bitrate)),
      dataSize: finite(playAddr.data_size, finite(rate.data_size)),
      gearName: text(rate.gear_name),
      codec: videoCodec(rate)
    })
  }
  candidates.sort(compareRank)
  if (candidates.length) return candidates[candidates.length - 1]!

  const fallbackSource =
    object(video.play_addr).url_list != null
      ? object(video.play_addr)
      : object(video.play_addr_h264).url_list != null
        ? object(video.play_addr_h264)
        : object(video.download_addr)
  const url = last(fallbackSource.url_list)
  if (!url) return null
  return {
    url,
    width: Math.round(finite(fallbackSource.width)),
    height: Math.round(finite(fallbackSource.height)),
    fps: 0,
    bitrate: 0,
    dataSize: finite(fallbackSource.data_size),
    gearName: '',
    codec: 'unknown'
  }
}

export function originalQualityUrl(uri: string): string {
  return `https://www.douyin.com/aweme/v1/play/?video_id=${encodeURIComponent(uri)}&ratio=default`
}

/** Images: DouK-Downloader's IMAGE_INDEX = -1, the last url is the original quality. */
export function pickBestImageUrl(imageRaw: unknown): string | null {
  const image = object(imageRaw)
  return last(image.url_list) ?? last(image.download_url_list)
}

/** Music: DouK-Downloader's MUSIC_INDEX = -1. */
export function pickBestMusicUrl(musicRaw: unknown): string | null {
  const music = object(musicRaw)
  return (
    last(object(music.play_url).url_list) ??
    last(music.url_list) ??
    last(object(object(music.matched_pgc_sound).play_url).url_list)
  )
}

export function pickCoverUrl(detailRaw: unknown): string | null {
  const detail = object(detailRaw)
  const video = object(detail.video)
  const images = Array.isArray(detail.images) ? detail.images : []
  return (
    last(video.cover?.url_list) ??
    last(video.origin_cover?.url_list) ??
    last(object(images[0]).url_list) ??
    null
  )
}

export function safeImageList(imageRaw: unknown): string[] {
  const image = object(imageRaw)
  return urls(image.url_list)
}
