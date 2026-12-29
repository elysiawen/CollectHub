import type { DownloadContentPreferences } from '../../../shared/preferences'
import type {
  CommentMediaSource,
  CommentPage,
  MediaDetail,
  Work,
  WorkComment,
  WorkStats
} from '../../../shared/contracts'
import { AppError } from '../../errors'
import { workRelativeDir } from '../../../shared/libraryPaths'
import type {
  AuthorProfileResult,
  DownloadPlan,
  DownloadPlanMeta,
  PlatformIdentity,
  PlannedFile
} from '../types'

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
const count = (value: unknown): number => {
  const parsed = finite(value, 0)
  return parsed > 0 ? Math.round(parsed) : 0
}
/** XHS returns aggregation strings like "10+"; convert them to a plain number. */
const xhsCount = (value: unknown): number => {
  if (typeof value === 'string' && /^[1-9]\d*\+$/.test(value)) {
    const parsed = Number.parseInt(value, 10)
    if (Number.isFinite(parsed)) return parsed
  }
  return count(value)
}
const boolOrNull = (value: unknown): boolean | null => {
  if (value === true || value === 1 || value === '1') return true
  if (value === false || value === 0 || value === '0') return false
  return null
}
const firstArray = (...values: unknown[]): unknown[] => {
  for (const value of values) if (Array.isArray(value)) return value
  return []
}

const xhsHosts = ['xhscdn.com', 'xhscdn.net', 'xiaohongshu.com']

/** Normalizes XHS media URLs to https and rejects non-XHS hosts. */
export function normalizeXhsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  let raw = value.trim()
  if (!raw || raw.length > 16_384) return null
  if (raw.startsWith('//')) raw = `https:${raw}`
  else if (/^http:\/\//i.test(raw)) raw = `https://${raw.slice(7)}`
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
    if (!xhsHosts.some((host) => url.hostname === host || url.hostname.endsWith('.' + host)))
      return null
    return url.href
  } catch {
    return null
  }
}

/** Same rule as XHS-Downloader: take the path after the 5th slash, before "!" or "?". */
export function xhsImageToken(url: string | null): string {
  if (!url) return ''
  const clean = url.split('?')[0] ?? url
  const parts = clean.split('/')
  const joined = (parts.length > 5 ? parts.slice(5).join('/') : parts[parts.length - 1] ?? '')
    .split('!')[0]
    ?.trim()
  return joined ?? ''
}

function parseTimeSeconds(value: unknown): number {
  const raw = finite(value, 0)
  if (raw <= 0) return 0
  const seconds = raw > 100_000_000_000 ? raw / 1000 : raw
  const rounded = Math.floor(seconds)
  return rounded > 0 && rounded < 32_503_680_000 ? rounded : 0
}

/** XHS note ids start with 8 hex digits containing the creation timestamp (seconds). */
export function xhsTimeFromNoteId(id: string): number {
  if (!/^[0-9a-fA-F]{24}$/.test(id)) return 0
  const seconds = Number.parseInt(id.slice(0, 8), 16)
  if (!Number.isFinite(seconds)) return 0
  const upper = Math.floor(Date.now() / 1000) + 86_400 * 366
  return seconds >= 1_356_998_400 && seconds <= upper ? seconds : 0
}

export interface XhsImage {
  token: string
  displayUrl: string | null
  originalUrl: string | null
  exportUrl: string | null
  width: number | null
  height: number | null
  live: boolean
  liveUrl: string | null
}

export interface XhsVideoStream {
  url: string
  width: number
  height: number
  bitrate: number
  size: number
  format: string
}

export interface XhsNote {
  id: string
  title: string
  desc: string
  type: string
  publishedAt: number
  user: { id: string; nickname: string; avatarUrl: string | null }
  mediaType: 'video' | 'gallery'
  isLive: boolean
  durationMs: number | null
  coverUrl: string | null
  images: XhsImage[]
  videoOriginKey: string | null
  streams: XhsVideoStream[]
  tags: string[]
  stats: WorkStats
  xsecToken: string | null
  liked: boolean | null
  collected: boolean | null
  sourceUrl: string
}

function extractLiveUrl(item: Obj): string | null {
  const stream = object(item.stream)
  for (const key of Object.keys(stream)) {
    const list = Array.isArray(stream[key]) ? (stream[key] as unknown[]) : []
    const first = object(list[0])
    const backups = firstArray(first.backupUrls, first.backup_urls)
    const url =
      normalizeXhsUrl(backups[0]) ??
      normalizeXhsUrl(first.masterUrl) ??
      normalizeXhsUrl(first.master_url)
    if (url) return url
  }
  return null
}

