# Rigël Archive

An unofficial fan archive of the doujin music circle [Rigël Theatre](https://rigeltheatre.com/) and its composer's
earlier projects: **https://rigeltheatre.fans** (Chinese, Japanese and English).

This repository holds the code of the public site, the admin where the catalogue is organized, and the program that
processes uploaded files. It contains no music, artwork or other archived material, and no database.

> The site is not affiliated with Rigël Theatre. The works belong to Rigël Theatre and their respective rights holders.
> For questions or takedown requests, write to contact@rigeltheatre.fans.

## What it does

**Public site**

- Works with all their editions (CD pressings, digital releases, web versions) and a track-by-edition comparison
- Songs: every recording of a composition across works, with medleys and related songs
- A timeline, pages per era and series, music game appearances, search
- An archive of videos, MIDI files, BMS charts and scores, and a museum where old websites can be browsed read-only
- A player that keeps playing between pages: lossless or data saver, queue, lyrics, waveform, resume

**Admin**

- A file-explorer-like desk for sorting files into works and editions, with rule-based suggestions and smart folders
- Track lists, a tag editor and metadata lookup (MusicBrainz, Bandcamp); downloads are tagged on the fly and the
  originals never change
- Visibility, playback and sound quality settings per edition or file, capped by the file's rights
- Changes to the catalogue are recorded and can be undone
- Interface in Chinese and Japanese

**Processing**

- Checks and unpacks uploads, makes streaming files, previews, preview clips and waveforms
- Finds the same recording across encodings and masters with acoustic fingerprints

## Architecture

| Part | Built with |
| --- | --- |
| Public site and admin | [Astro](https://astro.build/) 7 on Cloudflare Workers, one Worker for both, on separate hosts |
| Database | Cloudflare D1, with read replicas for public pages |
| File storage | Cloudflare R2: originals under `blobs/<SHA-256>`, generated files under `derived/` |
| Processing | `ra`, a Python program in a Cloudflare Container, started by a Durable Object when there is work |
| Admin sign-in | Cloudflare Access, plus the site's own member list (table `admins`) |

```text
site/                    The Astro project
  migrations/            D1 schema
  src/pages/[lang]/      Public pages
  src/pages/admin/       Admin pages and the API used by ra
  src/lib/               Server code; src/lib/public/ is the public site's
  src/processor.ts       The Durable Object that runs the container
  src/quota.ts           The Durable Object that keeps count of usage
  wrangler.jsonc         Cloudflare configuration
tools/ra/                Import and processing program (Python, managed with uv)
  rules/mapping.yaml     Rules that suggest where imported files belong
  Dockerfile             The container image
tools/site-check/        Browser checks of the public site (Playwright)
data/seed/catalog.yaml   Initial catalogue of works
```

Some Chinese terms appear throughout the code and its comments:

| Term | Meaning |
| --- | --- |
| 整理台 | The desk: the admin page where files are sorted |
| 合辑 | The original file collection the archive was built from |
| 名义 | Era: a name or period the composer worked under |
| 作品 / 版本 | Work (release) / one edition of it |
| 乐曲 | Song: a composition, with all its recordings |
| 权属 | Rights: the circle's own, licensed, third-party or unknown |
| 缺档 | Missing: an edition known to exist but not collected |
| 整体收藏 | Kept whole: an archive file whose contents are listed but not sorted one by one |

## Local development

You need Node.js 22.18 or newer and [uv](https://docs.astral.sh/uv/). Docker is optional.

```sh
cd site
npm ci
cp .dev.vars.example .dev.vars    # set WORKER_TOKEN to any long random string

cd ../tools/ra
uv run ra seed                    # writes site/.seed/seed.sql from the catalogue

cd ../../site
npm run db:reset                  # recreates the local D1 database and imports the seed
npm run dev                       # http://localhost:4321/admin
```

The local admin needs no sign-in. All works start as drafts without files, so the public site at
http://localhost:4321/en/ stays empty until you publish a work in the admin.

With Docker running, `npm run dev` also starts the processing container. Without it, process uploads yourself (this
needs ffmpeg, flac and 7-Zip):

```sh
cd tools/ra
uv run ra worker --site http://localhost:4321
```

Pass `--site` whenever you work locally: if `tools/ra/cloud.env` exists, `ra` talks to the deployed site by default.

### Tests

```sh
cd site
npx astro check                   # types; stop `npm run dev` first, they share a cache
npm run check:i18n                # missing translations
npm test

cd ../tools/ra
uv run pytest                     # tests that need a missing tool (ffmpeg, flac, 7-Zip, rclone) are skipped
```

To run every `ra` test, use the container image, from the repository root:

```sh
docker build -t ra-processor tools/ra
docker run --rm -v "$PWD:/repo:ro" -w /repo/tools/ra -e UV_PROJECT_ENVIRONMENT=/tmp/venv -e UV_CACHE_DIR=/tmp/uv \
  --entrypoint sh ra-processor -c 'uv sync -q --frozen && uv run -q --no-sync pytest -q -p no:cacheprovider'
```

After changing the public site, also run the browser checks in [`tools/site-check/`](tools/site-check/README.md).

## How it works

Paths starting with `src/` are in `site/`.

### Public site

- **Addresses**: every page exists under `/zh/`, `/ja/` and `/en/`. `/` redirects to the language used last, then the
  browser's, then English.
- **What is shown** is decided in `src/lib/public/rules.ts` and `src/lib/access.ts`. A work must be published and an
  edition at least partly collected. A file follows its own or its edition's settings, within its rights: third-party
  files are only listed by name, and files with unknown rights are hidden.
- **Media addresses** are signed (`src/lib/public/media.ts`). Audio, video and text addresses expire after about two
  hours, and all of them stop working as soon as a change in the admin may restrict access.
- **Caching**: pages are kept in Cloudflare's edge cache per address, catalogue version and build
  (`src/lib/public/cache.ts`), so a saved change shows at once. Query parameters a page does not read are removed by a
  redirect; **register new ones in `src/lib/public/query.ts`**. Lists that many pages share are kept the same way
  (`src/lib/public/kept.ts`).

### Usage limits

The site stops itself before it goes past what the Workers Paid plan includes, so that traffic or an attack cannot run
up a bill. Only the subscription and stored files cost money. Limits are in `src/lib/quota/ledger.ts`.

- **Database and files**: use `db()`, `publicDb()` or `media()`, never `env.DB` or `env.MEDIA` (a test checks this). They
  count every query and file operation, and refuse once a limit is reached. Visitors have a daily share, so they cannot
  use up the month or lock the admins out.
- **At a limit** cached pages and songs already playing go on, and other pages say that the site is back the next day.
- **Container**: at most 90 minutes in any 31 days. After that, process files on a computer with `uv run ra worker`.
- **Requests and CPU time** cannot be limited from inside a Worker. Set spending limits for Workers and Durable Objects in
  the Cloudflare dashboard (Billing, Spend Management); the lowest is $0.01.

The admin page 用量 (`/admin/usage`) shows current usage. To see what happens at a limit, start
`wrangler dev --var 'QUOTA_LIMITS:{"rows":{"publicDay":600000}}'` on a production build.

### Processing

The container starts after an upload, or when a check every 10 minutes finds waiting work, and stops after two idle
minutes. It claims tasks from the `media_tasks` table, so several workers can run side by side. A failed task is
tried again after an hour, up to three attempts in all.

| Original | Generated |
| --- | --- |
| Lossless audio | FLAC for streaming (decodes to identical samples), AAC 256 kbps, waveform |
| Lossy audio | Waveform; AAC if browsers cannot play the original codec |
| Image | WebP at up to 240, 640 and 1600 px |
| Video | MP4 (H.264 and AAC, up to 1080p), poster frame |

Fingerprints use Chromaprint; the matching rules are explained in `tools/ra/src/ra/fingerprint.py`. Rule versions are
kept both in `ra` and in `site/src/lib/processing.ts`, and must match.

### Importing a collection

Uploading in the admin is enough for most files. `ra` can also import a large folder: place it at
`workspace/source/Rigel Theatre合辑` (git ignores `workspace/`; set `RA_WORKSPACE` to use another location), then run:

```sh
cd tools/ra
uv run ra scan        # sizes and SHA-256 hashes
uv run ra extract     # unpacks archives and disc images
uv run ra probe       # audio, video and image details
uv run ra report      # how many files the rules cover
uv run ra seed        # writes the seed file: works, files and suggestions
cd ../../site && npm run db:seed     # db:seed:remote for the deployed site
cd ../tools/ra
uv run ra push --site http://localhost:4321    # uploads the originals to the running site; can be resumed
```

Importing again adds new files and refreshes file details without touching what was organized by hand. Keep
`workspace/manifest/`: `ra seed` reads it, and a seed made without it tells a site with imported files that all their
originals are gone, which lifts their protection from deletion.

### Conventions

- Interface texts are written in Chinese in the code and translated in `src/lib/i18n-ja.ts` and, for the public site,
  `src/lib/i18n-en.ts`. Deployment stops if a translation is missing.
- Save catalogue changes through `ChangeSet` (`src/lib/changes.ts`), which records them for undo and renews the public
  pages. List dropped columns and tables in its `RETIRED` constants, so that older changes can still be undone.
- Admin fields say whether and where they appear on the public site (`src/components/Where.astro`, and `SHOWN_AT` in
  `src/scripts/edition.ts`). Update these notes when that changes.
- Use the color variables at the top of `src/styles/site.css` and `src/styles/admin.css`; both have several themes.

## Deployment

To run your own copy you need a Cloudflare account on the Workers Paid plan (required for Containers), a domain in that
account, and Docker to build the image.

1. Create a D1 database and an R2 bucket. In `site/wrangler.jsonc`, replace the routes, database ID, bucket name, hosts
   and `ACCESS_*` values with your own. The site's name and links are in `site/src/lib/site.ts`.
2. In Cloudflare Access, protect the whole admin host and allow your members. Without the `ACCESS_*` values the deployed
   admin refuses everyone.
3. Create the tables, import the seed, and add yourself as the owner (email in lower case). Others can then be added in
   the admin; they also need to be allowed in Access.

   ```sh
   cd site
   npm run db:migrate:remote
   npm run db:seed:remote
   npx wrangler d1 execute DB --remote \
     --command "INSERT INTO admins (email, name, role) VALUES ('you@example.com', 'You', 'owner')"
   ```

4. Deploy, then set two secrets to long random strings. `WORKER_TOKEN` is for `ra` and the container, `MEDIA_KEY` signs
   media addresses; until it is set, nothing on the public site can be played or viewed.

   ```sh
   npm run deploy                        # checks, builds and deploys, including the container image
   npx wrangler secret put WORKER_TOKEN
   npx wrangler secret put MEDIA_KEY
   ```

5. Set the spending limits described under [Usage limits](#usage-limits).

For later updates, run `npm run db:migrate:remote` first if there are new migrations. Deploying replaces a running
container, and interrupted tasks start again after 20 minutes; `uv run ra processor` shows what it is doing.
`npm run db:backup` exports the database to `workspace/backups/`.

To use `ra` with the deployed site, create an Access service token with a Service Auth policy, and put `RA_SITE` (the
admin's address), `RA_WORKER_TOKEN`, `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` in `tools/ra/cloud.env`.

### Encrypted backup (optional)

The container can back up the originals and the database to Backblaze B2 every night, encrypted with rclone before they
leave. Put `B2_KEY_ID`, `B2_APP_KEY`, `B2_BUCKET`, `BACKUP_CRYPT_PASSWORD` and `BACKUP_CRYPT_SALT` in
`tools/ra/backup.env`, then run `npm run secrets:backup` in `site/`. Without these the backup is skipped. Keep a copy of
both passwords somewhere safe: the backup cannot be decrypted without them. `tools/ra/src/ra/backup.py` describes the
layout and has the rclone settings needed to read it back.

Never commit `cloud.env`, `backup.env` or `.dev.vars`; git ignores them.

## Credits

Fonts are self-hosted; their licenses are in [`site/public/fonts/LICENSES.txt`](site/public/fonts/LICENSES.txt). The
constellations are drawn from [d3-celestial](https://github.com/ofrohn/d3-celestial) data (© Olaf Frohn, BSD license).
