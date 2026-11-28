# web-dev-331.md — Sole System Reference (2026-11-27)

> This file is the **only** reference for the system rules. `system-rules.md` and the older
> session notes are **outdated history**; where they disagree with this file or the code,
> **this file and the code win**. Reference used to build it: `system-rules.md` (primary,
> now retired), `bug-fix-session-331.md` (secondary, §N "code wins").

## The whole system in two oversimplified sentences

One browser page does everything: it writes your script, speaks it, plans 14 Pixabay stock
searches (six clips + eight photos), downloads and checks the media itself, paints the
slides on a canvas and encodes the MP4 locally — the Worker only serves text AI, TTS,
Pixabay bytes and accounts. All work lives in the user's browser (localStorage + cookies +
IndexedDB), so a reload keeps it and clearing site data destroys it.

---

## 1. Media plan — the FINAL rule (fixed this session)

Every automatic video — Editor layout **and** Quick Batch table — plans exactly
**14 Pixabay scenes for every script length and duration**: **6 silent MP4 clips + 8 photos**.
Video slots are the fixed zero-based positions **[1, 3, 5, 8, 10, 13]**; all other slots are
photos. Word count, minutes and script length never change the total.

### Code detail — where the 14 lives

| File | Rule |
| --- | --- |
| `src/client/app-js.ts` | `AUTO_MEDIA_TOTAL = 14`, `AUTO_VIDEO_SCENES = 6`, `AUTO_IMAGE_SCENES = 8` (≈ line 2654); `BROWSER_VIDEO_POSITIONS = [1,3,5,8,10,13]` (≈ 2718); `window.__AUTO_MEDIA_TOTAL` export (≈ 2659) |
| `src/modules/image-prompts.ts` | `SCENE_MEDIA_TOTAL = 14`, `SCENE_VIDEO_COUNT = 6`, `SCENE_IMAGE_COUNT = 8` (131–133); `SCENE_COUNT_WORD_BRACKETS` is one row `MAX_SAFE_INTEGER → 14`; planner prompt: "COMPLETE video is EXACTLY 14 scenes for EVERY script length", "exactly SIX Pixabay VIDEO … EIGHT Pixabay PHOTO", slots `[1,3,5,8,10,13]` (≈ 1545–1546); `sceneTotal` ≠ 14 → 400 "Scene total must be exactly 14 scenes: 6 videos and 8 photos" |
| `src/modules/pixabay.ts` | `PIXABAY_PER_PAGE = 14`, `PIXABAY_IMAGE_RESULTS = 8`, `PIXABAY_VIDEO_RESULTS = 6` (8–10); `PIXABAY_VIDEO_POSITIONS = [1,3,5,8,10,13]` (13); `allowedPerPage = [3, 14, 8]` (154); `PIXABAY_MAX_PAGES = 2` |
| `src/modules/image-batch.ts` | `IMAGE_BATCH_MAX_PROMPTS = 14` (61) |
| `src/client/progressive-image-pipeline.ts` | `IMAGE_SCENE_MEDIA_TOTAL = 14`; `imageSceneTarget()` always returns 14 |
| `src/client/pixabay-direct.ts` | `PER_PAGE = 14, IMAGE_RESULTS = 8, VIDEO_RESULTS = 6, MAX_PAGES = 2` (41) |
| `src/index.ts` (Worker capabilities) | `mediaSceneCap: 14`, `mediaVideoScenes: 6`, `mediaImageScenes: 8`, `mediaItemRetryOwner: "browser"`, `mediaItemRetries: 7`, `mediaItemRetryBackoffMs: 40000`, `mediaFilenameDedupe: "per-video"` (≈ 348–354) |
| `src/client/timeline-editor.ts` | `DEFAULT_SCENE_COUNT = Math.max(1, Math.floor(Number(window.__AUTO_MEDIA_TOTAL) || 0)) || 14`; a saved timeline keeps its own scene count |

### Planning rules

