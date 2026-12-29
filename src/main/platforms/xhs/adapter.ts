import type { DownloadContentPreferences } from '../../../shared/preferences'
import type { CommentPage, EngineState, MediaDetail, WorkComment } from '../../../shared/contracts'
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
import { XhsEngine } from './engine'
import {
  buildXhsDownloadPlan,
  buildXhsMedia,
  parseXhsAuthorProfile,
  parseXhsCommentPage,
  parseXhsCommentReplies,
  parseXhsIdentity,
  parseXhsListPage,
  parseXhsNoteHtml,
  parseXhsSnapshot
} from './parse'

export interface XhsAdapterDeps {
  remoteIdOf?: (accountId: string) => Promise<string | null>
  tokenOf?: (workId: string) => Promise<string | null>
  titleOf?: (workId: string) => Promise<string | null>
  rememberToken?: (workId: string, token: string) => Promise<void>
  listKindOf?: (accountId: string, workId: string) => Promise<'likes' | 'favorites' | null>
}

export class XhsAdapter implements PlatformAdapter {
  readonly id = 'xhs'
  readonly label = '小红书'
  readonly mediaReferer = 'https://www.xiaohongshu.com/'
  private readonly tokenSources = new Map<string, 'pc_liked' | 'pc_search'>()
  private readonly commentReplies = new Map<string, Map<string, WorkComment[]>>()

  constructor(
    readonly engine: XhsEngine,
    private readonly deps: XhsAdapterDeps = {}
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
    const raw = await this.engine.readIdentity(accountId)
    return parseXhsIdentity(raw)
  }

  async fetchAuthorProfile(accountId: string, authorId: string): Promise<AuthorProfileResult> {
    const userId = authorId.trim()
    if (!userId)
      throw new AppError('INVALID_INPUT', '缺少作者标识，无法获取小红书作者资料。')
    const raw = await this.engine.readAuthorProfile(accountId, userId)
    if (!raw)
      throw new AppError('TIMEOUT', '小红书作者主页加载超时，请稍后重试。')
    return parseXhsAuthorProfile(raw)
  }

  private async tokenFor(workId: string): Promise<string | null> {
    if (!this.deps.tokenOf) return null
    try {
      return await this.deps.tokenOf(workId)
    } catch {
      return null
    }
  }

  private async titleFor(workId: string): Promise<string | null> {
    if (!this.deps.titleOf) return null
    try {
      return (await this.deps.titleOf(workId))?.trim() || null
    } catch {
      return null
    }
  }

  private async rememberToken(workId: string, token: string): Promise<void> {
    if (!this.deps.rememberToken) return
    await this.deps.rememberToken(workId, token).catch(() => undefined)
  }

  private async resolveRemoteId(accountId: string): Promise<string> {
    let remoteId: string | null = null
    try {
      remoteId = this.deps.remoteIdOf ? await this.deps.remoteIdOf(accountId) : null
    } catch {
      remoteId = null
    }
    if (!remoteId)
      throw new AppError('AUTH_REQUIRED', '小红书账号尚未完成登录，请先登录后再试。')
    return remoteId
  }

  async fetchLikesPage(accountId: string, remoteId: string, cursor: string): Promise<LikesPageResult> {
    const id = remoteId || (await this.resolveRemoteId(accountId))
    const captured = await this.engine.captureListPage(accountId, 'likes', id, cursor)
    if (captured.snapshot) return parseXhsSnapshot(captured.snapshot, this.id)
    if (captured.terminal) return { items: [], cursor: '0', hasMore: false }
    return parseXhsListPage(captured.json, 'likes', cursor, this.id)
  }

  async fetchFavoritesPage(accountId: string, cursor: string): Promise<FavoritesPageResult> {
    const remoteId = await this.resolveRemoteId(accountId)
    const captured = await this.engine.captureListPage(accountId, 'favorites', remoteId, cursor)
    if (captured.snapshot) return parseXhsSnapshot(captured.snapshot, this.id)
    if (captured.terminal) return { items: [], cursor: '0', hasMore: false }
    return parseXhsListPage(captured.json, 'favorites', cursor, this.id)
  }

  async fetchFoldersPage(_accountId: string, _cursor: string): Promise<FoldersPageResult> {
    return { folders: [], cursor: '0', hasMore: false }
  }

  async fetchFolderItemsPage(
    _accountId: string,
    _folderId: string,
    _cursor: string
  ): Promise<FavoritesPageResult> {
    return { items: [], cursor: '0', hasMore: false }
  }

