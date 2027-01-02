import { app, clipboard, dialog, shell } from 'electron'
import type { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, promises as fs, statSync } from 'node:fs'
import { basename, isAbsolute, join, resolve, sep } from 'node:path'
import {
  commands,
  platformLabel,
  type Account,
  type AuthorProfile,
  type AuthorTarget,
  type Command,
  type Diagnostics,
  type ItemRef,
  type Outputs,
  type PlayerQueue,
  type Snapshot,
  type Theme
} from '../shared/contracts'
import {
  themeSchema,
  type AppPreferences,
  type DownloadContentPreferences
} from '../shared/preferences'
import { AppError } from './errors'
import {
  clearAccountLoginData,
  closeAccountBrowserWindow,
  openAccountBrowserWindow
} from './account-browser'
import { runExpiredDataCleanup } from './cleanup'
import type { Database } from './storage/client'
import { DouyinAdapter } from './platforms/douyin/adapter'
import { DouyinEngine } from './platforms/douyin/engine'
import { XhsAdapter } from './platforms/xhs/adapter'
import { XhsEngine } from './platforms/xhs/engine'
import { PixivAdapter } from './platforms/pixiv/adapter'
import { PixivEngine } from './platforms/pixiv/engine'
import { PlatformRouter } from './platforms/router'
import { getAdapter, registerAdapter } from './platforms'
import { AuthService } from './services/auth'
import { CollectionService } from './services/collection'
import { FavoritesService } from './services/favorites'
import { DownloadManager } from './services/downloads'
import { InteractionTaskManager } from './services/interactions'

const ACTIVE_ACCOUNT_KEY = 'activeAccountId'

interface AuthorProfileInput {
  platform: string
  authorId: string
  authorSecUid: string | null
  authorName: string
  workId: string | null
  accountId: string | null
}

interface PlayerSession {
  initial: Outputs['playerSession']
  queue?: Promise<PlayerQueue | null>
}

function parseTheme(value: string | null): Theme {
  const parsed = themeSchema.safeParse(value)
  return parsed.success ? parsed.data : 'light'
}

export class Application {
  private readonly router: PlatformRouter
  private readonly auth: AuthService
  private readonly collection: CollectionService
  private readonly favorites: FavoritesService
  private readonly downloads: DownloadManager
  private readonly interactions: InteractionTaskManager
  private readonly pixivEngine: PixivEngine
  private preferencesCache: AppPreferences | null = null
  private closeToTrayEnabled = true
  private libraryRevision = 0
  private changeTimer: ReturnType<typeof setTimeout> | null = null
  private changePending = false
  private readonly authorProfiles = new Map<string, { at: number; profile: AuthorProfile }>()
  private readonly authorProfilePending = new Map<string, Promise<AuthorProfile>>()
  private readonly playerSessions = new Map<string, PlayerSession>()

  constructor(
    private readonly deps: {
      db: Database
      userData: string
      broadcastChanged: () => void
      parent: () => BrowserWindow | null
      openPlayerWindow: (sessionId: string) => void
      openAuthorWindow: (target: AuthorTarget) => void
    }
  ) {
    const douyinEngine = new DouyinEngine(
      () => this.notify(),
      () => this.deps.parent()
    )
    const douyinAdapter = new DouyinAdapter(douyinEngine)
    const xhsEngine = new XhsEngine(
      () => this.notify(),
      () => this.deps.parent()
    )
    const xhsAdapter = new XhsAdapter(xhsEngine, {
      remoteIdOf: async (accountId) => {
        const account = await this.deps.db.call('account', { accountId }).catch(() => null)
        return account?.remoteId ?? null
      },
      tokenOf: async (workId) =>
        (await this.deps.db.call('workToken', { platform: 'xhs', workId })) as string | null,
      titleOf: async (workId) => {
        const [seed] = await this.deps.db.call('workSeeds', {
          items: [{ platform: 'xhs', workId }]
        })
        return seed?.title ?? null
      },
      rememberToken: async (workId, token) => {
        await this.deps.db.call('saveWorkToken', { platform: 'xhs', workId, token })
      },
      listKindOf: async (accountId, workId) =>
        await this.deps.db.call('workListKind', { accountId, workId })
    })
    const pixivEngine = new PixivEngine(
      () => this.notify(),
      () => this.deps.parent()
    )
    this.pixivEngine = pixivEngine
    const pixivAdapter = new PixivAdapter(pixivEngine, {
      remoteIdOf: async (accountId) => {
        const account = await this.deps.db.call('account', { accountId }).catch(() => null)
        return account?.remoteId ?? null
      }
    })
    this.router = new PlatformRouter([douyinAdapter, xhsAdapter, pixivAdapter])
    registerAdapter(douyinAdapter)
    registerAdapter(xhsAdapter)
    registerAdapter(pixivAdapter)
    this.auth = new AuthService({
      adapter: this.router,
      db: this.deps.db,
      changed: () => this.notify(),
      accountBound: (account) => void this.syncLocalAccounts([account])
    })
    const onAuthRequired = (accountId: string, kind: 'login' | 'verification') => {
      void this.auth.start(accountId, kind)
    }
    this.collection = new CollectionService({
      adapter: this.router,
      db: this.deps.db,
      changed: () => this.notify(),
      onAuthRequired
    })
    this.favorites = new FavoritesService({
      adapter: this.router,
      db: this.deps.db,
      changed: () => this.notify(),
      onAuthRequired
    })
    this.downloads = new DownloadManager({
      db: this.deps.db,
      changed: () => this.notify(),
      libraryChanged: () => {
        this.libraryRevision += 1
      },
      getDownloadRoot: () => this.downloadRoot(),
      getConcurrency: () =>
        this.preferencesCache?.parallelDownloads ? this.preferencesCache.downloadConcurrency : 1,
      getContentPrefs: () => this.contentPrefs(),
      onAuthRequired
    })
    this.interactions = new InteractionTaskManager({
      db: this.deps.db,
      changed: () => this.notify(),
      onAuthRequired,
      perform: (accountId, workId, action) =>
        this.performInteraction(accountId, workId, action, false)
    })
    this.router.setAttentionHandler((event) => {
      if (event.type === 'closed') this.auth.handleWindowClosed(event.accountId)
    })
  }

