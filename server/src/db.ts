import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type DB = DatabaseSync

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  phone         TEXT UNIQUE,
  email         TEXT UNIQUE,
  -- 自定义账号（既不是手机号也不是邮箱时使用）；唯一索引见 migrate()
  username      TEXT,
  password_hash TEXT NOT NULL,
  credits       INTEGER NOT NULL DEFAULT 0,
  vip_until     INTEGER NOT NULL DEFAULT 0,
  max_devices   INTEGER,
  disabled      INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

-- 设备绑定（机器码）
CREATE TABLE IF NOT EXISTS devices (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  machine_id TEXT NOT NULL,
  name       TEXT,
  created_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  PRIMARY KEY (user_id, machine_id)
);

-- 卡密：kind=credits 时 amount 为积分；kind=vip 时 amount 为会员天数
CREATE TABLE IF NOT EXISTS licenses (
  code        TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('credits', 'vip')),
  amount      INTEGER NOT NULL,
  batch       TEXT,
  note        TEXT,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER,
  redeemed_by INTEGER REFERENCES users(id),
  redeemed_at INTEGER
);

-- 积分流水：delta 为正表示入账，负表示扣费；ref_id 指向被退款的那条扣费记录
CREATE TABLE IF NOT EXISTS credit_ledger (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  delta      INTEGER NOT NULL,
  balance    INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  sku        TEXT,
  note       TEXT,
  ref_id     INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_user ON credit_ledger(user_id, id);

CREATE TABLE IF NOT EXISTS douyin_accounts (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id            INTEGER NOT NULL REFERENCES users(id),
  open_id            TEXT NOT NULL UNIQUE,
  nickname           TEXT,
  avatar             TEXT,
  scope              TEXT,
  access_token       TEXT NOT NULL,
  refresh_token      TEXT NOT NULL,
  expires_at         INTEGER NOT NULL,
  refresh_expires_at INTEGER NOT NULL,
  status             TEXT NOT NULL DEFAULT 'active',
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dy_acc_user ON douyin_accounts(user_id);

-- 抖音 Webhook 事件（按 msg_id 去重）。direction=in 为客户发来的互动
CREATE TABLE IF NOT EXISTS douyin_events (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  msg_id          TEXT NOT NULL UNIQUE,
  user_id         INTEGER REFERENCES users(id),
  account_open_id TEXT,
  event           TEXT NOT NULL,
  kind            TEXT NOT NULL,
  direction       TEXT NOT NULL DEFAULT 'in',
  from_open_id    TEXT,
  nickname        TEXT,
  avatar          TEXT,
  text            TEXT,
  item_id         TEXT,
  comment_id      TEXT,
  conversation_id TEXT,
  server_msg_id   TEXT,
  raw             TEXT NOT NULL,
  event_time      INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  reply_text      TEXT,
  replied_at      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_dy_evt_user ON douyin_events(user_id, id);

-- 关键词获客：通过官方「关键词视频搜索」拉到的他人视频评论（同一账号按 comment_id 去重）
CREATE TABLE IF NOT EXISTS douyin_search_comments (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL REFERENCES users(id),
  account_open_id TEXT NOT NULL,
  keyword         TEXT,
  sec_item_id     TEXT NOT NULL,
  item_title      TEXT,
  item_url        TEXT,
  comment_id      TEXT NOT NULL,
  commenter_id    TEXT,
  text            TEXT NOT NULL,
  comment_time    INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  reply_text      TEXT,
  replied_at      INTEGER,
  UNIQUE (account_open_id, comment_id)
);
CREATE INDEX IF NOT EXISTS idx_dy_sc_replied ON douyin_search_comments(account_open_id, replied_at);
`

/**
 * 增量迁移：老库的 users 表没有 username 列。
 * SQLite 的 ADD COLUMN 不能带 UNIQUE，唯一性用独立索引保证（新库同样走这里）。
 */
function migrate(db: DB) {
  const cols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[]
  if (!cols.some((c) => c.name === 'username')) db.exec('ALTER TABLE users ADD COLUMN username TEXT')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username)')
}

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
  db.exec(SCHEMA)
  migrate(db)
  return db
}

/**
 * 同步事务：node:sqlite 是同步 API，单进程内天然串行，BEGIN IMMEDIATE 防止多进程并发写。
 * 可重入：已在事务内时直接执行 fn，由最外层负责提交或回滚。
 */
export function tx<T>(db: DB, fn: () => T): T {
  if (db.isTransaction) return fn()
  db.exec('BEGIN IMMEDIATE')
  try {
    const r = fn()
    db.exec('COMMIT')
    return r
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
