import type {
  Account,
  CollectionTask,
  FavoriteFolder,
  FavoritesTask,
  Work
} from '../../shared/contracts'
import { AppError } from '../errors'
import { BaseStore, type Row } from './base-store'
import type { StorageCommandMap } from './command-registry'

const validCursor = (cursor: string): boolean => /^[A-Za-z0-9_=\-+/:.]{1,300}$/.test(cursor)

export class CollectionStore extends BaseStore {
  checkpoint(accountId: string): { cursor: string; hasMore: boolean } | null {
    const row = this.row('SELECT cursor, hasMore FROM checkpoints WHERE accountId=?', accountId)
    return row ? { cursor: String(row.cursor), hasMore: !!row.hasMore } : null
  }

  collection(accountId: string): CollectionTask | null {
    const row = this.row('SELECT * FROM collection_tasks WHERE accountId=?', accountId)
    if (!row) return null
    return {
      id: String(row.id),
      accountId: String(row.accountId),
      platform: String(row.platform),
      mode: row.mode,
      phase: row.phase,
      status: row.status,
      cursor: String(row.cursor),
      backfillCursor: row.backfillCursor == null ? null : String(row.backfillCursor),
      pages: Number(row.pages),
      received: Number(row.received),
      added: Number(row.added),
      reason: row.reason == null ? null : String(row.reason),
      errorCode: row.errorCode == null ? null : String(row.errorCode),
      updatedAt: Number(row.updatedAt)
    }
  }

  private requireCollection(accountId: string, taskId: string): CollectionTask {
    const task = this.collection(accountId)
    if (!task || task.id !== taskId) throw new AppError('TASK_NOT_FOUND', '采集任务不存在或已被替换。')
    return task
  }

  collectionCreate(input: { accountId: string; id: string; mode: 'new' | 'full' }): CollectionTask {
    return this.tx(() => {
      const account = this.account(input.accountId)
      const previous = this.collection(input.accountId)
      const now = Date.now()
      if (input.mode === 'full' && previous && previous.status !== 'completed') {
        this.db
          .prepare(
            `UPDATE collection_tasks SET status='running', reason=NULL, errorCode=NULL, updatedAt=? WHERE accountId=? AND id=?`
          )
          .run(now, input.accountId, previous.id)
        return this.collection(input.accountId)!
      }
      if (input.mode !== 'full' && previous && previous.status !== 'completed')
        throw new AppError('TASK_INCOMPLETE', '请先继续或停止未完成的采集任务，再开始新的采集。')
      const saved = this.checkpoint(input.accountId)
      const phase = input.mode === 'new' ? 'head' : 'backfill'
      const cursor = phase === 'backfill' && saved?.hasMore ? saved.cursor : '0'
      const run =
        cursor === '0'
          ? this.nextListRun('account_items', input.accountId)
          : Number(
              this.row('SELECT listRun FROM checkpoints WHERE accountId=?', input.accountId)!.listRun
            )
      this.db.prepare('DELETE FROM collection_tasks WHERE accountId=?').run(input.accountId)
      this.db
        .prepare(
          `INSERT INTO collection_tasks(accountId, id, platform, mode, phase, status, cursor, updatedAt, listRun)
           VALUES(?,?,?,?,?,'running',?,?,?)`
        )
        .run(input.accountId, input.id, account.platform, input.mode, phase, cursor, now, run)
      return this.collection(input.accountId)!
    })
  }

  collectionAbort(input: { accountId: string; taskId: string }): null {
    this.db
      .prepare('DELETE FROM collection_tasks WHERE accountId=? AND id=?')
      .run(input.accountId, input.taskId)
    return null
  }

  collectionUpdate(input: {
    accountId: string
    taskId: string
    status: CollectionTask['status']
    reason: string | null
    errorCode?: string | null
  }): CollectionTask {
    return this.tx(() => {
      const task = this.requireCollection(input.accountId, input.taskId)
      if (input.status === 'paused' && task.status !== 'running') return task
      if (input.status === 'running' && task.status === 'completed')
        throw new AppError('NO_MORE', '本轮任务已经结束，可使用采集新增检查新增。')
      if (task.status !== 'completed')
        this.db
          .prepare(
            `UPDATE collection_tasks SET status=?, reason=?, errorCode=?, updatedAt=? WHERE accountId=? AND id=?`
          )
          .run(input.status, input.reason, input.errorCode ?? null, Date.now(), input.accountId, input.taskId)
      return this.collection(input.accountId)!
    })
  }

