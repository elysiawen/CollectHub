import { useEffect, useState, type ReactNode } from 'react'
import {
  Database,
  Download,
  FolderOpen,
  Keyboard,
  Moon,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sun,
  Trash2
} from 'lucide-react'
import type {
  AppPreferences,
  Diagnostics,
  Snapshot,
  Theme,
  UpdateState
} from '../../../shared/contracts'
import {
  DEFAULT_DOWNLOAD_CONCURRENCY,
  downloadConcurrencyOptions,
  keyLabel,
  playbackRates,
  shortcutActionIds,
  shortcutActions,
  shortcutKeys,
  type ShortcutAction
} from '../../../shared/preferences'
import { call, errorMessage } from '../api'
import { formatBytes } from '../format'
import { coverConcurrencyOptions, DEFAULT_COVER_CONCURRENCY } from '../thumbnails/concurrency'
import {
  localCoverModes,
  patchPlaybackPreferences,
  readAuthorProfileOnline,
  readPlaybackPreferences,
  useLocalCoverConcurrency,
  useLocalCoverMode,
  writeAuthorProfileOnline,
  writeLocalCoverConcurrency,
  writeLocalCoverMode,
  type LocalCoverMode,
  type PlaybackPreferencesPatch
} from '../uiPrefs'
import { readLocal, writeLocal } from '../localStore'
import { Dialog } from './Dialog'

type Notify = (text: string, kind?: 'info' | 'error' | 'success') => void

interface SettingsPatch {
  parallelDownloads?: boolean
  downloadConcurrency?: number
  downloadContent?: Partial<AppPreferences['downloadContent']>
}

const CONTENT_ITEMS: {
  key: 'video' | 'images' | 'liveVideos' | 'music' | 'cover'
  label: string
  hint: string
}[] = [
  { key: 'video', label: '视频', hint: '优先下载最高画质' },
  { key: 'images', label: '图集原图', hint: '保存图集中的所有原图' },
  { key: 'liveVideos', label: '实况照片视频', hint: '保存实况照片中的动态片段' },
  { key: 'music', label: '背景音乐', hint: '单独保存作品使用的音乐' },
  { key: 'cover', label: '视频封面', hint: '单独保存视频和动图的封面' }
]

const settingsTabs = [
  { id: 'general', label: '常规', icon: SlidersHorizontal },
  { id: 'downloads', label: '下载', icon: Download },
  { id: 'playback', label: '播放', icon: Play },
  { id: 'shortcuts', label: '快捷键', icon: Keyboard },
  { id: 'system', label: '数据与更新', icon: Database }
] as const

type SettingsTab = (typeof settingsTabs)[number]['id']

const shortcutGroups = [...new Set(shortcutActionIds.map((id) => shortcutActions[id].group))]

function SettingRow(props: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-label">
        <b>{props.label}</b>
        {props.hint && <small>{props.hint}</small>}
      </div>
      {props.children}
    </div>
  )
}

function ToggleSetting(props: {
  label: string
  hint: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <SettingRow label={props.label} hint={props.hint}>
      <label className="switch">
        <input
          type="checkbox"
          role="switch"
          aria-label={props.label}
          checked={props.checked}
          onChange={(event) => props.onChange(event.target.checked)}
        />
        <span className="switch-track">
          <span className="switch-thumb" />
        </span>
      </label>
    </SettingRow>
  )
}

