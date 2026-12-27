import { app, BrowserWindow, ipcMain, protocol, shell } from 'electron'
import { createReadStream, existsSync, mkdirSync, promises as fs } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { CHANGED, CHANNEL, CLOSE_WINDOW, WINDOW_CONTROL, WINDOW_STATE } from '../shared/channels'
import { Database } from './storage/client'
import { Application } from './application'
import { AppError, publicError } from './errors'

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
let cleaned = false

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

function registerProtocol(db: Database): void {
  protocol.handle('collecthub', async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname === 'ui') {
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
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(CHANGED)
}

function attachWindowState(win: BrowserWindow): void {
  const send = () => {
    if (win.isDestroyed()) return
    win.webContents.send(WINDOW_STATE, { maximized: win.isMaximized() })
  }
  win.on('maximize', send)
  win.on('unmaximize', send)
  win.webContents.once('did-finish-load', send)
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    frame: false,
    title: 'CollectHub',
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
  win.once('ready-to-show', () => win.show())
  attachWindowState(win)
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
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 900,
    minHeight: 600,
    show: false,
    frame: false,
    title: 'CollectHub 播放器',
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
  win.once('ready-to-show', () => win.show())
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

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    } else if (application && !cleaned) {
      mainWindow = createMainWindow()
    }
  })

  app.whenReady().then(async () => {
    const userData = app.getPath('userData')
    mkdirSync(userData, { recursive: true })
    const db = new Database(join(userData, 'collecthub.db'))
    registerProtocol(db)
    application = new Application({
      db,
      userData,
      broadcastChanged,
      parent: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
      openPlayerWindow: (sessionId) => {
        createPlayerWindow(sessionId)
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
    mainWindow = createMainWindow()
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('before-quit', (event) => {
    if (cleaned) return
    event.preventDefault()
    if (!application) {
      cleaned = true
      app.quit()
      return
    }
    void application
      .shutdown()
      .catch(() => undefined)
      .finally(() => {
        cleaned = true
        app.quit()
      })
  })
}

export { AppError }
