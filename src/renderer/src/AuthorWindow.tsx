import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, AlertTriangle, CheckCircle2, Info, Loader2 } from 'lucide-react'
import type { AuthorTarget, Snapshot } from '../../shared/contracts'
import { call, errorMessage } from './api'
import { AuthorPage } from './components/AuthorPage'
import { TitleBar } from './components/TitleBar'
import type { QueueEntry } from './components/Player'

type ToastKind = 'info' | 'success' | 'error'
interface Toast {
  id: number
  kind: ToastKind
  text: string
}

function readTarget(): { target: AuthorTarget | null; error: string | null } {
  const params = new URLSearchParams(window.location.search)
  const platform = (params.get('platform') ?? '').trim()
  const authorId = (params.get('authorId') ?? '').trim()
  const author = (params.get('name') ?? '').trim()
  if (!platform || (!authorId && !author)) return { target: null, error: '缺少作者信息，无法打开作者主页。' }
  return {
    target: {
      platform,
      authorId,
      author,
      authorSecUid: params.get('secUid') || null,
      workId: params.get('workId') || null,
      accountId: params.get('accountId') || null,
      tab: params.get('tab') === 'local' ? 'local' : 'online'
    },
    error: null
  }
}

export function AuthorWindow() {
  const [initial] = useState(readTarget)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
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
    let alive = true
    call('snapshot', {})
      .then((next) => {
        if (alive) setSnapshot(next)
      })
      .catch(() => undefined)
    const off = window.collecthub.onChanged(() => {
      void call('snapshot', {})
        .then((next) => {
          if (alive) setSnapshot(next)
        })
        .catch(() => undefined)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    if (snapshot) document.documentElement.dataset.theme = snapshot.theme
  }, [snapshot?.theme])

  const openPlayer = async (entries: QueueEntry[], startIndex: number) => {
    if (!entries.length) return
    try {
      await call('openPlayer', {
        entries: entries.map((entry) => ({
          platform: entry.platform,
          workId: entry.workId,
          title: entry.title,
          author: entry.author,
          coverUrl: entry.coverUrl,
          accountId: entry.accountId,
          local: !entry.accountId,
          ...(entry.interaction ? { interaction: entry.interaction } : {})
        })),
        startIndex: Math.max(0, Math.min(startIndex, entries.length - 1))
      })
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  return (
    <div className="desktop-shell author-shell">
      <TitleBar title={initial.target?.author ? `${initial.target.author} · 作者主页` : '作者主页'} />
      <div className="author-host">
        {initial.error ? (
          <div className="empty" style={{ padding: '48px 0' }}>
            <AlertCircle size={26} />
            <span>{initial.error}</span>
            <button className="btn" onClick={() => window.collecthub.closeWindow()}>
              关闭窗口
            </button>
          </div>
        ) : initial.target ? (
          <AuthorPage
            target={initial.target}
            snapshot={snapshot}
            notify={notify}
            onPlay={(entries, startIndex) => void openPlayer(entries, startIndex)}
          />
        ) : (
          <div className="empty" style={{ padding: '48px 0' }}>
            <Loader2 className="spin" size={24} />
            <span>正在打开作者主页…</span>
          </div>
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
