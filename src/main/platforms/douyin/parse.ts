import JSONbigFactory from 'json-bigint'
import type {
  CommentMediaSource,
  CommentPage,
  MediaDetail,
  MediaImageSource,
  Work,
  WorkComment,
  WorkStats
} from '../../../shared/contracts'
import type { AuthorProfileResult } from '../types'
import { AppError } from '../../errors'
import {
  assertBusinessResponse,
  assertDetailResponse,
  collectionRead,
  contentRead,
  type ResponseContext
} from './response-policy'
import { pickBestMusicUrl } from './quality'
import { first, last, safeMediaUrl, urls } from './urls'

export { safeMediaUrl }

const JSONbig = JSONbigFactory({ storeAsString: true, protoAction: 'error', constructorAction: 'error' })
type Obj = Record<string, any>

function pageCursor(value: unknown, hasMore: boolean, collection = false): string {
  let cursor: string
  try {
    cursor = numericId(value ?? (hasMore ? undefined : '0'))
  } catch (error) {
    if (!collection) throw error
    throw new AppError('UPSTREAM_CHANGED', '收藏接口缺少有效分页游标，已保留断点。')
  }
  if (hasMore && /^0+$/.test(cursor))
    throw new AppError(
      collection ? 'UPSTREAM_CHANGED' : 'INVALID_RESPONSE',
      '仍有更多内容但分页游标已归零，已保留断点。'
    )
  return cursor
}

function object(value: unknown): Obj {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function numericId(value: unknown): string {
  const id =
    typeof value === 'string'
      ? value
      : typeof value === 'number' && Number.isSafeInteger(value)
        ? String(value)
        : ''
  if (!/^\d{1,30}$/.test(id)) throw new AppError('INVALID_RESPONSE', '平台返回了无效的作品标识或分页游标。')
  return id
}

export function parseResponse(body: string, status: number, context: ResponseContext = {}): Obj {
  if (body.length > 16 * 1024 * 1024)
    throw new AppError('INVALID_RESPONSE', '接口响应过大，已停止处理。', 'body.oversized')
  if (status === 401 || status === 403)
    throw new AppError('AUTH_REQUIRED', '登录或验证状态需要处理，请打开抖音窗口。', 'http.auth')
  if (status === 429) throw new AppError('RATE_LIMITED', '接口暂时限流，请稍后再试。', 'http.rate_limit')
  if (status < 200 || status >= 300)
    throw new AppError('NETWORK_ERROR', '平台请求未成功，请稍后重试。', 'http.error')
  if (/<(?:html|!doctype)/i.test(body.slice(0, 500)))
    throw new AppError('VERIFICATION_REQUIRED', '接口返回网页，请打开抖音窗口检查登录或人工验证。', 'body.html')
  if (!body.trim())
    throw new AppError(
      collectionRead(context.operation) || context.operation === 'detail'
        ? 'UPSTREAM_RISK_CONTROL'
        : 'EMPTY_RESPONSE',
      '平台返回空响应，未确认列表末尾，进度未推进。',
      'body.empty'
    )
  let decoded: unknown
  try {
    decoded = JSONbig.parse(body)
  } catch {
    throw new AppError('INVALID_RESPONSE', '接口没有返回有效 JSON，当前进度未推进。', 'body.invalid_json')
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded))
    throw new AppError(
      contentRead(context.operation) ? 'UPSTREAM_CHANGED' : 'INVALID_RESPONSE',
      '接口顶层没有返回有效对象，响应结构需要检查。',
      'payload.invalid_type'
    )
  const data = decoded as Obj
  if (!Object.keys(data).length)
    throw new AppError(
      collectionRead(context.operation) || context.operation === 'detail'
        ? 'UPSTREAM_RISK_CONTROL'
        : 'EMPTY_RESPONSE',
      '平台返回空响应，未确认列表末尾，进度未推进。',
      'payload.empty_object'
    )
  assertBusinessResponse(data, context)
  if (context.operation === 'detail' && context.workId) assertDetailResponse(data, context.workId)
  return data
}

function viewerFlag(value: unknown): boolean | null {
  if (value === 1 || value === '1' || value === true) return true
  if (value === 0 || value === '0' || value === false) return false
  return null
}

