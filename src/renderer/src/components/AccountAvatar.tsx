import { useEffect, useState } from 'react'

export function AccountAvatar(props: { url: string | null; label: string; large?: boolean }) {
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [props.url])

  const className = `account-avatar ${props.large ? 'lg' : ''}`
  if (props.url && !failed) {
    return (
      <span className={className}>
        <img src={props.url} alt="" draggable={false} onError={() => setFailed(true)} />
      </span>
    )
  }
  return <span className={className}>{props.label.slice(0, 1)}</span>
}
