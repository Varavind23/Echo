/* ═══════════════════════════════════════════════════════════
   Echo — app.js  (mobile-first, Spotify Connect + MusicKit)
═══════════════════════════════════════════════════════════ */
'use strict';

// ── Constants ─────────────────────────────────────────────────────────────
const SPOTIFY_SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'streaming',
  'user-read-email',
  'user-read-private',
].join(' ');

const LS = {
  SPOTIFY_TOKEN:   'echo_sp_token',
  SPOTIFY_REFRESH: 'echo_sp_refresh',
  SPOTIFY_EXPIRY:  'echo_sp_expiry',
  SPOTIFY_CLIENT:  'echo_sp_client',
  PLATFORM:        'echo_platform',
  USER_ID:         'echo_uid',
  USER_NAME:       'echo_name',
  THEME:           'echo_theme',
};
const SS = {
  PENDING_CHAMBER: 'echo_pending_chamber',
  PENDING_HOST:    'echo_pending_host',
  CODE_VERIFIER:   'echo_pkce_verifier',
};

// ── Utility ───────────────────────────────────────────────────────────────
function uid() { return crypto.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36); }
function getUserId() { let id = localStorage.getItem(LS.USER_ID); if (!id) { id = uid(); localStorage.setItem(LS.USER_ID, id); } return id; }
function formatMs(ms) { if (!ms || ms < 0) return '0:00'; const s = Math.floor(ms/1000), m = Math.floor(s/60); return `${m}:${(s%60).toString().padStart(2,'0')}`; }
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
function escHtml(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

// ── Toast ────────────────────────────────────────────────────────────────
const Toast = (() => {
  const el = document.getElementById('toasts');
  function show(msg, type = 'info', dur = 5000) {
    const icons = { success:'✓', error:'✕', warn:'⚠', info:'ℹ' };
    const cls   = { success:'ts', error:'te', warn:'tw', info:'ti' };
    const t = document.createElement('div');
    t.className = `toast ${cls[type]||'ti'}`;
    t.innerHTML = `<span>${icons[type]||'ℹ'}</span><span style="flex:1">${msg}</span><button class="tx" onclick="this.closest('.toast').remove()">×</button>`;
    el.appendChild(t);
    if (dur > 0) setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 220); }, dur);
    return t;
  }
  return { success: (m,d) => show(m,'success',d), error: (m,d) => show(m,'error',d??8000), warn: (m,d) => show(m,'warn',d), info: (m,d) => show(m,'info',d) };
})();

// ── Modal ────────────────────────────────────────────────────────────────
function showModal({ title, body, buttons }) {
  const root = document.getElementById('modal-root');
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  const btns = buttons.map(b => `<button class="btn ${b.cls||'btn-ghost'}" data-action="${b.action}">${b.label}</button>`).join('');
  bg.innerHTML = `<div class="modal"><h3>${title}</h3><p>${body}</p><div class="modal-btns">${btns}</div></div>`;
  root.appendChild(bg);
  bg.addEventListener('click', e => {
    const action = e.target.dataset.action;
    if (action) { bg.remove(); buttons.find(b => b.action === action)?.onClick?.(); }
  });
  return bg;
}

