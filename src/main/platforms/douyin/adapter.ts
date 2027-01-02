import type { DownloadContentPreferences } from '../../../shared/preferences'
import type { CommentPage, EngineState, MediaDetail, WorkStats } from '../../../shared/contracts'
import { workRelativeDir } from '../../../shared/libraryPaths'
import { AppError } from '../../errors'
import { probeUrl } from '../../download/http'
import type {
  AttentionEvent,
  AuthorProfileResult,
  DownloadPlan,
  DownloadPlanMeta,
  FavoritesPageResult,
  FoldersPageResult,
  LikesPageResult,
  PlatformAdapter,
  PlatformIdentity,
  PlannedFile
} from '../types'
import { DouyinEngine } from './engine'
import {
  mergeAuthorProfiles,
  parseAuthorProfile,
  parseCommentPage,
  parseFavoriteFolders,
  parseFavoritesPage,
  parseIdentity,
  parseInteractionState,
  parseLikedPage,
  parseMedia,
  parseWriteResult,
  parseWorkMeta
} from './parse'
import {
  originalQualityUrl,
  pickBestImageUrl,
  pickBestMusicUrl,
  pickBestVideo,
  pickCoverUrl
} from './quality'

type Obj = Record<string, any>

const object = (value: unknown): Obj =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : {}
const text = (value: unknown): string => (typeof value === 'string' ? value : '')

function pad(index: number): string {
  return String(index).padStart(2, '0')
}

function qualityLabel(candidate: { height: number; width: number; fps: number } | null, original: boolean): string {
  if (original) return '原画'
  if (!candidate) return '默认'
  const shortEdge = Math.min(candidate.width || candidate.height, candidate.height || candidate.width)
  const base = candidate.height > 0 ? `${candidate.height}p` : `${shortEdge}p`
  return candidate.fps >= 50 ? `${base}${Math.round(candidate.fps)}` : base
}

export class DouyinAdapter implements PlatformAdapter {
  readonly id = 'douyin'
  readonly label = '抖音'
  readonly mediaReferer = 'https://www.douyin.com/'

  constructor(readonly engine: DouyinEngine) {}

  engineState(accountId?: string | null): EngineState {
    return this.engine.snapshot(accountId)
  }

  ensure(accountId: string): Promise<void> {
    return this.engine.ensure(accountId).then(() => undefined)
  }

  show(accountId: string): Promise<void> {
    return this.engine.show(accountId)
  }

  hide(accountId: string): Promise<void> {
    return this.engine.hide(accountId)
  }

  release(accountId?: string): void {
    this.engine.release(accountId)
  }

  cancel(accountId?: string): void {
    this.engine.cancel(accountId)
  }

  setInteraction(accountId: string, kind: 'login' | 'verification' | null): void {
    this.engine.setInteraction(accountId, kind)
  }

  setAttentionHandler(handler: ((event: AttentionEvent) => void) | null): void {
    this.engine.setAttentionHandler(handler)
  }

  pageState(accountId: string): Promise<{ ready: boolean; captcha: boolean }> {
    return this.engine.pageState(accountId)
  }

  async clearStorage(accountId: string): Promise<void> {
    await this.engine.clearStorage(accountId)
  }

  async fetchIdentity(accountId: string): Promise<PlatformIdentity> {
    const data = await this.engine.request(accountId, 'self')
    return parseIdentity(data)
  }

  async fetchAuthorProfile(
    accountId: string,
    _authorId: string,
    options: { secUid?: string | null; workId?: string | null } = {}
  ): Promise<AuthorProfileResult> {
    const secUid = options.secUid?.trim() ?? ''
    const workId = options.workId?.trim() ?? ''
    let profile: AuthorProfileResult | null = null
    let lastError: unknown = null
    if (secUid) {
      try {
        const data = await this.engine.request(accountId, 'profile', {
          sec_user_id: secUid,
          publish_video_strategy_type: '2',
          pc_client_type: '1',
          source: 'channel_pc_web',
          personal_center_strategy: '1',
          profile_other_record_enable: '1',
          land_to: '1'
        })
        profile = parseAuthorProfile(data)
      } catch (error) {
        lastError = error
      }
    }
    if ((!profile || !profile.bannerUrl || !profile.avatarUrl) && /^\d{1,30}$/.test(workId)) {
      try {
        const data = await this.engine.request(accountId, 'detail', {
          aweme_id: workId,
          publish_video_strategy_type: '2',
          pc_client_type: '1'
        })
        profile = mergeAuthorProfiles(profile, parseAuthorProfile(data))
      } catch (error) {
        if (!profile) lastError = error
      }
    }
    if (profile) return profile
    if (lastError instanceof AppError) throw lastError
    throw new AppError('INVALID_INPUT', '缺少作者主页标识，无法获取抖音作者资料。')
  }

  async fetchLikesPage(accountId: string, remoteId: string, cursor: string): Promise<LikesPageResult> {
    const data = await this.engine.request(accountId, 'likes', {
      sec_user_id: remoteId,
      max_cursor: cursor,
      min_cursor: '0',
      count: '18',
      publish_video_strategy_type: '2',
      pc_client_type: '1'
    })
    return parseLikedPage(data, this.id, { allowEmpty: true })
  }

