import type { DownloadContentPreferences } from '../../../shared/preferences'
import type {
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
  FolderSummary,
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
const boolOrNull = (value: unknown): boolean | null => {
  if (value === true || value === 1 || value === '1') return true
  if (value === false || value === 0 || value === '0') return false
  return null
}

const pixivHosts = ['pximg.net', 'pixiv.net', 'pixiv.org']
const pixivWorkIdPattern = /^\d{1,20}$/

/** Normalizes Pixiv media URLs to https and rejects non-Pixiv hosts. */
export function normalizePixivUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  let raw = value.trim()
  if (!raw || raw.length > 16_384) return null
  if (raw.startsWith('//')) raw = `https:${raw}`
  else if (/^http:\/\//i.test(raw)) raw = `https://${raw.slice(7)}`
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
    if (!pixivHosts.some((host) => url.hostname === host || url.hostname.endsWith('.' + host)))
      return null
    return url.href
  } catch {
    return null
  }
}

export function parsePixivAjaxResponse(status: number, url: string, bodyText: string): unknown {
  const loginRedirect = /^https:\/\/(?:accounts\.|www\.)?pixiv\.net\/login(?:[/?#]|$)/i.test(url)
  if (status === 401 || loginRedirect)
    throw new AppError('AUTH_REQUIRED', 'Pixiv 登录状态已失效，请打开 Pixiv 窗口重新登录。')
  if (status === 429)
    throw new AppError('UPSTREAM_RISK_CONTROL', 'Pixiv 请求过于频繁，请稍后重试。')
  if (status >= 500)
    throw new AppError('NETWORK_ERROR', 'Pixiv 服务暂时无法访问，请稍后重试。')

  let json: unknown
  try {
    json = JSON.parse(bodyText)
  } catch {
    if (/challenge|captcha/i.test(url) || /challenge|captcha/i.test(bodyText.slice(0, 4000)))
      throw new AppError(
        'VERIFICATION_REQUIRED',
        'Pixiv 要求人工验证，请打开 Pixiv 窗口完成后继续。'
      )
  }
  if (status >= 400) {
    if (object(json).error === true) parsePixivEnvelope(json)
    throw new AppError('API_REJECTED', `Pixiv 请求失败（HTTP ${status}），请稍后重试。`)
  }
  if (json == null) throw new AppError('INVALID_RESPONSE', 'Pixiv 接口没有返回有效数据。')
  return json
}

export function parsePixivEnvelope(json: unknown): Obj {
  if (!json || typeof json !== 'object' || Array.isArray(json))
    throw new AppError('INVALID_RESPONSE', 'Pixiv 接口没有返回有效数据。')
  const root = json as Obj
  if (root.error === true) {
    const message = text(root.message)
    if (/未登录|请(?:先|重新)?登录|登录(?:状态)?已失效|ログイン|\blog ?in\b|unauthorized|\b401\b/i.test(message))
      throw new AppError(
        'AUTH_REQUIRED',
        'Pixiv 登录状态已失效，请打开 Pixiv 窗口重新登录。',
        'envelope.auth'
      )
    if (/captcha|验证/i.test(message))
      throw new AppError(
        'VERIFICATION_REQUIRED',
        'Pixiv 要求人工验证，请在 Pixiv 窗口完成后继续。',
        'envelope.verification'
      )
    if (/频繁|too many|rate|429|限制/i.test(message))
      throw new AppError(
        'UPSTREAM_RISK_CONTROL',
        'Pixiv 暂时限制了当前接口的读取，请稍后重试。',
        'envelope.risk'
      )
    if (/不正确|不正な|invalid request/i.test(message))
      throw new AppError('API_REJECTED', 'Pixiv 拒绝了这次请求，请稍后重试。', 'envelope.invalid_request')
    if (/見つかりません|見つからない|not found|无法找到您请求的页面|不存在|削除|已删除|非表示/i.test(message))
      throw new AppError('WORK_UNAVAILABLE', 'Pixiv 作品不存在或已不可访问。')
    throw new AppError('API_REJECTED', 'Pixiv 拒绝了这次请求，请检查登录状态或稍后重试。')
  }
  if (!root.body || typeof root.body !== 'object')
    throw new AppError('INVALID_RESPONSE', 'Pixiv 接口缺少必要的数据字段。')
  return root.body as Obj
}

function tryEnvelopeBody(json: unknown): unknown | null {
  if (!json) return null
  try {
    return parsePixivEnvelope(json)
  } catch {
    return null
  }
}

/** Pixiv date strings may be ISO with timezone or "YYYY-MM-DD HH:mm" in JST. */
export function parsePixivDate(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const seconds = value > 100_000_000_000 ? value / 1000 : value
    return Math.floor(seconds)
  }
  const raw = text(value).trim()
  if (!raw) return 0
  let iso = raw
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/.test(raw)) {
    iso = `${raw.replace(' ', 'T')}${raw.length === 16 ? ':00' : ''}+09:00`
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(raw)) {
    iso = `${raw}${raw.length === 16 ? ':00' : ''}+09:00`
  }
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms) || ms <= 0) return 0
  const seconds = Math.floor(ms / 1000)
  return seconds > 0 && seconds < 32_503_680_000 ? seconds : 0
}