function parseImages(raw: Obj): XhsImage[] {
  const list = firstArray(raw.imageList, raw.image_list, raw.images)
  const images: XhsImage[] = []
  for (const itemRaw of list) {
    const item = object(itemRaw)
    const urlDefault = normalizeXhsUrl(
      item.urlDefault ?? item.url_default ?? (typeof item.url === 'string' ? item.url : null)
    )
    const urlPre = normalizeXhsUrl(item.urlPre ?? item.url_pre)
    const fileId = text(item.fileId ?? item.file_id ?? item.traceId ?? item.trace_id ?? '')
    const token = fileId || xhsImageToken(urlDefault) || xhsImageToken(urlPre)
    const originalUrl = token ? normalizeXhsUrl(`https://sns-img-bd.xhscdn.com/${token}`) : null
    const exportUrl = token
      ? normalizeXhsUrl(`https://ci.xiaohongshu.com/${token}?imageView2/format/jpeg`)
      : null
    const liveUrl = extractLiveUrl(item)
    const width = Math.round(finite(item.width, 0))
    const height = Math.round(finite(item.height, 0))
    images.push({
      token,
      displayUrl: urlDefault ?? urlPre ?? originalUrl,
      originalUrl,
      exportUrl,
      width: width > 0 ? width : null,
      height: height > 0 ? height : null,
      live: item.livePhoto === true || item.live_photo === true,
      liveUrl
    })
  }
  return images
}

function parseStreams(video: Obj): XhsVideoStream[] {
  const streamObj = object(object(video.media).stream ?? video.stream)
  const streams: XhsVideoStream[] = []
  const seen = new Set<string>()
  for (const key of Object.keys(streamObj)) {
    const entries = Array.isArray(streamObj[key]) ? (streamObj[key] as unknown[]) : []
    for (const entryRaw of entries) {
      const entry = object(entryRaw)
      const backups = firstArray(entry.backupUrls, entry.backup_urls)
      const url =
        normalizeXhsUrl(backups[0]) ??
        normalizeXhsUrl(entry.masterUrl) ??
        normalizeXhsUrl(entry.master_url)
      if (!url || seen.has(url)) continue
      seen.add(url)
      streams.push({
        url,
        width: Math.round(finite(entry.width, 0)),
        height: Math.round(finite(entry.height, 0)),
        bitrate: Math.round(finite(entry.videoBitrate ?? entry.video_bitrate ?? entry.bitrate, 0)),
        size: Math.round(finite(entry.size ?? entry.dataSize ?? entry.data_size, 0)),
        format: text(entry.format)
      })
    }
  }
  return streams
}

const workIdPattern = /^[A-Za-z0-9_-]{6,64}$/

