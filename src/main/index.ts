import { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, protocol, session, shell } from 'electron'
import { createReadStream, existsSync, mkdirSync, promises as fs } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import {
  CHANGED,
  CHANNEL,
  CLOSE_WINDOW,
  UPDATE_CHECK,
  UPDATE_DOWNLOAD,
  UPDATE_INSTALL,
  UPDATE_STATE,
  WINDOW_CONTROL,
  WINDOW_STATE
} from '../shared/channels'
import type { AuthorTarget } from '../shared/contracts'
import { Database } from './storage/client'
import { Application } from './application'
import { AppError, publicError } from './errors'
import { isHeicFile, isHeicHeader } from './download/heic'
import { decodeHeicInWorker } from './download/heic-preview'
import { UpdateService } from './updater'
import { CHROME_USER_AGENT } from './platforms/user-agent'
import {
  loadWindowStates,
  restoreWindowState,
  shutdownWindowStates,
  trackWindowState
} from './window-state'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'collecthub',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  }
])

let mainWindow: BrowserWindow | null = null
let application: Application | null = null
let tray: Tray | null = null
let updateService: UpdateService | null = null
let cleaned = false
let quitting = false
let shuttingDown = false

const rendererDir = resolve(__dirname, '../renderer')
const preloadPath = join(__dirname, '../preload/index.cjs')
const devServerUrl = process.env.ELECTRON_RENDERER_URL

function uiOrigin(): string | null {
  if (devServerUrl) return devServerUrl.replace(/\/$/, '')
  return 'collecthub://ui'
}

function isTrustedFrame(url: string): boolean {
  const origin = uiOrigin()
  if (!origin) return false
  if (devServerUrl) return url === origin || url.startsWith(origin + '/')
  return url.startsWith('collecthub://ui/')
}

function mimeForPath(filePath: string): string {
  const ext = extname(filePath).toLowerCase()
  const map: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.gif': 'image/gif',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.ogg': 'audio/ogg',
    '.wav': 'audio/wav',
    '.heic': 'image/heic'
  }
  return map[ext] ?? 'application/octet-stream'
}

const heicPreviewCache = new Map<string, { mtimeMs: number; data: Buffer }>()
const HEIC_PREVIEW_CACHE_LIMIT = 4
const HEIC_PREVIEW_CACHE_BYTES = 64 * 1024 * 1024
const heicPreviewInFlight = new Map<string, Promise<Buffer | null>>()
let heicPreviewCacheBytes = 0

function rememberHeicPreview(key: string, mtimeMs: number, data: Buffer): void {
  const previous = heicPreviewCache.get(key)
  if (previous) heicPreviewCacheBytes -= previous.data.length
  heicPreviewCache.set(key, { mtimeMs, data })
  heicPreviewCacheBytes += data.length
  while (
    heicPreviewCache.size > 1 &&
    (heicPreviewCache.size > HEIC_PREVIEW_CACHE_LIMIT ||
      heicPreviewCacheBytes > HEIC_PREVIEW_CACHE_BYTES)
  ) {
    const oldest = heicPreviewCache.keys().next().value
    if (oldest === undefined) break
    const entry = heicPreviewCache.get(oldest)
    heicPreviewCache.delete(oldest)
    if (entry) heicPreviewCacheBytes -= entry.data.length
  }
}

/** Converts a HEIC/HEIF file to JPEG in memory for in-app display; the file on disk is untouched. */
async function heicPreview(filePath: string, mtimeMs: number): Promise<Buffer | null> {
  const cached = heicPreviewCache.get(filePath)
  if (cached && cached.mtimeMs === mtimeMs) {
    heicPreviewCache.delete(filePath)
    heicPreviewCache.set(filePath, cached)
    return cached.data
  }
  const key = `${filePath}\0${mtimeMs}`
  const running = heicPreviewInFlight.get(key)
  if (running) return running
  const task = (async (): Promise<Buffer | null> => {
    try {
      if (!(await isHeicFile(filePath))) return null
      const data = await decodeHeicInWorker(await fs.readFile(filePath))
      rememberHeicPreview(filePath, mtimeMs, data)
      return data
    } catch {
      return null
    } finally {
      heicPreviewInFlight.delete(key)
    }
  })()
  heicPreviewInFlight.set(key, task)
  return task
}

