import { useSyncExternalStore } from 'react'
import type { Theme } from '../../shared/contracts'
import {
  playbackPreferencesSchema,
  type PlaybackPreferences
} from '../../shared/preferences'
import { readLocal, writeLocal } from './localStore'
import { DEFAULT_COVER_CONCURRENCY, isCoverConcurrency } from './thumbnails/concurrency'

export type PlaybackPreferencesPatch = Partial<Omit<PlaybackPreferences, 'shortcuts'>> & {
  shortcuts?: Partial<PlaybackPreferences['shortcuts']>
}

export function readTheme(): Theme {
  return readLocal<unknown>('theme', null) === 'dark' ? 'dark' : 'light'
}

export function writeTheme(theme: Theme): void {
  writeLocal('theme', theme)
}

export function readCloseToTray(): boolean {
  return readLocal<unknown>('closeToTray', null) !== false
}

export function writeCloseToTray(enabled: boolean): void {
  writeLocal('closeToTray', enabled)
}

export const localCoverModes = [
  { value: 'thumbnail', label: '缩略图' },
  { value: 'original', label: '原图' }
] as const

export type LocalCoverMode = (typeof localCoverModes)[number]['value']

export function readLocalCoverMode(): LocalCoverMode {
  const stored = readLocal<unknown>('localCoverMode', null)
  return localCoverModes.find((mode) => mode.value === stored)?.value ?? 'thumbnail'
}

export function writeLocalCoverMode(mode: LocalCoverMode): boolean {
  if (!writeLocal('localCoverMode', mode)) return false
  window.dispatchEvent(new Event('local-cover-mode-changed'))
  return true
}

function subscribePreference(eventName: string, onChange: () => void): () => void {
  // Storage events only reach other windows, such as an open author gallery.
  window.addEventListener('storage', onChange)
  window.addEventListener(eventName, onChange)
  return () => {
    window.removeEventListener('storage', onChange)
    window.removeEventListener(eventName, onChange)
  }
}

function subscribeLocalCoverMode(onChange: () => void): () => void {
  return subscribePreference('local-cover-mode-changed', onChange)
}

export function useLocalCoverMode(): LocalCoverMode {
  return useSyncExternalStore(subscribeLocalCoverMode, readLocalCoverMode)
}

export function readLocalCoverConcurrency(): number {
  const stored = readLocal<unknown>('localCoverConcurrency', null)
  return isCoverConcurrency(stored) ? stored : DEFAULT_COVER_CONCURRENCY
}

export function writeLocalCoverConcurrency(value: number): boolean {
  if (!isCoverConcurrency(value) || !writeLocal('localCoverConcurrency', value)) return false
  window.dispatchEvent(new Event('local-cover-concurrency-changed'))
  return true
}

export function subscribeLocalCoverConcurrency(onChange: () => void): () => void {
  return subscribePreference('local-cover-concurrency-changed', onChange)
}

export function useLocalCoverConcurrency(): number {
  return useSyncExternalStore(subscribeLocalCoverConcurrency, readLocalCoverConcurrency)
}

export function readAuthorProfileOnline(): boolean {
  return readLocal<unknown>('authorProfileOnline', true) !== false
}

export function writeAuthorProfileOnline(enabled: boolean): void {
  writeLocal('authorProfileOnline', enabled)
}

export function readPlaybackPreferences(): PlaybackPreferences {
  const parsed = playbackPreferencesSchema.safeParse(
    readLocal<unknown>('playbackPreferences', {})
  )
  return parsed.success ? parsed.data : playbackPreferencesSchema.parse({})
}

export function writePlaybackPreferences(preferences: PlaybackPreferences): void {
  writeLocal('playbackPreferences', preferences)
}

export function patchPlaybackPreferences(
  patch: PlaybackPreferencesPatch
): PlaybackPreferences {
  const current = readPlaybackPreferences()
  const next = {
    ...current,
    ...patch,
    ...(patch.shortcuts ? { shortcuts: { ...current.shortcuts, ...patch.shortcuts } } : {})
  }
  const parsed = playbackPreferencesSchema.safeParse(next)
  const value = parsed.success ? parsed.data : current
  writePlaybackPreferences(value)
  return value
}
