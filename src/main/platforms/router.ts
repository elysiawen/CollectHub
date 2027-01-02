import type { DownloadContentPreferences } from '../../shared/preferences'
import type { CommentPage, EngineState, MediaDetail } from '../../shared/contracts'
import { AppError } from '../errors'
import type {
  AttentionEvent,
  AuthorProfileResult,
  DownloadPlan,
  FavoritesPageResult,
  FoldersPageResult,
  LikesPageResult,
  PlatformAdapter,
  PlatformIdentity
} from './types'

/** Routes account-scoped calls to the adapter that owns the account's platform. */
export class PlatformRouter implements PlatformAdapter {
  readonly id = 'multi'
  readonly label = '多平台'
  readonly mediaReferer = ''

  private readonly adapters = new Map<string, PlatformAdapter>()
  private readonly accounts = new Map<string, string>()
  private attention: ((event: AttentionEvent) => void) | null = null

  constructor(adapters: PlatformAdapter[]) {
    for (const adapter of adapters) {
      this.adapters.set(adapter.id, adapter)
      adapter.setAttentionHandler((event) => this.attention?.(event))
    }
  }

  bindAccount(accountId: string, platform: string): void {
    this.accounts.set(accountId, platform)
  }

  forgetAccount(accountId: string): void {
    this.accounts.delete(accountId)
  }

  private adapterFor(accountId: string): PlatformAdapter {
    const platform = this.accounts.get(accountId)
    const adapter = platform ? this.adapters.get(platform) : undefined
    if (!adapter) throw new AppError('ACCOUNT_NOT_FOUND', '账号不存在，请重新选择。')
    return adapter
  }

  engineState(accountId?: string | null): EngineState {
    if (accountId) {
      const platform = this.accounts.get(accountId)
      const adapter = platform ? this.adapters.get(platform) : undefined
      return adapter ? adapter.engineState(accountId) : { status: 'stopped', accountId: null }
    }
    const active = [...this.adapters.values()]
      .map((adapter) => adapter.engineState(null))
      .filter((state) => state.status !== 'stopped')
    const chosen =
      active.find((state) => state.status === 'visible') ??
      active.find((state) => state.status === 'ready') ??
      active.find((state) => state.status === 'starting') ??
      active.find((state) => state.status === 'failed') ??
      active[0] ??
      null
    return chosen ?? { status: 'stopped', accountId: null }
  }

  ensure(accountId: string): Promise<void> {
    return this.adapterFor(accountId).ensure(accountId)
  }

  show(accountId: string): Promise<void> {
    return this.adapterFor(accountId).show(accountId)
  }

  hide(accountId: string): Promise<void> {
    return this.adapterFor(accountId).hide(accountId)
  }

  release(accountId?: string): void {
    if (accountId) {
      const platform = this.accounts.get(accountId)
      const adapter = platform ? this.adapters.get(platform) : undefined
      if (adapter) adapter.release(accountId)
      else for (const each of this.adapters.values()) each.release(accountId)
      return
    }
    for (const adapter of this.adapters.values()) adapter.release()
  }

  cancel(accountId?: string): void {
    if (accountId) {
      const platform = this.accounts.get(accountId)
      const adapter = platform ? this.adapters.get(platform) : undefined
      if (adapter) adapter.cancel(accountId)
      else for (const each of this.adapters.values()) each.cancel(accountId)
      return
    }
    for (const adapter of this.adapters.values()) adapter.cancel()
  }

  setInteraction(accountId: string, kind: 'login' | 'verification' | null): void {
    this.adapterFor(accountId).setInteraction(accountId, kind)
  }

  setAttentionHandler(handler: ((event: AttentionEvent) => void) | null): void {
    this.attention = handler
  }

  pageState(accountId: string): Promise<{ ready: boolean; captcha: boolean }> {
    return this.adapterFor(accountId).pageState(accountId)
  }

  clearStorage(accountId: string): Promise<void> {
    return this.adapterFor(accountId).clearStorage(accountId)
  }

  fetchIdentity(accountId: string): Promise<PlatformIdentity> {
    return this.adapterFor(accountId).fetchIdentity(accountId)
  }

  fetchAuthorProfile(
    accountId: string,
    authorId: string,
    options: { secUid?: string | null; workId?: string | null }
  ): Promise<AuthorProfileResult> {
    const adapter = this.adapterFor(accountId)
    if (!adapter.fetchAuthorProfile)
      throw new AppError('INVALID_COMMAND', '当前平台暂不支持获取作者资料。')
    return adapter.fetchAuthorProfile(accountId, authorId, options)
  }

  fetchLikesPage(accountId: string, remoteId: string, cursor: string): Promise<LikesPageResult> {
    return this.adapterFor(accountId).fetchLikesPage(accountId, remoteId, cursor)
  }

  fetchFavoritesPage(accountId: string, cursor: string): Promise<FavoritesPageResult> {
    return this.adapterFor(accountId).fetchFavoritesPage(accountId, cursor)
  }

  fetchFoldersPage(accountId: string, cursor: string): Promise<FoldersPageResult> {
    return this.adapterFor(accountId).fetchFoldersPage(accountId, cursor)
  }

  fetchFolderItemsPage(
    accountId: string,
    folderId: string,
    cursor: string
  ): Promise<FavoritesPageResult> {
    return this.adapterFor(accountId).fetchFolderItemsPage(accountId, folderId, cursor)
  }

  fetchMedia(accountId: string, workId: string): Promise<MediaDetail> {
    return this.adapterFor(accountId).fetchMedia(accountId, workId)
  }

  unlike(accountId: string, workId: string): Promise<{ changed: boolean }> {
    const adapter = this.adapterFor(accountId)
    if (!adapter.unlike) throw new AppError('INVALID_COMMAND', '当前平台暂不支持取消喜欢。')
    return adapter.unlike(accountId, workId)
  }

  unfavorite(accountId: string, workId: string): Promise<{ changed: boolean }> {
    const adapter = this.adapterFor(accountId)
    if (!adapter.unfavorite) throw new AppError('INVALID_COMMAND', '当前平台暂不支持取消收藏。')
    return adapter.unfavorite(accountId, workId)
  }

  fetchComments(
    accountId: string,
    workId: string,
    options: { commentId?: string; cursor: string }
  ): Promise<CommentPage> {
    return this.adapterFor(accountId).fetchComments(accountId, workId, options)
  }

  buildDownloadPlan(
    accountId: string,
    workId: string,
    prefs: DownloadContentPreferences,
    signal?: AbortSignal
  ): Promise<DownloadPlan> {
    return this.adapterFor(accountId).buildDownloadPlan(accountId, workId, prefs, signal)
  }

  mediaHeaders(accountId: string, url: string): Promise<Record<string, string>> {
    return this.adapterFor(accountId).mediaHeaders(accountId, url)
  }
}
