// ================================================================
// 🗂️ BALL-BY-BALL LOCAL ARCHIVE — every delivery of the match as its own
// video file on THIS computer, filed in the folder of the batsman who
// faced it. Shared by the Clipper Helper (vMix recording) and the Stream
// Engine (its own master recording), exactly like clipOrganizer.js.
//
//   <archive root>/Matches/<Tournament>/<Match>_<matchId>/Ball_Recordings/
//     <Batting-Team>/<Striker>/Over_01/Over_01_Ball_01_Striker_<S>_Bowler_<B>.mp4
//     Unassigned/Over_XX/…            ← the striker was not known: kept, never dropped
//     _Undone/…                       ← a delivery the scorer took back with Undo
//     _index/ball-index.jsonl         ← the local index (one JSON line per change)
//     _index/players.json             ← player id → folder (identity, not the name)
//     Ball_Index.csv                  ← the same index, for Excel / a quick search
//
// Rules this file exists to enforce:
//
//  1. LOCAL ONLY. Nothing here talks to the network, and nothing here is
//     ever handed to the upload queue. The website keeps receiving only
//     the highlight clips it always received (FOUR / SIX / WICKET / the
//     HIGHLIGHTS button), through the untouched highlight path.
//
//  2. THE DELIVERY'S OWN SNAPSHOT. Striker, non-striker, bowler, innings,
//     over and ball come from the snapshot the panel froze for THAT
//     delivery (by player ID), never from whoever is at the crease when
//     the cut finally runs. A name is only ever a folder label.
//
//  3. NEVER LOST, NEVER OVERWRITTEN, NEVER TWICE. A delivery is written
//     to the index before it is acknowledged; a restart resumes it; the
//     same delivery sent again is the same job; an existing file is never
//     replaced (a second delivery with the same name gets _2, _3 …).
//
//  4. CHEAP. The cut is a stream copy of the recording (no re-encode) by
//     default: one short disk read per ball, no CPU/GPU encode competing
//     with vMix or the live stream. One cut at a time, below-normal
//     priority (the caller's cut function decides how it runs ffmpeg).
// ================================================================
const fs = require('fs');
const path = require('path');

const RESERVED = new Set(['CON', 'PRN', 'AUX', 'NUL', 'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9', 'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9']);
const GB = 1024 * 1024 * 1024;

