import { BrowserWindow, screen } from 'electron'
import type { Database } from './storage/client'

export interface WindowState {
  x: number
  y: number
  width: number
  height: number
  maximized: boolean
}

export interface WindowStateDefaults {
  width: number
  height: number
  minWidth: number
  minHeight: number
}

export interface RestoredWindowState {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

const states = new Map<string, WindowState>()
const pending = new Map<string, WindowState>()
let database: Database | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let chain: Promise<void> = Promise.resolve()

const storageKey = (key: string): string => `window.${key}`

function parseState(raw: string | null): WindowState | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<WindowState>
    if (
      !value ||
      typeof value.x !== 'number' ||
      !Number.isFinite(value.x) ||
      typeof value.y !== 'number' ||
      !Number.isFinite(value.y) ||
      typeof value.width !== 'number' ||
      !Number.isFinite(value.width) ||
      typeof value.height !== 'number' ||
      !Number.isFinite(value.height)
    )
      return null
    return {
      x: Math.round(value.x),
      y: Math.round(value.y),
      width: Math.round(value.width),
      height: Math.round(value.height),
      maximized: value.maximized === true
    }
  } catch {
    return null
  }
}

export async function loadWindowStates(db: Database, keys: string[]): Promise<void> {
  database = db
  await Promise.all(
    keys.map(async (key) => {
      try {
        const state = parseState(await db.call('setting', { key: storageKey(key) }))
        if (state) states.set(key, state)
      } catch {
        /* 忽略损坏或无法读取的窗口状态 */
      }
    })
  )
}

export function restoreWindowState(
  key: string,
  defaults: WindowStateDefaults
): RestoredWindowState {
  const saved = states.get(key)
  if (!saved) return { width: defaults.width, height: defaults.height, maximized: false }
  const displays = screen.getAllDisplays()
  const maxWidth = Math.max(...displays.map((display) => display.workAreaSize.width))
  const maxHeight = Math.max(...displays.map((display) => display.workAreaSize.height))
  const width = Math.min(
    Math.max(saved.width, defaults.minWidth),
    Math.max(defaults.minWidth, maxWidth)
  )
  const height = Math.min(
    Math.max(saved.height, defaults.minHeight),
    Math.max(defaults.minHeight, maxHeight)
  )
  const visible = displays.some((display) => {
    const area = display.workArea
    const overlapX = Math.min(saved.x + width, area.x + area.width) - Math.max(saved.x, area.x)
    const overlapY = Math.min(saved.y + height, area.y + area.height) - Math.max(saved.y, area.y)
    return overlapX >= 120 && overlapY >= 80
  })
  if (!visible) return { width, height, maximized: saved.maximized }
  return { x: saved.x, y: saved.y, width, height, maximized: saved.maximized }
}

function scheduleFlush(): void {
  if (!database) return
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    void enqueueFlush()
  }, 250)
}

function enqueueFlush(): Promise<void> {
  chain = chain
    .then(async () => {
      const current = database
      if (!current || !pending.size) return
      const entries = [...pending.entries()]
      pending.clear()
      await Promise.allSettled(
        entries.map(([key, state]) =>
          current.call('setting', { key: storageKey(key), value: JSON.stringify(state) })
        )
      )
    })
    .catch(() => undefined)
  return chain
}

function recordWindowState(win: BrowserWindow, key: string): void {
  if (win.isDestroyed()) return
  const bounds = win.getNormalBounds()
  if (bounds.width <= 0 || bounds.height <= 0) return
  const state: WindowState = {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    maximized: win.isMaximized()
  }
  states.set(key, state)
  pending.set(key, state)
  scheduleFlush()
}

export function trackWindowState(win: BrowserWindow, key: string): void {
  const record = () => recordWindowState(win, key)
  win.on('resize', record)
  win.on('move', record)
  win.on('maximize', record)
  win.on('unmaximize', record)
  win.on('close', record)
}

export async function shutdownWindowStates(): Promise<void> {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  await enqueueFlush()
  pending.clear()
  database = null
}
