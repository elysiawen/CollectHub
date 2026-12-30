import { describe, expect, it } from 'vitest'
import type { DownloadContentPreferences } from '../../src/shared/preferences'
import { AppError } from '../../src/main/errors'
import { PixivAdapter } from '../../src/main/platforms/pixiv/adapter'
import {
  buildPixivDownloadPlan,
  buildPixivMedia,
  decodePixivTagFolderId,
  encodePixivCursor,
  encodePixivTagFolderId,
  normalizePixivUrl,
  parsePixivAjaxResponse,
  parsePixivBookmarkTags,
  parsePixivBookmarksPage,
  parsePixivCommentReplies,
  parsePixivCommentRoots,
  parsePixivCursor,
  parsePixivDate,
  parsePixivIdentity,
  parsePixivIllust
} from '../../src/main/platforms/pixiv/parse'

const prefs: DownloadContentPreferences = {
  video: true,
  images: true,
  liveVideos: true,
  music: true,
  cover: true
}

const detailEnvelope = {
  error: false,
  message: '',
  body: {
    illustId: '123456',
    illustTitle: '测试插画',
    description: '<p>简介</p>',
    illustType: 0,
    createDate: '2024-05-01T12:00:00+09:00',
    userId: '30612000',
    userName: '測試画师',
    width: 1200,
    height: 1600,
    pageCount: 2,
    bookmarkCount: 42,
    likeCount: 7,
    commentCount: 3,
    isBookmarked: true,
    bookmarkData: { id: '987654' },
    urls: {
      original: 'http://i.pximg.net/img-original/img/2024/05/01/12/00/00/123456_p0.png',
      regular: 'https://i.pximg.net/img-master/img/2024/05/01/12/00/00/123456_p0_master1200.jpg'
    },
    tags: {
      tags: [{ tag: '原创' }, { tag: '测试' }]
    }
  }
}

const pagesEnvelope = {
  error: false,
  message: '',
  body: [
    {
      width: 1200,
      height: 1600,
      urls: {
        original: 'https://i.pximg.net/img-original/img/2024/05/01/12/00/00/123456_p0.png'
      }
    },
    {
      width: 1200,
      height: 1600,
      urls: {
        original: 'https://i.pximg.net/img-original/img/2024/05/01/12/00/00/123456_p1.png'
      }
    }
  ]
}