  private async scanListForToken(
    accountId: string,
    remoteId: string,
    kind: 'likes' | 'favorites',
    workId: string
  ): Promise<string | null> {
    let cursor = '0'
    const seen = new Set<string>()
    for (let page = 0; page < 20; page += 1) {
      const result =
        kind === 'likes'
          ? await this.fetchLikesPage(accountId, remoteId, cursor)
          : await this.fetchFavoritesPage(accountId, cursor)
      for (const item of result.items) {
        if (item.xsecToken) await this.rememberToken(item.id, item.xsecToken)
      }
      const hit = result.items.find((item) => item.id === workId)
      if (hit?.xsecToken) return hit.xsecToken
      if (!result.hasMore || !result.cursor || result.cursor === '0' || seen.has(result.cursor))
        break
      seen.add(result.cursor)
      cursor = result.cursor
    }
    return null
  }

  private async refreshToken(
    accountId: string,
    workId: string
  ): Promise<{ token: string; source: 'pc_liked' | 'pc_search' } | null> {
    let kind: 'likes' | 'favorites' | null = null
    try {
      kind = this.deps.listKindOf ? await this.deps.listKindOf(accountId, workId) : null
    } catch {
      kind = null
    }
    let remoteId: string | null = null
    try {
      remoteId = await this.resolveRemoteId(accountId)
    } catch {
      remoteId = null
    }
    if (remoteId) {
      const sources: Array<'likes' | 'favorites'> =
        kind === 'favorites' ? ['favorites', 'likes'] : ['likes', 'favorites']
      for (const source of sources) {
        try {
          const token = await this.scanListForToken(accountId, remoteId, source, workId)
          if (token) {
            this.tokenSources.set(workId, 'pc_liked')
            return { token, source: 'pc_liked' }
          }
        } catch (error) {
          if (
            error instanceof AppError &&
            (error.code === 'AUTH_REQUIRED' ||
              error.code === 'VERIFICATION_REQUIRED' ||
              error.code === 'CANCELLED')
          )
            throw error
        }
      }
    }
    const title = await this.titleFor(workId)
    if (!title) return null
    try {
      const token = await this.engine.searchNoteToken(accountId, title, workId)
      if (token) {
        this.tokenSources.set(workId, 'pc_search')
        return { token, source: 'pc_search' }
      }
    } catch (error) {
      if (
        error instanceof AppError &&
        (error.code === 'AUTH_REQUIRED' ||
          error.code === 'VERIFICATION_REQUIRED' ||
          error.code === 'CANCELLED')
      )
        throw error
    }
    return null
  }

  private async fetchParsedNote(
    accountId: string,
    workId: string,
    token: string | null,
    source: 'pc_liked' | 'pc_search'
  ): Promise<ReturnType<typeof parseXhsNoteHtml> | null> {
    try {
      return parseXhsNoteHtml(
        await this.engine.fetchNoteHtml(accountId, workId, token, source),
        workId
      )
    } catch (error) {
      if (
        error instanceof AppError &&
        (error.code === 'WORK_UNAVAILABLE' ||
          (token !== null && error.code === 'UPSTREAM_CHANGED'))
      )
        return null
      throw error
    }
  }

  private async loadNote(accountId: string, workId: string) {
    const storedToken = await this.tokenFor(workId)
    let usedToken: string | null = null
    let parsed = storedToken
      ? await this.fetchParsedNote(
          accountId,
          workId,
          storedToken,
          this.tokenSources.get(workId) ?? 'pc_liked'
        )
      : null
    if (parsed?.note) usedToken = storedToken
    if (!parsed?.note) {
      if (parsed?.loggedIn === false)
        throw new AppError('AUTH_REQUIRED', '小红书登录状态已失效，请重新登录。', 'http.auth')
      parsed = await this.fetchParsedNote(accountId, workId, null, 'pc_liked')
      usedToken = null
    }
    if (!parsed?.note) {
      if (parsed?.loggedIn === false)
        throw new AppError('AUTH_REQUIRED', '小红书登录状态已失效，请重新登录。', 'http.auth')
      const refreshed = await this.refreshToken(accountId, workId)
      if (refreshed) {
        parsed = await this.fetchParsedNote(
          accountId,
          workId,
          refreshed.token,
          refreshed.source
        )
        if (parsed?.note) {
          usedToken = refreshed.token
          await this.rememberToken(workId, refreshed.token)
        }
        if (!parsed?.note && parsed?.loggedIn === false)
          throw new AppError('AUTH_REQUIRED', '小红书登录状态已失效，请重新登录。', 'http.auth')
      }
      if (!parsed?.note)
        throw new AppError('WORK_UNAVAILABLE', '暂时无法取得作品详情，可能作品已不可访问。')
    }
    if (parsed.note.xsecToken && parsed.note.xsecToken !== usedToken)
      await this.rememberToken(workId, parsed.note.xsecToken)
    return parsed.note
  }