  // A fresh scan starts at the top. Subsequent pages keep its run and API order.
  private nextListRun(table: 'account_items' | 'saved_items', accountId: string): number {
    const row = this.row(`SELECT MAX(listRun) AS latest FROM ${table} WHERE accountId=?`, accountId)
    return Number(row?.latest ?? 0) + 1
  }

  private saveListItems(
    account: Account,
    items: Work[],
    now: number,
    source: 'likes' | 'favorites',
    mode: 'full' | 'new' | 'folder'
  ): { added: number; known: number } {
    const likes = source === 'likes'
    const table = likes ? 'account_items' : 'saved_items'
    const order = likes ? 'likeOrder' : 'favoriteOrder'
    const tasks = likes ? 'collection_tasks' : 'saved_tasks'
    // Works discovered only through folders belong after synced favorites.
    const run =
      mode === 'folder'
        ? 0
        : Number(this.row(`SELECT listRun FROM ${tasks} WHERE accountId=?`, account.id)!.listRun)
    const last = this.row(
      `SELECT MAX(${order}) AS position FROM ${table} WHERE accountId=? AND listRun=?`,
      account.id,
      run
    )
    let position = Number(last?.position ?? 0)
    let added = 0
    let known = 0
    const insert = this.db.prepare(
      `INSERT INTO ${table}(accountId, platform, workId, firstSeen, listRun, ${order})
       VALUES(?,?,?,?,?,?) ON CONFLICT(accountId, workId) DO NOTHING`
    )
    const refresh =
      mode === 'full' && run > 0
        ? this.db.prepare(
            `UPDATE ${table} SET listRun=?, ${order}=? WHERE accountId=? AND workId=? AND listRun<?`
          )
        : null
    const seen = new Set<string>()
    for (const item of items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      this.saveWork(item)
      position += 1
      const result = insert.run(account.id, account.platform, item.id, now, run, position)
      if (result.changes) added += 1
      else {
        known += 1
        refresh?.run(run, position, account.id, item.id, run)
      }
    }
    return { added, known }
  }

  saveCollectionPage(input: {
    accountId: string
    taskId: string
    remoteId: string
    checkpointCursor: string
    requestCursor: string
    traversedCursors: string[]
    items: Work[]
    cursor: string
    hasMore: boolean
  }): CollectionTask {
    return this.tx(() => {
      const account = this.account(input.accountId)
      if (!account.remoteId || account.remoteId !== input.remoteId)
        throw new AppError('IDENTITY_MISMATCH', '登录的账号与当前账号不一致，请重新登录该账号。')
      const task = this.requireCollection(input.accountId, input.taskId)
      const anchor = input.checkpointCursor
      const cursors = input.traversedCursors
      if (task.status !== 'running' || task.cursor !== anchor)
        throw new AppError('CANCELLED', '任务已暂停或断点已变化，本页未保存。')
      if (
        !cursors.length ||
        cursors.length > 6 ||
        cursors[0] !== anchor ||
        cursors.at(-1) !== input.requestCursor ||
        new Set(cursors).size !== cursors.length ||
        cursors.some((cursor) => !validCursor(cursor) || this.usedCursor(task.id, task.phase, cursor))
      )
        throw new AppError('CURSOR_STALLED', '分页探查路径无效或出现循环，原断点未推进。')
      if (
        input.hasMore &&
        (!input.items.length ||
          cursors.includes(input.cursor) ||
          this.usedCursor(task.id, task.phase, input.cursor))
      )
        throw new AppError('CURSOR_STALLED', '出现重复游标或异常空页，已暂停且未推进断点。')
      const insertCursor = this.db.prepare('INSERT INTO collection_cursors VALUES(?,?,?)')
      for (const cursor of cursors) insertCursor.run(task.id, task.phase, cursor)
      const now = Date.now()
      const result = this.saveListItems(account, input.items, now, 'likes', task.mode)
      let phase = task.phase
      let cursor = input.cursor
      let status: CollectionTask['status'] = 'running'
      let reason: string | null = null
      if (task.phase === 'head') {
        if (result.known > 0) {
          status = 'completed'
          reason =
            result.added > 0
              ? '已采集新增内容，遇到已采集过的作品后停止。'
              : '没有新增内容，已遇到已采集过的作品。'
          cursor = '0'
        } else if (!input.hasMore) {
          status = 'completed'
          reason = '平台已返回列表末尾，没有更多新增。'
          cursor = '0'
        }
      } else {
        this.db
          .prepare(
            `INSERT INTO checkpoints(accountId, cursor, hasMore, listRun)
             SELECT accountId, ?, ?, listRun FROM collection_tasks WHERE accountId=?
             ON CONFLICT(accountId) DO UPDATE SET cursor=excluded.cursor, hasMore=excluded.hasMore,
               listRun=excluded.listRun`
          )
          .run(input.hasMore ? input.cursor : '0', input.hasMore ? 1 : 0, input.accountId)
        if (!input.hasMore) {
          status = 'completed'
          reason = '平台已返回列表末尾。'
          cursor = '0'
        }
      }
      this.db
        .prepare(
          `UPDATE collection_tasks SET phase=?, cursor=?, status=?, pages=pages+1, received=received+?, added=added+?,
            reason=?, errorCode=NULL, updatedAt=? WHERE accountId=? AND id=?`
        )
        .run(
          phase,
          cursor,
          status,
          input.items.length,
          result.added,
          reason,
          now,
          input.accountId,
          task.id
        )
      return this.collection(input.accountId)!
    })
  }