// ── SVG Logo (inline, theme-aware via CSS) ────────────────────────────────
function logoSVG(size) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
<ellipse cx="56.5685" cy="42.9411" rx="44" ry="4" transform="rotate(45 56.5685 42.9411)" fill="#F4FFF8"/>
<path d="M59.2202 40.2895C67.8081 48.8773 75.2638 56.9666 80.3761 63.1013C86.7419 71.5951 87.5604 73.6181C87.5695 73.7835 87.5045 73.877C87.4109 73.9421 87.0813 73.9239 86.5688 73.759C85.9944 73.538 84.2707 72.4994C82.3706 71.2716 76.7287 66.7487C70.594 61.6364 62.5048 54.1807 53.9169 45.5928C45.329 37.0049 37.8732 28.9157 32.761 22.781C26.3952 14.2872 25.5767 12.2642C25.5676 12.0987 25.6326 12.0052C25.7261 11.9402 26.0557 11.9584 26.5683 12.1233C27.9146 12.7678 36.4084 19.1336C50.6323 31.7016 59.2202 40.2895Z" stroke="#F4FFF8" stroke-opacity="0.2" stroke-width="0.5"/>
<ellipse cx="45.2548" cy="54.2547" rx="32" ry="4" transform="rotate(45 45.2548 54.2547)" fill="#F4FFF8" fill-opacity="0.82"/>
<path d="M47.9065 51.603C54.1499 57.8465 66.9852 74.122C67.8641 76.3849 67.7055 76.7053C67.6108 76.8 66.9114 76.7495C65.1222 75.9851C63.6566 75.1881 59.4087 72.0573C54.8126 68.4826 42.6032 56.9063C36.3597 50.6629 27.4522 40.1008C22.76 32.5981C22.6456 32.1245 22.8042 31.804C23.5983 31.7598C25.3875 32.5243C35.6971 40.0268 47.9065 51.603Z" stroke="#F4FFF8" stroke-opacity="0.2" stroke-width="0.5"/>
<ellipse cx="33.9411" cy="65.5682" rx="20" ry="4" transform="rotate(45 33.9411 65.5682)" fill="#F4FFF8" fill-opacity="0.62"/>
</svg>`;
}

function injectLogos() {
  document.querySelectorAll('[id$="-logo"], .logo-wrap').forEach(el => {
    if (!el.querySelector('svg') && el.dataset.logoSize) el.innerHTML = logoSVG(parseInt(el.dataset.logoSize));
  });
  // Specific logo slots
  const sizes = { 'land-logo': 80, 'nfc-logo': 22, 'auth-logo': 52, 'player-logo': 20,
                   'idle-logo': 52, 'art-ph': 36, 'search-logo': 36 };
  Object.entries(sizes).forEach(([id, sz]) => {
    const el = document.getElementById(id);
    if (el && !el.querySelector('svg')) el.innerHTML = logoSVG(sz);
  });
}

// Platform icon helpers
function pIcon(platform, size = 12) {
  if (platform === 'spotify') return `<img src="${SPOTIFY_ICON}" style="width:${size}px;height:${size}px;border-radius:3px;vertical-align:middle;margin-right:3px">`;
  if (platform === 'apple')   return `<img src="${APPLE_ICON}" style="width:${size}px;height:${size}px;border-radius:3px;vertical-align:middle;margin-right:3px">`;
  return '';
}
function pLabel(p)   { return p === 'spotify' ? 'Spotify' : 'Apple Music'; }
function pBadge(p)   { return p === 'spotify' ? 'badge-spotify' : 'badge-apple'; }
function avClass(p)  { return p === 'spotify' ? 'av-spotify' : 'av-apple'; }
function avMiClass(p){ return p === 'spotify' ? 'av-spotify' : 'av-apple'; }

// ═══════════════════════════════════════════════════════
// §1  SPOTIFY SERVICE  (Spotify Connect — native app)
// ═══════════════════════════════════════════════════════
class SpotifyService {
  constructor() {
    this.clientId    = '';
    this.accessToken = null;
    this.userName    = null;
    this.ready       = false;
  }

  // ── PKCE ──────────────────────────────────────────────
  async _pkce() {
    const arr = new Uint8Array(96); crypto.getRandomValues(arr);
    const verifier = btoa(String.fromCharCode(...arr)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
    const data = new TextEncoder().encode(verifier);
    const digest = await crypto.subtle.digest('SHA-256', data);
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
    return { verifier, challenge };
  }

  async auth(clientId) {
    this.clientId = clientId;
    localStorage.setItem(LS.SPOTIFY_CLIENT, clientId);
    const { verifier, challenge } = await this._pkce();
    sessionStorage.setItem(SS.CODE_VERIFIER, verifier);
    const p = new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: this._redir(), code_challenge_method: 'S256', code_challenge: challenge, scope: SPOTIFY_SCOPES });
    location.href = `https://accounts.spotify.com/authorize?${p}`;
  }

  async handleCallback(code) {
    const verifier  = sessionStorage.getItem(SS.CODE_VERIFIER);
    const clientId  = localStorage.getItem(LS.SPOTIFY_CLIENT);
    if (!verifier || !clientId) throw new Error('Auth state missing. Please try again.');
    const res  = await fetch('/api/spotify/token', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ code, redirectUri: this._redir(), codeVerifier: verifier, clientId }) });
    const data = await res.json();
    if (data.error) throw new Error(data.error_description || data.error);
    this._store(data); sessionStorage.removeItem(SS.CODE_VERIFIER);
    return data;
  }

  _store(d) {
    localStorage.setItem(LS.SPOTIFY_TOKEN, d.access_token);
    localStorage.setItem(LS.SPOTIFY_EXPIRY, Date.now() + d.expires_in * 1000);
    if (d.refresh_token) localStorage.setItem(LS.SPOTIFY_REFRESH, d.refresh_token);
    this.accessToken = d.access_token;
  }

  async _ensureToken() {
    const expiry = parseInt(localStorage.getItem(LS.SPOTIFY_EXPIRY)||'0', 10);
    if (Date.now() > expiry - 60000) {
      const rToken = localStorage.getItem(LS.SPOTIFY_REFRESH);
      const cId    = localStorage.getItem(LS.SPOTIFY_CLIENT);
      if (rToken && cId) {
        try {
          const res  = await fetch('/api/spotify/refresh', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ refreshToken: rToken, clientId: cId }) });
          const data = await res.json();
          if (data.access_token) this._store(data);
        } catch {}
      }
    }
    this.accessToken = localStorage.getItem(LS.SPOTIFY_TOKEN) || null;
    this.clientId    = localStorage.getItem(LS.SPOTIFY_CLIENT) || '';
    return !!this.accessToken;
  }

  isLoggedIn() { return !!localStorage.getItem(LS.SPOTIFY_TOKEN); }
  logout() { [LS.SPOTIFY_TOKEN, LS.SPOTIFY_REFRESH, LS.SPOTIFY_EXPIRY].forEach(k => localStorage.removeItem(k)); this.accessToken = null; }
  _redir() { return `${location.origin}/callback`; }

  async getProfile() {
    await this._ensureToken();
    const d = await this._api('GET', '/me');
    this.userName = d.display_name || 'Spotify User';
    return { name: this.userName, id: d.id };
  }

  // ── Spotify Connect (controls native Spotify app) ──────────────────────
  async getDevices() {
    await this._ensureToken();
    const d = await this._api('GET', '/me/player/devices');
    return d?.devices || [];
  }

  // Transfer playback to a device (or let server pick active device)
  async transferPlayback(deviceId) {
    await this._ensureToken();
    await this._api('PUT', '/me/player', { device_ids: [deviceId], play: false });
  }

  // These are called client-side for local feedback; server also calls them for all members
  async play(trackId, positionMs = 0) {
    await this._ensureToken();
    // Try to play on active device
    try {
      await this._api('PUT', '/me/player/play', {
        uris: [`spotify:track:${trackId}`],
        position_ms: Math.max(0, positionMs),
      });
    } catch (e) {
      // No active device — prompt user to open Spotify
      if (e.message?.includes('404') || e.message?.includes('No active device')) {
        Toast.warn('Open Spotify on your device first, then press play again.', 6000);
      } else throw e;
    }
  }

  async pause() { await this._ensureToken(); await this._api('PUT', '/me/player/pause').catch(() => {}); }
  async seek(ms) { await this._ensureToken(); await this._api('PUT', `/me/player/seek?position_ms=${Math.max(0,ms)}`).catch(() => {}); }
  async setVolume(pct) { await this._ensureToken(); await this._api('PUT', `/me/player/volume?volume_percent=${Math.round(pct)}`).catch(() => {}); }
  getPositionMs() { return this._posMs || 0; }

  async getCurrentState() {
    await this._ensureToken();
    try { return await this._api('GET', '/me/player'); } catch { return null; }
  }

  // ── Search (client-side) ────────────────────────────────────────────────
  async search(query) {
    await this._ensureToken();
    const d = await this._api('GET', `/search?q=${encodeURIComponent(query)}&type=track&limit=10`);
    return (d?.tracks?.items || []).filter(Boolean).map(t => this._norm(t));
  }

  async getTrackByISRC(isrc) {
    await this._ensureToken();
    try {
      const d = await this._api('GET', `/search?q=isrc:${encodeURIComponent(isrc)}&type=track&limit=1`);
      const items = d?.tracks?.items;
      if (!items?.length) return null;
      return this._norm(items[0]);
    } catch { return null; }
  }

  _norm(t) {
    return { isrc: t.external_ids?.isrc || null, title: t.name, artist: t.artists.map(a => a.name).join(', '), album: t.album.name, durationMs: t.duration_ms, artwork: t.album.images?.[0]?.url || null, platform: 'spotify', platformId: t.id, explicit: t.explicit };
  }

  async _api(method, path, body) {
    const res = await fetch(`https://api.spotify.com/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.accessToken}`, 'Content-Type': 'application/json' },
      body: body != null ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204 || res.status === 202) return null;
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      let e = {}; try { e = JSON.parse(raw); } catch {}
      console.error('[Spotify API]', method, path, '→', res.status, raw);
      throw new Error(e.error?.message || `Spotify ${res.status}`);
    }
    return res.json();
  }
}

