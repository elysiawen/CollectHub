import type { PlaybackPosition, Theme } from '../../shared/contracts'
import {
  DEFAULT_DOWNLOAD_CONCURRENCY,
  downloadConcurrencySchema,
  downloadContentSchema,
  playbackPreferencesSchema,
  shortcutActions,
  shortcutActionIds,
  themeSchema,
  type AppPreferences
} from '../../shared/preferences'
import { AppError } from '../errors'
import type { PreferencesUpdate } from './protocol'
import { BaseStore } from './base-store'
import type { StorageCommandMap } from './command-registry'

export class SettingsStore extends BaseStore {
  preferences(): AppPreferences {
    const downloadContent = downloadContentSchema.parse({
      video: this.boolSetting('download.video', true),
      images: this.boolSetting('download.images', true),
      liveVideos: this.boolSetting('download.liveVideos', true),
      music: this.boolSetting('download.music', true),
      cover: this.boolSetting('download.cover', true)
    })
    const shortcuts: Record<string, string> = {}
    for (const id of shortcutActionIds) shortcuts[id] = this.setting(`shortcut.${id}`) ?? shortcutActions[id].key
    const base = {
      volume: this.numSetting('playback.volume', 0.5),
      speed: this.numSetting('playback.speed', 1),
      continuous: this.boolSetting('playback.continuous', true),
      autoplay: this.boolSetting('playback.autoplay', true),
      seekStep: Math.round(this.numSetting('playback.seekStep', 5)),
      shortcuts
    }
    const parsed = playbackPreferencesSchema.safeParse(base)
    const playback = parsed.success
      ? parsed.data
      : playbackPreferencesSchema.parse({ ...base, shortcuts: undefined })
    return {
      downloadRoot: this.setting('downloadRoot') ?? '',
      parallelDownloads: this.boolSetting('download.parallel', false),
      downloadConcurrency: downloadConcurrencySchema.catch(DEFAULT_DOWNLOAD_CONCURRENCY).parse(
        this.numSetting('download.concurrency', DEFAULT_DOWNLOAD_CONCURRENCY)
      ),
      downloadContent,
      playback,
      closeToTray: this.boolSetting('window.closeToTray', true)
    }
  }

  updatePreferences(patch: PreferencesUpdate): AppPreferences {
    if (patch.downloadRoot !== undefined) {
      const root = patch.downloadRoot.trim()
      if (root) this.setSetting('downloadRoot', root)
      else this.deleteSetting('downloadRoot')
    }
    if (patch.closeToTray !== undefined)
      this.setSetting('window.closeToTray', patch.closeToTray ? '1' : '0')
    if (patch.parallelDownloads !== undefined)
      this.setSetting('download.parallel', patch.parallelDownloads ? '1' : '0')
    if (patch.downloadConcurrency !== undefined)
      this.setSetting('download.concurrency', String(patch.downloadConcurrency))
    if (patch.downloadContent) {
      for (const key of ['video', 'images', 'liveVideos', 'music', 'cover'] as const) {
        const value = patch.downloadContent[key]
        if (value !== undefined) this.setSetting(`download.${key}`, value ? '1' : '0')
      }
    }
    if (patch.playback) {
      const p = patch.playback
      if (p.volume !== undefined) this.setSetting('playback.volume', String(p.volume))
      if (p.speed !== undefined) this.setSetting('playback.speed', String(p.speed))
      if (p.continuous !== undefined) this.setSetting('playback.continuous', p.continuous ? '1' : '0')
      if (p.autoplay !== undefined) this.setSetting('playback.autoplay', p.autoplay ? '1' : '0')
      if (p.seekStep !== undefined) this.setSetting('playback.seekStep', String(p.seekStep))
      if (p.shortcuts) {
        const current = this.preferences().playback.shortcuts as Record<string, string>
        const merged: Record<string, string> = { ...current }
        for (const [id, key] of Object.entries(p.shortcuts)) {
          if (!shortcutActionIds.includes(id as never)) throw new AppError('INVALID_INPUT', '不支持的自定义快捷键。')
          merged[id] = key ?? 'None'
        }
        const values = Object.values(merged).filter((key) => key !== 'None')
        if (new Set(values).size !== values.length)
          throw new AppError('INVALID_INPUT', '快捷键不能重复，请先调整冲突的按键。')
        const valid = playbackPreferencesSchema.safeParse({
          ...this.preferences().playback,
          shortcuts: merged
        })
        if (!valid.success) throw new AppError('INVALID_INPUT', '快捷键设置无效。')
        for (const [id, key] of Object.entries(merged)) this.setSetting(`shortcut.${id}`, key)
      }
    }
    return this.preferences()
  }

  settingsClean(input: { exactKeys?: string[]; prefixes?: string[] }): { removed: number } {
    if (this.mode !== 'online') throw new AppError('INVALID_COMMAND', '仅在线库支持清理过期设置。')
    const exact = new Set(input.exactKeys ?? [])
    const prefixes = input.prefixes ?? []
    if (exact.size === 0 && prefixes.length === 0) return { removed: 0 }
    let removed = 0
    return this.tx(() => {
      for (const row of this.rows('SELECT key FROM settings')) {
        const key = String(row.key)
        if (!exact.has(key) && !prefixes.some((prefix) => key.startsWith(prefix))) continue
        this.deleteSetting(key)
        removed += 1
      }
      return { removed }
    })
  }

  playbackPosition(input: { platform: string; workId: string }): PlaybackPosition | null {
    const row = this.row(
      'SELECT seconds, slide, musicSeconds FROM playback_progress WHERE platform=? AND workId=?',
      input.platform,
      input.workId
    )
    return row
      ? { seconds: Number(row.seconds), slide: Number(row.slide), musicSeconds: Number(row.musicSeconds) }
      : null
  }

  savePlayback(input: {
    platform: string
    workId: string
    position: PlaybackPosition
  }): null {
    this.db
      .prepare(
        `INSERT INTO playback_progress(platform, workId, seconds, slide, musicSeconds, updatedAt) VALUES(?,?,?,?,?,?)
         ON CONFLICT(platform, workId) DO UPDATE SET seconds=excluded.seconds, slide=excluded.slide, musicSeconds=excluded.musicSeconds, updatedAt=excluded.updatedAt`
      )
      .run(
        input.platform,
        input.workId,
        input.position.seconds,
        input.position.slide,
        input.position.musicSeconds,
        Date.now()
      )
    return null
  }

  settingCommand(input: { key: string; value?: string | null }): string | null {
    if (input.value === undefined) return this.setting(input.key)
    if (input.value === null) this.deleteSetting(input.key)
    else this.setSetting(input.key, String(input.value))
    return null
  }

  setTheme(input: { theme: unknown }): null {
    const theme = themeSchema.parse(input.theme) as Theme
    this.setSetting('theme', theme)
    return null
  }
}

export function settingsCommands(store: SettingsStore): StorageCommandMap {
  return {
    preferences: () => store.preferences(),
    updatePreferences: (input) => store.updatePreferences(input),
    setting: (input) => store.settingCommand(input),
    theme: (input) => store.setTheme(input),
    settingsClean: (input) => store.settingsClean(input),
    playbackPosition: (input) => store.playbackPosition(input),
    savePlayback: (input) => store.savePlayback(input)
  }
}