async function serveLocalFile(
  filePath: string,
  range: string | null,
  mimeType: string | null
): Promise<Response> {
  let stats: Awaited<ReturnType<typeof fs.stat>>
  try {
    stats = await fs.stat(filePath)
  } catch {
    return new Response('Not found', { status: 404 })
  }
  if (!stats.isFile()) return new Response('Not found', { status: 404 })
  const declaredType = (mimeType || mimeForPath(filePath)).toLowerCase()
  // Inspect by content too, so HEIC files saved with the wrong extension/mime still display.
  if (declaredType.startsWith('image/') || /\.(heic|heif)$/i.test(filePath)) {
    const preview = await heicPreview(filePath, stats.mtimeMs)
    if (preview) {
      return new Response(new Uint8Array(preview), {
        status: 200,
        headers: {
          'Content-Type': 'image/jpeg',
          'Content-Length': String(preview.length),
          'Cache-Control': 'private, max-age=3600'
        }
      })
    }
  }
  const size = stats.size
  const headers = new Headers({
    'Content-Type': mimeType || mimeForPath(filePath),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store'
  })
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
    if (!match) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
    let start = match[1] ? Number(match[1]) : NaN
    let end = match[2] ? Number(match[2]) : NaN
    if (!Number.isFinite(start) && Number.isFinite(end)) {
      start = Math.max(0, size - end)
      end = size - 1
    }
    if (!Number.isFinite(start)) {
      start = 0
      end = size - 1
    }
    if (!Number.isFinite(end) || end >= size) end = size - 1
    if (start < 0 || start > end || start >= size)
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
    headers.set('Content-Length', String(end - start + 1))
    const stream = Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream
    return new Response(stream, { status: 206, headers })
  }
  headers.set('Content-Length', String(size))
  const stream = Readable.toWeb(createReadStream(filePath)) as ReadableStream
  return new Response(stream, { status: 200, headers })
}

// The shared worker revalidates a cached thumbnail without reading the source again.
async function thumbnailSource(db: Database, url: URL, signal: AbortSignal): Promise<Response> {
  const match = /^\/thumbnail\/([\da-f-]+)\/(\d{1,12})$/.exec(url.pathname)
  if (!match || match[1] !== db.localLibraryId) return new Response(null, { status: 404 })
  const file = await db.call('downloadFileById', { fileId: Number(match[2]) })
  if (!file || file.status !== 'completed' || (file.kind !== 'image' && file.kind !== 'cover'))
    return new Response(null, { status: 404 })
  const stats = await fs.stat(file.filePath)
  const version = [stats.mtimeMs, stats.ctimeMs, stats.size].join('-')
  const headers = new Headers({ 'Cache-Control': 'no-store', 'X-File-Version': version })
  if (devServerUrl) {
    headers.set('Access-Control-Allow-Origin', new URL(devServerUrl).origin)
    headers.set('Access-Control-Expose-Headers', 'X-File-Version')
  }
  if (url.searchParams.get('known') === version) return new Response(null, { status: 204, headers })
  const bytes = await fs.readFile(file.filePath, { signal })
  const heic = isHeicHeader(bytes)
  const image = heic ? await decodeHeicInWorker(bytes) : bytes
  const jpeg = image[0] === 0xff && image[1] === 0xd8
  headers.set('Content-Type', jpeg ? 'image/jpeg' : 'application/octet-stream')
  headers.set('X-Content-Type-Options', 'nosniff')
  return new Response(new Uint8Array(image), { headers })
}

function registerProtocol(db: Database): void {
  protocol.handle('collecthub', async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname === 'ui') {
        if (url.pathname.startsWith('/thumbnail/')) return await thumbnailSource(db, url, request.signal)
        let pathname = decodeURIComponent(url.pathname)
        if (pathname === '/' || pathname === '') pathname = '/index.html'
        const target = resolve(rendererDir, '.' + pathname)
        if (!target.startsWith(rendererDir + sep) && target !== rendererDir)
          return new Response('Forbidden', { status: 403 })
        if (!existsSync(target)) return new Response('Not found', { status: 404 })
        const data = await fs.readFile(target)
        return new Response(new Uint8Array(data), {
          status: 200,
          headers: { 'Content-Type': mimeForPath(target), 'Cache-Control': 'no-store' }
        })
      }
      if (url.hostname === 'local') {
        const idText = url.pathname.replace(/^\/+/, '')
        if (!/^\d{1,12}$/.test(idText)) return new Response('Not found', { status: 404 })
        const libraryId = url.searchParams.get('library')
        if (libraryId && libraryId !== db.localLibraryId) return new Response(null, { status: 404 })
        const file = await db.call('downloadFileById', { fileId: Number(idText) })
        if (!file || file.status !== 'completed' || !file.filePath)
          return new Response('Not found', { status: 404 })
        return await serveLocalFile(file.filePath, request.headers.get('range'), file.mimeType)
      }
      return new Response('Not found', { status: 404 })
    } catch {
      return new Response('Error', { status: 500 })
    }
  })
}

function broadcastChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue
    if (!isTrustedFrame(win.webContents.getURL())) continue
    win.webContents.send(CHANGED)
  }
}

function attachWindowState(win: BrowserWindow): void {
  const send = () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return
    win.webContents.send(WINDOW_STATE, { maximized: win.isMaximized() })
  }
  win.on('maximize', send)
  win.on('unmaximize', send)
  win.on('show', () => {
    send()
    setTimeout(send, 120)
  })
  win.webContents.once('did-finish-load', send)
}

function appIconPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'icon.png') : resolve(__dirname, '../../build/icon.png')
}

function windowIconOption(): { icon?: string } {
  const iconPath = appIconPath()
  return existsSync(iconPath) ? { icon: iconPath } : {}
}

function createTrayIcon(): Electron.NativeImage {
  const iconPath = appIconPath()
  if (existsSync(iconPath)) {
    const image = nativeImage.createFromPath(iconPath)
    if (!image.isEmpty()) return image.resize({ width: 32, height: 32 })
  }
  const size = 32
  const buffer = Buffer.alloc(size * size * 4)
  const put = (x: number, y: number, r: number, g: number, b: number) => {
    const index = (y * size + x) * 4
    buffer[index] = b
    buffer[index + 1] = g
    buffer[index + 2] = r
    buffer[index + 3] = 255
  }
  const radius = 7
  const inRounded = (x: number, y: number) => {
    const px = x + 0.5
    const py = y + 0.5
    const dx = px < radius ? radius - px : px > size - radius ? px - (size - radius) : 0
    const dy = py < radius ? radius - py : py > size - radius ? py - (size - radius) : 0
    return dx * dx + dy * dy <= radius * radius
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (inRounded(x, y)) put(x, y, 108, 92, 231)
    }
  }
  for (let y = 8; y < 25; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5
      const py = y + 0.5
      const shaft = py <= 16 && Math.abs(px - 16) <= 2.5
      const head = py > 16 && Math.abs(px - 16) <= (25 - py) * 1.2
      if (shaft || head) put(x, y, 255, 255, 255)
    }
  }
  return nativeImage.createFromBitmap(buffer, { width: size, height: size })
}

function destroyTray(): void {
  if (!tray) return
  tray.destroy()
  tray = null
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (!application || cleaned) return
    mainWindow = createMainWindow()
  } else {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
}

function ensureTray(): void {
  if (tray) return
  tray = new Tray(createTrayIcon())
  tray.setToolTip('CollectHub')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => showMainWindow() },
      { type: 'separator' },
      { label: '退出 CollectHub', click: () => app.quit() }
    ])
  )
  tray.on('click', () => showMainWindow())
}

function hideMainWindowToTray(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  ensureTray()
  mainWindow.hide()
}

