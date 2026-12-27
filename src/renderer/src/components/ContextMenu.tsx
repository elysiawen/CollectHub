import { useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export function ContextMenu(props: {
  x: number
  y: number
  width?: number
  height?: number
  onClose: () => void
  children: ReactNode
}) {
  const { onClose } = props

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if ((event.target as HTMLElement | null)?.closest('.context-menu')) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    const close = () => onClose()
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('wheel', close, { passive: true })
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('wheel', close)
      window.removeEventListener('resize', close)
    }
  }, [onClose])

  const width = props.width ?? 196
  const height = props.height ?? 256
  const left = Math.max(8, Math.min(props.x, window.innerWidth - width - 8))
  const top = Math.max(8, Math.min(props.y, window.innerHeight - height - 8))

  return createPortal(
    <div
      className="context-menu"
      style={{ left, top }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {props.children}
    </div>,
    document.body
  )
}
