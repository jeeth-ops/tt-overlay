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
     • in a browser: the Delivery Analysis Workspace (opened by hand: after
       a ball the panels ask only the quick pitch popup), the analysis
       card, the pending list, the analysis dashboard and the save queue
       (the socket, the same promise the pitch marks get)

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
    if (d.region === 'other') {
      // not on the map ("over the keeper", "straight up"): in the scorer's own words
      var ot = { x: null, y: null, hand: hand, region: 'other', depth: null }, tx = cleanText(d.text, 40);
      if (tx) ot.text = tx;
      return ot;
    }
    return null;
  }
  // a direction in words: its region ("Deep cover"), or the scorer's own for "Other"
  function dirLabel(d) {
    if (!d) return '';
    if (d.region === 'other') return d.text ? 'Other — ' + d.text : 'Other';
    return regionLabel(d.region, d.depth);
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
  // the same, in a narrow column: "Inswing, Slower ball", "Outside edge", "Played & missed"
  function variationShort(a) {
    a = cleanAnalysis(a);
    if (!a) return '';
    var parts = tagsOf(a).map(function (t) { return t.short || t.label; });
    if (a.varText) parts.push(a.varText);
    return parts.join(', ');
  }
  function responseShort(a) {
    a = cleanAnalysis(a);
    if (!a || !a.response) return '';
    var R = RESP[a.response];
    if (R.id === 'other') return a.responseText || R.short;
    return a.edge && EDGE[a.edge] ? EDGE[a.edge].label : R.short;
  }
  // a shot on the ground is coloured as its ball is on the pitch map: one key for both maps
  function spotOutcome(p) { return p.wicket ? 'wicket' : p.six ? 'six' : p.four ? 'four' : p.bat ? 'runs' : 'dot'; }
  var SPOT_KEY = [['dot', 'no run'], ['runs', 'runs'], ['four', 'four'], ['six', 'six'], ['wicket', 'out']];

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
    if (a && a.dir) { var d = {}; for (var k in a.dir) d[k] = a.dir[k]; d.src = 'an'; d.label = dirLabel(d); return d; }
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
  // what a delivery needs: a wide never needs a pitch spot or an answer from
  // the batter, a no-ball never a pitch spot — both are still welcome
  function needOf(e) {
    var k = str(e && e.ballType);
    if (k === 'Wd' || k === 'WdW') return ['side', 'variation'];
    if (k === 'Nb' || k === 'NbW') return ['side', 'variation', 'response'];
    return ['side', 'variation', 'length', 'response'];
  }
  function statusOf(e) {
    var a = cleanAnalysis(e && e.analysis), p = pitchOf(e);
    var missing = [], need = needOf(e);
    var wants = function (k) { return need.indexOf(k) >= 0; };
    if (!a || !a.side) missing.push('side');
    if (!hasVariation(a)) missing.push('variation');
    if (wants('length') && !p && !(a && a.type)) missing.push('length');
    if (wants('response') && (!a || !a.response)) missing.push('response');
    if (a && a.response && RESP[a.response].ask === 'shot') {
      need = need.concat(['shot', 'direction']);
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
      total: list.length, all: blank(), analysed: 0, complete: 0, recorded: 0,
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
      if (a) s.recorded++;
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
          side: a && a.side ? a.side : null, variation: variationText(a, ', '), varShort: variationShort(a), length: len, line: ln,
          response: responseText(a), respShort: responseShort(a), shot: shotText(a), dir: d ? d.label : '', result: P.resultText(e, f), glyph: P.ballGlyph(e, f),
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
    if (wl.length && s.lengthKnown >= min) {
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
    variationShort: variationShort, responseShort: responseShort, spotOutcome: spotOutcome, SPOT_KEY: SPOT_KEY,
    angleAt: angleAt, regionAt: regionAt, regionLabel: regionLabel, dirLabel: dirLabel, pointAt: pointAt,
    pitchOf: pitchOf, lengthOf: lengthOf, lineOf: lineOf, contactOf: contactOf, wagonSpot: wagonSpot, directionOf: directionOf,
    statusOf: statusOf, overNo: overNo, filterDeliveries: filterDeliveries, summarise: summarise, insights: insights
  };
  /* ================================================================
     6. IN A BROWSER — the save queue, the side a delivery starts on, the
     balls still waiting, and the ground drawing. Nothing here changes a
     score; everything is found by the delivery's own id.
     ================================================================ */
  // the save queue: kept in memory and in this browser until the server has
  // it (the same promise the pitch marks and the wagon wheel's shots get)
  function createQueue(opts) {
    opts = opts || {};
    var KEY = opts.key || 'cricket-ball-analysis-queue', ST = opts.storage || null, q = null, inFlight = {};
    function load() {
      if (!q) { try { var v = ST && JSON.parse(ST.getItem(KEY) || '[]'); q = Array.isArray(v) ? v : []; } catch (e) { q = []; } }
      return q.slice();
    }
    function store(list) { q = list.slice(-2000); try { if (ST) ST.setItem(KEY, JSON.stringify(q.slice(-400))); } catch (e) { /* memory keeps it */ } }
    function put(matchId, uid, analysis) {
      if (!uid) return;
      var list = load().filter(function (x) { return x.uid !== str(uid); });
      list.push({ uid: str(uid), matchId: str(matchId), analysis: analysis ? cleanAnalysis(analysis) : null, at: Date.now() });
      store(list);
      flush();
    }
    function flush() {
      if (!opts.emit || (opts.connected && !opts.connected())) return;
      var now = Date.now();
      var list = load().filter(function (x) { return now - (x.at || now) < 24 * 3600 * 1000; });
      store(list);
      list.forEach(function (x) {
        // one send at a time per delivery: one waiting for its answer is not sent again
        var tag = x.uid + '@' + x.at;
        if (inFlight[tag] && now - inFlight[tag] < 15000) return;
        inFlight[tag] = now;
        opts.emit({ matchId: x.matchId, ballUid: x.uid, analysis: x.analysis }, function (ack) {
          delete inFlight[tag];
          if (ack && (ack.ok || (ack.retry === false && !ack.locked))) store(load().filter(function (y) { return !(y.uid === x.uid && y.at === x.at); }));
        });
      });
    }
    return { put: put, flush: flush, size: function () { return load().length; }, items: load };
  }

  function isDel(e) { var P = pmod(); return P ? P.isDelivery(e) : !!e && e.ballType !== 'PEN' && e.ballType !== 'OUT'; }
  function sameBowlerOf(a, b) {
    if (!a || !b) return false;
    if (a.bowlerId && b.bowlerId) return str(a.bowlerId) === str(b.bowlerId);
    return sameName(a.bowler, b.bowler);
  }
  // The side a delivery with none saved starts on — shown, never stored until
  // the scorer confirms it (any tap on that ball, or Done):
  //   1. the side the scorer picked on the card for this bowler, before this
  //      ball and after the bowler's last analysed one
  //   2. the bowler's last side to a batter of the same hand
  //   3. the bowler's last side
  // Never worked out from the bowling arm.
  function sideDefault(balls, e, opts) {
    opts = opts || {};
    if (!e) return null;
    var log = balls || [], idx = log.indexOf(e);
    if (idx < 0) idx = log.length;
    var hand = opts.handOf ? opts.handOf(e) : '';
    var last = null, lastAt = 0, same = null;
    for (var i = idx - 1; i >= 0; i--) {
      var b = log[i];
      if (!b || !isDel(b) || !sameBowlerOf(b, e)) continue;
      var a = cleanAnalysis(b.analysis);
      if (!a || !a.side) continue;
      if (!last) { last = a.side; lastAt = num(a.at) || num(b.timestamp); }
      if (hand && opts.handOf && opts.handOf(b) === hand) { same = a.side; break; }
      if (!hand) break;
    }
    var pick = opts.choice ? opts.choice(e) : null;
    if (pick && (pick.side === 'over' || pick.side === 'around') && num(pick.at) > lastAt && (!num(e.timestamp) || num(pick.at) <= num(e.timestamp) + 1500)) return { side: pick.side, why: 'card' };
    if (same) return { side: same, why: 'hand' };
    if (last) return { side: last, why: 'last' };
    return null;
  }
  // the deliveries the scorer was asked about (opts.due) that are not
  // complete yet, oldest first — each by its own id
  function pendingOf(balls, opts) {
    opts = opts || {};
    return (balls || []).filter(function (e) {
      if (!isDel(e) || !e.deliveryId) return false;
      if (opts.due && !opts.due(e)) return false;
      return statusOf(e).state !== 'complete';
    });
  }

  /* ---------- the ground: drawn in the wagon wheel's units ×100 ---------- */
  var GU = 100;
  function rayHit(deg, r) {
    var a = deg * Math.PI / 180, ux = Math.sin(a), uy = -Math.cos(a), bx = GROUND.batX, by = GROUND.batY;
    var b = bx * ux + by * uy, c = bx * bx + by * by - r * r;
    var t = -b + Math.sqrt(Math.max(0, b * b - c));
    return [bx + ux * t, by + uy * t];
  }
  // a region's range on the drawing (screen degrees), mirrored for a left-hander
  function screenRange(z, hand) { return hand === 'L' ? [360 - z.to, 360 - z.from] : [z.from, z.to]; }
  function G(n) { return Math.round(n * GU * 100) / 100; }
  function arcPts(a0, a1, r) {
    var out = [], steps = Math.max(2, Math.ceil((a1 - a0) / 4));
    for (var i = 0; i <= steps; i++) out.push(rayHit(a0 + (a1 - a0) * i / steps, r));
    return out;
  }
  function polyPath(pts) { return 'M' + pts.map(function (p) { return G(p[0]) + ' ' + G(p[1]); }).join('L') + 'Z'; }
  function groundSvg(hand, uid) {
    var parts = [], id = uid || 'dang';
    parts.push('<defs><radialGradient id="' + id + '-grass" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#5fb83a"/><stop offset=".7" stop-color="#3f9a26"/><stop offset="1" stop-color="#2d7a1b"/></radialGradient></defs>');
    parts.push('<circle r="' + (GU + 8) + '" fill="#1d5a12"/><circle r="' + GU + '" fill="url(#' + id + '-grass)"/>');
    REGIONS.forEach(function (z, i) {
      var s = screenRange(z, hand), inner = [[GROUND.batX, GROUND.batY]].concat(arcPts(s[0], s[1], GROUND.ring));
      var ringP = arcPts(s[0], s[1], GROUND.ring), ropeP = arcPts(s[0], s[1], GROUND.rope).reverse();
      parts.push('<path class="dan-rg' + (i % 2 ? ' dan-rg-alt' : '') + '" data-region="' + z.id + '" data-depth="inner" d="' + polyPath(inner) + '"/>');
      parts.push('<path class="dan-rg dan-rg-deep' + (i % 2 ? ' dan-rg-alt' : '') + '" data-region="' + z.id + '" data-depth="deep" d="' + polyPath(ringP.concat(ropeP)) + '"/>');
    });
    parts.push('<circle r="' + GU + '" fill="none" stroke="rgba(255,255,255,.85)" stroke-width="1.2" pointer-events="none"/>');
    parts.push('<circle r="' + G(GROUND.ring) + '" fill="none" stroke="rgba(255,255,255,.7)" stroke-width=".7" stroke-dasharray="3 2.4" pointer-events="none"/>');
    parts.push('<g pointer-events="none"><rect x="-4.2" y="-15" width="8.4" height="30" rx="1" fill="#d8b57a"/><path d="M-5.5 -11.5h11M-5.5 11.5h11" stroke="#fff" stroke-width=".55"/>'
      + '<circle cx="' + G(GROUND.batX) + '" cy="' + G(GROUND.batY) + '" r="2.1" fill="#fff" stroke="#16a34a" stroke-width=".8"/></g>');
    // the names, along the line from the striker, the right way up
    REGIONS.forEach(function (z) {
      var s = screenRange(z, hand), mid = (s[0] + s[1]) / 2, a = mid * Math.PI / 180;
      var rope = rayHit(mid, GROUND.rope), bx = GROUND.batX, by = GROUND.batY;
      var share = z.id === 'straight' ? 0.7 : 0.64;
      var x = bx + (rope[0] - bx) * share, y = by + (rope[1] - by) * share;
      var rot = Math.atan2(-Math.cos(a), Math.sin(a)) * 180 / Math.PI;
      if (rot > 90 || rot < -90) rot += 180;
      parts.push('<text class="dan-rl" transform="translate(' + G(x) + ' ' + G(y) + ') rotate(' + Math.round(rot * 10) / 10 + ')">' + esc(z.label) + '</text>');
    });
    var off = hand === 'L' ? 1 : -1;
    parts.push('<text class="dan-side-t" x="' + (off * 74) + '" y="96">OFF SIDE</text><text class="dan-side-t" x="' + (-off * 74) + '" y="96">LEG SIDE</text>');
    parts.push('<g class="dan-mark"></g>');
    return parts.join('');
  }
  // a pointer event → ground units (the rope at 1), null off the drawing
  function groundPoint(svg, ev) {
    var r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    var s = Math.min(r.width, r.height) / 224;
    var x = (ev.clientX - r.left - r.width / 2) / s / GU, y = (ev.clientY - r.top - r.height / 2) / s / GU;
    if (Math.hypot(x, y) > GROUND.rope + 0.1) return null;
    return { x: r3(x), y: r3(y) };
  }
  // on the rope along the same line from the striker (a boundary)
  function toRope(x, y) {
    var deg = angleAt(x, y), p = rayHit(deg, GROUND.rope);
    return { x: r3(p[0]), y: r3(p[1]) };
  }
  function inField(x, y) {
    var r = Math.hypot(x, y);
    if (r <= GROUND.rope) return { x: x, y: y };
    return { x: r3(x / r * GROUND.rope), y: r3(y / r * GROUND.rope) };
  }
  // createGround(el, opts) — the ground to tap: opts.onPick({x, y}), hand
  function createGround(el, opts) {
    var o = {}, k, doc = el.ownerDocument || document;
    for (k in (opts || {})) o[k] = opts[k];
    var svg = null, key = '', spot = null, hot = '';
    function build() {
      var kk = [o.hand, o.uid].join('|');
      if (svg && kk === key) return;
      key = kk;
      el.innerHTML = '<svg class="dan-ground-svg" viewBox="-112 -112 224 224" role="img" aria-label="Where the batter played it — tap the ground">' + groundSvg(o.hand === 'L' ? 'L' : 'R', o.uid) + '</svg><div class="dan-g-read" hidden></div>';
      svg = el.querySelector('svg');
      svg.addEventListener('pointermove', onMove);
      svg.addEventListener('pointerleave', function () { light(null); });
      svg.addEventListener('click', onClick);
      draw(false);
    }
    function light(hit) {
      var sig = hit ? hit.region + '|' + hit.depth : '';
      if (sig === hot) return;
      hot = sig;
      Array.prototype.forEach.call(svg.querySelectorAll('.dan-rg'), function (p) {
        p.classList.toggle('dan-hot', !!hit && p.getAttribute('data-region') === hit.region && p.getAttribute('data-depth') === hit.depth);
      });
      var rd = el.querySelector('.dan-g-read');
      if (rd) { rd.hidden = !hit; if (hit) rd.textContent = regionLabel(hit.region, hit.depth); }
    }
    function hitOf(pt) {
      if (!pt) return null;
      var p = o.boundary ? toRope(pt.x, pt.y) : inField(pt.x, pt.y);
      var at = regionAt(p.x, p.y, o.hand === 'L' ? 'L' : 'R');
      return { x: p.x, y: p.y, region: at.region, depth: o.boundary ? 'deep' : at.depth };
    }
    function onMove(ev) { if (!o.enabled || ev.pointerType === 'touch') return; light(hitOf(groundPoint(svg, ev))); }
    function onClick(ev) {
      if (!o.enabled) return;
      var h = hitOf(groundPoint(svg, ev));
      if (!h) return;
      light(null);
      if (o.onPick) o.onPick({ x: h.x, y: h.y });
    }
    function draw(animate) {
      var g = svg && svg.querySelector('.dan-mark');
      if (!g) return;
      Array.prototype.forEach.call(svg.querySelectorAll('.dan-rg'), function (p) {
        p.classList.toggle('dan-picked', !!spot && p.getAttribute('data-region') === spot.region && p.getAttribute('data-depth') === (spot.depth || 'inner'));
      });
      if (!spot || spot.x == null) { g.innerHTML = ''; return; }
      var bx = G(GROUND.batX), by = G(GROUND.batY), ex = G(spot.x), ey = G(spot.y);
      var len = Math.round(Math.hypot(ex - bx, ey - by) * (spot.six ? 1.25 : 1) + 2);
      var d = spot.six
        ? 'M' + bx + ' ' + by + 'Q' + Math.round(((bx + ex) / 2 + (ey - by) * 0.18) * 100) / 100 + ' ' + Math.round(((by + ey) / 2 - (ex - bx) * 0.18) * 100) / 100 + ' ' + ex + ' ' + ey
        : 'M' + bx + ' ' + by + 'L' + ex + ' ' + ey;
      g.innerHTML = '<path class="dan-trail' + (animate ? ' dan-anim' : '') + (spot.src === 'ww' ? ' dan-ww' : '') + '" d="' + d + '" style="--len:' + len + '"/>'
        + (animate ? '<circle class="dan-ripple" cx="' + ex + '" cy="' + ey + '" r="3"/>' : '')
        + '<circle class="dan-ball' + (animate ? ' dan-anim' : '') + '" cx="' + ex + '" cy="' + ey + '" r="2.4"/>';
    }
    function update(n) {
      for (var kk in (n || {})) o[kk] = n[kk];
      build();
      svg.classList.toggle('dan-off', !o.enabled);
      svg.classList.toggle('dan-boundary', !!o.boundary);
    }
    // spot: { x, y, region, depth, src, six } | { region, depth } (no spot) | null
    function setSpot(s, animate) {
      var sig = JSON.stringify(s || null);
      if (sig === JSON.stringify(spot || null) && !animate) return;
      spot = s ? JSON.parse(sig) : null;
      draw(!!animate);
    }
    build();
    return { el: el, update: update, setSpot: setSpot, options: function () { return o; } };
  }
  /* ================================================================
     7. THE DELIVERY ANALYSIS WORKSPACE — one window per ball: after it is
     scored on this laptop (after the wagon wheel when that opens), or for
     any delivery from the card, the pending list or the pitch map. Every
     tap is saved at once on that delivery (by its id); Done, Esc or the
     next ball's key close it, and that key still scores. Sections open as
     the answers need them: a ball left or beaten asks no shot and no
     direction; played and missed, the stroke tried; a stroke played, its
     shot and where it went.
     host:
       doc, isOn(), balls()
       kindOf(e)      'pace' | 'spin' | null — the bowler's type (profile)
       profileOf(e)   the bowler's profile | null
       handOf(e)      'R' | 'L' — the striker;  setHand(e, h)
       savePitch(e, pitch | null), saveAnalysis(e, analysis | null)
       wwLinked(e)    true when the wagon wheel keeps this ball's direction
       saveShot(e, { x, y, hand })   the wagon wheel's own record
       isDue(e)       asked while the switch was on (the pending list)
       sideChoice(e)  { side, at } | null — the card's pick for the bowler
       openProfile(e), toast(msg, ms), onClosed(id, how)
     ================================================================ */
  var RESP_TIP = { beaten: 'No contact', left: 'No stroke offered', defended: 'Bat on ball', playmiss: 'Stroke, no contact', edged: 'Off the edge',
    controlled: 'Clean stroke', aggressive: 'Attacking stroke', mistimed: 'Poor contact', other: 'Own words' };
  var RESP_TINT = { beaten: '#ff453a', left: '#8e8e93', defended: '#30d158', playmiss: '#ff9f0a', edged: '#ffd60a', controlled: '#32d74b', aggressive: '#0a84ff', mistimed: '#bf5af2', other: '#8e8e93' };
  var CAT_LABEL = {};
  SHOT_CATS.forEach(function (c) { CAT_LABEL[c.id] = c.label; });
  // a bowler's saved variations (the profile's words) → the tags they name
  var PROFILE_TAGS = { inswing: ['inswing'], outswing: ['outswing'], swing: ['inswing', 'outswing'], reverse: ['revin', 'revout'],
    seam: ['seamin', 'seamaway'], slower: ['slower'], cutter: ['offcutter', 'legcutter'], offcutter: ['offcutter'], legcutter: ['legcutter'],
    knuckle: ['knuckle'], googly: ['googly'], doosra: ['doosra'], armball: ['armball'], carrom: ['carrom'], topspinner: ['topspinner'],
    slider: ['slider'], flipper: ['flipper'] };
  function profileTags(prof) {
    var out = [];
    ((prof && prof.variations) || []).forEach(function (v) { (PROFILE_TAGS[v] || []).forEach(function (t) { if (out.indexOf(t) < 0) out.push(t); }); });
    return out;
  }
  function copyOf(o) { var n = {}; for (var k in (o || {})) n[k] = o[k]; return n; }
  function setHtml(el, h) { if (el && el.innerHTML !== h) el.innerHTML = h; }
  function each(root, sel, fn) { Array.prototype.forEach.call(root.querySelectorAll(sel), fn); }

  function createWorkspace(host) {
    var doc = host.doc || document, win = doc.defaultView || window;
    var P = pmod();
    if (P && P.injectCss) P.injectCss(doc);
    injectCss(doc);
    var ui = { ov: null, view: null, ground: null };
    var st = { id: null, mode: null, more: null, cat: null, q: '', ownVar: false, ownShot: false, pend: null, mem: {}, sd: null, flash: 0 };

    function on() { try { return !!host.isOn(); } catch (e) { return false; } }
    function balls() { try { return host.balls() || []; } catch (e) { return []; } }
    function entryById(id) { var log = balls(); for (var i = log.length - 1; i >= 0; i--) if (log[i] && str(log[i].deliveryId) === str(id)) return log[i]; return null; }
    function newest() { var log = balls(); for (var i = log.length - 1; i >= 0; i--) if (isDel(log[i])) return log[i]; return null; }
    function current() { return st.id ? entryById(st.id) : null; }
    function cur() { var e = current(); return cleanAnalysis(e && e.analysis) || {}; }
    function kindOf(e) {
      var k = null;
      try { k = host.kindOf ? host.kindOf(e) : null; } catch (x) { k = null; }
      if (k === 'pace' || k === 'spin') return k;
      var p = pitchOf(e);
      return p && p.k ? p.k : 'pace';
    }
    function hasKind(e) { try { var k = host.kindOf ? host.kindOf(e) : null; return k === 'pace' || k === 'spin'; } catch (x) { return false; } }
    function handOfE(e) {
      var p = pitchOf(e);
      if (p && p.hand) return p.hand;
      var d = e && e.analysis && e.analysis.dir;
      if (d && d.hand) return d.hand === 'L' ? 'L' : 'R';
      try { return host.handOf(e) === 'L' ? 'L' : 'R'; } catch (x) { return 'R'; }
    }
    function linked(e) { try { return !!(host.wwLinked && host.wwLinked(e)); } catch (x) { return false; } }
    function due(e) { try { return host.isDue ? !!host.isDue(e) : true; } catch (x) { return true; } }
    function phaseList(e) {
      var key = P.phaseKeyOf(e);
      return balls().filter(function (b) { return isDel(b) && b.deliveryId && P.phaseKeyOf(b) === key; });
    }
    function pending() { return pendingOf(balls(), { due: due }); }
    function sideOf(e) { return sideDefault(balls(), e, { handOf: handOfE, choice: host.sideChoice }); }

    /* ---------- saving: every tap, at once ---------- */
    // what this window shows as the side, not yet saved, goes with the ball's first change
    function patch(fields, opts) {
      var e = current();
      if (!e) return null;
      var a = cleanAnalysis(e.analysis) || {}, n = copyOf(a);
      for (var k in fields) { if (fields[k] === null || fields[k] === undefined || fields[k] === '') delete n[k]; else n[k] = fields[k]; }
      if (!(opts && opts.noDefault) && !n.side && st.sd && st.sd.side) n.side = st.sd.side;
      n.at = Date.now();
      var clean = cleanAnalysis(n);
      if (!sameAnalysis(clean, a)) { try { host.saveAnalysis(e, clean); } catch (x) { /* the panel's own problem */ } }
      return clean;
    }
    function savePitchOf(e, pitch) { try { host.savePitch(e, pitch ? P.cleanPitch(pitch) : null); } catch (x) { /* the panel's own problem */ } }
    function markPitch(e, pitch) {
      savePitchOf(e, pitch);
      var a = cleanAnalysis(e.analysis) || {}, f = {};
      // a spot has its own length: a plain length tag goes (the wide yorker stays)
      if (pitch && a.type && a.type !== 'wideyorker') f.type = null;
      patch(f);
      st.pend = null;
      st.dropPitch = !!(pitch && !pitch.ft);
    }
    function pendOf(e) { if (!st.pend || st.pend.id !== str(e.deliveryId)) st.pend = { id: str(e.deliveryId), len: null, line: null }; return st.pend; }

    function toggleTag(id) {
      var t = TAG[id];
      if (!t) return;
      var a = cur(), f = {};
      f[t.group] = a[t.group] === id ? null : id;
      patch(f);
    }
    function pickResp(id) {
      var e = current();
      if (!e || !RESP[id]) return;
      var a = cur(), next = a.response === id ? null : id, allow = allowOf(next), f = { response: next };
      // what the new answer rules out is kept here a moment, and comes back if the answer does
      var mem = st.mem[st.id] || (st.mem[st.id] = {});
      ['shot', 'shotText', 'dir', 'edge'].forEach(function (k) { if (a[k]) mem[k] = a[k]; });
      if (allow.shot) { if (!a.shot && mem.shot && !(next === 'defended' && SHOT[mem.shot] && SHOT[mem.shot].family !== 'defence')) f.shot = mem.shot; if (!a.shotText && mem.shotText) f.shotText = mem.shotText; }
      if (allow.dir && !a.dir && mem.dir) f.dir = mem.dir;
      if (allow.edge && !a.edge && mem.edge) f.edge = mem.edge;
      if (next !== 'other') f.responseText = null;
      st.cat = null; st.q = '';
      var q = ui.ov && ui.ov.querySelector('#dan-shotq');
      if (q) q.value = '';
      patch(f);
    }
    function pickShot(id) { var a = cur(); patch({ shot: a.shot === id ? null : id }); }
    function pickEdge(id) { var a = cur(); patch({ edge: a.edge === id ? null : id }); }
    function pickDir(pt) {
      var e = current();
      if (!e) return;
      var hand = handOfE(e);
      if (linked(e)) {
        // the wagon wheel keeps this ball's spot: one record, never two
        try { host.saveShot(e, { x: pt.x, y: pt.y, hand: hand }); } catch (x) { /* the panel's own problem */ }
        patch({ dir: null });
      } else patch({ dir: { x: pt.x, y: pt.y, hand: hand } });
      st.dropDir = true;
    }
    function clearDir() {
      var e = current();
      if (!e) return;
      patch({ dir: null }, { noDefault: true });
    }
    function pickLen(len) {
      var e = current();
      if (!e) return;
      var k = kindOf(e), p = pitchOf(e), hand = handOfE(e), a = cur();
      if (len === 'wideyorker') { patch({ type: a.type === 'wideyorker' ? null : 'wideyorker' }); return; }
      if (len === 'fulltoss') {
        if (p && p.ft) { savePitchOf(e, null); patch({}); return; }
        markPitch(e, { ft: true, hand: hand, k: k });
        return;
      }
      if (p && !p.ft) { markPitch(e, { x: p.x, y: P.quickY(len, p.k || k), hand: p.hand, k: p.k || k }); return; }
      if (p && p.ft) savePitchOf(e, null);
      var pd = pendOf(e);
      if (pd.line) { markPitch(e, { x: P.quickX(pd.line, hand), y: P.quickY(len, k), hand: hand, k: k }); return; }
      // a length alone is kept as the ball's length (no spot); tapped again, it goes
      pd.len = a.type === len ? null : len;
      patch({ type: a.type === len ? null : len });
    }
    function pickLine(line) {
      var e = current();
      if (!e) return;
      var k = kindOf(e), p = pitchOf(e), hand = handOfE(e), a = cur(), pd = pendOf(e);
      if (p && !p.ft) { markPitch(e, { x: P.quickX(line, p.hand), y: p.y, hand: p.hand, k: p.k || k }); return; }
      var len = a.type ? DTYPE[a.type].len : pd.len;
      if (len) { markPitch(e, { x: P.quickX(line, hand), y: P.quickY(len, k), hand: hand, k: k }); return; }
      pd.line = pd.line === line ? null : line;
    }
    function pitchSpot(pt) {
      var e = current();
      if (!e) return;
      markPitch(e, { x: pt.x, y: pt.y, hand: handOfE(e), k: kindOf(e) });
    }
    function clearPitch() {
      var e = current();
      if (!e) return;
      st.pend = null;
      if (pitchOf(e)) savePitchOf(e, null);
      patch({ type: null }, { noDefault: true });
    }
    function setHand(h) {
      var e = current();
      if (!e || handOfE(e) === h) return;
      try { host.setHand(e, h); } catch (x) { /* the panel's own problem */ }
      // what was marked stays where it was drawn: the same side of the stumps for the batter
      var p = pitchOf(e);
      if (p && p.hand !== h) { if (!p.ft) p.x = -p.x; p.hand = h; savePitchOf(e, p); }
      var a = cur();
      if (a.dir && a.dir.hand !== h) { var d = copyOf(a.dir); if (d.x != null) d.x = -d.x; d.hand = h; patch({ dir: d }, { noDefault: true }); }
      var w = wagonSpot(e);
      if (w && w.hand !== h && linked(e)) { try { host.saveShot(e, { x: -w.x, y: w.y, hand: h }); } catch (x) { /* the panel's own problem */ } }
    }
    function commitText(el) {
      var v = cleanText(el.value, 40), a = cur();
      if (el.id === 'dan-vartext' && v !== (a.varText || '')) patch({ varText: v || null });
      if (el.id === 'dan-resptext' && v !== (a.responseText || '')) patch({ responseText: v || null, response: 'other' });
      if (el.id === 'dan-shottext' && v !== (a.shotText || '')) patch({ shotText: v || null });
      if (el.id === 'dan-dirtext' && a.dir && a.dir.region === 'other' && v !== (a.dir.text || '')) patch({ dir: { region: 'other', text: v || null, hand: a.dir.hand } });
      el.value = v;
    }

    /* ---------- the window ---------- */
    function ensure() {
      if (ui.ov && ui.ov.isConnected) return ui.ov;
      var ov = doc.createElement('div');
      ov.className = 'pmap-overlay pmap-ui dan-ov';
      ov.id = 'dan-overlay';
      ov.innerHTML = '<div class="pmap-sheet dan-ws" role="dialog" aria-modal="true" aria-labelledby="dan-title">'
        + '<div class="dan-grab" aria-hidden="true"></div>'
        + '<div class="dan-head"><div class="dan-head-m"><div class="pmap-kicker" id="dan-kick"></div>'
        + '<h3 id="dan-title">Delivery analysis <span class="pmap-res" id="dan-res"></span></h3></div>'
        + '<div class="dan-head-r"><span class="dan-pill" id="dan-pill"></span>'
        + '<div class="dan-nav"><button type="button" class="pmap-x dan-navb" data-dan-prev aria-label="Previous ball">‹</button><button type="button" class="pmap-x dan-navb" data-dan-next aria-label="Next ball">›</button></div>'
        + '<button type="button" class="pmap-x" data-dan-close aria-label="Close">✕</button></div></div>'
        + '<div class="dan-body">'
        + '<div class="dan-col dan-col-a">'
        + '  <section class="dan-sec" id="dan-s-bowl"><div class="dan-h"><b>Bowling</b><span>over or around the wicket</span></div><div id="dan-bowl"></div></section>'
        + '  <section class="dan-sec" id="dan-s-var"><div class="dan-h"><b>Variation</b><span id="dan-var-h">one per group</span></div><div id="dan-var"></div>'
        + '    <input type="text" class="dan-in" id="dan-vartext" maxlength="40" placeholder="Another variation — your own words" hidden></section>'
        + '</div>'
        + '<div class="dan-col dan-col-b">'
        + '  <section class="dan-sec" id="dan-s-pitch"><div class="dan-h"><b>Pitch map</b><span id="dan-pitch-h">where it pitched</span></div>'
        + '    <div class="dan-pitch-wrap"><div class="dan-pitch" id="dan-pitch"></div><div class="pmap-cap-read dan-pitch-read" id="dan-pitch-read"></div></div>'
        + '    <div id="dan-pitch-q"></div></section>'
        + '</div>'
        + '<div class="dan-col dan-col-c">'
        + '  <section class="dan-sec" id="dan-s-resp"><div class="dan-h"><b>Batter</b><span>what they did</span></div><div id="dan-resp"></div>'
        + '    <input type="text" class="dan-in" id="dan-resptext" maxlength="40" placeholder="What the batter did — your own words" hidden><div id="dan-edge"></div></section>'
        + '  <section class="dan-sec" id="dan-s-shot"><div class="dan-h"><b id="dan-shot-t">Shot</b><span id="dan-shot-h"></span></div>'
        + '    <div class="dan-shot-in"><input type="search" class="dan-in" id="dan-shotq" placeholder="Search shots — cover, pull, sweep…" autocomplete="off" aria-label="Search shots"></div>'
        + '    <div id="dan-shot"></div>'
        + '    <input type="text" class="dan-in" id="dan-shottext" maxlength="40" placeholder="Another shot — your own words" hidden></section>'
        + '</div>'
        + '<div class="dan-col dan-col-d">'
        + '  <section class="dan-sec" id="dan-s-dir"><div class="dan-h"><b>Shot direction</b><span id="dan-dir-h">where the batter played it</span></div>'
        + '    <div class="dan-ground" id="dan-ground"></div><div class="dan-dir-read" id="dan-dir-read"></div>'
        + '    <div class="dan-dir-other" id="dan-dir-other"></div>'
        + '    <input type="text" class="dan-in" id="dan-dirtext" maxlength="40" placeholder="Where it went — your own words" hidden></section>'
        + '</div>'
        + '</div>'
        + '<div class="dan-foot"><div class="dan-foot-l" id="dan-foot-l"></div>'
        + '<div class="dan-foot-r"><button type="button" class="pmap-btn pmap-soft" data-dan-skip>Skip <kbd>Esc</kbd></button>'
        + '<button type="button" class="pmap-btn pmap-cta" data-dan-done>Done <kbd>Enter</kbd></button></div></div>'
        + '</div>';
      doc.body.appendChild(ov);
      ui.ov = ov;
      ui.view = P.createView(ov.querySelector('#dan-pitch'), { range: 'batting', rail: true, mode: 'capture', uid: 'danp', hand: 'R', k: 'pace', onPick: function (pt) { pitchSpot(pt); render(); } });
      ui.ground = createGround(ov.querySelector('#dan-ground'), { hand: 'R', uid: 'dang', enabled: false, onPick: function (pt) { pickDir(pt); render(); } });
      ov.addEventListener('click', onClick);
      ov.addEventListener('change', function (ev) { var t = ev.target; if (t && /^dan-(var|resp|shot|dir)text$/.test(t.id)) { commitText(t); render(); } });
      ov.addEventListener('input', function (ev) { if (ev.target && ev.target.id === 'dan-shotq') { st.q = ev.target.value; renderShot(); } });
      win.addEventListener('keydown', onKey, true);
      return ov;
    }
    function isOpen() { return !!(st.id && ui.ov && ui.ov.classList.contains('show')); }
    function open(id, opts) {
      opts = opts || {};
      if (!on() || id == null) return false;
      var e = entryById(id);
      if (!e || !isDel(e)) return false;
      if (opts.auto) {
        var nw = newest();
        if (!nw || str(nw.deliveryId) !== str(id)) return false;
        if (statusOf(e).state === 'complete') return false;
      }
      ensure();
      var same = st.id === str(id);
      st.id = str(id);
      st.mode = opts.mode || (opts.auto ? 'auto' : 'edit');
      if (!same) { st.more = null; st.cat = null; st.q = ''; st.ownVar = false; st.ownShot = false; st.pend = null; st.dropPitch = false; st.dropDir = false; }
      var q = ui.ov.querySelector('#dan-shotq');
      if (q && !same) q.value = '';
      render();
      if (!ui.ov.classList.contains('show')) { ui.ov.classList.remove('show'); void ui.ov.offsetWidth; ui.ov.classList.add('show'); }
      return true;
    }
    function close(how) {
      var id = st.id;
      st.id = null; st.mode = null; st.pend = null; st.sd = null;
      if (ui.ov) ui.ov.classList.remove('show');
      if (id && host.onClosed) { try { host.onClosed(id, how || 'close'); } catch (x) { /* the panel's own problem */ } }
    }
    // Done: the side shown is confirmed with it; reviewing, on to the next ball waiting
    function done() {
      var e = current();
      if (!e) { close('done'); return; }
      var a = cur();
      if (!a.side && st.sd && st.sd.side) patch({});
      if (st.mode === 'review') {
        var list = pending(), ids = list.map(function (x) { return str(x.deliveryId); }), at = ids.indexOf(st.id);
        var nxt = list.filter(function (x, i) { return i > at && str(x.deliveryId) !== st.id; })[0] || list.filter(function (x) { return str(x.deliveryId) !== st.id && statusOf(x).state !== 'complete'; })[0];
        if (nxt) { open(nxt.deliveryId, { mode: 'review' }); return; }
      }
      close('done');
    }
    function step(dir) {
      var e = current();
      if (!e) return;
      var list = phaseList(e), at = -1;
      for (var i = 0; i < list.length; i++) if (str(list[i].deliveryId) === st.id) { at = i; break; }
      var to = list[at + dir];
      if (to) open(to.deliveryId, { mode: st.mode === 'review' ? 'review' : 'edit' });
    }
    function onKey(ev) {
      if (!isOpen()) return;
      // a window over it (the bowler's profile): the keys are that window's
      try { if (host.busy && host.busy()) return; } catch (x) { /* the panel's own problem */ }
      var t = ev.target, tag = lower(t && t.tagName), inside = !!(t && ui.ov.contains(t));
      if (ev.key === 'Escape') {
        ev.preventDefault(); ev.stopImmediatePropagation();
        if (inside && (tag === 'input' || tag === 'textarea')) { t.blur(); return; }
        close('skip');
        return;
      }
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        if (inside && ev.key === 'Enter') { ev.preventDefault(); ev.stopImmediatePropagation(); if (t.id !== 'dan-shotq') commitText(t); t.blur(); render(); }
        return;
      }
      if (ev.key === 'Enter') { ev.preventDefault(); ev.stopImmediatePropagation(); done(); return; }
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (['Shift', 'Tab', ' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead'].indexOf(ev.key) >= 0) return;
      // any other key: the window goes (everything is already saved) and the key goes on — it scores
      close('key');
    }
    function onClick(ev) {
      if (ev.target === ui.ov) { close('outside'); return; }
      var b = ev.target.closest ? ev.target.closest('button') : null;
      if (!b || b.disabled) return;
      if (b.hasAttribute('data-dan-close')) { close('close'); return; }
      if (b.hasAttribute('data-dan-skip')) { close('skip'); return; }
      if (b.hasAttribute('data-dan-done')) { done(); return; }
      if (b.hasAttribute('data-dan-prev')) { step(-1); return; }
      if (b.hasAttribute('data-dan-next')) { step(1); return; }
      if (b.hasAttribute('data-dan-goto')) { open(b.getAttribute('data-dan-goto'), { mode: 'review' }); return; }
      var e = current();
      if (!e) { close('gone'); return; }
      if (b.hasAttribute('data-side')) patch({ side: b.getAttribute('data-side') }, { noDefault: true });
      else if (b.hasAttribute('data-h')) setHand(b.getAttribute('data-h') === 'L' ? 'L' : 'R');
      else if (b.hasAttribute('data-dan-prof')) { if (host.openProfile) host.openProfile(e); return; }
      else if (b.hasAttribute('data-tag')) toggleTag(b.getAttribute('data-tag'));
      else if (b.hasAttribute('data-dan-more')) st.more = !(st.more === true);
      else if (b.hasAttribute('data-dan-ownvar')) { st.ownVar = true; render(); var iv = ui.ov.querySelector('#dan-vartext'); if (iv) iv.focus(); return; }
      else if (b.hasAttribute('data-len')) pickLen(b.getAttribute('data-len'));
      else if (b.hasAttribute('data-line')) pickLine(b.getAttribute('data-line'));
      else if (b.hasAttribute('data-dan-pclear')) clearPitch();
      else if (b.hasAttribute('data-resp')) { pickResp(b.getAttribute('data-resp')); if (b.getAttribute('data-resp') === 'other') { render(); var ir = ui.ov.querySelector('#dan-resptext'); if (ir) ir.focus(); return; } }
      else if (b.hasAttribute('data-edge')) pickEdge(b.getAttribute('data-edge'));
      else if (b.hasAttribute('data-cat')) { st.cat = b.getAttribute('data-cat'); st.q = ''; var iq = ui.ov.querySelector('#dan-shotq'); if (iq) iq.value = ''; }
      else if (b.hasAttribute('data-shot')) pickShot(b.getAttribute('data-shot'));
      else if (b.hasAttribute('data-dan-ownshot')) { st.ownShot = true; render(); var is = ui.ov.querySelector('#dan-shottext'); if (is) is.focus(); return; }
      else if (b.hasAttribute('data-dan-dclear')) clearDir();
      else if (b.hasAttribute('data-dan-dother')) {
        // not on the map: "Other", in the scorer's own words (a second tap takes it back)
        var ca = cur(), isOther = !!(ca.dir && ca.dir.region === 'other');
        patch({ dir: isOther ? null : { region: 'other', hand: handOfE(e) } });
        render();
        var idt = ui.ov.querySelector('#dan-dirtext');
        if (!isOther && idt && !idt.hidden) idt.focus();
        return;
      }
      render();
    }

    /* ---------- drawing it ---------- */
    function render() {
      if (!st.id || !ui.ov) return;
      if (!on()) { close('off'); return; }
      var e = current();
      if (!e) { close('gone'); return; }
      if (st.mode === 'auto') { var nw = newest(); if (!nw || str(nw.deliveryId) !== st.id) { close('newer'); return; } }
      var ov = ui.ov, a = cleanAnalysis(e.analysis) || {}, f = P.factsOf(e), k = kindOf(e), hand = handOfE(e), p = pitchOf(e);
      st.sd = a.side ? null : sideOf(e);
      var s = statusOf(e);
      // the head
      ov.querySelector('#dan-kick').textContent = (P.isRegulation(e) ? 'Innings ' + num(e.innings || 1) + ' · ' : 'Super Over · ') + 'Over ' + str(e.over) + ' · ' + (e.bowler || 'Bowler not set') + ' to ' + (e.striker || '—');
      var res = ov.querySelector('#dan-res');
      res.textContent = P.resultText(e, f);
      res.className = 'pmap-res pmap-o-' + P.outcomeOf(f);
      var pill = ov.querySelector('#dan-pill');
      var pend0 = s.missing.filter(function (m) { return !(m === 'side' && st.sd); });
      pill.className = 'dan-pill dan-pill-' + (s.state === 'complete' ? 'ok' : (s.state === 'none' && !st.sd ? 'none' : 'part'));
      pill.textContent = s.state === 'complete' ? '✓ Complete' : (pend0.length ? 'Needs ' + pend0.map(function (m) { return MISSING_LABEL[m]; }).join(' · ') : 'Ready — Done saves it');
      var list = phaseList(e), at = -1;
      for (var i = 0; i < list.length; i++) if (str(list[i].deliveryId) === st.id) { at = i; break; }
      var pv = ov.querySelector('[data-dan-prev]'), nx = ov.querySelector('[data-dan-next]');
      pv.disabled = at <= 0; nx.disabled = at < 0 || at >= list.length - 1;
      pv.title = at > 0 ? 'Ball ' + str(list[at - 1].over) : ''; nx.title = at >= 0 && at < list.length - 1 ? 'Ball ' + str(list[at + 1].over) : '';
      renderBowl(e, a, hand);
      renderVar(e, a, k);
      renderPitch(e, a, k, hand, p);
      renderResp(e, a);
      renderShot();
      renderDir(e, a, f, hand);
      renderFoot();
    }
    function renderBowl(e, a, hand) {
      var sd = st.sd, side = a.side || (sd && sd.side) || '', dflt = !a.side && !!sd;
      var why = !dflt ? '' : sd.why === 'card' ? 'as set on the card' : sd.why === 'hand' ? 'as to the last ' + (hand === 'L' ? 'left' : 'right') + '-hander' : 'as the last ball';
      var prof = null, txt = '';
      try { prof = host.profileOf ? host.profileOf(e) : null; } catch (x) { prof = null; }
      txt = prof && P.profileText(prof);
      var vars = prof ? P.variationLabels(prof) : [];
      var h = '<div class="dan-sides" role="radiogroup" aria-label="Bowled from">'
        + SIDES.map(function (sx) {
          var onS = side === sx.id;
          return '<button type="button" role="radio" aria-checked="' + onS + '" class="dan-sidebtn' + (onS ? ' on' : '') + (onS && dflt ? ' dan-dflt' : '') + '" data-side="' + sx.id + '"><i class="dan-side-ic dan-side-' + sx.id + '"></i><b>' + esc(sx.label) + '</b></button>';
        }).join('') + '</div>'
        + '<div class="dan-hint">' + (dflt ? '<span class="dan-sugg">Suggested</span> ' + esc(why) + ' — confirmed with your first tap or Done' : (a.side ? 'Saved for this ball · changes stay with the bowler\'s next balls' : 'Pick the side — the next balls start on it')) + '</div>'
        + '<div class="dan-bowler"><div class="dan-bowler-m"><b>' + esc(e.bowler || 'Bowler not set') + '</b><span>' + (txt ? esc(txt) : '<span class="pmap-dim">Bowling type not set yet</span>') + (vars.length ? ' · ' + esc(vars.slice(0, 4).join(', ')) + (vars.length > 4 ? ' +' + (vars.length - 4) : '') : '') + '</span></div>'
        + (host.openProfile && e.bowler ? '<button type="button" class="pmap-btn pmap-soft pmap-btn-sm" data-dan-prof>' + (txt ? 'Edit' : 'Set up') + '</button>' : '') + '</div>'
        + '<div class="dan-bat"><span>Batter</span><b>' + esc(e.striker || '—') + '</b><div class="pmap-seg pmap-seg-sm" aria-label="Batter\'s hand"><button type="button" data-h="R" class="' + (hand === 'R' ? 'on' : '') + '">Right-hand</button><button type="button" data-h="L" class="' + (hand === 'L' ? 'on' : '') + '">Left-hand</button></div></div>';
      setHtml(ui.ov.querySelector('#dan-bowl'), h);
    }
    function tagChip(t, a, prof) {
      var onT = a[t.group] === t.id;
      return '<button type="button" class="dan-chip' + (onT ? ' on' : '') + (t.plain ? ' dan-plain' : '') + (prof ? ' dan-prof' : '') + '" data-tag="' + t.id + '" aria-pressed="' + onT + '" title="' + esc(t.label) + '">' + esc(t.short || t.label) + '</button>';
    }
    function renderVar(e, a, k) {
      var prof = null;
      try { prof = host.profileOf ? host.profileOf(e) : null; } catch (x) { prof = null; }
      var mine = VAR_GROUPS.filter(function (g) { return g.kind === k; }), others = VAR_GROUPS.filter(function (g) { return g.kind !== k; });
      var more = st.more === true || others.some(function (g) { return a[g.id]; });
      var pt = profileTags(prof), h = '', shownG = mine.concat(more ? others : []);
      // the bowler's own variations: marked where they stand in their group;
      // a row of their own only for those of a group not shown (never twice)
      var apart = pt.filter(function (id) { return !shownG.some(function (g) { return g.id === TAG[id].group; }); });
      if (apart.length) h += '<div class="dan-g dan-g-prof"><div class="dan-gl">From the profile</div><div class="dan-chips">' + apart.map(function (id) { return tagChip(TAG[id], a, true); }).join('') + '</div></div>';
      shownG.forEach(function (g) {
        h += '<div class="dan-g" data-g="' + g.id + '"><div class="dan-gl">' + esc(g.label) + '</div><div class="dan-chips">' + g.tags.map(function (t) { return tagChip(t, a, pt.indexOf(t.id) >= 0); }).join('') + '</div></div>';
      });
      if (pt.length) h += '<div class="dan-g-key"><i></i>in ' + esc(e.bowler || 'the bowler') + '\'s profile</div>';
      h += '<div class="dan-g-foot">' + (others.length && !others.some(function (g) { return a[g.id]; }) ? '<button type="button" class="dan-link" data-dan-more>' + (more ? 'Fewer' : (k === 'spin' ? '＋ Swing, seam & pace' : '＋ Spin variations')) + '</button>' : '')
        + (!(st.ownVar || a.varText) ? '<button type="button" class="dan-link" data-dan-ownvar>＋ Own words</button>' : '') + '</div>';
      setHtml(ui.ov.querySelector('#dan-var'), h);
      ui.ov.querySelector('#dan-var-h').textContent = hasKind(e) ? (k === 'spin' ? 'spin first · one per group' : 'swing, seam, pace · one per group') : 'bowling type not set — pace first';
      var vt = ui.ov.querySelector('#dan-vartext');
      vt.hidden = !(st.ownVar || a.varText);
      if (doc.activeElement !== vt && vt.value !== (a.varText || '')) vt.value = a.varText || '';
    }
    function renderPitch(e, a, k, hand, p) {
      ui.view.update({ hand: hand, k: k, mode: 'capture' });
      var id = str(e.deliveryId), marks = [], f = P.factsOf(e);
      // the bowler's other balls of this spell, faint, for context
      phaseList(e).forEach(function (b) {
        if (str(b.deliveryId) === id || !sameBowlerOf(b, e)) return;
        var bp = pitchOf(b);
        if (!bp || bp.ft) return;
        marks.push({ id: str(b.deliveryId), x: bp.hand !== hand ? -bp.x : bp.x, y: bp.y, hand: hand, outcome: P.outcomeOf(P.factsOf(b)), faint: true });
      });
      if (p && !p.ft) marks.push({ id: id, x: p.x, y: p.y, hand: p.hand, outcome: P.outcomeOf(f) });
      ui.view.setMarkers(marks, p && !p.ft ? id : null);
      if (st.dropPitch && p && !p.ft) { ui.view.drop(id); st.dropPitch = false; }
      var pd = st.pend && st.pend.id === id ? st.pend : null;
      var len = p ? (p.ft ? 'fulltoss' : P.classifyLength(p.y, k)) : (a.type ? DTYPE[a.type].len : (pd && pd.len) || null);
      var line = p && !p.ft ? (P.QUICK_LINE_OF[p.line] || p.line) : (pd && pd.line) || null;
      var kind = str(e.ballType), extra = kind === 'Wd' || kind === 'WdW' ? 'A wide — a spot is optional' : (kind === 'Nb' || kind === 'NbW' ? 'A no-ball — a spot is optional' : '');
      var read;
      if (p) read = '<b>' + esc(p.ft ? 'Full toss' : P.lengthZone(P.classifyLength(p.y, k), k).label) + (a.type === 'wideyorker' ? ' · wide yorker' : '') + '</b><span>' + esc(p.ft ? 'did not pitch' : P.lineZone(P.classifyLine(p.x, p.hand)).label) + '</span><em>✓ saved</em>';
      else if (a.type) read = '<b>' + esc(DTYPE[a.type].label) + '</b><span>no spot — add the line for one</span><em>✓ saved</em>';
      else if (pd && pd.len) read = '<b>' + esc(P.lengthZone(pd.len, k).label) + '</b><span>now the line</span>';
      else if (pd && pd.line) read = '<b>' + esc(P.QUICK_LINE_LABEL[pd.line] || '') + '</b><span>now the length</span>';
      else read = '<b>Tap where it pitched</b><span>' + esc(extra || 'or a length, then a line') + '</span>';
      setHtml(ui.ov.querySelector('#dan-pitch-read'), read);
      ui.ov.querySelector('#dan-pitch-h').textContent = extra || 'where it pitched';
      var lens = P.LENGTHS[k === 'spin' ? 'spin' : 'pace'];
      var h = '<div class="dan-q"><div class="dan-q-row" aria-label="Length">'
        + lens.map(function (z) { return '<button type="button" class="pmap-q-b' + (len === z.id && a.type !== 'wideyorker' ? ' on' : '') + '" data-len="' + z.id + '" style="--qt:' + P.ZONE_TINT[z.id] + '"><i></i>' + esc(z.id === 'back' ? 'Back of length' : z.label) + '</button>'; }).join('')
        + '<button type="button" class="pmap-q-b' + (a.type === 'wideyorker' ? ' on' : '') + '" data-len="wideyorker" style="--qt:#ff375f"><i></i>Wide yorker</button>'
        + '<button type="button" class="pmap-q-b' + (len === 'fulltoss' ? ' on' : '') + '" data-len="fulltoss" style="--qt:#bf5af2"><i></i>Full toss</button>'
        + '</div><div class="dan-q-row" aria-label="Line">'
        + P.QUICK_LINES.map(function (lid) { return '<button type="button" class="pmap-q-b pmap-q-l' + (line === lid ? ' on' : '') + '" data-line="' + lid + '"' + (p && p.ft ? ' disabled' : '') + '>' + esc(P.QUICK_LINE_LABEL[lid]) + '</button>'; }).join('')
        + ((p || a.type) ? '<button type="button" class="pmap-q-b dan-clear" data-dan-pclear>Clear</button>' : '')
        + '</div></div>';
      setHtml(ui.ov.querySelector('#dan-pitch-q'), h);
    }
    function renderResp(e, a) {
      var h = '<div class="dan-resps" role="radiogroup" aria-label="What the batter did">' + RESPONSES.map(function (R) {
        var onR = a.response === R.id;
        return '<button type="button" role="radio" aria-checked="' + onR + '" class="dan-resp' + (onR ? ' on' : '') + '" data-resp="' + R.id + '" style="--qt:' + RESP_TINT[R.id] + '" title="' + esc(R.hint) + '"><b>' + esc(R.short) + '</b><span>' + esc(RESP_TIP[R.id]) + '</span></button>';
      }).join('') + '</div>';
      setHtml(ui.ov.querySelector('#dan-resp'), h);
      var rt = ui.ov.querySelector('#dan-resptext');
      rt.hidden = a.response !== 'other';
      if (doc.activeElement !== rt && rt.value !== (a.responseText || '')) rt.value = a.responseText || '';
      var allow = allowOf(a.response);
      setHtml(ui.ov.querySelector('#dan-edge'), allow.edge && a.response === 'edged' ? '<div class="dan-g"><div class="dan-gl">Which edge <span class="pmap-dim">optional</span></div><div class="dan-chips">'
        + EDGES.map(function (x) { return '<button type="button" class="dan-chip' + (a.edge === x.id ? ' on' : '') + '" data-edge="' + x.id + '" aria-pressed="' + (a.edge === x.id) + '">' + esc(x.label) + '</button>'; }).join('') + '</div></div>' : '');
    }
    function renderShot() {
      var e = current();
      if (!e || !ui.ov) return;
      var a = cleanAnalysis(e.analysis) || {}, R = a.response ? RESP[a.response] : null, allow = allowOf(a.response);
      var sec = ui.ov.querySelector('#dan-s-shot');
      var show = !!R && allow.shot;
      sec.classList.toggle('dan-idle', !show);
      ui.ov.querySelector('#dan-shot-t').textContent = !R ? 'Shot' : R.ask === 'defence' ? 'Defensive shot' : (R.ask === 'shot' ? 'Shot played' : 'Shot attempted');
      ui.ov.querySelector('#dan-shot-h').textContent = !R ? 'after what the batter did' : !allow.shot ? 'none — no stroke' : (R.ask === 'shot' ? 'search or pick' : 'optional');
      var qi = ui.ov.querySelector('#dan-shotq');
      qi.disabled = !show;
      if (!show) { setHtml(ui.ov.querySelector('#dan-shot'), '<div class="dan-idle-t">' + (!R ? 'Pick what the batter did — a stroke opens its shot here.' : 'No shot for a ball ' + (a.response === 'left' ? 'left' : 'that beat the bat') + '.') + '</div>'); ui.ov.querySelector('#dan-shottext').hidden = true; return; }
      var cat = st.cat || (a.shot && SHOT[a.shot] ? SHOT[a.shot].cat : (R.ask === 'defence' ? 'defence' : 'drive'));
      var q = lower(st.q), shots;
      if (q) shots = SHOTS.filter(function (x) { return lower(x.label).indexOf(q) >= 0 || lower(CAT_LABEL[x.cat]).indexOf(q) >= 0; });
      else shots = SHOTS.filter(function (x) { return x.cat === cat; });
      var h = q ? '' : '<div class="dan-cats" role="tablist" aria-label="Kind of shot">' + SHOT_CATS.map(function (c) {
        var has = a.shot && SHOT[a.shot] && SHOT[a.shot].cat === c.id;
        return '<button type="button" role="tab" aria-selected="' + (c.id === cat) + '" class="dan-cat' + (c.id === cat ? ' on' : '') + (has ? ' dan-has' : '') + '" data-cat="' + c.id + '">' + esc(c.label) + '</button>';
      }).join('') + '</div>';
      h += '<div class="dan-chips dan-shots">' + (shots.length ? shots.map(function (x) {
        var onS = a.shot === x.id;
        return '<button type="button" class="dan-chip dan-shotc' + (onS ? ' on' : '') + '" data-shot="' + x.id + '" aria-pressed="' + onS + '">' + esc(x.label) + (q ? '<span>' + esc(CAT_LABEL[x.cat]) + '</span>' : '') + '</button>';
      }).join('') : '<div class="dan-idle-t">No shot by that name — add it in your own words.</div>')
        + (!(st.ownShot || a.shotText) ? '<button type="button" class="dan-chip dan-own" data-dan-ownshot>＋ Own words</button>' : '') + '</div>';
      if (a.shot && SHOT[a.shot] && (q || SHOT[a.shot].cat !== cat)) h += '<div class="dan-shot-now">Picked: <b>' + esc(SHOT[a.shot].label) + '</b></div>';
      setHtml(ui.ov.querySelector('#dan-shot'), h);
      var stx = ui.ov.querySelector('#dan-shottext');
      stx.hidden = !(st.ownShot || a.shotText);
      if (doc.activeElement !== stx && stx.value !== (a.shotText || '')) stx.value = a.shotText || '';
    }
    function renderDir(e, a, f, hand) {
      var R = a.response ? RESP[a.response] : null, allow = allowOf(a.response), lk = linked(e);
      var enabled = !!R && allow.dir;
      var d = directionOf(e), w = wagonSpot(e);
      // the wagon wheel's spot of this ball (it keeps the record) shows even before the answer
      var shown = d || (lk && w ? (function () { var at = regionAt(w.x, w.y, w.hand); return { x: w.x, y: w.y, hand: w.hand, region: at.region, depth: at.depth, src: 'ww', label: regionLabel(at.region, at.depth) }; })() : null);
      var spot = shown ? { x: shown.x, y: shown.y, region: shown.region, depth: shown.depth, src: shown.src, six: !!f.six } : null;
      if (spot && spot.x != null && shown.hand && shown.hand !== hand) spot.x = -spot.x;
      ui.ground.update({ hand: hand, enabled: enabled, boundary: !!f.boundary });
      ui.ground.setSpot(spot, !!st.dropDir);
      st.dropDir = false;
      var sec = ui.ov.querySelector('#dan-s-dir');
      sec.classList.toggle('dan-idle', !enabled);
      ui.ov.querySelector('#dan-dir-h').textContent = !R ? 'after what the batter did' : !allow.dir ? 'none for this answer' : (R.ask === 'shot' ? 'tap the ground' : 'optional — tap the ground');
      var rd;
      if (!enabled) rd = '<span class="dan-idle-t">' + (!R ? 'A shot played opens the ground.' : a.response === 'playmiss' ? 'Played and missed — no direction.' : 'No direction for a ball ' + (a.response === 'left' ? 'left' : 'that beat the bat') + '.') + '</span>'
        + (shown && shown.src === 'ww' ? '<span class="dan-src">Wagon wheel: ' + esc(shown.label) + '</span>' : '');
      else if (shown) rd = '<b>' + esc(shown.label || dirLabel(shown)) + '</b><span>' + esc((REGION[shown.region] ? FIELDS.filter(function (x) { return x.id === REGION[shown.region].field; })[0].label : 'Not on the map') + (f.boundary ? ' · ' + (f.six ? 'SIX' : 'FOUR') : (f.bat ? ' · ' + f.bat + ' run' + (f.bat === 1 ? '' : 's') : ''))) + '</span>'
        + (shown.src === 'ww' ? '<span class="dan-src">From the wagon wheel — tap to correct it there too</span>' : '<em>✓ saved</em>')
        + (shown.src === 'an' ? '<button type="button" class="dan-link" data-dan-dclear>Clear</button>' : '');
      else rd = '<span class="dan-idle-t">' + (f.boundary ? 'Tap where it went — it is put on the rope.' : 'Tap where the batter played it.') + '</span>';
      setHtml(ui.ov.querySelector('#dan-dir-read'), rd);
      var isOther = !!(a.dir && a.dir.region === 'other');
      setHtml(ui.ov.querySelector('#dan-dir-other'), enabled
        ? '<button type="button" class="dan-chip' + (isOther ? ' on' : '') + '" data-dan-dother aria-pressed="' + isOther + '">Other — not on the map</button>'
        : '');
      var dt = ui.ov.querySelector('#dan-dirtext');
      dt.hidden = !(enabled && isOther);
      if (doc.activeElement !== dt && dt.value !== ((isOther && a.dir.text) || '')) dt.value = (isOther && a.dir.text) || '';
    }
    function renderFoot() {
      var list = pending().filter(function (x) { return str(x.deliveryId) !== st.id; });
      var h = list.length
        ? '<span class="dan-pend"><b>' + list.length + '</b> ' + (list.length === 1 ? 'other ball needs' : 'other balls need') + ' analysis</span><button type="button" class="dan-link" data-dan-goto="' + esc(str(list[0].deliveryId)) + '">' + esc(str(list[0].over)) + ' ›</button>'
        : '<span class="dan-pend dan-pend-ok">Every other ball is analysed</span>';
      setHtml(ui.ov.querySelector('#dan-foot-l'), h);
      var dn = ui.ov.querySelector('[data-dan-done]');
      dn.innerHTML = (st.mode === 'review' && list.length ? 'Done · next' : 'Done') + ' <kbd>Enter</kbd>';
    }

    return {
      open: open,
      close: function () { if (st.id) close('quiet'); },
      isOpen: isOpen,
      openId: function () { return st.id; },
      render: function () { if (st.id) render(); },
      pending: pending,
      // the first ball waiting, in review (Done goes on to the next)
      review: function () { var l = pending(); return l.length ? open(l[0].deliveryId, { mode: 'review' }) : false; },
      sideFor: sideOf
    };
  }
  /* ================================================================
     8. THE ANALYSIS CARD — under the pitch map card: the last ball and how
     complete its analysis is, the side the bowler's next ball starts on
     (set here before the ball when the bowler changes sides), the balls
     still waiting, and the analysis dashboard.
     host: anchor(), isOn(), balls(), current() → { bowler: { name, id },
       striker: { name, id } }, handOf(e), sideChoice(e), setSideChoice(e, side),
       workspace(), openDashboard()
     ================================================================ */
  function createCard(host) {
    var doc = host.doc || document;
    injectCss(doc);
    var el = null, sig = '';
    function on() { try { return !!host.isOn(); } catch (e) { return false; } }
    function balls() { try { return host.balls() || []; } catch (e) { return []; } }
    function ensure() {
      if (el && el.isConnected) return el;
      var anchor = host.anchor && host.anchor();
      if (!anchor || !anchor.parentNode) return null;
      el = doc.createElement('div');
      el.className = 'card pmap-ui dan-card';
      el.id = 'card-analysis';
      el.hidden = true;
      el.innerHTML = '<h2>🏏 Ball-by-ball analysis <span class="note">— optional, never holds up scoring</span>'
        + '<button type="button" class="pmap-open" data-dan-dash>📊 Analysis</button></h2><div class="dan-card-g" id="dan-card-g"></div>';
      anchor.parentNode.insertBefore(el, anchor.nextSibling);
      el.addEventListener('click', onClick);
      return el;
    }
    function lastDelivery() { var log = balls(); for (var i = log.length - 1; i >= 0; i--) if (isDel(log[i]) && log[i].deliveryId) return log[i]; return null; }
    function nextBall() {
      var c = {};
      try { c = host.current() || {}; } catch (e) { c = {}; }
      var b = c.bowler || {}, s = c.striker || {};
      if (!b.name) return null;
      return { bowler: b.name, bowlerId: b.id || null, striker: s.name || '', strikerId: s.id || null, timestamp: Date.now() };
    }
    function render(force) {
      var c = ensure();
      if (!c) return;
      if (!on()) { if (!c.hidden) c.hidden = true; sig = ''; return; }
      var log = balls(), last = lastDelivery(), nb = nextBall(), ws = host.workspace ? host.workspace() : null;
      var pend = ws ? ws.pending() : pendingOf(log, { due: host.isDue });
      var hand = function (e) { try { return host.handOf(e) === 'L' ? 'L' : 'R'; } catch (x) { return 'R'; } };
      var sd = nb ? sideDefault(log, nb, { handOf: hand, choice: host.sideChoice }) : null;
      var s = last ? statusOf(last) : null;
      var key = [log.length, last && last.deliveryId, last && JSON.stringify([last.analysis || null, last.pitch || null, last.shot || null, last.runs, last.ballType]),
        nb && [nb.bowler, nb.bowlerId, nb.striker].join('|'), sd && sd.side + sd.why, pend.length, pend.map(function (x) { return x.deliveryId; }).join(',')].join('§');
      if (c.hidden) c.hidden = false;
      if (!force && key === sig) return;
      sig = key;
      var P = pmod(), h = '';
      if (last) {
        var f = P.factsOf(last);
        h += '<div class="dan-cg dan-cg-last"><div class="dan-cg-k">Last ball · ' + esc(str(last.over)) + '</div>'
          + '<div class="dan-cg-t">' + esc(last.bowler || 'Bowler') + ' <span class="pmap-dim">to</span> ' + esc(last.striker || '—') + ' <span class="pmap-res pmap-o-' + P.outcomeOf(f) + '">' + esc(P.resultText(last, f)) + '</span></div>'
          + '<div class="dan-cg-s"><span class="dan-pill dan-pill-' + (s.state === 'complete' ? 'ok' : s.state === 'none' ? 'none' : 'part') + '">'
          + (s.state === 'complete' ? '✓ Analysis complete' : s.state === 'none' ? 'Not analysed' : 'Needs ' + s.missing.map(function (m) { return MISSING_LABEL[m]; }).join(' · ')) + '</span></div>'
          + '<button type="button" class="pmap-btn ' + (s.state === 'complete' ? 'pmap-soft' : 'pmap-cta') + ' pmap-btn-sm" data-dan-open="' + esc(str(last.deliveryId)) + '">' + (s.state === 'complete' ? 'Edit' : 'Analyse') + '</button></div>';
      } else h += '<div class="dan-cg dan-cg-last"><div class="dan-cg-k">Last ball</div><div class="dan-cg-t pmap-dim">No ball yet — after a ball, Analyse adds its analysis (optional).</div></div>';
      if (nb) {
        var side = sd && sd.side;
        h += '<div class="dan-cg dan-cg-next"><div class="dan-cg-k">' + esc(nb.bowler) + '\'s next ball</div>'
          + '<div class="pmap-seg dan-card-side" role="radiogroup" aria-label="Next ball bowled from">' + SIDES.map(function (x) { return '<button type="button" role="radio" aria-checked="' + (side === x.id) + '" class="' + (side === x.id ? 'on' : '') + '" data-dan-cside="' + x.id + '">' + esc(x.label) + '</button>'; }).join('') + '</div>'
          + '<div class="dan-cg-s pmap-dim">' + (!sd ? 'Not set yet — pick before the ball, or in the analysis' : sd.why === 'card' ? 'Set here — the next ball starts on it' : sd.why === 'hand' ? 'As to the last ' + (hand(nb) === 'L' ? 'left' : 'right') + '-hander' : 'As the last ball') + '</div></div>';
      }
      var dueN = log.filter(function (e) { return isDel(e) && e.deliveryId && (!host.isDue || host.isDue(e)); }).length;
      h += '<div class="dan-cg dan-cg-pend"><div class="dan-cg-k">Waiting for analysis</div>'
        + (pend.length ? '<div class="dan-cg-t"><b class="dan-big">' + pend.length + '</b> ' + (pend.length === 1 ? 'ball' : 'balls') + ' · oldest ' + esc(str(pend[0].over)) + '</div><button type="button" class="pmap-btn pmap-soft pmap-btn-sm" data-dan-review>Review</button>'
          : '<div class="dan-cg-t">' + (dueN ? '✓ Every ball analysed' : '<span class="pmap-dim">Nothing waiting</span>') + '</div>') + '</div>';
      setHtml(c.querySelector('#dan-card-g'), h);
    }
    function onClick(ev) {
      var b = ev.target.closest ? ev.target.closest('button') : null;
      if (!b || b.disabled) return;
      var ws = host.workspace ? host.workspace() : null;
      if (b.hasAttribute('data-dan-dash')) { if (host.openDashboard) host.openDashboard(); return; }
      if (b.hasAttribute('data-dan-open')) { if (ws) ws.open(b.getAttribute('data-dan-open'), { mode: 'edit' }); return; }
      if (b.hasAttribute('data-dan-review')) { if (ws) ws.review(); return; }
      if (b.hasAttribute('data-dan-cside')) { var nb = nextBall(); if (nb && host.setSideChoice) host.setSideChoice(nb, b.getAttribute('data-dan-cside')); render(true); }
    }
    return { render: render, el: function () { return el; } };
  }

  /* ================================================================
     8b. THE ANALYSIS — every ball so far, filtered any way (bowler vs
     batter, innings, overs, over / around, variation, length, line, what
     the batter did, the shot, where it went): the approach, the
     variations, where it pitched (a heat grid of length × line), what the
     batters did (each rate says what it is out of), the shots and their
     runs, where they went, notes a coach can trust (each with its sample)
     and every ball — a tap opens it in the workspace to correct.
     host: isOn(), balls(), kindOf(e), handOf(e), profileOf(e),
       inningsList() → [{ no, label }], openBall(id), doc
     ================================================================ */
  function nOf(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  var DASH_LINES = ['wideoff', 'outoff', 'off', 'middle', 'leg', 'outleg', 'wideleg'];
  var DASH_LENS = ['yorker', 'full', 'good', 'back', 'short', 'bouncer'];
  function createDashboard(host) {
    var doc = host.doc || document, win = doc.defaultView || window;
    injectCss(doc);
    var ui = { ov: null, view: null }, fl = {}, sel = null, shownSig = '';
    function on() { try { return !!host.isOn(); } catch (e) { return false; } }
    function balls() { try { return host.balls() || []; } catch (e) { return []; } }
    function kindOf(e) { try { return host.kindOf ? host.kindOf(e) : null; } catch (x) { return null; } }
    function hostHand(e) { try { return host.handOf ? host.handOf(e) : ''; } catch (x) { return ''; } }
    var mopts = { kindOf: kindOf, handOf: hostHand };
    function isOpen() { return !!(ui.ov && ui.ov.classList.contains('show')); }
    function personKey(id, name) { return id ? 'id:' + id : 'n:' + lower(name); }

    // the choices offered: from every delivery of the match, so a choice never vanishes
    function choices(all) {
      var bowlers = {}, batters = {}, tags = {}, shots = {}, regions = {}, inns = {}, so = false, resp = {};
      var P = pmod();
      all.forEach(function (e) {
        if (!isDel(e)) return;
        if (!P.isRegulation(e)) so = true;
        else inns[num(e.innings || 1)] = 1;
        if (e.bowler) { var bk = personKey(e.bowlerId, e.bowler); if (!bowlers[bk]) bowlers[bk] = { key: bk, name: str(e.bowler), id: e.bowlerId || null }; }
        if (e.striker) { var sk = personKey(e.strikerId, e.striker); if (!batters[sk]) batters[sk] = { key: sk, name: str(e.striker), id: e.strikerId || null }; }
        var a = cleanAnalysis(e.analysis);
        if (a) {
          tagsOf(a).forEach(function (t) { tags[t.id] = 1; });
          if (a.type === 'wideyorker') tags.wideyorker = 1;
          if (a.shot) shots[a.shot] = 1;
          if (a.response) resp[a.response] = 1;
        }
        var d = directionOf(e);
        if (d) regions[d.region] = 1;
      });
      return { bowlers: bowlers, batters: batters, tags: tags, shots: shots, regions: regions, inns: inns, so: so, resp: resp };
    }
    // the filters as summarise() takes them
    function filterOf(ch) {
      var f = {};
      if (fl.innings === 'so') f.superOver = true;
      else if (fl.innings) f.innings = num(fl.innings);
      if (fl.bowler && ch.bowlers[fl.bowler]) { f.bowler = ch.bowlers[fl.bowler].name; if (ch.bowlers[fl.bowler].id) f.bowlerId = ch.bowlers[fl.bowler].id; }
      if (fl.batter && ch.batters[fl.batter]) { f.batter = ch.batters[fl.batter].name; if (ch.batters[fl.batter].id) f.batterId = ch.batters[fl.batter].id; }
      if (fl.overFrom) f.overFrom = num(fl.overFrom);
      if (fl.overTo) f.overTo = num(fl.overTo);
      ['side', 'tag', 'length', 'line', 'response', 'shot'].forEach(function (k) { if (fl[k]) f[k] = fl[k]; });
      if (fl.dir) { var m = /^(f|r):(.+)$/.exec(fl.dir); if (m) f[m[1] === 'f' ? 'field' : 'region'] = m[2]; }
      return f;
    }
    function scope(all) {
      // super overs only, when asked; else the regular innings (summarise's own rule)
      if (fl.innings === 'so') { var P = pmod(); return all.filter(function (e) { return isDel(e) && !P.isRegulation(e); }); }
      return all;
    }
    function active() { return Object.keys(fl).filter(function (k) { return fl[k] !== '' && fl[k] != null; }).length; }

    function ensure() {
      if (ui.ov && ui.ov.isConnected) return ui.ov;
      var ov = doc.createElement('div');
      ov.className = 'pmap-overlay pmap-ui dan-ov dan-dash-ov';
      ov.id = 'dan-dash-overlay';
      ov.innerHTML = '<div class="pmap-sheet dan-ws dan-dash" role="dialog" aria-modal="true" aria-labelledby="dan-dash-title">'
        + '<div class="dan-grab" aria-hidden="true"></div>'
        + '<div class="dan-head"><div class="dan-head-m"><div class="pmap-kicker">Ball-by-ball analysis</div>'
        + '<h3 id="dan-dash-title">Analysis <span class="pmap-res" id="dan-dash-n"></span></h3></div>'
        + '<div class="dan-head-r"><span class="dan-pill dan-pill-none" id="dan-dash-cov"></span>'
        + '<button type="button" class="pmap-x" data-dash-close aria-label="Close">✕</button></div></div>'
        + '<div class="dan-fbar"><div class="dan-filters" id="dan-dash-f" role="group" aria-label="Filters"></div>'
        + '<div class="dan-f-sum" id="dan-dash-sum" aria-live="polite"></div></div>'
        + '<div class="dan-dash-body" id="dan-dash-body">'
        + '  <div class="dan-kpis" id="dan-dash-kpi"></div>'
        + '  <section class="dan-sec dan-d-a"><div class="dan-h"><b>Approach</b><span>over / around the wicket</span></div><div class="dan-rows" id="dan-d-side"></div>'
        + '    <div class="dan-h dan-h2"><b>Variations</b><span id="dan-d-var-h"></span></div><div class="dan-rows" id="dan-d-var"></div></section>'
        + '  <section class="dan-sec dan-d-b"><div class="dan-h"><b>Pitch map</b><span id="dan-d-pitch-h"></span></div>'
        + '    <div class="dan-d-pitch" id="dan-d-pitch"></div><div class="dan-d-sel" id="dan-d-sel"></div></section>'
        + '  <section class="dan-sec dan-d-c"><div class="dan-h"><b>What the batters did</b><span id="dan-d-resp-h"></span></div><div class="dan-rows" id="dan-d-resp"></div></section>'
        + '  <section class="dan-sec dan-d-d"><div class="dan-h"><b>Shot direction</b><span id="dan-d-dir-h"></span></div>'
        + '    <div class="dan-ground dan-d-ground" id="dan-d-ground"></div><div id="dan-d-dir"></div></section>'
        + '  <section class="dan-sec dan-d-heat"><div class="dan-h"><b>Length × line</b><span>balls · darker = more</span></div><div id="dan-d-heat"></div></section>'
        + '  <section class="dan-sec dan-d-shots"><div class="dan-h"><b>Shots</b><span>runs off the bat</span></div><div id="dan-d-shots"></div></section>'
        + '  <section class="dan-sec dan-d-who"><div class="dan-h"><b>Batters</b><span>faced in these balls</span></div><div id="dan-d-who"></div></section>'
        + '  <section class="dan-sec dan-d-notes"><div class="dan-h"><b>Coach\'s notes</b><span>each with its sample · nothing from fewer than 6 balls</span></div><div id="dan-d-notes"></div></section>'
        + '  <section class="dan-sec dan-d-balls"><div class="dan-h"><b>Every ball</b><span>tap one to open it</span></div><div id="dan-d-balls"></div></section>'
        + '</div></div>';
      doc.body.appendChild(ov);
      ui.ov = ov;
      ui.view = pmod().createView(ov.querySelector('#dan-d-pitch'), { range: 'batting', rail: true, mode: 'review', uid: 'dand', hand: 'R', k: 'pace',
        onSelect: function (id) { sel = id || null; renderSel(); } });
      ov.addEventListener('click', onClick);
      ov.addEventListener('change', onChange);
      win.addEventListener('keydown', onKey, true);
      return ov;
    }
    function onChange(ev) {
      var t = ev.target, k = t && t.getAttribute && t.getAttribute('data-f');
      if (!k) return;
      var v = str(t.value).trim();
      if ((k === 'overFrom' || k === 'overTo') && v !== '') v = String(Math.max(1, Math.round(num(v))));
      fl[k] = v;
      if (!v) delete fl[k];
      sel = null;
      render(true);
    }
    function onClick(ev) {
      if (ev.target === ui.ov) { close(); return; }
      var b = ev.target.closest ? ev.target.closest('button,[data-ball]') : null;
      if (!b || b.disabled) return;
      if (b.hasAttribute('data-dash-close')) { close(); return; }
      if (b.hasAttribute('data-dash-clear')) { fl = {}; sel = null; render(true); return; }
      if (b.hasAttribute('data-dash-only')) { var kv = b.getAttribute('data-dash-only').split('='); fl[kv[0]] = kv[1]; sel = null; render(true); return; }
      var id = b.getAttribute('data-ball');
      if (id && host.openBall) host.openBall(id);
    }
    function onKey(ev) {
      if (!isOpen()) return;
      // the workspace or a profile open over it: theirs to answer
      if (doc.querySelector('#dan-overlay.show, #pmap-prof.show')) return;
      var t = ev.target, tag = t && t.tagName ? t.tagName.toLowerCase() : '';
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); if (tag === 'input' || tag === 'select') { t.blur(); return; } close(); return; }
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      if (ev.key === 'Enter' && t && t.getAttribute && t.getAttribute('data-ball')) { ev.preventDefault(); ev.stopImmediatePropagation(); if (host.openBall) host.openBall(t.getAttribute('data-ball')); return; }
      // a review tool: keys typed here are for it, never for scoring
      if (ev.key && ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) ev.stopImmediatePropagation();
    }
    function open() {
      if (!on()) return false;
      ensure();
      sel = null;
      ui.ov.classList.add('show');
      render(true);
      return true;
    }
    function close() { if (ui.ov) ui.ov.classList.remove('show'); sel = null; shownSig = ''; }

    /* ---------- drawing it ---------- */
    function opt(lbl, v, cur) { return '<option value="' + esc(v) + '"' + (str(cur) === str(v) ? ' selected' : '') + '>' + esc(lbl) + '</option>'; }
    function sel$(k, label, list, allLabel) {
      var cur = fl[k] || '';
      return '<label class="dan-f' + (cur ? ' on' : '') + '"><span>' + esc(label) + '</span><select data-f="' + k + '" aria-label="' + esc(label) + '">' + opt(allLabel || 'All', '', cur)
        + list.map(function (x) { return x.group ? '<optgroup label="' + esc(x.group) + '">' + x.items.map(function (y) { return opt(y[1], y[0], cur); }).join('') + '</optgroup>' : opt(x[1], x[0], cur); }).join('') + '</select></label>';
    }
    function renderFilters(ch, n, total) {
      var P = pmod(), lists = {};
      var inns = [];
      var known = {};
      try { (host.inningsList ? host.inningsList() : []).forEach(function (i) { known[num(i.no)] = i.label; }); } catch (x) { /* none */ }
      Object.keys(ch.inns).map(num).sort().forEach(function (no) { inns.push([String(no), known[no] || ('Innings ' + no)]); });
      if (ch.so) inns.push(['so', 'Super overs']);
      lists.bowler = Object.keys(ch.bowlers).map(function (k) { return [k, ch.bowlers[k].name]; }).sort(function (a, b) { return a[1].localeCompare(b[1]); });
      lists.batter = Object.keys(ch.batters).map(function (k) { return [k, ch.batters[k].name]; }).sort(function (a, b) { return a[1].localeCompare(b[1]); });
      var tagList = VAR_GROUPS.map(function (g) { return { group: g.label, items: g.tags.filter(function (t) { return ch.tags[t.id]; }).map(function (t) { return [t.id, t.label]; }) }; }).filter(function (g) { return g.items.length; });
      if (ch.tags.wideyorker) tagList.push({ group: 'Delivery', items: [['wideyorker', 'Wide yorker']] });
      var lenList = DASH_LENS.map(function (id) { return [id, P.lengthZone(id, 'pace').label + (id === 'bouncer' ? ' / short ball' : '')]; }).concat([['fulltoss', 'Full toss']]);
      var lineList = P.LINES.map(function (z) { return [z.id, z.label]; });
      var respList = RESPONSES.map(function (R) { return [R.id, R.label]; });
      var shotList = SHOT_CATS.map(function (c) { return { group: c.label, items: c.shots.filter(function (s) { return ch.shots[s[0]]; }).map(function (s) { return [s[0], s[1]]; }) }; }).filter(function (g) { return g.items.length; });
      var dirList = [{ group: 'Side of the ground', items: FIELDS.map(function (f) { return ['f:' + f.id, f.label]; }) },
        { group: 'Region', items: REGIONS.filter(function (z) { return ch.regions[z.id]; }).map(function (z) { return ['r:' + z.id, z.label + (z.deep ? ' / ' + z.deep.toLowerCase() : '')]; }).concat(ch.regions.other ? [['r:other', 'Other — not on the map']] : []) }].filter(function (g) { return g.items.length; });
      var h = sel$('innings', 'Innings', inns, 'All innings')
        + sel$('bowler', 'Bowler', lists.bowler, 'All bowlers')
        + sel$('batter', 'Batter', lists.batter, 'All batters')
        + '<label class="dan-f dan-f-ov' + (fl.overFrom || fl.overTo ? ' on' : '') + '"><span>Overs</span><span class="dan-f-ovs"><input type="number" min="1" inputmode="numeric" data-f="overFrom" placeholder="from" aria-label="From over" value="' + esc(fl.overFrom || '') + '"><i>–</i><input type="number" min="1" inputmode="numeric" data-f="overTo" placeholder="to" aria-label="To over" value="' + esc(fl.overTo || '') + '"></span></label>'
        + sel$('side', 'Side', SIDES.map(function (s) { return [s.id, s.label]; }), 'Both')
        + sel$('tag', 'Variation', tagList, 'All')
        + sel$('length', 'Length', lenList, 'All')
        + sel$('line', 'Line', lineList, 'All')
        + sel$('response', 'Response', respList, 'Any answer')
        + sel$('shot', 'Shot', shotList, 'All')
        + sel$('dir', 'Direction', dirList, 'All');
      // only redrawn when the choices change: a select open under the pointer is never pulled away
      var key = h;
      var box = ui.ov.querySelector('#dan-dash-f');
      if (box.getAttribute('data-sig') !== key) {
        var focus = doc.activeElement && box.contains(doc.activeElement) ? doc.activeElement.getAttribute('data-f') : null;
        box.innerHTML = h;
        box.setAttribute('data-sig', key);
        if (focus) { var again = box.querySelector('[data-f="' + focus + '"]'); if (again) again.focus(); }
      }
      // the count sits outside the strip of filters, so on a phone it never scrolls away with them
      var sum = '<span><b>' + n + '</b> of ' + total + ' balls</span>' + (active() ? '<button type="button" class="dan-link" data-dash-clear>Clear filters</button>' : '');
      var sumBox = ui.ov.querySelector('#dan-dash-sum');
      if (sumBox.innerHTML !== sum) sumBox.innerHTML = sum;
    }
    function bar(share, tint) { return '<i class="dan-bar"><i style="width:' + Math.max(0, Math.min(100, share)) + '%' + (tint ? ';background:' + tint : '') + '"></i></i>'; }
    function econ(st) { return st.econ != null ? st.econ : '—'; }
    function lenLabel(id, k) { if (id === 'fulltoss') return 'Full toss'; var z = pmod().lengthZone(id, k || 'pace'); return z ? z.label : id; }
    function lineLabel(id) { var z = pmod().lineZone(id); return z ? z.label : (pmod().QUICK_LINE_LABEL[id] || id); }

    function render(force) {
      if (!isOpen()) return;
      if (!on()) { close(); return; }
      var all = balls(), ch = choices(all), f = filterOf(ch), list = scope(all);
      var s = summarise(list, f, { kindOf: kindOf, handOf: hostHand, rows: true });
      var key = JSON.stringify([fl, all.length, all.map(function (e) { return [e.deliveryId, e.analysis || 0, e.pitch || 0, e.shot || 0, e.runs, e.ballType]; })]);
      if (!force && key === shownSig) return;
      shownSig = key;
      var P = pmod();
      var total = all.filter(isDel).length;
      renderFilters(ch, s.total, total);
      ui.ov.querySelector('#dan-dash-n').textContent = s.total + (s.total === 1 ? ' ball' : ' balls');
      var cov = ui.ov.querySelector('#dan-dash-cov');
      cov.textContent = s.total ? s.analysed + ' analysed · ' + s.complete + ' complete' : 'No balls';
      cov.className = 'dan-pill ' + (s.total && s.complete === s.total ? 'dan-pill-ok' : s.analysed ? 'dan-pill-part' : 'dan-pill-none');
      // the numbers at a glance
      var A = s.all;
      setHtml(ui.ov.querySelector('#dan-dash-kpi'), [
        ['Balls', s.total, A.legal + ' legal'],
        ['Analysed', s.coverage + '%', s.analysed + ' of ' + s.total],
        ['Runs', A.runs, nOf(A.bat, 'run') + ' off the bat'],
        ['Wickets', A.wickets, A.outs > A.wickets ? '+ ' + (A.outs - A.wickets) + ' not to the bowler' : 'to the bowler'],
        ['Dot balls', A.legal ? A.dotPct + '%' : '—', A.dots + ' of ' + A.legal + ' legal'],
        ['Boundaries', A.legal ? A.boundaryPct + '%' : '—', nOf(A.fours, 'four') + ' · ' + nOf(A.sixes, 'six', 'sixes')]
      ].map(function (k) { return '<div class="dan-kpi"><span>' + esc(k[0]) + '</span><b>' + esc(k[1]) + '</b><em>' + esc(k[2]) + '</em></div>'; }).join(''));
      var none = '<div class="dan-empty">Nothing recorded for these balls yet.</div>';
      // the approach
      var sideH = s.sideKnown ? SIDES.map(function (x) {
        var st = s.sides[x.id];
        return '<div class="dan-row"><div class="dan-row-t"><b>' + esc(x.label) + '</b><span>' + st.n + ' · ' + st.pct + '%</span></div>' + bar(st.pct, x.id === 'over' ? '#0a84ff' : '#ff9f0a')
          + '<div class="dan-row-s">' + nOf(st.runs, 'run') + ' · ' + st.wickets + ' wkt · economy ' + econ(st) + '</div></div>';
      }).join('') + '<div class="dan-den">Out of ' + s.sideKnown + ' balls with the side recorded</div>' : none;
      setHtml(ui.ov.querySelector('#dan-d-side'), sideH);
      // variations
      var tids = Object.keys(s.tags).sort(function (a, b) { return s.tags[b].n - s.tags[a].n; });
      ui.ov.querySelector('#dan-d-var-h').textContent = s.varKnown ? 'out of ' + s.varKnown + ' balls with one' : '';
      setHtml(ui.ov.querySelector('#dan-d-var'), tids.length ? tids.map(function (id) {
        var st = s.tags[id], t = TAG[id], lbl = t ? t.label : 'Wide yorker';
        return '<div class="dan-row' + (t && t.plain ? ' dan-plainrow' : '') + '"><div class="dan-row-t"><b>' + esc(lbl) + '</b><span>' + st.n + ' · ' + st.pct + '%</span></div>' + bar(st.pct, '#bf5af2')
          + '<div class="dan-row-s">' + nOf(st.runs, 'run') + ' · ' + st.wickets + ' wkt' + (st.legal >= 6 ? ' · economy ' + st.econ : '') + '</div></div>';
      }).join('') : none);
      renderPitch(all, s);
      renderHeat(all, f, list);
      // what the batters did
      var rids = RESPONSES.filter(function (R) { return s.responses[R.id]; });
      ui.ov.querySelector('#dan-d-resp-h').textContent = s.respKnown ? 'out of ' + s.respKnown + ' balls with an answer' : '';
      setHtml(ui.ov.querySelector('#dan-d-resp'), s.respKnown ? '<div class="dan-tiles">'
          + '<div class="dan-tile"><span>Missed</span><b>' + (s.playedAt ? s.missPct + '%' : '—') + '</b><em>' + s.misses + ' of ' + s.playedAt + ' played at</em></div>'
          + '<div class="dan-tile"><span>Bat on ball</span><b>' + (s.playedAt ? s.contactPct + '%' : '—') + '</b><em>' + s.contacts + ' of ' + s.playedAt + ' played at</em></div>'
          + '<div class="dan-tile"><span>Left alone</span><b>' + s.leaves + '</b><em>not counted as missed</em></div></div>'
          + rids.map(function (R) {
            var st = s.responses[R.id];
            return '<div class="dan-row"><div class="dan-row-t"><b>' + esc(R.label) + '</b><span>' + st.n + ' · ' + st.pct + '%</span></div>' + bar(st.pct, RESP_TINT[R.id]) + '<div class="dan-row-s">' + nOf(st.runs, 'run') + ' · ' + st.wickets + ' wkt</div></div>';
          }).join('') + '<div class="dan-den">Played at = every answer but "left alone" and "other"; missed = beaten + played and missed' + (s.edges ? ' · ' + s.edges + ' edged' : '') + '</div>'
        : none);
      renderDir(all, s);
      // shots
      var sids = Object.keys(s.shots).sort(function (a, b) { return s.shots[b].n - s.shots[a].n || s.shots[b].bat - s.shots[a].bat; });
      var fams = Object.keys(s.families).sort(function (a, b) { return s.families[b].n - s.families[a].n; });
      setHtml(ui.ov.querySelector('#dan-d-shots'), sids.length
        ? '<div class="dan-chips dan-fams">' + fams.map(function (k) { var st = s.families[k]; return '<span class="dan-fam">' + esc((FAMILY[k] || { label: k }).label) + ' <b>' + st.n + '</b> · ' + nOf(st.bat, 'run') + '</span>'; }).join('') + '</div>'
          + '<table class="dan-tbl"><thead><tr><th>Shot</th><th>Balls</th><th>Runs</th><th>4s</th><th>6s</th><th>Out</th></tr></thead><tbody>'
          + sids.map(function (k) { var st = s.shots[k]; return '<tr><td>' + esc(k === 'custom' ? 'Own words' : SHOT[k].label) + '</td><td>' + st.n + '</td><td><b>' + st.bat + '</b></td><td>' + st.fours + '</td><td>' + st.sixes + '</td><td>' + st.wickets + '</td></tr>'; }).join('')
          + '</tbody></table><div class="dan-den">Out of ' + s.shotKnown + ' balls with a shot recorded</div>'
        : none);
      // batters faced
      setHtml(ui.ov.querySelector('#dan-d-who'), s.batters.length
        ? '<table class="dan-tbl"><thead><tr><th>Batter</th><th>Balls</th><th>Runs</th><th>Missed</th><th>Bat on ball</th><th>Left</th></tr></thead><tbody>'
          + s.batters.map(function (b) { return '<tr><td>' + esc(b.name) + '</td><td>' + b.s.n + '</td><td><b>' + b.s.bat + '</b></td><td>' + (b.playedAt ? b.missPct + '% <small>(' + b.misses + '/' + b.playedAt + ')</small>' : '—') + '</td><td>' + (b.playedAt ? b.contactPct + '%' : '—') + '</td><td>' + b.leaves + '</td></tr>'; }).join('')
          + '</tbody></table>'
        : none);
      // notes
      var kinds = {};
      list.forEach(function (e) { if (matches(e, f, mopts)) kinds[kindOf(e) || 'pace'] = 1; });
      var notes = insights(s, { min: 6, kind: kinds.spin && !kinds.pace ? 'spin' : 'pace' });
      setHtml(ui.ov.querySelector('#dan-d-notes'), notes.length
        ? '<ul class="dan-notes">' + notes.map(function (x) { return '<li>' + esc(x.t) + '<span>sample: ' + x.n + ' balls</span></li>'; }).join('') + '</ul>'
        : '<div class="dan-empty">Not enough balls for a fair note yet — every note needs at least 6.</div>');
      renderBalls(s);
    }
    // the bowler's spots on one pitch: a left-hander's mirrored when both kinds of batter are shown
    function renderPitch(all, s) {
      var P = pmod(), ids = {};
      s.rows.forEach(function (r) { ids[r.id] = 1; });
      var spots = [], hands = {}, kinds = {};
      all.forEach(function (e) {
        if (!ids[str(e.deliveryId)]) return;
        var p = pitchOf(e);
        if (!p || p.ft) return;
        hands[p.hand === 'L' ? 'L' : 'R'] = 1;
        kinds[kindOf(e) || p.k || 'pace'] = 1;
        spots.push({ e: e, p: p });
      });
      var hand = hands.L && !hands.R ? 'L' : 'R', k = kinds.spin && !kinds.pace ? 'spin' : 'pace';
      ui.view.update({ hand: hand, k: k, mode: 'review' });
      var marks = spots.map(function (x) { return { id: str(x.e.deliveryId), x: x.p.hand !== hand ? -x.p.x : x.p.x, y: x.p.y, hand: hand, outcome: P.outcomeOf(P.factsOf(x.e)) }; });
      if (sel && !marks.some(function (m) { return m.id === sel; })) sel = null;
      ui.view.setMarkers(marks, sel);
      ui.ov.querySelector('#dan-d-pitch-h').textContent = spots.length ? spots.length + ' marked' + (hands.L && hands.R ? ' · left-handers mirrored' : hand === 'L' ? ' · left-handers' : '') : 'none marked';
      renderSel();
    }
    function renderSel() {
      var box = ui.ov && ui.ov.querySelector('#dan-d-sel');
      if (!box) return;
      var e = null;
      if (sel) balls().some(function (b) { if (str(b.deliveryId) === sel) { e = b; return true; } return false; });
      if (!e) { setHtml(box, '<span class="pmap-dim">Tap a ball on the pitch for its details</span>'); return; }
      var P = pmod(), f = P.factsOf(e);
      setHtml(box, '<b>' + esc(str(e.over)) + '</b> ' + esc(e.bowler || '') + ' to ' + esc(e.striker || '') + ' · <span class="pmap-res pmap-o-' + P.outcomeOf(f) + '">' + esc(P.resultText(e, f)) + '</span>'
        + ' <button type="button" class="dan-link" data-ball="' + esc(str(e.deliveryId)) + '">Open ›</button>');
    }
    // length × line: where they pitched, how often, and what came of it
    function renderHeat(all, f, list) {
      var P = pmod(), cells = {}, rows = {}, cols = {}, max = 0, nospot = {}, ftN = blank(), kinds = {};
      list.forEach(function (e) {
        if (!matches(e, f, mopts)) return;
        var len = lengthOf(e, { kindOf: kindOf });
        if (!len) return;
        kinds[kindOf(e) || 'pace'] = 1;
        var fx_ = P.factsOf(e);
        if (len === 'fulltoss') { add(ftN, fx_); return; }
        if (!rows[len]) rows[len] = blank();
        add(rows[len], fx_);
        var ln = lineOf(e), q = ln ? (P.QUICK_LINE_OF[ln] || ln) : null;
        if (!q) { nospot[len] = (nospot[len] || 0) + 1; return; }
        var key = len + '|' + q;
        cells[key] = (cells[key] || 0) + 1;
        if (cells[key] > max) max = cells[key];
        if (!cols[q]) cols[q] = blank();
        add(cols[q], fx_);
      });
      var k = kinds.spin && !kinds.pace ? 'spin' : 'pace';
      var lens = DASH_LENS.filter(function (id) { return rows[id]; });
      if (!lens.length && !ftN.n) { setHtml(ui.ov.querySelector('#dan-d-heat'), '<div class="dan-empty">No lengths recorded for these balls yet.</div>'); return; }
      var anyNo = Object.keys(nospot).length;
      var h = '<div class="dan-heat-wrap"><table class="dan-heat"><thead><tr><th></th>' + DASH_LINES.map(function (q) { return '<th>' + esc(P.QUICK_LINE_LABEL[q]) + '</th>'; }).join('')
        + (anyNo ? '<th class="dan-heat-x">No spot</th>' : '') + '<th class="dan-heat-m">Balls</th><th class="dan-heat-m">Runs</th><th class="dan-heat-m">Wkt</th><th class="dan-heat-m">Econ</th></tr></thead><tbody>';
      lens.forEach(function (len) {
        var r = finish(rows[len], 0);
        h += '<tr><th style="--qt:' + P.ZONE_TINT[len] + '"><i></i>' + esc(lenLabel(len, k)) + '</th>'
          + DASH_LINES.map(function (q) { var c = cells[len + '|' + q] || 0; return '<td' + (c ? ' class="dan-hc' + (c / max > 0.55 ? ' dan-hot' : '') + '" style="--a:' + (0.12 + 0.78 * c / max).toFixed(2) + '"' : '') + '>' + (c || '') + '</td>'; }).join('')
          + (anyNo ? '<td class="dan-heat-x">' + (nospot[len] || '') + '</td>' : '')
          + '<td class="dan-heat-m">' + r.n + '</td><td class="dan-heat-m">' + r.runs + '</td><td class="dan-heat-m">' + r.wickets + '</td><td class="dan-heat-m">' + econ(r) + '</td></tr>';
      });
      if (ftN.n) { finish(ftN, 0); h += '<tr class="dan-heat-ft"><th style="--qt:#bf5af2"><i></i>Full toss</th><td colspan="' + (DASH_LINES.length + (anyNo ? 1 : 0)) + '" class="dan-heat-x">did not pitch</td><td class="dan-heat-m">' + ftN.n + '</td><td class="dan-heat-m">' + ftN.runs + '</td><td class="dan-heat-m">' + ftN.wickets + '</td><td class="dan-heat-m">' + econ(ftN) + '</td></tr>'; }
      h += '<tr class="dan-heat-sum"><th>Runs</th>' + DASH_LINES.map(function (q) { return '<td>' + (cols[q] ? cols[q].runs : '') + '</td>'; }).join('') + (anyNo ? '<td></td>' : '') + '<td colspan="4"></td></tr>';
      h += '</tbody></table></div><div class="dan-den">Lines as the batter sees them (a left-hander\'s off side is his own) · economy from 6 legal balls</div>';
      setHtml(ui.ov.querySelector('#dan-d-heat'), h);
    }
    // where the shots went: one ground, each spot as the batter played it
    function renderDir(all, s) {
      var hands = {};
      s.spots.forEach(function (p) { hands[p.hand === 'L' ? 'L' : 'R'] = 1; });
      var hand = hands.L && !hands.R ? 'L' : 'R', P = pmod();
      var g = ui.ov.querySelector('#dan-d-ground');
      var dots = s.spots.map(function (p) {
        var x = p.hand !== hand ? -p.x : p.x, y = p.y;
        var c = P.outcomeColor(spotOutcome(p));
        return '<g class="dan-spot" data-ball="' + esc(p.id) + '"><path d="M' + G(GROUND.batX) + ' ' + G(GROUND.batY) + 'L' + G(x) + ' ' + G(y) + '" stroke="' + c + '"/><circle cx="' + G(x) + '" cy="' + G(y) + '" r="2.6" fill="' + c + '"/></g>';
      }).join('');
      var sig = hand + '|' + dots;
      if (g.getAttribute('data-sig') !== sig) {
        g.innerHTML = '<svg class="dan-ground-svg dan-ground-ro" viewBox="-112 -112 224 224" role="img" aria-label="Where the shots went">' + groundSvg(hand, 'dand-g') + '<g class="dan-spots">' + dots + '</g></svg>';
        g.setAttribute('data-sig', sig);
      }
      ui.ov.querySelector('#dan-d-dir-h').textContent = s.dirKnown ? s.dirKnown + ' with a direction' + (hands.L && hands.R ? ' · left-handers mirrored' : '') : '';
      if (!s.dirKnown) { setHtml(ui.ov.querySelector('#dan-d-dir'), '<div class="dan-empty">No shot direction recorded for these balls yet.</div>'); return; }
      var rids = Object.keys(s.regions).sort(function (a, b) { return s.regions[b].n - s.regions[a].n || s.regions[b].bat - s.regions[a].bat; });
      setHtml(ui.ov.querySelector('#dan-d-dir'), '<div class="dan-legend">' + SPOT_KEY.map(function (k) { return '<i style="background:' + P.outcomeColor(k[0]) + '"></i>' + k[1]; }).join('') + '</div>'
        + '<div class="dan-fields">' + FIELDS.map(function (fd) { var st = s.fields[fd.id]; return '<div class="dan-fieldc"><span>' + esc(fd.label) + '</span><b>' + st.n + '</b><em>' + st.pct + '% · ' + nOf(st.bat, 'run') + '</em></div>'; }).join('') + '</div>'
        + '<table class="dan-tbl"><thead><tr><th>Region</th><th>Shots</th><th>Runs</th><th>4s</th><th>6s</th></tr></thead><tbody>'
        + rids.map(function (id) { var st = s.regions[id]; return '<tr><td>' + esc(id === 'other' ? 'Other — not on the map' : REGION[id].label) + '</td><td>' + st.n + '</td><td><b>' + st.bat + '</b></td><td>' + st.fours + '</td><td>' + st.sixes + '</td></tr>'; }).join('')
        + '</tbody></table><div class="dan-den">Out of ' + s.dirKnown + ' balls with a direction · runs are off the bat, never a direction guessed from them</div>');
    }
    function renderBalls(s) {
      var rows = s.rows.slice().reverse(), more = rows.length > 400;
      if (more) rows = rows.slice(0, 400);
      setHtml(ui.ov.querySelector('#dan-d-balls'), rows.length
        ? '<div class="dan-tbl-wrap"><table class="dan-tbl dan-balls"><thead><tr><th>Ball</th><th>Bowler</th><th>Batter</th><th>Side</th><th>Variation</th><th>Length</th><th>Line</th><th>Batter did</th><th>Shot</th><th>Direction</th><th>Result</th><th></th></tr></thead><tbody>'
          + rows.map(function (r) {
            return '<tr data-ball="' + esc(r.id) + '" tabindex="0"><td><b>' + esc(r.over) + '</b>' + (r.innings > 1 ? '<small> · inn ' + r.innings + '</small>' : '') + '</td><td>' + esc(r.bowler) + '</td><td>' + esc(r.striker) + '</td>'
              + '<td>' + esc(r.side ? (r.side === 'over' ? 'Over' : 'Around') : '—') + '</td><td>' + esc(r.variation || '—') + '</td><td>' + esc(r.length ? lenLabel(r.length) : '—') + '</td><td>' + esc(r.line ? lineLabel(r.line) : '—') + '</td>'
              + '<td>' + esc(r.response || '—') + '</td><td>' + esc(r.shot || '—') + '</td><td>' + esc(r.dir || '—') + '</td><td><span class="pmap-res pmap-o-' + r.outcome + '">' + esc(r.result) + '</span></td>'
              + '<td><span class="dan-st dan-st-' + r.state + '">' + (r.state === 'complete' ? '✓' : r.state === 'none' ? '○' : '◐') + '</span></td></tr>';
          }).join('') + '</tbody></table></div>' + (more ? '<div class="dan-den">The latest 400 balls — narrow the filters for the rest</div>' : '')
        : '<div class="dan-empty">No balls match these filters.</div>');
    }
    return { open: open, close: close, isOpen: isOpen, render: function () { if (isOpen()) render(false); }, filters: function () { return copyOf(fl); }, setFilters: function (o) { fl = copyOf(o); sel = null; render(true); } };
  }

  /* ================================================================
     9. THE LOOK — scoped to .dan-*, on the pitch map's own glass
     (.pmap-overlay, .pmap-sheet, .pmap-btn, .pmap-seg, .pmap-q-b)
     ================================================================ */
  var CSS = [
    '.dan-ov{z-index:10052;}',
    '.pmap-sheet.dan-ws{width:min(1380px,calc(100vw - 24px));max-height:calc(100vh - 20px);padding:14px 16px 12px;gap:10px;overflow:hidden;}',
    '.dan-grab{display:none;}',
    '.dan-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;}',
    '.dan-head-m{min-width:0;}',
    '.dan-head h3{margin:3px 0 0;font-size:20px;font-weight:800;letter-spacing:-.01em;display:flex;align-items:center;gap:10px;flex-wrap:wrap;}',
    '.dan-head-r{display:flex;align-items:center;gap:8px;flex:0 0 auto;}',
    '.dan-nav{display:flex;gap:4px;}',
    '.pmap-ui .dan-navb{font-size:18px;line-height:1;font-weight:700;}',
    '.pmap-ui .dan-navb:disabled{opacity:.3;cursor:default;}',
    '.dan-pill{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:999px;font-size:11.5px;font-weight:800;letter-spacing:.02em;white-space:nowrap;border:1px solid transparent;}',
    '.dan-pill-ok{background:rgba(48,209,88,.14);border-color:rgba(48,209,88,.4);color:#4ade80;}',
    '.dan-pill-part{background:rgba(255,159,10,.13);border-color:rgba(255,159,10,.4);color:#fdba74;}',
    '.dan-pill-none{background:rgba(142,142,147,.14);border-color:rgba(142,142,147,.35);color:var(--text-dim,#8892a6);}',
    '.dan-body{display:grid;grid-template-columns:minmax(250px,1fr) minmax(230px,292px) minmax(270px,1.08fr) minmax(250px,312px);gap:12px;min-height:0;overflow:auto;align-items:start;padding:1px;overscroll-behavior:contain;}',
    // the head and the foot stay put; only the sections scroll (on a short screen, on a phone)
    '.pmap-sheet.dan-ws>.dan-body{flex:1 1 auto;min-height:0;}',
    '.pmap-sheet.dan-ws>.dan-head,.pmap-sheet.dan-ws>.dan-foot,.pmap-sheet.dan-ws>.dan-grab{flex:0 0 auto;}',
    '.dan-col{display:flex;flex-direction:column;gap:12px;min-width:0;}',
    '.dan-sec{padding:12px;border-radius:16px;background:linear-gradient(180deg,var(--lq-tile-top,rgba(255,255,255,.065)),var(--lq-tile,rgba(255,255,255,.025)));border:1px solid var(--lq-line,rgba(255,255,255,.085));display:flex;flex-direction:column;gap:9px;min-width:0;transition:opacity .2s ease;}',
    '.dan-sec.dan-idle{opacity:.62;}',
    '.dan-h{display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;}',
    '.dan-h b{font-size:11.5px;font-weight:900;letter-spacing:.11em;text-transform:uppercase;}',
    '.dan-h span{font-size:11.5px;color:var(--text-dim,#8892a6);}',
    '.dan-idle-t{font-size:12.5px;color:var(--text-dim,#8892a6);}',
    // bowling
    '.dan-sides{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:4px;border-radius:14px;background:rgba(118,118,128,.2);}',
    '.pmap-ui .dan-sidebtn{appearance:none;display:flex;align-items:center;justify-content:center;gap:8px;min-height:46px;padding:8px 10px;border:0;border-radius:11px;background:transparent;color:var(--text,#f2f4f8);font:inherit;font-size:13.5px;font-weight:800;cursor:pointer;transition:background .2s cubic-bezier(.2,.8,.2,1),box-shadow .2s,transform .12s;}',
    '.pmap-ui .dan-sidebtn:active{transform:scale(.97);}',
    '.pmap-ui .dan-sidebtn.on{background:rgba(255,255,255,.17);box-shadow:0 4px 10px rgba(0,0,0,.22),0 1px 1px rgba(0,0,0,.1);}',
    '.pmap-ui .dan-sidebtn.on.dan-dflt{background:rgba(255,255,255,.08);box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.35);}',
    '.dan-side-ic{width:16px;height:16px;border-radius:50%;flex:0 0 auto;border:2px solid currentColor;opacity:.55;position:relative;}',
    '.dan-sidebtn.on .dan-side-ic{opacity:1;background:var(--accent,#ff7a00);border-color:var(--accent,#ff7a00);box-shadow:0 0 0 3px rgba(255,122,0,.22);}',
    '.dan-hint{font-size:11.5px;color:var(--text-dim,#8892a6);line-height:1.35;}',
    '.dan-sugg{display:inline-block;padding:1px 7px;border-radius:999px;font-size:10px;font-weight:900;letter-spacing:.08em;text-transform:uppercase;background:rgba(10,132,255,.16);color:#7cc0ff;margin-right:2px;}',
    '.dan-bowler{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:12px;background:var(--lq-field,rgba(3,7,16,.3));border:1px solid var(--lq-line,rgba(255,255,255,.07));}',
    '.dan-bowler-m{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto;}',
    '.dan-bowler-m b{font-size:13.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.dan-bowler-m span{font-size:12px;color:var(--text,#f2f4f8);opacity:.85;}',
    '.dan-bat{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
    '.dan-bat>span{font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.dan-bat>b{font-size:13px;font-weight:800;margin-right:auto;}',
    // chips
    '.dan-g{display:flex;flex-direction:column;gap:6px;}',
    '.dan-gl{font-size:10.5px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.dan-chips{display:flex;flex-wrap:wrap;gap:6px;}',
    '.pmap-ui .dan-chip{appearance:none;display:inline-flex;align-items:center;gap:6px;min-height:34px;padding:6px 12px;border-radius:999px;border:1px solid var(--lq-line,rgba(255,255,255,.13));background:var(--lq-tile,rgba(255,255,255,.05));color:var(--text,#f2f4f8);font:inherit;font-size:12.5px;font-weight:700;line-height:1.15;cursor:pointer;transition:background .16s ease,border-color .16s ease,transform .12s ease,box-shadow .16s ease;}',
    '.pmap-ui .dan-chip:hover{border-color:var(--lq-line-h,rgba(255,255,255,.28));transform:translateY(-1px);}',
    '.pmap-ui .dan-chip:active{transform:scale(.96);}',
    '.pmap-ui .dan-chip.on{background:color-mix(in srgb,var(--accent,#ff7a00) 26%,transparent);border-color:var(--accent,#ff7a00);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent,#ff7a00) 15%,transparent);}',
    '.pmap-ui .dan-chip.dan-plain{border-style:dashed;}',
    '.pmap-ui .dan-chip.dan-prof::before,.pmap-ui .dan-g-key i{content:"";width:6px;height:6px;border-radius:50%;background:#0a84ff;flex:none;}',
    '.pmap-ui .dan-chip.dan-prof:not(.on){border-color:rgba(10,132,255,.45);}',
    '.pmap-ui .dan-g-key{display:flex;align-items:center;gap:7px;margin-top:8px;font-size:11.5px;font-weight:600;color:var(--text-dim,#8892a6);}',
    '.pmap-ui .dan-g-key i{display:inline-block;}',
    '.pmap-ui .dan-chip span{font-size:10.5px;font-weight:700;color:var(--text-dim,#8892a6);}',
    '.pmap-ui .dan-own{border-style:dashed;color:var(--text-dim,#8892a6);}',
    '.dan-g-foot{display:flex;gap:14px;flex-wrap:wrap;}',
    '.pmap-ui .dan-link{appearance:none;border:0;background:none;padding:2px 0;color:#7cc0ff;font:inherit;font-size:12.5px;font-weight:800;cursor:pointer;}',
    '.pmap-ui .dan-link:hover{text-decoration:underline;}',
    '.pmap-ui .dan-in{width:100%;box-sizing:border-box;padding:9px 12px;border-radius:12px;border:1px solid var(--lq-line,rgba(255,255,255,.13));background:var(--lq-field,rgba(3,7,16,.35));color:var(--text,#f2f4f8);font:inherit;font-size:13px;outline:none;transition:border-color .15s,box-shadow .15s;}',
    '.pmap-ui .dan-in:focus{border-color:#0a84ff;box-shadow:0 0 0 3px rgba(10,132,255,.25);}',
    '.pmap-ui .dan-in:disabled{opacity:.5;}',
    // pitch
    '.dan-pitch-wrap{display:flex;flex-direction:column;gap:8px;}',
    '.dan-pitch{width:100%;max-width:270px;margin:0 auto;}',
    '.dan-pitch .pmap-svg{max-height:calc(100vh - 480px);min-height:200px;width:100%;}',
    '.dan-pitch-read{min-height:0;}',
    '.dan-q{display:flex;flex-direction:column;gap:7px;}',
    '.dan-q-row{display:flex;flex-wrap:wrap;gap:5px;}',
    '.pmap-ui .dan-q .pmap-q-b{padding:6px 9px;font-size:12px;border-radius:10px;min-height:32px;}',
    '.pmap-ui .dan-q .dan-clear{--qt:#8e8e93;color:var(--text-dim,#8892a6);}',
    // batter
    '.dan-resps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;}',
    '.pmap-ui .dan-resp{appearance:none;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:2px;min-height:50px;padding:7px 10px;border-radius:12px;border:1px solid var(--lq-line,rgba(255,255,255,.12));background:var(--lq-tile,rgba(255,255,255,.045));color:var(--text,#f2f4f8);font:inherit;text-align:left;cursor:pointer;position:relative;overflow:hidden;transition:background .16s,border-color .16s,transform .12s,box-shadow .16s;}',
    '.pmap-ui .dan-resp::before{content:"";position:absolute;left:0;top:9px;bottom:9px;width:3px;border-radius:0 3px 3px 0;background:var(--qt,#8e8e93);opacity:.85;}',
    '.pmap-ui .dan-resp b{font-size:13px;font-weight:800;line-height:1.15;}',
    '.pmap-ui .dan-resp span{font-size:10.5px;font-weight:600;color:var(--text-dim,#8892a6);line-height:1.2;}',
    '.pmap-ui .dan-resp:hover{transform:translateY(-1px);border-color:var(--qt,#8e8e93);}',
    '.pmap-ui .dan-resp:active{transform:scale(.97);}',
    '.pmap-ui .dan-resp.on{background:color-mix(in srgb,var(--qt,#0a84ff) 24%,transparent);border-color:var(--qt,#0a84ff);box-shadow:0 0 0 3px color-mix(in srgb,var(--qt,#0a84ff) 15%,transparent);}',
    // shots
    '.dan-cats{display:flex;gap:4px;overflow-x:auto;padding-bottom:2px;scrollbar-width:none;}',
    '.dan-cats::-webkit-scrollbar{display:none;}',
    '.pmap-ui .dan-cat{appearance:none;flex:0 0 auto;padding:5px 10px;border-radius:9px;border:0;background:transparent;color:var(--text-dim,#8892a6);font:inherit;font-size:12px;font-weight:800;cursor:pointer;transition:background .15s,color .15s;}',
    '.pmap-ui .dan-cat.on{background:rgba(255,255,255,.13);color:var(--text,#f2f4f8);}',
    '.pmap-ui .dan-cat.dan-has::after{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;margin-left:5px;vertical-align:middle;background:var(--accent,#ff7a00);}',
    '.dan-shots{min-height:34px;}',
    '.dan-shot-now{font-size:12px;color:var(--text-dim,#8892a6);}',
    // ground
    '.dan-ground{position:relative;width:100%;max-width:300px;margin:0 auto;}',
    '.dan-ground-svg{display:block;width:100%;height:auto;aspect-ratio:1/1;cursor:crosshair;touch-action:manipulation;user-select:none;-webkit-user-select:none;filter:drop-shadow(0 12px 26px rgba(0,0,0,.35));transition:opacity .2s,filter .2s;}',
    '.dan-ground-svg.dan-off{opacity:.5;cursor:default;filter:saturate(.55);}',
    '.dan-ground-svg .dan-rg{fill:transparent;stroke:rgba(255,255,255,.15);stroke-width:.35;transition:fill .12s ease;}',
    '.dan-ground-svg .dan-rg-alt{fill:rgba(255,255,255,.035);}',
    '.dan-ground-svg .dan-rg.dan-hot{fill:rgba(255,255,255,.22);}',
    '.dan-ground-svg.dan-boundary .dan-rg[data-depth="inner"].dan-hot{fill:rgba(255,255,255,.035);}',
    '.dan-ground-svg .dan-rg.dan-picked{fill:rgba(250,204,21,.4);}',
    '.dan-ground-svg .dan-rl{fill:#fff;font:800 7px system-ui,-apple-system,"SF Pro Text",sans-serif;text-anchor:middle;dominant-baseline:central;pointer-events:none;paint-order:stroke;stroke:rgba(0,0,0,.38);stroke-width:1.3px;stroke-linejoin:round;}',
    '.dan-ground-svg .dan-side-t{fill:rgba(255,255,255,.82);font:900 6px system-ui,-apple-system,sans-serif;letter-spacing:.12em;text-anchor:middle;pointer-events:none;paint-order:stroke;stroke:rgba(0,0,0,.3);stroke-width:1px;}',
    '.dan-ground-svg .dan-trail{fill:none;stroke:#fde047;stroke-width:1.7;stroke-linecap:round;filter:drop-shadow(0 0 2px rgba(253,224,71,.85));}',
    '.dan-ground-svg .dan-trail.dan-ww{stroke:#7dd3fc;filter:drop-shadow(0 0 2px rgba(125,211,252,.85));}',
    '.dan-ground-svg .dan-trail.dan-anim{stroke-dasharray:var(--len);stroke-dashoffset:var(--len);animation:danTrail .42s cubic-bezier(.3,.7,.2,1) forwards;}',
    '.dan-ground-svg .dan-ball{fill:#fff;stroke:#dc2626;stroke-width:.9;transform-box:fill-box;transform-origin:center;}',
    '.dan-ground-svg .dan-ball.dan-anim{animation:danBall .2s .38s cubic-bezier(.2,1.6,.4,1) both;}',
    '.dan-ground-svg .dan-ripple{fill:none;stroke:#fde047;stroke-width:.8;transform-box:fill-box;transform-origin:center;opacity:0;animation:danRipple .6s .4s ease-out;}',
    '@keyframes danTrail{to{stroke-dashoffset:0;}}',
    '@keyframes danBall{from{transform:scale(0);}to{transform:scale(1);}}',
    '@keyframes danRipple{0%{opacity:.9;transform:scale(.6);}100%{opacity:0;transform:scale(3.2);}}',
    '.dan-g-read{position:absolute;left:50%;top:8px;transform:translateX(-50%);padding:4px 11px;border-radius:10px;background:rgba(15,20,34,.86);color:#fff;font-size:12.5px;font-weight:800;white-space:nowrap;pointer-events:none;box-shadow:0 8px 20px rgba(0,0,0,.3);}',
    '.dan-dir-read{display:flex;flex-direction:column;align-items:center;gap:2px;text-align:center;min-height:40px;}',
    '.dan-dir-read b{font-size:15px;font-weight:800;}',
    '.dan-dir-read span{font-size:12px;color:var(--text-dim,#8892a6);}',
    '.dan-dir-read em{font-style:normal;font-size:10.5px;font-weight:900;letter-spacing:.06em;color:#4ade80;}',
    '.dan-dir-read .dan-src{color:#7dd3fc;font-weight:700;}',
    '.dan-dir-other{display:flex;justify-content:center;margin-top:8px;}',
    '.dan-dir-other:empty{display:none;}',
    '#dan-dirtext{margin-top:8px;}',
    // the foot
    '.dan-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding-top:8px;border-top:1px solid var(--lq-line,rgba(255,255,255,.08));}',
    '.dan-foot-l{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:12.5px;}',
    '.dan-pend{color:var(--text-dim,#8892a6);}',
    '.dan-pend b{color:var(--text,#f2f4f8);}',
    '.dan-pend-ok{color:#4ade80;font-weight:700;}',
    '.dan-foot-r{display:flex;gap:8px;margin-left:auto;}',
    '.dan-foot kbd{margin-left:6px;padding:1px 6px;border-radius:6px;font:700 10.5px system-ui,sans-serif;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.16);}',
    // the card
    '.dan-card h2{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
    '.dan-card-g{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;}',
    '.dan-cg{display:flex;flex-direction:column;align-items:flex-start;gap:6px;padding:11px 12px;border-radius:14px;background:linear-gradient(180deg,var(--lq-tile-top,rgba(255,255,255,.07)),var(--lq-tile,rgba(255,255,255,.02)));border:1px solid var(--lq-line,rgba(255,255,255,.085));min-width:0;}',
    '.dan-cg-k{font-size:10.5px;font-weight:900;letter-spacing:.1em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.dan-cg-t{font-size:13px;font-weight:700;display:flex;align-items:center;gap:6px;flex-wrap:wrap;}',
    '.dan-cg-s{font-size:11.5px;}',
    '.dan-big{font-size:20px;font-weight:900;font-variant-numeric:tabular-nums;}',
    '.pmap-ui .dan-card-side button{font-size:12px;padding:6px 10px;}',
    // light
    'html[data-theme="light"] .dan-sec,html[data-theme="light"] .dan-cg{background:linear-gradient(180deg,#fff,rgba(255,255,255,.75));border-color:rgba(15,23,42,.1);}',
    'html[data-theme="light"] .dan-sides{background:rgba(118,118,128,.13);}',
    'html[data-theme="light"] .pmap-ui .dan-sidebtn{color:#0f172a;}',
    'html[data-theme="light"] .pmap-ui .dan-sidebtn.on{background:#fff;}',
    'html[data-theme="light"] .pmap-ui .dan-sidebtn.on.dan-dflt{background:rgba(255,255,255,.6);box-shadow:inset 0 0 0 1.5px rgba(15,23,42,.28);}',
    'html[data-theme="light"] .dan-bowler{background:rgba(15,23,42,.035);border-color:rgba(15,23,42,.08);}',
    'html[data-theme="light"] .dan-bowler-m span{color:#0f172a;}',
    'html[data-theme="light"] .pmap-ui .dan-chip,html[data-theme="light"] .pmap-ui .dan-resp{background:rgba(255,255,255,.9);border-color:rgba(15,23,42,.14);color:#0f172a;}',
    'html[data-theme="light"] .pmap-ui .dan-chip.on{background:color-mix(in srgb,var(--accent,#e86a00) 18%,#fff);}',
    'html[data-theme="light"] .pmap-ui .dan-resp.on{background:color-mix(in srgb,var(--qt,#0a84ff) 16%,#fff);}',
    'html[data-theme="light"] .pmap-ui .dan-cat.on{background:rgba(15,23,42,.08);color:#0f172a;}',
    'html[data-theme="light"] .pmap-ui .dan-in{background:#fff;border-color:rgba(15,23,42,.16);color:#0f172a;}',
    'html[data-theme="light"] .pmap-ui .dan-link{color:#0a6cdb;}',
    'html[data-theme="light"] .dan-sugg{color:#0a6cdb;}',
    'html[data-theme="light"] .dan-pill-ok{color:#15803d;}',
    'html[data-theme="light"] .dan-pill-part{color:#b45309;}',
    'html[data-theme="light"] .dan-pend b{color:#0f172a;}',
    'html[data-theme="light"] .dan-foot kbd{background:rgba(15,23,42,.06);border-color:rgba(15,23,42,.14);}',
    'html[data-theme="light"] .dan-ground-svg{filter:drop-shadow(0 14px 28px rgba(15,23,42,.3));}',
    'html[data-theme="light"] .dan-ground-svg .dan-side-t{fill:#475569;stroke:none;}',
    'html[data-theme="light"] .dan-pend-ok{color:#15803d;}',
    'html[data-theme="light"] .dan-pend b{color:#0f172a;}',
    'html[data-theme="light"] .dan-dir-read .dan-src{color:#0369a1;}',
    // three columns: the direction under the batter
    '@media (max-width:1340px) and (min-width:1180px){.dan-body{grid-template-columns:minmax(230px,1fr) minmax(220px,262px) minmax(260px,1.1fr) minmax(230px,272px);}}',
    '@media (max-width:1179px){.dan-body{grid-template-columns:minmax(250px,1fr) minmax(220px,280px) minmax(280px,1.1fr);}.dan-col-a{grid-column:1;grid-row:1 / span 2;}.dan-col-b{grid-column:2;grid-row:1 / span 2;}.dan-col-c{grid-column:3;grid-row:1;}.dan-col-d{grid-column:3;grid-row:2;}}',
    // two
    '@media (max-width:980px){.dan-body{grid-template-columns:1fr 1fr;}.dan-col-a{grid-column:1;grid-row:1;}.dan-col-b{grid-column:2;grid-row:1;}.dan-col-c{grid-column:1;grid-row:2;}.dan-col-d{grid-column:2;grid-row:2;}}',
    // a phone: a sheet from the bottom, one column, bigger targets
    '@media (max-width:720px){.dan-ov.show{align-items:flex-end;padding:0;}'
      + '.pmap-sheet.dan-ws{width:100vw;max-height:94vh;border-radius:22px 22px 0 0;padding:8px 12px calc(10px + env(safe-area-inset-bottom,0px));animation:danSheet .34s cubic-bezier(.2,.8,.2,1) both;}'
      + '.dan-grab{display:block;width:40px;height:5px;border-radius:3px;background:rgba(255,255,255,.3);margin:2px auto 0;flex:0 0 auto;}'
      + '.dan-body{grid-template-columns:1fr;}.dan-col-a,.dan-col-b,.dan-col-c,.dan-col-d{grid-column:1;grid-row:auto;}'
      + '.dan-head h3{font-size:17px;}.dan-head{flex-wrap:wrap;}.dan-head-r{width:100%;justify-content:space-between;gap:6px;min-width:0;}'
      + '.dan-pill{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;display:block;}.dan-nav,.dan-head-r .pmap-x{flex:0 0 auto;}'
      + '.pmap-ui .dan-chip{min-height:42px;font-size:13.5px;padding:8px 14px;}.pmap-ui .dan-resp{min-height:56px;}.pmap-ui .dan-sidebtn{min-height:52px;font-size:14px;}'
      + '.pmap-ui .dan-q .pmap-q-b{min-height:40px;font-size:13px;}.dan-pitch{max-width:250px;}.dan-pitch .pmap-svg{max-height:none;}.dan-ground{max-width:320px;}'
      + '.dan-foot{gap:6px 10px;}.dan-foot-l{font-size:12px;}.dan-foot-r .pmap-btn{min-height:44px;padding:9px 16px;}}',
    // a short laptop screen (1366 × 768, 1280 × 720): the same window, tighter, so nothing scrolls
    '@media (min-width:721px) and (max-height:900px){.dan-body,.dan-col{gap:9px;}.dan-sec{padding:9px 11px;gap:7px;}'
      + '.pmap-ui .dan-q .pmap-q-b{min-height:28px;padding:3px 9px;font-size:12px;}.dan-q{gap:5px;}.dan-q-row{gap:4px;}'
      + '.pmap-cap-read.dan-pitch-read{flex-direction:row;flex-wrap:wrap;align-items:baseline;gap:1px 8px;padding:7px 10px;}'
      + '.pmap-ui .dan-resp{min-height:44px;padding:6px 9px;}.pmap-ui .dan-chip{min-height:30px;padding:4px 11px;}'
      + '.pmap-ui .dan-sidebtn{min-height:42px;}.dan-ground{max-width:270px;}}',
    /* ---------- the analysis (dashboard) ---------- */
    '.pmap-overlay.dan-dash-ov{z-index:10047;}',
    '.pmap-sheet.dan-ws.dan-dash{height:calc(100vh - 20px);}',
    '.pmap-sheet.dan-ws>.dan-fbar{flex:0 0 auto;}',
    '.pmap-sheet.dan-ws>.dan-dash-body{flex:1 1 auto;min-height:0;}',
    '.dan-fbar{display:flex;align-items:flex-end;gap:12px;padding:2px 0 10px;border-bottom:1px solid var(--lq-line,rgba(255,255,255,.08));}',
    '.dan-filters{flex:1 1 auto;min-width:0;display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px;}',
    '.dan-f{display:flex;flex-direction:column;gap:3px;min-width:0;}',
    '.dan-f>span{font-size:10.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.dan-f select,.dan-f-ovs input{appearance:none;-webkit-appearance:none;height:34px;max-width:190px;padding:0 28px 0 11px;border-radius:10px;border:1px solid var(--lq-line,rgba(255,255,255,.13));background:var(--lq-tile,rgba(255,255,255,.05)) url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2710%27 height=%276%27%3E%3Cpath d=%27M1 1l4 4 4-4%27 fill=%27none%27 stroke=%27%238892a6%27 stroke-width=%271.6%27/%3E%3C/svg%3E") no-repeat right 10px center;color:var(--text,#f2f4f8);font:600 13px system-ui,-apple-system,sans-serif;cursor:pointer;}',
    '.dan-f select option,.dan-f select optgroup{color:#0f172a;background:#fff;}',
    '.dan-f.on select,.dan-f.on .dan-f-ovs input{border-color:var(--accent,#ff7a00);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent,#ff7a00) 16%,transparent);}',
    '.dan-f select:focus-visible,.dan-f-ovs input:focus-visible{outline:2px solid #0a84ff;outline-offset:1px;}',
    '.dan-f-ovs{display:flex;align-items:center;gap:4px;}',
    '.dan-f-ovs input{width:62px;padding:0 8px;background-image:none;cursor:text;}',
    '.dan-f-ovs i{font-style:normal;color:var(--text-dim,#8892a6);}',
    '.dan-f-sum{flex:0 0 auto;margin-left:auto;min-height:34px;font-size:12.5px;color:var(--text-dim,#8892a6);display:flex;gap:10px;align-items:center;white-space:nowrap;}',
    '.dan-f-sum b{color:var(--text,#f2f4f8);font-size:14px;}',
    '.dan-dash-body{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;align-items:start;overflow:auto;padding:12px 1px 2px;overscroll-behavior:contain;}',
    '.dan-kpis{grid-column:1 / -1;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px;}',
    '.dan-kpi{display:flex;flex-direction:column;gap:1px;padding:10px 12px;border-radius:14px;background:var(--lq-tile,rgba(255,255,255,.045));border:1px solid var(--lq-line,rgba(255,255,255,.08));min-width:0;}',
    '.dan-kpi span{font-size:10.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.dan-kpi b{font-size:22px;font-weight:800;letter-spacing:-.02em;font-variant-numeric:tabular-nums;}',
    '.dan-kpi em{font-style:normal;font-size:11.5px;color:var(--text-dim,#8892a6);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.dan-d-heat{grid-column:1 / span 2;}.dan-d-shots,.dan-d-who{grid-row:span 2;}.dan-d-notes{grid-column:1 / span 2;}.dan-d-balls{grid-column:1 / -1;}',
    '.dan-h2{margin-top:6px;padding-top:9px;border-top:1px solid var(--lq-line,rgba(255,255,255,.07));}',
    '.dan-rows{display:flex;flex-direction:column;gap:11px;}',
    '.dan-row{display:flex;flex-direction:column;gap:4px;}',
    '.dan-row-t{display:flex;justify-content:space-between;gap:8px;font-size:13px;}',
    '.dan-row-t span{color:var(--text-dim,#8892a6);font-variant-numeric:tabular-nums;white-space:nowrap;}',
    '.dan-row-s{font-size:11.5px;color:var(--text-dim,#8892a6);}',
    '.dan-plainrow .dan-row-t b{font-weight:600;color:var(--text-dim,#8892a6);}',
    '.dan-bar{display:block;height:7px;border-radius:4px;background:rgba(255,255,255,.08);overflow:hidden;}',
    '.dan-bar>i{display:block;height:100%;border-radius:4px;background:var(--accent,#ff7a00);transition:width .35s cubic-bezier(.2,.8,.2,1);}',
    '.dan-den{font-size:11px;color:var(--text-dim,#8892a6);line-height:1.4;}',
    '.dan-empty{font-size:12.5px;color:var(--text-dim,#8892a6);padding:6px 0;}',
    '.dan-d-pitch{width:100%;max-width:300px;margin:0 auto;}',
    '.dan-d-pitch .pmap-svg{max-height:420px;width:100%;}',
    '.dan-d-sel{font-size:12.5px;min-height:22px;text-align:center;}',
    '.dan-tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;}',
    '.dan-tile{display:flex;flex-direction:column;gap:1px;padding:8px 10px;border-radius:12px;background:var(--lq-tile,rgba(255,255,255,.045));border:1px solid var(--lq-line,rgba(255,255,255,.08));min-width:0;}',
    '.dan-tile span{font-size:10.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.dan-tile b{font-size:19px;font-weight:800;font-variant-numeric:tabular-nums;}',
    '.dan-tile em{font-style:normal;font-size:11px;color:var(--text-dim,#8892a6);}',
    '.dan-tbl-wrap{overflow:auto;max-height:420px;border-radius:10px;}',
    '.dan-tbl{width:100%;border-collapse:collapse;font-size:12.5px;font-variant-numeric:tabular-nums;}',
    '.dan-tbl th{position:sticky;top:0;z-index:1;text-align:left;font-size:10.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--text-dim,#8892a6);padding:6px 8px;background:var(--dan-th,#151d30);border-bottom:1px solid var(--lq-line,rgba(255,255,255,.1));white-space:nowrap;}',
    '.dan-tbl td{padding:6px 8px;border-bottom:1px solid var(--lq-line,rgba(255,255,255,.06));vertical-align:top;}',
    '.dan-tbl td small{color:var(--text-dim,#8892a6);}',
    '.dan-balls tr[data-ball]{cursor:pointer;}',
    '.dan-balls tr[data-ball]:hover td,.dan-balls tr[data-ball]:focus td{background:rgba(255,255,255,.05);}',
    '.dan-balls tr[data-ball]:focus{outline:none;}',
    '.dan-balls td{white-space:nowrap;}',
    '.dan-st{font-weight:900;}.dan-st-complete{color:#4ade80;}.dan-st-partial{color:#fdba74;}.dan-st-none{color:var(--text-dim,#8892a6);}',
    '.dan-fams{display:flex;flex-wrap:wrap;gap:6px;}',
    '.dan-fam{font-size:11.5px;padding:4px 9px;border-radius:999px;background:var(--lq-tile,rgba(255,255,255,.05));border:1px solid var(--lq-line,rgba(255,255,255,.1));color:var(--text-dim,#8892a6);}',
    '.dan-fam b{color:var(--text,#f2f4f8);}',
    '.dan-heat-wrap{overflow-x:auto;}',
    '.dan-heat{border-collapse:separate;border-spacing:3px;font-size:12px;font-variant-numeric:tabular-nums;width:100%;}',
    '.dan-heat th{font-size:10px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--text-dim,#8892a6);text-align:center;padding:2px 4px;white-space:nowrap;}',
    '.dan-heat tbody th{text-align:left;text-transform:none;font-size:12px;font-weight:700;letter-spacing:0;color:var(--text,#f2f4f8);}',
    '.dan-heat tbody th i{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--qt);margin-right:6px;}',
    '.dan-heat td{height:30px;min-width:34px;text-align:center;border-radius:7px;background:rgba(255,255,255,.035);font-weight:700;}',
    '.dan-heat td.dan-hc{background:rgba(255,122,0,var(--a));}',
    '.dan-heat td.dan-hot{color:#fff;}',
    '.dan-heat .dan-heat-m{background:transparent;color:var(--text-dim,#8892a6);font-weight:600;min-width:30px;}',
    '.dan-heat .dan-heat-x{background:transparent;color:var(--text-dim,#8892a6);font-weight:600;font-size:11px;}',
    '.dan-heat .dan-heat-sum td{background:transparent;color:var(--text-dim,#8892a6);font-weight:600;height:20px;}',
    '.dan-heat .dan-heat-sum th{color:var(--text-dim,#8892a6);font-size:10px;font-weight:800;text-transform:uppercase;}',
    '.dan-d-ground{max-width:280px;}',
    '.dan-ground-ro{cursor:default;}',
    '.dan-ground-ro .dan-rg{pointer-events:none;}',
    '.dan-spots path{stroke-width:.9;opacity:.55;stroke-linecap:round;}',
    '.dan-spots circle{stroke:rgba(0,0,0,.45);stroke-width:.5;}',
    '.dan-spot{cursor:pointer;}',
    '.dan-spot:hover path{opacity:1;stroke-width:1.6;}',
    '.dan-legend{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;font-size:11px;color:var(--text-dim,#8892a6);justify-content:center;}',
    '.dan-legend i{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:-6px;}',
    '.dan-fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;}',
    '.dan-fieldc{display:flex;flex-direction:column;align-items:center;padding:7px 6px;border-radius:12px;background:var(--lq-tile,rgba(255,255,255,.045));border:1px solid var(--lq-line,rgba(255,255,255,.08));}',
    '.dan-fieldc span{font-size:10.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--text-dim,#8892a6);}',
    '.dan-fieldc b{font-size:18px;font-weight:800;}',
    '.dan-fieldc em{font-style:normal;font-size:11px;color:var(--text-dim,#8892a6);}',
    '.dan-notes{margin:0;padding:0;list-style:none;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 14px;}',
    '.dan-notes li{font-size:13px;line-height:1.45;padding:8px 10px;border-radius:12px;background:var(--lq-tile,rgba(255,255,255,.04));border:1px solid var(--lq-line,rgba(255,255,255,.07));}',
    '.dan-notes li span{display:block;margin-top:2px;font-size:11px;color:var(--text-dim,#8892a6);}',
    'html[data-theme="light"] .dan-f select,html[data-theme="light"] .dan-f-ovs input{background-color:#fff;border-color:rgba(15,23,42,.16);color:#0f172a;}',
    'html[data-theme="light"] .dan-kpi,html[data-theme="light"] .dan-tile,html[data-theme="light"] .dan-fieldc,html[data-theme="light"] .dan-notes li,html[data-theme="light"] .dan-fam{background:rgba(255,255,255,.85);border-color:rgba(15,23,42,.1);}',
    'html[data-theme="light"] .dan-f-sum b,html[data-theme="light"] .dan-fam b,html[data-theme="light"] .dan-heat tbody th{color:#0f172a;}',
    'html[data-theme="light"] .dan-bar{background:rgba(15,23,42,.08);}',
    'html[data-theme="light"] .dan-tbl{--dan-th:#f1f5f9;}',
    'html[data-theme="light"] .dan-tbl td{border-bottom-color:rgba(15,23,42,.07);}',
    'html[data-theme="light"] .dan-balls tr[data-ball]:hover td{background:rgba(15,23,42,.04);}',
    'html[data-theme="light"] .dan-heat td{background:rgba(15,23,42,.04);}',
    'html[data-theme="light"] .dan-heat td.dan-hc{background:rgba(234,88,12,var(--a));}',
    'html[data-theme="light"] .dan-st-complete{color:#15803d;}html[data-theme="light"] .dan-st-partial{color:#c2410c;}',
    '@media (max-width:1180px){.dan-dash-body{grid-template-columns:repeat(2,minmax(0,1fr));}.dan-kpis{grid-template-columns:repeat(3,minmax(0,1fr));}.dan-d-heat,.dan-d-notes{grid-column:1 / -1;}.dan-d-shots,.dan-d-who{grid-row:auto;}}',
    '@media (max-width:720px){.pmap-sheet.dan-ws.dan-dash{height:94vh;}.dan-dash-body{grid-template-columns:1fr;}.dan-kpis{grid-template-columns:repeat(2,minmax(0,1fr));}.dan-notes{grid-template-columns:1fr;}'
      + '.dan-fbar{flex-direction:column;align-items:stretch;gap:4px;padding-bottom:6px;}'
      + '.dan-filters{flex-wrap:nowrap;overflow-x:auto;padding:0 2px 8px;scroll-snap-type:x proximity;-webkit-overflow-scrolling:touch;}'
      + '.dan-f{flex:0 0 auto;scroll-snap-align:start;}.dan-f select{min-width:118px;max-width:170px;height:40px;font-size:14px;}.dan-f-ovs input{height:40px;width:58px;font-size:14px;}'
      + '.dan-f-sum{margin-left:0;min-height:0;justify-content:space-between;}}',
    '@keyframes danSheet{from{transform:translateY(40px);opacity:.4;}to{transform:none;opacity:1;}}',
    'html[data-theme="light"] .dan-grab{background:rgba(15,23,42,.25);}',
    '@media (prefers-reduced-motion: reduce){.pmap-sheet.dan-ws,.dan-ground-svg .dan-trail.dan-anim,.dan-ground-svg .dan-ball.dan-anim,.dan-ground-svg .dan-ripple{animation:none !important;}.dan-ground-svg .dan-trail.dan-anim{stroke-dasharray:none;stroke-dashoffset:0;}.pmap-ui .dan-chip,.pmap-ui .dan-resp,.pmap-ui .dan-sidebtn,.dan-sec,.dan-ground-svg,.dan-ground-svg .dan-rg{transition:none !important;}}'
  ].join('\n');
  function injectCss(doc) {
    doc = doc || (typeof document !== 'undefined' ? document : null);
    if (!doc || doc.getElementById('dan-css')) return;
    var s = doc.createElement('style');
    s.id = 'dan-css';
    s.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(s);
  }

  // a delivery's analysis as rows for the pitch map's ball details (a marker tapped)
  function detailHtml(e, opts) {
    opts = opts || {};
    var a = cleanAnalysis(e && e.analysis), d = directionOf(e), s = statusOf(e);
    var row = function (k, v, wide) { return '<div' + (wide ? ' class="pmap-wide"' : '') + '><span>' + esc(k) + '</span><b>' + (v ? esc(v) : '<span class="pmap-dim">–</span>') + '</b></div>'; };
    return '<div class="pmap-det-g dan-det">'
      + row('Bowled', a && a.side ? (a.side === 'over' ? 'Over the wicket' : 'Around the wicket') : '')
      + row('Bowling type', opts.typeText || '')
      + row('Variation', variationText(a) || (a && a.type === 'wideyorker' ? 'Wide yorker' : ''), true)
      + row('Batter', responseText(a))
      + row('Shot', shotText(a))
      + row('Direction', d ? d.label + (d.src === 'ww' ? ' (wagon wheel)' : '') : '', true)
      + row('Analysis', s.state === 'complete' ? '✓ complete' : s.state === 'none' ? 'not analysed' : 'incomplete — needs ' + s.missing.map(function (m) { return MISSING_LABEL[m]; }).join(', '), true)
      + '</div>';
  }
  api.needOf = needOf;
  api.detailHtml = detailHtml;
  api.createQueue = createQueue;
  api.sideDefault = sideDefault;
  api.pendingOf = pendingOf;
  api.profileTags = profileTags;
  api.rayHit = rayHit;
  api.groundSvg = groundSvg;
  api.createGround = createGround;
  api.createWorkspace = createWorkspace;
  api.createCard = createCard;
  api.createDashboard = createDashboard;
  api.CSS = CSS;
  api.injectCss = injectCss;
  return api;
});
