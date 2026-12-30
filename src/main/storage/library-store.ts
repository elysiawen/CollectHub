import {
  MAX_LIBRARY_YEAR,
  MIN_LIBRARY_YEAR,
  type Filter,
  type LibraryPage,
  type Query,
  type Work
} from '../../shared/contracts'
import { AppError } from '../errors'
import type { WorkSeed } from './protocol'
import { BaseStore, type Row } from './base-store'
import type { StorageCommandMap } from './command-registry'

const workYear = "CAST(strftime('%Y',w.publishedAt,'unixepoch','localtime') AS INTEGER)"
const workMonth = "CAST(strftime('%m',w.publishedAt,'unixepoch','localtime') AS INTEGER)"
const validWorkYear = `${workYear} BETWEEN ${MIN_LIBRARY_YEAR} AND ${MAX_LIBRARY_YEAR}`

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => '\\' + match)
}

function mapWork(row: Row): Work {
  return {
    platform: String(row.platform),
    id: String(row.id),
    title: String(row.title ?? ''),
    author: String(row.author ?? ''),
    authorId: String(row.authorId ?? ''),
    authorSecUid: row.authorSecUid == null ? null : String(row.authorSecUid),
    publishedAt: Number(row.publishedAt ?? 0),
    coverUrl: row.coverUrl == null ? null : String(row.coverUrl),
    mediaType: row.mediaType === 'gallery' ? 'gallery' : 'video',
    isLive: !!row.isLive,
    durationMs: row.durationMs == null ? null : Number(row.durationMs),
    ...(row.xsecToken == null ? {} : { xsecToken: String(row.xsecToken) }),
    ...(row.firstSeen === undefined ? {} : { firstSeen: Number(row.firstSeen) }),
    ...(row.downloaded === undefined ? {} : { downloaded: !!row.downloaded })
  }
}

export class LibraryStore extends BaseStore {
  private buildWorkScope(input: Filter): {
    from: string
    where: string[]
    params: (string | number)[]
    firstSeen: string
  } {
    const where: string[] = []
    const params: (string | number)[] = []
    let from: string
    let firstSeen = 'ai.firstSeen'
    if (input.scope === 'likes') {
      if (!input.accountId) throw new AppError('INVALID_INPUT', '缺少账号参数。')
      from = 'FROM account_items ai JOIN works w ON w.platform=ai.platform AND w.id=ai.workId'
      where.push('ai.accountId=?')
      params.push(input.accountId)
    } else if (input.scope === 'favorites') {
      if (!input.accountId) throw new AppError('INVALID_INPUT', '缺少账号参数。')
      from = 'FROM saved_items si JOIN works w ON w.platform=si.platform AND w.id=si.workId'
      where.push('si.accountId=?')
      params.push(input.accountId)
      firstSeen = 'si.firstSeen'
    } else if (input.scope === 'folder') {
      if (!input.accountId || !input.folderId) throw new AppError('INVALID_INPUT', '缺少收藏夹参数。')
      from = `FROM saved_members sm JOIN works w ON w.platform=sm.platform AND w.id=sm.workId
        LEFT JOIN saved_items si ON si.accountId=sm.accountId AND si.workId=sm.workId`
      where.push('sm.accountId=?', 'sm.folderId=?')
      params.push(input.accountId, input.folderId)
      firstSeen = 'COALESCE(si.firstSeen,0)'
    } else if (input.scope === 'author') {
      if (!input.platform) throw new AppError('INVALID_INPUT', '缺少平台参数。')
      const authorId = (input.authorId ?? '').trim()
      const authorName = (input.author ?? '').trim()
      if (!authorId && !authorName) throw new AppError('INVALID_INPUT', '缺少作者参数。')
      const accountClause = input.accountId ? ' WHERE accountId=?' : ''
      from = `FROM works w JOIN (
        SELECT platform, workId, MIN(firstSeen) AS firstSeen FROM (
          SELECT platform, workId, firstSeen FROM account_items${accountClause}
          UNION ALL
          SELECT platform, workId, firstSeen FROM saved_items${accountClause}
        ) GROUP BY platform, workId
      ) c ON c.platform=w.platform AND c.workId=w.id`
      if (input.accountId) params.push(input.accountId, input.accountId)
      where.push('w.platform=?')
      params.push(input.platform)
      if (authorId) {
        where.push('w.authorId=?')
        params.push(authorId)
      } else {
        where.push('w.author=?')
        params.push(authorName)
      }
      firstSeen = 'c.firstSeen'
    } else {
      throw new AppError('INVALID_INPUT', '不支持的查询范围。')
    }
    if (input.search.trim()) {
      where.push("(w.title LIKE ? ESCAPE '\\' OR w.author LIKE ? ESCAPE '\\')")
      const like = `%${escapeLike(input.search.trim())}%`
      params.push(like, like)
    }
    if (input.author) {
      where.push('w.author=?')
      params.push(input.author)
    }
    if (input.mediaType === 'video') where.push("w.mediaType='video'")
    if (input.mediaType === 'gallery') where.push("w.mediaType='gallery'")
    return { from, where, params, firstSeen }
  }