export function parseXhsNote(rawNote: unknown, workId?: string): XhsNote {
  const raw = object(rawNote)
  const id = text(raw.noteId ?? raw.note_id ?? raw.id)
  if (!workIdPattern.test(id))
    throw new AppError('INVALID_RESPONSE', '小红书返回了无效的作品标识。', 'payload.id')
  if (workId && id !== workId)
    throw new AppError('UPSTREAM_CHANGED', '作品详情与请求目标不一致。', 'payload.target_mismatch')
  const desc = text(raw.desc ?? raw.description)
  const title = text(raw.title).trim().slice(0, 20_000) || desc.trim().slice(0, 20_000)
  const type = text(raw.type)
  const images = parseImages(raw)
  const video = object(raw.video)
  const consumer = object(video.consumer)
  const originKeyRaw = text(consumer.originVideoKey ?? consumer.origin_video_key)
  const videoOriginKey = originKeyRaw ? originKeyRaw.replace(/^\/+/, '') : null
  const streams = parseStreams(video)
  const mediaType: XhsNote['mediaType'] =
    type === 'video' || (type !== 'normal' && !images.length) ? 'video' : 'gallery'
  const user = object(raw.user ?? raw.userInfo)
  const userId = text(user.userId ?? user.user_id ?? user.id)
  const nickname =
    text(user.nickname ?? user.nickName ?? user.nick_name ?? user.userName).trim() || '小红书用户'
  const avatarUrl = normalizeXhsUrl(
    user.avatar ?? user.images ?? user.imageb ?? user.image ?? user.avatarUrl
  )
  const interact = object(raw.interactInfo ?? raw.interact_info)
  const tagList = firstArray(raw.tagList, raw.tag_list, raw.tags)
  const tags: string[] = []
  for (const tagRaw of tagList) {
    const tag =
      typeof tagRaw === 'string' ? tagRaw.trim() : text(object(tagRaw).name ?? object(tagRaw).tag).trim()
    const clean = tag.slice(0, 100)
    if (clean && !tags.includes(clean)) tags.push(clean)
  }
  const stats: WorkStats = {
    likeCount: count(interact.likedCount ?? interact.liked_count ?? raw.likedCount),
    commentCount: count(interact.commentCount ?? interact.comment_count ?? raw.commentCount),
    collectCount: count(interact.collectedCount ?? interact.collected_count ?? raw.collectCount),
    shareCount: count(interact.shareCount ?? interact.share_count ?? raw.shareCount)
  }
  return {
    id,
    title,
    desc,
    type,
    publishedAt:
      parseTimeSeconds(raw.time ?? raw.publishTime ?? raw.publish_time) || xhsTimeFromNoteId(id),
    user: { id: userId.slice(0, 200), nickname: nickname.slice(0, 500), avatarUrl },
    mediaType,
    isLive: mediaType === 'gallery' && images.some((image) => image.live || !!image.liveUrl),
    durationMs: null,
    coverUrl: images[0]?.displayUrl ?? null,
    images,
    videoOriginKey,
    streams,
    tags,
    stats,
    xsecToken: text(raw.xsecToken ?? raw.xsec_token) || null,
    liked: boolOrNull(interact.liked ?? raw.liked),
    collected: boolOrNull(interact.collected ?? interact.collect ?? raw.collected),
    sourceUrl: `https://www.xiaohongshu.com/explore/${id}`
  }
}

export function workFromXhsNote(note: XhsNote, platform = 'xhs'): Work {
  return {
    platform,
    id: note.id,
    title: note.title,
    author: note.user.nickname,
    authorId: note.user.id,
    authorSecUid: note.user.id || null,
    publishedAt: note.publishedAt,
    coverUrl: note.coverUrl,
    mediaType: note.mediaType,
    isLive: note.isLive,
    durationMs: note.durationMs,
    ...(note.xsecToken ? { xsecToken: note.xsecToken } : {})
  }
}

export interface XhsVideoPick {
  url: string
  original: boolean
  width: number | null
  height: number | null
  bitrate: number | null
  size: number | null
  format: string | null
}

function compareStream(a: XhsVideoStream, b: XhsVideoStream): number {
  return a.height - b.height || a.bitrate - b.bitrate || a.size - b.size
}

/** XHS-Downloader's rule: originVideoKey first, otherwise the highest-resolution stream. */
export function pickXhsVideo(note: XhsNote): XhsVideoPick | null {
  const sorted = [...note.streams].sort(compareStream)
  const best = sorted.length ? sorted[sorted.length - 1]! : null
  if (note.videoOriginKey) {
    const url = normalizeXhsUrl(`https://sns-video-bd.xhscdn.com/${note.videoOriginKey}`)
    if (url)
      return {
        url,
        original: true,
        width: best?.width || null,
        height: best?.height || null,
        bitrate: best?.bitrate || null,
        size: best?.size || null,
        format: best?.format || null
      }
  }
  if (!best) return null
  return {
    url: best.url,
    original: false,
    width: best.width || null,
    height: best.height || null,
    bitrate: best.bitrate || null,
    size: best.size || null,
    format: best.format || null
  }
}

function qualityLabelFor(pick: XhsVideoPick): string {
  if (pick.original) return '原画'
  const shortEdge =
    pick.width && pick.height ? Math.min(pick.width, pick.height) : pick.height ?? pick.width ?? 0
  return shortEdge > 0 ? `${shortEdge}p` : '默认'
}

