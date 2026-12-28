import { describe, expect, it } from 'vitest'
import { AppError } from '../../src/main/errors'
import {
  numericId,
  parseCommentPage,
  parseFavoriteFolders,
  parseFavoritesPage,
  parseIdentity,
  parseInteractionState,
  parseLikedPage,
  parseMedia,
  parseResponse,
  parseWriteResult,
  parseWork,
  parseWorkMeta
} from '../../src/main/platforms/douyin/parse'
function expectCode(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code).toBe(code)
    return
  }
  throw new Error(`expected AppError with code ${code}`)
}

function rawWork(id: string, desc = '', extra: Record<string, unknown> = {}) {
  return {
    aweme_id: id,
    desc,
    create_time: 1700000000,
    author: { uid: '999900001111', nickname: '作者甲', sec_uid: 'MS4wLjABAAAA_abcdefgh' },
    video: {
      duration: 15000,
      cover: { url_list: ['https://p3.douyinpic.com/cover.jpg'] }
    },
    ...extra
  }
}

describe('numericId', () => {
  it('accepts digit strings and safe integers', () => {
    expect(numericId('7300000000123456789')).toBe('7300000000123456789')
    expect(numericId(123456)).toBe('123456')
    expect(numericId(0)).toBe('0')
  })

  it('rejects unsafe or malformed ids', () => {
    expectCode(() => numericId(9007199254740993), 'INVALID_RESPONSE')
    expectCode(() => numericId('abc'), 'INVALID_RESPONSE')
    expectCode(() => numericId('-1'), 'INVALID_RESPONSE')
    expectCode(() => numericId(null), 'INVALID_RESPONSE')
    expectCode(() => numericId('x'.repeat(31)), 'INVALID_RESPONSE')
  })
})

describe('parseResponse', () => {
  it('keeps large integers as strings', () => {
    const data = parseResponse(
      '{"status_code":0,"aweme_list":[],"max_cursor":7300000000123456789,"has_more":0}',
      200,
      { operation: 'likes' }
    )
    expect(data.max_cursor).toBe('7300000000123456789')
  })

  it('maps http failures to stable error codes', () => {
    expectCode(() => parseResponse('', 401, { operation: 'likes' }), 'AUTH_REQUIRED')
    expectCode(() => parseResponse('', 403, { operation: 'likes' }), 'AUTH_REQUIRED')
    expectCode(() => parseResponse('', 429, { operation: 'likes' }), 'RATE_LIMITED')
    expectCode(() => parseResponse('', 500, { operation: 'likes' }), 'NETWORK_ERROR')
    expectCode(() => parseResponse('<!doctype html><html></html>', 200, { operation: 'likes' }), 'VERIFICATION_REQUIRED')
  })

  it('treats empty or non-json bodies as risk control for read operations', () => {
    expectCode(() => parseResponse('   ', 200, { operation: 'likes' }), 'EMPTY_RESPONSE')
    expectCode(() => parseResponse('', 200, { operation: 'detail' }), 'UPSTREAM_RISK_CONTROL')
    expectCode(() => parseResponse('', 200, { operation: 'favorites' }), 'UPSTREAM_RISK_CONTROL')
    expectCode(() => parseResponse('', 200, { operation: 'comments' }), 'EMPTY_RESPONSE')
    expectCode(() => parseResponse('{}', 200, { operation: 'favorites' }), 'UPSTREAM_RISK_CONTROL')
    expectCode(() => parseResponse('{}', 200, {}), 'EMPTY_RESPONSE')
    expectCode(() => parseResponse('not-json', 200, { operation: 'likes' }), 'INVALID_RESPONSE')
    expectCode(() => parseResponse('[]', 200, { operation: 'likes' }), 'UPSTREAM_CHANGED')
    expectCode(() => parseResponse('[]', 200, {}), 'INVALID_RESPONSE')
  })

  it('detects verification, risk codes and bare envelopes', () => {
    expectCode(
      () => parseResponse('{"status_code":0,"aweme_list":[],"captcha":"x"}', 200, { operation: 'likes' }),
      'VERIFICATION_REQUIRED'
    )
    expectCode(
      () =>
        parseResponse('{"status_code":8,"status_msg":"滑块验证"}', 200, { operation: 'likes' }),
      'VERIFICATION_REQUIRED'
    )
    expectCode(
      () => parseResponse('{"status_code":2154,"status_msg":"risk"}', 200, { operation: 'likes' }),
      'UPSTREAM_RISK_CONTROL'
    )
    expectCode(
      () => parseResponse('{"status_code":2154,"status_msg":"risk"}', 200, { operation: 'self' }),
      'API_REJECTED'
    )
    expectCode(
      () => parseResponse('{"status_code":0,"status_msg":"ok"}', 200, { operation: 'likes' }),
      'UPSTREAM_RISK_CONTROL'
    )
  })

  it('validates detail responses against the requested work id', () => {
    const ok = parseResponse(
      '{"status_code":0,"aweme_detail":{"aweme_id":"123456"}}',
      200,
      { operation: 'detail', workId: '123456' }
    )
    expect(ok.aweme_detail.aweme_id).toBe('123456')
    expectCode(
      () =>
        parseResponse('{"status_code":0,"aweme_detail":{"aweme_id":"999"}}', 200, {
          operation: 'detail',
          workId: '123456'
        }),
      'UPSTREAM_CHANGED'
    )
    expectCode(
      () =>
        parseResponse('{"status_code":0,"aweme_detail":null,"filter_detail":{"filter_reason":"status_self_see"}}', 200, {
          operation: 'detail',
          workId: '123456'
        }),
      'CONTENT_UNAVAILABLE'
    )
    expectCode(
      () =>
        parseResponse('{"status_code":0,"aweme_detail":null}', 200, {
          operation: 'detail',
          workId: '123456'
        }),
      'UPSTREAM_RISK_CONTROL'
    )
    expectCode(
      () =>
        parseResponse('{"status_code":2053,"status_msg":"gone"}', 200, {
          operation: 'detail',
          workId: '123456'
        }),
      'CONTENT_UNAVAILABLE'
    )
  })
})

