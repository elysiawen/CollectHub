import { describe, expect, it } from 'vitest'
import {
  originalQualityUrl,
  pickBestImageUrl,
  pickBestMusicUrl,
  pickBestVideo,
  pickCoverUrl,
  safeImageList,
  videoCodec
} from '../../src/main/platforms/douyin/quality'
import { safeMediaUrl, urls } from '../../src/main/platforms/douyin/urls'

function rate(input: {
  url: string
  width: number
  height: number
  fps?: number
  bitrate?: number
  dataSize?: number
  gear?: string
  extra?: Record<string, unknown>
}) {
  return {
    gear_name: input.gear ?? 'normal',
    FPS: input.fps ?? 30,
    bit_rate: input.bitrate ?? 1000,
    play_addr: {
      width: input.width,
      height: input.height,
      data_size: input.dataSize ?? 1000,
      url_list: ['https://v3-web.douyinvod.com/fallback.mp4', input.url]
    },
    ...input.extra
  }
}

describe('videoCodec', () => {
  it('recognises H.265 by flags and gear names', () => {
    expect(videoCodec({ is_bytevc1: 1 })).toBe('H.265')
    expect(videoCodec({ is_h265: 1 })).toBe('H.265')
    expect(videoCodec({ is_hevc: 1 })).toBe('H.265')
    expect(videoCodec({ gear_name: 'bytevc1_1080p_0' })).toBe('H.265')
    expect(videoCodec({ gear_name: 'normal_1080p_h265' })).toBe('H.265')
    expect(videoCodec({ gear_name: 'HEVC_720p' })).toBe('H.265')
  })

  it('recognises H.264 and leaves unknown gears untouched', () => {
    expect(videoCodec({ gear_name: 'normal_1080_0' })).toBe('unknown')
    expect(videoCodec({ gear_name: 'h264_720p' })).toBe('H.264')
    expect(videoCodec({ gear_name: 'avc_540p' })).toBe('H.264')
    expect(videoCodec({ is_bytevc1: 0 })).toBe('H.264')
    expect(videoCodec({ is_h265: 0 })).toBe('H.264')
    expect(videoCodec({ is_bytevc1: 0, gear_name: 'bytevc1_720p' })).toBe('H.265')
  })
})

describe('pickBestVideo', () => {
  it('picks the largest edge first, regardless of bitrate or codec', () => {
    const best = pickBestVideo({
      bit_rate: [
        rate({ url: 'https://v3-web.douyinvod.com/1080-hevc.mp4', width: 1080, height: 1920, fps: 60, bitrate: 9000, dataSize: 900, extra: { is_bytevc1: 1 } }),
        rate({ url: 'https://v3-web.douyinvod.com/2160.mp4', width: 2160, height: 3840, fps: 24, bitrate: 3000, dataSize: 3000 }),
        rate({ url: 'https://v3-web.douyinvod.com/1080-h264.mp4', width: 1080, height: 1920, fps: 30, bitrate: 5000, dataSize: 5000 })
      ]
    })
    expect(best?.url).toBe('https://v3-web.douyinvod.com/2160.mp4')
    expect(Math.max(best!.width, best!.height)).toBe(3840)
  })

  it('breaks ties by fps, then bitrate, then size, without restricting codec', () => {
    const best = pickBestVideo({
      bit_rate: [
        rate({ url: 'https://v3-web.douyinvod.com/h264-30.mp4', width: 1920, height: 1080, fps: 30, bitrate: 8000, dataSize: 800 }),
        rate({ url: 'https://v3-web.douyinvod.com/hevc-60.mp4', width: 1920, height: 1080, fps: 60, bitrate: 6000, dataSize: 600, gear: 'bytevc1_1080p', extra: { is_bytevc1: 1 } })
      ]
    })
    expect(best?.url).toBe('https://v3-web.douyinvod.com/hevc-60.mp4')
    expect(best?.codec).toBe('H.265')

    const byBitrate = pickBestVideo({
      bit_rate: [
        rate({ url: 'https://v3-web.douyinvod.com/low.mp4', width: 1920, height: 1080, fps: 30, bitrate: 3000, dataSize: 9000 }),
        rate({ url: 'https://v3-web.douyinvod.com/high.mp4', width: 1920, height: 1080, fps: 30, bitrate: 5000, dataSize: 1000 })
      ]
    })
    expect(byBitrate?.url).toBe('https://v3-web.douyinvod.com/high.mp4')

    const bySize = pickBestVideo({
      bit_rate: [
        rate({ url: 'https://v3-web.douyinvod.com/small.mp4', width: 1280, height: 720, fps: 30, bitrate: 2000, dataSize: 500 }),
        rate({ url: 'https://v3-web.douyinvod.com/large.mp4', width: 1280, height: 720, fps: 30, bitrate: 2000, dataSize: 2000 })
      ]
    })
    expect(bySize?.url).toBe('https://v3-web.douyinvod.com/large.mp4')
  })

  it('uses the last url of a play_addr list and skips invalid dimensions', () => {
    const best = pickBestVideo({
      bit_rate: [
        rate({ url: 'https://v3-web.douyinvod.com/broken.mp4', width: 0, height: 0 }),
        {
          gear_name: 'normal_720',
          FPS: 30,
          bit_rate: 1200,
          play_addr: {
            width: 720,
            height: 1280,
            data_size: 1234,
            url_list: ['https://v3-web.douyinvod.com/first.mp4', 'https://v3-web.douyinvod.com/last.mp4']
          }
        }
      ]
    })
    expect(best?.url).toBe('https://v3-web.douyinvod.com/last.mp4')
    expect(best?.width).toBe(720)
    expect(best?.height).toBe(1280)
    expect(best?.dataSize).toBe(1234)
  })

  it('falls back to play_addr when bit_rate is empty and returns null without urls', () => {
    const fallback = pickBestVideo({
      play_addr: {
        width: 1080,
        height: 1920,
        data_size: 4321,
        url_list: ['https://v3-web.douyinvod.com/a.mp4', 'https://v3-web.douyinvod.com/b.mp4']
      }
    })
    expect(fallback).toMatchObject({
      url: 'https://v3-web.douyinvod.com/b.mp4',
      width: 1080,
      height: 1920,
      dataSize: 4321,
      codec: 'unknown'
    })
    expect(pickBestVideo({})).toBeNull()
    expect(pickBestVideo({ play_addr: { url_list: ['http://insecure.example.com/a.mp4'] } })).toBeNull()
  })
})

