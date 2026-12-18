-- 版本的公开备注 / 管理备注 and 首发活动 (2026-12-18).
--
-- editions.note is shown to visitors (作品页「本站备注」, 版本对照「各版本说明」), in Chinese, with its translations in
-- the translations table (entity 'edition', field 'note'). What only the organizers should read — where a file was
-- taken from, how it was matched — goes in admin_note, which no public page reads.
ALTER TABLE editions ADD COLUMN admin_note TEXT;

-- Where this edition was first sold, when that is not where the work was (a second press at a later M3).
-- The 年表 lists it under that event as 再版.
ALTER TABLE editions ADD COLUMN event TEXT;
