import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestThumbnail, type ThumbnailMessage } from '../../src/renderer/src/thumbnails/client'

const port = vi.hoisted(() => ({
  postMessage: vi.fn<(message: ThumbnailMessage) => void>(),
  onmessage: undefined as ((event: { data: unknown }) => void) | undefined
}))

vi.mock('../../src/renderer/src/thumbnails/worker?sharedworker', () => ({
  default: class {
    port = port
  }
}))

const source = 'collecthub://ui/thumbnail/abc/42?v=1'

function lastRequest() {
  const message = port.postMessage.mock.lastCall?.[0]
  if (!message || !('source' in message)) throw new Error('Expected a new cover request')
  return message
}

beforeEach(() => {
  vi.stubGlobal('window', new EventTarget())
  port.postMessage.mockClear()
})

afterEach(() => vi.unstubAllGlobals())

describe('Shared cover requests', () => {
  it('ignores a late response after cancelling and requesting the same cover again', () => {
    const listener = vi.fn()
    const first = requestThumbnail(source, 256, true, listener)
    const cancelled = lastRequest()
    first.cancel()
    requestThumbnail(source, 256, true, listener)
    const current = lastRequest()
    port.onmessage!({ data: { ...cancelled, image: null } })
    expect(listener).not.toHaveBeenCalled()
    const image = new Blob(['current'])
    port.onmessage!({ data: { ...current, image } })
    expect(listener).toHaveBeenCalledExactlyOnceWith(image)
  })

  it('keeps a shared request at visible priority until the last visible card leaves', () => {
    const first = requestThumbnail(source, 'original', false, vi.fn())
    const { key, requestId } = lastRequest()
    port.postMessage.mockClear()
    first.setVisible(true)
    const second = requestThumbnail(source, 'original', true, vi.fn())
    first.setVisible(false)
    second.cancel()
    first.cancel()
    expect(port.postMessage.mock.calls).toEqual([
      [{ key, requestId, priority: 0 }],
      [{ key, requestId, priority: 1 }],
      [{ key, requestId, priority: null }]
    ])
  })
})