export function parseInteractionState(
  data: Obj,
  workId: string
): { liked: boolean | null; collected: boolean | null; awemeType: string } {
  const detail = object(data.aweme_detail)
  if (!Object.keys(detail).length)
    throw new AppError('INVALID_RESPONSE', '作品详情为空，无法确认当前点赞或收藏状态。')
  if (numericId(detail.aweme_id) !== workId)
    throw new AppError('INVALID_RESPONSE', '作品详情与请求目标不一致。')
  return {
    liked: viewerFlag(detail.user_digged),
    collected: viewerFlag(detail.collect_stat),
    awemeType: detail.aweme_type == null ? '0' : numericId(detail.aweme_type)
  }
}

export function parseWriteResult(data: Obj): void {
  if (String(data.status_code) !== '0')
    throw new AppError('WRITE_UNCONFIRMED', '平台未返回明确的成功确认。')
}

function commentAttachments(row: Obj): CommentMediaSource[][] {
  const imageList = Array.isArray(row.image_list) ? row.image_list.slice(0, 9) : []
  const stickers = [
    row.sticker,
    row.sticker_info,
    row.emoji,
    row.emoji_info,
    row.sticker_list,
    row.emoji_detail_list
  ].flatMap((value: unknown) => (Array.isArray(value) ? value.slice(0, 9) : [value]))
  const attachments = new Map<string, CommentMediaSource[]>()
  const mediaUrls = (value: unknown) => {
    const candidate = object(value)
    const list = Array.isArray(value)
      ? value
      : [value, candidate.url, ...(Array.isArray(candidate.url_list) ? candidate.url_list : [])]
    return urls(list.slice(0, 8))
  }
  for (const value of [...imageList, ...stickers]) {
    const item = object(value)
    const video = object(item.video)
    const images = [
      item.animated_url,
      item.animation_url,
      item.animate_url,
      item.dynamic_url,
      item.gif_url,
      item.origin_url,
      item.origin_url_list,
      item.sticker_url,
      item.emoji_url,
      item.image_url,
      item.url_list,
      value,
      item.display_image,
      item.static_url,
      item.thumb_url,
      item.thumbnail
    ]
    const videoUrls = [item.video_url, item.play_addr, video.play_addr, video.download_addr].flatMap(
      mediaUrls
    )
    const sources = new Map<string, CommentMediaSource>()
    for (const url of [...videoUrls, ...images.flatMap(mediaUrls)]) {
      const type =
        videoUrls.includes(url) || /\.(?:mp4|webm)(?:[?#]|$)|[?&]mime_type=video[_%/]/i.test(url)
          ? 'video'
          : 'image'
      sources.set(url, { url, type })
    }
    const candidates = [...sources.values()].slice(0, 8)
    if (candidates.length) attachments.set(candidates[0]!.url, candidates)
  }
  return [...attachments.values()].slice(0, 9)
}

export function parseCommentPage(data: Obj, workId: string, requestedCursor: string): CommentPage {
  const fail = () =>
    new AppError('INVALID_RESPONSE', '抖音未返回有效的评论列表，请稍后重试。', 'payload.schema')
  const more = [1, true, '1'].includes(data.has_more)
  if (!more && ![0, false, '0'].includes(data.has_more)) throw fail()
  const rows = data.comments === null && !more && String(data.status_code) === '0' ? [] : data.comments
  if (!Array.isArray(rows)) throw fail()
  const items = new Map<string, WorkComment>()
  const count = (value: unknown) => {
    const parsed =
      typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)) ? Number(value) : 0
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0
  }
  for (const value of rows) {
    const row = object(value)
    const cid = text(row.cid) || (Number.isSafeInteger(row.cid) ? String(row.cid) : '')
    if (!/^\d{1,30}$/.test(cid) || /^0+$/.test(cid)) continue
    if (row.aweme_id != null && String(row.aweme_id) !== workId)
      throw new AppError('INVALID_RESPONSE', '评论与当前作品不一致，请重试。', 'payload.target_mismatch')
    const user = object(row.user)
    const timestamp = count(row.create_time)
    items.set(cid, {
      id: cid,
      text: text(row.text).slice(0, 4000),
      author: text(user.nickname).slice(0, 100) || '抖音用户',
      avatarUrl: first(object(user.avatar_thumb).url_list),
      attachments: commentAttachments(row),
      publishedAt: timestamp > 0 && timestamp < 32_503_680_000 ? timestamp : null,
      likes: count(row.digg_count),
      replies: count(row.reply_comment_total)
    })
  }
  if (rows.length && !items.size) throw fail()
  if (more && !items.size) throw fail()
  const nextCursor = more ? pageCursor(data.cursor, true) : null
  if (nextCursor === requestedCursor) throw new AppError('CURSOR_STALLED', '评论分页没有推进，请重试。')
  return { items: [...items.values()], nextCursor }
}

