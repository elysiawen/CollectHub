import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

export function Modal(props: {
  title: string
  children: ReactNode
  onClose: () => void
  wide?: boolean
  footer?: ReactNode
}) {
  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose()
      }}
    >
      <div className={`modal ${props.wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <h2>{props.title}</h2>
          <button className="icon-btn sm" onClick={props.onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>
        <div style={{ marginTop: 8 }}>{props.children}</div>
        {props.footer ? <div className="modal-row">{props.footer}</div> : null}
      </div>
    </div>,
    document.body
  )
}

export function ConfirmModal(props: {
  title: string
  children: ReactNode
  confirmLabel?: string
  danger?: boolean
  busy?: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  return (
    <Modal
      title={props.title}
      onClose={props.onClose}
      footer={
        <>
          <button className="btn" onClick={props.onClose} disabled={props.busy}>
            取消
          </button>
          <button
            className={`btn ${props.danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={props.onConfirm}
            disabled={props.busy}
          >
            {props.busy ? '处理中…' : (props.confirmLabel ?? '确认')}
          </button>
        </>
      }
    >
      <div className="modal-desc" style={{ marginBottom: 0 }}>
        {props.children}
      </div>
    </Modal>
  )
}

export function PromptModal(props: {
  title: string
  label: string
  defaultValue?: string
  placeholder?: string
  confirmLabel?: string
  busy?: boolean
  onConfirm: (value: string) => void
  onClose: () => void
}) {
  const [value, setValue] = useState(props.defaultValue ?? '')
  const trimmed = value.trim()
  return (
    <Modal
      title={props.title}
      onClose={props.onClose}
      footer={
        <>
          <button className="btn" onClick={props.onClose} disabled={props.busy}>
            取消
          </button>
          <button
            className="btn btn-primary"
            onClick={() => trimmed && props.onConfirm(trimmed)}
            disabled={props.busy || !trimmed}
          >
            {props.busy ? '处理中…' : (props.confirmLabel ?? '确认')}
          </button>
        </>
      }
    >
      <div className="field">
        <label>{props.label}</label>
        <input
          className="input"
          autoFocus
          maxLength={40}
          value={value}
          placeholder={props.placeholder}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && trimmed && !props.busy) props.onConfirm(trimmed)
          }}
        />
      </div>
    </Modal>
  )
}