  async fetchMedia(accountId: string, workId: string): Promise<MediaDetail> {
    const note = await this.loadNote(accountId, workId)
    return buildXhsMedia(note, this.id)
  }

  private async setNoteInteraction(
    accountId: string,
    workId: string,
    action: 'unlike' | 'unfavorite'
  ): Promise<{ changed: boolean }> {
    const note = await this.loadNote(accountId, workId)
    const current = action === 'unlike' ? note.liked : note.collected
    if (current === null)
      throw new AppError(
        'INVALID_RESPONSE',
        action === 'unlike'
          ? '小红书未返回明确的当前点赞状态，请在原页核对。'
          : '小红书未返回明确的当前收藏状态，请在原页核对。'
      )
    if (!current) return { changed: false }
    const token = await this.tokenFor(workId)
    return this.engine.setNoteInteraction(
      accountId,
      workId,
      token,
      this.tokenSources.get(workId) ?? 'pc_liked',
      action
    )
  }

  async unlike(accountId: string, workId: string): Promise<{ changed: boolean }> {
    return this.setNoteInteraction(accountId, workId, 'unlike')
  }

  async unfavorite(accountId: string, workId: string): Promise<{ changed: boolean }> {
    return this.setNoteInteraction(accountId, workId, 'unfavorite')
  }

  async fetchComments(
    accountId: string,
    workId: string,
    options: { commentId?: string; cursor: string }
  ): Promise<CommentPage> {
    if (options.commentId) {
      const cached = this.commentReplies.get(workId)?.get(options.commentId)
      if (cached) return { items: cached, nextCursor: null }
      const missToken = await this.tokenFor(workId)
      const missCaptured = await this.engine.captureComments(
        accountId,
        workId,
        missToken,
        '0',
        this.tokenSources.get(workId) ?? 'pc_liked'
      )
      if (!missCaptured.terminal && missCaptured.json) {
        this.cacheCommentReplies(workId, missCaptured.json)
        const replies = this.commentReplies.get(workId)?.get(options.commentId)
        if (replies) return { items: replies, nextCursor: null }
      }
      return { items: [], nextCursor: null }
    }
    const token = await this.tokenFor(workId)
    const captured = await this.engine.captureComments(
      accountId,
      workId,
      token,
      options.cursor,
      this.tokenSources.get(workId) ?? 'pc_liked'
    )
    if (captured.terminal) return { items: [], nextCursor: null }
    if (captured.json) this.cacheCommentReplies(workId, captured.json)
    return parseXhsCommentPage(captured.json, workId, options.cursor)
  }

  private cacheCommentReplies(workId: string, json: unknown): void {
    const replies = parseXhsCommentReplies(json, workId)
    if (!replies.size) return
    let bucket = this.commentReplies.get(workId)
    if (!bucket) {
      bucket = new Map<string, WorkComment[]>()
      this.commentReplies.set(workId, bucket)
    }
    for (const [commentId, items] of replies) bucket.set(commentId, items)
  }

  async buildDownloadPlan(
    accountId: string,
    workId: string,
    prefs: DownloadContentPreferences
  ): Promise<DownloadPlan> {
    const note = await this.loadNote(accountId, workId)
    return buildXhsDownloadPlan(note, workId, prefs, this.id)
  }

  async mediaHeaders(accountId: string, _url: string): Promise<Record<string, string>> {
    const partition = this.engine.sessionFor(accountId)
    let cookie = ''
    try {
      const cookies = await partition.cookies.get({ url: 'https://www.xiaohongshu.com/' })
      cookie = cookies
        .filter((item) => item.value)
        .map((item) => `${item.name}=${item.value}`)
        .join('; ')
    } catch {
      cookie = ''
    }
    return {
      Accept: '*/*',
      Referer: this.mediaReferer,
      'User-Agent': partition.getUserAgent(),
      ...(cookie ? { Cookie: cookie } : {})
    }
  }
}