function createMainWindow(): BrowserWindow {
  const state = restoreWindowState('main', {
    width: 1400,
    height: 920,
    minWidth: 1100,
    minHeight: 720
  })
  const win = new BrowserWindow({
    width: state.width,
    height: state.height,
    ...(state.x !== undefined && state.y !== undefined ? { x: state.x, y: state.y } : {}),
    minWidth: 1100,
    minHeight: 720,
    show: false,
    frame: false,
    title: 'CollectHub',
    ...windowIconOption(),
    backgroundColor: '#f5f4f9',
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false
    }
  })
  trackWindowState(win, 'main')
  win.once('ready-to-show', () => {
    if (state.maximized) win.maximize()
    win.show()
  })
  attachWindowState(win)
  win.on('close', (event) => {
    if (quitting || cleaned) return
    if (application?.closeToTray()) {
      event.preventDefault()
      hideMainWindowToTray()
    }
  })
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
    if (!cleaned) app.quit()
  })
  const uiSession = win.webContents.session
  uiSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'fullscreen')
  })
  uiSession.setPermissionCheckHandler((_contents, permission) => permission === 'fullscreen')
  uiSession.webRequest.onBeforeSendHeaders(
    {
      urls: [
        '*://*.douyin.com/*',
        '*://*.douyinpic.com/*',
        '*://*.douyinvod.com/*',
        '*://*.byteimg.com/*',
        '*://*.douyincdn.com/*',
        '*://*.ibytedtos.com/*',
        '*://*.bytecdn.cn/*',
        '*://*.bytedance.com/*',
        '*://*.pstatp.com/*',
        '*://*.snssdk.com/*',
        '*://*.xhscdn.com/*',
        '*://*.xhscdn.net/*',
        '*://*.xiaohongshu.com/*',
        '*://*.pximg.net/*',
        '*://*.pixiv.net/*',
        '*://*.pixiv.org/*'
      ]
    },
    (details, callback) => {
      if (['media', 'image', 'xhr', 'fetch', 'other'].includes(details.resourceType)) {
        let host = ''
        try {
          host = new URL(details.url).hostname
        } catch {
          host = ''
        }
        const xhs = /(?:^|\.)(?:xhscdn\.com|xhscdn\.net|xiaohongshu\.com)$/.test(host)
        const pixiv = /(?:^|\.)(?:pximg\.net|pixiv\.net|pixiv\.org)$/.test(host)
        details.requestHeaders['Referer'] = xhs
          ? 'https://www.xiaohongshu.com/'
          : pixiv
            ? 'https://www.pixiv.net/'
            : 'https://www.douyin.com/'
        if (application && /(?:^|\.)pximg\.net$/.test(host)) {
          void application
            .pixivMediaCookie(details.url)
            .then((cookie) => {
              if (cookie && !details.requestHeaders['Cookie'])
                details.requestHeaders['Cookie'] = cookie
              callback({ requestHeaders: details.requestHeaders })
            })
            .catch(() => callback({ requestHeaders: details.requestHeaders }))
          return
        }
      }
      callback({ requestHeaders: details.requestHeaders })
    }
  )
  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedFrame(url)) {
      event.preventDefault()
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
  if (devServerUrl) void win.loadURL(devServerUrl)
  else void win.loadURL('collecthub://ui/index.html')
  return win
}

function createPlayerWindow(sessionId: string): BrowserWindow {
  const state = restoreWindowState('player', {
    width: 1280,
    height: 840,
    minWidth: 900,
    minHeight: 600
  })
  const win = new BrowserWindow({
    width: state.width,
    height: state.height,
    ...(state.x !== undefined && state.y !== undefined ? { x: state.x, y: state.y } : {}),
    minWidth: 900,
    minHeight: 600,
    show: false,
    frame: false,
    title: 'CollectHub 播放器',
    ...windowIconOption(),
    backgroundColor: '#07060d',
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false
    }
  })
  trackWindowState(win, 'player')
  win.once('ready-to-show', () => {
    if (state.maximized) win.maximize()
    win.show()
  })
  attachWindowState(win)
  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedFrame(url)) {
      event.preventDefault()
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.on('closed', () => {
    application?.releasePlayerSession(sessionId)
  })
  const query = `?player=1&session=${encodeURIComponent(sessionId)}`
  const target = devServerUrl
    ? `${devServerUrl.replace(/\/$/, '')}/${query}`
    : `collecthub://ui/index.html${query}`
  void win.loadURL(target)
  return win
}

