import { z } from 'zod'
import type { Theme, AppPreferences, DownloadContentPreferences, PlaybackPreferences } from './preferences'
import { preferencesPatchSchema, themeSchema } from './preferences'

export type { Theme, AppPreferences, DownloadContentPreferences, PlaybackPreferences }

export const MIN_LIBRARY_YEAR = 2000
export const MAX_LIBRARY_YEAR = 2200
export const MAX_BATCH_DOWNLOAD = 100_000
export const MAX_PLAYER_QUEUE = 2000

export const idSchema = z.string().uuid()
export const workIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
export const folderIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,600}$/)
export const cursorSchema = z.string().regex(/^[A-Za-z0-9_=\-+/:.]{1,300}$/)
export const platformSchema = z.string().regex(/^[a-z0-9_-]{1,32}$/)

export const PLATFORM_LABELS: Record<string, string> = {
  douyin: '抖音',
  xhs: '小红书',
  pixiv: 'Pixiv'
}
export const PLATFORMS = [
  { id: 'douyin', label: PLATFORM_LABELS.douyin },
  { id: 'xhs', label: PLATFORM_LABELS.xhs },
  { id: 'pixiv', label: PLATFORM_LABELS.pixiv }
] as const
export function platformLabel(id: string): string {
  return PLATFORM_LABELS[id] ?? id
}

export const filterSchema = z.object({
  scope: z.enum(['likes', 'favorites', 'folder', 'downloads', 'author']).default('likes'),
  platform: platformSchema.optional(),
  accountId: idSchema.optional(),
  folderId: folderIdSchema.optional(),
  search: z.string().max(200).default(''),
  author: z.string().max(500).optional(),
  authorId: z.string().max(200).optional(),
  mediaType: z.enum(['all', 'video', 'gallery']).default('all'),
  year: z
    .union([z.number().int().min(MIN_LIBRARY_YEAR).max(MAX_LIBRARY_YEAR), z.literal('unknown')])
    .nullable()
    .default(null),
  month: z.number().int().min(1).max(12).nullable().default(null),
  sort: z.enum(['published', 'collected', 'liked', 'downloaded']).default('published'),
  sortDir: z.enum(['asc', 'desc']).default('desc')
})
export const querySchema = filterSchema.extend({
  offset: z.number().int().min(0).max(2_000_000).default(0),
  limit: z.number().int().min(1).max(120).default(60)
})
export type Filter = z.infer<typeof filterSchema>
export type Query = z.infer<typeof querySchema>

export const itemRefSchema = z.object({ platform: platformSchema, workId: workIdSchema })
export type ItemRef = z.infer<typeof itemRefSchema>

export const playbackPositionSchema = z.object({
  seconds: z.number().finite().min(0).max(86_400),
  slide: z.number().int().min(0).max(1000),
  musicSeconds: z.number().finite().min(0).max(86_400)
})
export type PlaybackPosition = z.infer<typeof playbackPositionSchema>