  private usedCursor(taskId: string, phase: string, cursor: string): boolean {
    return !!this.row(
      'SELECT 1 FROM collection_cursors WHERE taskId=? AND phase=? AND cursor=?',
      taskId,
      phase,
      cursor
    )
  }

  private usedSavedCursor(taskId: string, scope: string, cursor: string): boolean {
    return !!this.row(
      'SELECT 1 FROM saved_cursors WHERE taskId=? AND scope=? AND cursor=?',
      taskId,
      scope,
      cursor
    )
  }

  // -------------------------------------------------------------- favorites

  favorites(accountId: string): FavoritesTask | null {
    const row = this.row('SELECT * FROM saved_tasks WHERE accountId=?', accountId)
    if (!row) return null
    const counts = this.row(
      `SELECT count(*) AS foldersTotal, COALESCE(sum(completed),0) AS foldersDone FROM saved_jobs WHERE taskId=?`,
      String(row.id)
    ) as Row
    let folderTitle: string | null = null
    if (row.folderId) {
      const folder = this.row(
        'SELECT title FROM saved_folders WHERE accountId=? AND id=?',
        accountId,
        String(row.folderId)
      )
      folderTitle = folder ? String(folder.title) : null
    }
    return {
      id: String(row.id),
      accountId: String(row.accountId),
      platform: String(row.platform),
      stage: row.stage,
      folderId: row.folderId == null ? null : String(row.folderId),
      folderTitle,
      cursor: String(row.cursor),
      status: row.status,
      pages: Number(row.pages),
      received: Number(row.received),
      added: Number(row.added),
      foldersDone: Number(counts.foldersDone),
      foldersTotal: Number(counts.foldersTotal),
      reason: row.reason == null ? null : String(row.reason),
      errorCode: row.errorCode == null ? null : String(row.errorCode),
      updatedAt: Number(row.updatedAt)
    }
  }

  private requireFavorites(accountId: string, taskId: string): FavoritesTask {
    const task = this.favorites(accountId)
    if (!task || task.id !== taskId) throw new AppError('TASK_NOT_FOUND', '收藏同步任务不存在或已被替换。')
    return task
  }

  favoritesCreate(input: { accountId: string; id: string; stage?: 'all' | 'new' }): FavoritesTask {
    return this.tx(() => {
      const account = this.account(input.accountId)
      const run = this.nextListRun('saved_items', input.accountId)
      this.db.prepare('DELETE FROM saved_tasks WHERE accountId=?').run(input.accountId)
      this.db
        .prepare(
          `INSERT INTO saved_tasks(accountId, id, platform, stage, folderId, cursor, status, updatedAt, listRun)
           VALUES(?,?,?,?,NULL,'0','running',?,?)`
        )
        .run(input.accountId, input.id, account.platform, input.stage ?? 'all', Date.now(), run)
      return this.favorites(input.accountId)!
    })
  }

