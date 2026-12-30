import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  patchPlaybackPreferences,
  readCloseToTray,
  readLocalCoverConcurrency,
  readLocalCoverMode,
  readPlaybackPreferences,
  readTheme,
  subscribeLocalCoverConcurrency,
  writeCloseToTray,
  writeLocalCoverConcurrency,
  writeLocalCoverMode,
  writeTheme
} from '../../src/renderer/src/uiPrefs'
import { defaultShortcuts } from '../../src/shared/preferences'

const values = new Map<string, string>()
const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => {
    values.set(key, value)
  }
}

beforeEach(() => {
  values.clear()
  Object.defineProperty(globalThis, 'window', {
    value: Object.assign(new EventTarget(), { localStorage: storage }),
    configurable: true,
    writable: true
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(globalThis, 'window')
})

describe('Renderer UI preferences', () => {
  it('stores theme and playback preferences in localStorage', () => {
    expect(readTheme()).toBe('light')
    writeTheme('dark')
    expect(readTheme()).toBe('dark')

    expect(readCloseToTray()).toBe(true)
    writeCloseToTray(false)
    expect(readCloseToTray()).toBe(false)
    writeCloseToTray(true)
    expect(readCloseToTray()).toBe(true)

    expect(readPlaybackPreferences().shortcuts).toEqual(defaultShortcuts())
    const updated = patchPlaybackPreferences({
      speed: 1.5,
      shortcuts: { mute: 'KeyB' }
    })
    expect(updated.speed).toBe(1.5)
    expect(updated.shortcuts.mute).toBe('KeyB')
    expect(updated.shortcuts.playPause).toBe('Space')

    const stored = JSON.parse(values.get('collecthub:v1:playbackPreferences') ?? '{}') as {
      speed: number
      shortcuts: Record<string, string>
    }
    expect(stored.speed).toBe(1.5)
    expect(stored.shortcuts.mute).toBe('KeyB')

    const volumeOnly = patchPlaybackPreferences({ volume: 0.3 })
    expect(volumeOnly.volume).toBe(0.3)
    expect(volumeOnly.shortcuts.mute).toBe('KeyB')
    expect(volumeOnly.speed).toBe(1.5)
  })

  it('persists the local cover mode by name and defaults to thumbnails', () => {
    const key = 'collecthub:v1:localCoverMode'
    expect(readLocalCoverMode()).toBe('thumbnail')
    for (const mode of ['original', 'thumbnail'] as const) {
      writeLocalCoverMode(mode)
      expect(values.get(key)).toBe(JSON.stringify(mode))
      expect(readLocalCoverMode()).toBe(mode)
    }
    values.set(key, JSON.stringify('unknown'))
    expect(readLocalCoverMode()).toBe('thumbnail')
  })

  it('only announces a cover mode change after saving it', () => {
    const onChange = vi.fn()
    window.addEventListener('local-cover-mode-changed', onChange)
    expect(writeLocalCoverMode('original')).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(1)

    vi.spyOn(storage, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('Storage full', 'QuotaExceededError')
    })
    expect(writeLocalCoverMode('thumbnail')).toBe(false)
    expect(readLocalCoverMode()).toBe('original')
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('saves only valid cover concurrency limits and announces successful changes', () => {
    const key = 'collecthub:v1:localCoverConcurrency'
    expect(readLocalCoverConcurrency()).toBe(5)
    const onChange = vi.fn()
    const unsubscribe = subscribeLocalCoverConcurrency(onChange)
    for (const count of [1, 10]) {
      expect(writeLocalCoverConcurrency(count)).toBe(true)
      expect(values.get(key)).toBe(JSON.stringify(count))
      expect(readLocalCoverConcurrency()).toBe(count)
    }
    for (const invalid of [0, 2.5, 11, NaN]) {
      expect(writeLocalCoverConcurrency(invalid)).toBe(false)
    }
    vi.spyOn(storage, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('Storage full', 'QuotaExceededError')
    })
    expect(writeLocalCoverConcurrency(3)).toBe(false)
    expect(readLocalCoverConcurrency()).toBe(10)
    expect(onChange).toHaveBeenCalledTimes(2)
    unsubscribe()
    values.set(key, JSON.stringify('10'))
    expect(readLocalCoverConcurrency()).toBe(5)
  })

  it('rejects duplicate shortcuts without overwriting existing preferences', () => {
    patchPlaybackPreferences({ shortcuts: { mute: 'KeyB' } })
    const result = patchPlaybackPreferences({ shortcuts: { next: 'KeyB' } })
    expect(result.shortcuts.mute).toBe('KeyB')
    expect(result.shortcuts.next).toBe(defaultShortcuts().next)
  })
})
