import { describe, expect, it, vi } from 'vitest'
import type { DownloadContentPreferences } from '../../src/shared/preferences'
import { AppError } from '../../src/main/errors'
import { XhsAdapter } from '../../src/main/platforms/xhs/adapter'
import { XhsEngine } from '../../src/main/platforms/xhs/engine'
import {
  buildXhsDownloadPlan,
  buildXhsMedia,
  findXhsSearchToken,
  normalizeXhsUrl,
  parseXhsCommentPage,
  parseXhsCommentReplies,
  parseXhsIdentity,
  parseXhsListPage,
  parseXhsNoteHtml,
  parseXhsSnapshot,
  parseXhsWriteResult,
  pickXhsVideo,
  xhsImageToken,
  xhsTimeFromNoteId
} from '../../src/main/platforms/xhs/parse'

vi.mock('electron', () => ({ BrowserWindow: vi.fn(), session: {} }))

const prefs: DownloadContentPreferences = {
  video: true,
  images: true,
  liveVideos: true,
  music: true,
  cover: true
}

const noteFixture = {
  noteId: '6a9f840600000000260196aa',
  title: '测试视频',
  desc: '描述',
  type: 'video',
  time: 1735689600000,
  user: {
    userId: '6396cb1b0000000026007d94',
    nickname: 'Sakura.小文',
    avatar: 'http://sns-avatar-qc.xhscdn.com/avatar/demo.jpg'
  },
  interactInfo: { liked: true, collected: false, likedCount: 12, collectedCount: 3, commentCount: 4, shareCount: 2 },
  tagList: [{ name: '旅行' }, { name: '摄影' }],
  xsecToken: 'ABRJ-token',
  imageList: [
    {
      fileId: 'cover-file-id',
      urlDefault: 'http://sns-webpic-qc.xhscdn.com/202501/notes_pre_post/cover-default!nd_dft',
      urlPre: 'https://sns-webpic-qc.xhscdn.com/202501/notes_pre_post/cover-pre!nd_dft',
      width: 1080,
      height: 1440,
      livePhoto: false
    }
  ],
  video: {
    media: {
      stream: {
        EF4: [
          {
            width: 1280,
            height: 720,
            videoBitrate: 1500,
            size: 1000,
            format: 'mp4',
            masterUrl: 'http://sns-video-bd.xhscdn.com/720-master.mp4',
            backupUrls: ['http://sns-video-bd.xhscdn.com/720.mp4']
          }
        ],
        EF5: [
          {
            width: 1920,
            height: 1080,
            videoBitrate: 3500,
            size: 3000,
            format: 'fmp4',
            backupUrls: ['https://sns-video-bd.xhscdn.com/1080.mp4'],
            masterUrl: 'https://sns-video-bd.xhscdn.com/1080-master.mp4'
          }
        ]
      }
    }
  }
}

function htmlWithState(state: unknown): string {
  return `<html><body><script>window.__INITIAL_STATE__=${JSON.stringify(state)}</script></body></html>`
}

function expectCode(fn: () => unknown, code: string): void {
  let thrown: unknown
  try {
    fn()
  } catch (error) {
    thrown = error
  }
  expect(thrown).toMatchObject({ code })
}

