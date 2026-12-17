-- 管理后台整理 (2026-12): what the public site shows that only the source could change until now, made editable
-- on the admin's page 公开站内容 (pages/admin/site.astro).

-- 资料库: the category a file is listed under, chosen by the organizers. Null: by the kind of file (lib/public/
-- archive.ts: web pages, videos, MIDI, BMS charts; 用途 score → 乐谱); 'none': not listed.
ALTER TABLE files ADD COLUMN archive TEXT CHECK (archive IN ('web', 'video', 'midi', 'chart', 'score', 'none'));

-- 关于页「更新记录」: one line per change, in each language (an empty one falls back to Chinese).
CREATE TABLE changelog (
  id         TEXT PRIMARY KEY,
  date       TEXT NOT NULL,                                       -- YYYY-MM-DD
  body_zh    TEXT NOT NULL,
  body_ja    TEXT,
  body_en    TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

INSERT INTO changelog (id, date, body_zh, body_ja, body_en) VALUES
  ('log_20260930', '2026-09-30', '公开站第一版：作品页与播放。', '公開サイト第 1 版：作品ページと再生。', 'First version of the public site: work pages and playback.'),
  ('log_20261014', '2026-10-14', '点播放器的封面可以打开「正在播放」：歌词、.lrc 歌词文件与波形。', 'プレーヤーのジャケットから「再生中」を開けるように：歌詞、.lrc ファイル、波形。', 'The player’s cover opens Now Playing: lyrics, .lrc files and a waveform.'),
  ('log_20261129', '2026-11-29', '合辑整理完成，全部资料上线。', 'コレクションの整理が完了し、すべての資料を公開。', 'The compilation was sorted out and all of its material went online.'),
  ('log_20261208', '2026-12-08', '作品页的附件改为折叠的文件夹，每个文件一行。', '作品ページの添付ファイルを、折りたたんだフォルダとファイルごとの 1 行で表示するように。', 'Attachments on work pages became closed folders, one row per file.'),
  ('log_20261216', '2026-12-16', '公开站改版：新的首页、作品库、乐曲索引、年表、资料库与官网博物馆、搜索；夜蓝、墨黑、晨曦三种配色。', 'サイトをリニューアル：トップ、作品一覧、楽曲索引、年表、資料庫と公式サイト博物館、検索を一新。夜藍・墨黒・暁の 3 つの配色。', 'Redesign: new home page, works, song index, timeline, archive with the official-site museum, and search; three palettes (Night, Ink, Dawn).');

-- Site texts and links (lib/site-settings.ts): the circle's accounts, the contact address and the about page's
-- paragraphs. A key not here keeps the default written in the code.
CREATE TABLE site_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
