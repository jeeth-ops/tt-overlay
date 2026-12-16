// 🏏📑 THE MATCH REPORT'S BALL-BY-BALL ANALYSIS — what /match-report.js makes
// of the Delivery Analysis (Bowler Type & Pitch Map on), from the saved balls:
//   • the numbers: each bowler's analysis agrees with the scorecard (runs,
//     wickets); only what was recorded on a ball is counted — a variation in
//     the profile that was never tagged is not there; a ball left alone is
//     never a miss; a direction is a marked spot, never worked out from the
//     runs; every coach's note names its sample and none is made from under
//     6 balls
//   • the PDF (when jspdf is installed — MR_LIBS=<dir holding node_modules>):
//     after each bowler's pitch page, their "ball by ball" pages, bookmarked
//     under their side's bowling; the Ball-by-Ball appendix last, on
//     landscape pages, every ball of each innings with an analysis, the
//     column names on every page; every page numbered
//   • the four switches: wagon wheel on/off × analysis on/off — the wheel's
//     spot is the direction when both are on (one record); with the wheel
//     off the batters' wheels come from the analysis's own ground; with the
//     analysis off, nothing of it anywhere; both off, the report of old
//   • nothing recorded ball by ball (or only pitch marks): the report is
//     what it was, page for page
//
//   MR_LIBS=<dir> node test/cricket/delivery-analysis-report-test.js
'use strict';
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const M = require('../../match-report.js');
const PM = require('../../pitch-map.js');
const DA = require('../../delivery-analysis.js');
const { makeMatch } = require('./match-report-fixture.js');

let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
function lib(name){
  for(const d of [process.env.MR_LIBS, ROOT].filter(Boolean)){
    try{ return require(require.resolve(name, { paths: [d] })); }catch(e){ /* next */ }
  }
  return null;
}
const clone = (o) => JSON.parse(JSON.stringify(o));

const PROFILES = [
  { name: 'Jugraj Mehta', profile: { arm: 'R', type: 'offspin', variations: ['doosra', 'armball'] } },
  { name: 'Het Patel', profile: { arm: 'L', type: 'lao', variations: ['armball'] } },
  { name: 'Yuvraj Desai', profile: { arm: 'R', type: 'fast', variations: ['yorker', 'bouncer', 'slower'] } },
  { name: 'Iqbal Abdullah', profile: { arm: 'L', type: 'fastmed', variations: [] } },
  { name: 'Shubham Mane', profile: { arm: 'R', type: 'legspin', variations: ['googly', 'topspinner'] } },
  { name: 'Viraj Jadhav', profile: { arm: 'L', type: 'fastmed', variations: ['inswing', 'outswing', 'slower'] } }
];
const KIND = {};
PROFILES.forEach(p => { KIND[p.name] = PM.groupOf(PM.cleanProfile(p.profile)); });
const rng = (seed) => { let s = seed; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };
const pick = (r, list) => list[Math.floor(r() * list.length)];

