import { BrowserWindow, session } from 'electron'
import type { EngineState, EngineStatus } from '../../../shared/contracts'
import { AppError } from '../../errors'
import type { AttentionEvent } from '../types'
import { CHROME_USER_AGENT } from '../user-agent'

type Obj = Record<string, any>

const PIXIV_ORIGIN = 'https://www.pixiv.net'
const PIXIV_LOGIN_URL =
  'https://accounts.pixiv.net/login?lang=zh&source=pc&view_type=page&ref=wwwtop_accounts_index'

const object = (value: unknown): Obj =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : {}
const AUTH_HOSTS = [
  'pixiv.net',
  'google.com',
  'gstatic.com',
  'googleusercontent.com',
  'x.com',
  'twitter.com',
  'twimg.com',
  'facebook.com',
  'fbcdn.net',
  'apple.com',
  'icloud.com',
  'line.me',
  'line-scdn.net',
  'yahoo.co.jp',
  'yahoo.com'
]

const allowedHost = (hostname: string): boolean =>
  AUTH_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`))

const allowedPage = (value: string): boolean => {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      allowedHost(url.hostname)
    )
  } catch {
    return false
  }
}

const isPixivPage = (value: string): boolean => {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'pixiv.net' || url.hostname === 'www.pixiv.net')
    )
  } catch {
    return false
  }
}

const guardedSessions = new WeakSet<Electron.Session>()

const IDENTITY_SCRIPT = `(() => {
  try {
    const next = window.__NEXT_DATA__;
    const props = (next && next.props && next.props.pageProps) || {};
    const ga = (props && props.gaUserData) || {};
    const user = (props && (props.userData || props.user)) || {};
    const pick = (value) => (typeof value === 'string' ? value : '');
    const id = pick(ga.userId) || String(user.userId || user.id || '');
    const loggedIn =
      props.isLoggedIn === true ||
      ga.login === true ||
      /^\\d+$/.test(id);
    return {
      loggedIn,
      userId: /^\\d+$/.test(id) ? id : '',
      nickname: pick(user.name || user.nickname || props.userName),
      avatar: pick(user.image || user.profileImageUrl || user.avatar)
    };
  } catch (error) {
    return { loggedIn: false, userId: '', nickname: '', avatar: '' };
  }
})()`

const PAGE_STATE_SCRIPT = `(() => {
  const ready = !!document.body && ['interactive', 'complete'].includes(document.readyState);
  let captcha = false;
  const nodes = document.querySelectorAll(
    '#challenge-stage, #challenge-form, [class*="cf-challenge" i], [class*="captcha" i], iframe[src*="captcha" i], iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i]'
  );
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (rect.width < 30 || rect.height < 15 || rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) continue;
    if (node.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
    captcha = true;
    break;
  }
  return { ready, captcha: ready && captcha };
})()`

const QUIET_MEDIA_SCRIPT = `(() => {
  const pause = (node) => {
    if (node instanceof HTMLMediaElement) { node.muted = true; node.pause(); }
  };
  document.querySelectorAll('video, audio').forEach(pause);
  document.addEventListener('play', (event) => pause(event.target), true);
})()`

interface AccountEngine {
  accountId: string
  status: EngineStatus
  interaction: 'login' | 'verification' | null
  idle: ReturnType<typeof setTimeout> | null
  lane: Promise<unknown>
  cancelReason: AppError | null
  window: BrowserWindow | null
  starting: Promise<void> | null
  documentCommitted: boolean
  loadedUrl: string | null
  generation: number
}

export interface PixivAjaxResult {
  status: number
  url: string
  json: unknown | null
  text: string
}

export interface PixivAjaxOptions {
  method?: 'GET' | 'POST'
  form?: Record<string, string>
}

export class PixivEngine {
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
    return chosen
      ? { status: chosen.status, accountId: chosen.accountId }
      : { status: 'stopped', accountId: null }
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
      const state = this.states.get(accountId)
      if (state) state.cancelReason = reason
      return
    }
    for (const state of this.states.values()) state.cancelReason = reason
  }

  private stateFor(accountId: string): AccountEngine {
    let state = this.states.get(accountId)
    if (!state) {
      state = {
        accountId,
        status: 'stopped',
        interaction: null,
        idle: null,
        lane: Promise.resolve(),
        cancelReason: null,
        window: null,
        starting: null,
        documentCommitted: false,
        loadedUrl: null,
        generation: 0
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

  private setStatus(state: AccountEngine, status: EngineStatus): void {
    if (state.status === status) return
    state.status = status
    this.changed()
  }

  private disarmIdle(state: AccountEngine): void {
    if (state.idle) clearTimeout(state.idle)
    state.idle = null
  }

  private armIdle(state: AccountEngine, delay = 300_000): void {
    this.disarmIdle(state)
    const win = state.window
    if (win && !win.isDestroyed() && win.isVisible()) return
    state.idle = setTimeout(() => {
      if (this.states.get(state.accountId) === state) {
        const current = state.window
        if (current && !current.isDestroyed() && current.isVisible()) return
        this.release(state.accountId)
      }
    }, delay)
    state.idle.unref()
  }

  private beginRequest(state: AccountEngine): void {
    state.cancelReason = null
  }

  private endRequest(state: AccountEngine): void {
    state.cancelReason = null
    if (this.states.get(state.accountId) === state) this.armIdle(state)
  }

  private checkCancelled(state: AccountEngine): void {
    if (state.cancelReason) throw state.cancelReason
  }

  private enqueue<T>(state: AccountEngine, task: () => Promise<T>): Promise<T> {
    const run = state.lane.then(task)
    state.lane = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async executeScript<T>(win: BrowserWindow, code: string): Promise<T | null> {
    try {
      if (win.isDestroyed() || win.webContents.isDestroyed()) return null
      return (await win.webContents.mainFrame.executeJavaScript(code)) as T
    } catch {
      return null
    }
  }

  private currentUrl(state: AccountEngine): string {
    const win = state.window
    if (!win || win.isDestroyed()) return ''
    return state.loadedUrl ?? win.webContents.getURL()
  }

  private slotAtUrl(state: AccountEngine, target: string): boolean {
    const current = this.currentUrl(state)
    if (!current || !allowedPage(current)) return false
    try {
      const a = new URL(current)
      const b = new URL(target)
      const pathA = a.pathname.replace(/\/+$/, '') || '/'
      const pathB = b.pathname.replace(/\/+$/, '') || '/'
      return a.origin === b.origin && pathA === pathB && a.search === b.search
    } catch {
      return false
    }
  }

  private createWindow(state: AccountEngine): BrowserWindow {
    const partition = this.partition(state.accountId)
    const win = new BrowserWindow({
      width: 1120,
      height: 800,
      show: false,
      title: 'CollectHub Pixiv 登录 / 验证',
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
    win.webContents.setAudioMuted(true)
    win.webContents.on('dom-ready', () => {
      if (state.window !== win) return
      void this.executeScript(win, QUIET_MEDIA_SCRIPT).catch(() => undefined)
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event, url) => {
      if (!allowedPage(url)) event.preventDefault()
    })
    win.webContents.on('will-redirect', (event, url) => {
      if (!allowedPage(url)) event.preventDefault()
    })
    win.webContents.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
      if (state.window !== win || !isMainFrame || inPlace) return
      state.documentCommitted = false
      state.loadedUrl = null
      state.generation += 1
    })
    win.webContents.on('did-navigate', (_event, url) => {
      if (state.window !== win) return
      state.loadedUrl = url
      state.documentCommitted = allowedPage(url)
    })
    win.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (state.window !== win || !isMainFrame) return
      state.loadedUrl = url
      state.documentCommitted = allowedPage(url)
    })
    win.webContents.on('render-process-gone', () => {
      if (state.window !== win) return
      state.window = null
      state.loadedUrl = null
      state.documentCommitted = false
      if (!win.isDestroyed()) win.destroy()
      if (this.states.get(state.accountId) === state) this.setStatus(state, 'failed')
    })
    win.on('close', (event) => {
      if (state.window !== win) return
      event.preventDefault()
      if (this.states.get(state.accountId) !== state) return
      win.hide()
      state.interaction = null
      this.attention?.({ type: 'closed', accountId: state.accountId })
      if (state.status !== 'failed') this.setStatus(state, 'ready')
      this.armIdle(state)
    })
    win.on('closed', () => {
      if (state.window === win) {
        state.window = null
        state.loadedUrl = null
        state.documentCommitted = false
      }
    })
    return win
  }

  private destroyWindow(state: AccountEngine): void {
    const win = state.window
    state.window = null
    state.starting = null
    state.loadedUrl = null
    state.documentCommitted = false
    state.generation += 1
    if (win && !win.isDestroyed()) win.destroy()
  }

  private async loadUrl(state: AccountEngine, url: string): Promise<void> {
    const win = state.window
    if (!win || win.isDestroyed())
      throw new AppError('BROWSER_NOT_READY', 'Pixiv 窗口尚未就绪，请稍后重试。')
    state.loadedUrl = null
    state.documentCommitted = false
    const startedGeneration = state.generation
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const cleanup = () => {
        clearTimeout(timer)
        if (!win.isDestroyed()) {
          win.webContents.removeListener('did-finish-load', onDone)
          win.webContents.removeListener('did-fail-load', onFail)
        }
      }
      const finish = (error?: AppError) => {
        if (settled) return
        settled = true
        cleanup()
        if (error) reject(error)
        else resolve()
      }
      const onDone = () => {
        if (state.window !== win || this.states.get(state.accountId) !== state) {
          finish(new AppError('CANCELLED', '页面已变化，加载已取消。'))
          return
        }
        if (state.generation !== startedGeneration && state.loadedUrl) {
          finish()
          return
        }
        const finalUrl = win.webContents.getURL()
        state.loadedUrl = finalUrl
        state.documentCommitted = allowedPage(finalUrl)
        finish()
      }
      const onFail = (
        _event: Electron.Event,
        code: number,
        _description: string,
        _url: string,
        isMainFrame: boolean
      ) => {
        if (!isMainFrame || code === -3) return
        finish(
          new AppError(
            'BROWSER_NOT_READY',
            `Pixiv 页面加载失败（${code}），请检查网络或代理后重试。`
          )
        )
      }
      const timer = setTimeout(
        () => finish(new AppError('BROWSER_NOT_READY', 'Pixiv 页面加载超时，请检查网络后重试。')),
        40_000
      )
      win.webContents.on('did-finish-load', onDone)
      win.webContents.on('did-fail-load', onFail)
      win.loadURL(url).catch((error: any) => {
        if (error?.code === 'ERR_ABORTED' || error?.errno === -3) return
        finish(new AppError('BROWSER_NOT_READY', 'Pixiv 页面未加载成功，请检查网络后重试。'))
      })
    })
  }

  private async openWindow(state: AccountEngine, url: string, force = false): Promise<BrowserWindow> {
    if (state.starting) await state.starting.catch(() => undefined)
    if (state.window && !state.window.isDestroyed() && state.status !== 'failed') {
      if (force || !this.slotAtUrl(state, url)) await this.loadUrl(state, url)
      return state.window
    }
    if (state.window) this.destroyWindow(state)
    if (state.status === 'stopped' || state.status === 'failed')
      this.setStatus(state, state.interaction ? 'visible' : 'starting')
    const win = this.createWindow(state)
    state.window = win
    let start: Promise<void>
    start = this.loadUrl(state, url)
      .catch((error) => {
        if (state.status === 'starting' || state.status === 'visible')
          this.setStatus(state, 'failed')
        throw error
      })
      .finally(() => {
        if (state.starting === start) state.starting = null
        if (this.states.get(state.accountId) !== state) return
        if (state.status === 'starting')
          this.setStatus(state, win.isDestroyed() || !win.isVisible() ? 'ready' : 'visible')
      })
    state.starting = start
    await start
    return win
  }

  private async ensurePixivPage(state: AccountEngine): Promise<BrowserWindow> {
    const win = state.window
    if (win && !win.isDestroyed() && isPixivPage(this.currentUrl(state))) return win
    return this.openWindow(state, `${PIXIV_ORIGIN}/`)
  }

  async pageState(accountId: string): Promise<{ ready: boolean; captcha: boolean }> {
    const state = this.states.get(accountId)
    const win = state?.window
    if (!state || !win || win.isDestroyed()) return { ready: false, captcha: false }
    const current = this.currentUrl(state)
    if (!state.documentCommitted || !isPixivPage(current))
      return { ready: false, captcha: false }
    const generation = state.generation
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([
        this.executeScript<Partial<{ ready: boolean; captcha: boolean }>>(win, PAGE_STATE_SCRIPT),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 1500)
        })
      ])
      if (
        this.states.get(accountId) !== state ||
        state.window !== win ||
        state.generation !== generation
      )
        return { ready: false, captcha: false }
      return { ready: result?.ready === true, captcha: result?.captcha === true }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async ensure(accountId: string): Promise<void> {
    const state = this.stateFor(accountId)
    this.disarmIdle(state)
    await this.ensurePixivPage(state)
  }

  async show(accountId: string): Promise<void> {
    const state = this.stateFor(accountId)
    this.disarmIdle(state)
    try {
      const win = await this.openWindow(state, PIXIV_LOGIN_URL)
      if (win.isDestroyed()) throw new AppError('BROWSER_NOT_READY', 'Pixiv 窗口已关闭，请重试。')
      win.show()
      win.focus()
      this.setStatus(state, 'visible')
      this.armIdle(state)
    } catch (error) {
      this.setStatus(state, 'failed')
      throw error
    }
  }

  async hide(accountId: string): Promise<void> {
    const state = this.states.get(accountId)
    const win = state?.window
    if (!state || !win || win.isDestroyed()) return
    win.hide()
    state.interaction = null
    if (state.status !== 'failed') this.setStatus(state, 'ready')
    this.armIdle(state)
  }

  release(accountId?: string, notify = true): void {
    if (accountId) {
      this.releaseState(accountId, notify)
      return
    }
    for (const key of [...this.states.keys()]) this.releaseState(key, false)
    if (notify) this.changed()
  }

  private releaseState(accountId: string, notify: boolean): void {
    const state = this.states.get(accountId)
    if (!state) return
    this.disarmIdle(state)
    state.cancelReason = new AppError('CANCELLED', '引擎已释放。')
    state.interaction = null
    state.status = 'stopped'
    this.destroyWindow(state)
    this.states.delete(accountId)
    if (notify) this.changed()
  }

  private async pageFetch(
    win: BrowserWindow,
    path: string,
    options: PixivAjaxOptions = {}
  ): Promise<PixivAjaxResult> {
    const method = options.method ?? 'GET'
    const form = options.form ?? null
    const script = `(async () => {
      try {
        const method = ${JSON.stringify(method)};
        const form = ${JSON.stringify(form)};
        const csrfToken = (() => {
          try {
            const next = window.__NEXT_DATA__;
            const props = (next && next.props && next.props.pageProps) || {};
            let state = props.serverSerializedPreloadedState;
            if (typeof state === 'string') state = JSON.parse(state);
            const token = state && state.api && state.api.token;
            return typeof token === 'string' ? token : '';
          } catch {
            return '';
          }
        })();
        if (method !== 'GET' && !csrfToken) {
          return { status: 0, url: '', text: '', error: 'CSRF_TOKEN_MISSING' };
        }
        const headers = { Accept: 'application/json, text/plain, */*' };
        if (method !== 'GET') {
          headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
          headers['x-csrf-token'] = csrfToken;
        }
        const response = await fetch(${JSON.stringify(path)}, {
          credentials: 'include',
          cache: 'no-store',
          method,
          headers,
          ...(method !== 'GET' ? { body: new URLSearchParams(form || {}).toString() } : {})
        });
        const text = await response.text();
        return { status: response.status, url: response.url || '', text };
      } catch (error) {
        return { status: 0, url: '', text: '', error: String(error && error.message || error) };
      }
    })()`
    const raw = await this.executeScript<Obj | null>(win, script)
    const status = typeof raw?.status === 'number' ? raw.status : 0
    const url = typeof raw?.url === 'string' ? raw.url : ''
    const bodyText = typeof raw?.text === 'string' ? raw.text : ''
    if (status === 0 && raw?.error === 'CSRF_TOKEN_MISSING')
      throw new AppError('AUTH_REQUIRED', 'Pixiv 页面缺少写操作校验信息，请刷新 Pixiv 窗口后重试。')
    if (status === 0)
      throw new AppError('NETWORK_ERROR', '无法连接 Pixiv，请检查网络或代理后重试。')
    if (status === 401 || status === 403)
      throw new AppError('AUTH_REQUIRED', 'Pixiv 登录状态已失效，请打开 Pixiv 窗口重新登录。')
    if (status >= 500)
      throw new AppError('NETWORK_ERROR', 'Pixiv 服务暂时无法访问，请稍后重试。')
    let json: unknown | null = null
    try {
      json = JSON.parse(bodyText)
    } catch {
      json = null
    }
    if (json === null && path.startsWith('/ajax/')) {
      if (/challenge|captcha/i.test(url) || /challenge|captcha/i.test(bodyText.slice(0, 4000)))
        throw new AppError(
          'VERIFICATION_REQUIRED',
          'Pixiv 要求人工验证，请打开 Pixiv 窗口完成后继续。'
        )
      throw new AppError('AUTH_REQUIRED', 'Pixiv 登录状态已失效，请打开 Pixiv 窗口重新登录。')
    }
    return { status, url, json, text: bodyText }
  }

  async fetchAjax(
    accountId: string,
    path: string,
    options: PixivAjaxOptions = {}
  ): Promise<PixivAjaxResult> {
    if (!path.startsWith('/') || path.startsWith('//'))
      throw new AppError('INVALID_INPUT', '无效的 Pixiv 接口地址。')
    const state = this.stateFor(accountId)
    return this.enqueue(state, async () => {
      this.beginRequest(state)
      try {
        const win = await this.ensurePixivPage(state)
        this.checkCancelled(state)
        const result = await this.pageFetch(win, path, options)
        this.checkCancelled(state)
        return result
      } finally {
        this.endRequest(state)
      }
    })
  }

  readIdentity(accountId: string): Promise<unknown> {
    const state = this.stateFor(accountId)
    return this.enqueue(state, async () => {
      this.beginRequest(state)
      try {
        const win = await this.ensurePixivPage(state)
        this.checkCancelled(state)
        const raw = await this.executeScript<Obj | null>(win, IDENTITY_SCRIPT)
        const userId = typeof raw?.userId === 'string' ? raw.userId : ''
        if (!raw || raw.loggedIn !== true || !/^\d{1,20}$/.test(userId))
          throw new AppError(
            'AUTH_REQUIRED',
            '尚未取得 Pixiv 登录身份，请在 Pixiv 窗口完成登录后重新核验。',
            'payload.identity'
          )
        let nickname = typeof raw.nickname === 'string' ? raw.nickname : ''
        let avatar = typeof raw.avatar === 'string' ? raw.avatar : ''
        try {
          const response = await this.pageFetch(win, `/ajax/user/${userId}?full=1&lang=zh`)
          const root = object(response.json)
          const body = object(root.body)
          if (typeof body.name === 'string' && body.name.trim()) nickname = body.name
          const image =
            typeof body.imageBig === 'string'
              ? body.imageBig
              : typeof body.image === 'string'
                ? body.image
                : ''
          if (image) avatar = image
        } catch (error) {
          if (error instanceof AppError && error.code === 'CANCELLED') throw error
        }
        return { loggedIn: true, userId, nickname, avatar }
      } finally {
        this.endRequest(state)
      }
    })
  }
}