- **Keywords are planned in the browser** (`planBrowserSceneKeywords`, app-js ≈ 2696): three
  content words at every 12th–15th word, articles/stopwords removed, six video slots at
  `[1,3,5,8,10,13]`. Studio flows do **not** call `/api/image-prompts`.
- `/api/image-prompts` remains an authorized compatibility route: one text call, 45 s budget,
  2,048 output tokens; batch chunks are `count 1–3`, `attempt 0–2`, offset inside the total;
  scripts over **20,000 characters** are rejected, never truncated.
- Search terms are **1–3 words**, never image prompts (no sentences, art direction, camera
  notes, mood, styles, negatives). Media types are server-controlled: a video slot can never
  be filled by a photo entry.
- Scene tokens carry `{q, type, page, index, scene}`; selections stay on **page 1**; each
  video records every selected **filename** and rejects duplicates in one video (retry uses
  alternate result indexes/pages).

---

## 2. Rules fixed in this code session

1. **12 → 14 scene plan everywhere (FINAL MEDIA CAP).** All constants, prompt wording,
   worker capabilities and the browser planner moved to 14 scenes = 6 clips + 8 photos
   (table above). `per_page` is 14 upstream with 8 photo hits / 6 video results; other sizes
   400.
2. **Timeline default scaffold (F4).** `window.__AUTO_MEDIA_TOTAL` (not the mistyped
   `__AUTO_MEDIA_TOTAL__`) feeds `DEFAULT_SCENE_COUNT`, fallback 14 — a blank hand-off
   timeline scaffolds 14 scenes; a saved timeline keeps its own count.
3. **Add-to-Video capacity recheck (F2).** After the async template render + video probe,
   `addTemplateToVideo` re-checks the live clip capacity against `MAX_MP4_UPLOADS` before
   inserting; a gallery that filled meanwhile is refused (alert "at most 25 MP4 clips") and
   the render URL is revoked.
4. **Card-removal resource release (F7).** Removing an MP4 card releases its object URL only
   when no other video reference remains (last consumer), detaching the probe video;
   photo URLs are released immediately.
5. **Gallery-full is not retryable (F1).** When the gallery is full, `insertStockScene` sets
   `_lastMediaError` and stops the flow (no scheduled auto-retry) instead of spinning the
   retry ladder.
6. **Planner 14-scene flow (F3).** The whole-script browser planning + batch pipeline
   carries 14 scenes; transient 408s on `/api/image`, `/api/image-batch` are retried.
7. **Tests aligned to the 14 plan.** `pixabay-media` 58/58, `progressive-image-pipeline`
   18/18 (old "12-scene" assertions updated; out-of-range batch offsets re-chosen because
   10/12/13 are now valid chunks of 14), `timeline-quick-batch-sync` cookie-only restore
   13 → 15 scenes (14 default + 1 appended clip), `template-composer` 24/24,
   `pixabay-studio-flow` 20/20, new `pixabay-direct-credit` 4/4, timeline F4 tests 2/2.

---

## 3. System rules still in force (code detail)

### Upload caps and editor media

- Per editor video: **25 images** (`MAX_IMAGE_UPLOADS = 25`), **5 GIFs**, **25 MP4 clips**
  (`MAX_MP4_UPLOADS = 25`, app-js ≈ 2644), max **60 s per imported clip**. Only the 26th
  clip is refused; the alert text is built from the constant. Automatic planning needs room
  for its six clips inside the 25.
- 10 projects / 10 Quick Batch rows / 3 rows in flight.

### Retries (client owns them)

- Every failed **non-media** pipeline stage (voice, plan, animation): 1 attempt + **7
  retries**, **40 s** backoff each (`BATCH_PIPELINE_MAX_RETRIES = 7`,
  `BATCH_PIPELINE_RETRY_BACKOFF_MS = 40000`); only the failed stage resets, no whole-row
  restart, no duplicate paid batch.
- Every failed **media item**: same 7/40 s ladder per item (`MEDIA_ITEM_MAX_RETRIES`,
  `MEDIA_ITEM_RETRY_BACKOFF_MS`); successful media, object URLs and recorded filenames are
  preserved; retries are silent (no error/attempt wording in the table UI; row returns to
  `ready` after an exhausted ladder).
