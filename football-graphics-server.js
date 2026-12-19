/* ================================================================
   ⚽ FOOTBALL BROADCAST GRAPHICS — the server side.

   A module of its own, like volleyball-server.js and tennis-server.js:
     - its own MongoDB collections (fgTeams, fgPlayers, fgMatches) — no
       cricket, volleyball, tennis or classic-football data is read or written;
     - its own Socket.IO namespace (/football-graphics) and rooms per match
       ('m:' + matchId), so one match's graphics can never reach another's;
     - its own routes (/api/football/…) and pages (/football-graphics,
       /football-graphics-overlay).
   The classic football scoreboard (football-panel.html / football-overlay.html,
   the 'liveFootballScore' room events) is not touched.

   Shared plumbing only: Firebase sign-in (a verified ID token on every write),
   the R2 client, ffmpeg (no re-encoding — a remux for fast start and a poster
   frame), and sendHtmlNoCache.

   MEDIA BELONGS TO THE PLAYER ID. A player's video, photo and number hang off
   the fgPlayers row keyed by `playerId` — a rename changes the name only, a
   replaced video bumps that player's version only, and the overlay always
   fetches the video from the player it is showing. Videos are streamed to
   disk (never buffered in memory, never base64 in the database), then to
   Cloudflare R2 when it is configured.

   WHO MAY DO WHAT
     - Any signed-in Google account manages its OWN teams, players and
       matches (the football pages are open to every signed-in user, as the
       classic football panel is); the site owner may manage all.
     - An overlay (vMix / OBS) needs only the match's overlay key.
   ================================================================ */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const G = require('./football-graphics.js');

const MAX_LOGO_BYTES = 600 * 1024;
const MAX_PHOTO_BYTES = 450 * 1024;
const MB = 1024 * 1024;
const VIDEO_MAX_BYTES = Math.max(10, Number(process.env.FOOTBALL_VIDEO_MAX_MB) || 250) * MB;
// a signed-in account that is not one of the site's creators gets this much video in all
const VIDEO_QUOTA_BYTES = Math.max(100, Number(process.env.FOOTBALL_VIDEO_QUOTA_MB) || 3072) * MB;
const VIDEO_TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-m4v': 'm4v' };
const VIDEO_MIME = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/mp4', m4v: 'video/mp4' };
// codecs a browser source in vMix / OBS can decode everywhere
const PLAYABLE = /^(h264|avc1|vp8|vp9|av1)$/i;
const OUTPUT_STATES = ['IDLE', 'ENTERING', 'VISIBLE', 'EXITING', 'MORPHING'];
const MAX_PLAYERS_PER_TEAM = 60;

function newId(prefix) { return prefix + crypto.randomBytes(8).toString('hex'); }
function str(v, max) { return G.str(v, max); }
function keyOf(name) { return str(name, 200).toLowerCase().replace(/\s+/g, ' '); }
function color(v, d) { return /^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toLowerCase() : d; }
function safeId(v) { return String(v || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80); }
function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }
function abbr(name) {
  const w = String(name || '').trim().split(/\s+/).filter(Boolean);
  const s = w.length > 1 ? w.map((x) => x[0]).join('') : String(name || '').replace(/[^A-Za-z0-9]/g, '');
  return s.slice(0, 3).toUpperCase() || 'TBD';
}
// "Lionel Andrés Messi" → "MESSI" (the name on a pitch plate)
function displayOf(name) {
  const w = String(name || '').trim().split(/\s+/).filter(Boolean);
  return (w.length ? w[w.length - 1] : '').toUpperCase().slice(0, 18);
}
function cleanImage(input, maxBytes) {
  if (input == null || input === '') return null;
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(input));
  if (!m) return undefined;              // undefined = "invalid", null = "none"
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length || bytes.length > maxBytes) return undefined;
  return { type: m[1], data: m[2], bytes: bytes.length };
}

// the file name the panel sends with a video (URI-encoded; a raw or broken one is kept as it is)
function fileNameOf(v) {
  const s = String(v || '');
  try { return decodeURIComponent(s); } catch (e) { return s; }
}

