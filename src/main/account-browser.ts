import { BrowserWindow, session } from 'electron'
import { platformLabel, type Account } from '../shared/contracts'
import { AppError } from './errors'
import { CHROME_USER_AGENT } from './platforms/user-agent'
import { restoreWindowState, trackWindowState } from './window-state'

const PLATFORM_HOME: Record<string, string> = {
  douyin: 'https://www.douyin.com/',
  xhs: 'https://www.xiaohongshu.com/explore',
  pixiv: 'https://www.pixiv.net/'
}

const browsers = new Map<string, BrowserWindow>()

const isWebUrl = (url: string): boolean => /^https?:\/\//i.test(url)

function accountSession(accountId: string): Electron.Session {
  return session.fromPartition(`persist:collecthub-${accountId}`)
}

export async function clearAccountLoginData(accountId: string): Promise<void> {
  closeAccountBrowserWindow(accountId)
  try {
    await accountSession(accountId).clearStorageData({ storages: ['cookies', 'localstorage'] })
  } catch {
    throw new AppError('STORAGE_ERROR', '清除账号登录信息失败，请重试。')
  }
}

export function openAccountBrowserWindow(account: Account): void {
  const existing = browsers.get(account.id)
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return
  }
  const home = PLATFORM_HOME[account.platform]
  if (!home) throw new AppError('INVALID_INPUT', '该平台暂不支持内置浏览器。')

  const partition = accountSession(account.id)
  partition.setUserAgent(CHROME_USER_AGENT)
  partition.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'fullscreen')
  })
  partition.setPermissionCheckHandler((_contents, permission) => permission === 'fullscreen')

  const label = platformLabel(account.platform)
  const displayName = account.nickname || account.name
  const baseTitle = `CollectHub 浏览器 · ${label} · ${displayName}`
  const state = restoreWindowState('browser', {
    width: 1280,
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
    title: baseTitle,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      session: partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false
    }
  })
  browsers.set(account.id, win)
  trackWindowState(win, 'browser')

  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return
    if (state.maximized) win.maximize()
    win.show()
  })
  win.on('page-title-updated', (event, title) => {
    event.preventDefault()
    if (!win.isDestroyed()) {
      win.setTitle(title ? `${title} · ${label} · ${displayName}` : baseTitle)
    }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!isWebUrl(url)) event.preventDefault()
  })
  win.webContents.on('will-redirect', (event, url) => {
    if (!isWebUrl(url)) event.preventDefault()
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) void win.loadURL(url).catch(() => undefined)
    return { action: 'deny' }
  })
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const history = win.webContents.navigationHistory
    if (input.alt && input.key === 'ArrowLeft') {
      event.preventDefault()
      if (history.canGoBack()) history.goBack()
    } else if (input.alt && input.key === 'ArrowRight') {
      event.preventDefault()
      if (history.canGoForward()) history.goForward()
    } else if (
      input.key === 'F5' ||
      ((input.control || input.meta) && input.key.toLowerCase() === 'r')
    ) {
      event.preventDefault()
      win.webContents.reload()
    }
  })
  win.on('closed', () => {
    if (browsers.get(account.id) === win) browsers.delete(account.id)
  })
  void win.loadURL(home).catch(() => undefined)
}

export function closeAccountBrowserWindow(accountId: string): void {
  const win = browsers.get(accountId)
  if (!win) return
  browsers.delete(accountId)
  if (!win.isDestroyed()) win.destroy()
}
