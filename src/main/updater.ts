import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateState } from '../shared/contracts'

function friendlyUpdateError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|net::/i.test(raw))
    return '无法连接 GitHub 检查更新，请检查网络后重试。'
  if (/404|not found/i.test(raw)) return '未找到可用的更新发布信息。'
  return raw ? `更新失败：${raw}` : '更新失败，请稍后重试。'
}

export class UpdateService {
  private state: UpdateState
  private initialized = false

  constructor(private readonly broadcast: (state: UpdateState) => void) {
    this.state = {
      status: 'idle',
      currentVersion: app.getVersion(),
      version: null,
      percent: null,
      message: null
    }
  }

  get current(): UpdateState {
    return this.state
  }

  private unavailableReason(): string | null {
    if (!app.isPackaged) return '开发模式不支持自动更新。'
    if (process.platform === 'darwin')
      return '当前 macOS 构建未签名，暂不支持自动更新，请前往 GitHub Releases 下载新版本。'
    if (process.platform === 'linux' && !process.env.APPIMAGE)
      return '仅 AppImage 版本支持自动更新，请前往 GitHub Releases 下载新版本。'
    return null
  }

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch }
    this.broadcast(this.state)
  }

  private fail(error: unknown): void {
    if (this.state.status === 'disabled') return
    this.set({ status: 'error', percent: null, message: friendlyUpdateError(error) })
  }

  init(): UpdateState {
    if (this.initialized) return this.state
    this.initialized = true
    const reason = this.unavailableReason()
    if (reason) {
      this.state = { ...this.state, status: 'disabled', message: reason }
      return this.state
    }
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.allowPrerelease = false
    autoUpdater.allowDowngrade = false
    autoUpdater.on('checking-for-update', () =>
      this.set({ status: 'checking', percent: null, message: '正在检查更新…' })
    )
    autoUpdater.on('update-available', (info) =>
      this.set({
        status: 'available',
        version: info.version,
        percent: null,
        message: `发现新版本 v${info.version}。`
      })
    )
    autoUpdater.on('update-not-available', () =>
      this.set({ status: 'not-available', percent: null, message: '当前已是最新版本。' })
    )
    autoUpdater.on('download-progress', (progress) => {
      const percent = Math.max(0, Math.min(100, Math.round(progress.percent)))
      this.set({ status: 'downloading', percent, message: `正在下载更新 ${percent}%…` })
    })
    autoUpdater.on('update-downloaded', (info) =>
      this.set({
        status: 'downloaded',
        version: info.version,
        percent: 100,
        message: `新版本 v${info.version} 已下载，重启即可安装。`
      })
    )
    autoUpdater.on('error', (error) => this.fail(error))
    return this.state
  }

  async checkForUpdates(): Promise<UpdateState> {
    if (this.state.status === 'disabled') return this.state
    if (this.state.status === 'checking' || this.state.status === 'downloading') return this.state
    try {
      await autoUpdater.checkForUpdates()
    } catch (error) {
      this.fail(error)
    }
    return this.state
  }

  async downloadUpdate(): Promise<UpdateState> {
    if (this.state.status !== 'available') return this.state
    try {
      await autoUpdater.downloadUpdate()
    } catch (error) {
      this.fail(error)
    }
    return this.state
  }

  installUpdate(): void {
    if (this.state.status !== 'downloaded') return
    autoUpdater.quitAndInstall(false, true)
  }
}
