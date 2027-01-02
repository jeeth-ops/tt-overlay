// ================================================================
// 🎞️ MATCH BREAK HIGHLIGHTS — the playout, inside the Clipper Helper.
//
// During a break (lunch, tea, drinks, innings, rain …) the operator picks
// clips of THIS match on the Match Break page (/cricket-break-highlights)
// and plays them out through vMix, with AllSportsLive graphics between
// and over them and, if they want, licensed background music.
//
// Why here: the Clipper Helper already runs on the vMix PC, already has
// this match's clips on its own disk (it cut them), and the panel already
// reaches it on http://localhost:5005. vMix's API (localhost:8088) can't
// be read from a web page (no CORS), so the helper speaks to vMix and the
// page speaks to the helper. Playback is run from here, not from a
// browser tab: no throttled timers, no internet needed once the clips
// are on this PC, and a page refresh never touches what is on air.
//
//   page ──HTTP──▶ helper /highlights/* ──HTTP──▶ vMix API (inputs, cuts,
//                     │                              overlays, audio)
//                     └──SSE──▶ graphics page (a vMix Web Browser input
//                               on its own overlay channel)
//
// What it does in vMix, and only this:
//   • each playlist clip becomes a temporary Video input ("ASL HL …"),
//     at most three at a time (previous, current, next) — removed again
//     when no longer needed and always when the highlights end;
//   • one temporary audio input for the music: looping, faded in/out,
//     lowered under the clips' own sound;
//   • Program is cut/faded between those inputs, and at the end back to
//     the input that was on Program before (or the one the operator picked);
//   • the graphics input goes on ONE overlay channel the operator picked,
//     only if that channel is free, and comes off again if it was free.
// Nothing else is ever touched: no other input, overlay, recording or
// stream. Nothing here reads or writes the score.
//
// No black frames: every cut between clips happens while a full-screen
// graphic covers the output (the sting / next-highlight card) — or as a
// vMix fade from a clip that is still playing — and the next clip is
// loaded in vMix long before it is needed. A clip that can't be loaded is
// passed over with an error for the operator; it never stops the rest.
// ================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const express = require('express');
const { createVmixClient } = require('./vmixClient');
const Labels = require('./break-labels');

const TEMP_PREFIX = 'ASL HL';              // every input the playout makes starts with this
const GRAPHICS_TITLE = 'ASL Highlights Graphics';
const TRANSITIONS = ['sting', 'intro', 'fade', 'cut'];
const BREAK_TYPES = ['LUNCH', 'TEA', 'INNINGS', 'DRINKS', 'RAIN', 'MATCH', 'CUSTOM'];
const MUSIC_EXT = /\.(mp3|wav|m4a|aac|wma|ogg|flac)$/i;
const CLIP_ID_RE = /^[a-f0-9]{24}$/i;
const FULL_SCREEN = new Set(['opening', 'sting', 'intro', 'ending', 'break']);
const MAX_ITEMS = 120;                     // ~35 minutes of 18-second clips; keeps a playlist well under the helper's 100 KB JSON limit

const TIMING = {
  pollMs: 150,               // vMix state, while a clip plays
  idlePollMs: 2500,          // vMix state otherwise (the connection light only)
  heldAfterMs: 2500,         // vMix silent this long while a clip plays → the playout holds
  addTimeoutMs: 6000,        // a new vMix input must appear (and know its length) within this (a local file loads in well under a second)
  readyPollMs: 120,
  prepareTimeoutMs: 12000,   // a clip still downloading when it is needed: waited for (under a card) at most this long
  cover: { sting: 400, intro: 480, opening: 720, ending: 720, break: 720 }, // each full-screen graphic's cover animation
  ackSlackMs: 450,           // no word from the graphics page → assume covered this much later
  minHoldMs: 160,            // a sting always reads as a designed wipe
  overlayInMs: 350,          // the graphics input going onto its overlay channel
  pageWaitMs: 3000,          // vMix not showing the graphics page (yet): waited for this long before anything goes on air (it reconnects by itself a second after a Clipper Helper restart)
  cutSettleMs: 90,           // vMix confirmed the cut → the graphic starts to reveal
  introHoldMs: 1700,
  openingHoldMs: 3600,
  endingHoldMs: 5200,
  fadeMs: 500,
  // start the change this long before a clip ends, so the picture is covered
  // (or already on the next clip) before vMix holds the clip's last frame
  lead: { sting: 820, intro: 900, fade: 760, cut: 260, ending: 900 },
  musicDuck: 0.45,           // music under the clips' own sound
  musicDuckMs: 700,
  stopMusicFadeMs: 1500,
  returnMusicFadeMs: 1200,
  revealMs: 700,             // a full-screen graphic going away
};