  favoritesAbort(input: { accountId: string; taskId: string }): null {
    this.db
      .prepare('DELETE FROM saved_tasks WHERE accountId=? AND id=?')
      .run(input.accountId, input.taskId)
    return null
  }

  favoritesUpdate(input: {
    accountId: string
    taskId: string
    status: FavoritesTask['status']
    reason: string | null
    errorCode?: string | null
  }): FavoritesTask {
    return this.tx(() => {
      const task = this.requireFavorites(input.accountId, input.taskId)
      if (input.status === 'paused' && task.status !== 'running') return task
      if (input.status === 'running' && task.status === 'completed')
        throw new AppError('NO_MORE', '本轮收藏采集已经完成，可使用采集新增检查新增。')
      if (task.status !== 'completed')
        this.db
          .prepare(
            `UPDATE saved_tasks SET status=?, reason=?, errorCode=?, updatedAt=? WHERE accountId=? AND id=?`
          )
          .run(input.status, input.reason, input.errorCode ?? null, Date.now(), input.accountId, input.taskId)
      return this.favorites(input.accountId)!
    })
  }

  private nextJob(taskId: string): { folderId: string; cursor: string } | null {
    const row = this.row(
      'SELECT folderId, cursor FROM saved_jobs WHERE taskId=? AND completed=0 ORDER BY position ASC LIMIT 1',
      taskId
    )
    return row ? { folderId: String(row.folderId), cursor: String(row.cursor) } : null
  }