// ═══════════════════════════════════════════════════════
// §2  APPLE MUSIC SERVICE  (MusicKit JS — browser tab)
// ═══════════════════════════════════════════════════════
class AppleMusicService {
  constructor() { this.music = null; this.devToken = null; this.storefront = 'us'; this.ready = false; }

  async init(devToken) {
    if (!devToken) throw new Error('Apple Music not configured on server. See README.');
    this.devToken = devToken;
    await this._loadSDK();
    await MusicKit.configure({ developerToken: devToken, app: { name: 'Echo', build: '1.0' } });
    this.music = MusicKit.getInstance();
    this.storefront = this.music.storefrontId || 'us';
    this.ready = true;
  }

  _loadSDK() {
    return new Promise((res, rej) => {
      if (window.MusicKit) { res(); return; }
      const s = document.createElement('script');
      s.src = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';
      s.onload = res; s.onerror = () => rej(new Error('Failed to load Apple MusicKit'));
      document.head.appendChild(s);
    });
  }

  async auth() {
    if (!this.music) throw new Error('MusicKit not initialised');
    await this.music.authorize();
    return true;
  }

  isLoggedIn() { return this.music?.isAuthorized ?? false; }
  logout() { this.music?.unauthorize?.(); }

  async play(catalogId, positionMs = 0) {
    if (!this.music) throw new Error('MusicKit not ready');
    await this.music.setQueue({ song: catalogId });
    if (positionMs > 0) this.music.seekToTime(positionMs / 1000);
    await this.music.play();
  }

  async pause() { await this.music?.pause(); }
  async seek(ms) { this.music?.seekToTime(ms / 1000); }
  setVolume(pct) { if (this.music) this.music.volume = pct / 100; }
  getPositionMs() { return (this.music?.currentPlaybackTime ?? 0) * 1000; }

  async search(query) {
    if (!this.music) throw new Error('MusicKit not ready');
    const res = await this.music.api.search(query, { types: 'songs', limit: 20 });
    return (res?.songs?.data || []).map(s => this._norm(s));
  }

  async getTrackByISRC(isrc) {
    if (!this.music || !isrc) return null;
    try {
      const res = await fetch(`https://api.music.apple.com/v1/catalog/${this.storefront}/songs?filter[isrc]=${encodeURIComponent(isrc)}&limit=1`, {
        headers: { Authorization: `Bearer ${this.devToken}`, 'Music-User-Token': this.music.musicUserToken || '' },
      });
      if (!res.ok) return null;
      const d = await res.json();
      return d?.data?.[0] ? this._norm(d.data[0]) : null;
    } catch { return null; }
  }

  _norm(s) {
    const a = s.attributes || {};
    const art = a.artwork ? a.artwork.url.replace('{w}','300').replace('{h}','300') : null;
    return { isrc: a.isrc || null, title: a.name || 'Unknown', artist: a.artistName || 'Unknown', album: a.albumName || '', durationMs: a.durationInMillis || 0, artwork: art, platform: 'apple', platformId: s.id, explicit: a.contentRating === 'explicit' };
  }
}

// ═══════════════════════════════════════════════════════
// §3  ISRC RESOLVER
// ═══════════════════════════════════════════════════════
class ISRCResolver {
  constructor(sp, ap) { this._sp = sp; this._ap = ap; this._cache = new Map(); }
  async resolve(track, localPlatform) {
    if (track.platform === localPlatform) return track.platformId;
    const isrc = track.isrc;
    if (!isrc) { Toast.warn(`"${track.title}" has no ISRC — can't match across platforms. It may not play on your device.`, 7000); return null; }
    const key = `${isrc}:${localPlatform}`;
    if (this._cache.has(key)) return this._cache.get(key);
    let id = null;
    try {
      const found = localPlatform === 'spotify' ? await this._sp.getTrackByISRC(isrc) : await this._ap.getTrackByISRC(isrc);
      id = found?.platformId || null;
    } catch {}
    this._cache.set(key, id);
    if (!id) Toast.warn(`"${track.title}" isn't available on ${pLabel(localPlatform)}. It will be skipped on your device.`, 7000);
    return id;
  }
}

// ═══════════════════════════════════════════════════════
// §4  SYNC ENGINE
// ═══════════════════════════════════════════════════════
class SyncEngine {
  constructor(socket) { this._socket = socket; this._timer = null; }
  setService(svc) { this._svc = svc; }

  async initiatePlay(chamberId, track, positionMs = 0) {
    this._setSyncDot('syncing', 'Measuring latency…');
    const { maxRtt } = await this._measureRTTs(chamberId);
    const BUFFER = 200;
    const playAt = Date.now() + maxRtt + BUFFER;
    this._flash();
    this._socket.emit('sync-play', { chamberId, trackData: track, playAt, positionMs });
    return { playAt, maxRtt };
  }

  async schedulePlay(track, playAt, positionMs, localId) {
    clearTimeout(this._timer);
    if (!localId) { this._setSyncDot('', 'Track unavailable on your platform'); return; }
    const delay = playAt - Date.now();
    this._setSyncDot('syncing', `Starting in ${Math.max(0, Math.round(delay))}ms…`);
    this._timer = setTimeout(async () => {
      try {
        const drift = Date.now() - playAt;
        await this._svc.play(localId, positionMs + Math.max(0, drift));
        this._setSyncDot('synced', `Synced · max RTT`);
        this._flash();
      } catch (e) { Toast.error(`Playback error: ${e.message}`); }
    }, Math.max(0, delay));
  }

  async schedulePause(positionMs) {
    clearTimeout(this._timer);
    try { await this._svc?.pause(); this._setSyncDot('', 'Paused'); } catch {}
  }

  async scheduleSeek(positionMs, playAt) {
    clearTimeout(this._timer);
    const delay = Math.max(0, (playAt || Date.now()) - Date.now());
    this._timer = setTimeout(async () => { try { await this._svc?.seek(positionMs); } catch {} }, delay);
  }

  _measureRTTs(chamberId) {
    return new Promise(res => {
      this._socket.emit('measure-rtts', { chamberId });
      this._socket.once('rtt-results', res);
      setTimeout(() => res({ maxRtt: 300 }), 5000);
    });
  }