describe('originalQualityUrl', () => {
  it('builds the original-quality probe url with an encoded video id', () => {
    expect(originalQualityUrl('v0300fg10000abc/def==')).toBe(
      'https://www.douyin.com/aweme/v1/play/?video_id=v0300fg10000abc%2Fdef%3D%3D&ratio=default'
    )
  })
})

describe('image, music and cover selectors', () => {
  it('takes the last url_list entry as original quality', () => {
    expect(
      pickBestImageUrl({
        url_list: [
          'https://p3.douyinpic.com/small.jpg',
          'https://p3.douyinpic.com/medium.jpg',
          'https://p3.douyinpic.com/original.jpg'
        ]
      })
    ).toBe('https://p3.douyinpic.com/original.jpg')
    expect(
      pickBestImageUrl({ download_url_list: ['https://p9.douyinpic.com/download.jpg'] })
    ).toBe('https://p9.douyinpic.com/download.jpg')
    expect(pickBestImageUrl({ url_list: [] })).toBeNull()
    expect(pickBestImageUrl(null)).toBeNull()
  })

  it('selects music from play_url / url_list / matched_pgc_sound', () => {
    expect(
      pickBestMusicUrl({
        play_url: {
          url_list: ['https://sf3.douyinpic.com/a.mp3', 'https://sf3.douyinpic.com/b.mp3']
        }
      })
    ).toBe('https://sf3.douyinpic.com/b.mp3')
    expect(pickBestMusicUrl({ url_list: ['https://sf5.douyinpic.com/m.mp3'] })).toBe(
      'https://sf5.douyinpic.com/m.mp3'
    )
    expect(
      pickBestMusicUrl({
        matched_pgc_sound: { play_url: { url_list: ['https://sf6.douyinpic.com/pgc.mp3'] } }
      })
    ).toBe('https://sf6.douyinpic.com/pgc.mp3')
    expect(pickBestMusicUrl({})).toBeNull()
  })

  it('selects covers with video.cover -> origin_cover -> first image fallback', () => {
    expect(
      pickCoverUrl({
        video: {
          cover: { url_list: ['https://p3.douyinpic.com/c1.jpg', 'https://p3.douyinpic.com/c2.jpg'] },
          origin_cover: { url_list: ['https://p3.douyinpic.com/o.jpg'] }
        }
      })
    ).toBe('https://p3.douyinpic.com/c2.jpg')
    expect(
      pickCoverUrl({ video: { origin_cover: { url_list: ['https://p3.douyinpic.com/o.jpg'] } } })
    ).toBe('https://p3.douyinpic.com/o.jpg')
    expect(
      pickCoverUrl({ images: [{ url_list: ['https://p3.douyinpic.com/i1.jpg'] }] })
    ).toBe('https://p3.douyinpic.com/i1.jpg')
    expect(pickCoverUrl({})).toBeNull()
  })

  it('safeImageList keeps only allowlisted https media urls', () => {
    expect(
      safeImageList({
        url_list: [
          'https://p3.douyinpic.com/a.jpg',
          'https://p3.douyinpic.com/a.jpg',
          'http://p3.douyinpic.com/b.jpg',
          'https://evil.example.com/c.jpg',
          'https://p3.douyinpic.com:8443/d.jpg'
        ]
      })
    ).toEqual(['https://p3.douyinpic.com/a.jpg'])
  })
})

describe('safeMediaUrl / urls', () => {
  it('accepts allowlisted subdomains only over default https ports', () => {
    expect(safeMediaUrl('https://v26-web.douyinvod.com/abc/video.mp4')).toBe(
      'https://v26-web.douyinvod.com/abc/video.mp4'
    )
    expect(safeMediaUrl('https://douyin.com/x')).toBe('https://douyin.com/x')
    expect(safeMediaUrl('https://douyin.com.evil.com/x')).toBeNull()
    expect(safeMediaUrl('https://notdouyin.com/x')).toBeNull()
    expect(safeMediaUrl('http://v26-web.douyinvod.com/x')).toBeNull()
    expect(safeMediaUrl('https://user:pass@v26-web.douyinvod.com/x')).toBeNull()
    expect(safeMediaUrl('https://v26-web.douyinvod.com:8443/x')).toBeNull()
    expect(safeMediaUrl(123)).toBeNull()
    expect(safeMediaUrl('javascript:alert(1)')).toBeNull()
  })

  it('dedupes and preserves order', () => {
    expect(
      urls([
        'https://p3.douyinpic.com/b.jpg',
        'https://p3.douyinpic.com/a.jpg',
        'https://p3.douyinpic.com/b.jpg',
        'http://bad.example/a.jpg'
      ])
    ).toEqual(['https://p3.douyinpic.com/b.jpg', 'https://p3.douyinpic.com/a.jpg'])
    expect(urls('not-array')).toEqual([])
  })
})