export interface PixivWorkUrls {
  original: string | null
  regular: string | null
  small: string | null
  thumb: string | null
}

function parseUrls(raw: unknown): PixivWorkUrls {
  const urls = object(raw)
  return {
    original: normalizePixivUrl(urls.original),
    regular: normalizePixivUrl(urls.regular ?? urls.small ?? urls.thumb),
    small: normalizePixivUrl(urls.small ?? urls.regular),
    thumb: normalizePixivUrl(urls.thumb ?? urls.small)
  }
}

function coverFromUrls(urls: PixivWorkUrls): string | null {
  const candidates = [urls.regular, urls.small, urls.thumb, urls.original]
  return candidates.find((url) => !!url) ?? null
}

function imageFromUrls(urls: PixivWorkUrls): string | null {
  const original = urls.original
  if (original && !/\.zip(?:$|\?)/i.test(original)) return original
  return coverFromUrls(urls)
}

function parseTags(raw: unknown): string[] {
  const container = object(raw)
  const list = Array.isArray(container.tags)
    ? container.tags
    : Array.isArray(raw)
      ? (raw as unknown[])
      : []
  const tags: string[] = []
  for (const entry of list) {
    const tag =
      typeof entry === 'string' ? entry.trim() : text(object(entry).tag).trim()
    const clean = tag.slice(0, 100)
    if (clean && !tags.includes(clean)) tags.push(clean)
  }
  return tags
}

function parseType(value: unknown): 0 | 1 | 2 {
  const type = Math.round(finite(value, 0))
  return type === 1 ? 1 : type === 2 ? 2 : 0
}

export function parsePixivListWork(rawWork: unknown, platform = 'pixiv'): Work {
  const raw = object(rawWork)
  const id = text(raw.id ?? raw.illustId ?? raw.illust_id)
  if (!pixivWorkIdPattern.test(id))
    throw new AppError('INVALID_RESPONSE', 'Pixiv 列表存在无效的作品标识。')
  const userId = text(raw.userId ?? raw.user_id ?? object(raw.user).id)
  const userName =
    text(raw.userName ?? raw.user_name ?? object(raw.user).name).trim() || 'Pixiv 画师'
  const coverUrl =
    normalizePixivUrl(raw.url ?? raw.coverUrl ?? raw.thumbnailUrl ?? object(raw.urls).regular) ??
    null
  return {
    platform,
    id,
    title: text(raw.title ?? raw.illustTitle).slice(0, 20_000),
    author: userName.slice(0, 500),
    authorId: userId.slice(0, 200),
    authorSecUid: userId ? userId.slice(0, 200) : null,
    publishedAt: parsePixivDate(raw.createDate ?? raw.publishDate ?? raw.updateDate),
    coverUrl,
    mediaType: 'gallery',
    isLive: false,
    durationMs: null
  }
}

export interface PixivBookmarksPage {
  items: Work[]
  total: number
  received: number
}

export function parsePixivBookmarksPage(
  json: unknown,
  platform = 'pixiv'
): PixivBookmarksPage {
  const body = parsePixivEnvelope(json)
  const works = Array.isArray(body.works) ? body.works : []
  const items: Work[] = []
  const seen = new Set<string>()
  for (const raw of works) {
    try {
      const work = parsePixivListWork(raw, platform)
      if (seen.has(work.id)) continue
      seen.add(work.id)
      items.push(work)
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'INVALID_RESPONSE') throw error
    }
  }
  return { items, total: count(body.total), received: works.length }
}

export interface PixivBookmarkCursor {
  showOffset: number
  hideOffset: number
  showTotal: number | null
  hideTotal: number | null
}

