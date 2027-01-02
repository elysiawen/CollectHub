import type { DownloadContentPreferences } from '../../../shared/preferences'
import type { CommentPage, EngineState, MediaDetail } from '../../../shared/contracts'
import { AppError } from '../../errors'
import type {
  AttentionEvent,
  AuthorProfileResult,
  DownloadPlan,
  FavoritesPageResult,
  FoldersPageResult,
  LikesPageResult,
  PlatformAdapter,
  PlatformIdentity
} from '../types'
import { PixivEngine } from './engine'
import { CHROME_USER_AGENT } from '../user-agent'
import {
  buildPixivDownloadPlan,
  buildPixivMedia,
  decodePixivTagFolderId,
  encodePixivCursor,
  parsePixivAuthorProfile,
  parsePixivBookmarkTags,
  parsePixivBookmarksPage,
  parsePixivCommentReplies,
  parsePixivCommentRoots,
  parsePixivCursor,
  parsePixivEnvelope,
  parsePixivIdentity,
  parsePixivIllust
} from './parse'

export interface PixivAdapterDeps {
  remoteIdOf?: (accountId: string) => Promise<string | null>
}

const FATAL_CODES = new Set([
  'CANCELLED',
  'AUTH_REQUIRED',
  'VERIFICATION_REQUIRED',
  'UPSTREAM_RISK_CONTROL'
])

export class PixivAdapter implements PlatformAdapter {
  readonly id = 'pixiv'
  readonly label = 'Pixiv'
  readonly mediaReferer = 'https://www.pixiv.net/'

  constructor(
    readonly engine: PixivEngine,
    private readonly deps: PixivAdapterDeps = {}
  ) {}

  engineState(accountId?: string | null): EngineState {
    return this.engine.snapshot(accountId)
  }

