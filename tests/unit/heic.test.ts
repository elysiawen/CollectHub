import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isHeicFile } from '../../src/main/download/heic'

describe('HEIC detection', () => {
  const dirs: string[] = []

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function fixture(name: string, bytes: Buffer): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'collecthub-heic-'))
    dirs.push(dir)
    const file = join(dir, name)
    await writeFile(file, bytes)
    return file
  }

  it('recognizes heic/heif ftyp brands', async () => {
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x28]), Buffer.from('ftypheic'), Buffer.alloc(2)])
    const mif1 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmif1'), Buffer.alloc(2)])
    expect(await isHeicFile(await fixture('a.heic', heic))).toBe(true)
    expect(await isHeicFile(await fixture('b.heif', mif1))).toBe(true)
  })

  it('rejects jpeg and truncated files', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
    expect(await isHeicFile(await fixture('a.jpg', jpeg))).toBe(false)
    expect(await isHeicFile(await fixture('short.heic', Buffer.from('ftypheic')))).toBe(false)
    expect(await isHeicFile(join(tmpdir(), 'collecthub-heic-missing', 'missing.heic'))).toBe(false)
  })
})