describe('xhs parse', () => {
  it('normalizes media urls and extracts image tokens', () => {
    expect(normalizeXhsUrl('http://sns-img-bd.xhscdn.com/abc')).toBe('https://sns-img-bd.xhscdn.com/abc')
    expect(normalizeXhsUrl('https://evil.example.com/a.jpg')).toBeNull()
    expect(
      xhsImageToken('https://sns-webpic-qc.xhscdn.com/202501/notes_pre_post/token123!nd_dft')
    ).toBe('token123')
  })

  it('parses identity payloads from the page state', () => {
    expect(
      parseXhsIdentity({ loggedIn: true, userId: '6396cb1b0000000026007d94', nickname: 'Sakura.小文', imageb: 'http://sns-avatar-qc.xhscdn.com/a.jpg' })
    ).toEqual({
      remoteId: '6396cb1b0000000026007d94',
      nickname: 'Sakura.小文',
      avatarUrl: 'https://sns-avatar-qc.xhscdn.com/a.jpg'
    })
    expect(() => parseXhsIdentity({ loggedIn: false })).toThrow(AppError)
  })

  it('parses note html with initial state containing new Map / undefined', () => {
    const html = `<html><script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"${noteFixture.noteId}":{"note":${JSON.stringify(noteFixture)}}},"map":new Map([]),"undef":undefined},"user":{"loggedIn":true}}</script></html>`
    const parsed = parseXhsNoteHtml(html, noteFixture.noteId)
    expect(parsed.loggedIn).toBe(true)
    expect(parsed.note?.id).toBe(noteFixture.noteId)
    expect(parsed.note?.title).toBe('测试视频')
    expect(parsed.note?.mediaType).toBe('video')
    expect(parsed.note?.publishedAt).toBe(1735689600)
    expect(parsed.note?.xsecToken).toBe('ABRJ-token')
    expect(parsed.note?.tags).toEqual(['旅行', '摄影'])
    expect(parsed.note?.streams).toHaveLength(2)
    expect(parsed.note?.images[0]?.originalUrl).toBe('https://sns-img-bd.xhscdn.com/cover-file-id')
    expect(parsed.note?.images[0]?.exportUrl).toBe(
      'https://ci.xiaohongshu.com/cover-file-id?imageView2/format/jpeg'
    )
  })

  it('prefers originVideoKey and otherwise picks the highest stream', () => {
    const html = htmlWithState({
      note: { noteDetailMap: { [noteFixture.noteId]: { note: noteFixture } } },
      user: { loggedIn: true }
    })
    const note = parseXhsNoteHtml(html, noteFixture.noteId).note!
    expect(pickXhsVideo(note)?.url).toBe('https://sns-video-bd.xhscdn.com/1080.mp4')
    expect(pickXhsVideo(note)?.height).toBe(1080)

    const withOrigin = parseXhsNoteHtml(
      htmlWithState({
        note: {
          noteDetailMap: {
            [noteFixture.noteId]: {
              note: {
                ...noteFixture,
                video: { ...noteFixture.video, consumer: { originVideoKey: 'origin/key.mp4' } }
              }
            }
          }
        },
        user: { loggedIn: true }
      }),
      noteFixture.noteId
    ).note!
    expect(pickXhsVideo(withOrigin)).toMatchObject({
      url: 'https://sns-video-bd.xhscdn.com/origin/key.mp4',
      original: true
    })
  })

  it('builds a download plan following XHS-Downloader quality rules', () => {
    const note = parseXhsNoteHtml(
      htmlWithState({
        note: { noteDetailMap: { [noteFixture.noteId]: { note: noteFixture } } },
        user: { loggedIn: true }
      }),
      noteFixture.noteId
    ).note!
    const plan = buildXhsDownloadPlan(note, noteFixture.noteId, prefs)
    expect(plan.platform).toBe('xhs')
    expect(plan.meta.dirPath).toBe(
      `xhs/6396cb1b0000000026007d94/${noteFixture.noteId}`
    )
    expect(plan.meta.video?.qualityLabel).toBe('1080p')
    const video = plan.files.find((file) => file.kind === 'video')
    expect(video?.url).toBe('https://sns-video-bd.xhscdn.com/1080.mp4')
    const cover = plan.files.find((file) => file.kind === 'cover')
    expect(cover?.url).toBe('https://sns-img-bd.xhscdn.com/cover-file-id')
    expect(buildXhsMedia(note).videos[0]).toBe('https://sns-video-bd.xhscdn.com/1080.mp4')
  })

  it('builds gallery images and live photo files', () => {
    const gallery = {
      noteId: '6a9f840600000000260196bb',
      title: '',
      desc: '图文说明',
      type: 'normal',
      time: 1735689600,
      user: { userId: '6396cb1b0000000026007d94', nickname: '作者' },
      interactInfo: { likedCount: 1, collectedCount: 2, commentCount: 3, shareCount: 4 },
      tagList: [],
      imageList: [
        {
          fileId: 'img-one',
          urlDefault: 'https://sns-webpic-qc.xhscdn.com/202501/notes_pre_post/img-one!nd',
          width: 1080,
          height: 1440,
          livePhoto: true,
          stream: {
            h264: [
              {
                masterUrl: 'http://sns-video-bd.xhscdn.com/live-one.mp4',
                backupUrls: []
              }
            ]
          }
        },
        {
          urlDefault: 'https://sns-webpic-qc.xhscdn.com/202501/notes_pre_post/img-two!nd',
          width: 800,
          height: 600
        }
      ]
    }
    const note = parseXhsNoteHtml(
      htmlWithState({
        note: { noteDetailMap: { [gallery.noteId]: { note: gallery } } },
        user: { loggedIn: true }
      }),
      gallery.noteId
    ).note!
    expect(note.mediaType).toBe('gallery')
    expect(note.isLive).toBe(true)
    expect(note.title).toBe('图文说明')
    const plan = buildXhsDownloadPlan(note, gallery.noteId, prefs)
    expect(plan.files.filter((file) => file.kind === 'image').map((file) => file.url)).toEqual([
      'https://sns-img-bd.xhscdn.com/img-one',
      'https://sns-img-bd.xhscdn.com/img-two'
    ])
    expect(plan.files.find((file) => file.kind === 'live')?.url).toBe(
      'https://sns-video-bd.xhscdn.com/live-one.mp4'
    )
    expect(plan.files.some((file) => file.kind === 'cover')).toBe(false)
    expect(buildXhsMedia(note).images.map((image) => image.url)).toEqual([
      'https://ci.xiaohongshu.com/img-one?imageView2/format/jpeg',
      'https://ci.xiaohongshu.com/img-two?imageView2/format/jpeg'
    ])
    expect(() =>
      buildXhsDownloadPlan(note, gallery.noteId, {
        ...prefs,
        images: false,
        liveVideos: false,
        cover: false
      })
    ).toThrow(AppError)
  })

  it('parses liked list pages and rejects stalled cursors', () => {
    const page = parseXhsListPage(
      {
        success: true,
        code: 0,
        data: {
          cursor: '6a9f840600000000260196aa',
          has_more: true,
          notes: [
            {
              note_id: '6a9f840600000000260196aa',
              display_title: '标题',
              type: 'video',
              xsec_token: 'token',
              cover: {
                url_default: 'http://sns-webpic-qc.xhscdn.com/202501/notes_pre_post/cover!nd'
              },
              user: { nickname: '作者', avatar: 'https://sns-avatar-qc.xhscdn.com/a.jpg', user_id: '6396cb1b0000000026007d94' },
              interact_info: { liked: true, liked_count: 5 }
            }
          ]
        }
      },
      'likes',
      '0'
    )
    expect(page.hasMore).toBe(true)
    expect(page.cursor).toBe('6a9f840600000000260196aa')
    expect(page.items[0]).toMatchObject({
      platform: 'xhs',
      id: '6a9f840600000000260196aa',
      title: '标题',
      author: '作者',
      authorId: '6396cb1b0000000026007d94',
      mediaType: 'video',
      publishedAt: 1788838918,
      xsecToken: 'token',
      coverUrl: 'https://sns-webpic-qc.xhscdn.com/202501/notes_pre_post/cover!nd'
    })
    expect(() =>
      parseXhsListPage(
        {
          success: true,
          code: 0,
          data: {
            cursor: 'same-cursor',
            has_more: true,
            notes: [{ note_id: '6a9f840600000000260196aa', display_title: 'x', type: 'normal' }]
          }
        },
        'likes',
        'same-cursor'
      )
    ).toThrow(/没有推进/)
    expect(() =>
      parseXhsListPage({ success: false, code: -100, msg: '请先登录' }, 'likes', '0')
    ).toThrow(AppError)
  })

  it('finds a search token by exact note id', () => {
    expect(
      findXhsSearchToken(
        {
          entries: [
            { id: 'other-note', token: 'other-token' },
            { id: '6a9f840600000000260196aa', token: 'search-token' }
          ]
        },
        '6a9f840600000000260196aa'
      )
    ).toBe('search-token')
    expect(
      findXhsSearchToken(
        {
          success: true,
          code: 0,
          data: {
            items: [
              {
                id: '6a9f840600000000260196aa',
                xsec_token: 'api-search-token',
                note_card: { display_title: '测试视频' }
              }
            ]
          }
        },
        '6a9f840600000000260196aa'
      )
    ).toBe('api-search-token')
    expect(findXhsSearchToken({ entries: [] }, '6a9f840600000000260196aa')).toBeNull()
  })

  it('parses SSR profile snapshots and uses last note id as next cursor', () => {
    const page = parseXhsSnapshot({
      entries: [
        {
          id: '6b1e59d40000000029011704',
          note: {
            noteId: '6b1e59d40000000029011704',
            displayTitle: '第一条',
            type: 'normal',
            xsecToken: 'ABEx-token',
            cover: {
              urlDefault: 'http://sns-webpic-qc.xhscdn.com/202612/notes_pre_post/cover-one!n',
              urlPre: 'http://sns-webpic-qc.xhscdn.com/202612/notes_pre_post/cover-one-pre!n',
              width: 100,
              height: 100,
              infoList: []
            },
            user: { nickname: '作者甲', avatar: 'https://sns-avatar-qc.xhscdn.com/a.jpg', userId: 'author-1' },
            interactInfo: { liked: true, likedCount: '12' }
          }
        },
        {
          id: '6b2b7183000000002802123a',
          note: {
            noteId: '6b2b7183000000002802123a',
            displayTitle: '第二条',
            type: 'video',
            cover: {
              urlDefault: 'http://sns-webpic-qc.xhscdn.com/202612/notes_pre_post/cover-two!n',
              infoList: [{ url: 'http://sns-webpic-qc.xhscdn.com/202612/notes_pre_post/cover-two-alt!n' }]
            },
            user: { nickname: '作者乙', userId: 'author-2' }
          }
        }
      ],
      cursor: 'whatever-server-cursor',
      hasMore: true
    })
    expect(page.hasMore).toBe(true)
    expect(page.cursor).toBe('6b2b7183000000002802123a')
    expect(page.items.map((item) => item.id)).toEqual([
      '6b1e59d40000000029011704',
      '6b2b7183000000002802123a'
    ])
    expect(xhsTimeFromNoteId('6b1e59d40000000029011704')).toBe(1797151188)
    expect(xhsTimeFromNoteId('not-a-note-id')).toBe(0)
    expect(page.items[0]).toMatchObject({
      platform: 'xhs',
      title: '第一条',
      author: '作者甲',
      authorId: 'author-1',
      mediaType: 'gallery',
      publishedAt: 1797151188,
      xsecToken: 'ABEx-token',
      coverUrl: 'https://sns-webpic-qc.xhscdn.com/202612/notes_pre_post/cover-one!n'
    })
    expect(page.items[1]?.mediaType).toBe('video')

    const finished = parseXhsSnapshot({
      entries: [
        {
          id: '6ad7105b00000000290180e9',
          note: {
            noteId: '6ad7105b00000000290180e9',
            displayTitle: '收藏',
            type: 'normal',
            user: { nickname: '作者丙', userId: 'author-3' }
          }
        }
      ],
      hasMore: false
    })
    expect(finished).toMatchObject({ hasMore: false, cursor: '0' })
    expect(finished.items).toHaveLength(1)
    expect(parseXhsSnapshot({ entries: [], hasMore: false })).toEqual({
      items: [],
      cursor: '0',
      hasMore: false
    })
  })

  it('parses comment pages', () => {
    const page = parseXhsCommentPage(
      {
        success: true,
        code: 0,
        data: {
          cursor: 'next-cursor',
          has_more: true,
          comments: [
            {
              id: 'comment-1',
              content: '好看[微笑R]',
              like_count: 7,
              create_time: 1735689600000,
              sub_comment_count: 2,
              ip_location: '上海',
              user_info: { nickname: '评论者', image: 'http://sns-avatar-qc.xhscdn.com/u.jpg' }
            }
          ]
        }
      },
      noteFixture.noteId,
      '0'
    )
    expect(page.nextCursor).toBe('next-cursor')
    expect(page.items[0]).toMatchObject({
      id: 'comment-1',
      text: '好看[微笑R]',
      author: '评论者',
      avatarUrl: 'https://sns-avatar-qc.xhscdn.com/u.jpg',
      publishedAt: 1735689600,
      likes: 7,
      replies: 2
    })
  })

  it('extracts embedded replies from comment pages', () => {
    const replies = parseXhsCommentReplies(
      {
        success: true,
        code: 0,
        data: {
          cursor: 'next-cursor',
          has_more: true,
          comments: [
            {
              id: 'comment-1',
              content: '一级评论',
              like_count: '10+',
              sub_comment_count: '5',
              sub_comment_cursor: 'next-replies',
              sub_comments: [
                {
                  id: 'reply-1',
                  content: '回复内容',
                  like_count: '10+',
                  user_info: {
                    nickname: '回复者',
                    image: 'http://sns-avatar-qc.xhscdn.com/u.jpg'
                  }
                }
              ]
            },
            { id: 'comment-2', content: '无回复', sub_comments: [] }
          ]
        }
      },
      noteFixture.noteId,
      'comment-1'
    )
    const items = replies?.items
    expect(items).toHaveLength(1)
    expect(items?.[0]).toMatchObject({
      id: 'reply-1',
      text: '回复内容',
      author: '回复者',
      avatarUrl: 'https://sns-avatar-qc.xhscdn.com/u.jpg',
      likes: 10,
      replies: 0
    })
    expect(replies?.nextCursor).toBe('next-replies')
  })

  it('validates write responses and maps auth errors', () => {
    expect(() => parseXhsWriteResult({ code: 0, success: true, data: null })).not.toThrow()
    expect(() => parseXhsWriteResult({ success: true })).not.toThrow()
    expectCode(
      () => parseXhsWriteResult({ code: -100, success: false, msg: '登录已过期' }),
      'AUTH_REQUIRED'
    )
    expectCode(
      () => parseXhsWriteResult({ code: 300011, success: false, msg: '操作频繁' }),
      'UPSTREAM_RISK_CONTROL'
    )
    expectCode(
      () => parseXhsWriteResult({ code: 1, success: false, msg: '操作失败' }),
      'API_REJECTED'
    )
  })
})