  _setSyncDot(cls, label) {
    const dot = document.getElementById('sync-dot'); const txt = document.getElementById('sync-txt');
    if (dot) dot.className = 'sdot' + (cls ? ` ${cls}` : '');
    if (txt) txt.textContent = label;
  }

  _flash() {
    // subtle visual pulse
    document.body.style.transition = 'none';
  }

  onTrackEnded(chamberId) {
    this._socket.emit('track-ended', { chamberId });
  }
}

// ═══════════════════════════════════════════════════════
// §5  QUEUE MANAGER
// ═══════════════════════════════════════════════════════
class QueueManager {
  constructor(socket) { this._socket = socket; this._chamberId = null; this._queue = []; this._dragIdx = null; }
  init(chamberId) { this._chamberId = chamberId; }
  setQueue(q) { this._queue = q || []; this.render(); }
  getQueue() { return this._queue; }
  add(track)           { this._socket.emit('queue-add',    { chamberId: this._chamberId, track }); }
  remove(queueId)      { this._socket.emit('queue-remove', { chamberId: this._chamberId, queueId }); }
  reorder(from, to)    { this._socket.emit('queue-reorder',{ chamberId: this._chamberId, fromIndex: from, toIndex: to }); }

  render() {
    const body = document.getElementById('queue-body');
    if (!body) return;
    const q = this._queue;
    if (!q.length) {
      body.innerHTML = `<div class="queue-empty"><div class="logo-wrap" style="opacity:.2">${logoSVG(44)}</div><p>Queue is empty</p><small>Search for songs to add</small></div>`;
      return;
    }
    body.innerHTML = q.map((item, i) => {
      const isNow = item.now;
      const wv    = isNow ? `<div class="wf" style="height:12px;transform:scale(.7)"><div class="wfb"></div><div class="wfb"></div><div class="wfb"></div></div>` : '';
      const art   = item.artwork ? `<img src="${escHtml(item.artwork)}" alt="" onload="this.classList.add('loaded')" loading="lazy"/>` : wv || '';
      return `<div class="qi${isNow?' now':''}" draggable="true" data-idx="${i}" data-qid="${item.queueId}"
        ondragstart="window._qDragStart(event,${i})" ondragover="window._qDragOver(event)" ondragleave="window._qDragLeave(event)" ondrop="window._qDrop(event,${i})">
        <span class="qi-num">${isNow ? '▶' : i}</span>
        <div class="qi-art">${art}</div>
        <div class="qi-info">
          <div class="qi-title">${escHtml(item.title)}</div>
          <div class="qi-meta">${pIcon(item.platform)}<span class="badge ${pBadge(item.platform)}" style="padding:1px 6px;font-size:10px">${pLabel(item.platform)}</span><span style="color:var(--milk3)">${escHtml(item.addedBy)}</span></div>
        </div>
        <span class="qi-dur">${formatMs(item.durationMs)}</span>
        <button class="qi-rm" onclick="window._qRemove('${item.queueId}',event)" title="Remove">✕</button>
      </div>`;
    }).join('');

    // Drag handlers exposed to inline events
    window._qDragStart  = (e, i) => { this._dragIdx = i; e.currentTarget.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; };
    window._qDragOver   = e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; body.querySelectorAll('.qi').forEach(n => n.classList.remove('dover')); e.currentTarget.classList.add('dover'); };
    window._qDragLeave  = e => e.currentTarget.classList.remove('dover');
    window._qDrop       = (e, to) => { e.preventDefault(); body.querySelectorAll('.qi').forEach(n => n.classList.remove('dover','dragging')); if (this._dragIdx !== null && this._dragIdx !== to) { this.reorder(this._dragIdx, to); } this._dragIdx = null; };
    window._qRemove     = (qid, e) => { e.stopPropagation(); this.remove(qid); };
  }
}

// ═══════════════════════════════════════════════════════
// §6  NFCManager
// ═══════════════════════════════════════════════════════
class NFCManager {
  constructor() { this.supported = 'NDEFReader' in window; }
  async writeTag(url) {
    if (!this.supported) { Toast.warn('Web NFC requires Chrome on Android.'); return false; }
    const statusEl = document.getElementById('nfc-status');
    try {
      if (statusEl) statusEl.textContent = 'Hold an NFC tag close to your device…';
      const ndef = new NDEFReader();
      // write() overwrites existing tag content by default
      await ndef.write({ records: [{ recordType: 'url', data: url }] });
      if (statusEl) statusEl.textContent = '✓ Tag written!';
      Toast.success('NFC tag written — anyone can tap it to join.', 4000);
      return true;
    } catch (e) {
      if (statusEl) statusEl.textContent = '';
      if (e.name === 'NotAllowedError') Toast.error('NFC permission denied.');
      else Toast.error(`NFC error: ${e.message}`);
      return false;
    }
  }
}

// ═══════════════════════════════════════════════════════
// §7  SHEET MANAGER
// ═══════════════════════════════════════════════════════
let _openSheet = null;
function openSheet(id) {
  closeSheet();
  const sheet = document.getElementById(`sheet-${id}`);
  const bd    = document.getElementById('sheet-backdrop');
  if (!sheet || !bd) return;
  sheet.classList.add('open'); bd.classList.add('open');
  _openSheet = id;
  // Mark active tab
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.sheet === id));
}
function closeSheet() {
  if (!_openSheet) return;
  document.getElementById(`sheet-${_openSheet}`)?.classList.remove('open');
  document.getElementById('sheet-backdrop')?.classList.remove('open');
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  _openSheet = null;
}
window.closeSheet = closeSheet;
document.getElementById('sheet-backdrop')?.addEventListener('click', closeSheet);

// ═══════════════════════════════════════════════════════
// §8  MAIN APP
// ═══════════════════════════════════════════════════════
class EchoApp {
  constructor() {
    this.spotify    = new SpotifyService();
    this.apple      = new AppleMusicService();
    this.nfc        = new NFCManager();
    this.socket     = null;
    this.sync       = null;
    this.queueMgr   = null;
    this.resolver   = null;

    this.serverConfig  = {};
    this.chamberId     = null;
    this.isHost        = false;
    this.platform      = null;
    this.nowPlaying    = null;
    this.isPlaying     = false;
    this.members       = [];
    this._progTimer    = null;
    this._progStart    = null;
    this._progPos      = 0;

    this._boot();
  }

