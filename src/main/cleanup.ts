import { promises as fs, type Dirent } from 'node:fs'
import { join } from 'node:path'
import type { CleanupItemResult } from '../shared/contracts'
import type { Database } from './storage/client'

export interface ExpiredDataCleanupResult {
  items: CleanupItemResult[]
}

const PARTITION_PREFIX = 'collecthub-'
const ACCOUNT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * 已迁移到 localStorage 或后续版本废弃的数据库设置项。
 * 以后新增旧设置清理，只需要在这个列表里追加一条。
 */
const LEGACY_SETTINGS_CLEANUPS: {
  id: string
  unit: string
  exactKeys?: string[]
  prefixes?: string[]
}[] = [
  {
    id: 'legacyPreferences',
    unit: '项已迁到本地的旧设置（数据库残留）',
    exactKeys: ['theme', 'window.closeToTray'],
    prefixes: ['playback.', 'shortcut.']
  }
]

async function directorySize(dir: string): Promise<number> {
  let total = 0
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      total += await directorySize(full)
    } else if (entry.isFile()) {
      const stats = await fs.stat(full).catch(() => null)
      if (stats) total += stats.size
    }
  }
  return total
}

async function cleanupExpiredPartitions(
  userData: string,
  accountIds: string[]
): Promise<CleanupItemResult> {
  let count = 0
  let freedBytes = 0
  let failed = 0
  const partitionsDir = join(userData, 'Partitions')
  let entries: Dirent[]
  try {
    entries = await fs.readdir(partitionsDir, { withFileTypes: true })
  } catch {
    return { id: 'accountPartitions', unit: '个过期账号分区', count, freedBytes, failed }
  }
  const active = new Set(accountIds.map((id) => id.toLowerCase()))
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(PARTITION_PREFIX)) continue
    const accountId = entry.name.slice(PARTITION_PREFIX.length).toLowerCase()
    if (!ACCOUNT_ID_PATTERN.test(accountId) || active.has(accountId)) continue
    const dir = join(partitionsDir, entry.name)
    const size = await directorySize(dir)
    try {
      await fs.rm(dir, { recursive: true, force: true })
      count += 1
      freedBytes += size
    } catch {
      failed += 1
    }
  }
  return { id: 'accountPartitions', unit: '个过期账号分区', count, freedBytes, failed }
}

export async function runExpiredDataCleanup(deps: {
  userData: string
  db: Database
}): Promise<ExpiredDataCleanupResult> {
  const accounts = await deps.db.call('accounts', undefined)
  const accountIds = accounts.map((account) => account.id)
  const items: CleanupItemResult[] = []

  items.push(await cleanupExpiredPartitions(deps.userData, accountIds))

  const orphanSettings = await deps.db.call('orphanSettingsClean', { accountIds })
  items.push({
    id: 'orphanAccountSettings',
    unit: '项过期账号设置',
    count: orphanSettings.removed
  })

  for (const cleanup of LEGACY_SETTINGS_CLEANUPS) {
    const result = await deps.db.call('settingsClean', {
      ...(cleanup.exactKeys ? { exactKeys: cleanup.exactKeys } : {}),
      ...(cleanup.prefixes ? { prefixes: cleanup.prefixes } : {})
    })
    items.push({ id: cleanup.id, unit: cleanup.unit, count: result.removed })
  }

  return { items }
}
