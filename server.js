require('dotenv').config();
const express   = require('express');
const http      = require('http');
const { Server } = require('socket.io');
const { v4: uuidv4 } = require('uuid');
const rateLimit = require('express-rate-limit');
const helmet    = require('helmet');
const cors      = require('cors');
const crypto    = require('crypto');
const path      = require('path');

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, {
  cors: { origin: '*', methods: ['GET','POST'] },
  pingTimeout:       10000,
  pingInterval:      5000,
  maxHttpBufferSize: 1e5,
});

// ── Constants ────────────────────────────────────────────────────────────────
const MAX_CHAMBERS            = 500;
const MAX_MEMBERS             = 20;
const MAX_QUEUE               = 100;
const CHAMBER_TTL             = 4 * 60 * 60 * 1000;   // 4 h hard TTL
const EMPTY_TTL               = 30_000;                 // 30 s after last member
const QUEUE_POLL_INTERVAL     = 10_000;                // poll native Spotify queue

// ── Input helpers ────────────────────────────────────────────────────────────
const ISRC_RE = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;

function sanitise(s, max = 200) {
  if (typeof s !== 'string') return '';
  return s.replace(/[<>"'`]/g, '').trim().slice(0, max);
}
function isValidChamber(id) {
  return typeof id === 'string' && /^[A-Z0-9]{4,8}$/.test(id);
}
function validateTrack(t) {
  if (!t || typeof t !== 'object') return null;
  if (!['spotify','apple'].includes(t.platform)) return null;
  if (typeof t.platformId !== 'string' || !t.platformId) return null;
  return {
    isrc:       ISRC_RE.test(t.isrc || '') ? t.isrc : null,
    title:      sanitise(t.title   || 'Unknown', 200),
    artist:     sanitise(t.artist  || 'Unknown', 200),
    album:      sanitise(t.album   || '', 200),
    durationMs: Number.isFinite(t.durationMs) && t.durationMs > 0 ? Math.round(t.durationMs) : 0,
    artwork:    typeof t.artwork === 'string' && t.artwork.startsWith('https://') ? t.artwork : null,
    platform:   t.platform,
    platformId: sanitise(t.platformId, 100),
    explicit:   !!t.explicit,
  };
}

// ── Per-socket throttle ──────────────────────────────────────────────────────
class Throttle {
  constructor() { this._m = new Map(); }
  allow(id, event, limit, windowMs = 10000) {
    if (!this._m.has(id)) this._m.set(id, new Map());
    const ev = this._m.get(id);
    const now = Date.now();
    if (!ev.has(event)) { ev.set(event, { n: 1, resetAt: now + windowMs }); return true; }
    const r = ev.get(event);
    if (now > r.resetAt) { r.n = 1; r.resetAt = now + windowMs; return true; }
    r.n++;
    if (r.n > limit) { console.warn(`[Throttle] ${id} over limit on "${event}"`); return false; }
    return true;
  }
  purge(id) { this._m.delete(id); }
}
const throttle = new Throttle();

// ── Spotify Connect helper (server-side calls on behalf of members) ──────────
async function spotifyCall(token, method, path, body) {
  const res = await fetch(`https://api.spotify.com/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204 || res.status === 202) return null;
  if (res.status === 401) return { _tokenExpired: true };
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error?.message || `Spotify ${res.status}`); }
  return res.json().catch(() => null);
}

// Control all Spotify members' native apps
async function broadcastSpotifyPlay(chamber, trackId, positionMs) {
  const members = Array.from(chamber.members.values())
    .filter(m => m.platform === 'spotify' && m.spotifyToken);
  await Promise.allSettled(members.map(m =>
    spotifyCall(m.spotifyToken, 'PUT', '/me/player/play', {
      uris: [`spotify:track:${trackId}`],
      position_ms: Math.max(0, positionMs),
    }).catch(e => console.warn(`[Spotify] play failed for ${m.name}:`, e.message))
  ));
}

async function broadcastSpotifyPause(chamber) {
  const members = Array.from(chamber.members.values())
    .filter(m => m.platform === 'spotify' && m.spotifyToken);
  await Promise.allSettled(members.map(m =>
    spotifyCall(m.spotifyToken, 'PUT', '/me/player/pause').catch(() => {})
  ));
}

async function broadcastSpotifySeek(chamber, positionMs) {
  const members = Array.from(chamber.members.values())
    .filter(m => m.platform === 'spotify' && m.spotifyToken);
  await Promise.allSettled(members.map(m =>
    spotifyCall(m.spotifyToken, 'PUT', `/me/player/seek?position_ms=${positionMs}`).catch(() => {})
  ));
}

// Queue a track on a Spotify member's native app
async function spotifyQueueTrack(token, trackId) {
  return spotifyCall(token, 'POST', `/me/player/queue?uri=${encodeURIComponent(`spotify:track:${trackId}`)}`);
}

// ── Chamber store ────────────────────────────────────────────────────────────
const chambers = new Map();

function makeChamber(id) {
  return {
    id,
    hostSocketId: null,
    members:      new Map(),   // socketId → member
    queue:        [],
    nowPlaying:   null,
    isPlaying:    false,
    pollTimer:    null,
    createdAt:    Date.now(),
  };
}

function dissolveChamber(chamberId, reason = 'dissolved') {
  const ch = chambers.get(chamberId);
  if (!ch) return;
  if (ch.pollTimer) { clearInterval(ch.pollTimer); ch.pollTimer = null; }
  io.to(chamberId).emit('chamber-dissolved', { reason });
  io.in(chamberId).socketsLeave(chamberId);
  chambers.delete(chamberId);
  console.log(`[Chamber ${chamberId}] Dissolved: ${reason}`);
}

function startPolling(ch) {
  if (ch.pollTimer) return;
  ch.pollTimer = setInterval(async () => {
    if (!ch.nowPlaying || !ch.isPlaying) return;
    const host = ch.hostSocketId ? ch.members.get(ch.hostSocketId) : null;
    if (!host?.spotifyToken) return;
    try {
      const state = await spotifyCall(host.spotifyToken, 'GET', '/me/player');
      if (!state || state._tokenExpired) return;
      // Notify host client of current position for UI sync
      const hostSock = io.sockets.sockets.get(ch.hostSocketId);
      if (hostSock && state.progress_ms != null) {
        hostSock.emit('playback-position', { positionMs: state.progress_ms });
      }
    } catch { /* ignore */ }
  }, QUEUE_POLL_INTERVAL);
}

// TTL sweep every 5 min
setInterval(() => {
  const cutoff = Date.now() - CHAMBER_TTL;
  for (const [id, ch] of chambers) {
    if (ch.createdAt < cutoff) dissolveChamber(id, 'expired');
  }
}, 5 * 60_000);

// ── HTTP middleware ───────────────────────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc:  ["'self'"],
      scriptSrc:   ["'self'", "'unsafe-inline'", 'js-cdn.music.apple.com'],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc:    ["'self'", "'unsafe-inline'", 'fonts.googleapis.com'],
      fontSrc:     ["'self'", 'fonts.gstatic.com'],
      connectSrc:  ["'self'", 'ws:', 'wss:', 'api.spotify.com', 'accounts.spotify.com', 'api.music.apple.com', '*.apple.com'],
      imgSrc:      ["'self'", 'data:', 'https:', 'blob:'],
      mediaSrc:    ["'self'", 'https:', 'blob:'],
      frameSrc:    ["'none'"],
      objectSrc:   ["'none'"],
    },
  },
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: false,
}));
app.use(cors({ origin: process.env.ALLOWED_ORIGIN || '*' }));
app.use(express.json({ limit: '16kb' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h', etag: true }));

const clientKey = (req) =>
  req.headers['cf-connecting-ip'] ||
  (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
  req.ip;
const apiLimit     = rateLimit({ windowMs: 60000, max: 60, standardHeaders: true, legacyHeaders: false, keyGenerator: clientKey });
const createLimit  = rateLimit({ windowMs: 3600000, max: 10, keyGenerator: clientKey });
const tokenLimit   = rateLimit({ windowMs: 60000, max: 20, keyGenerator: clientKey });
app.use('/api', apiLimit);

// ── Apple developer token ─────────────────────────────────────────────────────
function makeAppleToken() {
  const { APPLE_TEAM_ID: teamId, APPLE_KEY_ID: keyId, APPLE_PRIVATE_KEY: rawKey } = process.env;
  if (!teamId || !keyId || !rawKey) return null;
  const pk   = rawKey.replace(/\\n/g, '\n');
  const now  = Math.floor(Date.now() / 1000);
  const hdr  = Buffer.from(JSON.stringify({ alg: 'ES256', kid: keyId })).toString('base64url');
  const pay  = Buffer.from(JSON.stringify({ iss: teamId, iat: now, exp: now + 15_552_000 })).toString('base64url');
  const sig_input = `${hdr}.${pay}`;
  const sign = crypto.createSign('SHA256');
  sign.update(sig_input);
  return `${sig_input}.${sign.sign({ key: pk, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

// ── REST routes ───────────────────────────────────────────────────────────────
app.get('/api/config', (_req, res) => {
  const appleToken = makeAppleToken();
  res.json({
    spotifyClientId:      process.env.SPOTIFY_CLIENT_ID || '',
    appleDeveloperToken:  appleToken || '',
    appleMusicConfigured: !!appleToken,
    spotifyConfigured:    !!process.env.SPOTIFY_CLIENT_ID,
  });
});

app.post('/api/chambers', createLimit, (_req, res) => {
  if (chambers.size >= MAX_CHAMBERS)
    return res.status(503).json({ error: 'Server at capacity.' });
  const id = Math.random().toString(36).slice(2, 8).toUpperCase();
  chambers.set(id, makeChamber(id));
  console.log(`[Chamber] Created: ${id}`);
  res.json({ chamberId: id });
});

app.get('/api/chambers/:id', (req, res) => {
  const id = req.params.id.toUpperCase();
  if (!isValidChamber(id)) return res.status(400).json({ error: 'Invalid ID.' });
  const ch = chambers.get(id);
  if (!ch) return res.status(404).json({ error: 'Chamber not found.' });
  res.json({ chamberId: ch.id, memberCount: ch.members.size, hasHost: !!ch.hostSocketId, isPlaying: ch.isPlaying });
});

app.post('/api/spotify/token', tokenLimit, async (req, res) => {
  const { code, redirectUri, codeVerifier, clientId } = req.body;
  if (!code || !redirectUri || !codeVerifier || !clientId)
    return res.status(400).json({ error: 'Missing params.' });
  try {
    const u = new URL(redirectUri);
    const ok = (process.env.ALLOWED_ORIGIN
      ? [process.env.ALLOWED_ORIGIN, 'http://localhost:3000', 'http://127.0.0.1:3000']
      : ['http://localhost:3000', 'http://127.0.0.1:3000']
    ).some(o => { try { return u.origin === new URL(o).origin; } catch { return false; } });
    if (!ok) return res.status(400).json({ error: 'Bad redirect URI.' });
    const r = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, code_verifier: codeVerifier }),
    });
    res.json(await r.json());
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/spotify/refresh', tokenLimit, async (req, res) => {
  const { refreshToken, clientId } = req.body;
  if (!refreshToken || !clientId) return res.status(400).json({ error: 'Missing params.' });
  try {
    const r = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }),
    });
    res.json(await r.json());
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/join/:id', (_req, res) => res.sendFile(path.join(__dirname, 'public/index.html')));
app.get('/callback',  (_req, res) => res.sendFile(path.join(__dirname, 'public/index.html')));
app.use('/api',       (_req, res) => res.status(404).json({ error: 'Not found.' }));

// ── Socket.io ─────────────────────────────────────────────────────────────────
const ipConns = new Map();
io.use((socket, next) => {
  const ip  = (socket.handshake.headers['x-forwarded-for'] || '').split(',')[0].trim() || socket.handshake.address;
  const now = Date.now();
  const rec = ipConns.get(ip) || { n: 0, resetAt: now + 60000 };
  if (now > rec.resetAt) { rec.n = 0; rec.resetAt = now + 60000; }
  rec.n++;
  ipConns.set(ip, rec);
  if (rec.n > 20) return next(new Error('Too many connections.'));
  next();
});
setInterval(() => { const now = Date.now(); for (const [k, v] of ipConns) if (now > v.resetAt) ipConns.delete(k); }, 60000);

io.on('connection', socket => {
  function on(event, limit, windowMs, fn) {
    socket.on(event, data => {
      if (!throttle.allow(socket.id, event, limit, windowMs)) {
        socket.emit('echo-error', { code: 'RATE_LIMITED', message: `Too many "${event}" calls.` });
        return;
      }
      try { fn(data || {}); } catch (e) {
        console.error(`[Socket] ${event}:`, e.message);
        socket.emit('echo-error', { code: 'SERVER_ERROR', message: 'Something went wrong.' });
      }
    });
  }

  function getCh(id) {
    const cid = String(id || '').toUpperCase();
    return isValidChamber(cid) ? (chambers.get(cid) || null) : null;
  }

  // ── Join ───────────────────────────────────────────────────────────────────
  on('join-chamber', 5, 30000, ({ chamberId, userId, displayName, platform, isHost }) => {
    const ch = getCh(chamberId);
    if (!ch) { socket.emit('echo-error', { code: 'NOT_FOUND', message: 'Chamber not found.' }); return; }
    if (ch.members.size >= MAX_MEMBERS) { socket.emit('echo-error', { code: 'FULL', message: 'Chamber is full.' }); return; }

    const cid  = String(chamberId).toUpperCase();
    const name = sanitise(displayName || 'Listener', 48);
    const plat = ['spotify', 'apple'].includes(platform) ? platform : 'spotify';
    const uid  = sanitise(String(userId || ''), 64);

    ch.members.delete(socket.id);
    socket.join(cid);
    socket.data.chamberId = cid;
    socket.data.userId    = uid;

    const member = { id: uid, socketId: socket.id, name, platform: plat, isHost: false, spotifyToken: null, joinedAt: Date.now() };
    if (isHost && !ch.hostSocketId) { ch.hostSocketId = socket.id; member.isHost = true; }
    ch.members.set(socket.id, member);

    socket.emit('chamber-state', {
      queue:      ch.queue,
      nowPlaying: ch.nowPlaying,
      isPlaying:  ch.isPlaying,
      members:    Array.from(ch.members.values()).map(safeMember),
      isHost:     member.isHost,
      chamberId:  ch.id,
    });
    socket.to(cid).emit('member-joined', { member: safeMember(member), members: Array.from(ch.members.values()).map(safeMember) });
    console.log(`[Chamber ${cid}] "${name}" joined (${plat}), host=${member.isHost}, size=${ch.members.size}`);
  });

  // Store Spotify token server-side so we can control native app
  on('register-token', 3, 60000, ({ chamberId, token, platform }) => {
    const ch  = getCh(chamberId);
    const mem = ch?.members.get(socket.id);
    if (!mem || !token) return;
    if (platform === 'spotify') {
      mem.spotifyToken = String(token);
      console.log(`[Chamber ${String(chamberId).toUpperCase()}] Spotify token registered for ${mem.name}`);
      if (!ch.pollTimer) startPolling(ch);
    }
  });

  // ── RTT ───────────────────────────────────────────────────────────────────
  on('measure-rtts', 6, 10000, ({ chamberId }) => {
    const ch = getCh(chamberId);
    if (!ch || ch.hostSocketId !== socket.id) return;
    const nonHost = Array.from(ch.members.values()).filter(m => !m.isHost);
    if (!nonHost.length) { socket.emit('rtt-results', { maxRtt: 0, avgRtt: 0 }); return; }

    const rtts = []; let pending = nonHost.length; const touts = new Map();
    nonHost.forEach(m => {
      const pt  = Date.now();
      const ms2 = io.sockets.sockets.get(m.socketId);
      if (!ms2) { pending--; if (!pending) fin(); return; }
      ms2.emit('rtt-ping', { pingTime: pt });
      const h = ({ pingTime }) => { clearTimeout(touts.get(m.socketId)); rtts.push({ rtt: Date.now() - pingTime }); if (!--pending) fin(); };
      ms2.once('rtt-pong', h);
      touts.set(m.socketId, setTimeout(() => { ms2.off('rtt-pong', h); rtts.push({ rtt: 999 }); if (!--pending) fin(); }, 3000));
    });
    function fin() {
      const max = rtts.length ? Math.max(...rtts.map(r => r.rtt)) : 0;
      const avg = rtts.length ? Math.round(rtts.reduce((s, r) => s + r.rtt, 0) / rtts.length) : 0;
      socket.emit('rtt-results', { maxRtt: max, avgRtt: avg });
    }
  });
  on('rtt-pong', 200, 10000, () => {});

  // ── Playback (host only) — also triggers native Spotify control ───────────
  on('sync-play', 10, 10000, async ({ chamberId, trackData, playAt, positionMs }) => {
    const ch = getCh(chamberId);
    if (!ch || ch.hostSocketId !== socket.id) return;
    const track = validateTrack(trackData);
    if (!track) { socket.emit('echo-error', { code: 'BAD_TRACK', message: 'Invalid track.' }); return; }
    const pa = Number(playAt);
    if (!Number.isFinite(pa) || Math.abs(pa - Date.now()) > 30000) { socket.emit('echo-error', { code: 'BAD_TIMESTAMP' }); return; }

    ch.isPlaying = true; ch.nowPlaying = track;
    const cid = String(chamberId).toUpperCase();

    // 1. Echo sync signal to all clients (for Apple Music + UI)
    io.to(cid).emit('sync-play', { trackData: track, playAt: pa, positionMs: Number(positionMs) || 0 });

    // 2. Also fire Spotify Connect on all Spotify members' native apps
    if (track.platform === 'spotify') {
      broadcastSpotifyPlay(ch, track.platformId, Number(positionMs) || 0).catch(() => {});
    }
  });

  on('sync-pause', 20, 10000, async ({ chamberId, positionMs }) => {
    const ch = getCh(chamberId);
    if (!ch || ch.hostSocketId !== socket.id) return;
    ch.isPlaying = false;
    const cid = String(chamberId).toUpperCase();
    io.to(cid).emit('sync-pause', { positionMs: Number(positionMs) || 0 });
    broadcastSpotifyPause(ch).catch(() => {});
  });

  on('sync-seek', 20, 10000, async ({ chamberId, positionMs, playAt }) => {
    const ch = getCh(chamberId);
    if (!ch || ch.hostSocketId !== socket.id) return;
    const cid = String(chamberId).toUpperCase();
    io.to(cid).emit('sync-seek', { positionMs: Number(positionMs) || 0, playAt: Number(playAt) || Date.now() });
    broadcastSpotifySeek(ch, Number(positionMs) || 0).catch(() => {});
  });

  on('sync-next', 10, 10000, ({ chamberId }) => {
    const ch = getCh(chamberId);
    if (!ch || ch.hostSocketId !== socket.id) return;
    advanceQueue(ch, String(chamberId).toUpperCase());
  });

  // Host ends the chamber — stops all playback and dissolves
  on('end-chamber', 3, 60000, ({ chamberId }) => {
    const ch = getCh(chamberId);
    if (!ch || ch.hostSocketId !== socket.id) return;
    broadcastSpotifyPause(ch).catch(() => {});
    dissolveChamber(String(chamberId).toUpperCase(), 'host_ended');
  });

  on('track-ended', 10, 10000, ({ chamberId }) => {
    const ch = getCh(chamberId);
    if (!ch || ch.hostSocketId !== socket.id) return;
    advanceQueue(ch, String(chamberId).toUpperCase());
  });

  // ── Queue ─────────────────────────────────────────────────────────────────
  on('queue-add', 30, 60000, async ({ chamberId, track }) => {
    const ch = getCh(chamberId);
    if (!ch) return;
    if (ch.queue.length >= MAX_QUEUE) { socket.emit('echo-error', { code: 'QUEUE_FULL', message: 'Queue is full.' }); return; }
    const clean = validateTrack(track);
    if (!clean) { socket.emit('echo-error', { code: 'BAD_TRACK', message: 'Invalid track.' }); return; }
    const mem = ch.members.get(socket.id);
    const item = { ...clean, queueId: uuidv4(), addedBy: mem?.name || 'Unknown', addedByPlatform: mem?.platform, addedAt: Date.now() };
    ch.queue.push(item);
    const cid = String(chamberId).toUpperCase();
    io.to(cid).emit('queue-updated', { queue: ch.queue, nowPlaying: ch.nowPlaying });

    // Queue in native Spotify for all Spotify members
    if (clean.platform === 'spotify') {
      Array.from(ch.members.values())
        .filter(m => m.platform === 'spotify' && m.spotifyToken && m.socketId !== socket.id)
        .forEach(m => spotifyQueueTrack(m.spotifyToken, clean.platformId).catch(() => {}));
    }
  });

  on('queue-reorder', 60, 10000, ({ chamberId, fromIndex, toIndex }) => {
    const ch = getCh(chamberId);
    if (!ch) return;
    const fi = parseInt(fromIndex, 10), ti = parseInt(toIndex, 10);
    if (!Number.isFinite(fi) || !Number.isFinite(ti) || fi === ti) return;
    if (fi < 0 || ti < 0 || fi >= ch.queue.length || ti >= ch.queue.length) return;
    const [item] = ch.queue.splice(fi, 1);
    ch.queue.splice(ti, 0, item);
    io.to(String(chamberId).toUpperCase()).emit('queue-updated', { queue: ch.queue, nowPlaying: ch.nowPlaying });
  });

  on('queue-remove', 60, 10000, ({ chamberId, queueId }) => {
    const ch = getCh(chamberId);
    if (!ch) return;
    ch.queue = ch.queue.filter(t => t.queueId !== sanitise(String(queueId || ''), 64));
    io.to(String(chamberId).toUpperCase()).emit('queue-updated', { queue: ch.queue, nowPlaying: ch.nowPlaying });
  });

  // Kick a member (host only)
  on('kick-member', 10, 30000, ({ chamberId, memberId }) => {
    const ch = getCh(chamberId);
    if (!ch || ch.hostSocketId !== socket.id) return;
    const target = Array.from(ch.members.values()).find(m => m.id === memberId);
    if (!target || target.isHost) return;
    const targetSock = io.sockets.sockets.get(target.socketId);
    if (targetSock) {
      targetSock.emit('you-were-kicked', {});
      targetSock.leave(String(chamberId).toUpperCase());
    }
    ch.members.delete(target.socketId);
    const cid = String(chamberId).toUpperCase();
    io.to(cid).emit('member-left', { socketId: target.socketId, memberId: target.id, members: Array.from(ch.members.values()).map(safeMember) });
    console.log(`[Chamber ${cid}] ${target.name} was kicked`);
  });

  // ── Disconnect ────────────────────────────────────────────────────────────
  socket.on('disconnect', () => {
    throttle.purge(socket.id);
    const { chamberId } = socket.data;
    if (!chamberId) return;
    const ch = chambers.get(chamberId);
    if (!ch) return;

    const member = ch.members.get(socket.id);
    ch.members.delete(socket.id);
    console.log(`[Chamber ${chamberId}] "${member?.name || socket.id}" left (size: ${ch.members.size})`);

    // HOST LEFT → dissolve entire chamber immediately
    if (ch.hostSocketId === socket.id) {
      dissolveChamber(chamberId, 'host_left');
      return;
    }

    // Only 1 member left → dissolve (no point continuing alone)
    if (ch.members.size === 1) {
      dissolveChamber(chamberId, 'alone');
      return;
    }

    // 0 members → schedule cleanup
    if (ch.members.size === 0) {
      setTimeout(() => {
        if (chambers.get(chamberId)?.members.size === 0) dissolveChamber(chamberId, 'empty');
      }, EMPTY_TTL);
      return;
    }

    // Normal departure
    io.to(chamberId).emit('member-left', {
      socketId: socket.id,
      memberId: member?.id,
      members: Array.from(ch.members.values()).map(safeMember),
    });
  });
});

// ── Helpers ───────────────────────────────────────────────────────────────────
function safeMember(m) {
  // Never send token to other clients
  return { id: m.id, socketId: m.socketId, name: m.name, platform: m.platform, isHost: m.isHost, joinedAt: m.joinedAt };
}

function advanceQueue(ch, cid) {
  if (ch.queue.length > 0) {
    const next = ch.queue.shift();
    ch.nowPlaying = next;
    io.to(cid).emit('queue-updated', { queue: ch.queue, nowPlaying: ch.nowPlaying });
    io.sockets.sockets.get(ch.hostSocketId)?.emit('advance-to-track', { track: next });
  } else {
    ch.isPlaying = false; ch.nowPlaying = null;
    io.to(cid).emit('playback-ended', {});
  }
}

// ── Boot ──────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🔊 Echo → http://127.0.0.1:${PORT}\n`);
});
