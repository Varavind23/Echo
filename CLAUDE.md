# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is
Echo is a synchronized cross-platform music listening web app.
Multiple people join a "Chamber" by scanning an NFC tag or entering a code.
Each person connects Spotify or Apple Music. When the host plays a song,
everyone in the room hears it at the same time — creating a shared listening experience.

## Live site reference
https://justecho.me — source of truth for copy, terminology, and UX.

## Terminology (never deviate)
- Room/session = **Chamber**
- Room code = 6-char alphanumeric, e.g. A7X2K9
- Join URL = https://justecho.me/join/A7X2K9
- Participants = Members, one of whom is the Host

---

## Commands

```
npm install        # install deps
npm run dev        # nodemon server.js — auto-restart on file change
npm start          # node server.js — production-style boot
```

There is no test suite, linter, or build step. The client is served as-is from `public/`; there is no bundler to run.

Single-page routes served by Express that all return `public/index.html`:
- `/`           — landing
- `/join/:id`   — deep-link to join a chamber
- `/callback`   — Spotify OAuth (PKCE) redirect target

REST endpoints (in `server.js`):
- `GET  /api/config`          — returns Spotify client ID and Apple developer JWT
- `POST /api/chambers`        — create chamber (rate-limited: 10/hr)
- `GET  /api/chambers/:id`    — chamber status (member count, host present, isPlaying)
- `POST /api/spotify/token`   — exchange PKCE auth code for tokens
- `POST /api/spotify/refresh` — refresh Spotify access token

---

## File structure

```
echo/
├── CLAUDE.md
├── package.json
├── server.js                  ← single-file Express + Socket.IO server
└── public/
    ├── index.html             ← single-page app: all views + all CSS inline
    ├── favicon.svg
    ├── js/
    │   ├── app.js             ← all client logic (classes below)
    │   └── icons.js           ← SPOTIFY_ICON + APPLE_ICON SVG data URIs
    └── img/
        ├── spotify-icon.jpg   ← used in badges/search results
        └── apple-music-icon.jpg
```

> Note: there are stale duplicates of `app.js`, `index.html`, `favicon.svg`, and `gitignore` at the repo root. **Ignore them.** The canonical files are inside `public/` (or `public/js/`). Do not edit the root copies.

## Client classes in app.js (do not rename or restructure)
- `SpotifyService`     — PKCE auth, token refresh, Spotify Connect API, search, ISRC lookup
- `AppleMusicService`  — MusicKit.js auth, playback, search, ISRC lookup
- `ISRCResolver`       — cross-platform track matching via ISRC, with cache
- `SyncEngine`         — RTT measurement → schedulePlay at exact server timestamp
- `QueueManager`       — add/remove/reorder, drag-and-drop, socket sync
- `NFCManager`         — Web NFC NDEFReader tag write (host only)
- `EchoApp`            — main app: state machine across all views and socket events

## Views in index.html
- `v-landing`  — create chamber / join by code / NFC hint
- `v-setup`    — chamber code display, URL copy, NFC write, continue to auth
- `v-auth`     — platform choice: Spotify or Apple Music
- `v-player`   — now playing, controls, progress, sync bar, tab bar (Search / Queue / Members)

## Bottom sheets in index.html
- `sheet-search`   — song search, results list, add to queue
- `sheet-queue`    — draggable queue with per-track remove
- `sheet-members`  — member list, host kick, leave button

---

## Architecture

### Sync flow
1. Host presses play → `SyncEngine.initiatePlay(chamberId, track, positionMs)`
2. SyncEngine requests RTT measurement: `socket.emit('measure-rtts', { chamberId })`
3. Server pings all non-host sockets, collects RTTs, returns `{ maxRtt, avgRtt }`
4. SyncEngine sets `playAt = Date.now() + maxRtt + 200`
5. Emits `sync-play` to server with `{ trackData, playAt, positionMs }`
6. Server broadcasts to all chamber members AND calls Spotify Connect API on all Spotify members
7. Each client receives `sync-play`, resolves track to their platform via ISRCResolver,
   calls `SyncEngine.schedulePlay(track, playAt, positionMs, localId)`
8. `schedulePlay` fires `player.play()` at exactly `playAt` via setTimeout