const DEFAULT_SETTINGS = {
  vmix: { host: '127.0.0.1', port: 8088, user: '', password: '' },
  overlayChannel: 4,
  graphicsInputKey: '',
  liveInputKey: '',          // '' = the input that was on Program when PLAY was pressed
  breakSource: 'card',       // 'card' = the graphics page's break card, 'input' = a vMix input
  breakInputKey: '',
  graphics: { opening: true, clipGraphic: true, cornerTag: true, transition: 'sting', ending: 'card', headline: 'MATCH HIGHLIGHTS' },
  audio: { clipAudio: true, clipVolume: 100, music: false, musicVolume: 60, musicTrackId: '', fadeInSec: 2, fadeOutSec: 3 },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const str = (v, max = 200) => (v == null ? '' : String(v)).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
class Aborted extends Error {}

function createBreakHighlights(deps) {
  const log = deps.log || ((...a) => console.log(...a));
  const baseDir = deps.baseDir;
  const SETTINGS_PATH = path.join(baseDir, 'highlights-settings.json');
  const SESSION_PATH = path.join(baseDir, 'highlights-session.json');
  const MUSIC_DIR = path.join(baseDir, 'Highlights-Music');
  const MUSIC_INDEX = path.join(MUSIC_DIR, 'library.json');
  const cacheDir = () => path.join(deps.getClipsDir(), '_Highlights-Cache');
  const T = deps.timing ? { ...TIMING, ...deps.timing, cover: { ...TIMING.cover, ...(deps.timing.cover || {}) }, lead: { ...TIMING.lead, ...(deps.timing.lead || {}) } } : TIMING;

  // ------------------------------------------------------------ settings
  let settings = mergeSettings(DEFAULT_SETTINGS, readJson(SETTINGS_PATH) || {});
  function mergeSettings(base, over) {
    const s = JSON.parse(JSON.stringify(base));
    const o = over || {};
    if (o.vmix) {
      if (o.vmix.host !== undefined) s.vmix.host = str(o.vmix.host, 100).replace(/^https?:\/\//i, '').replace(/[/:].*$/, '') || '127.0.0.1';
      if (o.vmix.port !== undefined) s.vmix.port = clamp(o.vmix.port, 1, 65535, 8088);
      if (o.vmix.user !== undefined) s.vmix.user = str(o.vmix.user, 100);
      if (o.vmix.password !== undefined) s.vmix.password = String(o.vmix.password || '').slice(0, 200);
    }
    if (o.overlayChannel !== undefined) s.overlayChannel = clamp(Math.round(o.overlayChannel), 1, 8, 4);
    for (const k of ['graphicsInputKey', 'liveInputKey', 'breakInputKey']) if (o[k] !== undefined) s[k] = str(o[k], 80);
    if (o.breakSource !== undefined) s.breakSource = o.breakSource === 'input' ? 'input' : 'card';
    if (o.graphics) {
      for (const k of ['opening', 'clipGraphic', 'cornerTag']) if (o.graphics[k] !== undefined) s.graphics[k] = !!o.graphics[k];
      if (TRANSITIONS.includes(o.graphics.transition)) s.graphics.transition = o.graphics.transition;
      if (o.graphics.ending !== undefined) s.graphics.ending = o.graphics.ending === 'break' ? 'break' : 'card';
      if (o.graphics.headline !== undefined) s.graphics.headline = str(o.graphics.headline, 40).toUpperCase() || 'MATCH HIGHLIGHTS';
    }
    if (o.audio) {
      for (const k of ['clipAudio', 'music']) if (o.audio[k] !== undefined) s.audio[k] = !!o.audio[k];
      if (o.audio.clipVolume !== undefined) s.audio.clipVolume = Math.round(clamp(o.audio.clipVolume, 0, 100, 100));
      if (o.audio.musicVolume !== undefined) s.audio.musicVolume = Math.round(clamp(o.audio.musicVolume, 0, 100, 60));
      if (o.audio.musicTrackId !== undefined) s.audio.musicTrackId = str(o.audio.musicTrackId, 60);
      if (o.audio.fadeInSec !== undefined) s.audio.fadeInSec = clamp(o.audio.fadeInSec, 0, 10, 2);
      if (o.audio.fadeOutSec !== undefined) s.audio.fadeOutSec = clamp(o.audio.fadeOutSec, 0, 10, 3);
    }
    return s;
  }
  function saveSettings() { writeJson(SETTINGS_PATH, settings); }
  function publicSettings() {
    const s = JSON.parse(JSON.stringify(settings));
    s.vmix.hasPassword = !!s.vmix.password;
    delete s.vmix.password; // never sent back to any page
    return s;
  }

  const vmix = deps.vmix || createVmixClient(() => settings.vmix);

  // ------------------------------------------------------------ music library
  let library = loadLibrary();
  function loadLibrary() {
    const raw = readJson(MUSIC_INDEX);
    const list = Array.isArray(raw && raw.tracks) ? raw.tracks : [];
    return list.filter((t) => t && t.id && t.file && fs.existsSync(path.join(MUSIC_DIR, t.file)));
  }
  function saveLibrary() {
    fs.mkdirSync(MUSIC_DIR, { recursive: true });
    writeJson(MUSIC_INDEX, { tracks: library });
  }
  const trackById = (id) => library.find((t) => t.id === id) || null;
  function publicTrack(t) { return { id: t.id, title: t.title, durationSec: t.durationSec || null, licensed: t.licensed === true, licenceNote: t.licenceNote || '', addedAt: t.addedAt || 0 }; }

  // ------------------------------------------------------------ graphics hub (SSE)
  const gfx = { clients: new Set(), seq: 0, last: { type: 'scene', seq: 0, scene: 'clear' }, acks: new Map(), logos: {} };
  function gfxSend(c, obj) { try { c.res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch (_) { /* gone */ } }
  function gfxBroadcast(obj) { for (const c of gfx.clients) gfxSend(c, obj); }
  function matchForGraphics() {
    const m = session.match || {};
    const team = (k) => {
      const t = (m.teams && m.teams[k]) || {};
      return { name: t.name || '', short: t.short || '', color: t.color || '', logo: gfx.logos[k] ? `logo/${k}?v=${gfx.logos[k].v}` : '', logoStyle: t.logoStyle || 'sticker', logoBg: t.logoBg || '' };
    };
    return { type: 'match', match: { ...m, teams: { A: team('A'), B: team('B') } }, breakTitle: Labels.breakTitle(session.breakType, session.breakLabel), graphics: settings.graphics };
  }
  function pushMatch() { gfxBroadcast(matchForGraphics()); }
  function scene(name, data) {
    const seq = ++gfx.seq;
    gfx.last = { type: 'scene', seq, scene: name, at: Date.now(), coverMs: T.cover[name] || 0, revealMs: T.revealMs, ...(data || {}) };
    gfxBroadcast(gfx.last);
    persist();
    return seq;
  }
  function graphicsLive() { return gfx.clients.size > 0; }
  // pkg puts a file into ClipperHelper.exe when the code names it as path.join(__dirname, '<name>')
  // (so keep that form); a copy next to the exe stands in should a build have left one out
  function readOwn(file, enc) {
    try { return fs.readFileSync(file, enc); } catch (_) { /* not in this build */ }
    try { return fs.readFileSync(path.join(baseDir, path.basename(file)), enc); } catch (_) { return null; }
  }
  const graphicsHtml = () => readOwn(path.join(__dirname, 'break-graphics.html'), 'utf8');
  let hasPage = false;   // (looked for again until found: a copy put next to the exe counts at once)
  const pageInBuild = () => hasPage || (hasPage = graphicsHtml() != null);
  // Waits until the full-screen graphic `seq` covers the output: the
  // graphics page says so (it reports the end of its cover animation), or
  // — when it can't — the animation's own length plus some slack.
  async function covered(seq, kind) {
    if (!graphicsLive()) return;
    const min = T.cover[kind] || 450;
    const t0 = Date.now();
    await new Promise((resolve) => {
      const done = () => { clearTimeout(t); gfx.acks.delete(seq); resolve(); };
      const t = setTimeout(done, min + T.ackSlackMs);
      gfx.acks.set(seq, done);
    });
    const waited = Date.now() - t0;
    if (waited < min) await sleep(min - waited);
  }
  // What the graphics show for a clip — worked out here, from the clip's own
  // metadata, so the page in vMix only ever draws finished words.
  function itemForGraphics(it) {
    if (!it) return null;
    return { id: it.id, ...Labels.describe(it.clip) };
  }

  // ------------------------------------------------------------ session + playout state
  const session = { controllerId: '', matchId: '', site: '', breakType: 'DRINKS', breakLabel: '', match: null, items: [], updatedAt: 0 };
  const play = {
    phase: 'idle',       // idle | starting | playing | transition | paused | held | ending | stopped | finished | break
    onAir: false,
    index: -1,
    gen: 0,              // bumps on every command: an auto-advance from an older generation is dropped
    abort: 0,            // bumps on STOP / RETURN: a long hold (opening, ending, intro) ends early
    pre: null,           // { activeKey, previewKey, overlayKey, overlayChannel } — vMix as it was before PLAY
    temp: new Map(),     // item id → { key, title, duration }
    music: null,         // { key, trackId, level }
    position: 0, duration: 0, positionAt: 0,
    heldReason: '',
    heldBy: '',          // 'vmix-lost': held because vMix could not be reached (cleared when it answers)
    prevKey: null, lastChangeAt: 0, // the clip before the last change (vMix may still show it for a moment)
    unclaimed: [],       // AddInputs vMix took just before it stopped answering: { kind, value, hint, known, key }
    preloading: null,    // the clip being loaded into vMix ahead of time (one at a time)
    errors: [],          // [{ at, id, text }]
    lastState: null, lastOkPoll: Date.now(),
    pending: new Set(),  // navigation commands waiting in the queue (one of each at most)
    stopping: false,
  };
  const restored = readJson(SESSION_PATH);
  if (restored && restored.session) {
    Object.assign(session, pickSession(restored.session));
    const rp = restored.play || {};
    for (const t of rp.temp || []) if (t && t.id && t.key) play.temp.set(t.id, { key: t.key, title: t.title || '', duration: t.duration || 0 });
    if (rp.music && rp.music.key) play.music = rp.music;
    if (rp.onAir) {
      // The helper restarted while the highlights were on air. It never
      // resumes by itself: a clip that was moving holds, and RESUME /
      // RETURN still work. A break card on air stays on air.
      play.onAir = true;
      play.index = Number.isInteger(rp.index) ? rp.index : -1;
      play.pre = rp.pre || null;
      if (['break', 'stopped', 'finished'].includes(rp.phase)) play.phase = rp.phase;
      else {
        play.phase = 'held';
        play.heldReason = 'The Clipper Helper restarted while the highlights were on air — press RESUME to go on, or return to live / the break graphics.';
      }
    }
    const rg = restored.gfx || {};
    if (rp.onAir && rg.last && rg.last.scene) {
      gfx.seq = Number(rg.seq) || 0;
      gfx.last = { ...rg.last, resync: undefined };
    }
  }
  function pickSession(s) {
    return {
      controllerId: str(s.controllerId, 80), matchId: str(s.matchId, 80), site: str(s.site, 200), breakType: BREAK_TYPES.includes(s.breakType) ? s.breakType : 'DRINKS',
      breakLabel: str(s.breakLabel, 40), match: s.match || null, items: Array.isArray(s.items) ? s.items.map((x) => ({ ...normaliseItem(x), media: null })) : [], updatedAt: s.updatedAt || 0,
    };
  }
  let saveTimer = null;
  function writeSession() {
    writeJson(SESSION_PATH, {
      session: { ...session, items: session.items.map((x) => ({ id: x.id, helperClipId: x.helperClipId, clip: x.clip })) },
      play: { onAir: play.onAir, phase: play.phase, index: play.index, pre: play.pre, temp: [...play.temp].map(([id, t]) => ({ id, ...t })), music: play.music },
      gfx: { seq: gfx.seq, last: gfx.last },
    });
  }
  function persist() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; writeSession(); }, 200);
  }
  function addError(id, text) {
    play.errors.unshift({ at: Date.now(), id: id || null, text: String(text || '').slice(0, 240) });
    play.errors = play.errors.slice(0, 20);
    log(`🎞️  Highlights: ${text}`);
  }

  // ------------------------------------------------------------ one vMix change at a time
  let chain = Promise.resolve();
  let cmdBusy = 0;     // commands and transitions (the watch loop waits for these)
  function direct(fn, { background } = {}) {
    if (!background) cmdBusy++;
    const run = chain.then(fn).finally(() => { if (!background) cmdBusy--; });
    chain = run.catch(() => {});
    return run;
  }
  // A long hold on air that STOP / RETURN can cut short.
  async function hold(ms, token) {
    if (token === undefined) return sleep(ms);
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (play.abort !== token) throw new Aborted('aborted');
      await sleep(Math.min(100, end - Date.now()));
    }
    if (play.abort !== token) throw new Aborted('aborted');
  }

  // ------------------------------------------------------------ media: the local file, or one download
  function normaliseItem(raw) {
    const clip = (raw && raw.clip) || raw || {};
    const n = (v) => (v == null || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
    return {
      id: str(raw && (raw.id || raw.clipId), 40),
      helperClipId: str(raw && raw.helperClipId, 160).replace(/[^a-zA-Z0-9_-]/g, ''),
      clip: {
        eventType: str(clip.eventType, 20), outcome: str(clip.outcome, 80), runs: n(clip.runs),
        striker: str(clip.striker, 80), bowler: str(clip.bowler, 80), fielder: str(clip.fielder, 80), nonStriker: str(clip.nonStriker, 80),
        dismissedPlayer: str(clip.dismissedPlayer, 80), dismissalType: str(clip.dismissalType, 40),
        over: n(clip.over), ballInOver: n(clip.ballInOver), innings: n(clip.innings),
        battingTeam: clip.battingTeam === 'A' || clip.battingTeam === 'B' ? clip.battingTeam : null,
        duration: n(clip.duration),
      },
      media: null,
    };
  }
  function localPathFor(it) {
    if (!it.helperClipId || !deps.findLocalClip) return null;
    try { const p = deps.findLocalClip(it.helperClipId); if (p && fs.existsSync(p)) return p; } catch (_) { /* fall through */ }
    return null;
  }
  function cachePathFor(id) { return path.join(cacheDir(), `${id}.mp4`); }
  function mediaOf(it) {
    const local = localPathFor(it);
    if (local) return { status: 'local', path: local };
    if (CLIP_ID_RE.test(it.id)) {
      const c = cachePathFor(it.id);
      try { if (fs.statSync(c).size > 1024) return { status: 'cached', path: c }; } catch (_) { /* not yet */ }
    }
    const dl = downloads.get(it.id);
    if (dl) return { status: dl.status, progress: dl.progress || 0, error: dl.error || null, tries: dl.tries || 0 };
    if (!CLIP_ID_RE.test(it.id)) return { status: 'missing', error: 'This is not a clip of this website' };
    return { status: 'cloud' };
  }
  const isReady = (m) => m && (m.status === 'local' || m.status === 'cached');
  function refreshMedia() { for (const it of session.items) it.media = mediaOf(it); }

  const downloads = new Map(); // id → { status: queued|downloading|failed|processing|missing, progress, error, tries }
  const dlQueue = [];
  let dlRunning = 0;
  function queueDownload(it) {
    if (!CLIP_ID_RE.test(it.id)) return;
    const m = mediaOf(it);
    if (isReady(m) || ['downloading', 'queued', 'processing', 'missing'].includes(m.status)) return;
    downloads.set(it.id, { status: 'queued', progress: 0, error: null, tries: (downloads.get(it.id) || {}).tries || 0 });
    dlQueue.push(it.id);
    pumpDownloads();
  }
  function pumpDownloads() {
    while (dlRunning < 2 && dlQueue.length) {
      const id = dlQueue.shift();
      dlRunning++;
      downloadClip(id).catch(() => {}).finally(() => { dlRunning--; pumpDownloads(); });
    }
  }
  async function downloadClip(id) {
    const d = downloads.get(id) || { tries: 0 };
    const site = session.site || (deps.websiteOrigin && deps.websiteOrigin()) || '';
    if (!site) { downloads.set(id, { ...d, status: 'failed', error: 'The website address is not known yet' }); return; }
    const dest = cachePathFor(id);
    const part = `${dest}.part`;
    Object.assign(d, { status: 'downloading', progress: 0, error: null, tries: (d.tries || 0) + 1 });
    downloads.set(id, d);
    const retry = (ms) => setTimeout(() => {
      const it = session.items.find((x) => x.id === id);
      const cur = downloads.get(id);
      if (it && cur && (cur.status === 'failed' || cur.status === 'processing')) { cur.status = 'retry'; queueDownload(it); }
    }, ms);
    let out = null;
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const ctrl = new AbortController();
      let idle = setTimeout(() => ctrl.abort(), 30000);
      const res = await fetch(`${site}/api/clips/${id}/download`, { signal: ctrl.signal, headers: { 'User-Agent': 'ClipperHelper (match break highlights)' } });
      if (res.status === 202) {
        clearTimeout(idle);
        Object.assign(d, { status: 'processing', error: 'The website is still processing this clip' });
        if (d.tries < 20) retry(20000);
        return;
      }
      if (res.status === 404) { clearTimeout(idle); Object.assign(d, { status: 'missing', error: 'This clip is not on the website any more' }); return; }
      if (!res.ok || !res.body) { clearTimeout(idle); throw new Error(`The website answered ${res.status}`); }
      const total = Number(res.headers.get('content-length')) || 0;
      let got = 0;
      out = fs.createWriteStream(part);
      const reader = res.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          clearTimeout(idle); idle = setTimeout(() => ctrl.abort(), 30000);
          got += value.length;
          if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
          d.progress = total ? Math.min(99, Math.round((got / total) * 100)) : 0;
        }
      } finally { clearTimeout(idle); }
      await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
      if (got < 1024) throw new Error('The downloaded file is empty');
      const secs = await probeSeconds(part);
      if (!(secs > 0.3)) throw Object.assign(new Error('The downloaded file is not a playable video'), { final: true });
      fs.renameSync(part, dest);
      downloads.delete(id);
      log(`🎞️  Highlights: clip ${id} downloaded once for playout (${Math.round((got / 1048576) * 10) / 10} MB) — reused from ${dest} from now on`);
    } catch (err) {
      // the half file goes at once (closed first: Windows cannot delete an open file)
      if (out && !out.closed) await new Promise((r) => { out.once('close', r); out.destroy(); });
      try { fs.rmSync(part, { force: true }); } catch (_) { /* gone */ }
      Object.assign(d, { status: err.final ? 'missing' : 'failed', error: err.name === 'AbortError' ? 'The download stalled' : (err.message || String(err)) });
      if (!err.final && d.tries < 3) retry(3000 * d.tries);
    }
  }
  // seconds of media in a file (ffmpeg reads the header; 0 = not media)
  function probeSeconds(file) {
    return new Promise((resolve) => {
      if (!deps.ffmpegPath) return resolve(1);
      let p;
      try { p = spawn(deps.ffmpegPath, ['-hide_banner', '-i', file], { windowsHide: true }); } catch (_) { return resolve(1); }
      let err = '';
      const t = setTimeout(() => { try { p.kill(); } catch (_) { /* gone */ } }, 10000);
      p.stderr.on('data', (c) => { err += c; if (err.length > 20000) err = err.slice(-20000); });
      p.on('error', () => { clearTimeout(t); resolve(1); });
      p.on('close', () => {
        clearTimeout(t);
        const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err);
        resolve(m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0);
      });
    });
  }

  // thumbnails, made once from the file on this PC (low priority, one at a time)
  const thumbs = new Map();
  let thumbChain = Promise.resolve();
  function thumbFor(file, id) {
    const out = path.join(cacheDir(), 'thumbs', `${id}.jpg`);
    try { if (fs.statSync(out).size > 0) return Promise.resolve(out); } catch (_) { /* not made yet */ }
    if (thumbs.has(id)) return thumbs.get(id);
    // a frame 4 s in (the run-up); a clip shorter than that gets its first frame
    const grab = (seek) => new Promise((resolve) => {
      let p;
      try { p = spawn(deps.ffmpegPath, ['-v', 'error', '-ss', String(seek), '-i', file, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5', '-y', out], { windowsHide: true }); } catch (_) { return resolve(null); }
      try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) { /* best effort */ }
      const t = setTimeout(() => { try { p.kill(); } catch (_) { /* gone */ } }, 15000);
      p.on('error', () => { clearTimeout(t); resolve(null); });
      p.on('close', () => { clearTimeout(t); resolve(fs.existsSync(out) && fs.statSync(out).size > 0 ? out : null); });
    });
    const job = thumbChain.then(async () => {
      if (!deps.ffmpegPath) return null;
      fs.mkdirSync(path.dirname(out), { recursive: true });
      return (await grab(4)) || (await grab(0));
    }).finally(() => thumbs.delete(id));
    thumbChain = job.catch(() => {});
    thumbs.set(id, job);
    return job;
  }

  // ------------------------------------------------------------ vMix helpers
  async function vstate() {
    const s = await vmix.state();
    play.lastState = s;
    play.lastOkPoll = Date.now();
    return s;
  }
  function graphicsUrl() { return `http://127.0.0.1:${deps.port || 5005}/highlights/graphics`; }
  function findGraphicsInput(s) {
    if (!s) return null;
    if (settings.graphicsInputKey && s.byKey.has(settings.graphicsInputKey)) return s.byKey.get(settings.graphicsInputKey);
    const found = s.inputs.find((i) => i.title === GRAPHICS_TITLE) || s.inputs.find((i) => /highlights\/graphics/i.test(`${i.title} ${i.text}`));
    if (found && found.key !== settings.graphicsInputKey) { settings.graphicsInputKey = found.key; saveSettings(); }
    return found || null;
  }
  // AddInput answers before the input exists and never says its key: the
  // new key is the one that was not there before (and carries the file's name).
  async function addInput(kind, value, nameHint) {
    const before = await vstate();
    const hint = String(nameHint || '').toLowerCase();
    const claimed = await claimUnclaimed(kind, value, before);
    if (claimed) return claimed;
    const known = new Set(before.inputs.map((i) => i.key));
    await vmix.call('AddInput', { Value: `${kind}|${value}` });
    const deadline = Date.now() + T.addTimeoutMs;
    let pendingKey = null;
    let answering = true;
    while (Date.now() < deadline) {
      await sleep(T.readyPollMs);
      let s;
      try { s = await vstate(); answering = true; } catch (_) { answering = false; continue; }
      const fresh = s.inputs.filter((i) => !known.has(i.key));
      const mine = (hint && fresh.find((i) => `${i.title} ${i.text}`.toLowerCase().includes(hint))) || (fresh.length === 1 ? fresh[0] : null);
      if (!mine) continue;
      if (kind === 'Video' && !(mine.duration > 0)) { pendingKey = mine.key; continue; } // not loaded yet
      return mine;
    }
    if (!answering) {
      // vMix took the AddInput and then stopped answering: the input may well be
      // there once it answers again — kept in mind so it is used (or removed), never added twice
      play.unclaimed.push({ kind, value, hint, known: [...known], key: pendingKey });
      throw Object.assign(new Error('vMix stopped answering while the clip was being loaded'), { vmixDown: true });
    }
    // it never loaded (not a video vMix can play, or a broken file): take it out again
    if (pendingKey) await safeCall('RemoveInput', { Input: pendingKey });
    throw new Error('vMix could not load this file (is it a playable video?)');
  }
  function findUnclaimed(u, s) {
    const mineKeys = new Set([...play.temp.values()].map((t) => t.key));
    if (play.music) mineKeys.add(play.music.key);
    if (u.key && s.byKey.has(u.key) && !mineKeys.has(u.key)) return s.byKey.get(u.key);
    const known = new Set(u.known);
    const fresh = s.inputs.filter((x) => !known.has(x.key) && !mineKeys.has(x.key));
    return (u.hint && fresh.find((x) => `${x.title} ${x.text}`.toLowerCase().includes(u.hint))) || null;
  }
  // The input an earlier AddInput of this file made while vMix was away, if it is there.
  async function claimUnclaimed(kind, value, s) {
    const at = play.unclaimed.findIndex((u) => u.kind === kind && u.value === value);
    if (at < 0) return null;
    const u = play.unclaimed.splice(at, 1)[0];
    let mine = findUnclaimed(u, s);
    const deadline = Date.now() + T.addTimeoutMs;
    while (mine && kind === 'Video' && !(mine.duration > 0) && Date.now() < deadline) {
      await sleep(T.readyPollMs);
      let s2;
      try { s2 = await vstate(); } catch (_) { continue; }
      mine = s2.byKey.get(mine.key) || null;
    }
    if (mine && kind === 'Video' && !(mine.duration > 0)) { await safeCall('RemoveInput', { Input: mine.key }); return null; }
    return mine;
  }
  // …and the ones no clip came back for leave vMix with the show.
  async function sweepUnclaimed() {
    if (!play.unclaimed.length) return;
    let s;
    try { s = await vstate(); } catch (_) { return; }
    const onAir = new Set([s.activeKey, ...Object.values(s.overlayKeys)].filter(Boolean));
    for (const u of play.unclaimed.splice(0)) {
      const x = findUnclaimed(u, s);
      if (x && !onAir.has(x.key)) await safeCall('RemoveInput', { Input: x.key });
    }
  }
  async function safeCall(fn, params) {
    try { await vmix.call(fn, params); return true; } catch (err) { addError(null, `vMix ${fn} failed: ${err.message}`); return false; }
  }
  function tempTitle(index, it) {
    const d = Labels.describe(it.clip);
    const who = d.name ? ` · ${Labels.titleCase(d.name)}` : '';
    return `${TEMP_PREFIX} ${String(index + 1).padStart(2, '0')} · ${d.headline.replace(/!$/, '')}${who}`.slice(0, 80);
  }
  async function applyClipAudio(key) {
    if (settings.audio.clipAudio) {
      await safeCall('AudioAutoOn', { Input: key });
      await safeCall('SetVolume', { Input: key, Value: settings.audio.clipVolume });
    } else {
      await safeCall('AudioAutoOff', { Input: key });
      await safeCall('AudioOff', { Input: key });
    }
  }
  function readyRec(index) {
    const it = session.items[index];
    const t = it && play.temp.get(it.id);
    return t && play.lastState && play.lastState.byKey.has(t.key) ? t : null;
  }
  // The clip's vMix input — added (with its sound set) if it is not there yet.
  // wait=false: only if the file is on this PC already (used for preloading).
  async function ensureInput(index, { wait = true } = {}) {
    const it = session.items[index];
    if (!it) throw new Error('No such clip in the playlist');
    const have = play.temp.get(it.id);
    if (have) {
      const s = play.lastState && play.lastState.byKey.has(have.key) ? play.lastState : await vstate();
      if (s.byKey.has(have.key)) return have;
      play.temp.delete(it.id);
    }
    it.media = mediaOf(it);
    if (!isReady(it.media)) {
      if (it.media.status === 'cloud' || it.media.status === 'failed') queueDownload(it);
      if (!wait) return null;
      const until = Date.now() + T.prepareTimeoutMs;
      while (!isReady(it.media)) {
        if (it.media.status === 'missing') throw new Error(it.media.error || 'The clip file is missing');
        // the website has not finished this clip: it cannot be on air now (never waited for on air)
        if (it.media.status === 'processing') throw new Error(it.media.error || 'The website is still processing this clip');
        if (it.media.status === 'failed' && it.media.tries >= 3) throw new Error(it.media.error || 'The clip could not be downloaded');
        if (Date.now() > until) throw new Error('The clip is still downloading');
        if (play.stopping && play.onAir) throw new Aborted('aborted');
        await sleep(250);
        it.media = mediaOf(it);
      }
    }
    if (!fs.existsSync(it.media.path)) throw new Error('The clip file is missing on this PC');
    const title = tempTitle(index, it);
    const inp = await addInput('Video', it.media.path, path.basename(it.media.path).replace(/\.[^.]+$/, ''));
    const rec = { key: inp.key, title, duration: inp.duration };
    play.temp.set(it.id, rec);
    persist();
    await safeCall('SetInputName', { Input: inp.key, Value: title });
    await applyClipAudio(inp.key);
    return rec;
  }
  // The first playable clip at `from` or after it (before it, step -1). A
  // broken one is noted for the operator and passed over.
  async function firstPlayable(from, step = 1) {
    for (let i = from; i >= 0 && i < session.items.length; i += step) {
      // failed already in this show (e.g. while it was being preloaded): not tried again on air
      if (session.items[i].failed && !play.temp.has(session.items[i].id)) continue;
      try {
        const rec = await ensureInput(i);
        delete session.items[i].failed;
        return { index: i, rec };
      } catch (err) {
        // vMix not answering is not the clip's fault: the show holds until it answers
        if (err instanceof Aborted || err.vmixDown) throw err;
        const it = session.items[i];
        it.failed = err.message;
        addError(it.id, `Clip ${i + 1} skipped — ${err.message}`);
      }
    }
    return null;
  }
  // Temporary inputs outside previous/current/next leave vMix — never one
  // on Program or an overlay. One left on Preview by a transition goes back
  // to what Preview showed before the highlights.
  async function trimInputs(all) {
    if (all) await sweepUnclaimed();
    const keep = new Set();
    if (!all) for (const i of [play.index - 1, play.index, play.index + 1]) if (session.items[i]) keep.add(session.items[i].id);
    let s;
    try { s = await vstate(); } catch (_) { return; }
    const tempKeys = new Set([...play.temp.values()].map((t) => t.key));
    if (all && s.previewKey && tempKeys.has(s.previewKey)) {
      const back = play.pre && play.pre.previewKey && s.byKey.has(play.pre.previewKey) && !tempKeys.has(play.pre.previewKey) ? play.pre.previewKey : (s.activeKey && !tempKeys.has(s.activeKey) ? s.activeKey : null);
      if (back && await safeCall('PreviewInput', { Input: back })) { try { s = await vstate(); } catch (_) { /* as before */ } }
    }
    const onAir = new Set([s.activeKey, ...Object.values(s.overlayKeys)].filter(Boolean));
    if (!all && s.previewKey) onAir.add(s.previewKey);
    for (const [id, t] of [...play.temp]) {
      if (keep.has(id)) continue;
      if (!s.byKey.has(t.key)) { play.temp.delete(id); continue; }
      if (onAir.has(t.key) || (all && s.previewKey === t.key)) continue;
      if (await safeCall('RemoveInput', { Input: t.key })) play.temp.delete(id);
    }
    persist();
  }
  function preloadNext() {
    const n = play.index + 1;
    for (const x of session.items.slice(n, n + 3)) { const m = mediaOf(x); if (m.status === 'cloud') queueDownload(x); }
    const it = session.items[n];
    if (!it || play.temp.has(it.id) || it.failed || play.preloading === it.id) return;
    play.preloading = it.id;
    direct(async () => {
      try {
        if (!play.onAir || play.stopping || play.temp.has(it.id) || session.items[play.index + 1] !== it) return;
        await ensureInput(n, { wait: false });
      } catch (err) {
        // vMix away: loaded when it is needed, once vMix answers (not the clip's fault)
        if (err instanceof Aborted || err.vmixDown) return;
        it.failed = err.message;
        addError(it.id, `Clip ${n + 1} will be skipped — ${err.message}`);
      } finally { if (play.preloading === it.id) play.preloading = null; }
    }, { background: true }).catch(() => {});
  }

  // ------------------------------------------------------------ music
  function musicLevel(context) {
    const v = settings.audio.musicVolume;
    return context === 'clip' && settings.audio.clipAudio ? Math.round(v * T.musicDuck) : v;
  }
  async function musicStart(context) {
    if (!settings.audio.music) return;
    const tr = trackById(settings.audio.musicTrackId);
    if (!tr) { addError(null, 'Background music is ON but no track is chosen — playing without music'); return; }
    if (tr.licensed !== true) { addError(null, 'That track is not confirmed as licensed for broadcast — playing without music'); return; }
    if (play.music && play.music.trackId === tr.id) {
      const s = play.lastState || await vstate();
      if (s.byKey.has(play.music.key)) {
        await safeCall('Play', { Input: play.music.key });
        await musicTo(musicLevel(context), settings.audio.fadeInSec * 1000);
        return;
      }
    }
    if (play.music) await musicStop(0);
    const file = path.join(MUSIC_DIR, tr.file);
    const hint = path.basename(file).replace(/\.[^.]+$/, '');
    let inp;
    try { inp = await addInput('AudioFile', file, hint); } catch (_) {
      try { inp = await addInput('Video', file, hint); } catch (err2) { addError(null, `The music could not be loaded in vMix (${err2.message}) — playing without music`); return; }
    }
    play.music = { key: inp.key, trackId: tr.id, level: 0 };
    persist();
    await safeCall('SetInputName', { Input: inp.key, Value: `${TEMP_PREFIX} Music · ${tr.title}`.slice(0, 80) });
    await safeCall('AudioAutoOff', { Input: inp.key });
    await safeCall('LoopOn', { Input: inp.key });
    await safeCall('SetVolume', { Input: inp.key, Value: 0 });
    await safeCall('AudioOn', { Input: inp.key });
    await safeCall('Play', { Input: inp.key });
    await musicTo(musicLevel(context), settings.audio.fadeInSec * 1000);
  }
  async function musicTo(level, ms) {
    if (!play.music || play.music.level === Math.round(level)) return;
    play.music.level = Math.round(level);
    if (ms > 0) await safeCall('SetVolumeFade', { Input: play.music.key, Value: `${Math.round(level)},${Math.round(ms)}` });
    else await safeCall('SetVolume', { Input: play.music.key, Value: Math.round(level) });
  }
  async function musicStop(ms) {
    const m = play.music;
    if (!m) return;
    await musicTo(0, ms);
    if (ms > 0) await sleep(ms + 80);
    await safeCall('Pause', { Input: m.key });
    if (await safeCall('RemoveInput', { Input: m.key })) play.music = null;
    else play.music = null; // gone from vMix already — never try it again
    persist();
  }

  // ------------------------------------------------------------ playout steps
  function sceneClip(it, extra) {
    return scene('clip', { item: settings.graphics.clipGraphic ? itemForGraphics(it) : null, cornerTag: settings.graphics.cornerTag, ...(extra || {}) });
  }
  function currentKey() {
    const it = session.items[play.index];
    return it ? (play.temp.get(it.id) || {}).key || null : null;
  }
  // Puts item `target` on Program the way `style` says. alreadyCovered: a
  // full-screen graphic is on air already (we were waiting for the clip).
  async function changeTo(target, rec, style, opts = {}) {
    const it = session.items[target];
    const prevKey = currentKey();
    const same = prevKey === rec.key;
    play.phase = 'transition';
    if ((style === 'sting' || style === 'intro') && !graphicsLive()) style = 'cut';
    if (opts.alreadyCovered || style === 'sting' || style === 'intro') {
      // the next-highlight card goes up over the waiting card too, once the clip is loaded
      if (!opts.alreadyCovered || style === 'intro') {
        const seq = scene(style, { next: itemForGraphics(it) });
        await covered(seq, style);
        await sleep(T.minHoldMs);
      }
      if (same) await safeCall('Pause', { Input: rec.key });
      await safeCall('SetPosition', { Input: rec.key, Value: 0 });
      if (!same) {
        await vmix.call('CutDirect', { Input: rec.key });
        if (prevKey) await safeCall('Pause', { Input: prevKey });
      }
      if (style === 'intro') await hold(T.introHoldMs, opts.token);
      await vmix.call('Play', { Input: rec.key });
      await sleep(T.cutSettleMs);
    } else if (style === 'fade' && !same) {
      await safeCall('SetPosition', { Input: rec.key, Value: 0 });
      await vmix.call('Play', { Input: rec.key });
      await vmix.call('Fade', { Input: rec.key, Duration: T.fadeMs });
      // vMix keeps the old clip on Program until the fade is over
      await sleep(T.fadeMs + 60);
      if (prevKey) await safeCall('Pause', { Input: prevKey });
    } else {
      await safeCall('SetPosition', { Input: rec.key, Value: 0 });
      await vmix.call('Play', { Input: rec.key });
      if (!same) {
        await vmix.call('CutDirect', { Input: rec.key });
        if (prevKey) await safeCall('Pause', { Input: prevKey });
      }
    }
    play.prevKey = same ? null : prevKey;
    play.lastChangeAt = Date.now();
    play.index = target;
    play.position = 0; play.duration = rec.duration || 0; play.positionAt = Date.now();
    play.phase = 'playing';
    play.heldReason = '';
    sceneClip(it);
    if (play.music) musicTo(musicLevel('clip'), T.musicDuckMs);
    persist();
    trimInputs(false).catch(() => {});
    preloadNext();
  }
  // A clip that cannot play in this show: it failed already, or its file
  // can't be had (gone from the website, not a video, still processing).
  function knownBroken(it) {
    if (it.failed && !play.temp.has(it.id)) return it.failed;
    if (play.temp.has(it.id)) return null;
    const m = mediaOf(it);
    if (m.status === 'missing') return m.error || 'The clip file is missing';
    if (m.status === 'processing') return m.error || 'The website is still processing this clip';
    if (m.status === 'failed' && m.tries >= 3) return m.error || 'The clip could not be downloaded';
    return null;
  }
  // The first clip at `from` (going `step`) that may play; note=true passes
  // the broken ones over with an error for the operator.
  function nextCandidate(from, step, note) {
    for (let i = from; i >= 0 && i < session.items.length; i += step) {
      const it = session.items[i];
      const why = knownBroken(it);
      if (!why) return i;
      if (note && !it.failed) { it.failed = why; addError(it.id, `Clip ${i + 1} skipped — ${why}`); }
    }
    return -1;
  }
  // To the clip `step` away. A clip that is not loaded yet is waited for
  // under the next-highlight card, never on a frozen frame.
  async function advance(step, style, token, base) {
    const from = base != null ? base : play.index;
    let target = from + step;
    if (target < 0) return replayAt(from, style, token);
    target = nextCandidate(target, step > 0 ? 1 : -1, true);
    if (target < 0) return step > 0 ? finish(false, token) : replayAt(from, style, token);
    let rec = readyRec(target);
    let waitedUnderCard = false;
    if (!rec) {
      // waited for under the plain AllSportsLive card: a player is only
      // named on air once his clip is in vMix (a clip can still fail to load)
      if (graphicsLive() && style !== 'cut') {
        const seq = scene('sting', { waiting: true });
        await covered(seq, 'sting');
        waitedUnderCard = true;
      }
      const found = await firstPlayable(target, step > 0 ? 1 : -1);
      if (!found) return step > 0 ? finish(false, token) : replayAt(from, style, token);
      target = found.index; rec = found.rec;
    }
    await changeTo(target, rec, style, { alreadyCovered: waitedUnderCard, token });
  }
  async function replayAt(index, style, token) {
    if (!session.items[index]) return;
    const rec = await ensureInput(index);
    await changeTo(index, rec, style === 'intro' ? 'sting' : style, { token });
  }

  // The graphics input onto its overlay channel (only if that channel is
  // free), and vMix as it was noted, so RETURN can put it back.
  async function takeAir(s, token) {
    let gIn = findGraphicsInput(s);
    const ch = settings.overlayChannel;
    if (!gIn) throw Object.assign(new Error('The graphics input is not in vMix yet — press "Add graphics input to vMix" in the vMix section first'), { code: 'NO_GRAPHICS_INPUT' });
    // vMix has the input, but is it showing the page? One whose page did not load (a wrong address,
    // a Clipper Helper build without it) would put vMix's own error page over the show — so nothing
    // goes on air until the page is there. After a Clipper Helper restart it is back within a second.
    if (!graphicsLive()) {
      const end = Date.now() + T.pageWaitMs;
      while (!graphicsLive() && Date.now() < end && (token == null || token === play.abort)) await sleep(100);
      if (token != null && token !== play.abort) throw new Aborted();
      if (!graphicsLive()) throw Object.assign(new Error(`vMix is not showing the highlights graphics page — right-click “${gIn.title}” in vMix → Reload, then try again. Nothing went on air.`), { code: 'GRAPHICS_PAGE_NOT_SHOWING' });
      s = await vstate();
      gIn = findGraphicsInput(s);
      if (!gIn) throw Object.assign(new Error('The graphics input is not in vMix any more — press "Add graphics input to vMix" in the vMix section first'), { code: 'NO_GRAPHICS_INPUT' });
    }
    const onCh = s.overlayKeys[ch] || null;
    if (onCh && onCh !== gIn.key) {
      const who = (s.byKey.get(onCh) || {}).title || 'another input';
      throw Object.assign(new Error(`Overlay channel ${ch} is already showing "${who}" — pick a free overlay channel for the highlights graphics in the vMix section`), { code: 'OVERLAY_BUSY' });
    }
    if (!play.pre) play.pre = { activeKey: s.activeKey, previewKey: s.previewKey, overlayKey: onCh, overlayChannel: ch, at: Date.now() };
    play.onAir = true;
    persist();
    if (!FULL_SCREEN.has(gfx.last.scene)) scene('clear');
    pushMatch();
    if (onCh !== gIn.key) { await vmix.call(`OverlayInput${ch}In`, { Input: gIn.key }); await sleep(T.overlayInMs); }
    return gIn;
  }
  async function goLive(fromIndex, token) {
    const s = await vstate();
    if (token !== play.abort) throw new Aborted();   // STOP / RETURN came before anything went on air
    play.stopping = false;
    play.errors = [];
    for (const it of session.items) delete it.failed;
    await takeAir(s, token);
    play.phase = 'starting';
    persist();
    const g = settings.graphics;
    if (g.opening && graphicsLive()) {
      const seq = scene('opening', { headline: g.headline });
      const t0 = Date.now();
      await musicStart('graphic');
      await covered(seq, 'opening');
      const first = await firstPlayable(fromIndex);
      if (!first) throw Object.assign(new Error('None of the clips in the playlist can be played'), { code: 'NOTHING_PLAYABLE', covered: true });
      await safeCall('SetPosition', { Input: first.rec.key, Value: 0 });
      await vmix.call('CutDirect', { Input: first.rec.key });
      await hold(Math.max(0, T.openingHoldMs - (Date.now() - t0)), token);
      if (play.music) musicTo(musicLevel('clip'), T.musicDuckMs);
      await vmix.call('Play', { Input: first.rec.key });
      await sleep(T.cutSettleMs);
      play.index = first.index;
      play.position = 0; play.duration = first.rec.duration || 0; play.positionAt = Date.now();
      play.phase = 'playing';
      sceneClip(session.items[first.index]);
      persist();
      preloadNext();
    } else {
      const first = await firstPlayable(fromIndex);
      if (!first) throw Object.assign(new Error('None of the clips in the playlist can be played'), { code: 'NOTHING_PLAYABLE' });
      await musicStart('clip');
      play.index = -1;
      await changeTo(first.index, first.rec, g.transition === 'intro' ? 'sting' : g.transition, { token });
    }
  }
  // The last clip has played (or STOP): the ending card, then the break card.
  // The match-break graphic is the AllSportsLive break card, or — when the
  // operator picked one — their own vMix input.
  function breakInputIn(s) {
    const k = settings.breakSource === 'input' ? settings.breakInputKey : '';
    return k && s && s.byKey.has(k) ? k : null;
  }
  async function finish(fromStop, token) {
    play.stopping = true;
    play.phase = 'ending'; // the show is leaving the air (STOP included): never "playing" meanwhile
    const curKey = currentKey();
    const live = graphicsLive();
    let s = null;
    try { s = await vstate(); } catch (_) { /* vMix busy: the last state is used */ }
    const breakKey = breakInputIn(s || play.lastState);
    const fadeOut = fromStop ? T.stopMusicFadeMs : settings.audio.fadeOutSec * 1000;
    if (!fromStop && settings.graphics.ending === 'card' && live) {
      const seq = scene('ending', {});
      await covered(seq, 'ending');
      if (curKey) await safeCall('Pause', { Input: curKey });
      // the music comes up under the thank-you card only once the clip's own sound has stopped
      if (play.music) musicTo(musicLevel('graphic'), T.musicDuckMs);
      let cutShort = false;
      try { await hold(T.endingHoldMs, token); } catch (e) { if (!(e instanceof Aborted)) throw e; cutShort = true; }
      if (!cutShort) {
        if (breakKey) { await vmix.call('CutDirect', { Input: breakKey }); await sleep(T.cutSettleMs); scene('clear'); }
        else scene('break', {});
      }
      await musicStop(fadeOut);
    } else if (breakKey) {
      if (FULL_SCREEN.has(gfx.last.scene) && live) { await vmix.call('CutDirect', { Input: breakKey }); await sleep(T.cutSettleMs); scene('clear'); }
      else { scene('clear'); await vmix.call('Fade', { Input: breakKey, Duration: T.fadeMs }); await sleep(T.fadeMs + 80); }
      if (curKey) await safeCall('Pause', { Input: curKey });
      await musicStop(fadeOut);
    } else {
      const seq = scene('break', {});
      await covered(seq, 'break');
      if (curKey) await safeCall('Pause', { Input: curKey });
      await musicStop(fadeOut);
      if (!live) play.heldReason = 'The graphics page is not connected, so no match-break card could go on air — the last picture is held. Press RETURN TO LIVE BROADCAST.';
    }
    if (play.abort === token) {
      play.phase = fromStop ? 'stopped' : 'finished';
      play.stopping = false;
    }
    persist();
    trimInputs(false).catch(() => {});
  }
  function liveTargetKey(s) {
    if (!s) return null;
    if (settings.liveInputKey && s.byKey.has(settings.liveInputKey)) return settings.liveInputKey;
    const pre = play.pre && play.pre.activeKey;
    const tempKeys = new Set([...play.temp.values()].map((t) => t.key));
    if (pre && s.byKey.has(pre) && !tempKeys.has(pre) && pre !== settings.graphicsInputKey) return pre;
    return null;
  }
  async function leaveTo(targetKey, keepBreakCard) {
    const coveredNow = FULL_SCREEN.has(gfx.last.scene) && graphicsLive();
    const s0 = play.lastState;
    if (targetKey && s0 && s0.activeKey === targetKey) targetKey = null; // already on Program
    if (keepBreakCard) {
      if (gfx.last.scene !== 'break') { const seq = scene('break', {}); await covered(seq, 'break'); }
      if (play.music) await musicStop(T.returnMusicFadeMs);
      if (targetKey) await vmix.call('CutDirect', { Input: targetKey });
    } else if (coveredNow) {
      if (play.music) await musicStop(T.returnMusicFadeMs);
      if (targetKey) await vmix.call('CutDirect', { Input: targetKey });
      await sleep(T.cutSettleMs);
      scene('clear');
      await sleep(T.revealMs);
    } else {
      if (play.music) musicStop(T.returnMusicFadeMs).catch(() => {});
      scene('clear');
      if (targetKey) await vmix.call('Fade', { Input: targetKey, Duration: T.fadeMs });
      await sleep(Math.max(T.fadeMs, T.revealMs, T.returnMusicFadeMs + 100));
    }
    for (const t of play.temp.values()) await safeCall('Pause', { Input: t.key });
    await trimInputs(true);
  }
  async function restoreOverlay() {
    const pre = play.pre;
    const ch = (pre && pre.overlayChannel) || settings.overlayChannel;
    let s;
    try { s = await vstate(); } catch (_) { return; }
    const gKey = settings.graphicsInputKey;
    // The channel was empty before PLAY: it is empty again. An operator who
    // keeps the graphics input there all the time keeps it there.
    if (gKey && s.overlayKeys[ch] === gKey && !(pre && pre.overlayKey === gKey)) await safeCall(`OverlayInput${ch}Out`, {});
  }
  function endSession() {
    play.onAir = false;
    play.phase = 'idle';
    play.index = -1;
    play.pre = null;
    play.heldReason = '';
    play.heldBy = '';
    play.prevKey = null;
    play.stopping = false;
    persist();
  }
  async function returnLive() {
    const s = await vstate();
    // no live input chosen and none noted at PLAY: if Program already shows one of the operator's
    // own inputs (not a highlights clip, not the graphics), that is the live picture — stay on it
    const tempKeys = new Set([...play.temp.values()].map((t) => t.key));
    const onProgram = s && s.activeKey && s.byKey.get(s.activeKey);
    const ownOnProgram = onProgram && !tempKeys.has(s.activeKey) && s.activeKey !== settings.graphicsInputKey && !String(onProgram.title || '').startsWith(TEMP_PREFIX) ? s.activeKey : null;
    const target = liveTargetKey(s) || ownOnProgram;
    // RETURN TO LIVE never gets stuck: with no live picture known at all, the highlights still leave
    // (graphics off, their inputs gone) and Program is left as it is for the operator to choose
    await leaveTo(target, false);
    await restoreOverlay();
    endSession();
    return target ? null : 'The highlights are off air. No live camera input is chosen, so vMix Program was left as it is — pick the "Live camera input" in the vMix section for next time.';
  }
  async function returnBreak() {
    const s = await vstate();
    if (settings.breakSource === 'input') {
      const key = breakInputIn(s);
      if (!key) throw Object.assign(new Error('The match-break graphics input is not in vMix — pick it in the vMix section (or use the AllSportsLive break card).'), { code: 'NO_BREAK_INPUT' });
      if (!play.pre) play.pre = { activeKey: s.activeKey, previewKey: s.previewKey, overlayKey: s.overlayKeys[settings.overlayChannel] || null, overlayChannel: settings.overlayChannel, at: Date.now() };
      play.onAir = true;
      await leaveTo(key, false);
      await restoreOverlay();
    } else {
      // The AllSportsLive break card stays on air, over the live picture, until RETURN TO LIVE.
      if (!play.onAir) await takeAir(s);
      await leaveTo(liveTargetKey(s), true);
    }
    play.phase = 'break';
    play.index = -1;
    play.stopping = false;
    persist();
  }

  // ------------------------------------------------------------ the watch loop
  let ticking = false;
  let lastPollAt = 0;
  let lastStatusAt = 0; // vMix is only asked while a Match Break page is open, or the highlights are on air
  async function tick() {
    if (ticking) return;
    const fast = play.onAir && ['playing', 'held', 'paused'].includes(play.phase);
    if (!fast && (Date.now() - lastPollAt < T.idlePollMs || (!play.onAir && Date.now() - lastStatusAt > 60000))) return;
    ticking = true;
    lastPollAt = Date.now();
    try {
      let s;
      try { s = await vstate(); } catch (err) {
        if (play.onAir && play.phase === 'playing' && Date.now() - play.lastOkPoll > T.heldAfterMs) {
          play.phase = 'held';
          play.heldBy = 'vmix-lost';
          play.gen++;
          play.heldReason = `vMix stopped answering (${vmix.health().lastError || err.message}) — the playout is held; nothing is sent to vMix until it answers.`;
          addError(null, play.heldReason);
        }
        return;
      }
      if (play.phase === 'held' && play.heldBy === 'vmix-lost') {
        const k = currentKey();
        const inp = k && s.byKey.get(k);
        const onProgram = indexOfTempKey(s.activeKey);
        if (inp && s.activeKey === k && inp.state === 'Running') {
          play.phase = 'playing'; play.heldReason = ''; play.heldBy = '';
          addError(null, 'vMix answers again — the clip kept playing, the playout carries on');
        } else if (onProgram >= 0 && onProgram !== play.index && !cmdBusy) {
          // vMix went away in the middle of a change: the clip it had cut to carries on
          play.phase = 'playing'; play.heldReason = ''; play.heldBy = '';
          addError(null, `vMix answers again — carrying on with clip ${onProgram + 1}, the one on Program`);
          const gen = ++play.gen;
          const token = play.abort;
          direct(async () => {
            if (gen !== play.gen || play.phase !== 'playing') return;
            const rec = play.temp.get(session.items[onProgram].id);
            if (rec) await changeTo(onProgram, rec, 'cut', { token });
          }).catch((e) => { if (!(e instanceof Aborted)) { addError(null, e.message); holdOnError(e); } });
          return;
        } else if (inp && s.activeKey === k && !cmdBusy) {
          // it ran to its end while vMix could not be reached: on to the next one
          play.phase = 'playing'; play.heldReason = ''; play.heldBy = '';
          addError(null, 'vMix answers again — the clip had finished, going on with the next one');
          const gen = ++play.gen;
          const token = play.abort;
          // a straight cut: the frozen last frame leaves the air as fast as vMix can
          direct(async () => { if (gen === play.gen && play.phase === 'playing') await advance(1, 'cut', token); }).catch((e) => { if (!(e instanceof Aborted)) { addError(null, e.message); holdOnError(e); } });
          return;
        } else {
          play.heldBy = '';
          play.heldReason = 'vMix answers again, but Program is not showing the highlights any more (changed in vMix) — press RESUME to put them back, or return to live / the break graphics.';
        }
      }
      if (play.phase !== 'playing' || cmdBusy || play.stopping) return;
      const k = currentKey();
      const inp = k && s.byKey.get(k);
      if (!inp) {
        const gen = ++play.gen;
        addError(session.items[play.index] && session.items[play.index].id, `Clip ${play.index + 1} disappeared from vMix — going on with the next one`);
        const token = play.abort;
        direct(async () => { if (gen === play.gen && play.phase === 'playing') await advance(1, 'cut', token); }).catch((e) => { if (!(e instanceof Aborted)) { addError(null, e.message); holdOnError(e); } });
        return;
      }
      play.position = inp.position; play.duration = inp.duration || play.duration; play.positionAt = Date.now();
      // the next clip finished downloading since this one started: load it in vMix now
      const nx = session.items[play.index + 1];
      if (nx && !play.temp.has(nx.id) && isReady(mediaOf(nx))) preloadNext();
      if (s.activeKey && s.activeKey !== k) {
        // a transition vMix has not finished yet is not the operator's hand
        if (s.activeKey === play.prevKey && Date.now() - (play.lastChangeAt || 0) < 2000) return;
        play.phase = 'held';
        play.gen++;
        play.heldReason = 'vMix Program was changed by hand — the playout is held so it never fights you. RESUME puts the highlights back on air.';
        addError(null, play.heldReason);
        return;
      }
      let style = settings.graphics.transition;
      if ((style === 'sting' || style === 'intro') && !graphicsLive()) style = 'cut';
      const isLast = nextCandidate(play.index + 1, 1, false) < 0;
      const lead = isLast && graphicsLive() ? T.lead.ending : (T.lead[style] || 200);
      const ending = inp.state === 'Completed' || (inp.duration > 0 && inp.position >= inp.duration - lead);
      if (ending) {
        const gen = ++play.gen;
        const token = play.abort;
        direct(async () => {
          if (gen !== play.gen || play.phase !== 'playing') return;
          await advance(1, settings.graphics.transition, token);
        }).catch((e) => { if (!(e instanceof Aborted)) { addError(null, e.message); holdOnError(e); } });
      }
    } finally { ticking = false; }
  }
  function holdOnError(err) {
    if (!play.onAir || !['transition', 'playing', 'starting'].includes(play.phase)) return;
    play.phase = 'held';
    if (err && err.vmixDown) {
      // picked up again by the watch loop as soon as vMix answers
      play.heldBy = 'vmix-lost';
      play.heldReason = `vMix stopped answering (${vmix.health().lastError || err.message}) — the playout is held; nothing is sent to vMix until it answers.`;
      return;
    }
    play.heldReason = `The playout hit a problem (${err.message}) — press RESUME to go on, or return to live / the break graphics.`;
  }
  function indexOfTempKey(key) {
    if (!key) return -1;
    for (const [id, t] of play.temp) if (t.key === key) return session.items.findIndex((x) => x.id === id);
    return -1;
  }
  const loop = setInterval(() => { tick().catch(() => {}); }, T.pollMs);
  if (loop.unref) loop.unref();

  // ------------------------------------------------------------ commands
  const COMMANDS = ['play', 'pause', 'resume', 'stop', 'next', 'previous', 'replay', 'skip', 'return-live', 'return-break'];
  async function command(cmd, body) {
    body = body || {};
    if (!COMMANDS.includes(cmd)) return { ok: false, status: 400, error: 'Unknown command' };
    // RETURN TO LIVE is the way out, so it works from any match's page: ending the show is always safe
    if (play.onAir && body.matchId && session.matchId && body.matchId !== session.matchId && cmd !== 'return-live') {
      return { ok: false, status: 409, code: 'OTHER_MATCH', error: `This Clipper Helper has another match's highlights on air (${session.matchId}) — RETURN TO LIVE there first.` };
    }
    if (cmd === 'play' && play.onAir && body.controllerId && session.controllerId && body.controllerId !== session.controllerId && !['stopped', 'finished', 'break', 'held'].includes(play.phase)) {
      return { ok: false, status: 409, error: 'Another Match Break window is playing highlights right now — use that one, or STOP there first.' };
    }
    const nav = ['next', 'previous', 'replay', 'skip'].includes(cmd);
    // a double click (or two windows at once) never runs one command twice
    if (play.pending.has(cmd)) return cmd === 'play' ? { ok: false, status: 409, error: 'PLAY is already on its way' } : { ok: true, ignored: true, message: 'Already on its way' };
    play.pending.add(cmd);
    try { return await runCommand(cmd, body, nav); } finally { play.pending.delete(cmd); }
  }
  async function runCommand(cmd, body, nav) {
    const askedAt = play.abort;
    if (cmd === 'play') {
      if (play.onAir && ['starting', 'playing', 'transition', 'paused', 'ending'].includes(play.phase)) return { ok: false, status: 409, error: 'The highlights are already on air' };
      if (!session.items.length) return { ok: false, status: 400, error: 'The playlist is empty — add clips first' };
      try { await vstate(); } catch (e) { return { ok: false, status: 503, error: `vMix is not connected: ${vmix.health().lastError || e.message}` }; }
      if (play.onAir && ['starting', 'playing', 'transition', 'paused', 'ending'].includes(play.phase)) return { ok: false, status: 409, error: 'The highlights are already on air' };
      // STOP / RETURN pressed while this PLAY was still on its way
      if (play.abort !== askedAt) return { ok: true, ignored: true, message: 'STOP / RETURN came first — nothing went on air' };
    }
    if ((nav || cmd === 'pause') && !(play.onAir && ['playing', 'paused', 'transition', 'held', 'starting'].includes(play.phase))) return { ok: false, status: 409, error: 'The highlights are not playing' };
    if (cmd === 'resume' && !(play.onAir && ['playing', 'paused', 'held', 'transition'].includes(play.phase))) return { ok: false, status: 409, error: 'Nothing to resume' };
    const playComing = play.pending.has('play');
    if (cmd === 'stop' && !playComing && (!play.onAir || ['stopped', 'finished', 'break'].includes(play.phase))) return { ok: true, ignored: true, message: play.onAir ? 'Already stopped' : 'Nothing is on air' };
    if (cmd === 'return-live' && !play.onAir && !playComing) {
      if (gfx.last.scene !== 'clear') scene('clear');
      return { ok: true, ignored: true, message: 'Already live — the highlights are not on air' };
    }

    play.gen++;
    if (cmd === 'stop' || cmd === 'return-live' || cmd === 'return-break') { play.stopping = true; play.abort++; }
    const token = play.abort;
    const from = Number.isInteger(body.from) ? Math.max(0, Math.min(session.items.length - 1, body.from)) : 0;
    const seen = Number.isInteger(body.at) && body.at >= 0 && body.at < session.items.length ? body.at : null;
    const run = direct(async () => {
      // it may have waited its turn behind a STOP / RETURN: never brings a stopped show back
      if ((nav || cmd === 'pause' || cmd === 'resume') && (play.abort !== token || !play.onAir || ['stopped', 'finished', 'break', 'ending', 'idle'].includes(play.phase))) {
        return { ignored: true, message: 'The highlights are not playing any more' };
      }
      const style = settings.graphics.transition;
      switch (cmd) {
        case 'play':
          if (!['stopped', 'finished', 'break', 'held'].includes(play.phase)) play.pre = null;
          if (body.controllerId) session.controllerId = str(body.controllerId, 80);
          play.stopping = false;
          try { await goLive(from, token); } catch (err) {
            if (err instanceof Aborted) throw err;
            // never leave a half-started show on air
            if (play.onAir) {
              if (err.covered) { scene('break', {}); await musicStop(T.stopMusicFadeMs).catch(() => {}); play.phase = 'stopped'; persist(); }
              else if (!play.temp.size || !currentKey()) { scene('clear'); await musicStop(0).catch(() => {}); await restoreOverlay().catch(() => {}); endSession(); }
              else holdOnError(err);
            }
            throw err;
          }
          return { message: 'On air' };
        case 'pause': {
          if (play.phase !== 'playing') return { message: 'Not playing' };
          const k = currentKey();
          play.phase = 'paused';
          try { if (k) await vmix.call('Pause', { Input: k }); } catch (e) { play.phase = 'playing'; throw e; }
          scene('paused', { cornerTag: settings.graphics.cornerTag });
          if (play.music) {
            await musicTo(0, 400);
            const mk = play.music.key;
            setTimeout(() => { if (play.phase === 'paused' && play.music && play.music.key === mk) safeCall('Pause', { Input: mk }); }, 450);
          }
          return { message: 'Paused' };
        }
        case 'resume': {
          if (play.phase === 'paused') {
            const k = currentKey();
            if (play.music) { await safeCall('Play', { Input: play.music.key }); musicTo(musicLevel('clip'), 600); }
            if (k) await vmix.call('Play', { Input: k });
            play.phase = 'playing';
            scene('clip', { item: null, cornerTag: settings.graphics.cornerTag, resumed: true });
            return { message: 'Playing' };
          }
          if (play.phase === 'held') {
            const idx = Math.max(0, play.index);
            const at = play.position;
            const rec = await ensureInput(idx);
            const s = await vstate();
            const inp = s.byKey.get(rec.key);
            // the clip ran out while the playout was held: on to the next one
            if (inp && (inp.state === 'Completed' || (inp.duration > 0 && inp.position >= inp.duration - 300))) {
              play.index = idx;
              await advance(1, style, token);
              return { message: 'On to the next clip' };
            }
            if (s.activeKey !== rec.key) {
              if (graphicsLive()) { const seq = scene('sting', { next: itemForGraphics(session.items[idx]) }); await covered(seq, 'sting'); }
              await safeCall('SetPosition', { Input: rec.key, Value: Math.max(0, Math.round(at)) });
              await vmix.call('CutDirect', { Input: rec.key });
            }
            await vmix.call('Play', { Input: rec.key });
            play.index = idx; play.phase = 'playing'; play.heldReason = ''; play.heldBy = '';
            play.positionAt = Date.now();
            sceneClip(session.items[idx], { resumed: true });
            if (settings.audio.music && !play.music) await musicStart('clip');
            else if (play.music) { await safeCall('Play', { Input: play.music.key }); musicTo(musicLevel('clip'), 600); }
            preloadNext();
            return { message: 'Playing again' };
          }
          return { message: 'Already playing' };
        }
        // `at` is the clip the operator was looking at when the button was
        // pressed. The playout may have moved on by itself since (the clip
        // ended as NEXT was pressed): a NEXT then never skips a clip nobody saw.
        case 'next':
        case 'skip':
          if (seen !== null && seen < play.index) return { ignored: true, message: `Already on clip ${play.index + 1} — press ${cmd.toUpperCase()} again to move on from it` };
          await advance(1, cmd === 'skip' ? 'cut' : style, token);
          return { message: cmd === 'skip' ? 'Skipped' : 'Next clip' };
        case 'previous': await advance(-1, style, token, seen !== null && seen < play.index ? seen : null); return { message: 'Previous clip' };
        case 'replay': await replayAt(seen !== null && seen < play.index ? seen : play.index, style, token); return { message: 'Replaying' };
        case 'stop':
          if (!play.onAir || ['stopped', 'finished', 'break'].includes(play.phase)) { play.stopping = false; return { message: 'Stopped' }; }
          await finish(true, token);
          return { message: 'Stopped — the match-break graphic is on air' };
        case 'return-live':
          if (!play.onAir) { play.stopping = false; if (gfx.last.scene !== 'clear') scene('clear'); return { message: 'Live — the highlights never went on air' }; }
          let note = null;
          try { note = await returnLive(); } finally { play.stopping = false; }
          return { message: note || 'Back to the live broadcast', warning: !!note };
        case 'return-break':
          try { await returnBreak(); } finally { play.stopping = false; }
          return { message: settings.breakSource === 'input' ? 'Back to the match-break graphics' : 'The match-break graphic is on air' };
        default: return { message: '' };
      }
    });
    try {
      const r = await run;
      return { ok: true, ...(r || {}) };
    } catch (err) {
      if (err instanceof Aborted) return { ok: true, ignored: true, message: 'Cut short by STOP / RETURN' };
      addError(null, `${cmd.toUpperCase()} failed — ${err.message}`);
      holdOnError(err);
      return { ok: false, status: err.code ? 409 : 500, error: err.message, code: err.code || null };
    }
  }

  // ------------------------------------------------------------ live settings
  async function applyLiveAudio(prev) {
    if (!play.onAir) return;
    const a = settings.audio;
    if (prev.clipAudio !== a.clipAudio || prev.clipVolume !== a.clipVolume) {
      for (const t of play.temp.values()) {
        if (prev.clipAudio !== a.clipAudio) await applyClipAudio(t.key);
        else await safeCall('SetVolumeFade', { Input: t.key, Value: `${a.clipVolume},300` });
      }
    }
    const context = FULL_SCREEN.has(gfx.last.scene) ? 'graphic' : 'clip';
    if (!a.music && play.music) await musicStop(1000);
    else if (a.music && !play.music && ['playing', 'transition'].includes(play.phase)) await musicStart(context);
    else if (play.music && play.phase !== 'paused' && (prev.musicVolume !== a.musicVolume || prev.clipAudio !== a.clipAudio)) await musicTo(musicLevel(context), 300);
  }

  // ------------------------------------------------------------ status
  function status() {
    lastStatusAt = Date.now();
    refreshMedia();
    const s = play.lastState;
    const h = vmix.health();
    const gIn = findGraphicsInput(s);
    const it = session.items[play.index] || null;
    const ni = play.index >= -1 ? nextCandidate(play.index + 1, 1, false) : -1;
    const nextIt = ni >= 0 ? session.items[ni] : null;
    const pos = play.phase === 'playing' ? play.position + (Date.now() - play.positionAt) : play.position;
    const tempKeys = new Set([...play.temp.values()].map((t) => t.key));
    const busyBy = s && s.overlayKeys[settings.overlayChannel] && (!gIn || s.overlayKeys[settings.overlayChannel] !== gIn.key) ? ((s.byKey.get(s.overlayKeys[settings.overlayChannel]) || {}).title || 'another input') : null;
    return {
      success: true,
      helper: { version: deps.version || '', features: ['highlights'] },
      vmix: {
        connected: !!h.connected, host: settings.vmix.host, port: settings.vmix.port, error: h.connected ? null : (h.lastError || 'Not checked yet'),
        version: h.version || '', edition: h.edition || '',
        inputs: s ? s.inputs.filter((i) => !tempKeys.has(i.key) && !String(i.title).startsWith(TEMP_PREFIX) && i.key !== (gIn && gIn.key)).map((i) => ({ key: i.key, number: i.number, title: i.title, type: i.type })) : [],
        program: s ? ((s.byKey.get(s.activeKey) || {}).title || '') : '',
        programKey: s ? s.activeKey : null,
        overlayCount: s ? Object.keys(s.overlays).length : 4,
      },
      graphics: {
        pageConnected: graphicsLive(), pages: gfx.clients.size, url: graphicsUrl(), pageInBuild: pageInBuild(),
        inputKey: gIn ? gIn.key : null, inputTitle: gIn ? gIn.title : null,
        onOverlay: !!(gIn && s && s.overlayKeys[settings.overlayChannel] === gIn.key),
        overlayChannel: settings.overlayChannel, overlayBusyBy: busyBy,
        scene: gfx.last.scene,
      },
      settings: publicSettings(),
      music: { tracks: library.map(publicTrack) },
      session: {
        controllerId: session.controllerId, matchId: session.matchId, breakType: session.breakType, breakLabel: session.breakLabel,
        breakTitle: Labels.breakTitle(session.breakType, session.breakLabel),
        items: session.items.map((x, i) => ({ id: x.id, index: i, media: x.media, failed: x.failed || null, inVmix: play.temp.has(x.id) })),
      },
      playout: {
        phase: play.phase, onAir: play.onAir, index: play.index, total: session.items.length,
        current: it ? { id: it.id, index: play.index, ...Labels.describe(it.clip) } : null,
        next: nextIt ? { id: nextIt.id, index: session.items.indexOf(nextIt), ...Labels.describe(nextIt.clip) } : null,
        positionMs: Math.max(0, Math.round(Math.min(pos, play.duration || pos))), durationMs: Math.round(play.duration || 0),
        message: play.heldReason || '', errors: play.errors.slice(0, 8),
        busy: cmdBusy > 0, music: play.music ? { trackId: play.music.trackId, level: play.music.level } : null,
        liveTarget: liveTargetKey(s), tempInputs: play.temp.size,
      },
      timing: { cover: T.cover, introHoldMs: T.introHoldMs, openingHoldMs: T.openingHoldMs, endingHoldMs: T.endingHoldMs, revealMs: T.revealMs, fadeMs: T.fadeMs, lead: T.lead, musicDuck: T.musicDuck, minHoldMs: T.minHoldMs },
    };
  }

  // ------------------------------------------------------------ HTTP
  const router = express.Router();
  // Only this Clipper's website (and pages on this PC) may drive vMix from here.
  function originOk(req) {
    const o = req.headers.origin;
    if (!o) return true; // not a browser page (a browser always names the page's origin on a POST)
    if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(o)) return true;
    const site = (deps.websiteOrigin && deps.websiteOrigin()) || '';
    return !!site && o === site;
  }
  router.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' || originOk(req)) return next();
    const site = (deps.websiteOrigin && deps.websiteOrigin()) || '';
    return res.status(403).json({ success: false, code: 'WRONG_SITE', site, error: site ? `This Clipper Helper works with ${site} — open Match Break Highlights from that website's Clipper panel.` : 'This Clipper Helper does not know its website yet — open the Clipper panel and press ▶ Start Clipper (or 🗂 Open Clipper) once.' });
  });
  const json = express.json({ limit: '1mb' });

  router.get('/status', (req, res) => res.json(status()));

  router.post('/vmix/settings', json, async (req, res) => {
    const b = req.body || {};
    const before = JSON.stringify(settings.vmix);
    const lockedCh = play.onAir && play.pre ? play.pre.overlayChannel : null;
    settings = mergeSettings(settings, { vmix: b.vmix, overlayChannel: b.overlayChannel, liveInputKey: b.liveInputKey, breakSource: b.breakSource, breakInputKey: b.breakInputKey });
    if (lockedCh) settings.overlayChannel = lockedCh; // the channel on air can't move under the show
    saveSettings();
    if (JSON.stringify(settings.vmix) !== before) { try { await vstate(); } catch (_) { /* shown in status */ } }
    res.json(status());
  });
  router.post('/vmix/test', json, async (req, res) => {
    try { const s = await vstate(); res.json({ success: true, version: s.version, edition: s.edition, inputs: s.inputs.length, state: status() }); } catch (err) { res.status(503).json({ success: false, error: vmix.health().lastError || err.message, state: status() }); }
  });
  router.post('/vmix/graphics-input', json, async (req, res) => {
    try {
      const s = await vstate();
      let g = findGraphicsInput(s);
      if (!g) {
        g = await direct(() => addInput('Browser', graphicsUrl(), 'highlights'));
        await safeCall('SetInputName', { Input: g.key, Value: GRAPHICS_TITLE });
      }
      settings.graphicsInputKey = g.key;
      saveSettings();
      res.json({ success: true, key: g.key, state: status() });
    } catch (err) {
      res.status(500).json({ success: false, error: `vMix could not add the graphics input by itself (${err.message}). Add it by hand: Add Input → Web Browser → ${graphicsUrl()} (1920 × 1080), then press this again.`, state: status() });
    }
  });

  router.post('/session', json, (req, res) => {
    const b = req.body || {};
    if (play.onAir && b.matchId && session.matchId && b.matchId !== session.matchId) {
      return res.status(409).json({ success: false, code: 'OTHER_MATCH', error: `This Clipper Helper has another match's highlights on air (${session.matchId}) — RETURN TO LIVE there first.`, state: status() });
    }
    if (play.onAir && b.controllerId && session.controllerId && b.controllerId !== session.controllerId && ['starting', 'playing', 'transition', 'paused', 'ending', 'held'].includes(play.phase)) {
      return res.status(409).json({ success: false, code: 'OTHER_WINDOW', error: 'Another Match Break window is playing these highlights — change the playlist there, or STOP first.', state: status() });
    }
    if (Array.isArray(b.items)) {
      const items = b.items.slice(0, MAX_ITEMS).map(normaliseItem).filter((x) => x.id);
      const ids = new Set();
      for (const x of items) { if (ids.has(x.id)) return res.status(400).json({ success: false, error: 'A clip is in the playlist twice' }); ids.add(x.id); }
      const cur = session.items[play.index];
      if (play.onAir && cur && ['starting', 'playing', 'paused', 'transition', 'held'].includes(play.phase) && !ids.has(cur.id)) {
        return res.status(409).json({ success: false, error: 'The clip on air cannot leave the playlist while it plays — STOP first, or remove it once it has played', state: status() });
      }
      const old = new Map(session.items.map((x) => [x.id, x]));
      const blank = (c) => !c.eventType && !c.striker && !c.bowler && c.over == null;
      session.items = items.map((x) => {
        const o = old.get(x.id);
        if (!o) return x;
        // a page that has not loaded this clip's details yet never wipes the ones kept here
        const y = { ...x, clip: blank(x.clip) ? o.clip : x.clip, helperClipId: x.helperClipId || o.helperClipId };
        if (o.failed) y.failed = o.failed;
        return y;
      });
      if (cur) play.index = session.items.findIndex((x) => x.id === cur.id);
    }
    if (b.controllerId && !play.onAir) session.controllerId = str(b.controllerId, 80);
    if (b.matchId !== undefined) session.matchId = str(b.matchId, 80);
    if (b.site !== undefined && /^https?:\/\/[^/\s]+$/i.test(String(b.site || ''))) session.site = String(b.site);
    if (b.breakType !== undefined && BREAK_TYPES.includes(b.breakType)) session.breakType = b.breakType;
    if (b.breakLabel !== undefined) session.breakLabel = str(b.breakLabel, 40);
    if (b.match) session.match = sanitiseMatch(b.match);
    session.updatedAt = Date.now();
    refreshMedia();
    persist();
    pushMatch();
    res.json(status());
  });
  router.post('/prepare', json, (req, res) => {
    refreshMedia();
    for (const it of session.items) if (it.media && (it.media.status === 'cloud' || it.media.status === 'failed')) queueDownload(it);
    res.json(status());
  });
  // which of these clips are on this PC already (nothing is downloaded)
  router.post('/resolve', json, (req, res) => {
    const list = Array.isArray(req.body && req.body.clips) ? req.body.clips.slice(0, 500) : [];
    const out = {};
    for (const c of list) {
      const it = normaliseItem(c);
      if (!it.id) continue;
      const m = mediaOf(it);
      out[it.id] = { status: m.status, progress: m.progress || 0 };
    }
    res.json({ success: true, media: out });
  });
  router.post('/logo/:team', express.raw({ type: () => true, limit: '3mb' }), (req, res) => {
    const k = req.params.team === 'B' ? 'B' : req.params.team === 'A' ? 'A' : null;
    if (!k) return res.status(400).json({ success: false });
    // the type comes in the query string: a custom header would need a CORS
    // allowance the helper's shared CORS answer does not give
    const type = String(req.query.type || '');
    if (!/^image\/(png|jpe?g|webp|gif|svg\+xml)$/i.test(type) || !Buffer.isBuffer(req.body) || !req.body.length) { delete gfx.logos[k]; pushMatch(); return res.json({ success: true, cleared: true }); }
    const v = crypto.createHash('md5').update(req.body).digest('hex').slice(0, 10);
    if (!gfx.logos[k] || gfx.logos[k].v !== v) { gfx.logos[k] = { type, data: Buffer.from(req.body), v }; pushMatch(); }
    res.json({ success: true });
  });
  router.get('/logo/:team', (req, res) => {
    const l = gfx.logos[req.params.team === 'B' ? 'B' : 'A'];
    if (!l) return res.status(404).end();
    res.set('Content-Type', l.type).set('Cache-Control', 'max-age=3600').send(l.data);
  });
  router.post('/settings', json, async (req, res) => {
    const b = req.body || {};
    const prevAudio = { ...settings.audio };
    if (play.onAir && b.audio && b.audio.musicTrackId !== undefined && b.audio.musicTrackId !== settings.audio.musicTrackId && play.music) {
      return res.status(409).json({ success: false, error: 'The music track is chosen before the highlights start — it keeps playing until they end', state: status() });
    }
    settings = mergeSettings(settings, { graphics: b.graphics, audio: b.audio });
    saveSettings();
    if (b.graphics) pushMatch();
    if (b.audio && play.onAir) await direct(() => applyLiveAudio(prevAudio)).catch((e) => addError(null, e.message));
    res.json(status());
  });
  router.post('/command', json, async (req, res) => {
    const b = req.body || {};
    const r = await command(String(b.cmd || ''), b);
    res.status(r.ok ? 200 : (r.status || 500)).json({ success: r.ok, ...r, state: status() });
  });

  // clip and music files for the operator's own preview (never on air)
  function sendFile(res, file, type) {
    res.sendFile(file, { headers: { 'Content-Type': type, 'Cache-Control': 'no-store' }, dotfiles: 'allow' }, (err) => { if (err && !res.headersSent) res.status(404).end(); });
  }
  function itemFor(req) {
    const id = str(req.params.id, 40);
    return session.items.find((x) => x.id === id) || normaliseItem({ id, helperClipId: req.query.h });
  }
  router.get('/media/:id', (req, res) => {
    const m = mediaOf(itemFor(req));
    if (!isReady(m)) return res.status(404).json({ success: false, error: 'Not on this PC' });
    sendFile(res, m.path, 'video/mp4');
  });
  router.get('/thumb/:id', async (req, res) => {
    const it = itemFor(req);
    const m = mediaOf(it);
    if (!isReady(m)) return res.status(404).end();
    const out = await thumbFor(m.path, CLIP_ID_RE.test(it.id) ? it.id : crypto.createHash('md5').update(m.path).digest('hex'));
    if (!out) return res.status(404).end();
    res.sendFile(out, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=86400' }, dotfiles: 'allow' }, (err) => { if (err && !res.headersSent) res.status(404).end(); });
  });

  router.get('/music', (req, res) => res.json({ success: true, tracks: library.map(publicTrack) }));
  router.post('/music/upload', express.raw({ type: () => true, limit: '300mb' }), async (req, res) => {
    const name = str(req.query.name, 120);
    if (String(req.query.licence || '') !== 'confirmed') return res.status(400).json({ success: false, error: 'Confirm first that AllSportsLive has the licence or permission to broadcast this track' });
    if (!name || !MUSIC_EXT.test(name)) return res.status(400).json({ success: false, error: 'Choose an audio file: MP3, WAV, M4A, AAC, WMA, OGG or FLAC' });
    if (!Buffer.isBuffer(req.body) || req.body.length < 1024) return res.status(400).json({ success: false, error: 'The file is empty' });
    fs.mkdirSync(MUSIC_DIR, { recursive: true });
    const id = crypto.randomBytes(6).toString('hex');
    const ext = path.extname(name).toLowerCase();
    const safe = name.replace(/\.[^.]+$/, '').replace(/[^\w\- ().&]+/g, '').trim().slice(0, 60) || 'track';
    const file = `${id}_${safe.replace(/\s+/g, '-')}${ext}`;
    fs.writeFileSync(path.join(MUSIC_DIR, file), req.body);
    const secs = await probeSeconds(path.join(MUSIC_DIR, file));
    if (!(secs > 0)) { fs.rmSync(path.join(MUSIC_DIR, file), { force: true }); return res.status(400).json({ success: false, error: 'That file is not audio this PC can play' }); }
    const track = { id, file, title: str(req.query.title, 80) || safe, durationSec: Math.round(secs), licensed: true, licenceNote: str(req.query.note, 160), addedAt: Date.now() };
    library.push(track);
    saveLibrary();
    log(`🎵 Highlights music added: "${track.title}" (${track.durationSec}s) — broadcast licence confirmed by the operator${track.licenceNote ? ` (${track.licenceNote})` : ''}`);
    res.json({ success: true, track: publicTrack(track), tracks: library.map(publicTrack) });
  });
  router.post('/music/:id/delete', json, (req, res) => {
    const t = trackById(req.params.id);
    if (!t) return res.status(404).json({ success: false, error: 'No such track' });
    if (play.music && play.music.trackId === t.id) return res.status(409).json({ success: false, error: 'This track is playing on air' });
    library = library.filter((x) => x.id !== t.id);
    saveLibrary();
    fs.rm(path.join(MUSIC_DIR, t.file), { force: true }, () => {});
    if (settings.audio.musicTrackId === t.id) { settings.audio.musicTrackId = ''; saveSettings(); }
    res.json({ success: true, tracks: library.map(publicTrack) });
  });
  router.get('/music/file/:id', (req, res) => {
    const t = trackById(req.params.id);
    if (!t) return res.status(404).end();
    const type = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.wma': 'audio/x-ms-wma' }[path.extname(t.file).toLowerCase()] || 'application/octet-stream';
    sendFile(res, path.join(MUSIC_DIR, t.file), type);
  });

  // the graphics page (the vMix Web Browser input) and its font
  router.get('/graphics', (req, res) => {
    const html = graphicsHtml();
    if (html == null) return res.status(500).send('The graphics page is missing from this Clipper Helper build — put break-graphics.html next to ClipperHelper.exe, or rebuild it');
    res.set('Cache-Control', 'no-store').type('html').send(html);
  });
  router.get('/fonts/BigShoulders-Bold.ttf', (req, res) => {
    const font = readOwn(path.join(__dirname, 'break-font-BigShoulders-Bold.ttf'));
    if (font == null) return res.status(404).end();
    res.set('Cache-Control', 'max-age=86400').type('font/ttf').send(font);
  });
  router.get('/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    if (res.flushHeaders) res.flushHeaders();
    res.write('retry: 1000\n\n');
    const c = { res, at: Date.now() };
    gfx.clients.add(c);
    gfxSend(c, matchForGraphics());
    // a page that joins (or reloads) mid-show comes straight back to what is on air, without its entrance
    gfxSend(c, { ...gfx.last, resync: true });
    const ka = setInterval(() => { try { res.write(': ka\n\n'); } catch (_) { /* gone */ } }, 15000);
    req.on('close', () => { clearInterval(ka); gfx.clients.delete(c); });
  });
  router.post('/graphics/ack', json, (req, res) => {
    const seq = Number(req.body && req.body.seq);
    const done = gfx.acks.get(seq);
    if (done && req.body.phase === 'covered') done();
    res.json({ success: true });
  });

  function sanitiseMatch(m) {
    const colour = (v) => (/^#[0-9a-f]{3,8}$/i.test(String(v || '')) ? String(v) : '');
    const t = (x) => ({ name: str(x && x.name, 80), short: str(x && x.short, 12), color: colour(x && x.color), logoStyle: x && x.logoStyle === 'circle' ? 'circle' : 'sticker', logoBg: colour(x && x.logoBg) });
    const lines = Array.isArray(m.scoreLines) ? m.scoreLines.slice(0, 4).map((l) => ({ team: l && (l.team === 'A' || l.team === 'B') ? l.team : null, score: str(l && l.score, 24), overs: str(l && l.overs, 24), text: str(l && l.text, 60) })) : [];
    return { teams: { A: t(m.teams && m.teams.A), B: t(m.teams && m.teams.B) }, tournament: str(m.tournament, 80), title: str(m.title, 80), venue: str(m.venue, 80), format: str(m.format, 30), details: str(m.details, 120), scoreLines: lines, status: str(m.status, 120) };
  }

  async function shutdown() {
    clearInterval(loop);
    for (const c of gfx.clients) { try { c.res.end(); } catch (_) { /* gone */ } }
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; writeSession(); }
    if (vmix.close) vmix.close();
  }

  return { router, status, command, shutdown, _test: { T, session, play, gfx, settings: () => settings } };
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}
function writeJson(file, obj) {
  try {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
    fs.renameSync(tmp, file);
  } catch (err) { console.log(`⚠️  Could not write ${path.basename(file)}: ${err.message}`); }
}

module.exports = { createBreakHighlights, TIMING, DEFAULT_SETTINGS, BREAK_TYPES, TEMP_PREFIX, GRAPHICS_TITLE, MAX_ITEMS };