describe('pixiv parse', () => {
  it('normalizes pixiv URLs and dates', () => {
    expect(normalizePixivUrl('http://i.pximg.net/img/a.png')).toBe(
      'https://i.pximg.net/img/a.png'
    )
    expect(normalizePixivUrl('https://evil.example.com/a.png')).toBeNull()
    expect(parsePixivDate('2024-05-01T12:00:00+09:00')).toBe(1714532400)
    expect(parsePixivDate('2024-05-01 12:00')).toBe(1714532400)
    expect(parsePixivDate('bad')).toBe(0)
  })

  it('parses bookmark list works and totals', () => {
    const page = parsePixivBookmarksPage({
      error: false,
      message: '',
      body: {
        total: 100,
        works: [
          {
            id: '123456',
            title: '作品一',
            illustType: 0,
            createDate: '2024-05-01T12:00:00+09:00',
            userId: '30612000',
            userName: '画师',
            url: 'https://i.pximg.net/c/540x540/img-master/123456_p0.jpg',
            pageCount: 2
          },
          {
            id: 'bad-id',
            title: '坏数据'
          }
        ]
      }
    })
    expect(page.total).toBe(100)
    expect(page.received).toBe(2)
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      platform: 'pixiv',
      id: '123456',
      title: '作品一',
      author: '画师',
      authorId: '30612000',
      authorSecUid: '30612000',
      mediaType: 'gallery',
      publishedAt: 1714532400
    })
  })

  it('encodes and decodes bookmark cursors and tag folder ids', () => {
    const encoded = encodePixivCursor({
      showOffset: 30,
      hideOffset: 60,
      showTotal: 80,
      hideTotal: 90
    })
    expect(parsePixivCursor('0')).toEqual({
      showOffset: 0,
      hideOffset: 0,
      showTotal: null,
      hideTotal: null
    })
    expect(parsePixivCursor(encoded)).toEqual({
      showOffset: 30,
      hideOffset: 60,
      showTotal: 80,
      hideTotal: 90
    })
    expect(() => parsePixivCursor('bad')).toThrow(AppError)

    const id = encodePixivTagFolderId('原创 插画')
    expect(id).toMatch(/^tag_[A-Za-z0-9_-]+$/)
    expect(decodePixivTagFolderId(id)).toBe('原创 插画')
    expect(decodePixivTagFolderId('123')).toBeNull()
  })

  it('parses bookmark tags into folders merging public and private counts', () => {
    const folders = parsePixivBookmarkTags({
      error: false,
      message: '',
      body: {
        public: [
          { tag: '原创', cnt: 3 },
          { tag: '', cnt: 1 }
        ],
        private: [{ tag: '原创', cnt: 2 }]
      }
    })
    expect(folders).toHaveLength(1)
    expect(folders[0]).toMatchObject({ title: '原创', remoteCount: 5, coverUrl: null })
  })

  it('parses illustration details and builds media and download plan', () => {
    const illust = parsePixivIllust(detailEnvelope, pagesEnvelope, null, '123456')
    expect(illust.title).toBe('测试插画')
    expect(illust.tags).toEqual(['原创', '测试'])
    expect(illust.stats).toEqual({
      likeCount: 7,
      commentCount: 3,
      collectCount: 42,
      shareCount: 0
    })
    expect(illust.bookmarked).toBe(true)
    expect(illust.bookmarkId).toBe('987654')
    expect(illust.pages).toHaveLength(2)
    expect(illust.pages[0]?.url).toBe(
      'https://i.pximg.net/img-original/img/2024/05/01/12/00/00/123456_p0.png'
    )
    expect(illust.coverUrl).toBe(
      'https://i.pximg.net/img-master/img/2024/05/01/12/00/00/123456_p0_master1200.jpg'
    )

    const media = buildPixivMedia(illust)
    expect(media.videos).toEqual([])
    expect(media.images).toHaveLength(2)
    expect(media.stats?.collectCount).toBe(42)

    const plan = buildPixivDownloadPlan(illust, '123456', prefs)
    expect(plan.platform).toBe('pixiv')
    expect(plan.meta.dirPath).toBe('pixiv/30612000/123456')
    expect(plan.files.map((file) => `${file.kind}:${file.baseName}.${file.defaultExt}`)).toEqual([
      'image:image_01.png',
      'image:image_02.png'
    ])
    expect(plan.files[0]?.url).toContain('/img-original/')
  })

  it('parses only valid Pixiv bookmark ids', () => {
    const missing = parsePixivIllust(
      {
        ...detailEnvelope,
        body: { ...detailEnvelope.body, bookmarkData: {} }
      },
      pagesEnvelope,
      null,
      '123456'
    )
    expect(missing.bookmarkId).toBeNull()
    expect(missing.bookmarked).toBe(true)

    const invalid = parsePixivIllust(
      {
        ...detailEnvelope,
        body: { ...detailEnvelope.body, bookmarkData: { id: 'bad-id' } }
      },
      pagesEnvelope,
      null,
      '123456'
    )
    expect(invalid.bookmarkId).toBeNull()
    expect(invalid.bookmarked).toBe(true)

    const zero = parsePixivIllust(
      {
        ...detailEnvelope,
        body: {
          ...detailEnvelope.body,
          isBookmarked: undefined,
          bookmarkData: { id: '0' }
        }
      },
      pagesEnvelope,
      null,
      '123456'
    )
    expect(zero.bookmarkId).toBeNull()
    expect(zero.bookmarked).toBeNull()

    const numeric = parsePixivIllust(
      {
        ...detailEnvelope,
        body: { ...detailEnvelope.body, bookmarkData: { id: 987654 } }
      },
      pagesEnvelope,
      null,
      '123456'
    )
    expect(numeric.bookmarkId).toBe('987654')
  })

  it('does not download a separate cover for gallery works', () => {
    const illust = parsePixivIllust(detailEnvelope, pagesEnvelope, null, '123456')
    expect(() =>
      buildPixivDownloadPlan(illust, '123456', {
        ...prefs,
        images: false,
        cover: true
      })
    ).toThrow('没有可下载的文件')
    expect(() =>
      buildPixivDownloadPlan(illust, '123456', { ...prefs, images: false, cover: false })
    ).toThrow('没有可下载的文件')
  })

  it('builds ugoira download plan with original zip', () => {
    const illust = parsePixivIllust(
      {
        error: false,
        message: '',
        body: {
          ...detailEnvelope.body,
          illustId: '654321',
          illustType: 2,
          pageCount: 1,
          urls: {
            original: 'https://i.pximg.net/img-zip-ugoira/img/654321_ugoira0.png',
            regular: 'https://i.pximg.net/img-master/img/654321_p0_master1200.jpg'
          }
        }
      },
      null,
      {
        error: false,
        message: '',
        body: {
          src: 'https://i.pximg.net/img-zip-ugoira/img/654321_ugoira1920x1080.zip',
          originalSrc: 'https://i.pximg.net/img-zip-ugoira/img/654321_ugoira1920x1080.zip',
          mime_type: 'image/gif',
          frames: [{ file: '000000.jpg', delay: 100 }]
        }
      },
      '654321'
    )
    expect(illust.ugoira?.frames).toBe(1)
    expect(illust.pages).toEqual([])
    const plan = buildPixivDownloadPlan(illust, '654321', prefs)
    expect(plan.files.some((file) => file.kind === 'archive' && file.defaultExt === 'zip')).toBe(
      true
    )
    expect(plan.files.find((file) => file.kind === 'archive')?.url).toContain('_ugoira1920x1080.zip')
  })

  it('parses identity and maps auth failures', () => {
    expect(
      parsePixivIdentity({
        loggedIn: true,
        userId: '12345',
        nickname: '测试',
        avatar: 'https://i.pximg.net/user-profile/test.jpg'
      })
    ).toEqual({
      remoteId: '12345',
      nickname: '测试',
      avatarUrl: 'https://i.pximg.net/user-profile/test.jpg'
    })
    expect(() => parsePixivIdentity({ loggedIn: false })).toThrow(AppError)
  })

  it('parses root comments and replies', () => {
    const root = parsePixivCommentRoots(
      {
        error: false,
        message: '',
        body: {
          comments: [
            {
              id: '241121846',
              comment: '很好看',
              userId: '26891935',
              userName: 'まゆ',
              img: 'https://i.pximg.net/user-profile/a.png',
              commentDate: '2024-05-01 12:00',
              hasReplies: true
            }
          ],
          hasNext: true
        }
      },
      '123456',
      0,
      20
    )
    expect(root.items).toHaveLength(1)
    expect(root.items[0]).toMatchObject({
      id: '241121846',
      text: '很好看',
      author: 'まゆ',
      likes: 0,
      replies: null
    })
    expect(root.items[0]?.publishedAt).toBe(1714532400)
    expect(root.nextCursor).toBe('20')

    const replies = parsePixivCommentReplies(
      {
        error: false,
        message: '',
        body: {
          comments: [{ id: '2', comment: '回复', userName: 'A', commentDate: '2024-05-01 12:01' }],
          hasNext: false
        }
      },
      1
    )
    expect(replies.items).toHaveLength(1)
    expect(replies.nextCursor).toBeNull()
  })
})

