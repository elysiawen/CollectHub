import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, AlertTriangle, CheckCircle2, Info, Loader2 } from 'lucide-react'
import type { PlayerQueue } from '../../shared/contracts'
import type { PlaybackPreferences } from '../../shared/preferences'
import { call, errorMessage } from './api'
import { readPlaybackPreferences } from './uiPrefs'
import { Player, type QueueEntry } from './components/Player'
import { TitleBar } from './components/TitleBar'

type ToastKind = 'info' | 'success' | 'error'
interface Toast {
  id: number
  kind: ToastKind
  text: string
}

export function PlayerWindow() {
  const [session, setSession] = useState<{
    entries: QueueEntry[]
    startIndex: number
    localQueue?: Promise<PlayerQueue | null>
    playback: PlaybackPreferences
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const toastSeq = useRef(0)

  const notify = useCallback((text: string, kind: ToastKind = 'info') => {
    const id = (toastSeq.current += 1)
    setToasts((previous) => [...previous.slice(-2), { id, kind, text }])
    setTimeout(
      () => setToasts((previous) => previous.filter((toast) => toast.id !== id)),
      kind === 'error' ? 6000 : 3200
    )
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = 'dark'
    const sessionId = new URLSearchParams(window.location.search).get('session') ?? ''
    let alive = true
    call('playerSession', { sessionId })
      .then((loaded) => {
        if (!alive) return
        const entries: QueueEntry[] = loaded.entries.map((entry, index) => ({
          ...entry,
          local: entry.local || !entry.accountId,
          detail: index === loaded.startIndex ? loaded.initialDetail : undefined
        }))
        setSession({
          entries,
          startIndex: loaded.startIndex,
          localQueue: loaded.initialDetail
            ? call('localPlayerQueue', { sessionId }).catch(() => null)
            : undefined,
          playback: readPlaybackPreferences()
        })
      })
      .catch((err) => {
        if (alive) setError(errorMessage(err, '无法打开播放器。'))
      })
    return () => {
      alive = false
    }
  }, [])

  return (
    <div className="desktop-shell player-shell">
      <TitleBar title="CollectHub 播放器" />
      <div className="player-host">
        {error ? (
          <div className="player">
            <div className="player-msg">
              <AlertCircle size={26} />
              <span>{error}</span>
              <button
                className="player-pill"
                onClick={() => window.collecthub.closeWindow()}
              >
                关闭窗口
              </button>
            </div>
          </div>
        ) : !session ? (
          <div className="player">
            <div className="player-msg">
              <Loader2 size={24} className="spin" />
              <span>正在打开播放器…</span>
            </div>
          </div>
        ) : (
          <Player
            entries={session.entries}
            startIndex={session.startIndex}
            localQueue={session.localQueue}
            playback={session.playback}
            onClose={() => window.collecthub.closeWindow()}
            notify={notify}
          />
        )}
      </div>
      <div className="toast-wrap">
        {toasts.map((toast) => (
          <div className={`toast toast-${toast.kind}`} key={toast.id}>
            {toast.kind === 'error' ? (
              <AlertTriangle size={15} />
            ) : toast.kind === 'success' ? (
              <CheckCircle2 size={15} />
            ) : (
              <Info size={15} />
            )}
            <span>{toast.text}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
