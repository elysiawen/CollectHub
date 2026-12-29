import type { MouseEvent } from 'react'
import type { Work } from '../../../shared/contracts'
import { MediaCard } from './MediaCard'

export function WorkCard(props: {
  work: Work
  selected: boolean
  selecting?: boolean
  onToggle: () => void
  onOpen: () => void
  onAuthorClick?: (work: Work) => void
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void
}) {
  const { work } = props
  return (
    <MediaCard
      coverUrl={work.coverUrl}
      mediaType={work.mediaType}
      isLive={work.isLive}
      title={work.title}
      author={work.author}
      publishedAt={work.publishedAt}
      durationMs={work.durationMs}
      selected={props.selected}
      selecting={props.selecting}
      onToggle={props.onToggle}
      onOpen={props.onOpen}
      onAuthorClick={props.onAuthorClick ? () => props.onAuthorClick?.(work) : undefined}
      onContextMenu={props.onContextMenu}
      tags={work.downloaded ? <span className="tag ok">已下载</span> : null}
    />
  )
}
