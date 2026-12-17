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
    lineup: { label: 'Team line-up', cover: 'full', enterMs: 2200, exitMs: 1400, def: null },
    corner: { label: 'Corner kick', cover: 'lower', enterMs: 1700, exitMs: 750, def: 10 },
    freekick: { label: 'Free kick', cover: 'lower', enterMs: 1900, exitMs: 750, def: 12 },
    handball: { label: 'Handball', cover: 'lower', enterMs: 1600, exitMs: 750, def: 10 },
    penalty: { label: 'Penalty kick', cover: 'lower', enterMs: 2000, exitMs: 850, def: null }
  };
  var ORDER = ['lineup', 'corner', 'freekick', 'handball', 'penalty'];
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
        readyAt: now + (on ? outMs(on.scene) : 0) + (sbOut ? SB_OUT_MS : 0) + def.enterMs,
        durationSec: dur, expiresAt: null, reqId: reqId
      };
      if (dur != null) g.expiresAt = g.readyAt + dur * 1000;
      if (cmd.scene === 'lineup' && g.data.auto.on) g.data.auto.at = g.readyAt;
      return { ok: true, next: Object.assign({}, cur, { seq: s, at: now, gfx: g, reason: 'take', endedId: on ? on.id : null }) };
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
      var def2 = SCENES[on.scene];
      var g2 = Object.assign({}, on, { replay: (on.replay || 0) + 1, readyAt: now + outMs(on.scene) + def2.enterMs });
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
    cleanScore: cleanScore, applyScore: applyScore,
    cleanData: cleanData, zoneSpot: zoneSpot, distanceToGoal: distanceToGoal,
    idle: idle, cleanAir: cleanAir, sbShown: sbShown, covers: covers, applyCommand: applyCommand, settle: settle, nextDueAt: nextDueAt, autoDueAt: autoDueAt,
    publicAir: publicAir, sceneCard: sceneCard, sbCard: sbCard, OUTPUT_FRESH_MS: OUTPUT_FRESH_MS
  };
});
