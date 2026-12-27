#!/usr/bin/env node
/**
 * 确保 Electron 二进制与 path.txt 就绪。
 * 某些环境下 electron 自带的 postinstall（extract-zip）会只解压出一部分文件，
 * 导致 electron-vite 启动时报 "Electron uninstall"。这里在启动前校验并自动修复：
 * 优先从本地 Electron 缓存解压，缓存不存在时再从官方发布地址下载并校验 SHA-256。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const platform = process.env.npm_config_platform || process.platform
const arch = process.env.npm_config_arch || process.arch

function platformBinaryName() {
  if (platform === 'win32') return 'electron.exe'
  if (platform === 'darwin') return 'Electron.app/Contents/MacOS/Electron'
  if (platform === 'linux' || platform === 'freebsd' || platform === 'openbsd') return 'electron'
  throw new Error(`不支持的平台：${platform}`)
}

let electronDir
try {
  electronDir = path.dirname(require.resolve('electron/package.json'))
} catch {
  console.error('未找到 electron 依赖，请先执行 pnpm install。')
  process.exit(1)
}

const { version } = JSON.parse(fs.readFileSync(path.join(electronDir, 'package.json'), 'utf8'))
const binaryName = platformBinaryName()
const distDir = path.join(electronDir, 'dist')
const binaryPath = path.join(distDir, binaryName)
const pathFile = path.join(electronDir, 'path.txt')

const installed =
  fs.existsSync(binaryPath) &&
  fs.existsSync(pathFile) &&
  fs.readFileSync(pathFile, 'utf8').trim() === binaryName

if (!installed) {
  const artifact = `electron-v${version}-${platform}-${arch}.zip`

  const findCachedZip = () => {
    const roots = [
      process.env.electron_config_cache,
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'electron', 'Cache') : null,
      process.env.XDG_CACHE_HOME ? path.join(process.env.XDG_CACHE_HOME, 'electron') : null,
      path.join(os.homedir(), '.cache', 'electron')
    ].filter(Boolean)
    for (const root of roots) {
      if (!fs.existsSync(root)) continue
      const stack = [root]
      while (stack.length) {
        const dir = stack.pop()
        let entries = []
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true })
        } catch {
          continue
        }
        for (const entry of entries) {
          const full = path.join(dir, entry.name)
          if (entry.isDirectory()) stack.push(full)
          else if (entry.name === artifact) return full
        }
      }
    }
    return null
  }

  const verifyChecksum = (zipPath) => {
    const checksumsPath = path.join(electronDir, 'checksums.json')
    if (!fs.existsSync(checksumsPath)) return
    const checksums = JSON.parse(fs.readFileSync(checksumsPath, 'utf8'))
    const expected = checksums[artifact]
    if (!expected) return
    const actual = createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex')
    if (actual !== String(expected).toLowerCase()) {
      throw new Error(`Electron 压缩包校验和不匹配：${artifact}`)
    }
  }

  const extractZip = (zipPath) => {
    fs.rmSync(distDir, { recursive: true, force: true })
    fs.mkdirSync(distDir, { recursive: true })
    if (platform === 'win32') {
      execFileSync(
        path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'),
        ['-xf', zipPath, '-C', distDir],
        { stdio: 'inherit' }
      )
    } else {
      execFileSync('unzip', ['-q', '-o', zipPath, '-d', distDir], { stdio: 'inherit' })
    }
    const typeDef = path.join(distDir, 'electron.d.ts')
    if (fs.existsSync(typeDef)) fs.renameSync(typeDef, path.join(electronDir, 'electron.d.ts'))
    fs.writeFileSync(pathFile, binaryName)
  }

  let zipPath = findCachedZip()
  let downloaded = null
  if (!zipPath) {
    const url = `https://github.com/electron/electron/releases/download/v${version}/${artifact}`
    console.log(`正在下载 Electron ${version} 运行时：${url}`)
    const response = await fetch(url, { redirect: 'follow' })
    if (!response.ok) throw new Error(`下载 Electron 失败：HTTP ${response.status}`)
    downloaded = path.join(os.tmpdir(), `collecthub-${artifact}`)
    fs.writeFileSync(downloaded, Buffer.from(await response.arrayBuffer()))
    zipPath = downloaded
  }

  verifyChecksum(zipPath)
  extractZip(zipPath)
  if (downloaded) fs.rmSync(downloaded, { force: true })
  console.log(`Electron ${version} 运行环境已从本地压缩包恢复。`)
}

if (!fs.existsSync(binaryPath)) {
  console.error(`Electron 运行环境仍不完整：缺少 ${binaryPath}`)
  process.exit(1)
}