  favoritesSavePage(input: {
    accountId: string
    taskId: string
    remoteId: string
    stage: 'all' | 'new' | 'folders' | 'folder'
    folderId: string | null
    requestCursor: string
    cursor: string
    hasMore: boolean
    items?: Work[]
    folders?: { id: string; title: string; remoteCount: number; coverUrl?: string | null }[]
    traversedCursors?: string[]
  }): FavoritesTask {
    return this.tx(() => {
      const account = this.account(input.accountId)
      if (!account.remoteId || account.remoteId !== input.remoteId)
        throw new AppError('IDENTITY_MISMATCH', '登录的账号与当前账号不一致，请重新登录该账号。')
      const task = this.requireFavorites(input.accountId, input.taskId)
      if (task.status !== 'running') throw new AppError('CANCELLED', '任务已暂停或停止，本页未保存。')
      if (
        task.stage !== input.stage ||
        (input.stage === 'folder' && task.folderId !== input.folderId)
      )
        throw new AppError('CANCELLED', '收藏同步阶段已变化，本页未保存。')
      const scope = `${input.stage}:${input.folderId ?? ''}`
      const cursors = input.traversedCursors ?? [input.requestCursor]
      if (
        !cursors.length ||
        cursors.length > 6 ||
        cursors[0] !== task.cursor ||
        cursors.at(-1) !== input.requestCursor ||
        new Set(cursors).size !== cursors.length ||
        cursors.some(
          (cursor) => !validCursor(cursor) || this.usedSavedCursor(task.id, scope, cursor)
        )
      )
        throw new AppError('CURSOR_STALLED', '收藏分页探查路径无效或出现循环，原断点未推进。')
      const listed =
        input.stage === 'folders' ? (input.folders?.length ?? 0) : (input.items?.length ?? 0)
      if (
        input.hasMore &&
        (!listed ||
          cursors.includes(input.cursor) ||
          this.usedSavedCursor(task.id, scope, input.cursor))
      )
        throw new AppError('CURSOR_STALLED', '收藏分页出现重复游标或异常空页，已暂停且未推进断点。')
      const insertCursor = this.db.prepare('INSERT INTO saved_cursors VALUES(?,?,?)')
      for (const cursor of cursors) insertCursor.run(task.id, scope, cursor)
      const now = Date.now()
      let added = 0
      let received = 0
      let stage = input.stage
      let folderId = input.folderId
      let cursor = input.cursor
      let status: FavoritesTask['status'] = 'running'
      let reason: string | null = null

      if (input.stage === 'all') {
        const items = input.items ?? []
        received = items.length
        added = this.saveListItems(account, items, now, 'favorites', 'full').added
        if (!input.hasMore) {
          stage = 'folders'
          cursor = '0'
          folderId = null
        }
      } else if (input.stage === 'new') {
        const items = input.items ?? []
        received = items.length
        const saved = this.saveListItems(account, items, now, 'favorites', 'new')
        added = saved.added
        if (saved.known > 0 || !input.hasMore) {
          status = 'completed'
          cursor = '0'
          reason =
            saved.known > 0
              ? added > 0
                ? '已采集新增收藏，遇到已收藏作品后停止。'
                : '没有新增收藏，已遇到已收藏作品。'
              : '平台已返回列表末尾，没有更多新增。'
        }
      } else if (input.stage === 'folders') {
        const folders = input.folders ?? []
        received = folders.length
        const findFolder = this.db.prepare('SELECT 1 FROM saved_folders WHERE accountId=? AND id=?')
        const upsertFolder = this.db.prepare(
          `INSERT INTO saved_folders(accountId, id, title, remoteCount, coverUrl, seenRun) VALUES(?,?,?,?,?,?)
           ON CONFLICT(accountId, id) DO UPDATE SET
            title=excluded.title, remoteCount=excluded.remoteCount,
            coverUrl=COALESCE(excluded.coverUrl, saved_folders.coverUrl), seenRun=excluded.seenRun`
        )
        const maxPosition = Number(
          (this.row('SELECT COALESCE(max(position),0) AS m FROM saved_jobs WHERE taskId=?', task.id) as Row).m
        )
        let position = maxPosition
        const insertJob = this.db.prepare(
          `INSERT OR IGNORE INTO saved_jobs(taskId, folderId, position, cursor, completed) VALUES(?,?,?,'0',0)`
        )
        const jobExists = this.db.prepare('SELECT 1 FROM saved_jobs WHERE taskId=? AND folderId=?')
        const seenThisPage = new Set<string>()
        for (const folder of folders) {
          if (seenThisPage.has(folder.id)) continue
          seenThisPage.add(folder.id)
          if (!findFolder.get(account.id, folder.id)) added += 1
          if (!jobExists.get(task.id, folder.id)) {
            position += 1
            insertJob.run(task.id, folder.id, position)
          }
          upsertFolder.run(
            account.id,
            folder.id,
            folder.title,
            folder.remoteCount,
            folder.coverUrl ?? null,
            task.id
          )
        }
        if (!input.hasMore) {
          this.db
            .prepare(
              'DELETE FROM saved_members WHERE accountId=? AND folderId NOT IN (SELECT id FROM saved_folders WHERE accountId=? AND seenRun=?)'
            )
            .run(account.id, account.id, task.id)
          this.db.prepare('DELETE FROM saved_folders WHERE accountId=? AND seenRun<>?').run(account.id, task.id)
          this.db
            .prepare(
              'DELETE FROM saved_jobs WHERE taskId=? AND folderId NOT IN (SELECT id FROM saved_folders WHERE accountId=?)'
            )
            .run(task.id, account.id)
          const next = this.nextJob(task.id)
          if (next) {
            stage = 'folder'
            folderId = next.folderId
            cursor = next.cursor
          } else {
            status = 'completed'
            folderId = null
            cursor = '0'
            reason = '收藏与收藏夹已同步完成。'
          }
        }
      } else {
        const items = input.items ?? []
        const folder = input.folderId!
        received = items.length
        added = this.saveListItems(account, items, now, 'favorites', 'folder').added
        const insertMember = this.db.prepare(
          `INSERT INTO saved_members(accountId, folderId, platform, workId, seenRun, folderOrder)
           VALUES(?,?,?,?,?,?) ON CONFLICT(accountId, folderId, workId) DO UPDATE SET
             seenRun=excluded.seenRun, platform=excluded.platform, folderOrder=excluded.folderOrder
           WHERE saved_members.seenRun<>excluded.seenRun`
        )
        for (const [index, item] of items.entries()) {
          insertMember.run(account.id, folder, account.platform, item.id, task.id, task.received + index)
        }
        this.db
          .prepare('UPDATE saved_jobs SET cursor=? WHERE taskId=? AND folderId=?')
          .run(input.cursor, task.id, folder)
        if (!input.hasMore) {
          this.db
            .prepare('UPDATE saved_jobs SET completed=1, cursor=? WHERE taskId=? AND folderId=?')
            .run(input.cursor, task.id, folder)
          this.db
            .prepare('DELETE FROM saved_members WHERE accountId=? AND folderId=? AND seenRun<>?')
            .run(account.id, folder, task.id)
          const next = this.nextJob(task.id)
          if (next) {
            stage = 'folder'
            folderId = next.folderId
            cursor = next.cursor
          } else {
            status = 'completed'
            folderId = null
            cursor = '0'
            reason = '收藏与收藏夹已同步完成。'
          }
        }
      }
      this.db
        .prepare(
          `UPDATE saved_tasks SET stage=?, folderId=?, cursor=?, status=?, pages=pages+1, received=received+?,
            added=added+?, reason=?, errorCode=NULL, updatedAt=? WHERE accountId=? AND id=?`
        )
        .run(stage, folderId, cursor, status, received, added, reason, now, account.id, task.id)
      return this.favorites(account.id)!
    })
  }

