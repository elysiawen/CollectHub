import { promises as fs } from 'node:fs'
import convert from 'heic-convert'

const HEIC_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'hevm',
  'hevs',
  'mif1',
  'msf1'
])

export function isHeicHeader(header: Buffer): boolean {
  return header.length >= 12 && header.toString('ascii', 4, 8) === 'ftyp' &&
    HEIC_BRANDS.has(header.toString('ascii', 8, 12).toLowerCase())
}

/** Checks the ISO-BMFF ftyp brand to detect HEIC/HEIF files by content. */
export async function isHeicFile(filePath: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null
  try {
    handle = await fs.open(filePath, 'r')
    const header = Buffer.alloc(12)
    const { bytesRead } = await handle.read(header, 0, 12, 0)
    return bytesRead === 12 && isHeicHeader(header)
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/** Decodes a HEIC/HEIF buffer with libheif (WASM) and encodes it as JPEG for in-app display. */
export async function heicBufferToJpeg(buffer: Buffer, quality = 0.95): Promise<Buffer> {
  const output = await convert({ buffer, format: 'JPEG', quality })
  return Buffer.from(output as ArrayBuffer)
}