function createAuthorWindow(target: AuthorTarget): BrowserWindow {
  const state = restoreWindowState('author', {
    width: 1180,
    height: 860,
    minWidth: 900,
    minHeight: 600
  })
  const win = new BrowserWindow({
    width: state.width,
    height: state.height,
    ...(state.x !== undefined && state.y !== undefined ? { x: state.x, y: state.y } : {}),
    minWidth: 900,
    minHeight: 600,
    show: false,
    frame: false,
    title: 'CollectHub 作者主页',
    ...windowIconOption(),
    backgroundColor: '#f5f4f9',
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false
    }
  })
  trackWindowState(win, 'author')
  win.once('ready-to-show', () => {
    if (state.maximized) win.maximize()
    win.show()
  })
  attachWindowState(win)
  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedFrame(url)) {
      event.preventDefault()
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const query = new URLSearchParams({
    author: '1',
    platform: target.platform,
    authorId: target.authorId,
    name: target.author,
    accountId: target.accountId ?? '',
    tab: target.tab
  })
  if (target.authorSecUid) query.set('secUid', target.authorSecUid)
  if (target.workId) query.set('workId', target.workId)
  const suffix = `?${query.toString()}`
  const url = devServerUrl
    ? `${devServerUrl.replace(/\/$/, '')}/${suffix}`
    : `collecthub://ui/index.html${suffix}`
  void win.loadURL(url)
  return win
}

if (!app.isPackaged) {
  // Keep development/test accounts, databases, and browser sessions separate from installed builds.
  const devUserData = join(app.getPath('appData'), `${app.getName()}-dev`)
  mkdirSync(devUserData, { recursive: true })
  app.setPath('userData', devUserData)
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showMainWindow()
  })

  app.whenReady().then(async () => {
    session.defaultSession.setUserAgent(CHROME_USER_AGENT)
    const userData = app.getPath('userData')
    mkdirSync(userData, { recursive: true })
    const db = new Database(join(userData, 'collecthub.db'))
    await db.initializeLocal(userData)
    await loadWindowStates(db, ['main', 'player', 'browser', 'author'])
    registerProtocol(db)
    application = new Application({
      db,
      userData,
      broadcastChanged,
      parent: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
      openPlayerWindow: (sessionId) => {
        createPlayerWindow(sessionId)
      },
      openAuthorWindow: (target) => {
        createAuthorWindow(target)
      }
    })
    await application.init()
    ipcMain.handle(CHANNEL, async (event, command: unknown, input: unknown) => {
      try {
        if (!isTrustedFrame(event.senderFrame?.url ?? ''))
          return {
            ok: false,
            error: { code: 'FORBIDDEN', message: '拒绝来自未受信任页面的请求。' }
          }
        if (typeof command !== 'string')
          return { ok: false, error: { code: 'INVALID_COMMAND', message: '不支持的指令。' } }
        const data = await application!.invoke(command, input)
        return { ok: true, data }
      } catch (error) {
        return { ok: false, error: publicError(error) }
      }
    })
    ipcMain.on(CLOSE_WINDOW, (event) => {
      if (!isTrustedFrame(event.senderFrame?.url ?? '')) return
      BrowserWindow.fromWebContents(event.sender)?.close()
    })
    ipcMain.on(WINDOW_CONTROL, (event, action: unknown) => {
      if (!isTrustedFrame(event.senderFrame?.url ?? '')) return
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return
      if (action === 'minimize') win.minimize()
      else if (action === 'maximize') {
        if (win.isMaximized()) win.unmaximize()
        else win.maximize()
      } else if (action === 'close') win.close()
    })
    updateService = new UpdateService((state) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(UPDATE_STATE, state)
      }
    })
    updateService.init()
    const untrusted = (event: Electron.IpcMainInvokeEvent): boolean =>
      !isTrustedFrame(event.senderFrame?.url ?? '')
    ipcMain.handle(UPDATE_STATE, (event) => (untrusted(event) ? null : updateService!.current))
    ipcMain.handle(UPDATE_CHECK, async (event) =>
      untrusted(event) ? null : updateService!.checkForUpdates()
    )
    ipcMain.handle(UPDATE_DOWNLOAD, async (event) =>
      untrusted(event) ? null : updateService!.downloadUpdate()
    )
    ipcMain.handle(UPDATE_INSTALL, (event) => {
      if (untrusted(event)) return
      updateService!.installUpdate()
    })
    mainWindow = createMainWindow()
    ensureTray()
    void updateService?.checkForUpdates()
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('before-quit', (event) => {
    quitting = true
    destroyTray()
    if (cleaned) return
    event.preventDefault()
    if (shuttingDown) return
    shuttingDown = true
    const current = application
    void (async () => {
      await shutdownWindowStates().catch(() => undefined)
      if (current) await current.shutdown().catch(() => undefined)
    })().finally(() => {
      cleaned = true
      app.quit()
    })
  })
}

export { AppError }