// pitch marks on most balls (seeded)
function marks(snap, seed){
  const r = rng(seed);
  snap.balls.forEach(b => {
    if(b.ballType === 'PEN' || b.ballType === 'Wd' || b.ballType === 'WdW' || r() < 0.12) return;
    const hand = (snap.hands || {})[b.striker] === 'L' ? 'L' : 'R', k = KIND[b.bowler] || 'pace';
    if(r() < 0.03){ b.pitch = PM.cleanPitch({ ft: true, hand, k }); return; }
    const off = (r() - 0.35) * 0.9;
    b.pitch = PM.cleanPitch({ x: hand === 'L' ? off : -off, y: k === 'spin' ? 2 + r() * 6 : 2.5 + r() * 9.5, hand, k });
  });
  return snap;
}
// the scorer's answers, ball by ball (seeded); o.keep: only these balls; o.skip: the share left unanswered
function answers(snap, seed, o){
  o = o || {};
  const r = rng(seed), side = {};
  snap.balls.forEach(b => {
    if(b.ballType === 'PEN' || (o.keep && !o.keep(b)) || r() < (o.skip || 0.1)) return;
    const hand = (snap.hands || {})[b.striker] === 'L' ? 'L' : 'R', k = KIND[b.bowler] || 'pace', a = {};
    if(!side[b.bowler]) side[b.bowler] = r() < 0.7 ? 'over' : 'around';
    a.side = r() < 0.85 ? side[b.bowler] : (side[b.bowler] === 'over' ? 'around' : 'over');
    if(k === 'spin'){ if(r() < 0.8) a.spin = pick(r, ['offbreak', 'offbreak', 'doosra', 'topspinner', 'slider']); }
    else { if(r() < 0.7) a.swing = pick(r, ['inswing', 'outswing', 'outswing', 'noswing']); if(r() < 0.45) a.pace = pick(r, ['normal', 'normal', 'offcutter']); }
    const wide = b.ballType === 'Wd' || b.ballType === 'WdW';
    if(!wide && r() < 0.92){
      const bat = M.batRunsOf(b);
      if(bat >= 4) a.response = pick(r, ['controlled', 'aggressive', 'edged']);
      else if(bat > 0) a.response = pick(r, ['controlled', 'mistimed', 'edged']);
      else a.response = pick(r, ['beaten', 'left', 'left', 'defended', 'playmiss']);
      const shots = { controlled: ['coverdrive', 'flick', 'squarecut'], aggressive: ['lofted', 'pull', 'slog'], mistimed: ['pull', 'flick'], defended: ['fwddef', 'backdef'], playmiss: ['coverdrive'] }[a.response];
      if(shots && r() < 0.9) a.shot = pick(r, shots);
      if(a.response === 'edged') a.edge = pick(r, ['outside', 'inside']);
      const stroke = ['controlled', 'aggressive', 'mistimed', 'edged'].includes(a.response);
      // a boundary with no spot marked keeps no direction: it is never worked out from the four
      if(stroke && !(b.shot && b.shot.zone) && !(bat >= 4 && r() < 0.3)){
        if(r() < 0.05) a.dir = { region: 'other', text: 'over the keeper', hand };
        else { const p = DA.pointAt(r() * 360, bat >= 4 ? 1 : 0.25 + r() * 0.6, hand); a.dir = { x: p[0], y: p[1], hand }; }
      }
    }
    const clean = DA.cleanAnalysis(a);
    if(clean) b.analysis = clean;
  });
  return snap;
}
const on = (snap, profiles) => Object.assign(snap, { pitchMap: { on: true, profiles: profiles || PROFILES } });
const noWheel = (snap) => { snap.balls.forEach(b => { delete b.shot; }); return snap; };
const base = () => marks(makeMatch({ seed: 7 }), 3);
const bowlers = (m) => m.innings.reduce((a, i) => a.concat(i.bowling.map(w => ({ inn: i, w }))), []);