  async init(): Promise<void> {
    const accounts = await this.deps.db.call('accounts', undefined)
    for (const account of accounts) this.router.bindAccount(account.id, account.platform)
    this.preferencesCache = await this.deps.db.call('preferences', undefined)
    await this.syncLocalAccounts(accounts)
  }

  private async syncLocalAccounts(accounts: Account[]): Promise<void> {
    if (!accounts.length) return
    const now = Date.now()
    await this.deps.db
      .call('localAccountSync', {
        accounts: accounts.map((account) => ({
          accountId: account.id,
          platform: account.platform,
          name: account.name,
          nickname: account.nickname,
          avatarUrl: account.avatarUrl,
          remoteId: account.remoteId,
          updatedAt: now
        }))
      })
      .catch(() => undefined)
  }

  releasePlayerSession(sessionId: string): void {
    this.playerSessions.delete(sessionId)
  }

  private openPlayer(initial: Outputs['playerSession']) {
    const sessionId = randomUUID()
    const session: PlayerSession = { initial }
    this.playerSessions.set(sessionId, session)
    try {
      this.deps.openPlayerWindow(sessionId)
    } catch (error) {
      this.playerSessions.delete(sessionId)
      throw error
    }
    return session
  }

  private checkLibrary(libraryId?: string): void {
    if (libraryId && libraryId !== this.deps.db.localLibraryId)
      throw new AppError('LIBRARY_CHANGED', '本地库已切换，请重新选择作品。')
  }

  private async downloadItem(item: ItemRef, libraryId = this.deps.db.localLibraryId) {
    const db = this.deps.db
    this.checkLibrary(libraryId)
    const detail = await db.call('downloadItemDetail', item)
    if (!detail) throw new AppError('DOWNLOAD_ITEM_MISSING', '下载记录不存在。')
    const accountId = detail.item.sourceAccountId
    if (!detail.accountName && accountId) {
      const account = await db.call('account', { accountId }).catch(() => null)
      if (account) {
        detail.accountName = account.name
      } else {
        const localAccount = await db.call('localAccount', { accountId }).catch(() => null)
        if (localAccount) detail.accountName = localAccount.nickname || localAccount.name
      }
    }
    detail.progress = await db.call('playbackPosition', item).catch(() => null)
    this.checkLibrary(libraryId)
    detail.libraryId = libraryId
    if (detail.item.coverUrl) detail.item.coverUrl += `?library=${libraryId}`
    for (const file of detail.files) {
      if (file.url) file.url += `?library=${libraryId}`
    }
    return detail
  }

  closeToTray(): boolean {
    return this.closeToTrayEnabled
  }