export function buildXhsMedia(note: XhsNote, platform = 'xhs'): MediaDetail {
  const videos: string[] = []
  if (note.mediaType === 'video') {
    const seen = new Set<string>()
    const best = pickXhsVideo(note)
    if (best) {
      seen.add(best.url)
      videos.push(best.url)
    }
    const sorted = [...note.streams].sort(compareStream).reverse()
    for (const stream of sorted) {
      if (seen.has(stream.url)) continue
      seen.add(stream.url)
      videos.push(stream.url)
      if (videos.length >= 12) break
    }
  }
  const images =
    note.mediaType === 'gallery'
      ? note.images
          .map((image) => ({
            url: image.exportUrl ?? image.originalUrl ?? image.displayUrl ?? '',
            liveUrl: image.liveUrl
          }))
          .filter((image) => !!image.url)
      : []
  return {
    work: workFromXhsNote(note, platform),
    liked: note.liked,
    collected: note.collected,
    videos,
    images,
    music: null,
    tags: note.tags,
    stats: note.stats,
    progress: null
  }
}

function pad(index: number): string {
  return String(index).padStart(2, '0')
}

export function buildXhsDownloadPlan(
  note: XhsNote,
  workId: string,
  prefs: DownloadContentPreferences,
  platform = 'xhs'
): DownloadPlan {
  const files: PlannedFile[] = []
  const dirPath = workRelativeDir(platform, note.user.id, workId)
  let videoInfo: DownloadPlanMeta['video'] = null

  if (note.mediaType === 'video') {
    if (!prefs.video)
      throw new AppError('DOWNLOAD_EMPTY', '下载内容设置中未勾选视频，无法下载该视频作品。')
    const pick = pickXhsVideo(note)
    if (!pick) throw new AppError('DOWNLOAD_EMPTY', '未能解析到可下载的视频地址。')
    videoInfo = {
      width: pick.width,
      height: pick.height,
      fps: null,
      bitrate: pick.bitrate,
      codec: null,
      qualityLabel: qualityLabelFor(pick)
    }
    files.push({
      kind: 'video',
      indexNo: 0,
      baseName: 'video',
      defaultExt: 'mp4',
      url: pick.url,
      mimeType: 'video/mp4',
      sizeBytes: pick.size || null,
      width: pick.width,
      height: pick.height
    })
  } else {
    note.images.forEach((image, index) => {
      const position = index + 1
      if (prefs.images && (image.originalUrl ?? image.displayUrl)) {
        files.push({
          kind: 'image',
          indexNo: position,
          baseName: `image_${pad(position)}`,
          defaultExt: 'jpg',
          url: (image.originalUrl ?? image.displayUrl)!,
          mimeType: 'image/jpeg',
          sizeBytes: null,
          width: image.width,
          height: image.height
        })
      }
      if (prefs.liveVideos && image.liveUrl) {
        files.push({
          kind: 'live',
          indexNo: position,
          baseName: `live_${pad(position)}`,
          defaultExt: 'mp4',
          url: image.liveUrl,
          mimeType: 'video/mp4',
          sizeBytes: null,
          width: image.width,
          height: image.height
        })
      }
    })
  }

  if (prefs.cover && note.mediaType === 'video') {
    const cover = note.images[0]
    const coverUrl = cover?.originalUrl ?? cover?.displayUrl ?? note.coverUrl
    if (coverUrl)
      files.push({
        kind: 'cover',
        indexNo: 0,
        baseName: 'cover',
        defaultExt: 'jpg',
        url: coverUrl,
        mimeType: 'image/jpeg',
        sizeBytes: null,
        width: cover?.width ?? null,
        height: cover?.height ?? null
      })
  }
  if (!files.length)
    throw new AppError('DOWNLOAD_EMPTY', '没有可下载的文件，请检查下载内容设置。')

  return {
    platform,
    workId,
    meta: {
      title: note.title,
      author: note.user.nickname,
      authorId: note.user.id,
      authorSecUid: note.user.id || null,
      publishedAt: note.publishedAt,
      coverUrl: note.coverUrl,
      mediaType: note.mediaType,
      isLive: note.isLive,
      durationMs: note.durationMs,
      stats: note.stats,
      sourceUrl: note.sourceUrl,
      tags: note.tags,
      dirPath,
      video: videoInfo
    },
    files
  }
}

function extractXhsState(html: string): Obj | null {
  if (!html) return null
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((match) =>
    (match[1] ?? '').trim()
  )
  let source = ''
  for (let index = scripts.length - 1; index >= 0; index -= 1) {
    const script = scripts[index]!
    if (script.startsWith('window.__INITIAL_STATE__')) {
      source = script
      break
    }
  }
  if (!source) return null
  let cleaned = source.replace(/^window\.__INITIAL_STATE__\s*=\s*/, '')
  cleaned = cleaned.replace(/;\s*$/, '')
  cleaned = cleaned
    .replace(/new Map\(\[\]\)/g, '[]')
    .replace(/new Set\(\[\]\)/g, '[]')
    .replace(/:undefined\b/g, ':null')
  try {
    const parsed = JSON.parse(cleaned)
    return object(parsed)
  } catch {
    return null
  }
}