export function parseWork(value: unknown, platform = 'douyin'): Work {
  const data = object(value)
  const video = object(data.video)
  const author = object(data.author)
  const images = Array.isArray(data.images) ? data.images : []
  const authorId = text(author.uid) || text(author.sec_uid) || text(author.unique_id)
  const authorSecUid = text(author.sec_uid).slice(0, 200) || null
  const duration =
    typeof video.duration === 'number' && Number.isFinite(video.duration)
      ? Math.max(0, Math.round(video.duration))
      : null
  return {
    platform,
    id: numericId(data.aweme_id),
    title: text(data.desc).slice(0, 20_000),
    author: text(author.nickname).slice(0, 500),
    authorId: authorId.slice(0, 200),
    authorSecUid,
    publishedAt: Number.isSafeInteger(data.create_time) ? data.create_time : 0,
    coverUrl:
      first(video.cover?.url_list) ??
      first(video.origin_cover?.url_list) ??
      first(images[0]?.url_list) ??
      null,
    mediaType: images.length ? 'gallery' : 'video',
    isLive: images.some((image: unknown) => !!(object(image).video || object(image).live_image)),
    durationMs: duration
  }
}

export function parseWorkMeta(
  detail: Obj,
  platform = 'douyin'
): { work: Work; tags: string[]; stats: WorkStats; sourceUrl: string } {
  const work = parseWork(detail, platform)
  const stats = object(detail.statistics)
  const count = (value: unknown) => {
    const parsed =
      typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : 0
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0
  }
  const tags: string[] = []
  for (const value of Array.isArray(detail.text_extra) ? detail.text_extra : []) {
    const tag = text(object(value).hashtag_name).trim()
    if (tag && !tags.includes(tag)) tags.push(tag.slice(0, 100))
  }
  const sourceUrl = `https://www.douyin.com/${work.mediaType === 'gallery' ? 'note' : 'video'}/${work.id}`
  return {
    work,
    tags,
    sourceUrl,
    stats: {
      likeCount: count(stats.digg_count),
      commentCount: count(stats.comment_count),
      collectCount: count(stats.collect_count),
      shareCount: count(stats.share_count)
    }
  }
}

export function parseIdentity(data: Obj): { remoteId: string; nickname: string; avatarUrl: string | null } {
  const user = object(data.user)
  if (typeof user.sec_uid !== 'string' || !/^[A-Za-z0-9_-]{8,200}$/.test(user.sec_uid))
    throw new AppError('AUTH_REQUIRED', '尚未取得登录身份，请在抖音窗口完成登录后重新核验。', 'payload.identity')
  const avatar =
    first(object(user.avatar_larger).url_list) ??
    first(object(user.avatar_medium).url_list) ??
    first(object(user.avatar_thumb).url_list)
  return {
    remoteId: user.sec_uid,
    nickname: text(user.nickname),
    avatarUrl: avatar && avatar.startsWith('http://') ? `https://${avatar.slice(7)}` : avatar
  }
}

function profileUrl(value: unknown): string | null {
  if (typeof value === 'string') {
    const raw = value.trim()
    if (!raw) return null
    return safeMediaUrl(raw.startsWith('http://') ? `https://${raw.slice(7)}` : raw)
  }
  if (!value || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    for (const item of value) {
      const url = profileUrl(item)
      if (url) return url
    }
    return null
  }
  const candidate = object(value)
  if (Array.isArray(candidate.url_list)) {
    for (const item of candidate.url_list) {
      const url = profileUrl(item)
      if (url) return url
    }
  }
  if (typeof candidate.url === 'string') return profileUrl(candidate.url)
  return null
}

function optionalCount(value: unknown): number | null {
  if (value == null || value === '') return null
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value.trim())
        ? Number(value)
        : NaN
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : null
}

export function mergeAuthorProfiles(
  primary: AuthorProfileResult | null,
  fallback: AuthorProfileResult
): AuthorProfileResult {
  if (!primary) return fallback
  return {
    nickname: primary.nickname || fallback.nickname,
    avatarUrl: primary.avatarUrl ?? fallback.avatarUrl,
    bannerUrl: primary.bannerUrl ?? fallback.bannerUrl,
    signature: primary.signature ?? fallback.signature,
    followerCount: primary.followerCount ?? fallback.followerCount,
    followingCount: primary.followingCount ?? fallback.followingCount,
    likeCount: primary.likeCount ?? fallback.likeCount,
    workCount: primary.workCount ?? fallback.workCount,
    location: primary.location ?? fallback.location,
    verified: primary.verified ?? fallback.verified
  }
}

