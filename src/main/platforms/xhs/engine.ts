import { BrowserWindow, session } from 'electron'
import type { CommentPage, EngineState, EngineStatus } from '../../../shared/contracts'
import { AppError } from '../../errors'
import type { AttentionEvent } from '../types'
import {
  findXhsSearchToken,
  parseXhsCommentPage,
  parseXhsCommentReplies,
  parseXhsWriteResult,
  type XhsListSnapshot
} from './parse'
import { CHROME_USER_AGENT } from '../user-agent'

type Obj = Record<string, any>

const XHS_ORIGIN = 'https://www.xiaohongshu.com'
const XHS_MOBILE_USER_AGENT =
  'mozilla/5.0 (linux; u; android 16; zh-cn; 25042pn24c build/bp2a.250605.031.a3) applewebkit/537.36 (khtml, like gecko) chrome/122.0.6261.119 mobile safari/537.36 xiaomi/miuibrowser/19.7.50807'
const XHS_PROFILE_QUERY = 'xhsshare=CopyLink&appuid=6396cb1b0000000026007d94&apptime=1729493012'
const object = (value: unknown): Obj =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : {}
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const allowedPage = (value: string): boolean => {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      (url.hostname === 'xiaohongshu.com' || url.hostname.endsWith('.xiaohongshu.com'))
    )
  } catch {
    return false
  }
}

const guardedSessions = new WeakSet<Electron.Session>()

interface CapturedResponse {
  url: string
  path: string
  cursor: string
  json: unknown
  at: number
}

type SlotKind = 'main' | 'likes' | 'favorites' | 'search' | 'profile'

interface WindowSlot {
  kind: SlotKind
  window: BrowserWindow | null
  starting: Promise<void> | null
  documentCommitted: boolean
  loadedUrl: string | null
  captures: CapturedResponse[]
  pending: Map<string, { url: string }>
  generation: number
  cdpReady: Promise<void> | null
}

interface AccountEngine {
  accountId: string
  status: EngineStatus
  interaction: 'login' | 'verification' | null
  idle: ReturnType<typeof setTimeout> | null
  lane: Promise<unknown>
  cancelReason: AppError | null
  main: WindowSlot
  likes: WindowSlot
  favorites: WindowSlot
  search: WindowSlot
  profile: WindowSlot
}

interface NoteInteractionInfo {
  ready: boolean
  stateReady: boolean
  loggedIn: boolean
  liked: boolean | null
  collected: boolean | null
  hasLike: boolean
  hasCollect: boolean
}

const IDENTITY_SCRIPT = `(() => {
  const state = window.__INITIAL_STATE__;
  if (!state || !state.user) return { loggedIn: false };
  const unwrap = (value) => {
    let current = value;
    for (let i = 0; i < 4; i += 1) {
      if (!current || typeof current !== 'object') break;
      if ('_rawValue' in current && current._rawValue !== undefined) { current = current._rawValue; continue; }
      if ('_value' in current && current._value !== undefined) { current = current._value; continue; }
      if (current.__v_isRef && 'value' in current) { current = current.value; continue; }
      break;
    }
    return current;
  };
  const user = unwrap(state.user) || {};
  const info = unwrap(user.userInfo) || {};
  const pick = (value) => (typeof value === 'string' ? value : '');
  return {
    loggedIn: unwrap(user.loggedIn) === true && unwrap(info.guest) !== true,
    userId: pick(info.userId || info.user_id || info.id || user.userId),
    nickname: pick(info.nickname || info.nickName || info.userName || user.nickname),
    images: pick(info.images || info.avatar || info.image),
    imageb: pick(info.imageb || info.avatar || info.image)
  };
})()`

