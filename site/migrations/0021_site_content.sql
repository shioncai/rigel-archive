-- 公开站改版 (设计文档「公开站方案 · 2026-12 改版」): what the organizers add to the public site by hand, on the
-- admin's page 公开站内容 (pages/admin/site.astro). Translations go in the translations table as for the other
-- entities (entity 'post' / 'notice' / 'timeline').

-- 近况: posts from the author's accounts, copied with a link to the original; the home page shows the latest.
CREATE TABLE posts (
  id         TEXT PRIMARY KEY,
  platform   TEXT NOT NULL CHECK (platform IN ('x', 'facebook', 'other')),
  url        TEXT NOT NULL,
  author     TEXT NOT NULL,
  posted_on  TEXT NOT NULL,                                       -- YYYY-MM-DD
  body       TEXT NOT NULL,                                       -- as posted (translations: field 'body')
  release_id TEXT REFERENCES releases(id) ON DELETE SET NULL,     -- the work it is about: its cover goes with it
  hidden     INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- 置顶公告: shown at the top of the home page between its dates (before an M3, a new release).
CREATE TABLE notices (
  id         TEXT PRIMARY KEY,
  body       TEXT NOT NULL,                                       -- translations: field 'body'
  link       TEXT,
  starts_on  TEXT,                                                -- YYYY-MM-DD, inclusive; null: from now
  ends_on    TEXT,                                                -- YYYY-MM-DD, inclusive; null: until removed
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- 年表: entries of its own (活动, 名义, 音游, 其他), and changes to the entries made from the catalogue — a work's
-- release ('release:<release id>') or an event its works name ('event:<event>'): hidden, marked 重点, retitled.
CREATE TABLE timeline_entries (
  id         TEXT PRIMARY KEY,
  auto_key   TEXT UNIQUE,                                         -- null: an entry of its own
  date       TEXT,                                                -- YYYY, YYYY-MM or YYYY-MM-DD; on a change, null keeps the automatic one
  kind       TEXT CHECK (kind IN ('release', 'event', 'era', 'game', 'other')),
  title      TEXT,                                                -- translations: fields 'title', 'detail'
  detail     TEXT,
  link       TEXT,
  featured   INTEGER CHECK (featured IN (0, 1)),                  -- null: automatic (albums with a catalogue number)
  hidden     INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