  ensure(accountId: string): Promise<void> {
    return this.engine.ensure(accountId)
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

  clearStorage(accountId: string): Promise<void> {
    return this.engine.clearStorage(accountId)
  }

  async fetchIdentity(accountId: string): Promise<PlatformIdentity> {
    return parsePixivIdentity(await this.engine.readIdentity(accountId))
  }

  async fetchAuthorProfile(accountId: string, authorId: string): Promise<AuthorProfileResult> {
    const userId = authorId.trim()
    if (!/^\d{1,20}$/.test(userId))
      throw new AppError('INVALID_INPUT', 'Pixiv 作者标识无效。')
    const json = await this.json(accountId, `/ajax/user/${encodeURIComponent(userId)}?full=1&lang=zh`)
    const profile = parsePixivAuthorProfile(json, userId)
    try {
      const all = parsePixivEnvelope(
        await this.json(accountId, `/ajax/user/${encodeURIComponent(userId)}/profile/all?lang=zh`)
      )
      const illusts =
        all.illusts && typeof all.illusts === 'object' ? Object.keys(all.illusts).length : 0
      const manga = all.manga && typeof all.manga === 'object' ? Object.keys(all.manga).length : 0
      if (illusts + manga > 0) profile.workCount = illusts + manga
    } catch (error) {
      if (error instanceof AppError && FATAL_CODES.has(error.code)) throw error
    }
    return profile
  }

  private async resolveRemoteId(accountId: string): Promise<string> {
    let remoteId: string | null = null
    try {
      remoteId = this.deps.remoteIdOf ? await this.deps.remoteIdOf(accountId) : null
    } catch {
      remoteId = null
    }
    if (!remoteId)
      throw new AppError('AUTH_REQUIRED', 'Pixiv 账号尚未完成登录，请先登录后再试。')
    return remoteId
  }

  private async json(accountId: string, path: string, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted()
    const result = await this.engine.fetchAjax(accountId, path, signal ? { signal } : undefined)
    if (result.json === null)
      throw new AppError('INVALID_RESPONSE', 'Pixiv 接口没有返回有效数据。')
    return result.json
  }

  private async fetchBookmarks(
    accountId: string,
    remoteId: string,
    tag: string,
    cursor: string
  ): Promise<FavoritesPageResult> {
    const state = parsePixivCursor(cursor)
    const limit = 30
    const fetchStream = async (
      rest: 'show' | 'hide',
      offset: number,
      knownTotal: number | null
    ): Promise<ReturnType<typeof parsePixivBookmarksPage>> => {
      if (knownTotal !== null && offset >= knownTotal)
        return { items: [], total: knownTotal, received: 0 }
      const params = new URLSearchParams()
      params.set('tag', tag)
      params.set('offset', String(offset))
      params.set('limit', String(limit))
      params.set('rest', rest)
      params.set('lang', 'zh')
      const json = await this.json(
        accountId,
        `/ajax/user/${encodeURIComponent(remoteId)}/illusts/bookmarks?${params.toString()}`
      )
      return parsePixivBookmarksPage(json, this.id)
    }
    const [show, hide] = await Promise.all([
      fetchStream('show', state.showOffset, state.showTotal),
      fetchStream('hide', state.hideOffset, state.hideTotal)
    ])
    const advance = (offset: number, received: number, total: number): number => {
      if (offset >= total) return total
      if (!received) return total
      return Math.min(total, offset + received)
    }
    const nextShow = advance(state.showOffset, show.received, show.total)
    const nextHide = advance(state.hideOffset, hide.received, hide.total)
    const hasMore = nextShow < show.total || nextHide < hide.total
    const items = []
    const seen = new Set<string>()
    for (const work of [...show.items, ...hide.items]) {
      if (seen.has(work.id)) continue
      seen.add(work.id)
      items.push(work)
    }
    return {
      items,
      cursor: hasMore
        ? encodePixivCursor({
            showOffset: nextShow,
            hideOffset: nextHide,
            showTotal: show.total,
            hideTotal: hide.total
          })
        : '0',
      hasMore
    }
  }

  async fetchLikesPage(
    _accountId: string,
    _remoteId: string,
    _cursor: string
  ): Promise<LikesPageResult> {
    return { items: [], cursor: '0', hasMore: false }
  }

  async fetchFavoritesPage(accountId: string, cursor: string): Promise<FavoritesPageResult> {
    const remoteId = await this.resolveRemoteId(accountId)
    return this.fetchBookmarks(accountId, remoteId, '', cursor)
  }

  async fetchFoldersPage(accountId: string, _cursor: string): Promise<FoldersPageResult> {
    const remoteId = await this.resolveRemoteId(accountId)
    const json = await this.json(
      accountId,
      `/ajax/user/${encodeURIComponent(remoteId)}/illusts/bookmark/tags?lang=zh`
    )
    return {
      folders: parsePixivBookmarkTags(json),
      cursor: '0',
      hasMore: false
    }
  }

  async fetchFolderItemsPage(
    accountId: string,
    folderId: string,
    cursor: string
  ): Promise<FavoritesPageResult> {
    const tag = decodePixivTagFolderId(folderId)
    if (tag === null) return { items: [], cursor: '0', hasMore: false }
    const remoteId = await this.resolveRemoteId(accountId)
    return this.fetchBookmarks(accountId, remoteId, tag, cursor)
  }

  private async loadIllustDetail(accountId: string, workId: string, signal?: AbortSignal): Promise<unknown> {
    if (!/^\d{1,20}$/.test(workId))
      throw new AppError('WORK_UNAVAILABLE', 'Pixiv 作品标识无效，可能作品已不可访问。')
    return this.json(
      accountId,
      `/ajax/illust/${encodeURIComponent(workId)}?full=1&lang=zh`,
      signal
    )
  }

  private async loadIllust(accountId: string, workId: string, signal?: AbortSignal) {
    const detailJson = await this.loadIllustDetail(accountId, workId, signal)
    signal?.throwIfAborted()
    const root = detailJson as Record<string, any>
    const type = Number(root?.body?.illustType)
    let pagesJson: unknown = null
    let ugoiraJson: unknown = null
    if (type === 2) {
      try {
        ugoiraJson = await this.json(
          accountId,
          `/ajax/illust/${encodeURIComponent(workId)}/ugoira_meta?lang=zh`,
          signal
        )
      } catch (error) {
        if (error instanceof AppError && FATAL_CODES.has(error.code)) throw error
      }
    } else {
      try {
        pagesJson = await this.json(
          accountId,
          `/ajax/illust/${encodeURIComponent(workId)}/pages?lang=zh`,
          signal
        )
      } catch (error) {
        if (error instanceof AppError && FATAL_CODES.has(error.code)) throw error
      }
    }
    return parsePixivIllust(detailJson, pagesJson, ugoiraJson, workId)
  }

  async fetchMedia(accountId: string, workId: string): Promise<MediaDetail> {
    const illust = await this.loadIllust(accountId, workId)
    const media = buildPixivMedia(illust, this.id)
    if (!media.images.length) {
      await this.assertLoggedIn(accountId)
      throw new AppError(
        'WORK_UNAVAILABLE',
        'Pixiv 作品没有可显示的图片，可能为 R-18 受限内容，请先在 Pixiv 窗口开启 R-18 显示后重试。'
      )
    }
    return media
  }

  private async assertLoggedIn(accountId: string): Promise<void> {
    try {
      await this.engine.readIdentity(accountId)
    } catch (error) {
      if (error instanceof AppError && error.code === 'AUTH_REQUIRED')
        throw new AppError(
          'AUTH_REQUIRED',
          'Pixiv 登录状态已失效，请打开 Pixiv 窗口重新登录。',
          'media.auth'
        )
      throw error
    }
  }

  async unfavorite(accountId: string, workId: string): Promise<{ changed: boolean }> {
    const illust = parsePixivIllust(
      await this.loadIllustDetail(accountId, workId),
      null,
      null,
      workId
    )
    if (illust.bookmarked === null)
      throw new AppError('INVALID_RESPONSE', 'Pixiv 未返回明确的收藏状态，请在 Pixiv 页面核对。')
    if (!illust.bookmarked) return { changed: false }
    if (!illust.bookmarkId)
      throw new AppError('INVALID_RESPONSE', 'Pixiv 未返回收藏记录标识，无法取消收藏。')
    const result = await this.engine.fetchAjax(accountId, '/ajax/illusts/bookmarks/delete', {
      method: 'POST',
      form: { bookmark_id: illust.bookmarkId }
    })
    if (result.json === null)
      throw new AppError('INVALID_RESPONSE', 'Pixiv 接口没有返回有效数据。')
    parsePixivEnvelope(result.json)
    return { changed: true }
  }

  async fetchComments(
    accountId: string,
    workId: string,
    options: { commentId?: string; cursor: string }
  ): Promise<CommentPage> {
    if (options.commentId) {
      // The player starts at cursor '0', but Pixiv numbers reply pages from 1.
      const page = options.cursor === '0' ? 1 : Number(options.cursor)
      if (!Number.isInteger(page) || page < 1 || page > 100_000)
        throw new AppError('INVALID_RESPONSE', 'Pixiv 评论分页游标无效。')
      const json = await this.json(
        accountId,
        `/ajax/illusts/comments/replies?comment_id=${encodeURIComponent(options.commentId)}&page=${page}&lang=zh`
      )
      return parsePixivCommentReplies(json, page)
    }
    const offset = options.cursor === '0' ? 0 : Number(options.cursor)
    if (!Number.isInteger(offset) || offset < 0 || offset > 2_000_000)
      throw new AppError('INVALID_RESPONSE', 'Pixiv 评论分页游标无效。')
    const json = await this.json(
      accountId,
      `/ajax/illusts/comments/roots?illust_id=${encodeURIComponent(workId)}&limit=20&offset=${offset}&lang=zh`
    )
    return parsePixivCommentRoots(json, workId, offset)
  }

  async buildDownloadPlan(
    accountId: string,
    workId: string,
    prefs: DownloadContentPreferences,
    signal?: AbortSignal
  ): Promise<DownloadPlan> {
    const illust = await this.loadIllust(accountId, workId, signal)
    return buildPixivDownloadPlan(illust, workId, prefs, this.id)
  }

  async mediaHeaders(accountId: string, _url: string): Promise<Record<string, string>> {
    const partition = this.engine.sessionFor(accountId)
    const cookieNames = new Map<string, string>()
    for (const url of ['https://www.pixiv.net/', 'https://i.pximg.net/']) {
      try {
        const cookies = await partition.cookies.get({ url })
        for (const item of cookies) {
          if (item.value && !cookieNames.has(item.name)) cookieNames.set(item.name, item.value)
        }
      } catch {
        /* ignore */
      }
    }
    const cookie = [...cookieNames.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
    return {
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      Referer: this.mediaReferer,
      'User-Agent': CHROME_USER_AGENT,
      ...(cookie ? { Cookie: cookie } : {})
    }
  }
}
