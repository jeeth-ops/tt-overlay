/* ================================================================
   🏷️ MATCH BREAK HIGHLIGHTS — what a clip's graphic says.

   One file, two readers, so they can never disagree:
     - the Clipper Helper's playout (require): it works out every
       caption here and sends the on-air graphics page in vMix finished
       words only; also its vMix input names and its status;
     - the operator's Match Break page and its preview (served by the
       website at /break-graphics/labels.js).

   Everything here comes from the clip's own stored metadata (the ball
   the scorer recorded) — never guessed. What is not known is left out:
   a wide to the boundary never becomes a batter's FOUR, a wicket never
   names a bowler for a run out.

   Written for old browsers (vMix's own): no modern syntax.
   ================================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ASLBreakLabels = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function str(v) { return v == null ? '' : String(v).replace(/\s+/g, ' ').trim(); }
  function upper(v) { return str(v).toUpperCase(); }
  function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
  function ordinal(n) {
    var v = Math.round(Number(n));
    if (!isFinite(v) || v <= 0) return '';
    var t = v % 100;
    var s = (t >= 11 && t <= 13) ? 'TH' : ({ 1: 'ST', 2: 'ND', 3: 'RD' }[v % 10] || 'TH');
    return v + s;
  }

  // "12TH OVER · BALL 4" from the scoring engine's numbers (over = overs
  // already bowled, ballInOver = 1…6 within the current one).
  function overText(clip) {
    var over = num(clip && clip.over), ball = num(clip && clip.ballInOver);
    if (over == null || over < 0) return '';
    var o = ordinal(Math.floor(over) + 1) + ' OVER';
    return ball != null && ball > 0 ? o + ' \u00b7 BALL ' + Math.floor(ball) : o;
  }
  function inningsText(clip) {
    var n = num(clip && clip.innings);
    return n && n >= 1 ? ordinal(n) + ' INNINGS' : '';
  }

  function dismissalOf(clip) {
    var t = str(clip && clip.dismissalType);
    if (!t) {
      var m = /WICKET\s*[\u2014-]\s*([^()]+)/i.exec(str(clip && clip.outcome));
      if (m) t = str(m[1]);
    }
    return t;
  }
  // The dismissal as a scorecard writes it: "c Smith b Cummins", "lbw b
  // Starc", "run out (Jadeja)". Only what the scorer recorded: no fielder,
  // no "c Smith"; a run out never credits the bowler.
  function howOut(how, bowler, fielder) {
    var h = str(how).toLowerCase();
    var b = bowler ? ' b ' + bowler : '';
    if (/^bowled$/.test(h)) return bowler ? 'b ' + bowler : 'Bowled';
    if (/^lbw$/.test(h)) return 'lbw' + b;
    if (/^(caught (and|&) bowled|c ?& ?b)$/.test(h)) return bowler ? 'c & b ' + bowler : 'Caught and bowled';
    if (/^caught$/.test(h)) {
      if (fielder && bowler && fielder.toLowerCase() === bowler.toLowerCase()) return 'c & b ' + bowler;
      return fielder ? 'c ' + fielder + b : (bowler ? 'Caught' + ' \u00b7' + b : 'Caught');
    }
    if (/^stumped$/.test(h)) return fielder ? 'st ' + fielder + b : (bowler ? 'Stumped \u00b7' + b : 'Stumped');
    if (/^run ?out$/.test(h)) return fielder ? 'run out (' + fielder + ')' : 'Run out';
    if (/^hit wicket$/.test(h)) return 'hit wicket' + b;
    return how ? str(how) : (bowler ? 'b ' + bowler : '');
  }

  // → { kind, headline, name, detail, over, innings, teamKey, list }
  //   kind: six | four | wicket | extra | highlight (picks the colour).
  //   headline is in capitals; name and detail are as the scorer typed
  //   them (the graphic sets the case).
  function describe(clip) {
    clip = clip || {};
    var et = upper(clip.eventType);
    var out = str(clip.outcome);
    var lo = out.toLowerCase();
    var striker = str(clip.striker), bowler = str(clip.bowler), fielder = str(clip.fielder);
    var r = { kind: 'highlight', headline: 'HIGHLIGHT', name: '', detail: '', over: overText(clip), innings: inningsText(clip), teamKey: clip.battingTeam === 'A' || clip.battingTeam === 'B' ? clip.battingTeam : null, list: '' };
    var bowlerLine = bowler ? 'Bowler: ' + bowler : '';

    var isWicket = (et === 'WICKET' || /^wicket/i.test(out)) && !/retired/i.test(out);
    if (isWicket) {
      r.kind = 'wicket';
      r.headline = 'WICKET!';
      r.name = str(clip.dismissedPlayer) || striker;
      var d = howOut(dismissalOf(clip), bowler, fielder);
      if (/\(wide\)/i.test(out)) d = (d ? d + ' \u00b7 ' : '') + 'off a wide';
      else if (/\(no ball\)/i.test(out)) d = (d ? d + ' \u00b7 ' : '') + 'off a no ball';
      r.detail = d;
    } else if (/^wide/.test(lo)) {
      // the runs are extras: no batter is credited with them
      r.kind = 'extra'; r.headline = upper(out); r.detail = bowlerLine;
    } else if (/^no ball/.test(lo)) {
      r.kind = 'extra'; r.headline = upper(out.replace(/\s*\(boundary\)\s*$/i, ''));
      // "No Ball 4/6" — the batter hit it; "No Ball + 4 byes" — nobody did
      if (/^no ball\s*[46]$/i.test(out) && striker) { r.name = striker; r.detail = bowler ? 'off ' + bowler : ''; }
      else r.detail = bowlerLine;
    } else if (/^(leg )?bye/.test(lo)) {
      r.kind = 'extra'; r.headline = upper(out); r.detail = bowlerLine;
    } else if (/^overthrow/.test(lo)) {
      r.kind = et === 'SIX' ? 'six' : et === 'FOUR' ? 'four' : 'extra';
      r.headline = upper(out); r.name = striker; r.detail = bowler ? 'off ' + bowler : '';
    } else if (et === 'SIX' || /^six$/i.test(out)) {
      r.kind = 'six'; r.headline = 'SIX!'; r.name = striker; r.detail = bowler ? 'off ' + bowler : '';
    } else if (et === 'FOUR' || /^four$/i.test(out)) {
      r.kind = 'four'; r.headline = 'FOUR!'; r.name = striker; r.detail = bowler ? 'off ' + bowler : '';
    } else {
      // a HIGHLIGHTS-button clip: what the scorer recorded for that ball
      r.name = striker;
      var said = /^(\d+ runs?|dot ball)$/i.test(out) ? out : '';
      r.detail = [said, bowlerLine].filter(Boolean).join(' \u00b7 ');
    }
    r.list = [r.headline.replace(/!$/, ''), r.name, r.over ? r.over.replace(' \u00b7 ', ', ').toLowerCase() : ''].filter(Boolean).join(' \u00b7 ');
    return r;
  }
  function titleCase(s) {
    return str(s).toLowerCase().replace(/(^|[\s'-])([a-z])/g, function (m, a, b) { return a + b.toUpperCase(); });
  }

  var BREAKS = { LUNCH: 'LUNCH BREAK', TEA: 'TEA BREAK', INNINGS: 'INNINGS BREAK', DRINKS: 'DRINKS BREAK', RAIN: 'RAIN DELAY', MATCH: 'MATCH BREAK' };
  function breakTitle(type, custom) {
    var t = upper(type);
    if (t === 'CUSTOM') return upper(custom).slice(0, 40) || 'MATCH BREAK';
    return BREAKS[t] || 'MATCH BREAK';
  }

  return { describe: describe, overText: overText, inningsText: inningsText, ordinal: ordinal, breakTitle: breakTitle, BREAKS: BREAKS, titleCase: titleCase };
});
