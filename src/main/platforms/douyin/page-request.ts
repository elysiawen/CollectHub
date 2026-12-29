export type Operation =
  | 'self'
  | 'profile'
  | 'likes'
  | 'detail'
  | 'favorites'
  | 'folders'
  | 'folderItems'
  | 'comments'
  | 'commentReplies'
  | 'unlike'
  | 'favoriteRemove'

export interface PageRequest {
  id: string
  operation: Operation
  parameters: Record<string, string>
  timeout: number
}

// This function is serialized and executed in the MAIN world of the actual Douyin page.
// It must not capture imports, Node objects, IPC, or application services.
async function requestInPage(request: PageRequest) {
  const paths: Record<string, string> = {
    self: '/aweme/v1/web/user/profile/self/',
    profile: '/aweme/v1/web/user/profile/other/',
    likes: '/aweme/v1/web/aweme/favorite/',
    detail: '/aweme/v1/web/aweme/detail/',
    comments: '/aweme/v1/web/comment/list/',
    commentReplies: '/aweme/v1/web/comment/list/reply/',
    favorites: '/aweme/v1/web/aweme/listcollection/',
    folders: '/aweme/v1/web/collects/list/',
    folderItems: '/aweme/v1/web/collects/video/list/',
    unlike: '/aweme/v1/web/commit/item/digg/',
    favoriteRemove: '/aweme/v1/web/aweme/collect/'
  }
  const scope = globalThis as typeof globalThis & { __collecthubRequests?: Map<string, AbortController> }
  const controllers = (scope.__collecthubRequests ??= new Map())
  const controller = new AbortController()
  controllers.set(request.id, controller)
  const timer = setTimeout(() => controller.abort(), request.timeout)
  const digg = request.operation === 'unlike'
  const form =
    digg || request.operation === 'favorites' || request.operation === 'favoriteRemove'
  const params = new URLSearchParams({
    device_platform: 'webapp',
    aid: '6383',
    channel: 'channel_pc_web',
    version_code: '290100',
    version_name: '29.1.0',
    update_version_code: '170400',
    cookie_enabled: 'true',
    platform: 'PC',
    ...(form ? {} : request.parameters)
  })
  const collection = ['favorites', 'folders', 'folderItems'].includes(request.operation)
  const commentRead = request.operation === 'comments' || request.operation === 'commentReplies'
  const referrer = collection
    ? 'https://www.douyin.com/user/self?from_tab_name=main&showTab=favorite_collection'
    : commentRead
      ? 'https://www.douyin.com/video/' + (request.parameters.aweme_id ?? request.parameters.item_id)
      : undefined
  if (collection || commentRead) {
    if (request.operation !== 'favorites' && !params.has('count')) params.set('count', '20')
    params.set('pc_client_type', '1')
    // Values describe this Chromium session; never copy another client's fingerprint.
    if (typeof navigator !== 'undefined') {
      params.set('browser_language', navigator.language)
      params.set('browser_platform', navigator.platform)
      params.set('browser_online', String(navigator.onLine))
      if (navigator.hardwareConcurrency) params.set('cpu_core_num', String(navigator.hardwareConcurrency))
      const chrome = navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1]
      if (chrome) {
        params.set('browser_name', 'Chrome')
        params.set('browser_version', chrome)
        params.set('engine_name', 'Blink')
        params.set('engine_version', chrome)
      }
      const os = /Windows/.test(navigator.userAgent)
        ? 'Windows'
        : /Macintosh/.test(navigator.userAgent)
          ? 'Mac OS'
          : /Linux/.test(navigator.userAgent)
            ? 'Linux'
            : ''
      if (os) {
        params.set('os_name', os)
        if (request.operation === 'favorites') params.set('pc_libra_divert', os)
      }
    }
    if (typeof screen !== 'undefined') {
      params.set('screen_width', String(screen.width))
      params.set('screen_height', String(screen.height))
    }
    if (request.operation === 'favorites') params.set('publish_video_strategy_type', '2')
  }
  try {
    // Match the original page-SDK request: use only the current page's token,
    // never a fabricated or persisted signing value.
    if (
      request.operation === 'likes' ||
      request.operation === 'profile' ||
      collection ||
      commentRead
    ) {
      try {
        const token = document.cookie.match(/(?:^|;\s*)msToken=([^;]+)/)?.[1]
        if (token) {
          try {
            params.set('msToken', decodeURIComponent(token))
          } catch {
            params.set('msToken', token)
          }
        }
      } catch {
        /* The page SDK can supply its own token when the cookie is unavailable. */
      }
    }
    const response = await fetch('https://www.douyin.com' + paths[request.operation] + '?' + params, {
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
      ...(referrer ? { referrer } : {}),
      method: form ? 'POST' : 'GET',
      headers: {
        accept: 'application/json, text/plain, */*',
        ...(request.operation === 'favorites' ? { 'x-secsdk-csrf-token': 'DOWNGRADE' } : {}),
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' } : {})
      },
      body: digg
        ? new URLSearchParams({
            aweme_id: request.parameters.aweme_id ?? '',
            item_type: '0',
            type: '0'
          }).toString()
        : request.operation === 'favoriteRemove'
          ? new URLSearchParams({
              aweme_id: request.parameters.aweme_id ?? '',
              action: '0',
              aweme_type: request.parameters.aweme_type ?? '0'
            }).toString()
          : form
            ? new URLSearchParams({
                cursor: request.parameters.cursor ?? '0',
                count: request.parameters.count ?? '20'
              }).toString()
            : undefined
    })
    const length = Number(response.headers.get('content-length') ?? 0)
    if (length > 16 * 1024 * 1024) return { id: request.id, error: 'TOO_LARGE' }
    return { id: request.id, status: response.status, body: await response.text() }
  } catch {
    return { id: request.id, error: controller.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR' }
  } finally {
    clearTimeout(timer)
    controllers.delete(request.id)
  }
}

export function serializeForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export function buildPageScript(request: PageRequest): string {
  return `(${requestInPage.toString()})(${serializeForScript(request)})`
}
