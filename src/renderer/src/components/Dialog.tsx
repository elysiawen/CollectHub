import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

interface DialogCommonProps {
  title: string
  onClose: () => void
  wide?: boolean
  busy?: boolean
  zIndex?: number
}

interface CustomDialogProps extends DialogCommonProps {
  variant?: 'custom'
  children: ReactNode
  footer?: ReactNode
}

interface ConfirmDialogProps extends DialogCommonProps {
  variant: 'confirm'
  children: ReactNode
  confirmLabel?: string
  danger?: boolean
  onConfirm: () => void
}

interface PromptDialogProps extends DialogCommonProps {
  variant: 'prompt'
  label: string
  defaultValue?: string
  placeholder?: string
  confirmLabel?: string
  onConfirm: (value: string) => void
}

type DialogProps = CustomDialogProps | ConfirmDialogProps | PromptDialogProps

export function Dialog(props: DialogProps) {
  const [value, setValue] = useState(
    props.variant === 'prompt' ? (props.defaultValue ?? '') : ''
  )
  const trimmed = value.trim()
  const requestClose = () => {
    if (!props.busy) props.onClose()
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (!props.busy) props.onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [props.busy, props.onClose])

  let body: ReactNode
  let footer: ReactNode
  if (props.variant === 'confirm') {
    body = (
      <div className="modal-desc" style={{ marginBottom: 0 }}>
        {props.children}
      </div>
    )
    footer = (
      <>
        <button className="btn" onClick={requestClose} disabled={props.busy}>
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
    )
  } else if (props.variant === 'prompt') {
    body = (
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
    )
    footer = (
      <>
        <button className="btn" onClick={requestClose} disabled={props.busy}>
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
    )
  } else {
    body = <div style={{ marginTop: 8 }}>{props.children}</div>
    footer = props.footer
  }

  return createPortal(
    <div
      className="modal-backdrop"
      style={props.zIndex == null ? undefined : { zIndex: props.zIndex }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose()
      }}
    >
      <div
        className={`modal ${props.wide ? 'wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
      >
        <div className="modal-head">
          <h2>{props.title}</h2>
        </div>
        {body}
        {footer ? <div className="modal-row">{footer}</div> : null}
      </div>
    </div>,
    document.body
  )
}