describe('xhs reply expansion', () => {
  const workId = noteFixture.noteId
  const commentId = 'parent'
  function capture(rootId: string, cursor: string, comments: object[], next = '') {
    const path = rootId ? '/api/sns/web/v2/comment/sub/page' : '/api/sns/web/v2/comment/page'
    const params = new URLSearchParams({ note_id: workId, root_comment_id: rootId, cursor })
    return {
      path,
      url: 'https://edith.xiaohongshu.com' + path + '?' + params,
      cursor,
      json: { success: true, data: { comments, has_more: !!next, cursor: next } }
    }
  }

  function createThread(count: number, pages: ReturnType<typeof capture>[]) {
    const parent = {
      id: commentId,
      sub_comment_count: String(count),
      sub_comment_cursor: 'preview',
      sub_comments: [{ id: 'a' }]
    }
    const captures = [
      capture('', '', [parent]),
      capture('other', 'preview', [{ id: 'wrong-thread' }])
    ]
    const click = vi.fn(() => {
      const next = pages.shift()
      if (!next) throw new Error('Unexpected expand click')
      captures.push(next)
      return 'clicked'
    })
    const engine = new XhsEngine(() => {}, () => null)
    const win = { isDestroyed: () => false }
    Object.assign(engine, {
      openSlotWindow: async (_state: unknown, slot: object) => {
        Object.assign(slot, { window: win, captures })
        return win
      },
      executeScript: click,
      delay: async () => {},
      armIdle: () => {}
    })
    const adapter = new XhsAdapter(engine)
    return { click, adapter }
  }

  it('expands one preview into three distinct replies and reuses the captured page', async () => {
    const { adapter, click } = createThread(3, [
      capture(commentId, 'preview', [{ id: 'a' }, { id: 'b' }, { id: 'c' }])
    ])
    const roots = await adapter.fetchComments('account', workId, { cursor: '0' })
    expect(roots.items[0]?.replies).toBe(3)
    expect(click).not.toHaveBeenCalled()
    const options = { commentId, cursor: '0' }
    const page = await adapter.fetchComments('account', workId, options)
    expect(page.items.map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(page.nextCursor).toBeNull()
    expect(await adapter.fetchComments('account', workId, options)).toEqual(page)
    expect(click).toHaveBeenCalledTimes(1)
  })

  it('follows the reply cursor separately from the root list', async () => {
    const { adapter, click } = createThread(3, [
      capture(commentId, 'preview', [{ id: 'b' }], 'next'),
      capture(commentId, 'next', [{ id: 'c' }])
    ])
    const first = await adapter.fetchComments('account', workId, { commentId, cursor: '0' })
    expect(first.items.map((item) => item.id)).toEqual(['a', 'b'])
    expect(first.nextCursor).toBe('next')
    const second = await adapter.fetchComments('account', workId, { commentId, cursor: 'next' })
    expect(second.items.map((item) => item.id)).toEqual(['c'])
    expect(second.nextCursor).toBeNull()
    expect(click).toHaveBeenCalledTimes(2)
  })

  it('returns a complete preview immediately', async () => {
    const { adapter, click } = createThread(1, [])
    const page = await adapter.fetchComments('account', workId, { commentId, cursor: '0' })
    expect(page.items.map((item) => item.id)).toEqual(['a'])
    expect(page.nextCursor).toBeNull()
    expect(click).not.toHaveBeenCalled()
  })

  it('retries a failed reply request without replaying its error', async () => {
    const failed = capture(commentId, 'preview', [])
    failed.json.success = false
    const { adapter, click } = createThread(3, [
      failed,
      capture(commentId, 'preview', [{ id: 'b' }, { id: 'c' }])
    ])
    const options = { commentId, cursor: '0' }
    await expect(adapter.fetchComments('account', workId, options)).rejects.toMatchObject({
      code: 'API_REJECTED'
    })
    const page = await adapter.fetchComments('account', workId, options)
    expect(page.items.map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(click).toHaveBeenCalledTimes(2)
  })
})

describe('xhs token recovery', () => {
  it('searches by title and uses pc_search when the list token is unavailable', async () => {
    const fetchCalls: Array<{ token: string | null; source: string }> = []
    const searchCalls: Array<{ keyword: string; workId: string }> = []
    const remembered: Array<{ workId: string; token: string }> = []
    const engine = {
      fetchNoteHtml: async (
        _accountId: string,
        _workId: string,
        token: string | null,
        source = 'pc_liked'
      ) => {
        fetchCalls.push({ token, source })
        if (token === 'SEARCH-token' && source === 'pc_search') {
          return htmlWithState({
            note: { noteDetailMap: { [noteFixture.noteId]: { note: noteFixture } } },
            user: { loggedIn: true }
          })
        }
        return '<html></html>'
      },
      searchNoteToken: async (_accountId: string, keyword: string, workId: string) => {
        searchCalls.push({ keyword, workId })
        return 'SEARCH-token'
      },
      captureListPage: async () => {
        throw new Error('list unavailable')
      }
    } as unknown as ConstructorParameters<typeof XhsAdapter>[0]
    const adapter = new XhsAdapter(engine, {
      remoteIdOf: async () => '6396cb1b0000000026007d94',
      tokenOf: async () => null,
      titleOf: async () => '测试视频',
      rememberToken: async (workId, token) => {
        remembered.push({ workId, token })
      },
      listKindOf: async () => 'favorites'
    })

    const media = await adapter.fetchMedia('account', noteFixture.noteId)

    expect(media.work.id).toBe(noteFixture.noteId)
    expect(searchCalls).toEqual([{ keyword: '测试视频', workId: noteFixture.noteId }])
    expect(fetchCalls.at(-1)).toEqual({ token: 'SEARCH-token', source: 'pc_search' })
    expect(remembered).toContainEqual({ workId: noteFixture.noteId, token: 'SEARCH-token' })
  })

  it('refreshes a cached token when the detail request says it is unavailable', async () => {
    const fetchCalls: Array<{ token: string | null; source: string }> = []
    const remembered: Array<{ workId: string; token: string }> = []
    const engine = {
      fetchNoteHtml: async (
        _accountId: string,
        _workId: string,
        token: string | null,
        source = 'pc_liked'
      ) => {
        fetchCalls.push({ token, source })
        if (token === 'EXPIRED-token')
          throw new AppError('WORK_UNAVAILABLE', '作品不可访问')
        if (token === 'FRESH-token' && source === 'pc_search') {
          return htmlWithState({
            note: { noteDetailMap: { [noteFixture.noteId]: { note: noteFixture } } },
            user: { loggedIn: true }
          })
        }
        return '<html></html>'
      },
      searchNoteToken: async () => 'FRESH-token',
      captureListPage: async () => {
        throw new Error('list unavailable')
      }
    } as unknown as ConstructorParameters<typeof XhsAdapter>[0]
    const adapter = new XhsAdapter(engine, {
      remoteIdOf: async () => '6396cb1b0000000026007d94',
      tokenOf: async () => 'EXPIRED-token',
      titleOf: async () => '测试视频',
      rememberToken: async (workId, token) => {
        remembered.push({ workId, token })
      },
      listKindOf: async () => 'favorites'
    })

    const media = await adapter.fetchMedia('account', noteFixture.noteId)

    expect(media.work.id).toBe(noteFixture.noteId)
    expect(fetchCalls[0]).toEqual({ token: 'EXPIRED-token', source: 'pc_liked' })
    expect(fetchCalls.at(-1)).toEqual({ token: 'FRESH-token', source: 'pc_search' })
    expect(remembered).toContainEqual({ workId: noteFixture.noteId, token: 'FRESH-token' })
  })
})

describe('xhs interactions', () => {
  it('uses the page-native unlike action when the note is liked', async () => {
    const calls: Array<{
      workId: string
      token: string | null
      source: string
      action: string
    }> = []
    const engine = {
      fetchNoteHtml: async () =>
        htmlWithState({
          note: { noteDetailMap: { [noteFixture.noteId]: { note: noteFixture } } },
          user: { loggedIn: true }
        }),
      setNoteInteraction: async (
        _accountId: string,
        workId: string,
        token: string | null,
        source: string,
        action: string
      ) => {
        calls.push({ workId, token, source, action })
        return { changed: true }
      }
    } as unknown as ConstructorParameters<typeof XhsAdapter>[0]
    const adapter = new XhsAdapter(engine, {
      tokenOf: async () => 'TOKEN',
      rememberToken: async () => undefined
    })

    await expect(adapter.unlike('account', noteFixture.noteId)).resolves.toEqual({ changed: true })
    expect(calls).toEqual([
      { workId: noteFixture.noteId, token: 'TOKEN', source: 'pc_liked', action: 'unlike' }
    ])
  })

  it('does not write when the note is already unliked or uncollected', async () => {
    let called = false
    const unliked = {
      ...noteFixture,
      interactInfo: { ...noteFixture.interactInfo, liked: false, collected: false }
    }
    const engine = {
      fetchNoteHtml: async () =>
        htmlWithState({
          note: { noteDetailMap: { [noteFixture.noteId]: { note: unliked } } },
          user: { loggedIn: true }
        }),
      setNoteInteraction: async () => {
        called = true
        return { changed: true }
      }
    } as unknown as ConstructorParameters<typeof XhsAdapter>[0]
    const adapter = new XhsAdapter(engine, {
      tokenOf: async () => 'TOKEN',
      rememberToken: async () => undefined
    })

    await expect(adapter.unlike('account', noteFixture.noteId)).resolves.toEqual({ changed: false })
    await expect(adapter.unfavorite('account', noteFixture.noteId)).resolves.toEqual({
      changed: false
    })
    expect(called).toBe(false)
  })

  it('rejects an unknown collection state', async () => {
    const unknown = {
      ...noteFixture,
      interactInfo: { ...noteFixture.interactInfo, collected: undefined }
    }
    const engine = {
      fetchNoteHtml: async () =>
        htmlWithState({
          note: { noteDetailMap: { [noteFixture.noteId]: { note: unknown } } },
          user: { loggedIn: true }
        }),
      setNoteInteraction: async () => ({ changed: true })
    } as unknown as ConstructorParameters<typeof XhsAdapter>[0]
    const adapter = new XhsAdapter(engine, {
      tokenOf: async () => 'TOKEN',
      rememberToken: async () => undefined
    })

    await expect(adapter.unfavorite('account', noteFixture.noteId)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE'
    })
  })
})