export function parseAuthorProfile(data: Obj): AuthorProfileResult {
  const detail = object(data.aweme_detail)
  const user = object(data.user ?? detail.author)
  if (!Object.keys(user).length)
    throw new AppError('INVALID_RESPONSE', '抖音未返回有效的作者资料。')
  const avatarUrl =
    profileUrl(user.avatar_larger) ??
    profileUrl(user.avatar_medium) ??
    profileUrl(user.avatar_300x300) ??
    profileUrl(user.avatar_168x168) ??
    profileUrl(user.avatar_thumb)
  const bannerUrl =
    profileUrl(user.cover_url) ??
    profileUrl(user.cover_url_1) ??
    profileUrl(user.coverUrl) ??
    profileUrl(user.background_image) ??
    profileUrl(user.backgroundImageUrl) ??
    profileUrl(user.profile_cover) ??
    profileUrl(user.cover)
  const signature = text(user.signature).trim()
  const location = text(user.ip_location).trim() || text(user.city).trim() || text(user.province).trim()
  const verify = text(user.custom_verify).trim() || text(user.enterprise_verify_reason).trim()
  return {
    nickname: text(user.nickname).trim().slice(0, 100),
    avatarUrl,
    bannerUrl,
    signature: signature ? signature.slice(0, 500) : null,
    followerCount: optionalCount(user.follower_count),
    followingCount: optionalCount(user.following_count),
    likeCount: optionalCount(user.total_favorited),
    workCount: optionalCount(user.aweme_count),
    location: location ? location.slice(0, 100) : null,
    verified: verify ? true : null
  }
}

export function parseLikedPage(
  data: Obj,
  platform = 'douyin',
  options: { allowEmpty?: boolean } = {}
): { items: Work[]; cursor: string; hasMore: boolean } {
  assertBusinessResponse(data, { operation: 'likes' })
  if (!Array.isArray(data.aweme_list))
    throw new AppError('INVALID_RESPONSE', '喜欢列表缺少必要字段，进度未推进。')
  if (![0, 1, false, true, '0', '1'].includes(data.has_more))
    throw new AppError('INVALID_RESPONSE', '接口未提供可信的分页结束标记。')
  const hasMore = data.has_more === 1 || data.has_more === true || data.has_more === '1'
  if (!data.aweme_list.length && hasMore) {
    if (!options.allowEmpty)
      throw new AppError('EMPTY_PAGE', '平台返回空列表但仍标记更多，未确认末尾，已保留断点。')
    if (data.max_cursor == null || /^0+$/.test(String(data.max_cursor)))
      throw new AppError('EMPTY_PAGE', '空页没有提供可继续的游标。')
  }
  const cursor = pageCursor(data.max_cursor, hasMore)
  return { items: data.aweme_list.map((item: unknown) => parseWork(item, platform)), cursor, hasMore }
}

export interface CollectionPageResult {
  items: Work[]
  cursor: string
  hasMore: boolean
  skipped: { position: number; workId?: string }[]
  received: number
}

type FavoritePageOptions = { allowEmpty?: boolean; allowNullPage?: boolean }

export function parseFavoritesPage(
  data: Obj,
  platform = 'douyin',
  options: FavoritePageOptions = {}
): CollectionPageResult {
  assertBusinessResponse(data, { operation: 'favorites' })
  const list = collectionList(data, 'aweme_list', '收藏作品', options.allowNullPage)
  if (![0, 1, false, true, '0', '1'].includes(data.has_more))
    throw new AppError('UPSTREAM_CHANGED', '收藏接口缺少可信的分页结束标记。')
  const hasMore = [1, true, '1'].includes(data.has_more)
  const cursor = pageCursor(data.cursor ?? data.max_cursor, hasMore, true)
  if (hasMore && !list.length && !options.allowEmpty)
    throw new AppError('EMPTY_PAGE', '收藏返回空列表但仍标记更多，断点未推进。')
  const items: Work[] = []
  const skipped: CollectionPageResult['skipped'] = []
  for (const [position, value] of list.entries()) {
    try {
      items.push(parseWork(value, platform))
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'INVALID_RESPONSE') throw error
      const id = object(value).aweme_id
      skipped.push({
        position: position + 1,
        ...(typeof id === 'string' && /^\d{1,30}$/.test(id) ? { workId: id } : {})
      })
    }
  }
  return { items, cursor, hasMore, skipped, received: list.length }
}

