# Headliner

A frozen front page for Hacker News. Pick a rank from today's front page and Headliner's server-side **Primus zkTLS** attestor fetches that story and signs its exact title, author, score, type and submission time. The card shows the attested snapshot with derived age and voting velocity, a link to the HN discussion, and the proof so nobody can quietly edit the numbers afterwards.

Local demo attestor works out of the box (no keys). Real Primus Network mode activates when `PRIMUS_APP_ID` + `PRIMUS_APP_SECRET` are configured.

## Run it

```bash
npm install
npm run dev        # http://localhost:5190 (Vite + /api mounted)
```

```bash
npm test           # 10 unit tests (rank/age/velocity helpers + API handler + failure path)
npm run build      # tsc --noEmit && vite build -> dist/
npm start          # tsx server/serve.ts: built dist + API on :5190 (override with PORT)
npm run preview    # Vite preview of dist on :5190
```

## How it works

- **Rank picker**: ranks 1–10 (`?rank=1` … `?rank=10`); a missing or blank rank means 1. Anything else (0, 11, negative, decimal, non-numeric) returns `400 invalid_rank` before touching any upstream.
- **Top list vs. story**: `https://hacker-news.firebaseio.com/v0/topstories.json` is fetched with a plain server-side request solely to map a rank to an item id; it is cached for 60 seconds (`TOP_TTL_MS`). If it fails or is empty the API returns `502 front_page_unavailable`. If the list has fewer than `rank` entries → `404 rank_unavailable`.
- **Attested story**: the item itself is fetched by the Primus attestor from `https://hacker-news.firebaseio.com/v0/item/<id>.json`. Resolved fields: `id` ← `$.id`, `title` ← `$.title`, `by` ← `$.by`, `score` ← `$.score`, `type` ← `$.type`, `time` ← `$.time`. Conditions: `title != ""` and `type = "story"`.
- **Cache**: each attested item is cached by story id for 20 seconds (`STORY_TTL_MS`). **Fresh attestation** / `?fresh=1` bypasses this cache and creates a new attestation; the top list keeps its own 60-second cache.
- **Derived values**: `ageSeconds = max(0, floor(now/1000) − timeSec)` and `pointsPerHour = score / ageHours` (falls back to `score` when the age is zero or negative), recomputed on the server for each response. The UI renders relative times (`timeAgo`), score, submitted age, velocity and a `hacker-news.firebaseio.com` source line, and links to `https://news.ycombinator.com/item?id=<id>`.
- **Proof panel**: attestor address, attested-at time, source, item id, mode and the decoded signed JSON fields.
- **Errors**: `400 invalid_rank`, `404 story_not_found` (missing item surfaced as `upstream_not_found`), `404 rank_unavailable`, `502 front_page_unavailable`, `502` with the attestor error code for other failures, `405` for non-GET, `404 not_found` for unknown endpoints.

## Primus zkTLS

| Endpoint | Purpose |
| --- | --- |
| `GET /api/primus/status` | Attestor scope, configured mode, strict flag, PADO addresses, fallback reason. |
| `GET /api/primus/story?rank=<1-10>&fresh=1` | Attested Hacker News story snapshot for that front-page rank. |

**Response shape**: `{ ok, rank, story: { id, title, by, score, type, timeSec, ageSeconds, url }, derived: { pointsPerHour }, attestation, verification, mode, modeLabel, attestorAddress, fallbackReason, cachedAt }`.

### Attestor modes

| Mode | When | Signer |
| --- | --- | --- |
| `local` | Default — no Primus credentials | Deterministic demo key derived from `keccak256("primus-local-demo-attestor:v1:headliner")`; performs the real HTTPS fetch, JSONPath extraction and verification. |
| `primus-network` | `PRIMUS_APP_ID` + `PRIMUS_APP_SECRET` set | Real `@primuslabs/zktls-core-sdk`; signed by the PADO attestor address. |

Environment variables read by `createPrimusServiceFromEnv("headliner")`:

| Variable | Meaning |
| --- | --- |
| `PRIMUS_APP_ID`, `PRIMUS_APP_SECRET` | Primus Network credentials; both required for network mode. |
| `PRIMUS_STRICT=1` | Disable fallback to the local attestor (network errors become HTTP 502). |
| `PRIMUS_ALGO_MODE` | `wasm` (default), `native` or `auto` for the SDK prover. |
| `PRIMUS_TIMEOUT_MS` | Attestation timeout in milliseconds (SDK default otherwise). |
| `PRIMUS_LOCAL_PRIVATE_KEY` | Optional EVM key for the local demo attestor (hex, with or without `0x`). |

Both modes use the same verification path (`verification.valid`, `signer`, `signerKind`); the top pill and proof panel label the signer as **Local demo attestor** or **Primus Network**.

## Project layout

```
server/
  primus.ts      Primus-format core: local + network attestors, ECDSA signing, verification
  api.ts         /api/primus/* handler (rank parsing, top-list fetch/cache, item attestation)
  serve.ts       production server: dist/ + API on PORT (default 5190)
src/
  lib/primus.ts  typed client for /api/primus/status and /api/primus/story
  App.tsx        rank chips, story card, stat tiles, proof panel
  styles.css     charcoal / HN orange aesthetic
tests/
  api.test.ts    rank/age/velocity helper tests, handler tests against a loopback HN fixture,
                 missing-item mapping, cache TTLs and the front-page failure path
```

Story source: [Hacker News Firebase API](https://github.com/HackerNews/API) (public, no key required). No client-side persistence.
