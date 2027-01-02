import type { DatabaseSync } from 'node:sqlite'

export const SCHEMA_VERSION = 2
export const LOCAL_SCHEMA_VERSION = 4

export interface StorageMigration {
  version: number
  up(db: DatabaseSync): void
}

const migrations: Record<'online' | 'local', StorageMigration[]> = {
  online: [
    {
      version: 2,
      up(db) {
        db.exec(`
          CREATE INDEX download_queue ON download_task_items(taskId, status, position);
          CREATE INDEX download_active_work ON download_task_items(platform, workId) WHERE status='inflight';
        `)
      }
    }
  ],
  local: [
    {
      version: 2,
      up(db) {
        // Unreleased: reset tag storage to the normalized schema without migrating old tags.
        db.exec(`
          DROP TABLE IF EXISTS local_work_tags;
          DROP TABLE IF EXISTS local_tags;
          CREATE TABLE local_tags (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL UNIQUE
          );
          CREATE TABLE local_work_tags (
            platform TEXT NOT NULL,
            workId TEXT NOT NULL,
            tagId INTEGER NOT NULL REFERENCES local_tags(id) ON DELETE CASCADE,
            PRIMARY KEY(platform, workId, tagId)
          ) WITHOUT ROWID;
          CREATE INDEX local_work_tags_tag ON local_work_tags(tagId, platform, workId);
        `)
      }
    },
    {
      version: 3,
      up(db) {
        db.exec(`
          CREATE TABLE IF NOT EXISTS local_accounts (
            accountId TEXT PRIMARY KEY,
            platform TEXT NOT NULL,
            name TEXT NOT NULL,
            nickname TEXT,
            avatarUrl TEXT,
            remoteId TEXT,
            updatedAt INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS local_items_source_account ON local_items(sourceAccountId);
        `)
      }
    },
    {
      version: 4,
      up(db) {
        db.exec(`
          CREATE INDEX IF NOT EXISTS local_items_downloaded
            ON local_items(COALESCE(completedAt, updatedAt) DESC, workId DESC, platform DESC);
          DROP INDEX IF EXISTS local_items_published;
          CREATE INDEX local_items_published ON local_items(publishedAt DESC, workId DESC, platform DESC);
        `)
      }
    }
  ]
}

export const interactionSchema = `
CREATE TABLE IF NOT EXISTS interaction_tasks (
  id TEXT PRIMARY KEY,
  accountId TEXT NOT NULL,
  platform TEXT NOT NULL,
  action TEXT NOT NULL,
  source TEXT,
  status TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  pending INTEGER NOT NULL DEFAULT 0,
  inflight INTEGER NOT NULL DEFAULT 0,
  success INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  errorReason TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  finishedAt INTEGER
);
CREATE INDEX IF NOT EXISTS interaction_tasks_queue
  ON interaction_tasks(status, createdAt, id);
CREATE TABLE IF NOT EXISTS interaction_task_items (
  taskId TEXT NOT NULL REFERENCES interaction_tasks(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  coverUrl TEXT,
  position INTEGER NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  errorCode TEXT,
  updatedAt INTEGER NOT NULL,
  PRIMARY KEY(taskId, platform, workId),
  UNIQUE(taskId, position)
);
CREATE INDEX IF NOT EXISTS interaction_task_items_status
  ON interaction_task_items(taskId, status, position);
`

export const onlineSchema = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  remoteId TEXT,
  nickname TEXT,
  avatarUrl TEXT,
  createdAt INTEGER NOT NULL,
  lastVerifiedAt INTEGER,
  UNIQUE(platform, remoteId)
);

CREATE TABLE works (
  platform TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  authorId TEXT NOT NULL DEFAULT '',
  authorSecUid TEXT,
  xsecToken TEXT,
  publishedAt INTEGER NOT NULL DEFAULT 0,
  coverUrl TEXT,
  mediaType TEXT NOT NULL DEFAULT 'video',
  isLive INTEGER NOT NULL DEFAULT 0,
  durationMs INTEGER,
  likeCount INTEGER,
  commentCount INTEGER,
  collectCount INTEGER,
  shareCount INTEGER,
  PRIMARY KEY(platform, id)
);
CREATE INDEX works_published ON works(publishedAt DESC, platform, id);
CREATE TABLE work_tags (
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY(platform, workId, tag)
);

