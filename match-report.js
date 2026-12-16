/* ================================================================
   📑 MATCH REPORT — the scorecard Excel and the PDF match report.

   One file builds both, from one model of the match:
     buildModel(snapshot)   → every number the reports print
     wagonOf(balls, opts)   → where the runs went (wagon wheel)
     drawWagonWheel(canvas, wheel, opts) → the wheel as a picture
     buildExcel(ExcelJS, model, images)  → the scorecard workbook
     buildPdf(jsPDF, model, images)      → the PDF match report

   The snapshot is plain data the panel hands over (teams, innings
   cards, fall of wickets, the ball log) — nothing here reads live
   state, so the same match always gives the same report.

   Used by:
     - cricket-panel.html  (inlined)  — Clipper Helper panel
     - cricket-panel3.html (inlined)  — Stream Engine panel
   The panels carry an inlined copy between the MATCH-REPORT markers;
   test/cricket/match-report-test.js fails if a copy drifts from this
   file. Edit THIS file, then run:
     node test/cricket/match-report-test.js --sync
   ================================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MatchReport = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- wagon wheel geometry (same field as the panel's picker) ----------
     Field units: boundary radius 100, the batter at the top end, the bowler
     at the bottom. Angles clockwise from straight behind the batter. Zones
     are a right-hander's; a left-hander's are mirrored. */
  var ZONES = [
    { id: 'fineleg',   from: 0,   inner: 'Short fine leg', deep: 'Fine leg',        name: 'Fine leg',   side: 'leg' },
    { id: 'squareleg', from: 45,  inner: 'Square leg',     deep: 'Deep square leg', name: 'Square leg', side: 'leg' },
    { id: 'midwicket', from: 90,  inner: 'Mid-wicket',     deep: 'Deep mid-wicket', name: 'Mid-wicket', side: 'leg' },
    { id: 'midon',     from: 135, inner: 'Mid-on',         deep: 'Long-on',         name: 'Long-on',    side: 'leg' },
    { id: 'midoff',    from: 180, inner: 'Mid-off',        deep: 'Long-off',        name: 'Long-off',   side: 'off' },
    { id: 'cover',     from: 225, inner: 'Cover',          deep: 'Deep cover',      name: 'Cover',      side: 'off' },
    { id: 'point',     from: 270, inner: 'Point',          deep: 'Deep point',      name: 'Point',      side: 'off' },
    { id: 'thirdman',  from: 315, inner: 'Gully',          deep: 'Third man',       name: 'Third man',  side: 'off' }
  ];
  var R_IN = 55, R_OUT = 100, BAT = [0, -11.5];

  /* ---------- small helpers ---------- */
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function str(v) { return v == null ? '' : String(v); }
  function lower(v) { return str(v).trim().toLowerCase(); }
  function oversToBalls(o, bpo) {
    bpo = bpo || 6;
    var p = str(o || '0').split('.');
    return (parseInt(p[0], 10) || 0) * bpo + Math.min(parseInt(p[1], 10) || 0, bpo - 1);
  }
  function ballsToOvers(b, bpo) { bpo = bpo || 6; return Math.floor(b / bpo) + '.' + (b % bpo); }
  function rate(runs, balls) { return balls > 0 ? (runs / (balls / 6)) : 0; }
  function fixed(n, d) { return (Math.round(n * Math.pow(10, d)) / Math.pow(10, d)).toFixed(d); }
  function sr(runs, balls) { return balls > 0 ? fixed(runs * 100 / balls, 2) : '0.00'; }
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function dateText(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    return m ? (+m[3]) + ' ' + MONTHS[+m[2] - 1] + ' ' + m[1] : '';
  }
  function isoOf(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function clockText(ts) {
    if (!ts) return '';
    var d = new Date(ts), h = d.getHours(), m = d.getMinutes();
    return ((h % 12) || 12) + ':' + ('0' + m).slice(-2) + ' ' + (h < 12 ? 'AM' : 'PM');
  }
  // Morning / Afternoon / Evening / Night — from when the first ball was bowled.
  function dayPart(ts) {
    if (!ts) return '';
    var h = new Date(ts).getHours();
    return h < 12 ? 'Morning' : h < 16 ? 'Afternoon' : h < 19 ? 'Evening' : 'Night';
  }
  var ORDINAL = ['First', 'Second', 'Third', 'Fourth'];
  function isRegulation(b) { return !!b && !b.superOverId && b.phase !== 'SUPER_OVER'; }

  /* ---------- runs off the bat, boundaries ---------- */
  function batRunsOf(e) {
    var k = e && e.ballType, r = num(e && e.runs);
    if (/^[1-6]$/.test(k || '')) return r;
    if (k === 'Nb') return (e.nbRunsAs && e.nbRunsAs !== 'bat') ? 0 : Math.max(0, r - 1);
    if (k === 'OT') return r;
    return 0;
  }
  function isFour(e) { return e.ballType === '4' || (e.ballType === 'Nb' && e.boundary === true && batRunsOf(e) === 4); }
  function isSix(e) { return e.ballType === '6' || (e.ballType === 'Nb' && e.boundary === true && batRunsOf(e) === 6); }

  /* ---------- wagon wheel ---------- */
  function zoneRange(z, hand) { return hand === 'L' ? [360 - z.from - 45, 360 - z.from] : [z.from, z.from + 45]; }
  function polar(r, deg) { var a = deg * Math.PI / 180; return [r * Math.sin(a), -r * Math.cos(a)]; }
  // Where the shot ended, in field units, as the picker stored it (x/y are
  // field/100); an old shot with only a region gets the middle of it.
  function shotPoint(shot, hand) {
    if (shot && isFinite(shot.x) && isFinite(shot.y) && (shot.x || shot.y)) return [num(shot.x) * 100, num(shot.y) * 100];
    var z = ZONES.filter(function (q) { return q.id === (shot && shot.zone); })[0] || ZONES[0];
    var rg = zoneRange(z, hand);
    return polar(shot && shot.depth === 'deep' ? 86 : 40, (rg[0] + rg[1]) / 2);
  }
  function emptyZones() {
    var z = {};
    ZONES.forEach(function (q) { z[q.id] = { id: q.id, name: q.name, side: q.side, runs: 0, shots: 0, fours: 0, sixes: 0 }; });
    return z;
  }
  // Where the shot went as the ball-by-ball analysis has it (Bowler Type &
  // Pitch Map on, the wagon wheel off): the same field units, the spot the
  // scorer tapped on the analysis's own ground; its region worked out as the
  // wheel's own picker does. A direction given only in words has no spot,
  // and is not drawn. Never anything worked out from the runs.
  function dirShot(e) {
    var d = e && e.analysis && e.analysis.dir;
    if (!d || d.x === null || d.y === null || d.x === undefined || d.y === undefined || d.x === '' || d.y === '') return null;
    var x = Number(d.x), y = Number(d.y);
    if (!isFinite(x) || !isFinite(y) || (!x && !y)) return null;
    x = Math.max(-1.2, Math.min(1.2, x)); y = Math.max(-1.2, Math.min(1.2, y));
    var hand = d.hand === 'L' ? 'L' : 'R';
    var deg = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
    if (hand === 'L') deg = (360 - deg) % 360;
    var z = ZONES.filter(function (q) { return deg >= q.from && deg < q.from + 45; })[0] || ZONES[0];
    return { zone: z.id, depth: Math.hypot(x, y) * 100 > R_IN ? 'deep' : 'inner', hand: hand, x: x, y: y };
  }
  /* Everything one wagon wheel needs. opts:
       team   'A' | 'B'   — only that side's innings
       innings no         — only that innings (a Test batter's two innings apart)
       batter name        — only that batter's shots
       hand   'R' | 'L'   — the view to draw in; a shot played by a batter of
                            the other hand is mirrored into it, so a team's
                            right- and left-handers share one picture.
       dirs   true        — a ball with no wagon-wheel shot may use the
                            direction the ball-by-ball analysis recorded
                            (the match had Bowler Type & Pitch Map on) */
  function wagonOf(balls, opts) {
    opts = opts || {};
    var view = opts.hand === 'L' ? 'L' : 'R';
    var w = { hand: view, shots: [], zones: emptyZones(), runs: 0, scoringShots: 0, mapped: 0, fours: 0, sixes: 0, offRuns: 0, legRuns: 0, top: null };
    (balls || []).forEach(function (e) {
      if (!isRegulation(e)) return;
      if (opts.team && e.battingTeam !== opts.team) return;
      if (opts.innings && (e.innings || 1) !== opts.innings) return;
      if (opts.batter && lower(e.striker) !== lower(opts.batter)) return;
      var runs = batRunsOf(e);
      if (runs <= 0) return;
      w.scoringShots++;
      var shot = e.shot && e.shot.zone ? e.shot : (opts.dirs ? dirShot(e) : null);
      if (!shot) return;
      var hand = shot.hand === 'L' ? 'L' : 'R';
      var p = shotPoint(shot, hand);
      if (hand !== view) p = [-p[0], p[1]];
      var four = isFour(e), six = isSix(e);
      w.shots.push({ x: p[0], y: p[1], runs: runs, four: four, six: six, zone: shot.zone, depth: shot.depth || '', batter: e.striker || '', hand: hand });
      var z = w.zones[shot.zone];
      if (z) { z.runs += runs; z.shots++; if (four) z.fours++; if (six) z.sixes++; if (z.side === 'off') w.offRuns += runs; else w.legRuns += runs; }
      w.runs += runs; w.mapped++;
      if (four) w.fours++;
      if (six) w.sixes++;
    });
    var list = ZONES.map(function (q) { return w.zones[q.id]; });
    list.forEach(function (z) { z.pct = w.runs ? Math.round(z.runs * 100 / w.runs) : 0; });
    w.top = list.slice().sort(function (a, b) { return b.runs - a.runs || b.shots - a.shots; })[0];
    if (w.top && !w.top.runs) w.top = null;
    w.offPct = w.runs ? Math.round(w.offRuns * 100 / w.runs) : 0;
    w.legPct = w.runs ? 100 - w.offPct : 0;
    w.list = list;
    return w;
  }

  /* ---------- the model ---------- */
  var OUT_SHORT = {
    'Caught': 'CAUGHT', 'Bowled': 'BOWLED', 'LBW': 'LBW', 'Stumped': 'STUMPED', 'Run Out': 'RUN OUT',
    'Run Out (Mankaded)': 'RUN OUT', 'Hit Wicket': 'HIT WICKET', 'Retired Out': 'RETIRED OUT', 'Timed Out': 'TIMED OUT',
    'Obstructing the Field': 'OBSTRUCTING', 'Handled the Ball': 'HANDLED BALL', 'Hit the Ball Twice': 'HIT TWICE',
    'Absent Hurt': 'ABSENT HURT'
  };
  function howOutShort(r) {
    if (!r.out) {
      if (/absent hurt/i.test(r.howOut || '')) return 'ABSENT HURT';
      if (/retired/i.test(r.howOut || '')) return 'RETIRED HURT';
      return 'NOT OUT';
    }
    if (r.dismissalType === 'Caught' && /^c\s*&\s*b/i.test(r.howOut || '')) return 'CAUGHT & BOWLED';
    if (r.dismissalType && OUT_SHORT[r.dismissalType]) return OUT_SHORT[r.dismissalType];
    if (r.dismissalType) return str(r.dismissalType).toUpperCase();
    var h = lower(r.howOut);
    if (/^c\s*&\s*b/.test(h)) return 'CAUGHT & BOWLED';
    if (/^c /.test(h)) return 'CAUGHT';
    if (/^st /.test(h)) return 'STUMPED';
    if (/^lbw/.test(h)) return 'LBW';
    if (/^b /.test(h)) return 'BOWLED';
    if (/run out/.test(h)) return 'RUN OUT';
    return 'OUT';
  }
  function sameName(a, b) { return lower(a) === lower(b) && lower(a) !== ''; }

  // The deliveries a batter faced, by what came off the bat (wides are not faced).
  function facedOf(iballs, name) {
    var f = { balls: 0, dots: 0, ones: 0, twos: 0, threes: 0, fours: 0, sixes: 0, other: 0 };
    iballs.forEach(function (b) {
      if (!sameName(b.striker, name) || b.ballType === 'Wd' || b.ballType === 'WdW' || b.ballType === 'PEN') return;
      f.balls++;
      var r = batRunsOf(b);
      if (isSix(b)) f.sixes++;
      else if (isFour(b)) f.fours++;
      else if (r === 0) f.dots++;
      else if (r === 1) f.ones++;
      else if (r === 2) f.twos++;
      else if (r === 3) f.threes++;
      else f.other++;
    });
    f.data = f.balls > 0;
    return f;
  }

  /* ---------- the bowlers' pitch maps (Bowler Type & Pitch Map on) ----------
     Only for a match that had the switch on (snapshot.pitchMap.on). The
     zones, the geometry and every number come from the panel's own
     /pitch-map.js (PitchMap) and the saved deliveries — nothing is guessed:
     a ball nobody marked is counted as not marked. */
  function pitchModule() {
    if (typeof PitchMap !== 'undefined' && PitchMap && PitchMap.analyse) return PitchMap;
    try { if (typeof require === 'function') return require('./pitch-map.js'); } catch (e) { /* not available here */ }
    return null;
  }
  // the ball-by-ball analysis (the same switch): /delivery-analysis.js
  function analysisModule() {
    if (typeof DeliveryAnalysis !== 'undefined' && DeliveryAnalysis && DeliveryAnalysis.summarise) return DeliveryAnalysis;
    try { if (typeof require === 'function') return require('./delivery-analysis.js'); } catch (e) { /* not available here */ }
    return null;
  }
  // how the analysis reads a ball: the bowler's own scale (pace or spin, from
  // the profile) for its length, the batter's hand from the match
  function analysisOpts(PM, inp) {
    var profs = inp.pitchMap && inp.pitchMap.profiles, hands = inp.hands || {};
    return {
      kindOf: function (e) { var p = PM.cleanProfile(profileFrom(profs, e && e.bowler, e && e.bowlerId)); return p ? PM.groupOf(p) : null; },
      handOf: function (e) { return hands[e && e.striker] === 'L' ? 'L' : 'R'; }
    };
  }
  function profileFrom(list, name, id) {
    list = Array.isArray(list) ? list : [];
    var i;
    if (id) for (i = 0; i < list.length; i++) if (list[i] && list[i].profile && list[i].id && str(list[i].id) === str(id)) return list[i].profile;
    for (i = 0; i < list.length; i++) if (list[i] && list[i].profile && sameName(list[i].name, name)) return list[i].profile;
    return null;
  }
  function bowlerPitch(PM, inp, balls, inn, name) {
    var id = null, profs = inp.pitchMap.profiles;
    for (var i = 0; i < balls.length; i++) { var b = balls[i]; if ((b.innings || 1) === inn.no && sameName(b.bowler, name) && b.bowlerId) { id = str(b.bowlerId); break; } }
    var prof = PM.cleanProfile(profileFrom(profs, name, id));
    var kindOf = function (nm, e) { var p = PM.cleanProfile(profileFrom(profs, nm, e && e.bowlerId)); return p ? PM.groupOf(p) : null; };
    var a = PM.analyse(balls, { innings: inn.no, bowler: name, bowlerId: id }, { kindOf: kindOf });
    var kind = prof ? PM.groupOf(prof) : (a.markers.length && a.markers.every(function (m) { return m.k === 'spin'; }) ? 'spin' : 'pace');
    return { id: id, profile: prof, text: prof ? PM.profileText(prof) : '', vars: prof ? PM.variationLabels(prof) : [], kind: kind, a: a };
  }

  function buildInnings(inp, inn, balls, idx) {
    var team = inn.team, opp = team === 'A' ? 'B' : 'A';
    var teamObj = (inp.teams && inp.teams[team]) || {};
    var oppObj = (inp.teams && inp.teams[opp]) || {};
    var iballs = balls.filter(function (b) { return (b.innings || 1) === inn.no; });
    var times = iballs.map(function (b) { return num(b.timestamp); }).filter(function (t) { return t > 0; });
    var start = times.length ? Math.min.apply(null, times) : null;
    var end = times.length ? Math.max.apply(null, times) : null;
    var hands = inp.hands || {};
    // Bowler Type & Pitch Map on: the ball-by-ball analysis is part of the report
    var anOn = !!(inp.pitchMap && inp.pitchMap.on);

    function arrivalOf(name) {
      for (var i = 0; i < iballs.length; i++) {
        var b = iballs[i];
        if (sameName(b.striker, name) || sameName(b.nonStriker, name)) {
          for (var j = i - 1; j >= 0; j--) if (num(iballs[j].timestamp)) return num(iballs[j].timestamp);
          return num(b.timestamp) || start;
        }
      }
      return null;
    }
    function departureOf(name, out) {
      if (out) {
        for (var i = iballs.length - 1; i >= 0; i--) {
          var b = iballs[i];
          if (b.isWicket && sameName(b.dismissedPlayer || b.striker, name)) return num(b.timestamp) || end;
        }
      }
      return end;
    }
    var batting = (inn.batting || []).map(function (r, i) {
      var arr = arrivalOf(r.name), dep = departureOf(r.name, r.out);
      var mins = arr && dep && dep >= arr ? Math.round((dep - arr) / 60000) : null;
      var h = hands[r.name] || r.hand;
      return {
        no: i + 1, name: str(r.name), hand: h === 'L' ? 'LHB' : 'RHB',
        captain: sameName(teamObj.captain, r.name), keeper: sameName(teamObj.keeper, r.name),
        status: r.out ? str(r.howOut || 'out') : str(r.howOut || 'not out'),
        howOut: howOutShort(r), bowler: str(r.bowlerName || ''), fielder: str(r.fielderName || ''),
        runs: num(r.runs), balls: num(r.balls), mins: mins, fours: num(r.fours), sixes: num(r.sixes),
        sr: sr(num(r.runs), num(r.balls)), out: !!r.out,
        // this innings' own shots (in the batter's own view) and what they faced —
        // from the deliveries only; an innings without a ball log has neither
        wheel: wagonOf(iballs, { batter: r.name, hand: h === 'L' ? 'L' : 'R', dirs: anOn }),
        faced: facedOf(iballs, r.name)
      };
    });
    var batted = {};
    batting.forEach(function (b) { batted[lower(b.name)] = 1; });
    var toBat = (teamObj.players || []).map(function (p) { return p.name; })
      .filter(function (n) { return n && !batted[lower(n)]; });

    var bowling = (inn.bowling || []).map(function (r, i) {
      var mine = iballs.filter(function (b) { return sameName(b.bowler, r.name); });
      var dots = 0, wd = 0, nb = 0, fours = 0, sixes = 0;
      mine.forEach(function (b) {
        var t = b.ballType;
        if (t === 'PEN' || t === 'OUT') return;
        if (t === 'Wd' || t === 'WdW') { wd++; return; }
        if (t === 'Nb' || t === 'NbW') { nb++; if (isFour(b)) fours++; if (isSix(b)) sixes++; return; }
        if (t === '4') fours++;
        if (t === '6') sixes++;
        var f = b.bowlerFacts;
        var conceded = f ? num(f.runs) : (['B', 'LB', 'W'].indexOf(t) >= 0 ? 0 : num(b.runs));
        if (!conceded) dots++;
      });
      var balls = oversToBalls(r.overs);
      return {
        no: i + 1, name: str(r.name), type: str(r.type || ''), overs: str(r.overs || '0.0'), ballsBowled: balls,
        maidens: num(r.maidens), runs: num(r.runs), wickets: num(r.wickets),
        dots: r.dots != null ? num(r.dots) : dots, nb: r.noBalls != null ? num(r.noBalls) : nb, wd: r.wides != null ? num(r.wides) : wd,
        fours: fours, sixes: sixes, econ: fixed(rate(num(r.runs), balls), 2),
        // which of those came from somewhere: the card's own value or the
        // deliveries — without either it is not known, not 0
        known: { dots: r.dots != null || mine.length > 0, wd: r.wides != null || mine.length > 0, nb: r.noBalls != null || mine.length > 0,
          fours: mine.length > 0, sixes: mine.length > 0 },
        captain: sameName(oppObj.captain, r.name),
        victims: batting.filter(function (b) { return b.out && sameName(b.bowler, r.name) && b.howOut !== 'RUN OUT'; })
          .map(function (b) { return { name: b.name, runs: b.runs, balls: b.balls, status: b.status }; })
      };
    });
    // Bowler Type & Pitch Map on: each bowler's own pitch map and profile
    var PMOD = inp.pitchMap && inp.pitchMap.on ? pitchModule() : null;
    if (PMOD) bowling.forEach(function (w) { try { w.pitch = bowlerPitch(PMOD, inp, balls, inn, w.name); } catch (e) { w.pitch = null; } });
    // …and what was recorded ball by ball: each bowler's (how they came in,
    // what they bowled, what the batters did with it, where it went), and
    // every ball of the innings for the report's appendix. Only what the
    // scorer recorded: a ball with nothing recorded is counted as that.
    var DA = PMOD ? analysisModule() : null, analysis = null;
    if (DA) {
      try {
        var aopts = analysisOpts(PMOD, inp);
        bowling.forEach(function (w) {
          if (!w.pitch) return;
          var fl = { innings: inn.no, bowler: w.name, bowlerId: w.pitch.id };
          var s = DA.summarise(balls, fl, aopts);
          s.notes = DA.insights(s, { min: 6, kind: w.pitch.kind });
          // where the balls pitched, length by line (the line as the batter saw it; middle and off / leg as middle)
          var grid = { cells: {}, lens: {}, nospot: {}, max: 0, ft: 0 };
          DA.filterDeliveries(balls, fl, aopts).forEach(function (e) {
            var len = DA.lengthOf(e, aopts);
            if (!len) return;
            if (len === 'fulltoss') { grid.ft++; return; }
            grid.lens[len] = (grid.lens[len] || 0) + 1;
            var ln = DA.lineOf(e), q = ln ? (PMOD.QUICK_LINE_OF[ln] || ln) : null;
            if (!q) { grid.nospot[len] = (grid.nospot[len] || 0) + 1; return; }
            var key = len + '|' + q;
            grid.cells[key] = (grid.cells[key] || 0) + 1;
            if (grid.cells[key] > grid.max) grid.max = grid.cells[key];
          });
          s.grid = grid;
          w.an = s;
        });
        var all = DA.summarise(iballs, {}, { kindOf: aopts.kindOf, handOf: aopts.handOf, rows: true });
        analysis = { total: all.total, analysed: all.analysed, complete: all.complete, recorded: all.recorded, coverage: all.coverage, rows: all.rows };
      } catch (e) { analysis = null; bowling.forEach(function (w) { delete w.an; }); }
    }

    var ex = inn.extras || {};
    var extras = { b: num(ex.b), lb: num(ex.lb), wd: num(ex.wd), nb: num(ex.nb), pen: num(ex.pen) };
    extras.total = extras.b + extras.lb + extras.wd + extras.nb + extras.pen;

    // Fall of wickets — the name comes from the wicket deliveries, in order.
    var wkBalls = iballs.filter(function (b) { return b.isWicket; });
    var prev = 0;
    var fow = (inn.fow || []).slice().sort(function (a, b) { return num(a.wkt) - num(b.wkt); }).map(function (f, i) {
      var wb = wkBalls[i];
      var row = { no: num(f.wkt) || i + 1, runs: num(f.runs), over: str(f.over), name: wb ? str(wb.dismissedPlayer || wb.striker) : '', partnership: num(f.runs) - prev };
      prev = num(f.runs);
      return row;
    });

    // Score after every over (the worm), wickets marked where they fell.
    // A delivery's over label is "over.ball" (8.6 = the 6th ball of the 9th
    // over), so each over closes at the score after its last delivery.
    var bpo = inp.ballsPerOver || 6;
    var perOver = {}, wkts = [], runsNow = 0;
    iballs.forEach(function (b) {
      var sa = str(b.scoreAfter).split('-');
      if (sa[0] !== '') runsNow = num(sa[0]);
      var p = str(b.over).split('.');
      var o = parseInt(p[0], 10) || 0, ball = parseInt(p[1], 10) || 0;
      perOver[o] = runsNow;
      if (b.isWicket) wkts.push({ x: o + ball / bpo, runs: runsNow });
    });
    var worm = [{ over: 0, runs: 0 }];
    Object.keys(perOver).map(Number).sort(function (a, b) { return a - b; }).forEach(function (o) { worm.push({ over: o + 1, runs: perOver[o] }); });
    if (iballs.length) {
      // an over still in progress ends where its last ball was
      var lp = str(iballs[iballs.length - 1].over).split('.');
      var lastBall = parseInt(lp[1], 10) || 0;
      if (lastBall > 0 && lastBall < bpo) worm[worm.length - 1].over = (parseInt(lp[0], 10) || 0) + lastBall / bpo;
    }

    // Partnerships — every spell two batters spent together, in order.
    var parts = [], cur = null, wk = 0;
    iballs.forEach(function (b) {
      if (b.ballType === 'PEN' || !b.striker || !b.nonStriker) return;
      var key = [lower(b.striker), lower(b.nonStriker)].sort().join('|');
      if (!cur || cur.key !== key) {
        if (cur) parts.push(cur);
        cur = { key: key, a: str(b.striker), b: str(b.nonStriker), runs: 0, balls: 0, wkt: wk + 1, unbroken: false };
      }
      cur.runs += num(b.runs);
      if (['Wd', 'WdW', 'Nb', 'NbW', 'OUT'].indexOf(b.ballType) < 0) cur.balls++;
      if (b.isWicket) wk++;
    });
    if (cur) { cur.unbroken = !iballs[iballs.length - 1].isWicket; parts.push(cur); }
    parts.forEach(function (p) { delete p.key; });

    var overs = str(inn.overs || '0.0');
    var legal = oversToBalls(overs, inp.ballsPerOver);
    var topBat = batting.slice().sort(function (a, b) { return b.runs - a.runs || a.balls - b.balls; })[0] || null;
    var topBowl = bowling.slice().sort(function (a, b) { return b.wickets - a.wickets || a.runs - b.runs; })[0] || null;
    return {
      no: inn.no, team: team, teamName: str(teamObj.name || ('Team ' + team)), teamShort: str(teamObj.short || teamObj.name || team),
      color: teamObj.color || '', label: (ORDINAL[inn.no - 1] || ('Innings ' + inn.no)) + ' Innings',
      runs: num(inn.runs), wickets: num(inn.wickets), overs: overs, declared: !!inn.declared,
      crr: fixed(rate(num(inn.runs), legal), 2), captain: str(teamObj.captain || ''),
      start: start, end: end, startText: clockText(start), endText: clockText(end),
      minutes: start && end ? Math.round((end - start) / 60000) : null,
      batting: batting, bowling: bowling, toBat: toBat, extras: extras, fow: fow, worm: worm, wormWickets: wkts, partnerships: parts,
      // whether this innings has a ball-by-ball record (an old match may not),
      // and the side's own wagon wheel for it (left-handers mirrored)
      ballData: iballs.length > 0, wheel: wagonOf(iballs, { team: team, dirs: anOn }), analysis: analysis,
      topBat: topBat && topBat.runs > 0 ? topBat.name : null,
      topBowl: topBowl && (topBowl.wickets > 0 || topBowl.ballsBowled > 0) ? topBowl.name : null
    };
  }

  function buildModel(inp) {
    inp = inp || {};
    var balls = (inp.balls || []).filter(isRegulation);
    var teams = { A: inp.teams && inp.teams.A || { name: 'Team A' }, B: inp.teams && inp.teams.B || { name: 'Team B' } };
    ['A', 'B'].forEach(function (k) {
      var t = teams[k];
      teams[k] = {
        key: k, name: str(t.name || ('Team ' + k)), short: str(t.short || t.name || k), color: t.color || '', logo: str(t.logo || ''),
        captain: str(t.captain || ''), keeper: str(t.keeper || ''),
        players: (t.players || []).filter(function (p) { return p && p.name; }).map(function (p) { return { name: str(p.name), role: p.role || '' }; })
      };
    });
    var innings = (inp.innings || []).map(function (inn, i) { return buildInnings(inp, inn, balls, i); });
    var times = balls.map(function (b) { return num(b.timestamp); }).filter(function (t) { return t > 0; });
    var first = times.length ? Math.min.apply(null, times) : null;
    var iso = /^\d{4}-\d{2}-\d{2}$/.test(inp.date || '') ? inp.date : (first ? isoOf(first) : isoOf(inp.generatedAt || Date.now()));
    var tossTeam = inp.toss && teams[inp.toss.team];
    var toss = tossTeam ? tossTeam.name + ' won the toss and chose to ' + ((inp.toss.decision === 'BOWL') ? 'field' : 'bat') : '';

    // Best performers across the match (a Test batter's two innings add up).
    var bat = {}, bowl = {}, field = {};
    innings.forEach(function (inn) {
      var oppKey = inn.team === 'A' ? 'B' : 'A';
      inn.batting.forEach(function (b) {
        var k = inn.team + '|' + lower(b.name);
        var e = bat[k] || (bat[k] = { name: b.name, team: inn.team, teamShort: teams[inn.team].short, runs: 0, balls: 0, fours: 0, sixes: 0, outs: 0 });
        e.runs += b.runs; e.balls += b.balls; e.fours += b.fours; e.sixes += b.sixes; if (b.out) e.outs++;
        if (b.out && b.fielder && /CAUGHT|RUN OUT|STUMPED/.test(b.howOut)) {
          var fk = oppKey + '|' + lower(b.fielder);
          field[fk] = (field[fk] || 0) + 1;
        }
      });
      inn.bowling.forEach(function (b) {
        var k = oppKey + '|' + lower(b.name);
        var e = bowl[k] || (bowl[k] = { name: b.name, team: oppKey, teamShort: teams[oppKey].short, balls: 0, maidens: 0, runs: 0, wickets: 0 });
        e.balls += b.ballsBowled; e.maidens += b.maidens; e.runs += b.runs; e.wickets += b.wickets;
      });
    });
    var batters = Object.keys(bat).map(function (k) { var e = bat[k]; e.sr = sr(e.runs, e.balls); return e; })
      .sort(function (a, b) { return b.runs - a.runs || a.balls - b.balls; });
    var bowlers = Object.keys(bowl).map(function (k) { var e = bowl[k]; e.overs = ballsToOvers(e.balls); e.econ = fixed(rate(e.runs, e.balls), 2); return e; })
      .filter(function (e) { return e.balls > 0 || e.wickets > 0; })
      .sort(function (a, b) { return b.wickets - a.wickets || a.runs - b.runs || b.balls - a.balls; });

    // Player of the match — runs, wickets and dismissals made, a nudge for the winners.
    var winner = inp.result && inp.result.winner;
    var cand = {};
    function cnd(team, name) { var k = team + '|' + lower(name); return cand[k] || (cand[k] = { name: name, team: team, pts: 0, bat: null, bowl: null, field: 0 }); }
    batters.forEach(function (b) { var c = cnd(b.team, b.name); c.bat = b; c.pts += b.runs + (b.balls >= 10 && b.runs * 100 / b.balls >= 150 ? 8 : 0); });
    bowlers.forEach(function (b) { var c = cnd(b.team, b.name); c.bowl = b; c.pts += b.wickets * 22 + b.maidens * 4; });
    Object.keys(field).forEach(function (k) { var c = cand[k]; if (c) { c.field = field[k]; c.pts += field[k] * 6; } });
    var star = Object.keys(cand).map(function (k) { var c = cand[k]; if (winner === c.team) c.pts *= 1.15; return c; })
      .sort(function (a, b) { return b.pts - a.pts || ((b.bat && b.bat.runs) || 0) - ((a.bat && a.bat.runs) || 0); })[0] || null;
    if (star && star.pts <= 0) star = null;
    if (star) star.teamName = teams[star.team].name;

    // Match in numbers, per batting side.
    var numbers = {};
    ['A', 'B'].forEach(function (k) {
      var mine = innings.filter(function (i) { return i.team === k; });
      var dots = 0, legal = 0;
      balls.forEach(function (b) {
        if (b.battingTeam !== k) return;
        var t = b.ballType;
        if (t === 'PEN' || t === 'OUT' || t === 'Wd' || t === 'WdW' || t === 'Nb' || t === 'NbW') return;
        legal++;
        if (!num(b.runs)) dots++;
      });
      numbers[k] = {
        runs: mine.reduce(function (s, i) { return s + i.runs; }, 0),
        fours: mine.reduce(function (s, i) { return s + i.batting.reduce(function (t, b) { return t + b.fours; }, 0); }, 0),
        sixes: mine.reduce(function (s, i) { return s + i.batting.reduce(function (t, b) { return t + b.sixes; }, 0); }, 0),
        extras: mine.reduce(function (s, i) { return s + i.extras.total; }, 0),
        dots: dots, dotPct: legal ? Math.round(dots * 100 / legal) : 0,
        // dot balls come from the deliveries: none recorded is "not known", not 0
        ballData: legal > 0
      };
    });

    // Wagon wheels: each team, and the match's top scorer.
    var anOn = !!(inp.pitchMap && inp.pitchMap.on);
    var wagon = { A: wagonOf(balls, { team: 'A', dirs: anOn }), B: wagonOf(balls, { team: 'B', dirs: anOn }) };
    var starBat = null;
    batters.some(function (b) {
      var w = wagonOf(balls, { team: b.team, batter: b.name, hand: (inp.hands || {})[b.name] === 'L' ? 'L' : 'R', dirs: anOn });
      if (w.mapped) { starBat = { name: b.name, team: b.team, teamName: teams[b.team].name, bat: b, hand: w.hand, wheel: w }; return true; }
      return false;
    });
    wagon.star = starBat;
    wagon.scoringShots = wagon.A.scoringShots + wagon.B.scoringShots;
    wagon.mapped = wagon.A.mapped + wagon.B.mapped;

    // Every player of both sides: the Playing XI in its order (and anyone else
    // who batted or bowled), each innings' batting and bowling, and what they
    // did in the field — from the cards, credited to the side that fielded.
    var players = { A: [], B: [] };
    var pIndex = {};
    function player(k, name) {
      var key = k + '|' + lower(name);
      if (!lower(name)) return null;
      if (!pIndex[key]) {
        pIndex[key] = { name: str(name), team: k, captain: sameName(teams[k].captain, name), keeper: sameName(teams[k].keeper, name),
          inXI: false, bat: [], bowl: [], field: { catches: 0, runOuts: 0, stumpings: 0 }, star: false };
        players[k].push(pIndex[key]);
      }
      return pIndex[key];
    }
    ['A', 'B'].forEach(function (k) { teams[k].players.forEach(function (p) { var e = player(k, p.name); if (e) e.inXI = true; }); });
    innings.forEach(function (inn) {
      var oppKey = inn.team === 'A' ? 'B' : 'A';
      inn.batting.forEach(function (b) {
        var e = player(inn.team, b.name);
        if (e) e.bat.push({ inn: inn.no, label: inn.label, runs: b.runs, balls: b.balls, fours: b.fours, sixes: b.sixes, sr: b.sr, out: b.out, status: b.status, howOut: b.howOut, mins: b.mins });
        if (!b.out) return;
        var who = b.howOut === 'CAUGHT & BOWLED' ? b.bowler : b.fielder;
        var f = who ? player(oppKey, who) : null;
        if (!f) return;
        if (/^CAUGHT/.test(b.howOut)) f.field.catches++;
        else if (b.howOut === 'RUN OUT') f.field.runOuts++;
        else if (b.howOut === 'STUMPED') f.field.stumpings++;
      });
      inn.bowling.forEach(function (w) {
        var e = player(oppKey, w.name);
        if (e) e.bowl.push({ inn: inn.no, label: inn.label, overs: w.overs, balls: w.ballsBowled, maidens: w.maidens, runs: w.runs, wickets: w.wickets, econ: w.econ, dots: w.dots });
      });
    });
    if (star) {
      var se = pIndex[star.team + '|' + lower(star.name)];
      if (se) se.star = true;
      // the star's own wheel for every innings they batted in
      star.innings = [];
      innings.forEach(function (inn) {
        if (inn.team !== star.team) return;
        inn.batting.forEach(function (b) { if (sameName(b.name, star.name)) star.innings.push({ inn: inn.no, label: inn.label, bat: b }); });
      });
      star.player = se || null;
    }

    return {
      generatedAt: inp.generatedAt || Date.now(),
      meta: {
        title: teams.A.name + ' vs ' + teams.B.name,
        tournament: str(inp.tournament || ''), matchTitle: str(inp.matchTitle || ''),
        date: iso, dateText: dateText(iso), dayPart: dayPart(first), start: first,
        venue: str(inp.venue || ''), format: str(inp.format || ''), oversLimit: inp.oversLimit || null,
        toss: toss, result: str(inp.result && inp.result.text || ''), winner: winner || null
      },
      teams: teams, innings: innings,
      best: { batters: batters.slice(0, 3), bowlers: bowlers.slice(0, 3) },
      star: star, numbers: numbers, wagon: wagon, players: players,
      // the bowlers' pitch maps: only when the match had the switch on
      pitch: { on: !!(inp.pitchMap && inp.pitchMap.on && pitchModule()) },
      // the ball-by-ball analysis: the same switch
      analysis: { on: !!(inp.pitchMap && inp.pitchMap.on && pitchModule() && analysisModule()) }
    };
  }

  /* ---------- the wagon wheel picture (canvas) ----------
     A dark card: the ground with mowing stripes, each region shaded by how
     many runs went there, every shot as a line from the bat (white 1-3s,
     gold fours, red sixes), the run total of each region on the field,
     fielding positions round the rope, and a legend with the off/leg split.
     Returns { dataUrl, width, height } in CSS pixels (drawn at 2x). */
  var WHEEL = { bg: '#0B1220', rim: '#123A1F', grassIn: '#5DB33A', grassOut: '#2F7D1E', heat: '250,204,21',
    run: 'rgba(255,255,255,0.8)', four: '#FACC15', six: '#FF4D6D', gold: '#E8B931', dim: 'rgba(226,232,240,0.72)' };
  function hexRgb(hex) {
    var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(str(hex).trim());
    if (!m) return null;
    var h = m[1].length === 3 ? m[1].replace(/./g, function (c) { return c + c; }) : m[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function drawWagonWheel(canvas, wheel, opts) {
    opts = opts || {};
    var S = opts.size || 440, LEG = 96, W = S, H = S + LEG, dpr = 2;
    canvas.width = W * dpr; canvas.height = H * dpr;
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var font = function (px, bold) { return (bold ? '700 ' : '500 ') + px + 'px "Segoe UI", -apple-system, Helvetica, Arial, sans-serif'; };
    var hand = wheel && wheel.hand === 'L' ? 'L' : 'R';
    var shots = (wheel && wheel.shots) || [];

    ctx.fillStyle = WHEEL.bg; roundRect(ctx, 0, 0, W, H, 18); ctx.fill();
    var cx = W / 2, cy = S / 2 + 6, R = S * 0.37, k = R / 100;
    var P = function (x, y) { return [cx + x * k, cy + y * k]; };
    var ang = function (deg) { return (deg - 90) * Math.PI / 180; }; // field degrees → canvas radians

    // ground
    ctx.fillStyle = WHEEL.rim; ctx.beginPath(); ctx.arc(cx, cy, R * 1.075, 0, Math.PI * 2); ctx.fill();
    var g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
    g.addColorStop(0, WHEEL.grassIn); g.addColorStop(1, WHEEL.grassOut);
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
    for (var s = 0; s < 16; s += 2) {
      ctx.fillStyle = 'rgba(255,255,255,0.045)';
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, ang(s * 22.5), ang((s + 1) * 22.5)); ctx.closePath(); ctx.fill();
    }
    // regions, shaded by runs
    var maxRuns = 0;
    ZONES.forEach(function (z) { var zr = wheel && wheel.zones && wheel.zones[z.id]; if (zr && zr.runs > maxRuns) maxRuns = zr.runs; });
    ZONES.forEach(function (z) {
      var zr = wheel && wheel.zones && wheel.zones[z.id], rg = zoneRange(z, hand);
      if (zr && zr.runs > 0 && maxRuns) {
        ctx.fillStyle = 'rgba(' + WHEEL.heat + ',' + (0.08 + 0.34 * zr.runs / maxRuns).toFixed(3) + ')';
        ctx.beginPath(); ctx.arc(cx, cy, R, ang(rg[0]), ang(rg[1])); ctx.arc(cx, cy, 18 * k, ang(rg[1]), ang(rg[0]), true); ctx.closePath(); ctx.fill();
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = 1;
      var a = polar(18, rg[0]), b = polar(100, rg[0]);
      ctx.beginPath(); ctx.moveTo(P(a[0], a[1])[0], P(a[0], a[1])[1]); ctx.lineTo(P(b[0], b[1])[0], P(b[0], b[1])[1]); ctx.stroke();
    });
    ctx.setLineDash([5, 4]); ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(cx, cy, R_IN * k, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
    // pitch
    ctx.fillStyle = '#D9BC86'; ctx.fillRect(cx - 4.2 * k, cy - 15 * k, 8.4 * k, 30 * k);
    ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(cx - 5.5 * k, cy - 11.5 * k); ctx.lineTo(cx + 5.5 * k, cy - 11.5 * k);
    ctx.moveTo(cx - 5.5 * k, cy + 11.5 * k); ctx.lineTo(cx + 5.5 * k, cy + 11.5 * k); ctx.stroke();

    // shots: singles first, sixes on top
    var b0 = P(BAT[0], BAT[1]);
    var order = shots.slice().sort(function (a, b) { return (a.six ? 2 : a.four ? 1 : 0) - (b.six ? 2 : b.four ? 1 : 0); });
    order.forEach(function (sh) {
      var e = P(sh.x, sh.y);
      ctx.strokeStyle = sh.six ? WHEEL.six : sh.four ? WHEEL.four : WHEEL.run;
      ctx.lineWidth = sh.six ? 2.6 : sh.four ? 2.2 : 1.3;
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(b0[0], b0[1]);
      if (sh.six) ctx.quadraticCurveTo((b0[0] + e[0]) / 2 + (e[1] - b0[1]) * 0.16, (b0[1] + e[1]) / 2 - (e[0] - b0[0]) * 0.16, e[0], e[1]);
      else ctx.lineTo(e[0], e[1]);
      ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle; ctx.beginPath(); ctx.arc(e[0], e[1], sh.six || sh.four ? 3 : 2.2, 0, Math.PI * 2); ctx.fill();
    });
    ctx.fillStyle = '#FFFFFF'; ctx.strokeStyle = '#16A34A'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(b0[0], b0[1], 3.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    // run total of each region, on the field
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ZONES.forEach(function (z) {
      var zr = wheel && wheel.zones && wheel.zones[z.id];
      var rg = zoneRange(z, hand), mid = (rg[0] + rg[1]) / 2;
      if (zr && zr.runs > 0) {
        var p = polar(76, mid), q = P(p[0], p[1]);
        var label = String(zr.runs);
        ctx.font = font(13, true);
        var tw = Math.max(26, ctx.measureText(label).width + 14);
        ctx.fillStyle = 'rgba(11,18,32,0.78)'; roundRect(ctx, q[0] - tw / 2, q[1] - 10, tw, 20, 10); ctx.fill();
        ctx.fillStyle = '#FFFFFF'; ctx.fillText(label, q[0], q[1] + 0.5);
      }
      // fielding position round the rope
      var o = polar(114, mid), t = P(o[0], o[1]);
      ctx.font = font(10, false); ctx.fillStyle = WHEEL.dim;
      ctx.fillText(z.name, t[0], t[1]);
    });
    ctx.font = font(9, true); ctx.fillStyle = WHEEL.gold;
    ctx.textAlign = 'left'; ctx.fillText(hand === 'L' ? 'LEG SIDE' : 'OFF SIDE', 14, 16);
    ctx.textAlign = 'right'; ctx.fillText(hand === 'L' ? 'OFF SIDE' : 'LEG SIDE', W - 14, 16);
    ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(226,232,240,0.5)';
    ctx.fillText(hand === 'L' ? 'LEFT-HANDED VIEW' : (opts.mirrored ? 'RIGHT-HANDED VIEW' : 'RIGHT-HANDED'), W / 2, 16);

    if (!shots.length) {
      ctx.fillStyle = 'rgba(11,18,32,0.82)'; roundRect(ctx, cx - 92, cy - 18, 184, 36, 18); ctx.fill();
      ctx.fillStyle = '#FFFFFF'; ctx.font = font(13, true); ctx.textAlign = 'center';
      ctx.fillText('No shots marked', cx, cy + 0.5);
    }

    // legend
    var y0 = S + 14;
    var ones = shots.filter(function (x) { return !x.four && !x.six; }).length;
    var items = [[WHEEL.run, '1s-3s', ones], [WHEEL.four, 'Fours', wheel ? wheel.fours : 0], [WHEEL.six, 'Sixes', wheel ? wheel.sixes : 0]];
    var colW = (W - 28) / 3;
    items.forEach(function (it, i) {
      var x = 14 + colW * i;
      ctx.fillStyle = 'rgba(255,255,255,0.06)'; roundRect(ctx, x + 2, y0, colW - 4, 30, 9); ctx.fill();
      ctx.fillStyle = it[0]; ctx.beginPath(); ctx.arc(x + 16, y0 + 15, 5, 0, Math.PI * 2); ctx.fill();
      ctx.textAlign = 'left'; ctx.font = font(11.5, false); ctx.fillStyle = WHEEL.dim; ctx.fillText(it[1], x + 27, y0 + 15.5);
      ctx.textAlign = 'right'; ctx.font = font(15, true); ctx.fillStyle = '#FFFFFF'; ctx.fillText(String(it[2]), x + colW - 12, y0 + 15.5);
    });
    var by = y0 + 44, bw = W - 28, off = wheel && wheel.runs ? wheel.offRuns / wheel.runs : 0.5;
    ctx.fillStyle = 'rgba(255,255,255,0.10)'; roundRect(ctx, 14, by, bw, 8, 4); ctx.fill();
    if (wheel && wheel.runs) {
      ctx.fillStyle = WHEEL.gold; roundRect(ctx, 14, by, Math.max(8, bw * off), 8, 4); ctx.fill();
      ctx.fillStyle = '#38BDF8'; roundRect(ctx, 14 + bw * off, by, Math.max(8, bw * (1 - off)), 8, 4); ctx.fill();
    }
    ctx.font = font(10.5, true); ctx.textAlign = 'left'; ctx.fillStyle = WHEEL.gold;
    ctx.fillText('OFF ' + (wheel ? wheel.offPct : 0) + '%', 14, by + 22);
    ctx.textAlign = 'right'; ctx.fillStyle = '#38BDF8';
    ctx.fillText((wheel ? wheel.legPct : 0) + '% LEG', W - 14, by + 22);
    ctx.textAlign = 'center'; ctx.font = font(10.5, false); ctx.fillStyle = WHEEL.dim;
    var cov = wheel ? (wheel.mapped + ' of ' + wheel.scoringShots + ' scoring shots placed · ' + wheel.runs + ' runs') : '';
    ctx.fillText(cov, W / 2, by + 22);
    return { dataUrl: canvas.toDataURL('image/png'), width: W, height: H };
  }

  /* ---------- the scorecard workbook (ExcelJS) ----------
     Sheet "Scorecard" follows the club's own paper scoresheet: per
     innings, batting (No, Batsmen, How out, Bowler, Runs, Balls, Mins, 4's,
     6's) beside bowling (No, Bowlers, Type, Over, Maiden, Runs, Wkt, NB,
     WB), the extras breakdown, totals, start/end time and the fall of
     wickets with partnerships. Sheet "Wagon Wheel" adds where the runs
     went: both teams and the top scorer, picture + region table. */
  var XC = { navy: 'FF0B1220', green: 'FF14532D', green2: 'FF1F6B3B', gold: 'FFB8862E', goldFill: 'FFFBF1DE',
    zebra: 'FFF5F7FA', white: 'FFFFFFFF', ink: 'FF111827', dim: 'FF6B7280', line: 'FFD9DEE5', soft: 'FFEFF6F1', red: 'FFB2554A' };
  var XF = 'Calibri';
  function argbOf(hex, fallback) {
    var c = hexRgb(hex);
    if (!c) return fallback;
    // too light to carry white text → fall back
    if ((c[0] * 299 + c[1] * 587 + c[2] * 114) / 1000 > 175) return fallback;
    return 'FF' + c.map(function (v) { return ('0' + v.toString(16)).slice(-2); }).join('').toUpperCase();
  }
  function xBorder(c) { var s = { style: 'thin', color: { argb: c || XC.line } }; return { top: s, left: s, bottom: s, right: s }; }
  function xFill(a) { return { type: 'pattern', pattern: 'solid', fgColor: { argb: a } }; }
  function xCell(ws, r, c, v, st) {
    var cell = ws.getCell(r, c);
    if (v !== undefined) cell.value = v;
    st = st || {};
    cell.font = { name: XF, size: st.size || 10.5, bold: !!st.bold, italic: !!st.italic, color: { argb: st.color || XC.ink } };
    if (st.fill) cell.fill = xFill(st.fill);
    cell.alignment = { horizontal: st.align || (typeof v === 'number' ? 'center' : 'left'), vertical: 'middle', wrapText: !!st.wrap, indent: st.indent || 0 };
    if (st.border !== false) cell.border = xBorder(st.borderColor);
    if (st.numFmt) cell.numFmt = st.numFmt;
    return cell;
  }
  function xMerge(ws, r1, c1, r2, c2, v, st) {
    if (r1 !== r2 || c1 !== c2) ws.mergeCells(r1, c1, r2, c2);
    var cell = xCell(ws, r1, c1, v, st);
    if (st && st.fill) for (var r = r1; r <= r2; r++) for (var c = c1; c <= c2; c++) { var x = ws.getCell(r, c); x.fill = xFill(st.fill); if (st.border !== false) x.border = xBorder(st.borderColor); }
    return cell;
  }
  function timeValue(ts) { if (!ts) return ''; var d = new Date(ts); return (d.getHours() * 60 + d.getMinutes()) / 1440; }
  function oversNumber(o) { var n = parseFloat(str(o)); return isFinite(n) ? n : 0; }

  function excelScorecardSheet(wb, m) {
    var ws = wb.addWorksheet('Scorecard', { properties: { tabColor: { argb: XC.green } }, views: [{ showGridLines: false }] });
    [6, 26, 17, 22, 11, 10, 8, 9, 10, 3, 5, 24, 8, 8, 9, 8, 7, 6, 6].forEach(function (w, i) { ws.getColumn(i + 1).width = w; });
    ws.pageSetup = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } };
    var A = m.teams.A, B = m.teams.B;
    // header — the match, the day, the ground
    xMerge(ws, 1, 1, 1, 19, (A.name + '  vs  ' + B.name).toUpperCase(), { size: 18, bold: true, color: XC.white, fill: XC.navy, align: 'center', border: false });
    ws.getRow(1).height = 34;
    var sub = [m.meta.tournament, m.meta.matchTitle].filter(Boolean).join('  ·  ') || 'MATCH SCORECARD';
    xMerge(ws, 2, 1, 2, 19, sub.toUpperCase(), { size: 12, bold: true, color: XC.white, fill: XC.green, align: 'center', border: false });
    ws.getRow(2).height = 22;
    var L = { bold: true, color: XC.dim, size: 9.5, fill: XC.zebra }, V = { bold: true, size: 11, fill: XC.white };
    xCell(ws, 3, 1, '', L); xCell(ws, 3, 2, 'DATE', L); xMerge(ws, 3, 3, 3, 4, m.meta.dateText || m.meta.date, V);
    xMerge(ws, 3, 5, 3, 6, 'MATCH', L); xMerge(ws, 3, 7, 3, 9, m.meta.dayPart ? m.meta.dayPart.toUpperCase() + ' MATCH' : '—', V);
    xMerge(ws, 3, 11, 3, 12, 'FORMAT', L); xMerge(ws, 3, 13, 3, 19, [m.meta.format, m.meta.oversLimit ? m.meta.oversLimit + ' overs' : ''].filter(Boolean).join(' · ') || '—', V);
    xCell(ws, 4, 1, '', L); xCell(ws, 4, 2, 'GROUND', L); xMerge(ws, 4, 3, 4, 9, m.meta.venue || '—', V);
    xMerge(ws, 4, 11, 4, 12, 'TOSS', L); xMerge(ws, 4, 13, 4, 19, m.meta.toss || '—', V);
    xCell(ws, 5, 1, '', { fill: XC.goldFill }); xCell(ws, 5, 2, 'RESULT', { bold: true, color: XC.gold, size: 9.5, fill: XC.goldFill });
    xMerge(ws, 5, 3, 5, 19, m.meta.result || 'Match in progress', { bold: true, size: 12, fill: XC.goldFill });
    [3, 4].forEach(function (r) { ws.getRow(r).height = 19; });
    ws.getRow(5).height = 22;

    var row = 7;
    m.innings.forEach(function (inn) {
      var teamFill = argbOf(inn.color, XC.green);
      // innings band: team, which innings, start and end time, the score
      xMerge(ws, row, 1, row, 3, inn.teamName.toUpperCase(), { bold: true, size: 13, color: XC.white, fill: teamFill, border: false, indent: 1 });
      xCell(ws, row, 4, inn.label.toUpperCase().replace(' INNINGS', ' INNING'), { bold: true, color: XC.white, fill: teamFill, border: false });
      xCell(ws, row, 5, 'Start Time', { bold: true, size: 9, color: XC.white, fill: teamFill, border: false, align: 'right' });
      xCell(ws, row, 6, inn.start ? timeValue(inn.start) : '—', { bold: true, color: XC.white, fill: teamFill, border: false, numFmt: 'h:mm AM/PM', align: 'center' });
      xCell(ws, row, 7, '', { fill: teamFill, border: false });
      xCell(ws, row, 8, 'End Time', { bold: true, size: 9, color: XC.white, fill: teamFill, border: false, align: 'right' });
      xCell(ws, row, 9, inn.end ? timeValue(inn.end) : '—', { bold: true, color: XC.white, fill: teamFill, border: false, numFmt: 'h:mm AM/PM', align: 'center' });
      var scoreText = inn.runs + '/' + inn.wickets + (inn.declared ? 'd' : '') + '  (' + inn.overs + ' Ov)   ·   CRR ' + inn.crr;
      xMerge(ws, row, 11, row, 19, scoreText, { bold: true, size: 13, color: XC.white, fill: teamFill, border: false, align: 'right', indent: 1 });
      ws.getRow(row).height = 26;
      row++;
      xMerge(ws, row, 1, row, 9, 'Batting Scorecard', { bold: true, color: XC.green, fill: XC.soft, border: false });
      xMerge(ws, row, 11, row, 19, 'Bowling Scorecard', { bold: true, color: XC.green, fill: XC.soft, border: false });
      row++;
      var H = { bold: true, color: XC.white, fill: XC.navy, align: 'center', size: 10, borderColor: XC.navy };
      ['No', 'Batsmen', 'How out', 'Bowler', 'Runs', 'Balls', 'Mins', "4's", "6's"].forEach(function (h, i) { xCell(ws, row, i + 1, h, H); });
      ['No', 'Bowlers', 'TYPE', 'OVER', 'MAIDEN', 'RUNS', 'WKT', 'NB', 'WB'].forEach(function (h, i) { xCell(ws, row, i + 11, h, H); });
      ws.getRow(row).height = 20;
      row++;
      var first = row;
      var nBat = inn.batting.length, nBowl = inn.bowling.length + 1;
      inn.batting.forEach(function (b, i) {
        var top = inn.topBat === b.name;
        var st = { fill: top ? XC.goldFill : (i % 2 ? XC.zebra : XC.white), bold: top };
        xCell(ws, first + i, 1, b.no, st);
        xCell(ws, first + i, 2, b.name.toUpperCase() + (b.captain ? ' (C)' : '') + (b.keeper ? ' (WK)' : ''), Object.assign({}, st, { bold: true }));
        xCell(ws, first + i, 3, b.howOut, Object.assign({}, st, { size: 9.5, color: b.out ? XC.ink : XC.green, bold: !b.out || top }));
        xCell(ws, first + i, 4, b.bowler ? b.bowler.toUpperCase() : (b.howOut === 'RUN OUT' && b.fielder ? '(' + b.fielder.toUpperCase() + ')' : ''), Object.assign({}, st, { size: 9.5 }));
        xCell(ws, first + i, 5, b.runs, Object.assign({}, st, { bold: true }));
        xCell(ws, first + i, 6, b.balls, st);
        xCell(ws, first + i, 7, b.mins == null ? '' : b.mins, st);
        xCell(ws, first + i, 8, b.fours, st);
        xCell(ws, first + i, 9, b.sixes, st);
      });
      // who has not batted — right under the batting table, for every innings
      // (both teams), like the PDF's "To bat:" line
      var tbRow = first + nBat;
      if (inn.toBat.length) {
        var tbText = inn.toBat.map(function (n) { return str(n).toUpperCase(); }).join(', ');
        xCell(ws, tbRow, 1, 'To bat:', { bold: true, size: 9.5, color: XC.dim, fill: XC.zebra });
        xMerge(ws, tbRow, 2, tbRow, 9, tbText, { size: 10, color: XC.ink, fill: XC.white, wrap: true, indent: 1 });
        ws.getRow(tbRow).height = Math.max(20, 15 * Math.ceil(tbText.length / 105));
      }
      inn.bowling.forEach(function (w, i) {
        var top = inn.topBowl === w.name;
        var st = { fill: top ? XC.goldFill : (i % 2 ? XC.zebra : XC.white), bold: top };
        xCell(ws, first + i, 11, w.no, st);
        xCell(ws, first + i, 12, w.name.toUpperCase() + (w.captain ? ' (C)' : ''), Object.assign({}, st, { bold: true }));
        xCell(ws, first + i, 13, w.type || '', st);
        xCell(ws, first + i, 14, oversNumber(w.overs), Object.assign({}, st, { numFmt: '0.0' }));
        xCell(ws, first + i, 15, w.maidens, st);
        xCell(ws, first + i, 16, w.runs, st);
        xCell(ws, first + i, 17, w.wickets, Object.assign({}, st, { bold: true }));
        xCell(ws, first + i, 18, w.nb, st);
        xCell(ws, first + i, 19, w.wd, st);
      });
      // byes, leg byes and penalty runs belong to no bowler
      var er = first + inn.bowling.length, other = inn.extras.b + inn.extras.lb + inn.extras.pen;
      var est = { italic: true, color: XC.dim, fill: XC.zebra, size: 9.5 };
      xCell(ws, er, 11, '', est); xCell(ws, er, 12, 'LB, B, R/O Etc', est); xCell(ws, er, 13, '', est); xCell(ws, er, 14, '', est); xCell(ws, er, 15, '', est);
      xCell(ws, er, 16, other, Object.assign({}, est, { italic: false, color: XC.ink })); xCell(ws, er, 17, '', est); xCell(ws, er, 18, '', est); xCell(ws, er, 19, '', est);
      var dataEnd = Math.max(first + nBat - 1 + (inn.toBat.length ? 1 : 0), first + nBowl - 1);
      var tr = first + nBowl;
      var T = { bold: true, fill: XC.goldFill, borderColor: XC.gold };
      var sumRow = function (col, result) { var L2 = String.fromCharCode(64 + col); return { formula: 'SUM(' + L2 + first + ':' + L2 + er + ')', result: result }; };
      xCell(ws, tr, 11, '', T); xCell(ws, tr, 12, 'TOTAL', T); xCell(ws, tr, 13, '', T);
      xCell(ws, tr, 14, oversNumber(inn.overs), Object.assign({}, T, { numFmt: '0.0' }));
      xCell(ws, tr, 15, sumRow(15, inn.bowling.reduce(function (s, w) { return s + w.maidens; }, 0)), T);
      xCell(ws, tr, 16, sumRow(16, inn.bowling.reduce(function (s, w) { return s + w.runs; }, 0) + other), T);
      xCell(ws, tr, 17, sumRow(17, inn.bowling.reduce(function (s, w) { return s + w.wickets; }, 0)), T);
      xCell(ws, tr, 18, sumRow(18, inn.bowling.reduce(function (s, w) { return s + w.nb; }, 0)), T);
      xCell(ws, tr, 19, sumRow(19, inn.bowling.reduce(function (s, w) { return s + w.wd; }, 0)), T);
      row = Math.max(dataEnd, tr) + 2;

      // extras + totals (the paper sheet's bottom-left block)
      var xr = row;
      var exList = [['B', inn.extras.b], ['LB', inn.extras.lb], ['Wd', inn.extras.wd], ['Nb', inn.extras.nb]];
      if (inn.extras.pen) exList.push(['Pen', inn.extras.pen]);
      exList.forEach(function (e, i) { xCell(ws, xr + i, 2, e[0] + ' - ' + e[1], { bold: true, fill: XC.zebra, color: XC.dim }); });
      var batSum = inn.batting.reduce(function (s, b) { return s + b.runs; }, 0);
      var tot = [['Extras', inn.extras.total], ['Total', { formula: 'SUM(E' + first + ':E' + (first + Math.max(nBat, 1) - 1) + ')+E' + xr, result: batSum + inn.extras.total }],
        ['Wickets', inn.wickets], ['Overs', oversNumber(inn.overs)], ['Total Min', inn.minutes == null ? '' : inn.minutes]];
      tot.forEach(function (t, i) {
        var hi = t[0] === 'Total';
        xCell(ws, xr + i, 4, t[0], { bold: true, fill: hi ? XC.goldFill : XC.zebra, borderColor: hi ? XC.gold : undefined });
        xCell(ws, xr + i, 5, t[1], { bold: true, fill: hi ? XC.goldFill : XC.white, borderColor: hi ? XC.gold : undefined, numFmt: t[0] === 'Overs' ? '0.0' : undefined, align: 'center' });
      });
      row = xr + Math.max(exList.length, tot.length) + 1;


      // fall of wickets
      xMerge(ws, row, 1, row, 5, 'FALL OF WICKET', { bold: true, color: XC.green, fill: XC.soft, border: false });
      row++;
      ['No', 'Runs', 'Over No', 'Name of Batsmen Out', 'Partnership'].forEach(function (h, i) { xCell(ws, row, i + 1, h, H); });
      row++;
      if (!inn.fow.length) { xMerge(ws, row, 1, row, 5, 'No wickets fell', { italic: true, color: XC.dim }); row++; }
      var bestP = Math.max.apply(null, inn.fow.map(function (f) { return f.partnership; }).concat([0]));
      inn.fow.forEach(function (f, i) {
        var st = { fill: f.partnership === bestP && bestP > 0 ? XC.goldFill : (i % 2 ? XC.zebra : XC.white) };
        xCell(ws, row, 1, f.no, st); xCell(ws, row, 2, f.runs, Object.assign({}, st, { bold: true }));
        xCell(ws, row, 3, oversNumber(f.over), Object.assign({}, st, { numFmt: '0.0' }));
        xCell(ws, row, 4, f.name.toUpperCase(), st); xCell(ws, row, 5, f.partnership, st);
        row++;
      });
      row += 3;
    });
    return ws;
  }

  function excelWagonSheet(wb, m, images) {
    var ws = wb.addWorksheet('Wagon Wheel', { properties: { tabColor: { argb: XC.gold } }, views: [{ showGridLines: false }] });
    for (var c = 1; c <= 19; c++) ws.getColumn(c).width = c === 10 ? 3 : 10.5;
    ws.pageSetup = { orientation: 'portrait', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
    xMerge(ws, 1, 1, 1, 19, 'WAGON WHEEL  ·  ' + m.teams.A.name.toUpperCase() + '  vs  ' + m.teams.B.name.toUpperCase(), { size: 16, bold: true, color: XC.white, fill: XC.navy, align: 'center', border: false });
    ws.getRow(1).height = 30;
    xMerge(ws, 2, 1, 2, 19, 'Where every run went  ·  gold = fours, red = sixes  ·  a team wheel shows left-handers mirrored into a right-hander’s view', { italic: true, color: XC.dim, align: 'center', border: false, fill: XC.zebra });
    var addImg = function (img, row, col, maxW) {
      if (!img || !img.dataUrl) return 0;
      var scale = Math.min(1, maxW / img.width);
      var id = wb.addImage({ base64: img.dataUrl.split(',')[1], extension: 'png' });
      ws.addImage(id, { tl: { col: col - 1, row: row - 1 }, ext: { width: img.width * scale, height: img.height * scale } });
      return Math.ceil(img.height * scale / 20) + 1;
    };
    var zoneTable = function (w, row, col, title, fill) {
      xMerge(ws, row, col, row, col + 5, title, { bold: true, color: XC.white, fill: fill, border: false, indent: 1 });
      row++;
      var H = { bold: true, color: XC.white, fill: XC.navy, align: 'center', size: 9.5, borderColor: XC.navy };
      ['Region', 'Runs', 'Shots', '4s', '6s', '% Runs'].forEach(function (h, i) { xCell(ws, row, col + i, h, H); });
      row++;
      var first = row;
      w.list.forEach(function (z, i) {
        var top = w.top && w.top.id === z.id;
        var st = { fill: top ? XC.goldFill : (i % 2 ? XC.zebra : XC.white), bold: top };
        xCell(ws, row, col, z.name, Object.assign({}, st, { bold: true }));
        xCell(ws, row, col + 1, z.runs, st); xCell(ws, row, col + 2, z.shots, st);
        xCell(ws, row, col + 3, z.fours, st); xCell(ws, row, col + 4, z.sixes, st);
        xCell(ws, row, col + 5, z.pct / 100, Object.assign({}, st, { numFmt: '0%' }));
        row++;
      });
      var colL = String.fromCharCode(64 + col + 1);
      ws.addConditionalFormatting({ ref: colL + first + ':' + colL + (row - 1), rules: [{ type: 'dataBar', gradient: false, cfvo: [{ type: 'num', value: 0 }, { type: 'max' }], color: { argb: 'FFE8B931' } }] });
      var T = { bold: true, fill: XC.goldFill, borderColor: XC.gold };
      xCell(ws, row, col, 'Off side', T); xCell(ws, row, col + 1, w.offRuns, T); xMerge(ws, row, col + 2, row, col + 5, w.offPct + '% of runs', T); row++;
      xCell(ws, row, col, 'Leg side', T); xCell(ws, row, col + 1, w.legRuns, T); xMerge(ws, row, col + 2, row, col + 5, w.legPct + '% of runs', T); row++;
      xMerge(ws, row, col, row, col + 5, w.mapped + ' of ' + w.scoringShots + ' scoring shots placed', { italic: true, color: XC.dim, border: false, size: 9 });
      return row + 1;
    };
    var fillA = argbOf(m.teams.A.color, XC.green), fillB = argbOf(m.teams.B.color, XC.green2);
    xMerge(ws, 4, 1, 4, 9, m.teams.A.name.toUpperCase() + '  ·  ' + m.wagon.A.runs + ' runs mapped', { bold: true, color: XC.white, fill: fillA, border: false, indent: 1 });
    xMerge(ws, 4, 11, 4, 19, m.teams.B.name.toUpperCase() + '  ·  ' + m.wagon.B.runs + ' runs mapped', { bold: true, color: XC.white, fill: fillB, border: false, indent: 1 });
    var h1 = addImg(images && images.A, 5, 2, 380), h2 = addImg(images && images.B, 5, 12, 380);
    var row = 5 + Math.max(h1, h2, 1) + 1;
    var endA = zoneTable(m.wagon.A, row, 2, m.teams.A.short.toUpperCase() + ' — RUNS BY REGION', fillA);
    var endB = zoneTable(m.wagon.B, row, 12, m.teams.B.short.toUpperCase() + ' — RUNS BY REGION', fillB);
    row = Math.max(endA, endB) + 2;
    var st = m.wagon.star;
    if (st) {
      var b = st.bat;
      xMerge(ws, row, 1, row, 19, 'TOP SCORER  ·  ' + st.name.toUpperCase() + ' (' + st.teamName + ')  ·  ' + b.runs + ' (' + b.balls + ')  ·  ' + b.fours + ' x 4, ' + b.sixes + ' x 6  ·  SR ' + b.sr + '  ·  ' + (st.hand === 'L' ? 'Left-handed' : 'Right-handed'),
        { bold: true, size: 12, color: XC.white, fill: XC.gold, border: false, indent: 1 });
      ws.getRow(row).height = 24;
      row++;
      var h3 = addImg(images && images.star, row + 1, 2, 380);
      zoneTable(st.wheel, row + 1, 12, st.name.toUpperCase() + ' — RUNS BY REGION', XC.gold);
      row += Math.max(h3, 14) + 2;
    } else {
      xMerge(ws, row, 1, row, 19, 'No wagon wheel shots were marked in this match — turn the wagon wheel on in Match Setup to capture where every run goes.', { italic: true, color: XC.dim, border: false });
    }
    return ws;
  }
  function buildExcel(ExcelJS, model, images) {
    var wb = new ExcelJS.Workbook();
    wb.creator = 'All Sports Live'; wb.created = new Date(model.generatedAt || Date.now());
    excelScorecardSheet(wb, model);
    excelWagonSheet(wb, model, images || {});
    return wb;
  }

  /* ---------- the PDF match report (jsPDF) ----------
     A4 portrait, white pages, one type scale (titles 20-22 pt, section
     headings 13-14 pt, headline numbers 16-20 pt, body 9-11 pt). Text is never
     shrunk to fit: a section that does not fit goes on to the next page, a
     table repeats its header there and never splits a row.
     Branding stays in the corners: the official logo small at the top left
     of every page, the brand name bottom left and "Page x of n" bottom right.
     Nothing is drawn over or behind a table, chart, wheel or pitch map.
     Cover    the match, both scores, result, toss, the match in numbers,
              player of the match, best batting and best bowling
     Innings overview: every innings' total, run rate, boundaries and extras,
              the run progression and runs per over
     Then, for every innings in order (all four of a Test):
              the batting scorecard, fall of wickets and partnerships; every
              batter's innings with their OWN wagon wheel (top regions,
              off / leg split, boundaries); the side's scoring areas (left-
              handers mirrored); the bowling figures, economy by bowler and,
              with the pitch map on, line & length by bowler and a page per
              bowler (profile, figures, pitch map, length and line tables,
              wickets); bowlers with no balls marked get a compact card
     Then     every player of both XIs (batting, bowling, fielding, DNB too),
              and the match records: player of the match (their wheel and
              figures), result, top scores, best bowling, best partnerships,
              match facts and the captains' signature block.
     A value the match never recorded is shown as "-", never as 0. Wheels,
     charts and pitch maps are drawn as vectors (sharp in print); the canvas
     wheels (drawWagonWheel) are for the Excel workbook. */
  // All Sports Live — the brand on every PDF page (160px, on the report's navy).
  var BRAND = { name: 'ALL SPORTS LIVE', logo: 'data:image/png;base64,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' };
  function pdfSafe(s) {
    return str(s).replace(/[\u2018\u2019\u02BC]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014\u2212]/g, '-')
      .replace(/\u2026/g, '...').replace(/\u2020\s*/g, '').replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
  }
  function buildPdf(JsPDF, m, images) {
    images = images || {};
    var doc = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
    // A4 portrait, 15 mm margins; the header ends at 18.5 mm, the footer starts at 284 mm
    var PW = 210, PH = 297, MX = 15, CW = PW - 2 * MX, TOP = 24, BOTTOM = PH - 19, GAP = 6;
    var C = {
      ink: [15, 23, 42], text: [30, 41, 59], dim: [100, 116, 139], faint: [148, 163, 184],
      line: [226, 232, 240], rule: [203, 213, 225], soft: [248, 250, 252], head: [241, 245, 249],
      white: [255, 255, 255], navy: [11, 18, 32], gold: [217, 164, 65], goldInk: [146, 100, 14], goldSoft: [253, 247, 233],
      win: [21, 128, 61], notout: [21, 128, 61], offBar: [217, 164, 65], offInk: [146, 100, 14], legBar: [56, 189, 248], legInk: [3, 105, 161],
      fourDot: [234, 179, 8], sixDot: [225, 29, 72], wkt: [220, 38, 38]
    };
    var fill = function (c) { doc.setFillColor(c[0], c[1], c[2]); };
    var draw = function (c) { doc.setDrawColor(c[0], c[1], c[2]); };
    var color = function (c) { doc.setTextColor(c[0], c[1], c[2]); };
    var font = function (size, bold) { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); };
    var fit = function (t, maxW) {
      if (doc.getTextWidth(t) <= maxW) return t;
      while (t.length > 1 && doc.getTextWidth(t + '...') > maxW) t = t.slice(0, -1);
      return t.replace(/\s+$/, '') + '...';
    };
    // text: x, y is the baseline; o = { size, bold, color, align, maxW (cut with "..."), angle (90 only) }
    var T = function (s, x, y, o) {
      o = o || {};
      font(o.size || 9, o.bold); color(o.color || C.text);
      var t = pdfSafe(s);
      if (o.maxW) t = fit(t, o.maxW);
      var tw = doc.getTextWidth(t);
      if (o.angle) {
        // jsPDF starts rotated text at the point given: centre it along the turned line itself
        doc.text(t, x, y + (o.align === 'center' ? tw / 2 : o.align === 'right' ? tw : 0), { angle: o.angle });
        return tw;
      }
      doc.text(t, x, y, { align: o.align || 'left' });
      return tw;
    };
    var width = function (s, size, bold) { font(size, bold); return doc.getTextWidth(pdfSafe(s)); };
    var wrap = function (s, size, bold, maxW) { font(size, bold); return doc.splitTextToSize(pdfSafe(s), maxW); };
    // a wrapped paragraph from its first baseline; the height it took
    var para = function (s, x, yy, maxW, o) {
      o = o || {};
      var size = o.size || 9, lh = size * 0.42, lines = wrap(s, size, o.bold, maxW);
      lines.forEach(function (ln, i) { T(ln, x, yy + i * lh, { size: size, bold: o.bold, color: o.color || C.text }); });
      return lines.length * lh;
    };
    var plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); };
    var ordN = function (n) { return n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'); };
    var mix = function (c, base, t) { return [0, 1, 2].map(function (i) { return Math.round(base[i] + (c[i] - base[i]) * t); }); };
    var poly = function (pts, style) {
      var segs = [];
      for (var i = 1; i < pts.length; i++) segs.push([pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]]);
      doc.lines(segs, pts[0][0], pts[0][1], [1, 1], style || 'F', true);
    };
    var teamRgb = function (k) {
      var c = hexRgb(m.teams[k] && m.teams[k].color);
      var fb = k === 'A' ? [37, 99, 235] : [220, 38, 38];
      if (!c) return fb;
      if ((c[0] * 299 + c[1] * 587 + c[2] * 114) / 1000 > 185) return fb; // too pale to read on white
      return c;
    };
    var cA = teamRgb('A'), cB = teamRgb('B');
    if (Math.abs(cA[0] - cB[0]) + Math.abs(cA[1] - cB[1]) + Math.abs(cA[2] - cB[2]) < 60) cB = C.gold; // two near-identical team colours
    var colOf = function (k) { return k === 'A' ? cA : cB; };
    var initials = function (t) {
      var s = str(t.short || '').trim();
      if (s && s.length <= 4) return s.toUpperCase();
      var w = str(t.name).trim().split(/\s+/).filter(Boolean);
      return (w.length > 1 ? w.slice(0, 3).map(function (x) { return x[0]; }).join('') : (w[0] || '?').slice(0, 3)).toUpperCase();
    };
    // a side's name where room is short: its short name, else its name
    var sideName = function (k) { var t = m.teams[k]; return t.short && t.short.length <= 14 ? t.short : t.name; };
    // a team's badge: its logo in a white disc ringed in the team colour
    // (images.logos[k], already cut to a circle), else its initials
    var avatar = function (k, x, y, r) {
      var lg = images.logos && images.logos[k];
      if (lg) {
        fill(colOf(k)); doc.circle(x, y, r + r * 0.12, 'F');
        fill(C.white); doc.circle(x, y, r, 'F');
        try { doc.addImage(lg, 'PNG', x - r, y - r, 2 * r, 2 * r, 'logo' + k, 'FAST'); return; } catch (e) { /* fall back to initials */ }
      }
      fill(colOf(k)); doc.circle(x, y, r, 'F');
      var ini = initials(m.teams[k]);
      T(ini, x, y + r * 0.3, { size: Math.max(6.4, r * (ini.length > 3 ? 1.25 : 1.6)), bold: true, color: C.white, align: 'center' });
    };
    // a small rounded label; x is its left edge (its right edge with o.right), yy its middle
    var pill = function (text, x, yy, o) {
      o = o || {};
      var size = o.size || 7, w = width(text, size, true) + 4, h = size * 0.42 + 1.8, left = o.right ? x - w : x;
      fill(o.bg || C.gold); doc.roundedRect(left, yy - h / 2, w, h, h / 2, h / 2, 'F');
      T(text, left + w / 2, yy + size * 0.127, { size: size, bold: true, color: o.fg || C.white, align: 'center' });
      return w;
    };
    var potm = function (x, yy, right) { return pill('PLAYER OF THE MATCH', x, yy, { right: right, bg: C.gold, fg: C.navy, size: 7 }); };
    var starKey = m.star ? m.star.team + '|' + lower(m.star.name) : '';
    var isStar = function (k, name) { return starKey === k + '|' + lower(name); };
    // a value the ball-by-ball record was needed for, and the record is not there: "-", never a made-up 0
    var known = function (w, key) { return w.known && w.known[key] === false ? '-' : w[key]; };
    var scoreOf = function (k) {
      var inns = m.innings.filter(function (i) { return i.team === k; });
      if (!inns.length) return { main: 'Yet to bat', overs: '' };
      return {
        main: inns.map(function (i) { return i.runs + (i.wickets < 10 ? '/' + i.wickets : '') + (i.declared ? 'd' : ''); }).join(' & '),
        overs: inns.map(function (i) { return i.overs + ' ov'; }).join(' & ')
      };
    };
    // a row of keys: a coloured dot or square, then its words; spread over the width given
    var keyRow = function (items, x, yy, w, o) {
      o = o || {};
      var size = o.size || 8, gapMin = 2.6, sw = function () { return items.reduce(function (s, it) { return s + 3.2 + width(it.label, size, it.bold); }, 0); };
      if (sw() + gapMin * (items.length - 1) > w) size = 7.2;
      var gap = items.length > 1 ? Math.max(gapMin, Math.min(6, (w - sw()) / (items.length - 1))) : 0, kx = x;
      items.forEach(function (it) {
        fill(it.c);
        if (it.square) doc.rect(kx, yy - 2.2, 2.2, 2.2, 'F'); else doc.circle(kx + 1.1, yy - 1.05, 1.1, 'F');
        kx += 3.2 + T(it.label, kx + 3.2, yy, { size: size, bold: it.bold, color: C.text }) + gap;
      });
    };

    /* ---- the page frame: the official logo, small, top left; the match on
       the right; a hairline. The footer (brand bottom left, page number
       bottom right) is added to every page at the end. Nothing is ever drawn
       behind or over the content. ---- */
    var hdrRight = [m.meta.title, m.meta.tournament, m.meta.dateText].filter(Boolean).join('  ·  ');
    // the logo is drawn whole: never stretched, never framed, never cropped
    var logoSrc = images.brandLogo || BRAND.logo, logoR = 1;
    var logoFmt = typeof logoSrc === 'string' && /^data:image\/png/i.test(logoSrc) ? 'PNG' : 'JPEG';
    try { var lp = doc.getImageProperties(logoSrc); if (lp && lp.width > 0 && lp.height > 0) logoR = lp.width / lp.height; } catch (e) { /* drawn square */ }
    var logo = function (x, yy, w, h) {
      var lw = Math.min(w, h * logoR), lh = lw / logoR;
      try { doc.addImage(logoSrc, logoFmt, x, yy + (h - lh) / 2, lw, lh, 'brand', 'FAST'); } catch (e) { /* no logo, still a report */ }
    };
    var frame = function () {
      logo(MX, 7, 13, 9);
      T(hdrRight, PW - MX, 12.8, { size: 7.5, color: C.dim, align: 'right', maxW: CW - 16 });
      draw(C.line); doc.setLineWidth(0.25); doc.line(MX, 18.5, PW - MX, 18.5);
    };
    var y = TOP, pages = 0, part = '', marks = [], ORIENT = 'p';
    var addPage = function () { if (pages) { if (ORIENT === 'l') doc.addPage('a4', 'l'); else doc.addPage(); } pages++; frame(); };
    // the appendix's wide tables go on landscape pages: the same frame, the same margins
    var landscape = function (on) {
      ORIENT = on ? 'l' : 'p';
      PW = on ? 297 : 210; PH = on ? 210 : 297; CW = PW - 2 * MX; BOTTOM = PH - 19;
    };
    // a new part of the report: a kicker and the part's title (20 pt). It starts on a
    // fresh page, or under a rule on this one when at least half of it is still empty
    // and its opening block (`lead` mm: say, a whole scorecard) fits there too, so a
    // short part never leaves a half-blank page behind it. lead === true: a fresh page.
    var newPart = function (title, kicker, mark, lead) {
      var yy;
      if (lead === true || !pages || BOTTOM - y < Math.max(lead || 0, (BOTTOM - TOP) / 2)) { addPage(); yy = TOP + 5; }
      else { draw(C.rule); doc.setLineWidth(0.4); doc.line(MX, y + 3, PW - MX, y + 3); yy = y + 12; }
      part = title;
      if (kicker) { T(kicker.toUpperCase(), MX, yy, { size: 8.5, bold: true, color: C.goldInk, maxW: CW }); yy += 8.6; }
      var lines = wrap(title, 20, true, CW).slice(0, 2);
      lines.forEach(function (ln, i) { T(ln, MX, yy + i * 8.2, { size: 20, bold: true, color: C.ink }); });
      yy += (lines.length - 1) * 8.2;
      fill(C.gold); doc.rect(MX, yy + 3, 14, 0.9, 'F');
      y = yy + 10;
      marks.push({ title: mark || title, page: pages, kids: [] });
    };
    // the same part on the next page: a smaller running title
    var contPage = function (sub, right) {
      addPage();
      T(part + (sub ? '  ·  ' + sub : ''), MX, TOP + 5.5, { size: 11, bold: true, color: C.dim, maxW: CW - 34 });
      T(right || 'continued', PW - MX, TOP + 5.5, { size: 8.5, color: C.faint, align: 'right' });
      y = TOP + 12;
    };
    var ensure = function (h) { if (y + h > BOTTOM) { contPage(); return true; } return false; };
    // a section heading (14 pt), kept with at least `keep` mm of what follows
    var h2 = function (text, c, note, keep) {
      ensure(12 + (keep || 22));
      T(text, MX, y + 5.4, { size: 14, bold: true, color: C.ink, maxW: note ? CW * 0.6 : CW });
      if (note) T(note, PW - MX, y + 5.4, { size: 8.5, color: C.dim, align: 'right', maxW: CW * 0.38 });
      draw(C.line); doc.setLineWidth(0.25); doc.line(MX, y + 8.4, PW - MX, y + 8.4);
      fill(c || C.gold); doc.rect(MX, y + 8, 12, 0.8, 'F');
      y += 13;
    };
    var cap = function (text, x, yy, c) { return T(String(text).toUpperCase(), x, yy, { size: 7.5, bold: true, color: c || C.dim }); };
    // a note in the flow: dim, wrapped, never tiny
    var note = function (text, size) {
      ensure(8);
      var h = para(text, MX, y + 3.2, CW, { size: size || 8.5, color: C.dim });
      y += h + 2.6;
    };

    /* ---- tables: a light header row (repeated on the next page when the
       table goes on), alternating rows, no row ever split, never one row
       alone on a new page. A cell is its text, or { t, bold, color, size,
       tag (a short label at the cell's right edge, inside it), mark (a
       colour square before the text), sub (a second, smaller line: the
       player's side), bar (0-1: a share drawn after the text) };
       columns { h, w, align, wrap (up to three lines), bold }; o.band(i):
       which rows are shaded, when not every other one. ---- */
    var table = function (cols, rows, o) {
      o = o || {};
      var x = o.x != null ? o.x : MX, size = o.size || 9, rh = o.rowH || 7, lh = size * 0.42, subSize = 7.5;
      var tw = cols.reduce(function (s, c) { return s + c.w; }, 0);
      var cellOf = function (cell) { return cell && typeof cell === 'object' ? cell : { t: cell }; };
      var room = function (col, cl) {
        return col.w - (col.align === 'right' || col.align === 'center' ? 2.6 : 4.4) - (cl.tag ? width(cl.tag, 7, true) + 2 : 0) - (cl.mark ? 3.4 : 0) - (cl.bar != null ? 13 : 0);
      };
      var linesOf = function (r) {
        return cols.map(function (col, j) {
          var cl = cellOf(r[j]), t = cl.t == null ? '' : String(cl.t);
          if (!col.wrap) return [t];
          return wrap(t, cl.size || size, cl.bold != null ? cl.bold : !!col.bold, room(col, cl)).slice(0, 3);
        });
      };
      var subOf = function (r) { return r.some(function (c) { return c && typeof c === 'object' && c.sub; }); };
      var heights = rows.map(function (r) {
        var n = Math.max.apply(null, linesOf(r).map(function (l) { return l.length; }).concat([1]));
        return Math.max(rh, n * lh + (subOf(r) ? subSize * 0.42 + 0.9 : 0) + 3.4);
      });
      var header = function () {
        fill(C.head); doc.rect(x, y, tw, 7, 'F');
        if (o.accent) { fill(o.accent); doc.rect(x, y, tw, 0.6, 'F'); }
        var cx = x;
        cols.forEach(function (col) {
          var ax = col.align === 'right' ? cx + col.w - 2.2 : col.align === 'center' ? cx + col.w / 2 : cx + 2.4;
          T(col.h, ax, y + 4.7, { size: 7.6, bold: true, color: C.dim, align: col.align || 'left', maxW: col.w - 2.4 });
          cx += col.w;
        });
        y += 7;
      };
      if (!o.noBreak) {
        var total = 7 + heights.reduce(function (s, h) { return s + h; }, 0);
        if (o.keep && y + total > BOTTOM && total <= BOTTOM - TOP - 30) contPage();
        else ensure(7 + (heights[0] || 0) + (heights[1] || 0));
      }
      header();
      rows.forEach(function (r, i) {
        var h = heights[i], lines = linesOf(r);
        // break before this row if it does not fit — or if it would leave the last row alone overleaf
        var widow = i === rows.length - 2 && i >= 2 && y + h <= BOTTOM && y + h + heights[i + 1] > BOTTOM;
        if (!o.noBreak && (y + h > BOTTOM || widow)) { contPage(); header(); }
        var hi = o.hi && o.hi.indexOf(i) >= 0;
        if (hi) { fill(C.goldSoft); doc.rect(x, y, tw, h, 'F'); fill(C.gold); doc.rect(x, y, 0.9, h, 'F'); }
        else if (o.band ? o.band(i) : i % 2 === 1) { fill(C.soft); doc.rect(x, y, tw, h, 'F'); }
        var cx = x;
        cols.forEach(function (col, j) {
          var cl = cellOf(r[j]), sz = cl.size || size, bold = cl.bold != null ? cl.bold : !!col.bold;
          var ax = col.align === 'right' ? cx + col.w - 2.2 : col.align === 'center' ? cx + col.w / 2 : cx + 2.4;
          var maxW = room(col, cl) + (cl.bar != null ? 13 : 0);
          if (cl.tag) T(cl.tag, cx + col.w - 2.2, y + h / 2 + 0.9, { size: 7, bold: true, color: cl.tagColor || C.dim, align: 'right' });
          if (cl.mark) { fill(cl.mark); doc.rect(ax, y + h / 2 - 1.2, 2.4, 2.4, 'F'); ax += 3.4; }
          var ls = lines[j], sub = cl.sub ? subSize * 0.42 + 0.9 : 0;
          var first = y + h / 2 - ((ls.length - 1) * lh + sub) / 2 + sz * 0.125;
          ls.forEach(function (ln, k) { T(ln, ax, first + k * lh, { size: sz, bold: bold, color: cl.color || C.text, align: col.align || 'left', maxW: cl.bar != null ? 10 : maxW }); });
          if (cl.sub) T(cl.sub, ax, first + (ls.length - 1) * lh + sub + 0.3, { size: subSize, bold: true, color: cl.subColor || C.dim, maxW: maxW });
          if (cl.bar != null) {
            var bx = cx + 13.4, bw = col.w - 13.4 - 2.2;
            fill(C.line); doc.rect(bx, y + h / 2 - 0.9, bw, 1.8, 'F');
            if (cl.bar > 0) { fill(cl.barColor || C.gold); doc.rect(bx, y + h / 2 - 0.9, Math.max(0.6, bw * Math.min(1, cl.bar)), 1.8, 'F'); }
          }
          cx += col.w;
        });
        draw(C.line); doc.setLineWidth(0.15); doc.line(x, y + h, x + tw, y + h);
        y += h;
      });
      return y;
    };
    // a row of numbers in light tiles: [label, value, colour?]
    var tiles = function (items, x, yy, w, h, o) {
      o = o || {};
      var gap = 2, tw = (w - gap * (items.length - 1)) / items.length, vs = o.valueSize || (h >= 13 ? 14 : 12);
      items.forEach(function (it, i) {
        var tx = x + i * (tw + gap);
        fill(C.soft); draw(C.line); doc.setLineWidth(0.2); doc.roundedRect(tx, yy, tw, h, 1.2, 1.2, 'FD');
        T(String(it[1]), tx + tw / 2, yy + h * 0.46 + vs * 0.12, { size: vs, bold: true, color: it[2] || C.ink, align: 'center', maxW: tw - 2 });
        T(String(it[0]).toUpperCase(), tx + tw / 2, yy + h - 2.2, { size: 7, bold: true, color: C.dim, align: 'center', maxW: tw - 1.5 });
      });
    };

    doc.setProperties({ title: pdfSafe(m.meta.title + ' - Match Report'), subject: pdfSafe([m.meta.tournament, m.meta.matchTitle].filter(Boolean).join(' - ')), author: 'All Sports Live', creator: 'All Sports Live' });

    /* ---- the wagon wheel, drawn as vectors (sharp in print, small file) ----
       The same field as the panel's picker: the ground, each region shaded
       by its runs, every shot from the bat (light 1-3s, gold fours, red
       sixes curving over the rope), the runs of each region on the field
       and the fielding positions round the boundary, set outside the rope.
       Only the shots the scorer placed — nothing is drawn without them.
       size is the box's height; o.w its width (room for the side names). */
    var WG = { rim: [18, 58, 31], grassIn: [93, 179, 58], grassOut: [47, 125, 30], grass: [62, 146, 42], heat: [250, 204, 21],
      six: [255, 77, 109], four: [250, 204, 21], run: [241, 245, 249], pitch: [217, 188, 134] };
    var arcPts = function (cx, cy, k, r, d0, d1, n) {
      var out = [];
      for (var i = 0; i <= n; i++) { var p = polar(r, d0 + (d1 - d0) * i / n); out.push([cx + p[0] * k, cy + p[1] * k]); }
      return out;
    };
    var wheel = function (w, x, yy, size, o) {
      o = o || {};
      var hand = w && w.hand === 'L' ? 'L' : 'R', shots = (w && w.shots) || [], bw = o.w || size;
      var cx = x + bw / 2, cy = yy + size / 2 + size * 0.015, R = size * 0.35, k = R / 100;
      var nameSize = o.nameSize || Math.max(6.6, size * 0.1), pillSize = Math.max(6.6, size * 0.115);
      fill(WG.rim); doc.circle(cx, cy, R * 1.07, 'F');
      for (var i = 0; i < 6; i++) { fill(mix(WG.grassIn, WG.grassOut, i / 5)); doc.circle(cx, cy, R * (1 - i * 0.16), 'F'); }
      var maxRuns = 0;
      ZONES.forEach(function (z) { var zr = w && w.zones && w.zones[z.id]; if (zr && zr.runs > maxRuns) maxRuns = zr.runs; });
      ZONES.forEach(function (z) {
        var zr = w && w.zones && w.zones[z.id], rg = zoneRange(z, hand);
        if (!zr || !zr.runs || !maxRuns) return;
        fill(mix(WG.heat, WG.grass, 0.1 + 0.38 * zr.runs / maxRuns));
        poly(arcPts(cx, cy, k, 99, rg[0], rg[1], 16).concat(arcPts(cx, cy, k, 18, rg[1], rg[0], 4)));
      });
      draw(mix([255, 255, 255], WG.grass, 0.45)); doc.setLineWidth(0.15);
      ZONES.forEach(function (z) {
        var d = zoneRange(z, hand)[0], a = polar(18, d), b = polar(100, d);
        doc.line(cx + a[0] * k, cy + a[1] * k, cx + b[0] * k, cy + b[1] * k);
      });
      doc.setLineDashPattern([0.9, 0.8], 0); draw(mix([255, 255, 255], WG.grass, 0.7)); doc.setLineWidth(0.22);
      doc.circle(cx, cy, R_IN * k, 'S'); doc.setLineDashPattern([], 0);
      draw([255, 255, 255]); doc.setLineWidth(0.5); doc.circle(cx, cy, R, 'S');
      fill(WG.pitch); doc.rect(cx - 4.2 * k, cy - 15 * k, 8.4 * k, 30 * k, 'F');
      draw([255, 255, 255]); doc.setLineWidth(0.15);
      doc.line(cx - 5.5 * k, cy - 11.5 * k, cx + 5.5 * k, cy - 11.5 * k); doc.line(cx - 5.5 * k, cy + 11.5 * k, cx + 5.5 * k, cy + 11.5 * k);
      // shots: singles first, sixes on top
      var b0 = [cx + BAT[0] * k, cy + BAT[1] * k];
      shots.slice().sort(function (a, b) { return (a.six ? 2 : a.four ? 1 : 0) - (b.six ? 2 : b.four ? 1 : 0); }).forEach(function (sh) {
        var e = [cx + sh.x * k, cy + sh.y * k], c = sh.six ? WG.six : sh.four ? WG.four : WG.run;
        draw(c); doc.setLineWidth(sh.six ? 0.5 : sh.four ? 0.42 : 0.24); doc.setLineCap('round');
        if (sh.six) {
          var q = [(b0[0] + e[0]) / 2 + (e[1] - b0[1]) * 0.16, (b0[1] + e[1]) / 2 - (e[0] - b0[0]) * 0.16];
          var c1 = [b0[0] + 2 / 3 * (q[0] - b0[0]), b0[1] + 2 / 3 * (q[1] - b0[1])], c2 = [e[0] + 2 / 3 * (q[0] - e[0]), e[1] + 2 / 3 * (q[1] - e[1])];
          doc.lines([[c1[0] - b0[0], c1[1] - b0[1], c2[0] - b0[0], c2[1] - b0[1], e[0] - b0[0], e[1] - b0[1]]], b0[0], b0[1], [1, 1], 'S', false);
        } else doc.line(b0[0], b0[1], e[0], e[1]);
        fill(c); doc.circle(e[0], e[1], sh.six || sh.four ? 0.6 : 0.42, 'F');
      });
      doc.setLineCap('butt');
      fill([255, 255, 255]); draw([22, 163, 74]); doc.setLineWidth(0.25); doc.circle(b0[0], b0[1], 0.75, 'FD');
      // the runs of each region on the field; the positions outside the rope, set away from it
      ZONES.forEach(function (z) {
        var zr = w && w.zones && w.zones[z.id], rg = zoneRange(z, hand), mid = (rg[0] + rg[1]) / 2;
        if (zr && zr.runs > 0) {
          var p = polar(74, mid), px = cx + p[0] * k, py = cy + p[1] * k, t = String(zr.runs);
          var pw = Math.max(pillSize * 0.62, width(t, pillSize, true) + pillSize * 0.3), ph = pillSize * 0.5;
          fill(C.ink); doc.roundedRect(px - pw / 2, py - ph / 2, pw, ph, ph / 2, ph / 2, 'F');
          T(t, px, py + pillSize * 0.12, { size: pillSize, bold: true, color: C.white, align: 'center' });
        }
        var a = mid * Math.PI / 180, sn = Math.sin(a), cs = Math.cos(a), lp = polar(109, mid);
        var lx = cx + lp[0] * k, ly = cy + lp[1] * k;
        var al = sn > 0.3 ? 'left' : sn < -0.3 ? 'right' : 'center';
        var by = cs > 0.3 ? ly - 0.8 : cs < -0.3 ? ly + nameSize * 0.36 + 0.5 : ly + nameSize * 0.127;
        T(z.name, lx + (al === 'left' ? 0.9 : al === 'right' ? -0.9 : 0), by, { size: nameSize, color: C.dim, align: al });
      });
      T(hand === 'L' ? 'LEG SIDE' : 'OFF SIDE', x + 0.5, yy + size - 0.8, { size: 6.6, bold: true, color: C.faint });
      T(hand === 'L' ? 'OFF SIDE' : 'LEG SIDE', x + bw - 0.5, yy + size - 0.8, { size: 6.6, bold: true, color: C.faint, align: 'right' });
      if (o.view) T(o.view, cx, yy + 2.4, { size: 6.8, bold: true, color: C.faint, align: 'center' });
      if (!shots.length) {
        var msg = o.empty || 'No shot locations recorded', ms = Math.max(7, size * 0.11);
        var nw = width(msg, ms, true) + 5;
        fill(C.white); draw(C.line); doc.setLineWidth(0.2); doc.roundedRect(cx - nw / 2, cy - ms * 0.36, nw, ms * 0.72, ms * 0.36, ms * 0.36, 'FD');
        T(msg, cx, cy + ms * 0.13, { size: ms, bold: true, color: C.dim, align: 'center' });
      }
    };
    // runs by region, the biggest first, as bars
    // why a wheel has nothing to show: no runs, or the shots were not placed
    var emptyWhy = function (wh, why) { return why || (wh.mapped ? 'No runs placed' : 'Not recorded'); };
    var regionRows = function (wh, x, yy, w, n, c, why) {
      var list = wh.list.slice().sort(function (a, b) { return b.runs - a.runs || b.shots - a.shots; }).filter(function (z) { return z.runs > 0; }).slice(0, n);
      if (!list.length) { T(emptyWhy(wh, why), x, yy + 3.4, { size: 8.5, color: C.dim }); return yy + 5; }
      var mx = list[0].runs, nameW = 20, valW = 25, bw = Math.max(8, w - nameW - valW - 2);
      list.forEach(function (z, j) {
        var ry = yy + j * 4.4;
        T(z.name, x, ry + 3.3, { size: 8, bold: j === 0, color: C.text, maxW: nameW - 1 });
        fill(C.line); doc.rect(x + nameW, ry + 1.4, bw, 2.2, 'F');
        fill(j === 0 ? C.gold : c); doc.rect(x + nameW, ry + 1.4, Math.max(0.8, bw * z.runs / mx), 2.2, 'F');
        T(plural(z.runs, 'run') + ' · ' + z.pct + '%', x + w, ry + 3.3, { size: 8, bold: j === 0, color: j === 0 ? C.ink : C.dim, align: 'right' });
      });
      return yy + list.length * 4.4;
    };
    // off side v leg side, one split bar
    var sideSplit = function (wh, x, yy, w, why) {
      fill(C.line); doc.rect(x, yy, w, 2.6, 'F');
      if (!wh.runs) { T(emptyWhy(wh, why), x, yy + 6.6, { size: 8, color: C.dim }); return; }
      var off = wh.offRuns / wh.runs;
      if (off > 0) { fill(C.offBar); doc.rect(x, yy, w * off, 2.6, 'F'); }
      if (off < 1) { fill(C.legBar); doc.rect(x + w * off, yy, w * (1 - off), 2.6, 'F'); }
      T('Off ' + wh.offPct + '%', x, yy + 6.6, { size: 8, bold: true, color: C.offInk });
      T(wh.legPct + '% Leg', x + w, yy + 6.6, { size: 8, bold: true, color: C.legInk, align: 'right' });
    };
    // the shots drawn, by kind (the wheel's three line colours)
    var shotKey = function (wh, x, yy, w, long) {
      var ones = (wh.shots || []).filter(function (s) { return !s.four && !s.six; }).length;
      keyRow([{ label: (long ? '1s - 3s ' : '1-3s ') + ones, c: C.faint }, { label: (long ? 'Fours ' : '4s ') + wh.fours, c: C.fourDot }, { label: (long ? 'Sixes ' : '6s ') + wh.sixes, c: C.sixDot }], x, yy, w);
    };
    // what the batter faced, as one bar: dots, 1s, 2s, 3s, 4s, 6s
    var FACED = [['dots', 'Dots', [203, 213, 225]], ['ones', '1s', [148, 163, 184]], ['twos', '2s', [100, 116, 139]], ['threes', '3s', [51, 65, 85]], ['fours', '4s', [234, 179, 8]], ['sixes', '6s', [225, 29, 72]]];
    var facedBar = function (f, x, yy, w) {
      var tot = FACED.reduce(function (s, q) { return s + (f[q[0]] || 0); }, 0) + (f.other || 0);
      fill(C.line); doc.rect(x, yy, w, 3, 'F');
      var px = x;
      if (tot) FACED.forEach(function (q) { var v = f[q[0]] || 0; if (!v) return; var ww = w * v / tot; fill(q[2]); doc.rect(px, yy, ww, 3, 'F'); px += ww; });
      keyRow(FACED.map(function (q) { return { label: q[1] + ' ' + (f[q[0]] || 0), c: q[2], square: true, bold: q[0] === 'fours' || q[0] === 'sixes' }; }), x, yy + 7.2, w);
    };

    /* ---- charts: readable axes, gridlines, a legend beside them ---- */
    var niceStep = function (mx, n) {
      var steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
      for (var i = 0; i < steps.length; i++) if (mx / steps[i] <= n) return steps[i];
      return steps[steps.length - 1];
    };
    var seriesStyle = function (inn) {
      var mine = m.innings.filter(function (q) { return q.team === inn.team; });
      return { c: colOf(inn.team), dash: mine[0] !== inn, name: inn.teamShort + (mine.length > 1 ? ' (' + inn.label.split(' ')[0] + ')' : '') };
    };
    var legend = function (items, x, yy) {
      var lx = x;
      items.forEach(function (it) {
        if (it.dot) { fill(C.white); draw(it.c); doc.setLineWidth(0.45); doc.circle(lx + 1.2, yy - 1, 1, 'FD'); }
        else if (it.bar) { fill(it.c); doc.rect(lx, yy - 2.4, 2.6, 2.6, 'F'); }
        else {
          draw(it.c); doc.setLineWidth(0.8);
          if (it.dash) doc.setLineDashPattern([1.2, 0.9], 0);
          doc.line(lx, yy - 1.1, lx + 5, yy - 1.1); doc.setLineDashPattern([], 0);
        }
        lx += (it.dot || it.bar ? 3.6 : 6.4) + T(it.name, lx + (it.dot || it.bar ? 3.6 : 6.4), yy, { size: 8, bold: !it.dot, color: C.text }) + 5;
      });
    };
    var yAxis = function (gx, gy, gw, gh, maxY, stepY, title) {
      draw(C.line); doc.setLineWidth(0.15);
      for (var r = 0; r <= maxY + 1e-9; r += stepY) {
        var yy = gy + gh - r / maxY * gh;
        doc.line(gx, yy, gx + gw, yy);
        T(String(r), gx - 1.8, yy + 1, { size: 7.5, color: C.dim, align: 'right' });
      }
      draw(C.rule); doc.setLineWidth(0.3);
      doc.line(gx, gy, gx, gy + gh); doc.line(gx, gy + gh, gx + gw, gy + gh);
      T(title, gx - 9.4, gy + gh / 2, { size: 7.5, bold: true, color: C.dim, align: 'center', angle: 90 });
    };
    // the worm: runs after every over, a wicket as an open circle where it fell
    var wormChart = function (list, x, yy, w, h) {
      var gx = x + 12, gy = yy + 8, gw = w - 14, gh = h - 8 - 11;
      var maxR = 10, maxO = 1;
      list.forEach(function (i) { i.worm.forEach(function (p) { maxR = Math.max(maxR, p.runs); maxO = Math.max(maxO, p.over); }); });
      if (m.meta.oversLimit && m.meta.oversLimit < 200) maxO = Math.max(maxO, m.meta.oversLimit);
      var stepR = niceStep(maxR, 6), stepO = niceStep(maxO, 12);
      maxR = Math.ceil(maxR / stepR) * stepR; maxO = Math.ceil(maxO / stepO) * stepO;
      var X = function (o) { return gx + o / maxO * gw; }, Y = function (r) { return gy + gh - r / maxR * gh; };
      yAxis(gx, gy, gw, gh, maxR, stepR, 'RUNS');
      for (var o = 0; o <= maxO + 1e-9; o += stepO) T(String(o), X(o), gy + gh + 4.2, { size: 7.5, color: C.dim, align: 'center' });
      T('OVERS', gx + gw / 2, gy + gh + 8.8, { size: 7.5, bold: true, color: C.dim, align: 'center' });
      list.forEach(function (inn) {
        var s = seriesStyle(inn);
        draw(s.c); doc.setLineWidth(0.75);
        if (s.dash) doc.setLineDashPattern([1.2, 0.9], 0);
        for (var i = 1; i < inn.worm.length; i++) doc.line(X(inn.worm[i - 1].over), Y(inn.worm[i - 1].runs), X(inn.worm[i].over), Y(inn.worm[i].runs));
        doc.setLineDashPattern([], 0);
        inn.wormWickets.forEach(function (wk) { fill(C.white); draw(s.c); doc.setLineWidth(0.45); doc.circle(X(wk.x), Y(wk.runs), 1, 'FD'); });
      });
      legend(list.map(seriesStyle).map(function (s) { return { c: s.c, dash: s.dash, name: s.name }; }).concat([{ dot: true, c: C.dim, name: 'wicket' }]), gx, yy + 3.4);
    };
    // runs in each over (the worm's own overs): bars side by side, a wicket as a red dot over its over
    var overRuns = function (inn) {
      var w = inn.worm, out = [];
      for (var i = 1; i < w.length; i++) {
        if (Math.ceil(w[i].over - 1e-9) !== i) return null; // an over missing from the record: no bars rather than wrong ones
        out.push({ over: i, runs: w[i].runs - w[i - 1].runs, wkts: 0 });
      }
      inn.wormWickets.forEach(function (wk) { var n = Math.max(1, Math.ceil(wk.x - 1e-9)); if (out[n - 1]) out[n - 1].wkts++; });
      return out;
    };
    var manhattan = function (list, x, yy, w, h) {
      var series = list.map(function (inn) { return { inn: inn, s: seriesStyle(inn), bars: overRuns(inn) }; });
      var nO = Math.max.apply(null, series.map(function (s) { return s.bars.length; }).concat([1]));
      if (m.meta.oversLimit && m.meta.oversLimit < 200) nO = Math.max(nO, m.meta.oversLimit);
      var maxR = 6;
      series.forEach(function (s) { s.bars.forEach(function (b) { maxR = Math.max(maxR, b.runs); }); });
      var stepR = niceStep(maxR, 5); maxR = Math.ceil(maxR / stepR) * stepR;
      var gx = x + 12, gy = yy + 8, gw = w - 14, gh = h - 8 - 11, slot = gw / nO;
      var bw = Math.min(4.2, slot * 0.82 / series.length);
      var stepO = niceStep(nO, 25);
      var X = function (o) { return gx + (o - 0.5) * slot; };
      yAxis(gx, gy, gw, gh, maxR, stepR, 'RUNS IN THE OVER');
      for (var o = stepO === 1 ? 1 : stepO; o <= nO; o += stepO) T(String(o), X(o), gy + gh + 4.2, { size: 7.5, color: C.dim, align: 'center' });
      T('OVER', gx + gw / 2, gy + gh + 8.8, { size: 7.5, bold: true, color: C.dim, align: 'center' });
      series.forEach(function (s, j) {
        s.bars.forEach(function (b) {
          var bx = gx + (b.over - 1) * slot + (slot - bw * series.length) / 2 + j * bw, bh = b.runs / maxR * gh;
          fill(s.s.dash ? mix(s.s.c, C.white, 0.55) : s.s.c);
          if (bh > 0) doc.rect(bx, gy + gh - bh, bw * 0.92, bh, 'F');
          for (var k = 0; k < b.wkts; k++) { fill(C.wkt); doc.circle(bx + bw * 0.46, gy + gh - bh - 1.4 - k * 1.9, 0.75, 'F'); }
        });
      });
      legend(series.map(function (s) { return { bar: true, c: s.s.dash ? mix(s.s.c, C.white, 0.55) : s.s.c, name: s.s.name }; }).concat([{ bar: true, c: C.wkt, name: 'wicket in the over' }]), gx, yy + 3.4);
    };

    /* ---- a bowler's pitch map, drawn as vectors (sharp in print) ----
       The panel's own picture: the batting end at the top, the bowler
       running in from below, the length bands of the bowler's own pace or
       spin scale (named on the rail beside it), the stumps' line down the
       pitch. Every ball the scorer marked, where it pitched, in its
       outcome's colour — a wicket with a cross. A left-hander's ball is
       mirrored, so the off side is always on the left. A ball nobody marked
       is not drawn anywhere. */
    var PMOD = m.pitch && m.pitch.on ? pitchModule() : null;
    // switched on but never used (no ball marked, no bowler set up): the report reads as with it off
    if (PMOD && !m.innings.some(function (i) { return i.bowling.some(function (w) { return w.pitch && ((w.pitch.a && w.pitch.a.mapped) || w.pitch.text || w.pitch.profile || (w.an && w.an.recorded)); }); })) PMOD = null;
    var pitchOf = function (w) { return PMOD ? w.pitch : null; };
    var PC = { grass: [44, 122, 46], strip: [228, 204, 156], band: [214, 187, 133], edge: [190, 160, 104], crease: [255, 255, 255],
      lane: [246, 232, 200], ink: [92, 64, 26] };
    var PY0 = -0.9, PY1 = 14.2; // metres shown: just behind the stumps, to a bouncer's length
    var outRgb = function (id) { return hexRgb(PMOD.outcomeColor(id)) || [148, 163, 184]; };
    var metres = function (v) { return String(Math.round(v * 10) / 10); };
    var pitchVec = function (pm, x, yy, wdt, hgt, railW) {
      var P = PMOD, cx = x + wdt / 2, sy = hgt / (PY1 - PY0), rs = 7;
      var X = function (mx) { return cx + P.mapX(mx) / 104 * (wdt / 2); };
      var Y = function (my) { return yy + (Math.min(PY1, Math.max(PY0, my)) - PY0) * sy; };
      fill(PC.grass); doc.roundedRect(x, yy, wdt, hgt, 1.5, 1.5, 'F');
      var s0 = X(-1.525), s1 = X(1.525);
      fill(PC.strip); doc.rect(s0, yy, s1 - s0, hgt, 'F');
      var zones = P.LENGTHS[pm.kind === 'spin' ? 'spin' : 'pace'], TINT = P.ZONE_TINT || {};
      zones.forEach(function (z, i) {
        var a = Math.max(z.from, 0), b = Math.min(z.to, PY1);
        if (b <= a) return;
        var tint = hexRgb(TINT[z.id]);
        if (tint) { fill(mix(tint, PC.strip, 0.26)); doc.rect(s0, Y(a), s1 - s0, Y(b) - Y(a), 'F'); }
        else if (i % 2 === 1) { fill(PC.band); doc.rect(s0, Y(a), s1 - s0, Y(b) - Y(a), 'F'); }
        if (i > 0) { draw(tint ? C.white : PC.edge); doc.setLineWidth(tint ? 0.22 : 0.12); doc.line(s0, Y(a), s1, Y(a)); }
        if (railW) {
          var nm = pdfSafe(z.label.toUpperCase()), rows = width(nm, rs, true) <= railW - 3 ? [nm] : wrap(nm, rs, true, railW - 3).slice(0, 2);
          var ty = (Y(a) + Y(b)) / 2 - (rows.length - 1) * 1.4;
          fill(tint || (i % 2 === 1 ? PC.band : PC.strip)); doc.rect(x + wdt + 1.2, Y(a) + 0.25, 1, Math.max(0.5, Y(b) - Y(a) - 0.5), 'F');
          rows.forEach(function (t, j) { T(t, x + wdt + 3.2, ty - 0.5 + j * 2.8, { size: rs, bold: true, color: C.ink, maxW: railW - 3 }); });
          T(isFinite(z.to) ? metres(a) + '-' + metres(z.to) + ' m' : metres(a) + '+ m', x + wdt + 3.2, ty + 2.5 + (rows.length - 1) * 2.8, { size: 6.8, color: C.dim, maxW: railW - 3 });
        }
      });
      // the stumps' lane down the pitch, the wide guides
      draw(PC.lane); doc.setLineWidth(0.2); doc.setLineDashPattern([0.9, 0.9], 0);
      doc.line(X(-0.15), Y(1.22), X(-0.15), yy + hgt); doc.line(X(0.15), Y(1.22), X(0.15), yy + hgt);
      doc.setLineDashPattern([], 0);
      // the creases at the batting end, the stumps and their bails
      draw(PC.crease); doc.setLineWidth(0.38);
      doc.line(X(-P.GEOM.returnHalf), Y(0), X(P.GEOM.returnHalf), Y(0));
      doc.line(s0, Y(P.GEOM.popping), s1, Y(P.GEOM.popping));
      doc.line(X(-P.GEOM.returnHalf), yy, X(-P.GEOM.returnHalf), Y(P.GEOM.popping)); doc.line(X(P.GEOM.returnHalf), yy, X(P.GEOM.returnHalf), Y(P.GEOM.popping));
      doc.setLineWidth(0.28);
      doc.line(X(-P.GEOM.wideGuide), Y(P.GEOM.popping), X(-P.GEOM.wideGuide), Y(P.GEOM.popping + 0.9)); doc.line(X(P.GEOM.wideGuide), Y(P.GEOM.popping), X(P.GEOM.wideGuide), Y(P.GEOM.popping + 0.9));
      var st = P.GEOM.stumpsHalf - P.GEOM.stumpD / 2;
      draw([122, 90, 44]); doc.setLineWidth(0.25); doc.line(X(-st), Y(0), X(st), Y(0));
      [-st, 0, st].forEach(function (sx) { fill([255, 247, 230]); draw([122, 90, 44]); doc.setLineWidth(0.15); doc.circle(X(sx), Y(0), 0.6, 'FD'); });
      // every marked ball: dots underneath, wickets on top
      var order = { dot: 0, runs: 1, extra: 2, four: 3, six: 4, wicket: 5 };
      pm.a.markers.filter(function (mk) { return !mk.ft && mk.x != null; })
        .sort(function (p, q) { return (order[p.outcome] || 0) - (order[q.outcome] || 0); })
        .forEach(function (mk) {
          var px = Math.max(x + 1.6, Math.min(x + wdt - 1.6, X(mk.hand === 'L' ? -mk.x : mk.x))), py = Math.max(yy + 1.6, Math.min(yy + hgt - 1.6, Y(mk.y)));
          fill(outRgb(mk.outcome)); draw(C.white); doc.setLineWidth(0.25);
          if (mk.outcome === 'wicket') {
            doc.circle(px, py, 1.6, 'FD');
            doc.setLineWidth(0.4); doc.line(px - 0.7, py - 0.7, px + 0.7, py + 0.7); doc.line(px - 0.7, py + 0.7, px + 0.7, py - 0.7);
          } else doc.circle(px, py, mk.outcome === 'dot' ? 1 : 1.2, 'FD');
        });
      T('OFF SIDE', s0 + 1.2, yy + hgt - 1.8, { size: 6.4, bold: true, color: PC.ink });
      T('LEG SIDE', s1 - 1.2, yy + hgt - 1.8, { size: 6.4, bold: true, color: PC.ink, align: 'right' });
      // a full toss never pitched: counted at the batter's end of the rail, never drawn as a spot
      if (pm.a.fullTosses && railW) T('+' + plural(pm.a.fullTosses, 'FULL TOSS', 'FULL TOSSES'), x + wdt + 1.2, yy - 1.6, { size: 7, bold: true, color: C.ink, maxW: railW + 4 });
      if (!pm.a.pitched && !pm.a.fullTosses) {
        var nw = width('No balls marked', 7.5, true) + 5;
        fill(C.white); doc.roundedRect(cx - nw / 2, yy + hgt / 2 - 2.8, nw, 5.6, 2.8, 2.8, 'F');
        T('No balls marked', cx, yy + hgt / 2 + 0.9, { size: 7.5, bold: true, color: C.dim, align: 'center' });
      }
    };
    var overKey = function (o) { var p = str(o).split('.'); return (parseInt(p[0], 10) || 0) * 100 + (parseInt(p[1], 10) || 0); };
    // a zone table: the zone, its balls and share (with a bar), runs, wickets, economy
    var zoneTable = function (title, rows, x, w, c) {
      cap(title, x, y + 3.6, c);
      y += 5;
      var top = rows.reduce(function (mx, r) { return Math.max(mx, r.count); }, 0);
      table([{ h: 'Zone', w: w - 73 }, { h: 'Balls', w: 11, align: 'right' }, { h: 'Share', w: 26 }, { h: 'Runs', w: 12, align: 'right' }, { h: 'Wkts', w: 11, align: 'right' }, { h: 'Econ', w: 13, align: 'right' }],
        rows.map(function (r) {
          var has = r.count > 0, lead = has && r.count === top;
          return [{ t: r.label, bold: lead, color: has ? C.text : C.faint }, { t: has ? r.count : '-', bold: lead, color: has ? C.text : C.faint },
            { t: has ? r.pct + '%' : '-', color: has ? C.text : C.faint, bar: top ? r.count / top : 0, barColor: lead ? C.gold : c },
            { t: has ? r.runs : '-', color: has ? C.text : C.faint }, { t: has ? r.wickets : '-', bold: has && r.wickets > 0, color: has ? C.text : C.faint },
            { t: has && r.econ != null ? r.econ : '-', color: has ? C.text : C.faint }];
        }), { x: x, noBreak: true, rowH: 6.2, size: 9 });
    };

    /* ======================= PAGE 1 — THE MATCH AT A GLANCE ======================= */
    addPage();
    marks.push({ title: 'Match summary', page: 1, kids: [] });
    var yy0 = TOP + 5;
    if (m.meta.tournament) { T(m.meta.tournament.toUpperCase(), MX, yy0, { size: 9, bold: true, color: C.goldInk, maxW: CW }); yy0 += 9; } else yy0 += 4;
    var tl = wrap(m.meta.title, 22, true, CW).slice(0, 2);
    tl.forEach(function (ln, i) { T(ln, MX, yy0 + i * 9, { size: 22, bold: true, color: C.ink }); });
    yy0 += (tl.length - 1) * 9 + 7.4;
    var subLine = [m.meta.matchTitle, m.meta.format, m.meta.oversLimit ? m.meta.oversLimit + ' overs' : '', m.meta.dateText, m.meta.dayPart ? m.meta.dayPart + ' match' : ''].filter(Boolean).join('  ·  ');
    if (subLine) yy0 += para(subLine, MX, yy0, CW, { size: 10, color: C.text }) + 0.6;
    if (m.meta.venue) yy0 += para('Venue: ' + m.meta.venue, MX, yy0, CW, { size: 10, color: C.dim }) + 0.6;
    y = yy0 + 3;

    // the scoreboard: both sides, their badges and colours, the score on the right
    var sbH = 17;
    fill(C.white); draw(C.line); doc.setLineWidth(0.3); doc.roundedRect(MX, y, CW, sbH * 2, 1.5, 1.5, 'FD');
    ['A', 'B'].forEach(function (k, i) {
      var ry = y + i * sbH, sc = scoreOf(k), won = m.meta.winner === k;
      fill(colOf(k)); doc.rect(MX + 0.15, ry + (i ? 0.2 : 1.2), 1.6, sbH - 1.4, 'F');
      if (i) { draw(C.line); doc.setLineWidth(0.25); doc.line(MX + 2, ry, MX + CW - 2, ry); }
      avatar(k, MX + 11, ry + sbH / 2, 5.6);
      var nw = T(m.teams[k].name, MX + 20, ry + sbH / 2 + 1.7, { size: 13, bold: true, color: C.ink, maxW: 96 });
      if (won) pill('WON', MX + 20 + nw + 3, ry + sbH / 2, { bg: C.win, fg: C.white, size: 7 });
      T(sc.main, PW - MX - 4, ry + 9, { size: sc.main.length > 12 ? 15 : 20, bold: true, color: C.ink, align: 'right' });
      if (sc.overs) T('(' + sc.overs + ')', PW - MX - 4, ry + 14, { size: 8.5, color: C.dim, align: 'right' });
    });
    y += sbH * 2 + 6;

    // the result — a line, not a banner — and the toss
    fill(C.gold); doc.rect(MX, y, 1.2, 8.6, 'F');
    var rh = para(m.meta.result || 'Match in progress', MX + 4.5, y + 6.1, CW - 6, { size: 13, bold: true, color: C.ink });
    y += Math.max(8.6, rh + 2.4) + 3;
    if (m.meta.toss) {
      T('Toss', MX, y + 3.4, { size: 9.5, bold: true, color: C.dim });
      y += para(m.meta.toss, MX + 11, y + 3.4, CW - 11, { size: 10, color: C.text }) + 3;
    }
    y += 3;

    // the match in numbers: both sides on each card's own scale, bars from zero
    h2('Match in Numbers', null, '', 36);
    var lgX = PW - MX;
    ['B', 'A'].forEach(function (k) { var tw0 = width(initials(m.teams[k]), 8, true); T(initials(m.teams[k]), lgX, y - 7.6, { size: 8, bold: true, color: C.text, align: 'right' }); fill(colOf(k)); doc.rect(lgX - tw0 - 4, y - 10, 2.6, 2.6, 'F'); lgX -= tw0 + 9; });
    var NUM = [['Runs', 'runs'], ['Fours', 'fours'], ['Sixes', 'sixes'], ['Extras', 'extras'], ['Dot balls', 'dots', true], ['Dot-ball %', 'dotPct', true, '%']];
    var nw0 = (CW - 5 * 3) / 6, nh = 34;
    NUM.forEach(function (q, i) {
      var x = MX + i * (nw0 + 3), vals = { A: m.numbers.A[q[1]] || 0, B: m.numbers.B[q[1]] || 0 };
      var ok = { A: !q[2] || m.numbers.A.ballData !== false, B: !q[2] || m.numbers.B.ballData !== false };
      var mx = Math.max(ok.A ? vals.A : 0, ok.B ? vals.B : 0);
      fill(C.soft); draw(C.line); doc.setLineWidth(0.2); doc.roundedRect(x, y, nw0, nh, 1.2, 1.2, 'FD');
      T(q[0].toUpperCase(), x + 3, y + 5.6, { size: 7.5, bold: true, color: C.dim, maxW: nw0 - 6 });
      ['A', 'B'].forEach(function (k, j) {
        var ry = y + 9 + j * 12;
        T(initials(m.teams[k]), x + 3, ry + 4.8, { size: 7.5, bold: true, color: colOf(k) });
        T(ok[k] ? vals[k] + (q[3] || '') : '-', x + nw0 - 3, ry + 5.6, { size: 16, bold: true, color: C.ink, align: 'right' });
        fill(C.line); doc.rect(x + 3, ry + 7.4, nw0 - 6, 2, 'F');
        if (ok[k] && mx > 0 && vals[k] > 0) { fill(colOf(k)); doc.rect(x + 3, ry + 7.4, (nw0 - 6) * vals[k] / mx, 2, 'F'); }
      });
    });
    y += nh + 2;
    note('Each card compares the two sides on its own scale, from zero. Dot balls: legal deliveries with no run' + (m.numbers.A.ballData === false || m.numbers.B.ballData === false ? '; "-" = not recorded (no ball-by-ball record).' : '.'), 8);
    y += 2;

    // player of the match: who, their side, their real figures (no photo is kept: none is drawn)
    var star = m.star;
    if (star) {
      ensure(38);
      var ph = 32;
      fill(C.goldSoft); doc.roundedRect(MX, y, CW, ph, 1.5, 1.5, 'F');
      fill(C.gold); doc.rect(MX, y, 1.4, ph, 'F');
      avatar(star.team, MX + 12.5, y + ph / 2, 7);
      T('PLAYER OF THE MATCH', MX + 24, y + 9.4, { size: 8, bold: true, color: C.goldInk });
      T(star.name, MX + 24, y + 18.4, { size: 18, bold: true, color: C.ink, maxW: 72 });
      T(star.teamName, MX + 24, y + 25, { size: 9.5, color: C.dim, maxW: 72 });
      var figs = [], sb = star.bat, sw = star.bowl, sf = star.player && star.player.field;
      if (sb && (sb.runs || sb.balls)) figs.push([sb.runs + (sb.outs ? '' : '*') + ' (' + sb.balls + ')', '4s ' + sb.fours + '  ·  6s ' + sb.sixes + '  ·  SR ' + sb.sr]);
      if (sw && (sw.wickets || sw.balls)) figs.push([sw.wickets + '/' + sw.runs, sw.overs + ' ov  ·  Econ ' + sw.econ]);
      var fparts = sf ? [sf.catches ? plural(sf.catches, 'catch', 'catches') : '', sf.runOuts ? plural(sf.runOuts, 'run-out') : '', sf.stumpings ? plural(sf.stumpings, 'stumping') : ''].filter(Boolean) : [];
      if (fparts.length) figs.push([String(sf.catches + sf.runOuts + sf.stumpings), fparts.join(', ')]);
      else if (star.field) figs.push([String(star.field), 'dismissals in the field']);
      var fx = PW - MX - 4;
      figs.slice(0, 3).reverse().forEach(function (f, i, arr) {
        var fw = Math.max(width(f[0], 17, true), width(f[1], 8, false)) + 2;
        fx -= fw;
        T(f[0], fx + fw, y + 16, { size: 17, bold: true, color: C.ink, align: 'right' });
        T(f[1], fx + fw, y + 23, { size: 8, color: C.dim, align: 'right' });
        fx -= 6;
        if (i < arr.length - 1) { draw(C.rule); doc.setLineWidth(0.25); doc.line(fx + 3, y + 8, fx + 3, y + 24); }
      });
      y += ph + 7;
    }

    // the best of the match: batters and bowlers, side by side (each player's side under the name)
    var half = (CW - GAP) / 2;
    ensure(52);
    T('Best Batting', MX, y + 4.6, { size: 13, bold: true, color: C.ink });
    T('Best Bowling', MX + half + GAP, y + 4.6, { size: 13, bold: true, color: C.ink });
    y += 8;
    var yTop = y;
    table([{ h: 'Batter', w: 37, bold: true }, { h: 'R', w: 11, align: 'right' }, { h: 'B', w: 9, align: 'right' }, { h: '4s', w: 8, align: 'right' }, { h: '6s', w: 8, align: 'right' }, { h: 'SR', w: 14, align: 'right' }],
      m.best.batters.map(function (b) { return [{ t: b.name, sub: sideName(b.team), subColor: colOf(b.team) }, { t: b.runs + (b.outs || !b.balls ? '' : '*'), bold: true }, b.balls, b.fours, b.sixes, b.sr]; }),
      { x: MX, noBreak: true, hi: m.best.batters.length ? [0] : [] });
    var yLeft = y;
    y = yTop;
    table([{ h: 'Bowler', w: 37, bold: true }, { h: 'O', w: 10, align: 'right' }, { h: 'M', w: 8, align: 'right' }, { h: 'R', w: 10, align: 'right' }, { h: 'W', w: 9, align: 'right' }, { h: 'Econ', w: 13, align: 'right' }],
      m.best.bowlers.map(function (b) { return [{ t: b.name, sub: sideName(b.team), subColor: colOf(b.team) }, b.overs, b.maidens, b.runs, { t: b.wickets, bold: true }, b.econ]; }),
      { x: MX + half + GAP, noBreak: true, hi: m.best.bowlers.length ? [0] : [] });
    if (!m.best.batters.length) T('No batting yet', MX + 2.4, yTop + 12, { size: 9, color: C.dim });
    if (!m.best.bowlers.length) T('No bowling yet', MX + half + GAP + 2.4, yTop + 12, { size: 9, color: C.dim });
    y = Math.max(yLeft, y, yTop + 14) + 4;

    /* ======================= INNINGS OVERVIEW ======================= */
    if (m.innings.length) {
      newPart('Innings Overview', 'Team & innings analysis', null, true);
      var anyLog = m.innings.some(function (i) { return i.ballData; });
      table([{ h: 'Innings', w: 25, wrap: true }, { h: 'Team', w: 45, wrap: true, bold: true }, { h: 'Score', w: 20, align: 'right' }, { h: 'Overs', w: 15, align: 'right' }, { h: 'RR', w: 14, align: 'right' },
        { h: '4s', w: 11, align: 'right' }, { h: '6s', w: 11, align: 'right' }, { h: 'Extras', w: 39, wrap: true }],
        m.innings.map(function (inn) {
          var ex = inn.extras;
          return [inn.label, { t: inn.teamName, mark: colOf(inn.team) }, { t: inn.runs + '/' + inn.wickets + (inn.declared ? 'd' : ''), bold: true }, inn.overs, inn.crr,
            inn.batting.reduce(function (s, b) { return s + b.fours; }, 0), inn.batting.reduce(function (s, b) { return s + b.sixes; }, 0),
            ex.total + ' (b ' + ex.b + ', lb ' + ex.lb + ', wd ' + ex.wd + ', nb ' + ex.nb + (ex.pen ? ', pen ' + ex.pen : '') + ')'];
        }), { hi: m.innings.map(function (inn, i) { return m.meta.winner === inn.team ? i : -1; }).filter(function (i) { return i >= 0; }) });
      y += 3;
      var wormList = m.innings.filter(function (i) { return i.worm.length > 1; });
      h2('Run Progression', null, 'Runs after every over', 70);
      if (wormList.length) { wormChart(wormList, MX, y, CW, 80); y += 82; }
      else note('The run progression needs the ball-by-ball record, which this match does not have.');
      if (anyLog && wormList.length < m.innings.length) note('Not drawn (no ball-by-ball record): ' + m.innings.filter(function (i) { return i.worm.length <= 1; }).map(function (i) { return i.teamShort + ' ' + i.label.toLowerCase(); }).join(', ') + '.');
      var manList = wormList.filter(function (i) { return overRuns(i); });
      var manOk = manList.length && m.innings.length <= 2 && Math.max.apply(null, manList.map(function (i) { return overRuns(i).length; })) <= 50;
      if (manOk) {
        h2('Runs per Over', null, 'Over by over', 64);
        manhattan(manList, MX, y, CW, 74); y += 76;
        if (manList.length < wormList.length) note('Over by over is left out for an innings whose record is missing an over: ' + wormList.filter(function (i) { return !overRuns(i); }).map(function (i) { return i.teamShort; }).join(', ') + '.');
      }
    }

    /* ======================= EACH INNINGS ======================= */
    var CARD_H = 57, WB = 64;
    var batCard = function (inn, b, x, yy, w) {
      var c = colOf(inn.team), star2 = isStar(inn.team, b.name);
      fill(C.white); draw(star2 ? C.gold : C.line); doc.setLineWidth(star2 ? 0.45 : 0.25); doc.roundedRect(x, yy, w, CARD_H, 1.5, 1.5, 'FD');
      fill(c); doc.rect(x, yy + 2, 1.2, CARD_H - 4, 'F');
      wheel(b.wheel, x + 2, yy + 0.5, 56, { w: WB, empty: !inn.ballData ? 'No ball-by-ball record' : !b.runs ? (b.balls ? 'No runs off the bat' : 'Did not face a ball') : 'Shot locations not recorded' });
      var rx = x + WB + 4, rw = w - WB - 8;
      var nm = b.name + (b.captain ? ' (c)' : '') + (b.keeper ? ' (wk)' : '');
      var tagW = star2 ? width('PLAYER OF THE MATCH', 7, true) + 7 : 0;
      var nw = T(nm, rx, yy + 7.2, { size: 13, bold: true, color: C.ink, maxW: rw - tagW - 12 });
      T(b.hand, rx + nw + 2, yy + 7.2, { size: 8, bold: true, color: C.dim });
      if (star2) potm(x + w - 3, yy + 6, true);
      T(b.status, rx, yy + 12.4, { size: 9, bold: !b.out, color: b.out ? C.dim : C.notout, maxW: rw });
      tiles([['Runs', b.runs + (b.out ? '' : '*'), c], ['Balls', b.balls], ['SR', b.sr], ['4s', b.fours], ['6s', b.sixes], ['Mins', b.mins == null ? '-' : b.mins]], rx, yy + 15, rw, 12);
      cap('Scoring breakdown', rx, yy + 31.6);
      if (b.faced.data) facedBar(b.faced, rx + 33, yy + 29.4, rw - 33);
      else T('Not recorded (no ball-by-ball record)', rx + 33, yy + 31.6, { size: 8.5, color: C.dim });
      cap('Top regions', rx, yy + 42);
      if (b.wheel.mapped && b.wheel.mapped < b.wheel.scoringShots) T(b.wheel.mapped + ' of ' + b.wheel.scoringShots + ' placed', rx + 64, yy + 42, { size: 7.5, color: C.dim, align: 'right' });
      var why = !inn.ballData ? 'Not recorded' : !b.runs ? (b.balls ? 'No runs off the bat' : 'Did not face a ball') : null;
      regionRows(b.wheel, rx, yy + 43.2, 64, 3, c, why);
      cap('Off / leg', rx + 70, yy + 42);
      sideSplit(b.wheel, rx + 70, yy + 43.8, rw - 70, why);
      if (b.wheel.mapped) shotKey(b.wheel, rx + 70, yy + 54.2, rw - 70);
    };
    // the side's wagon wheel for one innings (left-handers mirrored), with where its runs and boundaries went
    var scoringAreas = function (inn, c) {
      var tw = inn.wheel;
      if (!tw || !tw.mapped) return;
      var pct = tw.scoringShots ? Math.round(tw.mapped * 100 / tw.scoringShots) : 0;
      h2('Scoring Areas  ·  ' + inn.teamShort, c, tw.mapped + ' of ' + tw.scoringShots + ' scoring shots placed (' + pct + '%)', 98);
      note('Every batter\'s shots in one picture: a left-hander\'s shots are mirrored into a right-hander\'s view. Each batter\'s own wheel (above) is drawn from their own end.');
      var bw = 94, bh = 86, y0 = y;
      wheel(tw, MX, y, bh, { w: bw, view: 'RIGHT-HANDED VIEW', nameSize: 7.4 });
      var rx = MX + bw + 4, rw = CW - bw - 4;
      cap('Runs by region', rx, y + 3.4, c);
      y += 5;
      var list = tw.list.slice().sort(function (a, b) { return b.runs - a.runs || b.shots - a.shots; }), top = list[0] ? list[0].runs : 0;
      table([{ h: 'Region', w: 24 }, { h: 'Share of runs', w: 26 }, { h: 'Runs', w: 12, align: 'right' }, { h: '4s', w: 10, align: 'right' }, { h: '6s', w: rw - 72, align: 'right' }],
        list.map(function (z, i) {
          var has = z.runs > 0;
          return [{ t: z.name, bold: i === 0 && has, color: has ? C.text : C.faint }, { t: z.pct + '%', color: has ? C.text : C.faint, bar: top ? z.runs / top : 0, barColor: i === 0 ? C.gold : c },
            { t: z.runs, bold: i === 0 && has, color: has ? C.text : C.faint }, { t: z.fours, color: z.fours ? C.text : C.faint }, { t: z.sixes, color: z.sixes ? C.text : C.faint }];
        }), { x: rx, noBreak: true, rowH: 5.6, size: 8.5 });
      y += 4;
      cap('Off side v leg side', rx, y + 3.4, c);
      sideSplit(tw, rx, y + 5, rw);
      y += 15.5;
      shotKey(tw, rx, y, rw, true);
      y = Math.max(y + 3, y0 + bh + 3);
    };
    // the bowler's ten numbers
    var figureStrip = function (w, x, yy, wd, h) {
      tiles([['Overs', w.overs], ['Maidens', w.maidens], ['Runs', w.runs], ['Wkts', w.wickets], ['Econ', w.econ], ['Dots', known(w, 'dots')],
        ['4s', known(w, 'fours')], ['6s', known(w, 'sixes')], ['Wides', known(w, 'wd')], ['No balls', known(w, 'nb')]], x, yy, wd, h || 13, { valueSize: 13 });
    };
    var wicketsOf = function (w) {
      return w.pitch && w.pitch.a ? w.pitch.a.markers.filter(function (mk) { return mk.wicket; }).concat(w.pitch.a.unmapped.filter(function (mk) { return mk.wicket; }))
        .sort(function (p, q) { return overKey(p.over) - overKey(q.over); }) : null;
    };
    // a bowler on a page of their own: who and how they bowl, the figures, then where every marked ball pitched
    var bowlerFull = function (inn, w, idx, count) {
      var oppK = inn.team === 'A' ? 'B' : 'A', c = colOf(oppK), pm = w.pitch, a = pm.a, star2 = isStar(oppK, w.name);
      var wk = wicketsOf(w) || [], vic = {};
      w.victims.forEach(function (v) { vic[lower(v.name)] = v; });
      contPage('Bowler Analysis', 'Bowler ' + idx + ' of ' + count);
      if (marks.length) marks[marks.length - 1].kids.push({ title: w.name, page: pages });
      // who: the name, the side, the bowling profile; the figures on the right
      var nw = T(w.name + (w.captain ? ' (c)' : ''), MX, y + 7, { size: 16, bold: true, color: C.ink, maxW: CW - 80 });
      if (star2) potm(MX + nw + 3, y + 5.2);
      T(w.wickets + '/' + w.runs, PW - MX, y + 7.8, { size: 20, bold: true, color: C.ink, align: 'right' });
      T(w.overs + ' overs  ·  Econ ' + w.econ, PW - MX, y + 13.8, { size: 9.5, color: C.dim, align: 'right' });
      T(m.teams[oppK].name, MX, y + 13.4, { size: 9.5, color: C.dim, maxW: CW - 70 });
      T(pm.text || 'Bowling profile not recorded', MX, y + 19.6, { size: 10.5, bold: !!pm.text, color: pm.text ? C.text : C.dim, maxW: CW });
      if (pm.text) T(pm.vars.length ? 'Variations: ' + pm.vars.join(', ') : 'No variations recorded', MX, y + 24.8, { size: 9, color: C.dim, maxW: CW });
      y += 29;
      figureStrip(w, MX, y, CW);
      y += 17;
      // the line & length summary, and how much of the spell is marked
      var full = a.lengths.full ? a.lengths.full.pct : 0;
      T('Yorker ' + a.yorkerPct + '%   ·   Full ' + full + '%   ·   Good length ' + a.goodPct + '%   ·   Short ' + a.shortPct + '%', MX, y + 3.8, { size: 10, bold: true, color: C.ink });
      T(a.mapped + ' of ' + plural(a.total, 'ball') + ' marked (' + a.coverage + '%)', PW - MX, y + 3.8, { size: 9, bold: true, color: a.coverage >= 80 ? C.win : C.dim, align: 'right' });
      y += 9;
      // the pitch on the left, the length and line tables on the right
      var by = y, pw = 46, rail = 21, phh = Math.max(96, Math.min(122, 122 - Math.max(0, wk.length - 3) * 6.5));
      pitchVec(pm, MX, by + 4, pw, phh, rail);
      var ky = by + 4 + phh + 6;
      PMOD.OUTCOMES.forEach(function (o, i) {
        var kx = MX + (i % 2) * 33, kyy = ky + Math.floor(i / 2) * 4.8;
        fill(outRgb(o.id)); draw(C.white); doc.setLineWidth(0.2); doc.circle(kx + 1.3, kyy - 1.15, 1.25, 'FD');
        if (o.id === 'wicket') { draw(C.white); doc.setLineWidth(0.3); doc.line(kx + 0.75, kyy - 1.7, kx + 1.85, kyy - 0.6); doc.line(kx + 0.75, kyy - 0.6, kx + 1.85, kyy - 1.7); }
        T(o.label, kx + 3.6, kyy, { size: 8, color: C.text });
      });
      var tx = MX + pw + rail + 6, tw2 = CW - pw - rail - 6;
      var lenRows = PMOD.LENGTH_ORDER.map(function (id) {
        var z = a.lengths[id], zl = id === 'fulltoss' ? 'Full toss' : ((PMOD.lengthZone(id, pm.kind) || {}).label || z.label);
        return { label: zl, count: z.count, pct: z.pct, runs: z.runs, wickets: z.wickets, econ: z.econ };
      });
      var lineRows = PMOD.LINES.map(function (ln) { var z = a.lines[ln.id]; return { label: ln.label, count: z.count, pct: z.pct, runs: z.runs, wickets: z.wickets, econ: z.econ }; });
      y = by;
      zoneTable('Length  ·  ' + (pm.kind === 'spin' ? 'spin' : 'pace') + ' scale  ·  share of the marked balls', lenRows, tx, tw2, c);
      y += 3.5;
      zoneTable('Line  ·  share of the balls that pitched (a full toss has no line)', lineRows, tx, tw2, c);
      T('Econ: runs per 6 legal balls in that zone, shown from 6 legal balls.', tx, y + 4, { size: 7.5, color: C.dim });
      y = Math.max(y + 7, ky + 2 * 4.8 + 2) + 4;
      // the wickets that fell to this bowler's balls, and where each one pitched
      cap('Wickets', MX, y + 3.4, c);
      y += 5;
      if (!wk.length) { T('No wicket fell to this bowler\'s balls', MX, y + 4, { size: 9.5, color: C.dim }); y += 6; }
      wk.forEach(function (mk) {
        ensure(6);
        var v = vic[lower(mk.out)];
        var where = mk.ft ? 'Full toss' : mk.length ? ((PMOD.lengthZone(mk.length, mk.k) || {}).label || '') + (mk.line ? ', ' + ((PMOD.lineZone(mk.line) || {}).label || '').toLowerCase() : '') : 'Not marked';
        fill(mk.credited ? outRgb('wicket') : C.faint); doc.circle(MX + 1.3, y + 2.8, 1.2, 'F');
        T(mk.over, MX + 4, y + 4, { size: 9.5, bold: true, color: C.ink });
        T((mk.out || 'Batter') + (v ? '  ' + v.runs + ' (' + v.balls + ')' : '') + '  ·  ' + (mk.how ? mk.how.toLowerCase() : 'out') + (mk.credited ? '' : ' (not the bowler\'s)'), MX + 15, y + 4, { size: 9.5, color: C.text, maxW: CW * 0.56 });
        T(where, PW - MX, y + 4, { size: 9.5, bold: !!(mk.length || mk.ft), color: mk.length || mk.ft ? C.text : C.dim, align: 'right', maxW: CW * 0.36 });
        y += 6;
      });
    };
    /* ---- the ball-by-ball analysis of a bowler (Bowler Type & Pitch Map on) ----
       Only what the scorer recorded, ball by ball: over or around the wicket,
       the variations bowled (never the profile's list), what the batters
       did with them, the shots and where they went — on the analysis's own
       ground, separate from the pitch map and the wagon wheel — and where
       the balls pitched, length by line. Every share names what it is out
       of; every note names its sample, and none is made from under 6 balls. */
    var DAN = m.analysis && m.analysis.on ? analysisModule() : null;
    // a bowler's analysis pages need something from the workspace on at least one ball: a
    // pitch mark alone (an older match, or the pitch map without the analysis) is the pitch page's
    var hasAn = function (w) { return !!(DAN && w.an && w.an.recorded > 0); };
    // a shot on the analysis's ground is coloured as its ball is on the pitch map: one key for both maps
    var SPOT = {};
    ['dot', 'runs', 'four', 'six', 'wicket'].forEach(function (k) { SPOT[k] = (PMOD && hexRgb(PMOD.outcomeColor(k))) || [148, 163, 184]; });
    var spotRgb = function (sp) { return SPOT[DAN.spotOutcome(sp)]; };
    // one count of the analysis: balls, its share (with a bar), runs, wickets, economy
    var anTable = function (label, list, total, c, o) {
      o = o || {};
      var top = list.reduce(function (mx, r) { return Math.max(mx, r.st.n); }, 0);
      var cols = [{ h: label, w: CW - (o.econ ? 128 : 110), wrap: true }, { h: 'Balls', w: 18, align: 'right' }, { h: 'Share', w: 56 },
        { h: 'Runs', w: 18, align: 'right' }, { h: 'Wkts', w: 18, align: 'right' }];
      if (o.econ) cols.push({ h: 'Econ', w: 18, align: 'right' });
      table(cols, list.map(function (r) {
        var lead = r.st.n === top;
        var row = [{ t: r.label, bold: lead, color: r.dim ? C.dim : C.text }, { t: r.st.n, bold: lead }, { t: r.st.pct + '%', bar: top ? r.st.n / top : 0, barColor: lead ? C.gold : c },
          r.st.runs, { t: r.st.wickets, bold: r.st.wickets > 0 }];
        if (o.econ) row.push({ t: r.st.econ != null ? r.st.econ : '-', color: r.st.econ != null ? C.text : C.faint });
        return row;
      }), { accent: c, rowH: 6.4, size: 9, keep: true });
    };
    var anTableH = function (n) { return 7 + n * 7.2; };
    var noteH = function (text, size) { size = size || 8.5; return wrap(text, size, false, CW).length * size * 0.42 + 2.6; };
    // the analysis's own ground: the regions the scorer picks from, named round the rope,
    // every shot with a direction from the striker to where it went, coloured by what came of the ball
    var groundVec = function (spots, x, yy, bw, size, hand) {
      var G = DAN.GROUND, cx = x + bw / 2, cy = yy + size / 2 - 1.5, R = size * 0.32, k = R / G.rope;
      var P = function (px, py) { return [cx + px * k, cy + py * k]; };
      fill(WG.rim); doc.circle(cx, cy, R * 1.06, 'F');
      for (var i = 0; i < 6; i++) { fill(mix(WG.grassIn, WG.grassOut, i / 5)); doc.circle(cx, cy, R * (1 - i * 0.16), 'F'); }
      // the regions: a spoke from the striker at each boundary between two of them
      draw(mix([255, 255, 255], WG.grass, 0.45)); doc.setLineWidth(0.15);
      DAN.REGIONS.forEach(function (z) {
        var a = DAN.pointAt(z.from, 0.16, hand), b = DAN.pointAt(z.from, 1, hand), pa = P(a[0], a[1]), pb = P(b[0], b[1]);
        doc.line(pa[0], pa[1], pb[0], pb[1]);
      });
      doc.setLineDashPattern([0.9, 0.8], 0); draw(mix([255, 255, 255], WG.grass, 0.7)); doc.setLineWidth(0.22);
      doc.circle(cx, cy, G.ring * k, 'S'); doc.setLineDashPattern([], 0);
      draw([255, 255, 255]); doc.setLineWidth(0.5); doc.circle(cx, cy, R, 'S');
      fill(WG.pitch); doc.rect(cx - 0.042 * k, cy - 0.15 * k, 0.084 * k, 0.3 * k, 'F');
      // each region named outside the rope, at the middle of its arc
      DAN.REGIONS.forEach(function (z) {
        var mid = (z.from + z.to) / 2, b = DAN.pointAt(mid, 1, hand), len = Math.hypot(b[0], b[1]) || 1, ux = b[0] / len, uy = b[1] / len;
        var lx = cx + ux * (R * 1.06 + 1.6), ly = cy + uy * (R * 1.06 + 1.6);
        var al = ux > 0.28 ? 'left' : ux < -0.28 ? 'right' : 'center';
        T(z.label, lx, ly + (uy > 0.28 ? 2.4 : uy < -0.28 ? -0.4 : 1.1), { size: 7, bold: true, color: C.text, align: al });
      });
      // the shots: no-run strokes underneath, wickets on top
      var rank = function (sp) { return sp.wicket ? 4 : sp.six ? 3 : sp.four ? 2 : sp.bat ? 1 : 0; };
      var s0 = P(G.batX, G.batY);
      spots.slice().sort(function (p, q) { return rank(p) - rank(q); }).forEach(function (sp) {
        var sx = sp.hand !== hand ? -sp.x : sp.x, pt = P(sx, sp.y), cl = spotRgb(sp);
        draw(cl); doc.setLineWidth(sp.four || sp.six ? 0.45 : 0.32); doc.line(s0[0], s0[1], pt[0], pt[1]);
        fill(cl); draw(C.white); doc.setLineWidth(0.22); doc.circle(pt[0], pt[1], sp.wicket ? 1.3 : 1, 'FD');
      });
      fill([255, 247, 230]); draw([122, 90, 44]); doc.setLineWidth(0.15); doc.circle(s0[0], s0[1], 0.7, 'FD');
      var off = hand === 'L' ? 'LEG SIDE' : 'OFF SIDE', leg = hand === 'L' ? 'OFF SIDE' : 'LEG SIDE', sy = Math.min(yy + size - 1, cy + R * 1.06 + 9.5);
      T(off, x + 1, sy, { size: 7, bold: true, color: C.dim });
      T(leg, x + bw - 1, sy, { size: 7, bold: true, color: C.dim, align: 'right' });
      T(hand === 'L' ? 'LEFT-HANDED VIEW' : 'RIGHT-HANDED VIEW', cx, sy, { size: 7, bold: true, color: C.faint, align: 'center' });
      return sy;
    };
    var anLenLabel = function (id, kind) { if (id === 'fulltoss') return 'Full toss'; var z = PMOD.lengthZone(id, kind || 'pace'); return z ? z.label : id; };
    var anLineLabel = function (id) { var z = PMOD.lineZone(id); return z ? z.label : (PMOD.QUICK_LINE_LABEL[id] || id); };
    var lenGrid = function (s, kind, c) {
      var g = s.grid, QL = PMOD.QUICK_LINES;
      var lens = PMOD.LENGTH_ORDER.filter(function (id) { return id !== 'fulltoss' && g.lens[id]; });
      var anyNo = Object.keys(g.nospot).length > 0;
      var lw = 36, mws = [13, 13, 12, 13], nw = anyNo ? 13 : 0, cw2 = (CW - lw - nw - 51) / QL.length;
      var hh = 9.4, rh = 7.2, n = lens.length + (g.ft ? 1 : 0);
      ensure(hh + n * rh + 3);
      var x0 = MX, y0 = y, mx0 = x0 + lw + QL.length * cw2;
      var mxs = [0, 1, 2, 3].map(function (i) { return mx0 + nw + mws.slice(0, i).reduce(function (a, b) { return a + b; }, 0); });
      fill(C.head); doc.rect(x0, y0, CW, hh, 'F'); fill(c); doc.rect(x0, y0, CW, 0.6, 'F');
      var head = function (t, cx, w, al) {
        var ls = wrap(t, 7.4, true, w - 1.8).slice(0, 2);
        ls.forEach(function (ln, i) {
          T(ln, al === 'center' ? cx + w / 2 : al === 'right' ? cx + w - 2.2 : cx + 2.4, y0 + (ls.length === 1 ? 5.9 : 4.2 + i * 3.2), { size: 7.4, bold: true, color: C.dim, align: al });
        });
      };
      head('Length  ·  ' + kind + ' scale', x0, lw, 'left');
      QL.forEach(function (q, j) { head(PMOD.QUICK_LINE_LABEL[q], x0 + lw + j * cw2, cw2, 'center'); });
      if (anyNo) head('No spot', mx0, nw, 'center');
      ['Balls', 'Runs', 'Wkts', 'Econ'].forEach(function (t, i) { head(t, mxs[i], mws[i], 'right'); });
      var margins = function (ry, vals) {
        vals.forEach(function (v, i) { T(String(v), mxs[i] + mws[i] - 2.2, ry + rh / 2 + 1.2, { size: 9, bold: i === 0, color: v === '-' ? C.faint : C.text, align: 'right' }); });
      };
      lens.forEach(function (len, i) {
        var ry = y0 + hh + i * rh, st = s.lengths[len] || { runs: 0, wickets: 0, econ: null };
        if (i % 2 === 1) { fill(C.soft); doc.rect(x0, ry, CW, rh, 'F'); }
        fill(hexRgb(PMOD.ZONE_TINT[len]) || C.faint); doc.rect(x0 + 2.4, ry + rh / 2 - 1.2, 2.4, 2.4, 'F');
        T(anLenLabel(len, kind), x0 + 6.2, ry + rh / 2 + 1.2, { size: 9, bold: true, color: C.text, maxW: lw - 7 });
        QL.forEach(function (q, j) {
          var n2 = g.cells[len + '|' + q] || 0, cx = x0 + lw + j * cw2;
          if (!n2) return;
          var t = g.max ? n2 / g.max : 0;
          fill(mix([234, 88, 12], C.white, 0.16 + 0.68 * t)); doc.roundedRect(cx + 0.6, ry + 0.6, cw2 - 1.2, rh - 1.2, 0.8, 0.8, 'F');
          T(String(n2), cx + cw2 / 2, ry + rh / 2 + 1.2, { size: 9, bold: true, color: t > 0.55 ? C.white : C.ink, align: 'center' });
        });
        if (anyNo && g.nospot[len]) T(String(g.nospot[len]), mx0 + nw / 2, ry + rh / 2 + 1.2, { size: 9, color: C.dim, align: 'center' });
        margins(ry, [g.lens[len], st.runs, st.wickets, st.econ != null ? st.econ : '-']);
        draw(C.line); doc.setLineWidth(0.15); doc.line(x0, ry + rh, x0 + CW, ry + rh);
      });
      if (g.ft) {
        var ry = y0 + hh + lens.length * rh, fs = s.lengths.fulltoss || { runs: 0, wickets: 0, econ: null };
        if (lens.length % 2 === 1) { fill(C.soft); doc.rect(x0, ry, CW, rh, 'F'); }
        fill([191, 90, 242]); doc.rect(x0 + 2.4, ry + rh / 2 - 1.2, 2.4, 2.4, 'F');
        T('Full toss', x0 + 6.2, ry + rh / 2 + 1.2, { size: 9, bold: true, color: C.text });
        T('did not pitch - no line', x0 + lw + QL.length * cw2 / 2, ry + rh / 2 + 1.2, { size: 8.5, color: C.dim, align: 'center' });
        margins(ry, [g.ft, fs.runs, fs.wickets, fs.econ != null ? fs.econ : '-']);
        draw(C.line); doc.setLineWidth(0.15); doc.line(x0, ry + rh, x0 + CW, ry + rh);
      }
      y = y0 + hh + n * rh + 2;
    };
    var bowlerAnalysis = function (inn, w, idx, count) {
      var s = w.an, oppK = inn.team === 'A' ? 'B' : 'A', c = colOf(oppK), kind = w.pitch && w.pitch.kind === 'spin' ? 'spin' : 'pace';
      contPage('Bowler Analysis', 'Ball by ball  ·  Bowler ' + idx + ' of ' + count);
      if (marks.length) marks[marks.length - 1].kids.push({ title: w.name + ' - ball by ball', page: pages });
      // who, and how much of the spell was recorded
      T(w.name + (w.captain ? ' (c)' : ''), MX, y + 7, { size: 16, bold: true, color: C.ink, maxW: CW - 84 });
      T(w.pitch && w.pitch.text ? w.pitch.text : 'Bowling profile not recorded', MX, y + 13.4, { size: 9.5, color: C.dim, maxW: CW - 84 });
      T(s.analysed + ' of ' + plural(s.total, 'ball') + ' analysed (' + s.coverage + '%)', PW - MX, y + 7, { size: 11, bold: true, color: s.coverage >= 80 ? C.win : C.ink, align: 'right' });
      T(s.complete + ' complete  ·  ' + (s.analysed - s.complete) + ' in part', PW - MX, y + 13.4, { size: 9, color: C.dim, align: 'right' });
      y += 19;
      tiles([['Wides', known(w, 'wd')], ['No balls', known(w, 'nb')], ['Dots', s.all.legal ? s.all.dotPct + '%' : '-'], ['Boundaries', s.all.legal ? s.all.boundaryPct + '%' : '-'],
        ['Runs', s.all.runs], ['Wkts', s.all.wickets]], MX, y, CW, 12.5, { valueSize: 12 });
      y += 16;
      var econNote = 'Econ: runs per 6 legal balls, shown from 6 legal balls.';
      // how they came in
      var sides = DAN.SIDES.filter(function (x) { return s.sides[x.id].n; });
      var tids = Object.keys(s.tags).sort(function (a, b) { return s.tags[b].n - s.tags[a].n; });
      h2('Over or Around the Wicket', c, s.sideKnown ? 'Out of the ' + plural(s.sideKnown, 'ball') + ' with the side recorded' : '', s.sideKnown ? anTableH(sides.length) + (tids.length ? 0 : noteH(econNote)) + 1.5 : 8);
      if (!s.sideKnown) note('Not recorded for this spell.', 9);
      else {
        anTable('Approach', sides.map(function (x) { return { label: x.label, st: s.sides[x.id] }; }), s.sideKnown, c, { econ: true });
        if (!tids.length) note(econNote);
      }
      y += 2;
      // what they bowled: only what was recorded on a ball
      var tagSum = tids.reduce(function (n, id) { return n + s.tags[id].n; }, 0);
      var varNote = econNote + (tagSum > s.varKnown ? ' A ball can carry more than one variation (a swing and a slower ball, say), so the shares can add up to more than 100%.' : '');
      h2('Variations Bowled', c, s.varKnown ? 'Out of the ' + plural(s.varKnown, 'ball') + ' with one recorded' : '', tids.length ? Math.min(anTableH(tids.length) + noteH(varNote) + 1.5, 120) : 8);
      if (!tids.length) note('No variation was recorded on a ball of this spell' + (w.pitch && w.pitch.vars && w.pitch.vars.length ? ' (the profile lists ' + w.pitch.vars.join(', ') + ' - not counted here).' : '.'), 9);
      else {
        anTable('Variation', tids.map(function (id) { var t = DAN.TAG[id]; return { label: t ? t.label : 'Wide yorker', st: s.tags[id], dim: t && t.plain }; }), s.varKnown, c, { econ: true });
        note(varNote);
      }
      y += 2;
      // what the batters did
      var resps = DAN.RESPONSES.filter(function (R) { return s.responses[R.id]; });
      var missNote = 'Missed = beaten + played and missed, out of the ' + plural(s.playedAt, 'ball') + ' played at (' + s.misses + ' of ' + s.playedAt + '). A ball left alone is never counted as missed. Bat on ball = defended, edged or struck.';
      h2('What the Batters Did', c, s.respKnown ? 'Out of the ' + plural(s.respKnown, 'ball') + ' with an answer' : '', s.respKnown ? Math.min(16 + noteH(missNote) + anTableH(resps.length) + 1.5, 130) : 8);
      if (!s.respKnown) note('Not recorded for this spell.', 9);
      else {
        ensure(16);
        tiles([['Missed', s.playedAt ? s.missPct + '%' : '-'], ['Bat on ball', s.playedAt ? s.contactPct + '%' : '-'], ['Played at', s.playedAt], ['Left alone', s.leaves], ['Edged', s.edges]], MX, y, CW, 13, { valueSize: 13 });
        y += 16;
        note(missNote);
        anTable('Answer', resps.map(function (R) { return { label: R.label, st: s.responses[R.id] }; }), s.respKnown, c);
      }
      y += 2;
      // the shots and where they went: the analysis's own ground (not the wagon wheel, not the
      // pitch map), with the sides of the ground and the shot types, with their runs, beside it
      var hands = {};
      s.spots.forEach(function (p) { hands[p.hand === 'L' ? 'L' : 'R'] = 1; });
      var view = hands.L && !hands.R ? 'L' : 'R';
      var sids = Object.keys(s.shots).sort(function (a, b) { return s.shots[b].n - s.shots[a].n || s.shots[b].bat - s.shots[a].bat; });
      var rids = Object.keys(s.regions).sort(function (a, b) { return s.regions[b].n - s.regions[a].n || s.regions[b].bat - s.regions[a].bat; });
      var shotName = function (k) { return k === 'custom' ? 'In the scorer\'s own words' : DAN.SHOT[k] ? DAN.SHOT[k].label : k; };
      var regionName = function (id) { return id === 'other' ? 'Other - not on the map' : DAN.REGION[id] ? DAN.REGION[id].label : id; };
      var beside = !!s.dirKnown && sids.length > 0 && sids.length <= 10;
      if (s.dirKnown) {
        var gw = 100, gh = 88, rx = MX + gw + 4, rw = CW - gw - 4;
        h2(sids.length ? 'Shots and Where They Went' : 'Where the Shots Went', c, 'Out of the ' + plural(s.dirKnown, 'ball') + ' with a direction', gh + 8);
        var y0 = y, gEnd = groundVec(s.spots, MX, y0, gw, gh, view) + 5.6;
        keyRow(DAN.SPOT_KEY.map(function (k) { return { c: SPOT[k[0]], label: k[1] }; }), MX + 4, gEnd, gw - 8, { size: 7.8 });
        tiles(DAN.FIELDS.map(function (f) { var st = s.fields[f.id]; return [f.label, st.n + '  ·  ' + st.pct + '%']; }), rx, y0, rw, 12.5, { valueSize: 11 });
        T('Runs off the bat: off ' + s.fields.off.bat + '  ·  straight ' + s.fields.straight.bat + '  ·  leg ' + s.fields.leg.bat, rx, y0 + 17, { size: 8.5, color: C.dim, maxW: rw });
        y = y0 + 21;
        if (beside) {
          T('Shots played  ·  ' + plural(s.shotKnown, 'ball') + ' with a shot', rx, y + 3, { size: 8.5, bold: true, color: C.text, maxW: rw });
          y += 5;
          table([{ h: 'Shot', w: rw - 46, wrap: true, bold: true }, { h: 'Balls', w: 10, align: 'right' }, { h: 'Runs', w: 11, align: 'right' }, { h: '4s', w: 8, align: 'right' },
            { h: '6s', w: 8, align: 'right' }, { h: 'Out', w: 9, align: 'right' }],
            sids.map(function (k) { var st = s.shots[k]; return [shotName(k), st.n, { t: st.bat, bold: true }, st.fours, st.sixes, { t: st.wickets, bold: st.wickets > 0 }]; }),
            { x: rx, noBreak: true, rowH: 6.4, size: 8.8, accent: c });
        } else {
          table([{ h: 'Region', w: rw - 50, wrap: true }, { h: 'Shots', w: 12, align: 'right' }, { h: 'Runs', w: 14, align: 'right' }, { h: '4s', w: 12, align: 'right' }, { h: '6s', w: 12, align: 'right' }],
            rids.slice(0, 8).map(function (id, i) {
              var st = s.regions[id];
              return [{ t: regionName(id), bold: i === 0 }, st.n, { t: st.bat, bold: i === 0 }, st.fours, st.sixes];
            }), { x: rx, noBreak: true, rowH: 6, size: 8.8 });
          if (rids.length > 8) T('+ ' + plural(rids.length - 8, 'more region'), rx, y + 4, { size: 8, color: C.dim });
        }
        y = Math.max(y + (!beside && rids.length > 8 ? 6 : 2), gEnd + 2.6);
        var most = rids.filter(function (id) { return s.regions[id].bat > 0; }).sort(function (a, b) { return s.regions[b].bat - s.regions[a].bat || s.regions[b].n - s.regions[a].n; }).slice(0, 3);
        note((beside && most.length ? 'Most runs: ' + most.map(function (id) { var st = s.regions[id]; return regionName(id) + ' ' + st.bat + ' (' + plural(st.n, 'shot') + ')'; }).join('  ·  ') + '. ' : '')
          + 'Runs are off the bat. A direction is where the scorer marked the shot - never worked out from the runs.'
          + (hands.L && hands.R ? ' Left-handers\' shots are mirrored into a right-hander\'s view.' : ''));
        y += 2;
      }
      if (!beside) {
        // the shots in a table of their own: too many to sit beside the ground, or no direction recorded
        h2('Shots Played', c, s.shotKnown ? 'Out of the ' + plural(s.shotKnown, 'ball') + ' with a shot recorded' : '', sids.length ? Math.min(anTableH(sids.length), 120) : 8);
        if (!sids.length) note('No shot was recorded for this spell.', 9);
        else table([{ h: 'Shot', w: 62, wrap: true, bold: true }, { h: 'Kind', w: 40 }, { h: 'Balls', w: 15, align: 'right' }, { h: 'Runs', w: 17, align: 'right' },
          { h: '4s', w: 15, align: 'right' }, { h: '6s', w: 15, align: 'right' }, { h: 'Out', w: 16, align: 'right' }],
          sids.map(function (k) {
            var st = s.shots[k], sh = DAN.SHOT[k], fam = sh ? DAN.FAMILY[sh.family] : null;
            return [shotName(k), { t: fam ? fam.label : '-', color: C.dim }, st.n, { t: st.bat, bold: true }, st.fours, st.sixes, { t: st.wickets, bold: st.wickets > 0 }];
          }), { accent: c, rowH: 6.4, keep: true });
        if (!s.dirKnown) note('No shot direction was recorded for this spell.', 9);
        y += 2;
      }
      // where it pitched: length by line
      if (s.grid && (Object.keys(s.grid.lens).length || s.grid.ft)) {
        var gn = PMOD.LENGTH_ORDER.filter(function (id) { return id !== 'fulltoss' && s.grid.lens[id]; }).length + (s.grid.ft ? 1 : 0);
        h2('Length by Line', c, 'Balls that pitched there  ·  darker = more', 9.4 + gn * 7.2 + 12);
        lenGrid(s, kind, c);
        note('Lines as the batter sees them (a left-hander\'s off side is their own); middle and off, middle and leg are counted as middle. A full toss did not pitch: it has no line. Economy from 6 legal balls.');
        y += 2;
      }
      // notes a coach can trust: each with its sample, kept together under their heading
      var notes = (s.notes || []).map(function (nt) { return pdfSafe(nt.t) + '  (sample: ' + plural(nt.n, 'ball') + ')'; });
      var notesH = notes.reduce(function (h, t) { return h + wrap(t, 9.5, false, CW - 4.5).length * 4 + 2.4; }, 0);
      h2('Coach\'s Notes', c, 'Each with its sample  ·  none under 6 balls', Math.min(Math.max(8, notesH), 120));
      if (!notes.length) note('Not enough balls yet for a fair note - every note needs at least 6.', 9);
      notes.forEach(function (t) {
        ensure(7);
        fill(c); doc.circle(MX + 1.4, y + 2.7, 0.9, 'F');
        var h = para(t, MX + 4.5, y + 3.6, CW - 4.5, { size: 9.5, color: C.text });
        y += h + 2.4;
      });
    };
    // a bowler in brief (no ball of theirs marked, or the pitch map off): the figures, the profile, the batters they dismissed
    var bowlCardH = function (w) { return 38 + (pitchOf(w) ? 9.5 : 0) + Math.max(1, w.victims.length) * 4.8; };
    var bowlCard = function (inn, w, x, yy, wd, h) {
      var oppK = inn.team === 'A' ? 'B' : 'A', c = colOf(oppK), star2 = isStar(oppK, w.name), pm = pitchOf(w);
      fill(C.white); draw(star2 ? C.gold : C.line); doc.setLineWidth(star2 ? 0.45 : 0.25); doc.roundedRect(x, yy, wd, h - 3, 1.5, 1.5, 'FD');
      fill(c); doc.rect(x, yy + 2, 1.2, h - 7, 'F');
      T(w.name + (w.captain ? ' (c)' : ''), x + 4, yy + 7, { size: 12, bold: true, color: C.ink, maxW: wd - 38 });
      T(w.wickets + '/' + w.runs, x + wd - 4, yy + 7.8, { size: 16, bold: true, color: C.ink, align: 'right' });
      T(w.overs + ' ov  ·  Econ ' + w.econ, x + wd - 4, yy + 12.6, { size: 8.5, color: C.dim, align: 'right' });
      if (star2) potm(x + 4, yy + 11.4, false);
      else T(m.teams[oppK].name, x + 4, yy + 12, { size: 8.5, color: C.dim, maxW: wd - 44 });
      var ly = yy + 15;
      if (pm) {
        T(pm.text || 'Bowling profile not recorded', x + 4, ly + 2.8, { size: 9, bold: !!pm.text, color: pm.text ? C.text : C.dim, maxW: wd - 8 });
        if (pm.vars.length) T('Variations: ' + pm.vars.join(', '), x + 4, ly + 7, { size: 8, color: C.dim, maxW: wd - 8 });
        ly += 9.5;
      }
      tiles([['Maidens', w.maidens], ['Dots', known(w, 'dots')], ['4s', known(w, 'fours')], ['6s', known(w, 'sixes')], ['Wd', known(w, 'wd')], ['Nb', known(w, 'nb')]], x + 4, ly, wd - 8, 11, { valueSize: 11 });
      ly += 15.5;
      if (!w.victims.length) T('No wickets', x + 4, ly + 1.2, { size: 9, color: C.dim });
      w.victims.forEach(function (v, i) {
        var vy = ly + 1.2 + i * 4.8;
        fill(c); doc.circle(x + 5.2, vy - 1.05, 0.95, 'F');
        T(v.name + '  ' + v.runs + ' (' + v.balls + ')', x + 7.8, vy, { size: 9, bold: true, color: C.text, maxW: (wd - 12) * 0.5 });
        T(v.status, x + wd - 4, vy, { size: 8.5, color: C.dim, align: 'right', maxW: (wd - 12) * 0.48 });
      });
      // (the Player of the Match's card can be a bowler whose balls were marked: it says how many, never "none")
      if (pm && pm.a) T(!pm.a.total ? 'No ball-by-ball record for this spell'
        : !pm.a.mapped ? 'None of the ' + plural(pm.a.total, 'ball') + ' was marked on the pitch map'
        : pm.a.mapped + ' of ' + plural(pm.a.total, 'ball') + ' marked on the pitch map (' + pm.a.coverage + '%)', x + 4, yy + h - 5.6, { size: 7.5, color: C.dim, maxW: wd - 8 });
    };
    var bowlCards = function (inn, list) {
      var halfW = (CW - 4) / 2;
      for (var i = 0; i < list.length; i += 2) {
        var hh = Math.max(bowlCardH(list[i]), list[i + 1] ? bowlCardH(list[i + 1]) : 0);
        ensure(hh);
        bowlCard(inn, list[i], MX, y, halfW, hh);
        if (list[i + 1]) bowlCard(inn, list[i + 1], MX + halfW + 4, y, halfW, hh);
        y += hh;
      }
    };
    // every bowler side by side: their economy as a bar (the innings' run rate marked), their figures beside it
    var econChart = function (inn, c) {
      var rows = inn.bowling.filter(function (w) { return w.ballsBowled > 0; });
      if (rows.length < 2) return;
      var rh0 = 7, nameW = 46, figW = 26, gx = MX + nameW, gw = CW - nameW - figW - 6;
      var rr = parseFloat(inn.crr) || 0;
      var mx = Math.max.apply(null, rows.map(function (w) { return parseFloat(w.econ) || 0; }).concat([rr, 6]));
      var step = niceStep(mx, 8); mx = Math.ceil(mx / step) * step;
      var X = function (v) { return gx + v / mx * gw; };
      h2('Economy by Bowler', c, 'Runs per over', rows.length * rh0 + 16);
      var top = y + 4, bot = top + rows.length * rh0;
      T('O-M-R-W', PW - MX, top - 1, { size: 7.5, bold: true, color: C.dim, align: 'right' });
      draw(C.line); doc.setLineWidth(0.15);
      for (var v = 0; v <= mx + 1e-9; v += step) { doc.line(X(v), top, X(v), bot); T(String(v), X(v), bot + 4, { size: 7.5, color: C.dim, align: 'center' }); }
      // the innings run rate first, so the bars and their values sit on top of it
      if (rr > 0) {
        draw(C.ink); doc.setLineWidth(0.35); doc.setLineDashPattern([1, 0.8], 0); doc.line(X(rr), top - 1.5, X(rr), bot); doc.setLineDashPattern([], 0);
        T('Innings run rate ' + inn.crr, X(rr), top - 2.4, { size: 7.5, bold: true, color: C.ink, align: X(rr) > gx + gw - 20 ? 'right' : 'center' });
      }
      rows.forEach(function (w, i) {
        var ry = top + i * rh0, e = parseFloat(w.econ) || 0, best = inn.topBowl === w.name;
        T(w.name, MX, ry + rh0 / 2 + 1.2, { size: 9, bold: best, color: C.text, maxW: nameW - 3 });
        fill(best ? C.gold : c); doc.rect(gx, ry + 1.5, Math.max(0.6, X(e) - gx), rh0 - 3, 'F');
        fill(C.white); doc.rect(X(e) + 0.6, ry + 1.5, width(w.econ, 8.5, true) + 1.8, rh0 - 3, 'F');
        T(w.econ, X(e) + 1.5, ry + rh0 / 2 + 1.1, { size: 8.5, bold: true, color: C.ink });
        T(w.overs + '-' + w.maidens + '-' + w.runs + '-' + w.wickets, PW - MX, ry + rh0 / 2 + 1.2, { size: 9, bold: w.wickets > 0, color: C.text, align: 'right' });
      });
      draw(C.rule); doc.setLineWidth(0.3); doc.line(gx, top, gx, bot);
      y = bot + 8;
    };
    // each bowler's line and length on one row: how much was marked, where the balls landed
    var llTable = function (inn, c) {
      var list = inn.bowling.filter(function (w) { return w.pitch && w.pitch.a; });
      if (!list.some(function (w) { return w.pitch.a.mapped; })) return false;
      h2('Line & Length by Bowler', c, 'Share of each bowler\'s marked balls', 30);
      table([{ h: 'Bowler', w: 40, wrap: true, bold: true }, { h: 'Type', w: 28 }, { h: 'Marked', w: 24, align: 'right' }, { h: 'Yorker', w: 14, align: 'right' }, { h: 'Full', w: 13, align: 'right' },
        { h: 'Good', w: 13, align: 'right' }, { h: 'Short', w: 13, align: 'right' }, { h: 'Dots', w: 13, align: 'right' }, { h: 'Main line', w: 22, align: 'right' }],
        list.map(function (w) {
          var a = w.pitch.a, has = a.mapped > 0, main = null;
          PMOD.LINES.forEach(function (ln) { var z = a.lines[ln.id]; if (z.count && (!main || z.count > main.z.count)) main = { ln: ln, z: z }; });
          var dim = has ? C.text : C.faint;
          return [w.name, { t: w.pitch.profile ? PMOD.profileShort(w.pitch.profile) : 'Not set', color: w.pitch.profile ? C.text : C.faint },
            { t: a.total ? a.mapped + '/' + a.total + ' · ' + a.coverage + '%' : '-', color: dim }, { t: has ? a.yorkerPct + '%' : '-', color: dim },
            { t: has ? a.lengths.full.pct + '%' : '-', color: dim }, { t: has ? a.goodPct + '%' : '-', color: dim, bold: has }, { t: has ? a.shortPct + '%' : '-', color: dim },
            { t: a.legal ? a.dotPct + '%' : '-', color: a.legal ? C.text : C.faint }, { t: main ? main.ln.short : '-', color: main ? C.text : C.faint }];
        }), { accent: c, keep: true });
      note('Yorker, full, good and short: shares of the balls marked on the pitch map (short includes bouncers). Dots: of all legal balls. Main line: where most balls pitched.');
      return true;
    };

    m.innings.forEach(function (inn) {
      var c = colOf(inn.team), oppK = inn.team === 'A' ? 'B' : 'A', co = colOf(oppK);
      var f4 = inn.batting.reduce(function (s, b) { return s + b.fours; }, 0), f6 = inn.batting.reduce(function (s, b) { return s + b.sixes; }, 0);

      /* ---- the batting side: scorecard, fall of wickets, partnerships ---- */
      // the whole scorecard opens the part: it starts on this page only if it fits here
      newPart(inn.teamName + ' Batting', inn.label + '  ·  Scorecard', inn.label + ' - ' + inn.teamShort + ' batting', 90 + inn.batting.length * 7);
      fill(c); doc.rect(MX, y - 1, 1.4, 11, 'F');
      var sw0 = T(inn.runs + '/' + inn.wickets + (inn.declared ? 'd' : ''), MX + 4.5, y + 6.8, { size: 20, bold: true, color: C.ink });
      T('(' + inn.overs + ' ov)', MX + 4.5 + sw0 + 2.5, y + 6.8, { size: 10, color: C.dim });
      T('RR ' + inn.crr + '   ·   4s ' + f4 + '   ·   6s ' + f6 + '   ·   Extras ' + inn.extras.total + (m.meta.winner === inn.team ? '   ·   Won' : ''), PW - MX, y + 6.4, { size: 9.5, bold: true, color: C.text, align: 'right' });
      y += 13;
      var meta = [inn.captain ? 'Captain: ' + inn.captain : '', inn.startText ? 'Start ' + inn.startText : '', inn.endText ? 'End ' + inn.endText : '', inn.minutes != null ? inn.minutes + ' min' : ''].filter(Boolean).join('   ·   ');
      if (meta) { T(meta, MX, y + 1, { size: 9, color: C.dim, maxW: CW }); y += 5; }
      h2('Batting Scorecard', c, '', 30);
      var hiB = [];
      inn.batting.forEach(function (b, i) { if (b.name === inn.topBat) hiB.push(i); });
      table([{ h: '#', w: 7, align: 'center' }, { h: 'Batter', w: 46, wrap: true, bold: true }, { h: 'Dismissal', w: 55, wrap: true }, { h: 'R', w: 12, align: 'right' }, { h: 'B', w: 11, align: 'right' },
        { h: 'M', w: 11, align: 'right' }, { h: '4s', w: 10, align: 'right' }, { h: '6s', w: 10, align: 'right' }, { h: 'SR', w: 18, align: 'right' }],
        inn.batting.map(function (b) {
          return [b.no, { t: b.name + (b.captain ? ' (c)' : '') + (b.keeper ? ' (wk)' : ''), tag: b.hand }, { t: b.status, color: b.out ? C.dim : C.notout, bold: !b.out },
            { t: b.runs + (b.out ? '' : '*'), bold: true }, b.balls, b.mins == null ? '-' : b.mins, b.fours, b.sixes, b.sr];
        }), { hi: hiB, accent: c });
      var ex = inn.extras;
      ensure(16);
      fill(C.soft); doc.rect(MX, y, CW, 7, 'F');
      T('Extras', MX + 9.4, y + 4.7, { size: 9, bold: true, color: C.ink });
      T('b ' + ex.b + ', lb ' + ex.lb + ', wd ' + ex.wd + ', nb ' + ex.nb + (ex.pen ? ', pen ' + ex.pen : ''), MX + 55.4, y + 4.7, { size: 9, color: C.dim });
      T(String(ex.total), MX + 120 - 2.2, y + 4.7, { size: 9, bold: true, color: C.ink, align: 'right' });
      y += 7;
      fill(C.head); doc.rect(MX, y, CW, 8.4, 'F'); fill(c); doc.rect(MX, y, 1.2, 8.4, 'F');
      T('Total', MX + 9.4, y + 5.6, { size: 10, bold: true, color: C.ink });
      T('(' + inn.overs + ' overs, ' + plural(inn.wickets, 'wicket') + (inn.declared ? ', declared' : '') + ', RR ' + inn.crr + ')', MX + 55.4, y + 5.6, { size: 9, color: C.dim });
      T(inn.runs + '/' + inn.wickets, MX + 120 - 2.2, y + 5.6, { size: 10, bold: true, color: C.ink, align: 'right' });
      y += 11;
      if (inn.toBat.length) {
        var last = m.innings[m.innings.length - 1] === inn && !m.meta.result;
        ensure(10);
        var lw0 = T(last ? 'Yet to bat:' : 'Did not bat:', MX, y + 3.2, { size: 9, bold: true, color: C.ink });
        y += para(inn.toBat.join(', '), MX + lw0 + 2.5, y + 3.2, CW - lw0 - 2.5, { size: 9, color: C.text }) + 3;
      }
      // fall of wickets: where each fell on a line from 0 to the total (labels spread so none overlaps), then the table
      h2('Fall of Wickets', c, inn.fow.length ? plural(inn.fow.length, 'wicket') : '', inn.fow.length ? 44 : 8);
      if (inn.fow.length) {
        var lx0 = MX + 3, lw = CW - 6, tot = Math.max(inn.runs, 1), gapL = 7.5, ly = y + 13;
        var pos = inn.fow.map(function (f) { return lx0 + lw * Math.min(f.runs, tot) / tot; }), lab = pos.slice();
        for (var i = 1; i < lab.length; i++) lab[i] = Math.max(lab[i], lab[i - 1] + gapL);
        if (lab.length && lab[lab.length - 1] > lx0 + lw) { lab[lab.length - 1] = lx0 + lw; for (var j = lab.length - 2; j >= 0; j--) lab[j] = Math.min(lab[j], lab[j + 1] - gapL); }
        fill(C.line); doc.rect(lx0, ly - 0.7, lw, 1.4, 'F');
        T('0', lx0, ly + 5.4, { size: 7.5, color: C.dim, align: 'center' });
        T(String(inn.runs), lx0 + lw, ly + 5.4, { size: 7.5, color: C.dim, align: 'center' });
        inn.fow.forEach(function (f, i) {
          var px = pos[i], qx = lab[i];
          draw(c); doc.setLineWidth(0.4); doc.line(px, ly - 1.6, px, ly + 1.6);
          if (Math.abs(qx - px) > 0.3) { draw(C.faint); doc.setLineWidth(0.2); doc.line(px, ly - 1.6, qx, ly - 4); }
          fill(C.white); draw(c); doc.setLineWidth(0.5); doc.circle(qx, ly - 6.1, 2.1, 'FD');
          T(String(f.no), qx, ly - 5, { size: 7, bold: true, color: C.ink, align: 'center' });
          T(String(f.runs), qx, ly - 9.6, { size: 7.5, bold: true, color: C.text, align: 'center' });
        });
        y += 21;
        table([{ h: 'Wkt', w: 14, align: 'center' }, { h: 'Score', w: 22, align: 'right' }, { h: 'Batter out', w: 76, wrap: true }, { h: 'Over', w: 22, align: 'right' }, { h: 'Partnership', w: 46, align: 'right' }],
          inn.fow.map(function (f) { return [ordN(f.no), { t: f.runs + '-' + f.no, bold: true }, f.name || '-', f.over, plural(f.partnership, 'run')]; }), { accent: c });
        y += 2;
      } else note('No wickets fell in this innings.', 9);
      // partnerships, as bars
      var ps = inn.partnerships.filter(function (p) { return p.runs > 0 || p.balls > 0; });
      h2('Partnerships', c, ps.length ? 'Runs (balls)' : '', ps.length ? 14 : 8);
      if (!inn.ballData) note('Partnerships come from the ball-by-ball record, which this innings does not have.', 9);
      else if (!ps.length) note('No partnership yet.', 9);
      else {
        var mxp = Math.max.apply(null, ps.map(function (p) { return p.runs; }).concat([1]));
        ps.forEach(function (p) {
          ensure(7);
          var best = p.runs === mxp;
          T(ordN(p.wkt), MX, y + 4.4, { size: 9, bold: true, color: C.dim });
          T(p.a + ' & ' + p.b, MX + 11, y + 4.4, { size: 9, bold: best, color: C.text, maxW: 76 });
          var bx = MX + 90, bw = CW - 90 - 27;
          fill(C.line); doc.rect(bx, y + 2.2, bw, 2.8, 'F');
          fill(best ? C.gold : c); doc.rect(bx, y + 2.2, Math.max(0.8, bw * p.runs / mxp), 2.8, 'F');
          T(p.runs + (p.unbroken ? '*' : '') + ' (' + p.balls + ')', PW - MX, y + 4.4, { size: 9, bold: true, color: C.ink, align: 'right' });
          y += 6.6;
        });
        y += 2;
      }

      /* ---- every batter's innings: the same card for each — their own wagon wheel, numbers, breakdown ---- */
      var cards = inn.batting.filter(function (b) { return b.balls > 0 || b.runs > 0 || b.out; });
      var withWheel = cards.filter(function (b) { return b.wheel.mapped; }).length;
      if (cards.length) {
        h2('Batting Analysis', c, withWheel ? withWheel + ' of ' + plural(cards.length, 'batter') + ' with a wagon wheel' : '', withWheel ? CARD_H + 12 : 30);
        if (withWheel) {
          note('Each wagon wheel is drawn from the batter\'s own end - a left-hander\'s as they played it. Scoring breakdown: what every ball they faced produced, from the ball-by-ball record.');
          cards.forEach(function (b) { ensure(CARD_H + 1); batCard(inn, b, MX, y, CW); y += CARD_H + 2.5; });
        } else {
          note(inn.ballData ? 'Shot locations were not recorded for this innings, so there are no wagon wheels. What every ball faced produced:' : 'This innings has no ball-by-ball record: what each ball produced is not known ("-").');
          table([{ h: 'Batter', w: 50, wrap: true, bold: true }, { h: 'R', w: 13, align: 'right' }, { h: 'B', w: 13, align: 'right' }, { h: 'Dots', w: 14, align: 'right' }, { h: '1s', w: 12, align: 'right' }, { h: '2s', w: 12, align: 'right' },
            { h: '3s', w: 12, align: 'right' }, { h: '4s', w: 12, align: 'right' }, { h: '6s', w: 12, align: 'right' }, { h: 'SR', w: 30, align: 'right' }],
            cards.map(function (b) {
              var f = b.faced, d = f.data;
              return [{ t: b.name + (b.captain ? ' (c)' : '') + (b.keeper ? ' (wk)' : ''), tag: b.hand }, { t: b.runs + (b.out ? '' : '*'), bold: true }, b.balls, d ? f.dots : '-', d ? f.ones : '-', d ? f.twos : '-', d ? f.threes : '-', b.fours, b.sixes, b.sr];
            }), { accent: c });
          y += 3;
        }
      } else { h2('Batting Analysis', c, '', 8); note('Nobody batted in this innings yet.', 9); }
      scoringAreas(inn, c);

      /* ---- the bowling side: the figures and comparisons, then every bowler on their own page ---- */
      // the figures, the economy chart and the line & length table belong on one page
      var nB = inn.bowling.length, hasLL = !!PMOD && inn.bowling.some(function (w) { return w.pitch && w.pitch.a && w.pitch.a.mapped; });
      newPart(m.teams[oppK].name + ' Bowling', inn.label + '  ·  Bowling', inn.label + ' - ' + m.teams[oppK].short + ' bowling',
        61 + nB * 7 + (nB >= 2 ? 25 + nB * 7 : 0) + (hasLL ? 30 + nB * 7 : 0));
      h2('Bowling Figures', co, '', 24);
      var hiW = [], unknown = false;
      inn.bowling.forEach(function (w, i) { if (w.name === inn.topBowl) hiW.push(i); if (w.known && (!w.known.dots || !w.known.fours)) unknown = true; });
      if (!inn.bowling.length) { note('Nobody has bowled in this innings yet.', 9); return; }
      table([{ h: '#', w: 7, align: 'center' }, { h: 'Bowler', w: 58, wrap: true, bold: true }, { h: 'O', w: 12, align: 'right' }, { h: 'M', w: 10, align: 'right' }, { h: 'R', w: 11, align: 'right' },
        { h: 'W', w: 10, align: 'right' }, { h: 'Econ', w: 15, align: 'right' }, { h: 'Dots', w: 13, align: 'right' }, { h: '4s', w: 11, align: 'right' }, { h: '6s', w: 11, align: 'right' },
        { h: 'Wd', w: 11, align: 'right' }, { h: 'Nb', w: 11, align: 'right' }],
        inn.bowling.map(function (w) {
          return [w.no, { t: w.name + (w.captain ? ' (c)' : ''), tag: PMOD && w.pitch && w.pitch.profile ? PMOD.profileShort(w.pitch.profile) : '' }, w.overs, w.maidens, w.runs, { t: w.wickets, bold: true }, w.econ,
            known(w, 'dots'), known(w, 'fours'), known(w, 'sixes'), known(w, 'wd'), known(w, 'nb')];
        }), { hi: hiW, accent: co });
      if (unknown) note('"-" = not recorded: it needs the ball-by-ball record.');
      y += 3;
      econChart(inn, co);
      if (!PMOD) {
        h2('Each Bowler\'s Spell', co, '', bowlCardH(inn.bowling[0]));
        bowlCards(inn, inn.bowling);
        return;
      }
      var marked = inn.bowling.filter(function (w) { return w.pitch && w.pitch.a && w.pitch.a.mapped; });
      var rest = inn.bowling.filter(function (w) { return marked.indexOf(w) < 0; });
      llTable(inn, co);
      if (!marked.length) note('No ball of this innings was marked on the pitch map - every bowler\'s figures and profile are below; nothing is guessed.');
      // every bowler with marked balls: a page each — where the balls pitched, line and length, the wickets
      // a bowler with a ball-by-ball analysis: it follows their pitch map page
      var anList = inn.bowling.filter(hasAn);
      marked.forEach(function (w, i) { bowlerFull(inn, w, i + 1, marked.length); if (hasAn(w)) bowlerAnalysis(inn, w, anList.indexOf(w) + 1, anList.length); });
      // then every bowler with none: their own card (figures and profile), nothing guessed
      if (rest.length) {
        h2(marked.length ? 'Bowlers with no balls marked' : 'Each Bowler\'s Spell', co, marked.length ? 'Figures and profile only' : '', bowlCardH(rest[0]));
        bowlCards(inn, rest);
      }
      // a bowler with no ball marked on the pitch map, but an analysis: it follows the cards
      rest.filter(hasAn).forEach(function (w) { bowlerAnalysis(inn, w, anList.indexOf(w) + 1, anList.length); });
    });

    /* ======================= EVERY PLAYER OF BOTH SIDES ======================= */
    newPart('Player Performances', 'Both playing XIs', null, 59 + Math.max(((m.players || {}).A || []).length, 1) * 7);
    note('Every player of both playing XIs - batting, bowling and fielding in this match. DNB = did not bat.');
    ['A', 'B'].forEach(function (k) {
      var list = m.players[k] || [], batted = m.innings.some(function (q) { return q.team === k; }), bowled = m.innings.some(function (q) { return q.team !== k; });
      ensure(30);
      y += 2;
      fill(colOf(k)); doc.rect(MX, y, 1.4, 8, 'F');
      avatar(k, MX + 7.6, y + 4, 3.6);
      T(m.teams[k].name, MX + 13.5, y + 5.6, { size: 13, bold: true, color: C.ink, maxW: CW - 60 });
      T((list.filter(function (p) { return p.inXI; }).length || list.length) + ' players' + (m.meta.winner === k ? '  ·  Winners' : ''), PW - MX, y + 5.6, { size: 9, bold: m.meta.winner === k, color: m.meta.winner === k ? C.win : C.dim, align: 'right' });
      y += 11;
      var rows = list.map(function (p) {
        var bat = p.bat.length ? p.bat.map(function (b) { return b.runs + (b.out ? '' : '*') + ' (' + b.balls + ')'; }).join(' & ') : (batted ? 'DNB' : '-');
        var br = p.bat.reduce(function (s, b) { return s + b.runs; }, 0), bb = p.bat.reduce(function (s, b) { return s + b.balls; }, 0);
        var b4 = p.bat.reduce(function (s, b) { return s + b.fours; }, 0), b6 = p.bat.reduce(function (s, b) { return s + b.sixes; }, 0);
        var bowl = p.bowl.length ? p.bowl.map(function (w) { return w.overs + '-' + w.maidens + '-' + w.runs + '-' + w.wickets; }).join(' & ') : (bowled ? '-' : '');
        var wb = p.bowl.reduce(function (s, w) { return s + w.balls; }, 0), wr = p.bowl.reduce(function (s, w) { return s + w.runs; }, 0);
        var fl = [p.field.catches ? p.field.catches + ' ct' : '', p.field.runOuts ? p.field.runOuts + ' ro' : '', p.field.stumpings ? p.field.stumpings + ' st' : ''].filter(Boolean).join(', ') || '-';
        return [{ t: p.name + (p.captain ? ' (c)' : '') + (p.keeper ? ' (wk)' : ''), tag: p.star ? 'POTM' : '', tagColor: C.goldInk },
          { t: bat, bold: !!p.bat.length, color: p.bat.length ? C.text : C.dim }, p.bat.length && bb ? sr(br, bb) : '-', p.bat.length ? b4 + ' / ' + b6 : '-',
          { t: bowl || '-', bold: p.bowl.some(function (w) { return w.wickets; }), color: p.bowl.length ? C.text : C.dim }, wb ? fixed(rate(wr, wb), 2) : '-', { t: fl, color: fl === '-' ? C.dim : C.text }];
      });
      if (list.length) table([{ h: 'Player', w: 52, wrap: true, bold: true }, { h: 'Batting R (B)', w: 30, wrap: true }, { h: 'SR', w: 16, align: 'right' }, { h: '4s / 6s', w: 16, align: 'center' },
        { h: 'Bowling O-M-R-W', w: 34, wrap: true }, { h: 'Econ', w: 13, align: 'right' }, { h: 'Fielding', w: 19 }], rows,
        { hi: list.map(function (p, i) { return p.star ? i : -1; }).filter(function (i) { return i >= 0; }), accent: colOf(k) });
      else note('No players recorded for this side.', 9);
      y += 6;
    });
    note('Fielding: catches (ct), run-outs (ro) and stumpings (st) as written on the scorecard; a caught-and-bowled counts as the bowler\'s catch.');

    /* ======================= PLAYER OF THE MATCH · RECORDS · OFFICIALS ======================= */
    newPart('Match Records', 'Player of the match  ·  records  ·  officials', 'Match records');
    if (star) {
      var sc0 = colOf(star.team), sp = star.player || { bat: [], bowl: [], field: { catches: 0, runOuts: 0, stumpings: 0 } };
      h2('Player of the Match', C.gold, star.teamName, 40);
      avatar(star.team, MX + 8, y + 7, 7);
      T(star.name, MX + 19, y + 7.6, { size: 18, bold: true, color: C.ink, maxW: CW - 24 });
      T([star.teamName, sp.captain ? 'Captain' : '', sp.keeper ? 'Wicketkeeper' : ''].filter(Boolean).join('  ·  '), MX + 19, y + 13.4, { size: 9.5, color: C.dim, maxW: CW - 24 });
      y += 19;
      var tl2 = [];
      if (star.bat && (star.bat.runs || star.bat.balls)) tl2.push(['Runs', star.bat.runs + (star.bat.outs ? '' : '*'), sc0], ['Balls', star.bat.balls], ['Strike rate', star.bat.sr], ['4s / 6s', star.bat.fours + ' / ' + star.bat.sixes]);
      if (star.bowl && (star.bowl.wickets || star.bowl.balls)) tl2.push(['Wickets', star.bowl.wickets, sc0], ['Overs', star.bowl.overs], ['Economy', star.bowl.econ]);
      var fd = sp.field.catches + sp.field.runOuts + sp.field.stumpings;
      if (fd) tl2.push(['Fielding', fd]);
      if (tl2.length) { tiles(tl2.slice(0, 8), MX, y, CW, 15, { valueSize: 16 }); y += 20; }
      (star.innings || []).forEach(function (si) {
        var b = si.bat;
        if (b.wheel.mapped) {
          ensure(84);
          cap('Batting  ·  ' + si.label + '  ·  ' + b.runs + (b.out ? '' : '*') + ' (' + b.balls + ')', MX, y + 3.4, sc0);
          y += 5;
          var big = 74, bigW = 82, y1 = y;
          wheel(b.wheel, MX, y, big, { w: bigW, nameSize: 7 });
          var rx = MX + bigW + 4, rw = CW - bigW - 4;
          T(b.status, rx, y + 4, { size: 9.5, bold: !b.out, color: b.out ? C.dim : C.notout, maxW: rw });
          cap('Runs by region', rx, y + 11, sc0);
          var ry = regionRows(b.wheel, rx, y + 12.2, rw, 6, sc0);
          cap('Scoring breakdown', rx, ry + 5, sc0);
          if (b.faced.data) facedBar(b.faced, rx, ry + 6.6, rw); else T('Not recorded', rx, ry + 9.6, { size: 8.5, color: C.dim });
          cap('Off / leg', rx, ry + 21, sc0);
          sideSplit(b.wheel, rx, ry + 22.6, rw);
          shotKey(b.wheel, rx, ry + 35, rw, true);
          y = Math.max(y1 + big, ry + 37) + 4;
        } else if (b.balls || b.runs) {
          ensure(12);
          cap('Batting  ·  ' + si.label, MX, y + 3.4, sc0);
          T(b.runs + (b.out ? '' : '*') + ' (' + b.balls + ')  ·  ' + b.status + '  ·  no wagon wheel shots were placed for this innings', MX, y + 9, { size: 9.5, color: C.text, maxW: CW });
          y += 13;
        }
      });
      m.innings.forEach(function (inn) {
        if (inn.team === star.team) return;
        inn.bowling.forEach(function (w) {
          if (!sameName(w.name, star.name)) return;
          var h = bowlCardH(w);
          ensure(h + 7);
          cap('Bowling  ·  ' + inn.label, MX, y + 3.4, sc0);
          y += 5;
          bowlCard(inn, w, MX, y, CW, h);
          y += h + 1;
        });
      });
      if (fd) {
        ensure(12);
        cap('In the field', MX, y + 3.4, sc0);
        T([sp.field.catches ? plural(sp.field.catches, 'catch', 'catches') : '', sp.field.runOuts ? plural(sp.field.runOuts, 'run-out') : '', sp.field.stumpings ? plural(sp.field.stumpings, 'stumping') : ''].filter(Boolean).join('  ·  '), MX, y + 9, { size: 10, bold: true, color: C.ink });
        y += 13;
      }
      note('Player of the match is worked out from runs (with a strike-rate bonus), wickets, maidens and dismissals made, with a small edge for the winning side.');
      y += 2;
    }
    // the result, then the match's records
    h2('Result', null, '', 12);
    fill(C.gold); doc.rect(MX, y, 1.2, 8.6, 'F');
    y += Math.max(8.6, para(m.meta.result || 'Match in progress', MX + 4.5, y + 6.1, CW - 6, { size: 13, bold: true, color: C.ink }) + 2.4) + 4;
    var allBat = [], allBowl = [], allPs = [];
    m.innings.forEach(function (inn) {
      inn.batting.forEach(function (b) { if (b.balls || b.runs) allBat.push({ b: b, inn: inn }); });
      inn.bowling.forEach(function (w) { if (w.ballsBowled || w.wickets) allBowl.push({ w: w, inn: inn }); });
      inn.partnerships.forEach(function (p) { if (p.runs > 0) allPs.push({ p: p, inn: inn }); });
    });
    var topBat = allBat.slice().sort(function (a, b) { return b.b.runs - a.b.runs || a.b.balls - b.b.balls; }).slice(0, 5);
    var topBowl = allBowl.slice().sort(function (a, b) { return b.w.wickets - a.w.wickets || a.w.runs - b.w.runs; }).slice(0, 5);
    h2('Top Scores & Best Bowling', null, '', 12 + 9.4 * 6);
    var yT = y;
    table([{ h: 'Batter', w: 38, bold: true }, { h: 'R', w: 11, align: 'right' }, { h: 'B', w: 9, align: 'right' }, { h: '4s/6s', w: 13, align: 'right' }, { h: 'SR', w: 16, align: 'right' }],
      topBat.map(function (x) { return [{ t: x.b.name, sub: sideName(x.inn.team) + (m.innings.length > 2 ? ' · ' + x.inn.label.split(' ')[0] : ''), subColor: colOf(x.inn.team) }, { t: x.b.runs + (x.b.out ? '' : '*'), bold: true }, x.b.balls, x.b.fours + '/' + x.b.sixes, x.b.sr]; }),
      { x: MX, noBreak: true });
    var yL = y;
    y = yT;
    table([{ h: 'Bowler', w: 38, bold: true }, { h: 'O', w: 10, align: 'right' }, { h: 'M', w: 8, align: 'right' }, { h: 'R', w: 10, align: 'right' }, { h: 'W', w: 8, align: 'right' }, { h: 'Econ', w: 13, align: 'right' }],
      topBowl.map(function (x) { var k = x.inn.team === 'A' ? 'B' : 'A'; return [{ t: x.w.name, sub: sideName(k) + (m.innings.length > 2 ? ' · ' + x.inn.label.split(' ')[0] : ''), subColor: colOf(k) }, x.w.overs, x.w.maidens, x.w.runs, { t: x.w.wickets, bold: true }, x.w.econ]; }),
      { x: MX + half + GAP, noBreak: true });
    y = Math.max(yL, y, yT + 10) + 5;
    if (allPs.length) {
      h2('Best Partnerships', null, '', 7 + Math.min(5, allPs.length) * 7);
      table([{ h: 'Pair', w: 86, wrap: true, bold: true }, { h: 'Team', w: 40 }, { h: 'Wicket', w: 22, align: 'center' }, { h: 'Runs (balls)', w: 32, align: 'right' }],
        allPs.slice().sort(function (a, b) { return b.p.runs - a.p.runs; }).slice(0, 5).map(function (x) {
          return [x.p.a + ' & ' + x.p.b, x.inn.teamShort + ' · ' + x.inn.label.split(' ')[0], ordN(x.p.wkt), { t: x.p.runs + (x.p.unbroken ? '*' : '') + ' (' + x.p.balls + ')', bold: true }];
        }), { keep: true });
      y += 5;
    }
    var fastest = allBat.filter(function (x) { return x.b.balls >= 10; }).sort(function (a, b) { return b.b.runs / b.b.balls - a.b.runs / a.b.balls; })[0];
    var mostSix = allBat.slice().sort(function (a, b) { return b.b.sixes - a.b.sixes; })[0];
    var thrifty = allBowl.filter(function (x) { return x.w.ballsBowled >= 12; }).sort(function (a, b) { return a.w.runs / a.w.ballsBowled - b.w.runs / b.w.ballsBowled; })[0];
    var facts = [];
    if (fastest) facts.push(['Fastest innings', fastest.b.name, 'SR ' + fastest.b.sr + '  ·  ' + fastest.b.runs + ' off ' + fastest.b.balls]);
    if (mostSix && mostSix.b.sixes) facts.push(['Most sixes', mostSix.b.name, plural(mostSix.b.sixes, 'six', 'sixes')]);
    if (thrifty) facts.push(['Best economy', thrifty.w.name, 'Econ ' + thrifty.w.econ + '  ·  ' + thrifty.w.overs + ' ov']);
    if (facts.length) {
      h2('Match Facts', null, '', 24);
      var fw = (CW - (facts.length - 1) * 4) / facts.length;
      facts.forEach(function (f, i) {
        var fx = MX + i * (fw + 4);
        fill(C.soft); draw(C.line); doc.setLineWidth(0.2); doc.roundedRect(fx, y, fw, 22, 1.2, 1.2, 'FD');
        T(f[0].toUpperCase(), fx + 4, y + 5.8, { size: 7.5, bold: true, color: C.dim });
        T(f[1], fx + 4, y + 12.8, { size: 12, bold: true, color: C.ink, maxW: fw - 8 });
        T(f[2], fx + 4, y + 18.2, { size: 8.5, color: C.dim, maxW: fw - 8 });
      });
      y += 28;
    }
    // the two captains sign
    h2('Match Officials', null, '', 32);
    var off = ['A', 'B'].map(function (k) { var t = m.teams[k]; return [t.captain ? t.captain + ' (' + t.name + ')' : t.name, 'Captain']; });
    table([{ h: 'No', w: 12, align: 'center' }, { h: 'Name', w: 92, wrap: true, bold: true }, { h: 'Role', w: 30 }, { h: 'Signature', w: CW - 134 }],
      off.map(function (o, i) { return [i + 1, o[0], o[1], '']; }), { rowH: 12, keep: true });

    /* ======================= APPENDIX — EVERY BALL, AS RECORDED ======================= */
    // Bowler Type & Pitch Map on and something recorded: every delivery of
    // each innings with an analysis, in the order bowled. Landscape pages, so
    // every column reads at full size; the column names repeat on each page.
    var anInns = DAN && PMOD ? m.innings.filter(function (i) { return i.analysis && i.analysis.recorded > 0; }) : [];
    if (anInns.length) {
      landscape(true);
      newPart('Ball-by-Ball Analysis', 'Appendix  ·  every delivery as recorded', 'Appendix - ball by ball', true);
      note('Every delivery of each innings with an analysis, in the order it was bowled, with what the scorer recorded for it ("-" = not recorded). Lines and lengths as the batter saw them, on the bowler\'s own scale; directions as the batter played them. Runs and results are the scorecard\'s own.');
      anInns.forEach(function (inn) {
        var c = colOf(inn.team), byName = {}, A = inn.analysis;
        inn.bowling.forEach(function (w) { byName[lower(w.name)] = w; });
        h2(inn.teamName + ' batting  ·  ' + inn.label, c, A.analysed + ' of ' + plural(A.total, 'ball') + ' analysed (' + A.coverage + '%)', 30);
        var dash = function (v) { return v ? { t: v } : { t: '-', color: C.faint }; };
        var LINE_SHORT = { wideoff: 'Wide off', outoff: 'Outside off', off: 'Off stump', midoff: 'Middle & off', middle: 'Middle', midleg: 'Middle & leg', leg: 'Leg stump', outleg: 'Outside leg', wideleg: 'Wide leg' };
        var overOf = function (r) { var o = parseInt(String(r.over || '').split('.')[0], 10); return isNaN(o) ? 0 : o; };
        // every column at one size, the short names a scorer uses; the overs shaded in turn
        table([{ h: 'Ball', w: 13, bold: true }, { h: 'Bowler', w: 26, wrap: true }, { h: 'Batter', w: 26, wrap: true }, { h: 'Side', w: 14 },
          { h: 'Type', w: 24, wrap: true }, { h: 'Variation', w: 26, wrap: true }, { h: 'Line', w: 22, wrap: true }, { h: 'Length', w: 26, wrap: true },
          { h: 'Batter did', w: 23, wrap: true }, { h: 'Shot', w: 24, wrap: true }, { h: 'Direction', w: 25, wrap: true }, { h: 'Result', w: 18, wrap: true }],
          A.rows.map(function (r) {
            var w = byName[lower(r.bowler)], pm = w && w.pitch, kind = pm && pm.kind === 'spin' ? 'spin' : 'pace';
            var res = r.outcome === 'wicket'
              ? { t: 'WICKET', bold: true, color: C.wkt, sub: String(r.result || '').replace(/^WICKET\s*\S?\s*/, '') || null, subColor: C.wkt }
              : { t: r.result, bold: r.outcome === 'four' || r.outcome === 'six', color: C.text };
            return [r.over, r.bowler || '-', r.striker || '-', dash(r.side ? (r.side === 'over' ? 'Over' : 'Around') : ''),
              dash(pm && pm.profile ? PMOD.profileShort(pm.profile) : ''), dash(r.varShort != null ? r.varShort : r.variation),
              dash(r.line ? (LINE_SHORT[r.line] || anLineLabel(r.line)) : ''), dash(r.length ? anLenLabel(r.length, kind) : ''),
              dash(r.respShort != null ? r.respShort : r.response), dash(r.shot), dash(r.dir), res];
          }), { accent: c, size: 8.4, rowH: 6.2, band: function (i) { return overOf(A.rows[i]) % 2 === 1; } });
        y += 4;
      });
      landscape(false);
    }

    // the footer on every page: the brand bottom left, the page number bottom right (each page's own size)
    var n = doc.getNumberOfPages();
    var gen = new Date(m.generatedAt || Date.now());
    var genText = dateText(isoOf(gen)) + ', ' + clockText(gen.getTime());
    for (var p = 1; p <= n; p++) {
      doc.setPage(p);
      var pw = doc.internal.pageSize.getWidth(), ph = doc.internal.pageSize.getHeight();
      draw(C.line); doc.setLineWidth(0.25); doc.line(MX, ph - 13, pw - MX, ph - 13);
      var bw0 = T(BRAND.name, MX, ph - 8.2, { size: 7.5, bold: true, color: C.dim });
      T('Match report  ·  generated ' + genText, MX + bw0 + 2.5, ph - 8.2, { size: 7.5, color: C.faint, maxW: 110 });
      T('Page ' + p + ' of ' + n, pw - MX, ph - 8.2, { size: 7.5, bold: true, color: C.dim, align: 'right' });
    }
    // the report's bookmarks: every part (and each bowler's page), for the PDF viewer's side panel
    try {
      if (doc.outline) marks.forEach(function (mk) {
        var node = doc.outline.add(null, pdfSafe(mk.title), { pageNumber: mk.page });
        (mk.kids || []).forEach(function (kd) { doc.outline.add(node, pdfSafe(kd.title), { pageNumber: kd.page }); });
      });
    } catch (e) { /* a viewer without them still has the pages */ }
    return doc;
  }

  return {
    ZONES: ZONES, R_IN: R_IN, R_OUT: R_OUT,
    batRunsOf: batRunsOf, wagonOf: wagonOf, buildModel: buildModel, howOutShort: howOutShort,
    drawWagonWheel: drawWagonWheel, buildExcel: buildExcel, buildPdf: buildPdf, pdfSafe: pdfSafe,
    oversToBalls: oversToBalls, clockText: clockText, dayPart: dayPart, dateText: dateText,
    _internal: { zoneRange: zoneRange, polar: polar, shotPoint: shotPoint }
  };
});
