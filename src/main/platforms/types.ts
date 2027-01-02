import type { DownloadContentPreferences } from '../../shared/preferences'
import type {
  CommentPage,
  DownloadFileKind,
  EngineState,
  MediaDetail,
  Work,
  WorkStats
} from '../../shared/contracts'

export interface PlatformIdentity {
  remoteId: string
  nickname: string
  avatarUrl: string | null
}

export interface AuthorProfileResult {
  nickname: string
  avatarUrl: string | null
  bannerUrl: string | null
  signature: string | null
  followerCount: number | null
  followingCount: number | null
  likeCount: number | null
  workCount: number | null
  location: string | null
  verified: boolean | null
}

export interface LikesPageResult {
  items: Work[]
  cursor: string
  hasMore: boolean
}

export interface FavoritesPageResult {
  items: Work[]
  cursor: string
  hasMore: boolean
}

export interface FolderSummary {
  id: string
  title: string
  remoteCount: number
  coverUrl: string | null
}

export interface FoldersPageResult {
  folders: FolderSummary[]
  cursor: string
  hasMore: boolean
}

export interface PlannedFile {
  kind: DownloadFileKind
  indexNo: number
  /** File name without extension; the extension is corrected from Content-Type after download. */
  baseName: string
  defaultExt: string
  url: string
  mimeType: string | null
  sizeBytes: number | null
  width: number | null
  height: number | null
}

export interface DownloadPlanMeta {
  title: string
  author: string
  authorId: string
  authorSecUid: string | null
  publishedAt: number
  coverUrl: string | null
  mediaType: 'video' | 'gallery'
  isLive: boolean
  durationMs: number | null
  stats: WorkStats | null
  sourceUrl: string | null
  tags: string[]
  /** Directory relative to the download root: platform/authorId/workId */
  dirPath: string
  video: {
    width: number | null
    height: number | null
    fps: number | null
    bitrate: number | null
    codec: string | null
    qualityLabel: string | null
  } | null
}

export interface DownloadPlan {
  platform: string
  workId: string
  meta: DownloadPlanMeta
  files: PlannedFile[]
}

export interface AttentionEvent {
  type: 'closed'
  accountId: string
}

export interface PlatformAdapter {
  readonly id: string
  readonly label: string
  readonly mediaReferer: string
  engineState(accountId?: string | null): EngineState
  ensure(accountId: string): Promise<void>
  show(accountId: string): Promise<void>
  hide(accountId: string): Promise<void>
  release(accountId?: string): void
  cancel(accountId?: string): void
  setInteraction(accountId: string, kind: 'login' | 'verification' | null): void
  setAttentionHandler(handler: ((event: AttentionEvent) => void) | null): void
  pageState(accountId: string): Promise<{ ready: boolean; captcha: boolean }>
  clearStorage(accountId: string): Promise<void>
  fetchIdentity(accountId: string): Promise<PlatformIdentity>
  fetchAuthorProfile?(
    accountId: string,
    authorId: string,
    options: { secUid?: string | null; workId?: string | null }
  ): Promise<AuthorProfileResult>
  fetchLikesPage(accountId: string, remoteId: string, cursor: string): Promise<LikesPageResult>
  fetchFavoritesPage(accountId: string, cursor: string): Promise<FavoritesPageResult>
  fetchFoldersPage(accountId: string, cursor: string): Promise<FoldersPageResult>
  fetchFolderItemsPage(accountId: string, folderId: string, cursor: string): Promise<FavoritesPageResult>
  fetchMedia(accountId: string, workId: string): Promise<MediaDetail>
  unlike?(accountId: string, workId: string): Promise<{ changed: boolean }>
  unfavorite?(accountId: string, workId: string): Promise<{ changed: boolean }>
  fetchComments(
    accountId: string,
    workId: string,
    options: { commentId?: string; cursor: string }
  ): Promise<CommentPage>
  buildDownloadPlan(
    accountId: string,
    workId: string,
    prefs: DownloadContentPreferences,
    signal?: AbortSignal
  ): Promise<DownloadPlan>
  mediaHeaders(accountId: string, url: string): Promise<Record<string, string>>
}
