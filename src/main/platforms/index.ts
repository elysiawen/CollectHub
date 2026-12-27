import type { PlatformAdapter } from './types'

const adapters = new Map<string, PlatformAdapter>()

export function registerAdapter(adapter: PlatformAdapter): void {
  adapters.set(adapter.id, adapter)
}

export function getAdapter(platform: string): PlatformAdapter {
  const adapter = adapters.get(platform)
  if (!adapter) throw new Error(`未注册的平台：${platform}`)
  return adapter
}

export function adaptersList(): PlatformAdapter[] {
  return [...adapters.values()]
}