  async fetchFavoritesPage(accountId: string, cursor: string): Promise<FavoritesPageResult> {
    const data = await this.engine.request(accountId, 'favorites', { cursor, count: '20' })
    const page = parseFavoritesPage(data, this.id, { allowEmpty: true, allowNullPage: true })
    return { items: page.items, cursor: page.cursor, hasMore: page.hasMore }
  }

  async fetchFoldersPage(accountId: string, cursor: string): Promise<FoldersPageResult> {
    const data = await this.engine.request(accountId, 'folders', { cursor, count: '20' })
    const page = parseFavoriteFolders(data, { allowEmpty: true, allowNullPage: true })
    return {
      folders: page.folders.map((folder) => ({
        id: folder.id,
        title: folder.title,
        remoteCount: folder.remoteCount,
        coverUrl: folder.coverUrl
      })),
      cursor: page.cursor,
      hasMore: page.hasMore
    }
  }

  async fetchFolderItemsPage(
    accountId: string,
    folderId: string,
    cursor: string
  ): Promise<FavoritesPageResult> {
    const data = await this.engine.request(accountId, 'folderItems', {
      collects_id: folderId,
      cursor,
      count: '20'
    })
    const page = parseFavoritesPage(data, this.id, { allowEmpty: true, allowNullPage: true })
    return { items: page.items, cursor: page.cursor, hasMore: page.hasMore }
  }

  async fetchMedia(accountId: string, workId: string): Promise<MediaDetail> {
    const data = await this.engine.request(accountId, 'detail', {
      aweme_id: workId,
      publish_video_strategy_type: '2',
      pc_client_type: '1'
    })
    const media = parseMedia(data, this.id)
    if (media.work.id !== workId)
      throw new AppError('INVALID_RESPONSE', '作品详情与请求目标不一致。')
    return media
  }

  private async interactionState(
    accountId: string,
    workId: string
  ): Promise<ReturnType<typeof parseInteractionState>> {
    const data = await this.engine.request(accountId, 'detail', {
      aweme_id: workId,
      publish_video_strategy_type: '2',
      pc_client_type: '1'
    })
    return parseInteractionState(data, workId)
  }

  async unlike(accountId: string, workId: string): Promise<{ changed: boolean }> {
    const state = await this.interactionState(accountId, workId)
    if (state.liked === null)
      throw new AppError('INVALID_RESPONSE', '平台未返回明确的当前点赞状态，请在抖音原页核对。')
    if (!state.liked) return { changed: false }
    const result = await this.engine.request(accountId, 'unlike', { aweme_id: workId })
    parseWriteResult(result)
    return { changed: true }
  }

  async unfavorite(accountId: string, workId: string): Promise<{ changed: boolean }> {
    const state = await this.interactionState(accountId, workId)
    if (state.collected === null)
      throw new AppError('INVALID_RESPONSE', '平台未返回明确的当前收藏状态，请在抖音原页核对。')
    if (!state.collected) return { changed: false }
    const result = await this.engine.request(accountId, 'favoriteRemove', {
      aweme_id: workId,
      aweme_type: state.awemeType
    })
    parseWriteResult(result)
    return { changed: true }
  }

  async fetchComments(
    accountId: string,
    workId: string,
    options: { commentId?: string; cursor: string }
  ): Promise<CommentPage> {
    const operation = options.commentId ? 'commentReplies' : 'comments'
    const parameters: Record<string, string> = {
      cursor: options.cursor,
      count: '20',
      item_type: '0'
    }
    if (options.commentId) {
      parameters.item_id = workId
      parameters.comment_id = options.commentId
    } else {
      Object.assign(parameters, {
        aweme_id: workId,
        insert_ids: '',
        whale_cut_token: '',
        cut_version: '1',
        rcFT: ''
      })
    }
    const data = await this.engine.request(accountId, operation, parameters)
    return parseCommentPage(data, workId, options.cursor)
  }

  async mediaHeaders(accountId: string, _url: string): Promise<Record<string, string>> {
    const partition = this.engine.sessionFor(accountId)
    let cookie = ''
    try {
      const cookies = await partition.cookies.get({ url: 'https://www.douyin.com/' })
      cookie = cookies
        .filter((item) => item.value)
        .map((item) => `${item.name}=${item.value}`)
        .join('; ')
    } catch {
      cookie = ''
    }
    const userAgent = partition.getUserAgent()
    return {
      Accept: '*/*',
      Referer: this.mediaReferer,
      'User-Agent': userAgent,
      ...(cookie ? { Cookie: cookie } : {})
    }
  }