describe('parseWork / parseWorkMeta', () => {
  it('parses a video work with cover and author id fallback', () => {
    const work = parseWork(rawWork('7300000000123456789', '视频标题'))
    expect(work).toMatchObject({
      platform: 'douyin',
      id: '7300000000123456789',
      title: '视频标题',
      author: '作者甲',
      authorId: '999900001111',
      authorSecUid: 'MS4wLjABAAAA_abcdefgh',
      publishedAt: 1700000000,
      coverUrl: 'https://p3.douyinpic.com/cover.jpg',
      mediaType: 'video',
      isLive: false,
      durationMs: 15000
    })
  })

  it('detects galleries and live photos', () => {
    const plain = parseWork(
      rawWork('100', '图集', {
        video: {},
        images: [{ url_list: ['https://p3.douyinpic.com/1.jpg'] }]
      })
    )
    expect(plain.mediaType).toBe('gallery')
    expect(plain.isLive).toBe(false)
    expect(plain.coverUrl).toBe('https://p3.douyinpic.com/1.jpg')
    const live = parseWork(
      rawWork('101', '实况', {
        images: [
          { url_list: ['https://p3.douyinpic.com/1.jpg'] },
          { url_list: ['https://p3.douyinpic.com/2.jpg'], video: { play_addr: { url_list: ['https://v3-web.douyinvod.com/live.mp4'] } } }
        ]
      })
    )
    expect(live.mediaType).toBe('gallery')
    expect(live.isLive).toBe(true)
  })

  it('extracts tags, stats and source url for videos and galleries', () => {
    const videoMeta = parseWorkMeta({
      ...rawWork('200', '标题'),
      statistics: { digg_count: '12', comment_count: 3, collect_count: 4, share_count: 5 },
      text_extra: [{ hashtag_name: ' 旅行 ' }, { hashtag_name: '旅行' }, { hashtag_name: '美食' }, {}]
    })
    expect(videoMeta.tags).toEqual(['旅行', '美食'])
    expect(videoMeta.stats).toEqual({ likeCount: 12, commentCount: 3, collectCount: 4, shareCount: 5 })
    expect(videoMeta.sourceUrl).toBe('https://www.douyin.com/video/200')

    const galleryMeta = parseWorkMeta({
      aweme_id: '201',
      images: [{ url_list: ['https://p3.douyinpic.com/1.jpg'] }]
    })
    expect(galleryMeta.sourceUrl).toBe('https://www.douyin.com/note/201')
    expect(galleryMeta.stats).toEqual({ likeCount: 0, commentCount: 0, collectCount: 0, shareCount: 0 })
  })
})

