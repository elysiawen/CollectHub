import type { AuthState } from '../../shared/contracts'
import type { Account } from '../../shared/contracts'
import { AppError } from '../errors'
import type { PlatformAdapter } from '../platforms/types'
import type { Database } from '../storage/client'

export class AuthService {
  private state: AuthState | null = null
  private generation = 0
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly deps: {
      adapter: PlatformAdapter
      db: Database
      changed: () => void
      accountBound?: (account: Account) => void
    }
  ) {}

  getState(): AuthState | null {
    return this.state
  }

  isActiveFor(accountId: string): boolean {
    return this.state?.accountId === accountId
  }

  async start(accountId: string, kind: 'login' | 'verification'): Promise<void> {
    if (this.state?.accountId === accountId) {
      this.deps.adapter.setInteraction(accountId, kind)
      this.setState({ ...this.state, kind })
      try {
        await this.deps.adapter.show(accountId)
      } catch {
        /* polling reports readiness */
      }
      return
    }
    if (this.state) {
      const previousAccountId = this.state.accountId
      this.stopLocal()
      void this.deps.adapter.hide(previousAccountId).catch(() => undefined)
    }
    this.generation += 1
    const generation = this.generation
    this.setState({
      accountId,
      kind,
      status: 'waiting',
      message: kind === 'verification' ? '请在登录窗口完成安全验证。' : '请在登录窗口完成登录。',
      code: null
    })
    this.deps.adapter.setInteraction(accountId, kind)
    try {
      await this.deps.adapter.show(accountId)
    } catch (error) {
      if (generation === this.generation)
        this.setState({
          accountId,
          kind,
          status: 'failed',
          message: error instanceof AppError ? error.message : '登录窗口无法打开。',
          code: error instanceof AppError ? error.code : 'BROWSER_NOT_READY'
        })
      this.schedule(accountId, generation, 2500)
      return
    }
    this.schedule(accountId, generation, 700)
  }

  cancel(): void {
    const accountId = this.state?.accountId
    this.stopLocal()
    if (accountId) void this.deps.adapter.hide(accountId).catch(() => undefined)
    this.deps.changed()
  }

  handleWindowClosed(accountId: string): void {
    if (this.state?.accountId === accountId) {
      this.stopLocal()
      this.deps.changed()
    }
  }

  private stopLocal(): void {
    this.generation += 1
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.state) {
      this.deps.adapter.setInteraction(this.state.accountId, null)
      this.state = null
      this.deps.changed()
    }
  }

  private setState(next: AuthState | null): void {
    if (this.state === null && next === null) return
    if (
      this.state &&
      next &&
      this.state.accountId === next.accountId &&
      this.state.kind === next.kind &&
      this.state.status === next.status &&
      this.state.message === next.message &&
      this.state.code === next.code
    )
      return
    this.state = next
    this.deps.changed()
  }

  private update(patch: Partial<AuthState>): void {
    if (!this.state) return
    this.setState({ ...this.state, ...patch })
  }

  private schedule(accountId: string, generation: number, delay: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.poll(accountId, generation), delay)
  }

  private async poll(accountId: string, generation: number): Promise<void> {
    if (generation !== this.generation) return
    const current = this.state
    if (!current || current.accountId !== accountId) return
    let delay = 1800
    try {
      const page = await this.deps.adapter.pageState(accountId)
      if (generation !== this.generation) return
      if (page.captcha) {
        this.update({
          status: 'waiting',
          message: '检测到安全验证，请在登录窗口完成验证。',
          code: 'VERIFICATION_REQUIRED'
        })
      } else if (page.ready) {
        this.update({
          status: 'checking',
          message: current.kind === 'verification' ? '正在确认验证状态…' : '正在确认登录状态…',
          code: null
        })
        const identity = await this.deps.adapter.fetchIdentity(accountId)
        if (generation !== this.generation) return
        const bound = await this.deps.db.call('bindAccount', {
          accountId,
          remoteId: identity.remoteId,
          nickname: identity.nickname,
          avatarUrl: identity.avatarUrl,
          verifiedAt: Date.now()
        })
        if (generation !== this.generation) return
        this.deps.accountBound?.(bound)
        await this.complete(accountId)
        return
      }
    } catch (error) {
      if (generation !== this.generation) return
      if (error instanceof AppError) {
        if (error.code === 'IDENTITY_MISMATCH' || error.code === 'DUPLICATE_ACCOUNT') {
          this.update({ status: 'failed', message: error.message, code: error.code })
          delay = 3000
        } else if (error.code === 'AUTH_REQUIRED') {
          this.update({
            status: 'waiting',
            message: current.kind === 'verification' ? '验证尚未完成，请在登录窗口继续。' : '请在登录窗口完成登录。',
            code: null
          })
        } else if (error.code === 'VERIFICATION_REQUIRED') {
          this.update({
            status: 'waiting',
            message: '请在登录窗口完成安全验证。',
            code: 'VERIFICATION_REQUIRED'
          })
        } else if (error.code === 'BROWSER_CRASHED') {
          this.update({ status: 'waiting', message: '页面意外停止，正在重试…', code: error.code })
        } else if (error.code === 'STORAGE_ERROR') {
          this.update({ status: 'failed', message: error.message, code: error.code })
          return
        }
      }
    }
    if (generation === this.generation) this.schedule(accountId, generation, delay)
  }

  private async complete(accountId: string): Promise<void> {
    this.generation += 1
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.deps.adapter.setInteraction(accountId, null)
    this.state = null
    this.deps.changed()
    await this.deps.adapter.hide(accountId).catch(() => undefined)
  }
}
