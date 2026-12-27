import type { DownloadContentPreferences } from '../../../shared/preferences'
import type { CommentPage, EngineState, MediaDetail } from '../../../shared/contracts'
import { AppError } from '../../errors'
import type {
  AttentionEvent,
  DownloadPlan,
  FavoritesPageResult,
  FoldersPageResult,
  LikesPageResult,
  PlatformAdapter,
  PlatformIdentity
} from '../types'
import { XiaohongshuEngine } from './engine'
import {
  buildXhsDownloadPlan,
  buildXhsMedia,
  parseXhsCommentPage,
  parseXhsIdentity,
  parseXhsListPage,
  parseXhsNoteHtml,
  parseXhsSnapshot
} from './parse'

export interface XiaohongshuAdapterDeps {
  remoteIdOf?: (accountId: string) => Promise<string | null>
  tokenOf?: (workId: string) => Promise<string | null>
  rememberToken?: (workId: string, token: string) => Promise<void>
  listKindOf?: (accountId: string, workId: string) => Promise<'likes' | 'favorites' | null>
}

export class XiaohongshuAdapter implements PlatformAdapter {
  readonly id = 'xiaohongshu'
  readonly label = '小红书'
  readonly mediaReferer = 'https://www.xiaohongshu.com/'

  constructor(
    readonly engine: XiaohongshuEngine,
    private readonly deps: XiaohongshuAdapterDeps = {}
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

  private async tokenFor(workId: string): Promise<string | null> {
    if (!this.deps.tokenOf) return null
    try {
      return await this.deps.tokenOf(workId)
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

  private async refreshToken(accountId: string, workId: string): Promise<string | null> {
    let kind: 'likes' | 'favorites' | null = null
    try {
      kind = this.deps.listKindOf ? await this.deps.listKindOf(accountId, workId) : null
    } catch {
      kind = null
    }
    let remoteId: string
    try {
      remoteId = await this.resolveRemoteId(accountId)
    } catch {
      return null
    }
    const sources: Array<'likes' | 'favorites'> =
      kind === 'favorites' ? ['favorites', 'likes'] : ['likes', 'favorites']
    for (const source of sources) {
      try {
        const token = await this.scanListForToken(accountId, remoteId, source, workId)
        if (token) return token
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
    return null
  }

  private async loadNote(accountId: string, workId: string) {
    const token = await this.tokenFor(workId)
    let parsed = parseXhsNoteHtml(
      await this.engine.fetchNoteHtml(accountId, workId, token),
      workId
    )
    if (!parsed.note && token) {
      parsed = parseXhsNoteHtml(await this.engine.fetchNoteHtml(accountId, workId, null), workId)
    }
    if (!parsed.note) {
      if (parsed.loggedIn === false)
        throw new AppError('AUTH_REQUIRED', '小红书登录状态已失效，请重新登录。', 'http.auth')
      const refreshed = await this.refreshToken(accountId, workId)
      if (refreshed) {
        parsed = parseXhsNoteHtml(
          await this.engine.fetchNoteHtml(accountId, workId, refreshed),
          workId
        )
        if (!parsed.note && parsed.loggedIn === false)
          throw new AppError('AUTH_REQUIRED', '小红书登录状态已失效，请重新登录。', 'http.auth')
      }
      if (!parsed.note)
        throw new AppError('WORK_UNAVAILABLE', '暂时无法取得作品详情，可能作品已不可访问。')
    }
    if (parsed.note.xsecToken && parsed.note.xsecToken !== token)
      await this.rememberToken(workId, parsed.note.xsecToken)
    return parsed.note
  }

  async fetchMedia(accountId: string, workId: string): Promise<MediaDetail> {
    const note = await this.loadNote(accountId, workId)
    return buildXhsMedia(note, this.id)
  }

  async fetchComments(
    accountId: string,
    workId: string,
    options: { commentId?: string; cursor: string }
  ): Promise<CommentPage> {
    if (options.commentId) return { items: [], nextCursor: null }
    const token = await this.tokenFor(workId)
    const captured = await this.engine.captureComments(accountId, workId, token, options.cursor)
    if (captured.terminal) return { items: [], nextCursor: null }
    return parseXhsCommentPage(captured.json, workId, options.cursor)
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