describe('parseLikedPage', () => {
  it('returns works, cursor and hasMore', () => {
    const page = parseLikedPage({
      status_code: 0,
      has_more: 1,
      max_cursor: 100,
      aweme_list: [rawWork('111', 'a'), rawWork('222', 'b')]
    })
    expect(page.items.map((work) => work.id)).toEqual(['111', '222'])
    expect(page.cursor).toBe('100')
    expect(page.hasMore).toBe(true)
  })

  it('handles terminal pages', () => {
    const page = parseLikedPage({ status_code: 0, has_more: 0, aweme_list: [] })
    expect(page).toEqual({ items: [], cursor: '0', hasMore: false })
  })

  it('rejects suspicious pages so checkpoints are preserved', () => {
    expectCode(
      () => parseLikedPage({ status_code: 0, has_more: 1, max_cursor: 100, aweme_list: [] }),
      'EMPTY_PAGE'
    )
    expectCode(
      () => parseLikedPage({ status_code: 0, has_more: 1, max_cursor: 0, aweme_list: [rawWork('111')] }),
      'INVALID_RESPONSE'
    )
    expectCode(() => parseLikedPage({ status_code: 0, has_more: 'maybe', aweme_list: [] }), 'INVALID_RESPONSE')
    expectCode(() => parseLikedPage({ status_code: 0 }), 'UPSTREAM_RISK_CONTROL')
    expectCode(() => parseLikedPage({ status_code: 0, has_more: 0 }), 'INVALID_RESPONSE')
    expectCode(
      () => parseLikedPage({ status_code: 0, has_more: 1, aweme_list: [rawWork('111')] }),
      'INVALID_RESPONSE'
    )
  })

  it('allows guarded empty pages only when explicitly permitted', () => {
    const page = parseLikedPage(
      { status_code: 0, has_more: 1, max_cursor: 200, aweme_list: [] },
      'douyin',
      { allowEmpty: true }
    )
    expect(page).toEqual({ items: [], cursor: '200', hasMore: true })
  })
})

describe('parseFavoritesPage', () => {
  it('skips malformed entries and reports them', () => {
    const page = parseFavoritesPage({
      status_code: 0,
      has_more: 1,
      cursor: '900',
      aweme_list: [rawWork('1', '有效一'), { bad: true }, rawWork('2', '有效二')]
    })
    expect(page.items.map((work) => work.id)).toEqual(['1', '2'])
    expect(page.received).toBe(3)
    expect(page.skipped).toEqual([{ position: 2 }])
    expect(page.cursor).toBe('900')
    expect(page.hasMore).toBe(true)
  })

  it('handles null pages according to allowNullPage', () => {
    expectCode(
      () => parseFavoritesPage({ status_code: 0, has_more: 1, cursor: '5', aweme_list: null }),
      'FAVORITE_EMPTY_PAGE'
    )
    expectCode(
      () => parseFavoritesPage({ status_code: 0, has_more: 1, cursor: '5' }),
      'UPSTREAM_CHANGED'
    )
    expectCode(
      () =>
        parseFavoritesPage(
          { status_code: 0, has_more: 1, cursor: '5', aweme_list: null },
          'douyin',
          { allowNullPage: true }
        ),
      'EMPTY_PAGE'
    )
    const allowed = parseFavoritesPage(
      { status_code: 0, has_more: 1, cursor: '5', aweme_list: null },
      'douyin',
      { allowNullPage: true, allowEmpty: true }
    )
    expect(allowed).toMatchObject({ items: [], cursor: '5', hasMore: true, received: 0 })

    const terminal = parseFavoritesPage({ status_code: 0, has_more: 0, aweme_list: null })
    expect(terminal).toMatchObject({ items: [], cursor: '0', hasMore: false })
  })

  it('rejects zero cursors while more pages remain', () => {
    expectCode(
      () => parseFavoritesPage({ status_code: 0, has_more: 1, cursor: '0', aweme_list: [rawWork('1')] }),
      'UPSTREAM_CHANGED'
    )
    expectCode(
      () => parseFavoritesPage({ status_code: 0, has_more: 1, aweme_list: [rawWork('1')] }),
      'UPSTREAM_CHANGED'
    )
  })
})