export const commands = {
  snapshot: z.object({}),
  createAccount: z.object({ platform: platformSchema.default('douyin'), name: z.string().trim().min(1).max(40) }),
  switchAccount: z.object({ accountId: idSchema }),
  renameAccount: z.object({ accountId: idSchema, name: z.string().trim().min(1).max(40) }),
  reorderAccounts: z.object({ accountIds: z.array(idSchema).min(1).max(1000) }),
  removeAccount: z.object({
    accountId: idSchema,
    deleteLocalData: z.boolean().default(false)
  }),
  accountLocalSummary: z.object({ accountId: idSchema }),
  login: z.object({ accountId: idSchema }),
  relogin: z.object({ accountId: idSchema }),
  cancelAuth: z.object({}),
  probeAccount: z.object({ accountId: idSchema }),
  openAccountBrowser: z.object({ accountId: idSchema }),
  openAuthor: z.object({
    platform: platformSchema,
    authorId: z.string().trim().max(200).default(''),
    author: z.string().trim().max(500).default(''),
    authorSecUid: z.string().trim().max(200).nullable().default(null),
    workId: workIdSchema.nullable().default(null),
    accountId: idSchema.nullable().default(null),
    tab: z.enum(['online', 'local']).default('online')
  }),
  authorProfile: z.object({
    platform: platformSchema,
    authorId: z.string().trim().max(200).default(''),
    authorSecUid: z.string().trim().max(200).nullable().default(null),
    authorName: z.string().trim().max(500).default(''),
    workId: workIdSchema.nullable().default(null),
    accountId: idSchema.nullable().default(null),
    online: z.boolean().default(true)
  }),

  query: querySchema,
  matchingWorks: filterSchema,
  collectionStart: z.object({ accountId: idSchema, mode: z.enum(['new', 'full']) }),
  collectionControl: z.object({
    accountId: idSchema,
    taskId: idSchema,
    action: z.enum(['pause', 'resume', 'stop'])
  }),
  favoritesStart: z.object({
    accountId: idSchema,
    mode: z.enum(['sync', 'new']).default('sync')
  }),
  favoritesControl: z.object({
    accountId: idSchema,
    taskId: idSchema,
    action: z.enum(['pause', 'resume', 'stop'])
  }),
  favoriteFolders: z.object({ accountId: idSchema }),
  unlikeWork: z.object({ accountId: idSchema, workId: workIdSchema }),
  unfavoriteWork: z.object({ accountId: idSchema, workId: workIdSchema }),

  media: z.object({ accountId: idSchema, workId: workIdSchema }),
  comments: z.object({
    accountId: idSchema,
    workId: workIdSchema,
    commentId: workIdSchema.optional(),
    cursor: cursorSchema.default('0')
  }),
  savePlayback: z.object({
    platform: platformSchema.default('douyin'),
    workId: workIdSchema,
    position: playbackPositionSchema
  }),

  preferences: z.object({ patch: preferencesPatchSchema }),
  theme: z.object({ theme: themeSchema }),
  closeToTray: z.object({ enabled: z.boolean() }),
  chooseDownloadRoot: z.object({}),
  openFolder: z.object({
    target: z.enum(['data', 'download', 'work']),
    platform: platformSchema.optional(),
    workId: workIdSchema.optional()
  }),
  copyWorkLink: z.object({ platform: platformSchema.default('douyin'), workId: workIdSchema }),
  copyAuthorLink: z.object({
    platform: platformSchema.default('douyin'),
    secUid: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{4,200}$/, '作者主页标识无效')
  }),
  openPlayer: z.object({
    entries: z
      .array(
        z.object({
          platform: platformSchema.default('douyin'),
          workId: workIdSchema,
          title: z.string().max(20_000).default(''),
          author: z.string().max(500).default(''),
          coverUrl: z.string().max(4000).nullable().default(null),
          accountId: idSchema.nullable().default(null),
          local: z.boolean().default(false),
          interaction: z.enum(['unlike', 'unfavorite']).optional()
        })
      )
      .min(1)
      .max(MAX_PLAYER_QUEUE),
    startIndex: z.number().int().min(0).max(100_000).default(0)
  }),
  openLocalPlayer: z.object({
    item: itemRefSchema,
    filter: filterSchema.extend({ scope: z.literal('downloads') }),
    libraryId: idSchema.optional(),
    authorName: z.string().max(500).optional()
  }),
  playerSession: z.object({ sessionId: z.string().uuid() }),
  localPlayerQueue: z.object({ sessionId: idSchema }),
  diagnostics: z.object({}),
  cleanExpiredData: z.object({}),

  downloadStart: z.object({
    accountId: idSchema,
    source: z.string().max(200).optional(),
    items: z.array(itemRefSchema).min(1).max(MAX_BATCH_DOWNLOAD)
  }),
  downloadControl: z.object({
    taskId: idSchema,
    action: z.enum(['pause', 'resume', 'stop', 'retry'])
  }),
  downloadTasks: z.object({}),
  downloadTaskItems: z.object({ taskId: idSchema }),
  downloadClearHistory: z.object({}),
  interactionStart: z.object({
    accountId: idSchema,
    action: z.enum(['unlike', 'unfavorite']),
    source: z.string().max(200).optional(),
    items: z.array(itemRefSchema).min(1).max(MAX_BATCH_DOWNLOAD)
  }),
  interactionControl: z.object({
    taskId: idSchema,
    action: z.enum(['pause', 'resume', 'stop', 'retry'])
  }),
  interactionTasks: z.object({}),
  interactionTaskItems: z.object({ taskId: idSchema }),
  interactionClearHistory: z.object({}),
  downloadQuery: querySchema,
  downloadItem: itemRefSchema.extend({ libraryId: idSchema.optional() }),
  downloadDelete: z.object({ platform: platformSchema, workId: workIdSchema }),
  downloadOpenFolder: z.object({ platform: platformSchema, workId: workIdSchema }),
  downloadFolders: z.object({ workId: workIdSchema.optional(), platform: platformSchema.optional() }),
  downloadFolderChange: z.discriminatedUnion('action', [
    z.object({ action: z.literal('create'), name: z.string().trim().min(1).max(40) }),
    z.object({ action: z.literal('rename'), folderId: z.number().int().positive(), name: z.string().trim().min(1).max(40) }),
    z.object({ action: z.literal('delete'), folderId: z.number().int().positive() })
  ]),
  downloadAddToFolder: z.object({
    items: z.array(itemRefSchema).min(1),
    folderIds: z.array(z.number().int().positive()).max(200).default([]),
    newFolder: z.string().trim().min(1).max(40).optional()
  }),
  downloadRemoveFromFolder: z.object({
    folderId: z.number().int().positive(),
    items: z.array(itemRefSchema).min(1)
  })
}
export type Command = keyof typeof commands