const PAGE_STATE_SCRIPT = `(() => {
  const ready = !!document.body && ['interactive', 'complete'].includes(document.readyState);
  let captcha = false;
  const nodes = document.querySelectorAll('[class*="captcha" i], [id*="captcha" i], iframe[src*="captcha" i]');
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

const LIST_SNAPSHOT_SCRIPT = `(() => {
  try {
    const unwrap = (value) => {
      let current = value;
      for (let i = 0; i < 5; i += 1) {
        if (!current || typeof current !== 'object') break;
        if ('_rawValue' in current && current._rawValue !== undefined) { current = current._rawValue; continue; }
        if ('_value' in current && current._value !== undefined) { current = current._value; continue; }
        if (current.__v_isRef && 'value' in current) { current = current.value; continue; }
        break;
      }
      return current;
    };
    const state = window.__INITIAL_STATE__;
    const user = state && state.user;
    if (!user) return JSON.stringify({ entries: [], cursor: null, hasMore: null });
    const activeTab = unwrap(user.activeTab) || {};
    const tabIndex = typeof activeTab.index === 'number' ? activeTab.index : -1;
    const notes = unwrap(user.notes);
    let selected = null;
    if (Array.isArray(notes)) {
      if (tabIndex >= 0) {
        const byIndex = unwrap(notes[tabIndex]);
        if (Array.isArray(byIndex)) selected = byIndex;
      }
      if (!selected) {
        selected = [];
        for (const groupRaw of notes) {
          const group = unwrap(groupRaw);
          if (Array.isArray(group)) for (const item of group) selected.push(item);
        }
      }
    }
    const entries = [];
    const seen = new Set();
    if (Array.isArray(selected)) {
      for (const itemRaw of selected) {
        const item = unwrap(itemRaw);
        if (!item || typeof item !== 'object') continue;
        const id = typeof item.id === 'string' ? item.id : '';
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const card = unwrap(item.noteCard) ?? unwrap(item.note) ?? unwrap(item);
        if (!card || typeof card !== 'object') continue;
        const merged = Object.assign({}, card);
        if (item.xsecToken && !merged.xsecToken && !merged.xsec_token) merged.xsec_token = item.xsecToken;
        entries.push({ id, note: merged });
      }
    }
    const queries = unwrap(user.noteQueries);
    let cursor = null;
    let hasMore = null;
    if (Array.isArray(queries)) {
      const query = unwrap(queries[tabIndex >= 0 && tabIndex < queries.length ? tabIndex : queries.length - 1]);
      if (query && typeof query === 'object') {
        if (typeof query.cursor === 'string' && query.cursor) cursor = query.cursor;
        if (typeof query.hasMore === 'boolean') hasMore = query.hasMore;
      }
    }
    return JSON.stringify({ entries, cursor, hasMore });
  } catch (error) {
    return JSON.stringify({ entries: [], cursor: null, hasMore: null });
  }
})()`

const SEARCH_TOKEN_SCRIPT = `(() => {
  try {
    const unwrap = (value) => {
      let current = value;
      for (let i = 0; i < 5; i += 1) {
        if (!current || typeof current !== 'object') break;
        if ('_rawValue' in current && current._rawValue !== undefined) { current = current._rawValue; continue; }
        if ('_value' in current && current._value !== undefined) { current = current._value; continue; }
        if (current.__v_isRef && 'value' in current) { current = current.value; continue; }
        break;
      }
      return current;
    };
    const state = window.__INITIAL_STATE__;
    const search = unwrap(state && state.search) || {};
    const feeds = unwrap(search.feeds) || [];
    const entries = [];
    if (Array.isArray(feeds)) {
      for (const itemRaw of feeds) {
        const item = unwrap(itemRaw) || {};
        const card = unwrap(item.noteCard ?? item.note_card ?? item.note) || {};
        const id = item.id || card.noteId || card.note_id || card.id;
        const token = item.xsecToken || item.xsec_token || card.xsecToken || card.xsec_token;
        if (typeof id === 'string' && id && typeof token === 'string' && token) {
          entries.push({ id, token });
        }
      }
    }
    return JSON.stringify({ entries });
  } catch (error) {
    return JSON.stringify({ entries: [] });
  }
})()`

const noteInteractionScript = (workId: string) => `(() => {
  try {
    const unwrap = (value) => {
      let current = value;
      for (let i = 0; i < 5; i += 1) {
        if (!current || typeof current !== 'object') break;
        if ('_rawValue' in current && current._rawValue !== undefined) { current = current._rawValue; continue; }
        if ('_value' in current && current._value !== undefined) { current = current._value; continue; }
        if (current.__v_isRef && 'value' in current) { current = current.value; continue; }
        break;
      }
      return current;
    };
    const workId = ${JSON.stringify(workId)};
    const state = window.__INITIAL_STATE__ || {};
    const user = unwrap(state.user) || {};
    const noteRoot = unwrap(state.note) || {};
    const map = unwrap(noteRoot.noteDetailMap) || {};
    let entry = unwrap(map[workId]) || null;
    if (!entry) {
      for (const key of Object.keys(map)) {
        const candidate = unwrap(map[key]) || {};
        const candidateNote = unwrap(candidate.note) || candidate;
        const id = candidateNote.noteId || candidateNote.note_id || candidateNote.id;
        if (id === workId) { entry = candidate; break; }
      }
    }
    const note = entry ? (unwrap(entry.note) || entry) : null;
    const interact = note ? (unwrap(note.interactInfo ?? note.interact_info) || {}) : {};
    const liked = typeof interact.liked === 'boolean' ? interact.liked : null;
    const collected = typeof interact.collected === 'boolean'
      ? interact.collected
      : (typeof interact.collect === 'boolean' ? interact.collect : null);
    const bar = document.querySelector('.interact-container .buttons.engage-bar-style');
    const likeButton = bar ? bar.querySelector('.like-wrapper') : null;
    const collectButton = bar ? bar.querySelector('.collect-wrapper') : null;
    return {
      ready: !!note && !!bar,
      stateReady: !!(window.__INITIAL_STATE__ && window.__INITIAL_STATE__.user),
      loggedIn: unwrap(user.loggedIn) === true,
      liked,
      collected,
      hasLike: !!likeButton,
      hasCollect: !!collectButton
    };
  } catch (error) {
    return {
      ready: false,
      stateReady: false,
      loggedIn: false,
      liked: null,
      collected: null,
      hasLike: false,
      hasCollect: false
    };
  }
})()`

const clickNoteInteractionScript = (action: 'unlike' | 'unfavorite') => `(() => {
  const selector = ${JSON.stringify(action === 'unlike' ? '.like-wrapper' : '.collect-wrapper')};
  const bar = document.querySelector('.interact-container .buttons.engage-bar-style');
  const button = bar ? bar.querySelector(selector) : null;
  if (!button) return { clicked: false };
  button.click();
  return { clicked: true };
})()`

const QUIET_MEDIA_SCRIPT = `(() => {
  const pause = (node) => {
    if (node instanceof HTMLMediaElement) { node.muted = true; node.pause(); }
  };
  document.querySelectorAll('video, audio').forEach(pause);
  document.addEventListener('play', (event) => pause(event.target), true);
})()`

const scrollScript = (
  preferComments: boolean
) => `(() => {
  const root = document.scrollingElement || document.documentElement;
  const candidates = [];
  for (const el of document.querySelectorAll('div, main, section')) {
    if (el.scrollHeight <= el.clientHeight + 80) continue;
    const style = getComputedStyle(el);
    if (!/(auto|scroll|overlay)/.test(style.overflowY)) continue;
    const hint = (el.className && typeof el.className === 'string' ? el.className : '') + ' ' + (el.id || '');
    const score = (${preferComments ? '/comment|note-scroller|scroll/i.test(hint) ? 2 : 0' : '0'}) * 1e9 + el.scrollHeight;
    candidates.push({ el, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  for (const item of candidates.slice(0, 3)) item.el.scrollTop = item.el.scrollHeight;
  if (${preferComments ? 'true' : 'false'}) {
    const comments = document.querySelectorAll('.comment-item, .parent-comment, [class*="comment-item" i], [class*="commentItem" i]');
    if (comments.length) comments[comments.length - 1].scrollIntoView({ block: 'end' });
    window.scrollBy(0, 400);
  } else {
    window.scrollTo(0, Math.max(root.scrollHeight, document.body ? document.body.scrollHeight : 0));
    window.dispatchEvent(new Event('scroll'));
  }
  return candidates.length;
})()`

const PROFILE_SCROLL_SCRIPT = scrollScript(false)
const COMMENT_SCROLL_SCRIPT = scrollScript(true)
const COMMENT_ENDPOINT = '/api/sns/web/v2/comment/page'
const REPLY_ENDPOINT = '/api/sns/web/v2/comment/sub/page'

const expandRepliesScript = (commentId: string) => `(() => {
  const root = document.getElementById('comment-' + ${JSON.stringify(commentId)});
  const thread = root?.closest('.parent-comment');
  if (!thread) return 'missing';
  const button = thread.querySelector('.show-more');
  if (!button) return 'waiting';
  button.click();
  return 'clicked';
})()`

function commentCaptureMatches(capture: CapturedResponse, workId: string, commentId?: string): boolean {
  if (capture.path !== (commentId ? REPLY_ENDPOINT : COMMENT_ENDPOINT)) return false
  const params = new URL(capture.url).searchParams
  if ((params.get('note_id') ?? params.get('noteId')) !== workId) return false
  return !commentId || (params.get('root_comment_id') ?? params.get('rootCommentId')) === commentId
}

const validPath = (path: string): string => {
  const normalized = path.replace(/\/+$/, '')
  return normalized || '/'
}

export class XhsEngine {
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
        accountId: state?.main.window ? accountId : null
      }
    }
    const active = [...this.states.values()].filter((state) => state.status !== 'stopped')
    const visible = active.find(
      (state) => state.main.window && !state.main.window.isDestroyed() && state.main.window.isVisible()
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

  private makeSlot(kind: SlotKind): WindowSlot {
    return {
      kind,
      window: null,
      starting: null,
      documentCommitted: false,
      loadedUrl: null,
      captures: [],
      pending: new Map(),
      generation: 0,
      cdpReady: null
    }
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
        main: this.makeSlot('main'),
        likes: this.makeSlot('likes'),
        favorites: this.makeSlot('favorites'),
        search: this.makeSlot('search'),
        profile: this.makeSlot('profile')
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

  private hasVisibleWindow(state: AccountEngine): boolean {
    return [state.main, state.likes, state.favorites, state.search, state.profile].some(
      (slot) => slot.window && !slot.window.isDestroyed() && slot.window.isVisible()
    )
  }

  private armIdle(state: AccountEngine, delay = 300_000): void {
    this.disarmIdle(state)
    state.idle = setTimeout(() => {
      if (this.states.get(state.accountId) === state && !this.hasVisibleWindow(state))
        this.release(state.accountId)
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

  private async delay(state: AccountEngine, ms: number): Promise<void> {
    const started = Date.now()
    for (;;) {
      this.checkCancelled(state)
      const remaining = ms - (Date.now() - started)
      if (remaining <= 0) return
      await wait(Math.min(100, remaining))
    }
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

  private async executeJson<T>(win: BrowserWindow, code: string): Promise<T | null> {
    return this.executeScript<T>(win, code)
  }

  private slotAtUrl(slot: WindowSlot, target: string): boolean {
    const win = slot.window
    if (!win || win.isDestroyed()) return false
    const current = slot.loadedUrl ?? win.webContents.getURL()
    if (!current || !allowedPage(current)) return false
    try {
      const a = new URL(current)
      const b = new URL(target)
      if (a.origin !== b.origin) return false
      const path = validPath(b.pathname)
      if (validPath(a.pathname) !== path) return false
      for (const key of ['tab', 'subTab']) {
        if ((a.searchParams.get(key) ?? '') !== (b.searchParams.get(key) ?? '')) return false
      }
      if (path.startsWith('/explore/')) {
        if ((a.searchParams.get('xsec_token') ?? '') !== (b.searchParams.get('xsec_token') ?? ''))
          return false
      }
      if (path === '/search_result') {
        if ((a.searchParams.get('keyword') ?? '') !== (b.searchParams.get('keyword') ?? ''))
          return false
      }
      return true
    } catch {
      return false
    }
  }

  private handleCdpMessage(
    state: AccountEngine,
    slot: WindowSlot,
    win: BrowserWindow,
    method: string,
    params: any
  ): void {
    if (slot.window !== win) return
    if (method === 'Network.responseReceived') {
      const url = String(params?.response?.url ?? '')
      if (!url.includes('/api/sns/web/')) return
      slot.pending.set(String(params.requestId), { url })
      return
    }
    if (method === 'Network.loadingFailed') {
      slot.pending.delete(String(params?.requestId ?? ''))
      return
    }
    if (method !== 'Network.loadingFinished') return
    const requestId = String(params?.requestId ?? '')
    const info = slot.pending.get(requestId)
    if (!info) return
    slot.pending.delete(requestId)
    const generation = slot.generation
    void win.webContents.debugger
      .sendCommand('Network.getResponseBody', { requestId })
      .then((result: any) => {
        if (slot.window !== win || slot.generation !== generation || this.states.get(state.accountId) !== state)
          return
        const body = result?.base64Encoded
          ? Buffer.from(String(result.body ?? ''), 'base64').toString('utf8')
          : String(result?.body ?? '')
        let json: unknown
        try {
          json = JSON.parse(body)
        } catch {
          return
        }
        let path = ''
        let cursor = ''
        try {
          const parsed = new URL(info.url)
          path = parsed.pathname
          cursor = parsed.searchParams.get('cursor') ?? ''
        } catch {
          return
        }
        slot.captures.push({ url: info.url, path, cursor, json, at: Date.now() })
        if (slot.captures.length > 400) slot.captures.splice(0, slot.captures.length - 400)
      })
      .catch(() => undefined)
  }

  private createSlotWindow(state: AccountEngine, slot: WindowSlot): BrowserWindow {
    const partition = this.partition(state.accountId)
    const win = new BrowserWindow({
      width: 1120,
      height: 800,
      show: false,
      title:
        slot.kind === 'main'
          ? 'CollectHub 小红书登录 / 验证'
          : 'CollectHub 小红书数据',
      ...(slot.kind === 'main' && this.parent() ? { parent: this.parent()! } : {}),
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
    slot.generation += 1
    slot.documentCommitted = false
    slot.loadedUrl = null
    slot.captures = []
    slot.pending.clear()

    win.webContents.setAudioMuted(true)
    win.webContents.on('dom-ready', () => {
      if (slot.window !== win) return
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
      if (slot.window !== win || !isMainFrame || inPlace) return
      slot.documentCommitted = false
      slot.loadedUrl = null
      slot.generation += 1
      slot.captures = []
      slot.pending.clear()
    })
    win.webContents.on('did-navigate', (_event, url) => {
      if (slot.window !== win) return
      slot.loadedUrl = url
      slot.documentCommitted = allowedPage(url)
    })
    win.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (slot.window !== win || !isMainFrame) return
      slot.loadedUrl = url
      slot.documentCommitted = allowedPage(url)
    })
    win.webContents.on('render-process-gone', (_event, details) => {
      if (slot.window !== win) return
      slot.window = null
      slot.loadedUrl = null
      slot.captures = []
      slot.pending.clear()
      if (!win.isDestroyed()) win.destroy()
      if (slot === state.main && this.states.get(state.accountId) === state) {
        this.setStatus(state, 'failed')
        void details
      }
    })
    win.on('close', (event) => {
      if (slot.window !== win) return
      event.preventDefault()
      if (this.states.get(state.accountId) !== state) return
      win.hide()
      if (slot === state.main) {
        state.interaction = null
        this.attention?.({ type: 'closed', accountId: state.accountId })
        if (state.status !== 'failed') this.setStatus(state, 'ready')
        this.armIdle(state)
      }
    })
    win.on('closed', () => {
      if (slot.window === win) {
        slot.window = null
        slot.loadedUrl = null
        slot.documentCommitted = false
      }
    })

    try {
      win.webContents.debugger.attach('1.3')
      const listener = (_event: Electron.Event, method: string, params: any) =>
        this.handleCdpMessage(state, slot, win, method, params)
      win.webContents.debugger.on('message', listener)
      slot.cdpReady = win.webContents.debugger
        .sendCommand('Network.enable', {
          maxTotalBufferSize: 50_000_000,
          maxResourceBufferSize: 16_000_000
        })
        .then(() => undefined)
        .catch(() => undefined)
    } catch {
      slot.cdpReady = Promise.resolve()
    }
    return win
  }

  private destroySlot(slot: WindowSlot): void {
    const win = slot.window
    slot.window = null
    slot.starting = null
    slot.documentCommitted = false
    slot.loadedUrl = null
    slot.captures = []
    slot.pending.clear()
    slot.generation += 1
    slot.cdpReady = null
    if (win && !win.isDestroyed()) {
      try {
        if (win.webContents.debugger.isAttached()) win.webContents.debugger.detach()
      } catch {
        /* ignore */
      }
      win.destroy()
    }
  }

  private async loadSlotUrl(state: AccountEngine, slot: WindowSlot, url: string): Promise<void> {
    const win = slot.window
    if (!win || win.isDestroyed())
      throw new AppError('BROWSER_NOT_READY', '小红书窗口尚未就绪，请稍后重试。')
    slot.captures = []
    slot.pending.clear()
    slot.loadedUrl = null
    const startedGeneration = slot.generation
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
        if (slot.window !== win || this.states.get(state.accountId) !== state) {
          finish(new AppError('CANCELLED', '页面已变化，加载已取消。'))
          return
        }
        if (slot.generation !== startedGeneration && slot.loadedUrl) {
          finish()
          return
        }
        const finalUrl = win.webContents.getURL()
        slot.loadedUrl = finalUrl
        slot.documentCommitted = allowedPage(finalUrl)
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
            `小红书页面加载失败（${code}），请检查网络或代理后重试。`
          )
        )
      }
      const timer = setTimeout(
        () =>
          finish(
            new AppError('BROWSER_NOT_READY', '小红书页面加载超时，请检查网络后重试。')
          ),
        35_000
      )
      win.webContents.on('did-finish-load', onDone)
      win.webContents.on('did-fail-load', onFail)
      win.loadURL(url).catch((error: any) => {
        if (error?.code === 'ERR_ABORTED' || error?.errno === -3) return
        finish(
          new AppError('BROWSER_NOT_READY', '小红书页面未加载成功，请检查网络后重试。')
        )
      })
    })
  }

  private async openSlotWindow(
    state: AccountEngine,
    slot: WindowSlot,
    url: string,
    forceReload = false
  ): Promise<BrowserWindow> {
    if (slot.starting) await slot.starting.catch(() => undefined)
    if (slot.window && !slot.window.isDestroyed() && state.status !== 'failed') {
      if (forceReload || !this.slotAtUrl(slot, url)) await this.loadSlotUrl(state, slot, url)
      return slot.window
    }
    if (slot.window) this.destroySlot(slot)
    if (state.status === 'stopped' || state.status === 'failed')
      this.setStatus(state, state.interaction ? 'visible' : 'starting')
    const win = this.createSlotWindow(state, slot)
    slot.window = win
    let start: Promise<void>
    start = this.loadSlotUrl(state, slot, url)
      .catch((error) => {
        if (state.status === 'starting' || state.status === 'visible')
          this.setStatus(state, 'failed')
        throw error
      })
      .finally(() => {
        if (slot.starting === start) slot.starting = null
        if (this.states.get(state.accountId) !== state) return
        if (slot === state.main) {
          if (state.status === 'starting')
            this.setStatus(state, win.isDestroyed() || !win.isVisible() ? 'ready' : 'visible')
        } else if (state.status === 'starting') {
          this.setStatus(state, 'ready')
        }
      })
    slot.starting = start
    await start
    return win
  }

  async pageState(accountId: string): Promise<{ ready: boolean; captcha: boolean }> {
    const state = this.states.get(accountId)
    const slot = state?.main
    const win = slot?.window
    if (!state || !slot || !win || win.isDestroyed()) return { ready: false, captcha: false }
    if (!slot.documentCommitted || !allowedPage(win.webContents.getURL()))
      return { ready: false, captcha: false }
    const generation = slot.generation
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
        slot.window !== win ||
        slot.generation !== generation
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
    await this.openSlotWindow(state, state.main, `${XHS_ORIGIN}/explore`)
  }

  async show(accountId: string): Promise<void> {
    const state = this.stateFor(accountId)
    this.disarmIdle(state)
    try {
      const win = await this.openSlotWindow(state, state.main, `${XHS_ORIGIN}/explore`)
      if (win.isDestroyed()) throw new AppError('BROWSER_NOT_READY', '小红书窗口已关闭，请重试。')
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
    const win = state?.main.window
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
    this.destroySlot(state.main)
    this.destroySlot(state.likes)
    this.destroySlot(state.favorites)
    this.destroySlot(state.search)
    this.destroySlot(state.profile)
    this.states.delete(accountId)
    if (notify) this.changed()
  }

  readIdentity(accountId: string): Promise<unknown> {
    const state = this.stateFor(accountId)
    return this.enqueue(state, async () => {
      this.beginRequest(state)
      try {
        const win = await this.openSlotWindow(state, state.main, `${XHS_ORIGIN}/explore`)
        const raw = await this.executeJson<Obj | null>(win, IDENTITY_SCRIPT)
        if (!raw || raw.loggedIn !== true)
          throw new AppError(
            'AUTH_REQUIRED',
            '尚未取得登录身份，请在小红书窗口完成登录后重新核验。',
            'payload.identity'
          )
        return raw
      } finally {
        this.endRequest(state)
      }
    })
  }

  private async completeVerification(state: AccountEngine, url: string): Promise<void> {
    const win = await this.openSlotWindow(state, state.main, url, true)
    this.disarmIdle(state)
    state.interaction = 'verification'
    this.changed()
    win.show()
    win.focus()
    this.setStatus(state, 'visible')
    const deadline = Date.now() + 180_000
    try {
      while (Date.now() < deadline) {
        this.checkCancelled(state)
        if (win.isDestroyed())
          throw new AppError('CANCELLED', '小红书验证窗口已关闭。')
        if (state.interaction !== 'verification' || !win.isVisible())
          throw new AppError(
            'VERIFICATION_REQUIRED',
            '小红书要求人工验证，请在小红书窗口完成验证后重试。'
          )
        const current = win.webContents.getURL()
        if (current && !/\/website-login\/(captcha|error)/.test(current)) {
          await wait(1000)
          return
        }
        await wait(500)
      }
      throw new AppError('VERIFICATION_REQUIRED', '小红书验证超时，请完成验证后重试。')
    } finally {
      if (state.interaction === 'verification') {
        state.interaction = null
        this.changed()
      }
      if (!win.isDestroyed()) win.hide()
      if (state.status !== 'failed') this.setStatus(state, 'ready')
    }
  }

  private async fetchMobileProfile(
    state: AccountEngine,
    accountId: string,
    userId: string
  ): Promise<Obj | null> {
    const ses = this.partition(accountId)
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      this.checkCancelled(state)
      try {
        const url = `${XHS_ORIGIN}/user/profile/${encodeURIComponent(userId)}?${XHS_PROFILE_QUERY}`
        const redirects: string[] = []
        const onRedirect = (details: Electron.OnBeforeRedirectListenerDetails): void => {
          if (/xiaohongshu\.com\/user\/profile\//.test(details.url) && details.redirectURL) {
            redirects.push(details.redirectURL)
          }
        }
        ses.webRequest.onBeforeRedirect(onRedirect)
        let response: Response | null = null
        try {
          response = await ses.fetch(url, {
            headers: {
              'User-Agent': XHS_MOBILE_USER_AGENT,
              'Accept-Language': 'zh-CN'
            },
            redirect: 'manual'
          })
        } catch {
          /* redirect 会被 manual 模式取消，重定向地址由 onBeforeRedirect 捕获 */
        } finally {
          ses.webRequest.onBeforeRedirect(null)
        }
        const location =
          redirects.find((item) => /\/website-login\/(captcha|error)/.test(item)) ??
          redirects[redirects.length - 1] ??
          null
        if (location && /\/website-login\/(captcha|error)/.test(location)) {
          if (attempt >= 4) return null
          await this.completeVerification(state, location)
          continue
        }
        if (response?.ok) {
          const html = await response.text()
          const parsed = this.parseSetupProfile(html)
          if (parsed) return parsed
        }
      } catch (error) {
        if (
          error instanceof AppError &&
          (error.code === 'CANCELLED' || error.code === 'VERIFICATION_REQUIRED')
        )
          throw error
      }
      if (attempt < 4) await wait(500)
    }
    return null
  }

  private extractSetupJson(html: string): string | null {
    const marker = 'window.__SETUP_SERVER_STATE__'
    const index = html.lastIndexOf(marker)
    if (index < 0) return null
    const brace = html.indexOf('{', index)
    const scriptEnd = brace >= 0 ? html.indexOf('</script>', brace) : -1
    if (brace < 0 || scriptEnd < 0) return null
    let raw = html.slice(brace, scriptEnd).trim()
    if (raw.endsWith(';')) raw = raw.slice(0, -1).trim()
    return raw
  }

  private parseSetupProfile(html: string): Obj | null {
    const raw = this.extractSetupJson(html)
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw) as Obj
      const profile = parsed.profile
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return null
      const data = profile as Obj
      const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
      const count = (value: unknown) => (value != null ? String(value) : '')
      const nickname = text(data.nickname)
      if (!nickname) return null
      return {
        found: true,
        loggedIn: true,
        nickname,
        avatar: text(data.images) || text(data.image) || text(data.avatar),
        banner: text(data.bannerImage) || text(data.bannerImageUrl) || text(data.banner),
        desc: text(data.desc) || text(data.description),
        location: text(data.ipLocation) || text(data.location),
        fans: count(data.fans),
        follows: count(data.follows),
        interaction: count(data.likeAndCollect ?? data.interaction)
      }
    } catch {
      return null
    }
  }

  readAuthorProfile(accountId: string, userId: string): Promise<Obj | null> {
    const state = this.stateFor(accountId)
    return this.enqueue(state, async () => {
      this.beginRequest(state)
      try {
        if (!/^[A-Za-z0-9_-]{4,64}$/.test(userId))
          throw new AppError('INVALID_INPUT', '小红书作者标识无效。')
        const direct = await this.fetchMobileProfile(state, accountId, userId)
        return direct
      } finally {
        this.endRequest(state)
      }
    })
  }

  captureListPage(
    accountId: string,
    kind: 'likes' | 'favorites',
    remoteId: string,
    cursor: string,
    signal?: AbortSignal
  ): Promise<{
    json: unknown | null
    terminal: boolean
    anchor: string
    snapshot?: XhsListSnapshot
  }> {
    const state = this.stateFor(accountId)
    return this.enqueue(state, async () => {
      signal?.throwIfAborted()
      this.beginRequest(state)
      try {
        const slot = kind === 'likes' ? state.likes : state.favorites
        const endpoint =
          kind === 'likes'
            ? '/api/sns/web/v1/note/like/page'
            : '/api/sns/web/v2/note/collect/page'
        const target =
          kind === 'likes'
            ? `${XHS_ORIGIN}/user/profile/${encodeURIComponent(remoteId)}?tab=liked`
            : `${XHS_ORIGIN}/user/profile/${encodeURIComponent(remoteId)}?tab=fav&subTab=note`
        const wasAtTarget = this.slotAtUrl(slot, target)
        const win = await this.openSlotWindow(state, slot, target)
        if (cursor === '0' && wasAtTarget) {
          await this.loadSlotUrl(state, slot, target)
        }
        if (!this.slotAtUrl(slot, target)) {
          const raw = await this.executeJson<Obj | null>(win, IDENTITY_SCRIPT)
          if (!raw || raw.loggedIn !== true)
            throw new AppError(
              'AUTH_REQUIRED',
              '小红书登录状态已失效，请重新登录。',
              'payload.identity'
            )
        }
        if (cursor === '0') {
          const snapshot = await this.readListSnapshot(state, slot, win, endpoint)
          if (snapshot && (snapshot.entries.length > 0 || snapshot.hasMore === false))
            return { json: null, terminal: false, anchor: '', snapshot }
        }
        const anchor = cursor === '0' ? '' : cursor
        const result = await this.waitForCapture(
          state,
          slot,
          win,
          endpoint,
          anchor,
          PROFILE_SCROLL_SCRIPT,
          120_000
        )
        return { ...result, anchor }
      } finally {
        this.endRequest(state)
      }
    })
  }

  async fetchNoteHtml(
    accountId: string,
    workId: string,
    xsecToken: string | null,
    xsecSource = 'pc_liked',
    signal?: AbortSignal
  ): Promise<string> {
    const state = this.stateFor(accountId)
    return this.enqueue(state, async () => {
      signal?.throwIfAborted()
      this.beginRequest(state)
      try {
        let win: BrowserWindow
        const main = state.main
        if (
          main.window &&
          !main.window.isDestroyed() &&
          allowedPage(main.window.webContents.getURL())
        ) {
          win = main.window
        } else {
          win = await this.openSlotWindow(state, main, `${XHS_ORIGIN}/explore`)
        }
        signal?.throwIfAborted()
        const query = xsecToken
          ? `?xsec_token=${encodeURIComponent(xsecToken)}&xsec_source=${encodeURIComponent(xsecSource)}`
          : ''
        const url = `${XHS_ORIGIN}/explore/${encodeURIComponent(workId)}${query}`
        const script = `(async () => {
          try {
            const response = await fetch(${JSON.stringify(url)}, {
              credentials: 'include',
              cache: 'no-store',
              headers: { Accept: 'text/html,application/xhtml+xml' }
            });
            return { status: response.status, html: response.ok ? await response.text() : '' };
          } catch (error) {
            return { status: 0, html: '' };
          }
        })()`
        const result = await this.executeJson<{ status?: number; html?: string }>(win, script)
        const status = typeof result?.status === 'number' ? result.status : 0
        const html = typeof result?.html === 'string' ? result.html : ''
        if (status === 401 || status === 403)
          throw new AppError('AUTH_REQUIRED', '小红书登录状态已失效，请重新登录。', 'http.auth')
        if (status === 0)
          throw new AppError('NETWORK_ERROR', '无法打开小红书作品页，请检查网络后重试。')
        if (status >= 500)
          throw new AppError('NETWORK_ERROR', '小红书页面暂时无法访问，请稍后重试。')
        if (status !== 200 || !html)
          throw new AppError('WORK_UNAVAILABLE', '暂时无法取得作品详情，可能作品已不可访问。')
        return html
      } finally {
        this.endRequest(state)
      }
    })
  }

  captureComments(
    accountId: string,
    workId: string,
    xsecToken: string | null,
    cursor: string,
    xsecSource = 'pc_liked',
    commentId?: string
  ): Promise<CommentPage> {
    const state = this.stateFor(accountId)
    return this.enqueue(state, async () => {
      this.beginRequest(state)
      try {
        this.disarmIdle(state)
        const query = xsecToken
          ? `?xsec_token=${encodeURIComponent(xsecToken)}&xsec_source=${encodeURIComponent(xsecSource)}`
          : ''
        const target = `${XHS_ORIGIN}/explore/${encodeURIComponent(workId)}${query}`
        const win = await this.openSlotWindow(state, state.main, target)
        if (commentId)
          return await this.readReplies(state, win, workId, commentId, cursor)
        const anchor = cursor === '0' ? '' : cursor
        const result = await this.waitForCapture(
          state,
          state.main,
          win,
          COMMENT_ENDPOINT,
          anchor,
          COMMENT_SCROLL_SCRIPT,
          60_000,
          workId
        )
        if (result.terminal) return { items: [], nextCursor: null }
        return parseXhsCommentPage(result.json, workId, cursor)
      } finally {
        this.endRequest(state)
      }
    })
  }

  private async readReplies(
    state: AccountEngine,
    win: BrowserWindow,
    workId: string,
    commentId: string,
    cursor: string
  ): Promise<CommentPage> {
    const slot = state.main
    const generation = slot.generation
    const deadline = Date.now() + 25_000
    const script = expandRepliesScript(commentId)
    let preview: CommentPage | null = null
    let anchor = ''
    let lastScroll = 0
    let clicked = false
    const seen = new Set<string>()
    while (Date.now() < deadline) {
      this.checkCancelled(state)
      if (slot.window !== win || slot.generation !== generation)
        throw new AppError('CANCELLED', '小红书页面已切换，请重新加载回复。')

      // The window may have been reopened since the parent comment was read.
      if (!preview) {
        for (const capture of slot.captures) {
          if (!commentCaptureMatches(capture, workId)) continue
          preview = parseXhsCommentReplies(capture.json, workId, commentId)
          if (preview) break
        }
        if (!preview) {
          if (Date.now() - lastScroll >= 800) {
            await this.executeScript(win, COMMENT_SCROLL_SCRIPT)
            lastScroll = Date.now()
          }
          await this.delay(state, 200)
          continue
        }
        if (preview.nextCursor === null) return preview
        anchor = preview.nextCursor
      }

      // Follow the page's own cursor chain, including any pages already expanded.
      const found = slot.captures.find(
        (item) => item.cursor === anchor && commentCaptureMatches(item, workId, commentId)
      )
      if (found) {
        let page: CommentPage
        try {
          page = parseXhsCommentPage(found.json, workId, anchor, commentId)
          seen.add(anchor)
          if (page.nextCursor && seen.has(page.nextCursor))
            throw new AppError('CURSOR_STALLED', '小红书回复分页没有推进，请重试。')
        } catch (error) {
          slot.captures.splice(slot.captures.indexOf(found), 1)
          throw error
        }
        if (cursor === '0') {
          const items = new Map(preview.items.map((item) => [item.id, item]))
          for (const item of page.items) items.set(item.id, item)
          return { items: [...items.values()], nextCursor: page.nextCursor }
        }
        if (anchor === cursor) return page
        if (!page.nextCursor)
          throw new AppError('CURSOR_STALLED', '小红书回复列表已变化，请重新打开评论。')
        anchor = page.nextCursor
        clicked = false
        continue
      }
      if (!clicked) clicked = (await this.executeScript<string>(win, script)) === 'clicked'
      await this.delay(state, 150)
    }
    const page = await this.pageState(state.accountId)
    if (page.captcha)
      throw new AppError('VERIFICATION_REQUIRED', '小红书要求人工验证，请打开小红书窗口完成后重试。')
    const identity = await this.executeJson<Obj>(win, IDENTITY_SCRIPT)
    if (identity?.loggedIn === false)
      throw new AppError('AUTH_REQUIRED', '请登录小红书后再查看回复。')
    throw new AppError('TIMEOUT', '小红书未加载更多回复，请稍后重试。')
  }

  searchNoteToken(accountId: string, keyword: string, workId: string, signal?: AbortSignal): Promise<string | null> {
    const state = this.stateFor(accountId)
    return this.enqueue(state, async () => {
      signal?.throwIfAborted()
      this.beginRequest(state)
      try {
        const query = keyword.trim().slice(0, 500)
        if (!query || !/^[A-Za-z0-9_-]{6,64}$/.test(workId)) return null
        const target = `${XHS_ORIGIN}/search_result?keyword=${encodeURIComponent(query)}&source=web_explore_feed`
        const win = await this.openSlotWindow(state, state.search, target, true)
        const deadline = Date.now() + 25_000
        while (Date.now() < deadline) {
          this.checkCancelled(state)
          signal?.throwIfAborted()
          const captures = state.search.captures
          const capture = [...captures].reverse().find(
            (item) =>
              item.path.includes('/search/') &&
              item.path.includes('/notes') &&
              item.json !== null
          )
          if (capture) {
            const token = findXhsSearchToken(capture.json, workId)
            if (token) return token
          }
          const raw = await this.executeJson<string>(win, SEARCH_TOKEN_SCRIPT)
          if (typeof raw === 'string' && raw) {
            try {
              const token = findXhsSearchToken(JSON.parse(raw), workId)
              if (token) return token
            } catch {
              /* retry until the search page finishes rendering */
            }
          }
          await this.delay(state, 300)
        }
        return null
      } finally {
        this.endRequest(state)
      }
    })
  }

  setNoteInteraction(
    accountId: string,
    workId: string,
    xsecToken: string | null,
    xsecSource: 'pc_liked' | 'pc_search',
    action: 'unlike' | 'unfavorite'
  ): Promise<{ changed: boolean }> {
    const state = this.stateFor(accountId)
    return this.enqueue(state, async () => {
      this.beginRequest(state)
      try {
        const query = xsecToken
          ? `?xsec_token=${encodeURIComponent(xsecToken)}&xsec_source=${encodeURIComponent(xsecSource)}`
          : ''
        const target = `${XHS_ORIGIN}/explore/${encodeURIComponent(workId)}${query}`
        const win = await this.openSlotWindow(state, state.main, target, true)
        const deadline = Date.now() + 20_000
        let info: NoteInteractionInfo | null = null
        while (Date.now() < deadline) {
          this.checkCancelled(state)
          info = await this.executeJson<NoteInteractionInfo>(
            win,
            noteInteractionScript(workId)
          )
          if (info?.ready) break
          if (info?.stateReady && info.loggedIn === false)
            throw new AppError(
              'AUTH_REQUIRED',
              '小红书登录状态已失效，请打开小红书窗口重新登录。'
            )
          const page = await this.pageState(accountId)
          if (page.captcha)
            throw new AppError(
              'VERIFICATION_REQUIRED',
              '小红书要求人工验证，请打开小红书窗口完成后重试。'
            )
          await this.delay(state, 250)
        }
        if (!info?.ready)
          throw new AppError('TIMEOUT', '小红书作品页加载超时，请稍后重试。')
        if (!info.loggedIn)
          throw new AppError(
            'AUTH_REQUIRED',
            '小红书登录状态已失效，请打开小红书窗口重新登录。'
          )
        const current = action === 'unlike' ? info.liked : info.collected
        if (current === null)
          throw new AppError(
            'INVALID_RESPONSE',
            action === 'unlike'
              ? '小红书未返回明确的当前点赞状态，请在原页核对。'
              : '小红书未返回明确的当前收藏状态，请在原页核对。'
          )
        if (!current) return { changed: false }
        if (action === 'unlike' && !info.hasLike)
          throw new AppError(
            'INVALID_RESPONSE',
            '小红书页面未找到点赞按钮，请在原页核对。'
          )
        if (action === 'unfavorite' && !info.hasCollect)
          throw new AppError(
            'INVALID_RESPONSE',
            '小红书页面未找到收藏按钮，请在原页核对。'
          )
        const startedAt = Date.now()
        const clicked = await this.executeJson<{ clicked?: boolean }>(
          win,
          clickNoteInteractionScript(action)
        )
        if (!clicked?.clicked)
          throw new AppError('INVALID_RESPONSE', '无法操作小红书页面按钮，请在原页核对。')
        const endpoint =
          action === 'unlike'
            ? '/api/sns/web/v1/note/dislike'
            : '/api/sns/web/v1/note/uncollect'
        const writeDeadline = Date.now() + 15_000
        while (Date.now() < writeDeadline) {
          this.checkCancelled(state)
          const capture = [...state.main.captures]
            .reverse()
            .find((item) => item.path === endpoint && item.at >= startedAt)
          if (capture) {
            parseXhsWriteResult(capture.json)
            return { changed: true }
          }
          await this.delay(state, 150)
        }
        const page = await this.pageState(accountId)
        if (page.captcha)
          throw new AppError(
            'VERIFICATION_REQUIRED',
            '小红书要求人工验证，请打开小红书窗口完成后重试。'
          )
        const latest = await this.executeJson<NoteInteractionInfo>(
          win,
          noteInteractionScript(workId)
        )
        if (latest?.stateReady && latest.loggedIn === false)
          throw new AppError(
            'AUTH_REQUIRED',
            '小红书登录状态已失效，请打开小红书窗口重新登录。'
          )
        throw new AppError(
          'TIMEOUT',
          '等待小红书取消操作结果超时，请检查小红书窗口后重试。'
        )
      } finally {
        this.endRequest(state)
      }
    })
  }

  private async readListSnapshot(
    state: AccountEngine,
    slot: WindowSlot,
    win: BrowserWindow,
    endpoint: string
  ): Promise<XhsListSnapshot | null> {
    const deadline = Date.now() + 4000
    let latest: XhsListSnapshot | null = null
    while (Date.now() < deadline) {
      this.checkCancelled(state)
      const raw = await this.executeJson<string>(win, LIST_SNAPSHOT_SCRIPT)
      if (typeof raw === 'string' && raw) {
        try {
          const parsed = object(JSON.parse(raw))
          const entries = Array.isArray(parsed.entries) ? (parsed.entries as unknown[]) : []
          latest = {
            entries: entries.map((entryRaw) => {
              const entry = object(entryRaw)
              return {
                id: typeof entry.id === 'string' ? entry.id : undefined,
                note: entry.note
              }
            }),
            cursor: typeof parsed.cursor === 'string' && parsed.cursor ? parsed.cursor : null,
            hasMore: typeof parsed.hasMore === 'boolean' ? parsed.hasMore : null
          }
          if (latest.entries.length > 0 || latest.hasMore === false) return latest
        } catch {
          /* retry until deadline */
        }
      }
      // If the page exposes nothing through state but API traffic is already captured, let that path continue.
      if (slot.captures.some((capture) => capture.path === endpoint)) return latest
      await this.delay(state, 250)
    }
    return latest
  }

  private async waitForCapture(
    state: AccountEngine,
    slot: WindowSlot,
    win: BrowserWindow,
    endpoint: string,
    anchor: string,
    scroll: string,
    timeoutMs: number,
    workId?: string
  ): Promise<{ json: unknown | null; terminal: boolean }> {
    const deadline = Date.now() + timeoutMs
    const relevant = (capture: CapturedResponse) =>
      workId ? commentCaptureMatches(capture, workId) : capture.path === endpoint
    const matches = (capture: CapturedResponse) =>
      relevant(capture) && (anchor === '' || capture.cursor === anchor)
    const listFor = () => slot.captures.filter(relevant)

    const initialDeadline = Math.min(deadline, Date.now() + 25_000)
    while (Date.now() < initialDeadline) {
      this.checkCancelled(state)
      const found = slot.captures.find(matches)
      if (found) return { json: found.json, terminal: false }
      if (listFor().length > 0) break
      await this.delay(state, 200)
    }
    if (!listFor().length)
      throw new AppError('TIMEOUT', '小红书页面没有返回数据，请检查网络或登录状态后重试。')
    let lastCount = -1
    let stagnant = 0
    while (Date.now() < deadline) {
      this.checkCancelled(state)
      const found = slot.captures.find(matches)
      if (found) return { json: found.json, terminal: false }
      const list = listFor()
      if (list.length !== lastCount) {
        lastCount = list.length
        stagnant = 0
      }
      const latest = list[list.length - 1]
      const data = object(object(latest?.json).data)
      if (
        anchor !== '' &&
        (data.has_more === false || data.has_more === 0 || data.has_more === '0')
      )
        return { json: null, terminal: true }
      const countBefore = list.length
      await this.executeScript(win, scroll)
      const waitStarted = Date.now()
      let gotNew = false
      while (Date.now() - waitStarted < 4500) {
        this.checkCancelled(state)
        const foundNow = slot.captures.find(matches)
        if (foundNow) return { json: foundNow.json, terminal: false }
        if (listFor().length > countBefore) {
          gotNew = true
          break
        }
        await this.delay(state, 150)
      }
      if (!gotNew) {
        stagnant += 1
        if (stagnant >= 3)
          throw new AppError('TIMEOUT', '小红书页面未继续加载列表，请稍后重试。')
      }
    }
    throw new AppError('TIMEOUT', '等待小红书数据超时，请稍后重试。')
  }
}
