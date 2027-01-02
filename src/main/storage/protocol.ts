import type {
  Account,
  CollectionTask,
  DownloadFileInfo,
  DownloadFileKind,
  DownloadFolder,
  DownloadItemDetail,
  DownloadItemInfo,
  DownloadPage,
  DownloadTask,
  DownloadTaskItem,
  FavoriteFolder,
  FavoritesTask,
  Filter,
  ItemRef,
  PlayerQueue,
  InteractionAction,
  InteractionTask,
  InteractionTaskItem,
  LibraryPage,
  LocalAccount,
  PlaybackPosition,
  Query,
  Theme,
  Work
} from '../../shared/contracts'
import type {
  AppPreferences,
  DownloadContentPreferences
} from '../../shared/preferences'

export interface PreferencesUpdate {
  theme?: Theme
  downloadRoot?: string
  parallelDownloads?: boolean
  downloadConcurrency?: number
  downloadContent?: Partial<DownloadContentPreferences>
  closeToTray?: boolean
  playback?: {
    volume?: number
    speed?: number
    continuous?: boolean
    autoplay?: boolean
    seekStep?: number
    shortcuts?: Partial<Record<string, string>>
  }
}

export interface DownloadFileSpec {
  kind: DownloadFileKind
  indexNo: number
  fileName: string
  filePath: string
  mimeType: string | null
  sizeBytes: number | null
  width: number | null
  height: number | null
}

export interface LocalAccountSnapshot {
  accountId: string
  platform: string
  name: string
  nickname: string | null
  avatarUrl: string | null
  remoteId: string | null
  updatedAt: number
}

export interface WorkSeed {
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
}

export const LOCAL_STORAGE_METHODS: ReadonlySet<string> = new Set([
  'downloadSaveItemMeta',
  'downloadEnsureItem',
  'downloadFileReset',
  'downloadSaveFiles',
  'downloadFilesByItem',
  'downloadFileProgress',
  'downloadFileComplete',
  'downloadFileFailed',
  'downloadUpdateItemStatus',
  'downloadQuery',
  'localPlayerQueue',
  'downloadItem',
  'downloadItemDetail',
  'downloadDeleteItem',
  'downloadFileById',
  'downloadFolders',
  'downloadFolderChange',
  'downloadAddToFolder',
  'downloadRemoveFromFolder',
  'downloadedOf',
  'localRootSet',
  'localAccountSync',
  'localAccounts',
  'localAccount',
  'localAccountSummary',
  'localAccountDeleteData'
])

export interface DownloadItemMetaInput {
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
  sourceType: string | null
  videoWidth: number | null
  videoHeight: number | null
  videoFps: number | null
  videoBitrate: number | null
  videoCodec: string | null
  qualityLabel: string | null
  tags: string[]
}

export interface Inputs {
  sqliteVersion: undefined
  close: undefined
  accounts: undefined
  reorderAccounts: { accountIds: string[] }
  createAccount: { id: string; platform: string; name: string; now: number }
  renameAccount: { accountId: string; name: string }
  deleteAccount: { accountId: string }
  setAccountVerification: { accountId: string; verifiedAt: number | null }
  bindAccount: {
    accountId: string
    remoteId: string
    nickname: string
    avatarUrl: string | null
    verifiedAt: number
    expectedVerifiedAt?: number
  }
  account: { accountId: string }
  preferences: undefined
  updatePreferences: PreferencesUpdate
  setting: { key: string; value?: string }
  windowState: { state?: unknown }
  theme: { theme: Theme }

  checkpoint: { accountId: string }
  collection: { accountId: string }
  collectionCreate: { accountId: string; id: string; mode: 'new' | 'full' }
  collectionUpdate: {
    accountId: string
    taskId: string
    status: CollectionTask['status']
    reason: string | null
    errorCode?: string | null
  }
  collectionAbort: { accountId: string; taskId: string }
  saveCollectionPage: {
    accountId: string
    taskId: string
    remoteId: string
    checkpointCursor: string
    requestCursor: string
    traversedCursors: string[]
    items: Work[]
    cursor: string
    hasMore: boolean
  }