export interface Account {
  id: string
  platform: string
  name: string
  remoteId: string | null
  nickname: string | null
  avatarUrl: string | null
  createdAt: number
  lastVerifiedAt: number | null
}

export interface LocalAccount {
  accountId: string
  platform: string
  name: string
  nickname: string | null
  avatarUrl: string | null
  updatedAt: number
  itemCount: number
}

export interface Work {
  platform: string
  id: string
  title: string
  author: string
  authorId: string
  authorSecUid: string | null
  publishedAt: number
  coverUrl: string | null
  mediaType: 'video' | 'gallery'
  isLive: boolean
  durationMs: number | null
  xsecToken?: string | null
  firstSeen?: number
  downloaded?: boolean
  inFolders?: number
}

export interface LibraryPage {
  items: Work[]
  total: number
  years: number[]
}

export interface DownloadPage {
  libraryId?: string
  items: DownloadItemInfo[]
  total: number
  years: number[]
}

export interface WorkStats {
  likeCount: number
  commentCount: number
  collectCount: number
  shareCount: number
}

export interface AuthorTarget {
  platform: string
  authorId: string
  author: string
  authorSecUid: string | null
  workId: string | null
  accountId: string | null
  tab: 'online' | 'local'
}

export interface AuthorProfile {
  platform: string
  authorId: string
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

export interface MediaImageSource {
  url: string
  liveUrl: string | null
}

export interface MediaDetail {
  work: Work
  liked: boolean | null
  collected: boolean | null
  videos: string[]
  images: MediaImageSource[]
  music: string | null
  tags: string[]
  stats: WorkStats | null
  progress: PlaybackPosition | null
}

export type CommentMediaSource = { url: string; type: 'image' | 'video' }
export interface WorkComment {
  id: string
  text: string
  author: string
  avatarUrl: string | null
  attachments: CommentMediaSource[][]
  publishedAt: number | null
  likes: number
  /** null means the platform confirms replies exist without providing a count. */
  replies: number | null
}
export interface CommentPage {
  items: WorkComment[]
  nextCursor: string | null
}

export interface CollectionTask {
  id: string
  accountId: string
  platform: string
  mode: 'new' | 'full'
  phase: 'head' | 'backfill'
  status: 'running' | 'paused' | 'stopped' | 'completed'
  cursor: string
  backfillCursor: string | null
  pages: number
  received: number
  added: number
  reason: string | null
  errorCode: string | null
  updatedAt: number
}

export interface FavoritesTask {
  id: string
  accountId: string
  platform: string
  stage: 'all' | 'new' | 'folders' | 'folder'
  folderId: string | null
  folderTitle?: string | null
  cursor: string
  status: 'running' | 'paused' | 'stopped' | 'completed'
  pages: number
  received: number
  added: number
  foldersDone: number
  foldersTotal: number
  reason: string | null
  errorCode: string | null
  updatedAt: number
}

export interface FavoriteFolder {
  id: string
  title: string
  remoteCount: number
  localCount: number
  coverUrl: string | null
}

export interface AuthState {
  accountId: string
  kind: 'login' | 'verification'
  status: 'waiting' | 'checking' | 'failed'
  message: string
  code: string | null
}

export type EngineStatus = 'stopped' | 'starting' | 'ready' | 'visible' | 'failed'
export interface EngineState {
  status: EngineStatus
  accountId: string | null
}

export type DownloadTaskStatus = 'waiting' | 'running' | 'paused' | 'stopped' | 'completed' | 'partial' | 'failed'
export type DownloadItemStatus = 'queued' | 'downloading' | 'completed' | 'partial' | 'failed' | 'stopped'
export type DownloadFileStatus = 'pending' | 'downloading' | 'completed' | 'failed'
export type DownloadFileKind = 'video' | 'image' | 'live' | 'music' | 'cover' | 'archive'

export interface DownloadTask {
  id: string
  accountId: string
  platform: string
  source: string | null
  status: DownloadTaskStatus
  total: number
  pending: number
  inflight: number
  success: number
  skipped: number
  failed: number
  errorReason: string | null
  createdAt: number
  updatedAt: number
  finishedAt: number | null
}

export interface DownloadTaskItem {
  taskId: string
  platform: string
  workId: string
  title: string
  coverUrl: string | null
  position: number
  status: 'pending' | 'inflight' | 'completed' | 'skipped' | 'failed' | 'stopped'
  reason: string | null
  errorCode: string | null
  updatedAt: number
}

export type InteractionAction = 'unlike' | 'unfavorite'
export type InteractionTaskStatus = DownloadTaskStatus
export type InteractionTaskItemStatus =
  | 'pending'
  | 'inflight'
  | 'completed'
  | 'skipped'
  | 'failed'
  | 'stopped'

export interface InteractionTask {
  id: string
  accountId: string
  platform: string
  action: InteractionAction
  source: string | null
  status: InteractionTaskStatus
  total: number
  pending: number
  inflight: number
  success: number
  skipped: number
  failed: number
  errorReason: string | null
  createdAt: number
  updatedAt: number
  finishedAt: number | null
}

export interface InteractionTaskItem {
  taskId: string
  platform: string
  workId: string
  title: string
  coverUrl: string | null
  position: number
  status: InteractionTaskItemStatus
  reason: string | null
  errorCode: string | null
  updatedAt: number
}

export interface DownloadItemInfo {
  platform: string
  workId: string
  title: string
  author: string
  authorId: string
  authorSecUid: string | null
  publishedAt: number
  coverUrl: string | null
  mediaType: 'video' | 'gallery'
  isLive: boolean
  durationMs: number | null
  likeCount: number | null
  commentCount: number | null
  collectCount: number | null
  shareCount: number | null
  sourceUrl: string | null
  sourceAccountId: string | null
  sourceType: string | null
  status: DownloadItemStatus
  dirPath: string | null
  totalFiles: number
  completedFiles: number
  totalBytes: number
  downloadedBytes: number
  videoWidth: number | null
  videoHeight: number | null
  videoFps: number | null
  videoBitrate: number | null
  videoCodec: string | null
  qualityLabel: string | null
  errorReason: string | null
  createdAt: number
  updatedAt: number
  completedAt: number | null
  tags?: string[]
  folderIds?: number[]
}

export interface DownloadFileInfo {
  id: number
  platform: string
  workId: string
  kind: DownloadFileKind
  indexNo: number
  fileName: string
  filePath: string
  mimeType: string | null
  sizeBytes: number | null
  downloadedBytes: number
  width: number | null
  height: number | null
  status: DownloadFileStatus
  error: string | null
  url: string | null
}

export interface DownloadItemDetail {
  libraryId?: string
  item: DownloadItemInfo
  files: DownloadFileInfo[]
  progress: PlaybackPosition | null
  accountName: string | null
}

export interface DownloadFolder {
  id: number
  title: string
  count: number
  included: boolean
}

export interface DownloadProgressSummary {
  taskId: string
  itemsTotal: number
  itemsDone: number
  itemsFailed: number
  bytesDone: number
  bytesTotal: number
}

export interface Snapshot {
  platform: string
  accounts: Account[]
  localAccounts: LocalAccount[]
  activeAccountId: string | null
  engine: EngineState
  authentication: AuthState | null
  collection: CollectionTask | null
  favorites: FavoritesTask | null
  downloadTask: DownloadTask | null
  interactionTask: InteractionTask | null
  downloadProgress: DownloadProgressSummary | null
  downloadProgressByTask: Record<string, DownloadProgressSummary>
  downloadRevision: number
  theme: Theme
  preferences: AppPreferences
  libraryRevision: number
  downloadRoot: string | null
  localDatabasePath: string | null
  version: string
}

export interface Diagnostics {
  electron: string
  chromium: string
  node: string
  sqlite: string
  packaged: boolean
  processes: { type: string; memoryMB: number }[]
}

export interface CleanupItemResult {
  id: string
  unit: string
  count: number
  freedBytes?: number
  failed?: number
}

export interface Outputs {
  snapshot: Snapshot
  createAccount: Account
  switchAccount: null
  renameAccount: Account
  reorderAccounts: Account[]
  removeAccount: null
  accountLocalSummary: { count: number; totalBytes: number }
  login: null
  relogin: null
  cancelAuth: null
  probeAccount: Account
  openAccountBrowser: null
  openAuthor: null
  authorProfile: AuthorProfile
  cleanExpiredData: { items: CleanupItemResult[] }
  query: LibraryPage
  matchingWorks: Work[]
  collectionStart: CollectionTask
  collectionControl: CollectionTask | null
  favoritesStart: FavoritesTask
  favoritesControl: FavoritesTask | null
  favoriteFolders: FavoriteFolder[]
  unlikeWork: { changed: boolean }
  unfavoriteWork: { changed: boolean }
  media: MediaDetail
  comments: CommentPage
  savePlayback: null
  preferences: AppPreferences
  theme: null
  closeToTray: null
  chooseDownloadRoot: { path: string; localLibraryExists: boolean } | null
  openFolder: null
  copyWorkLink: null
  copyAuthorLink: null
  openPlayer: null
  openLocalPlayer: string | null
  playerSession: PlayerQueue & { initialDetail?: DownloadItemDetail }
  localPlayerQueue: PlayerQueue | null
  diagnostics: Diagnostics
  downloadStart: DownloadTask
  downloadControl: DownloadTask
  downloadTasks: DownloadTask[]
  downloadTaskItems: DownloadTaskItem[]
  downloadClearHistory: null
  interactionStart: InteractionTask
  interactionControl: InteractionTask
  interactionTasks: InteractionTask[]
  interactionTaskItems: InteractionTaskItem[]
  interactionClearHistory: null
  downloadQuery: DownloadPage
  downloadItem: DownloadItemDetail
  downloadDelete: null
  downloadOpenFolder: null
  downloadFolders: DownloadFolder[]
  downloadFolderChange: null
  downloadAddToFolder: { count: number }
  downloadRemoveFromFolder: { removed: number }
}

export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; retryAt?: number } }