export function SettingsPage(props: {
  snapshot: Snapshot
  notify: Notify
  theme: Theme
  onThemeChange: (theme: Theme) => void
  closeToTray: boolean
  onCloseToTrayChange: (enabled: boolean) => void
}) {
  const { snapshot, notify } = props
  const prefs = snapshot.preferences
  const [tab, setTab] = useState<SettingsTab>('general')
  const [playback, setPlayback] = useState(readPlaybackPreferences)
  const [busy, setBusy] = useState<string | null>(null)
  const [recording, setRecording] = useState<ShortcutAction | null>(null)
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null)
  const [cleanConfirm, setCleanConfirm] = useState(false)
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [favoritesPinned, setFavoritesPinned] = useState(
    () => readLocal<unknown>('favoritesFolderPinned', false) === true
  )
  const [authorProfileOnline, setAuthorProfileOnline] = useState(readAuthorProfileOnline)
  const coverMode = useLocalCoverMode()
  const coverConcurrency = useLocalCoverConcurrency()

  const changeTab = (next: SettingsTab) => {
    setRecording(null)
    setTab(next)
  }

  const changeFavoritesPinned = (enabled: boolean) => {
    setFavoritesPinned(enabled)
    writeLocal('favoritesFolderPinned', enabled)
  }

  const changeAuthorProfileOnline = (enabled: boolean) => {
    setAuthorProfileOnline(enabled)
    writeAuthorProfileOnline(enabled)
  }

  useEffect(() => {
    let alive = true
    void window.collecthub.updater
      .state()
      .then((state) => {
        if (alive && state) setUpdate(state)
      })
      .catch(() => undefined)
    const off = window.collecthub.updater.onState((state) => setUpdate(state))
    return () => {
      alive = false
      off()
    }
  }, [])

  const savePatch = async (patch: SettingsPatch): Promise<boolean> => {
    try {
      await call('preferences', { patch })
      return true
    } catch (error) {
      notify(errorMessage(error), 'error')
      return false
    }
  }

  const savePlaybackPatch = (patch: PlaybackPreferencesPatch): boolean => {
    try {
      setPlayback(patchPlaybackPreferences(patch))
      return true
    } catch (error) {
      notify(errorMessage(error), 'error')
      return false
    }
  }

  useEffect(() => {
    if (!recording) return
    const handler = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      if (event.code === 'Escape') {
        setRecording(null)
        return
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const key = event.code
      if (!shortcutKeys.includes(key as (typeof shortcutKeys)[number]) || key === 'None') {
        notify('不支持的按键：请使用字母、空格、方向键或 , . [ ] Home End。', 'info')
        return
      }
      const conflict = shortcutActionIds.find(
        (id) => id !== recording && playback.shortcuts[id] === key
      )
      if (conflict) {
        notify(`按键已被「${shortcutActions[conflict].label}」占用，请先修改那一项。`, 'error')
        return
      }
      if (savePlaybackPatch({ shortcuts: { [recording]: key } })) setRecording(null)
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, playback])

  const setTheme = (theme: Theme) => {
    if (props.theme === theme) return
    props.onThemeChange(theme)
  }

  const chooseRoot = async () => {
    setBusy('root')
    try {
      const result = await call('chooseDownloadRoot', {})
      if (result?.path) {
        notify(
          result.localLibraryExists
            ? `已读取该目录下的现有本地库：${result.path}`
            : `下载目录已更新为：${result.path}（已创建新的本地库）`,
          'success'
        )
      }
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const openDataFolder = async () => {
    try {
      await call('openFolder', { target: 'data' })
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  const loadDiagnostics = async () => {
    setBusy('diag')
    try {
      setDiagnostics(await call('diagnostics', {}))
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const resetShortcuts = () => {
    setRecording(null)
    const shortcuts = Object.fromEntries(
      shortcutActionIds.map((id) => [id, shortcutActions[id].key])
    )
    if (savePlaybackPatch({ shortcuts })) notify('已恢复默认快捷键。', 'success')
  }

  const cleanExpired = async () => {
    setBusy('cleanup')
    try {
      const result = await call('cleanExpiredData', {})
      setCleanConfirm(false)
      const parts: string[] = []
      let failed = 0
      for (const item of result.items) {
        if (item.count > 0) {
          const freed =
            item.freedBytes !== undefined ? `，释放 ${formatBytes(item.freedBytes)}` : ''
          parts.push(`清理 ${item.count} ${item.unit}${freed}`)
        }
        failed += item.failed ?? 0
      }
      const summary = parts.join('；')
      if (failed > 0) {
        if (summary) {
          notify(
            `已${summary}；另有 ${failed} 个过期分区暂时无法删除，请重启应用后再试。`,
            'info'
          )
        } else {
          notify(`${failed} 个过期分区暂时无法删除，请重启应用后再试。`, 'error')
        }
        return
      }
      if (summary) {
        notify(`已${summary}。`, 'success')
      } else {
        notify('没有发现可清理的过期数据。', 'info')
      }
    } catch (error) {
      setCleanConfirm(false)
      notify(errorMessage(error, '清理过期数据失败。'), 'error')
    } finally {
      setBusy(null)
    }
  }

  const runUpdate = async (action: 'check' | 'download' | 'install') => {
    try {
      if (action === 'install') {
        await window.collecthub.updater.install()
        return
      }
      setBusy('update')
      const next =
        action === 'check'
          ? await window.collecthub.updater.check()
          : await window.collecthub.updater.download()
      if (next) setUpdate(next)
    } catch (error) {
      notify(errorMessage(error, '更新操作失败。'), 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="page settings-page">
      <div className="settings-wrap">
        <h1 className="page-title">设置</h1>
        <nav className="settings-tabs" aria-label="设置分类">
          {settingsTabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              id={`settings-tab-${id}`}
              aria-current={tab === id ? 'page' : undefined}
              onClick={() => changeTab(id)}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </nav>

        <div key={tab} className="settings-panel" role="region" aria-labelledby={`settings-tab-${tab}`}>
          {tab === 'general' && (
            <>
              <section className="settings-section">
                <h2>外观与窗口</h2>
                <SettingRow label="主题">
                  <div className="segmented" role="group" aria-label="主题">
                    <button
                      className={props.theme === 'light' ? 'active' : ''}
                      aria-pressed={props.theme === 'light'}
                      onClick={() => setTheme('light')}
                    >
                      <Sun size={14} /> 浅色
                    </button>
                    <button
                      className={props.theme === 'dark' ? 'active' : ''}
                      aria-pressed={props.theme === 'dark'}
                      onClick={() => setTheme('dark')}
                    >
                      <Moon size={14} /> 深色
                    </button>
                  </div>
                </SettingRow>
                <ToggleSetting
                  label="收藏夹固定到侧栏"
                  hint="在喜欢和收藏页左侧显示收藏夹。关闭后可在标题旁切换收藏夹。"
                  checked={favoritesPinned}
                  onChange={changeFavoritesPinned}
                />
                <ToggleSetting
                  label="关闭窗口时最小化到托盘"
                  hint="可从系统托盘恢复窗口或退出应用。"
                  checked={props.closeToTray}
                  onChange={props.onCloseToTrayChange}
                />
              </section>

              <section className="settings-section">
                <h2>本地库与作者页</h2>
                <SettingRow label="本地封面" hint="图集缩略图仅缓存在内存中。视频直接使用已有封面。">
                  <select
                    id="local-cover-mode"
                    className="select"
                    aria-label="本地封面"
                    value={coverMode}
                    onChange={(event) => {
                      if (!writeLocalCoverMode(event.target.value as LocalCoverMode)) {
                        notify('无法保存本地封面设置，请检查本地存储空间。', 'error')
                      }
                    }}
                  >
                    {localCoverModes.map((mode) => (
                      <option key={mode.value} value={mode.value}>{mode.label}</option>
                    ))}
                  </select>
                </SettingRow>
                <SettingRow
                  label="封面并发数"
                  hint="本地库和作者页同时加载的封面总数，适用于原图和缩略图。"
                >
                  <select
                    id="local-cover-concurrency"
                    className="select"
                    aria-label="封面并发数"
                    value={coverConcurrency}
                    onChange={(event) => {
                      if (!writeLocalCoverConcurrency(Number(event.target.value))) {
                        notify('无法保存封面并发数，请检查本地存储空间。', 'error')
                      }
                    }}
                  >
                    {coverConcurrencyOptions.map((count) => (
                      <option key={count} value={count}>
                        {count} 张{count === DEFAULT_COVER_CONCURRENCY ? '（默认）' : ''}
                      </option>
                    ))}
                  </select>
                </SettingRow>
                <ToggleSetting
                  label="联网获取作者资料"
                  hint="打开作者页时更新头像、背景、昵称和统计信息。关闭后仅使用本地资料。"
                  checked={authorProfileOnline}
                  onChange={changeAuthorProfileOnline}
                />
              </section>
            </>
          )}

          {tab === 'downloads' && (
            <>
              <section className="settings-section">
                <h2>下载根目录</h2>
                <div className="download-path">
                  <div className="path-box" title={snapshot.downloadRoot ?? undefined}>
                    <FolderOpen size={16} />
                    <span>{snapshot.downloadRoot || '尚未选择下载目录'}</span>
                  </div>
                  <button className="btn btn-sm" disabled={busy === 'root'} onClick={() => void chooseRoot()}>
                    {snapshot.downloadRoot ? '更改目录' : '选择目录'}
                  </button>
                </div>
                <p className="hint">
                  文件按平台、作者 ID 和作品 ID 分层存放。选择目录后会读取其中的 local-library.db，首次使用时自动创建。
                </p>
              </section>
              <section className="settings-section">
                <h2>下载队列</h2>
                <ToggleSetting
                  label="多作品并行下载"
                  hint="所有任务共用并发数。关闭或调低并发数时，正在下载的作品会继续完成。"
                  checked={prefs.parallelDownloads}
                  onChange={(checked) => void savePatch({ parallelDownloads: checked })}
                />
                {prefs.parallelDownloads && (
                  <SettingRow label="同时下载作品数">
                    <select
                      className="select"
                      aria-label="同时下载作品数"
                      value={prefs.downloadConcurrency}
                      onChange={(event) => void savePatch({ downloadConcurrency: Number(event.target.value) })}
                    >
                      {downloadConcurrencyOptions.map((count) => (
                        <option key={count} value={count}>
                          {count} 个{count === DEFAULT_DOWNLOAD_CONCURRENCY ? '（默认）' : ''}
                        </option>
                      ))}
                    </select>
                  </SettingRow>
                )}
              </section>
              <section className="settings-section">
                <h2>下载内容</h2>
                <p className="hint">勾选新任务需要下载的文件类型。已下载的完整文件会自动跳过。</p>
                {CONTENT_ITEMS.map((item) => (
                  <label className="content-option" key={item.key}>
                    <input
                      type="checkbox"
                      checked={prefs.downloadContent[item.key]}
                      onChange={(event) =>
                        void savePatch({ downloadContent: { [item.key]: event.target.checked } })
                      }
                    />
                    <b>{item.label}</b>
                    <span>{item.hint}</span>
                  </label>
                ))}
              </section>
            </>
          )}

          {tab === 'playback' && (
            <section className="settings-section">
              <h2>播放默认值</h2>
              <SettingRow label="默认倍速" hint="打开播放器时使用的播放速度。">
                <select
                  className="select"
                  aria-label="默认倍速"
                  value={playback.speed}
                  onChange={(event) => savePlaybackPatch({ speed: Number(event.target.value) })}
                >
                  {playbackRates.map((rate) => (
                    <option key={rate} value={rate}>
                      {rate}x
                    </option>
                  ))}
                </select>
              </SettingRow>
              <SettingRow label="快进 / 快退步长" hint="每次跳转 1 至 60 秒。">
                <div className="input-suffix">
                  <input
                    className="input"
                    type="number"
                    aria-label="快进 / 快退步长（秒）"
                    min={1}
                    max={60}
                    value={playback.seekStep}
                    onChange={(event) => {
                      const next = Math.round(Number(event.target.value))
                      if (next >= 1 && next <= 60) savePlaybackPatch({ seekStep: next })
                    }}
                  />
                  <span className="muted">秒</span>
                </div>
              </SettingRow>
              <ToggleSetting
                label="默认自动播放"
                hint="打开播放器后自动开始播放。"
                checked={playback.autoplay}
                onChange={(autoplay) => savePlaybackPatch({ autoplay })}
              />
              <ToggleSetting
                label="默认连续播放"
                hint="当前作品播完后自动播放下一条。"
                checked={playback.continuous}
                onChange={(continuous) => savePlaybackPatch({ continuous })}
              />
            </section>
          )}

          {tab === 'shortcuts' && (
            <section className="settings-section">
              <div className="settings-section-head">
                <h2>播放器快捷键</h2>
                <button className="btn btn-sm" onClick={resetShortcuts}>
                  <RotateCcw size={14} /> 恢复默认
                </button>
              </div>
              <p className="hint">点击按键后按下新键，按 Esc 取消。播放时按 Esc 可退出清屏或关闭播放器。</p>
              {shortcutGroups.map((group) => (
                <div key={group} className="shortcut-group">
                  <h3>{group}</h3>
                  <div className="shortcut-grid">
                    {shortcutActionIds.filter((id) => shortcutActions[id].group === group).map((id) => (
                      <div className="shortcut-row" key={id}>
                        <span id={`shortcut-${id}`}>{shortcutActions[id].label}</span>
                        <button
                          className={`key-btn ${recording === id ? 'recording' : ''}`}
                          aria-describedby={`shortcut-${id}`}
                          onClick={() => setRecording(recording === id ? null : id)}
                        >
                          {recording === id ? '按下新按键…' : keyLabel(playback.shortcuts[id])}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </section>
          )}

          {tab === 'system' && (
            <>
              <section className="settings-section">
                <h2>软件更新</h2>
                <div className="setting-row">
                  <div className="setting-label">
                    <b>当前版本 v{snapshot.version}</b>
                    <small>
                      {update?.message ??
                        '检查更新时会从 GitHub Releases 获取版本信息。'}
                    </small>
                    {update?.status === 'downloading' && update.percent != null ? (
                      <div className="update-progress">
                        <div style={{ width: `${update.percent}%` }} />
                      </div>
                    ) : null}
                  </div>
                  <div className="setting-control">
                    {update?.status === 'available' ? (
                      <button
                        className="btn btn-sm btn-primary"
                        disabled={busy === 'update'}
                        onClick={() => void runUpdate('download')}
                      >
                        <Download size={14} /> 下载 v{update.version}
                      </button>
                    ) : update?.status === 'downloaded' ? (
                      <button
                        className="btn btn-sm btn-primary"
                        onClick={() => void runUpdate('install')}
                      >
                        <RefreshCw size={14} /> 重启并安装
                      </button>
                    ) : update?.status === 'disabled' ? (
                      <a
                        className="btn btn-sm"
                        href="https://github.com/elysiawen/CollectHub/releases"
                        target="_blank"
                        rel="noreferrer"
                      >
                        打开发布页面
                      </a>
                    ) : (
                      <button
                        className="btn btn-sm"
                        disabled={busy === 'update' || update?.status === 'checking'}
                        onClick={() => void runUpdate('check')}
                      >
                        <RefreshCw size={14} /> {update?.status === 'checking' ? '检查中…' : '检查更新'}
                      </button>
                    )}
                  </div>
                </div>
              </section>
              <section className="settings-section">
                <h2>数据与诊断</h2>
                <SettingRow label="本地数据" hint="查看应用数据和账号配置。本地库数据库保存在下载根目录。">
                  <button className="btn btn-sm" onClick={() => void openDataFolder()}>
                    <FolderOpen size={14} /> 打开数据目录
                  </button>
                </SettingRow>
                <SettingRow label="清理过期数据" hint="清理已删除账号的缓存、浏览器分区和旧版偏好设置。">
                  <button
                    className="btn btn-sm"
                    disabled={busy === 'cleanup'}
                    onClick={() => setCleanConfirm(true)}
                  >
                    <Trash2 size={14} /> {busy === 'cleanup' ? '清理中…' : '清理过期数据'}
                  </button>
                </SettingRow>
                <SettingRow label="运行信息" hint="查看组件版本和进程内存占用，方便排查问题。">
                  <button
                    className="btn btn-sm"
                    disabled={busy === 'diag'}
                    onClick={() => void loadDiagnostics()}
                  >
                    {diagnostics ? '刷新诊断信息' : '查看诊断信息'}
                  </button>
                </SettingRow>
                {diagnostics ? (
                  <div className="diag-grid">
                    <div>
                      <b>CollectHub</b>
                      {snapshot.version}
                    </div>
                    <div>
                      <b>Electron</b>
                      {diagnostics.electron}
                    </div>
                    <div>
                      <b>Chromium</b>
                      {diagnostics.chromium}
                    </div>
                    <div>
                      <b>Node</b>
                      {diagnostics.node}
                    </div>
                    <div>
                      <b>SQLite</b>
                      {diagnostics.sqlite}
                    </div>
                    <div>
                      <b>模式</b>
                      {diagnostics.packaged ? '打包版' : '开发 / 未打包'}
                    </div>
                    <div>
                      <b>进程</b>
                      {diagnostics.processes
                        .map((proc) => `${proc.type}:${Math.round(proc.memoryMB)}MB`)
                        .join(' · ')}
                    </div>
                  </div>
                ) : null}
              </section>
            </>
          )}
        </div>
      </div>

      {cleanConfirm ? (
        <Dialog
          variant="confirm"
          title="清理过期数据"
          danger
          confirmLabel="开始清理"
          busy={busy === 'cleanup'}
          onConfirm={() => void cleanExpired()}
          onClose={() => setCleanConfirm(false)}
        >
          将永久删除已移除账号的浏览器分区（含 Cookie 和缓存），并清理数据库中已迁移的旧版偏好设置。
          当前账号、已下载文件和现有偏好都会保留。若文件被占用，请重启应用后再试。
        </Dialog>
      ) : null}
    </div>
  )
}