  favorites: { accountId: string }
  favoritesCreate: { accountId: string; id: string; stage?: 'all' | 'new' }
  favoritesUpdate: {
    accountId: string
    taskId: string
    status: FavoritesTask['status']
    reason: string | null
    errorCode?: string | null
  }
  favoritesAbort: { accountId: string; taskId: string }
  favoritesSavePage: {
    accountId: string
    taskId: string
    remoteId: string
    stage: 'all' | 'new' | 'folders' | 'folder'
    folderId: string | null
    requestCursor: string
    cursor: string
    hasMore: boolean
    items?: Work[]
    folders?: { id: string; title: string; remoteCount: number; coverUrl?: string | null }[]
    traversedCursors?: string[]
  }
  favoriteFolders: { accountId: string }
  accountItemRemove: { accountId: string; platform: string; workId: string }
  savedItemRemove: { accountId: string; platform: string; workId: string }

  query: Query
  matchingWorks: Filter
  workCover: { platform: string; workId: string; coverUrl: string }
  workType: { platform: string; workId: string }
  workToken: { platform: string; workId: string }
  saveWorkToken: { platform: string; workId: string; token: string }
  workListKind: { accountId: string; workId: string }
  workSeeds: { items: { platform: string; workId: string }[] }
  localRootSet: { root: string | null }
  localAccountSync: { accounts: LocalAccountSnapshot[] }
  localAccounts: undefined
  localAccount: { accountId: string }
  localAccountSummary: { accountId: string }
  localAccountDeleteData: { accountId: string }
  orphanSettingsClean: { accountIds: string[] }
  settingsClean: { exactKeys?: string[]; prefixes?: string[] }

  playbackPosition: { platform: string; workId: string }
  savePlayback: { platform: string; workId: string; position: PlaybackPosition }

  downloadedOf: { items: { platform: string; workId: string }[] }

  downloadCreateTask: {
    id: string
    accountId: string
    platform: string
    source: string | null
    items: { platform: string; workId: string; title?: string; coverUrl?: string | null }[]
    now: number
  }
  downloadTasks: undefined
  downloadTask: { taskId: string }
  downloadTaskItems: { taskId: string }
  downloadNextTask: undefined
  downloadClaimNext: undefined
  downloadControlTask: {
    taskId: string
    action: 'pause' | 'stop' | 'resume' | 'retry'
    errorReason?: string
  }
  downloadFinishItem: {
    taskId: string
    platform: string
    workId: string
    status: 'pending' | 'completed' | 'failed' | 'skipped'
    reason: string | null
    errorCode: string | null
  }
  downloadUpdateTask: {
    taskId: string
    status?: DownloadTask['status']
    errorReason?: string | null
    finishedAt?: number | null
    expectStatus?: DownloadTask['status']
  }
  downloadTaskItemStatus: {
    taskId: string
    platform: string
    workId: string
    status: DownloadTaskItem['status']
    reason?: string | null
    errorCode?: string | null
  }
  downloadRecalcTask: { taskId: string; now: number }
  downloadClearTasks: undefined
  interactionCreateTask: {
    id: string
    accountId: string
    platform: string
    action: InteractionAction
    source: string | null
    items: { platform: string; workId: string; title?: string; coverUrl?: string | null }[]
    now: number
  }
  interactionTasks: undefined
  interactionTask: { taskId: string }
  interactionTaskItems: { taskId: string }
  interactionNextTask: undefined
  interactionUpdateTask: {
    taskId: string
    status?: InteractionTask['status']
    errorReason?: string | null
    finishedAt?: number | null
    expectStatus?: InteractionTask['status']
  }
  interactionTaskItemStatus: {
    taskId: string
    platform: string
    workId: string
    status: InteractionTaskItem['status']
    reason?: string | null
    errorCode?: string | null
  }
  interactionRecalcTask: { taskId: string; now: number }
  interactionClearTasks: undefined
  downloadSaveItemMeta: {
    platform: string
    workId: string
    sourceAccountId: string
    meta: DownloadItemMetaInput
    now: number
  }
  downloadEnsureItem: {
    platform: string
    workId: string
    sourceAccountId: string
    sourceType: string | null
    seed?: WorkSeed | null
    now: number
  }
  downloadFileReset: { fileId: number }
  downloadSaveFiles: { platform: string; workId: string; files: DownloadFileSpec[] }
  downloadFilesByItem: { platform: string; workId: string }
  downloadFileProgress: {
    fileId: number
    downloadedBytes: number
    sizeBytes?: number | null
    mimeType?: string | null
    status?: DownloadFileInfo['status']
    error?: string | null
  }
  downloadFileComplete: {
    fileId: number
    fileName: string
    filePath: string
    mimeType: string | null
    sizeBytes: number
    now: number
  }
  downloadFileFailed: { fileId: number; error: string }
  downloadUpdateItemStatus: {
    platform: string
    workId: string
    status: DownloadItemInfo['status']
    downloadedBytes?: number
    completedFiles?: number
    errorReason?: string | null
    now: number
  }
  downloadQuery: Query
  localPlayerQueue: { filter: Filter; item: ItemRef }
  downloadItem: { platform: string; workId: string }
  downloadItemDetail: { platform: string; workId: string }
  downloadDeleteItem: { platform: string; workId: string }
  downloadFileById: { fileId: number }
  downloadFolders: { workId?: string; platform?: string }
  downloadFolderChange:
    | { action: 'create'; name: string }
    | { action: 'rename'; folderId: number; name: string }
    | { action: 'delete'; folderId: number }
  downloadAddToFolder: {
    items: { platform: string; workId: string }[]
    folderIds: number[]
    newFolder?: string
  }
  downloadRemoveFromFolder: { folderId: number; items: { platform: string; workId: string }[] }
}

