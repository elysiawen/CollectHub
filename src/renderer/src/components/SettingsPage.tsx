import { useEffect, useState } from 'react'
import {
  AppWindow,
  Database,
  Download,
  FolderOpen,
  Keyboard,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  Sun,
  Trash2,
  UserRound
} from 'lucide-react'
import type {
  AppPreferences,
  Diagnostics,
  Snapshot,
  Theme,
  UpdateState
} from '../../../shared/contracts'
import {
  keyLabel,
  playbackRates,
  shortcutActionIds,
  shortcutActions,
  shortcutKeys,
  type ShortcutAction
} from '../../../shared/preferences'
import { call, errorMessage } from '../api'
import { formatBytes } from '../format'
import {
  patchPlaybackPreferences,
  readAuthorProfileOnline,
  readPlaybackPreferences,
  writeAuthorProfileOnline,
  type PlaybackPreferencesPatch
} from '../uiPrefs'
import { readLocal, writeLocal } from '../localStore'
import { Dialog } from './Dialog'

type Notify = (text: string, kind?: 'info' | 'error' | 'success') => void

interface SettingsPatch {
  downloadContent?: Partial<AppPreferences['downloadContent']>
}

const CONTENT_ITEMS: {
  key: 'video' | 'images' | 'liveVideos' | 'music' | 'cover'
  label: string
  hint: string
}[] = [
  { key: 'video', label: '视频（最高画质）', hint: '不限制编码，优先原画 / 最大边长 / 帧率 / 码率' },
  { key: 'images', label: '图集原图', hint: '保存图集全部原图' },
  { key: 'liveVideos', label: '实况照片视频', hint: '图集中实况照片附带的视频' },
  { key: 'music', label: '背景音乐', hint: '作品使用的背景音乐文件' },
  { key: 'cover', label: '视频封面', hint: '仅视频 / 动图作品额外保存封面，图集直接保存原图' }
]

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

  const resetShortcuts = async () => {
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
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">设置</h1>
          <p className="page-sub">下载目录、下载内容、窗口行为、作者页、外观与播放默认值，以及播放器快捷键。</p>
        </div>
      </div>

      <div className="settings-wrap">
        <section className="settings-section">
          <div className="settings-section-head">
            <h2>
              <span className="section-icon">
                <Download size={15} />
              </span>
              下载
            </h2>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <b>下载根目录</b>
              <small>文件按 平台/作者id/作品id/ 存放，本地库数据库保存在该目录下的 local-library.db；选择已有数据库的目录会直接读取其本地库，没有则新建本地库。</small>
            </div>
            <div className="setting-control">
              <div
                className={`path-box ${snapshot.downloadRoot ? '' : 'empty'}`}
                title={snapshot.downloadRoot ?? undefined}
              >
                <span>{snapshot.downloadRoot ?? '尚未选择下载目录'}</span>
              </div>
              <button className="btn btn-sm" disabled={busy === 'root'} onClick={() => void chooseRoot()}>
                <FolderOpen size={14} /> {snapshot.downloadRoot ? '更改目录' : '选择目录'}
              </button>
            </div>
          </div>

          <div className="settings-block">
            <div className="setting-label">
              <b>下载内容</b>
              <small>新任务会按这里的勾选下载对应文件；已有作品的完整文件不会重复下载。</small>
            </div>
            <div className="content-grid">
              {CONTENT_ITEMS.map((item) => {
                const checked = prefs.downloadContent[item.key]
                return (
                  <label
                    className={`content-option ${checked ? 'checked' : ''}`}
                    key={item.key}
                    title={item.hint}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(event) =>
                        void savePatch({
                          downloadContent: { [item.key]: event.target.checked }
                        })
                      }
                    />
                    <div>
                      <b>{item.label}</b>
                      <small>{item.hint}</small>
                    </div>
                  </label>
                )
              })}
            </div>
          </div>
        </section>

        <section className="settings-section">
          <div className="settings-section-head">
            <h2>
              <span className="section-icon">
                <AppWindow size={15} />
              </span>
              窗口
            </h2>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <b>关闭按钮最小化到托盘</b>
              <small>开启后点击窗口关闭按钮会隐藏到系统托盘；托盘图标始终显示，可从托盘恢复窗口或退出应用。</small>
            </div>
            <div className="setting-control">
              <span className="muted" style={{ fontSize: 12 }}>
                {props.closeToTray ? '已开启' : '已关闭'}
              </span>
              <label className="switch" title="关闭按钮最小化到托盘">
                <input
                  type="checkbox"
                  checked={props.closeToTray}
                  onChange={(event) => props.onCloseToTrayChange(event.target.checked)}
                />
                <span className="switch-track">
                  <span className="switch-thumb" />
                </span>
              </label>
            </div>
          </div>
        </section>

        <section className="settings-section">
          <div className="settings-section-head">
            <h2>
              <span className="section-icon">
                <UserRound size={15} />
              </span>
              作者页
            </h2>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <b>联网获取作者资料</b>
              <small>
                开启后打开作者页会从平台获取头像、背景图、昵称与作品 / 粉丝等统计信息；关闭后不发起网络请求，只使用数据库中已保存的作者信息。
              </small>
            </div>
            <div className="setting-control">
              <span className="muted" style={{ fontSize: 12 }}>
                {authorProfileOnline ? '已开启' : '已关闭'}
              </span>
              <label className="switch" title="联网获取作者资料">
                <input
                  type="checkbox"
                  checked={authorProfileOnline}
                  onChange={(event) => changeAuthorProfileOnline(event.target.checked)}
                />
                <span className="switch-track">
                  <span className="switch-thumb" />
                </span>
              </label>
            </div>
          </div>
        </section>

        <section className="settings-section">
          <div className="settings-section-head">
            <h2>
              <span className="section-icon">
                <Palette size={15} />
              </span>
              外观与播放默认值
            </h2>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <b>收藏夹固定到侧栏</b>
              <small>开启后，喜欢 / 收藏页的收藏夹列表固定显示在左侧；关闭则显示为标题旁的下拉选择器。</small>
            </div>
            <div className="setting-control">
              <span className="muted" style={{ fontSize: 12 }}>
                {favoritesPinned ? '已开启' : '已关闭'}
              </span>
              <label className="switch" title="收藏夹固定到侧栏">
                <input
                  type="checkbox"
                  checked={favoritesPinned}
                  onChange={(event) => changeFavoritesPinned(event.target.checked)}
                />
                <span className="switch-track">
                  <span className="switch-thumb" />
                </span>
              </label>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <b>主题</b>
              <small>浅色或深色界面，立即生效。</small>
            </div>
            <div className="setting-control">
              <div className="segmented" role="group" aria-label="主题">
                <button
                  className={props.theme === 'light' ? 'active' : ''}
                  onClick={() => setTheme('light')}
                >
                  <Sun size={14} /> 浅色
                </button>
                <button
                  className={props.theme === 'dark' ? 'active' : ''}
                  onClick={() => setTheme('dark')}
                >
                  <Moon size={14} /> 深色
                </button>
              </div>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <b>默认倍速</b>
              <small>播放器打开时的初始播放速度，播放中仍可随时调整。</small>
            </div>
            <div className="setting-control">
              <select
                className="select"
                style={{ width: 132 }}
                value={playback.speed}
                onChange={(event) => savePlaybackPatch({ speed: Number(event.target.value) })}
              >
                {playbackRates.map((rate) => (
                  <option key={rate} value={rate}>
                    {rate}x
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <b>快进 / 快退步长</b>
              <small>视频播放时按方向键跳转的秒数。</small>
            </div>
            <div className="setting-control">
              <div className="input-suffix">
                <input
                  className="input"
                  type="number"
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
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <b>默认自动播放</b>
              <small>打开播放器后自动开始播放。</small>
            </div>
            <div className="setting-control">
              <span className="muted" style={{ fontSize: 12 }}>
                {playback.autoplay ? '已开启' : '已关闭'}
              </span>
              <label className="switch" title="默认自动播放">
                <input
                  type="checkbox"
                  checked={playback.autoplay}
                  onChange={(event) => savePlaybackPatch({ autoplay: event.target.checked })}
                />
                <span className="switch-track">
                  <span className="switch-thumb" />
                </span>
              </label>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <b>默认连续播放</b>
              <small>一条播完后自动播放下一条。</small>
            </div>
            <div className="setting-control">
              <span className="muted" style={{ fontSize: 12 }}>
                {playback.continuous ? '已开启' : '已关闭'}
              </span>
              <label className="switch" title="默认连续播放">
                <input
                  type="checkbox"
                  checked={playback.continuous}
                  onChange={(event) => savePlaybackPatch({ continuous: event.target.checked })}
                />
                <span className="switch-track">
                  <span className="switch-thumb" />
                </span>
              </label>
            </div>
          </div>
        </section>

        <section className="settings-section">
          <div className="settings-section-head">
            <h2>
              <span className="section-icon">
                <Keyboard size={15} />
              </span>
              播放器快捷键
            </h2>
            <button className="btn btn-sm" onClick={() => void resetShortcuts()}>
              <RotateCcw size={14} /> 恢复默认
            </button>
          </div>
          <div className="hint">
            点击右侧按键后按下新的按键即可修改（Esc 取消）；不支持的按键可设为“不设置”。清屏模式和退出播放器固定使用 Esc。
          </div>
          <div className="shortcut-grid">
            {shortcutActionIds.map((id) => (
              <div className="shortcut-row" key={id}>
                <span className="shortcut-name">
                  <span>{shortcutActions[id].label}</span>
                  <span className="shortcut-group">{shortcutActions[id].group}</span>
                </span>
                <button
                  className={`key-btn ${recording === id ? 'recording' : ''}`}
                  onClick={() => setRecording(recording === id ? null : id)}
                >
                  {recording === id ? '按下新按键…' : keyLabel(playback.shortcuts[id])}
                </button>
              </div>
            ))}
          </div>
        </section>

        <section className="settings-section">
          <div className="settings-section-head">
            <h2>
              <span className="section-icon">
                <RefreshCw size={15} />
              </span>
              软件更新
            </h2>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <b>当前版本为 v{snapshot.version}</b>
              <small>
                {update?.message ??
                  '从 GitHub Releases 获取新版本；检查更新会联网读取发布信息。'}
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
          <div className="settings-section-head">
            <h2>
              <span className="section-icon">
                <Database size={15} />
              </span>
              数据与诊断
            </h2>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <b>本地数据</b>
              <small>
                账号、喜欢 / 收藏、下载记录、播放进度和下载设置保存在本地 SQLite 数据库；主题、播放偏好、窗口偏好与页面等界面状态保存在本地 localStorage。
              </small>
            </div>
            <div className="setting-control">
              <button className="btn btn-sm" onClick={() => void openDataFolder()}>
                <FolderOpen size={14} /> 打开数据目录
              </button>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <b>清理过期数据</b>
              <small>
                删除已删除账号遗留的浏览器分区数据与缓存，并清理数据库中已迁到本地 localStorage 的主题、播放偏好、窗口偏好和快捷键旧值；不会影响当前账号、已下载文件和本地偏好。
              </small>
            </div>
            <div className="setting-control">
              <button
                className="btn btn-sm"
                disabled={busy === 'cleanup'}
                onClick={() => setCleanConfirm(true)}
              >
                <Trash2 size={14} /> {busy === 'cleanup' ? '清理中…' : '清理过期数据'}
              </button>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <b>版本与运行时</b>
              <small>排查问题时可将这些信息反馈给开发者。</small>
            </div>
            <div className="setting-control">
              <button
                className="btn btn-sm"
                disabled={busy === 'diag'}
                onClick={() => void loadDiagnostics()}
              >
                {diagnostics ? '刷新诊断信息' : '查看诊断信息'}
              </button>
            </div>
          </div>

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
          将删除已删除账号在 Partitions 中遗留的浏览器分区目录（包括残留的 Cookie、缓存等），并清理数据库中已迁到本地 localStorage 的主题、播放偏好、窗口偏好和快捷键旧值；清理后无法恢复，当前账号、已下载文件和本地偏好不受影响。若某些文件仍被占用，可能需要重启应用后再清理。
        </Dialog>
      ) : null}
    </div>
  )
}
