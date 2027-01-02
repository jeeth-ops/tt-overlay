/* ================================================================
   🎯 BOWLER PROFILE & PITCH MAP

   One module for everything the bowling analysis needs:
     • the pitch in metres, and the line & length zones — documented
       here and configurable (PitchMap.configure)
     • a bowler's profile: arm, type, variations — and how it reads
     • a pitch location: cleaned, classified, described
     • what each delivery did to its bowler (the panel's own rules)
     • the analysis of a set of deliveries
     • the drawing: one SVG scene for the panel, the phone and the
       preview (the PDF draws the same geometry as vectors)
     • in a browser: the interactive pitch, the bowler card, the full
       Pitch Map sheet, the profile editor, the profile store (an outbox
       to the server) and the pitch save queue (the socket)

   Used by:
     - cricket-panel.html  (inlined) — Clipper Helper panel
     - cricket-panel3.html (inlined) — Stream Engine panel
     - cricket-remote-next.html (inlined by its generator) — the phone
     - match-report.js — the bowler pages of the PDF
     - server.js — require()s it to clean what it stores
   The pages carry an inlined copy between the PITCH-MAP markers;
   test/cricket/pitch-map-test.js fails if a copy drifts from this file.
   Edit THIS file, then run:
     node test/cricket/pitch-map-test.js --sync

   A PITCH LOCATION, AS STORED (on a ball-log row and on its delivery)
     { x, y, hand, k, line, length, v: 1 }
     { ft: true, hand, k, length: 'fulltoss', v: 1 }   — a full toss
     x      metres across the pitch from the middle-stump line, + to the
            right as the bowler sees it (so a right-hander's off side is
            on the left, a left-hander's on the right)
     y      metres down the pitch from the striker's stumps
     hand   the striker's hand when it was marked ('R' | 'L')
     k      the length scale: 'pace' or 'spin' (the bowler's type)
     line, length — what it classified as when it was marked; always
            worked out again from x / y / hand / k when it is read
   Real metres, never screen pixels: the same ball lands on the same
   spot on any screen, on the phone and in the printed PDF. A full toss
   never pitched, so it has no spot — it is its own classification.
   ================================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PitchMap = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- small helpers ---------- */
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function str(v) { return v == null ? '' : String(v); }
  function lower(v) { return str(v).trim().toLowerCase().replace(/\s+/g, ' '); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function r2(v) { return Math.round(v * 100) / 100; }
  function esc(s) { return str(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pct(n, d) { return d > 0 ? Math.round(n * 100 / d) : 0; }
  function fx(n, d) { var p = Math.pow(10, d || 0); return (Math.round(n * p) / p).toFixed(d || 0); }
  function sameName(a, b) { return lower(a) !== '' && lower(a) === lower(b); }
  function initials(name) {
    var w = str(name).replace(/[^A-Za-zÀ-ɏ\s.'-]/g, ' ').trim().split(/[\s.]+/).filter(Boolean);
    if (!w.length) return '?';
    return (w.length === 1 ? w[0].slice(0, 2) : w[0][0] + w[w.length - 1][0]).toUpperCase();
  }

  /* ================================================================
     1. THE PITCH, IN METRES (Laws 6 and 7)
     ================================================================ */
  var GEOM = {
    length: 20.12,      // stumps to stumps (bowling crease to bowling crease) — 22 yards
    width: 3.05,        // the pitch — 10 ft
    popping: 1.22,      // the popping crease, in front of the stumps — 4 ft
    returnHalf: 1.32,   // each return crease from the middle-stump line — 4 ft 4 in
    returnBack: 2.44,   // a return crease runs 8 ft back from the popping crease
    stumpsHalf: 0.1143, // the three stumps together are 9 in wide
    stumpD: 0.0381,     // one stump is 1.5 in across
    wideGuide: 0.89,    // the white-ball wide guideline — 35 in from the middle stump
    maxX: 1.75          // the widest a mark can go (a little grass each side)
  };

  /* ================================================================
     2. LINE & LENGTH — the zones (documented, configurable)

     LINE: where the ball pitched across the pitch, measured from the
     middle-stump line towards the batter's OFF side (so the same zones
     serve a right- and a left-hander). The stumps are 22.86 cm wide;
     the corridor ±15 cm (the stumps plus the ball's half-width either
     side) is split into five 6 cm bands. Half-open: from <= o < to.

     LENGTH: how far from the striker's stumps the ball pitched. Pace
     and spin have their own scales (a spinner's good length is fuller).
     The scale used is the bowler's type; a bowler with no type uses
     pace. A full toss did not pitch: its own class, never a spot.
     ================================================================ */
  var LINES = [
    { id: 'wideoff', label: 'Wide outside off', short: 'Wide off', from: 0.55, to: Infinity },
    { id: 'outoff', label: 'Outside off', short: 'Outside off', from: 0.15, to: 0.55 },
    { id: 'off', label: 'Off stump', short: 'Off stump', from: 0.09, to: 0.15 },
    { id: 'midoff', label: 'Middle and off', short: 'Mid & off', from: 0.03, to: 0.09 },
    { id: 'middle', label: 'Middle stump', short: 'Middle', from: -0.03, to: 0.03 },
    { id: 'midleg', label: 'Middle and leg', short: 'Mid & leg', from: -0.09, to: -0.03 },
    { id: 'leg', label: 'Leg stump', short: 'Leg stump', from: -0.15, to: -0.09 },
    { id: 'outleg', label: 'Outside leg', short: 'Outside leg', from: -0.55, to: -0.15 },
    { id: 'wideleg', label: 'Wide outside leg', short: 'Wide leg', from: -Infinity, to: -0.55 }
  ];
  var LENGTHS = {
    pace: [
      { id: 'yorker', label: 'Yorker', from: -Infinity, to: 2.0 },
      { id: 'full', label: 'Full', from: 2.0, to: 6.0 },
      { id: 'good', label: 'Good length', from: 6.0, to: 8.0 },
      { id: 'back', label: 'Back of a length', from: 8.0, to: 10.0 },
      { id: 'short', label: 'Short', from: 10.0, to: 12.0 },
      { id: 'bouncer', label: 'Bouncer', from: 12.0, to: Infinity }
    ],
    spin: [
      { id: 'yorker', label: 'Yorker', from: -Infinity, to: 1.5 },
      { id: 'full', label: 'Full', from: 1.5, to: 3.5 },
      { id: 'good', label: 'Good length', from: 3.5, to: 5.5 },
      { id: 'back', label: 'Back of a length', from: 5.5, to: 7.0 },
      { id: 'short', label: 'Short', from: 7.0, to: 9.0 },
      { id: 'bouncer', label: 'Short ball', from: 9.0, to: Infinity }
    ]
  };
  var FULL_TOSS = { id: 'fulltoss', label: 'Full toss' };
  // each length's colour on the pitch (Apple's system colours, as tints):
  // the coaching chart's green good length, yellow full, orange short, and
  // red at both ends — the yorker at the batter's feet, the bouncer
  var ZONE_TINT = { yorker: '#ff375f', full: '#ffd60a', good: '#30d158', back: '#00c7be', short: '#ff9f0a', bouncer: '#ff453a' };
  var LENGTH_ORDER = ['fulltoss', 'yorker', 'full', 'good', 'back', 'short', 'bouncer'];
  // Replace the zone tables (each list must cover -Infinity..Infinity in order).
  function configure(cfg) {
    cfg = cfg || {};
    var ok = function (list, ids) {
      if (!Array.isArray(list) || list.length !== ids.length) return false;
      return list.every(function (z, i) { return z && z.id === ids[i] && typeof z.from === 'number' && typeof z.to === 'number' && z.from < z.to; });
    };
    if (cfg.lines && ok(cfg.lines, LINES.map(function (z) { return z.id; }))) LINES.splice.apply(LINES, [0, LINES.length].concat(cfg.lines));
    ['pace', 'spin'].forEach(function (k) {
      var l = cfg.lengths && cfg.lengths[k];
      if (l && ok(l, LENGTHS[k].map(function (z) { return z.id; }))) LENGTHS[k] = l.slice();
    });
  }
  function lineZone(id) { for (var i = 0; i < LINES.length; i++) if (LINES[i].id === id) return LINES[i]; return null; }
  function lengthZone(id, k) {
    if (id === 'fulltoss') return FULL_TOSS;
    var l = LENGTHS[k === 'spin' ? 'spin' : 'pace'];
    for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i];
    return null;
  }
  // + = towards the batter's off side
  function offOffset(x, hand) { return hand === 'L' ? x : -x; }
  function classifyLine(x, hand) {
    var o = offOffset(num(x), hand);
    for (var i = 0; i < LINES.length; i++) if (o >= LINES[i].from && o < LINES[i].to) return LINES[i].id;
    return o >= 0 ? 'wideoff' : 'wideleg';
  }
  function classifyLength(y, k) {
    var l = LENGTHS[k === 'spin' ? 'spin' : 'pace'], v = num(y);
    for (var i = 0; i < l.length; i++) if (v >= l[i].from && v < l[i].to) return l[i].id;
    return v < 0 ? 'yorker' : 'bouncer';
  }
  function classify(p) {
    if (!p) return null;
    if (p.ft) return { line: null, length: 'fulltoss' };
    return { line: classifyLine(p.x, p.hand), length: classifyLength(p.y, p.k) };
  }

  // The middle of a zone — where a ball tagged by its length and line
  // (the quick choices) is put: a length's middle (the open ends a little
  // inside), a line's middle; the lines the quick choices offer, coarser
  // than the zones (middle & off / middle & leg read as middle).
  var QUICK_LINES = ['wideoff', 'outoff', 'off', 'middle', 'leg', 'outleg', 'wideleg'];
  var QUICK_LINE_LABEL = { wideoff: 'Wide off', outoff: 'Outside off', off: 'Off stump', middle: 'Middle', leg: 'Leg stump', outleg: 'Outside leg', wideleg: 'Wide leg' };
  var QUICK_LINE_OF = { midoff: 'middle', midleg: 'middle' };
  function quickY(lengthId, k) {
    var z = lengthZone(lengthId, k);
    if (!z || lengthId === 'fulltoss') return null;
    if (!isFinite(z.from)) return r2(z.to * 0.55);
    if (!isFinite(z.to)) return r2(z.from + 1);
    return r2((z.from + z.to) / 2);
  }
  function quickX(lineId, hand) {
    var z = lineZone(lineId);
    if (!z) return null;
    var o = !isFinite(z.to) ? r2(z.from + 0.2) : (!isFinite(z.from) ? r2(z.to - 0.2) : r2((z.from + z.to) / 2));
    return hand === 'L' ? o : -o;
  }

  /* ================================================================
     3. THE BOWLER'S PROFILE
     ================================================================ */
  var ARMS = [{ id: 'R', label: 'Right arm', short: 'RA' }, { id: 'L', label: 'Left arm', short: 'LA' }];
  // The bowling type. Left-arm orthodox and wrist spin are left-arm by name:
  // picking one sets the arm. A "kept" entry (kept: 1) is one a profile may
  // already hold: it reads as it always did, but the setup offers it only to
  // a bowler saved with it — the choice is the list it always was.
  var TYPES = [
    { id: 'fast', label: 'Fast', group: 'pace', short: 'Fast' },
    { id: 'fastmed', label: 'Fast medium', group: 'pace', short: 'Fast-med' },
    { id: 'medfast', label: 'Medium fast', group: 'pace', short: 'Med-fast' },
    { id: 'medium', label: 'Medium', group: 'pace', short: 'Medium' },
    { id: 'medslow', label: 'Medium slow', group: 'pace', short: 'Med-slow', kept: 1 },
    { id: 'offspin', label: 'Off spin', group: 'spin', short: 'Off spin' },
    { id: 'legspin', label: 'Leg spin', group: 'spin', short: 'Leg spin' },
    { id: 'lao', label: 'Left-arm orthodox', group: 'spin', short: 'Orthodox', arm: 'L' },
    { id: 'lawrist', label: 'Left-arm wrist spin', group: 'spin', short: 'Wrist spin', arm: 'L', aka: 'Chinaman' },
    { id: 'otherspin', label: 'Other spin', group: 'spin', short: 'Other spin', kept: 1 },
    { id: 'other', label: 'Other', group: '', short: 'Other' }
  ];
  var VARIATIONS = [
    { id: 'yorker', label: 'Yorker' }, { id: 'toecrusher', label: 'Toe crusher' }, { id: 'bouncer', label: 'Bouncer' },
    { id: 'slower', label: 'Slower ball' }, { id: 'cutter', label: 'Cutter' }, { id: 'offcutter', label: 'Off cutter' },
    { id: 'legcutter', label: 'Leg cutter' }, { id: 'swing', label: 'Swing' }, { id: 'reverse', label: 'Reverse swing' },
    { id: 'inswing', label: 'Inswing' }, { id: 'outswing', label: 'Outswing' }, { id: 'googly', label: 'Googly' },
    { id: 'doosra', label: 'Doosra' }, { id: 'armball', label: 'Arm ball' }, { id: 'carrom', label: 'Carrom ball' },
    { id: 'topspinner', label: 'Top spinner' },
    { id: 'wideyorker', label: 'Wide yorker', kept: 1 }, { id: 'knuckle', label: 'Knuckle ball', kept: 1 }, { id: 'seam', label: 'Seam movement', kept: 1 },
    { id: 'slider', label: 'Slider', kept: 1 }, { id: 'flipper', label: 'Flipper', kept: 1 }
  ];
  function typeOf(id) { for (var i = 0; i < TYPES.length; i++) if (TYPES[i].id === id) return TYPES[i]; return null; }
  function variationOf(id) { for (var i = 0; i < VARIATIONS.length; i++) if (VARIATIONS[i].id === id) return VARIATIONS[i]; return null; }
  function cleanText(s, max) { return str(s).replace(/<[^<>]*>/g, ' ').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); }
  // A profile as it is stored — only known values; null when nothing is set.
  function cleanProfile(p) {
    if (!p || typeof p !== 'object') return null;
    var out = { arm: p.arm === 'L' ? 'L' : (p.arm === 'R' ? 'R' : ''), type: typeOf(p.type) ? p.type : '', typeOther: '', variations: [], extra: [] };
    if (out.type === 'other' || out.type === 'otherspin') out.typeOther = cleanText(p.typeOther, 40);
    // left-arm orthodox and left-arm wrist spin are left-arm by name
    if (out.type && typeOf(out.type).arm) out.arm = typeOf(out.type).arm;
    var seen = {};
    (Array.isArray(p.variations) ? p.variations : []).forEach(function (v) { if (variationOf(v) && !seen[v]) { seen[v] = 1; out.variations.push(v); } });
    var known = {};
    VARIATIONS.forEach(function (v) { if (!v.kept) known[lower(v.label)] = v.id; });
    var seenX = {};
    (Array.isArray(p.extra) ? p.extra : []).forEach(function (s) {
      var t = cleanText(s, 30), k = lower(t);
      if (!t) return;
      // the scorer's own words for a variation on the list: that variation
      if (known[k]) { if (!seen[known[k]]) { seen[known[k]] = 1; out.variations.push(known[k]); } return; }
      if (!seenX[k] && out.extra.length < 8) { seenX[k] = 1; out.extra.push(t); }
    });
    // a description a profile was saved with stays on it (the setup asks none)
    var desc = cleanText(p.desc, 60);
    if (desc) out.desc = desc;
    if (!out.arm && !out.type && !out.variations.length && !out.extra.length && !out.desc) return null;
    return out;
  }
  function groupOf(p) { var t = p && typeOf(p.type); return t && t.group === 'spin' ? 'spin' : 'pace'; }
  // "Right-arm fast medium", "Left-arm orthodox", "Right-arm leg spin"
  function profileText(p) {
    p = cleanProfile(p);
    if (!p) return '';
    var t = typeOf(p.type), arm = p.arm === 'L' ? 'Left-arm' : (p.arm === 'R' ? 'Right-arm' : '');
    var type = t ? (t.id === 'other' ? (p.typeOther || 'other') : (t.id === 'otherspin' && p.typeOther ? 'Other spin (' + p.typeOther + ')' : t.label)) : '';
    if (t && t.arm) return t.label + (t.aka ? ' (' + t.aka + ')' : '');
    if (!type) return arm ? arm + ' bowler' : '';
    return arm ? arm + ' ' + type.charAt(0).toLowerCase() + type.slice(1) : type;
  }
  function profileShort(p) {
    p = cleanProfile(p);
    if (!p) return '';
    var t = typeOf(p.type);
    var arm = p.arm ? (p.arm === 'L' ? 'LA' : 'RA') : '';
    var type = t ? (t.id === 'other' ? (p.typeOther || 'Other') : t.short) : '';
    return [arm, type].filter(Boolean).join(' · ');
  }
  function variationLabels(p) {
    p = cleanProfile(p);
    if (!p) return [];
    return p.variations.map(function (v) { return variationOf(v).label; }).concat(p.extra);
  }
  // How far a bowler's profile is set up. The arm and the type are the two
  // answers every bowler has; variations are optional (many bowlers have
  // none), so a profile with both is complete. A left-arm-only type
  // (orthodox, wrist spin) carries its arm with it.
  //   { state: 'none' | 'partial' | 'complete', missing: ['arm', 'type'] }
  function profileStatus(p) {
    p = cleanProfile(p);
    var missing = [];
    if (!p || !p.arm) missing.push('arm');
    if (!p || !p.type) missing.push('type');
    return { state: !p ? 'none' : (missing.length ? 'partial' : 'complete'), missing: missing };
  }

  /* ================================================================
     4. A PITCH LOCATION
     ================================================================ */
  function cleanPitch(p) {
    if (!p || typeof p !== 'object') return null;
    var hand = p.hand === 'L' ? 'L' : 'R', k = p.k === 'spin' ? 'spin' : 'pace';
    if (p.ft === true || p.ft === 1) return { ft: true, hand: hand, k: k, line: null, length: 'fulltoss', v: 1 };
    if (p.x === null || p.y === null || p.x === undefined || p.y === undefined || p.x === '' || p.y === '') return null;
    var x = Number(p.x), y = Number(p.y);
    if (!isFinite(x) || !isFinite(y)) return null;
    x = clamp(r2(x), -GEOM.maxX, GEOM.maxX);
    y = clamp(r2(y), -1.5, 22.5);
    var c = classify({ x: x, y: y, hand: hand, k: k });
    return { x: x, y: y, hand: hand, k: k, line: c.line, length: c.length, v: 1 };
  }
  function samePitch(a, b) {
    a = cleanPitch(a); b = cleanPitch(b);
    if (!a || !b) return !a && !b;
    return !!a.ft === !!b.ft && a.hand === b.hand && a.k === b.k && (a.ft || (a.x === b.x && a.y === b.y));
  }
  // "Good length · Outside off"
  function describe(p) {
    var c = cleanPitch(p);
    if (!c) return '';
    if (c.ft) return 'Full toss';
    var ln = lineZone(c.line), lz = lengthZone(c.length, c.k);
    return (lz ? lz.label : '') + ' · ' + (ln ? ln.label : '');
  }

  /* ================================================================
     5. WHAT A DELIVERY DID — the panel's own rules (bowlerFactsOf):
     a row carries bowlerFacts {legal, runs, wicket}; an older row has
     them worked out the same way the panel charged it.
     ================================================================ */
  var NON_BOWLER = ['run out', 'run out (mankaded)', 'retired hurt', 'retired out', 'retired', 'absent hurt',
    'obstructing the field', 'timed out', 'hit the ball twice'];
  function dismissalOf(e) {
    if (!e) return '';
    if (e.dismissalType) return str(e.dismissalType);
    if (typeof e.dismissal === 'string') return e.dismissal;
    return e.dismissal && e.dismissal.type ? str(e.dismissal.type) : '';
  }
  function batRunsOf(e) {
    var k = e && e.ballType, r = num(e && e.runs);
    if (/^[1-6]$/.test(k || '')) return r;
    if (k === 'Nb') return (e.nbRunsAs && e.nbRunsAs !== 'bat') ? 0 : Math.max(0, r - 1);
    if (k === 'OT') return r;
    return 0;
  }
  function isDelivery(e) { return !!e && e.ballType !== 'PEN' && e.ballType !== 'OUT'; }
  function isRegulation(e) { return !!e && !e.superOverId && e.phase !== 'SUPER_OVER' && !(num(e.innings) >= 100); }
  function factsOf(e) {
    var t = e && e.ballType, f = e && e.bowlerFacts;
    var legal = f ? !!f.legal : ['Wd', 'Nb', 'WdW', 'NbW'].indexOf(t) < 0;
    var runs = f ? num(f.runs) : (['B', 'LB', 'W'].indexOf(t) >= 0 ? 0 : num(e && e.runs));
    var any = !!(e && (e.isWicket || t === 'W' || t === 'WdW' || t === 'NbW'));
    var how = dismissalOf(e);
    var credited = any && NON_BOWLER.indexOf(lower(how)) < 0;
    var bat = batRunsOf(e);
    var four = t === '4' || (t === 'Nb' && e.boundary === true && bat === 4);
    var six = t === '6' || (t === 'Nb' && e.boundary === true && bat === 6);
    return {
      legal: legal, runs: runs, wicket: f ? !!f.wicket : credited, anyWicket: any, how: how, bat: bat,
      four: four, six: six, boundary: four || six,
      wide: t === 'Wd' || t === 'WdW', noBall: t === 'Nb' || t === 'NbW',
      dot: legal && !runs
    };
  }
  var OUTCOMES = [
    { id: 'wicket', label: 'Wicket', color: '#ef4444' },
    { id: 'six', label: 'Six', color: '#ec4899' },
    { id: 'four', label: 'Four', color: '#f59e0b' },
    { id: 'runs', label: 'Runs', color: '#38bdf8' },
    { id: 'dot', label: 'Dot ball', color: '#94a3b8' },
    { id: 'extra', label: 'Wide / no ball', color: '#a855f7' }
  ];
  function outcomeColor(id) { for (var i = 0; i < OUTCOMES.length; i++) if (OUTCOMES[i].id === id) return OUTCOMES[i].color; return '#94a3b8'; }
  function outcomeOf(f) {
    if (f.anyWicket) return 'wicket';
    if (f.six) return 'six';
    if (f.four) return 'four';
    if (f.wide || f.noBall) return 'extra';
    if (f.dot) return 'dot';
    return 'runs';
  }
  // what the ball was, in words: "FOUR", "dot", "2 runs", "wide", "no ball · 3 runs", "WICKET — caught"
  function resultText(e, f) {
    f = f || factsOf(e);
    var t = e.ballType, r = num(e.runs);
    if (f.anyWicket) return 'WICKET' + (f.how ? ' — ' + f.how.toLowerCase() : '');
    if (f.six) return 'SIX';
    if (f.four) return 'FOUR';
    if (f.wide) return r > 1 ? r + ' wides' : 'wide';
    if (f.noBall) return 'no ball' + (r > 1 ? ' · ' + r + ' runs' : '');
    if (t === 'B') return r + (r === 1 ? ' bye' : ' byes');
    if (t === 'LB') return r + (r === 1 ? ' leg bye' : ' leg byes');
    if (!r) return 'dot ball';
    return r + (r === 1 ? ' run' : ' runs');
  }
  function overText(e) { return str(e && e.over); }
  // the ball as a scorer writes it: W, wd, 2nb, 1lb, 4, •
  function ballGlyph(e, f) {
    f = f || factsOf(e);
    var t = e && e.ballType, r = num(e && e.runs);
    if (f.anyWicket) return 'W';
    if (f.wide) return r > 1 ? r + 'wd' : 'wd';
    if (f.noBall) return r > 1 ? r + 'nb' : 'nb';
    if (t === 'B') return r + 'b';
    if (t === 'LB') return r + 'lb';
    return r ? String(r) : '•';
  }

  /* ================================================================
     6. THE ANALYSIS of a set of deliveries — only saved data, nothing
     assumed. "Mapped" counts deliveries with a location (or marked as a
     full toss); every percentage says what it is a share of.
     filter: { innings, team (batting side), bowler (name), bowlerId,
               hand ('R'|'L' — the batter's), superOver (true to include) }
     opts.kindOf(name) → 'pace' | 'spin' (the bowler's type now; else the
     scale stored with the mark)
     ================================================================ */
  // which part of the match a delivery belongs to: 'R1', 'R2'… for the innings, 'S…' for a Super Over innings
  function phaseKeyOf(e) {
    if (isRegulation(e)) return 'R' + (num(e && e.innings) || 1);
    return 'S' + str(e.superOverInningsId || ((e.superOverId || 'so') + ':' + (num(e.innings) || 1)));
  }
  function deliveries(balls, fl) {
    fl = fl || {};
    return (balls || []).filter(function (e) {
      if (!isDelivery(e)) return false;
      if (fl.phaseKey) { if (phaseKeyOf(e) !== fl.phaseKey) return false; }
      else if (!fl.superOver && !isRegulation(e)) return false;
      if (fl.innings && num(e.innings || 1) !== num(fl.innings)) return false;
      if (fl.team && e.battingTeam && e.battingTeam !== fl.team) return false;
      if (fl.bowler) {
        if (fl.bowlerId && e.bowlerId) { if (str(e.bowlerId) !== str(fl.bowlerId)) return false; }
        else if (!sameName(e.bowler, fl.bowler)) return false;
      }
      return true;
    });
  }
  function zoneStat(id, label) { return { id: id, label: label, count: 0, runs: 0, legal: 0, wickets: 0, dots: 0, boundaries: 0, pct: 0, econ: null }; }
  function analyse(balls, fl, opts) {
    fl = fl || {}; opts = opts || {};
    var list = deliveries(balls, fl);
    var a = {
      total: list.length, legal: 0, mapped: 0, pitched: 0, fullTosses: 0, coverage: 0,
      runs: 0, wickets: 0, dots: 0, fours: 0, sixes: 0, wides: 0, noBalls: 0,
      lines: {}, lengths: {}, grid: {}, markers: [], unmapped: [], bowlers: []
    };
    LINES.forEach(function (z) { a.lines[z.id] = zoneStat(z.id, z.label); });
    LENGTH_ORDER.forEach(function (id) { var z = lengthZone(id, 'pace'); a.lengths[id] = zoneStat(id, z ? z.label : id); });
    var byBowler = {};
    list.forEach(function (e, idx) {
      var f = factsOf(e);
      if (fl.hand) {
        var h = (e.pitch && e.pitch.hand) || (opts.handOf ? opts.handOf(e) : '');
        if (h && h !== fl.hand) return;
      }
      if (f.legal) a.legal++;
      a.runs += f.runs;
      if (f.wicket) a.wickets++;
      if (f.dot) a.dots++;
      if (f.four) a.fours++;
      if (f.six) a.sixes++;
      if (f.wide) a.wides++;
      if (f.noBall) a.noBalls++;
      var bk = lower(e.bowler) || '—';
      if (!byBowler[bk]) byBowler[bk] = { name: str(e.bowler) || 'Unassigned', id: e.bowlerId || null, balls: 0, legal: 0, runs: 0, wickets: 0, mapped: 0 };
      var bw = byBowler[bk];
      bw.balls++; if (f.legal) bw.legal++; bw.runs += f.runs; if (f.wicket) bw.wickets++;
      var id = str(e.deliveryId || e.ballUid || ('i' + idx));
      var base = { id: id, over: overText(e), bowler: str(e.bowler), striker: str(e.striker), innings: num(e.innings || 1),
        outcome: outcomeOf(f), runs: f.runs, bat: f.bat, legal: f.legal, wicket: f.anyWicket, credited: f.wicket, how: f.how,
        out: f.anyWicket ? str(e.dismissedPlayer || e.striker) : '',
        result: resultText(e, f), ballType: str(e.ballType) };
      var p = cleanPitch(e.pitch);
      if (!p) { a.unmapped.push(base); return; }
      a.mapped++; bw.mapped++;
      var k = opts.kindOf ? (opts.kindOf(e.bowler, e) || p.k) : p.k;
      var c = p.ft ? { line: null, length: 'fulltoss' } : { line: classifyLine(p.x, p.hand), length: classifyLength(p.y, k) };
      if (p.ft) a.fullTosses++; else a.pitched++;
      var put = function (z) { if (!z) return; z.count++; z.runs += f.runs; if (f.legal) z.legal++; if (f.wicket) z.wickets++; if (f.dot) z.dots++; if (f.boundary) z.boundaries++; };
      if (c.line) put(a.lines[c.line]);
      put(a.lengths[c.length]);
      if (f.wicket && c.line) { a.grid[c.line] = a.grid[c.line] || {}; a.grid[c.line][c.length] = (a.grid[c.line][c.length] || 0) + 1; }
      base.x = p.ft ? null : p.x; base.y = p.ft ? null : p.y; base.ft = !!p.ft; base.hand = p.hand; base.k = k;
      base.line = c.line; base.length = c.length;
      a.markers.push(base);
    });
    a.coverage = pct(a.mapped, a.total);
    Object.keys(a.lines).forEach(function (id) { var z = a.lines[id]; z.pct = pct(z.count, a.pitched); z.econ = z.legal >= 6 ? fx(z.runs * 6 / z.legal, 2) : null; });
    Object.keys(a.lengths).forEach(function (id) { var z = a.lengths[id]; z.pct = pct(z.count, a.mapped); z.econ = z.legal >= 6 ? fx(z.runs * 6 / z.legal, 2) : null; });
    a.yorkerPct = pct(a.lengths.yorker.count, a.mapped);
    a.goodPct = pct(a.lengths.good.count, a.mapped);
    a.shortPct = pct(a.lengths.short.count + a.lengths.bouncer.count, a.mapped);
    a.dotPct = pct(a.dots, a.legal);
    a.overs = Math.floor(a.legal / 6) + '.' + (a.legal % 6);
    a.econ = a.legal ? fx(a.runs * 6 / a.legal, 2) : '0.00';
    a.bowlers = Object.keys(byBowler).map(function (k) { var b = byBowler[k]; b.overs = Math.floor(b.legal / 6) + '.' + (b.legal % 6); return b; });
    return a;
  }

  /* ================================================================
     7. THE VIEW — metres <-> drawing units
     Down the pitch it is drawn to scale (22 units a metre). Across, it is
     widened, most of all around the stumps, so a line can be marked by a
     finger: ±15 cm (the stumps) take a quarter of the width. Every mark is
     stored in metres, so this is only how it is drawn.
     ================================================================ */
  var VIEW = { ppm: 22, top: -2.0, full: 22.1, batting: 13.6, half: 100, rail: 66 };
  var XK = [[0, 0], [0.15, 26], [0.55, 58], [1.75, 100]];
  function mapX(m) {
    var s = m < 0 ? -1 : 1, a = Math.abs(num(m));
    for (var i = 1; i < XK.length; i++) {
      if (a <= XK[i][0] || i === XK.length - 1) {
        var k0 = XK[i - 1], k1 = XK[i];
        return s * (k0[1] + (a - k0[0]) * (k1[1] - k0[1]) / (k1[0] - k0[0]));
      }
    }
    return 0;
  }
  function unmapX(u) {
    var s = u < 0 ? -1 : 1, a = Math.abs(num(u));
    for (var i = 1; i < XK.length; i++) {
      if (a <= XK[i][1] || i === XK.length - 1) {
        var k0 = XK[i - 1], k1 = XK[i];
        return s * (k0[0] + (a - k0[1]) * (k1[0] - k0[0]) / (k1[1] - k0[1]));
      }
    }
    return 0;
  }
  function mapY(m) { return (num(m) - VIEW.top) * VIEW.ppm; }
  function unmapY(v) { return num(v) / VIEW.ppm + VIEW.top; }
  function toView(x, y) { return [mapX(x), mapY(y)]; }
  function fromView(u, v) { return [unmapX(u), unmapY(v)]; }
  function viewBox(range, rail) {
    var bottom = range === 'batting' ? VIEW.batting : VIEW.full;
    var w = VIEW.half * 2 + 8 + (rail ? VIEW.rail : 0);
    return { x: -VIEW.half - 4, y: 0, w: w, h: mapY(bottom), bottom: bottom };
  }

  /* ================================================================
     8. THE PITCH AS SVG — the same scene everywhere
     opts: { range: 'full'|'batting', rail: bool (length names down the
             right), hand: 'R'|'L' (which side the labels call off),
             k: 'pace'|'spin' (which length scale is drawn), uid: id prefix }
     ================================================================ */
  function F(n) { return Math.round(n * 100) / 100; }
  function sceneSvg(o) {
    o = o || {};
    var uid = o.uid || 'pmap', vb = viewBox(o.range, o.rail), k = o.k === 'spin' ? 'spin' : 'pace';
    var hand = o.hand === 'L' ? 'L' : 'R';
    var X = mapX, Y = mapY, p = [], rail = [];
    var pw = X(GEOM.width / 2), bottomY = vb.h, gx0 = -VIEW.half - 4, gw = VIEW.half * 2 + 8, RX = 12;
    p.push('<defs>'
      + '<clipPath id="' + uid + '-clip"><rect x="' + gx0 + '" y="0" width="' + gw + '" height="' + F(bottomY) + '" rx="' + RX + '"/></clipPath>'
      + '<linearGradient id="' + uid + '-grass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f7d1e"/><stop offset=".5" stop-color="#3a8f25"/><stop offset="1" stop-color="#2c741c"/></linearGradient>'
      + '<pattern id="' + uid + '-mow" width="' + gw + '" height="44" patternUnits="userSpaceOnUse" x="' + gx0 + '"><rect width="' + gw + '" height="22" fill="rgba(255,255,255,.045)"/></pattern>'
      + '<linearGradient id="' + uid + '-strip" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#b8945c"/><stop offset=".08" stop-color="#d4b47c"/><stop offset=".5" stop-color="#dcc08c"/><stop offset=".92" stop-color="#d4b47c"/><stop offset="1" stop-color="#b8945c"/></linearGradient>'
      + '<linearGradient id="' + uid + '-sheen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".16"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".1"/></linearGradient>'
      + '<radialGradient id="' + uid + '-stump" cx=".35" cy=".35" r=".7"><stop offset="0" stop-color="#fff7e6"/><stop offset="1" stop-color="#c8a46a"/></radialGradient>'
      + '<linearGradient id="' + uid + '-fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".22"/></linearGradient>'
      + '</defs>');
    p.push('<g class="pmap-field" clip-path="url(#' + uid + '-clip)">');
    // the square: grass, mowing stripes
    p.push('<rect x="' + gx0 + '" y="0" width="' + gw + '" height="' + F(bottomY) + '" fill="url(#' + uid + '-grass)"/>');
    p.push('<rect x="' + gx0 + '" y="0" width="' + gw + '" height="' + F(bottomY) + '" fill="url(#' + uid + '-mow)"/>');
    // the strip, a soft shadow under it, its sheen
    p.push('<rect x="' + F(-pw - 1.6) + '" y="0" width="' + F(pw * 2 + 3.2) + '" height="' + F(bottomY) + '" fill="rgba(0,0,0,.16)" rx="2"/>');
    p.push('<rect class="pmap-strip" x="' + F(-pw) + '" y="0" width="' + F(pw * 2) + '" height="' + F(bottomY) + '" fill="url(#' + uid + '-strip)"/>');
    p.push('<rect x="' + F(-pw) + '" y="0" width="' + F(pw * 2) + '" height="' + F(bottomY) + '" fill="url(#' + uid + '-sheen)" pointer-events="none"/>');
    // the length zones down the striker's half, as on a coaching chart: each
    // its own colour (green good length, yellow full, orange short, red at the
    // two ends), a soft tint on the strip, named inside its band; the rail
    // (big views) gives each one's distance from the stumps
    var zones = LENGTHS[k], zTop = Y(0), zEnd = Math.min(vb.bottom - 0.6, 14.4);
    zones.forEach(function (z, i) {
      var y0 = Y(Math.max(0, z.from)), y1 = Y(Math.min(zEnd, z.to));
      if (y1 <= y0) return;
      var tint = ZONE_TINT[z.id] || '#ffffff', ym = (y0 + y1) / 2;
      p.push('<rect class="pmap-len" data-len="' + z.id + '" x="' + F(-pw) + '" y="' + F(y0) + '" width="' + F(pw * 2) + '" height="' + F(y1 - y0) + '" fill="' + tint + '"/>');
      if (i) p.push('<line class="pmap-len-edge" x1="' + F(-pw) + '" y1="' + F(y0) + '" x2="' + F(pw) + '" y2="' + F(y0) + '" pointer-events="none"/>');
      if (y1 - y0 >= 15) p.push('<text class="pmap-len-t" data-len="' + z.id + '" x="0" y="' + F(ym) + '" text-anchor="middle" dominant-baseline="central" pointer-events="none">' + esc(z.label.toUpperCase()) + '</text>');
      if (o.rail) {
        rail.push('<g class="pmap-rail" data-len="' + z.id + '" pointer-events="none">'
          + '<line x1="' + (VIEW.half + 6) + '" y1="' + F(y0 + 1.2) + '" x2="' + (VIEW.half + 6) + '" y2="' + F(y1 - 1.2) + '" class="pmap-rail-bar" stroke="' + tint + '"/>'
          + '<text x="' + (VIEW.half + 12) + '" y="' + F(ym) + '" dominant-baseline="central" class="pmap-rail-m">' + (z.from === -Infinity ? '0' : fx(z.from, z.from % 1 ? 1 : 0)) + (z.to === Infinity ? '+ m' : '–' + fx(z.to, z.to % 1 ? 1 : 0) + ' m') + '</text></g>');
      }
    });
    if (o.rail) rail.push('<text x="' + (VIEW.half + 4) + '" y="' + F(Y(0) - 3.2) + '" class="pmap-rail-h" pointer-events="none">FROM THE STUMPS</text>');
    // the line guides: the stumps' corridor, its bands, the edge of "outside"
    var corridor = X(0.15);
    p.push('<rect x="' + F(-corridor) + '" y="' + F(zTop) + '" width="' + F(corridor * 2) + '" height="' + F(Y(zEnd) - zTop) + '" fill="rgba(255,255,255,.07)" pointer-events="none"/>');
    [-0.55, -0.15, -0.09, -0.03, 0.03, 0.09, 0.15, 0.55].forEach(function (m) {
      var major = Math.abs(m) === 0.15 || Math.abs(m) === 0.55;
      p.push('<line x1="' + F(X(m)) + '" y1="' + F(zTop) + '" x2="' + F(X(m)) + '" y2="' + F(Y(zEnd)) + '" stroke="rgba(255,255,255,' + (major ? '.42' : '.22') + ')" stroke-width="' + (major ? '.42' : '.3') + '" stroke-dasharray="' + (major ? '1.6 2' : '1 2.2') + '" pointer-events="none"/>');
    });
    // the creases at each end shown: bowling crease, popping crease, return creases, the white-ball wide guides
    var ends = [{ s: 0, d: 1 }];
    if (vb.bottom > GEOM.length) ends.push({ s: GEOM.length, d: -1 });
    var W = 'rgba(255,255,255,.95)', cw = 1.1;
    ends.forEach(function (e) {
      var bc = Y(e.s), pc = Y(e.s + e.d * GEOM.popping), rb = Y(e.s + e.d * (GEOM.popping - GEOM.returnBack));
      p.push('<g pointer-events="none">'
        + '<line x1="' + F(X(-GEOM.returnHalf)) + '" y1="' + F(bc) + '" x2="' + F(X(GEOM.returnHalf)) + '" y2="' + F(bc) + '" stroke="' + W + '" stroke-width="' + cw + '"/>'
        + '<line x1="' + F(-VIEW.half - 4) + '" y1="' + F(pc) + '" x2="' + F(VIEW.half + 4) + '" y2="' + F(pc) + '" stroke="' + W + '" stroke-width="' + cw + '"/>'
        + '<line x1="' + F(X(-GEOM.returnHalf)) + '" y1="' + F(pc) + '" x2="' + F(X(-GEOM.returnHalf)) + '" y2="' + F(rb) + '" stroke="' + W + '" stroke-width="' + cw + '"/>'
        + '<line x1="' + F(X(GEOM.returnHalf)) + '" y1="' + F(pc) + '" x2="' + F(X(GEOM.returnHalf)) + '" y2="' + F(rb) + '" stroke="' + W + '" stroke-width="' + cw + '"/>'
        + '<line x1="' + F(X(-GEOM.wideGuide)) + '" y1="' + F(pc) + '" x2="' + F(X(-GEOM.wideGuide)) + '" y2="' + F(Y(e.s + e.d * (GEOM.popping + 0.6))) + '" stroke="rgba(255,255,255,.55)" stroke-width=".7"/>'
        + '<line x1="' + F(X(GEOM.wideGuide)) + '" y1="' + F(pc) + '" x2="' + F(X(GEOM.wideGuide)) + '" y2="' + F(Y(e.s + e.d * (GEOM.popping + 0.6))) + '" stroke="rgba(255,255,255,.55)" stroke-width=".7"/>'
        + '</g>');
      // the stumps (seen from above) and the bails across them
      var sx = [-(GEOM.stumpsHalf - GEOM.stumpD / 2), 0, GEOM.stumpsHalf - GEOM.stumpD / 2].map(X);
      p.push('<g pointer-events="none"><ellipse cx="0" cy="' + F(bc + 1.2) + '" rx="' + F(Math.abs(sx[0]) + 4) + '" ry="2.2" fill="rgba(0,0,0,.22)"/>'
        + '<line x1="' + F(sx[0]) + '" y1="' + F(bc) + '" x2="' + F(sx[2]) + '" y2="' + F(bc) + '" stroke="#8a6534" stroke-width="1.1" stroke-linecap="round"/>'
        + sx.map(function (x) { return '<circle cx="' + F(x) + '" cy="' + F(bc) + '" r="2.05" fill="url(#' + uid + '-stump)" stroke="#7a5a2c" stroke-width=".45"/>'; }).join('') + '</g>');
    });
    // off / leg, as the striker of this hand sees it
    var offLeft = hand === 'R', yl = Y(-1.15);
    p.push('<g class="pmap-sides" pointer-events="none">'
      + '<text x="' + F(-pw + 3) + '" y="' + F(yl) + '" class="pmap-side" text-anchor="start">' + (offLeft ? 'OFF SIDE' : 'LEG SIDE') + '</text>'
      + '<text x="' + F(pw - 3) + '" y="' + F(yl) + '" class="pmap-side" text-anchor="end">' + (offLeft ? 'LEG SIDE' : 'OFF SIDE') + '</text>'
      + '<text x="0" y="' + F(Y(-1.45)) + '" class="pmap-end" text-anchor="middle">' + (hand === 'L' ? 'LEFT-HANDER' : 'RIGHT-HANDER') + '</text></g>');
    if (vb.bottom > GEOM.length) p.push('<text x="0" y="' + F(Y(GEOM.length + 1.55)) + '" class="pmap-end" text-anchor="middle" pointer-events="none">BOWLER\'S END</text>');
    else p.push('<rect x="' + F(-pw) + '" y="' + F(bottomY - 26) + '" width="' + F(pw * 2) + '" height="26" fill="url(#' + uid + '-fade)" pointer-events="none"/>'
      + '<text x="0" y="' + F(bottomY - 4) + '" class="pmap-end" text-anchor="middle" pointer-events="none">TO THE BOWLER ↓</text>');
    p.push('</g>');
    p.push('<rect class="pmap-edge" x="' + (gx0 + 0.5) + '" y="0.5" width="' + (gw - 1) + '" height="' + F(bottomY - 1) + '" rx="' + RX + '" pointer-events="none"/>');
    return p.join('') + rail.join('');
  }
  // One marker, drawn at its spot (a full toss is not drawn on the pitch).
  function markerSvg(m, sel) {
    if (!m || m.ft || m.x == null) return '';
    var v = toView(m.x, m.y), c = outcomeColor(m.outcome), t = 'translate(' + F(v[0]) + ' ' + F(v[1]) + ')';
    return '<g class="pmap-m pmap-o-' + m.outcome + (sel ? ' pmap-sel' : '') + '" data-id="' + esc(m.id) + '" transform="' + t + '" data-at="' + t + '">'
      + '<circle class="pmap-m-halo" r="8.5" fill="' + c + '"/>'
      + '<circle class="pmap-m-ring" r="6.7" fill="none" stroke="#fff" stroke-width="1.35"/>'
      + '<circle class="pmap-m-dot" r="4.1" fill="' + c + '" stroke="#fff" stroke-width="1.05"/>'
      + (m.outcome === 'wicket' ? '<path class="pmap-m-x" d="M-1.9 -1.9L1.9 1.9M1.9 -1.9L-1.9 1.9" stroke="#fff" stroke-width="1.1" stroke-linecap="round"/>' : '')
      + '</g>';
  }

  /* ================================================================
     9. IN A BROWSER: the interactive pitch
     createView(host, opts) — draws the scene into host; returns
       { update(opts), setMarkers(list, selectedId), select(id), drop(id),
         ghostAt(pt|null), el, destroy() }
     opts: range, rail, hand, k, uid,
       mode: 'capture' (a tap places/moves a mark — onPick) |
             'review' (a tap on a marker selects it — onSelect; the
             selected one can be dragged — onMove) | 'static'
       placing: true in review mode → the next tap places (onPick)
       onPick({x, y}), onSelect(id), onMove(id, {x, y})
       fit: true — the drawing is sized to the largest it can be inside
            host (a box with a size of its own: the page gives it one),
            the pitch's own shape, never stretched; followed by a
            ResizeObserver, so a turn of the phone, the address bar or the
            keyboard resize it at once. A box not on screen yet (0 × 0)
            leaves it as it is until it is. fitTo(w, h) does it by hand.
     ================================================================ */
  function createView(host, opts) {
    var o = {}, k;
    for (k in (opts || {})) o[k] = opts[k];
    var doc = host.ownerDocument || document;
    var wrap = doc.createElement('div');
    wrap.className = 'pmap-view pmap-ui';
    host.innerHTML = '';
    host.appendChild(wrap);
    var svg, marks, ghost, readout, markerMap = {}, selected = null, drag = null, sceneKey = '', lastList = [], hovered = null;
    var fitSize = null, fitObs = null, fitRaf = 0;
    function build() {
      var vb = viewBox(o.range, o.rail);
      var key = [o.range, o.rail, o.hand, o.k, o.uid].join('|');
      if (key === sceneKey && svg) return;
      sceneKey = key;
      wrap.innerHTML = '<svg class="pmap-svg' + (o.rail ? ' pmap-railed' : '') + (o.range === 'full' ? ' pmap-full' : '') + '" viewBox="' + vb.x + ' ' + vb.y + ' ' + F(vb.w) + ' ' + F(vb.h) + '" style="aspect-ratio:' + F(vb.w) + '/' + F(vb.h) + '" role="img" aria-label="Pitch map">'
        + sceneSvg(o) + '<g class="pmap-marks"></g><g class="pmap-ghost"></g></svg><div class="pmap-readout" hidden></div>';
      svg = wrap.querySelector('svg');
      marks = svg.querySelector('.pmap-marks');
      ghost = svg.querySelector('.pmap-ghost');
      readout = wrap.querySelector('.pmap-readout');
      markerMap = {};
      hovered = null;
      svg.classList.toggle('pmap-capture', placing());
      if (fitSize) paintFit(fitSize);   // a new drawing (another hand or scale) keeps the size it had
    }
    /* ---------- the size: the largest drawing the box holds, in the pitch's shape ---------- */
    function fitFor(w, h) {
      var vb = viewBox(o.range, o.rail), ar = vb.w / vb.h;
      w = Math.floor(num(w)); h = Math.floor(num(h));
      if (!(w > 0 && h > 0)) return null;
      var fw = Math.min(w, h * ar);
      return { w: Math.max(1, Math.floor(fw)), h: Math.max(1, Math.floor(fw / ar)) };
    }
    function paintFit(sz) {
      if (!svg || !sz) return;
      var st = svg.style;
      if (st.width !== sz.w + 'px') st.width = sz.w + 'px';
      if (st.height !== sz.h + 'px') st.height = sz.h + 'px';
      if (st.maxWidth !== 'none') { st.maxWidth = 'none'; st.maxHeight = 'none'; }
    }
    function fitTo(w, h) {
      var sz = fitFor(w, h);
      if (!sz) return fitSize;   // not on screen yet: as it was
      if (!fitSize || fitSize.w !== sz.w || fitSize.h !== sz.h) { fitSize = sz; paintFit(sz); }
      return fitSize;
    }
    function fitHost() {
      fitRaf = 0;
      if (!wrap.isConnected) { if (fitObs) { fitObs.disconnect(); fitObs = null; } return; }   // drawn again elsewhere: this one is done
      var cs = (doc.defaultView || window).getComputedStyle(host);
      var w = host.clientWidth - num(parseFloat(cs.paddingLeft)) - num(parseFloat(cs.paddingRight));
      var h = host.clientHeight - num(parseFloat(cs.paddingTop)) - num(parseFloat(cs.paddingBottom));
      fitTo(w, h);
    }
    function fitSoon() {
      var win = doc.defaultView || window;
      if (fitRaf) return;
      fitRaf = win.requestAnimationFrame ? win.requestAnimationFrame(fitHost) : setTimeout(fitHost, 16);
    }
    // a pointer event -> metres (null when it is off the drawing)
    function metresOf(ev) {
      var r = svg.getBoundingClientRect(), vb = viewBox(o.range, o.rail);
      if (!r.width || !r.height) return null;
      var s = Math.min(r.width / vb.w, r.height / vb.h);
      var ox = r.left + (r.width - vb.w * s) / 2, oy = r.top + (r.height - vb.h * s) / 2;
      var u = vb.x + (ev.clientX - ox) / s, v = vb.y + (ev.clientY - oy) / s;
      if (u > VIEW.half + 4 || u < -VIEW.half - 4 || v < 0 || v > vb.h) return null;
      var m = fromView(clamp(u, -VIEW.half, VIEW.half), v);
      return { x: clamp(r2(m[0]), -GEOM.maxX, GEOM.maxX), y: clamp(r2(m[1]), -1.2, vb.bottom), u: u, v: v, px: ev.clientX - r.left, py: ev.clientY - r.top };
    }
    // the balls under a finger, nearest first (a marker can sit on another)
    function hits(pt) {
      if (!pt) return [];
      var c = [];
      lastList.forEach(function (m) {
        if (!m || m.ft || m.x == null || m.dim || m.faint) return;
        var v = toView(m.x, m.y), d = Math.sqrt((v[0] - pt.u) * (v[0] - pt.u) + (v[1] - pt.v) * (v[1] - pt.v));
        if (d <= 9.5) c.push({ id: m.id, d: d });
      });
      c.sort(function (a, b) { return a.d - b.d; });
      return c.map(function (x) { return x.id; });
    }
    function showReadout(pt) {
      if (!pt) { readout.hidden = true; return; }
      var c = cleanPitch({ x: pt.x, y: pt.y, hand: o.hand, k: o.k });
      var lz = lengthZone(c.length, c.k), ln = lineZone(c.line);
      readout.innerHTML = '<b>' + esc(lz ? lz.label : '') + '</b><span>' + esc(ln ? ln.label : '') + '</span>';
      readout.style.left = pt.px + 'px';
      readout.style.top = pt.py + 'px';
      readout.hidden = false;
      // the zone under the finger lights up
      var on = svg.querySelectorAll('.pmap-len');
      for (var i = 0; i < on.length; i++) on[i].classList.toggle('pmap-hot', on[i].getAttribute('data-len') === c.length);
    }
    function clearHot() { var on = svg.querySelectorAll('.pmap-len.pmap-hot'); for (var i = 0; i < on.length; i++) on[i].classList.remove('pmap-hot'); }
    function ghostAt(pt) {
      if (!pt) { ghost.innerHTML = ''; return; }
      var v = toView(pt.x, pt.y);
      ghost.innerHTML = '<g transform="translate(' + F(v[0]) + ' ' + F(v[1]) + ')"><circle r="9" class="pmap-ghost-ring"/><circle r="4.1" class="pmap-ghost-dot"/><path d="M-13 0h7M6 0h7M0 -13v7M0 6v7" class="pmap-ghost-cross"/></g>';
    }
    function hover(id) {
      if (hovered === id) return;
      if (hovered && markerMap[hovered]) markerMap[hovered].classList.remove('pmap-hov');
      hovered = id || null;
      if (hovered && markerMap[hovered]) markerMap[hovered].classList.add('pmap-hov');
      svg.classList.toggle('pmap-pointing', !!hovered);
    }
    function placing() { return o.mode === 'capture' || !!o.placing; }
    // one finger at a time: a second finger (or a palm) while one is down is not a second mark —
    // the browser calls it not primary; its moves and lift are not the first finger's either.
    // (A new first finger always starts afresh, so a lift that never arrived can't lock the pitch.)
    function other(ev) { return !!drag && drag.pid != null && ev.pointerId != null && ev.pointerId !== drag.pid; }
    function onDown(ev) {
      if (o.mode === 'static' || (ev.button != null && ev.button > 0)) return;
      if (ev.isPrimary === false) { if (ev.cancelable) ev.preventDefault(); return; }
      var pt = metresOf(ev);
      if (!placing()) {
        var ids = hits(pt);
        if (!ids.length) { if (o.onSelect) o.onSelect(null); return; }
        var at = selected ? ids.indexOf(selected) : -1;
        var next = at >= 0 ? ids[(at + 1) % ids.length] : ids[0];
        if (o.editable && at >= 0) {
          // pressing the picked ball: a drag moves it, a tap goes on to the next ball under the finger
          drag = { id: selected, pid: ev.pointerId, moved: false, x0: ev.clientX, y0: ev.clientY, tapTo: next !== selected ? next : null };
          try { svg.setPointerCapture(ev.pointerId); } catch (e) { /* not supported */ }
          ev.preventDefault();
          return;
        }
        if (o.onSelect) o.onSelect(next);
        return;
      }
      if (!pt) return;
      drag = { id: null, pid: ev.pointerId, moved: false, x0: ev.clientX, y0: ev.clientY };
      try { svg.setPointerCapture(ev.pointerId); } catch (e) { /* not supported */ }
      ghostAt(pt); showReadout(pt);
      ev.preventDefault();
    }
    function onMove(ev) {
      if (other(ev)) return;
      if (!drag) {
        if (ev.pointerType !== 'mouse') return;
        var hp = metresOf(ev);
        if (placing()) { if (hp) { ghostAt(hp); showReadout(hp); } else { ghostAt(null); showReadout(null); clearHot(); } }
        else if (o.mode !== 'static') hover(hits(hp)[0] || null);
        return;
      }
      var pt = metresOf(ev);
      if (!pt) return;
      // a marker moves only once the finger really travels (a tap is a tap)
      if (!drag.moved && drag.id && Math.abs(ev.clientX - drag.x0) + Math.abs(ev.clientY - drag.y0) < 6) return;
      drag.moved = true;
      if (drag.id) {
        var el = markerMap[drag.id];
        if (el) { var v = toView(pt.x, pt.y); el.setAttribute('transform', 'translate(' + F(v[0]) + ' ' + F(v[1]) + ')'); }
      } else ghostAt(pt);
      showReadout(pt);
    }
    function onUp(ev) {
      if (!drag || other(ev)) return;
      var d = drag, pt = metresOf(ev);
      drag = null;
      try { svg.releasePointerCapture(ev.pointerId); } catch (e) { /* not supported */ }
      if (d.id) {
        showReadout(null); clearHot();
        if (d.moved && pt && o.onMove) o.onMove(d.id, { x: pt.x, y: pt.y });
        else if (!d.moved && d.tapTo && o.onSelect) o.onSelect(d.tapTo);
        else if (d.moved) setMarkers(lastList, selected); // dropped off the pitch: back where it was
        return;
      }
      ghostAt(null); showReadout(null); clearHot();
      if (pt && o.onPick) o.onPick({ x: pt.x, y: pt.y });
    }
    function onCancel(ev) {
      if (ev && other(ev)) return;
      var d = drag;
      drag = null; ghostAt(null); showReadout(null); clearHot();
      if (d && d.id && d.moved) setMarkers(lastList, selected);
    }
    function onLeave() { if (!drag) { ghostAt(null); showReadout(null); clearHot(); hover(null); } }
    function wire() {
      svg.addEventListener('pointerdown', onDown);
      svg.addEventListener('pointermove', onMove);
      svg.addEventListener('pointerup', onUp);
      svg.addEventListener('pointercancel', onCancel);
      svg.addEventListener('pointerleave', onLeave);
      // a long press on the pitch is a mark being aimed, never the browser's menu
      svg.addEventListener('contextmenu', function (ev) { if (o.mode !== 'static') ev.preventDefault(); });
    }
    // markers: added, moved, removed and dimmed in place — never redrawn wholesale
    function setMarkers(list, sel) {
      list = list || [];
      lastList = list;
      var seen = {};
      list.forEach(function (m) {
        if (!m || m.ft || m.x == null) return;
        seen[m.id] = 1;
        var el = markerMap[m.id], sig = m.outcome + '|' + m.x + '|' + m.y;
        if (el && el.getAttribute('data-sig') !== sig) { el.parentNode.removeChild(el); el = null; }
        if (!el) {
          var tmp = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
          tmp.innerHTML = markerSvg(m, false);
          el = tmp.firstChild;
          el.setAttribute('data-sig', sig);
          marks.appendChild(el);
          markerMap[m.id] = el;
        } else if (el.getAttribute('transform') !== el.getAttribute('data-at')) {
          el.setAttribute('transform', el.getAttribute('data-at'));
        }
        el.classList.toggle('pmap-off', !!m.dim);
        el.classList.toggle('pmap-faint', !!m.faint);
      });
      Object.keys(markerMap).forEach(function (id) {
        if (seen[id]) return;
        var el = markerMap[id];
        delete markerMap[id];
        el.classList.add('pmap-gone');
        setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 220);
      });
      if (hovered && !markerMap[hovered]) hovered = null;
      select(sel === undefined ? selected : sel);
    }
    function select(id) {
      selected = id || null;
      Object.keys(markerMap).forEach(function (mid) { markerMap[mid].classList.toggle('pmap-sel', mid === selected); });
      var el = selected && markerMap[selected];
      if (el && el.parentNode && el.parentNode.lastChild !== el) el.parentNode.appendChild(el); // on top
    }
    // the drop-in for a mark just placed
    function drop(id) {
      var el = markerMap[id];
      if (!el) return;
      el.classList.remove('pmap-new'); void el.getBoundingClientRect(); el.classList.add('pmap-new');
      setTimeout(function () { el.classList.remove('pmap-new'); }, 700);
    }
    function update(n) {
      for (var key in (n || {})) o[key] = n[key];
      var had = svg;
      build();
      if (svg !== had) { wire(); if (lastList.length) setMarkers(lastList, selected); }
      svg.classList.toggle('pmap-capture', placing());
    }
    build(); wire();
    if (o.fit) {
      var RO = (doc.defaultView || window).ResizeObserver;
      if (RO) { fitObs = new RO(fitSoon); fitObs.observe(host); }
      fitHost();
    }
    return {
      el: wrap, update: update, setMarkers: setMarkers, select: select, drop: drop, ghostAt: function (p) { ghostAt(p); },
      options: function () { return o; },
      fitTo: fitTo, fitFor: fitFor, size: function () { return fitSize; },
      destroy: function () {
        if (fitObs) { fitObs.disconnect(); fitObs = null; }
        var win = doc.defaultView || window;
        if (fitRaf) { if (win.cancelAnimationFrame) win.cancelAnimationFrame(fitRaf); else clearTimeout(fitRaf); fitRaf = 0; }
        host.innerHTML = '';
      }
    };
  }

  /* ================================================================
     10. IN A BROWSER: the charts — rows patched in place, so a bar
     grows to its new width instead of being redrawn
     rows: [{ id, label, value (0-100 width), text, sub, color }]
     ================================================================ */
  function patchBars(box, rows) {
    if (!box) return;
    var doc = box.ownerDocument || document;
    var have = {};
    Array.prototype.forEach.call(box.querySelectorAll('.pmap-bar'), function (r) { have[r.getAttribute('data-id')] = r; });
    var keep = {};
    rows.forEach(function (row, i) {
      var el = have[row.id];
      if (!el) {
        el = doc.createElement('div');
        el.className = 'pmap-bar';
        el.setAttribute('data-id', row.id);
        el.innerHTML = '<div class="pmap-bar-l"></div><div class="pmap-bar-t"><i></i></div><div class="pmap-bar-v"></div><div class="pmap-bar-s"></div>';
        box.appendChild(el);
      }
      keep[row.id] = 1;
      if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null);
      el.querySelector('.pmap-bar-l').textContent = row.label;
      var bar = el.querySelector('.pmap-bar-t i');
      bar.style.width = clamp(num(row.value), 0, 100) + '%';
      if (row.color) bar.style.background = row.color;
      el.querySelector('.pmap-bar-v').textContent = row.text;
      el.querySelector('.pmap-bar-s').textContent = row.sub || '';
      el.classList.toggle('pmap-zero', !num(row.value));
    });
    Object.keys(have).forEach(function (id) { if (!keep[id]) have[id].parentNode.removeChild(have[id]); });
  }
  function ringSvg(p, size) {
    size = size || 64;
    var r = 26, c = 2 * Math.PI * r, v = clamp(num(p), 0, 100);
    return '<svg class="pmap-ring" viewBox="0 0 64 64" width="' + size + '" height="' + size + '"><circle cx="32" cy="32" r="' + r + '" class="pmap-ring-bg"/>'
      + '<circle cx="32" cy="32" r="' + r + '" class="pmap-ring-fg" stroke-dasharray="' + F(c * v / 100) + ' ' + F(c) + '" transform="rotate(-90 32 32)"/>'
      + '<text x="32" y="36" text-anchor="middle" class="pmap-ring-t">' + Math.round(v) + '%</text></svg>';
  }

  /* ================================================================
     11. IN A BROWSER: the PROFILE STORE
     A bowler is set up once: the profile lives on the player's own record
     on the server (players.bowling, by permanent player id — see
     /api/players/bowling in server.js). Here: what this laptop knows
     (cache, kept in localStorage so a refresh or an offline spell keeps
     it), the lookups, and an outbox for saves — a save leaves the outbox
     only when the server says it is stored; it is sent again 2 s, 5 s,
     15 s, 30 s, then every minute.
     opts: { storage, fetch(url, init), url(path) (adds the uid),
             ownerUid(), toast(msg, ms), onChange() }
     ================================================================ */
  function createProfileStore(opts) {
    opts = opts || {};
    var ST = opts.storage || null, CK = 'cricket-bowler-profiles', OK = 'cricket-bowler-profile-outbox';
    var RETRY = [2000, 5000, 15000, 30000, 60000];
    function load(key) { try { var v = ST && JSON.parse(ST.getItem(key) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (e) { return {}; } }
    function save(key, v) { try { if (ST) ST.setItem(key, JSON.stringify(v)); } catch (e) { /* storage full: memory still has it */ } }
    var cache = load(CK), outbox = load(OK), asked = {}, inflight = {}, flushing = false, timer = null, step = 0, seq = 0, signedOutSaid = false;
    function keysOf(p) {
      var out = [];
      if (p && p.id) out.push('id:' + str(p.id));
      if (p && lower(p.name)) out.push('n:' + lower(p.name));
      return out;
    }
    function changed() { if (opts.onChange) { try { opts.onChange(); } catch (e) { /* the page's own problem */ } } }
    // A player with an id is decided by that id's own record once there is
    // one (even "no profile"); the name is only a fallback before that, and
    // never the record of another player who has the same name (another id).
    function get(p) {
      var ks = keysOf(p), pid = p && p.id ? str(p.id) : '';
      for (var i = 0; i < ks.length; i++) {
        var c = cache[ks[i]];
        if (!c) continue;
        if (pid && i === 0) return c.profile ? cleanProfile(c.profile) : null;
        if (pid && c.id && str(c.id) !== pid) continue;
        if (c.profile) return cleanProfile(c.profile);
      }
      return null;
    }
    // looked up already (with or without a profile)? — by its id, when it has one
    function known(p) {
      var ks = keysOf(p);
      if (p && p.id) return !!cache[ks[0]];
      for (var i = 0; i < ks.length; i++) if (cache[ks[i]]) return true;
      return false;
    }
    function remember(p, profile, at) {
      var rec = { profile: profile || null, at: at || Date.now(), id: p && p.id ? str(p.id) : null };
      keysOf(p).forEach(function (k) { cache[k] = rec; });
    }
    // A player whose answer is still on its way (asked by another lookup — the
    // whole side's, say) is not asked twice: the promise waits for that answer.
    function lookup(players, force) {
      var waits = [], want = [];
      (players || []).forEach(function (p) {
        if (!p || !(p.id || lower(p.name)) || want.length >= 60) return;
        var k = keysOf(p)[0];
        if (!force && asked[k]) { if (inflight[k] && waits.indexOf(inflight[k]) < 0) waits.push(inflight[k]); return; }
        asked[k] = 1;
        want.push(p);
      });
      var waitOthers = function (v) { return waits.length ? Promise.all(waits).then(function () { return v; }) : v; };
      if (!want.length || !opts.fetch || !opts.ownerUid || !opts.ownerUid()) {
        want.forEach(function (p) { delete asked[keysOf(p)[0]]; });
        return Promise.resolve(waitOthers(false));
      }
      var ks = want.map(function (p) { return keysOf(p)[0]; });
      var req = ask(want).then(function (v) { ks.forEach(function (k) { if (inflight[k] === req) delete inflight[k]; }); return v; });
      ks.forEach(function (k) { inflight[k] = req; });
      return req.then(waitOthers);
    }
    function ask(want) {
      return opts.fetch(opts.url('/api/players/bowling/lookup'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ players: want.map(function (p) { return { id: p.id || null, name: str(p.name).trim() }; }) })
      }).then(function (res) { return res.json().then(function (d) { return { ok: res.ok, d: d }; }); }).then(function (r) {
        if (!r.ok || !r.d || !Array.isArray(r.d.players)) { want.forEach(function (p) { delete asked[keysOf(p)[0]]; }); return false; }
        var any = false;
        r.d.players.forEach(function (row, i) {
          var p = want[i];
          if (!p) return;
          var pending = keysOf(p).some(function (k) { return outbox[k]; });
          if (pending) return; // a save of ours is still on its way: it wins
          var prof = cleanProfile(row && row.profile);
          var before = JSON.stringify(get(p));
          remember(p, prof, Date.now());
          if (row && row.playerId) remember({ id: row.playerId }, prof, Date.now());
          if (JSON.stringify(prof) !== before) any = true;
        });
        save(CK, cache);
        if (any) changed();
        return true;
      }).catch(function () { want.forEach(function (p) { delete asked[keysOf(p)[0]]; }); return false; });
    }
    function setProfile(p, profile) {
      var clean = cleanProfile(profile);
      if (!p || !(p.id || lower(p.name))) return false;
      remember(p, clean, Date.now());
      save(CK, cache);
      changed();
      if (!opts.ownerUid || !opts.ownerUid()) {
        if (!signedOutSaid && opts.toast) { signedOutSaid = true; opts.toast('⚠️ Not signed in — the bowling profile is kept on this laptop only, not on the player\'s profile', 6000); }
        return true;
      }
      outbox[keysOf(p)[0]] = { id: p.id || null, name: str(p.name).trim(), profile: clean, seq: Date.now() + '-' + (++seq) };
      save(OK, outbox);
      step = 0;
      flush();
      return true;
    }
    function flush() {
      if (flushing || !opts.fetch || !opts.ownerUid || !opts.ownerUid()) return Promise.resolve();
      var sent = Object.keys(outbox).slice(0, 40).map(function (k) { return [k, outbox[k]]; });
      if (!sent.length) return Promise.resolve();
      flushing = true;
      clearTimeout(timer);
      var retry = false;
      return opts.fetch(opts.url('/api/players/bowling'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ players: sent.map(function (e) { return { id: e[1].id, name: e[1].name, profile: e[1].profile }; }) })
      }).then(function (res) {
        return res.json().catch(function () { return null; }).then(function (d) {
          if (res.ok && d && Array.isArray(d.players) && d.players.length === sent.length) {
            var saved = [], refused = [];
            d.players.forEach(function (r, i) {
              var k = sent[i][0], v = sent[i][1];
              if (!outbox[k] || outbox[k].seq !== v.seq) return; // changed again meanwhile — that one goes next
              delete outbox[k];
              if (r && r.ok) { saved.push(v.name || 'Bowler'); if (r.playerId) remember({ id: r.playerId }, v.profile, Date.now()); }
              else refused.push(v.name || 'Bowler');
            });
            save(OK, outbox); save(CK, cache);
            step = 0;
            if (saved.length && opts.toast) opts.toast('✅ Bowling profile saved: ' + saved.join(', ') + ' — loads by itself in every later match', 4500);
            if (refused.length && opts.toast) opts.toast('⚠️ Bowling profile not saved to the player: ' + refused.join(', ') + ' — kept on this laptop', 7000);
          } else if (res.status === 401 || res.status === 403) {
            sent.forEach(function (e) { delete outbox[e[0]]; });
            save(OK, outbox);
            if (opts.toast) opts.toast('🚫 This account cannot save player profiles — the bowling profile is kept on this laptop only', 7000);
          } else retry = true;
        });
      }).catch(function () { retry = true; }).then(function () {
        flushing = false;
        if (Object.keys(outbox).length) {
          if (retry) {
            if (step === 0 && opts.toast) opts.toast('⏳ Bowling profile not saved yet (no connection) — trying again by itself', 5000);
            timer = setTimeout(flush, RETRY[Math.min(step++, RETRY.length - 1)]);
          } else flush();
        }
      });
    }
    return {
      get: get, known: known, lookup: lookup, set: setProfile, flush: flush,
      pending: function () { return Object.keys(outbox).length; },
      kindOf: function (p) { return groupOf(get(p)); }
    };
  }

  /* ================================================================
     12. IN A BROWSER: the PITCH SAVE QUEUE — a mark goes onto the
     ball-log row at once (the live state), and to the stored delivery
     through the socket ('setBallPitch'), kept in memory (and copied to
     localStorage for a reload) until the server confirms — the same
     promise the wagon wheel's shot gets. Marking a ball again replaces
     its queued mark; clearing sends a clear.
     opts: { storage, emit(payload, ack), connected() }
     ================================================================ */
  function createPitchQueue(opts) {
    opts = opts || {};
    var KEY = 'cricket-ball-pitch-queue', ST = opts.storage || null, q = null, inFlight = {};
    function load() {
      if (!q) { try { var v = ST && JSON.parse(ST.getItem(KEY) || '[]'); q = Array.isArray(v) ? v : []; } catch (e) { q = []; } }
      return q.slice();
    }
    function store(list) { q = list.slice(-2000); try { if (ST) ST.setItem(KEY, JSON.stringify(q.slice(-400))); } catch (e) { /* memory keeps it */ } }
    function put(matchId, uid, pitch) {
      if (!uid) return;
      var list = load().filter(function (x) { return x.uid !== uid; });
      list.push({ uid: str(uid), matchId: str(matchId), pitch: pitch ? cleanPitch(pitch) : null, at: Date.now() });
      store(list);
      flush();
    }
    function flush() {
      if (!opts.emit || (opts.connected && !opts.connected())) return;
      var now = Date.now();
      var list = load().filter(function (x) { return now - (x.at || now) < 24 * 3600 * 1000; });
      store(list);
      list.forEach(function (x) {
        // one send at a time per mark: a mark waiting for its answer is not sent again
        var tag = x.uid + '@' + x.at;
        if (inFlight[tag] && now - inFlight[tag] < 15000) return;
        inFlight[tag] = now;
        opts.emit({ matchId: x.matchId, ballUid: x.uid, pitch: x.pitch }, function (ack) {
          delete inFlight[tag];
          if (ack && (ack.ok || (ack.retry === false && !ack.locked))) store(load().filter(function (y) { return !(y.uid === x.uid && y.at === x.at); }));
        });
      });
    }
    return { put: put, flush: flush, size: function () { return load().length; }, items: load };
  }

  /* ================================================================
     13. IN A BROWSER: THE PANEL — the bowler card (who is bowling, their
     profile, the bowlers of the side, and the last ball's pitch), the
     full Pitch Map sheet (filters, markers, details, analysis, every
     delivery to review or correct) and the profile editor.

     The panel hands over what it already has (host):
       anchor()        the card goes right after this element
       isOn()          the Bowler Type & Pitch Map switch (Match Setup)
       balls()         the ball log
       innings()       the live innings number
       inningsList()   [{ no, label, team (batting side) }]
       current()       { bowler: {name,id}, bowlingTeam, color, superOver }
       bowlers()       the fielding side's bowlers: [{ name, id, fig, active }]
       handOf(player)  'R' | 'L'
       setHand(player, hand)
       savePitch(entry, pitch|null)   onto the ball log + the queue
       chooseBowler(name, id)         the panel's own Set Bowler
       profiles        createProfileStore(...)
       toast(msg, ms)
       teamName(key)   optional: { name, short } of a ball's battingTeam (for the Super Over tabs)
     ================================================================ */
  function createPanelUI(host) {
    var doc = host.doc || document;
    var ui = { card: null, sheet: null, prof: null, quick: null };
    var cardView = null, sheetView = null, cardSig = '', lastDropped = null, capTarget = null, capNewest = null;
    var sh = { open: false, key: '', bowler: '', filter: 'all', hand: '', tab: 'analysis', sel: null, placeFor: null, viewHand: 'R' };
    injectCss(doc);

    function on() { try { return !!host.isOn(); } catch (e) { return false; } }
    function balls() { try { return host.balls() || []; } catch (e) { return []; } }
    function copy(m) { var n = {}; for (var kk in m) n[kk] = m[kk]; return n; }
    // the newest deliveries of what is being bowled now: this innings, or this Super Over
    function recent(n) {
      var log = balls(), inn = num(host.innings()), out = [], first = null;
      for (var i = log.length - 1; i >= 0 && out.length < n; i--) {
        var e = log[i];
        if (!isDelivery(e)) continue;
        if (!first) {
          if (isRegulation(e) && num(e.innings || 1) !== inn) return [];
          first = e;
        } else if (phaseKeyOf(e) !== phaseKeyOf(first)) break;
        out.unshift(e);
      }
      return out;
    }
    function lastDelivery() { var r = recent(1); return r.length ? r[0] : null; }
    function entryById(id) { var log = balls(); for (var i = log.length - 1; i >= 0; i--) if (log[i] && str(log[i].deliveryId) === str(id)) return log[i]; return null; }
    function kindOfName(name, e) {
      var prof = host.profiles && host.profiles.get({ name: name, id: (e && e.bowlerId) || null });
      return prof ? groupOf(prof) : null;
    }
    function handOfEntry(e) {
      if (e && e.pitch && e.pitch.hand) return e.pitch.hand;
      return host.handOf({ id: e && e.strikerId, name: e && e.striker }) === 'L' ? 'L' : 'R';
    }
    // a mark is kept as the bowler saw it; drawn for a batter of the other hand it is mirrored,
    // so the off side is always where the drawing says it is
    function drawn(m, viewHand) { var n = copy(m); if (m.x != null && m.hand && m.hand !== viewHand) n.x = -m.x; return n; }
    function stored(x, entryHand, viewHand) { return entryHand !== viewHand ? -x : x; }

    /* ---------------- the card ---------------- */
    function ensureCard() {
      if (ui.card && ui.card.isConnected) return ui.card;
      var anchor = host.anchor();
      if (!anchor || !anchor.parentNode) return null;
      var c = doc.createElement('div');
      c.className = 'card pmap-card pmap-ui';
      c.id = 'card-pitch';
      c.hidden = true;
      c.innerHTML = '<h2>🎯 Bowler &amp; Pitch Map <span class="note">— optional, never holds up scoring</span>'
        + '<button type="button" class="pmap-open" data-pmap-open>⤢ Open pitch map</button></h2>'
        + '<div class="pmap-hero" id="pmap-hero"></div>'
        + '<div class="pmap-bowlers" id="pmap-bowlers" role="list" aria-label="Bowlers"></div>'
        + '<div class="pmap-cap">'
        + '  <div class="pmap-cap-head"><span class="pmap-kick" id="pmap-cap-kick">Last ball</span><span class="pmap-res" id="pmap-cap-res"></span></div>'
        + '  <div class="pmap-cap-body"><div class="pmap-cap-pitch" id="pmap-cap-pitch"></div>'
        + '    <div class="pmap-cap-side">'
        + '      <div class="pmap-cap-read" id="pmap-cap-read"><b>Tap where it pitched</b><span>Optional — scoring never waits</span></div>'
        + '      <div id="pmap-cap-q"></div>'
        + '      <div class="pmap-cap-balls" id="pmap-cap-balls" aria-label="Which ball to mark"></div>'
        + '      <div class="pmap-cap-row">'
        + '        <div class="pmap-seg pmap-seg-sm" id="pmap-cap-hand" aria-label="Batter"><button type="button" data-h="R">RHB</button><button type="button" data-h="L">LHB</button></div>'
        + '        <button type="button" class="pmap-btn pmap-soft pmap-btn-sm" data-pmap-clear>Clear</button>'
        + '      </div>'
        + '      <div class="pmap-cov" id="pmap-cov"></div>'
        + '    </div></div></div>';
      anchor.parentNode.insertBefore(c, anchor.nextSibling);
      ui.card = c;
      cardSig = '';   // a card made again (the old one left the page) is filled in at once, not when something next changes
      cardView = createView(c.querySelector('#pmap-cap-pitch'), { range: 'batting', rail: false, mode: 'capture', uid: 'pmapc', hand: 'R', k: 'pace', onPick: capturePick });
      c.addEventListener('click', onCardClick);
      return c;
    }
    function heroHtml(cur) {
      var b = cur && cur.bowler;
      if (!b || !b.name) return '<div class="pmap-hero-empty">No bowler set — choose who bowls this over (Set / Change Bowler, or Bowl below).</div>';
      var prof = host.profiles.get(b), txt = profileText(prof), vars = variationLabels(prof), st = profileStatus(prof);
      var row = (host.bowlers() || []).filter(function (x) { return x.active; })[0];
      var miss = st.missing.map(function (m) { return m === 'arm' ? 'arm' : 'type'; }).join(' & ');
      var status = st.state === 'complete' ? '<span class="pmap-st pmap-st-ok" title="Arm and type saved on the player">✓ Profile saved</span>'
        : st.state === 'partial' ? '<span class="pmap-st pmap-st-part" title="Saved, but not complete">Incomplete · ' + esc(miss) + ' missing</span>'
          : '<span class="pmap-st pmap-st-none" title="No bowling profile saved for this player yet">Not set up</span>';
      return '<div class="pmap-av" style="--tc:' + esc(cur.color || '#ff7a00') + '">' + esc(initials(b.name)) + '</div>'
        + '<div class="pmap-hero-m"><div class="pmap-hero-n">' + esc(b.name) + ' <span class="pmap-live"><i></i>BOWLING</span>' + status + '</div>'
        + '<div class="pmap-hero-p">' + (txt ? esc(txt) : '<span class="pmap-dim">Bowling type not set yet</span>') + (row && row.fig ? ' <span class="pmap-fig">· ' + esc(row.fig) + '</span>' : '') + '</div>'
        + (vars.length ? '<div class="pmap-chips">' + vars.slice(0, 6).map(function (v) { return '<span class="pmap-chip">' + esc(v) + '</span>'; }).join('') + (vars.length > 6 ? '<span class="pmap-chip pmap-more">+' + (vars.length - 6) + '</span>' : '') + '</div>' : '')
        + '</div>'
        + '<button type="button" class="pmap-btn ' + (st.state === 'complete' ? 'pmap-soft' : 'pmap-cta') + '" data-pmap-prof="' + esc(b.name) + '" data-pmap-pid="' + esc(b.id || '') + '">'
        + (st.state === 'complete' ? 'Edit' : st.state === 'partial' ? 'Complete profile' : '＋ Set up bowler') + '</button>';
    }
    function bowlersHtml() {
      var list = host.bowlers() || [];
      if (!list.length) return '';
      return list.map(function (b) {
        var prof = host.profiles.get(b), st = profileStatus(prof).state;
        return '<div class="pmap-bw' + (b.active ? ' on' : '') + '" role="listitem">'
          + '<div class="pmap-bw-av">' + esc(initials(b.name)) + '</div>'
          + '<div class="pmap-bw-m"><b>' + esc(b.name) + '</b><span><i class="pmap-sd pmap-sd-' + st + '" title="' + (st === 'complete' ? 'Profile saved' : st === 'partial' ? 'Profile incomplete' : 'Not set up') + '"></i>'
          + esc(profileShort(prof) || 'Type not set') + '</span><span class="pmap-fig">' + esc(b.fig || '') + '</span></div>'
          + (b.active ? '<span class="pmap-bw-now">Bowling</span>' : '<button type="button" class="pmap-bw-go" data-pmap-bowl="' + esc(b.name) + '" data-pmap-pid="' + esc(b.id || '') + '" title="' + esc(b.name) + ' bowls now (the panel\'s own Set Bowler)">Bowl</button>')
          + '</div>';
      }).join('');
    }
    function target(list) {
      if (capTarget) for (var i = 0; i < list.length; i++) if (str(list[i].deliveryId) === capTarget) return list[i];
      return list.length ? list[list.length - 1] : null;
    }
    function render(force) {
      var c = ensureCard();
      if (!c) return;
      if (!on()) { if (!c.hidden) c.hidden = true; cardSig = ''; if (sh.open) closeSheet(); if (qk.id) closeQuick(); return; }
      var cur = host.current() || {}, list = recent(6), newest = list.length ? str(list[list.length - 1].deliveryId) : null;
      // a new ball: the card follows it (an older ball stays picked only until the next delivery)
      if (newest !== capNewest) { capNewest = newest; capTarget = null; }
      var e = target(list);
      var bl = host.bowlers() || [];
      var sig = [cur.bowler && cur.bowler.name, cur.bowler && cur.bowler.id, cur.color, capTarget,
        list.map(function (x) { return x.deliveryId + ':' + x.ballType + ':' + x.runs + ':' + x.bowler + ':' + JSON.stringify(x.pitch || null); }).join(','),
        balls().length, bl.map(function (b) { return b.name + b.fig + (b.active ? '*' : '') + profileShort(host.profiles.get(b)); }).join(','),
        JSON.stringify(host.profiles.get(cur.bowler || {})), e ? handOfEntry(e) : '', e ? kindOfName(e.bowler, e) : ''].join('|');
      if (c.hidden) c.hidden = false;
      if (!force && sig === cardSig) return;
      cardSig = sig;
      var hero = c.querySelector('#pmap-hero'), hh = heroHtml(cur);
      if (hero.innerHTML !== hh) hero.innerHTML = hh;
      var strip = c.querySelector('#pmap-bowlers'), sb = bowlersHtml();
      if (strip.innerHTML !== sb) strip.innerHTML = sb;
      strip.hidden = !sb;
      renderCapture(e, list);
      if (sh.open) renderSheet();
      if (qk.id) renderQuick();
    }
    function renderCapture(e, list) {
      var c = ui.card, kick = c.querySelector('#pmap-cap-kick'), res = c.querySelector('#pmap-cap-res'), read = c.querySelector('#pmap-cap-read');
      var hand = e ? handOfEntry(e) : 'R';
      var k = e ? (kindOfName(e.bowler, e) || (e.pitch && e.pitch.k) || 'pace') : 'pace';
      cardView.update({ hand: hand, k: k, mode: e ? 'capture' : 'static' });
      Array.prototype.forEach.call(c.querySelectorAll('#pmap-cap-hand [data-h]'), function (b) { b.classList.toggle('on', b.getAttribute('data-h') === hand); });
      var chips = c.querySelector('#pmap-cap-balls');
      var ch = list.length > 1 ? list.map(function (x) {
        var f = factsOf(x), id = str(x.deliveryId), p = cleanPitch(x.pitch);
        return '<button type="button" class="pmap-tb' + (e && id === str(e.deliveryId) ? ' on' : '') + '" data-cap="' + esc(id) + '" title="' + esc(overText(x) + ' · ' + resultText(x, f) + (p ? ' · ' + describe(p) : ' · not marked')) + '">'
          + '<i class="pmap-ball pmap-o-' + outcomeOf(f) + (p ? ' pmap-mapped' : '') + '">' + esc(ballGlyph(x, f)) + '</i><span>' + esc(overText(x)) + '</span></button>';
      }).join('') : '';
      if (chips.innerHTML !== ch) chips.innerHTML = ch;
      chips.hidden = !ch;
      Array.prototype.forEach.call(c.querySelectorAll('[data-pmap-ft],[data-pmap-clear]'), function (b) { b.disabled = !e; });
      setHtml(c.querySelector('#pmap-cap-q'), quickHtml(e));
      if (!e) {
        kick.textContent = 'No ball yet this innings';
        res.textContent = '';
        res.className = 'pmap-res';
        read.innerHTML = '<b>Tap where it pitched</b><span>after the next ball</span>';
        cardView.setMarkers([]);
        c.querySelector('#pmap-cov').textContent = '';
        return;
      }
      var f = factsOf(e), last = list[list.length - 1] === e;
      kick.textContent = (last ? 'Last ball' : 'Marking') + ' · ' + overText(e) + ' · ' + (e.bowler || 'Bowler not set') + ' to ' + (e.striker || '—');
      res.textContent = resultText(e, f);
      res.className = 'pmap-res pmap-o-' + outcomeOf(f);
      // the bowler's other balls in this spell of the match, faint, for context
      var a = analyse(balls(), { phaseKey: phaseKeyOf(e), bowler: e.bowler, bowlerId: e.bowlerId, superOver: true }, { kindOf: kindOfName });
      var marks = a.markers.filter(function (m) { return m.id !== str(e.deliveryId); }).map(function (m) { var n = drawn(m, hand); n.faint = true; return n; });
      var p = cleanPitch(e.pitch);
      if (p && !p.ft) marks.push(drawn({ id: str(e.deliveryId), x: p.x, y: p.y, hand: p.hand, outcome: outcomeOf(f) }, hand));
      cardView.setMarkers(marks, p && !p.ft ? str(e.deliveryId) : null);
      if (lastDropped === str(e.deliveryId)) { cardView.drop(lastDropped); lastDropped = null; }
      if (p) read.innerHTML = '<b>' + esc(p.ft ? 'Full toss' : lengthZone(classifyLength(p.y, k), k).label) + '</b><span>' + esc(p.ft ? 'did not pitch' : lineZone(classifyLine(p.x, p.hand)).label) + '</span><em>✓ saved</em>';
      else read.innerHTML = pendingRead(e) || '<b>Tap where it pitched</b><span>Optional — scoring never waits</span>';
      var inn = analyse(balls(), { phaseKey: phaseKeyOf(e), superOver: true });
      c.querySelector('#pmap-cov').textContent = 'Marked ' + inn.mapped + ' of ' + inn.total + ' balls ' + (isRegulation(e) ? 'this innings' : 'this Super Over') + ' (' + inn.coverage + '%)';
    }
    function markEntry(e, pitch) {
      if (!e) return;
      var clean = pitch ? cleanPitch(pitch) : null;
      host.savePitch(e, clean);
      lastDropped = clean && !clean.ft ? str(e.deliveryId) : null;
    }
    function capturePick(pt) {
      var e = target(recent(6));
      if (!e) return;
      var hand = handOfEntry(e), k = kindOfName(e.bowler, e) || 'pace';
      pend = { id: null, len: null, line: null };
      markEntry(e, { x: pt.x, y: pt.y, hand: hand, k: k });
      render(true);
    }
    function onCardClick(ev) {
      var t = ev.target.closest ? ev.target.closest('button') : null;
      if (!t || t.disabled) return;
      var e = target(recent(6));
      if (t.hasAttribute('data-pmap-open')) { openSheet(); return; }
      if (t.hasAttribute('data-cap')) { capTarget = t.getAttribute('data-cap'); if (capTarget === capNewest) capTarget = null; render(true); return; }
      if (t.hasAttribute('data-pmap-ft')) { if (e) { pend = { id: null, len: null, line: null }; markEntry(e, { ft: true, hand: handOfEntry(e), k: kindOfName(e.bowler, e) || 'pace' }); render(true); } return; }
      if (t.hasAttribute('data-q-len') || t.hasAttribute('data-q-line')) {
        if (e) { var dl = t.hasAttribute('data-q-len'); quickPick(e, dl ? 'len' : 'line', t.getAttribute(dl ? 'data-q-len' : 'data-q-line')); render(true); }
        return;
      }
      if (t.hasAttribute('data-pmap-clear')) { if (e && e.pitch) { markEntry(e, null); render(true); } return; }
      if (t.hasAttribute('data-h')) {
        if (!e) return;
        setHandOf(e, t.getAttribute('data-h') === 'L' ? 'L' : 'R');
        render(true);
        return;
      }
      if (t.hasAttribute('data-pmap-prof')) { openProfile({ name: t.getAttribute('data-pmap-prof'), id: t.getAttribute('data-pmap-pid') || null }); return; }
      if (t.hasAttribute('data-pmap-bowl')) { host.chooseBowler(t.getAttribute('data-pmap-bowl'), t.getAttribute('data-pmap-pid') || null); render(true); return; }
    }

    function setHandOf(e, h) {
      host.setHand({ id: e.strikerId, name: e.striker }, h);
      var p = cleanPitch(e.pitch);
      // the mark stays where it was drawn: same side of the stumps for the batter
      if (p && !p.ft && p.hand !== h) { p.x = -p.x; p.hand = h; markEntry(e, p); }
      else if (p && p.ft && p.hand !== h) { p.hand = h; markEntry(e, p); }
    }

    /* ---------------- quick choices: a length, then a line ----------------
       For an operator who would rather not aim: one button for the length,
       one for the line, and the ball is saved in the middle of that zone.
       Nothing is saved until both are picked; on a ball already marked, one
       button changes just that half of the mark. */
    var QLINES = ['wideoff', 'outoff', 'off', 'middle', 'leg', 'outleg', 'wideleg'];
    var QLINE_LABEL = { wideoff: 'Wide off', outoff: 'Outside off', off: 'Off stump', middle: 'Middle', leg: 'Leg stump', outleg: 'Outside leg', wideleg: 'Wide leg' };
    var QLINE_OF = { midoff: 'middle', midleg: 'middle' };
    var pend = { id: null, len: null, line: null };
    function r2(v) { return Math.round(v * 100) / 100; }
    function repLen(id, k) {
      var z = lengthZone(id, k);
      if (!z) return null;
      if (!isFinite(z.from)) return r2(z.to * 0.55);
      if (!isFinite(z.to)) return r2(z.from + 1);
      return r2((z.from + z.to) / 2);
    }
    function repOff(id) {
      var z = lineZone(id);
      if (!z) return null;
      if (!isFinite(z.to)) return r2(z.from + 0.2);
      if (!isFinite(z.from)) return r2(z.to - 0.2);
      return r2((z.from + z.to) / 2);
    }
    function xFor(lineId, hand) { var o = repOff(lineId); return hand === 'L' ? o : -o; }
    function pendFor(e) { return e && pend.id === str(e.deliveryId) ? pend : null; }
    function quickHtml(e) {
      if (!e) return '';
      var k = kindOfName(e.bowler, e) || (e.pitch && e.pitch.k) || 'pace', p = cleanPitch(e.pitch), pd = pendFor(e);
      var len = p ? p.length : (pd ? pd.len : null);
      var line = p && !p.ft ? (QLINE_OF[p.line] || p.line) : (pd ? pd.line : null);
      var lens = LENGTHS[k === 'spin' ? 'spin' : 'pace'];
      return '<div class="pmap-q">'
        + '<div class="pmap-q-h">Length</div><div class="pmap-q-row">'
        + lens.map(function (z) { return '<button type="button" class="pmap-q-b' + (len === z.id ? ' on' : '') + '" data-q-len="' + z.id + '" style="--qt:' + ZONE_TINT[z.id] + '"><i></i>' + esc(z.label) + '</button>'; }).join('')
        + '<button type="button" class="pmap-q-b' + (len === 'fulltoss' ? ' on' : '') + '" data-pmap-ft style="--qt:#bf5af2"><i></i>Full toss</button>'
        + '</div><div class="pmap-q-h">Line</div><div class="pmap-q-row">'
        + QLINES.map(function (id) { return '<button type="button" class="pmap-q-b pmap-q-l' + (line === id ? ' on' : '') + '" data-q-line="' + id + '">' + esc(QLINE_LABEL[id]) + '</button>'; }).join('')
        + '</div></div>';
    }
    function pendingRead(e) {
      var pd = pendFor(e);
      if (!pd || (!pd.len && !pd.line)) return '';
      var k = kindOfName(e.bowler, e) || 'pace';
      if (pd.len) return '<b>' + esc(lengthZone(pd.len, k).label) + '</b><span>Now pick the line</span>';
      return '<b>' + esc(QLINE_LABEL[pd.line] || '') + '</b><span>Now pick the length</span>';
    }
    // true once something was saved
    function quickPick(e, dim, val) {
      if (!e) return false;
      var id = str(e.deliveryId), hand = handOfEntry(e), k = kindOfName(e.bowler, e) || 'pace', p = cleanPitch(e.pitch);
      if (dim === 'len' ? !lengthZone(val, k) || val === 'fulltoss' : QLINES.indexOf(val) < 0) return false;
      if (p && !p.ft) {
        var x = p.x, y = p.y;
        if (dim === 'len') y = repLen(val, p.k || k); else x = xFor(val, p.hand);
        pend = { id: null, len: null, line: null };
        markEntry(e, { x: x, y: y, hand: p.hand, k: p.k || k });
        return true;
      }
      if (pend.id !== id) pend = { id: id, len: null, line: null };
      pend[dim] = val;
      if (!pend.len || !pend.line) return false;
      var spot = { x: xFor(pend.line, hand), y: repLen(pend.len, k), hand: hand, k: k };
      pend = { id: null, len: null, line: null };
      markEntry(e, spot);
      return true;
    }

    /* ---------------- the quick pitch popup ----------------
       Opened by the panel after a ball scored on this laptop (after the
       wagon wheel when that opens). Only ever for the newest delivery: a
       newer ball, an undo or the switch going off closes it. Esc skips; any
       other key skips too and goes through, so a scorer typing the next ball
       is never held up. */
    var qk = { id: null, view: null, timer: 0, saved: false };
    function ensureQuick() {
      if (ui.quick && ui.quick.isConnected) return ui.quick;
      var ov = doc.createElement('div');
      ov.className = 'pmap-overlay pmap-ui pmap-quick-ov';
      ov.id = 'pmap-quick-overlay';
      ov.innerHTML = '<div class="pmap-sheet pmap-quick" role="dialog" aria-modal="true" aria-labelledby="pmap-q-title">'
        + '<div class="pmap-head"><div><div class="pmap-kicker" id="pmap-q-kick"></div><h3 id="pmap-q-title">Where did it pitch? <span class="pmap-res" id="pmap-q-res"></span></h3></div>'
        + '<div class="pmap-seg pmap-seg-sm" id="pmap-q-hand" aria-label="Batter"><button type="button" data-h="R">Right-hander</button><button type="button" data-h="L">Left-hander</button></div></div>'
        + '<div class="pmap-q-body"><div class="pmap-q-pitch" id="pmap-q-pitch"></div>'
        + '<div class="pmap-q-side"><div class="pmap-cap-read" id="pmap-q-read"></div><div id="pmap-q-quick"></div>'
        + '<div class="pmap-q-tip">Click the spot on the pitch — or pick a length, then a line.</div></div></div>'
        + '<div class="pmap-q-foot"><button type="button" class="pmap-btn pmap-soft" data-q-skip>Skip for now <kbd>Esc</kbd></button></div></div>';
      doc.body.appendChild(ov);
      ui.quick = ov;
      qk.view = createView(ov.querySelector('#pmap-q-pitch'), { range: 'batting', rail: true, mode: 'capture', uid: 'pmapq', hand: 'R', k: 'pace', onPick: quickSpot });
      ov.addEventListener('click', onQuickClick);
      (doc.defaultView || window).addEventListener('keydown', function (ev) {
        if (!quickOpen()) return;
        if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); closeQuick(); return; }
        var tag = ((ev.target && ev.target.tagName) || '').toLowerCase();
        if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
        if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.key === 'Shift' || ev.key === 'Tab') return;
        closeQuick();
      }, true);
      return ov;
    }
    function quickEntry() {
      if (!qk.id || !on()) return null;
      var e = entryById(qk.id), nw = lastDelivery();
      return e && nw && str(nw.deliveryId) === qk.id ? e : null;
    }
    function openQuick(id) {
      if (!on() || id == null) return false;
      var e = entryById(id), nw = lastDelivery();
      if (!e || !isDelivery(e) || !nw || str(nw.deliveryId) !== str(id)) return false;
      if (cleanPitch(e.pitch)) return false; // already marked (from the phone, or the card)
      ensureQuick();
      clearTimeout(qk.timer);
      qk.id = str(id); qk.saved = false;
      pend = { id: null, len: null, line: null };
      renderQuick();
      ui.quick.classList.remove('show'); void ui.quick.offsetWidth; ui.quick.classList.add('show');
      return true;
    }
    function closeQuick() {
      clearTimeout(qk.timer);
      qk.id = null; qk.saved = false;
      if (pend.id) pend = { id: null, len: null, line: null };
      if (ui.quick) ui.quick.classList.remove('show');
    }
    function quickOpen() { return !!(qk.id && ui.quick && ui.quick.classList.contains('show')); }
    function renderQuick() {
      if (!qk.id) return;
      var e = quickEntry();
      if (!e) { closeQuick(); return; }
      var ov = ui.quick, hand = handOfEntry(e), k = kindOfName(e.bowler, e) || (e.pitch && e.pitch.k) || 'pace', f = factsOf(e), p = cleanPitch(e.pitch);
      qk.view.update({ hand: hand, k: k, mode: qk.saved ? 'static' : 'capture' });
      ov.querySelector('#pmap-q-kick').textContent = 'Over ' + overText(e) + ' · ' + (e.bowler || 'Bowler not set') + ' to ' + (e.striker || '—');
      var res = ov.querySelector('#pmap-q-res');
      res.textContent = resultText(e, f);
      res.className = 'pmap-res pmap-o-' + outcomeOf(f);
      Array.prototype.forEach.call(ov.querySelectorAll('#pmap-q-hand [data-h]'), function (b) { b.classList.toggle('on', b.getAttribute('data-h') === hand); });
      qk.view.setMarkers(p && !p.ft ? [drawn({ id: qk.id, x: p.x, y: p.y, hand: p.hand, outcome: outcomeOf(f) }, hand)] : [], p && !p.ft ? qk.id : null);
      var read = ov.querySelector('#pmap-q-read');
      if (p) read.innerHTML = '<b>' + esc(p.ft ? 'Full toss' : lengthZone(classifyLength(p.y, k), k).label) + '</b><span>' + esc(p.ft ? 'did not pitch' : lineZone(classifyLine(p.x, p.hand)).label) + '</span><em>✓ saved</em>';
      else read.innerHTML = pendingRead(e) || '<b>Click where it pitched</b><span>Optional — scoring never waits</span>';
      setHtml(ov.querySelector('#pmap-q-quick'), quickHtml(e));
    }
    // saved: show it for a moment, then the popup goes
    function quickSaved() {
      var id = qk.id;
      qk.saved = true;
      renderQuick();
      if (qk.view && id) qk.view.drop(id);
      render(true);
      clearTimeout(qk.timer);
      qk.timer = setTimeout(function () { if (qk.id === id) closeQuick(); }, 650);
    }
    function quickSpot(pt) {
      var e = quickEntry();
      if (!e || qk.saved) return;
      pend = { id: null, len: null, line: null };
      markEntry(e, { x: pt.x, y: pt.y, hand: handOfEntry(e), k: kindOfName(e.bowler, e) || 'pace' });
      lastDropped = null;
      quickSaved();
    }
    function onQuickClick(ev) {
      if (ev.target === ui.quick) { closeQuick(); return; }
      var t = ev.target.closest ? ev.target.closest('button') : null;
      if (!t || t.disabled) return;
      if (t.hasAttribute('data-q-skip')) { closeQuick(); return; }
      var e = quickEntry();
      if (!e) { closeQuick(); return; }
      if (qk.saved) return;
      if (t.hasAttribute('data-h')) { setHandOf(e, t.getAttribute('data-h') === 'L' ? 'L' : 'R'); renderQuick(); render(true); return; }
      if (t.hasAttribute('data-pmap-ft')) { pend = { id: null, len: null, line: null }; markEntry(e, { ft: true, hand: handOfEntry(e), k: kindOfName(e.bowler, e) || 'pace' }); lastDropped = null; quickSaved(); return; }
      if (t.hasAttribute('data-q-len') || t.hasAttribute('data-q-line')) {
        var dl = t.hasAttribute('data-q-len');
        if (quickPick(e, dl ? 'len' : 'line', t.getAttribute(dl ? 'data-q-len' : 'data-q-line'))) { lastDropped = null; quickSaved(); }
        else { renderQuick(); render(true); }
      }
    }

    /* ---------------- the Pitch Map sheet ---------------- */
    function ensureSheet() {
      if (ui.sheet && ui.sheet.isConnected) return ui.sheet;
      var ov = doc.createElement('div');
      ov.className = 'pmap-overlay pmap-ui';
      ov.id = 'pmap-overlay';
      ov.innerHTML = '<div class="pmap-sheet pmap-big" role="dialog" aria-modal="true" aria-labelledby="pmap-title">'
        + '<div class="pmap-head"><div><div class="pmap-kicker" id="pmap-kicker">Pitch map</div><h3 id="pmap-title">Bowling analysis</h3></div>'
        + '<div class="pmap-head-r"><div class="pmap-seg" id="pmap-inns"></div><button type="button" class="pmap-x" data-pmap-close aria-label="Close">✕</button></div></div>'
        + '<div class="pmap-bsel" id="pmap-bsel" role="tablist" aria-label="Bowler"></div>'
        + '<div class="pmap-body"><div class="pmap-left">'
        + '  <div class="pmap-filters" id="pmap-filters"></div>'
        + '  <div class="pmap-big-pitch" id="pmap-big-pitch"></div>'
        + '  <div class="pmap-legend" id="pmap-legend"></div>'
        + '  <div class="pmap-ft" id="pmap-ftray"></div>'
        + '</div><div class="pmap-right">'
        + '  <div class="pmap-seg pmap-tabs" id="pmap-tabs"><button type="button" data-tab="analysis">Analysis</button><button type="button" data-tab="details">Ball</button><button type="button" data-tab="balls">Deliveries</button></div>'
        + '  <div class="pmap-pane" id="pmap-pane-analysis"></div><div class="pmap-pane" id="pmap-pane-details" hidden></div><div class="pmap-pane" id="pmap-pane-balls" hidden></div>'
        + '</div></div>'
        + '<div class="pmap-foot"><span class="pmap-note">Every position is kept in real pitch metres · lengths follow the bowler\'s pace or spin scale · the stumps are drawn wider so a line can be marked</span></div>'
        + '</div>';
      doc.body.appendChild(ov);
      ui.sheet = ov;
      sheetView = createView(ov.querySelector('#pmap-big-pitch'), { range: 'full', rail: true, mode: 'review', editable: true, uid: 'pmaps', hand: 'R', k: 'pace',
        onSelect: function (id) { sh.sel = id; sh.placeFor = null; if (id) sh.tab = 'details'; renderSheet(); },
        onMove: function (id, pt) {
          var e = entryById(id); if (!e) return;
          var p = cleanPitch(e.pitch) || {}, h = p.hand || handOfEntry(e);
          markEntry(e, { x: stored(pt.x, h, sh.viewHand), y: pt.y, hand: h, k: kindOfName(e.bowler, e) || p.k || 'pace' });
          host.toast('📍 Moved — ' + describe(e.pitch), 2200);
          renderSheet(); render(true);
        },
        onPick: function (pt) {
          var e = sh.placeFor ? entryById(sh.placeFor) : null;
          if (!e) return;
          var h = handOfEntry(e);
          markEntry(e, { x: stored(pt.x, h, sh.viewHand), y: pt.y, hand: h, k: kindOfName(e.bowler, e) || 'pace' });
          sh.sel = str(e.deliveryId); sh.placeFor = null; sh.tab = 'details';
          renderSheet(); if (sheetView) sheetView.drop(sh.sel); render(true);
        } });
      ov.addEventListener('click', onSheetClick);
      doc.addEventListener('keydown', function (ev) {
        if (!sh.open) return;
        // the sheet is a review tool: keys typed here are for it, never for scoring
        if (ev.key === 'Escape') { ev.preventDefault(); if (sh.placeFor) { sh.placeFor = null; renderSheet(); } else closeSheet(); }
        if (!/^(INPUT|TEXTAREA|SELECT)$/.test((ev.target && ev.target.tagName) || '')) ev.stopImmediatePropagation();
      }, true);
      return ov;
    }
    function inningsChoices() {
      var list = (host.inningsList && host.inningsList()) || [], out = [], seen = {}, so = 0;
      balls().forEach(function (e) {
        if (!isDelivery(e)) return;
        var key = phaseKeyOf(e);
        if (seen[key]) return;
        seen[key] = 1;
        if (isRegulation(e)) {
          var i = list.filter(function (x) { return num(x.no) === num(e.innings || 1); })[0] || { no: num(e.innings || 1), label: 'Innings ' + num(e.innings || 1) };
          out.push({ key: key, label: i.label, short: i.short || i.label });
        } else {
          // "…-SO2-I1": the second Super Over, its first innings
          so++;
          var m = /-SO(\d+)(?:-I\d+)?$/.exec(str(e.superOverInningsId || e.superOverId)), n = m ? m[1] : String(so);
          var team = (host.teamName && e.battingTeam && host.teamName(e.battingTeam)) || null;
          out.push({ key: key, label: 'Super Over ' + n + (team ? ' · ' + team.name + ' batting' : ''), short: 'SO ' + n + (team ? ' · ' + team.short : '') });
        }
      });
      var liveKey = 'R' + num(host.innings() || 1);
      if (!seen[liveKey]) {
        var li = list.filter(function (x) { return num(x.no) === num(host.innings() || 1); })[0];
        out.push({ key: liveKey, label: li ? li.label : 'Innings ' + num(host.innings() || 1), short: li ? (li.short || li.label) : 'Innings ' + num(host.innings() || 1) });
      }
      return out;
    }
    function openSheet(opts) {
      opts = opts || {};
      if (!on()) return;
      var ov = ensureSheet();
      sh.open = true;
      var e = lastDelivery();
      sh.key = opts.key || (e ? phaseKeyOf(e) : 'R' + num(host.innings() || 1));
      var cur = host.current() || {};
      sh.bowler = opts.bowler != null ? opts.bowler : ((cur.bowler && cur.bowler.name) || '');
      sh.sel = null; sh.placeFor = null; sh.filter = 'all'; sh.hand = ''; sh.tab = 'analysis';
      renderSheet();
      ov.classList.remove('show'); void ov.offsetWidth; ov.classList.add('show');
      var who = [];
      balls().forEach(function (b) { if (isDelivery(b) && b.bowler && !who.some(function (w) { return sameName(w.name, b.bowler); })) who.push({ name: b.bowler, id: b.bowlerId || null }); });
      host.profiles.lookup(who);
    }
    function closeSheet() { sh.open = false; sh.placeFor = null; if (ui.sheet) ui.sheet.classList.remove('show'); }
    var FILTERS = [['all', 'All'], ['wicket', 'Wickets'], ['dot', 'Dot balls'], ['boundary', 'Boundaries'],
      ['yorker', 'Yorker'], ['full', 'Full'], ['good', 'Good length'], ['short', 'Short']];
    function passes(m, flt) {
      if (flt === 'all') return true;
      if (flt === 'wicket') return m.wicket;
      if (flt === 'dot') return m.outcome === 'dot';
      if (flt === 'boundary') return m.outcome === 'four' || m.outcome === 'six';
      if (flt === 'short') return m.length === 'short' || m.length === 'bouncer';
      return m.length === flt;
    }
    function setHtml(el, h) { if (el.innerHTML !== h) el.innerHTML = h; }
    function zoneSub(z) { return z.count ? z.runs + (z.runs === 1 ? ' run' : ' runs') + (z.wickets ? ' · ' + z.wickets + (z.wickets === 1 ? ' wkt' : ' wkts') : '') + (z.econ ? ' · econ ' + z.econ : '') : ''; }
    function renderSheet() {
      var ov = ui.sheet;
      if (!ov || !sh.open) return;
      var choices = inningsChoices();
      if (!choices.some(function (i) { return i.key === sh.key; }) && choices.length) sh.key = choices[choices.length - 1].key;
      var ch = choices.filter(function (i) { return i.key === sh.key; })[0] || { key: sh.key, label: 'Innings' };
      ov.querySelector('#pmap-kicker').textContent = 'Pitch map · ' + ch.label;
      var innsEl = ov.querySelector('#pmap-inns');
      setHtml(innsEl, choices.length > 1 ? choices.map(function (i) { return '<button type="button" data-inn="' + esc(i.key) + '" class="' + (i.key === sh.key ? 'on' : '') + '">' + esc(i.short) + '</button>'; }).join('') : '');
      innsEl.hidden = choices.length < 2;
      var fl = { phaseKey: sh.key, superOver: true };
      var all = analyse(balls(), fl, { kindOf: kindOfName });
      if (sh.bowler && !all.bowlers.some(function (b) { return sameName(b.name, sh.bowler); })) sh.bowler = '';
      setHtml(ov.querySelector('#pmap-bsel'), '<button type="button" data-bw="" class="' + (!sh.bowler ? 'on' : '') + '"><b>All bowlers</b><span>' + all.total + ' balls · ' + all.mapped + ' marked</span></button>'
        + all.bowlers.map(function (b) {
          var prof = host.profiles.get(b);
          return '<button type="button" data-bw="' + esc(b.name) + '" class="' + (sameName(sh.bowler, b.name) ? 'on' : '') + '"><b>' + esc(b.name) + '</b><span>' + esc(profileShort(prof) || 'Type not set') + ' · ' + b.overs + ' ov · ' + b.runs + '/' + b.wickets + '</span></button>';
        }).join(''));
      var bowlerRow = sh.bowler ? all.bowlers.filter(function (b) { return sameName(b.name, sh.bowler); })[0] : null;
      var a = sh.bowler ? analyse(balls(), { phaseKey: sh.key, superOver: true, bowler: sh.bowler, bowlerId: bowlerRow && bowlerRow.id }, { kindOf: kindOfName }) : all;
      // the length scale drawn: the bowler's; for all bowlers, spin only when every marked ball is a spinner's
      var kind = sh.bowler ? (kindOfName(sh.bowler, bowlerRow) || 'pace')
        : (a.markers.length && a.markers.every(function (m) { return m.k === 'spin'; }) ? 'spin' : 'pace');
      var handsSeen = {};
      a.markers.forEach(function (m) { if (m.hand) handsSeen[m.hand] = 1; });
      sh.viewHand = sh.hand || (handsSeen.R || !handsSeen.L ? 'R' : 'L');
      var prof = sh.bowler ? host.profiles.get(bowlerRow || { name: sh.bowler }) : null;
      setHtml(ov.querySelector('#pmap-title'), esc(sh.bowler ? (bowlerRow ? bowlerRow.name : sh.bowler) : 'All bowlers') + (prof ? ' <span class="pmap-title-p">' + esc(profileText(prof)) + '</span>' : ''));
      var shown = a.markers.filter(function (m) { return !sh.hand || m.hand === sh.hand; });
      setHtml(ov.querySelector('#pmap-filters'), FILTERS.map(function (f) {
        var n = shown.filter(function (m) { return passes(m, f[0]); }).length;
        return '<button type="button" data-flt="' + f[0] + '" class="' + (sh.filter === f[0] ? 'on' : '') + '">' + esc(f[1]) + ' <i>' + n + '</i></button>';
      }).join('') + '<span class="pmap-seg pmap-seg-sm pmap-hands"><button type="button" data-hand="" class="' + (!sh.hand ? 'on' : '') + '">All</button><button type="button" data-hand="R" class="' + (sh.hand === 'R' ? 'on' : '') + '">RHB</button><button type="button" data-hand="L" class="' + (sh.hand === 'L' ? 'on' : '') + '">LHB</button></span>');
      // the pitch: every mark, the ones outside the filter dimmed (never removed)
      sheetView.update({ hand: sh.viewHand, k: kind, placing: !!sh.placeFor });
      sheetView.setMarkers(shown.map(function (m) { var n = drawn(m, sh.viewHand); n.dim = !passes(m, sh.filter); return n; }), sh.sel);
      ov.querySelector('#pmap-big-pitch').classList.toggle('pmap-placing', !!sh.placeFor);
      var mirrored = !sh.hand && handsSeen.R && handsSeen.L;
      setHtml(ov.querySelector('#pmap-legend'), OUTCOMES.map(function (o2) { var n = shown.filter(function (m) { return m.outcome === o2.id && !m.ft; }).length; return '<span><i style="background:' + o2.color + '"></i>' + esc(o2.label) + ' <b>' + n + '</b></span>'; }).join('')
        + (mirrored ? '<em>Left- and right-handers together: the ' + (sh.viewHand === 'L' ? 'right' : 'left') + '-handers\' balls are mirrored, so the off side is always on the ' + (sh.viewHand === 'L' ? 'right' : 'left') + '</em>' : ''));
      var fts = shown.filter(function (m) { return m.ft; });
      var ftEl = ov.querySelector('#pmap-ftray');
      setHtml(ftEl, fts.length ? '<span class="pmap-ft-l">Full tosses · ' + fts.length + '</span>' + fts.map(function (m) { return '<button type="button" data-sel="' + esc(m.id) + '" class="pmap-ft-b pmap-o-' + m.outcome + (m.id === sh.sel ? ' on' : '') + '" title="' + esc(m.over + ' ' + m.result) + '">' + esc(m.over) + '</button>'; }).join('') : '');
      ftEl.hidden = !fts.length;
      Array.prototype.forEach.call(ov.querySelectorAll('#pmap-tabs [data-tab]'), function (b) { b.classList.toggle('on', b.getAttribute('data-tab') === sh.tab); });
      ['analysis', 'details', 'balls'].forEach(function (t) { ov.querySelector('#pmap-pane-' + t).hidden = sh.tab !== t; });
      if (sh.tab === 'analysis') renderAnalysis(ov.querySelector('#pmap-pane-analysis'), a, kind);
      if (sh.tab === 'details') renderDetails(ov.querySelector('#pmap-pane-details'), a);
      if (sh.tab === 'balls') renderBalls(ov.querySelector('#pmap-pane-balls'), bowlerRow);
    }
    function renderAnalysis(box, a, kind) {
      if (!box.querySelector('.pmap-an')) {
        box.innerHTML = '<div class="pmap-an">'
          + '<div class="pmap-an-top"><div class="pmap-an-ring" id="pmap-an-ring"></div><div class="pmap-an-k" id="pmap-an-k"></div></div>'
          + '<div class="pmap-tiles" id="pmap-an-tiles"></div>'
          + '<div class="pmap-an-cols"><div><div class="pmap-an-h">Length <small id="pmap-an-lsub"></small></div><div class="pmap-bars" id="pmap-an-len"></div></div>'
          + '<div><div class="pmap-an-h">Line <small id="pmap-an-nsub"></small></div><div class="pmap-bars" id="pmap-an-line"></div></div></div>'
          + '<div class="pmap-an-h">Wickets by line &amp; length <small id="pmap-an-gsub"></small></div><div class="pmap-grid" id="pmap-an-grid"></div>'
          + '</div>';
      }
      setHtml(box.querySelector('#pmap-an-ring'), ringSvg(a.coverage, 66) + '<div><b>' + a.mapped + ' of ' + a.total + '</b><span>balls marked</span></div>');
      setHtml(box.querySelector('#pmap-an-k'), [['Overs', a.overs], ['Runs', a.runs], ['Wkts', a.wickets], ['Econ', a.econ], ['Dots', a.dots, a.legal ? a.dotPct + '%' : ''], ['4s · 6s', a.fours + ' · ' + a.sixes], ['Wd · Nb', a.wides + ' · ' + a.noBalls]]
        .map(function (r) { return '<div><span>' + r[0] + '</span><b>' + esc(r[1]) + (r[2] ? ' <small>' + esc(r[2]) + '</small>' : '') + '</b></div>'; }).join(''));
      setHtml(box.querySelector('#pmap-an-tiles'), [['Yorker', a.yorkerPct, a.lengths.yorker.count], ['Good length', a.goodPct, a.lengths.good.count], ['Short', a.shortPct, a.lengths.short.count + a.lengths.bouncer.count]]
        .map(function (t) { return '<div class="pmap-tile"><b>' + (a.mapped ? t[1] + '%' : '–') + '</b><span>' + t[0] + (a.mapped ? ' · ' + t[2] + ' of ' + a.mapped : '') + '</span></div>'; }).join(''));
      box.querySelector('#pmap-an-lsub').textContent = a.mapped ? '— share of ' + a.mapped + ' marked' : '— no balls marked yet';
      box.querySelector('#pmap-an-nsub').textContent = a.pitched ? '— share of ' + a.pitched + ' that pitched' : '';
      var gsub = a.wickets ? (a.wickets === 1 ? '— 1 bowler\'s wicket' : '— ' + a.wickets + ' bowler\'s wickets') : '';
      box.querySelector('#pmap-an-gsub').textContent = gsub;
      patchBars(box.querySelector('#pmap-an-len'), LENGTH_ORDER.map(function (id) {
        var z = a.lengths[id], lz = lengthZone(id, kind);
        return { id: id, label: lz ? lz.label : z.label, value: z.pct, text: z.count ? z.pct + '% · ' + z.count : '–',
          sub: zoneSub(z) };
      }));
      patchBars(box.querySelector('#pmap-an-line'), LINES.map(function (ln) {
        var z = a.lines[ln.id];
        return { id: ln.id, label: ln.label, value: z.pct, text: z.count ? z.pct + '% · ' + z.count : '–',
          sub: zoneSub(z) };
      }));
      var gl = LINES.filter(function (ln) { return a.grid[ln.id]; }), lens = ['yorker', 'full', 'good', 'back', 'short', 'bouncer'];
      var short = { yorker: 'Yorker', full: 'Full', good: 'Good', back: 'Back', short: 'Short', bouncer: kind === 'spin' ? 'Short ball' : 'Bouncer' };
      setHtml(box.querySelector('#pmap-an-grid'), gl.length ? '<table><tr><th></th>' + lens.map(function (id) { return '<th>' + short[id] + '</th>'; }).join('') + '</tr>'
        + gl.map(function (ln) { return '<tr><th>' + esc(ln.short) + '</th>' + lens.map(function (id) { var n = a.grid[ln.id][id] || 0; return '<td class="' + (n ? 'pmap-g-on' : '') + '">' + (n || '') + '</td>'; }).join('') + '</tr>'; }).join('') + '</table>'
        : '<div class="pmap-dim">' + (a.wickets ? 'The wicket balls have no location marked.' : 'No wickets in these balls.') + '</div>');
    }
    function renderDetails(box, a) {
      var m = sh.sel ? a.markers.filter(function (x) { return x.id === sh.sel; })[0] : null;
      var e = sh.sel ? entryById(sh.sel) : null;
      var h;
      if (!m || !e) {
        h = '<div class="pmap-empty"><b>Tap a ball on the pitch</b><span>Its over, batter, line, length and result show here. A picked ball can be dragged to a new spot, marked a full toss or have its location removed. Tap again where balls overlap to step through them.</span></div>';
      } else {
        var f = factsOf(e), lz = lengthZone(m.length, m.k), ln = m.line ? lineZone(m.line) : null;
        h = '<div class="pmap-det">'
          + '<div class="pmap-det-k">Over ' + esc(m.over) + (isRegulation(e) ? ' · innings ' + m.innings : ' · Super Over') + '</div>'
          + '<div class="pmap-det-t">' + esc(m.bowler || 'Bowler not set') + ' <span class="pmap-dim">to</span> ' + esc(m.striker || '—') + ' <span class="pmap-chip">' + (m.hand === 'L' ? 'LHB' : 'RHB') + '</span></div>'
          + '<div class="pmap-det-g">'
          + '<div><span>Length</span><b>' + esc(lz ? lz.label : '–') + '</b></div>'
          + '<div><span>Line</span><b>' + esc(ln ? ln.label : (m.ft ? 'did not pitch' : '–')) + '</b></div>'
          + '<div><span>Runs conceded</span><b>' + f.runs + '</b></div>'
          + '<div><span>Result</span><b class="pmap-o-t pmap-o-' + m.outcome + '">' + esc(resultText(e, f)) + '</b></div>'
          + (f.anyWicket ? '<div class="pmap-wide"><span>Wicket</span><b>' + esc((f.how || 'Out') + ' — ' + (e.dismissedPlayer || e.striker || 'batter') + (f.wicket ? ' · the bowler\'s wicket' : ' · not credited to the bowler')) + '</b></div>' : '')
          + (!m.ft ? '<div class="pmap-wide"><span>Where</span><b>' + fx(m.y, 1) + ' m from the stumps · ' + (Math.abs(m.x) < 0.005 ? 'on the middle-stump line' : fx(Math.abs(m.x) * 100, 0) + ' cm to the ' + (offOffset(m.x, m.hand) > 0 ? 'off side' : 'leg side')) + '</b></div>' : '')
          + '</div>'
          + (host.detailExtra ? str(host.detailExtra(e)) : '')
          + '<div class="pmap-det-a">' + (host.openAnalysis ? '<button type="button" class="pmap-btn" data-anfor="' + esc(m.id) + '">Analysis</button>' : '') + '<button type="button" class="pmap-btn pmap-soft" data-place="' + esc(m.id) + '">Move</button><button type="button" class="pmap-btn pmap-soft" data-ftfor="' + esc(m.id) + '"' + (m.ft ? ' disabled' : '') + '>Full toss</button><button type="button" class="pmap-btn pmap-danger" data-clearfor="' + esc(m.id) + '">Remove location</button></div>'
          + '</div>';
      }
      setHtml(box, h);
    }
    function renderBalls(box, bowlerRow) {
      var list = deliveries(balls(), { phaseKey: sh.key, superOver: true, bowler: sh.bowler || null, bowlerId: bowlerRow && bowlerRow.id });
      var groups = [], cur = null;
      list.forEach(function (e) {
        var ov = str(e.over).split('.')[0], key = ov + '|' + lower(e.bowler);
        if (!cur || cur.key !== key) { cur = { key: key, over: num(ov) + 1, bowler: e.bowler, balls: [] }; groups.push(cur); }
        cur.balls.push(e);
      });
      var h = groups.length ? groups.map(function (g) {
        return '<div class="pmap-ov"><div class="pmap-ov-h">Over ' + g.over + ' <span>' + esc(g.bowler || 'Bowler not set') + '</span></div><div class="pmap-ov-b">'
          + g.balls.map(function (e) {
            var f = factsOf(e), p = cleanPitch(e.pitch), id = str(e.deliveryId);
            return '<button type="button" class="pmap-ball pmap-o-' + outcomeOf(f) + (p ? ' pmap-mapped' : '') + (id === sh.sel || id === sh.placeFor ? ' on' : '') + '" data-ball="' + esc(id) + '" title="' + esc(overText(e) + ' · ' + resultText(e, f) + (p ? ' · ' + describe(p) : ' · no location')) + '">' + esc(ballGlyph(e, f)) + '</button>';
          }).join('') + '</div></div>';
      }).join('') : '<div class="pmap-empty"><b>No deliveries</b><span>in this innings yet.</span></div>';
      setHtml(box, '<div class="pmap-balls-note">Filled = location marked, dashed = not marked. Tap a marked ball to see it, an unmarked one to place it.</div>' + h);
    }
    function onSheetClick(ev) {
      var ov = ui.sheet;
      if (ev.target === ov) { closeSheet(); return; }
      var t = ev.target.closest ? ev.target.closest('button') : null;
      if (!t || t.disabled) return;
      if (t.hasAttribute('data-pmap-close')) { closeSheet(); return; }
      if (t.hasAttribute('data-inn')) { sh.key = t.getAttribute('data-inn'); sh.sel = null; sh.placeFor = null; sh.bowler = ''; renderSheet(); return; }
      if (t.hasAttribute('data-bw')) { sh.bowler = t.getAttribute('data-bw'); sh.sel = null; sh.placeFor = null; renderSheet(); return; }
      if (t.hasAttribute('data-flt')) { sh.filter = t.getAttribute('data-flt'); renderSheet(); return; }
      if (t.hasAttribute('data-hand')) { sh.hand = t.getAttribute('data-hand'); renderSheet(); return; }
      if (t.hasAttribute('data-tab')) { sh.tab = t.getAttribute('data-tab'); renderSheet(); return; }
      if (t.hasAttribute('data-sel')) { sh.sel = t.getAttribute('data-sel'); sh.tab = 'details'; renderSheet(); return; }
      if (t.hasAttribute('data-ball')) {
        var id = t.getAttribute('data-ball'), e = entryById(id);
        if (e && cleanPitch(e.pitch)) { sh.sel = id; sh.placeFor = null; sh.tab = 'details'; }
        else if (e) { sh.placeFor = id; sh.sel = null; host.toast('📍 Tap the pitch where ' + overText(e) + ' pitched (Esc cancels)', 3500); }
        renderSheet(); return;
      }
      if (t.hasAttribute('data-anfor')) { if (host.openAnalysis) host.openAnalysis(t.getAttribute('data-anfor')); return; }
      if (t.hasAttribute('data-place')) { sh.placeFor = t.getAttribute('data-place'); host.toast('📍 Tap the pitch where it pitched (Esc cancels) — or drag the ball', 3000); renderSheet(); return; }
      if (t.hasAttribute('data-ftfor')) { var e2 = entryById(t.getAttribute('data-ftfor')); if (e2) { markEntry(e2, { ft: true, hand: handOfEntry(e2), k: kindOfName(e2.bowler, e2) || 'pace' }); renderSheet(); render(true); } return; }
      if (t.hasAttribute('data-clearfor')) { var e3 = entryById(t.getAttribute('data-clearfor')); if (e3) { markEntry(e3, null); sh.sel = null; host.toast('Location removed — the ball itself is unchanged', 2500); renderSheet(); render(true); } return; }
    }

    /* ---------------- the profile editor ----------------
       Two ways in: the card's Edit / Set up button (openProfile), and the
       new-bowler setup (openSetup), which the panel opens by itself the
       first time a bowler with no saved profile comes on. The setup asks
       only what is still missing (a profile with the arm saved asks just
       the type), and never holds up scoring: Skip, Esc or the next ball's
       key closes it, and that key still scores. */
    var pf = { player: null, draft: null, then: null, touched: false, setup: null, showAll: false, status: null };
    function ensureProf() {
      if (ui.prof && ui.prof.isConnected) return ui.prof;
      var ov = doc.createElement('div');
      ov.className = 'pmap-overlay pmap-prof-ov pmap-ui';
      ov.id = 'pmap-prof';
      ov.innerHTML = '<div class="pmap-sheet pmap-prof" role="dialog" aria-modal="true" aria-labelledby="pmap-prof-title">'
        + '<div class="pmap-head"><div><div class="pmap-kicker" id="pmap-prof-kick">Bowler profile · kept on the player for every match</div><h3 id="pmap-prof-title"></h3></div><button type="button" class="pmap-x" data-pmap-close aria-label="Close">✕</button></div>'
        + '<div class="pmap-plead" id="pmap-prof-lead" hidden></div>'
        + '<div class="pmap-phave" id="pmap-prof-have" hidden></div>'
        + '<div class="pmap-psec" id="pmap-psec-arm"><div class="pmap-psec-t">Bowling arm</div><div class="pmap-seg" id="pmap-arm"><button type="button" data-arm="R">Right arm</button><button type="button" data-arm="L">Left arm</button></div></div>'
        + '<div class="pmap-psec" id="pmap-psec-type"><div class="pmap-psec-t">Bowling type</div><div class="pmap-types" id="pmap-types"></div>'
        + '<input type="text" id="pmap-type-other" class="pmap-in" maxlength="40" placeholder="Describe the bowling type" hidden></div>'
        + '<div class="pmap-psec" id="pmap-psec-vars"><div class="pmap-psec-t">Variations <small id="pmap-vars-hint">pick any — change them any time</small></div><div class="pmap-vars" id="pmap-vars"></div>'
        + '<div class="pmap-add"><input type="text" id="pmap-var-new" class="pmap-in" maxlength="30" placeholder="Add your own variation"><button type="button" class="pmap-btn pmap-soft" data-var-add>Add</button></div></div>'
        + '<div class="pmap-note pmap-pnote" id="pmap-prof-note"></div>'
        + '<div class="pmap-pfoot"><button type="button" class="pmap-btn pmap-soft" data-pmap-close id="pmap-prof-skip">Not now</button><button type="button" class="pmap-btn" data-pmap-save>Save profile</button></div>'
        + '</div>';
      doc.body.appendChild(ov);
      ui.prof = ov;
      ov.addEventListener('click', onProfClick);
      ov.querySelector('#pmap-type-other').addEventListener('input', function (e2) { if (pf.draft) { pf.draft.typeOther = e2.target.value; pf.touched = true; } });
      ov.querySelector('#pmap-var-new').addEventListener('keydown', function (e2) { if (e2.key === 'Enter') { e2.preventDefault(); addCustomVar(); } });
      doc.addEventListener('keydown', function (ev) {
        if (!ov.classList.contains('show')) return;
        var inField = /^(INPUT|TEXTAREA|SELECT)$/.test((ev.target && ev.target.tagName) || '');
        if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); closeProfile('esc'); return; }
        if (inField) return;
        if (pf.setup) {
          // the new-bowler setup never holds up scoring: the next ball's key
          // (a digit, W, S, U…) closes it as skipped and still goes to the panel
          if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.key.length !== 1 || ev.key === ' ') return;
          closeProfile('key');
          return;
        }
        ev.stopImmediatePropagation();
      }, true);
      return ov;
    }
    function fillDraft() {
      var cur = host.profiles.get(pf.player) || {};
      pf.draft = { arm: cur.arm || '', type: cur.type || '', typeOther: cur.typeOther || '', variations: (cur.variations || []).slice(), extra: (cur.extra || []).slice(), desc: cur.desc || '' };
      pf.status = profileStatus(host.profiles.get(pf.player));
      // what the setup asks: only what the saved profile is missing (the
      // variations too when none are saved — they stay optional)
      var part = pf.status.state === 'partial';
      pf.ask = { arm: !part || pf.status.missing.indexOf('arm') >= 0, type: !part || pf.status.missing.indexOf('type') >= 0,
        vars: !part || !((cur.variations || []).length || (cur.extra || []).length) };
      ui.prof.querySelector('#pmap-prof-note').textContent = pf.setup
        ? 'Saved on ' + pf.player.name + '\'s player profile — asked once, never again in a later over, match or tournament. Change it any time from the bowler card.'
        : host.profiles.get(pf.player)
          ? 'Saved on ' + pf.player.name + '\'s player profile — a change here applies to every later match.'
          : 'Set it once — it loads by itself whenever ' + pf.player.name + ' bowls again, in any match or tournament.';
    }
    function openProfile(player, then, setup) {
      if (!player || !player.name) return;
      var ov = ensureProf();
      pf.player = { name: player.name, id: player.id || null };
      pf.then = then || null;
      pf.touched = false;
      pf.setup = setup || null;
      pf.showAll = false;
      ov.classList.toggle('pmap-setup', !!pf.setup);
      ov.querySelector('#pmap-prof-title').textContent = player.name;
      ov.querySelector('#pmap-var-new').value = '';
      var skip = ov.querySelector('#pmap-prof-skip');
      skip.innerHTML = pf.setup ? 'Skip for now <kbd>Esc</kbd>' : 'Not now';
      fillDraft();
      renderProf();
      ov.classList.remove('show'); void ov.offsetWidth; ov.classList.add('show');
      var asked = pf.player;
      // what the server holds for this player (another laptop may have set it)
      host.profiles.lookup([asked], true).then(function (changed) {
        if (changed && pf.player === asked && ov.classList.contains('show') && !pf.touched) {
          fillDraft();
          // set up meanwhile on another laptop: nothing left to ask
          if (pf.setup && pf.status.state === 'complete') { closeProfile('done'); return; }
          renderProf();
        }
      });
    }
    // The new-bowler setup: opts { onSkip(player, how), onSave(player, profile) }.
    // how: 'skip' (the button), 'esc', 'key' (the next ball's key), 'outside'.
    function openSetup(player, opts) {
      if (!player || !player.name || !on()) return false;
      openProfile(player, opts && opts.onSave ? function (who, prof) { opts.onSave(who, prof); } : null, { onSkip: (opts && opts.onSkip) || null });
      return true;
    }
    function setupOpen() { return !!(pf.setup && ui.prof && ui.prof.classList.contains('show')); }
    function setupFor() { return setupOpen() ? { name: pf.player.name, id: pf.player.id, touched: pf.touched } : null; }
    // how: 'esc' | 'key' | 'outside' | 'skip' | 'done' (nothing left to ask) | 'quiet' (the panel took it away)
    function closeProfile(how) {
      var setup = pf.setup, who = pf.player, open = !!(ui.prof && ui.prof.classList.contains('show'));
      if (ui.prof) ui.prof.classList.remove('show');
      pf.touched = false;
      pf.setup = null;
      if (open && setup && setup.onSkip && how !== 'done' && how !== 'quiet' && how !== 'saved') {
        try { setup.onSkip(who, how || 'skip'); } catch (e) { /* the panel's own problem */ }
      }
    }
    function renderProf() {
      var ov = ui.prof, d = pf.draft;
      // the setup asks only what is still missing; what is saved shows as a
      // line above, one tap from changing
      var st = pf.status || { state: 'none', missing: ['arm', 'type'] };
      var partial = !!pf.setup && st.state === 'partial' && !pf.showAll;
      var ask = partial && pf.ask ? pf.ask : { arm: true, type: true, vars: true };
      var askArm = ask.arm, askType = ask.type, askVars = ask.vars;
      ov.querySelector('#pmap-psec-arm').hidden = !askArm;
      ov.querySelector('#pmap-psec-type').hidden = !askType;
      ov.querySelector('#pmap-psec-vars').hidden = !askVars;
      var kick = ov.querySelector('#pmap-prof-kick'), lead = ov.querySelector('#pmap-prof-lead'), have = ov.querySelector('#pmap-prof-have');
      if (pf.setup) {
        kick.textContent = st.state === 'partial' ? 'Bowler profile · finish setting up' : 'New bowler · set up once';
        var miss = st.missing.map(function (m) { return m === 'arm' ? 'bowling arm' : 'bowling type'; });
        lead.innerHTML = st.state === 'partial'
          ? 'Only the missing answer is asked: <b>' + esc(miss.join(' and ')) + '</b>. Variations are optional.'
          : 'First time <b>' + esc(pf.player.name) + '</b> bowls with the pitch map on. Pick the arm and the type — variations are optional.';
        lead.hidden = false;
        var saved = [];
        var cur = host.profiles.get(pf.player);
        if (partial && cur) {
          if (!askArm && cur.arm) saved.push(cur.arm === 'L' ? 'Left arm' : 'Right arm');
          if (!askType && cur.type) saved.push(typeOf(cur.type).id === 'other' ? (cur.typeOther || 'Other') : typeOf(cur.type).label);
          if (!askVars) saved.push(variationLabels(cur).join(', '));
        }
        setHtml(have, saved.length ? '<span>Saved</span><b>' + esc(saved.join(' · ')) + '</b><button type="button" class="pmap-link" data-prof-all>Change</button>' : '');
        have.hidden = !saved.length;
      } else {
        kick.textContent = 'Bowler profile · kept on the player for every match';
        lead.hidden = true; have.hidden = true;
      }
      ov.querySelector('#pmap-vars-hint').textContent = pf.setup ? 'optional — pick any, or none' : 'pick any — change them any time';
      Array.prototype.forEach.call(ov.querySelectorAll('#pmap-arm [data-arm]'), function (b) { b.classList.toggle('on', b.getAttribute('data-arm') === d.arm); });
      var groups = [['pace', 'Pace'], ['spin', 'Spin'], ['', 'Other']];
      setHtml(ov.querySelector('#pmap-types'), groups.map(function (g) {
        return '<div class="pmap-tg">' + g[1] + '</div>' + TYPES.filter(function (t) { return t.group === g[0] && (!t.kept || d.type === t.id); }).map(function (t) {
          return '<button type="button" data-type="' + t.id + '" class="pmap-type' + (d.type === t.id ? ' on' : '') + '"><b>' + esc(t.label) + '</b><span>' + esc(t.aka || (t.group || 'custom')) + '</span></button>';
        }).join('');
      }).join(''));
      var other = ov.querySelector('#pmap-type-other');
      other.hidden = d.type !== 'other' && d.type !== 'otherspin';
      other.placeholder = d.type === 'otherspin' ? 'Describe the spin (optional)' : 'Describe the bowling type';
      if (other.value !== d.typeOther) other.value = d.typeOther;
      setHtml(ov.querySelector('#pmap-vars'), VARIATIONS.filter(function (v) { return !v.kept || d.variations.indexOf(v.id) >= 0; }).map(function (v) { return '<button type="button" data-var="' + v.id + '" class="pmap-var' + (d.variations.indexOf(v.id) >= 0 ? ' on' : '') + '">' + esc(v.label) + '</button>'; }).join('')
        + d.extra.map(function (x, i) { return '<button type="button" data-xvar="' + i + '" class="pmap-var on pmap-xvar" title="Remove">' + esc(x) + ' ✕</button>'; }).join(''));
    }
    function addCustomVar() {
      var inp = ui.prof.querySelector('#pmap-var-new'), t = cleanText(inp.value, 30);
      if (!t) return;
      var known = VARIATIONS.filter(function (v) { return !v.kept && lower(v.label) === lower(t); })[0];
      if (known) { if (pf.draft.variations.indexOf(known.id) < 0) pf.draft.variations.push(known.id); }
      else if (!pf.draft.extra.some(function (x) { return lower(x) === lower(t); }) && pf.draft.extra.length < 8) pf.draft.extra.push(t);
      inp.value = '';
      pf.touched = true;
      renderProf();
    }
    function onProfClick(ev) {
      var ov = ui.prof;
      if (ev.target === ov) { closeProfile('outside'); return; }
      var t = ev.target.closest ? ev.target.closest('button') : null;
      if (!t) return;
      var d = pf.draft;
      if (t.hasAttribute('data-pmap-close')) { closeProfile('skip'); return; }
      if (t.hasAttribute('data-prof-all')) { pf.showAll = true; renderProf(); return; }
      if (t.hasAttribute('data-arm')) {
        d.arm = d.arm === t.getAttribute('data-arm') ? '' : t.getAttribute('data-arm');
        // a left-arm-only type does not stay on a right-arm bowler
        if (d.arm === 'R' && typeOf(d.type) && typeOf(d.type).arm === 'L') d.type = '';
        pf.touched = true; renderProf(); return;
      }
      if (t.hasAttribute('data-type')) {
        var id = t.getAttribute('data-type'), ty = typeOf(id);
        d.type = d.type === id ? '' : id;
        if (d.type && ty && ty.arm) d.arm = ty.arm;
        pf.touched = true; renderProf();
        if (d.type === 'other') ov.querySelector('#pmap-type-other').focus();
        return;
      }
      if (t.hasAttribute('data-var')) { var v = t.getAttribute('data-var'), i = d.variations.indexOf(v); if (i >= 0) d.variations.splice(i, 1); else d.variations.push(v); pf.touched = true; renderProf(); return; }
      if (t.hasAttribute('data-xvar')) { d.extra.splice(num(t.getAttribute('data-xvar')), 1); pf.touched = true; renderProf(); return; }
      if (t.hasAttribute('data-var-add')) { addCustomVar(); return; }
      if (t.hasAttribute('data-pmap-save')) {
        var clean = cleanProfile(d);
        if (!clean) { host.toast('Pick the arm or the type first — or "' + (pf.setup ? 'Skip for now' : 'Not now') + '"', 2600); return; }
        host.profiles.set(pf.player, clean);
        var who = pf.player, then = pf.then;
        // the panel keeps this match's copy of the profile (its report shows it)
        if (host.profileSaved) { try { host.profileSaved(who, clean); } catch (e) { /* the panel's own problem */ } }
        closeProfile('saved');
        render(true);
        if (sh.open) renderSheet();
        if (then) then(who, clean);
        return;
      }
    }

    /* ---------------- 📱 the phone remote ----------------
       What a paired phone shows (cricket-remote-host.js passes it on) and a
       mark it sends back: the newest balls of what is being bowled now, each
       named by its delivery id. A mark for a ball that is no longer one of
       them is refused, never put on another ball. */
    function remoteBall(e) {
      var f = factsOf(e), p = cleanPitch(e.pitch), k = kindOfName(e.bowler, e) || (p && p.k) || 'pace';
      var out = { id: str(e.deliveryId), over: overText(e), glyph: ballGlyph(e, f), result: resultText(e, f), outcome: outcomeOf(f),
        striker: str(e.striker), hand: handOfEntry(e), bowler: str(e.bowler), k: k, mark: null };
      if (p && p.ft) out.mark = { ft: true, hand: p.hand, length: 'fulltoss', text: 'Full toss', sub: 'did not pitch' };
      else if (p) {
        var ln = classifyLine(p.x, p.hand), lg = classifyLength(p.y, k);
        out.mark = { x: p.x, y: p.y, hand: p.hand, line: ln, length: lg, text: lengthZone(lg, k).label, sub: lineZone(ln).label };
      }
      return out;
    }
    function remoteView() {
      if (!on()) return null;
      var list = recent(6).filter(function (e) { return e && e.deliveryId; });
      var cur = host.current() || {}, b = cur.bowler && cur.bowler.name ? cur.bowler : null, prof = b ? host.profiles.get(b) : null;
      var e = list.length ? list[list.length - 1] : null, inn = e ? analyse(balls(), { phaseKey: phaseKeyOf(e), superOver: true }) : null;
      return {
        v: 1,
        bowler: b ? { name: str(b.name), type: prof ? profileText(prof) : '', k: prof ? groupOf(prof) : '' } : null,
        balls: list.map(remoteBall),
        marked: inn ? inn.mapped : 0, total: inn ? inn.total : 0,
        scope: e && !isRegulation(e) ? 'this Super Over' : 'this innings'
      };
    }
    // pick: { x, y, hand } (metres, as drawn on the phone for that hand) | { ft: true } | { clear: true }
    function remoteMark(id, pick) {
      pick = pick || {};
      if (!on()) return { ok: false, error: 'disabled', message: 'The pitch map is switched off on the laptop.' };
      var list = recent(6), e = null;
      for (var i = 0; i < list.length; i++) if (id && str(list[i].deliveryId) === str(id)) e = list[i];
      if (!e) return { ok: false, error: 'stale', message: 'That ball is no longer one of the last balls — nothing was saved.' };
      var hand = handOfEntry(e), k = kindOfName(e.bowler, e) || 'pace';
      if (pick.clear) markEntry(e, null);
      else if (pick.ft) markEntry(e, { ft: true, hand: hand, k: k });
      else {
        var x = typeof pick.x === 'number' ? pick.x : NaN, y = typeof pick.y === 'number' ? pick.y : NaN;
        if (!isFinite(x) || !isFinite(y) || Math.abs(x) > GEOM.maxX + 0.01 || y < -1.25 || y > VIEW.full) return { ok: false, error: 'bad-request', message: 'Tap on the pitch.' };
        // drawn on the phone for the other hand: the same side of the stumps for the batter
        markEntry(e, { x: pick.hand === 'L' || pick.hand === 'R' ? stored(x, hand, pick.hand) : x, y: y, hand: hand, k: k });
      }
      render(true);
      return { ok: true, ball: remoteBall(e) };
    }

    return {
      render: render,
      openSheet: openSheet,
      closeSheet: closeSheet,
      openProfile: openProfile,
      remoteView: remoteView,
      remoteMark: remoteMark,
      // a new bowler: their profile comes from the server once; the promise
      // settles when that answer is in (the panel then decides on the setup)
      bowlerSet: function (p) {
        if (!(p && p.name && on())) return Promise.resolve(false);
        return Promise.resolve(host.profiles.lookup([p])).then(function (r) { render(true); return r; }, function () { return false; });
      },
      sheetOpen: function () { return sh.open; },
      profileOpen: function () { return !!(ui.prof && ui.prof.classList.contains('show')); },
      // the new-bowler setup (the panel opens it; it asks only what is missing)
      openSetup: openSetup,
      setupOpen: setupOpen,
      setupFor: setupFor,
      closeSetup: function () { if (setupOpen()) closeProfile('quiet'); },
      lastDelivery: lastDelivery,
      // the quick popup after a ball scored on the laptop
      openQuick: openQuick,
      closeQuick: closeQuick,
      quickOpen: quickOpen
    };
  }

  /* ================================================================
     14. THE LOOK — one stylesheet, scoped to .pmap-*, on the panel's own
     colours (with fallbacks), light theme included, reduced motion kept.
     ================================================================ */
  var CSS = [
    '.pmap-view{position:relative;}',
    '.pmap-card[hidden],.pmap-view [hidden],.pmap-card [hidden],.pmap-overlay [hidden]{display:none !important;}',
    '.pmap-svg{display:block;width:100%;height:auto;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;overflow:visible;}',
    '.pmap-svg .pmap-edge{fill:none;stroke:rgba(255,255,255,.1);stroke-width:1;}',
    'html[data-theme="light"] .pmap-svg .pmap-edge{stroke:rgba(15,23,42,.16);}',
    '.pmap-svg.pmap-capture{cursor:crosshair;}',
    '.pmap-svg .pmap-len{fill-opacity:.3;transition:fill-opacity .18s ease;}',
    '.pmap-svg .pmap-len.pmap-hot{fill-opacity:.62;}',
    '.pmap-svg .pmap-len-edge{stroke:rgba(255,255,255,.62);stroke-width:.5;}',
    '.pmap-svg .pmap-len-t{fill:#fff;font:800 8.2px system-ui,-apple-system,"SF Pro Text",sans-serif;letter-spacing:1.1px;paint-order:stroke;stroke:rgba(58,38,12,.42);stroke-width:1.15px;stroke-linejoin:round;opacity:.95;}',
    '.pmap-svg .pmap-rail-m{fill:var(--text,#f2f4f8);font:700 7.6px system-ui,-apple-system,"SF Pro Text",sans-serif;}',
    '.pmap-svg .pmap-rail-h{fill:var(--text-dim,#8892a6);font:800 5.2px system-ui,-apple-system,sans-serif;letter-spacing:.5px;}',
    // the whole pitch is drawn smaller for its size: its words a size up, to be read at a glance
    '.pmap-svg.pmap-full .pmap-len-t{font-size:9.6px;}.pmap-svg.pmap-full .pmap-rail-m{font-size:8.8px;}.pmap-svg.pmap-full .pmap-rail-h{font-size:6px;}',
    '.pmap-svg .pmap-rail{transition:opacity .2s;}',
    '.pmap-svg .pmap-rail-bar{stroke-width:2.2;opacity:.9;stroke-linecap:round;}',
    '.pmap-svg .pmap-side{fill:rgba(255,255,255,.88);font:800 5.4px system-ui,-apple-system,sans-serif;letter-spacing:.6px;paint-order:stroke;stroke:rgba(0,0,0,.28);stroke-width:.8px;}',
    '.pmap-svg .pmap-end{fill:rgba(255,255,255,.78);font:800 5px system-ui,-apple-system,sans-serif;letter-spacing:.8px;paint-order:stroke;stroke:rgba(0,0,0,.25);stroke-width:.8px;}',
    '.pmap-m{pointer-events:none;transition:opacity .28s cubic-bezier(.2,.8,.2,1);}',
    '.pmap-svg.pmap-pointing{cursor:pointer;}',
    '.pmap-m .pmap-m-ring{opacity:0;transition:opacity .2s;}',
    '.pmap-m.pmap-sel .pmap-m-ring{opacity:1;}',
    '.pmap-m .pmap-m-dot{transform-box:fill-box;transform-origin:center;transition:transform .22s cubic-bezier(.2,1.4,.35,1);}',
    '.pmap-m .pmap-m-halo{opacity:0;transform-box:fill-box;transform-origin:center;transition:opacity .2s;}',
    '.pmap-m.pmap-hov .pmap-m-dot{transform:scale(1.22);}',
    '.pmap-m.pmap-off{opacity:.13;}',
    '.pmap-m.pmap-faint{opacity:.5;}',
    '.pmap-m.pmap-faint .pmap-m-dot{transform:scale(.78);}',
    '.pmap-m.pmap-gone{opacity:0;}',
    '.pmap-m.pmap-sel .pmap-m-dot{transform:scale(1.35);}',
    '.pmap-m.pmap-sel .pmap-m-halo{opacity:.32;animation:pmapPulse 1.6s ease-in-out infinite;}',
    '@keyframes pmapPulse{0%,100%{transform:scale(.8);opacity:.34;}50%{transform:scale(1.18);opacity:.12;}}',
    '.pmap-m.pmap-new .pmap-m-dot{animation:pmapDrop .46s cubic-bezier(.2,1.5,.35,1) both;}',
    '.pmap-m.pmap-new .pmap-m-halo{animation:pmapRipple .7s ease-out both;}',
    '@keyframes pmapDrop{0%{transform:scale(2.2);opacity:0;}55%{opacity:1;}100%{transform:scale(1.35);opacity:1;}}',
    '@keyframes pmapRipple{0%{transform:scale(.4);opacity:.7;}100%{transform:scale(2.6);opacity:0;}}',
    '.pmap-ghost-ring{fill:rgba(255,255,255,.18);stroke:#fff;stroke-width:.9;}',
    '.pmap-ghost-dot{fill:#fde047;stroke:#fff;stroke-width:1;}',
    '.pmap-ghost-cross{stroke:#fff;stroke-width:.8;stroke-linecap:round;opacity:.9;}',
    '.pmap-readout{position:absolute;z-index:3;pointer-events:none;transform:translate(-50%,calc(-100% - 22px));padding:6px 11px;border-radius:12px;background:rgba(15,20,34,.88);color:#fff;white-space:nowrap;box-shadow:0 10px 24px rgba(0,0,0,.35);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);display:flex;flex-direction:column;align-items:center;line-height:1.2;}',
    '.pmap-readout b{font-size:13px;font-weight:800;letter-spacing:.01em;}',
    '.pmap-readout span{font-size:11px;font-weight:600;color:#cbd5e1;}',
    /* the card */
    '.pmap-card h2{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
    '.pmap-ui .pmap-open{margin-left:auto;padding:5px 12px;border-radius:999px;font-size:11.5px;font-weight:800;letter-spacing:.02em;text-transform:none;border:1px solid var(--lq-line,rgba(255,255,255,.14));background:linear-gradient(180deg,var(--lq-tile-top,rgba(255,255,255,.08)),var(--lq-tile,rgba(255,255,255,.04)));box-shadow:inset 0 1px 0 var(--lq-hi,rgba(255,255,255,.06));color:var(--text,#f2f4f8);cursor:pointer;transition:background .15s,transform .15s,border-color .15s;}',
    '.pmap-ui .pmap-open:hover{border-color:var(--lq-line-h,rgba(255,255,255,.24));transform:translateY(-1px);}',
    '.pmap-ui .pmap-open:active{transform:scale(.96);}',
    '.pmap-hero{display:grid;grid-template-columns:auto 1fr auto;gap:12px;align-items:center;padding:12px;border-radius:16px;background:linear-gradient(180deg,var(--lq-tile-top,rgba(255,255,255,.075)),var(--lq-tile,rgba(255,255,255,.02)));border:1px solid var(--lq-line,rgba(255,255,255,.09));box-shadow:inset 0 1px 0 var(--lq-hi,rgba(255,255,255,.06)),var(--lq-tile-shadow,0 0 0 transparent);animation:pmapIn .32s cubic-bezier(.2,.8,.2,1);}',
    '@keyframes pmapIn{from{opacity:0;transform:translateY(4px);}to{opacity:1;transform:none;}}',
    '.pmap-hero-empty{grid-column:1/-1;font-size:12.5px;color:var(--text-dim,#8892a6);}',
    '.pmap-av{width:46px;height:46px;border-radius:50%;display:grid;place-items:center;font-weight:900;font-size:15px;color:#fff;letter-spacing:.02em;background:radial-gradient(circle at 30% 25%,rgba(255,255,255,.35),transparent 55%),var(--tc,#ff7a00);box-shadow:0 6px 16px rgba(0,0,0,.3),inset 0 0 0 2px rgba(255,255,255,.18);}',
    '.pmap-hero-n{font-size:16px;font-weight:800;display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
    '.pmap-live{display:inline-flex;align-items:center;gap:5px;font-size:9.5px;font-weight:900;letter-spacing:.12em;padding:2px 8px;border-radius:999px;background:rgba(34,197,94,.14);color:#4ade80;border:1px solid rgba(34,197,94,.38);}',
    '.pmap-live i{width:6px;height:6px;border-radius:50%;background:#22c55e;box-shadow:0 0 0 0 rgba(34,197,94,.6);animation:pmapLive 1.8s ease-out infinite;}',
    '@keyframes pmapLive{0%{box-shadow:0 0 0 0 rgba(34,197,94,.55);}100%{box-shadow:0 0 0 7px rgba(34,197,94,0);}}',
    '.pmap-hero-p{font-size:12.5px;color:var(--text,#f2f4f8);opacity:.92;margin-top:2px;}',
    '.pmap-fig{color:var(--text-dim,#8892a6);font-variant-numeric:tabular-nums;}',
    '.pmap-dim{color:var(--text-dim,#8892a6);}',
    '.pmap-chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px;}',
    '.pmap-chip{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:700;background:var(--lq-field,rgba(255,255,255,.07));border:1px solid var(--lq-line,rgba(255,255,255,.1));color:var(--text,#f2f4f8);}',
    '.pmap-chip.pmap-more{color:var(--text-dim,#8892a6);}',
    '.pmap-ui .pmap-btn{appearance:none;padding:7px 13px;border-radius:11px;font:inherit;font-size:12.5px;font-weight:800;border:1px solid transparent;background:var(--lq-thumb,var(--accent,#ff7a00));color:var(--lq-thumb-ink,#fff);box-shadow:inset 0 1px 0 rgba(255,255,255,.35),0 8px 18px -10px rgba(255,122,0,.8);cursor:pointer;transition:transform .14s cubic-bezier(.2,.8,.2,1),filter .14s,background .14s;white-space:nowrap;}',
    '.pmap-ui .pmap-btn:hover{filter:brightness(1.08);}',
    '.pmap-ui .pmap-btn:active{transform:scale(.96);}',
    '.pmap-ui .pmap-btn:disabled{opacity:.45;cursor:default;transform:none;}',
    '.pmap-ui .pmap-btn.pmap-soft{background:linear-gradient(180deg,var(--lq-tile-top,rgba(255,255,255,.08)),var(--lq-tile,rgba(255,255,255,.04)));border-color:var(--lq-line,rgba(255,255,255,.13));box-shadow:inset 0 1px 0 var(--lq-hi,rgba(255,255,255,.06));color:var(--text,#f2f4f8);}',
    '.pmap-ui .pmap-btn.pmap-soft:hover{border-color:var(--lq-line-h,rgba(255,255,255,.24));filter:none;transform:translateY(-1px);}',
    '.pmap-ui .pmap-btn.pmap-cta{background:linear-gradient(135deg,var(--accent,#ff7a00),var(--accent-2,#ffa63d));box-shadow:0 6px 16px rgba(255,122,0,.28);}',
    '.pmap-ui .pmap-btn.pmap-danger{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.45);color:#fca5a5;}',
    '.pmap-bowlers{display:flex;gap:8px;overflow-x:auto;padding:10px 2px 4px;scroll-snap-type:x proximity;scrollbar-width:thin;}',
    '.pmap-bw{flex:0 0 auto;scroll-snap-align:start;display:flex;align-items:center;gap:8px;padding:7px 9px;border-radius:14px;background:var(--lq-tile,rgba(255,255,255,.04));border:1px solid var(--lq-line,rgba(255,255,255,.08));box-shadow:inset 0 1px 0 var(--lq-hi,rgba(255,255,255,.05));transition:border-color .2s,background .2s,transform .2s;}',
    '.pmap-bw.on{background:rgba(34,197,94,.09);border-color:rgba(34,197,94,.45);box-shadow:0 0 0 3px rgba(34,197,94,.08);}',
    '.pmap-bw-av{width:28px;height:28px;border-radius:50%;display:grid;place-items:center;font-size:10.5px;font-weight:900;background:var(--lq-field,rgba(255,255,255,.1));border:1px solid var(--lq-line,rgba(255,255,255,.1));}',
    '.pmap-bw.on .pmap-bw-av{background:#16a34a;color:#fff;}',
    '.pmap-bw-m{display:flex;flex-direction:column;line-height:1.25;min-width:0;}',
    '.pmap-bw-m b{font-size:12px;max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.pmap-bw-m span{font-size:10.5px;color:var(--text-dim,#8892a6);}',
    '.pmap-bw-now{font-size:9.5px;font-weight:900;letter-spacing:.1em;color:#4ade80;text-transform:uppercase;}',
    '.pmap-ui .pmap-bw-go{padding:4px 10px;border-radius:9px;font-size:11px;font-weight:800;border:1px solid var(--lq-line,rgba(255,255,255,.14));background:linear-gradient(180deg,var(--lq-tile-top,rgba(255,255,255,.08)),var(--lq-tile,rgba(255,255,255,.04)));color:var(--text,#f2f4f8);cursor:pointer;transition:transform .14s,border-color .14s;}',
    '.pmap-ui .pmap-bw-go:hover{border-color:var(--lq-line-h,rgba(255,255,255,.24));transform:translateY(-1px);}',
    '.pmap-cap{margin-top:10px;padding:10px;border-radius:16px;background:var(--lq-field,rgba(0,0,0,.18));border:1px solid var(--lq-line,rgba(255,255,255,.07));box-shadow:var(--lq-inset,none);}',
    '.pmap-cap-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;}',
    '.pmap-kick{font-size:10.5px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.pmap-res{font-size:11px;font-weight:900;padding:2px 9px;border-radius:999px;background:rgba(255,255,255,.08);}',
    '.pmap-o-wicket.pmap-res,.pmap-o-t.pmap-o-wicket{color:#fca5a5;}',
    '.pmap-o-four.pmap-res,.pmap-o-t.pmap-o-four{color:#fcd34d;}',
    '.pmap-o-six.pmap-res,.pmap-o-t.pmap-o-six{color:#f9a8d4;}',
    '.pmap-o-extra.pmap-res,.pmap-o-t.pmap-o-extra{color:#d8b4fe;}',
    '.pmap-cap-body{display:grid;grid-template-columns:minmax(140px,190px) 1fr;gap:12px;align-items:start;}',
    '.pmap-cap-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;}',
    '.pmap-cap-balls{display:flex;flex-wrap:wrap;gap:4px;}',
    '.pmap-ui .pmap-tb{appearance:none;display:flex;flex-direction:column;align-items:center;gap:2px;padding:3px 2px 2px;border-radius:10px;border:1px solid transparent;background:transparent;color:var(--text,#f2f4f8);cursor:pointer;transition:background .15s,border-color .15s;}',
    '.pmap-ui .pmap-tb span{font-size:9.5px;font-weight:700;color:var(--text-dim,#8892a6);font-variant-numeric:tabular-nums;}',
    '.pmap-ui .pmap-tb .pmap-ball{min-width:26px;height:26px;font-size:10.5px;cursor:pointer;}',
    '.pmap-ui .pmap-tb.on{background:var(--lq-tile-top,rgba(255,255,255,.08));border-color:var(--lq-line-h,rgba(255,255,255,.2));}',
    '.pmap-ui .pmap-tb.on span{color:var(--text,#f2f4f8);}',
    '.pmap-btn-sm{padding:5px 10px;font-size:11.5px;border-radius:10px;}',
    '.pmap-cap-side{display:flex;flex-direction:column;gap:8px;min-width:0;}',
    '.pmap-cap-read{display:flex;flex-direction:column;gap:2px;padding:9px 10px;border-radius:12px;background:linear-gradient(180deg,var(--lq-tile-top,rgba(255,255,255,.06)),var(--lq-tile,rgba(255,255,255,.03)));border:1px solid var(--lq-line,rgba(255,255,255,.08));min-height:56px;}',
    '.pmap-cap-read b{font-size:14px;font-weight:800;}',
    '.pmap-cap-read span{font-size:11.5px;color:var(--text-dim,#8892a6);}',
    '.pmap-cap-read em{font-style:normal;font-size:10.5px;font-weight:900;letter-spacing:.06em;color:#4ade80;animation:pmapIn .3s ease;}',
    '.pmap-cov{font-size:10.5px;color:var(--text-dim,#8892a6);}',
    '.pmap-ui .pmap-seg{display:inline-flex;padding:3px;gap:2px;border-radius:11px;background:rgba(118,118,128,.22);}',
    '.pmap-ui .pmap-seg button{appearance:none;border:0;background:transparent;color:var(--text,#f2f4f8);font:inherit;font-size:12.5px;font-weight:700;padding:6px 12px;border-radius:9px;cursor:pointer;transition:background .2s cubic-bezier(.2,.8,.2,1),box-shadow .2s,color .2s;}',
    '.pmap-ui .pmap-seg button.on{background:rgba(255,255,255,.16);box-shadow:0 3px 8px rgba(0,0,0,.18),0 1px 1px rgba(0,0,0,.08);}',
    '.pmap-seg-sm button{font-size:11px;padding:4px 9px;}',
    /* quick choices (card and popup): a length, then a line */
    '.pmap-q{display:flex;flex-direction:column;gap:6px;}',
    '.pmap-q-h{font-size:10px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.pmap-q-row{display:flex;flex-wrap:wrap;gap:5px;}',
    '.pmap-ui .pmap-q-b{appearance:none;display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:10px;border:1px solid var(--lq-line,rgba(255,255,255,.12));background:var(--lq-tile,rgba(255,255,255,.05));color:var(--text,#f2f4f8);font:inherit;font-size:12px;font-weight:700;line-height:1.1;cursor:pointer;transition:transform .14s ease,background .16s ease,border-color .16s ease,box-shadow .16s ease;}',
    '.pmap-ui .pmap-q-b i{width:9px;height:9px;border-radius:50%;background:var(--qt,#8892a6);flex:0 0 auto;}',
    '.pmap-ui .pmap-q-b:hover{transform:translateY(-1px);border-color:var(--qt,#0a84ff);}',
    '.pmap-ui .pmap-q-b.on{background:color-mix(in srgb,var(--qt,#0a84ff) 26%,transparent);border-color:var(--qt,#0a84ff);box-shadow:0 0 0 3px color-mix(in srgb,var(--qt,#0a84ff) 16%,transparent);}',
    '.pmap-ui .pmap-q-b:disabled{opacity:.45;cursor:default;transform:none;}',
    '.pmap-ui .pmap-q-l{--qt:#0a84ff;}',
    /* the quick popup after a ball */
    '.pmap-quick-ov{z-index:10052;}',
    '.pmap-sheet.pmap-quick{width:min(900px,calc(100vw - 24px));}',
    '.pmap-q-body{display:grid;grid-template-columns:minmax(240px,350px) 1fr;gap:20px;align-items:start;}',
    '.pmap-q-pitch .pmap-svg{max-height:calc(100vh - 210px);}',
    '.pmap-q-side{display:flex;flex-direction:column;gap:14px;min-width:0;}',
    '.pmap-quick .pmap-q-b{padding:9px 13px;font-size:13px;border-radius:12px;}',
    '.pmap-quick .pmap-q-row{gap:7px;}',
    '.pmap-quick .pmap-q-h{font-size:11px;}',
    '.pmap-q-tip{font-size:12px;color:var(--text-dim,#8892a6);}',
    '.pmap-q-foot{display:flex;justify-content:flex-end;}',
    '.pmap-q-foot kbd{margin-left:6px;padding:1px 6px;border-radius:6px;font:700 10.5px system-ui,sans-serif;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.14);}',
    '@media (max-width:680px){.pmap-q-body{grid-template-columns:1fr;}.pmap-q-pitch{max-width:300px;margin:0 auto;}}',
    /* overlays */
    '.pmap-overlay{display:none;position:fixed;inset:0;z-index:10045;align-items:center;justify-content:center;padding:12px;background:radial-gradient(circle at 50% 40%,rgba(14,24,40,.55),rgba(3,6,12,.84));backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);}',
    '.pmap-overlay.show{display:flex;animation:pmapFade .22s ease-out;}',
    '.pmap-sheet>*{flex-shrink:0;}',
    '.pmap-prof-ov{z-index:10070;}',
    '@keyframes pmapFade{from{opacity:0;}to{opacity:1;}}',
    '.pmap-sheet{width:min(560px,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;display:flex;flex-direction:column;gap:12px;padding:16px 18px 14px;border-radius:22px;background:linear-gradient(180deg,rgba(22,30,50,.97),rgba(11,17,32,.97));border:1px solid rgba(255,255,255,.1);box-shadow:0 30px 80px rgba(0,0,0,.6);color:var(--text,#f2f4f8);animation:pmapPop .4s cubic-bezier(.2,1.2,.3,1);}',
    '@keyframes pmapPop{from{transform:scale(.92) translateY(12px);opacity:0;}to{transform:none;opacity:1;}}',
    '.pmap-big{width:min(1180px,calc(100vw - 24px));}',
    '.pmap-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;}',
    '.pmap-head h3{margin:2px 0 0;font-size:21px;font-weight:800;letter-spacing:-.01em;}',
    '.pmap-title-p{font-size:13px;font-weight:700;color:var(--text-dim,#8892a6);margin-left:6px;}',
    '.pmap-kicker{font-size:11px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.pmap-head-r{display:flex;align-items:center;gap:10px;}',
    '.pmap-ui .pmap-x{width:32px;height:32px;border-radius:50%;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:var(--text,#f2f4f8);font-size:14px;cursor:pointer;transition:background .15s,transform .15s;}',
    '.pmap-ui .pmap-x:hover{background:rgba(255,255,255,.14);}',
    '.pmap-ui .pmap-x:active{transform:scale(.92);}',
    '.pmap-ui .pmap-bsel{display:flex;gap:8px;overflow-x:auto;padding-bottom:2px;}',
    '.pmap-ui .pmap-bsel button{flex:0 0 auto;display:flex;flex-direction:column;align-items:flex-start;gap:1px;padding:7px 12px;border-radius:13px;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.04);color:var(--text,#f2f4f8);cursor:pointer;text-align:left;transition:all .2s cubic-bezier(.2,.8,.2,1);}',
    '.pmap-ui .pmap-bsel button b{font-size:12.5px;}',
    '.pmap-ui .pmap-bsel button span{font-size:10.5px;color:var(--text-dim,#8892a6);}',
    '.pmap-ui .pmap-bsel button.on{background:rgba(255,122,0,.13);border-color:rgba(255,122,0,.55);box-shadow:0 0 0 3px rgba(255,122,0,.1);}',
    '.pmap-body{display:grid;grid-template-columns:minmax(260px,400px) 1fr;gap:18px;align-items:start;}',
    '.pmap-left{display:flex;flex-direction:column;gap:10px;position:sticky;top:0;}',
    '.pmap-ui .pmap-filters{display:flex;flex-wrap:wrap;gap:6px;align-items:center;}',
    '.pmap-ui .pmap-filters>button{padding:5px 10px;border-radius:999px;font-size:11.5px;font-weight:700;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);color:var(--text,#f2f4f8);cursor:pointer;transition:all .18s;}',
    '.pmap-ui .pmap-filters>button i{font-style:normal;opacity:.6;margin-left:2px;}',
    '.pmap-ui .pmap-filters>button.on{background:#fff;color:#0b1120;border-color:#fff;}',
    '.pmap-hands{margin-left:auto;}',
    '.pmap-big-pitch{display:flex;justify-content:center;}',
    '.pmap-big-pitch .pmap-view{height:100%;}',
    '.pmap-big-pitch .pmap-svg{width:auto;max-width:100%;height:max(380px,min(calc(100vh - 380px),720px));}',
    '.pmap-cap-pitch .pmap-side{font-size:9px;letter-spacing:.3px;}',
    '.pmap-cap-pitch .pmap-end{font-size:8px;}',
    '.pmap-big-pitch.pmap-placing .pmap-svg .pmap-edge{stroke:#fde047;stroke-width:3;}',
    '.pmap-legend{display:flex;flex-wrap:wrap;gap:6px 12px;font-size:11px;color:var(--text-dim,#8892a6);}',
    '.pmap-legend i{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:5px;vertical-align:-1px;box-shadow:0 0 0 1.5px #fff;}',
    '.pmap-legend b{color:var(--text,#f2f4f8);}',
    '.pmap-legend em{flex-basis:100%;font-style:normal;font-size:10.5px;opacity:.85;}',
    '.pmap-ft{display:flex;flex-wrap:wrap;gap:5px;align-items:center;}',
    '.pmap-ft-l{font-size:11px;font-weight:800;color:var(--text-dim,#8892a6);margin-right:2px;}',
    '.pmap-ui .pmap-ft-b{padding:3px 8px;border-radius:999px;font-size:11px;font-weight:800;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:var(--text,#f2f4f8);cursor:pointer;}',
    '.pmap-ui .pmap-ft-b.on{background:#fff;color:#0b1120;}',
    '.pmap-right{display:flex;flex-direction:column;gap:12px;min-width:0;}',
    '.pmap-tabs{align-self:flex-start;}',
    '.pmap-pane{animation:pmapIn .25s cubic-bezier(.2,.8,.2,1);}',
    '.pmap-an-top{display:flex;gap:14px;align-items:center;flex-wrap:wrap;}',
    '.pmap-an-ring{display:flex;align-items:center;gap:10px;}',
    '.pmap-an-ring b{display:block;font-size:15px;}',
    '.pmap-an-ring span{font-size:11px;color:var(--text-dim,#8892a6);}',
    '.pmap-ring-bg{fill:none;stroke:rgba(255,255,255,.1);stroke-width:7;}',
    '.pmap-ring-fg{fill:none;stroke:#22c55e;stroke-width:7;stroke-linecap:round;transition:stroke-dasharray .6s cubic-bezier(.2,.8,.2,1);}',
    '.pmap-ring-t{fill:var(--text,#f2f4f8);font:800 13px system-ui,-apple-system,sans-serif;}',
    '.pmap-an-k{display:grid;grid-template-columns:repeat(auto-fit,minmax(70px,1fr));gap:6px;flex:1;min-width:220px;}',
    '.pmap-an-k div{padding:6px 8px;border-radius:10px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.07);}',
    '.pmap-an-k span{display:block;font-size:9.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.pmap-an-k b{font-size:13.5px;font-variant-numeric:tabular-nums;}',
    '.pmap-an-k b small{font-size:10.5px;font-weight:700;color:var(--text-dim,#8892a6);}',
    '.pmap-an-cols{display:grid;grid-template-columns:1fr;column-gap:24px;}',
    '@media (min-width:1280px){.pmap-an-cols{grid-template-columns:1fr 1fr;}}',
    '.pmap-tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px;}',
    '.pmap-tile{padding:10px;border-radius:14px;background:linear-gradient(135deg,rgba(255,255,255,.07),rgba(255,255,255,.02));border:1px solid rgba(255,255,255,.08);}',
    '.pmap-tile b{display:block;font-size:20px;font-weight:800;letter-spacing:-.02em;font-variant-numeric:tabular-nums;}',
    '.pmap-tile span{font-size:11px;color:var(--text-dim,#8892a6);font-weight:700;}',
    '.pmap-an-h{margin:14px 0 6px;font-size:11px;font-weight:900;letter-spacing:.12em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.pmap-an-h small{letter-spacing:0;text-transform:none;font-weight:600;}',
    '.pmap-bars{display:flex;flex-direction:column;gap:5px;}',
    '.pmap-bar{display:grid;grid-template-columns:118px 1fr 70px;grid-template-rows:auto auto;column-gap:10px;align-items:center;}',
    '.pmap-bar-l{font-size:12px;font-weight:700;}',
    '.pmap-bar-t{height:8px;border-radius:99px;background:rgba(255,255,255,.07);overflow:hidden;}',
    '.pmap-bar-t i{display:block;height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,#38bdf8,#818cf8);transition:width .55s cubic-bezier(.2,.8,.2,1);}',
    '.pmap-bar-v{font-size:11.5px;font-weight:800;text-align:right;font-variant-numeric:tabular-nums;}',
    '.pmap-bar-s{grid-column:2/4;font-size:10.5px;color:var(--text-dim,#8892a6);min-height:0;}',
    '.pmap-bar.pmap-zero .pmap-bar-l,.pmap-bar.pmap-zero .pmap-bar-v{opacity:.45;}',
    '.pmap-grid table{border-collapse:separate;border-spacing:3px;font-size:11px;width:100%;table-layout:fixed;}',
    '.pmap-grid th{font-weight:700;color:var(--text-dim,#8892a6);text-align:center;font-size:10px;}',
    '.pmap-grid tr th:first-child{text-align:left;}',
    '.pmap-grid td{text-align:center;padding:5px 0;border-radius:7px;background:rgba(255,255,255,.04);font-weight:800;}',
    '.pmap-grid td.pmap-g-on{background:rgba(239,68,68,.22);color:#fecaca;}',
    '.pmap-empty{display:flex;flex-direction:column;gap:4px;padding:18px;border-radius:14px;background:rgba(255,255,255,.03);border:1px dashed rgba(255,255,255,.12);}',
    '.pmap-empty span{font-size:12px;color:var(--text-dim,#8892a6);}',
    '.pmap-det{display:flex;flex-direction:column;gap:10px;}',
    '.pmap-det-k{font-size:11px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.pmap-det-t{font-size:17px;font-weight:800;}',
    '.pmap-det-g{display:grid;grid-template-columns:1fr 1fr;gap:8px;}',
    '.pmap-det-g div{padding:9px 11px;border-radius:12px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.07);}',
    '.pmap-det-g .pmap-wide{grid-column:1/-1;}',
    '.pmap-det-g span{display:block;font-size:9.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.pmap-det-g b{font-size:14px;}',
    '.pmap-det-a{display:flex;gap:8px;flex-wrap:wrap;}',
    '.pmap-balls-note{font-size:11px;color:var(--text-dim,#8892a6);margin-bottom:8px;}',
    '.pmap-ov{display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid rgba(255,255,255,.06);}',
    '.pmap-ov-h{flex:0 0 120px;font-size:12px;font-weight:800;}',
    '.pmap-ov-h span{display:block;font-size:10.5px;font-weight:600;color:var(--text-dim,#8892a6);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.pmap-ov-b{display:flex;flex-wrap:wrap;gap:5px;}',
    '.pmap-ui .pmap-ball{display:inline-flex;align-items:center;justify-content:center;font-style:normal;min-width:28px;height:28px;padding:0 6px;border-radius:50%;font-size:11px;font-weight:900;border:1.5px dashed rgba(255,255,255,.3);background:transparent;color:var(--text,#f2f4f8);cursor:pointer;transition:transform .15s,background .15s;}',
    '.pmap-ui .pmap-ball:hover{transform:scale(1.08);}',
    '.pmap-ui .pmap-ball.pmap-mapped{border-style:solid;border-color:transparent;background:#475569;}',
    '.pmap-ui .pmap-ball.pmap-mapped.pmap-o-wicket{background:#ef4444;}',
    '.pmap-ui .pmap-ball.pmap-mapped.pmap-o-four{background:#f59e0b;color:#111;}',
    '.pmap-ui .pmap-ball.pmap-mapped.pmap-o-six{background:#ec4899;}',
    '.pmap-ui .pmap-ball.pmap-mapped.pmap-o-runs{background:#0284c7;}',
    '.pmap-ui .pmap-ball.pmap-mapped.pmap-o-extra{background:#9333ea;}',
    '.pmap-ui .pmap-ball.on{box-shadow:0 0 0 2.5px #fde047;}',
    '.pmap-foot,.pmap-pfoot{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;}',
    '.pmap-foot{justify-content:flex-start;}',
    '.pmap-note{font-size:11px;color:var(--text-dim,#8892a6);margin-right:auto;}',
    /* the profile editor */
    '.pmap-psec{display:flex;flex-direction:column;gap:8px;}',
    '.pmap-ui .pmap-psec>.pmap-seg,.pmap-ui .pmap-cap-row>.pmap-seg{align-self:flex-start;}',
    '.pmap-pnote{margin:0;}',
    '.pmap-psec-t{font-size:11px;font-weight:900;letter-spacing:.12em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.pmap-psec-t small{letter-spacing:0;text-transform:none;font-weight:600;}',
    /* the new-bowler setup: what it asks, what is saved already, the completion status */
    '.pmap-plead{font-size:13px;line-height:1.45;color:var(--text,#f2f4f8);opacity:.9;margin-top:-4px;}',
    '.pmap-phave{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 12px;border-radius:12px;background:rgba(34,197,94,.08);border:1px solid rgba(34,197,94,.28);font-size:12.5px;}',
    '.pmap-phave span{font-size:10.5px;font-weight:900;letter-spacing:.12em;text-transform:uppercase;color:#4ade80;}',
    '.pmap-ui .pmap-link{margin-left:auto;padding:3px 10px;border-radius:999px;border:1px solid rgba(255,255,255,.16);background:transparent;color:var(--text,#f2f4f8);font-size:11.5px;font-weight:800;cursor:pointer;}',
    '.pmap-pfoot kbd{margin-left:6px;padding:1px 6px;border-radius:6px;font:700 10.5px system-ui,sans-serif;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.14);}',
    '.pmap-st{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:9.5px;font-weight:900;letter-spacing:.06em;text-transform:uppercase;border:1px solid transparent;}',
    '.pmap-st-ok{background:rgba(34,197,94,.12);color:#4ade80;border-color:rgba(34,197,94,.32);}',
    '.pmap-st-part{background:rgba(245,158,11,.13);color:#fbbf24;border-color:rgba(245,158,11,.4);}',
    '.pmap-st-none{background:rgba(148,163,184,.12);color:#cbd5e1;border-color:rgba(148,163,184,.32);}',
    '.pmap-sd{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;vertical-align:1px;background:#94a3b8;}',
    '.pmap-sd-complete{background:#22c55e;}',
    '.pmap-sd-partial{background:#f59e0b;}',
    'html[data-theme="light"] .pmap-plead{color:#0f172a;}',
    'html[data-theme="light"] .pmap-phave span,html[data-theme="light"] .pmap-st-ok{color:#15803d;}',
    'html[data-theme="light"] .pmap-st-part{color:#b45309;}',
    'html[data-theme="light"] .pmap-st-none{color:#475569;}',
    'html[data-theme="light"] .pmap-ui .pmap-link{border-color:rgba(15,23,42,.18);color:#0f172a;}',
    'html[data-theme="light"] .pmap-pfoot kbd{background:rgba(15,23,42,.06);border-color:rgba(15,23,42,.14);}',
    '.pmap-types{display:grid;grid-template-columns:repeat(4,1fr);gap:7px;}',
    '.pmap-tg{grid-column:1/-1;font-size:10px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--text-dim,#8892a6);margin-top:2px;}',
    '.pmap-ui .pmap-type{display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:9px 10px;border-radius:13px;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.04);color:var(--text,#f2f4f8);cursor:pointer;text-align:left;transition:all .2s cubic-bezier(.2,.8,.2,1);}',
    '.pmap-ui .pmap-type b{font-size:12.5px;}',
    '.pmap-ui .pmap-type span{font-size:10px;color:var(--text-dim,#8892a6);text-transform:uppercase;letter-spacing:.08em;font-weight:700;}',
    '.pmap-ui .pmap-type:hover{background:rgba(255,255,255,.08);}',
    '.pmap-ui .pmap-type.on{background:rgba(255,122,0,.14);border-color:rgba(255,122,0,.6);box-shadow:0 0 0 3px rgba(255,122,0,.12);transform:translateY(-1px);}',
    '.pmap-vars{display:flex;flex-wrap:wrap;gap:6px;}',
    '.pmap-ui .pmap-var{padding:6px 11px;border-radius:999px;font-size:12px;font-weight:700;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);color:var(--text,#f2f4f8);cursor:pointer;transition:all .18s cubic-bezier(.2,.8,.2,1);}',
    '.pmap-ui .pmap-var.on{background:#0a84ff;border-color:#0a84ff;color:#fff;box-shadow:0 4px 12px rgba(10,132,255,.3);}',
    '.pmap-add{display:flex;gap:8px;}',
    '.pmap-ui .pmap-in{flex:1;padding:9px 12px;border-radius:11px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.05);color:var(--text,#f2f4f8);font:inherit;font-size:13px;}',
    '.pmap-ui .pmap-in:focus{outline:none;border-color:#0a84ff;box-shadow:0 0 0 3px rgba(10,132,255,.25);}',
    /* light theme */
    'html[data-theme="light"] .pmap-an-k div,html[data-theme="light"] .pmap-tile,html[data-theme="light"] .pmap-det-g div,html[data-theme="light"] .pmap-ui .pmap-type,html[data-theme="light"] .pmap-ui .pmap-bsel button{background:rgba(255,255,255,.75);border-color:rgba(15,23,42,.1);box-shadow:0 1px 2px rgba(15,23,42,.05);}',
        'html[data-theme="light"] .pmap-sheet{background:linear-gradient(180deg,rgba(246,247,251,.98),rgba(236,239,245,.98));border-color:rgba(15,23,42,.1);box-shadow:0 30px 80px rgba(15,23,42,.25);color:#0f172a;}',
    'html[data-theme="light"] .pmap-overlay{background:radial-gradient(circle at 50% 40%,rgba(15,23,42,.25),rgba(15,23,42,.45));}',
    'html[data-theme="light"] .pmap-ui .pmap-seg{background:rgba(118,118,128,.14);}',
    'html[data-theme="light"] .pmap-ui .pmap-seg button{color:#0f172a;}',
    'html[data-theme="light"] .pmap-ui .pmap-seg button.on{background:#fff;}',
    'html[data-theme="light"] .pmap-ui .pmap-sheet .pmap-btn.pmap-soft,html[data-theme="light"] .pmap-ui .pmap-x,html[data-theme="light"] .pmap-ui .pmap-var,html[data-theme="light"] .pmap-ui .pmap-filters>button,html[data-theme="light"] .pmap-ui .pmap-ft-b,html[data-theme="light"] .pmap-sheet .pmap-chip{background:rgba(255,255,255,.8);border-color:rgba(15,23,42,.14);color:#0f172a;}',
    'html[data-theme="light"] .pmap-ui .pmap-q-b{background:rgba(255,255,255,.85);border-color:rgba(15,23,42,.14);color:#0f172a;}',
    'html[data-theme="light"] .pmap-ui .pmap-q-b.on{background:color-mix(in srgb,var(--qt,#0a84ff) 22%,#fff);border-color:var(--qt,#0a84ff);}',
    'html[data-theme="light"] .pmap-q-foot kbd{background:rgba(15,23,42,.06);border-color:rgba(15,23,42,.14);}',
    'html[data-theme="light"] .pmap-ui .pmap-filters>button.on,html[data-theme="light"] .pmap-ui .pmap-ft-b.on{background:#0f172a;color:#fff;border-color:#0f172a;}',
    'html[data-theme="light"] .pmap-ui .pmap-type.on,html[data-theme="light"] .pmap-ui .pmap-bsel button.on{background:rgba(255,122,0,.1);border-color:rgba(234,106,0,.75);box-shadow:0 0 0 3px rgba(255,122,0,.14);}',
    'html[data-theme="light"] .pmap-ui .pmap-var.on{background:#0a84ff;border-color:#0a84ff;color:#fff;}',
    'html[data-theme="light"] .pmap-ui .pmap-in{background:#fff;border-color:rgba(15,23,42,.16);color:#0f172a;}',
    'html[data-theme="light"] .pmap-bar-t,html[data-theme="light"] .pmap-ring-bg{background:rgba(15,23,42,.07);stroke:rgba(15,23,42,.1);}',
    'html[data-theme="light"] .pmap-grid td{background:rgba(15,23,42,.04);}',
    'html[data-theme="light"] .pmap-grid td.pmap-g-on{background:rgba(239,68,68,.16);color:#b91c1c;}',
    'html[data-theme="light"] .pmap-ui .pmap-ball{color:#0f172a;border-color:rgba(15,23,42,.3);}',
    'html[data-theme="light"] .pmap-ui .pmap-ball.pmap-mapped{color:#fff;}',
    'html[data-theme="light"] .pmap-live{color:#15803d;background:rgba(34,197,94,.12);}',
    'html[data-theme="light"] .pmap-bw-now{color:#15803d;}',
    'html[data-theme="light"] .pmap-svg .pmap-rail-m,html[data-theme="light"] .pmap-ring-t{fill:#0f172a;}',
    'html[data-theme="light"] .pmap-res{background:rgba(15,23,42,.06);}',
    'html[data-theme="light"] .pmap-o-wicket.pmap-res,html[data-theme="light"] .pmap-o-t.pmap-o-wicket{color:#dc2626;}',
    'html[data-theme="light"] .pmap-o-four.pmap-res,html[data-theme="light"] .pmap-o-t.pmap-o-four{color:#b45309;}',
    'html[data-theme="light"] .pmap-o-six.pmap-res,html[data-theme="light"] .pmap-o-t.pmap-o-six{color:#be185d;}',
    'html[data-theme="light"] .pmap-o-extra.pmap-res,html[data-theme="light"] .pmap-o-t.pmap-o-extra{color:#7e22ce;}',
    'html[data-theme="light"] .pmap-cap-read em,html[data-theme="light"] .pmap-legend b{color:#15803d;}',
    'html[data-theme="light"] .pmap-legend b{color:#0f172a;}',
    /* small screens */
    '@media (max-width:860px){.pmap-body{grid-template-columns:1fr;}.pmap-left{position:static;}.pmap-big-pitch .pmap-svg{height:auto;width:100%;max-width:420px;}.pmap-types{grid-template-columns:repeat(2,1fr);}}',
    '@media (max-width:420px){.pmap-cap-body{grid-template-columns:1fr;}.pmap-cap-pitch{max-width:220px;width:100%;margin:0 auto;}.pmap-bar{grid-template-columns:92px 1fr 62px;}}',
    /* reduced motion: still all there, nothing moves */
    '@media (prefers-reduced-motion: reduce){.pmap-overlay.show,.pmap-sheet,.pmap-hero,.pmap-pane,.pmap-cap-read em,.pmap-m .pmap-m-dot,.pmap-m .pmap-m-halo,.pmap-live i{animation:none !important;}.pmap-m,.pmap-m .pmap-m-dot,.pmap-bar-t i,.pmap-ring-fg,.pmap-btn,.pmap-seg button,.pmap-type,.pmap-var{transition:none !important;}}'
  ].join('\n');
  function injectCss(doc) {
    doc = doc || (typeof document !== 'undefined' ? document : null);
    if (!doc || doc.getElementById('pmap-css')) return;
    var s = doc.createElement('style');
    s.id = 'pmap-css';
    s.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(s);
  }

  return {
    version: 1,
    GEOM: GEOM, LINES: LINES, LENGTHS: LENGTHS, FULL_TOSS: FULL_TOSS, LENGTH_ORDER: LENGTH_ORDER, ZONE_TINT: ZONE_TINT,
    ARMS: ARMS, TYPES: TYPES, VARIATIONS: VARIATIONS, OUTCOMES: OUTCOMES, VIEW: VIEW,
    configure: configure,
    lineZone: lineZone, lengthZone: lengthZone, classifyLine: classifyLine, classifyLength: classifyLength, classify: classify, offOffset: offOffset,
    typeOf: typeOf, variationOf: variationOf, cleanProfile: cleanProfile, groupOf: groupOf,
    profileText: profileText, profileShort: profileShort, variationLabels: variationLabels, profileStatus: profileStatus,
    cleanPitch: cleanPitch, samePitch: samePitch, describe: describe,
    QUICK_LINES: QUICK_LINES, QUICK_LINE_LABEL: QUICK_LINE_LABEL, QUICK_LINE_OF: QUICK_LINE_OF, quickX: quickX, quickY: quickY,
    factsOf: factsOf, outcomeOf: outcomeOf, outcomeColor: outcomeColor, resultText: resultText, ballGlyph: ballGlyph, batRunsOf: batRunsOf,
    isDelivery: isDelivery, isRegulation: isRegulation, phaseKeyOf: phaseKeyOf,
    deliveries: deliveries, analyse: analyse,
    mapX: mapX, unmapX: unmapX, mapY: mapY, unmapY: unmapY, toView: toView, fromView: fromView, viewBox: viewBox,
    sceneSvg: sceneSvg, markerSvg: markerSvg, ringSvg: ringSvg, initials: initials, esc: esc,
    createView: createView, patchBars: patchBars,
    createProfileStore: createProfileStore, createPitchQueue: createPitchQueue, createPanelUI: createPanelUI,
    CSS: CSS, injectCss: injectCss
  };
});