### Spotify members
- Server holds their access token (sent via `register-token` socket event after join)
- Server calls Spotify Connect API directly: `PUT /me/player/play` on their native Spotify app
- Member can close the browser tab — music continues in Spotify
- Server polls `/me/player` every 10s using the host's token to push `playback-position` to the host UI

### Apple Music members
- MusicKit.js runs in browser tab, tab must stay open
- Client-side `schedulePlay` fires `music.play()` at the scheduled timestamp

### Cross-platform (ISRC)
- Every track carries an `isrc` field
- ISRCResolver.resolve(track, localPlatform) looks up the ISRC on the other platform's catalog
- If no ISRC, warns the member the track may not play on their device

### Socket event reference

**Client → Server** (all scoped to a `chamberId`):

| Event | Sender | Payload |
|---|---|---|
| `join-chamber` | any | `{ chamberId, userId, displayName, platform, isHost }` |
| `register-token` | Spotify member | `{ chamberId, token, platform: 'spotify' }` — stored server-side |
| `measure-rtts` | host | `{ chamberId }` — triggers server-side RTT measurement |
| `rtt-pong` | any | `{ pingTime }` — response to server's `rtt-ping` |
| `sync-play` | host | `{ chamberId, trackData, playAt, positionMs }` |
| `sync-pause` | host | `{ chamberId, positionMs }` |
| `sync-seek` | host | `{ chamberId, positionMs, playAt }` |
| `sync-next` | host | `{ chamberId }` — advance queue |
| `track-ended` | any | `{ chamberId }` — client notifies playback finished |
| `queue-add` | any | `{ chamberId, track }` |
| `queue-remove` | any | `{ chamberId, queueId }` |
| `queue-reorder` | any | `{ chamberId, fromIndex, toIndex }` |
| `kick-member` | host | `{ chamberId, memberId }` |
| `end-chamber` | host | `{ chamberId }` |

**Server → Client**:

| Event | Recipients | Payload |
|---|---|---|
| `chamber-state` | joining socket | `{ queue, nowPlaying, isPlaying, members, isHost }` |
| `rtt-ping` | non-host sockets | `{ pingTime }` |
| `rtt-results` | host | `{ maxRtt, avgRtt }` |
| `member-joined` | chamber | `{ member, members }` |
| `member-left` | chamber | `{ socketId, memberId, members }` |
| `queue-updated` | chamber | `{ queue, nowPlaying }` |
| `sync-play` | chamber | `{ trackData, playAt, positionMs }` |
| `sync-pause` | chamber | `{ positionMs }` |
| `sync-seek` | chamber | `{ positionMs, playAt }` |
| `advance-to-track` | host only | `{ track }` — server auto-advances after `track-ended` |
| `playback-ended` | chamber | `{}` — queue exhausted |
| `playback-position` | host only | `{ positionMs }` — Spotify 10s poll |
| `chamber-dissolved` | chamber | `{ reason }` — see lifecycle below |
| `you-were-kicked` | kicked socket | `{}` |
| `echo-error` | socket | `{ code, message }` |

---

### Chamber lifecycle (server.js)
The server enforces these dissolution rules — keep them in sync if you change behaviour:
- **Host disconnects** → chamber dissolves immediately (`reason: 'host_left'`)
- **Only one member remains** → chamber dissolves (`reason: 'alone'`)
- **Zero members** → 30 s grace period (`EMPTY_TTL`), then dissolve (`reason: 'empty'`)
- **Hard TTL** → 4 h after creation (`CHAMBER_TTL`), swept every 5 min (`reason: 'expired'`)
- **Host calls `end-chamber`** → pauses all Spotify members, dissolves (`reason: 'host_ended'`)

Limits: `MAX_CHAMBERS=500`, `MAX_MEMBERS=20`, `MAX_QUEUE=100`.

### Server security model
- `helmet` with a strict CSP (allows `js-cdn.music.apple.com`, Google Fonts, Spotify/Apple API hosts only)
- Socket connections rate-limited to 20/min per IP
- Every socket event passes through a per-socket `Throttle` with event-specific limits
- All track/string input is run through `sanitise()` and `validateTrack()` — never bypass these
- Member tokens are stored server-side; `safeMember()` strips them before broadcasting to other clients

---