  async buildDownloadPlan(
    accountId: string,
    workId: string,
    prefs: DownloadContentPreferences,
    signal?: AbortSignal
  ): Promise<DownloadPlan> {
    const data = await this.engine.request(accountId, 'detail', {
      aweme_id: workId,
      publish_video_strategy_type: '2',
      pc_client_type: '1'
    }, signal)
    signal?.throwIfAborted()
    const detail = object(data.aweme_detail)
    if (!detail || !Object.keys(detail).length)
      throw new AppError('WORK_UNAVAILABLE', '暂时无法取得作品详情，可能作品已不可访问。')
    const meta = parseWorkMeta(detail, this.id)
    if (meta.work.id !== workId)
      throw new AppError('INVALID_RESPONSE', '作品详情与下载目标不一致。')
    const files: PlannedFile[] = []
    const dirPath = workRelativeDir(this.id, meta.work.authorId, workId)
    let videoInfo: DownloadPlanMeta['video'] = null

    if (meta.work.mediaType === 'video') {
      if (!prefs.video)
        throw new AppError('DOWNLOAD_EMPTY', '下载内容设置中未勾选视频，无法下载该视频作品。')
      const best = pickBestVideo(detail.video)
      let chosenUrl = best?.url ?? null
      let chosenSize = best?.dataSize ? best.dataSize : null
      let original = false
      const uri = text(object(object(detail.video).play_addr).uri) || text(object(detail.video).uri)
      if (uri) {
        try {
          const headers = await this.mediaHeaders(accountId, this.mediaReferer)
          const probe = await probeUrl(originalQualityUrl(uri), headers, 5, signal)
          if (probe.status === 200 || probe.status === 206) {
            if (probe.totalSize && (!best || best.dataSize === 0 || probe.totalSize >= best.dataSize)) {
              chosenUrl = probe.finalUrl
              chosenSize = probe.totalSize
              original = true
            }
          }
        } catch {
          // Original quality probe is best-effort; keep the best parsed stream.
        }
      }
      if (!chosenUrl) throw new AppError('DOWNLOAD_EMPTY', '未能解析到可下载的视频地址。')
      const label = qualityLabel(best, original)
      videoInfo = {
        width: best?.width || null,
        height: best?.height || null,
        fps: best?.fps || null,
        bitrate: best?.bitrate || null,
        codec: original ? 'unknown' : (best?.codec ?? null),
        qualityLabel: `${label}${!original && best && best.codec !== 'unknown' ? ` · ${best.codec}` : ''}`
      }
      files.push({
        kind: 'video',
        indexNo: 0,
        baseName: 'video',
        defaultExt: 'mp4',
        url: chosenUrl,
        mimeType: 'video/mp4',
        sizeBytes: chosenSize || null,
        width: best?.width || null,
        height: best?.height || null
      })
    } else {
      const images = Array.isArray(detail.images) ? detail.images : []
      images.forEach((imageRaw: unknown, index: number) => {
        const image = object(imageRaw)
        const position = index + 1
        if (prefs.images) {
          const url = pickBestImageUrl(image)
          if (url)
            files.push({
              kind: 'image',
              indexNo: position,
              baseName: `image_${pad(position)}`,
              defaultExt: 'jpg',
              url,
              mimeType: 'image/jpeg',
              sizeBytes: null,
              width: Number.isFinite(image.width) ? Number(image.width) : null,
              height: Number.isFinite(image.height) ? Number(image.height) : null
            })
        }
        if (prefs.liveVideos && image.video) {
          const live = pickBestVideo(image.video)
          if (live)
            files.push({
              kind: 'live',
              indexNo: position,
              baseName: `live_${pad(position)}`,
              defaultExt: 'mp4',
              url: live.url,
              mimeType: 'video/mp4',
              sizeBytes: live.dataSize || null,
              width: live.width || null,
              height: live.height || null
            })
        }
      })
    }

    if (prefs.music) {
      const musicUrl = pickBestMusicUrl(detail.music)
      if (musicUrl)
        files.push({
          kind: 'music',
          indexNo: 0,
          baseName: 'music',
          defaultExt: 'mp3',
          url: musicUrl,
          mimeType: 'audio/mpeg',
          sizeBytes: null,
          width: null,
          height: null
        })
    }
    if (prefs.cover && meta.work.mediaType === 'video') {
      const coverUrl = pickCoverUrl(detail)
      if (coverUrl)
        files.push({
          kind: 'cover',
          indexNo: 0,
          baseName: 'cover',
          defaultExt: 'jpg',
          url: coverUrl,
          mimeType: 'image/jpeg',
          sizeBytes: null,
          width: null,
          height: null
        })
    }
    if (!files.length)
      throw new AppError('DOWNLOAD_EMPTY', '没有可下载的文件，请检查下载内容设置。')

    const stats: WorkStats = meta.stats
    return {
      platform: this.id,
      workId,
      meta: {
        title: meta.work.title,
        author: meta.work.author,
        authorId: meta.work.authorId,
        authorSecUid: meta.work.authorSecUid,
        publishedAt: meta.work.publishedAt,
        coverUrl: meta.work.coverUrl,
        mediaType: meta.work.mediaType,
        isLive: meta.work.isLive,
        durationMs: meta.work.durationMs,
        stats,
        sourceUrl: meta.sourceUrl,
        tags: meta.tags,
        dirPath,
        video: videoInfo
      },
      files
    }
  }
}