describe('parseFavoriteFolders', () => {
  it('parses collect folders with string or numeric ids', () => {
    const page = parseFavoriteFolders({
      status_code: 0,
      has_more: 0,
      collects_list: [
        {
          collects_id_str: '55',
          collects_name: '壁纸',
          aweme_count: 3,
          collects_cover: { url_list: ['https://p3.douyinpic.com/c.jpg'] }
        },
        { collects_id: 66, name: '音乐', total_number: '7' },
        { collects_id: '77' }
      ]
    })
    expect(page.hasMore).toBe(false)
    expect(page.cursor).toBe('0')
    expect(page.folders).toEqual([
      { id: '55', title: '壁纸', remoteCount: 3, coverUrl: 'https://p3.douyinpic.com/c.jpg' },
      { id: '66', title: '音乐', remoteCount: 7, coverUrl: null },
      { id: '77', title: '未命名收藏夹', remoteCount: 0, coverUrl: null }
    ])
  })

  it('rejects folders without a valid id so existing folders are kept', () => {
    expectCode(
      () =>
        parseFavoriteFolders({
          status_code: 0,
          has_more: 0,
          collects_list: [{ collects_id_str: 'bad', collects_name: 'x' }]
        }),
      'UPSTREAM_CHANGED'
    )
    expectCode(() => parseFavoriteFolders({ status_code: 0 }), 'UPSTREAM_RISK_CONTROL')
    expectCode(() => parseFavoriteFolders({ status_code: 0, has_more: 1 }), 'UPSTREAM_CHANGED')
    expect(parseFavoriteFolders({ status_code: 0, has_more: 0 })).toEqual({
      folders: [],
      cursor: '0',
      hasMore: false
    })
  })
})

describe('parseMedia', () => {
  it('orders playable video urls and extracts metadata', () => {
    const media = parseMedia({
      aweme_detail: {
        ...rawWork('300', '播放测试'),
        user_digged: 1,
        collect_stat: 0,
        video: {
          duration: 8000,
          cover: { url_list: ['https://p3.douyinpic.com/cover.jpg'] },
          bit_rate: [
            {
              gear_name: 'normal_720_0',
              is_h265: 0,
              play_addr: { url_list: ['https://v3-web.douyinvod.com/h264-720.mp4'] }
            },
            {
              gear_name: 'bytevc1_1080p',
              is_bytevc1: 1,
              play_addr: { url_list: ['https://v3-web.douyinvod.com/hevc-1080.mp4'] }
            }
          ],
          play_addr: { url_list: ['https://v3-web.douyinvod.com/default.mp4'] }
        },
        music: { play_url: { url_list: ['https://sf3.douyinpic.com/music.mp3'] } },
        statistics: { digg_count: '12', comment_count: 3, collect_count: 4, share_count: 5 },
        text_extra: [{ hashtag_name: '旅行' }, { hashtag_name: '旅行' }, { hashtag_name: '美食' }]
      }
    })
    expect(media.work.id).toBe('300')
    expect(media.work.mediaType).toBe('video')
    expect(media.videos).toEqual([
      'https://v3-web.douyinvod.com/h264-720.mp4',
      'https://v3-web.douyinvod.com/default.mp4'
    ])
    expect(media.music).toBe('https://sf3.douyinpic.com/music.mp3')
    expect(media.tags).toEqual(['旅行', '美食'])
    expect(media.stats).toEqual({ likeCount: 12, commentCount: 3, collectCount: 4, shareCount: 5 })
    expect(media.liked).toBe(true)
    expect(media.collected).toBe(false)
  })

  it('extracts gallery images with original urls and live photo videos', () => {
    const media = parseMedia({
      aweme_detail: {
        ...rawWork('301', '图集测试'),
        images: [
          {
            url_list: ['https://p3.douyinpic.com/a-small.jpg', 'https://p3.douyinpic.com/a-orig.jpg'],
            video: { play_addr: { url_list: ['https://v3-web.douyinvod.com/live1.mp4'] } }
          },
          { url_list: ['https://p3.douyinpic.com/b.jpg'] }
        ]
      }
    })
    expect(media.work.mediaType).toBe('gallery')
    expect(media.work.isLive).toBe(true)
    expect(media.images).toEqual([
      { url: 'https://p3.douyinpic.com/a-orig.jpg', liveUrl: 'https://v3-web.douyinvod.com/live1.mp4' },
      { url: 'https://p3.douyinpic.com/b.jpg', liveUrl: null }
    ])
  })

  it('rejects missing details and unreadable gallery entries', () => {
    expectCode(() => parseMedia({}), 'WORK_UNAVAILABLE')
    expectCode(
      () =>
        parseMedia({
          aweme_detail: rawWork('302', '', { images: [{ url_list: [] }] })
        }),
      'INVALID_RESPONSE'
    )
  })
})

