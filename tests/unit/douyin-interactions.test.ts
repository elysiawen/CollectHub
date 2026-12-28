import { describe, expect, it } from 'vitest'
import { DouyinAdapter } from '../../src/main/platforms/douyin/adapter'

type Operation = 'detail' | 'unlike' | 'favoriteRemove'

function createAdapter(
  responses: Partial<Record<Operation, Record<string, unknown>>>
): {
  adapter: DouyinAdapter
  calls: Array<{ operation: Operation; parameters: Record<string, string> }>
} {
  const calls: Array<{ operation: Operation; parameters: Record<string, string> }> = []
  const engine = {
    request: async (
      _accountId: string,
      operation: Operation,
      parameters: Record<string, string> = {}
    ) => {
      calls.push({ operation, parameters })
      return responses[operation]
    }
  } as unknown as ConstructorParameters<typeof DouyinAdapter>[0]
  return { adapter: new DouyinAdapter(engine), calls }
}

function detail(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    aweme_detail: {
      aweme_id: '123',
      user_digged: 1,
      collect_stat: 1,
      aweme_type: 68,
      ...overrides
    }
  }
}

describe('DouyinAdapter interactions', () => {
  it('checks the current state before unliking', async () => {
    const { adapter, calls } = createAdapter({
      detail: detail(),
      unlike: { status_code: 0 }
    })

    await expect(adapter.unlike('account', '123')).resolves.toEqual({ changed: true })
    expect(calls).toEqual([
      {
        operation: 'detail',
        parameters: {
          aweme_id: '123',
          publish_video_strategy_type: '2',
          pc_client_type: '1'
        }
      },
      { operation: 'unlike', parameters: { aweme_id: '123' } }
    ])
  })

  it('does not send a write when the work is already unliked', async () => {
    const { adapter, calls } = createAdapter({
      detail: detail({ user_digged: 0 })
    })

    await expect(adapter.unlike('account', '123')).resolves.toEqual({ changed: false })
    expect(calls.map((call) => call.operation)).toEqual(['detail'])
  })

  it('passes the detail aweme_type when unfavoriting', async () => {
    const { adapter, calls } = createAdapter({
      detail: detail(),
      favoriteRemove: { status_code: 0 }
    })

    await expect(adapter.unfavorite('account', '123')).resolves.toEqual({ changed: true })
    expect(calls.map((call) => call.operation)).toEqual(['detail', 'favoriteRemove'])
    expect(calls[1]!.parameters).toEqual({ aweme_id: '123', aweme_type: '68' })
  })

  it('does not write when collection state is false or unknown', async () => {
    const notCollected = createAdapter({ detail: detail({ collect_stat: 0 }) })
    await expect(notCollected.adapter.unfavorite('account', '123')).resolves.toEqual({
      changed: false
    })
    expect(notCollected.calls.map((call) => call.operation)).toEqual(['detail'])

    const unknown = createAdapter({ detail: detail({ collect_stat: null }) })
    await expect(unknown.adapter.unfavorite('account', '123')).rejects.toMatchObject({
      code: 'INVALID_RESPONSE'
    })
    expect(unknown.calls.map((call) => call.operation)).toEqual(['detail'])
  })
})