  async _boot() {
    injectLogos();
    this._applyTheme(localStorage.getItem(LS.THEME) || 'dark');

    // Load server config
    try {
      const res = await fetch('/api/config');
      this.serverConfig = await res.json();
    } catch { this.serverConfig = {}; }

    // Set platform icons
    const spImg = document.getElementById('spotify-img');
    const apImg = document.getElementById('apple-img');
    if (spImg && typeof SPOTIFY_ICON !== 'undefined') spImg.src = SPOTIFY_ICON;
    if (apImg && typeof APPLE_ICON !== 'undefined')   apImg.src = APPLE_ICON;

    const path = location.pathname;

    // NFC / link join
    if (path.startsWith('/join/')) {
      const id = path.split('/join/')[1].toUpperCase();
      sessionStorage.setItem(SS.PENDING_CHAMBER, id);
      sessionStorage.setItem(SS.PENDING_HOST, 'false');
      history.replaceState({}, '', '/');
      this._showAuth(id);
      return;
    }

    // Spotify callback
    if (path === '/callback') {
      const code  = new URLSearchParams(location.search).get('code');
      const error = new URLSearchParams(location.search).get('error');
      history.replaceState({}, '', '/');
      if (error || !code) { Toast.error(`Spotify sign-in failed: ${error || 'no code'}`); this._showView('v-landing'); this._bindLanding(); return; }
      try {
        Toast.info('Signing in to Spotify…', 2000);
        await this.spotify.handleCallback(code);
        this.platform = 'spotify';
        localStorage.setItem(LS.PLATFORM, 'spotify');
        const p = await this.spotify.getProfile();
        localStorage.setItem(LS.USER_NAME, p.name);
        Toast.success(`Signed in as ${p.name}`, 3000);
        const chamberId = sessionStorage.getItem(SS.PENDING_CHAMBER);
        const isHost    = sessionStorage.getItem(SS.PENDING_HOST) === 'true';
        if (chamberId) await this._joinChamber(chamberId, isHost);
        else { this._showView('v-landing'); this._bindLanding(); }
      } catch (e) { Toast.error(`Spotify error: ${e.message}`); this._showView('v-auth'); }
      return;
    }

    // Resume
    const savedPlat = localStorage.getItem(LS.PLATFORM);
    if (savedPlat) {
      const pending = sessionStorage.getItem(SS.PENDING_CHAMBER);
      if (pending) {
        this.platform = savedPlat;
        await this._joinChamber(pending, sessionStorage.getItem(SS.PENDING_HOST) === 'true');
        return;
      }
    }

    this._showView('v-landing');
    this._bindLanding();
  }

  // ── Views ────────────────────────────────────────────────────────────────
  _showView(id) {
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.getElementById(id)?.classList.add('active');
  }

  _showAuth(chamberId, isHost = false) {
    sessionStorage.setItem(SS.PENDING_CHAMBER, chamberId);
    sessionStorage.setItem(SS.PENDING_HOST, isHost ? 'true' : 'false');
    const hint = document.getElementById('auth-hint');
    if (hint) hint.textContent = isHost ? 'Creating your chamber' : `Joining chamber ${chamberId}`;
    this._showView('v-auth');
    this._bindAuth();
  }