describe('parseCommentPage', () => {
  const commentRow = {
    cid: '111',
    aweme_id: '999',
    text: '好看',
    digg_count: 5,
    reply_comment_total: 2,
    create_time: 1700000000,
    user: {
      nickname: '小明',
      avatar_thumb: { url_list: ['https://p3.douyinpic.com/avatar.jpg'] }
    },
    image_list: [{ url_list: ['https://p3.douyinpic.com/c1.jpg'] }],
    sticker: { url: 'https://p9.byteimg.com/sticker.png' }
  }

  it('parses comments with attachments and pagination cursor', () => {
    const page = parseCommentPage(
      { has_more: 1, cursor: 2, comments: [commentRow] },
      '999',
      '0'
    )
    expect(page.nextCursor).toBe('2')
    expect(page.items).toHaveLength(1)
    const comment = page.items[0]!
    expect(comment).toMatchObject({
      id: '111',
      author: '小明',
      text: '好看',
      likes: 5,
      replies: 2,
      publishedAt: 1700000000,
      avatarUrl: 'https://p3.douyinpic.com/avatar.jpg'
    })
    const urls = comment.attachments.flat().map((source) => source.url)
    expect(urls).toContain('https://p3.douyinpic.com/c1.jpg')
    expect(urls).toContain('https://p9.byteimg.com/sticker.png')
  })

  it('accepts terminal empty pages', () => {
    expect(parseCommentPage({ status_code: 0, has_more: 0, comments: null }, '999', '0')).toEqual({
      items: [],
      nextCursor: null
    })
  })

  it('rejects mismatched, malformed and stalled replies', () => {
    expectCode(
      () =>
        parseCommentPage(
          { has_more: 0, comments: [{ ...commentRow, aweme_id: '123' }] },
          '999',
          '0'
        ),
      'INVALID_RESPONSE'
    )
    expectCode(
      () => parseCommentPage({ has_more: 1, cursor: 2, comments: [commentRow] }, '999', '2'),
      'CURSOR_STALLED'
    )
    expectCode(() => parseCommentPage({ has_more: 1, cursor: 2, comments: [] }, '999', '0'), 'INVALID_RESPONSE')
    expectCode(() => parseCommentPage({ has_more: 'x', comments: [] }, '999', '0'), 'INVALID_RESPONSE')
    expectCode(
      () => parseCommentPage({ has_more: 0, comments: [{ cid: 'not-a-number' }] }, '999', '0'),
      'INVALID_RESPONSE'
    )
  })
})

describe('parseIdentity', () => {
  it('accepts a valid sec_uid identity', () => {
    expect(
      parseIdentity({
        user: {
          sec_uid: 'MS4wLjABAAAA_abcdefgh',
          nickname: '测试号',
          avatar_thumb: { url_list: ['https://p3.douyinpic.com/avatar.jpg'] }
        }
      })
    ).toEqual({
      remoteId: 'MS4wLjABAAAA_abcdefgh',
      nickname: '测试号',
      avatarUrl: 'https://p3.douyinpic.com/avatar.jpg'
    })
  })

  it('rejects missing or malformed identities', () => {
    expectCode(() => parseIdentity({}), 'AUTH_REQUIRED')
    expectCode(() => parseIdentity({ user: { sec_uid: 'short' } }), 'AUTH_REQUIRED')
  })
})

describe('parseInteractionState', () => {
  it('reads the current viewer state and aweme type', () => {
    expect(
      parseInteractionState(
        {
          aweme_detail: {
            aweme_id: '123',
            user_digged: 1,
            collect_stat: 0,
            aweme_type: 68
          }
        },
        '123'
      )
    ).toEqual({ liked: true, collected: false, awemeType: '68' })
  })

  it('keeps unknown viewer flags and rejects missing or mismatched details', () => {
    expect(
      parseInteractionState({ aweme_detail: { aweme_id: '123' } }, '123')
    ).toEqual({ liked: null, collected: null, awemeType: '0' })
    expectCode(() => parseInteractionState({}, '123'), 'INVALID_RESPONSE')
    expectCode(
      () => parseInteractionState({ aweme_detail: { aweme_id: '456' } }, '123'),
      'INVALID_RESPONSE'
    )
  })
})

describe('parseWriteResult', () => {
  it('accepts an explicit success response', () => {
    expect(() => parseWriteResult({ status_code: '0' })).not.toThrow()
    expect(() => parseWriteResult({ status_code: 0 })).not.toThrow()
  })

  it('rejects missing or non-zero confirmations', () => {
    expectCode(() => parseWriteResult({}), 'WRITE_UNCONFIRMED')
    expectCode(() => parseWriteResult({ status_code: '1' }), 'WRITE_UNCONFIRMED')
  })
})