module.exports = function setupFootballGraphics(deps) {
  const { app, io } = deps;
  const auth = deps.auth;
  const log = deps.log || ((...a) => console.log('[football-graphics]', ...a));
  const MEDIA_DIR = path.join(deps.clipsDir, 'football-media');
  let C = null, ready = null;

  /* ------------------------------------------------------------ database */
  async function init() {
    const db = deps.getDb();
    if (!db) return null;
    const c = { teams: db.collection('fgTeams'), players: db.collection('fgPlayers'), matches: db.collection('fgMatches') };
    await c.teams.createIndex({ teamId: 1 }, { unique: true });
    await c.teams.createIndex({ ownerUid: 1, nameKey: 1 });
    await c.players.createIndex({ playerId: 1 }, { unique: true });
    await c.players.createIndex({ teamId: 1, active: 1 });
    await c.players.createIndex({ ownerUid: 1 });
    await c.matches.createIndex({ matchId: 1 }, { unique: true });
    await c.matches.createIndex({ ownerUid: 1, updatedAt: -1 });
    C = c;
    log('collections ready');
    return c;
  }
  async function col() {
    if (C) return C;
    await deps.whenMongoReady();
    if (!ready) ready = init().catch((e) => { log('init error:', e.message || e); ready = null; return null; });
    return ready;
  }
  const dbDown = (res) => res.status(503).json({ success: false, retry: true, error: 'The football graphics database is not available right now — try again in a moment' });

  /* ------------------------------------------------------------ identity */
  function userOf(d) {
    const email = String(d.email || '').toLowerCase();
    const isOwner = !!email && d.email_verified !== false && email === String(auth.ownerEmail()).toLowerCase();
    return { uid: d.uid, email, isOwner, isCreator: isOwner || (d.email_verified !== false && auth.isCreatorEmail(email)) };
  }
  async function identify(req) {
    const token = auth.extractIdToken(req);
    if (!token) return null;
    const d = await auth.verifyIdTokenFull(token);
    return d && d.uid ? userOf(d) : null;
  }
  const canManage = (user, doc) => !!(user && doc && (user.isOwner || doc.ownerUid === user.uid));
  function route(handler, open) {
    return async (req, res) => {
      const user = await identify(req).catch(() => null);
      if (!open && !user) return res.status(401).json({ success: false, code: 'LOGIN_REQUIRED', error: 'Sign in with Google to manage football graphics' });
      const c = await col();
      if (!c) return dbDown(res);
      try { await handler(req, res, user, c); }
      catch (e) { log('route error', req.method, req.path, e.stack || e); if (!res.headersSent) res.status(500).json({ success: false, error: 'Something went wrong — nothing was half-saved; try again' }); }
    };
  }

  /* ------------------------------------------------------------ public shapes */
  const logoUrl = (t) => (t && t.logo ? `/api/football/teams/${t.teamId}/logo?v=${t.logoV || 1}` : null);
  const photoUrl = (p) => (p && p.photo ? `/api/football/players/${p.playerId}/photo?v=${p.photoV || 1}` : null);
  function publicVideo(p) {
    const v = p && p.video;
    if (!v || v.status !== 'ready') return null;
    return {
      url: `/api/football/players/${p.playerId}/video?v=${v.v}`,
      poster: v.posterFile || v.posterUrl ? `/api/football/players/${p.playerId}/poster?v=${v.v}` : null,
      v: v.v, mime: v.mime || 'video/mp4', durationSec: v.durationSec || null, bytes: v.bytes || null,
      width: v.width || null, height: v.height || null, name: v.name || null,
      storage: v.storage || 'server', uploadedAt: v.uploadedAt || null
    };
  }
  function publicTeam(t) {
    if (!t) return null;
    return {
      teamId: t.teamId, name: t.name, shortName: t.shortName || abbr(t.name), coach: t.coach || '',
      // colors.primary is the colour in use (read from the logo, or the operator's — theirs wins)
      colors: G.teamColors(t.colors),
      logo: logoUrl(t), logoBg: G.logoBg(t.logoBg), logoMeta: t.logo ? G.cleanLogoMeta(t.logoMeta) : null,
      formation: G.FORMATIONS[t.formation] ? t.formation : '4-3-3', updatedAt: t.updatedAt || 0
    };
  }
  function publicPlayer(p) {
    return {
      playerId: p.playerId, teamId: p.teamId, name: p.name, display: p.display || displayOf(p.name), number: p.number || '',
      position: G.POSITIONS[p.position] ? p.position : '', order: p.order || 0,
      photo: photoUrl(p), video: publicVideo(p),
      videoStatus: p.video ? p.video.status : null, videoError: p.video && p.video.status === 'failed' ? p.video.error || 'Upload failed' : null,
      updatedAt: p.updatedAt || 0
    };
  }
  function sortPlayers(list) {
    return list.sort((a, b) => (a.order || 0) - (b.order || 0) || (parseInt(a.number, 10) || 999) - (parseInt(b.number, 10) || 999) || String(a.name).localeCompare(String(b.name)));
  }
  async function teamPlayers(c, teamId) {
    if (!teamId) return [];
    return sortPlayers(await c.players.find({ teamId, active: { $ne: false } }).toArray());
  }

  /* ------------------------------------------------------------ matches: cache, serial writes */
  const cache = new Map();          // matchId → the match document (write-through)
  const chains = new Map();         // matchId → the promise its writes queue on
  function serial(matchId, fn) {
    const prev = chains.get(matchId) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => {});
    chains.set(matchId, tail);
    tail.then(() => { if (chains.get(matchId) === tail) chains.delete(matchId); });
    return run;
  }
  async function loadMatch(c, matchId) {
    const id = safeId(matchId);
    if (!id) return null;
    if (cache.has(id)) return cache.get(id);
    const m = await c.matches.findOne({ matchId: id });
    if (!m || m.archived) return null;
    m.air = G.cleanAir(m.air);
    m.score = G.cleanScore(m.score);
    m.clock = G.cleanClock(m.clock);
    cache.set(id, m);
    // a graphic that ran out (or a line-up that moved on) while the server was down
    const settled = G.settle(m.air, Date.now(), ctxFor(m));
    if (settled) { m.air = settled; await c.matches.updateOne({ matchId: id }, { $set: { air: m.air } }); }
    schedule(c, m);
    return m;
  }
  async function saveMatch(c, m, fields) {
    const set = Object.assign({}, fields, { updatedAt: Date.now() });
    Object.assign(m, set);
    await c.matches.updateOne({ matchId: m.matchId }, { $set: set });
  }

  /* ------------------------------------------------------------ the match as the overlay sees it */
  async function viewOf(c, m) {
    const [ta, tb] = await Promise.all([m.teamA ? c.teams.findOne({ teamId: m.teamA }) : null, m.teamB ? c.teams.findOne({ teamId: m.teamB }) : null]);
    const [pa, pb] = await Promise.all([teamPlayers(c, m.teamA), teamPlayers(c, m.teamB)]);
    const players = {};
    pa.forEach((p) => { players[p.playerId] = Object.assign(publicPlayer(p), { team: 'A' }); });
    pb.forEach((p) => { if (!players[p.playerId]) players[p.playerId] = Object.assign(publicPlayer(p), { team: 'B' }); });
    const valid = (id) => !!players[id];
    const lu = m.lineups || {};
    const teamA = publicTeam(ta) || placeholderTeam('Home', '#1d4ed8');
    const teamB = publicTeam(tb) || placeholderTeam('Away', '#dc2626');
    const lineups = { A: G.cleanLineup(lu.A, (id) => valid(id) && players[id].team === 'A'), B: G.cleanLineup(lu.B, (id) => valid(id) && players[id].team === 'B') };
    if (!lineups.A.coach) lineups.A.coach = teamA.coach || '';
    if (!lineups.B.coach) lineups.B.coach = teamB.coach || '';
    return {
      matchId: m.matchId, title: m.title || '', venue: m.venue || '',
      competition: competitionView(m),
      kickoff: { date: m.kickoffDate || '', time: m.kickoffTime || '' }, note: m.matchNote || '',
      style: cleanStyle(m.style), teams: { A: teamA, B: teamB }, players, lineups, updatedAt: m.updatedAt || 0
    };
  }
  // the emblem shown: the default (NFL), the match's own upload, or none — and whether it has an upload to go back to
  function competitionView(m) {
    const cm = m.competition || {}, mode = G.emblemMode(cm), up = !!cm.logo, D = G.DEFAULT_EMBLEM;
    return {
      name: cm.name || '', emblem: mode, hasUpload: up, anim: mode === 'nfl' ? D.id : '',
      logo: mode === 'custom' ? `/api/football/matches/${m.matchId}/competition-logo?v=${cm.logoV || 1}` : mode === 'nfl' ? D.url : null,
      logoBg: mode === 'nfl' ? 'none' : G.logoBg(cm.logoBg),
      logoMeta: mode === 'custom' ? G.cleanLogoMeta(cm.logoMeta) : mode === 'nfl' ? G.cleanLogoMeta(D.meta) : null
    };
  }
  function placeholderTeam(name, primary) { return { teamId: null, name, shortName: abbr(name), coach: '', colors: G.teamColors({ primary }), logo: null, logoBg: '#ffffff', logoMeta: null, formation: '4-3-3' }; }
  function cleanStyle(s) {
    s = s && typeof s === 'object' ? s : {};
    return {
      accent: color(s.accent, '#22d3a6'),
      base: color(s.base, '#0b1017'),
      clockBg: color(s.clockBg, '#f4f6fa'),
      speed: [0.8, 1, 1.25].includes(Number(s.speed)) ? Number(s.speed) : 1,
      showPeriod: s.showPeriod !== false
    };
  }
  function publicMatch(m, view, manage) {
    return Object.assign({}, view, {
      teamA: m.teamA || null, teamB: m.teamB || null,
      score: m.score, clock: m.clock, air: G.publicAir(m.air, Date.now()),
      key: manage ? m.key : undefined, createdAt: m.createdAt || 0, ownerEmail: manage ? m.ownerEmail || null : undefined
    });
  }
  function listItem(m, names) {
    return { matchId: m.matchId, title: m.title || '', teamA: m.teamA || null, teamB: m.teamB || null, nameA: names[m.teamA] || 'Home', nameB: names[m.teamB] || 'Away',
      score: G.cleanScore(m.score), period: G.cleanClock(m.clock).period, updatedAt: m.updatedAt || 0, createdAt: m.createdAt || 0 };
  }

  /* ------------------------------------------------------------ teams */
  async function ownTeam(c, user, teamId) {
    const t = await c.teams.findOne({ teamId: safeId(teamId) });
    if (!t || t.deleted) return { error: [404, 'No such team'] };
    if (!canManage(user, t)) return { error: [403, 'That is not your team'] };
    return { t };
  }
  function teamFields(b, prev) {
    const out = {};
    if (b.name !== undefined) { out.name = str(b.name, 48); out.nameKey = keyOf(out.name); }
    if (b.shortName !== undefined) out.shortName = str(b.shortName, 4).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    if (b.coach !== undefined) out.coach = str(b.coach, 60);
    if (b.formation !== undefined) out.formation = G.FORMATIONS[b.formation] ? b.formation : '4-3-3';
    if (b.colors && typeof b.colors === 'object') {
      const pc = (prev && prev.colors) || {};
      const bc = b.colors;
      out.colors = { primary: color(bc.primary, pc.primary || '#1d4ed8'), secondary: color(bc.secondary, pc.secondary || '#ffffff'), text: color(bc.text, pc.text || '#ffffff') };
      // auto: the colour the panel read from the logo; manual: the operator's (primary)
      const mode = bc.mode !== undefined ? bc.mode : pc.mode;
      if (mode === 'auto' || mode === 'manual') out.colors.mode = mode;
      const auto = bc.auto !== undefined ? bc.auto : pc.auto;
      if (G.hex(auto, null)) out.colors.auto = G.hex(auto, null);
      const pal = Array.isArray(bc.palette) ? bc.palette : pc.palette;
      if (Array.isArray(pal)) out.colors.palette = pal.map((x) => G.hex(x, null)).filter(Boolean).slice(0, 6);
    }
    if (b.logoBg !== undefined) out.logoBg = G.logoBg(b.logoBg);
    if (b.logoMeta !== undefined) out.logoMeta = G.cleanLogoMeta(b.logoMeta);
    return out;
  }
  app.get('/api/football/mine', route(async (req, res, user, c) => {
    const q = user.isOwner && req.query.all ? {} : { ownerUid: user.uid };
    const teams = await c.teams.find(Object.assign({ deleted: { $ne: true } }, q)).sort({ updatedAt: -1 }).limit(300).toArray();
    const matches = await c.matches.find(Object.assign({ archived: { $ne: true } }, q)).sort({ updatedAt: -1 }).limit(100).toArray();
    const names = {};
    teams.forEach((t) => { names[t.teamId] = t.name; });
    const counts = {};
    if (teams.length) {
      const ps = await c.players.find({ teamId: { $in: teams.map((t) => t.teamId) }, active: { $ne: false } }).toArray();
      ps.forEach((p) => { const k = counts[p.teamId] = counts[p.teamId] || { players: 0, videos: 0 }; k.players++; if (p.video && p.video.status === 'ready') k.videos++; });
    }
    res.json({ success: true, user: { email: user.email, isOwner: user.isOwner },
      teams: teams.map((t) => Object.assign(publicTeam(t), counts[t.teamId] || { players: 0, videos: 0 })),
      matches: matches.map((m) => listItem(m, names)) });
  }));
  app.post('/api/football/teams', route(async (req, res, user, c) => {
    const b = req.body || {};
    const f = teamFields(b, null);
    if (!f.name) return res.status(400).json({ success: false, error: 'The team needs a name' });
    const logo = cleanImage(b.logo, MAX_LOGO_BYTES);
    if (logo === undefined) return res.status(400).json({ success: false, error: 'The logo must be a PNG, JPEG or WebP under 600 KB' });
    const t = Object.assign({ teamId: newId('fgt'), ownerUid: user.uid, ownerEmail: user.email, shortName: abbr(f.name), coach: '', formation: '4-3-3',
      colors: { primary: '#1d4ed8', secondary: '#ffffff', text: '#ffffff' }, logo, logoV: logo ? 1 : 0, createdAt: Date.now(), updatedAt: Date.now() }, f);
    if (!t.shortName) t.shortName = abbr(t.name);
    await c.teams.insertOne(t);
    res.json({ success: true, team: publicTeam(t), players: [] });
  }));
  app.get('/api/football/teams/:teamId', route(async (req, res, user, c) => {
    const r = await ownTeam(c, user, req.params.teamId);
    if (r.error) return res.status(r.error[0]).json({ success: false, error: r.error[1] });
    res.json({ success: true, team: publicTeam(r.t), players: (await teamPlayers(c, r.t.teamId)).map(publicPlayer) });
  }));
  app.put('/api/football/teams/:teamId', route(async (req, res, user, c) => {
    const r = await ownTeam(c, user, req.params.teamId);
    if (r.error) return res.status(r.error[0]).json({ success: false, error: r.error[1] });
    const b = req.body || {};
    const f = teamFields(b, r.t);
    if (f.name === '') return res.status(400).json({ success: false, error: 'The team needs a name' });
    if (b.logo !== undefined) {
      const logo = cleanImage(b.logo, MAX_LOGO_BYTES);
      if (logo === undefined) return res.status(400).json({ success: false, error: 'The logo must be a PNG, JPEG or WebP under 600 KB' });
      f.logo = logo; f.logoV = (r.t.logoV || 0) + 1;
      if (!logo) f.logoMeta = null;
    }
    if (f.shortName === '') f.shortName = abbr(f.name || r.t.name);
    f.updatedAt = Date.now();
    await c.teams.updateOne({ teamId: r.t.teamId }, { $set: f });
    const t = Object.assign({}, r.t, f);
    await announceTeam(c, t.teamId);
    res.json({ success: true, team: publicTeam(t) });
  }));
  app.delete('/api/football/teams/:teamId', route(async (req, res, user, c) => {
    const r = await ownTeam(c, user, req.params.teamId);
    if (r.error) return res.status(r.error[0]).json({ success: false, error: r.error[1] });
    const used = await c.matches.findOne({ archived: { $ne: true }, $or: [{ teamA: r.t.teamId }, { teamB: r.t.teamId }] });
    if (used) return res.status(409).json({ success: false, error: 'This team plays in a match — remove the match first' });
    await c.teams.updateOne({ teamId: r.t.teamId }, { $set: { deleted: true, updatedAt: Date.now() } });
    res.json({ success: true });
  }));
  app.get('/api/football/teams/:teamId/logo', route(async (req, res, user, c) => {
    const t = await c.teams.findOne({ teamId: safeId(req.params.teamId) });
    if (!t || !t.logo || !t.logo.data) return res.status(404).end();
    res.set('Content-Type', t.logo.type);
    res.set('Cache-Control', req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.send(Buffer.from(t.logo.data, 'base64'));
  }, true));

  /* ------------------------------------------------------------ players (stable ids) */
  async function ownPlayer(c, user, playerId) {
    const p = await c.players.findOne({ playerId: safeId(playerId) });
    if (!p || p.active === false) return { error: [404, 'No such player'] };
    if (!canManage(user, p)) return { error: [403, 'That is not your player'] };
    return { p };
  }
  function playerFields(b) {
    const out = {};
    if (b.name !== undefined) { out.name = str(b.name, 60); out.nameKey = keyOf(out.name); }
    if (b.display !== undefined) out.display = str(b.display, 18).toUpperCase();
    if (b.number !== undefined) out.number = str(b.number, 3).replace(/[^0-9]/g, '');
    if (b.position !== undefined) out.position = G.POSITIONS[b.position] ? b.position : '';
    if (b.order !== undefined) out.order = Math.max(0, Math.min(999, Math.round(num(b.order, 0))));
    return out;
  }
  async function numberClash(c, teamId, number, exceptId) {
    if (!number) return null;
    return c.players.findOne({ teamId, number, active: { $ne: false }, playerId: { $ne: exceptId || '' } });
  }
  app.post('/api/football/teams/:teamId/players', route(async (req, res, user, c) => {
    const r = await ownTeam(c, user, req.params.teamId);
    if (r.error) return res.status(r.error[0]).json({ success: false, error: r.error[1] });
    const list = Array.isArray(req.body && req.body.players) ? req.body.players : [req.body || {}];
    const count = await c.players.countDocuments({ teamId: r.t.teamId, active: { $ne: false } });
    if (count + list.length > MAX_PLAYERS_PER_TEAM) return res.status(400).json({ success: false, error: `A team holds up to ${MAX_PLAYERS_PER_TEAM} players` });
    const made = [];
    for (const raw of list.slice(0, MAX_PLAYERS_PER_TEAM)) {
      const f = playerFields(raw || {});
      if (!f.name) continue;
      const clash = await numberClash(c, r.t.teamId, f.number);
      if (clash) return res.status(409).json({ success: false, error: `Shirt number ${f.number} is already worn by ${clash.name}`, players: made.map(publicPlayer) });
      const p = Object.assign({ playerId: newId('fgp'), teamId: r.t.teamId, ownerUid: r.t.ownerUid, number: '', position: '', display: '', order: count + made.length, active: true,
        photo: null, photoV: 0, video: null, videoV: 0, createdAt: Date.now(), updatedAt: Date.now() }, f);
      await c.players.insertOne(p);
      made.push(p);
    }
    if (!made.length) return res.status(400).json({ success: false, error: 'A player needs a name' });
    await announceTeam(c, r.t.teamId);
    res.json({ success: true, players: made.map(publicPlayer), player: publicPlayer(made[0]) });
  }));
  // A rename (or a new number / position) changes those fields only: the
  // player's id — and so the photo and the video it owns — stay.
  app.put('/api/football/players/:playerId', route(async (req, res, user, c) => {
    const r = await ownPlayer(c, user, req.params.playerId);
    if (r.error) return res.status(r.error[0]).json({ success: false, error: r.error[1] });
    const f = playerFields(req.body || {});
    if (f.name === '') return res.status(400).json({ success: false, error: 'A player needs a name' });
    if (f.number !== undefined) {
      const clash = await numberClash(c, r.p.teamId, f.number, r.p.playerId);
      if (clash) return res.status(409).json({ success: false, error: `Shirt number ${f.number} is already worn by ${clash.name}` });
    }
    f.updatedAt = Date.now();
    await c.players.updateOne({ playerId: r.p.playerId }, { $set: f });
    await announceTeam(c, r.p.teamId);
    res.json({ success: true, player: publicPlayer(Object.assign({}, r.p, f)) });
  }));
  app.delete('/api/football/players/:playerId', route(async (req, res, user, c) => {
    const r = await ownPlayer(c, user, req.params.playerId);
    if (r.error) return res.status(r.error[0]).json({ success: false, error: r.error[1] });
    // the row stays (its media too) — only the rosters stop showing it
    await c.players.updateOne({ playerId: r.p.playerId }, { $set: { active: false, updatedAt: Date.now() } });
    await announceTeam(c, r.p.teamId);
    res.json({ success: true });
  }));
  app.get('/api/football/players/:playerId/photo', route(async (req, res, user, c) => {
    const p = await c.players.findOne({ playerId: safeId(req.params.playerId) });
    if (!p || !p.photo || !p.photo.data) return res.status(404).end();
    res.set('Content-Type', p.photo.type);
    res.set('Cache-Control', req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.send(Buffer.from(p.photo.data, 'base64'));
  }, true));
  app.put('/api/football/players/:playerId/photo', route(async (req, res, user, c) => {
    const r = await ownPlayer(c, user, req.params.playerId);
    if (r.error) return res.status(r.error[0]).json({ success: false, error: r.error[1] });
    const photo = cleanImage(req.body && req.body.photo, MAX_PHOTO_BYTES);
    if (photo === undefined) return res.status(400).json({ success: false, error: 'The photo must be a PNG, JPEG or WebP under 450 KB' });
    const photoV = photo ? (r.p.photoV || 0) + 1 : r.p.photoV || 0;
    await c.players.updateOne({ playerId: r.p.playerId }, { $set: { photo, photoV, updatedAt: Date.now() } });
    await announceTeam(c, r.p.teamId);
    res.json({ success: true, player: publicPlayer(Object.assign({}, r.p, { photo, photoV })) });
  }));

  /* ------------------------------------------------------------ player videos */
  function probe(file) {
    return new Promise((resolve) => {
      if (!deps.ffmpegPath) return resolve(null);
      let err = '', p;
      try { p = spawn(deps.ffmpegPath, ['-hide_banner', '-i', file], { stdio: ['ignore', 'ignore', 'pipe'] }); } catch (e) { return resolve(null); }
      const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) { /* gone */ } }, 10000);
      p.stderr.on('data', (d) => { if (err.length < 20000) err += d; });
      p.on('error', () => { clearTimeout(timer); resolve(null); });
      p.on('close', () => {
        clearTimeout(timer);
        const dur = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err);
        const vid = /Stream #[^\n]*Video: ([a-z0-9_]+)[^\n]*?, (\d{2,5})x(\d{2,5})/i.exec(err);
        resolve({
          durationSec: dur ? Math.round((+dur[1] * 3600 + +dur[2] * 60 + +dur[3]) * 100) / 100 : null,
          codec: vid ? vid[1].toLowerCase() : null, width: vid ? +vid[2] : null, height: vid ? +vid[3] : null
        });
      });
    });
  }
  function r2() { return deps.r2 && deps.r2(); }
  async function r2Put(key, file, type) {
    const r = r2();
    if (!r || !r.client || !r.bucket) return null;
    const stat = await fs.promises.stat(file);
    await r.client.send(new r.PutObjectCommand({ Bucket: r.bucket, Key: key, Body: fs.createReadStream(file), ContentLength: stat.size, ContentType: type, CacheControl: 'public, max-age=31536000, immutable' }));
    return r.publicUrl ? `${r.publicUrl}/${key}` : null;
  }
  async function r2Delete(key) {
    const r = r2();
    if (!r || !r.client || !key || !r.DeleteObjectCommand) return;
    try { await r.client.send(new r.DeleteObjectCommand({ Bucket: r.bucket, Key: key })); } catch (e) { log('r2 delete failed', key, e.message || e); }
  }
  async function dropVideoFiles(v) {
    if (!v) return;
    for (const f of [v.file, v.posterFile]) if (f) fs.promises.unlink(f).catch(() => {});
    await r2Delete(v.r2Key);
    await r2Delete(v.posterR2Key);
  }
  async function videoBytesOf(c, ownerUid) {
    const rows = await c.players.find({ ownerUid, 'video.status': 'ready' }).toArray();
    return rows.reduce((s, p) => s + ((p.video && p.video.bytes) || 0), 0);
  }
  const uploading = new Set();    // playerIds with an upload running
  // The body is the video itself (Content-Type video/mp4, video/webm or
  // video/quicktime), streamed to disk as it arrives.
  app.put('/api/football/players/:playerId/video', route(async (req, res, user, c) => {
    const r = await ownPlayer(c, user, req.params.playerId);
    if (r.error) { req.resume(); return res.status(r.error[0]).json({ success: false, error: r.error[1] }); }
    const p = r.p;
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const ext = VIDEO_TYPES[type];
    if (!ext) { req.resume(); return res.status(415).json({ success: false, error: 'Upload an MP4 (H.264), WebM or MOV (H.264) video' }); }
    const declared = Number(req.headers['content-length']) || 0;
    if (declared > VIDEO_MAX_BYTES) { req.resume(); return res.status(413).json({ success: false, error: `The video is over ${Math.round(VIDEO_MAX_BYTES / MB)} MB — trim or compress it first` }); }
    if (!user.isCreator) {
      const used = await videoBytesOf(c, p.ownerUid) - ((p.video && p.video.bytes) || 0);
      if (used + declared > VIDEO_QUOTA_BYTES) { req.resume(); return res.status(413).json({ success: false, error: `Your player videos would pass ${Math.round(VIDEO_QUOTA_BYTES / MB)} MB in all — remove some first` }); }
    }
    if (uploading.has(p.playerId)) { req.resume(); return res.status(409).json({ success: false, error: 'A video for this player is already uploading' }); }
    uploading.add(p.playerId);
    const dir = path.join(MEDIA_DIR, safeId(p.playerId));
    const version = (p.videoV || 0) + 1;
    const tmp = path.join(dir, `upload-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`);
    let bytes = 0, tooBig = false;
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(tmp);
        let done = false;
        const fail = (e) => { if (done) return; done = true; out.destroy(); reject(e); };
        req.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes > VIDEO_MAX_BYTES && !tooBig) { tooBig = true; req.unpipe(out); fail(new Error('too-big')); req.resume(); }
        });
        // the operator cancelled (or the connection dropped) half-way
        req.on('close', () => { if (!req.complete) fail(new Error('aborted')); });
        req.on('error', fail);
        out.on('error', fail);
        out.on('finish', () => { if (!done) { done = true; resolve(); } });
        req.pipe(out);
      });
    } catch (e) {
      uploading.delete(p.playerId);
      fs.promises.unlink(tmp).catch(() => {});
      if (e.message === 'too-big') return res.status(413).json({ success: false, error: `The video is over ${Math.round(VIDEO_MAX_BYTES / MB)} MB — trim or compress it first` });
      if (e.message === 'aborted') return;   // the operator cancelled: nothing changed
      log('video store failed', e.message || e);
      return res.status(500).json({ success: false, error: 'Could not store the video — try again' });
    }
    try {
      if (!bytes) { fs.promises.unlink(tmp).catch(() => {}); return res.status(400).json({ success: false, error: 'The upload was empty' }); }
      const info = await probe(tmp);
      if (info && info.codec && !PLAYABLE.test(info.codec)) {
        fs.promises.unlink(tmp).catch(() => {});
        const hevc = /hevc|h265/.test(info.codec);
        return res.status(415).json({ success: false, error: hevc
          ? 'This video is HEVC (iPhone “High Efficiency”) — vMix / OBS browser sources cannot play it. Export it as H.264 MP4 (“Most Compatible”) and upload again.'
          : `This video uses the ${info.codec} codec, which a browser source cannot play. Export it as H.264 MP4 and upload again.` });
      }
      if (deps.ffmpegPath && info && !info.codec) {
        fs.promises.unlink(tmp).catch(() => {});
        return res.status(415).json({ success: false, error: 'That file has no video a browser can play' });
      }
      const file = path.join(dir, `video-v${version}.${ext}`);
      await fs.promises.rename(tmp, file);
      // the index to the front (fast first frame) and a poster — never a re-encode
      if (deps.clipMedia && deps.ffmpegPath && ext !== 'webm') await deps.clipMedia.ensureFastStart(file, deps.ffmpegPath).catch(() => null);
      let posterFile = path.join(dir, `poster-v${version}.jpg`);
      if (deps.clipMedia && deps.ffmpegPath) {
        const at = info && info.durationSec ? Math.min(1, info.durationSec / 3) : 0.5;
        const ok = await deps.clipMedia.makePoster(file, posterFile, deps.ffmpegPath, { atSec: at, maxWidth: 1280 }).then(() => fs.existsSync(posterFile)).catch(() => false);
        if (!ok) posterFile = null;
      } else posterFile = null;
      const stat = await fs.promises.stat(file);
      const video = {
        status: 'ready', v: version, ext, mime: VIDEO_MIME[ext] || type, bytes: stat.size, name: str(fileNameOf(req.headers['x-file-name']), 120) || null,
        durationSec: info ? info.durationSec : null, width: info ? info.width : null, height: info ? info.height : null, codec: info ? info.codec : null,
        file, posterFile, storage: 'server', uploadedAt: Date.now(), by: user.email
      };
      // to Cloudflare R2 when it is set up — the website's copy goes once R2 has it
      if (r2()) {
        try {
          const key = `football/players/${p.playerId}/video-v${version}.${ext}`;
          const url = await r2Put(key, file, video.mime);
          video.r2Key = key; video.r2Url = url;
          if (posterFile) {
            const pk = `football/players/${p.playerId}/poster-v${version}.jpg`;
            video.posterUrl = await r2Put(pk, posterFile, 'image/jpeg');
            video.posterR2Key = pk;
          }
          if (url) {
            video.storage = 'r2';
            fs.promises.unlink(file).catch(() => {});
            if (posterFile && video.posterUrl) fs.promises.unlink(posterFile).catch(() => {});
            video.file = null;
            if (video.posterUrl) video.posterFile = null;
          }
        } catch (e) { log('r2 upload failed — kept on the server', p.playerId, e.message || e); video.r2Error = String(e.message || e).slice(0, 200); }
      }
      const fresh = await c.players.findOne({ playerId: p.playerId });
      const old = fresh && fresh.video;
      await c.players.updateOne({ playerId: p.playerId }, { $set: { video, videoV: version, updatedAt: Date.now() } });
      if (old && old.v !== version) await dropVideoFiles(old);   // the replaced video only
      await announceTeam(c, p.teamId);
      res.json({ success: true, player: publicPlayer(Object.assign({}, fresh || p, { video, videoV: version })) });
    } catch (e) {
      log('video finish failed', e.stack || e);
      fs.promises.unlink(tmp).catch(() => {});
      if (!res.headersSent) res.status(500).json({ success: false, error: 'Could not finish the video — try again' });
    } finally {
      uploading.delete(p.playerId);
    }
  }));
  app.delete('/api/football/players/:playerId/video', route(async (req, res, user, c) => {
    const r = await ownPlayer(c, user, req.params.playerId);
    if (r.error) return res.status(r.error[0]).json({ success: false, error: r.error[1] });
    const old = r.p.video;
    await c.players.updateOne({ playerId: r.p.playerId }, { $set: { video: null, updatedAt: Date.now() } });
    await dropVideoFiles(old);
    await announceTeam(c, r.p.teamId);
    res.json({ success: true, player: publicPlayer(Object.assign({}, r.p, { video: null })) });
  }));
  // The video (or its poster) of a player — always the one this player owns now;
  // a versioned URL never changes, so browsers and vMix keep it cached.
  function serveMedia(kind) {
    return route(async (req, res, user, c) => {
      const p = await c.players.findOne({ playerId: safeId(req.params.playerId) });
      const v = p && p.video;
      if (!v || v.status !== 'ready') return res.status(404).json({ success: false, error: 'No video for this player' });
      if (req.query.v && Number(req.query.v) !== v.v) return res.redirect(302, `/api/football/players/${p.playerId}/${kind}?v=${v.v}`);
      const local = kind === 'video' ? v.file : v.posterFile;
      const remote = kind === 'video' ? v.r2Url : v.posterUrl;
      res.set('Cache-Control', req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache');
      if (local && fs.existsSync(local)) {
        res.set('Content-Type', kind === 'video' ? v.mime || 'video/mp4' : 'image/jpeg');
        return res.sendFile(path.resolve(local), { acceptRanges: true, maxAge: req.query.v ? '365d' : 0, immutable: !!req.query.v });
      }
      if (remote) return res.redirect(302, remote);
      res.status(404).json({ success: false, error: 'The file is missing — upload the video again' });
    }, true);
  }
  app.get('/api/football/players/:playerId/video', serveMedia('video'));
  app.get('/api/football/players/:playerId/poster', serveMedia('poster'));

  /* ------------------------------------------------------------ matches */
  async function ownMatch(c, user, matchId) {
    const m = await loadMatch(c, matchId);
    if (!m) return { error: [404, 'Match not found'] };
    if (!canManage(user, m)) return { error: [403, 'That is not your match'] };
    return { m };
  }
  async function checkTeam(c, user, teamId) {
    if (!teamId) return null;
    const r = await ownTeam(c, user, teamId);
    return r.error ? r.error[1] : null;
  }
  app.post('/api/football/matches', route(async (req, res, user, c) => {
    const b = req.body || {};
    const teamA = safeId(b.teamA) || null, teamB = safeId(b.teamB) || null;
    for (const t of [teamA, teamB]) { const e = await checkTeam(c, user, t); if (e) return res.status(400).json({ success: false, error: e }); }
    if (teamA && teamA === teamB) return res.status(400).json({ success: false, error: 'Pick two different teams' });
    const [ta, tb] = await Promise.all([teamA ? c.teams.findOne({ teamId: teamA }) : null, teamB ? c.teams.findOne({ teamId: teamB }) : null]);
    const m = {
      matchId: newId('fgm'), ownerUid: user.uid, ownerEmail: user.email, key: crypto.randomBytes(9).toString('hex'),
      title: str(b.title, 80), venue: str(b.venue, 80), competition: { name: str(b.competition, 60), logo: null, logoV: 0 },
      teamA, teamB, score: G.cleanScore({}), clock: G.cleanClock({ half: b.half }), air: G.idle(0),
      lineups: { A: G.cleanLineup({ formation: ta && ta.formation }), B: G.cleanLineup({ formation: tb && tb.formation }) },
      style: cleanStyle(b.style), createdAt: Date.now(), updatedAt: Date.now(),
      kickoffDate: /^\d{4}-\d{2}-\d{2}$/.test(String(b.kickoffDate || '')) ? String(b.kickoffDate) : '',
      kickoffTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.kickoffTime || '')) ? String(b.kickoffTime) : '',
      matchNote: str(b.note, 60)
    };
    await c.matches.insertOne(m);
    cache.set(m.matchId, m);
    res.json({ success: true, match: publicMatch(m, await viewOf(c, m), true) });
  }));
  app.get('/api/football/matches/:matchId', route(async (req, res, user, c) => {
    const r = await ownMatch(c, user, req.params.matchId);
    if (r.error) return res.status(r.error[0]).json({ success: false, error: r.error[1] });
    res.json({ success: true, match: publicMatch(r.m, await viewOf(c, r.m), true), outputs: publicOutputs(r.m.matchId), now: Date.now() });
  }));
  app.put('/api/football/matches/:matchId', route(async (req, res, user, c) => {
    const r0 = await ownMatch(c, user, req.params.matchId);
    if (r0.error) return res.status(r0.error[0]).json({ success: false, error: r0.error[1] });
    const b = req.body || {};
    const out = await serial(r0.m.matchId, async () => {
      const m = await loadMatch(c, r0.m.matchId);
      const set = {};
      if (b.title !== undefined) set.title = str(b.title, 80);
      if (b.venue !== undefined) set.venue = str(b.venue, 80);
      if (b.competition !== undefined) set.competition = Object.assign({}, set.competition || m.competition || {}, { name: str(b.competition, 60) });
      if (b.emblemBg !== undefined) set.competition = Object.assign({}, set.competition || m.competition || {}, { logoBg: G.logoBg(b.emblemBg) });
      if (b.emblem !== undefined) {
        const em = String(b.emblem);
        if (G.EMBLEM_MODES.indexOf(em) < 0) return { error: [400, 'Emblem: nfl, custom or none'] };
        if (em === 'custom' && !(m.competition && m.competition.logo)) return { error: [400, 'Upload an emblem first'] };
        set.competition = Object.assign({}, set.competition || m.competition || {}, { logoMode: em });
      }
      if (b.kickoffDate !== undefined) set.kickoffDate = /^\d{4}-\d{2}-\d{2}$/.test(String(b.kickoffDate)) ? String(b.kickoffDate) : '';
      if (b.kickoffTime !== undefined) set.kickoffTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.kickoffTime)) ? String(b.kickoffTime) : '';
      if (b.note !== undefined) set.matchNote = str(b.note, 60);
      if (b.style !== undefined) set.style = cleanStyle(Object.assign({}, m.style || {}, b.style || {}));
      for (const side of ['A', 'B']) {
        const k = 'team' + side;
        if (b[k] === undefined) continue;
        const id = safeId(b[k]) || null;
        const e = await checkTeam(c, user, id);
        if (e) return { error: [400, e] };
        if (id !== m[k]) { set[k] = id; set['lineups.' + side] = G.cleanLineup({}); }
      }
      const a = set.teamA !== undefined ? set.teamA : m.teamA, bb = set.teamB !== undefined ? set.teamB : m.teamB;
      if (a && a === bb) return { error: [400, 'Pick two different teams'] };
      if (Object.keys(set).some((k) => k.startsWith('lineups.'))) {
        const lu = Object.assign({}, m.lineups || {});
        Object.keys(set).filter((k) => k.startsWith('lineups.')).forEach((k) => { lu[k.split('.')[1]] = set[k]; delete set[k]; });
        set.lineups = lu;
      }
      await saveMatch(c, m, set);
      return { m };
    });
    if (out.error) return res.status(out.error[0]).json({ success: false, error: out.error[1] });
    const view = await broadcastView(c, out.m);
    res.json({ success: true, match: publicMatch(out.m, view, true) });
  }));
  // a team's starting eleven, substitutes, formation, captain and coach for this match
  app.put('/api/football/matches/:matchId/lineups/:team', route(async (req, res, user, c) => {
    const side = req.params.team === 'A' || req.params.team === 'B' ? req.params.team : null;
    if (!side) return res.status(400).json({ success: false, error: 'Team A or B' });
    const r0 = await ownMatch(c, user, req.params.matchId);
    if (r0.error) return res.status(r0.error[0]).json({ success: false, error: r0.error[1] });
    const out = await serial(r0.m.matchId, async () => {
      const m = await loadMatch(c, r0.m.matchId);
      const teamId = m['team' + side];
      if (!teamId) return { error: [400, 'Choose the team first'] };
      const ids = new Set((await teamPlayers(c, teamId)).map((p) => p.playerId));
      const raw = req.body || {};
      const lu = G.cleanLineup(raw, (id) => ids.has(id));
      const lineups = Object.assign({}, m.lineups || {}, { [side]: lu });
      await saveMatch(c, m, { lineups });
      // the line-up on air follows: a player who left the list is no longer picked
      if (m.air.gfx && m.air.gfx.scene === 'lineup' && m.air.gfx.data.team === side) {
        const order = G.orderOf(lu, m.air.gfx.data.list);
        if (m.air.gfx.data.playerId && order.indexOf(m.air.gfx.data.playerId) < 0) {
          const res2 = G.applyCommand(m.air, { action: 'update', data: { playerId: order[0] || null } }, ctxFor(m), Date.now());
          if (res2.ok && res2.next) await setAir(c, m, res2.next);
        }
      }
      return { m, lu };
    });
    if (out.error) return res.status(out.error[0]).json({ success: false, error: out.error[1] });
    const view = await broadcastView(c, out.m);
    res.json({ success: true, lineup: view.lineups[side], match: publicMatch(out.m, view, true) });
  }));
  app.put('/api/football/matches/:matchId/competition-logo', route(async (req, res, user, c) => {
    const r0 = await ownMatch(c, user, req.params.matchId);
    if (r0.error) return res.status(r0.error[0]).json({ success: false, error: r0.error[1] });
    const logo = cleanImage(req.body && req.body.logo, MAX_LOGO_BYTES);
    if (logo === undefined) return res.status(400).json({ success: false, error: 'The emblem must be a PNG, JPEG or WebP under 600 KB' });
    const m = await serial(r0.m.matchId, async () => {
      const mm = await loadMatch(c, r0.m.matchId);
      // a new upload is shown at once; taking it away goes back to the default (or stays at None)
      const was = G.emblemMode(mm.competition);
      const comp = Object.assign({}, mm.competition || {}, { logo, logoV: ((mm.competition && mm.competition.logoV) || 0) + 1, logoMeta: logo ? G.cleanLogoMeta(req.body && req.body.meta) : null,
        logoMode: logo ? 'custom' : was === 'none' ? 'none' : 'nfl' });
      await saveMatch(c, mm, { competition: comp });
      return mm;
    });
    const view = await broadcastView(c, m);
    res.json({ success: true, match: publicMatch(m, view, true) });
  }));
  app.get('/api/football/matches/:matchId/competition-logo', route(async (req, res, user, c) => {
    const m = await c.matches.findOne({ matchId: safeId(req.params.matchId) });
    const l = m && m.competition && m.competition.logo;
    if (!l || !l.data) return res.status(404).end();
    res.set('Content-Type', l.type);
    res.set('Cache-Control', req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.send(Buffer.from(l.data, 'base64'));
  }, true));
  app.delete('/api/football/matches/:matchId', route(async (req, res, user, c) => {
    const r0 = await ownMatch(c, user, req.params.matchId);
    if (r0.error) return res.status(r0.error[0]).json({ success: false, error: r0.error[1] });
    await c.matches.updateOne({ matchId: r0.m.matchId }, { $set: { archived: true, updatedAt: Date.now() } });
    cache.delete(r0.m.matchId);
    clearTimeout(timers.get(r0.m.matchId)); timers.delete(r0.m.matchId);
    nsp.to(room(r0.m.matchId)).emit('fg:gone', { matchId: r0.m.matchId });
    res.json({ success: true });
  }));
  app.get('/api/football/time', (req, res) => { res.set('Cache-Control', 'no-store'); res.json({ now: Date.now() }); });

  /* ------------------------------------------------------------ the on-air state */
  const timers = new Map();
  function ctxFor(m) {
    return {
      order: (t, list) => G.orderOf(G.cleanLineup((m.lineups || {})[t]), list),
      check: null
    };
  }
  function schedule(c, m) {
    clearTimeout(timers.get(m.matchId));
    timers.delete(m.matchId);
    const due = G.nextDueAt(m.air);
    if (due == null) return;
    const t = setTimeout(() => {
      timers.delete(m.matchId);
      serial(m.matchId, async () => {
        const mm = await loadMatch(c, m.matchId);
        if (!mm) return;
        const next = G.settle(mm.air, Date.now(), ctxFor(mm));
        if (next) await setAir(c, mm, next);
        else schedule(c, mm);
      }).catch((e) => log('timer error', e.message || e));
    }, Math.max(0, due - Date.now()) + 5);
    if (t.unref) t.unref();
    timers.set(m.matchId, t);
  }
  async function setAir(c, m, next) {
    m.air = next;
    await c.matches.updateOne({ matchId: m.matchId }, { $set: { air: next, airAt: Date.now() } });
    nsp.to(room(m.matchId)).emit('fg:air', { matchId: m.matchId, air: G.publicAir(next, Date.now()) });
    schedule(c, m);
  }
  // what a graphic may show: players of the right team, a line-up that exists
  async function sceneCheck(c, m, scene, data) {
    const view = await viewOf(c, m);
    const P = view.players;
    const tname = (t) => view.teams[t].name;
    const of = (id, t, what) => {
      if (!id) return null;
      if (!P[id]) return `${what} is not in either squad any more`;
      if (P[id].team !== t) return `${P[id].name} does not play for ${tname(t)}`;
      return null;
    };
    const d = Object.assign({}, data);
    // the match introduction shows both teams and no player
    if (scene === 'intro') return m.teamA && m.teamB ? { data: d } : { error: 'Choose both teams first (Match setup)' };
    if (!m['team' + d.team]) return { error: `Choose the ${d.team === 'A' ? 'home' : 'away'} team first` };
    if (scene === 'lineup') {
      const lu = view.lineups[d.team];
      const order = G.orderOf(lu, d.list);
      if (!G.orderOf(lu, 'xi').length && !G.orderOf(lu, 'subs').length) return { error: `Pick ${tname(d.team)}’s starting XI first (Team Lineup)` };
      if (!order.length) return { error: d.list === 'subs' ? `${tname(d.team)} has no substitutes listed` : `${tname(d.team)} has no starting XI yet` };
      if (d.playerId && order.indexOf(d.playerId) < 0) {
        // the player is in the other list: show that list
        const otherList = d.list === 'subs' ? 'xi' : 'subs';
        if (G.orderOf(lu, otherList).indexOf(d.playerId) >= 0) d.list = otherList;
        else d.playerId = null;
      }
      if (!d.playerId) d.playerId = G.orderOf(lu, d.list)[0] || null;
      return { data: d };
    }
    const e = scene === 'handball' ? of(d.playerId, d.team, 'That player')
      : of(d.takerId, d.team, 'The taker') || of(d.targetId, d.team, 'The target player') || (scene === 'penalty' ? of(d.keeperId, G.other(d.team), 'The goalkeeper') : null);
    if (e) return { error: e };
    return { data: d };
  }
  async function command(c, user, matchId, cmd) {
    const m0 = await loadMatch(c, matchId);
    if (!m0) return { ok: false, error: 'Match not found' };
    if (!canManage(user, m0)) return { ok: false, error: 'Not your match' };
    return serial(m0.matchId, async () => {
      const m = await loadMatch(c, m0.matchId);
      const now = Date.now();
      const settled = G.settle(m.air, now, ctxFor(m));
      if (settled) await setAir(c, m, settled);
      cmd = cmd && typeof cmd === 'object' ? cmd : {};
      // the check needs the squads: it runs once, before the (pure) command
      let checked = null;
      const scene = cmd.action === 'take' ? cmd.scene : cmd.action === 'update' && m.air.gfx ? m.air.gfx.scene : null;
      if (scene && G.SCENES[scene]) {
        const base = cmd.action === 'update' ? Object.assign({}, m.air.gfx.data, cmd.data || {}) : cmd.data;
        if (cmd.action === 'update' && cmd.data && cmd.data.auto) base.auto = Object.assign({}, m.air.gfx.data.auto, cmd.data.auto);
        if (cmd.action === 'update' && cmd.data && cmd.data.video) base.video = Object.assign({}, m.air.gfx.data.video, cmd.data.video);
        checked = await sceneCheck(c, m, scene, G.cleanData(scene, base));
        if (checked.error) return { ok: false, error: checked.error, air: G.publicAir(m.air, now) };
      }
      const ctx = Object.assign(ctxFor(m), { check: checked ? () => ({ data: checked.data }) : null });
      const out = G.applyCommand(m.air, cmd, ctx, now);
      if (out.ok && out.next) await setAir(c, m, out.next);
      return { ok: out.ok, same: !!out.same, stale: !!out.stale, error: out.error, air: G.publicAir(m.air, Date.now()) };
    });
  }
  async function scoreCommand(c, user, matchId, cmd) {
    const m0 = await loadMatch(c, matchId);
    if (!m0) return { ok: false, error: 'Match not found' };
    if (!canManage(user, m0)) return { ok: false, error: 'Not your match' };
    return serial(m0.matchId, async () => {
      const m = await loadMatch(c, m0.matchId);
      const out = G.applyScore(m.score, cmd, Date.now());
      if (!out.ok) return { ok: false, error: out.error, score: m.score };
      if (out.score) {
        await saveMatch(c, m, { score: out.score });
        nsp.to(room(m.matchId)).emit('fg:score', { matchId: m.matchId, score: m.score });
      }
      return { ok: true, score: m.score };
    });
  }
  async function clockCommand(c, user, matchId, cmd) {
    const m0 = await loadMatch(c, matchId);
    if (!m0) return { ok: false, error: 'Match not found' };
    if (!canManage(user, m0)) return { ok: false, error: 'Not your match' };
    return serial(m0.matchId, async () => {
      const m = await loadMatch(c, m0.matchId);
      const now = Date.now();
      const out = G.applyClock(m.clock, cmd, now);
      if (!out.ok) return { ok: false, error: out.error, clock: m.clock, now };
      if (out.clock) {
        await saveMatch(c, m, { clock: out.clock });
        nsp.to(room(m.matchId)).emit('fg:clock', { matchId: m.matchId, clock: m.clock, now: Date.now() });
      }
      return { ok: true, clock: m.clock, now: Date.now() };
    });
  }

  /* ------------------------------------------------------------ live updates */
  const nsp = io.of('/football-graphics');
  const room = (matchId) => 'm:' + matchId;
  async function broadcastView(c, m) {
    const view = await viewOf(c, m);
    nsp.to(room(m.matchId)).emit('fg:view', { matchId: m.matchId, view });
    return view;
  }
  // every match (in play) of a team shows its new name, colours, players and videos at once
  async function announceTeam(c, teamId) {
    const ms = await c.matches.find({ archived: { $ne: true }, $or: [{ teamA: teamId }, { teamB: teamId }] }).toArray();
    for (const row of ms) {
      const m = await loadMatch(c, row.matchId);
      if (m) await broadcastView(c, m);
    }
  }

  /* ---------- an output's own measurements (how smoothly it draws, in vMix / OBS) ---------- */
  function cleanDiag(d) {
    if (!d || typeof d !== 'object') return null;
    const n = (v, lo, hi) => { const x = Number(v); return isFinite(x) ? Math.max(lo, Math.min(hi, Math.round(x * 10) / 10)) : null; };
    const clockIn = d.clock && typeof d.clock === 'object' ? d.clock : {};
    return {
      state: ['measuring', 'done', 'live'].includes(d.state) ? d.state : 'done',
      sec: n(d.sec, 0, 600), frames: n(d.frames, 0, 1e6), fps: n(d.fps, 0, 1000), fpsMin: n(d.fpsMin, 0, 1000), hz: n(d.hz, 0, 1000),
      p50: n(d.p50, 0, 1e5), p95: n(d.p95, 0, 1e5), p99: n(d.p99, 0, 1e5), maxMs: n(d.maxMs, 0, 1e6),
      janks: n(d.janks, 0, 1e6), longTasks: n(d.longTasks, 0, 1e6), longTaskMs: n(d.longTaskMs, 0, 1e7), loafs: n(d.loafs, 0, 1e6),
      memMb: n(d.memMb, 0, 1e5), chrome: str(d.chrome, 24), gpu: str(d.gpu, 140), software: d.software === true ? true : d.software === false ? false : null,
      w: n(d.w, 0, 10000), h: n(d.h, 0, 10000), dpr: n(d.dpr, 0, 10), cores: n(d.cores, 0, 512), hidden: d.hidden === true,
      clock: { errMs: n(clockIn.errMs, 0, 1e6), rttMs: n(clockIn.rttMs, 0, 1e6), lateP95: n(clockIn.lateP95, 0, 1e6), lateMax: n(clockIn.lateMax, 0, 1e6) },
      errors: Array.isArray(d.errors) ? d.errors.slice(0, 3).map((e) => str(e, 160)) : [], at: Date.now()
    };
  }

  /* ---------- what the outputs really show (fg:output) ---------- */
  const outputs = new Map();   // matchId → Map(socketId → report)
  function publicOutputs(matchId) {
    const m = outputs.get(matchId);
    return m ? Array.from(m.values()) : [];
  }
  const emitTimers = new Map();
  function emitOutputs(matchId) {
    if (emitTimers.has(matchId)) return;
    emitTimers.set(matchId, setTimeout(() => {
      emitTimers.delete(matchId);
      nsp.to(room(matchId)).emit('fg:outputs', { matchId, outputs: publicOutputs(matchId), now: Date.now() });
    }, 120));
  }

  nsp.on('connection', (socket) => {
    socket.data.user = null;
    const authed = (async () => {
      const tok = socket.handshake.auth && socket.handshake.auth.idToken;
      if (!tok) return null;
      const d = await auth.verifyIdTokenFull(tok);
      socket.data.user = d && d.uid ? userOf(d) : null;
      return socket.data.user;
    })().catch(() => null);
    const ack = (fn) => (typeof fn === 'function' ? fn : () => {});
    const who = async () => (await authed) || socket.data.user;

    socket.on('fg:auth', async (d, fn) => {
      const reply = ack(fn);
      try {
        const dec = await auth.verifyIdTokenFull(d && d.idToken);
        socket.data.user = dec && dec.uid ? userOf(dec) : socket.data.user;
        reply({ ok: !!socket.data.user });
      } catch (e) { reply({ ok: false }); }
    });

    // An overlay joins with the match's key; the manager's panel with its sign-in.
    socket.on('fg:join', async (d, fn) => {
      const reply = ack(fn);
      try {
        const user = await who();
        const c = await col();
        if (!c) return reply({ ok: false, error: 'db-unavailable', retry: true });
        const m = await loadMatch(c, d && d.matchId);
        if (!m) return reply({ ok: false, error: 'not-found' });
        const manage = canManage(user, m);
        if (!manage && !(d && typeof d.key === 'string' && d.key && d.key === m.key)) return reply({ ok: false, error: 'not-authorised' });
        socket.join(room(m.matchId));
        (socket.data.matches = socket.data.matches || new Set()).add(m.matchId);
        const view = await viewOf(c, m);
        reply({ ok: true, manage, view, score: m.score, clock: m.clock, air: G.publicAir(m.air, Date.now()), outputs: publicOutputs(m.matchId), key: manage ? m.key : undefined, now: Date.now() });
      } catch (e) { log('join error', e.message || e); reply({ ok: false, error: 'join-failed', retry: true }); }
    });

    const managed = (handler) => async (d, fn) => {
      const reply = ack(fn);
      try {
        const user = await who();
        if (!user) return reply({ ok: false, code: 'LOGIN_REQUIRED', error: 'Sign in again' });
        const c = await col();
        if (!c) return reply({ ok: false, error: 'The database is not available', retry: true });
        reply(await handler(c, user, d && typeof d === 'object' ? d : {}));
      } catch (e) { log('socket error', e.stack || e); reply({ ok: false, error: 'Not done — try again', retry: true }); }
    };
    // the server's time for a round trip (panels and overlays keep their match clock on it)
    let pings = 0, pingWin = 0;
    socket.on('fg:time', (d, fn) => {
      const t = Date.now();
      if (t - pingWin > 10000) { pingWin = t; pings = 0; }
      if (++pings > 40) return;   // far more than any page asks for
      ack(fn)({ now: Date.now() });
    });
    // the panel asks its overlays to measure how smoothly they draw (and say so)
    socket.on('fg:diag', managed(async (c, user, d) => {
      const m = await loadMatch(c, d.matchId);
      if (!m) return { ok: false, error: 'Match not found' };
      if (!canManage(user, m)) return { ok: false, error: 'That is not your match' };
      const sec = Math.max(5, Math.min(60, Math.round(Number(d.sec) || 15)));
      nsp.to(room(m.matchId)).emit('fg:diag', { matchId: m.matchId, sec, at: Date.now() });
      return { ok: true, sec };
    }));
    socket.on('fg:cmd', managed((c, user, d) => command(c, user, d.matchId, d.cmd)));
    socket.on('fg:score', managed((c, user, d) => scoreCommand(c, user, d.matchId, d.cmd)));
    socket.on('fg:clock', managed((c, user, d) => clockCommand(c, user, d.matchId, d.cmd)));

    // an overlay says what it draws — the panels turn it into ON AIR
    socket.on('fg:output', (d) => {
      d = d && typeof d === 'object' ? d : {};
      const matchId = safeId(d.matchId);
      if (!matchId || !socket.rooms.has(room(matchId))) return;   // only an overlay that joined this match
      const idx = (v) => (v == null ? null : safeId(v).slice(0, 40) || null);
      const o = {
        outputId: idx(d.outputId) || socket.id.slice(0, 12), monitor: d.monitor === true,
        sb: G.LAYOUTS[d.sb] ? d.sb : null, sbState: OUTPUT_STATES.includes(d.sbState) ? d.sbState : 'IDLE',
        gfxId: idx(d.gfxId), scene: G.SCENES[d.scene] ? d.scene : null, gfxState: OUTPUT_STATES.includes(d.gfxState) ? d.gfxState : 'IDLE',
        playerId: idx(d.playerId), video: ['playing', 'paused', 'loading', 'none', 'error'].includes(d.video) ? d.video : null,
        failed: d.failed && typeof d.failed === 'object' ? { id: idx(d.failed.id), error: str(d.failed.error, 160) } : null,
        airSeq: num(d.airSeq, null), w: num(d.w, null), h: num(d.h, null), at: Date.now(),
        diag: cleanDiag(d.diag)
      };
      let mm = outputs.get(matchId);
      if (!mm) outputs.set(matchId, mm = new Map());
      mm.set(socket.id, o);
      (socket.data.outputs = socket.data.outputs || new Set()).add(matchId);
      emitOutputs(matchId);
    });
    socket.on('disconnect', () => {
      for (const mid of socket.data.outputs || []) {
        const mm = outputs.get(mid);
        if (mm && mm.delete(socket.id)) { if (!mm.size) outputs.delete(mid); emitOutputs(mid); }
      }
    });
  });

  /* ------------------------------------------------------------ pages */
  const page = (file) => (req, res) => deps.sendHtmlNoCache(res, path.join(deps.rootDir, file));
  app.get('/football-graphics', page('football-graphics.html'));
  app.get('/football-graphics-overlay', page('football-graphics-overlay.html'));

  return { col, command, scoreCommand, clockCommand, loadMatch, _test: { cache, timers, outputs, VIDEO_MAX_BYTES } };
};