// ----------------------------------------------------------------
// 🏷️ NAMES — "Rohit Sharma" → "Rohit_Sharma". Filesystem-safe on
// Windows/macOS/Linux, accents dropped (é → e), letters of any script
// kept (a Devanagari name stays readable), never empty.
// ----------------------------------------------------------------
function safeName(value, fallback = 'Unknown') {
  let s = String(value == null ? '' : value);
  try { s = s.normalize('NFKD').replace(/[̀-ͯ]/g, ''); } catch (_) { /* very old runtime */ }
  s = s
    .replace(/['"`‘’“”]/g, '')       // O'Brien → OBrien
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')         // filesystem-unsafe → space
    .replace(/[^\p{L}\p{M}\p{N}\s._\-&()+]/gu, ' ')     // anything else odd → space
    .replace(/[\s_]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^[_.\-]+|[_.\-\s]+$/g, '');               // no leading/trailing _ . - (Windows)
  if (s.length > 60) s = s.slice(0, 60).replace(/[_.\-]+$/, '');
  if (!s) return fallback;
  if (RESERVED.has(s.toUpperCase())) return `${s}_x`;
  return s;
}
const safeId = (v) => String(v == null ? '' : v).replace(/[^a-zA-Z0-9_-]/g, '');
const pad2 = (n) => String(n).padStart(2, '0');
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v) => {
  if (v == null) return null;
  if (typeof v === 'object') return typeof v.name === 'string' ? (v.name.trim() || null) : null;
  const s = String(v).trim();
  return s || null;
};

const ILLEGAL_KINDS = new Set(['Wd', 'Nb', 'WdW', 'NbW']);
// Is this delivery a legal ball (one that counts towards the over)?
function isLegal(meta) {
  if (meta && typeof meta.legal === 'boolean') return meta.legal;
  return !ILLEGAL_KINDS.has(String(meta && meta.kind || ''));
}

// Official over number, 1-based: the scoring engine's over 0 is "Over 01".
function overNumber(meta) {
  const o = num(meta && meta.over);
  return o == null ? null : Math.max(0, Math.trunc(o)) + 1;
}

// Legal ball number in the over. A legal delivery is the ball it was
// (the 6th ball of an over is Ball 06). A Wide / No Ball does not advance
// the legal count — it is named after the legal ball being attempted
// (a wide before the first legal ball is "Ball 01 Wide", never Ball 00),
// and tagged, so it can never take the name of the legal ball after it.
function ballNumber(meta) {
  const b = num(meta && meta.ballInOver);
  if (b == null) return null;
  const n = Math.max(0, Math.trunc(b));
  return isLegal(meta) ? Math.max(1, n) : n + 1;
}

function deliveryTag(meta) {
  const k = String(meta && meta.kind || '');
  if (k === 'Wd' || k === 'WdW') return 'Wide';
  if (k === 'Nb' || k === 'NbW') return 'NoBall';
  if (meta && meta.legal === false) return 'Extra';
  return '';
}

const DELIVERY_TYPES = {
  0: 'Dot', 1: 'Single', 2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven',
  W: 'Wicket', WdW: 'Wide+Wicket', NbW: 'NoBall+Wicket', Wd: 'Wide', Nb: 'NoBall',
  B: 'Bye', LB: 'LegBye', OT: 'Overthrow',
};
function deliveryType(meta) {
  const k = String(meta && meta.kind || '');
  return DELIVERY_TYPES[k] || (k ? k : 'Delivery');
}

function isSuperOver(meta) {
  return (meta && meta.phase === 'SUPER_OVER') || (num(meta && meta.innings) || 0) > 100;
}
// Innings 1 and 2 (every limited-overs innings) need no prefix — the
// name is exactly the requested Over_XX_Ball_XX_… . A Test match's third
// and fourth innings, and a Super Over, are prefixed so the same batsman
// facing "Over 01, Ball 01" again can never collide with his first innings.
function inningsPrefix(meta) {
  if (isSuperOver(meta)) {
    const n = num(meta && meta.superOverNumber) || 1;
    return `Super_Over_${n}_`;
  }
  const inn = num(meta && meta.innings);
  return inn != null && inn >= 3 ? `Inn${Math.trunc(inn)}_` : '';
}

function overFolderName(meta) {
  const o = overNumber(meta);
  return o == null ? 'Unknown_Over' : `${inningsPrefix(meta)}Over_${pad2(o)}`;
}

// Over_01_Ball_04_Striker_Virat_Kohli_Bowler_Jasprit_Bumrah.mp4
// Over_01_Ball_03_Wide_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4
function archiveFileName(meta) {
  const o = overNumber(meta);
  const b = ballNumber(meta);
  const tag = deliveryTag(meta);
  const striker = safeName(meta && meta.strikerName, 'Unknown');
  const bowler = safeName(meta && meta.bowlerName, 'Unknown');
  return `${inningsPrefix(meta)}Over_${o == null ? 'XX' : pad2(o)}_Ball_${b == null ? 'XX' : pad2(b)}${tag ? `_${tag}` : ''}_Striker_${striker}_Bowler_${bowler}.mp4`;
}

// ----------------------------------------------------------------
// 📁 WHERE A MATCH LIVES. Decided once per match (the first delivery
// fixes it) so a renamed team or tournament mid-match can never split
// one match across two folders; the matchId in the folder name means two
// matches with the same teams can never mix.
// ----------------------------------------------------------------
function matchFolderSegments(meta) {
  const tournament = safeName(str(meta && meta.tournamentName) || str(meta && meta.tournamentId), '') || 'Single_Matches';
  const id = safeId(meta && meta.matchId) || 'match';
  const label = safeName(str(meta && meta.matchLabel), '');
  return [tournament, label ? `${label}_${id}` : `Match_${id}`];
}

function teamFolderName(meta) {
  const name = str(meta && meta.battingTeamName);
  if (name) return safeName(name, 'Unknown_Team');
  const side = str(meta && meta.battingTeam);
  return side ? `Team_${safeName(side, 'X')}` : 'Unknown_Team';
}

// No striker (name AND id unknown) or no over: filed in Unassigned, with
// everything that IS known kept in the index, so it can be corrected and
// re-filed later — never discarded.
function isUnassigned(meta) {
  return (!str(meta && meta.strikerName) && !str(meta && meta.strikerId)) || overNumber(meta) == null;
}

// ----------------------------------------------------------------
// 🧾 A delivery payload → the record's ball fields. Accepts the panel's
// own ballMeta shape (striker / strikerId / bowler …) and the archive's
// field names alike.
// ----------------------------------------------------------------
function deliveryFields(body) {
  const b = body || {};
  const m = (b.ballMeta && typeof b.ballMeta === 'object') ? b.ballMeta : b;
  const pick = (...keys) => { for (const k of keys) { const v = m[k] !== undefined ? m[k] : b[k]; if (v !== undefined && v !== null && v !== '') return v; } return null; };
  const dismissal = pick('dismissal');
  const wicket = dismissal && typeof dismissal === 'object' ? {
    type: str(dismissal.type) || 'Wicket',
    batter: str(dismissal.batter) || str(pick('dismissedPlayer', 'dismissedPlayerName')),
    batterId: str(dismissal.batterId) || str(pick('dismissedPlayerId')),
    fielder: str(dismissal.fielder),
    fielderId: str(dismissal.fielderId),
  } : null;
  const kind = str(pick('kind'));
  return {
    innings: num(pick('innings')),
    phase: str(pick('phase')),
    superOverNumber: num(pick('superOverNumber')),
    over: num(pick('over')),
    ballInOver: num(pick('ballInOver')),
    legal: typeof pick('legal') === 'boolean' ? pick('legal') : (kind ? !ILLEGAL_KINDS.has(kind) : null),
    kind,
    runs: num(pick('runs')),
    extras: pick('extra', 'extras'),
    outcomeLabel: str(pick('outcomeLabel', 'outcome')),
    battingTeam: str(pick('battingTeam')),
    battingTeamId: str(pick('battingTeamId')),
    battingTeamName: str(pick('battingTeamName')) || str(pick('battingTeamId')),
    bowlingTeamId: str(pick('bowlingTeamId')),
    bowlingTeamName: str(pick('bowlingTeamName')) || str(pick('bowlingTeamId')),
    strikerId: str(pick('strikerId')),
    strikerName: str(pick('strikerName', 'striker')),
    nonStrikerId: str(pick('nonStrikerId')),
    nonStrikerName: str(pick('nonStrikerName', 'nonStriker')),
    bowlerId: str(pick('bowlerId')),
    bowlerName: str(pick('bowlerName', 'bowler')),
    wicket,
  };
}
const BALL_FIELDS = Object.keys(deliveryFields({}));
const PLAYER_FIELDS = ['strikerId', 'strikerName', 'nonStrikerId', 'nonStrikerName', 'bowlerId', 'bowlerName'];

// ----------------------------------------------------------------
// 📊 CSV — the index as a spreadsheet the operator can open, sort and
// filter (by batsman, bowler, over…) without any database.
// ----------------------------------------------------------------
const CSV_COLUMNS = [
  ['Innings', (r) => r.innings], ['Over', (r) => r.overNumber], ['Ball', (r) => r.ballNumber],
  ['Delivery_In_Over', (r) => r.deliverySeq], ['Delivery_Type', (r) => r.deliveryType], ['Legal', (r) => (r.legal === false ? 'No' : 'Yes')],
  ['Runs', (r) => r.runs], ['Outcome', (r) => r.outcomeLabel],
  ['Wicket', (r) => (r.wicket ? `${r.wicket.type}${r.wicket.batter ? ` (${r.wicket.batter})` : ''}` : '')],
  ['Striker', (r) => r.strikerName], ['Striker_ID', (r) => r.strikerId],
  ['Non_Striker', (r) => r.nonStrikerName], ['Non_Striker_ID', (r) => r.nonStrikerId],
  ['Bowler', (r) => r.bowlerName], ['Bowler_ID', (r) => r.bowlerId],
  ['Batting_Team', (r) => r.battingTeamName], ['Batting_Team_ID', (r) => r.battingTeamId],
  ['Status', (r) => (r.undone ? `${r.status} (UNDONE)` : r.status)], ['Clip_Seconds', (r) => r.clipSeconds],
  ['File', (r) => r.relPath], ['Recorded_At', (r) => (r.savedAt ? new Date(r.savedAt).toISOString() : '')],
  ['Ball_Time', (r) => (r.t0 ? new Date(r.t0).toISOString() : '')],
  ['Delivery_ID', (r) => r.deliveryId], ['Clip_ID', (r) => r.archiveId], ['Match_ID', (r) => r.matchId], ['Tournament_ID', (r) => r.tournamentId],
];
function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const STATUS_TEXT = {
  WAITING: 'waiting for the end of the ball',
  CUTTING: 'saving',
  CUT_RETRY: 'retrying',
  SAVED: 'saved',
  NO_FOOTAGE: 'no recording at that moment',
  FAILED: 'could not be saved',
  MISSING: 'file removed from disk',
};
const OPEN_STATES = new Set(['WAITING', 'CUTTING', 'CUT_RETRY']);

function defaultDiskFree(dir) {
  try {
    if (typeof fs.statfsSync !== 'function') return null;
    let d = dir;
    while (d && !fs.existsSync(d)) { const up = path.dirname(d); if (up === d) break; d = up; }
    const s = fs.statfsSync(d);
    return s.bavail * s.bsize;
  } catch (_) { return null; }
}

async function moveFile(from, to) {
  for (let i = 0; ; i++) {
    try { await fs.promises.rename(from, to); return; } catch (err) {
      if (err && err.code === 'EXDEV') { await fs.promises.copyFile(from, to); await fs.promises.unlink(from).catch(() => {}); return; }
      if (i >= 5) throw err;
      await new Promise((r) => setTimeout(r, 300 * (i + 1))); // antivirus / indexer holding a just-written file
    }
  }
}

// ================================================================
// 🗄️ THE ARCHIVE
// ================================================================
class BallArchive {
  constructor(opts) {
    this.opts = Object.assign({
      name: 'ball archive',
      enabled: true,
      preRollSec: 15,
      postRollSec: 3,
      maxPreRollSec: 60,
      concurrency: 1,
      maxAttempts: 6,
      retryDelaysMs: [3000, 8000, 15000, 30000, 60000],
      diskRetryMs: 60000,
      maxDiskAttempts: 60,
      lowDiskBytes: 10 * GB,
      criticalDiskBytes: 2 * GB,
      diskFree: defaultDiskFree,
      log: (...a) => console.log(...a),
      now: () => Date.now(),
    }, opts || {});
    if (typeof this.opts.cut !== 'function') throw new Error('BallArchive needs a cut(record, partFile) function');
    this.matches = new Map();     // matchId -> match store
    this.queue = [];              // archiveIds whose post-roll is over
    this.running = 0;
    this.timers = new Set();
    this.stopped = false;
    this.disk = { level: 'unknown', freeBytes: null, message: null, checkedAt: 0 };
    this.lastSaved = null;
    this._loadState();
  }

  // -------------------------------------------------- roots & matches
  rootDir() {
    const r = typeof this.opts.root === 'function' ? this.opts.root() : this.opts.root;
    return path.resolve(String(r || '.'));
  }
  _loadState() {
    this.state = { version: 1, matches: [] };
    if (!this.opts.stateFile) return;
    try {
      const s = JSON.parse(fs.readFileSync(this.opts.stateFile, 'utf8'));
      if (s && Array.isArray(s.matches)) this.state.matches = s.matches.filter((m) => m && m.matchId && m.matchRoot);
    } catch (_) { /* first run */ }
  }
  _saveState() {
    if (!this.opts.stateFile) return;
    try {
      const tmp = `${this.opts.stateFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
      fs.renameSync(tmp, this.opts.stateFile);
    } catch (err) { this.opts.log(`⚠️  [ball archive] could not write ${this.opts.stateFile}: ${err.message}`); }
  }
  _rememberMatch(matchId, matchRoot) {
    const list = this.state.matches.filter((m) => m.matchId !== matchId);
    list.unshift({ matchId, matchRoot, updatedAt: this.opts.now() });
    this.state.matches = list.slice(0, 30);
    this._saveState();
  }

  // The match's store, loaded from its index on first use.
  _match(matchId, meta) {
    let m = this.matches.get(matchId);
    if (m) return m;
    const known = this.state.matches.find((x) => x.matchId === matchId);
    let matchRoot = known && known.matchRoot;
    if (!matchRoot) {
      if (!meta) return null;
      matchRoot = path.join(this.rootDir(), 'Matches', ...matchFolderSegments({ ...meta, matchId }));
    }
    const ballRoot = path.join(matchRoot, 'Ball_Recordings');
    m = {
      matchId, matchRoot, ballRoot,
      indexDir: path.join(ballRoot, '_index'),
      indexFile: path.join(ballRoot, '_index', 'ball-index.jsonl'),
      playersFile: path.join(ballRoot, '_index', 'players.json'),
      csvFile: path.join(ballRoot, 'Ball_Index.csv'),
      workDir: path.join(ballRoot, '_work'),
      records: new Map(),          // archiveId -> record
      byDelivery: new Map(),       // deliveryId -> archiveId
      players: { teams: {} },      // teamFolder -> { key -> folder }
      playerCards: new Set(),
      csvTimer: null,
    };
    try {
      fs.mkdirSync(m.indexDir, { recursive: true });
      fs.mkdirSync(m.workDir, { recursive: true });
    } catch (err) { this.opts.log(`⚠️  [ball archive] could not create ${m.ballRoot}: ${err.message} — deliveries are kept in memory and retried`); }
    this._loadIndex(m);
    try { m.players = JSON.parse(fs.readFileSync(m.playersFile, 'utf8')) || { teams: {} }; if (!m.players.teams) m.players.teams = {}; } catch (_) { /* first delivery of the match */ }
    this.matches.set(matchId, m);
    if (!known) this._rememberMatch(matchId, matchRoot);
    return m;
  }

  _loadIndex(m) {
    let text = '';
    try { text = fs.readFileSync(m.indexFile, 'utf8'); } catch (_) { return; }
    let lines = 0;
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      lines++;
      let r;
      try { r = JSON.parse(line); } catch (_) { continue; } // a half-written last line after a crash
      if (!r || !r.archiveId) continue;
      m.records.set(r.archiveId, r);
      if (r.deliveryId) m.byDelivery.set(r.deliveryId, r.archiveId);
      for (const d of r.aliasDeliveryIds || []) m.byDelivery.set(d, r.archiveId);
    }
    // Keep the append-only file from growing without bound over many restarts.
    if (lines > m.records.size * 4 + 100) {
      try {
        const tmp = `${m.indexFile}.tmp`;
        fs.writeFileSync(tmp, [...m.records.values()].map((r) => JSON.stringify(r)).join('\n') + '\n');
        fs.renameSync(tmp, m.indexFile);
      } catch (_) { /* compaction is an optimisation only */ }
    }
  }

  // Every change is one appended line — the newest line for an archiveId
  // wins on load. Synchronous on purpose: a delivery is on disk before
  // the panel is told it was accepted.
  _write(m, rec) {
    rec.updatedAt = this.opts.now();
    m.records.set(rec.archiveId, rec);
    try {
      fs.mkdirSync(m.indexDir, { recursive: true });
      fs.appendFileSync(m.indexFile, JSON.stringify(rec) + '\n');
    } catch (err) {
      this.opts.log(`⚠️  [ball archive] could not write the index (${err.message}) — ${rec.archiveId} is kept in memory`);
    }
    this._scheduleCsv(m);
  }

  _scheduleCsv(m) {
    if (m.csvTimer) return;
    m.csvTimer = setTimeout(() => { m.csvTimer = null; this._writeCsv(m); }, 1500);
    if (m.csvTimer.unref) m.csvTimer.unref();
  }
  _writeCsv(m) {
    try {
      const rows = this._withSeq([...m.records.values()]);
      const out = [CSV_COLUMNS.map((c) => c[0]).join(',')]
        .concat(rows.map((r) => CSV_COLUMNS.map((c) => csvCell(c[1](r))).join(',')));
      const tmp = `${m.csvFile}.tmp`;
      fs.writeFileSync(tmp, '﻿' + out.join('\r\n') + '\r\n');
      fs.renameSync(tmp, m.csvFile);
    } catch (err) {
      // Excel holding the CSV open on Windows: the next change writes it again.
      if (!/EBUSY|EPERM/.test(err.code || '')) this.opts.log(`⚠️  [ball archive] could not write ${m.csvFile}: ${err.message}`);
    }
  }

  // Delivery n of its over, in the order the deliveries were bowled
  // (undone deliveries do not count).
  _withSeq(records) {
    const sorted = records.slice().sort((a, b) => (a.innings || 0) - (b.innings || 0) || (a.t0 || 0) - (b.t0 || 0));
    const counters = new Map();
    for (const r of sorted) {
      if (r.undone) continue;
      const key = `${r.innings}|${r.phase || ''}|${r.over}`;
      const n = (counters.get(key) || 0) + 1;
      counters.set(key, n);
      r.deliverySeq = n;
    }
    return sorted;
  }

  // -------------------------------------------------- player folders
  // The folder is the player's NAME (a human browses it), but the
  // decision is keyed by the player's ID: two different players called
  // "Rahul Sharma" in one team get two folders, and a player whose name
  // was corrected keeps the folder he started in.
  _playerFolder(m, teamFolder, name, id) {
    const team = (m.players.teams[teamFolder] = m.players.teams[teamFolder] || {});
    const key = id ? `id:${id}` : `name:${String(name || '').toLowerCase()}`;
    if (team[key]) return team[key];
    const base = safeName(name, id ? `Player_${safeId(id).slice(-8)}` : 'Unknown_Player');
    const used = new Set(Object.values(team).map((f) => f.toLowerCase()));
    let folder = base;
    if (used.has(folder.toLowerCase())) {
      const suffix = id ? safeId(id).slice(-6) : '';
      folder = suffix ? `${base}_${suffix}` : base;
      for (let n = 2; used.has(folder.toLowerCase()); n++) folder = `${base}_${n}`;
    }
    team[key] = folder;
    try { fs.writeFileSync(m.playersFile, JSON.stringify(m.players, null, 2)); } catch (_) { /* rebuilt from the index if lost */ }
    return folder;
  }
  // Creates the batsman's folder (with player.json, which keeps the real
  // player ID) the moment he appears at the crease — striker or
  // non-striker — so every batsman who took part has a folder.
  _ensurePlayerDir(m, rec, which) {
    const name = rec[`${which}Name`], id = rec[`${which}Id`];
    if (!name && !id) return null;
    const team = teamFolderName(rec);
    const folder = this._playerFolder(m, team, name, id);
    const dir = path.join(m.ballRoot, team, folder);
    const cardKey = `${team}/${folder}`;
    if (!m.playerCards.has(cardKey)) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'player.json'), JSON.stringify({ name: name || null, playerId: id || null, team: rec.battingTeamName || null, teamId: rec.battingTeamId || null, folder, matchId: rec.matchId }, null, 2));
        m.playerCards.add(cardKey);
      } catch (_) { /* retried with the next delivery */ }
    }
    return dir;
  }

  // Where this record's file belongs, given what is known about it NOW.
  _targetPath(m, rec) {
    const fileName = archiveFileName(rec);
    if (rec.undone) return { dir: path.join(m.ballRoot, '_Undone'), fileName };
    if (isUnassigned(rec)) return { dir: path.join(m.ballRoot, 'Unassigned', overFolderName(rec)), fileName };
    const team = teamFolderName(rec);
    const folder = this._playerFolder(m, team, rec.strikerName, rec.strikerId);
    return { dir: path.join(m.ballRoot, team, folder, overFolderName(rec)), fileName };
  }
  // Never overwrite: a name that is taken by another file gets _2, _3 …
  _uniquePath(dir, fileName, ownPath) {
    const ext = path.extname(fileName);
    const base = fileName.slice(0, -ext.length);
    let candidate = path.join(dir, fileName);
    for (let n = 2; ; n++) {
      if (ownPath && path.resolve(candidate) === path.resolve(ownPath)) return candidate;
      if (!fs.existsSync(candidate) && !fs.existsSync(`${candidate}.part`)) return candidate;
      candidate = path.join(dir, `${base}_${n}${ext}`);
    }
  }

  // -------------------------------------------------- disk
  checkDisk() {
    const free = this.opts.diskFree(this.rootDir());
    const prev = this.disk.level;
    let level = 'ok', message = null;
    if (free == null) { level = 'unknown'; }
    else if (free < this.opts.criticalDiskBytes) { level = 'critical'; message = `Disk almost full: only ${(free / GB).toFixed(1)} GB free for the ball-by-ball archive — free up space now (balls keep being saved until the disk is full; nothing is deleted)`; }
    else if (free < this.opts.lowDiskBytes) { level = 'low'; message = `Low disk space: ${(free / GB).toFixed(1)} GB free for the ball-by-ball archive`; }
    this.disk = { level, freeBytes: free, message, checkedAt: this.opts.now(), path: this.rootDir() };
    if (level !== prev && (level === 'low' || level === 'critical')) this.opts.log(`💾⚠️  [ball archive] ${message}`);
    if (level === 'ok' && (prev === 'low' || prev === 'critical')) this.opts.log('💾 [ball archive] disk space is fine again');
    return this.disk;
  }

  // -------------------------------------------------- accept
  // POST body: { matchId, deliveryId, timestamp, ballMeta, tournamentId,
  // tournamentName, matchLabel, preRollFrom? }
  accept(body) {
    const b = body || {};
    if (!this.opts.enabled) return { success: false, disabled: true, error: 'ball-by-ball archive is turned off in this program\'s config' };
    const matchId = safeId(b.matchId);
    if (!matchId) return { success: false, error: 'matchId required' };
    const t0 = num(b.timestamp != null ? b.timestamp : b.t0);
    if (!t0 || t0 <= 0) return { success: false, error: 'timestamp (the delivery time, ms) required' };
    const fields = deliveryFields(b);
    const deliveryId = str(b.deliveryId) || str(b.ballMeta && b.ballMeta.deliveryId) || null;
    const archiveId = `${matchId}_BALL_${safeId(deliveryId) || t0}`;
    const meta = { matchId, tournamentId: str(b.tournamentId), tournamentName: str(b.tournamentName), matchLabel: str(b.matchLabel) };
    const m = this._match(matchId, meta);

    // The same delivery sent again (the panel's outbox, a re-send after a
    // restart): ONE job. Anything it knows that the record does not, is kept.
    const existingId = m.records.has(archiveId) ? archiveId : (deliveryId && m.byDelivery.get(deliveryId));
    const existing = existingId && m.records.get(existingId);
    if (existing) {
      let changed = false;
      for (const k of BALL_FIELDS) if ((existing[k] === null || existing[k] === undefined) && fields[k] !== null && fields[k] !== undefined) { existing[k] = fields[k]; changed = true; }
      if (changed) { this._derive(existing); this._write(m, existing); }
      return { success: true, duplicate: true, archiveId: existing.archiveId, status: existing.status, statusText: STATUS_TEXT[existing.status] || existing.status };
    }

    const pre = this.opts.preRollSec * 1000, post = this.opts.postRollSec * 1000;
    let startWall = t0 - pre;
    // A delivery re-scored after an Undo: its window reaches back to the
    // undone delivery's own moment (bounded), so the ball is in it whether
    // the re-score was a correction of that ball or the next real ball.
    const from = num(b.preRollFrom);
    if (from && from < t0) startWall = Math.max(t0 - this.opts.maxPreRollSec * 1000, Math.min(startWall, from - pre));
    const rec = {
      archiveId, matchId, deliveryId,
      replacesDeliveryId: str(b.replacesDeliveryId),
      tournamentId: meta.tournamentId, tournamentName: meta.tournamentName, matchLabel: meta.matchLabel,
      ...fields,
      t0,
      window: { startWall, endWall: t0 + post, preRollSec: (t0 - startWall) / 1000, postRollSec: this.opts.postRollSec },
      status: 'WAITING', error: null, cutAttempts: 0, cutMode: null, clipSeconds: null, partial: false, sourceFile: null,
      localPath: null, relPath: null, fileName: null,
      undone: false, undoneAt: null, corrections: [],
      createdAt: this.opts.now(), updatedAt: this.opts.now(), savedAt: null,
    };
    this._derive(rec);
    // The engine's own notes about this delivery (e.g. which recording
    // file was being written at that moment).
    if (typeof this.opts.annotate === 'function') { try { this.opts.annotate(rec); } catch (_) { /* optional */ } }
    rec.deliverySeq = 1 + [...m.records.values()].filter((r) => !r.undone && r.innings === rec.innings && (r.phase || '') === (rec.phase || '') && r.over === rec.over && r.t0 <= t0).length;
    m.byDelivery.set(deliveryId || archiveId, archiveId);
    this._write(m, rec);
    this._ensurePlayerDir(m, rec, 'striker');
    this._ensurePlayerDir(m, rec, 'nonStriker');
    this._schedule(rec);
    return { success: true, archiveId, status: rec.status, statusText: STATUS_TEXT[rec.status], fileName: rec.fileName };
  }

  _derive(rec) {
    rec.overNumber = overNumber(rec);
    rec.ballNumber = ballNumber(rec);
    rec.deliveryType = deliveryType(rec);
    rec.unassigned = isUnassigned(rec);
    rec.fileName = rec.localPath ? path.basename(rec.localPath) : archiveFileName(rec);
    rec.playerIds = [...new Set([rec.strikerId, rec.nonStrikerId, rec.bowlerId, rec.wicket && rec.wicket.batterId].filter(Boolean))];
    return rec;
  }

  _find(matchId, deliveryId, archiveId) {
    const mid = safeId(matchId);
    const stores = mid ? [this._match(mid, null)].filter(Boolean) : [...this.matches.values()];
    for (const m of stores) {
      const id = (archiveId && m.records.has(archiveId)) ? archiveId : (deliveryId && m.byDelivery.get(String(deliveryId)));
      if (id && m.records.get(id)) return { m, rec: m.records.get(id) };
    }
    return null;
  }

  // -------------------------------------------------- cut queue
  _later(fn, ms) {
    const t = setTimeout(() => { this.timers.delete(t); if (!this.stopped) fn(); }, Math.max(0, ms));
    this.timers.add(t);
  }
  _schedule(rec, delayMs) {
    const due = delayMs != null ? delayMs : rec.window.endWall - this.opts.now();
    this._later(() => this._enqueue(rec.matchId, rec.archiveId), due);
  }
  _enqueue(matchId, archiveId) {
    const key = `${matchId}\u0000${archiveId}`;
    if (!this.queue.includes(key)) this.queue.push(key);
    this._pump();
  }
  _pump() {
    while (!this.stopped && this.running < this.opts.concurrency && this.queue.length) {
      const [matchId, archiveId] = this.queue.shift().split('\u0000');
      const m = this.matches.get(matchId);
      const rec = m && m.records.get(archiveId);
      if (!rec || !OPEN_STATES.has(rec.status)) continue;
      this.running++;
      this._cut(m, rec)
        .catch((err) => this._failed(m, rec, { error: `unexpected: ${err.message}`, retryable: true }))
        .finally(() => { this.running--; this._pump(); });
    }
  }

  async _cut(m, rec) {
    // Already on disk (a restart, a duplicate enqueue): never cut twice.
    if (rec.localPath && fs.existsSync(rec.localPath)) { rec.status = 'SAVED'; this._write(m, rec); return; }
    rec.cutAttempts = (rec.cutAttempts || 0) + 1;
    rec.status = 'CUTTING';
    this._write(m, rec);
    this.checkDisk();
    await fs.promises.mkdir(m.workDir, { recursive: true }).catch(() => {});
    const partFile = path.join(m.workDir, `${rec.archiveId}.part.mp4`);
    let r;
    try { r = await this.opts.cut(rec, partFile); } catch (err) { r = { ok: false, retryable: true, error: err.message }; }
    if (!r || !r.ok) { fs.unlink(partFile, () => {}); return this._failed(m, rec, r || { error: 'cut failed', retryable: true }); }
    // ✅ File it where its metadata (as it stands NOW — a correction may
    // have arrived during the cut) says it belongs.
    try {
      const { dir, fileName } = this._targetPath(m, rec);
      await fs.promises.mkdir(dir, { recursive: true });
      const dest = this._uniquePath(dir, fileName, null);
      await moveFile(partFile, dest);
      Object.assign(rec, {
        status: 'SAVED', error: null, localPath: dest, relPath: path.relative(m.ballRoot, dest), fileName: path.basename(dest),
        clipSeconds: r.seconds != null ? Number(Number(r.seconds).toFixed(1)) : null, cutMode: r.mode || null,
        partial: !!r.partial, sourceFile: r.sourceFile || null, savedAt: this.opts.now(),
      });
      this._write(m, rec);
      this.lastSaved = { archiveId: rec.archiveId, relPath: rec.relPath, at: rec.savedAt };
      this.opts.log(`🗂️  [ball archive] ${rec.relPath}${rec.clipSeconds ? ` (${rec.clipSeconds}s${rec.partial ? ', partial' : ''})` : ''}`);
    } catch (err) {
      fs.unlink(partFile, () => {});
      this._failed(m, rec, { error: `could not save the file: ${err.message}`, retryable: true });
    }
  }

  _failed(m, rec, r) {
    const error = String((r && r.error) || 'unknown error');
    const diskFull = /ENOSPC|No space left|disk (is )?full/i.test(error);
    if (r && r.final) {
      rec.status = r.noFootage ? 'NO_FOOTAGE' : 'FAILED';
      rec.error = error;
      this._write(m, rec);
      this.opts.log(`${r.noFootage ? '📭' : '❌'} [ball archive] ${rec.fileName}: ${error}${r.noFootage ? ' — the delivery is kept in the index' : ''}`);
      return;
    }
    const limit = diskFull ? this.opts.maxDiskAttempts : this.opts.maxAttempts;
    if ((rec.cutAttempts || 0) < limit && !this.stopped) {
      const delays = this.opts.retryDelaysMs;
      const delay = diskFull ? this.opts.diskRetryMs : delays[Math.min((rec.cutAttempts || 1) - 1, delays.length - 1)];
      rec.status = 'CUT_RETRY';
      rec.error = diskFull ? `DISK FULL — ${error}` : error;
      this._write(m, rec);
      if (diskFull) this.checkDisk();
      this.opts.log(`⚠️  [ball archive] ${rec.fileName}: ${rec.error} — retrying in ${Math.round(delay / 1000)}s (scoring and highlights are not affected)`);
      this._schedule(rec, delay);
      return;
    }
    rec.status = 'FAILED';
    rec.error = error;
    this._write(m, rec);
    this.opts.log(`❌ [ball archive] ${rec.fileName}: could not be saved — ${error}`);
  }

  // -------------------------------------------------- undo / corrections
  // The scorer took this delivery back. Its footage is real, so it is
  // kept (moved to _Undone/, or cut straight into it) — never deleted.
  async undo({ matchId, deliveryId, archiveId }) {
    const f = this._find(matchId, deliveryId, archiveId);
    if (!f) return { success: false, error: 'no archived delivery with that id' };
    const { m, rec } = f;
    if (rec.undone) return { success: true, archiveId: rec.archiveId, already: true };
    rec.undone = true;
    rec.undoneAt = this.opts.now();
    this._write(m, rec);
    await this._refile(m, rec);
    this._writeCsv(m);
    return { success: true, archiveId: rec.archiveId, status: rec.status, relPath: rec.relPath };
  }

  // An owner correction (or any later, authoritative description of the
  // delivery): the players / over / ball it carries REPLACE the record's,
  // and a saved file is moved and renamed to match — never re-cut.
  async correct({ matchId, deliveryId, archiveId, ballMeta, kind, outcomeLabel, source }) {
    const f = this._find(matchId, deliveryId, archiveId);
    if (!f) return { success: false, error: 'no archived delivery with that id' };
    const { m, rec } = f;
    const next = deliveryFields({ ballMeta: { ...(ballMeta || {}), ...(kind ? { kind } : {}), ...(outcomeLabel ? { outcomeLabel } : {}) } });
    const changed = {};
    for (const k of BALL_FIELDS) {
      if (next[k] === null || next[k] === undefined) continue;
      if (JSON.stringify(next[k]) !== JSON.stringify(rec[k])) { changed[k] = { from: rec[k] === undefined ? null : rec[k], to: next[k] }; rec[k] = next[k]; }
    }
    // A wicket corrected to "not a wicket" says so with dismissal: null.
    if (ballMeta && Object.prototype.hasOwnProperty.call(ballMeta, 'dismissal') && !ballMeta.dismissal && rec.wicket) {
      changed.wicket = { from: rec.wicket, to: null };
      rec.wicket = null;
    }
    if (!Object.keys(changed).length) return { success: true, archiveId: rec.archiveId, unchanged: true, relPath: rec.relPath };
    rec.corrections = (rec.corrections || []).concat({ at: this.opts.now(), source: source || 'correction', fields: changed }).slice(-20);
    this._derive(rec);
    this._write(m, rec);
    if (PLAYER_FIELDS.some((k) => changed[k])) this._ensurePlayerDir(m, rec, 'striker');
    await this._refile(m, rec);
    this._writeCsv(m);
    return { success: true, archiveId: rec.archiveId, changed: Object.keys(changed), relPath: rec.relPath };
  }

  async _refile(m, rec) {
    if (rec.status !== 'SAVED' || !rec.localPath || !fs.existsSync(rec.localPath)) { this._derive(rec); return; }
    const { dir, fileName } = this._targetPath(m, rec);
    const wanted = path.join(dir, fileName);
    // Already right where it should be (possibly as …_2.mp4).
    if (path.dirname(path.resolve(rec.localPath)) === path.resolve(dir) && path.basename(rec.localPath).replace(/_\d+\.mp4$/, '.mp4') === fileName) return;
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      const dest = this._uniquePath(dir, fileName, rec.localPath);
      if (path.resolve(dest) !== path.resolve(rec.localPath)) await moveFile(rec.localPath, dest);
      rec.localPath = dest;
      rec.relPath = path.relative(m.ballRoot, dest);
      rec.fileName = path.basename(dest);
      this._write(m, rec);
      this.opts.log(`🏷️  [ball archive] re-filed → ${rec.relPath}`);
    } catch (err) {
      this.opts.log(`⚠️  [ball archive] could not move ${rec.localPath} → ${wanted}: ${err.message} (the file is safe where it is)`);
    }
  }

  // -------------------------------------------------- search / status
  search(q) {
    q = q || {};
    const mid = safeId(q.matchId);
    const stores = mid ? [this._match(mid, null)].filter(Boolean) : [...this.matches.values()];
    const want = (v, x) => v === undefined || v === null || v === '' || String(v) === String(x);
    let out = [];
    for (const m of stores) {
      for (const r of this._withSeq([...m.records.values()])) {
        if (!want(q.strikerId, r.strikerId) || !want(q.bowlerId, r.bowlerId) || !want(q.innings, r.innings)
          || !want(q.over, r.overNumber) || !want(q.ball, r.ballNumber) || !want(q.status, r.status) || !want(q.deliveryId, r.deliveryId)) continue;
        if (q.playerId && !(r.playerIds || []).includes(String(q.playerId))) continue;
        if (q.batsman && !String(r.strikerName || '').toLowerCase().includes(String(q.batsman).toLowerCase())) continue;
        if (q.bowler && !String(r.bowlerName || '').toLowerCase().includes(String(q.bowler).toLowerCase())) continue;
        if (!q.includeUndone && r.undone && q.undone !== 'true') continue;
        out.push({ ...r, statusText: STATUS_TEXT[r.status] || r.status });
      }
    }
    out.sort((a, b) => (a.t0 || 0) - (b.t0 || 0));
    const limit = Math.min(Number(q.limit) || 1000, 5000);
    return out.slice(-limit);
  }

  status(matchId) {
    const mid = safeId(matchId) || (this.state.matches[0] && this.state.matches[0].matchId) || null;
    const m = mid ? this._match(mid, null) : null;
    const recs = m ? [...m.records.values()] : [];
    const count = (s) => recs.filter((r) => r.status === s && !r.undone).length;
    if (!this.disk.checkedAt || this.opts.now() - this.disk.checkedAt > 30000) this.checkDisk();
    return {
      enabled: !!this.opts.enabled,
      root: this.rootDir(),
      matchId: mid,
      folder: m ? m.ballRoot : null,
      index: m ? m.indexFile : null,
      csv: m ? m.csvFile : null,
      deliveries: recs.filter((r) => !r.undone).length,
      saved: count('SAVED'),
      waiting: count('WAITING') + count('CUTTING') + count('CUT_RETRY'),
      retrying: count('CUT_RETRY'),
      failed: count('FAILED'),
      noFootage: count('NO_FOOTAGE'),
      missing: count('MISSING'),
      unassigned: recs.filter((r) => r.unassigned && !r.undone).length,
      undone: recs.filter((r) => r.undone).length,
      batsmen: m ? Object.values(m.players.teams).reduce((a, t) => a + Object.keys(t).length, 0) : 0,
      queue: this.queue.length + this.running,
      lastSaved: this.lastSaved,
      lastError: (recs.filter((r) => !r.undone && ((r.error && OPEN_STATES.has(r.status)) || r.status === 'FAILED')).sort((a, b) => b.updatedAt - a.updatedAt)[0] || {}).error || null,
      clipWindow: { beforeSeconds: this.opts.preRollSec, afterSeconds: this.opts.postRollSec },
      disk: this.disk,
    };
  }

  // -------------------------------------------------- restart recovery
  // Every delivery that was not saved yet carries on; a file that is
  // already on disk is adopted, never cut again.
  resume() {
    let resumed = 0, adopted = 0, missing = 0;
    for (const { matchId } of this.state.matches.slice(0, 10)) {
      const m = this._match(matchId, null);
      if (!m) continue;
      // Nothing is being cut yet: anything in _work is a leftover of a cut
      // that a restart interrupted (the delivery is cut again below).
      try { for (const n of fs.readdirSync(m.workDir)) fs.unlink(path.join(m.workDir, n), () => {}); } catch (_) { /* no work dir */ }
      for (const rec of m.records.values()) {
        if (OPEN_STATES.has(rec.status)) {
          const part = path.join(m.workDir, `${rec.archiveId}.part.mp4`);
          fs.unlink(part, () => {});
          if (rec.localPath && fs.existsSync(rec.localPath)) { rec.status = 'SAVED'; this._write(m, rec); adopted++; continue; }
          rec.status = 'WAITING';
          rec.cutAttempts = Math.min(rec.cutAttempts || 0, this.opts.maxAttempts - 1);
          this._write(m, rec);
          this._schedule(rec);
          resumed++;
        } else if (rec.status === 'SAVED' && rec.localPath && !fs.existsSync(rec.localPath)) {
          rec.status = 'MISSING';
          rec.error = 'the saved file is no longer on disk (deleted or moved by hand)';
          this._write(m, rec);
          missing++;
        }
      }
    }
    if (resumed || adopted || missing) this.opts.log(`🔄 [ball archive] resumed ${resumed} deliver${resumed === 1 ? 'y' : 'ies'} still to save${adopted ? `, ${adopted} already saved (not cut again)` : ''}${missing ? `, ${missing} saved file(s) no longer on disk` : ''}`);
    return { resumed, adopted, missing };
  }

  stop() {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const m of this.matches.values()) { if (m.csvTimer) { clearTimeout(m.csvTimer); m.csvTimer = null; this._writeCsv(m); } }
  }
}

// ----------------------------------------------------------------
// ✂️ The ffmpeg arguments for one archive cut, shared by both engines.
// copy: no re-encode — the clip starts at the keyframe at/just before
// the window (≤ one GOP, ~2 s, earlier) and plays from 0 in every player.
// ----------------------------------------------------------------
function copyCutArgs({ input, seekSec, durationSec, outFile }) {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-ss', Math.max(0, seekSec).toFixed(3), '-i', input, '-t', Math.max(0.5, durationSec).toFixed(3),
    '-map', '0:v:0', '-map', '0:a:0?',
    '-c', 'copy', '-avoid_negative_ts', 'make_zero',
    '-movflags', '+faststart', '-f', 'mp4',
    outFile,
  ];
}

module.exports = {
  BallArchive,
  safeName,
  overNumber,
  ballNumber,
  deliveryTag,
  deliveryType,
  inningsPrefix,
  overFolderName,
  archiveFileName,
  matchFolderSegments,
  teamFolderName,
  isUnassigned,
  deliveryFields,
  copyCutArgs,
  STATUS_TEXT,
};