- Image-flow auto-retry is retryable only for 408/429/5xx or retryable reason texts;
  gallery-full and other hard stops do not schedule retries.

### Pixabay safety and infrastructure

- Downloads: **8 MiB/photo, 16 MiB/clip**, materialized serially per isolate; HTTPS
  host/redirect validation, MIME + file-signature sniffing; provenance kept and source links
  displayed. Empty/missing clips never fall back to stills or generated media.
- Rate budget: **90 uncached requests per rolling 60 s per hashed key** (provider default
  100/60s/key); no key/backup rotation to evade limits. Searches cached 24 h and coalesced.
- API key is a server secret, never logged; logs are `[image]`/`[pixabay]` structured with a
  request ID end-to-end and redacted keywords.
- Accounts/guests fail closed on storage failure; `PIXABAY_ALLOW_UNMETERED` is test-only;
  10,000/day is the stock-import fair use; failed deliveries refund import units.

### Storage and scripts

- Script notes are **client-side only**: localStorage + cookie mirror + in-page map; the
  Worker writes **zero** note KV. `/api/script` writes nothing to KV and is unlimited on
  both plans.
- Timeline editor: localStorage project is authoritative, multipart cookies are the mirror,
  media blobs live in IndexedDB; managed Edit handoff uses the counter + Web Locks
  (only the latest requested count becomes owner).
- Relay (RULE 36): `POST /api/relay/ai` never answers 404; `ModelError` is fatal,
  `RelayError` is transient and fails over; browser rotation retries 404/405/501 like
  502/503/504 and never 400/401/403/429. `MAX_RELAY_WORKERS = 5`.
- No AI image generation anywhere (no SDXL/FLUX/Qwen-image, including fallbacks); LLM text
  planning of stock keywords is the only AI media step. Manual uploads and local templates
  remain valid.

### Known documentation lag (code wins — do not "fix" the code to match old prose)

| Old prose | Code reality |
| --- | --- |
| "12 scenes / 4 clips / per_page=12 / mediaSceneCap 12" | 14 scenes / 6 clips / per_page 14 (this session) |
| "5 MP4 clips per editor video" | 25 MP4 clips |
| README "voiceover chunked at 500" | `VOICEOVER_MAX_CHUNK = 400` |
| "last caption capped at 12 s" | `CAPTION_MAX_VISIBLE_MS = 10 000` |
| "up to four backup Worker URLs" | `MAX_RELAY_WORKERS = 5` |

---

## 4. How to verify (this session's results)

```bash
npm install                                   # node_modules is not persisted
./node_modules/.bin/tsc --noEmit              # 0 errors (never `npx tsc`)
node --import tsx --test tests/pixabay-media.test.mjs          # 58/58
node --import tsx --test tests/pixabay-studio-flow.test.mjs    # 20/20
node --import tsx --test tests/progressive-image-pipeline.test.mjs  # 18/18
node --import tsx --test tests/template-composer.test.mjs      # 24/24
node --import tsx --test tests/pixabay-direct-credit.test.mjs  # 4/4
node --import tsx --test --test-name-pattern "FINAL MEDIA CAP|default scaffold" tests/timeline-editor.test.mjs  # 2/2
```

Per-file `timeout 600` loop across all 57 test files vs the base commit: 34 green (was 30),
51/56 baseline files byte-identical in pass/fail, every changed file improved, zero new
failures. Pre-existing and out of scope: `seo-walkthrough` (10 fails at base), full-file
`timeline-editor` SIGABRT (validate with `--test-name-pattern`), `deep-debug-regressions` /
`session-264` timeouts, `quick-batch-completion` fails.

**One-line summary:** *write a script → the browser plans 14 stock searches and speaks it →
your browser downloads six clips and eight photos, paints the slides, and encodes the MP4
locally — and every number above is what the code actually enforces.*