function findHtmlNote(state: Obj, workId: string): Obj | null {
  const detailMap = object(object(state.note).noteDetailMap)
  const keys = Object.keys(detailMap)
  if (keys.length) {
    const direct = object(object(detailMap[workId]).note)
    if (Object.keys(direct).length) return direct
    for (const key of keys) {
      const note = object(object(detailMap[key]).note)
      if (
        text(note.noteId ?? note.note_id ?? note.id) === workId &&
        Object.keys(note).length
      )
        return note
    }
    const lastKey = keys[keys.length - 1]!
    const lastNote = object(object(detailMap[lastKey]).note)
    if (Object.keys(lastNote).length) return lastNote
    const entry = object(detailMap[lastKey])
    if (Object.keys(entry).length) return entry
  }
  const phoneRoot = object(state.noteData)
  const phone = object(object(phoneRoot.data).noteData)
  if (Object.keys(phone).length) return phone
  const alt = object(phoneRoot.data)
  if (Object.keys(alt).length) return alt
  return null
}

export function parseXhsNoteHtml(
  html: string,
  workId: string
): { note: XhsNote | null; loggedIn: boolean | null } {
  const state = extractXhsState(html)
  if (!state) return { note: null, loggedIn: null }
  const user = object(state.user)
  const loggedIn = typeof user.loggedIn === 'boolean' ? user.loggedIn : null
  const raw = findHtmlNote(state, workId)
  if (!raw) return { note: null, loggedIn }
  return { note: parseXhsNote(raw, workId), loggedIn }
}

export function parseXhsIdentity(raw: unknown): PlatformIdentity {
  const data = object(raw)
  if (data.loggedIn !== true)
    throw new AppError(
      'AUTH_REQUIRED',
      '尚未取得登录身份，请在小红书窗口完成登录后重新核验。',
      'payload.identity'
    )
  const userId = text(data.userId)
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(userId))
    throw new AppError(
      'AUTH_REQUIRED',
      '尚未取得登录身份，请在小红书窗口完成登录后重新核验。',
      'payload.identity'
    )
  return {
    remoteId: userId,
    nickname: text(data.nickname).trim().slice(0, 100) || '小红书用户',
    avatarUrl: normalizeXhsUrl(data.imageb || data.images)
  }
}

export function parseXhsAuthorProfile(raw: unknown): AuthorProfileResult {
  const data = object(raw)
  if (data.found !== true)
    throw new AppError('INVALID_RESPONSE', '小红书未返回有效的作者资料。')
  const optionalCount = (value: unknown): number | null => {
    if (value == null || value === '') return null
    if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value) : null
    if (typeof value !== 'string') return null
    const trimmed = value.trim().replace(/\+$/, '')
    if (!trimmed) return null
    const match = /^(\d+(?:\.\d+)?)\s*(万|亿|w|k|m)?$/i.exec(trimmed)
    if (!match) return null
    const base = Number(match[1])
    if (!Number.isFinite(base)) return null
    const unit = (match[2] || '').toLowerCase()
    const multiplier =
      unit === '万' || unit === 'w'
        ? 10_000
        : unit === '亿'
          ? 100_000_000
          : unit === 'k'
            ? 1_000
            : unit === 'm'
              ? 1_000_000
              : 1
    return Math.round(base * multiplier)
  }
  const signature = text(data.desc).trim()
  const location = text(data.location).trim()
  return {
    nickname: text(data.nickname).trim().slice(0, 100),
    avatarUrl: normalizeXhsUrl(data.avatar),
    bannerUrl: normalizeXhsUrl(data.banner),
    signature: signature ? signature.slice(0, 500) : null,
    followerCount: optionalCount(data.fans),
    followingCount: optionalCount(data.follows),
    likeCount: optionalCount(data.interaction),
    workCount: null,
    location: location ? location.slice(0, 100) : null,
    verified: null
  }
}