export function parsePixivCursor(cursor: string): PixivBookmarkCursor {
  if (cursor === '0')
    return { showOffset: 0, hideOffset: 0, showTotal: null, hideTotal: null }
  const match = /^p(\d{1,9}):(\d{1,9}):(\d{1,9}):(\d{1,9})$/.exec(cursor)
  if (!match)
    throw new AppError('INVALID_RESPONSE', 'Pixiv 收藏分页游标无效。', 'cursor.invalid')
  return {
    showOffset: Number(match[1]),
    hideOffset: Number(match[2]),
    showTotal: Number(match[3]),
    hideTotal: Number(match[4])
  }
}

export function encodePixivCursor(state: {
  showOffset: number
  hideOffset: number
  showTotal: number
  hideTotal: number
}): string {
  return `p${state.showOffset}:${state.hideOffset}:${state.showTotal}:${state.hideTotal}`
}

export function encodePixivTagFolderId(tag: string): string {
  return `tag_${Buffer.from(tag, 'utf8').toString('base64url')}`
}

export function decodePixivTagFolderId(id: string): string | null {
  if (!id.startsWith('tag_')) return null
  try {
    return Buffer.from(id.slice(4), 'base64url').toString('utf8')
  } catch {
    return null
  }
}

export function parsePixivBookmarkTags(json: unknown): FolderSummary[] {
  const body = parsePixivEnvelope(json)
  const groups = [body.public, body.private]
  const merged = new Map<string, number>()
  for (const group of groups) {
    if (!Array.isArray(group)) continue
    for (const rowRaw of group) {
      const row = object(rowRaw)
      const tag = text(row.tag).trim()
      if (!tag) continue
      const key = tag.slice(0, 100)
      merged.set(key, (merged.get(key) ?? 0) + count(row.cnt ?? row.count))
    }
  }
  return [...merged.entries()].map(([tag, cnt]) => ({
    id: encodePixivTagFolderId(tag),
    title: tag,
    remoteCount: cnt,
    coverUrl: null
  }))
}

export interface PixivIllustPage {
  url: string
  width: number | null
  height: number | null
}

export interface PixivUgoira {
  originalSrc: string | null
  src: string | null
  mimeType: string | null
  frames: number
}

export interface PixivIllust {
  id: string
  title: string
  description: string
  illustType: 0 | 1 | 2
  publishedAt: number
  user: { id: string; nickname: string; avatarUrl: string | null }
  urls: PixivWorkUrls
  coverUrl: string | null
  width: number | null
  height: number | null
  pageCount: number
  tags: string[]
  stats: WorkStats
  bookmarked: boolean | null
  bookmarkId: string | null
  pages: PixivIllustPage[]
  ugoira: PixivUgoira | null
  sourceUrl: string
}

function parsePages(
  detail: Obj,
  urls: PixivWorkUrls,
  pagesBody: unknown,
  ugoira: PixivUgoira | null
): PixivIllustPage[] {
  if (ugoira) return []
  const pages: PixivIllustPage[] = []
  if (Array.isArray(pagesBody)) {
    for (const rowRaw of pagesBody) {
      const row = object(rowRaw)
      const rowUrls = parseUrls(row.urls)
      const url = normalizePixivUrl(rowUrls.original ?? rowUrls.regular)
      if (!url) continue
      pages.push({
        url,
        width: Math.round(finite(row.width, 0)) || null,
        height: Math.round(finite(row.height, 0)) || null
      })
    }
  }
  if (pages.length) return pages
  const pageCount = Math.max(1, count(detail.pageCount) || 1)
  const original = imageFromUrls(urls)
  if (!original) return []
  if (pageCount === 1) {
    return [
      {
        url: original,
        width: Math.round(finite(detail.width, 0)) || null,
        height: Math.round(finite(detail.height, 0)) || null
      }
    ]
  }
  for (let index = 0; index < pageCount; index += 1) {
    const candidate = original.replace(/_p\d+(?=\.[A-Za-z0-9]+(?:\?|$))/, `_p${index}`)
    pages.push({
      url: index === 0 ? original : candidate,
      width: index === 0 ? Math.round(finite(detail.width, 0)) || null : null,
      height: index === 0 ? Math.round(finite(detail.height, 0)) || null : null
    })
  }
  return pages
}