describe('PixivAdapter comment replies', () => {
  it('stops paging when Pixiv returns an empty reply list', () => {
    const json = { error: false, body: { comments: [], hasNext: true } }
    expect(parsePixivCommentReplies(json, 2)).toEqual({ items: [], nextCursor: null })
  })

  it('starts replies at page one and follows the returned cursor', async () => {
    const paths: string[] = []
    const engine = {
      fetchAjax: async (_accountId: string, path: string) => {
        paths.push(path)
        const body = {
          comments: [{ id: String(paths.length), comment: '回复' }],
          hasNext: paths.length === 1
        }
        return { status: 200, url: '', json: { error: false, body }, text: '' }
      }
    } as unknown as ConstructorParameters<typeof PixivAdapter>[0]
    const adapter = new PixivAdapter(engine)
    const commentId = '241121846'
    const first = await adapter.fetchComments('account', '123456', { commentId, cursor: '0' })
    expect(first.nextCursor).toBe('2')
    const second = await adapter.fetchComments('account', '123456', {
      commentId,
      cursor: first.nextCursor!
    })
    expect(second.nextCursor).toBeNull()
    expect(paths).toEqual([
      '/ajax/illusts/comments/replies?comment_id=241121846&page=1&lang=zh',
      '/ajax/illusts/comments/replies?comment_id=241121846&page=2&lang=zh'
    ])
  })

  it.each([
    ['不正确的请求。', 'API_REJECTED'],
    ['无法找到您请求的页面。', 'WORK_UNAVAILABLE'],
    ['403 Forbidden', 'API_REJECTED'],
    ['请先登录', 'AUTH_REQUIRED'],
    ['未登录', 'AUTH_REQUIRED']
  ])('classifies Pixiv reply errors for %s', (message, code) => {
    expect(() => parsePixivCommentReplies({ error: true, message, body: [] }, 1)).toThrow(
      expect.objectContaining({ code })
    )
  })
})