function assertXhsEnvelope(json: unknown, requireData: boolean): Obj {
  if (!json || typeof json !== 'object' || Array.isArray(json))
    throw new AppError('INVALID_RESPONSE', '小红书接口没有返回有效数据。')
  const root = json as Obj
  if (!('success' in root) && !('code' in root))
    throw new AppError('INVALID_RESPONSE', '小红书接口响应格式异常。')
  const code = root.code
  const ok = root.success !== false && (code === undefined || code === 0 || code === '0')
  if (!ok) {
    const message = text(root.msg ?? root.message)
    const numericCode = finite(code, 0)
    if (numericCode === -100 || /登录/.test(message))
      throw new AppError('AUTH_REQUIRED', '小红书登录状态已失效，请打开小红书窗口重新登录。', 'envelope.auth')
    if (/验证|captcha/i.test(message))
      throw new AppError(
        'VERIFICATION_REQUIRED',
        '平台要求人工验证，请在小红书窗口完成后继续。',
        'envelope.verification'
      )
    if ([300011, 300012, 461, 401, 403].includes(numericCode) || /异常|频繁|风控|限制/.test(message))
      throw new AppError(
        'UPSTREAM_RISK_CONTROL',
        '小红书暂时限制了当前操作，请稍候或检查小红书窗口。',
        'envelope.risk_code'
      )
    throw new AppError(
      'API_REJECTED',
      '小红书拒绝了这次请求，请检查登录状态或稍后重试。',
      'envelope.rejected'
    )
  }
  if (
    requireData &&
    (!root.data || typeof root.data !== 'object' || Array.isArray(root.data))
  )
    throw new AppError('INVALID_RESPONSE', '小红书接口缺少必要的数据字段。')
  return object(root.data)
}

function assertXhsApi(json: unknown): Obj {
  return assertXhsEnvelope(json, true)
}

export function parseXhsWriteResult(json: unknown): void {
  assertXhsEnvelope(json, false)
}

function parseHasMore(value: unknown): boolean {
  if (value === true || value === 1 || value === '1') return true
  if (value === false || value === 0 || value === '0') return false
  throw new AppError('INVALID_RESPONSE', '接口未提供可信的分页结束标记。')
}

function parseListWork(rawNote: unknown, platform: string): Work {
  const raw = object(rawNote)
  const id = text(raw.note_id ?? raw.noteId ?? raw.id)
  if (!workIdPattern.test(id))
    throw new AppError('INVALID_RESPONSE', '小红书列表存在无效的作品标识。')
  const type = text(raw.type)
  const cover = object(raw.cover)
  const infoList = firstArray(cover.info_list, cover.infoList)
  const infoFirst = infoList[0]
  const coverUrl =
    normalizeXhsUrl(
      typeof raw.cover === 'string'
        ? raw.cover
        : cover.url_default ??
            cover.urlDefault ??
            cover.url_pre ??
            cover.urlPre ??
            cover.url ??
            (typeof infoFirst === 'string' ? infoFirst : object(infoFirst).url)
    ) ?? null
  const user = object(raw.user ?? raw.userInfo ?? raw.author)
  const authorId = text(user.user_id ?? user.userId ?? user.id)
  const title = text(raw.display_title ?? raw.displayTitle ?? raw.title ?? raw.desc)
  return {
    platform,
    id,
    title: title.slice(0, 20_000),
    author: text(user.nickname ?? user.nickName ?? user.nick_name ?? user.userName).slice(0, 500) || '小红书用户',
    authorId: authorId.slice(0, 200),
    authorSecUid: authorId ? authorId.slice(0, 200) : null,
    publishedAt:
      parseTimeSeconds(raw.time ?? raw.publishTime ?? raw.publish_time) || xhsTimeFromNoteId(id),
    coverUrl,
    mediaType: type === 'video' ? 'video' : 'gallery',
    isLive: false,
    durationMs: null,
    ...(text(raw.xsec_token ?? raw.xsecToken)
      ? { xsecToken: text(raw.xsec_token ?? raw.xsecToken) }
      : {})
  }
}

export interface XhsListPageResult {
  items: Work[]
  cursor: string
  hasMore: boolean
}

export interface XhsListSnapshot {
  entries: Array<{ id?: string; note?: unknown }>
  cursor?: string | null
  hasMore?: boolean | null
}