  // ── Landing ──────────────────────────────────────────────────────────────
  _bindLanding() {
    document.getElementById('btn-create').onclick = async () => {
      try {
        const res  = await fetch('/api/chambers', { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        this._showSetup(data.chamberId);
      } catch (e) { Toast.error(`Could not create chamber: ${e.message}`); }
    };

    document.getElementById('btn-join').onclick = () => this._startJoin();
    document.getElementById('join-input').addEventListener('keydown', e => { if (e.key === 'Enter') this._startJoin(); });
  }

  _startJoin() {
    const code = document.getElementById('join-input').value.trim().toUpperCase();
    if (code.length < 4) { Toast.warn('Enter a valid chamber code.'); return; }
    sessionStorage.setItem(SS.PENDING_CHAMBER, code);
    sessionStorage.setItem(SS.PENDING_HOST, 'false');
    this._showAuth(code, false);
  }

  // ── Setup ────────────────────────────────────────────────────────────────
  _showSetup(chamberId) {
    this.chamberId = chamberId;
    sessionStorage.setItem(SS.PENDING_CHAMBER, chamberId);
    sessionStorage.setItem(SS.PENDING_HOST, 'true');
    const joinUrl = `${location.origin}/join/${chamberId}`;
    document.getElementById('chamber-code').textContent = chamberId;
    document.getElementById('join-url').textContent     = joinUrl;
    document.getElementById('btn-copy-url').onclick = () => { navigator.clipboard?.writeText(joinUrl); Toast.success('Link copied!', 2000); };
    document.getElementById('btn-write-nfc').onclick = () => this.nfc.writeTag(joinUrl);
    document.getElementById('btn-setup-back').onclick = () => { sessionStorage.removeItem(SS.PENDING_CHAMBER); this._showView('v-landing'); this._bindLanding(); };
    document.getElementById('btn-setup-continue').onclick = () => this._showAuth(chamberId, true);
    this._showView('v-setup');
  }

  // ── Auth ─────────────────────────────────────────────────────────────────
  _bindAuth() {
    document.getElementById('btn-spotify').onclick = () => this._authSpotify();
    document.getElementById('btn-apple').onclick   = () => this._authApple();
    if (!this.serverConfig.appleMusicConfigured) {
      const apBtn = document.getElementById('btn-apple');
      if (apBtn) { apBtn.style.opacity = '.4'; apBtn.querySelector('.pdesc').textContent = 'Not configured on server — see README'; }
    }
  }

  async _authSpotify() {
    const clientId = this.serverConfig.spotifyClientId || localStorage.getItem(LS.SPOTIFY_CLIENT);
    if (!clientId) {
      const id = prompt('Enter your Spotify Client ID (from developer.spotify.com):');
      if (!id) return;
      localStorage.setItem(LS.SPOTIFY_CLIENT, id.trim());
      await this.spotify.auth(id.trim());
      return;
    }
    await this.spotify.auth(clientId);
  }

  async _authApple() {
    if (!this.serverConfig.appleMusicConfigured) { Toast.error('Apple Music is not configured on this server.', 0); return; }
    try {
      Toast.info('Loading Apple Music…', 2000);
      await this.apple.init(this.serverConfig.appleDeveloperToken);
      await this.apple.auth();
      this.platform = 'apple';
      localStorage.setItem(LS.PLATFORM, 'apple');
      localStorage.setItem(LS.USER_NAME, 'Apple Music User');
      Toast.success('Connected to Apple Music', 3000);
      const chamberId = sessionStorage.getItem(SS.PENDING_CHAMBER);
      const isHost    = sessionStorage.getItem(SS.PENDING_HOST) === 'true';
      if (chamberId) await this._joinChamber(chamberId, isHost);
      else { this._showView('v-landing'); this._bindLanding(); }
    } catch (e) { console.error('[Apple Music auth]', e); Toast.error(`Apple Music error: ${e.message}`); }
  }

  // ── Join chamber ──────────────────────────────────────────────────────────
  async _joinChamber(chamberId, isHost) {
    this.chamberId = chamberId;
    this.isHost    = isHost;
    this.platform  = this.platform || localStorage.getItem(LS.PLATFORM) || 'spotify';

    // Validate chamber exists
    try {
      const res = await fetch(`/api/chambers/${chamberId}`);
      if (!res.ok) { Toast.error(`Chamber ${chamberId} not found.`); sessionStorage.removeItem(SS.PENDING_CHAMBER); this._showView('v-landing'); this._bindLanding(); return; }
    } catch { Toast.error('Cannot reach Echo server.'); this._showView('v-landing'); this._bindLanding(); return; }

    // Init music service
    if (this.platform === 'apple' && !this.apple.music) {
      try {
        await this.apple.init(this.serverConfig.appleDeveloperToken);
        if (!this.apple.isLoggedIn()) await this.apple.auth();
      } catch (e) { Toast.error(`Apple Music: ${e.message}`); }
    }

    // Setup
    this.resolver = new ISRCResolver(this.spotify, this.apple);
    this._setupSocket();

    sessionStorage.removeItem(SS.PENDING_CHAMBER);
    sessionStorage.removeItem(SS.PENDING_HOST);
    this._showView('v-player');
    this._bindPlayer();
    document.getElementById('sync-code').textContent = chamberId;
    document.getElementById('sync-code').onclick = () => { navigator.clipboard?.writeText(`${location.origin}/join/${chamberId}`); Toast.success('Link copied!', 2000); };
  }

  // ── Socket ────────────────────────────────────────────────────────────────
  _setupSocket() {
    const io_socket = io({ transports: ['websocket','polling'] });
    this.socket  = io_socket;
    this.sync    = new SyncEngine(io_socket);
    this.queueMgr = new QueueManager(io_socket);
    this.queueMgr.init(this.chamberId);

    const svc = this.platform === 'spotify' ? this.spotify : this.apple;
    this.sync.setService(svc);

    io_socket.on('connect', () => {
      const displayName = localStorage.getItem(LS.USER_NAME) || 'Listener';
      io_socket.emit('join-chamber', { chamberId: this.chamberId, userId: getUserId(), displayName, platform: this.platform, isHost: this.isHost });

      // Register Spotify token server-side so server can control native app
      if (this.platform === 'spotify' && this.spotify.accessToken) {
        io_socket.emit('register-token', { chamberId: this.chamberId, token: this.spotify.accessToken, platform: 'spotify' });
      }
    });

    io_socket.on('disconnect', () => {
      document.getElementById('sync-dot').className = 'sdot';
      document.getElementById('sync-txt').textContent = 'Reconnecting…';
      Toast.warn('Connection lost — reconnecting…');
    });

    io_socket.on('chamber-state', ({ queue, nowPlaying, isPlaying, members, isHost }) => {
      this.isHost    = isHost;
      this.isPlaying = isPlaying;
      this.members   = members;
      this.nowPlaying = nowPlaying;
      this.queueMgr.setQueue(queue);
      this._updateMembers(members);
      if (nowPlaying) this._updateNowPlaying(nowPlaying, isPlaying);
      this._updateControls();
      document.getElementById('sync-dot').className = 'sdot synced';
      document.getElementById('sync-txt').textContent = isHost ? `Host · ${this.platform}` : this.platform;
    });

    io_socket.on('rtt-ping', ({ pingTime }) => io_socket.emit('rtt-pong', { pingTime }));

    io_socket.on('member-joined', ({ members }) => { this.members = members; this._updateMembers(members); });
    io_socket.on('member-left',   ({ members }) => { this.members = members; this._updateMembers(members); });

    io_socket.on('queue-updated', ({ queue, nowPlaying }) => {
      this.queueMgr.setQueue(queue);
      if (nowPlaying !== undefined) { this.nowPlaying = nowPlaying; this._updateNowPlaying(nowPlaying, this.isPlaying); }
    });

    // Host disconnect — dissolve chamber
    // End chamber from host
    io_socket.on('chamber-dissolved', ({ reason }) => {
      clearInterval(this._progTimer);
      const msgs = { host_left: 'The host left — chamber closed.', host_ended: 'The host ended the chamber.', alone: 'Everyone else left — chamber closed.', expired: 'Chamber expired after 4 hours.', empty: 'Chamber closed.', dissolved: 'Chamber closed.' };
      Toast.warn(msgs[reason] || 'Chamber closed.', 6000);
      setTimeout(() => { this._showView('v-landing'); this._bindLanding(); }, 1500);
    });

    io_socket.on('you-were-kicked', () => {
      clearInterval(this._progTimer);
      Toast.warn('You were removed from the chamber.', 6000);
      setTimeout(() => { this._showView('v-landing'); this._bindLanding(); }, 1500);
    });

    // Advance-to-track (host only)
    io_socket.on('advance-to-track', async ({ track }) => {
      if (!this.isHost) return;
      await this._doPlay(track, 0);
    });

    io_socket.on('playback-ended', () => {
      this.isPlaying = false; this.nowPlaying = null;
      this._updateNowPlaying(null, false);
      clearInterval(this._progTimer);
    });

    io_socket.on('playback-position', ({ positionMs }) => {
      this._updateProgress(positionMs, this.nowPlaying?.durationMs);
    });

    // Sync commands
    io_socket.on('sync-play', async ({ trackData, playAt, positionMs }) => {
      this.nowPlaying = trackData; this.isPlaying = true;
      this._updateNowPlaying(trackData, true);
      this._updateControls();
      const localId = await this.resolver.resolve(trackData, this.platform);
      await this.sync.schedulePlay(trackData, playAt, positionMs, localId);
      this._startProgTimer(positionMs, playAt);
    });

    io_socket.on('sync-pause', async ({ positionMs }) => {
      this.isPlaying = false;
      await this.sync.schedulePause(positionMs);
      this._updateControls();
      clearInterval(this._progTimer);
      this._updateProgress(positionMs, this.nowPlaying?.durationMs);
    });

    io_socket.on('sync-seek', async ({ positionMs, playAt }) => {
      await this.sync.scheduleSeek(positionMs, playAt);
    });

    io_socket.on('echo-error', ({ message }) => Toast.error(message));
  }

  // ── Play initiation (host) ────────────────────────────────────────────────
  async _doPlay(track, positionMs = 0) {
    if (!this.isHost) return;
    const localId = await this.resolver.resolve(track, this.platform);
    if (!localId) {
      Toast.error(`"${track.title}" isn't on your ${pLabel(this.platform)} — can't play as host.`);
      this.socket.emit('track-ended', { chamberId: this.chamberId });
      return;
    }
    try {
      const { playAt } = await this.sync.initiatePlay(this.chamberId, track, positionMs);
    } catch (e) { Toast.error(`Playback failed: ${e.message}`); }
  }

  // ── Player UI ─────────────────────────────────────────────────────────────
  _bindPlayer() {
    // Tab bar → sheets
    document.querySelectorAll('.tab').forEach(tab => {
      tab.onclick = () => {
        if (_openSheet === tab.dataset.sheet) { closeSheet(); return; }
        openSheet(tab.dataset.sheet);
        if (tab.dataset.sheet === 'members') this._renderMembers();
        if (tab.dataset.sheet === 'search') {
          const si = document.getElementById('search-input');
          si?.focus();
          if (!si?.value) this._renderSearchHint();
        }
      };
    });

    // Member chip → members sheet
    document.getElementById('member-chip').onclick = () => { openSheet('members'); this._renderMembers(); };

    // Controls (host only)
    document.getElementById('ctrl-play').onclick = () => this._handlePlayPause();
    document.getElementById('ctrl-next').onclick = () => { if (this.isHost) this.socket.emit('sync-next', { chamberId: this.chamberId }); };
    document.getElementById('ctrl-prev').onclick = () => { if (this.isHost && this.nowPlaying) this._doPlay(this.nowPlaying, 0); };

    // Progress seek
    document.getElementById('prog-wrap').addEventListener('click', e => {
      if (!this.isHost || !this.nowPlaying) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const pct  = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const ms   = Math.round(pct * this.nowPlaying.durationMs);
      this.socket.emit('sync-seek', { chamberId: this.chamberId, positionMs: ms, playAt: Date.now() + 200 });
    });

    // End Chamber (host only)
    const endBtn = document.getElementById('btn-end-chamber');
    if (endBtn) {
      if (this.isHost) endBtn.style.display = 'flex';
      endBtn.onclick = () => {
        showModal({
          title: 'End Chamber?',
          body: 'This stops playback for everyone and permanently closes the chamber. This cannot be undone.',
          buttons: [
            { label: 'Cancel', action: 'cancel', cls: 'btn-ghost' },
            { label: 'End for Everyone', action: 'end', cls: 'btn btn-danger',
              onClick: () => this.socket.emit('end-chamber', { chamberId: this.chamberId }) },
          ],
        });
      };
    }

    // Theme toggle
    document.getElementById('btn-theme').onclick = () => {
      const cur  = document.documentElement.getAttribute('data-theme') || 'dark';
      const next = cur === 'dark' ? 'light' : 'dark';
      this._applyTheme(next);
    };

    // Search input — debounced
    const searchInput = document.getElementById('search-input');
    if (searchInput) searchInput.addEventListener('input', debounce(e => this._doSearch(e.target.value), 400));

    // Leave button
    document.getElementById('leave-btn')?.addEventListener('click', () => {
      showModal({
        title: 'Leave chamber?',
        body: "You'll be disconnected. The chamber continues for others.",
        buttons: [
          { label: 'Cancel', action: 'cancel', cls: 'btn-ghost' },
          { label: 'Leave',  action: 'leave',  cls: 'btn btn-danger', onClick: () => { this.socket?.disconnect(); this._showView('v-landing'); this._bindLanding(); } },
        ],
      });
    });
  }

  async _handlePlayPause() {
    if (!this.isHost) return;
    if (this.isPlaying) {
      const svc = this.platform === 'spotify' ? this.spotify : this.apple;
      const posMs = svc.getPositionMs();
      this.socket.emit('sync-pause', { chamberId: this.chamberId, positionMs: posMs });
    } else {
      if (this.nowPlaying) {
        const svc = this.platform === 'spotify' ? this.spotify : this.apple;
        await this._doPlay(this.nowPlaying, svc.getPositionMs());
      } else {
        const q = this.queueMgr.getQueue();
        if (q.length > 0) { const track = q[0]; this.queueMgr.remove(track.queueId); await this._doPlay(track, 0); }
        else { Toast.info('Add songs to the queue first.', 3000); }
      }
    }
  }

  _updateControls() {
    const playBtn  = document.getElementById('ctrl-play');
    const prevBtn  = document.getElementById('ctrl-prev');
    const nextBtn  = document.getElementById('ctrl-next');
    const notice   = document.getElementById('member-notice');
    if (!playBtn) return;
    playBtn.textContent = this.isPlaying ? '⏸' : '▶';
    const canCtrl = this.isHost;
    [playBtn, prevBtn, nextBtn].forEach(b => { if (b) b.disabled = !canCtrl; });
    if (notice) notice.style.display = canCtrl ? 'none' : 'block';
  }

  // ── Now Playing ────────────────────────────────────────────────────────────
  _updateNowPlaying(track, playing) {
    const idle  = document.getElementById('idle-state');
    const state = document.getElementById('track-state');
    const artBox = document.getElementById('art-box');
    if (!track) {
      if (idle)  idle.style.display  = 'flex';
      if (state) state.style.display = 'none';
      this._updateProgress(0, 0);
      this._updateControls();
      clearInterval(this._progTimer);
      return;
    }
    if (idle)  idle.style.display  = 'none';
    if (state) state.style.display = 'flex';

    document.getElementById('track-title').textContent  = track.title  || '—';
    document.getElementById('track-artist').textContent = track.artist || '—';
    document.getElementById('t-tot').textContent        = formatMs(track.durationMs);

    const artImg = document.getElementById('art-img');
    if (artImg) { artImg.src = track.artwork || ''; artImg.classList.remove('loaded'); }
    const ph = document.getElementById('art-ph');
    if (ph) ph.style.display = track.artwork ? 'none' : 'flex';

    if (artBox) artBox.classList.toggle('playing', playing);

    const badge = document.getElementById('track-badge');
    if (badge) badge.innerHTML = `<span class="badge ${pBadge(track.platform)}">${pIcon(track.platform)}${pLabel(track.platform)}</span>`;

    this._updateControls();
  }

  _startProgTimer(startPosMs, playAt) {
    clearInterval(this._progTimer);
    const wallStart = playAt; const posStart = startPosMs;
    this._progTimer = setInterval(() => {
      if (!this.isPlaying || !this.nowPlaying) return;
      const elapsed = Math.max(0, Date.now() - wallStart);
      const posMs   = posStart + elapsed;
      this._updateProgress(posMs, this.nowPlaying.durationMs);
      if (posMs >= this.nowPlaying.durationMs - 1000) {
        clearInterval(this._progTimer);
        if (this.isHost) this.sync.onTrackEnded(this.chamberId);
      }
    }, 500);
  }

  _updateProgress(posMs, durMs) {
    const fill = document.getElementById('prog-fill');
    const cur  = document.getElementById('t-cur');
    if (fill) fill.style.width = durMs > 0 ? `${Math.min(100, (posMs/durMs)*100)}%` : '0%';
    if (cur)  cur.textContent  = formatMs(posMs);
  }

  // ── Members ────────────────────────────────────────────────────────────────
  _updateMembers(members) {
    this.members = members;
    // Chip avatars
    const chipAvs = document.getElementById('chip-avs');
    const chipCnt = document.getElementById('chip-count');
    if (chipAvs) {
      const MAX = 3;
      const shown = members.slice(0, MAX);
      const extra = members.length - MAX;
      chipAvs.innerHTML = shown.map(m => `<div class="av ${avClass(m.platform)}" style="border:2px solid var(--ink);width:28px;height:28px;font-size:10px" title="${escHtml(m.name)}">${m.name[0].toUpperCase()}</div>`).join('');
      if (extra > 0) chipAvs.innerHTML += `<div class="av" style="background:var(--milk6);color:var(--milk3);border:2px solid var(--ink);border-color:var(--border2);width:28px;height:28px;font-size:10px">+${extra}</div>`;
    }
    if (chipCnt) chipCnt.textContent = members.length;
    if (_openSheet === 'members') this._renderMembers();
  }

  _renderMembers() {
    const body     = document.getElementById('members-body');
    const leaveBar = document.getElementById('leave-bar');
    if (!body) return;
    if (leaveBar) leaveBar.style.display = this.isHost ? 'none' : 'block';

    body.innerHTML = this.members.map(m => {
      const hostBadge = m.isHost  ? `<span class="badge badge-host">Host</span>` : '';
      const youLabel  = m.id === getUserId() ? `<span style="font-size:11px;color:var(--milk3)">(you)</span>` : '';
      const kickBtn   = this.isHost && !m.isHost
        ? `<button class="kick-btn" onclick="window._kickMember('${m.id}','${escHtml(m.name)}')">Kick</button>` : '';
      return `<div class="mi">
        <div class="mi-av ${avMiClass(m.platform)}">${m.name[0].toUpperCase()}</div>
        <div class="mi-info">
          <div class="mi-name">${escHtml(m.name)} ${hostBadge} ${youLabel}</div>
          <div class="mi-meta"><span class="badge ${pBadge(m.platform)}">${pIcon(m.platform)}${pLabel(m.platform)}</span></div>
        </div>
        ${kickBtn}
      </div>`;
    }).join('');

    window._kickMember = (memberId, memberName) => {
      showModal({
        title: `Kick ${memberName}?`,
        body: `${memberName} will be removed from the chamber. They can rejoin via the link.`,
        buttons: [
          { label: 'Cancel', action: 'cancel', cls: 'btn-ghost' },
          { label: 'Kick',   action: 'kick',   cls: 'btn btn-danger', onClick: () => { this.socket.emit('kick-member', { chamberId: this.chamberId, memberId }); } },
        ],
      });
    };
  }

  // ── Search ────────────────────────────────────────────────────────────────
  _renderSearchHint() {
    document.getElementById('search-body').innerHTML = `<div class="search-hint"><div class="logo-wrap" style="opacity:.2">${logoSVG(44)}</div><p>Search your music library</p><small id="search-plat">${pLabel(this.platform)}</small></div>`;
  }

  async _doSearch(query) {
    const body = document.getElementById('search-body');
    if (!query.trim()) { this._renderSearchHint(); return; }
    body.innerHTML = `<div class="search-hint"><p>Searching…</p></div>`;
    try {
      const results = this.platform === 'spotify' ? await this.spotify.search(query) : await this.apple.search(query);
      if (!results.length) { body.innerHTML = `<div class="search-hint"><p>No results for "${escHtml(query)}"</p></div>`; return; }
      body.innerHTML = results.map((t, i) => {
        const isrc = t.isrc
          ? `<span class="sr-isrc">ISRC ${t.isrc}</span>`
          : `<span class="sr-isrc miss">⚠ No ISRC — cross-platform limited</span>`;
        const art = t.artwork ? `<img src="${escHtml(t.artwork)}" alt="" loading="lazy" style="width:100%;height:100%;object-fit:cover">` : '';
        return `<div class="sr" onclick="window._addToQ(${i})">
          <div class="sr-art">${art}</div>
          <div class="sr-info">
            <div class="sr-title">${escHtml(t.title)}</div>
            <div class="sr-artist">${escHtml(t.artist)} · ${escHtml(t.album)}</div>
            ${isrc}
          </div>
          <button class="badd" onclick="window._addToQ(${i});event.stopPropagation()" title="Add to queue">+</button>
        </div>`;
      }).join('');

      window._addToQ = i => {
        const track = results[i]; if (!track) return;
        this.queueMgr.add(track);
        Toast.success(`"${track.title}" added to queue`, 2500);
        const btn = document.querySelectorAll('.badd')[i];
        if (btn) { btn.textContent = '✓'; btn.style.background = 'var(--gradient)'; btn.style.color = 'var(--ink)'; setTimeout(() => { btn.textContent = '+'; btn.style.background = ''; btn.style.color = ''; }, 2000); }
      };
    } catch (e) { Toast.error(`Search failed: ${e.message}`); body.innerHTML = `<div class="search-hint"><p>Search error</p><small>${escHtml(e.message)}</small></div>`; }
  }

  // ── Theme ─────────────────────────────────────────────────────────────────
  _applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(LS.THEME, theme);
    const btn = document.getElementById('btn-theme');
    if (btn) btn.textContent = theme === 'light' ? '●' : '◑';
  }
}

// ── Boot ──────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => { window.echo = new EchoApp(); });