describe('Pixiv AJAX errors', () => {
  it.each([
    [429, 'Too Many Requests', 'UPSTREAM_RISK_CONTROL'],
    [404, 'Not Found', 'API_REJECTED'],
    [403, 'Forbidden', 'API_REJECTED'],
    [403, '<html>captcha</html>', 'VERIFICATION_REQUIRED'],
    [403, JSON.stringify({ error: true, message: '未登录' }), 'AUTH_REQUIRED'],
    [401, 'Unauthorized', 'AUTH_REQUIRED'],
    [200, '<html>error</html>', 'INVALID_RESPONSE']
  ] as const)('classifies HTTP %i with %s', (status, body, code) => {
    expect(() => parsePixivAjaxResponse(status, 'https://www.pixiv.net/ajax/illusts/comments/replies', body))
      .toThrow(expect.objectContaining({ code }))
  })

  it('recognizes redirects to the Pixiv login page', () => {
    expect(() => parsePixivAjaxResponse(200, 'https://accounts.pixiv.net/login?lang=zh', '<html>'))
      .toThrow(expect.objectContaining({ code: 'AUTH_REQUIRED' }))
  })
})

describe('PixivAdapter media auth hints', () => {
  const restrictedDetail = {
    illustId: '138401441',
    illustType: 0,
    illustTitle: '受限作品',
    createDate: '2025-12-09T03:48:00+00:00',
    userId: '98558903',
    userName: '作者',
    urls: { original: null, regular: null, small: null, thumb: null },
    pageCount: 11,
    tags: []
  }

  function createAdapter(readIdentity: () => Promise<unknown>) {
    const engine = {
      fetchAjax: async (_accountId: string, path: string) => {
        if (path.includes('/pages')) {
          return { status: 404, url: '', json: { error: true, message: '', body: [] }, text: '' }
        }
        return {
          status: 200,
          url: '',
          json: { error: false, message: '', body: restrictedDetail },
          text: ''
        }
      },
      readIdentity
    } as unknown as ConstructorParameters<typeof PixivAdapter>[0]
    return new PixivAdapter(engine)
  }

  it('reports an expired login when the image URLs are empty', async () => {
    const adapter = createAdapter(async () => {
      throw new AppError('AUTH_REQUIRED', '尚未取得 Pixiv 登录身份。')
    })
    await expect(adapter.fetchMedia('account', '138401441')).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
      message: 'Pixiv 登录状态已失效，请打开 Pixiv 窗口重新登录。'
    })
  })

  it('explains restricted works when the login is still valid', async () => {
    const adapter = createAdapter(async () => ({ loggedIn: true, userId: '1' }))
    await expect(adapter.fetchMedia('account', '138401441')).rejects.toMatchObject({
      code: 'WORK_UNAVAILABLE'
    })
  })
})