/* ---------------- the numbers ---------------- */
function modelSuite(){
  console.log('\n######## the numbers ########');
  const snap = on(answers(base(), 41));
  const m = M.buildModel(clone(snap));
  eq('the analysis is on in the model', m.analysis && m.analysis.on, true);
  const all = bowlers(m).filter(x => x.w.an);
  eq('every bowler of both sides has an analysis summary', all.length, bowlers(m).length);
  eq('…which agrees with the scorecard: runs conceded and wickets, bowler by bowler',
    all.filter(x => x.w.an.all.runs !== x.w.runs || x.w.an.all.wickets !== x.w.wickets).map(x => x.w.name), []);
  const ballsOf = (x) => snap.balls.filter(b => b.innings === x.inn.no && b.bowler === x.w.name && b.ballType !== 'PEN');
  eq('"recorded" is the balls with an answer on them, no more', all.filter(x => x.w.an.recorded !== ballsOf(x).filter(b => b.analysis).length).map(x => x.w.name), []);
  // variations: only what was tagged on a ball
  const tagged = (x) => { const t = {}; ballsOf(x).forEach(b => DA.tagsOf(b.analysis).forEach(g => { t[g.id] = (t[g.id] || 0) + 1; })); return t; };
  eq('variations: each counted as tagged on the balls, nothing from the profile', all.filter(x => JSON.stringify(Object.keys(x.w.an.tags).sort().map(k => [k, x.w.an.tags[k].n])) !== JSON.stringify(Object.keys(tagged(x)).sort().map(k => [k, tagged(x)[k]]))).map(x => x.w.name), []);
  const yd = all.find(x => x.w.name === 'Yuvraj Desai');
  eq('…a profile\'s variation never tagged (Yuvraj Desai\'s slower ball) is not there', !!yd && !yd.w.an.tags.slower, true);
  // the batters: a leave is never a miss
  const resp = (x, ids) => ballsOf(x).filter(b => b.analysis && ids.includes(b.analysis.response)).length;
  eq('missed = beaten + played and missed, out of the balls played at (a leave is not played at)',
    all.filter(x => x.w.an.misses !== resp(x, ['beaten', 'playmiss']) || x.w.an.playedAt !== resp(x, ['beaten', 'playmiss', 'defended', 'edged', 'controlled', 'aggressive', 'mistimed'])).map(x => x.w.name), []);
  eq('…left alone counted on its own', all.filter(x => x.w.an.leaves !== resp(x, ['left'])).map(x => x.w.name), []);
  // directions: a marked spot (the wheel's or the analysis's), never the runs
  const dirs = (x) => ballsOf(x).filter(b => (b.analysis && b.analysis.dir) || (b.shot && b.shot.zone && (M.batRunsOf(b) > 0 || (b.analysis && DA.contactOf && DA.contactOf(b) === true)))).length;
  const fourNoSpot = snap.balls.filter(b => M.batRunsOf(b) >= 4 && !(b.shot && b.shot.zone) && !(b.analysis && b.analysis.dir));
  eq('a boundary with no spot marked has no direction: never worked out from the four', fourNoSpot.length > 0 && fourNoSpot.every(b => !DA.directionOf(b)), true);
  eq('the directions counted are the marked spots', all.filter(x => x.w.an.dirKnown > dirs(x)).map(x => x.w.name), []);
  // the coach's notes
  const notes = all.reduce((a, x) => a.concat(x.w.an.notes || []), []);
  eq('coach\'s notes: there are some, each with its sample, none from under 6 balls', [notes.length > 5, notes.every(n => n.n >= 6 && typeof n.t === 'string' && n.t.length > 10)], [true, true]);
  eq('each innings: its analysis, every ball as a row', m.innings.map(i => i.analysis && i.analysis.rows.length === snap.balls.filter(b => b.innings === i.no && b.ballType !== 'PEN').length), m.innings.map(() => true));
  // a Super Over's balls: their answers stay on them, but they are not the innings' spell
  const so = clone(snap);
  so.balls.push({ innings: 3, battingTeam: 'A', over: '0.1', ballType: '4', runs: 4, striker: 'Aman Khan', bowler: 'Yuvraj Desai', superOverId: 'X-SO1', phase: 'SUPER_OVER',
    bowlerFacts: { legal: true, runs: 4 }, deliveryId: 'X-SO1-1', analysis: { side: 'over', swing: 'inswing', response: 'aggressive', shot: 'pull', dir: { x: 0.5, y: -0.4, hand: 'R' } } });
  const sm = M.buildModel(so);
  const ydIn = (mm) => bowlers(mm).find(x => x.w.name === 'Yuvraj Desai' && x.w.an);
  eq('a Super Over ball\'s answer is not counted in the innings\' analysis, nor a row of it',
    [ydIn(sm).w.an.recorded, ydIn(sm).w.an.total, sm.innings.map(i => i.analysis && i.analysis.rows.length)],
    [ydIn(m).w.an.recorded, ydIn(m).w.an.total, m.innings.map(i => i.analysis && i.analysis.rows.length)]);
  const soS = DA.summarise(so.balls.filter(x => !PM.isRegulation(x)), { superOver: true });
  eq('…it is the Super Over\'s own (the dashboard\'s "Super overs")', [soS.total, soS.recorded, soS.shots.pull && soS.shots.pull.bat], [1, 1, 4]);
  // pitch marks alone are not an analysis
  const pm = M.buildModel(on(base()));
  eq('pitch marks alone: nothing recorded ball by ball', bowlers(pm).every(x => !x.w.an || x.w.an.recorded === 0) && pm.innings.every(i => !i.analysis || i.analysis.recorded === 0), true);
  return { snap };
}

