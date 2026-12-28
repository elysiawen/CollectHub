import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runExpiredDataCleanup } from '../../src/main/cleanup'
import type { Database } from '../../src/main/storage/client'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('Expired data cleanup', () => {
  it('runs all cleanup items and reports them in order', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'collecthub-cleanup-'))
    dirs.push(userData)
    const partitions = join(userData, 'Partitions')
    const activeId = randomUUID()
    const expiredId = randomUUID()
    mkdirSync(join(partitions, `collecthub-${activeId}`), { recursive: true })
    mkdirSync(join(partitions, `collecthub-${expiredId}`), { recursive: true })
    writeFileSync(join(partitions, `collecthub-${expiredId}`, 'cache.bin'), 'expired-cache')
    mkdirSync(join(partitions, 'other-app'), { recursive: true })

    const settingsCalls: unknown[] = []
    const db = {
      call: async (method: string, input: unknown) => {
        if (method === 'accounts') return [{ id: activeId }]
        if (method === 'orphanSettingsClean') return { removed: 2 }
        if (method === 'settingsClean') {
          settingsCalls.push(input)
          return { removed: 3 }
        }
        throw new Error(`unexpected database call: ${method}`)
      }
    } as unknown as Database

    const result = await runExpiredDataCleanup({ userData, db })

    expect(result.items.map((item) => item.id)).toEqual([
      'accountPartitions',
      'orphanAccountSettings',
      'legacyPreferences'
    ])
    expect(result.items[0]).toMatchObject({
      count: 1,
      freedBytes: 'expired-cache'.length,
      failed: 0
    })
    expect(result.items[1]).toMatchObject({ count: 2 })
    expect(result.items[2]).toMatchObject({ count: 3 })
    expect(settingsCalls).toEqual([
      { exactKeys: ['theme', 'window.closeToTray'], prefixes: ['playback.', 'shortcut.'] }
    ])
    expect(existsSync(join(partitions, `collecthub-${activeId}`))).toBe(true)
    expect(existsSync(join(partitions, `collecthub-${expiredId}`))).toBe(false)
    expect(existsSync(join(partitions, 'other-app'))).toBe(true)
  })
})