function parseUgoira(raw: unknown): PixivUgoira | null {
  if (!raw) return null
  const body = object(raw)
  const originalSrc = normalizePixivUrl(body.originalSrc)
  const src = normalizePixivUrl(body.src)
  if (!originalSrc && !src) return null
  return {
    originalSrc,
    src,
    mimeType: text(body.mime_type ?? body.mimeType) || null,
    frames: Array.isArray(body.frames) ? body.frames.length : 0
  }
}

export function parsePixivIllust(
  detailJson: unknown,
  pagesJson: unknown,
  ugoiraJson: unknown,
  workId?: string
): PixivIllust {
  const raw = parsePixivEnvelope(detailJson)
  const id = text(raw.illustId ?? raw.id)
  if (!pixivWorkIdPattern.test(id))
    throw new AppError('INVALID_RESPONSE', 'Pixiv 返回了无效的作品标识。', 'payload.id')
  if (workId && id !== workId)
    throw new AppError('UPSTREAM_CHANGED', 'Pixiv 作品详情与请求目标不一致。', 'payload.target_mismatch')
  const illustType = parseType(raw.illustType)
  const urls = parseUrls(raw.urls)
  const coverUrl = coverFromUrls(urls)
  const ugoira =
    illustType === 2 ? parseUgoira(tryEnvelopeBody(ugoiraJson)) : null
  const pagesBody = illustType === 2 ? null : tryEnvelopeBody(pagesJson)
  const tags = parseTags(raw.tags)
  const userId = text(raw.userId ?? raw.user_id)
  const nickname = text(raw.userName ?? raw.user_name).trim() || 'Pixiv 画师'
  const bookmarkData = object(raw.bookmarkData)
  const bookmarkId =
    typeof bookmarkData.id === 'string'
      ? bookmarkData.id.trim()
      : typeof bookmarkData.id === 'number' &&
          Number.isSafeInteger(bookmarkData.id) &&
          bookmarkData.id > 0
        ? String(bookmarkData.id)
        : ''
  const validBookmarkId = /^[1-9]\d{0,29}$/.test(bookmarkId) ? bookmarkId : null
  const explicitBookmarked = boolOrNull(raw.isBookmarked)
  const bookmarked =
    explicitBookmarked !== null ? explicitBookmarked : validBookmarkId ? true : null
  return {
    id,
    title: text(raw.illustTitle ?? raw.title).slice(0, 20_000),
    description: text(raw.description ?? raw.illustComment).slice(0, 20_000),
    illustType,
    publishedAt: parsePixivDate(raw.createDate ?? raw.uploadDate ?? raw.updateDate),
    user: {
      id: userId.slice(0, 200),
      nickname: nickname.slice(0, 500),
      avatarUrl: null
    },
    urls,
    coverUrl,
    width: Math.round(finite(raw.width, 0)) || null,
    height: Math.round(finite(raw.height, 0)) || null,
    pageCount: Math.max(1, count(raw.pageCount) || (illustType === 2 ? 1 : 0)),
    tags,
    stats: {
      likeCount: count(raw.likeCount),
      commentCount: count(raw.commentCount),
      collectCount: count(raw.bookmarkCount),
      shareCount: 0
    },
    bookmarked,
    bookmarkId: validBookmarkId,
    pages: parsePages(raw, urls, pagesBody, ugoira),
    ugoira,
    sourceUrl: `https://www.pixiv.net/artworks/${id}`
  }
}

export function workFromPixivIllust(illust: PixivIllust, platform = 'pixiv'): Work {
  return {
    platform,
    id: illust.id,
    title: illust.title,
    author: illust.user.nickname,
    authorId: illust.user.id,
    authorSecUid: illust.user.id || null,
    publishedAt: illust.publishedAt,
    coverUrl: illust.coverUrl,
    mediaType: 'gallery',
    isLive: false,
    durationMs: null
  }
}

export function buildPixivMedia(illust: PixivIllust, platform = 'pixiv'): MediaDetail {
  const images = illust.pages
    .map((page) => ({ url: page.url, liveUrl: null }))
    .filter((image) => !!image.url)
  if (!images.length) {
    const fallback = imageFromUrls(illust.urls)
    if (fallback) images.push({ url: fallback, liveUrl: null })
  }
  return {
    work: workFromPixivIllust(illust, platform),
    liked: null,
    collected: illust.bookmarked,
    videos: [],
    images,
    music: null,
    tags: illust.tags,
    stats: illust.stats,
    progress: null
  }
}