  async pixivMediaCookie(url: string): Promise<string | null> {
    try {
      const host = new URL(url).hostname
      if (!/(?:^|\.)(?:pximg\.net|pixiv\.org)$/.test(host)) return null
      const accounts = await this.deps.db.call('accounts', undefined)
      const activeId = await this.deps.db.call('setting', { key: ACTIVE_ACCOUNT_KEY })
      const account =
        accounts.find((item) => item.platform === 'pixiv' && item.id === activeId) ??
        accounts.find((item) => item.platform === 'pixiv')
      if (!account) return null
      const partition = this.pixivEngine.sessionFor(account.id)
      const cookieNames = new Map<string, string>()
      for (const cookieUrl of ['https://www.pixiv.net/', 'https://i.pximg.net/']) {
        const cookies = await partition.cookies.get({ url: cookieUrl })
        for (const cookie of cookies) {
          if (cookie.value && !cookieNames.has(cookie.name))
            cookieNames.set(cookie.name, cookie.value)
        }
      }
      if (!cookieNames.size) return null
      return [...cookieNames.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
    } catch {
      return null
    }
  }

  private downloadRoot(): string | null {
    const root = this.preferencesCache?.downloadRoot?.trim()
    return root ? root : null
  }

  private async pickDownloadRoot(
    ensureIdle = true
  ): Promise<{ path: string; localLibraryExists: boolean } | null> {
    if (ensureIdle) {
      const tasks = await this.deps.db.call('downloadTasks', undefined)
      if (tasks.some((task) => task.inflight || task.status === 'waiting' || task.status === 'running')) {
        throw new AppError(
          'DOWNLOAD_BUSY',
          '有下载任务正在进行，请先暂停或停止下载后再更改下载目录。'
        )
      }
    }
    const options: Electron.OpenDialogOptions = {
      title: '选择 CollectHub 下载目录',
      properties: ['openDirectory', 'createDirectory']
    }
    const parent = this.deps.parent()
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    const selected = result.filePaths[0]
    await fs.mkdir(selected, { recursive: true })
    const localLibraryExists = existsSync(join(resolve(selected), 'local-library.db'))
    const previousRoot = this.preferencesCache?.downloadRoot ?? ''
    this.preferencesCache = await this.deps.db.call('updatePreferences', {
      downloadRoot: selected
    })
    try {
      await this.deps.db.syncLocalLibraryLocation?.(selected, this.deps.userData)
    } catch (error) {
      try {
        this.preferencesCache = await this.deps.db.call('updatePreferences', {
          downloadRoot: previousRoot
        })
      } catch {
        /* 保留切换本地库位置时的原始错误 */
      }
      throw error
    }
    await this.syncLocalAccounts(await this.deps.db.call('accounts', undefined))
    this.libraryRevision += 1
    this.notify()
    return { path: selected, localLibraryExists }
  }

  private contentPrefs(): DownloadContentPreferences {
    return (
      this.preferencesCache?.downloadContent ?? {
        video: true,
        images: true,
        liveVideos: true,
        music: true,
        cover: true
      }
    )
  }

  notify(immediate = false): void {
    if (immediate) {
      if (this.changeTimer) clearTimeout(this.changeTimer)
      this.changeTimer = null
      this.changePending = false
      this.deps.broadcastChanged()
      return
    }
    if (this.changePending) return
    this.changePending = true
    this.changeTimer = setTimeout(() => {
      this.changePending = false
      this.changeTimer = null
      this.deps.broadcastChanged()
    }, 140)
  }

  private async snapshot(): Promise<Snapshot> {
    const db = this.deps.db
    const accounts = await db.call('accounts', undefined)
    const preferences =
      this.preferencesCache ?? (await db.call('preferences', undefined))
    const theme = parseTheme(await db.call('setting', { key: 'theme' }))
    let activeAccountId: string | null = await db.call('setting', { key: ACTIVE_ACCOUNT_KEY })
    if (!activeAccountId || !accounts.some((account) => account.id === activeAccountId)) {
      activeAccountId = accounts[0]?.id ?? null
    }
    const activeAccount = accounts.find((account) => account.id === activeAccountId) ?? null
    const collection = activeAccountId
      ? await db.call('collection', { accountId: activeAccountId })
      : null
    const favorites = activeAccountId
      ? await db.call('favorites', { accountId: activeAccountId })
      : null
    const localAccounts = await db.call('localAccounts', undefined).catch(() => [])
    const tasks = await db.call('downloadTasks', undefined)
    const activeTasks = tasks
      .filter((task) => ['waiting', 'running', 'paused'].includes(task.status))
      .sort((a, b) => a.createdAt - b.createdAt)
    const downloadTask =
      activeTasks.find((task) => task.status === 'running') ??
      activeTasks.find((task) => task.status === 'waiting') ?? activeTasks[0] ?? tasks[0] ?? null
    const downloadProgressByTask = this.downloads.currentSummaries(activeTasks)
    const interactionTasks = await db.call('interactionTasks', undefined)
    const activeInteractionTasks = interactionTasks
      .filter((task) => ['waiting', 'running', 'paused'].includes(task.status))
      .sort((a, b) => a.createdAt - b.createdAt)
    const interactionTask =
      activeInteractionTasks.find((task) => task.status !== 'paused') ??
      activeInteractionTasks[0] ??
      interactionTasks[0] ??
      null
    return {
      platform: activeAccount?.platform ?? 'douyin',
      accounts,
      localAccounts,
      activeAccountId,
      engine: this.router.engineState(activeAccountId),
      authentication: this.auth.getState(),
      collection,
      favorites,
      downloadTask,
      interactionTask,
      downloadProgress: downloadTask ? downloadProgressByTask[downloadTask.id] ?? null : null,
      downloadProgressByTask,
      downloadRevision: this.downloads.revision,
      theme,
      preferences,
      libraryRevision: this.libraryRevision,
      downloadRoot: this.downloadRoot(),
      localDatabasePath: this.deps.db.localFilePath?.() ?? null,
      version: app.getVersion()
    }
  }

  private baseAuthorProfile(input: AuthorProfileInput): AuthorProfile {
    return {
      platform: input.platform,
      authorId: input.authorId,
      nickname: input.authorName,
      avatarUrl: null,
      bannerUrl: null,
      signature: null,
      followerCount: null,
      followingCount: null,
      likeCount: null,
      workCount: null,
      location: null,
      verified: null
    }
  }

  private async loadAuthorProfile(input: AuthorProfileInput, key: string): Promise<AuthorProfile> {
    const profile = this.baseAuthorProfile(input)
    let ok = false
    if (input.accountId && (input.authorId || input.workId)) {
      try {
        const remote = await this.router.fetchAuthorProfile(input.accountId, input.authorId, {
          secUid: input.authorSecUid,
          workId: input.workId
        })
        profile.nickname = remote.nickname || profile.nickname
        profile.avatarUrl = remote.avatarUrl
        profile.bannerUrl = remote.bannerUrl
        profile.signature = remote.signature
        profile.followerCount = remote.followerCount
        profile.followingCount = remote.followingCount
        profile.likeCount = remote.likeCount
        profile.workCount = remote.workCount
        profile.location = remote.location
        profile.verified = remote.verified
        ok = true
      } catch {
        /* 作者资料获取失败时回退到作品里已有的基础信息 */
      }
    }
    if (ok) this.authorProfiles.set(key, { at: Date.now(), profile })
    return profile
  }

  async invoke(command: string, rawInput: unknown): Promise<unknown> {
    const schema = commands[command as Command]
    if (!schema) throw new AppError('INVALID_COMMAND', '不支持的指令。')
    const parsed = schema.safeParse(rawInput ?? {})
    if (!parsed.success) throw new AppError('INVALID_INPUT', '请求参数无效。')
    const input = parsed.data as any
    const db = this.deps.db

    switch (command as Command) {
      case 'snapshot':
        return this.snapshot()

      case 'createAccount': {
        getAdapter(input.platform)
        const account = await db.call('createAccount', {
          id: randomUUID(),
          platform: input.platform,
          name: input.name,
          now: Date.now()
        })
        this.router.bindAccount(account.id, account.platform)
        await db.call('setting', { key: ACTIVE_ACCOUNT_KEY, value: account.id })
        await this.syncLocalAccounts([account])
        this.notify()
        return account
      }
      case 'switchAccount': {
        const account = await db.call('account', { accountId: input.accountId })
        await db.call('setting', { key: ACTIVE_ACCOUNT_KEY, value: account.id })
        this.notify()
        return null
      }
      case 'renameAccount': {
        const account = await db.call('renameAccount', input)
        await this.syncLocalAccounts([account])
        this.notify()
        return account
      }
      case 'reorderAccounts': {
        const accounts = await db.call('reorderAccounts', input)
        this.notify()
        return accounts
      }
      case 'removeAccount': {
        const account = await db.call('account', { accountId: input.accountId })
        const tasks = await db.call('downloadTasks', undefined)
        if (
          tasks.some(
            (task) =>
              task.accountId === account.id &&
              (task.inflight || task.status === 'waiting' || task.status === 'running' || task.status === 'paused')
          )
        ) {
          throw new AppError(
            'DOWNLOAD_BUSY',
            '该账号有未完成的下载任务，请先停止下载后再删除账号。'
          )
        }
        const interactionTasks = await db.call('interactionTasks', undefined)
        if (
          interactionTasks.some(
            (task) =>
              task.accountId === account.id &&
              (task.status === 'waiting' ||
                task.status === 'running' ||
                task.status === 'paused')
          )
        ) {
          throw new AppError(
            'TASK_BUSY',
            '该账号有未完成的取消任务，请先停止任务后再删除账号。'
          )
        }
        if (input.deleteLocalData) {
          const removed = await db.call('localAccountDeleteData', { accountId: account.id })
          await this.removeLocalFiles(removed.filePaths, removed.dirs)
        } else {
          await this.syncLocalAccounts([account])
        }
        closeAccountBrowserWindow(account.id)
        this.collection.cancelAccount(account.id)
        this.favorites.cancelAccount(account.id)
        this.router.release(account.id)
        this.auth.cancel(account.id)
        await db.call('deleteAccount', { accountId: account.id })
        await this.router.clearStorage(account.id).catch(() => undefined)
        this.router.forgetAccount(account.id)
        this.libraryRevision += 1
        this.notify()
        return null
      }
      case 'accountLocalSummary':
        return await db
          .call('localAccountSummary', { accountId: input.accountId })
          .catch(() => ({ count: 0, totalBytes: 0 }))
      case 'login': {
        await db.call('account', { accountId: input.accountId })
        await this.auth.start(input.accountId, 'login')
        const state = this.auth.getState()
        if (!state || state.accountId !== input.accountId) throw new AppError('CANCELLED', '登录已取消。')
        if (state.status === 'failed') throw new AppError(state.code ?? 'BROWSER_NOT_READY', state.message)
        return null
      }
      case 'relogin': {
        const account = await db.call('account', { accountId: input.accountId })
        if (!account.remoteId) throw new AppError('AUTH_REQUIRED', '请先登录该账号。')
        await this.auth.relogin(account.id, clearAccountLoginData)
        return null
      }
      case 'cancelAuth':
        this.auth.cancel()
        return null
      case 'probeAccount': {
        const account = await db.call('account', { accountId: input.accountId })
        if (!account.remoteId || account.lastVerifiedAt === null)
          throw new AppError('AUTH_REQUIRED', '请先登录该账号。')
        try {
          const identity = await this.router.fetchIdentity(account.id)
          const updated = await db.call('bindAccount', {
            accountId: account.id,
            remoteId: identity.remoteId,
            nickname: identity.nickname,
            avatarUrl: identity.avatarUrl,
            expectedVerifiedAt: account.lastVerifiedAt,
            verifiedAt: Date.now()
          })
          await this.syncLocalAccounts([updated])
          this.notify()
          return updated
        } catch (error) {
          if (
            error instanceof AppError &&
            (error.code === 'AUTH_REQUIRED' || error.code === 'VERIFICATION_REQUIRED')
          ) {
            await this.auth.start(account.id, error.code === 'VERIFICATION_REQUIRED' ? 'verification' : 'login')
          }
          throw error
        }
      }
      case 'openAccountBrowser': {
        const account = await db.call('account', { accountId: input.accountId })
        if (!account.remoteId || account.lastVerifiedAt === null)
          throw new AppError('AUTH_REQUIRED', '请先登录该账号后再打开内置浏览器。')
        openAccountBrowserWindow(account)
        return null
      }
      case 'openAuthor': {
        if (input.accountId) await db.call('account', { accountId: input.accountId })
        if (!input.authorId && !input.author)
          throw new AppError('INVALID_INPUT', '缺少作者信息，无法打开作者主页。')
        this.deps.openAuthorWindow(input)
        return null
      }
      case 'authorProfile': {
        if (input.online === false) return this.baseAuthorProfile(input as AuthorProfileInput)
        const key = `${input.platform}:${input.authorId}:${input.authorSecUid ?? ''}:${input.accountId ?? ''}`
        const cached = this.authorProfiles.get(key)
        if (cached && Date.now() - cached.at < 10 * 60_000) return cached.profile
        const pending = this.authorProfilePending.get(key)
        if (pending) return pending
        const task = this.loadAuthorProfile(input, key).finally(() => {
          if (this.authorProfilePending.get(key) === task) this.authorProfilePending.delete(key)
        })
        this.authorProfilePending.set(key, task)
        return task
      }

      case 'query': {
        const page = await db.call('query', input)
        if (page.items.length) {
          const keys = await db
            .call('downloadedOf', {
              items: page.items.map((work) => ({ platform: work.platform, workId: work.id }))
            })
            .catch(() => [] as string[])
          const downloaded = new Set(keys)
          page.items = page.items.map((work) => ({
            ...work,
            downloaded: downloaded.has(`${work.platform}:${work.id}`)
          }))
        }
        return page
      }
      case 'matchingWorks':
        return db.call('matchingWorks', input)
      case 'collectionStart':
        return this.collection.start(input.accountId, input.mode)
      case 'collectionControl':
        return this.collection.control(input.accountId, input.taskId, input.action)
      case 'favoritesStart':
        return this.favorites.start(input.accountId, input.mode)
      case 'favoritesControl':
        return this.favorites.control(input.accountId, input.taskId, input.action)
      case 'favoriteFolders':
        return db.call('favoriteFolders', { accountId: input.accountId })
      case 'unlikeWork':
        return this.interactWithWork(input.accountId, input.workId, 'unlike')
      case 'unfavoriteWork':
        return this.interactWithWork(input.accountId, input.workId, 'unfavorite')

      case 'media': {
        await db.call('account', { accountId: input.accountId })
        const media = await this.withAuthHint(input.accountId, () =>
          this.router.fetchMedia(input.accountId, input.workId)
        )
        media.progress = await db.call('playbackPosition', {
          platform: media.work.platform,
          workId: input.workId
        })
        if (media.work.coverUrl)
          await db.call('workCover', {
            platform: media.work.platform,
            workId: media.work.id,
            coverUrl: media.work.coverUrl
          })
        return media
      }
      case 'comments': {
        await db.call('account', { accountId: input.accountId })
        return this.withAuthHint(input.accountId, () =>
          this.router.fetchComments(input.accountId, input.workId, {
            ...(input.commentId ? { commentId: input.commentId } : {}),
            cursor: input.cursor
          })
        )
      }
      case 'savePlayback':
        return db.call('savePlayback', {
          platform: input.platform,
          workId: input.workId,
          position: input.position
        })

      case 'preferences': {
        this.preferencesCache = await db.call('updatePreferences', input.patch)
        if (input.patch.parallelDownloads !== undefined || input.patch.downloadConcurrency !== undefined)
          this.downloads.wake()
        this.notify()
        return this.preferencesCache
      }
      case 'theme':
        await db.call('theme', { theme: input.theme })
        this.notify()
        return null
      case 'closeToTray':
        this.closeToTrayEnabled = input.enabled
        return null
      case 'chooseDownloadRoot':
        return this.pickDownloadRoot()
      case 'openFolder': {
        if (input.target === 'data') {
          await shell.openPath(this.deps.userData)
          return null
        }
        if (input.target === 'download') {
          const root = this.downloadRoot()
          if (!root) throw new AppError('DOWNLOAD_ROOT_MISSING', '尚未设置下载目录。')
          await fs.mkdir(root, { recursive: true })
          await shell.openPath(root)
          return null
        }
        const item = await db.call('downloadItem', {
          platform: input.platform ?? 'douyin',
          workId: input.workId ?? ''
        })
        if (!item?.dirPath)
          throw new AppError('DOWNLOAD_ITEM_MISSING', '该作品尚未下载到本地。')
        if (!existsSync(item.dirPath))
          throw new AppError('DOWNLOAD_IO', '下载目录不存在，可能已被移动或删除。')
        await shell.openPath(item.dirPath)
        return null
      }
      case 'copyWorkLink': {
        let link: string
        if (input.platform === 'xhs') {
          link = `https://www.xiaohongshu.com/explore/${input.workId}`
        } else if (input.platform === 'pixiv') {
          link = `https://www.pixiv.net/artworks/${input.workId}`
        } else {
          const workType = await db.call('workType', {
            platform: input.platform,
            workId: input.workId
          })
          link = `https://www.douyin.com/${workType?.mediaType === 'gallery' ? 'note' : 'video'}/${input.workId}`
        }
        clipboard.writeText(link)
        return null
      }
      case 'copyAuthorLink': {
        const link =
          input.platform === 'xhs'
            ? `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(input.secUid)}`
            : input.platform === 'pixiv'
              ? `https://www.pixiv.net/users/${encodeURIComponent(input.secUid)}`
              : `https://www.douyin.com/user/${encodeURIComponent(input.secUid)}`
        clipboard.writeText(link)
        return null
      }
      case 'openPlayer': {
        const entries = input.entries
        const startIndex = Math.max(0, Math.min(input.startIndex ?? 0, entries.length - 1))
        this.openPlayer({ entries, startIndex })
        return null
      }
      case 'openLocalPlayer': {
        const libraryId = input.libraryId ?? db.localLibraryId
        const detail = await this.downloadItem(input.item, libraryId)
        const playable = detail.files.some((file) =>
          file.status === 'completed' && file.url && ['video', 'image', 'live', 'cover'].includes(file.kind)
        )
        if (!playable) {
          return detail.files.some((file) => file.status === 'completed' && file.kind === 'archive')
            ? '动图压缩包已下载，但暂不支持直接播放，请右键打开文件夹查看。'
            : '该作品还没有可播放的本地文件。'
        }
        const { platform, workId, title, author, coverUrl } = detail.item
        const session = this.openPlayer({
          entries: [{ platform, workId, title, author: input.authorName || author, coverUrl, accountId: null, local: true }],
          startIndex: 0,
          initialDetail: detail
        })
        // Build the queue while Electron creates the window. Playback can start independently.
        session.queue = db.call('localPlayerQueue', { filter: input.filter, item: input.item })
          .then((queue) => {
            if (!queue || libraryId !== db.localLibraryId) return null
            for (const entry of queue.entries) {
              if (input.authorName) entry.author = input.authorName
              if (entry.coverUrl) entry.coverUrl += `?library=${libraryId}`
            }
            return queue
          })
          .catch(() => null)
        return null
      }
      case 'localPlayerQueue': {
        const session = this.playerSessions.get(input.sessionId)
        const queue = await session?.queue
        this.checkLibrary(session?.initial.initialDetail?.libraryId)
        return queue ?? null
      }
      case 'playerSession': {
        const session = this.playerSessions.get(input.sessionId)
        if (!session)
          throw new AppError('PLAYER_SESSION_MISSING', '播放会话已失效，请重新打开作品。')
        this.checkLibrary(session.initial.initialDetail?.libraryId)
        return session.initial
      }
      case 'diagnostics': {
        const diagnostics: Diagnostics = {
          electron: process.versions.electron ?? '',
          chromium: process.versions.chrome ?? '',
          node: process.versions.node,
          sqlite: await db.call('sqliteVersion', undefined),
          packaged: !process.env.ELECTRON_RENDERER_URL,
          processes: app.getAppMetrics().map((metric) => ({
            type: metric.type,
            memoryMB: Math.round(metric.memory.workingSetSize / 1024)
          }))
        }
        return diagnostics
      }
      case 'cleanExpiredData': {
        const result = await runExpiredDataCleanup({ userData: this.deps.userData, db })
        this.preferencesCache = await db.call('preferences', undefined)
        return result
      }

      case 'downloadStart': {
        if (!this.downloadRoot()) {
          const selected = await this.pickDownloadRoot(false)
          if (!selected)
            throw new AppError(
              'DOWNLOAD_ROOT_MISSING',
              '尚未设置下载目录，请先选择下载根目录后再下载。'
            )
        }
        const task = await this.downloads.start(input)
        this.notify()
        return task
      }
      case 'downloadControl': {
        if ((input.action === 'retry' || input.action === 'resume') && !this.downloadRoot()) {
          const selected = await this.pickDownloadRoot(false)
          if (!selected)
            throw new AppError(
              'DOWNLOAD_ROOT_MISSING',
              '尚未设置下载目录，请先选择下载根目录后再下载。'
            )
        }
        const task = await this.downloads.control(input)
        this.notify()
        return task
      }
      case 'downloadTasks':
        return db.call('downloadTasks', undefined)
      case 'downloadTaskItems':
        return db.call('downloadTaskItems', { taskId: input.taskId })
      case 'downloadClearHistory':
        await db.call('downloadClearTasks', undefined)
        this.notify()
        return null
      case 'interactionStart': {
        const task = await this.interactions.start(input)
        this.notify()
        return task
      }
      case 'interactionControl': {
        const task = await this.interactions.control(input)
        this.notify()
        return task
      }
      case 'interactionTasks':
        return db.call('interactionTasks', undefined)
      case 'interactionTaskItems':
        return db.call('interactionTaskItems', { taskId: input.taskId })
      case 'interactionClearHistory':
        await db.call('interactionClearTasks', undefined)
        this.notify()
        return null
      case 'downloadQuery': {
        const libraryId = db.localLibraryId
        const page = await db.call('downloadQuery', input)
        return { ...page, libraryId }
      }
      case 'downloadItem':
        return this.downloadItem(input, input.libraryId)
      case 'downloadDelete':
        return this.deleteDownload(input.platform, input.workId)
      case 'downloadOpenFolder': {
        const item = await db.call('downloadItem', {
          platform: input.platform,
          workId: input.workId
        })
        if (!item?.dirPath)
          throw new AppError('DOWNLOAD_ITEM_MISSING', '该作品没有本地下载目录。')
        if (!existsSync(item.dirPath))
          throw new AppError('DOWNLOAD_IO', '下载目录不存在，可能已被移动或删除。')
        await shell.openPath(item.dirPath)
        return null
      }
      case 'downloadFolders':
        return db.call('downloadFolders', {
          ...(input.workId ? { workId: input.workId } : {}),
          ...(input.platform ? { platform: input.platform } : {})
        })
      case 'downloadFolderChange':
        await db.call('downloadFolderChange', input)
        this.libraryRevision += 1
        this.notify()
        return null
      case 'downloadAddToFolder': {
        const result = await db.call('downloadAddToFolder', input)
        this.libraryRevision += 1
        this.notify()
        return result
      }
      case 'downloadRemoveFromFolder': {
        const result = await db.call('downloadRemoveFromFolder', input)
        this.libraryRevision += 1
        this.notify()
        return result
      }
      default:
        throw new AppError('INVALID_COMMAND', '不支持的指令。')
    }
  }

  private async withAuthHint<T>(accountId: string, action: () => Promise<T>): Promise<T> {
    try {
      return await action()
    } catch (error) {
      if (
        error instanceof AppError &&
        (error.code === 'AUTH_REQUIRED' || error.code === 'VERIFICATION_REQUIRED')
      ) {
        void this.auth.start(accountId, error.code === 'VERIFICATION_REQUIRED' ? 'verification' : 'login')
      }
      throw error
    }
  }

  private async interactWithWork(
    accountId: string,
    workId: string,
    action: 'unlike' | 'unfavorite'
  ): Promise<{ changed: boolean }> {
    return this.performInteraction(accountId, workId, action, true)
  }

  private async performInteraction(
    accountId: string,
    workId: string,
    action: 'unlike' | 'unfavorite',
    withAuthHint: boolean
  ): Promise<{ changed: boolean }> {
    const db = this.deps.db
    const account = await db.call('account', { accountId })
    if (account.platform === 'pixiv' && action === 'unlike')
      throw new AppError('INVALID_COMMAND', 'Pixiv 暂不支持取消喜欢。')
    if (account.platform !== 'douyin' && account.platform !== 'pixiv' && account.platform !== 'xhs')
      throw new AppError('INVALID_COMMAND', '当前平台暂不支持此操作。')
    if (!account.remoteId)
      throw new AppError(
        'AUTH_REQUIRED',
        `请先登录并核验该${platformLabel(account.platform)}账号。`
      )
    const execute = async () => {
      const identity = await this.router.fetchIdentity(accountId)
      if (identity.remoteId !== account.remoteId)
        throw new AppError('IDENTITY_MISMATCH', '当前登录身份与所选账号不一致，请重新登录该账号。')
      return action === 'unlike'
        ? this.router.unlike(accountId, workId)
        : this.router.unfavorite(accountId, workId)
    }
    const result = withAuthHint
      ? await this.withAuthHint(accountId, execute)
      : await execute()
    const removed =
      action === 'unlike'
        ? await db.call('accountItemRemove', {
            accountId,
            platform: account.platform,
            workId
          })
        : await db.call('savedItemRemove', {
            accountId,
            platform: account.platform,
            workId
          })
    if (removed.removed > 0) {
      this.libraryRevision += 1
      this.notify(true)
    }
    return result
  }

  private async deleteDownload(platform: string, workId: string): Promise<null> {
    const db = this.deps.db
    const active = (await db.call('downloadTasks', undefined)).filter((task) =>
      task.inflight || ['waiting', 'running', 'paused'].includes(task.status)
    )
    for (const task of active) {
      const items = await db.call('downloadTaskItems', { taskId: task.id })
      if (
        items.some(
          (item) =>
            item.platform === platform &&
            item.workId === workId &&
            (item.status === 'pending' || item.status === 'inflight')
        )
      )
        throw new AppError('DOWNLOAD_BUSY', '该作品仍在下载任务中，请先暂停或停止任务后再删除。')
    }
    const removed = await db.call('downloadDeleteItem', { platform, workId })
    await this.removeLocalFiles(removed.filePaths, [{ workId, dirPath: removed.dirPath }])
    this.libraryRevision += 1
    this.notify()
    return null
  }

  private async removeLocalFiles(
    filePaths: string[],
    dirs: { workId: string; dirPath: string | null }[]
  ): Promise<void> {
    for (const filePath of filePaths) {
      await fs.unlink(filePath).catch(() => undefined)
      await fs.unlink(`${filePath}.part`).catch(() => undefined)
    }
    const root = this.downloadRoot()
    const normalizedRoot = root ? resolve(root) : null
    for (const entry of dirs) {
      const dirPath = entry.dirPath
      if (!dirPath || !isAbsolute(dirPath) || basename(dirPath) !== entry.workId) continue
      const insideRoot = normalizedRoot
        ? dirPath.startsWith(normalizedRoot + sep) || dirPath === normalizedRoot
        : false
      if (!insideRoot && root) continue
      await fs.rm(dirPath, { recursive: true, force: true }).catch(() => undefined)
      const parent = join(dirPath, '..')
      try {
        if (statSync(parent).isDirectory()) await fs.rmdir(parent).catch(() => undefined)
      } catch {
        /* ignore */
      }
    }
  }

  async shutdown(): Promise<void> {
    this.collection.cancel()
    this.favorites.cancel()
    this.auth.cancel()
    const downloadsStopped = this.downloads.shutdown()
    this.router.release()
    await Promise.all([this.interactions.shutdown(), downloadsStopped])
    if (this.changeTimer) clearTimeout(this.changeTimer)
    await this.deps.db.close().catch(() => undefined)
  }
}