/* ---------------- the PDF ---------------- */
function pdfSuite(ctx){
  console.log('\n######## the PDF ########');
  const jspdf = lib('jspdf');
  if(!jspdf){ console.log('  SKIP  PDF checks — jspdf not installed (set MR_LIBS)'); return; }
  const { spyPdf } = require('./pdf-spy');
  const run = (snap) => { const m = M.buildModel(clone(snap)); const r = spyPdf(jspdf, M, m, {}); r.model = m; return r; };
  const flow = (r) => r.parts.map(p => p.title);
  // the landscape pages, as the file itself records them (A4 on its side: 841.89 × 595.28 pt)
  const land = (r) => (r.bytes.toString('latin1').match(/\/MediaBox \[0 0 841\.8\d* 595\.2\d*\]/g) || []).length;
  const anKids = (r) => r.kids.filter(k => / - ball by ball$/.test(k.title));
  const COLS = ['Ball', 'Bowler', 'Batter', 'Side', 'Type', 'Variation', 'Line', 'Length', 'Batter did', 'Shot', 'Direction', 'Result'];

  // both on: the wagon wheel's spots are the directions
  const both = run(ctx.snap);
  const withAn = bowlers(both.model).filter(x => x.w.an && x.w.an.recorded > 0);
  eq('both on: a "ball by ball" page for every bowler with an answer recorded', anKids(both).map(k => k.title).sort(), withAn.map(x => M.pdfSafe(x.w.name) + ' - ball by ball').sort());
  eq('…bookmarked under their side\'s bowling, right after their pitch page', anKids(both).every(k => {
    const name = k.title.replace(/ - ball by ball$/, ''), pitch = both.kids.find(p => p.title === name && p.part === k.part);
    return /bowling$/.test(k.part) && pitch && k.pg === pitch.pg + 1;
  }), true);
  const anPages = [...new Set(both.texts.filter(x => x.t === 'Over or Around the Wicket').map(x => x.pg))];
  eq('…each with its sections: the side, the variations, the batters, the shots and where they went, length by line, the notes',
    ['Over or Around the Wicket', 'Variations Bowled', 'What the Batters Did', 'Length by Line', 'Coach\'s Notes'].map(t => both.count(t))
      .concat([both.count('Shots and Where They Went') + both.count('Where the Shots Went')]),
    [withAn.length, withAn.length, withAn.length, withAn.length, withAn.length, withAn.length]);
  eq('…the analysis\'s own ground, its regions named round the rope', ['Backward point', 'Fine third man', 'Extra cover', 'Midwicket'].every(t => both.texts.some(x => x.t === t && x.size === 7)), true);
  eq('…every note with its sample', both.texts.filter(x => /\(sample: \d+ balls?\)$/.test(x.t)).length >= withAn.length, true);
  const app = both.parts.find(p => p.title === 'Appendix - ball by ball');
  eq('the appendix: the last part', !!app && flow(both)[flow(both).length - 1] === 'Appendix - ball by ball', true);
  const appPages = []; for(let p = app.pg; p <= both.pages; p++) appPages.push(p);
  eq('…on landscape pages, all of its own (and no other)', land(both), appPages.length);
  eq('…the column names on every one of its pages', appPages.every(p => COLS.every(c => both.texts.some(x => x.pg === p && x.t === c && x.size === 7.6))), true);
  const rows = both.texts.filter(x => x.pg >= app.pg && Math.abs(x.x - 17.4) < 0.01 && x.size === 8.4 && /^\d+\.\d+$/.test(x.t)).length;
  eq('…every ball of each innings, in its own row', rows, both.model.innings.reduce((s, i) => s + (i.analysis && i.analysis.recorded ? i.analysis.rows.length : 0), 0));
  eq('…a wicket says how', both.texts.some(x => x.pg >= app.pg && x.t === 'WICKET') && both.texts.some(x => x.pg >= app.pg && x.size === 7.5 && /^(caught|bowled|lbw|run out|stumped)/.test(x.t)), true);
  eq('every page numbered, a landscape page\'s number at its own right edge', [both.count('Page 1 of ' + both.pages), both.texts.filter(x => /^Page \d+ of \d+$/.test(x.t)).length,
    both.texts.filter(x => x.pg >= app.pg && /^Page \d+ of \d+$/.test(x.t)).every(x => Math.abs(x.x - 282) < 0.01)], [1, both.pages, true]);
  eq('every page has its title (no blank page)', Object.keys(both.titles).length, both.pages - 1);
  eq('nothing reads NaN, undefined or null', both.texts.filter(x => /\bNaN\b|undefined|\bnull\b/.test(x.t)).map(x => x.t), []);
  const small = both.texts.filter(x => (anPages.includes(x.pg) || x.pg >= app.pg) && x.size < 7);
  eq('no text under 7 pt on the analysis pages or the appendix', small.map(x => x.t + '@' + x.size), []);
  eq('a real PDF file, still small (' + Math.round(both.bytes.length / 1024) + ' KB)', [both.bytes.slice(0, 5).toString(), both.bytes.length < 1500 * 1024], ['%PDF-', true]);

  // the switches
  const offSnap = clone(ctx.snap); offSnap.pitchMap = null;
  const anOff = run(offSnap);
  eq('wagon wheel on, analysis off: no analysis anywhere', [anKids(anOff).length, anOff.has('Over or Around the Wicket'), flow(anOff).includes('Appendix - ball by ball'), land(anOff)], [0, false, false, 0]);
  const old = run(makeMatch({ seed: 7 }));
  eq('…the report of a match with no analysis, page for page', [anOff.pages, flow(anOff)], [old.pages, flow(old)]);
  const wwOff = run(on(answers(noWheel(base()), 41)));
  const wwOffNoAn = run(noWheel(makeMatch({ seed: 7 })));
  const drawn = (r) => r.wheels.filter(w => !w.empty).length;
  eq('wagon wheel off, analysis on: the batters\' wheels drawn from the analysis\'s own ground', [drawn(wwOffNoAn), drawn(wwOff) > 5], [0, true]);
  eq('…and the analysis pages all there', anKids(wwOff).length, bowlers(wwOff.model).filter(x => x.w.an && x.w.an.recorded > 0).length);
  eq('both off: the report of old', [wwOffNoAn.pages, flow(wwOffNoAn)], [run(noWheel(makeMatch({ seed: 7 }))).pages, flow(old)]);
  eq('both on: one direction a ball — the wheel\'s spot, no second record', ctx.snap.balls.filter(b => b.shot && b.shot.zone && b.analysis && b.analysis.dir).length, 0);

  // nothing recorded ball by ball: as it was
  const none = run(on(makeMatch({ seed: 7 })));
  const offPlain = run(makeMatch({ seed: 7 }));
  eq('switched on, nothing recorded: the report as with it off, page for page', [none.pages, flow(none)], [offPlain.pages, flow(offPlain)]);
  const pitchOnly = run(on(base()));
  eq('pitch marks only (an older match): no analysis pages, no appendix', [anKids(pitchOnly).length, flow(pitchOnly).includes('Appendix - ball by ball'), pitchOnly.has('Over or Around the Wicket')], [0, false, false]);

  // a partial record: the first innings only, not every bowler
  const part = run(on(answers(base(), 9, { keep: b => b.innings === 1 && b.bowler !== 'Het Patel', skip: 0.35 })));
  const partAn = bowlers(part.model).filter(x => x.w.an && x.w.an.recorded > 0);
  eq('partial: pages only for the bowlers with an answer recorded', [anKids(part).map(k => k.title).sort(), partAn.every(x => x.inn.no === 1 && x.w.name !== 'Het Patel')],
    [partAn.map(x => M.pdfSafe(x.w.name) + ' - ball by ball').sort(), true]);
  const partApp = part.parts.find(p => p.title === 'Appendix - ball by ball');
  eq('…the appendix has the first innings only', [!!partApp, part.texts.some(x => x.pg >= (partApp ? partApp.pg : 1e9) && /Second Innings/.test(x.t))], [true, false]);
  eq('…how much of each spell was analysed, as counted', partAn.every(x => part.has(x.w.an.analysed + ' of ' + x.w.an.total + ' balls analysed (' + x.w.an.coverage + '%)')), true);

  // a name outside the PDF font never breaks it
  const odd = clone(ctx.snap);
  odd.balls.filter(b => b.bowler === 'Jugraj Mehta').forEach(b => { b.bowler = 'जुगराज “Jug” Mehta'; });
  odd.innings.forEach(i => (i.bowling || []).forEach(w => { if(w.name === 'Jugraj Mehta') w.name = 'जुगराज “Jug” Mehta'; }));
  let okOdd = true; try{ run(odd).bytes.length; }catch(e){ okOdd = false; console.log(e); }
  eq('a name outside the PDF font never breaks the analysis pages', okOdd, true);
}

const ctx = modelSuite();
pdfSuite(ctx);
console.log(`\n================ ${pass} passed, ${fail} failed ================`);
process.exit(fail ? 1 : 0);