function pad(index: number): string {
  return String(index).padStart(2, '0')
}

function imageMeta(url: string): { ext: string; mime: string } {
  let pathname = ''
  try {
    pathname = new URL(url).pathname
  } catch {
    pathname = url
  }
  const match = /\.([A-Za-z0-9]+)$/.exec(pathname)
  const ext = (match?.[1] ?? '').toLowerCase()
  if (ext === 'png') return { ext: 'png', mime: 'image/png' }
  if (ext === 'webp') return { ext: 'webp', mime: 'image/webp' }
  if (ext === 'gif') return { ext: 'gif', mime: 'image/gif' }
  if (ext === 'avif') return { ext: 'avif', mime: 'image/avif' }
  if (ext === 'jpg' || ext === 'jpeg') return { ext: ext === 'jpeg' ? 'jpeg' : 'jpg', mime: 'image/jpeg' }
  return { ext: 'jpg', mime: 'image/jpeg' }
}

export function buildPixivDownloadPlan(
  illust: PixivIllust,
  workId: string,
  prefs: DownloadContentPreferences,
  platform = 'pixiv'
): DownloadPlan {
  const files: PlannedFile[] = []
  const dirPath = workRelativeDir(platform, illust.user.id, workId)

  if (illust.illustType === 2) {
    if (!prefs.video)
      throw new AppError('DOWNLOAD_EMPTY', '下载内容设置中未勾选视频，无法下载该动图作品。')
    const zipUrl = illust.ugoira ? (illust.ugoira.originalSrc ?? illust.ugoira.src) : null
    if (!zipUrl) throw new AppError('DOWNLOAD_EMPTY', '未能解析到动图原始压缩包地址。')
    files.push({
      kind: 'archive',
      indexNo: 0,
      baseName: 'ugoira',
      defaultExt: 'zip',
      url: zipUrl,
      mimeType: 'application/zip',
      sizeBytes: null,
      width: illust.width,
      height: illust.height
    })
  } else if (prefs.images) {
    illust.pages.forEach((page, index) => {
      const position = index + 1
      const meta = imageMeta(page.url)
      files.push({
        kind: 'image',
        indexNo: position,
        baseName: `image_${pad(position)}`,
        defaultExt: meta.ext,
        url: page.url,
        mimeType: meta.mime,
        sizeBytes: null,
        width: page.width,
        height: page.height
      })
    })
  }

  if (prefs.cover && illust.illustType === 2) {
    const coverUrl = imageFromUrls(illust.urls) ?? illust.coverUrl
    if (coverUrl) {
      const meta = imageMeta(coverUrl)
      files.push({
        kind: 'cover',
        indexNo: 0,
        baseName: 'cover',
        defaultExt: meta.ext,
        url: coverUrl,
        mimeType: meta.mime,
        sizeBytes: null,
        width: illust.width,
        height: illust.height
      })
    }
  }
  if (!files.length)
    throw new AppError('DOWNLOAD_EMPTY', '没有可下载的文件，请检查下载内容设置。')

  const videoInfo: DownloadPlanMeta['video'] = null
  return {
    platform,
    workId,
    meta: {
      title: illust.title,
      author: illust.user.nickname,
      authorId: illust.user.id,
      authorSecUid: illust.user.id || null,
      publishedAt: illust.publishedAt,
      coverUrl: illust.coverUrl,
      mediaType: 'gallery',
      isLive: false,
      durationMs: null,
      stats: illust.stats,
      sourceUrl: illust.sourceUrl,
      tags: illust.tags,
      dirPath,
      video: videoInfo
    },
    files
  }
}

export function parsePixivIdentity(raw: unknown): PlatformIdentity {
  const data = object(raw)
  const userId = text(data.userId)
  if (data.loggedIn !== true || !pixivWorkIdPattern.test(userId))
    throw new AppError(
      'AUTH_REQUIRED',
      '尚未取得 Pixiv 登录身份，请在 Pixiv 窗口完成登录后重新核验。',
      'payload.identity'
    )
  return {
    remoteId: userId,
    nickname: text(data.nickname).trim().slice(0, 100) || 'Pixiv 用户',
    avatarUrl: normalizePixivUrl(data.avatar)
  }
}