  favoriteFolders(accountId: string): FavoriteFolder[] {
    return this.rows(
      `SELECT f.id, f.title, f.remoteCount, f.coverUrl,
        (SELECT count(*) FROM saved_members m WHERE m.accountId=f.accountId AND m.folderId=f.id) AS localCount
       FROM saved_folders f WHERE f.accountId=? ORDER BY f.title, f.id`,
      accountId
    ).map((row) => ({
      id: String(row.id),
      title: String(row.title),
      remoteCount: Number(row.remoteCount),
      localCount: Number(row.localCount),
      coverUrl: row.coverUrl == null ? null : String(row.coverUrl)
    }))
  }

  accountItemRemove(input: {
    accountId: string
    platform: string
    workId: string
  }): { removed: number } {
    if (this.mode !== 'online') throw new AppError('INVALID_COMMAND', '仅在线库支持修改喜欢列表。')
    const result = this.db
      .prepare('DELETE FROM account_items WHERE accountId=? AND platform=? AND workId=?')
      .run(input.accountId, input.platform, input.workId)
    return { removed: Number(result.changes) }
  }

  savedItemRemove(input: {
    accountId: string
    platform: string
    workId: string
  }): { removed: number } {
    if (this.mode !== 'online') throw new AppError('INVALID_COMMAND', '仅在线库支持修改收藏列表。')
    return this.tx(() => {
      const members = this.db
        .prepare('DELETE FROM saved_members WHERE accountId=? AND platform=? AND workId=?')
        .run(input.accountId, input.platform, input.workId)
      const items = this.db
        .prepare('DELETE FROM saved_items WHERE accountId=? AND platform=? AND workId=?')
        .run(input.accountId, input.platform, input.workId)
      return { removed: Number(members.changes) + Number(items.changes) }
    })
  }
}

export function collectionCommands(store: CollectionStore): StorageCommandMap {
  return {
    checkpoint: (input) => store.checkpoint(input.accountId),
    collection: (input) => store.collection(input.accountId),
    collectionCreate: (input) => store.collectionCreate(input),
    collectionUpdate: (input) => store.collectionUpdate(input),
    collectionAbort: (input) => store.collectionAbort(input),
    saveCollectionPage: (input) => store.saveCollectionPage(input),
    favorites: (input) => store.favorites(input.accountId),
    favoritesCreate: (input) => store.favoritesCreate(input),
    favoritesUpdate: (input) => store.favoritesUpdate(input),
    favoritesAbort: (input) => store.favoritesAbort(input),
    favoritesSavePage: (input) => store.favoritesSavePage(input),
    favoriteFolders: (input) => store.favoriteFolders(input.accountId),
    accountItemRemove: (input) => store.accountItemRemove(input),
    savedItemRemove: (input) => store.savedItemRemove(input)
  }
}
