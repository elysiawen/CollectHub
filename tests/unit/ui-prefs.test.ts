import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  patchPlaybackPreferences,
  readCloseToTray,
  readPlaybackPreferences,
  readTheme,
  writeCloseToTray,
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
    value: { localStorage: storage },
    configurable: true,
    writable: true
  })
})

afterEach(() => {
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

  it('rejects duplicate shortcuts without overwriting existing preferences', () => {
    patchPlaybackPreferences({ shortcuts: { mute: 'KeyB' } })
    const result = patchPlaybackPreferences({ shortcuts: { next: 'KeyB' } })
    expect(result.shortcuts.mute).toBe('KeyB')
    expect(result.shortcuts.next).toBe(defaultShortcuts().next)
  })
})
