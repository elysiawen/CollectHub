import { useLayoutEffect, useRef, type RefObject } from 'react'

type ViewState = {
  offset?: number
  scrollTop?: number
  filters?: unknown
  folderId?: unknown
}

const memory = new Map<string, ViewState>()

export function readViewState<T extends ViewState = ViewState>(key: string): Partial<T> {
  return (memory.get(key) ?? {}) as Partial<T>
}

export function writeViewState(key: string, patch: Partial<ViewState>): void {
  memory.set(key, { ...memory.get(key), ...patch })
}

export function useRestoreScroll(
  key: string,
  ref: RefObject<HTMLElement | null>,
  ready: boolean
): void {
  const restoredKey = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!ready) {
      restoredKey.current = null
      return
    }
    if (restoredKey.current === key) return
    restoredKey.current = key
    const element = ref.current
    if (!element) return
    element.scrollTop = readViewState(key).scrollTop ?? 0
  }, [key, ready, ref])
}