export interface PlayerQueue {
  entries: PlayerQueueEntry[]
  startIndex: number
}

export interface PlayerQueueEntry {
  platform: string
  workId: string
  title: string
  author: string
  coverUrl: string | null
  accountId: string | null
  local: boolean
  interaction?: 'unlike' | 'unfavorite'
}

export type WindowControlAction = 'minimize' | 'maximize' | 'close'

export interface WindowState {
  maximized: boolean
}

export type UpdateStatus =
  | 'idle'
  | 'disabled'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error'

export interface UpdateState {
  status: UpdateStatus
  currentVersion: string
  version: string | null
  percent: number | null
  message: string | null
}

export interface UpdateAPI {
  state(): Promise<UpdateState | null>
  check(): Promise<UpdateState | null>
  download(): Promise<UpdateState | null>
  install(): Promise<void>
  onState(callback: (state: UpdateState) => void): () => void
}

export interface DesktopAPI {
  invoke<K extends Command>(
    command: K,
    input: z.input<(typeof commands)[K]>
  ): Promise<Result<Outputs[K]>>
  onChanged(callback: () => void): () => void
  closeWindow(): void
  windowControl(action: WindowControlAction): void
  onWindowState(callback: (state: WindowState) => void): () => void
  updater: UpdateAPI
}