function findPixivBackground(root: unknown): string | null {
  const seen = new Set<object>()
  const queue: { value: unknown; depth: number }[] = [{ value: root, depth: 0 }]
  while (queue.length) {
    const entry = queue.shift()!
    if (!entry.value || typeof entry.value !== 'object' || entry.depth > 4 || seen.has(entry.value))
      continue
    seen.add(entry.value)
    for (const [key, raw] of Object.entries(entry.value as Record<string, unknown>)) {
      if (/avatar|profile_image|profileImage|imageBig|^image$/i.test(key)) continue
      const url = normalizePixivUrl(raw)
      if (url && /background|cover|banner|header/i.test(key)) return url
      if (raw && typeof raw === 'object') {
        if (/background|cover|banner|header/i.test(key)) {
          const nested = raw as Record<string, unknown>
          const nestedUrl =
            normalizePixivUrl(nested.url) ??
            normalizePixivUrl(nested.image) ??
            normalizePixivUrl(nested.imageUrl)
          if (nestedUrl) return nestedUrl
        }
        if (entry.depth < 4) queue.push({ value: raw, depth: entry.depth + 1 })
      }
    }
  }
  return null
}

export function parsePixivAuthorProfile(json: unknown, _authorId: string): AuthorProfileResult {
  const body = parsePixivEnvelope(json)
  const nickname = text(body.name).trim().slice(0, 100)
  if (!nickname)
    throw new AppError('INVALID_RESPONSE', 'Pixiv 未返回有效的作者资料。')
  const optionalNumber = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null
  const signature = text(body.comment).trim()
  const avatarUrl =
    normalizePixivUrl(body.imageBig) ??
    normalizePixivUrl(body.image) ??
    normalizePixivUrl(body.profileImageUrl)
  const bannerUrl = findPixivBackground(body)
  const location = text(body.location ?? body.region).trim()
  return {
    nickname,
    avatarUrl,
    bannerUrl,
    signature: signature ? signature.slice(0, 500) : null,
    followerCount: optionalNumber(body.followerCount ?? body.followers),
    followingCount: optionalNumber(body.following ?? body.followingCount),
    likeCount: null,
    workCount: optionalNumber(body.illustCount ?? body.workCount),
    location: location ? location.slice(0, 100) : null,
    verified: null
  }
}

function parseCommentRows(
  rows: unknown[],
  workId: string | null,
  commentIdPrefix = ''
): WorkComment[] {
  const items: WorkComment[] = []
  for (const rowRaw of rows) {
    const row = object(rowRaw)
    const cidRaw = text(row.id ?? row.commentId)
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(cidRaw)) continue
    const cid = commentIdPrefix ? `${commentIdPrefix}:${cidRaw}` : cidRaw
    const textValue = text(row.comment ?? row.text)
    const stamp = text(row.stampId)
    const content = textValue.trim() || (stamp ? `[表情 ${stamp}]` : '')
    if (!content) continue
    const user = object(row.user)
    const author =
      text(row.userName ?? user.name ?? row.pixivId ?? user.account).trim() || 'Pixiv 用户'
    const avatarUrl = normalizePixivUrl(row.img ?? row.profileImageUrl ?? user.profileImageUrl ?? user.avatar)
    const replyCount = count(row.replyCount ?? row.repliesCount ?? row.totalReplies)
    if (workId && row.illustId != null && String(row.illustId) !== workId) continue
    items.push({
      id: cid.slice(0, 64),
      text: content.slice(0, 4000),
      author: author.slice(0, 100),
      avatarUrl,
      attachments: [],
      publishedAt: parsePixivDate(row.commentDate ?? row.date ?? row.createDate) || null,
      likes: count(row.likeCount ?? row.likes),
      replies: replyCount || (row.hasReplies === true ? null : 0)
    })
  }
  return items
}

export function parsePixivCommentRoots(
  json: unknown,
  workId: string,
  offset: number,
  limit = 20
): CommentPage {
  const body = parsePixivEnvelope(json)
  const rows = Array.isArray(body.comments) ? body.comments : []
  const items = parseCommentRows(rows, workId)
  const hasNext = body.hasNext === true
  const nextCursor = hasNext && rows.length ? String(offset + limit) : null
  return { items, nextCursor }
}

export function parsePixivCommentReplies(json: unknown, page: number): CommentPage {
  const body = parsePixivEnvelope(json)
  const rows = Array.isArray(body.comments) ? body.comments : []
  const items = parseCommentRows(rows, null)
  const hasNext = body.hasNext === true && rows.length > 0
  return { items, nextCursor: hasNext ? String(page + 1) : null }
}