describe('PixivAdapter unfavorite', () => {
  function createAdapter(detailBody: Record<string, unknown>, deleteResponse?: unknown) {
    const calls: Array<{
      accountId: string
      path: string
      options: unknown
    }> = []
    const engine = {
      fetchAjax: async (accountId: string, path: string, options: unknown = {}) => {
        calls.push({ accountId, path, options })
        if (path.startsWith('/ajax/illust/')) {
          return {
            status: 200,
            url: '',
            json: { error: false, message: '', body: detailBody },
            text: ''
          }
        }
        if (path === '/ajax/illusts/bookmarks/delete') {
          return {
            status: 200,
            url: '',
            json: deleteResponse ?? { error: false, message: '', body: [] },
            text: ''
          }
        }
        throw new Error(`unexpected Pixiv path: ${path}`)
      }
    } as unknown as ConstructorParameters<typeof PixivAdapter>[0]
    return { adapter: new PixivAdapter(engine), calls }
  }

  it('deletes a bookmark with the bookmark id returned by the detail endpoint', async () => {
    const { adapter, calls } = createAdapter(detailEnvelope.body)

    await expect(adapter.unfavorite('account', '123456')).resolves.toEqual({ changed: true })
    expect(calls).toEqual([
      {
        accountId: 'account',
        path: '/ajax/illust/123456?full=1&lang=zh',
        options: {}
      },
      {
        accountId: 'account',
        path: '/ajax/illusts/bookmarks/delete',
        options: {
          method: 'POST',
          form: { bookmark_id: '987654' }
        }
      }
    ])
  })

  it('does not send a write when the work is not bookmarked', async () => {
    const { adapter, calls } = createAdapter({
      ...detailEnvelope.body,
      isBookmarked: false,
      bookmarkData: {}
    })

    await expect(adapter.unfavorite('account', '123456')).resolves.toEqual({ changed: false })
    expect(calls.map((call) => call.path)).toEqual(['/ajax/illust/123456?full=1&lang=zh'])
  })

  it('rejects unknown bookmark state and missing bookmark ids', async () => {
    const unknown = createAdapter({
      ...detailEnvelope.body,
      isBookmarked: null,
      bookmarkData: {}
    })
    await expect(unknown.adapter.unfavorite('account', '123456')).rejects.toMatchObject({
      code: 'INVALID_RESPONSE'
    })
    expect(unknown.calls.map((call) => call.path)).toEqual(['/ajax/illust/123456?full=1&lang=zh'])

    const missingId = createAdapter({
      ...detailEnvelope.body,
      bookmarkData: {}
    })
    await expect(missingId.adapter.unfavorite('account', '123456')).rejects.toMatchObject({
      code: 'INVALID_RESPONSE'
    })
    expect(missingId.calls.map((call) => call.path)).toEqual([
      '/ajax/illust/123456?full=1&lang=zh'
    ])
  })

  it('surfaces a Pixiv rejection from the delete endpoint', async () => {
    const { adapter } = createAdapter(detailEnvelope.body, {
      error: true,
      message: 'unexpected rejection',
      body: []
    })

    await expect(adapter.unfavorite('account', '123456')).rejects.toMatchObject({
      code: 'API_REJECTED'
    })
  })
})
