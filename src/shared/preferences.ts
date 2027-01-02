import { z } from 'zod'

export const themeSchema = z.enum(['dark', 'light'])
export type Theme = z.infer<typeof themeSchema>

export const shortcutKeys = [
  'Space',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((key) => `Key${key}` as `Key${Uppercase<string>}`),
  'BracketLeft',
  'BracketRight',
  'Comma',
  'Period',
  'Home',
  'End',
  'None'
] as const
const keySchema = z.enum(shortcutKeys)

export const shortcutActions = {
  playPause: { label: '播放 / 暂停', key: 'Space', group: '播放' },
  previous: { label: '上一条', key: 'KeyP', group: '播放' },
  next: { label: '下一条', key: 'KeyN', group: '播放' },
  seekBack: { label: '快退 / 上一张（图集）', key: 'ArrowLeft', group: '播放' },
  seekForward: { label: '快进 / 下一张（图集）', key: 'ArrowRight', group: '播放' },
  volumeUp: { label: '音量 +', key: 'ArrowUp', group: '声音' },
  volumeDown: { label: '音量 -', key: 'ArrowDown', group: '声音' },
  mute: { label: '静音', key: 'KeyM', group: '声音' },
  fullscreen: { label: '全屏', key: 'KeyF', group: '界面' },
  clean: { label: '清屏 / 退出清屏', key: 'KeyH', group: '界面' },
  playlist: { label: '播放列表', key: 'KeyL', group: '界面' },
  comments: { label: '评论', key: 'KeyC', group: '界面' },
  continuous: { label: '切换连播', key: 'KeyA', group: '播放' }
} as const
export type ShortcutAction = keyof typeof shortcutActions
export const shortcutActionIds = Object.keys(shortcutActions) as ShortcutAction[]

const shortcutShape = Object.fromEntries(
  Object.entries(shortcutActions).map(([id, action]) => [id, keySchema.default(action.key)])
) as { [K in ShortcutAction]: z.ZodDefault<typeof keySchema> }

export const playbackRates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3]

export const playbackPreferencesSchema = z
  .object({
    volume: z.number().min(0).max(1).default(0.5),
    speed: z.number().min(0.5).max(3).default(1),
    continuous: z.boolean().default(true),
    autoplay: z.boolean().default(true),
    seekStep: z.number().int().min(1).max(60).default(5),
    shortcuts: z.object(shortcutShape).prefault({})
  })
  .refine((value) => {
    const keys = Object.values(value.shortcuts).filter((key) => key !== 'None')
    return new Set(keys).size === keys.length
  }, '快捷键不能重复。')
export type PlaybackPreferences = z.infer<typeof playbackPreferencesSchema>
export const playbackPreferencesInputSchema = z.object({
  volume: z.number().min(0).max(1).optional(),
  speed: z.number().min(0.5).max(3).optional(),
  continuous: z.boolean().optional(),
  autoplay: z.boolean().optional(),
  seekStep: z.number().int().min(1).max(60).optional(),
  shortcuts: z.record(z.string(), keySchema).optional()
})

export const downloadContentSchema = z.object({
  video: z.boolean().default(true),
  images: z.boolean().default(true),
  liveVideos: z.boolean().default(true),
  music: z.boolean().default(true),
  cover: z.boolean().default(true)
})
export type DownloadContentPreferences = z.infer<typeof downloadContentSchema>
export const downloadContentInputSchema = downloadContentSchema.partial()

const MAX_DOWNLOAD_CONCURRENCY = 10
export const downloadConcurrencyOptions = Array.from({ length: MAX_DOWNLOAD_CONCURRENCY - 1 }, (_, i) => i + 2)
export const DEFAULT_DOWNLOAD_CONCURRENCY = 3
export const downloadConcurrencySchema = z.number().int().min(2).max(MAX_DOWNLOAD_CONCURRENCY)

export const appPreferencesSchema = z.object({
  downloadRoot: z.string().default(''),
  parallelDownloads: z.boolean().default(false),
  downloadConcurrency: downloadConcurrencySchema.default(DEFAULT_DOWNLOAD_CONCURRENCY),
  downloadContent: downloadContentSchema,
  playback: playbackPreferencesSchema,
  closeToTray: z.boolean().default(true)
})
export type AppPreferences = z.infer<typeof appPreferencesSchema>

export const preferencesPatchSchema = z.object({
  parallelDownloads: z.boolean().optional(),
  downloadConcurrency: downloadConcurrencySchema.optional(),
  downloadContent: downloadContentInputSchema.optional(),
  playback: playbackPreferencesInputSchema.optional(),
  closeToTray: z.boolean().optional()
})

export function keyLabel(code: string): string {
  const labels: Record<string, string> = {
    Space: '空格',
    Escape: 'Esc',
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
    BracketLeft: '[',
    BracketRight: ']',
    Comma: ',',
    Period: '.',
    None: '不设置'
  }
  return labels[code] ?? code.replace('Key', '')
}

export function defaultShortcuts(): PlaybackPreferences['shortcuts'] {
  return Object.fromEntries(
    Object.entries(shortcutActions).map(([id, action]) => [id, action.key])
  ) as PlaybackPreferences['shortcuts']
}
