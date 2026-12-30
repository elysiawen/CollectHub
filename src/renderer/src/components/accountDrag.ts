import { useRef, useState, type DragEvent } from 'react'

export type DropPosition = 'before' | 'after'

export function reorderAccountIds(
  ids: string[],
  draggedId: string,
  targetId: string,
  position: DropPosition
): string[] {
  if (draggedId === targetId) return ids
  const next = ids.filter((id) => id !== draggedId)
  const index = next.indexOf(targetId)
  if (index < 0) return ids
  next.splice(position === 'before' ? index : index + 1, 0, draggedId)
  return next
}

export function useAccountDrag(
  orderedIds: string[],
  onReorder: (accountIds: string[]) => void
) {
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const draggedRef = useRef<string | null>(null)
  const [over, setOver] = useState<{ id: string; position: DropPosition } | null>(null)

  const reset = () => {
    draggedRef.current = null
    setDraggedId(null)
    setOver(null)
  }

  const positionOf = (event: DragEvent<HTMLElement>): DropPosition => {
    const rect = event.currentTarget.getBoundingClientRect()
    return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
  }

  const dragClass = (id: string): string => {
    if (draggedId === id) return 'is-dragging'
    if (over?.id === id) return over.position === 'before' ? 'drop-before' : 'drop-after'
    return ''
  }

  const dragProps = (id: string) => ({
    draggable: true,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', id)
      draggedRef.current = id
      setDraggedId(id)
    },
    onDragOver: (event: DragEvent<HTMLElement>) => {
      const dragged = draggedRef.current
      if (!dragged || dragged === id) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      const position = positionOf(event)
      if (over?.id !== id || over.position !== position) setOver({ id, position })
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      event.preventDefault()
      const dragged = draggedRef.current
      if (!dragged || dragged === id) {
        reset()
        return
      }
      const next = reorderAccountIds(orderedIds, dragged, id, positionOf(event))
      reset()
      if (next.join('\u0000') !== orderedIds.join('\u0000')) onReorder(next)
    },
    onDragEnd: reset
  })

  return { dragClass, dragProps }
}