export function findXhsSearchToken(snapshot: unknown, workId: string): string | null {
  const seen = new Set<unknown>()
  const tokenOf = (value: unknown): string | null => {
    const entry = object(value)
    const token = text(entry.token ?? entry.xsecToken ?? entry.xsec_token).trim()
    return token && token.length <= 4096 ? token : null
  }
  const visit = (value: unknown, depth: number): string | null => {
    if (!value || typeof value !== 'object' || depth > 12 || seen.has(value)) return null
    seen.add(value)
    if (Array.isArray(value)) {
      for (const child of value) {
        const found = visit(child, depth + 1)
        if (found) return found
      }
      return null
    }
    const entry = value as Obj
    const id = text(entry.id ?? entry.noteId ?? entry.note_id ?? entry.noteID)
    if (id === workId) {
      const token =
        tokenOf(entry) ??
        tokenOf(entry.noteCard) ??
        tokenOf(entry.note_card) ??
        tokenOf(entry.note)
      if (token) return token
    }
    for (const key of ['entries', 'items', 'notes', 'feeds', 'data', 'search']) {
      if (key in entry) {
        const found = visit(entry[key], depth + 1)
        if (found) return found
      }
    }
    for (const child of Object.values(entry)) {
      const found = visit(child, depth + 1)
      if (found) return found
    }
    return null
  }
  return visit(snapshot, 0)
}

/** Converts the notes already rendered by the profile page (SSR / prefetched) into a list page. */
export function parseXhsSnapshot(
  snapshot: XhsListSnapshot,
  platform = 'xhs'
): XhsListPageResult {
  const entries = Array.isArray(snapshot.entries) ? snapshot.entries : []
  const items: Work[] = []
  const seen = new Set<string>()
  for (const entryRaw of entries) {
    const entry = object(entryRaw)
    const noteRaw = entry.note ?? entry.noteCard
    try {
      const item = parseListWork(noteRaw, platform)
      if (seen.has(item.id)) continue
      seen.add(item.id)
      items.push(item)
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'INVALID_RESPONSE') throw error
    }
  }
  if (snapshot.hasMore === false || !items.length)
    return { items, cursor: '0', hasMore: false }
  const lastId = items[items.length - 1]!.id
  const cursor = workIdPattern.test(lastId) ? lastId : text(snapshot.cursor)
  if (!cursor)
    throw new AppError('INVALID_RESPONSE', '小红书列表缺少有效的分页游标，已保留断点。')
  return { items, cursor, hasMore: true }
}

export function parseXhsListPage(
  json: unknown,
  kind: 'likes' | 'favorites',
  requestAnchor: string,
  platform = 'xhs'
): XhsListPageResult {
  const data = assertXhsApi(json)
  const notes = Array.isArray(data.notes)
    ? data.notes
    : Array.isArray(data.items)
      ? data.items
      : null
  if (!notes)
    throw new AppError(
      kind === 'likes' ? 'INVALID_RESPONSE' : 'UPSTREAM_CHANGED',
      '小红书接口缺少有效的作品列表，进度未推进。'
    )
  const hasMore = parseHasMore(data.has_more)
  const cursorRaw = text(data.cursor ?? data.next_cursor ?? data.nextCursor)
  const anchor = requestAnchor === '0' ? '' : requestAnchor
  if (hasMore && (!cursorRaw || cursorRaw === anchor))
    throw new AppError('CURSOR_STALLED', '小红书列表分页没有推进，请重试。')
  const items: Work[] = []
  for (const note of notes) {
    try {
      items.push(parseListWork(note, platform))
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'INVALID_RESPONSE') throw error
    }
  }
  if (hasMore && !items.length)
    throw new AppError('EMPTY_PAGE', '平台返回空列表但仍标记更多，无法确认末尾，已保留断点。')
  return { items, cursor: hasMore ? cursorRaw : '0', hasMore }
}

function commentAttachments(row: Obj): CommentMediaSource[][] {
  const pictures = firstArray(row.pictures, row.images, row.image_list, row.imageList)
  const groups: CommentMediaSource[][] = []
  for (const picture of pictures.slice(0, 9)) {
    const url =
      typeof picture === 'string'
        ? normalizeXhsUrl(picture)
        : normalizeXhsUrl(
            object(picture).url_default ??
              object(picture).urlDefault ??
              object(picture).url_pre ??
              object(picture).urlPre ??
              object(picture).url ??
              object(picture).originUrl ??
              object(firstArray(object(picture).info_list, object(picture).infoList)[0]).url
          )
    if (url) groups.push([{ url, type: 'image' }])
  }
  return groups
}

