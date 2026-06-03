# Deploying Echo to Cloudflare

Echo runs on **Cloudflare Containers**, not on a plain Worker. A Worker can't host a
long-lived Express + Socket.IO server, so a thin Worker shim (`worker.js`) forwards
every request — including the Socket.IO WebSocket upgrade — into a Node container
running `server.js`.

## Architecture

```
browser ──► Cloudflare edge ──► Worker (worker.js) ──► Container (Dockerfile → node server.js)
```

- The Worker forwards **all** traffic to a single named container instance (`echo`).
- `wrangler.jsonc` pins `max_instances: 1`. **Do not raise this.** Chamber state is
  held in memory in `server.js`; a second instance would split chambers and break sync.
- `worker.js` injects the Worker's vars/secrets into the container as `process.env.*`.

## One-time setup

```bash
npm install              # installs wrangler (devDependency)
npx wrangler login       # authenticate to your Cloudflare account
```

### Set the only secret

The Apple MusicKit private key (`.p8`) is the **only** real secret. Everything else is a
non-secret identifier kept in `wrangler.jsonc` (see below).

```bash
npx wrangler secret put APPLE_PRIVATE_KEY
```

Paste the full `.p8` contents with newlines escaped as `\n`, matching the format in
`env.example` (e.g. `-----BEGIN PRIVATE KEY-----\nMIGH...\n-----END PRIVATE KEY-----`).
`server.js` un-escapes the `\n` before signing.

### Non-secret config in `wrangler.jsonc` (committed intentionally)

These are **not** secrets and are checked into the repo on purpose:

- `SPOTIFY_CLIENT_ID` — public PKCE client ID (no client secret is used).
- `APPLE_TEAM_ID`, `APPLE_KEY_ID` — public identifiers; useless without the `.p8` key.
- `ALLOWED_ORIGIN` — `https://justecho.me`.

## Deploy

```bash
npm run deploy           # = wrangler deploy
```

This builds the `Dockerfile` image (`npm ci --omit=dev` → `node server.js`), pushes the
container, and deploys the Worker. The `justecho.me` custom domain is already bound to
the Worker in the Cloudflare dashboard, so no route config is needed in `wrangler.jsonc`.

## Spotify dashboard

Confirm `https://justecho.me/callback` is registered as a redirect URI in the
[Spotify Developer Dashboard](https://developer.spotify.com/dashboard). (For local dev,
register `http://127.0.0.1:3000/callback` — Spotify no longer accepts raw `localhost`.)

## Local development

| Command | What it runs |
|---|---|
| `npm run dev` | Plain Node + nodemon on `http://127.0.0.1:3000` — fastest loop, no Docker. |
| `npm run cf:dev` | `wrangler dev` — runs the Worker + container locally (needs Docker running). Reads secrets from `.dev.vars` (gitignored; see `.dev.vars.example`). |

## What never gets committed

`.env`, `*.p8`, `.dev.vars`, and `.wrangler/` are all gitignored. The Apple private key
lives only in Cloudflare (via `wrangler secret put`) and in your local `.env` / `.dev.vars`.