  private orderFor(input: Filter, firstSeen: string): string {
    const asc = input.sortDir === 'asc'
    if (input.scope === 'likes' && input.sort === 'liked')
      return asc
        ? 'ai.listRun ASC, ai.likeOrder DESC, w.id ASC'
        : 'ai.listRun DESC, ai.likeOrder ASC, w.id DESC'
    if (input.scope === 'favorites' && input.sort === 'collected')
      return asc
        ? 'si.listRun ASC, si.favoriteOrder DESC, w.id ASC'
        : 'si.listRun DESC, si.favoriteOrder ASC, w.id DESC'
    if (input.scope === 'folder' && input.sort === 'collected')
      return asc ? 'sm.folderOrder DESC, w.id ASC' : 'sm.folderOrder ASC, w.id DESC'
    if (input.sort === 'collected' || input.sort === 'liked')
      return asc ? `${firstSeen} ASC, w.id ASC` : `${firstSeen} DESC, w.id DESC`
    return asc ? 'w.publishedAt ASC, w.id ASC' : 'w.publishedAt DESC, w.id DESC'
  }

  private applyTimeFilters(
    input: Filter,
    where: string[],
    params: (string | number)[]
  ): void {
    if (input.year === 'unknown') where.push(`NOT (${validWorkYear})`)
    else if (typeof input.year === 'number') {
      where.push(`${workYear}=?`)
      params.push(input.year)
    }
    if (input.month != null) {
      where.push(`${workMonth}=?`)
      params.push(input.month)
    }
  }

  query(input: Query): LibraryPage {
    const base = this.buildWorkScope(input)
    if (input.accountId) this.account(input.accountId)
    const where = [...base.where]
    const params = [...base.params]
    this.applyTimeFilters(input, where, params)
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const total = Number(
      (this.row(`SELECT count(*) AS n ${base.from} ${whereSql}`, ...params) as Row).n
    )
    const select = `SELECT w.platform, w.id, w.title, w.author, w.authorId, w.authorSecUid, w.xsecToken, w.publishedAt, w.coverUrl, w.mediaType, w.isLive, w.durationMs,
      ${base.firstSeen} AS firstSeen`
    const order = this.orderFor(input, base.firstSeen)
    const items = this.rows(
      `${select} ${base.from} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`,
      ...params,
      input.limit,
      input.offset
    ).map(mapWork)
    const yearWhere = [...base.where, validWorkYear]
    const years = this.rows(
      `SELECT DISTINCT ${workYear} AS y ${base.from} WHERE ${yearWhere.join(' AND ')} ORDER BY y DESC`,
      ...base.params
    ).map((row) => Number(row.y))
    return { items, total, years }
  }