function collectionList(data: Obj, field: string, label: string, allowNullPage = false): unknown[] {
  if (Array.isArray(data[field])) return data[field]
  if (data[field] == null && String(data.status_code) === '0' && [0, false, '0'].includes(data.has_more))
    return []
  if (data[field] == null && String(data.status_code) === '0' && [1, true, '1'].includes(data.has_more)) {
    if (allowNullPage) return []
    if (data[field] === null)
      throw new AppError('FAVORITE_EMPTY_PAGE', '抖音暂未返回这一页内容，请稍后重试或点核验。')
  }
  throw new AppError('UPSTREAM_CHANGED', `${label}列表缺少有效的作品或收藏夹数组，进度未推进。`)
}

export function parseFavoriteFolders(
  data: Obj,
  options: FavoritePageOptions = {}
): {
  folders: { id: string; title: string; remoteCount: number; coverUrl: string | null }[]
  cursor: string
  hasMore: boolean
} {
  assertBusinessResponse(data, { operation: 'folders' })
  if (![0, 1, false, true, '0', '1'].includes(data.has_more))
    throw new AppError('UPSTREAM_CHANGED', '收藏夹接口缺少可信的列表或结束标记。')
  const list = collectionList(data, 'collects_list', '收藏夹', options.allowNullPage)
  const hasMore = [1, true, '1'].includes(data.has_more)
  if (hasMore && !list.length && !options.allowEmpty)
    throw new AppError('EMPTY_PAGE', '收藏夹返回空列表但仍标记更多，断点未推进。')
  return {
    folders: list.map((value) => {
      const entry = object(value)
      const id = entry.collects_id_str ?? entry.collects_id
      const folderId = typeof id === 'string' ? id : typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : ''
      if (!/^\d{1,30}$/.test(folderId))
        throw new AppError('UPSTREAM_CHANGED', '收藏夹列表存在缺失或无效的收藏夹标识，原有分类保留。')
      return {
        id: folderId,
        title: text(entry.collects_name ?? entry.name).slice(0, 500) || '未命名收藏夹',
        remoteCount: Math.max(0, Number(entry.aweme_count ?? entry.total_number ?? entry.total ?? 0) || 0),
        coverUrl:
          entry.collects_cover == null ? null : first(entry.collects_cover?.url_list)
      }
    }),
    cursor: pageCursor(data.cursor ?? data.max_cursor, hasMore, true),
    hasMore
  }
}

export function parseMedia(data: Obj, platform = 'douyin'): MediaDetail {
  if (!data.aweme_detail)
    throw new AppError('WORK_UNAVAILABLE', '暂时无法取得作品详情，可能需要验证或作品已不可访问。')
  const value = object(data.aweme_detail)
  const video = object(value.video)
  const meta = parseWorkMeta(value, platform)
  const videos = [
    ...new Set([
      ...urls(video.play_addr_h264?.url_list),
      ...(Array.isArray(video.bit_rate) ? video.bit_rate : [])
        .filter((rate: Obj) => !/bytevc1|h265|hevc/i.test(text(object(rate).gear_name)))
        .flatMap((rate: Obj) => urls(object(rate).play_addr?.url_list)),
      ...urls(video.play_addr?.url_list),
      ...urls(video.play_addr_265?.url_list)
    ])
  ]
    .slice(0, 12)
    .filter((url) => !!safeMediaUrl(url))
  const images: MediaImageSource[] = (Array.isArray(value.images) ? value.images : []).map((image: Obj) => {
    const url = first(object(image).url_list)
    if (!url) throw new AppError('INVALID_RESPONSE', '图集存在无法识别的图片地址，未打乱原图顺序。')
    return {
      url: last(object(image).url_list) ?? url,
      liveUrl:
        first(object(image).video?.play_addr?.url_list) ??
        first(object(image).live_image?.url_list) ??
        first(object(image).video?.url_list) ??
        first(object(object(image).urls?.[0]).url_list) ??
        null
    }
  })
  return {
    work: meta.work,
    liked: viewerFlag(value.user_digged),
    collected: viewerFlag(value.collect_stat),
    videos,
    images,
    music: pickBestMusicUrl(value.music),
    tags: meta.tags,
    stats: meta.stats,
    progress: null
  }
}