## Stack — do not deviate
- **Server**: Node.js, Express, Socket.IO — everything in server.js, no new server files
- **Client**: Vanilla JS — everything in public/js/app.js, no new JS files
- **Styles**: Inline in public/index.html — no external CSS files
- **No framework**: no React, Vue, Svelte, etc.
- **No bundler**: no Webpack, Vite, esbuild, etc.
- **No TypeScript**

## Approved dependencies (do not add without asking)
express, socket.io, cors, dotenv, express-rate-limit, helmet, uuid

---

## Environment variables (.env)
```
PORT=3000
SPOTIFY_CLIENT_ID=
APPLE_TEAM_ID=
APPLE_KEY_ID=
APPLE_PRIVATE_KEY=   # full .p8 contents with \n escaped as \\n
ALLOWED_ORIGIN=      # optional; restricts CORS + validates Spotify redirect URIs in prod
```

`ALLOWED_ORIGIN`, when unset, falls back to `*` for CORS and accepts both `http://localhost:3000` and `http://127.0.0.1:3000` as Spotify redirect origins. Set it in production (e.g. `https://justecho.me`).

## Spotify redirect URIs to register in Spotify Developer Dashboard
- http://127.0.0.1:3000/callback       (local dev — Spotify no longer accepts raw http://localhost)
- https://justecho.me/callback         (production)

---

## Rules for Claude Code

### Before writing any code
1. Read this entire CLAUDE.md
2. Understand which file the change belongs in (server.js, app.js, or index.html)
3. Never create new files unless explicitly asked

### When making changes
- Edit the minimum code necessary to accomplish the task
- Do not refactor, rename, or reformat code you did not write
- Do not add comments to existing code
- Do not add console.log statements beyond what already exists
- Match the existing code style exactly (single quotes, 2-space-equivalent minified style)

### When adding UI
- All CSS goes inside the `<style>` block in index.html
- All HTML goes inside `<div id="app">` or the sheets section
- Follow the existing class naming patterns (e.g. `.btn`, `.btn-ghost`, `.ibtn`, `.sheet`, `.qi-`)
- Use existing CSS variables (--ink, --milk, --gradient, --border, --r, etc.)
- Do not add new Google Font imports

### Never
- Add a frontend framework or bundler
- Add new npm packages without approval
- Modify the sync protocol (RTT measurement + playAt scheduling)
- Change chamber terminology to room, party, session, etc.
- Remove existing security middleware (helmet, rate limiters, input sanitization)
- Edit the duplicate root-level `app.js` / `index.html` / `favicon.svg` — work in `public/` only

---

## Copy (use verbatim, from justecho.me)
- Tagline: "Good taste synchronized."
- Create CTA: "Create a Chamber"
- Spotify note: "Plays in your Spotify app · Premium required"
- Apple note: "Plays in this browser tab · Subscription required"
- Spotify close hint: "Echo never stores your credentials. Songs stay on your platform. Spotify users can close this tab — music plays in the Spotify app."
- Sync status: "Synced · max RTT {n}ms"
- Empty player: "Nothing playing yet." / "Add songs from Search to get started"
- Host note: "The host controls playback from their music app"

---

## Known issues / next tasks
- [x] spotify-icon.jpg and apple-music-icon.jpg — resolved by pointing pIcon() at the
      existing icons.js SVG data URIs (window.SPOTIFY_ICON / window.APPLE_ICON) so badges
      and search results no longer depend on missing img/ files
- [ ] Test NFC write on Chrome Android (NDEFReader only works there)
- [ ] Verify Apple Music developer token generation (APPLE_PRIVATE_KEY env var)
- [ ] Test Spotify "no active device" edge case — user must have Spotify open on a device
- [ ] Delete stale root-level duplicates (`app.js`, `index.html`, `favicon.svg`, `gitignore`) once confirmed unreferenced

## Status
- [x] Server: chamber CRUD, Socket.IO, RTT, Spotify Connect, queue, rate limiting
- [x] Client: SpotifyService, AppleMusicService, ISRCResolver, SyncEngine, QueueManager, NFCManager, EchoApp
- [x] UI: all 4 views, 3 sheets, dark/light theme, mobile-first CSS
- [x] icons.js created
- [x] Search sheet HTML added + input wired
- [ ] Image assets in public/img/
