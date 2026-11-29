-- 乐曲之间的关系 (2026-11-28). A song (乐曲) is one piece of music; every recording of it is one of its tracks.
-- A track's place among the song's other recordings («BMS 版», «伴奏版», «与 SOLROS 版同一录音») is written in
-- recording_note and shown on the song page. tracks.version_label stays part of the track's title («v2.4»).
ALTER TABLE tracks ADD COLUMN recording_note TEXT;

-- A piece that is not the same song but comes from another one: song_id … related_id.
--   based_on  song_id is a new piece built on related_id (a new arrangement with its own title)
--   part_of   song_id is a part of related_id (a movement of a suite, a section of a full version)
--   medley    song_id is a medley or crossfade that contains related_id (an XFD)
--   related   the two belong together in another way (the note says how)
--   distinct  checked: the same title, but not the same piece (another composer's, another cue); not shown
--             publicly, it keeps the pair out of the merge candidates
-- Rows are created, changed and deleted through ChangeSet (entity song_link), so they can be undone; songs are
-- never deleted while rows point at them (lib/songs.ts moves or deletes the rows first).
CREATE TABLE song_links (
  id         TEXT PRIMARY KEY,
  song_id    TEXT NOT NULL REFERENCES songs(id),
  related_id TEXT NOT NULL REFERENCES songs(id),
  kind       TEXT NOT NULL CHECK (kind IN ('based_on', 'part_of', 'medley', 'related', 'distinct')),
  note       TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  CHECK (song_id != related_id)
);
CREATE INDEX song_links_song ON song_links (song_id);
CREATE INDEX song_links_related ON song_links (related_id);
