import { useEffect, useState } from 'react'
import { Copy, Minus, Square, X } from 'lucide-react'
import type { WindowControlAction } from '../../../shared/contracts'
import iconUrl from '../assets/icon.png'

export function TitleBar(props: { title?: string }) {
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    return window.collecthub.onWindowState((state) => setMaximized(state.maximized))
  }, [])

  const control = (action: WindowControlAction) => window.collecthub.windowControl(action)

  return (
    <header
      className="titlebar"
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('button')) return
        control('maximize')
      }}
    >
      <div className="titlebar-brand">
        <img className="titlebar-logo" src={iconUrl} alt="" draggable={false} />
        <span className="titlebar-title">{props.title ?? 'CollectHub'}</span>
      </div>
      <div className="titlebar-controls">
        <button className="titlebar-btn" title="最小化" onClick={() => control('minimize')}>
          <Minus size={15} />
        </button>
        <button
          className="titlebar-btn"
          title={maximized ? '还原' : '最大化'}
          onClick={() => control('maximize')}
        >
          {maximized ? <Copy size={13} /> : <Square size={12} />}
        </button>
        <button
          className="titlebar-btn titlebar-close"
          title="关闭"
          onClick={() => control('close')}
        >
          <X size={16} />
        </button>
      </div>
    </header>
  )
}
