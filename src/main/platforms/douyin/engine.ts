import { BrowserWindow, session } from 'electron'
import { randomUUID } from 'node:crypto'
import type { EngineState, EngineStatus } from '../../../shared/contracts'
import { AppError } from '../../errors'
import { buildPageScript, serializeForScript, type Operation } from './page-request'
import { parseResponse } from './parse'
import { quietMediaScript } from './page-media'
import { pageStateScript, type PageState } from './page-state'
import type { AttentionEvent } from '../types'
import { CHROME_USER_AGENT } from '../user-agent'

const allowedPage = (value: string): boolean => {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      ['douyin.com', 'bytedance.com', 'snssdk.com', 'toutiao.com'].some(
        (host) => url.hostname === host || url.hostname.endsWith('.' + host)
      )
    )
  } catch {
    return false
  }
}

const guardedSessions = new WeakSet<Electron.Session>()
type PageReply = { id?: unknown; error?: unknown; body?: unknown; status?: unknown }

interface AccountEngine {
  accountId: string
  window: BrowserWindow | null
  status: EngineStatus
  documentCommitted: boolean
  generation: number
  starting: Promise<BrowserWindow> | null
  cancelStart: ((reason?: AppError) => void) | null
  cancelRequest: ((reason?: AppError) => void) | null
  idle: ReturnType<typeof setTimeout> | null
  interaction: 'login' | 'verification' | null
  lane: Promise<unknown>
}

export class DouyinEngine {
  private readonly states = new Map<string, AccountEngine>()
  private attention: ((event: AttentionEvent) => void) | null = null

  constructor(
    private readonly changed: () => void,
    private readonly parent: () => BrowserWindow | null
  ) {}

  snapshot(accountId?: string | null): EngineState {
    if (accountId) {
      const state = this.states.get(accountId)
      return {
        status: state?.status ?? 'stopped',
        accountId: state?.window ? accountId : null
      }
    }
    const active = [...this.states.values()].filter((state) => state.status !== 'stopped')
    const visible = active.find(
      (state) => state.window && !state.window.isDestroyed() && state.window.isVisible()
    )
    const chosen =
      visible ??
      active.find((state) => state.status === 'ready') ??
      active.find((state) => state.status === 'starting') ??
      active.find((state) => state.status === 'failed') ??
      null
    return chosen ? { status: chosen.status, accountId: chosen.accountId } : { status: 'stopped', accountId: null }
  }

  setInteraction(accountId: string, kind: 'login' | 'verification' | null): void {
    if (kind === null) {
      const state = this.states.get(accountId)
      if (state) state.interaction = null
      return
    }
    this.stateFor(accountId).interaction = kind
  }

  setAttentionHandler(handler: ((event: AttentionEvent) => void) | null): void {
    this.attention = handler
  }

  sessionFor(accountId: string): Electron.Session {
    return this.partition(accountId)
  }

  async clearStorage(accountId: string): Promise<void> {
    this.release(accountId, false)
    const partition = this.partition(accountId)
    await partition.clearStorageData()
    await partition.clearCache()
  }

  cancel(accountId?: string): void {
    const reason = new AppError('CANCELLED', '请求已取消，未推进断点。')
    if (accountId) {
      this.states.get(accountId)?.cancelRequest?.(reason)
      return
    }
    for (const state of this.states.values()) state.cancelRequest?.(reason)
  }

  private stateFor(accountId: string): AccountEngine {
    let state = this.states.get(accountId)
    if (!state) {
      state = {
        accountId,
        window: null,
        status: 'stopped',
        documentCommitted: false,
        generation: 0,
        starting: null,
        cancelStart: null,
        cancelRequest: null,
        idle: null,
        interaction: null,
        lane: Promise.resolve()
      }
      this.states.set(accountId, state)
    }
    return state
  }

  private partition(accountId: string): Electron.Session {
    const partition = session.fromPartition(`persist:collecthub-${accountId}`)
    if (!guardedSessions.has(partition)) {
      partition.setUserAgent(CHROME_USER_AGENT)
      partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
      partition.setPermissionCheckHandler(() => false)
      partition.on('will-download', (event) => event.preventDefault())
      guardedSessions.add(partition)
    }
    return partition
  }

  private updateState(state: AccountEngine, status: EngineStatus): void {
    state.status = status
    this.changed()
  }

  private disarmIdle(state: AccountEngine): void {
    if (state.idle) clearTimeout(state.idle)
    state.idle = null
  }