function parseXhsCommentItem(rowRaw: unknown, workId: string): WorkComment | null {
  const row = object(rowRaw)
  const cid = text(row.id ?? row.comment_id ?? row.cid)
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(cid)) return null
  const noteId = row.note_id ?? row.noteId
  if (noteId != null && String(noteId) !== workId)
    throw new AppError('INVALID_RESPONSE', '评论与当前作品不一致，请重试。', 'payload.target_mismatch')
  const user = object(row.user_info ?? row.userInfo ?? row.user)
  const created = finite(row.create_time ?? row.createTime, 0)
  const publishedAt = created > 0 ? parseTimeSeconds(created) : null
  return {
    id: cid,
    text: text(row.content ?? row.text).slice(0, 4000),
    author: text(user.nickname ?? user.nick_name ?? user.nickName).slice(0, 100) || '小红书用户',
    avatarUrl: normalizeXhsUrl(user.image ?? user.avatar ?? user.images),
    attachments: commentAttachments(row),
    publishedAt,
    likes: xhsCount(row.like_count ?? row.likedCount),
    replies: Math.max(
      xhsCount(row.sub_comment_count ?? row.subCommentCount),
      firstArray(row.sub_comments, row.subComments).length
    )
  }
}

/** An empty cursor starts the native reply list. Only null means the preview is complete. */
export function parseXhsCommentReplies(
  json: unknown,
  workId: string,
  commentId: string
): CommentPage | null {
  const data = assertXhsApi(json)
  const rows = Array.isArray(data.comments) ? data.comments : []
  for (const rowRaw of rows) {
    const row = object(rowRaw)
    if ((row.id ?? row.comment_id ?? row.cid) !== commentId) continue
    const root = parseXhsCommentItem(row, workId)
    if (!root) return null
    const subs = firstArray(row.sub_comments, row.subComments)
    const items = new Map<string, WorkComment>()
    for (const subRaw of subs) {
      const item = parseXhsCommentItem(subRaw, workId)
      if (item) items.set(item.id, { ...item, replies: 0 })
    }
    const more =
      (root.replies ?? 0) > items.size ||
      boolOrNull(row.sub_comment_has_more ?? row.subCommentHasMore) === true
    const nextCursor = more ? text(row.sub_comment_cursor ?? row.subCommentCursor) : null
    return { items: [...items.values()], nextCursor }
  }
  return null
}

export function parseXhsCommentPage(
  json: unknown,
  workId: string,
  requestedCursor: string,
  commentId?: string
): CommentPage {
  const data = assertXhsApi(json)
  const hasMore = parseHasMore(data.has_more ?? data.hasMore)
  const rows = data.comments === null && !hasMore ? [] : data.comments
  if (!Array.isArray(rows))
    throw new AppError('INVALID_RESPONSE', '小红书未返回有效的评论列表，请稍后重试。', 'payload.schema')
  const anchor = requestedCursor === '0' ? '' : requestedCursor
  const items = new Map<string, WorkComment>()
  for (const rowRaw of rows) {
    const row = object(rowRaw)
    const rootId = row.root_comment_id ?? row.rootCommentId
    if (commentId && rootId && rootId !== commentId)
      throw new AppError('INVALID_RESPONSE', '回复与当前评论不一致，请重试。', 'payload.target_mismatch')
    const item = parseXhsCommentItem(rowRaw, workId)
    if (!item) continue
    items.set(item.id, commentId ? { ...item, replies: 0 } : item)
  }
  if (rows.length && !items.size)
    throw new AppError('INVALID_RESPONSE', '小红书未返回有效的评论列表，请稍后重试。', 'payload.schema')
  if (hasMore && !items.size)
    throw new AppError('INVALID_RESPONSE', '小红书未返回有效的评论列表，请稍后重试。', 'payload.schema')
  const nextRaw = text(data.cursor ?? data.next_cursor ?? data.nextCursor)
  if (hasMore && !nextRaw)
    throw new AppError('INVALID_RESPONSE', '小红书评论分页缺少游标，请稍后重试。', 'payload.cursor')
  const nextCursor = hasMore ? nextRaw : null
  if (nextCursor && nextCursor === anchor)
    throw new AppError('CURSOR_STALLED', '评论分页没有推进，请重试。')
  return { items: [...items.values()], nextCursor }
}