CREATE TABLE account_items (
  accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  firstSeen INTEGER NOT NULL,
  likeOrder INTEGER NOT NULL DEFAULT 0,
  listRun INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(accountId, workId)
);
CREATE INDEX account_items_work ON account_items(platform, workId);
CREATE INDEX account_items_collected ON account_items(accountId, firstSeen DESC, workId DESC);
CREATE INDEX account_items_order ON account_items(accountId, listRun DESC, likeOrder);

CREATE TABLE checkpoints (
  accountId TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  cursor TEXT NOT NULL,
  hasMore INTEGER NOT NULL,
  listRun INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE collection_tasks (
  accountId TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL,
  mode TEXT NOT NULL,
  phase TEXT NOT NULL,
  status TEXT NOT NULL,
  cursor TEXT NOT NULL,
  backfillCursor TEXT,
  pages INTEGER NOT NULL DEFAULT 0,
  received INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  errorCode TEXT,
  updatedAt INTEGER NOT NULL,
  listRun INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE collection_cursors (
  taskId TEXT NOT NULL REFERENCES collection_tasks(id) ON DELETE CASCADE,
  phase TEXT NOT NULL,
  cursor TEXT NOT NULL,
  PRIMARY KEY(taskId, phase, cursor)
);

CREATE TABLE saved_items (
  accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  firstSeen INTEGER NOT NULL,
  listRun INTEGER NOT NULL DEFAULT 0,
  favoriteOrder INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(accountId, workId)
);
CREATE INDEX saved_items_work ON saved_items(platform, workId);
CREATE INDEX saved_items_order ON saved_items(accountId, listRun DESC, favoriteOrder);

CREATE TABLE saved_folders (
  accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  remoteCount INTEGER NOT NULL DEFAULT 0,
  coverUrl TEXT,
  seenRun TEXT NOT NULL,
  PRIMARY KEY(accountId, id)
);

CREATE TABLE saved_members (
  accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  folderId TEXT NOT NULL,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  seenRun TEXT NOT NULL,
  folderOrder INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(accountId, folderId, workId)
);
CREATE INDEX saved_members_work ON saved_members(platform, workId);
CREATE INDEX saved_members_order ON saved_members(accountId, folderId, folderOrder);

CREATE TABLE saved_tasks (
  accountId TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL,
  stage TEXT NOT NULL,
  folderId TEXT,
  cursor TEXT NOT NULL,
  status TEXT NOT NULL,
  pages INTEGER NOT NULL DEFAULT 0,
  received INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  errorCode TEXT,
  updatedAt INTEGER NOT NULL,
  listRun INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE saved_jobs (
  taskId TEXT NOT NULL REFERENCES saved_tasks(id) ON DELETE CASCADE,
  folderId TEXT NOT NULL,
  position INTEGER NOT NULL,
  cursor TEXT NOT NULL DEFAULT '0',
  completed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(taskId, folderId)
);
CREATE TABLE saved_cursors (
  taskId TEXT NOT NULL REFERENCES saved_tasks(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  cursor TEXT NOT NULL,
  PRIMARY KEY(taskId, scope, cursor)
);

CREATE TABLE playback_progress (
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  seconds REAL NOT NULL DEFAULT 0,
  slide INTEGER NOT NULL DEFAULT 0,
  musicSeconds REAL NOT NULL DEFAULT 0,
  updatedAt INTEGER NOT NULL,
  PRIMARY KEY(platform, workId)
);

CREATE TABLE download_tasks (
  id TEXT PRIMARY KEY,
  accountId TEXT NOT NULL,
  platform TEXT NOT NULL,
  source TEXT,
  status TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  pending INTEGER NOT NULL DEFAULT 0,
  inflight INTEGER NOT NULL DEFAULT 0,
  success INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  errorReason TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  finishedAt INTEGER
);
CREATE TABLE download_task_items (
  taskId TEXT NOT NULL REFERENCES download_tasks(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  coverUrl TEXT,
  position INTEGER NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  errorCode TEXT,
  updatedAt INTEGER NOT NULL,
  PRIMARY KEY(taskId, platform, workId),
  UNIQUE(taskId, position)
);
${interactionSchema}
`

export const localSchema = `
CREATE TABLE local_items (
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  authorId TEXT NOT NULL DEFAULT '',
  authorSecUid TEXT,
  publishedAt INTEGER NOT NULL DEFAULT 0,
  coverUrl TEXT,
  mediaType TEXT NOT NULL DEFAULT 'video',
  isLive INTEGER NOT NULL DEFAULT 0,
  durationMs INTEGER,
  likeCount INTEGER,
  commentCount INTEGER,
  collectCount INTEGER,
  shareCount INTEGER,
  sourceUrl TEXT,
  sourceAccountId TEXT,
  sourceType TEXT,
  status TEXT NOT NULL,
  totalFiles INTEGER NOT NULL DEFAULT 0,
  completedFiles INTEGER NOT NULL DEFAULT 0,
  totalBytes INTEGER NOT NULL DEFAULT 0,
  downloadedBytes INTEGER NOT NULL DEFAULT 0,
  videoWidth INTEGER,
  videoHeight INTEGER,
  videoFps INTEGER,
  videoBitrate INTEGER,
  videoCodec TEXT,
  qualityLabel TEXT,
  errorReason TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  completedAt INTEGER,
  PRIMARY KEY(platform, workId)
);
CREATE INDEX local_items_updated ON local_items(updatedAt DESC, workId DESC);
CREATE INDEX local_items_published ON local_items(publishedAt DESC, workId DESC);
CREATE INDEX local_items_source_account ON local_items(sourceAccountId);

CREATE TABLE local_accounts (
  accountId TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  nickname TEXT,
  avatarUrl TEXT,
  remoteId TEXT,
  updatedAt INTEGER NOT NULL
);

CREATE TABLE local_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  kind TEXT NOT NULL,
  indexNo INTEGER NOT NULL DEFAULT 0,
  fileName TEXT NOT NULL,
  filePath TEXT NOT NULL,
  mimeType TEXT,
  sizeBytes INTEGER,
  downloadedBytes INTEGER NOT NULL DEFAULT 0,
  width INTEGER,
  height INTEGER,
  status TEXT NOT NULL,
  error TEXT,
  createdAt INTEGER NOT NULL,
  completedAt INTEGER
);
CREATE UNIQUE INDEX local_files_key ON local_files(platform, workId, kind, indexNo);

CREATE TABLE local_folders (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL UNIQUE);
CREATE TABLE local_members (
  folderId INTEGER NOT NULL REFERENCES local_folders(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  PRIMARY KEY(folderId, platform, workId)
);
CREATE INDEX local_members_work ON local_members(platform, workId);
CREATE TABLE local_tags (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE local_work_tags (
  platform TEXT NOT NULL,
  workId TEXT NOT NULL,
  tagId INTEGER NOT NULL REFERENCES local_tags(id) ON DELETE CASCADE,
  PRIMARY KEY(platform, workId, tagId)
) WITHOUT ROWID;
CREATE INDEX local_work_tags_tag ON local_work_tags(tagId, platform, workId);
`

export const localAccountColumns = 'accountId, platform, name, nickname, avatarUrl, remoteId, updatedAt'

/**
 * Opens are idempotent: a brand-new database starts from the base schema at
 * version 1, then every migration newer than the stored version is applied in
 * order. Add new schema changes as an entry in `migrations` instead of editing
 * the ladder below.
 */
export function migrate(db: DatabaseSync, mode: 'online' | 'local'): void {
  const target = mode === 'local' ? LOCAL_SCHEMA_VERSION : SCHEMA_VERSION
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
  if (version > target) throw new Error('Database version is newer than this application')
  if (version < target) {
    db.exec('BEGIN IMMEDIATE')
    try {
      if (version === 0) db.exec(mode === 'local' ? localSchema : onlineSchema)
      for (const migration of migrations[mode]) {
        if (migration.version > version && migration.version <= target) migration.up(db)
      }
      db.exec(`PRAGMA user_version=${target}`)
      db.exec('COMMIT')
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        /* keep original error */
      }
      throw error
    }
  }
  if (mode === 'online') db.exec(interactionSchema)
}