  private armIdle(state: AccountEngine, delay = 300_000): void {
    this.disarmIdle(state)
    state.idle = setTimeout(() => {
      if (
        state.window &&
        !state.window.isDestroyed() &&
        !state.window.isVisible() &&
        this.states.get(state.accountId) === state
      )
        this.release(state.accountId)
    }, delay)
    state.idle.unref()
  }

  private async executeInPage<T = unknown>(win: BrowserWindow, code: string): Promise<T> {
    // WebContents.executeJavaScript waits for all page resources. The main
    // frame API runs in the same page/SDK context once the DOM is available.
    return (await win.webContents.mainFrame.executeJavaScript(code)) as T
  }

  async pageState(accountId: string): Promise<PageState> {
    const state = this.states.get(accountId)
    if (!state) return { ready: false, captcha: false }
    const win = state.window
    const generation = state.generation
    if (
      !win ||
      win.isDestroyed() ||
      !state.documentCommitted ||
      !allowedPage(win.webContents.getURL())
    )
      return { ready: false, captcha: false }
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([
        this.executeInPage<Partial<PageState> | null>(win, pageStateScript),
        new Promise<null>((resolve) => {
          timeout = setTimeout(() => resolve(null), 2500)
        })
      ])
      if (this.states.get(accountId) !== state || state.window !== win || state.generation !== generation)
        return { ready: false, captcha: false }
      return { ready: result?.ready === true, captcha: result?.captcha === true }
    } catch {
      return { ready: false, captcha: false }
    } finally {
      if (timeout) clearTimeout(timeout)
    }
  }

  private async waitForPageReady(accountId: string, timeoutMs = 5000): Promise<PageState> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const state = this.states.get(accountId)
      if (!state?.window || state.window.isDestroyed()) return { ready: false, captcha: false }
      const page = await this.pageState(accountId)
      if (page.ready || page.captcha) return page
      if (Date.now() >= deadline) return page
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }

  async ensure(accountId: string): Promise<BrowserWindow> {
    const state = this.stateFor(accountId)
    this.disarmIdle(state)
    if (state.starting) return state.starting
    if (state.window && !state.window.isDestroyed() && state.status !== 'failed') return state.window
    if (state.window) {
      const old = state.window
      state.window = null
      state.documentCommitted = false
      state.cancelStart = null
      if (!old.isDestroyed()) old.destroy()
    }
    const partition = this.partition(accountId)
    const win = new BrowserWindow({
      width: 1120,
      height: 800,
      show: false,
      title: 'CollectHub 抖音登录 / 验证',
      ...(this.parent() ? { parent: this.parent()! } : {}),
      webPreferences: {
        session: partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webgl: false,
        backgroundThrottling: false,
        autoplayPolicy: 'user-gesture-required'
      }
    })
    state.window = win
    state.documentCommitted = false

    const fail = (error: AppError) => {
      if (state.window !== win) return
      state.documentCommitted = false
      this.updateState(state, 'failed')
      state.cancelStart?.(error)
      state.cancelRequest?.(error)
    }

    win.webContents.setAudioMuted(true)
    win.webContents.on('dom-ready', () => {
      if (state.window !== win || !state.documentCommitted) return
      if (state.status === 'failed') this.updateState(state, win.isVisible() ? 'visible' : 'ready')
      void this.executeInPage(win, quietMediaScript).catch(() => {})
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event, url) => {
      if (!allowedPage(url)) event.preventDefault()
    })
    win.webContents.on('will-redirect', (event, url) => {
      if (!allowedPage(url)) event.preventDefault()
    })
    win.webContents.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
      if (state.window !== win) return
      if (isMainFrame && !inPlace) {
        state.documentCommitted = false
        state.generation++
        if (state.cancelRequest)
          state.cancelRequest(new AppError('PAGE_CHANGED', '抖音页面发生导航，本次响应已丢弃。'))
      }
    })
    win.webContents.on('did-navigate', (_event, url, responseCode) => {
      if (state.window !== win) return
      if (responseCode >= 500) {
        fail(
          new AppError(
            'BROWSER_NOT_READY',
            `抖音页面加载失败（HTTP ${responseCode}），请检查网络后重新打开。`,
            'http.error'
          )
        )
        return
      }
      state.documentCommitted = allowedPage(url)
    })
    win.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return
      fail(new AppError('BROWSER_NOT_READY', `抖音页面加载失败（${code}），请检查网络或代理后重新打开。`))
    })
    win.webContents.on('render-process-gone', (_event, details) => {
      fail(
        new AppError(
          'BROWSER_CRASHED',
          `抖音页面进程意外停止（${details.reason}），请重新打开窗口。`
        )
      )
    })
    win.on('close', (event) => {
      event.preventDefault()
      if (state.window === win && state.starting) {
        this.release(accountId)
        return
      }
      win.hide()
      state.interaction = null
      this.attention?.({ type: 'closed', accountId })
      if (state.status !== 'failed') this.updateState(state, 'ready')
      this.armIdle(state)
    })
    this.updateState(state, 'starting')

    state.starting = (async () => {
      let timeout: ReturnType<typeof setTimeout> | undefined
      let onDomReady: () => void = () => {}
      let onLoaded: () => void = () => {}
      try {
        const cancelled = new Promise<never>((_resolve, reject) => {
          state.cancelStart = (reason = new AppError('CANCELLED', '抖音窗口初始化已取消。')) =>
            reject(reason)
        })
        const documentReady = new Promise<void>((resolve) => {
          onLoaded = () => {
            if (
              state.window === win &&
              !win.isDestroyed() &&
              state.documentCommitted &&
              allowedPage(win.webContents.getURL())
            )
              resolve()
          }
          // Interactive login can probe as soon as the DOM exists. Hidden
          // collection still waits for page scripts/SDK initialization.
          onDomReady = () => {
            if (state.interaction) onLoaded()
          }
          win.webContents.on('dom-ready', onDomReady)
          win.webContents.on('did-finish-load', onLoaded)
        })
        await Promise.race([
          cancelled,
          documentReady,
          win
            .loadURL('https://www.douyin.com/user/self?showTab=like')
            .then(() => documentReady)
            .catch((error) => {
              if (error?.code === 'ERR_ABORTED' || error?.errno === -3) return documentReady
              throw error
            }),
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(
              () => reject(new AppError('BROWSER_NOT_READY', '抖音页面加载超时，请打开窗口检查网络后重试。')),
              35_000
            )
          })
        ])
        if (win.isDestroyed() || state.window !== win)
          throw new AppError('CANCELLED', '页面初始化已取消。')
        this.updateState(state, win.isVisible() ? 'visible' : 'ready')
        this.armIdle(state)
        return win
      } catch (error) {
        if (state.window === win) this.updateState(state, 'failed')
        if (error instanceof AppError) throw error
        throw new AppError('BROWSER_NOT_READY', '抖音页面未加载成功，请检查网络后重新打开。')
      } finally {
        if (timeout) clearTimeout(timeout)
        if (!win.isDestroyed()) {
          win.webContents.removeListener('dom-ready', onDomReady)
          win.webContents.removeListener('did-finish-load', onLoaded)
        }
        if (state.window === win) {
          state.starting = null
          state.cancelStart = null
        }
      }
    })()
    return state.starting
  }

  async show(accountId: string): Promise<void> {
    await this.ensure(accountId)
    const state = this.states.get(accountId)
    if (state?.window && !state.window.isDestroyed()) {
      state.window.show()
      state.window.focus()
      this.updateState(state, 'visible')
    }
  }

  async hide(accountId: string, verified = true): Promise<void> {
    const state = this.states.get(accountId)
    if (!state?.window || state.window.isDestroyed()) return
    void this.executeInPage(state.window, quietMediaScript).catch(() => {})
    state.window.hide()
    if (verified) state.interaction = null
    if (state.status !== 'failed') this.updateState(state, 'ready')
    this.armIdle(state)
  }

  release(accountId?: string, notify = true): void {
    if (accountId) {
      this.releaseState(accountId, notify)
      return
    }
    const keys = [...this.states.keys()]
    for (const key of keys) this.releaseState(key, false)
    if (notify) this.changed()
  }

  private releaseState(accountId: string, notify: boolean): void {
    const state = this.states.get(accountId)
    if (!state) return
    this.disarmIdle(state)
    state.cancelRequest?.(new AppError('CANCELLED', '引擎已释放。'))
    state.cancelStart?.(new AppError('CANCELLED', '引擎已释放。'))
    const win = state.window
    state.window = null
    state.documentCommitted = false
    state.starting = null
    state.cancelStart = null
    state.cancelRequest = null
    state.interaction = null
    state.status = 'stopped'
    state.generation++
    this.states.delete(accountId)
    if (win && !win.isDestroyed()) win.destroy()
    if (notify) this.changed()
  }

  request(
    accountId: string,
    operation: Operation,
    parameters: Record<string, string> = {},
    signal?: AbortSignal
  ): Promise<Record<string, any>> {
    const state = this.stateFor(accountId)
    const run = state.lane.then(() => {
      signal?.throwIfAborted()
      return this.doRequest(accountId, operation, parameters, signal)
    })
    state.lane = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async doRequest(
    accountId: string,
    operation: Operation,
    parameters: Record<string, string>,
    signal?: AbortSignal
  ): Promise<Record<string, any>> {
    const state = this.stateFor(accountId)
    this.disarmIdle(state)
    const id = randomUUID()
    const timeoutMs = 12_000
    let win: BrowserWindow | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let generation: number | null = null
    const cancelRequest = (reason = new AppError('CANCELLED', '请求已停止，未推进断点。')) => {
      if (win && !win.isDestroyed())
        void this.executeInPage(
          win,
          `globalThis.__collecthubRequests?.get(${serializeForScript(id)})?.abort()`
        ).catch(() => {})
      rejectCancelled(reason)
    }
    let rejectCancelled: (reason: AppError) => void = () => {}
    const cancelled = new Promise<never>((_resolve, reject) => {
      rejectCancelled = reject
    })
    state.cancelRequest = cancelRequest
    const onAbort = () => cancelRequest()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const ready = this.ensure(accountId)
      win = await Promise.race([ready, cancelled])
      if (this.states.get(accountId) !== state || state.window !== win)
        throw new AppError('CANCELLED', '账号已变化，请求已取消。')
      const before = await Promise.race([this.waitForPageReady(accountId), cancelled])
      if (!before.ready) throw new AppError('BROWSER_NOT_READY', '抖音页面尚未就绪，请稍候再试。')
      if (before.captcha)
        throw new AppError('VERIFICATION_REQUIRED', '检测到安全验证，请打开抖音窗口完成验证后继续。')
      generation = state.generation
      timer = setTimeout(() => {
        cancelRequest(new AppError('TIMEOUT', '接口响应超时，请检查登录、网络或人工验证。'))
      }, timeoutMs + 1500)
      const reply = await Promise.race([
        this.executeInPage<PageReply>(win, buildPageScript({ id, operation, parameters, timeout: timeoutMs })),
        cancelled
      ])
      if (this.states.get(accountId) !== state || state.window !== win)
        throw new AppError('CANCELLED', '页面或账号已变化，旧响应已丢弃。')
      if (generation !== state.generation)
        throw new AppError('PAGE_CHANGED', '抖音页面发生导航，本次响应已丢弃。')
      if (!reply || reply.id !== id)
        throw new AppError('INVALID_RESPONSE', '请求关联校验失败。', 'request.mismatch')
      if (reply.error === 'TOO_LARGE')
        throw new AppError('INVALID_RESPONSE', '接口响应过大，已停止处理。', 'body.oversized')
      if (reply.error)
        throw new AppError(
          reply.error === 'TIMEOUT' ? 'TIMEOUT' : 'NETWORK_ERROR',
          '接口未正常返回，请检查抖音窗口后重试。'
        )
      if (typeof reply.body !== 'string' || typeof reply.status !== 'number')
        throw new AppError('INVALID_RESPONSE', '接口响应格式不正确。')
      const after = await this.pageState(accountId)
      if (this.states.get(accountId) !== state || state.window !== win)
        throw new AppError('CANCELLED', '账号已变化，旧响应已丢弃。')
      if (generation !== state.generation)
        throw new AppError('PAGE_CHANGED', '抖音页面已导航，旧响应已丢弃。')
      if (after.captcha)
        throw new AppError('VERIFICATION_REQUIRED', '检测到安全验证，请在抖音窗口完成后继续。')
      const data = parseResponse(reply.body, reply.status, {
        operation,
        workId: parameters.aweme_id ?? parameters.item_id
      })
      return data
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError('NETWORK_ERROR', '接口未正常返回，请检查抖音窗口后重试。')
    } finally {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (state.cancelRequest === cancelRequest) state.cancelRequest = null
      if (
        this.states.get(accountId) === state &&
        state.window &&
        !state.window.isDestroyed() &&
        !state.window.isVisible() &&
        state.status !== 'failed' &&
        state.status !== 'starting'
      )
        this.armIdle(state)
    }
  }
}
