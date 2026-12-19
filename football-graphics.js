/* ================================================================
   ⚽ FOOTBALL BROADCAST GRAPHICS — what is on air, the match clock,
   formations and pitch geometry. Pure functions: no database, no socket
   and no clock of their own (`now` is always passed in).

   The server (football-graphics-server.js) is the one authority: it keeps
   this state on the match and runs the timers (a timed graphic ending,
   the line-up's auto-advance). The overlay and the panel load this same
   file for the scene list, the labels, the timing and the clock maths,
   so all three always agree.

   ONE on-air state per match:
     { seq, sb, gfx }
       sb  = the live scoreboard: { layout: 'large' | 'compact' | null, replay }
             one scoreboard, two sizes — 'large' (the match introduction
             board at the bottom) morphs into 'compact' (the corner bug)
             and back; it is never two boards.
       gfx = the one standalone graphic on air, or null:
             { id, scene, data, rev, replay, startedAt, readyAt,
               durationSec, expiresAt, reqId }
   A graphic that covers the screen ('full': the line-up) sends the
   scoreboard off while it is up; a lower graphic (set pieces) only sends
   the LARGE board off — the corner bug stays. The scoreboard comes back
   by itself when the graphic ends, with the score as it is then.
   ================================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FootballGraphics = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SB_OUT_MS = 650;       // the scoreboard leaves before a graphic that covers it comes in
  var GFX_OUT_MS = 800;      // a graphic leaves before the next one comes in
  var MAX_SEC = 900;         // the longest finite time on screen
  var AUTO_MIN = 3, AUTO_MAX = 60;

  // cover: what of the scoreboard steps aside while it is up. def: seconds on
  // screen when nobody says (null = until hidden). enterMs: how long its
  // entrance takes — the overlay's choreography fits inside it.
  var SCENES = {
    intro: { label: 'Match introduction', cover: 'full', enterMs: 3100, exitMs: 1200, def: 15 },
    lineup: { label: 'Team line-up', cover: 'full', enterMs: 2200, exitMs: 1400, def: null },
    corner: { label: 'Corner kick', cover: 'lower', enterMs: 1700, exitMs: 750, def: 10 },
    freekick: { label: 'Free kick', cover: 'lower', enterMs: 1900, exitMs: 750, def: 12 },
    handball: { label: 'Handball', cover: 'lower', enterMs: 1600, exitMs: 750, def: 10 },
    penalty: { label: 'Penalty kick', cover: 'lower', enterMs: 2000, exitMs: 850, def: null }
  };
  var ORDER = ['intro', 'lineup', 'corner', 'freekick', 'handball', 'penalty'];
  // what the match introduction hands over to when it ends
  var INTRO_THEN = { none: 'Nothing', large: 'The large scoreboard', compact: 'The corner scorebug' };
  // how long its staged entrance takes: a share of its standard length
  var INTRO_PACE = { quick: 0.7, standard: 1, slow: 1.35 };
  // how long a graphic's entrance takes with this data (ms)
  function enterMsOf(scene, data) {
    var s = SCENES[scene];
    if (!s) return 0;
    return scene === 'intro' ? Math.round(s.enterMs * (INTRO_PACE[data && data.pace] || 1)) : s.enterMs;
  }
  var LAYOUTS = { large: 'Large scoreboard', compact: 'Corner scorebug' };

  /* ---------------------------------------------------------- helpers */
  function str(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max || 120); }
  function hex(v, d) { var s = String(v || '').trim(); return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : d; }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function idOk(v) { return typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(v); }
  function pid(v) { return idOk(v) ? v : null; }
  function team(v) { return v === 'A' || v === 'B' ? v : null; }
  function other(t) { return t === 'A' ? 'B' : 'A'; }
  function pick(v, list, d) { return list.indexOf(v) >= 0 ? v : d; }
  // seconds on screen: 1…MAX_SEC, or null = until hidden; undefined = not a valid answer
  function parseDuration(v) {
    if (v === null || v === 'hold' || v === 0 || v === '0') return null;
    var n = Math.round(Number(v));
    return isFinite(n) && n >= 1 && n <= MAX_SEC ? n : undefined;
  }
  var BAD_TIME = 'Time on screen must be 1–' + MAX_SEC + ' seconds, or Hold';
  function shallowEq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

  /* ---------------------------------------------------------- the pitch (metres, IFAB Law 1) */
  var PITCH = {
    length: 105, width: 68,             // FIFA's recommended size for international matches
    goalWidth: 7.32, goalDepth: 2,
    goalArea: { depth: 5.5, width: 18.32 },
    penaltyArea: { depth: 16.5, width: 40.32 },
    penaltyMark: 11, arcRadius: 9.15, centreRadius: 9.15, cornerRadius: 1,
    wallDistance: 9.15                    // defenders at least 9.15 m (10 yd) from the ball
  };

  /* ---------------------------------------------------------- formations
     Each formation is its lines from the goalkeeper forward, each line
     left to right as the team attacks UP the screen. x: 0 (left touchline)
     … 100 (right touchline), in per cent of the width; y: metres from the
     team's own goal line on the 105 m pitch (halfway is 52.5). The list
     order (and the line-up graphic's player list) follows the lines. */
  function L() { return Array.prototype.slice.call(arguments); }
  var GK = ['GK', 50, 6];
  var BACK4 = [['LB', 13, 29], ['CB', 37, 24], ['CB', 63, 24], ['RB', 87, 29]];
  var BACK3 = [['CB', 27, 25], ['CB', 50, 22], ['CB', 73, 25]];
  var BACK5 = [['LWB', 9, 34], ['CB', 30, 25], ['CB', 50, 22], ['CB', 70, 25], ['RWB', 91, 34]];
  var FORMATIONS = {
    '4-3-3': L([GK], BACK4, [['CM', 26, 52], ['CM', 50, 46], ['CM', 74, 52]], [['LW', 17, 78], ['ST', 50, 85], ['RW', 83, 78]]),
    '4-1-2-3': L([GK], BACK4, [['DM', 50, 41]], [['CM', 31, 56], ['CM', 69, 56]], [['LW', 16, 79], ['ST', 50, 86], ['RW', 84, 79]]),
    '4-4-2': L([GK], BACK4, [['LM', 13, 55], ['CM', 37, 50], ['CM', 63, 50], ['RM', 87, 55]], [['ST', 37, 82], ['ST', 63, 82]]),
    '4-2-3-1': L([GK], BACK4, [['DM', 36, 43], ['DM', 64, 43]], [['LW', 16, 66], ['AM', 50, 63], ['RW', 84, 66]], [['ST', 50, 85]]),
    '4-1-4-1': L([GK], BACK4, [['DM', 50, 40]], [['LM', 13, 59], ['CM', 37, 55], ['CM', 63, 55], ['RM', 87, 59]], [['ST', 50, 84]]),
    '4-4-1-1': L([GK], BACK4, [['LM', 13, 52], ['CM', 37, 48], ['CM', 63, 48], ['RM', 87, 52]], [['SS', 50, 68]], [['ST', 50, 85]]),
    '4-3-1-2': L([GK], BACK4, [['CM', 27, 51], ['DM', 50, 43], ['CM', 73, 51]], [['AM', 50, 65]], [['ST', 37, 83], ['ST', 63, 83]]),
    '4-5-1': L([GK], BACK4, [['LM', 11, 56], ['CM', 31, 52], ['CM', 50, 47], ['CM', 69, 52], ['RM', 89, 56]], [['ST', 50, 84]]),
    '3-5-2': L([GK], BACK3, [['LWB', 10, 54], ['CM', 31, 51], ['DM', 50, 42], ['CM', 69, 51], ['RWB', 90, 54]], [['ST', 37, 82], ['ST', 63, 82]]),
    '3-4-3': L([GK], BACK3, [['LM', 11, 54], ['CM', 37, 49], ['CM', 63, 49], ['RM', 89, 54]], [['LW', 19, 79], ['ST', 50, 85], ['RW', 81, 79]]),
    '3-4-2-1': L([GK], BACK3, [['LWB', 11, 51], ['CM', 37, 46], ['CM', 63, 46], ['RWB', 89, 51]], [['AM', 33, 67], ['AM', 67, 67]], [['ST', 50, 85]]),
    '3-4-1-2': L([GK], BACK3, [['LWB', 11, 50], ['CM', 37, 46], ['CM', 63, 46], ['RWB', 89, 50]], [['AM', 50, 64]], [['ST', 37, 83], ['ST', 63, 83]]),
    '5-3-2': L([GK], BACK5, [['CM', 27, 52], ['CM', 50, 48], ['CM', 73, 52]], [['ST', 37, 81], ['ST', 63, 81]]),
    '5-4-1': L([GK], BACK5, [['LM', 13, 56], ['CM', 37, 52], ['CM', 63, 52], ['RM', 87, 56]], [['ST', 50, 83]])
  };
  var FORMATION_ORDER = Object.keys(FORMATIONS);
  // the eleven slots of a formation, in list order → [{ role, x, y, line }]
  function slotsOf(name) {
    var f = FORMATIONS[name] || FORMATIONS['4-3-3'];
    var out = [];
    f.forEach(function (line, li) { line.forEach(function (s) { out.push({ role: s[0], x: s[1], y: s[2], line: li }); }); });
    return out;
  }
  // a line-up's slots with the operator's own positions (a custom formation)
  function positionsOf(lineup) {
    var base = slotsOf(lineup && lineup.formation);
    var pos = (lineup && lineup.pos) || [];
    return base.map(function (s, i) {
      var p = pos[i];
      return p && isFinite(p.x) && isFinite(p.y) ? { role: s.role, x: clamp(+p.x, 2, 98), y: clamp(+p.y, 2, 98), line: s.line, custom: true } : s;
    });
  }
  // the label a line-up's formation goes on air with: the custom name, or the formation's
  function formationLabel(lineup) {
    var c = lineup && str(lineup.label, 16);
    return c || (lineup && FORMATIONS[lineup.formation] ? lineup.formation : '4-3-3');
  }

  var POSITIONS = {
    GK: 'Goalkeeper',
    RB: 'Right back', CB: 'Centre back', LB: 'Left back', RWB: 'Right wing-back', LWB: 'Left wing-back',
    DM: 'Defensive midfielder', CM: 'Central midfielder', AM: 'Attacking midfielder', RM: 'Right midfielder', LM: 'Left midfielder',
    RW: 'Right winger', LW: 'Left winger', SS: 'Second striker', CF: 'Centre forward', ST: 'Striker'
  };
  var POSITION_GROUPS = { GK: 'GK', RB: 'DF', CB: 'DF', LB: 'DF', RWB: 'DF', LWB: 'DF', DM: 'MF', CM: 'MF', AM: 'MF', RM: 'MF', LM: 'MF', RW: 'FW', LW: 'FW', SS: 'FW', CF: 'FW', ST: 'FW' };

  // A line-up as stored on the match: { formation, label, slots[11], pos[11], subs[], captainId, coach }
  function cleanLineup(l, validId) {
    l = l && typeof l === 'object' ? l : {};
    var ok = typeof validId === 'function' ? validId : function (v) { return !!pid(v); };
    var formation = FORMATIONS[l.formation] ? l.formation : '4-3-3';
    var slots = [], seen = {};
    for (var i = 0; i < 11; i++) {
      var v = Array.isArray(l.slots) ? l.slots[i] : null;
      if (v && ok(v) && !seen[v]) { seen[v] = 1; slots.push(v); } else slots.push(null);
    }
    var pos = [];
    for (var j = 0; j < 11; j++) {
      var p = Array.isArray(l.pos) ? l.pos[j] : null;
      pos.push(p && isFinite(+p.x) && isFinite(+p.y) ? { x: Math.round(clamp(+p.x, 2, 98) * 10) / 10, y: Math.round(clamp(+p.y, 2, 98) * 10) / 10 } : null);
    }
    var subs = [];
    (Array.isArray(l.subs) ? l.subs : []).forEach(function (v) { if (v && ok(v) && !seen[v] && subs.length < 23) { seen[v] = 1; subs.push(v); } });
    var cap = l.captainId && (slots.indexOf(l.captainId) >= 0 || subs.indexOf(l.captainId) >= 0) ? l.captainId : null;
    return { formation: formation, label: str(l.label, 16), slots: slots, pos: pos, subs: subs, captainId: cap, coach: str(l.coach, 60) };
  }
  // the players of a list, in order: the eleven by line, or the substitutes
  function orderOf(lineup, list) {
    if (!lineup) return [];
    if (list === 'subs') return (lineup.subs || []).slice();
    return (lineup.slots || []).filter(Boolean);
  }

  /* ---------------------------------------------------------- the match clock
     The clock counts the match's elapsed time the football way: the second
     half starts at 45:00, extra time at 90:00 and 105:00. Past a period's
     regulation end it shows the end (45:00) with the stoppage running beside
     it (+2:13) — or keeps counting (47:13) when 'split' is off. The added
     time the fourth official shows (+4) is the operator's to enter. */
  var PERIODS = {
    pre: { label: 'Pre-match', short: 'KO', play: false },
    '1H': { label: '1st half', short: '1H', play: true },
    HT: { label: 'Half-time', short: 'HT', play: false },
    '2H': { label: '2nd half', short: '2H', play: true },
    ETB: { label: 'Before extra time', short: 'ET', play: false },
    ET1: { label: 'Extra time · 1st half', short: 'ET1', play: true },
    ETHT: { label: 'Extra time · half-time', short: 'ET HT', play: false },
    ET2: { label: 'Extra time · 2nd half', short: 'ET2', play: true },
    PEN: { label: 'Penalty shoot-out', short: 'PENS', play: false },
    FT: { label: 'Full-time', short: 'FT', play: false }
  };
  var PERIOD_ORDER = ['pre', '1H', 'HT', '2H', 'ETB', 'ET1', 'ETHT', 'ET2', 'PEN', 'FT'];
  var HALVES = [45, 40, 35, 30, 25, 20, 15, 12, 10];
  var ET_HALVES = [15, 10, 5];
  function cleanClock(c) {
    c = c && typeof c === 'object' ? c : {};
    var half = HALVES.indexOf(+c.half) >= 0 ? +c.half : 45;
    var et = ET_HALVES.indexOf(+c.et) >= 0 ? +c.et : 15;
    return {
      period: PERIODS[c.period] ? c.period : 'pre',
      running: !!c.running,
      ms: Math.max(0, Math.round(num(c.ms, 0))),
      at: Math.round(num(c.at, 0)),
      half: half, et: et,
      added: clamp(Math.round(num(c.added, 0)), 0, 30),
      split: c.split !== false,
      rev: Math.round(num(c.rev, 0))
    };
  }
  // where a period's clock starts and where its regulation time ends (ms), or null
  function periodSpan(c, period) {
    var h = c.half * 60000, e = c.et * 60000;
    switch (period || c.period) {
      case '1H': return { start: 0, end: h };
      case '2H': return { start: h, end: 2 * h };
      case 'ET1': return { start: 2 * h, end: 2 * h + e };
      case 'ET2': return { start: 2 * h + e, end: 2 * h + 2 * e };
      default: return null;
    }
  }
  function clockMs(c, now) { c = cleanClock(c); return c.ms + (c.running ? Math.max(0, now - c.at) : 0); }
  function fmt(ms) {
    var s = Math.floor(Math.max(0, ms) / 1000);
    var m = Math.floor(s / 60);
    return (m < 10 ? '0' + m : String(m)) + ':' + ('0' + (s % 60)).slice(-2);
  }
  // what a clock shows at `now` → { ms, main, plus, added, period, label, short, running, play, minute }
  function clockView(c, now) {
    c = cleanClock(c);
    var ms = clockMs(c, now);
    var p = PERIODS[c.period];
    var span = periodSpan(c);
    var main = fmt(ms), plus = null;
    if (span && c.split && ms > span.end) { main = fmt(span.end); plus = '+' + fmt(ms - span.end).replace(/^0(\d:)/, '$1'); }
    // the minute a commentator says: 67', or 45+2'
    var minute;
    if (span && ms > span.end) minute = Math.round(span.end / 60000) + '+' + Math.max(1, Math.ceil((ms - span.end) / 60000)) + "'";
    else minute = Math.max(1, Math.ceil(ms / 60000)) + "'";
    return { ms: ms, main: main, plus: plus, added: span && c.added ? c.added : null, period: c.period, label: p.label, short: p.short, running: c.running, play: p.play, minute: minute, span: span };
  }
  // one command against the clock (pure) → the new clock
  function applyClock(c, cmd, now) {
    c = cleanClock(c);
    cmd = cmd && typeof cmd === 'object' ? cmd : {};
    var cur = clockMs(c, now);
    var n = Object.assign({}, c, { rev: c.rev + 1 });
    switch (cmd.op) {
      case 'start':
        if (c.running) return { ok: true, clock: null };
        n.running = true; n.ms = cur; n.at = now;
        // kick-off from the pre-match screen starts the first half
        if (c.period === 'pre') n.period = '1H';
        return { ok: true, clock: n };
      case 'pause':
        if (!c.running) return { ok: true, clock: null };
        n.running = false; n.ms = cur; n.at = now;
        return { ok: true, clock: n };
      case 'set': {
        var v = Math.round(num(cmd.ms, NaN));
        if (!isFinite(v) || v < 0 || v > 200 * 60000) return { ok: false, error: 'The clock must be between 00:00 and 200:00' };
        n.ms = v; n.at = now;
        return { ok: true, clock: n };
      }
      case 'adjust': {
        var d = Math.round(num(cmd.deltaMs, NaN));
        if (!isFinite(d) || Math.abs(d) > 30 * 60000) return { ok: false, error: 'Adjust by up to 30 minutes at a time' };
        n.ms = Math.max(0, cur + d); n.at = now;
        return { ok: true, clock: n };
      }
      case 'period': {
        if (!PERIODS[cmd.period]) return { ok: false, error: 'Unknown period' };
        n.period = cmd.period; n.added = 0; n.at = now;
        var sp = periodSpan(n, cmd.period);
        if (sp) { n.ms = sp.start; n.running = false; }                     // the operator starts the clock at the kick-off
        else { n.running = false; n.ms = cur; }                              // a break: the clock stops where the whistle blew
        if (cmd.period === 'pre') n.ms = 0;
        return { ok: true, clock: n };
      }
      case 'added': {
        var a = Math.round(num(cmd.minutes, NaN));
        if (!isFinite(a) || a < 0 || a > 30) return { ok: false, error: 'Added time is 0–30 minutes' };
        n.added = a;
        return { ok: true, clock: n };
      }
      case 'config': {
        if (cmd.half != null) { if (HALVES.indexOf(+cmd.half) < 0) return { ok: false, error: 'Unsupported half length' }; n.half = +cmd.half; }
        if (cmd.et != null) { if (ET_HALVES.indexOf(+cmd.et) < 0) return { ok: false, error: 'Unsupported extra-time length' }; n.et = +cmd.et; }
        if (cmd.split != null) n.split = !!cmd.split;
        n.ms = cur; n.at = now;
        return { ok: true, clock: n };
      }
      case 'reset':
        return { ok: true, clock: Object.assign(cleanClock({ half: c.half, et: c.et, split: c.split }), { rev: c.rev + 1, at: now }) };
      default:
        return { ok: false, error: 'Unknown clock command' };
    }
  }
  // the period as the graphics print it, and the short code a stopped clock shows instead of its time
  var PERIOD_LABELS = { pre: 'KICK-OFF', '1H': '1ST HALF', HT: 'HALF-TIME', '2H': '2ND HALF', ETB: 'EXTRA TIME', ET1: 'EXTRA TIME 1', ETHT: 'ET HALF-TIME', ET2: 'EXTRA TIME 2', PEN: 'PENALTIES', FT: 'FULL-TIME' };
  var BREAK_CODES = { HT: 'HT', ETHT: 'HT', ETB: 'ET', PEN: 'PENS', FT: 'FT' };
  // ms until what a clock shows next changes (its next whole second), or null when it is stopped
  function clockNextChange(c, now) {
    c = cleanClock(c);
    if (!c.running) return null;
    var ms = clockMs(c, now);
    return 1000 - (ms % 1000);
  }

  /* ---------------------------------------------------------- the server's time, on this device
     Every screen draws the match clock from the server's clock state, so each
     needs the server's time. This device's wall clock (Date.now) cannot give
     it: it can be seconds or minutes out, and it can be STEPPED under a page
     that is running (Windows time sync, somebody setting the PC's time) — the
     match clock would jump with it. A time stamped on a pushed message says
     little too: its one-way delay is unknown (after a network stall, seconds).
     So the server's time is read from ROUND TRIPS only — this device's
     monotonic clock when the question left (t0) and when the answer came (t1),
     the server's time in between. The round trip with the least delay wins:
     its error is at most half of it (plus a small allowance for the two
     clocks drifting apart as it ages). The estimate lives on the monotonic
     clock (performance.now), so it never moves when the wall clock is changed
     and the match clock runs at this device's true rate — never faster, never
     slower, however often or seldom the page gets to draw.
       var st = new ServerTime();  st.add(t0, t1, serverMs);  st.now() → server ms */
  var SYNC_KEEP_MS = 15 * 60000, SYNC_KEEP_N = 24, SYNC_DRIFT = 1e-4;
  var monoNow = (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
    ? function () { return performance.now(); } : function () { return Date.now(); };
  function ServerTime(mono) {
    this.mono = mono || monoNow;
    this.samples = [];
    this.off = null;     // server ms − monotonic ms
    this.err = null;     // the error bound of the estimate in use (ms)
    this.rtt = null;
    this.n = 0;
  }
  // a round trip: t0, t1 on this.mono(); server = the server's Date.now() in between → true when the estimate moved
  ServerTime.prototype.add = function (t0, t1, server) {
    var rtt = t1 - t0, s = Number(server);
    if (!(rtt >= 0) || rtt > 60000 || !isFinite(s) || s <= 0) return false;
    this.n++;
    this.samples.push({ off: s - (t0 + rtt / 2), rtt: rtt, at: t1 });
    var from = t1 - SYNC_KEEP_MS;
    this.samples = this.samples.filter(function (x) { return x.at >= from; }).slice(-SYNC_KEEP_N);
    return this.choose(t1);
  };
  ServerTime.prototype.choose = function (now) {
    var best = null, bestErr = Infinity;
    this.samples.forEach(function (x) { var e = x.rtt / 2 + Math.max(0, now - x.at) * SYNC_DRIFT; if (e < bestErr) { bestErr = e; best = x; } });
    if (!best) return false;
    var moved = this.off == null || Math.abs(best.off - this.off) >= 1;
    this.off = best.off; this.err = Math.round(bestErr); this.rtt = Math.round(best.rtt);
    return moved;
  };
  // forget the round trips taken so far (this device slept, or its clock was set): the next one decides
  ServerTime.prototype.forget = function () { this.samples = []; };
  ServerTime.prototype.ready = function () { return this.off != null; };
  // the server's time now (ms since 1970), or NaN before the first round trip
  ServerTime.prototype.now = function () { return this.off == null ? NaN : this.mono() + this.off; };
  ServerTime.prototype.info = function () { return { ready: this.off != null, errMs: this.err, rttMs: this.rtt, samples: this.n }; };

  /* ---------------------------------------------------------- the score */
  function cleanScore(s) {
    s = s && typeof s === 'object' ? s : {};
    var g = function (v) { return clamp(Math.round(num(v, 0)), 0, 99); };
    var p = s.pens && typeof s.pens === 'object' ? s.pens : {};
    return { A: g(s.A), B: g(s.B), pens: { on: !!p.on, A: g(p.A), B: g(p.B) }, rev: Math.round(num(s.rev, 0)), last: s.last && team(s.last.team) ? { team: s.last.team, at: num(s.last.at, 0) } : null };
  }
  function applyScore(s, cmd, now) {
    s = cleanScore(s);
    cmd = cmd && typeof cmd === 'object' ? cmd : {};
    var n = JSON.parse(JSON.stringify(s));
    n.rev = s.rev + 1;
    if (cmd.op === 'goal') {
      var t = team(cmd.team), d = Math.round(num(cmd.delta, 1));
      if (!t || (d !== 1 && d !== -1)) return { ok: false, error: 'A goal is +1 or −1 for Home or Away' };
      if (s[t] + d < 0) return { ok: true, score: null };
      n[t] = s[t] + d;
      n.last = d > 0 ? { team: t, at: now } : n.last;
      return { ok: true, score: n };
    }
    if (cmd.op === 'set') {
      var a = Math.round(num(cmd.A, NaN)), b = Math.round(num(cmd.B, NaN));
      if (!(a >= 0 && a <= 99 && b >= 0 && b <= 99)) return { ok: false, error: 'Scores are 0–99' };
      n.A = a; n.B = b;
      return { ok: true, score: n };
    }
    if (cmd.op === 'pens') {
      if (cmd.on != null) n.pens.on = !!cmd.on;
      var pt = team(cmd.team);
      if (pt) {
        var pd = Math.round(num(cmd.delta, 1));
        if (pd !== 1 && pd !== -1) return { ok: false, error: 'A penalty is +1 or −1' };
        n.pens[pt] = clamp(s.pens[pt] + pd, 0, 99);
      }
      if (cmd.reset) { n.pens.A = 0; n.pens.B = 0; }
      return { ok: true, score: n };
    }
    return { ok: false, error: 'Unknown score command' };
  }

  /* ---------------------------------------------------------- team colours
     A team's colour on every graphic is the one read from its logo ('auto' —
     the panel reads it from the logo's own pixels when the logo goes up) or the
     one the operator picked ('manual'), which always wins. A team saved before
     colour modes existed keeps the colour it was given (manual). */
  function rgbOf(h) { h = hex(h, '#000000').slice(1); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; }
  function toHex(c) { return '#' + c.map(function (v) { var x = clamp(Math.round(v), 0, 255).toString(16); return x.length < 2 ? '0' + x : x; }).join(''); }
  function relLum(h) {
    var c = rgbOf(h).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function contrast(a, b) { var x = relLum(a), y = relLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  var INK_DARK = '#0b1017';
  // the readable ink on a colour: white or near-black, whichever contrasts more (WCAG)
  function inkFor(bg) { return contrast(bg, '#ffffff') >= contrast(bg, INK_DARK) ? '#ffffff' : INK_DARK; }
  function mix(a, b, t) { var x = rgbOf(a), y = rgbOf(b); return toHex([0, 1, 2].map(function (i) { return x[i] + (y[i] - x[i]) * t; })); }
  // a team's colours as stored → { primary (the one in use), manual, auto, mode, secondary, text, palette }
  function teamColors(c) {
    c = c && typeof c === 'object' ? c : {};
    var manual = hex(c.primary, '#1d4ed8');
    var auto = hex(c.auto, null);
    var mode = c.mode === 'auto' ? 'auto' : 'manual';
    var palette = (Array.isArray(c.palette) ? c.palette : []).map(function (x) { return hex(x, null); }).filter(Boolean).slice(0, 6);
    return { primary: mode === 'auto' && auto ? auto : manual, manual: manual, auto: auto, mode: mode, palette: palette,
      secondary: hex(c.secondary, '#ffffff'), text: hex(c.text, '#ffffff') };
  }
  // a logo's box: a colour ('#rrggbb', white by default), 'none' (see-through)
  // or 'outline' (no box: the logo in its own shape with a thin white line round it)
  /* The competition emblem: the default (the NFL's, built in, which builds itself in the intro), the
     operator's own upload, or none. A match that never chose keeps its upload if it has one, otherwise
     the default. */
  var DEFAULT_EMBLEM = { id: 'nfl', name: 'NFL', base: '/assets/football/nfl/', url: '/assets/football/nfl/nfl-logo.png?v=2', v: 2,
    meta: { w: 422, h: 171, trim: [0.0332, 0.1228, 0.9218, 0.7076], bg: null, alpha: true } };
  var EMBLEM_MODES = ['nfl', 'custom', 'none'];
  function emblemMode(comp) {
    comp = comp && typeof comp === 'object' ? comp : {};
    var m = comp.logoMode;
    if (m === 'none' || m === 'nfl') return m;
    return comp.logo ? 'custom' : 'nfl';
  }
  function logoBg(v) { return v === 'none' || v === 'outline' ? v : hex(v, '#ffffff'); }

  /* ---------------------------------------------------------- a logo's own pixels
     analyseLogo(px, w, h): the logo drawn small (RGBA bytes, row by row) →
       { trim: [x, y, w, h]  where the picture really is, as fractions — its
                             see-through margin cut away, or a plain light
                             margin that frames it all round (a crest on a
                             white JPEG; a flag's colour that runs to its
                             edges is the flag, and is kept),
         bg: '#rrggbb'|null  that plain colour (the picture's own background),
         alpha: true         when the picture has see-through parts,
         palette: [hex…]     its colours, the strongest brand colour first —
                             never the see-through parts or the plain
                             background; white, black and greys only when the
                             logo has nothing else,
         auto: hex|null      the colour for the team (palette[0]) }
     Only the margin is cut: the picture's own pixels are never changed. */
  function analyseLogo(px, w, h) {
    var n = w * h, i, k;
    if (!px || !w || !h || px.length < n * 4) return null;
    var at = function (x, y) { var o = (y * w + x) * 4; return [px[o], px[o + 1], px[o + 2], px[o + 3]]; };
    var corners = [at(0, 0), at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)];
    var near = function (a, b, tol) { return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) <= tol; };
    // a plain light background (a logo saved as a JPEG on white) is trimmed like
    // transparency — but only when it frames the whole picture: a flag or a badge
    // whose colour runs to the edges is the design itself, and stays whole
    var bg = null, c0 = corners[0];
    var light = c0[3] > 240 && Math.min(c0[0], c0[1], c0[2]) >= 222 && Math.max(c0[0], c0[1], c0[2]) - Math.min(c0[0], c0[1], c0[2]) <= 24;
    if (light && corners.every(function (c) { return c[3] > 240 && near(c, c0, 30); })) {
      var edge = 0, same = 0, xi, yi;
      var look = function (x, y) { var p = at(x, y); edge++; if (p[3] > 240 && near(p, c0, 42)) same++; };
      for (xi = 0; xi < w; xi++) { look(xi, 0); look(xi, h - 1); }
      for (yi = 1; yi < h - 1; yi++) { look(0, yi); look(w - 1, yi); }
      if (same >= edge * 0.96) bg = c0;
    }
    var alpha = false, x0 = w, y0 = h, x1 = -1, y1 = -1;
    var buckets = {};
    for (i = 0; i < n; i++) {
      var o = i * 4, a = px[o + 3];
      if (a < 250) alpha = true;
      if (a <= 24) continue;
      var r = px[o], g = px[o + 1], b = px[o + 2];
      if (bg && a > 240 && Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]) <= 42) continue;
      var x = i % w, y = (i - x) / w;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      k = (r >> 4) + ',' + (g >> 4) + ',' + (b >> 4);
      var bk = buckets[k] || (buckets[k] = { r: 0, g: 0, b: 0, w: 0 });
      var wt = a / 255;
      bk.r += r * wt; bk.g += g * wt; bk.b += b * wt; bk.w += wt;
    }
    if (x1 < 0) return { trim: [0, 0, 1, 1], bg: bg ? toHex(bg.slice(0, 3)) : null, alpha: alpha, palette: [], auto: null, rimLight: 0 };
    // how much of the logo's own edge (where it meets see-through) is white or near it:
    // a white line drawn round such a logo would merge with it (white lettering)
    var rim = 0, rimL = 0;
    if (alpha) {
      for (var ry = 0; ry < h; ry++) {
        for (var rx = 0; rx < w; rx++) {
          var ro = (ry * w + rx) * 4;
          if (px[ro + 3] <= 128) continue;
          var open = (rx > 0 && px[ro - 1] <= 128) || (rx < w - 1 && px[ro + 7] <= 128) || (ry > 0 && px[ro - w * 4 + 3] <= 128) || (ry < h - 1 && px[ro + w * 4 + 3] <= 128);
          if (!open) continue;
          rim++;
          if (Math.min(px[ro], px[ro + 1], px[ro + 2]) >= 196) rimL++;
        }
      }
    }
    var rimLight = rim ? Math.round(rimL / rim * 1000) / 1000 : 0;
    var pad = 1;
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
    var cand = Object.keys(buckets).map(function (key) {
      var bk = buckets[key], c = [bk.r / bk.w, bk.g / bk.w, bk.b / bk.w];
      var mx = Math.max(c[0], c[1], c[2]) / 255, mn = Math.min(c[0], c[1], c[2]) / 255, l = (mx + mn) / 2;
      var s = mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * l - 1));
      var plain = s < 0.18 || l > 0.93 || l < 0.07;
      return { c: c, n: bk.w, plain: plain, score: bk.w * (plain ? 0.12 : 0.3 + s) };
    }).sort(function (p, q) { return q.score - p.score; });
    var total = cand.reduce(function (t, p) { return t + p.n; }, 0);
    var pal = [];
    cand.forEach(function (p) {
      if (pal.length >= 5 || p.n < total * 0.004) return;
      var dup = pal.some(function (q) { return Math.abs(q.c[0] - p.c[0]) + Math.abs(q.c[1] - p.c[1]) + Math.abs(q.c[2] - p.c[2]) < 72; });
      if (!dup) pal.push(p);
    });
    // brand colours first (the strongest), the plain ones after them
    pal.sort(function (p, q) { return (p.plain - q.plain) || (q.score - p.score); });
    var palette = pal.map(function (p) { return toHex(p.c); });
    return { trim: [x0 / w, y0 / h, (x1 - x0 + 1) / w, (y1 - y0 + 1) / h], bg: bg ? toHex(bg.slice(0, 3)) : null, alpha: alpha, palette: palette, auto: palette[0] || null, rimLight: rimLight };
  }

  /* A logo saved on its own ground — a plain colour or a soft shade that
     frames it all round (a screenshot, a logo cut from a poster) — can have
     that ground taken out, when the operator asks for it:
       removeGround(px, w, h) → { px: new RGBA bytes, removed: share } | null
     null when there is nothing to take out: the picture is already
     see-through at its edges, or its frame is not one smooth ground (a
     flag's stripes, a crest that runs off the edge — that is the design).
     The ground is followed in from the edges only, a small step at a time
     and never outside the colours the frame has, so a colour inside the
     logo that matches it stays. The logo's own edge is then un-blended from
     the ground beside it: no dark or light fringe is left. */
  var GROUND = { jump: 60, step: 26, slack: 36, min: 0.04, max: 0.96 };
  function removeGround(px, w, h) {
    var n = w * h, x, y, c, i, j;
    if (!px || !w || !h || px.length < n * 4 || w < 8 || h < 8) return null;
    var d = function (a, b) { a *= 4; b *= 4; return Math.abs(px[a] - px[b]) + Math.abs(px[a + 1] - px[b + 1]) + Math.abs(px[a + 2] - px[b + 2]); };
    // the frame, in order round the picture: one smooth ground has no jump anywhere along it
    var ring = [];
    for (x = 0; x < w; x++) ring.push(x);
    for (y = 1; y < h; y++) ring.push(y * w + w - 1);
    for (x = w - 2; x >= 0; x--) ring.push((h - 1) * w + x);
    for (y = h - 2; y >= 1; y--) ring.push(y * w);
    var lo = [255, 255, 255], hi = [0, 0, 0];
    for (i = 0; i < ring.length; i++) {
      var p = ring[i] * 4;
      if (px[p + 3] < 250) return null;
      for (c = 0; c < 3; c++) { if (px[p + c] < lo[c]) lo[c] = px[p + c]; if (px[p + c] > hi[c]) hi[c] = px[p + c]; }
      if (d(ring[i], ring[(i + 1) % ring.length]) > GROUND.jump) return null;
    }
    var m = GROUND.slack;
    var inGround = function (k) { k *= 4; for (var cc = 0; cc < 3; cc++) { if (px[k + cc] < lo[cc] - m || px[k + cc] > hi[cc] + m) return false; } return px[k + 3] >= 250; };
    // in from the edges, a small step at a time
    var mark = new Uint8Array(n), q = new Int32Array(n), qh = 0, qt = 0;
    for (i = 0; i < ring.length; i++) { if (!mark[ring[i]]) { mark[ring[i]] = 1; q[qt++] = ring[i]; } }
    while (qh < qt) {
      i = q[qh++]; x = i % w; y = (i - x) / w;
      var nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (var t = 0; t < 4; t++) {
        j = nb[t];
        if (j < 0 || mark[j] || d(i, j) > GROUND.step || !inGround(j)) continue;
        mark[j] = 1; q[qt++] = j;
      }
    }
    var removed = qt / n;
    if (removed < GROUND.min || removed > GROUND.max) return null;
    // a speck left alone in the ground (a stray pixel of the old picture) goes with it
    var speck = Math.max(4, Math.round(n * 0.00006)), seen = new Uint8Array(n), comp = [];
    for (i = 0; i < n; i++) {
      if (mark[i] || seen[i]) continue;
      comp.length = 0; seen[i] = 1; comp.push(i);
      for (var ci = 0; ci < comp.length; ci++) {   // the whole piece, however big, before its size is judged
        var e = comp[ci], ex = e % w, ey = (e - ex) / w;
        var en = [ex > 0 ? e - 1 : -1, ex < w - 1 ? e + 1 : -1, ey > 0 ? e - w : -1, ey < h - 1 ? e + w : -1];
        for (var et = 0; et < 4; et++) { j = en[et]; if (j >= 0 && !mark[j] && !seen[j]) { seen[j] = 1; comp.push(j); } }
      }
      if (comp.length <= speck) comp.forEach(function (sp) { mark[sp] = 1; });
    }
    var out = new Uint8ClampedArray(px.length);
    for (i = 0; i < px.length; i++) out[i] = px[i];
    for (i = 0; i < n; i++) if (mark[i]) out[i * 4 + 3] = 0;
    // the logo's edge: each pixel beside the ground is part logo, part ground — keep the logo part
    for (i = 0; i < n; i++) {
      if (mark[i]) continue;
      x = i % w; y = (i - x) / w;
      var g = [0, 0, 0], k = 0;
      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          if ((!dx && !dy) || x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h) continue;
          j = i + dy * w + dx;
          if (!mark[j]) continue;
          g[0] += px[j * 4]; g[1] += px[j * 4 + 1]; g[2] += px[j * 4 + 2]; k++;
        }
      }
      if (!k) continue;
      var o = i * 4, al = 0;
      for (c = 0; c < 3; c++) {
        var gc = g[c] / k, v = px[o + c];
        al = Math.max(al, v > gc ? (v - gc) / Math.max(1, 255 - gc) : (gc - v) / Math.max(1, gc));
      }
      al = clamp(al, 0, 1);
      if (al >= 0.98) continue;
      if (al < 0.04) { out[o + 3] = 0; continue; }
      for (c = 0; c < 3; c++) { var gc2 = g[c] / k; out[o + c] = clamp(Math.round(gc2 + (px[o + c] - gc2) / al), 0, 255); }
      out[o + 3] = Math.round(al * px[o + 3]);
    }
    return { px: out, removed: Math.round(removed * 1000) / 1000 };
  }
  function cleanLogoMeta(m) {
    if (!m || typeof m !== 'object') return null;
    var t = Array.isArray(m.trim) ? m.trim.map(function (v) { return clamp(num(v, 0), 0, 1); }) : [0, 0, 1, 1];
    if (t.length !== 4 || t[2] <= 0.02 || t[3] <= 0.02) t = [0, 0, 1, 1];
    var w = Math.round(num(m.w, 0)), h = Math.round(num(m.h, 0));
    return { w: clamp(w, 0, 10000), h: clamp(h, 0, 10000), trim: t.map(function (v) { return Math.round(v * 10000) / 10000; }), bg: hex(m.bg, null), alpha: !!m.alpha };
  }
  /* The size a logo is drawn at in a box (px): every logo gets the same
     visual weight, whatever its shape — a share `k` of the box's area, kept
     inside the box. A square crest fills most of a square box, a wide flag
     its width, a tall shield its height; never stretched (its own shape,
     `ar` = width / height), never cropped. */
  function logoFit(boxW, boxH, ar, k) {
    ar = ar > 0 && isFinite(ar) ? ar : 1;
    k = k || 0.66;
    var w = Math.sqrt(k * boxW * boxH * ar), h = w / ar;
    if (w > boxW) { w = boxW; h = w / ar; }
    if (h > boxH) { h = boxH; w = h * ar; }
    return { w: Math.round(w * 10) / 10, h: Math.round(h * 10) / 10 };
  }

  /* The Outline look (logo background 'outline'): the logo cut out in its own
     shape with a thin white line all round it, like a die-cut sticker, and a
     soft shadow under it — drawn ONCE into a new picture, never with a CSS
     filter (vMix's browser would redraw a filter on every frame).
       outlineLogo(img, trim, canvasOf) → { canvas, pad: [x, y] } | null
     img: the loaded logo; trim: where the logo really is in it (fractions);
     canvasOf(w, h): a new canvas. pad: how far the drawing reaches past the
     logo on each side, as a share of the logo's own width and height — the
     logo itself keeps exactly the size and place it has without the line.
     The panel and the graphics both draw it with this, so the preview is
     what goes on air. A see-through PNG gets the line along its own edge; a
     picture with no see-through parts (a flag) gets it round its rectangle. */
  var OUTLINE = { line: 0.026, blur: 0.03, drop: 0.014, pad: 0.1, work: [256, 512] };
  // a logo with no box round it (None, Outline) is fitted inside this share of its box's width and height
  var LOGO_ROOM = 0.86;
  function outlineLogo(img, trim, canvasOf) {
    var nw = img && (img.naturalWidth || img.width), nh = img && (img.naturalHeight || img.height);
    if (!nw || !nh) return null;
    var t = Array.isArray(trim) && trim.length === 4 ? trim : [0, 0, 1, 1];
    var sx = t[0] * nw, sy = t[1] * nh, sw = Math.max(1, t[2] * nw), sh = Math.max(1, t[3] * nh);
    var big = Math.max(sw, sh), k = Math.min(OUTLINE.work[1] / big, Math.max(1, OUTLINE.work[0] / big));
    var cw = Math.max(1, Math.round(sw * k)), ch = Math.max(1, Math.round(sh * k)), M = Math.max(cw, ch);
    var P = Math.ceil(M * OUTLINE.pad), r = M * OUTLINE.line;
    var art = canvasOf(cw, ch), ag = art.getContext('2d');
    ag.imageSmoothingQuality = 'high';
    ag.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
    // the logo's silhouette in white, laid all round it at the line's width: the die-cut edge
    var sil = canvasOf(cw, ch), sg = sil.getContext('2d');
    sg.drawImage(art, 0, 0);
    sg.globalCompositeOperation = 'source-in';
    sg.fillStyle = '#ffffff';
    sg.fillRect(0, 0, cw, ch);
    var lay = canvasOf(cw + 2 * P, ch + 2 * P), g = lay.getContext('2d');
    for (var i = 0; i < 36; i++) {
      var a = i / 36 * Math.PI * 2;
      for (var j = 1; j <= 3; j++) g.drawImage(sil, P + Math.cos(a) * r * j / 3, P + Math.sin(a) * r * j / 3);
    }
    g.drawImage(art, P, P);
    var out = canvasOf(lay.width, lay.height), o = out.getContext('2d');
    o.shadowColor = 'rgba(0,0,0,0.45)';
    o.shadowBlur = M * OUTLINE.blur;
    o.shadowOffsetY = M * OUTLINE.drop;
    o.drawImage(lay, 0, 0);
    return { canvas: out, pad: [P / cw, P / ch] };
  }

  /* ---------------------------------------------------------- what each graphic may show */
  var DECISIONS = { dfk: 'Direct free kick', penalty: 'Penalty kick' };
  var CARDS = { none: 'No card', yellow: 'Yellow card', red: 'Red card' };
  var VAR = { none: 'No VAR', check: 'VAR check', review: 'On-field review', confirmed: 'Decision confirmed', overturned: 'Decision overturned' };
  var OUTCOMES = { goal: 'Goal', saved: 'Saved', missed: 'Missed', post: 'Hit the post', bar: 'Hit the bar' };
  var FK_KINDS = { direct: 'Direct free kick', indirect: 'Indirect free kick' };
  var CORNER_TARGETS = { near: 'Near post', central: 'Six-yard box', far: 'Far post', spot: 'Penalty spot', edge: 'Edge of the box', short: 'Short corner' };
  var FK_TARGETS = { tl: 'Top left corner', tr: 'Top right corner', bl: 'Bottom left corner', br: 'Bottom right corner', far: 'Far post cross', near: 'Near post cross', box: 'Into the box' };
  var MEDIA = { auto: 'Video, else photo', photo: 'Photo', video: 'Video', none: 'No picture' };

  // a point on the attacking half: x 0…68 across (left touchline), y 0…52.5 from the goal line
  function spot(p) {
    if (!p || typeof p !== 'object') return null;
    var x = num(p.x, NaN), y = num(p.y, NaN);
    if (!isFinite(x) || !isFinite(y)) return null;
    return { x: Math.round(clamp(x, 0, PITCH.width) * 10) / 10, y: Math.round(clamp(y, 0, PITCH.length / 2) * 10) / 10 };
  }
  function markers(list) {
    var out = [];
    (Array.isArray(list) ? list : []).slice(0, 12).forEach(function (m) {
      var s = spot(m);
      if (s) out.push({ x: s.x, y: s.y, side: m && m.side === 'def' ? 'def' : 'att', n: str(m && m.n, 3).replace(/[^0-9]/g, '') });
    });
    return out;
  }
  function timeLabel(v) { return str(v, 9); }
  function cleanData(scene, d) {
    d = d && typeof d === 'object' ? d : {};
    var t = team(d.team) || 'A';
    if (scene === 'lineup') {
      var auto = d.auto && typeof d.auto === 'object' ? d.auto : {};
      var v = d.video && typeof d.video === 'object' ? d.video : {};
      return {
        team: t, view: d.view === 'formation' ? 'formation' : 'intro', list: d.list === 'subs' ? 'subs' : 'xi',
        playerId: pid(d.playerId),
        auto: { on: !!auto.on, every: clamp(Math.round(num(auto.every, 8)), AUTO_MIN, AUTO_MAX), at: Math.round(num(auto.at, 0)) },
        video: { state: v.state === 'pause' ? 'pause' : 'play', nonce: Math.round(num(v.nonce, 0)), sound: !!v.sound, loop: v.loop !== false }
      };
    }
    if (scene === 'corner') {
      return { team: t, takerId: pid(d.takerId), side: d.side === 'R' ? 'R' : 'L', targetId: pid(d.targetId), target: CORNER_TARGETS[d.target] ? d.target : null,
        trajectory: !!d.trajectory, markers: markers(d.markers), time: timeLabel(d.time), media: MEDIA[d.media] ? d.media : 'auto' };
    }
    if (scene === 'freekick') {
      var zone = pick(d.zone, ['L', 'C', 'R'], 'C');
      var ball = spot(d.ball) || zoneSpot(zone, d.distance);
      return { team: t, takerId: pid(d.takerId), kind: d.kind === 'indirect' ? 'indirect' : 'direct', zone: zone, ball: ball,
        distance: d.distance != null && d.distance !== '' ? clamp(Math.round(num(d.distance, 0)), 0, 60) : null,
        wall: clamp(Math.round(num(d.wall, 0)), 0, 7), targetId: pid(d.targetId), target: FK_TARGETS[d.target] ? d.target : null,
        trajectory: !!d.trajectory, markers: markers(d.markers), time: timeLabel(d.time), media: MEDIA[d.media] ? d.media : 'auto' };
    }
    if (scene === 'handball') {
      return { team: t, playerId: pid(d.playerId), time: timeLabel(d.time), decision: DECISIONS[d.decision] ? d.decision : 'dfk',
        card: CARDS[d.card] ? d.card : 'none', var: VAR[d['var']] ? d['var'] : 'none', media: MEDIA[d.media] ? d.media : 'auto' };
    }
    if (scene === 'penalty') {
      return { team: t, takerId: pid(d.takerId), keeperId: pid(d.keeperId), time: timeLabel(d.time),
        outcome: OUTCOMES[d.outcome] ? d.outcome : null, media: MEDIA[d.media] ? d.media : 'auto' };
    }
    if (scene === 'intro') {
      // what it shows (teams, competition, venue, date, kick-off) is the match's own
      // data, read when it is drawn; here only what happens when it ends
      return { then: INTRO_THEN[d.then] ? d.then : 'none', pace: INTRO_PACE[d.pace] ? d.pace : 'standard' };
    }
    return {};
  }
  // a free kick's quick placement: left / centre / right, at a distance from goal (metres)
  function zoneSpot(zone, dist) {
    var dd = clamp(num(dist, 22) || 22, 12, 45);
    var x = zone === 'L' ? 18 : zone === 'R' ? 50 : 34;
    var dx = x - 34;
    var y = Math.sqrt(Math.max(0, dd * dd - dx * dx));
    return { x: x, y: Math.round(clamp(y, 6, 45) * 10) / 10 };
  }
  // the straight-line distance from a ball spot to the middle of the goal (metres)
  function distanceToGoal(p) { if (!p) return null; var dx = p.x - PITCH.width / 2; return Math.round(Math.sqrt(dx * dx + p.y * p.y)); }

  /* ---------------------------------------------------------- the on-air state */
  function idle(seq) { return { seq: seq || 0, sb: { layout: null, replay: 0 }, gfx: null }; }
  function cleanAir(a) {
    a = a && typeof a === 'object' ? a : {};
    var sb = a.sb && typeof a.sb === 'object' ? a.sb : {};
    return { seq: Math.round(num(a.seq, 0)), sb: { layout: LAYOUTS[sb.layout] ? sb.layout : null, replay: Math.round(num(sb.replay, 0)) }, gfx: a.gfx && SCENES[a.gfx.scene] ? a.gfx : null, at: num(a.at, 0) };
  }
  // the scoreboard layout an output shows now — null when none (hidden, or a graphic covers it)
  function sbShown(air) {
    air = cleanAir(air);
    var lay = air.sb.layout;
    if (!lay || !air.gfx) return lay;
    var cover = SCENES[air.gfx.scene].cover;
    if (cover === 'full') return null;
    if (cover === 'lower' && lay === 'large') return null;
    return lay;
  }
  // does a graphic of this scene send a scoreboard of this layout off?
  function covers(scene, layout) { var s = SCENES[scene]; return !!(s && layout && (s.cover === 'full' || (s.cover === 'lower' && layout === 'large'))); }
  // how long a graphic takes to leave (its own exit, or the general figure)
  function outMs(scene) { var s = SCENES[scene]; return (s && s.exitMs) || GFX_OUT_MS; }

  // the line-up's auto-advance: when the next player is due (server time), or null
  function autoDueAt(g) {
    if (!g || g.scene !== 'lineup' || !g.data || !g.data.auto || !g.data.auto.on) return null;
    return Math.max(g.data.auto.at || 0, g.readyAt || 0) + g.data.auto.every * 1000;
  }
  // when this state next needs the server (a graphic expiring, a player advancing) → ms or null
  function nextDueAt(air) {
    var g = air && air.gfx;
    if (!g) return null;
    var t = [g.expiresAt, autoDueAt(g)].filter(function (x) { return x != null; });
    return t.length ? Math.min.apply(null, t) : null;
  }

  /* One command against the state on air (pure: `cur` is never changed).
       { action: 'sb-show', layout }   the scoreboard on air in that size (from the other size: the morph)
       { action: 'sb-hide' }           the scoreboard off air
       { action: 'sb-replay' }         its entrance again
       { action: 'take', scene, data, durationSec?, reqId? }   a graphic on air (replaces any)
       { action: 'update', id?, data } the graphic on air changes in place (no new entrance)
       { action: 'replay', id? }       the graphic's entrance again
       { action: 'stop', id? }         the graphic off — the scoreboard returns as it was
       { action: 'duration', id?, durationSec }
       { action: 'clear' }             everything off: the graphic and the scoreboard
     ctx: { nextSeq(), check(scene, data) → { error } | { data }, order(team, list) → [playerId] }
     → { ok, next (the new state, or null: nothing changes), error, stale, same } */
  function applyCommand(cur, cmd, ctx, now) {
    cur = cleanAir(cur);
    cmd = cmd && typeof cmd === 'object' ? cmd : {};
    ctx = ctx || {};
    var seq = function () { return ctx.nextSeq ? ctx.nextSeq() : cur.seq + 1; };
    var on = cur.gfx;
    var aimed = function () { return on && (!cmd.id || cmd.id === on.id); };
    var withSeq = function (o, reason) { return Object.assign({}, cur, o, { seq: seq(), at: now, reason: reason }); };
    var a = cmd.action;

    if (a === 'sb-show') {
      var lay = LAYOUTS[cmd.layout] ? cmd.layout : null;
      if (!lay) return { ok: false, next: null, error: 'Choose the large scoreboard or the corner scorebug' };
      if (cur.sb.layout === lay && !(on && covers(on.scene, lay))) return { ok: true, next: null, same: true };
      // "show the scoreboard" means now: a graphic that would hide it gives the screen back
      var gfx = on && covers(on.scene, lay) ? null : on;
      return { ok: true, next: withSeq({ sb: { layout: lay, replay: cur.sb.replay }, gfx: gfx, endedId: gfx ? null : on ? on.id : null }, 'sb-show') };
    }
    if (a === 'sb-hide') {
      if (!cur.sb.layout) return { ok: true, next: null, same: true };
      return { ok: true, next: withSeq({ sb: { layout: null, replay: cur.sb.replay } }, 'sb-hide') };
    }
    if (a === 'sb-replay') {
      if (!cur.sb.layout) return { ok: false, next: null, error: 'The scoreboard is not on air' };
      return { ok: true, next: withSeq({ sb: { layout: cur.sb.layout, replay: cur.sb.replay + 1 } }, 'sb-replay') };
    }
    if (a === 'take') {
      var def = SCENES[cmd.scene];
      if (!def) return { ok: false, next: null, error: 'Unknown graphic' };
      var reqId = str(cmd.reqId, 64) || null;
      if (on && reqId && on.reqId === reqId) return { ok: true, next: null, same: true };   // the same press, retried
      var data = cleanData(cmd.scene, cmd.data);
      var chk = ctx.check ? ctx.check(cmd.scene, data) : null;
      if (chk && chk.error) return { ok: false, next: null, error: chk.error };
      if (chk && chk.data) data = chk.data;
      var dur = cmd.durationSec === undefined ? def.def : parseDuration(cmd.durationSec);
      if (dur === undefined) return { ok: false, next: null, error: BAD_TIME };
      // the same graphic pressed again while it is up stays up — no second entrance
      if (on && on.scene === cmd.scene && shallowEq(stripRuntime(on.data), stripRuntime(data)) && on.durationSec === dur) return { ok: true, next: null, same: true };
      var s = seq();
      var sbOut = cur.sb.layout && covers(cmd.scene, cur.sb.layout) && !(on && covers(on.scene, cur.sb.layout));
      var g = {
        id: 'g' + s.toString(36), scene: cmd.scene, data: data, rev: 1, replay: 0, startedAt: now,
        readyAt: now + (on ? outMs(on.scene) : 0) + (sbOut ? SB_OUT_MS : 0) + enterMsOf(cmd.scene, data),
        durationSec: dur, expiresAt: null, reqId: reqId
      };
      if (dur != null) g.expiresAt = g.readyAt + dur * 1000;
      if (cmd.scene === 'lineup' && g.data.auto.on) g.data.auto.at = g.readyAt;
      var nx = Object.assign({}, cur, { seq: s, at: now, gfx: g, reason: 'take', endedId: on ? on.id : null });
      // the match introduction can hand over to the scoreboard: it is set now and
      // stays behind the introduction (which covers it) until that ends
      if (cmd.scene === 'intro' && g.data.then !== 'none') nx.sb = { layout: g.data.then, replay: cur.sb.replay };
      return { ok: true, next: nx };
    }
    if (a === 'update') {
      if (!aimed()) return { ok: false, next: null, stale: true, error: 'That graphic is not on air' };
      var merged = Object.assign({}, on.data, cmd.data && typeof cmd.data === 'object' ? cmd.data : {});
      // one line-up graphic stays one line-up graphic: its team, view, player and video change in place
      if (on.scene === 'lineup' && cmd.data) {
        if (cmd.data.auto) merged.auto = Object.assign({}, on.data.auto, cmd.data.auto);
        if (cmd.data.video) merged.video = Object.assign({}, on.data.video, cmd.data.video);
      }
      var nd = cleanData(on.scene, merged);
      var chk2 = ctx.check ? ctx.check(on.scene, nd) : null;
      if (chk2 && chk2.error) return { ok: false, next: null, error: chk2.error };
      if (chk2 && chk2.data) nd = chk2.data;
      if (on.scene === 'lineup') {
        // a new player (picked by hand) or auto switched on: the next one comes a full turn later
        var picked = nd.playerId !== on.data.playerId || nd.team !== on.data.team || nd.list !== on.data.list;
        if ((nd.auto.on && !on.data.auto.on) || (nd.auto.on && picked)) nd.auto.at = Math.max(now, on.readyAt || 0);
        if (!nd.auto.on) nd.auto.at = 0;
        // a video command is a new nonce, so pressing Replay twice replays twice
        if (cmd.data && cmd.data.video && cmd.data.video.nonce === 'next') nd.video.nonce = (on.data.video.nonce || 0) + 1;
      }
      if (shallowEq(nd, on.data)) return { ok: true, next: null, same: true };
      return { ok: true, next: withSeq({ gfx: Object.assign({}, on, { data: nd, rev: (on.rev || 1) + 1 }) }, 'update') };
    }
    if (a === 'replay') {
      if (!aimed()) return { ok: false, next: null, stale: true, error: 'That graphic is not on air' };
      var g2 = Object.assign({}, on, { replay: (on.replay || 0) + 1, readyAt: now + outMs(on.scene) + enterMsOf(on.scene, on.data) });
      if (g2.durationSec != null) g2.expiresAt = g2.readyAt + g2.durationSec * 1000;
      return { ok: true, next: withSeq({ gfx: g2 }, 'replay') };
    }
    if (a === 'stop') {
      if (!on) return { ok: true, next: null, same: true };
      if (!aimed()) return { ok: false, next: null, stale: true, error: 'Another graphic is on air now' };
      return { ok: true, next: withSeq({ gfx: null, endedId: on.id }, str(cmd.reason, 24) || 'stop') };
    }
    if (a === 'duration') {
      if (!aimed()) return { ok: false, next: null, stale: true, error: 'That graphic is not on air' };
      var d2 = parseDuration(cmd.durationSec);
      if (d2 === undefined) return { ok: false, next: null, error: BAD_TIME };
      var g3 = Object.assign({}, on, { durationSec: d2, expiresAt: d2 == null ? null : Math.max(now, on.readyAt || now) + d2 * 1000 });
      return { ok: true, next: withSeq({ gfx: g3 }, 'duration') };
    }
    if (a === 'clear') {
      if (!on && !cur.sb.layout) return { ok: true, next: null, same: true };
      return { ok: true, next: withSeq({ gfx: null, sb: { layout: null, replay: cur.sb.replay }, endedId: on ? on.id : null }, 'clear') };
    }
    return { ok: false, next: null, error: 'Unknown command' };
  }
  // the fields of a graphic's data that are about its run, not what it shows
  function stripRuntime(d) {
    var o = Object.assign({}, d || {});
    if (o.auto) o.auto = Object.assign({}, o.auto, { at: 0 });
    return o;
  }

  /* What the server's timers do, as it happens (or when it comes back up):
     a timed graphic whose time is up goes off air; the line-up's
     auto-advance moves to the next player — several, if it was down —
     and stops on the last one. ctx.order(team, list) → [playerId].
     → the new state, or null when nothing is due. */
  function settle(cur, now, ctx) {
    cur = cleanAir(cur);
    var g = cur.gfx;
    if (!g) return null;
    var seq = function () { return ctx && ctx.nextSeq ? ctx.nextSeq() : cur.seq + 1; };
    if (g.expiresAt != null && now >= g.expiresAt) return Object.assign({}, cur, { seq: seq(), at: now, gfx: null, endedId: g.id, reason: 'expired' });
    var due = autoDueAt(g);
    if (due == null || now < due) return null;
    var order = ctx && ctx.order ? ctx.order(g.data.team, g.data.list) : [];
    var d = Object.assign({}, g.data, { auto: Object.assign({}, g.data.auto) });
    var idx = order.indexOf(d.playerId);
    var every = d.auto.every * 1000;
    var steps = Math.max(1, Math.floor((now - due) / every) + 1);
    var nextIdx = Math.min(order.length - 1, idx + steps);
    if (!order.length || nextIdx <= idx) { d.auto.on = false; d.auto.at = 0; }
    else {
      d.playerId = order[nextIdx];
      d.auto.at = due + (steps - 1) * every;
      if (nextIdx >= order.length - 1) { d.auto.on = false; d.auto.at = 0; }   // the last player: hold here
    }
    return Object.assign({}, cur, { seq: seq(), at: now, gfx: Object.assign({}, g, { data: d, rev: (g.rev || 1) + 1 }), reason: 'auto' });
  }

  function publicAir(cur, now) {
    var a = cleanAir(cur);
    var o = { seq: a.seq, sb: a.sb, gfx: null, serverNow: now, reason: cur && cur.reason || null, endedId: cur && cur.endedId || null };
    if (a.gfx) {
      var g = Object.assign({}, a.gfx);
      delete g.reqId;
      g.label = SCENES[g.scene].label;
      g.cover = SCENES[g.scene].cover;
      o.gfx = g;
    }
    o.shown = sbShown(a);
    o.timing = { sbOutMs: SB_OUT_MS, gfxOutMs: GFX_OUT_MS };
    return o;
  }

  /* ---------------------------------------------------------- what the outputs really show
     Every overlay (vMix, OBS) tells the server what it draws (fg:output);
     the panel says ON AIR only when a programme output — not a monitor
     or the preview — has it up, never just because a button was pressed. */
  var OUTPUT_FRESH_MS = 45000;
  var CHECK = 'check the overlay in vMix / OBS';
  function liveOutputs(outputs, now) { return (outputs || []).filter(function (x) { return x && !x.monitor && now - (x.at || 0) < OUTPUT_FRESH_MS; }); }
  function settledOn(x, a) { return typeof x.airSeq === 'number' && x.airSeq >= a.seq && !/ENTERING|EXITING|MORPHING/.test(String(x.gfxState) + String(x.sbState)); }
  // a scene's card → null (off air) or { k: on|taking|failed|leaving, word, warn }
  function sceneCard(sc, cur, outputs, now) {
    var a = cleanAir(cur), o = liveOutputs(outputs, now);
    var g = a.gfx;
    if (g && g.scene === sc) {
      var up = o.filter(function (x) { return x.gfxState === 'VISIBLE' && x.gfxId === g.id; });
      var failed = o.filter(function (x) { return x.failed && x.failed.id === g.id; })[0];
      if (failed && !up.length) return { k: 'failed', word: 'Could not be shown', why: failed.failed.error || '' };
      if (up.length) return { k: 'on', word: '● ON AIR', warn: !!failed };
      if (!o.length) return { k: 'on', word: '● ON AIR · no output connected', warn: true };
      if (now > (g.readyAt || 0) + 3000 && o.every(function (x) { return settledOn(x, a); })) return { k: 'failed', word: 'Not showing', why: 'Taken to air, but no output has it up — ' + CHECK };
      return { k: 'taking', word: 'Taking to air…' };
    }
    if (o.some(function (x) { return x.scene === sc && x.gfxState && x.gfxState !== 'IDLE'; })) return { k: 'leaving', word: 'Leaving…' };
    return null;
  }
  // the scoreboard's card → { k: on|off|move|waiting, word, layout }
  function sbCard(cur, outputs, now) {
    var a = cleanAir(cur), o = liveOutputs(outputs, now);
    var lay = a.sb.layout;
    if (!lay) {
      if (o.some(function (x) { return x.sb; })) return { k: 'move', word: 'Leaving…', layout: null };
      return { k: 'off', word: 'Off air', layout: null };
    }
    var shown = sbShown(a);
    if (!shown) return { k: 'waiting', word: 'Stepped aside · returns after ' + (a.gfx ? SCENES[a.gfx.scene].label : 'the graphic'), layout: lay };
    if (!o.length) return { k: 'on', word: '● ON AIR · no output connected', layout: lay, warn: true };
    if (o.some(function (x) { return x.sb === lay && x.sbState === 'VISIBLE'; })) return { k: 'on', word: '● ON AIR', layout: lay };
    if (o.every(function (x) { return settledOn(x, a); }) && now - (a.at || 0) > 4000) return { k: 'failed', word: 'Not showing — ' + CHECK, layout: lay, warn: true };
    return { k: 'move', word: lay === 'compact' ? 'Moving to the corner…' : 'Coming to air…', layout: lay };
  }

  return {
    SCENES: SCENES, ORDER: ORDER, LAYOUTS: LAYOUTS, SB_OUT_MS: SB_OUT_MS, GFX_OUT_MS: GFX_OUT_MS, MAX_SEC: MAX_SEC, BAD_TIME: BAD_TIME,
    AUTO_MIN: AUTO_MIN, AUTO_MAX: AUTO_MAX,
    PITCH: PITCH, FORMATIONS: FORMATIONS, FORMATION_ORDER: FORMATION_ORDER, POSITIONS: POSITIONS, POSITION_GROUPS: POSITION_GROUPS,
    PERIODS: PERIODS, PERIOD_ORDER: PERIOD_ORDER, HALVES: HALVES, ET_HALVES: ET_HALVES,
    DECISIONS: DECISIONS, CARDS: CARDS, VAR: VAR, OUTCOMES: OUTCOMES, FK_KINDS: FK_KINDS, CORNER_TARGETS: CORNER_TARGETS, FK_TARGETS: FK_TARGETS, MEDIA: MEDIA,
    str: str, hex: hex, idOk: idOk, other: other, parseDuration: parseDuration,
    slotsOf: slotsOf, positionsOf: positionsOf, formationLabel: formationLabel, cleanLineup: cleanLineup, orderOf: orderOf,
    cleanClock: cleanClock, clockMs: clockMs, clockView: clockView, applyClock: applyClock, periodSpan: periodSpan, fmt: fmt,
    PERIOD_LABELS: PERIOD_LABELS, BREAK_CODES: BREAK_CODES, clockNextChange: clockNextChange, ServerTime: ServerTime, monoNow: monoNow,
    cleanScore: cleanScore, applyScore: applyScore,
    INTRO_THEN: INTRO_THEN, INTRO_PACE: INTRO_PACE, enterMsOf: enterMsOf, teamColors: teamColors, inkFor: inkFor, contrast: contrast, mix: mix, logoBg: logoBg, DEFAULT_EMBLEM: DEFAULT_EMBLEM, EMBLEM_MODES: EMBLEM_MODES, emblemMode: emblemMode,
    analyseLogo: analyseLogo, removeGround: removeGround, cleanLogoMeta: cleanLogoMeta, logoFit: logoFit, outlineLogo: outlineLogo, OUTLINE: OUTLINE, LOGO_ROOM: LOGO_ROOM,
    cleanData: cleanData, zoneSpot: zoneSpot, distanceToGoal: distanceToGoal,
    idle: idle, cleanAir: cleanAir, sbShown: sbShown, covers: covers, applyCommand: applyCommand, settle: settle, nextDueAt: nextDueAt, autoDueAt: autoDueAt,
    publicAir: publicAir, sceneCard: sceneCard, sbCard: sbCard, OUTPUT_FRESH_MS: OUTPUT_FRESH_MS
  };
});
