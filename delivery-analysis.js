/* ================================================================
   🏏 DELIVERY ANALYSIS — every ball, the way a coach reads it

   The ball-by-ball analysis behind the Bowler Type & Pitch Map switch:
   what the scorer says about a delivery beyond its score.
     • the words: the bowling side (over / around the wicket), the
       delivery's variation, its length type, what the batter did, the
       shot, the regions of the ground
     • an analysis as it is stored — cleaned by the same rules on the
       panels and on the server — and how complete it is
     • the shot direction: the ground in the wagon wheel's own units and
       its regions, for a right- or a left-hander
     • the numbers: a set of deliveries counted by approach, variation,
       length, line, response, shot and direction — only what was saved
     • in a browser: the Delivery Analysis Workspace after each ball, the
       analysis card, the pending list, the analysis dashboard and the
       save queue (the socket, the same promise the pitch marks get)

   Used by:
     - cricket-panel.html  (inlined) — Clipper Helper panel
     - cricket-panel3.html (inlined) — Stream Engine panel
     - match-report.js — the bowler analysis pages of the PDF
     - server.js — require()s it to clean what it stores
   The panels carry an inlined copy between the DELIVERY-ANALYSIS
   markers; test/cricket/delivery-analysis-test.js fails if a copy
   drifts from this file. Edit THIS file, then run:
     node test/cricket/delivery-analysis-test.js --sync

   AN ANALYSIS, AS STORED (a ball-log row's .analysis, and its delivery's)
     { v: 1,
       side:      'over' | 'around'        bowled over / around the wicket
       swing, seam, pace, spin             the delivery's variation: one tag a group
       varText:   'own words'              a variation that is not in the lists
       type:      'yorker' … 'bouncer' | 'wideyorker'
                                           the length the scorer tapped when no
                                           exact spot was marked (a spot is .pitch)
       response:  'beaten' | 'left' | 'defended' | 'playmiss' | 'edged' |
                  'controlled' | 'aggressive' | 'mistimed' | 'other'
       responseText, edge: 'outside' | 'inside' | 'top' | 'bottom'
       shot:      'coverdrive' …, shotText
       dir:       { x, y, hand, region, depth }
                                           where the batter played it — only when
                                           the wagon wheel has no spot for this ball
       at:        the last change (ms) }
   Where the ball pitched stays on the row's own .pitch (pitch-map.js) and
   the wagon wheel's spot on .shot: one record each, never copied here.
   Nothing is guessed: a variation, a response and a shot are what the
   scorer tapped; a direction is a recorded spot (the wagon wheel's or
   this one's), never worked out from the runs or a boundary.
   ================================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DeliveryAnalysis = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- small helpers ---------- */
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function str(v) { return v == null ? '' : String(v); }
  function lower(v) { return str(v).trim().toLowerCase().replace(/\s+/g, ' '); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function r3(v) { return Math.round(v * 1000) / 1000; }
  function esc(s) { return str(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pct(n, d) { return d > 0 ? Math.round(n * 100 / d) : 0; }
  function fx(n, d) { var p = Math.pow(10, d || 0); return (Math.round(n * p) / p).toFixed(d || 0); }
  function sameName(a, b) { return lower(a) !== '' && lower(a) === lower(b); }
  function cleanText(s, max) { return str(s).replace(/<[^<>]*>/g, ' ').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); }
  function index(list) { var m = {}; list.forEach(function (x) { m[x.id] = x; }); return m; }

  // the pitch map module (/pitch-map.js): the panel's own rules for what a
  // delivery did (legal, runs, wicket) and where a ball pitched
  var PM = null;
  function pmod() {
    if (PM) return PM;
    try { if (typeof PitchMap !== 'undefined' && PitchMap && PitchMap.factsOf) PM = PitchMap; } catch (e) { /* not loaded */ }
    if (!PM) { try { if (typeof require === 'function') PM = require('./pitch-map.js'); } catch (e) { /* not available here */ } }
    return PM;
  }
  function use(pitchMap) { if (pitchMap && pitchMap.factsOf) PM = pitchMap; }

  /* ================================================================
     1. THE WORDS
     ================================================================ */
  // Over / around the wicket: the side of the stumps the bowler runs past.
  // Kept on each delivery — a bowler changes sides, by batter or by plan;
  // never worked out from the bowling arm.
  var SIDES = [
    { id: 'over', label: 'Over the wicket', short: 'Over' },
    { id: 'around', label: 'Around the wicket', short: 'Around' }
  ];
  // What the ball did, as the scorer saw it — one tag a group. Pace bowlers
  // see swing, seam and pace first; spinners see spin first; every group is
  // one tap away for either. "No swing" / "normal pace" are answers too.
  var VAR_GROUPS = [
    { id: 'swing', label: 'Swing', kind: 'pace', tags: [
      { id: 'inswing', label: 'Inswing' }, { id: 'outswing', label: 'Outswing' },
      { id: 'revin', label: 'Reverse inswing', short: 'Reverse in' }, { id: 'revout', label: 'Reverse outswing', short: 'Reverse out' },
      { id: 'noswing', label: 'No significant swing', short: 'No swing', plain: true }] },
    { id: 'seam', label: 'Seam', kind: 'pace', tags: [
      { id: 'seamin', label: 'Seam in' }, { id: 'seamaway', label: 'Seam away' },
      { id: 'crossseam', label: 'Cross seam' }, { id: 'upright', label: 'Upright seam' },
      { id: 'noseam', label: 'No significant seam movement', short: 'No seam', plain: true }] },
    { id: 'pace', label: 'Pace', kind: 'pace', tags: [
      { id: 'normal', label: 'Normal pace', short: 'Normal', plain: true }, { id: 'slower', label: 'Slower ball' },
      { id: 'offcutter', label: 'Off cutter' }, { id: 'legcutter', label: 'Leg cutter' },
      { id: 'knuckle', label: 'Knuckle ball' }, { id: 'slowerother', label: 'Other slower variation', short: 'Other slower' }] },
    { id: 'spin', label: 'Spin', kind: 'spin', tags: [
      { id: 'offbreak', label: 'Off break' }, { id: 'legbreak', label: 'Leg break' },
      { id: 'googly', label: 'Googly' }, { id: 'doosra', label: 'Doosra' },
      { id: 'carrom', label: 'Carrom ball' }, { id: 'topspinner', label: 'Top spinner' },
      { id: 'slider', label: 'Slider' }, { id: 'flipper', label: 'Flipper' },
      { id: 'armball', label: 'Arm ball' }, { id: 'spinother', label: 'Other variation', short: 'Other' }] }
  ];
  var TAG = {};
  VAR_GROUPS.forEach(function (g) { g.tags.forEach(function (t) { t.group = g.id; TAG[t.id] = t; }); });
  // The length / delivery type the scorer tapped (the pitch map's own lengths,
  // and the wide yorker) — kept only when no exact spot was marked; a spot's
  // length is worked out from where it pitched.
  var DTYPES = [
    { id: 'yorker', label: 'Yorker', len: 'yorker' }, { id: 'full', label: 'Full length', len: 'full' },
    { id: 'good', label: 'Good length', len: 'good' }, { id: 'back', label: 'Back of a length', len: 'back' },
    { id: 'short', label: 'Short ball', len: 'short' }, { id: 'bouncer', label: 'Bouncer', len: 'bouncer' },
    { id: 'wideyorker', label: 'Wide yorker', len: 'yorker' }
  ];
  var DTYPE = index(DTYPES);
  // What the batter did. Each answer is one thing: contact or not, a shot
  // or not — so the counts never overlap.
  //   contact: true (bat on ball) | false (no contact) | null (not said)
  //   ask: what follows — 'none', 'attempt' (the stroke tried, no
  //   direction), 'defence', 'edge', 'shot' (a stroke and where it went),
  //   'any' (own words: everything optional)
  var RESPONSES = [
    { id: 'beaten', label: 'Missed / beaten', short: 'Beaten', contact: false, ask: 'none', hint: 'No contact — the ball beat the bat' },
    { id: 'left', label: 'Left the ball', short: 'Left', contact: false, leave: true, ask: 'none', hint: 'No stroke offered, on purpose' },
    { id: 'defended', label: 'Defensive shot', short: 'Defended', contact: true, ask: 'defence', hint: 'Bat on ball in defence' },
    { id: 'playmiss', label: 'Played and missed', short: 'Played & missed', contact: false, ask: 'attempt', hint: 'A stroke, no contact' },
    { id: 'edged', label: 'Edged the ball', short: 'Edged', contact: true, ask: 'edge', hint: 'It took an edge of the bat' },
    { id: 'controlled', label: 'Controlled shot', short: 'Controlled', contact: true, ask: 'shot', hint: 'A deliberate stroke, cleanly struck' },
    { id: 'aggressive', label: 'Aggressive shot', short: 'Aggressive', contact: true, ask: 'shot', hint: 'An attacking stroke' },
    { id: 'mistimed', label: 'Mistimed shot', short: 'Mistimed', contact: true, ask: 'shot', hint: 'Contact, not well executed' },
    { id: 'other', label: 'Other', short: 'Other', contact: null, ask: 'any', hint: 'Your own words' }
  ];
  var RESP = index(RESPONSES);
  var EDGES = [
    { id: 'outside', label: 'Outside edge' }, { id: 'inside', label: 'Inside edge' },
    { id: 'top', label: 'Top edge' }, { id: 'bottom', label: 'Bottom edge' }
  ];
  var EDGE = index(EDGES);
  // The shots, as a scorer finds them: by kind. family = how the report
  // counts them (drives, cuts, pulls, hooks, sweeps, …).
  var SHOT_CATS = [
    { id: 'defence', label: 'Defensive', shots: [['fwddef', 'Forward defence', 'defence'], ['backdef', 'Back foot defence', 'defence'], ['deadbat', 'Dead bat', 'defence'], ['defother', 'Other defensive shot', 'defence']] },
    { id: 'drive', label: 'Drives', shots: [['straightdrive', 'Straight drive', 'drive'], ['coverdrive', 'Cover drive', 'drive'], ['xcoverdrive', 'Extra cover drive', 'drive'], ['offdrive', 'Off drive', 'drive'], ['ondrive', 'On drive', 'drive'], ['lofteddrive', 'Lofted drive', 'lofted']] },
    { id: 'cut', label: 'Cuts', shots: [['squarecut', 'Square cut', 'cut'], ['latecut', 'Late cut', 'cut'], ['uppercut', 'Upper cut', 'cut'], ['bpcut', 'Backward point cut', 'cut']] },
    { id: 'pull', label: 'Pull / hook', shots: [['pull', 'Pull', 'pull'], ['hook', 'Hook', 'hook'], ['pickup', 'Pick-up shot', 'pull']] },
    { id: 'leg', label: 'Leg side', shots: [['flick', 'Flick', 'flick'], ['glance', 'Glance', 'glance'], ['legglance', 'Leg glance', 'glance'], ['sweep', 'Sweep', 'sweep'], ['revsweep', 'Reverse sweep', 'sweep'], ['paddlesweep', 'Paddle sweep', 'sweep'], ['slogsweep', 'Slog sweep', 'sweep']] },
    { id: 'innov', label: 'Innovative', shots: [['scoop', 'Scoop', 'innov'], ['ramp', 'Ramp', 'innov'], ['paddlescoop', 'Paddle scoop', 'innov'], ['switchhit', 'Switch hit', 'innov'], ['revhit', 'Reverse hit', 'innov'], ['lap', 'Lap shot', 'innov']] },
    { id: 'attack', label: 'Aggressive', shots: [['slog', 'Slog', 'lofted'], ['lofted', 'Lofted shot', 'lofted'], ['straightlofted', 'Straight lofted hit', 'lofted'], ['attackother', 'Other aggressive shot', 'other']] }
  ];
  var SHOTS = [], SHOT = {};
  SHOT_CATS.forEach(function (c) { c.shots.forEach(function (s) { var o = { id: s[0], label: s[1], family: s[2], cat: c.id }; SHOTS.push(o); SHOT[o.id] = o; }); });
  var FAMILIES = [
    { id: 'defence', label: 'Defensive shots' }, { id: 'drive', label: 'Drives' }, { id: 'lofted', label: 'Lofted shots' },
    { id: 'cut', label: 'Cuts' }, { id: 'pull', label: 'Pulls' }, { id: 'hook', label: 'Hooks' }, { id: 'flick', label: 'Flicks' },
    { id: 'glance', label: 'Glances' }, { id: 'sweep', label: 'Sweeps' }, { id: 'innov', label: 'Innovative shots' }, { id: 'other', label: 'Other shots' }
  ];
  var FAMILY = index(FAMILIES);

  /* ================================================================
     2. THE GROUND — the wagon wheel's own units: the centre of the
     ground at 0,0, the rope at radius 1, the 30-yard ring at 0.55, the
     striker's stumps at (0, -0.115) at the top, the bowler below; +x to
     the right of the drawing. For a right-hander the leg side is on the
     right (the off side on the left), mirrored for a left-hander — the
     panel and the report draw it the same way.
     A REGION is the direction from the striker: degrees clockwise from
     straight behind the stumps, for a right-hander (mirrored for a
     left-hander), and inner / deep by the ring. Half-open: from <= a < to.
     ================================================================ */
  var GROUND = { batX: 0, batY: -0.115, ring: 0.55, rope: 1, max: 1.2 };
  var REGIONS = [
    { id: 'fineleg', label: 'Fine leg', from: 0, to: 40, field: 'leg' },
    { id: 'squareleg', label: 'Square leg', deep: 'Deep square leg', from: 40, to: 100, field: 'leg' },
    { id: 'midwicket', label: 'Midwicket', deep: 'Deep midwicket', from: 100, to: 140, field: 'leg' },
    { id: 'midon', label: 'Mid on', deep: 'Long on', from: 140, to: 165, field: 'leg' },
    { id: 'straight', label: 'Straight', from: 165, to: 195, field: 'straight' },
    { id: 'midoff', label: 'Mid off', deep: 'Long off', from: 195, to: 220, field: 'off' },
    { id: 'extracover', label: 'Extra cover', deep: 'Deep extra cover', from: 220, to: 245, field: 'off' },
    { id: 'cover', label: 'Cover', deep: 'Deep cover', from: 245, to: 265, field: 'off' },
    { id: 'point', label: 'Point', deep: 'Deep point', from: 265, to: 290, field: 'off' },
    { id: 'backwardpoint', label: 'Backward point', deep: 'Deep backward point', from: 290, to: 315, field: 'off' },
    { id: 'thirdman', label: 'Third man', from: 315, to: 340, field: 'off' },
    { id: 'finethirdman', label: 'Fine third man', from: 340, to: 360, field: 'off' }
  ];
  var REGION = index(REGIONS);
  var FIELDS = [{ id: 'off', label: 'Off side' }, { id: 'straight', label: 'Straight' }, { id: 'leg', label: 'Leg side' }];
  // degrees clockwise from straight behind the striker's stumps, as drawn
  function angleAt(x, y) {
    var dx = num(x) - GROUND.batX, dy = num(y) - GROUND.batY;
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return 180;
    return (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
  }
  // the region of a spot, for the batter it was marked for
  function regionAt(x, y, hand) {
    var deg = angleAt(x, y);
    if (hand === 'L') deg = (360 - deg) % 360;
    var z = null;
    for (var i = 0; i < REGIONS.length; i++) if (deg >= REGIONS[i].from && deg < REGIONS[i].to) { z = REGIONS[i]; break; }
    z = z || REGIONS[0];
    return { region: z.id, depth: Math.hypot(num(x), num(y)) > GROUND.ring ? 'deep' : 'inner' };
  }
  function regionLabel(id, depth) {
    var z = REGION[id];
    if (!z) return id === 'other' ? 'Other' : '';
    return depth === 'deep' && z.deep ? z.deep : z.label;
  }
  // a point on the drawing at an angle (right-hander's degrees) and a share
  // of the way from the striker to the rope
  function pointAt(deg, share, hand) {
    var a = (hand === 'L' ? 360 - deg : deg) * Math.PI / 180;
    var ux = Math.sin(a), uy = -Math.cos(a), bx = GROUND.batX, by = GROUND.batY;
    // how far the rope is from the striker in that direction
    var b = bx * ux + by * uy, c = bx * bx + by * by - GROUND.rope * GROUND.rope;
    var t = -b + Math.sqrt(Math.max(0, b * b - c));
    return [r3(bx + ux * t * share), r3(by + uy * t * share)];
  }
  // A direction as stored: a spot (x, y as drawn for that batter) or, picked
  // from the list, a region alone. The region is always worked out again
  // from the spot — never taken as sent.
  function cleanDir(d) {
    if (!d || typeof d !== 'object') return null;
    var hand = d.hand === 'L' ? 'L' : 'R';
    var hasXY = d.x !== null && d.y !== null && d.x !== undefined && d.y !== undefined && d.x !== '' && d.y !== '';
    if (hasXY) {
      var x = Number(d.x), y = Number(d.y);
      if (isFinite(x) && isFinite(y)) {
        x = clamp(r3(x), -GROUND.max, GROUND.max); y = clamp(r3(y), -GROUND.max, GROUND.max);
        var at = regionAt(x, y, hand);
        return { x: x, y: y, hand: hand, region: at.region, depth: at.depth };
      }
    }
    if (d.region && REGION[d.region]) return { x: null, y: null, hand: hand, region: d.region, depth: d.depth === 'deep' ? 'deep' : (d.depth === 'inner' ? 'inner' : null) };
    if (d.region === 'other') return { x: null, y: null, hand: hand, region: 'other', depth: null };
    return null;
  }

  /* ================================================================
     3. AN ANALYSIS — cleaned, compared, how complete
     ================================================================ */
  // what a response lets the rest say: a ball left has no shot and no
  // direction; played and missed has the stroke tried, never a direction
  function allowOf(response) {
    var R = response ? RESP[response] : null;
    if (!R) return { shot: true, dir: true, edge: false };
    if (R.ask === 'none') return { shot: false, dir: false, edge: false };
    if (R.ask === 'attempt') return { shot: true, dir: false, edge: false };
    if (R.ask === 'edge' || R.ask === 'any') return { shot: true, dir: true, edge: true };
    return { shot: true, dir: true, edge: false };
  }
  function cleanAnalysis(a) {
    if (!a || typeof a !== 'object') return null;
    var out = {}, any = false;
    if (a.side === 'over' || a.side === 'around') { out.side = a.side; any = true; }
    VAR_GROUPS.forEach(function (g) {
      var v = a[g.id];
      if (v && TAG[v] && TAG[v].group === g.id) { out[g.id] = v; any = true; }
    });
    var vt = cleanText(a.varText, 40);
    if (vt) { out.varText = vt; any = true; }
    if (a.type && DTYPE[a.type]) { out.type = a.type; any = true; }
    if (a.response && RESP[a.response]) { out.response = a.response; any = true; }
    if (out.response === 'other') { var rt = cleanText(a.responseText, 40); if (rt) out.responseText = rt; }
    var allow = allowOf(out.response);
    if (allow.edge && a.edge && EDGE[a.edge]) { out.edge = a.edge; any = true; }
    if (allow.shot) {
      if (a.shot && SHOT[a.shot]) { out.shot = a.shot; any = true; }
      var st = cleanText(a.shotText, 40);
      if (st) { out.shotText = st; any = true; }
    }
    if (allow.dir) { var d = cleanDir(a.dir); if (d) { out.dir = d; any = true; } }
    if (!any) return null;
    out.v = 1;
    var at = Number(a.at);
    if (isFinite(at) && at > 0) out.at = Math.round(at);
    return out;
  }
  function sameAnalysis(a, b) {
    a = cleanAnalysis(a); b = cleanAnalysis(b);
    if (!a || !b) return !a && !b;
    var strip = function (x) { var y = {}; for (var k in x) if (k !== 'at') y[k] = x[k]; return JSON.stringify(y); };
    return strip(a) === strip(b);
  }
  function hasVariation(a) { return !!(a && (a.swing || a.seam || a.pace || a.spin || a.varText)); }
  // the tags of a delivery, in the groups' order
  function tagsOf(a) {
    var out = [];
    if (!a) return out;
    VAR_GROUPS.forEach(function (g) { if (a[g.id] && TAG[a[g.id]]) out.push(TAG[a[g.id]]); });
    return out;
  }
  function variationText(a, sep) {
    a = cleanAnalysis(a);
    if (!a) return '';
    var parts = tagsOf(a).map(function (t) { return t.label; });
    if (a.varText) parts.push(a.varText);
    return parts.join(sep || ' · ');
  }
  function shotText(a) {
    a = cleanAnalysis(a);
    if (!a) return '';
    if (a.shot && SHOT[a.shot]) return SHOT[a.shot].label + (a.shotText ? ' (' + a.shotText + ')' : '');
    return a.shotText || '';
  }
  function responseText(a) {
    a = cleanAnalysis(a);
    if (!a || !a.response) return '';
    var R = RESP[a.response];
    var t = R.id === 'other' && a.responseText ? a.responseText : R.label;
    if (a.edge && EDGE[a.edge]) t += ' · ' + EDGE[a.edge].label.toLowerCase();
    return t;
  }

  /* ================================================================
     4. A DELIVERY — its pitch, length, line, contact and direction.
     Only what was recorded: the length of a spot is worked out from it;
     with no spot, the length the scorer tapped; else not known.
     ================================================================ */
  function pitchOf(e) { var P = pmod(); return P && e && e.pitch ? P.cleanPitch(e.pitch) : null; }
  // the length scale: the bowler's type now (opts.kindOf), else the one stored with the mark
  function lengthOf(e, opts) {
    var P = pmod(), p = pitchOf(e);
    if (p) {
      if (p.ft) return 'fulltoss';
      var k = opts && opts.kindOf ? (opts.kindOf(e) || p.k) : p.k;
      return P.classifyLength(p.y, k);
    }
    var a = cleanAnalysis(e && e.analysis);
    return a && a.type ? DTYPE[a.type].len : null;
  }
  function lineOf(e) {
    var P = pmod(), p = pitchOf(e);
    return p && !p.ft ? P.classifyLine(p.x, p.hand) : null;
  }
  // did the bat touch it? The response says; with none, runs off the bat do
  // (they cannot be scored without it); else not known
  function contactOf(e) {
    var a = cleanAnalysis(e && e.analysis), R = a && a.response ? RESP[a.response] : null;
    if (R && R.contact !== null) return R.contact;
    var P = pmod();
    return P && P.batRunsOf(e) > 0 ? true : null;
  }
  function wagonSpot(e) {
    var s = e && e.shot;
    if (!s || typeof s !== 'object' || s.x === null || s.y === null || s.x === undefined || s.y === undefined) return null;
    var x = Number(s.x), y = Number(s.y);
    return isFinite(x) && isFinite(y) ? { x: x, y: y, hand: s.hand === 'L' ? 'L' : 'R' } : null;
  }
  // Where the batter played it: this analysis's own spot, else the wagon
  // wheel's spot for that ball — but only when the bat played it (a leg
  // bye's spot on the wagon wheel is where the ball went, not a shot).
  function directionOf(e) {
    if (!e) return null;
    var a = cleanAnalysis(e.analysis);
    if (a && a.dir) { var d = {}; for (var k in a.dir) d[k] = a.dir[k]; d.src = 'an'; d.label = regionLabel(d.region, d.depth); return d; }
    var w = wagonSpot(e);
    if (!w || contactOf(e) !== true) return null;
    var at = regionAt(w.x, w.y, w.hand);
    return { x: r3(w.x), y: r3(w.y), hand: w.hand, region: at.region, depth: at.depth, src: 'ww', label: regionLabel(at.region, at.depth) };
  }
  // How complete a delivery's analysis is. Every ball: the side, a variation,
  // where it pitched (or its length), what the batter did; a stroke that
  // was played (controlled, aggressive, mistimed) also its shot and direction.
  //   { state: 'none' | 'partial' | 'complete', missing: [...], done, of }
  var PARTS = ['side', 'variation', 'length', 'response', 'shot', 'direction'];
  function statusOf(e) {
    var a = cleanAnalysis(e && e.analysis), p = pitchOf(e);
    var missing = [], need = ['side', 'variation', 'length', 'response'];
    if (!a || !a.side) missing.push('side');
    if (!hasVariation(a)) missing.push('variation');
    if (!p && !(a && a.type)) missing.push('length');
    if (!a || !a.response) missing.push('response');
    else if (RESP[a.response].ask === 'shot') {
      need.push('shot', 'direction');
      if (!a.shot && !a.shotText) missing.push('shot');
      if (!directionOf(e)) missing.push('direction');
    }
    var any = !!(a || p);
    return { state: !any ? 'none' : (missing.length ? 'partial' : 'complete'), missing: missing, done: need.length - missing.length, of: need.length };
  }
  var MISSING_LABEL = { side: 'over / around', variation: 'variation', length: 'pitch', response: 'batter', shot: 'shot', direction: 'direction' };

  /* ================================================================
     5. THE NUMBERS of a set of deliveries — only saved data, nothing
     assumed. Every share says what it is a share of:
       sides / tags / lengths / lines: of the deliveries that have one
       miss % and contact %: of the balls the batter played at (every
         recorded response but a leave or "other") — a ball left is never
         a miss
       regions / fields: of the shots with a recorded direction
     filter: { phaseKey | innings, superOver, team, bowler, bowlerId,
       batter, batterId, overFrom, overTo (1-based overs), side, tag,
       length, line, response, contact (true|false), shot, family,
       region, field, hand }
     opts.kindOf(e) → 'pace' | 'spin' (the bowler's type now)
     ================================================================ */
  function overNo(e) { var o = str(e && e.over).split('.')[0]; return o === '' ? 0 : num(o) + 1; }
  function handOf(e, opts) {
    var p = pitchOf(e), d = e && e.analysis && e.analysis.dir;
    if (p && p.hand) return p.hand;
    if (d && d.hand) return d.hand === 'L' ? 'L' : 'R';
    if (e && e.shot && e.shot.hand) return e.shot.hand === 'L' ? 'L' : 'R';
    return opts && opts.handOf ? opts.handOf(e) : '';
  }
  function matches(e, fl, opts) {
    var P = pmod();
    if (!P.isDelivery(e)) return false;
    if (fl.phaseKey) { if (P.phaseKeyOf(e) !== fl.phaseKey) return false; }
    else if (!fl.superOver && !P.isRegulation(e)) return false;
    if (fl.innings && num(e.innings || 1) !== num(fl.innings)) return false;
    if (fl.team && e.battingTeam && e.battingTeam !== fl.team) return false;
    if (fl.bowler) {
      if (fl.bowlerId && e.bowlerId) { if (str(e.bowlerId) !== str(fl.bowlerId)) return false; }
      else if (!sameName(e.bowler, fl.bowler)) return false;
    }
    if (fl.batter) {
      if (fl.batterId && e.strikerId) { if (str(e.strikerId) !== str(fl.batterId)) return false; }
      else if (!sameName(e.striker, fl.batter)) return false;
    }
    var ov = overNo(e);
    if (fl.overFrom && ov < num(fl.overFrom)) return false;
    if (fl.overTo && ov > num(fl.overTo)) return false;
    var a = cleanAnalysis(e.analysis);
    if (fl.side && !(a && a.side === fl.side)) return false;
    if (fl.tag && !(a && (a[(TAG[fl.tag] || {}).group] === fl.tag || (fl.tag === 'wideyorker' && a.type === 'wideyorker')))) return false;
    if (fl.length && lengthOf(e, opts) !== fl.length) return false;
    if (fl.line && lineOf(e) !== fl.line) return false;
    if (fl.response && !(a && a.response === fl.response)) return false;
    if (fl.contact === true || fl.contact === false) { if (contactOf(e) !== fl.contact) return false; }
    if (fl.shot && !(a && a.shot === fl.shot)) return false;
    if (fl.family && !(a && a.shot && SHOT[a.shot].family === fl.family)) return false;
    if (fl.region || fl.field) {
      var d = directionOf(e);
      if (!d) return false;
      if (fl.region && d.region !== fl.region) return false;
      if (fl.field && !(REGION[d.region] && REGION[d.region].field === fl.field)) return false;
    }
    if (fl.hand) { var h = handOf(e, opts); if (h && h !== fl.hand) return false; }
    return true;
  }
  function filterDeliveries(balls, fl, opts) {
    fl = fl || {};
    return (balls || []).filter(function (e) { return matches(e, fl, opts); });
  }
  function blank() { return { n: 0, legal: 0, runs: 0, bat: 0, wickets: 0, outs: 0, dots: 0, fours: 0, sixes: 0, boundaries: 0 }; }
  function add(s, f) {
    s.n++; if (f.legal) s.legal++;
    s.runs += f.runs; s.bat += f.bat;
    if (f.wicket) s.wickets++;
    if (f.anyWicket) s.outs++;
    if (f.dot) s.dots++;
    if (f.four) s.fours++;
    if (f.six) s.sixes++;
    if (f.boundary) s.boundaries++;
  }
  // rates once there is enough to rate: an economy needs an over
  function finish(s, of) {
    s.pct = pct(s.n, of);
    s.econ = s.legal >= 6 ? fx(s.runs * 6 / s.legal, 2) : null;
    s.dotPct = s.legal ? pct(s.dots, s.legal) : null;
    s.boundaryPct = s.legal ? pct(s.boundaries, s.legal) : null;
    s.avgRuns = s.n ? fx(s.runs / s.n, 2) : null;
    return s;
  }
  function summarise(balls, fl, opts) {
    fl = fl || {}; opts = opts || {};
    var P = pmod();
    var list = filterDeliveries(balls, fl, opts);
    var s = {
      total: list.length, all: blank(), analysed: 0, complete: 0,
      sides: { over: blank(), around: blank() }, sideKnown: 0,
      tags: {}, groups: {}, varKnown: 0,
      lengths: {}, lengthKnown: 0, lines: {}, lineKnown: 0,
      responses: {}, respKnown: 0, playedAt: 0, misses: 0, contacts: 0, leaves: 0, edges: 0,
      shots: {}, families: {}, shotKnown: 0,
      regions: {}, fields: { off: blank(), straight: blank(), leg: blank() }, dirKnown: 0, spots: [],
      batters: [], bowlers: [], rows: []
    };
    VAR_GROUPS.forEach(function (g) { s.groups[g.id] = 0; });
    var byBat = {}, byBowl = {};
    list.forEach(function (e, i) {
      var f = P.factsOf(e), a = cleanAnalysis(e.analysis), d = directionOf(e), len = lengthOf(e, opts), ln = lineOf(e);
      var st = statusOf(e);
      add(s.all, f);
      if (st.state !== 'none') s.analysed++;
      if (st.state === 'complete') s.complete++;
      if (a && a.side) { add(s.sides[a.side], f); s.sideKnown++; }
      var tags = tagsOf(a);
      if (tags.length || (a && a.varText)) s.varKnown++;
      tags.forEach(function (t) {
        if (!s.tags[t.id]) s.tags[t.id] = blank();
        add(s.tags[t.id], f);
        s.groups[t.group]++;
      });
      if (a && a.type === 'wideyorker') { if (!s.tags.wideyorker) s.tags.wideyorker = blank(); add(s.tags.wideyorker, f); }
      if (len) { if (!s.lengths[len]) s.lengths[len] = blank(); add(s.lengths[len], f); s.lengthKnown++; }
      if (ln) { if (!s.lines[ln]) s.lines[ln] = blank(); add(s.lines[ln], f); s.lineKnown++; }
      var R = a && a.response ? RESP[a.response] : null;
      if (R) {
        if (!s.responses[R.id]) s.responses[R.id] = blank();
        add(s.responses[R.id], f);
        s.respKnown++;
        if (R.leave) s.leaves++;
        else if (R.contact === false) { s.misses++; s.playedAt++; }
        else if (R.contact === true) { s.contacts++; s.playedAt++; }
        if (R.id === 'edged') s.edges++;
      }
      if (a && (a.shot || a.shotText)) {
        var sid = a.shot || 'custom', fam = a.shot ? SHOT[a.shot].family : 'other';
        if (!s.shots[sid]) s.shots[sid] = blank();
        add(s.shots[sid], f);
        if (!s.families[fam]) s.families[fam] = blank();
        add(s.families[fam], f);
        s.shotKnown++;
      }
      if (d) {
        if (!s.regions[d.region]) s.regions[d.region] = blank();
        add(s.regions[d.region], f);
        var fld = REGION[d.region] ? REGION[d.region].field : null;
        if (fld) add(s.fields[fld], f);
        s.dirKnown++;
        if (d.x !== null) s.spots.push({ x: d.x, y: d.y, hand: d.hand, region: d.region, bat: f.bat, four: f.four, six: f.six, wicket: f.anyWicket, src: d.src, id: str(e.deliveryId) });
      }
      // the batter faced it (a wide is not a ball faced, but it was bowled to them)
      var bk = (e.strikerId ? 'id:' + e.strikerId : 'n:' + lower(e.striker)) || 'n:';
      if (!byBat[bk]) byBat[bk] = { name: str(e.striker) || 'Batter', id: e.strikerId || null, s: blank(), misses: 0, contacts: 0, leaves: 0, playedAt: 0, edges: 0, analysed: 0 };
      var bb = byBat[bk];
      add(bb.s, f);
      if (R) {
        if (R.leave) bb.leaves++;
        else if (R.contact === false) { bb.misses++; bb.playedAt++; }
        else if (R.contact === true) { bb.contacts++; bb.playedAt++; }
        if (R.id === 'edged') bb.edges++;
      }
      if (st.state !== 'none') bb.analysed++;
      var wk = (e.bowlerId ? 'id:' + e.bowlerId : 'n:' + lower(e.bowler)) || 'n:';
      if (!byBowl[wk]) byBowl[wk] = { name: str(e.bowler) || 'Bowler', id: e.bowlerId || null, s: blank() };
      add(byBowl[wk].s, f);
      if (opts.rows) {
        s.rows.push({
          id: str(e.deliveryId || ('i' + i)), over: str(e.over), innings: num(e.innings || 1), bowler: str(e.bowler), striker: str(e.striker),
          side: a && a.side ? a.side : null, variation: variationText(a, ', '), length: len, line: ln,
          response: responseText(a), shot: shotText(a), dir: d ? d.label : '', result: P.resultText(e, f), glyph: P.ballGlyph(e, f),
          outcome: P.outcomeOf(f), state: st.state
        });
      }
    });
    var n = s.total;
    finish(s.all, n);
    ['over', 'around'].forEach(function (k) { finish(s.sides[k], s.sideKnown); });
    Object.keys(s.tags).forEach(function (k) { finish(s.tags[k], s.varKnown); });
    Object.keys(s.lengths).forEach(function (k) { finish(s.lengths[k], s.lengthKnown); });
    Object.keys(s.lines).forEach(function (k) { finish(s.lines[k], s.lineKnown); });
    Object.keys(s.responses).forEach(function (k) { finish(s.responses[k], s.respKnown); });
    Object.keys(s.shots).forEach(function (k) { finish(s.shots[k], s.shotKnown); });
    Object.keys(s.families).forEach(function (k) { finish(s.families[k], s.shotKnown); });
    Object.keys(s.regions).forEach(function (k) { finish(s.regions[k], s.dirKnown); });
    ['off', 'straight', 'leg'].forEach(function (k) { finish(s.fields[k], s.dirKnown); });
    s.missPct = s.playedAt ? pct(s.misses, s.playedAt) : null;
    s.contactPct = s.playedAt ? pct(s.contacts, s.playedAt) : null;
    s.leavePct = s.respKnown ? pct(s.leaves, s.respKnown) : null;
    s.coverage = pct(s.analysed, n);
    s.batters = Object.keys(byBat).map(function (k) {
      var b = byBat[k];
      finish(b.s, n);
      b.missPct = b.playedAt ? pct(b.misses, b.playedAt) : null;
      b.contactPct = b.playedAt ? pct(b.contacts, b.playedAt) : null;
      return b;
    }).sort(function (x, y) { return y.s.n - x.s.n; });
    s.bowlers = Object.keys(byBowl).map(function (k) { var b = byBowl[k]; finish(b.s, n); return b; }).sort(function (x, y) { return y.s.n - x.s.n; });
    return s;
  }
  // Statements a coach can trust: each one names its sample, and none is
  // made from fewer than `min` balls (6 by default) — one ball proves nothing.
  function insights(s, opts) {
    opts = opts || {};
    var min = opts.min || 6, out = [];
    var P = pmod();
    var lenLabel = function (id) { if (id === 'fulltoss') return 'Full toss'; var z = P && P.lengthZone(id, opts.kind || 'pace'); return z ? z.label : id; };
    var lineLabel = function (id) { var z = P && P.lineZone(id); return z ? z.label : id; };
    // the most economical length with enough balls
    var lens = Object.keys(s.lengths).map(function (k) { return { id: k, st: s.lengths[k] }; }).filter(function (x) { return x.st.legal >= min; });
    if (lens.length >= 2) {
      lens.sort(function (a, b) { return a.st.runs / a.st.legal - b.st.runs / b.st.legal || b.st.legal - a.st.legal; });
      var best = lens[0];
      out.push({ k: 'length', t: lenLabel(best.id) + ' was the most economical length: ' + best.st.runs + ' runs off ' + best.st.legal + ' balls (economy ' + best.st.econ + ').', n: best.st.legal });
    }
    var wl = Object.keys(s.lengths).filter(function (k) { return s.lengths[k].wickets; });
    if (wl.length) {
      wl.sort(function (a, b) { return s.lengths[b].wickets - s.lengths[a].wickets; });
      out.push({ k: 'wickets', t: 'Wickets came from ' + wl.map(function (k) { return lenLabel(k).toLowerCase() + ' (' + s.lengths[k].wickets + ')'; }).join(', ') + '.', n: s.lengthKnown });
    }
    var lines = Object.keys(s.lines).map(function (k) { return { id: k, st: s.lines[k] }; }).filter(function (x) { return x.st.n >= min; });
    if (lines.length) {
      lines.sort(function (a, b) { return b.st.n - a.st.n; });
      out.push({ k: 'line', t: 'Main line: ' + lineLabel(lines[0].id).toLowerCase() + ' — ' + lines[0].st.n + ' of ' + s.lineKnown + ' balls with a line (' + lines[0].st.pct + '%).', n: s.lineKnown });
    }
    if (s.playedAt >= min) out.push({ k: 'miss', t: 'Batters missed ' + s.misses + ' of the ' + s.playedAt + ' balls they played at (' + s.missPct + '%)' + (s.edges ? ', and edged ' + s.edges : '') + '.', n: s.playedAt });
    if (s.sides.over.legal >= min && s.sides.around.legal >= min) {
      var o = s.sides.over, r = s.sides.around;
      out.push({ k: 'side', t: 'Over the wicket: ' + o.runs + ' runs off ' + o.legal + ' balls, ' + o.wickets + ' wkt; around the wicket: ' + r.runs + ' off ' + r.legal + ', ' + r.wickets + ' wkt.', n: o.legal + r.legal });
    }
    var tags = Object.keys(s.tags).map(function (k) { return { id: k, st: s.tags[k] }; }).filter(function (x) { return x.st.legal >= min && TAG[x.id] && !TAG[x.id].plain; });
    if (tags.length) {
      tags.sort(function (a, b) { return a.st.runs / a.st.legal - b.st.runs / b.st.legal || b.st.legal - a.st.legal; });
      var t0 = tags[0];
      out.push({ k: 'variation', t: TAG[t0.id].label + ': ' + t0.st.runs + ' runs off ' + t0.st.legal + ' balls' + (t0.st.wickets ? ', ' + t0.st.wickets + ' wkt' : '') + '.', n: t0.st.legal });
    }
    if (s.all.legal >= min) out.push({ k: 'dots', t: 'Dot balls ' + s.all.dotPct + '% · boundaries ' + s.all.boundaryPct + '% of ' + s.all.legal + ' legal balls.', n: s.all.legal });
    return out;
  }

  var api = {
    version: 1,
    SIDES: SIDES, VAR_GROUPS: VAR_GROUPS, TAG: TAG, DTYPES: DTYPES, RESPONSES: RESPONSES, EDGES: EDGES,
    SHOT_CATS: SHOT_CATS, SHOTS: SHOTS, SHOT: SHOT, FAMILIES: FAMILIES, FAMILY: FAMILY,
    GROUND: GROUND, REGIONS: REGIONS, REGION: REGION, FIELDS: FIELDS, PARTS: PARTS, MISSING_LABEL: MISSING_LABEL,
    use: use, esc: esc, cleanText: cleanText,
    allowOf: allowOf, cleanAnalysis: cleanAnalysis, sameAnalysis: sameAnalysis, cleanDir: cleanDir,
    hasVariation: hasVariation, tagsOf: tagsOf, variationText: variationText, shotText: shotText, responseText: responseText,
    angleAt: angleAt, regionAt: regionAt, regionLabel: regionLabel, pointAt: pointAt,
    pitchOf: pitchOf, lengthOf: lengthOf, lineOf: lineOf, contactOf: contactOf, wagonSpot: wagonSpot, directionOf: directionOf,
    statusOf: statusOf, overNo: overNo, filterDeliveries: filterDeliveries, summarise: summarise, insights: insights
  };
  /* BROWSER-UI */
  return api;
});