  matchingWorks(input: Filter): Work[] {
    const base = this.buildWorkScope(input)
    if (input.accountId) this.account(input.accountId)
    const where = [...base.where]
    const params = [...base.params]
    this.applyTimeFilters(input, where, params)
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const select = `SELECT w.platform, w.id, w.title, w.author, w.authorId, w.authorSecUid, w.xsecToken, w.publishedAt, w.coverUrl, w.mediaType, w.isLive, w.durationMs,
      ${base.firstSeen} AS firstSeen`
    const order = this.orderFor(input, base.firstSeen)
    return this.rows(`${select} ${base.from} ${whereSql} ORDER BY ${order} LIMIT 200000`, ...params).map(mapWork)
  }

  workCover(input: { platform: string; workId: string; coverUrl: string }): { updated: boolean } {
    const result = this.db
      .prepare('UPDATE works SET coverUrl=? WHERE platform=? AND id=?')
      .run(input.coverUrl, input.platform, input.workId)
    return { updated: Number(result.changes) > 0 }
  }

  workToken(input: { platform: string; workId: string }): string | null {
    const row = this.row(
      'SELECT xsecToken FROM works WHERE platform=? AND id=?',
      input.platform,
      input.workId
    )
    return row?.xsecToken == null ? null : String(row.xsecToken)
  }

  saveWorkToken(input: { platform: string; workId: string; token: string }): null {
    this.db
      .prepare('UPDATE works SET xsecToken=? WHERE platform=? AND id=?')
      .run(input.token, input.platform, input.workId)
    return null
  }

  workSeeds(input: { items: { platform: string; workId: string }[] }): WorkSeed[] {
    const statement = this.db.prepare(
      `SELECT platform, id, title, author, authorId, authorSecUid, publishedAt, coverUrl, mediaType, isLive, durationMs,
        likeCount, commentCount, collectCount, shareCount
       FROM works WHERE platform=? AND id=?`
    )
    const seeds: WorkSeed[] = []
    for (const item of input.items) {
      const row = statement.get(item.platform, item.workId) as Row | undefined
      if (!row) continue
      seeds.push({
        platform: String(row.platform),
        workId: String(row.id),
        title: String(row.title ?? ''),
        author: String(row.author ?? ''),
        authorId: String(row.authorId ?? ''),
        authorSecUid: row.authorSecUid == null ? null : String(row.authorSecUid),
        publishedAt: Number(row.publishedAt ?? 0),
        coverUrl: row.coverUrl == null ? null : String(row.coverUrl),
        mediaType: row.mediaType === 'gallery' ? 'gallery' : 'video',
        isLive: !!row.isLive,
        durationMs: row.durationMs == null ? null : Number(row.durationMs),
        likeCount: row.likeCount == null ? null : Number(row.likeCount),
        commentCount: row.commentCount == null ? null : Number(row.commentCount),
        collectCount: row.collectCount == null ? null : Number(row.collectCount),
        shareCount: row.shareCount == null ? null : Number(row.shareCount)
      })
    }
    return seeds
  }

  workListKind(input: { accountId: string; workId: string }): 'likes' | 'favorites' | null {
    if (
      this.row(
        'SELECT 1 FROM saved_items WHERE accountId=? AND workId=?',
        input.accountId,
        input.workId
      )
    )
      return 'favorites'
    if (
      this.row(
        'SELECT 1 FROM account_items WHERE accountId=? AND workId=?',
        input.accountId,
        input.workId
      )
    )
      return 'likes'
    return null
  }

  workType(input: { platform: string; workId: string }): { mediaType: 'gallery' | 'video' } | null {
    const row = this.row(
      'SELECT mediaType FROM works WHERE platform=? AND id=?',
      input.platform,
      input.workId
    )
    return row ? { mediaType: row.mediaType === 'gallery' ? 'gallery' : 'video' } : null
  }
}

export function libraryCommands(store: LibraryStore): StorageCommandMap {
  return {
    query: (input) => store.query(input),
    matchingWorks: (input) => store.matchingWorks(input),
    workCover: (input) => store.workCover(input),
    workToken: (input) => store.workToken(input),
    saveWorkToken: (input) => store.saveWorkToken(input),
    workListKind: (input) => store.workListKind(input),
    workSeeds: (input) => store.workSeeds(input),
    workType: (input) => store.workType(input)
  }
}