export interface Replies {
  sqliteVersion: string
  close: null
  accounts: Account[]
  reorderAccounts: Account[]
  createAccount: Account
  renameAccount: Account
  deleteAccount: null
  setAccountVerification: number | null
  bindAccount: Account
  account: Account
  preferences: AppPreferences
  updatePreferences: AppPreferences
  setting: string | null
  windowState: unknown
  theme: null

  checkpoint: { cursor: string; hasMore: boolean } | null
  collection: CollectionTask | null
  collectionCreate: CollectionTask
  collectionUpdate: CollectionTask
  collectionAbort: null
  saveCollectionPage: CollectionTask

  favorites: FavoritesTask | null
  favoritesCreate: FavoritesTask
  favoritesUpdate: FavoritesTask
  favoritesAbort: null
  favoritesSavePage: FavoritesTask
  favoriteFolders: FavoriteFolder[]
  accountItemRemove: { removed: number }
  savedItemRemove: { removed: number }

  query: LibraryPage
  matchingWorks: Work[]
  workCover: { updated: boolean }
  workType: { mediaType: 'video' | 'gallery' } | null
  workToken: string | null
  saveWorkToken: null
  workListKind: 'likes' | 'favorites' | null
  workSeeds: WorkSeed[]
  localRootSet: null
  localAccountSync: null
  localAccounts: LocalAccount[]
  localAccount: LocalAccount | null
  localAccountSummary: { count: number; totalBytes: number }
  localAccountDeleteData: {
    dirs: { workId: string; dirPath: string | null }[]
    filePaths: string[]
  }
  orphanSettingsClean: { removed: number }
  settingsClean: { removed: number }

  playbackPosition: PlaybackPosition | null
  savePlayback: null

  downloadedOf: string[]

  downloadCreateTask: DownloadTask
  downloadTasks: DownloadTask[]
  downloadTask: DownloadTask | null
  downloadTaskItems: DownloadTaskItem[]
  downloadNextTask: DownloadTask | null
  downloadClaimNext: { task: DownloadTask; item: DownloadTaskItem } | null
  downloadControlTask: DownloadTask
  downloadFinishItem: DownloadTask
  downloadUpdateTask: DownloadTask
  downloadTaskItemStatus: DownloadTaskItem
  downloadRecalcTask: DownloadTask
  downloadClearTasks: null
  interactionCreateTask: InteractionTask
  interactionTasks: InteractionTask[]
  interactionTask: InteractionTask | null
  interactionTaskItems: InteractionTaskItem[]
  interactionNextTask: InteractionTask | null
  interactionUpdateTask: InteractionTask
  interactionTaskItemStatus: InteractionTaskItem
  interactionRecalcTask: InteractionTask
  interactionClearTasks: null
  downloadSaveItemMeta: null
  downloadEnsureItem: null
  downloadFileReset: null
  downloadSaveFiles: DownloadFileInfo[]
  downloadFilesByItem: DownloadFileInfo[]
  downloadFileProgress: null
  downloadFileComplete: null
  downloadFileFailed: null
  downloadUpdateItemStatus: null
  downloadQuery: DownloadPage
  localPlayerQueue: PlayerQueue | null
  downloadItem: DownloadItemInfo | null
  downloadItemDetail: DownloadItemDetail | null
  downloadDeleteItem: { dirPath: string | null; filePaths: string[] }
  downloadFileById: DownloadFileInfo | null
  downloadFolders: DownloadFolder[]
  downloadFolderChange: null
  downloadAddToFolder: { count: number }
  downloadRemoveFromFolder: { removed: number }
}
