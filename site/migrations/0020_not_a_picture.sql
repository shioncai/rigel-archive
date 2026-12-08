-- Four SoundCloud m4a captures (Autumn Breeze -Forget Regret- in two encodes, Winterland Fairies Act.I and
-- Act.II hls) carry the text «not found: 403 Forbidden» as their cover: the download tool embedded the
-- server's answer when it could not fetch the artwork, and pages showed it as a broken picture. The reader
-- now skips pictures that are not pictures (lib/tagging/read.ts); forgetting what was read from these files
-- lets the next reads (every 10 minutes) read them again, and the stored text goes. It was the only such
-- picture (checked 2026-12-08: every other one is a JPEG or PNG the processing program could read).
DELETE FROM embedded WHERE sha256 IN (
  SELECT m.sha256 FROM embedded m, json_each(m.pictures) j
  WHERE json_extract(j.value, '$.sha256') = '0628e211c12f3e5549a369b2fd0c96cea3c65bbd6dbc133b00b7800a8428e87f');
DELETE FROM media_tasks WHERE sha256 = '0628e211c12f3e5549a369b2fd0c96cea3c65bbd6dbc133b00b7800a8428e87f';
DELETE FROM pictures WHERE sha256 = '0628e211c12f3e5549a369b2fd0c96cea3c65bbd6dbc133b00b7800a8428e87f';
