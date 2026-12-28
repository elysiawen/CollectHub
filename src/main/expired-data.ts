import { promises as fs, type Dirent } from 'node:fs'
import { join } from 'node:path'

export interface ExpiredDataCleanupResult {
  removed: number
  freedBytes: number
  failed: number
}

const PARTITION_PREFIX = 'collecthub-'
const ACCOUNT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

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

export async function cleanupExpiredPartitions(
  userData: string,
  accountIds: string[]
): Promise<ExpiredDataCleanupResult> {
  const result: ExpiredDataCleanupResult = { removed: 0, freedBytes: 0, failed: 0 }
  const partitionsDir = join(userData, 'Partitions')
  let entries: Dirent[]
  try {
    entries = await fs.readdir(partitionsDir, { withFileTypes: true })
  } catch {
    return result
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
      result.removed += 1
      result.freedBytes += size
    } catch {
      result.failed += 1
    }
  }
  return result
}
