// 📊 LEAD / TRAIL, TARGET and CUSTOM MULTIPLE INNINGS on the Cricket Panel.
//
// Scored on the REAL panel (cricket-panel.html in jsdom) the way an operator
// does — recordBall, Declare, Start Next Innings — and read back from the
// one place both the panel and the overlay take it from (matchSituation(),
// sent to the overlay with the state as situation — never kept in the
// state itself), and from the panel's own
// Situation box in Match Setup:
//   1. a Test: A 250, B 400, A's 2nd innings — TRAIL BY 150, SCORES LEVEL,
//      LEAD BY 1, LEAD BY 101; A declare at 200 → B's 4th-innings target 51,
//      the runs needed as B score; a correction to the 1st innings total moves
//      the lead AND the target; a declared and an all-out innings both count
//   2. the two Match Setup switches: off → nothing of it is sent (the overlay
//      shows nothing), on again → back; a T20 chase is never switched off
//   3. a Custom match with multiple innings OFF (the default, and an older
//      saved Custom match with no setting): one innings a side, as always
//   4. a Custom match with multiple innings ON: four innings with the
//      Custom overs per innings, declare / draw, each innings its own card,
//      the 4th-innings target; the switch is locked after the 1st innings
//
//   node test/cricket/lead-target-test.js     (npm install --no-save jsdom)
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function boot(file, url){
  let html = fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
  html = html.replace(/<script[^>]*\bsrc=[^>]*><\/script>/g, '');
  const vc = new VirtualConsole();
  const errors = [];
  vc.on('jsdomError', e => errors.push(e.message));
  const sent = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', pretendToBeVisual: true, url, virtualConsole: vc,
    beforeParse(w){
      w.io = () => ({ on(){}, emit(ev, d){ sent.push([ev, d]); }, connected: false, disconnect(){}, io: { on(){} } });
      w.fetch = () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ success: false }) });
      w.alert = () => {}; w.confirm = () => true;
      w.firebase = undefined;
      w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener(){}, removeListener(){}, addEventListener(){}, removeEventListener(){} }));
      Object.defineProperty(w.navigator, 'mediaDevices', { value: { enumerateDevices: () => Promise.resolve([]), getUserMedia: () => Promise.reject(new Error('no camera')) } });
      w.HTMLMediaElement.prototype.play = () => Promise.resolve();
      w.HTMLMediaElement.prototype.pause = () => {};
      w.IntersectionObserver = w.IntersectionObserver || class { observe(){} unobserve(){} disconnect(){} };
      w.ResizeObserver = w.ResizeObserver || class { observe(){} unobserve(){} disconnect(){} };
      w.scrollTo = () => {};
      w.crypto = w.crypto || {};
      if(!w.crypto.randomUUID) w.crypto.randomUUID = () => 'uuid-' + Math.random().toString(36).slice(2);
    }
  });
  return { w: dom.window, E: (c) => dom.window.eval(c), errors, sent,
    text: (s) => { const el = dom.window.document.querySelector(s); return el ? el.textContent.replace(/\s+/g, ' ').trim() : null; } };
}
const realErrors = (errs) => errs.filter(e => !/Could not parse CSS|Not implemented/.test(e));

async function main(){
  const P = boot(process.env.PANEL || 'cricket-panel.html', 'https://example.test/cricket-panel?room=LEADTEST');
  P.w.document.dispatchEvent(new P.w.Event('DOMContentLoaded'));
  await sleep(60);
  let n = 0;
  const batter = (side) => `{ name:'${side} Bat ${++n}', id:'${side}${n}', runs:0, balls:0, fours:0, sixes:0 }`;
  const newMatch = (format, firstIn, extra) => {
    n = 0;
    P.E(`state = mergeWithDefaults(null);
      state.format = ${JSON.stringify(format)};
      state.teamA.name = 'Lions'; state.teamA.short = 'LIO';
      state.teamB.name = 'Tigers'; state.teamB.short = 'TIG';
      state.battingTeam = ${JSON.stringify(firstIn)};
      ${extra || ''}
      history = []; applyTestButtonsVisibility(); pushState(true);`);
  };
  const open = (side, bowler) => P.E(`state.striker = ${batter(side)}; state.nonStriker = ${batter(side)};
    state.bowler = { name:${JSON.stringify(bowler)}, id:${JSON.stringify(bowler)}, overs:0, balls:0, maidens:0, runs:0, wickets:0, runsThisOver:0, wicketsThisOver:0 };`);
  // exact runs: fours, then the rest in ones / twos / threes
  const runs = (total) => { const f = Math.floor(total / 4), r = total % 4;
    P.E(`for(let i = 0; i < ${f}; i++){ if(isInningsOver() || state.milestonesHit['match-result']) break; recordBall('4'); }
         ${r ? `if(!isInningsOver() && !state.milestonesHit['match-result']) recordBall('${r}');` : ''}`); };
  const dots = (k) => P.E(`for(let i = 0; i < ${k}; i++){ if(isInningsOver() || state.milestonesHit['match-result']) break; recordBall('0'); }`);
  const wicket = (side) => P.E(`recordBall('W', { dismissalType: 'Bowled' }); if(!isInningsOver() && !state.milestonesHit['match-result']) state.striker = ${batter(side)};`);
  const allOut = (side) => { for(let i = 0; i < 10; i++) wicket(side); };
  const declare = () => P.E(`document.getElementById('declare-btn').click()`);
  const next = () => P.E(`document.getElementById('next-innings-btn').click();
    if(document.getElementById('fo-overlay') && document.getElementById('fo-overlay').classList.contains('show')) document.getElementById('fo-decline').click();`);
  const sit = () => JSON.parse(P.E(`JSON.stringify(lastBroadcastState.situation)`));
  const box = () => P.E(`[...document.querySelectorAll('#ms-sit .ms-sit-i')].map(i => i.querySelector('span').textContent + ' ' + i.querySelector('b').textContent)`);
  const leadOf = (v) => v.lead ? [v.lead.team, v.lead.state, v.lead.runs] : null;
  const tgtOf = (v) => v.target ? [v.target.runs, v.target.need] : null;

  console.log('\n=== 1. A Test: lead, trail, level, the 4th-innings target ===');
  newMatch('Test', 'A');
  open('A', 'Tiger Bowler');
  runs(250); declare();
  eq('1 1st innings: no lead, no target yet', [leadOf(sit()), tgtOf(sit())], [null, null]);
  next(); open('B', 'Lion Bowler');
  eq('1 2nd innings at 0: Tigers trail by 250', leadOf(sit()), ['B', 'TRAIL', 250]);
  runs(400); allOut('B');
  eq('1 2nd innings all out for 400: Tigers lead by 150 (an all-out innings counts)', leadOf(sit()), ['B', 'LEAD', 150]);
  next(); open('A', 'Tiger Bowler 2');
  eq('1 3rd innings at 0: Lions trail by 150', leadOf(sit()), ['A', 'TRAIL', 150]);
  eq('1 the panel box says the same', box().filter(t => /^Lead/.test(t)), ['Lead / Trail LIO TRAIL BY 150']);
  runs(150);
  eq('1 3rd innings at 150: scores level', leadOf(sit()), ['A', 'LEVEL', 0]);
  eq('1 the panel box: SCORES LEVEL', box().filter(t => /^Lead/.test(t)), ['Lead / Trail SCORES LEVEL']);
  runs(1);
  eq('1 at 151: Lions lead by 1', leadOf(sit()), ['A', 'LEAD', 1]);
  runs(49);
  eq('1 at 200: Lions lead by 50', leadOf(sit()), ['A', 'LEAD', 50]);
  eq('1 match totals over every innings', sit().totals, { A: 450, B: 400 });
  declare();
  eq('1 a declared innings counts the same', leadOf(sit()), ['A', 'LEAD', 50]);
  next(); open('B', 'Lion Bowler 2');
  eq('1 4th innings: Tigers target 51, need 51 — no lead shown with a target', [tgtOf(sit()), leadOf(sit())], [[51, 51], null]);
  runs(10);
  eq('1 Tigers 10: need 41', tgtOf(sit()), [51, 41]);
  eq('1 the panel box: target and runs required', box().filter(t => /^(Target|Runs)/.test(t)), ['Target 51', 'Runs required 41 RUNS']);
  // a correction to the 1st innings total — the lead behind the target moves too
  P.E(`state.inningsArchive[0].runs = 260; pushState(true);`);
  eq('1 1st innings corrected to 260: target 61, need 51 (state.target too)', [tgtOf(sit()), P.E('state.target')], [[61, 51], 61]);
  P.E(`state.inningsArchive[0].runs = 250; pushState(true);`);
  eq('1 and back: target 51, need 41', tgtOf(sit()), [51, 41]);
  eq('1 the overlay is sent exactly the panel figure', P.E(`JSON.stringify(lastBroadcastState.situation) === JSON.stringify(matchSituation())`), true);
  eq('1 …and it is never kept in the state (Undo, saves and the server copy hold only what was scored)', P.E(`'situation' in state`), false);

  console.log('\n=== 2. The Match Setup switches ===');
  P.E(`const c = document.getElementById('ms-show-target'); c.checked = false; c.dispatchEvent(new Event('change'));`);
  eq('2 target off: nothing of the target sent', [sit().showTargetRuns, sit().target], [false, null]);
  eq('2 the panel box marks it off', P.E(`[...document.querySelectorAll('#ms-sit .ms-sit-i.off span')].map(s => s.textContent)`), ['Target', 'Runs required']);
  P.E(`const c = document.getElementById('ms-show-target'); c.checked = true; c.dispatchEvent(new Event('change'));`);
  eq('2 target on again: back', tgtOf(sit()), [51, 41]);
  // the lead switch, in a 3rd innings
  newMatch('Test', 'A');
  open('A', 'X'); runs(100); declare(); next(); open('B', 'Y'); runs(60); declare(); next(); open('A', 'Z'); runs(5);
  eq('2 (a 3rd innings, A 105 vs 60: Lions lead by 45)', leadOf(sit()), ['A', 'LEAD', 45]);
  P.E(`const c = document.getElementById('ms-show-lead'); c.checked = false; c.dispatchEvent(new Event('change'));`);
  eq('2 lead off: no lead sent, the switch stored', [sit().showLeadTrail, sit().lead, P.E('state.showLeadTrail')], [false, null, false]);
  P.E(`const c = document.getElementById('ms-show-lead'); c.checked = true; c.dispatchEvent(new Event('change'));`);
  eq('2 lead on again: back', leadOf(sit()), ['A', 'LEAD', 45]);
  newMatch('T20', 'A', `state.showTargetRuns = false;`);
  open('A', 'X'); runs(30); dots(120); next(); open('B', 'Y');
  eq('2 a T20 chase is never switched off (the switches are for Test / Custom)', tgtOf(sit()), [31, 31]);

  console.log('\n=== 3. Custom, multiple innings OFF (the default) ===');
  newMatch('Custom', 'A', `state.customOvers = 2; state.oversPerInnings = 2;`);
  eq('3 off by default; 2 innings; no declare / draw', [P.E('!!state.customMultiInnings'), P.E('matchRules().inningsCount'), P.E(`document.getElementById('declare-btn').style.display`)], [false, 2, 'none']);
  open('A', 'X'); runs(20); dots(12 - 5);
  eq('3 the 1st innings ends on its 2 overs', P.E('isInningsOver()'), true);
  next(); open('B', 'Y');
  eq('3 the 2nd innings is the chase: target 21', [P.E('state.inningsNumber'), tgtOf(sit())], [2, [21, 21]]);
  dots(12);
  eq('3 the chase fails: the match is over after 2 innings', [P.E(`!!state.milestonesHit['match-result']`), P.E('state.matchResultText')], [true, 'LIO WON BY 20 RUNS']);
  // an older saved Custom match (no setting at all) is one innings a side
  P.E(`state = mergeWithDefaults({ format: 'Custom', customOvers: 5, teamA: { name: 'Old A' }, teamB: { name: 'Old B' } }); pushState(true);`);
  eq('3 an older saved Custom match: still 2 innings', [P.E('isMultiInnings()'), P.E('matchRules().inningsCount')], [false, 2]);

  console.log('\n=== 4. Custom, multiple innings ON ===');
  newMatch('Custom', 'A', `state.customOvers = 2; state.oversPerInnings = 2;`);
  eq('4 the switch shows for Custom only', P.E(`document.getElementById('ms-multi-row').hidden`), false);
  eq('4 …free to use in a new match (no lock note)', [P.E(`document.getElementById('ms-multi-innings').disabled`), P.E(`document.getElementById('ms-multi-note').hidden`)], [false, true]);
  P.E(`const c = document.getElementById('ms-multi-innings'); c.checked = true; c.dispatchEvent(new Event('change'));`);
  eq('4 on: 4 innings, declare and draw shown, no Super Over', [P.E('isMultiInnings()'), P.E('matchRules().inningsCount'), P.E(`document.getElementById('declare-btn').style.display`), P.E(`document.getElementById('draw-btn').style.display`), P.E('matchRules().superOverEnabled')], [true, 4, 'block', 'block', false]);
  open('A', 'X'); runs(30); dots(12);
  eq('4 1st innings ends on its 2 overs', P.E('isInningsOver()'), true);
  next(); open('B', 'Y');
  eq('4 2nd innings: no target, Tigers trail by 30', [tgtOf(sit()), leadOf(sit())], [null, ['B', 'TRAIL', 30]]);
  P.E(`renderMatchSetup()`);
  eq('4 the switch is locked after the 1st innings', P.E(`document.getElementById('ms-multi-innings').disabled`), true);
  eq('4 …and says so under it (a locked switch used to look like a working one and just not move)', P.E(`!document.getElementById('ms-multi-note').hidden && /past its 1st innings/.test(document.getElementById('ms-multi-note').textContent)`), true);
  P.E(`window.__t = []; const t0 = toast; toast = function(m){ window.__t.push(m); return t0.apply(this, arguments); }; document.querySelector('#ms-multi-row .switch').dispatchEvent(new Event('click', { bubbles: true })); toast = t0;`);
  eq('4 …a tap on it says why it will not move', P.E(`window.__t.some(m => /past its 1st innings/.test(m))`), true);
  P.E(`const c = document.getElementById('ms-multi-innings'); c.checked = false; c.dispatchEvent(new Event('change'));`);
  eq('4 …and a change is refused', P.E('state.customMultiInnings'), true);
  runs(18); declare();
  eq('4 a Custom 2nd innings can be declared', [P.E('state.declared'), P.E('isInningsOver()')], [true, true]);
  next(); open('A', 'Z');
  eq('4 3rd innings: Lions bat again, lead by 12', [P.E('state.inningsNumber'), P.E('state.battingTeam'), leadOf(sit())], [3, 'A', ['A', 'LEAD', 12]]);
  runs(9); wicket('A'); dots(12);
  next(); open('B', 'W');
  eq('4 4th innings: Tigers chase 22 (39 - 18 + 1)', [P.E('state.inningsNumber'), tgtOf(sit())], [4, [22, 22]]);
  runs(22);
  eq('4 the chase wins in the 4th innings', [P.E(`!!state.milestonesHit['match-result']`), P.E('state.matchWinnerKey')], [true, 'B']);
  const rec = JSON.parse(P.E(`JSON.stringify(buildMatchRecordForLeague())`));
  eq('4 three innings archived, A B A', rec.inningsArchive.map(i => [i.no, i.team, i.runs]), [[1, 'A', 30], [2, 'B', 18], [3, 'A', 9]]);
  eq('4 each innings its own batting card rows', [1, 2, 3, 4].map(k => ['A', 'B'].reduce((m, t) => m + rec.battingCard[t].filter(r => r.inningsNo === k).length, 0) > 0), [true, true, true, true]);
  eq('4 the record says it was a multiple-innings Custom match', rec.customMultiInnings, true);
  eq('4 the scorecard picker lists 4 innings', P.E(`bcgInningsList().length`), 4);
  eq('4 match totals', sit().totals, { A: 39, B: 40 });

  console.log('\n=== 5. The follow-on in a Test (B made to bat again) ===');
  newMatch('Test', 'A');
  open('A', 'X'); runs(300); declare(); next(); open('B', 'Y'); runs(50); allOut('B');
  P.E(`document.getElementById('next-innings-btn').click(); document.getElementById('fo-enforce').click();`);
  open('B', 'Z'); runs(20);
  eq('5 follow-on: Tigers bat the 3rd innings, trail by 230', [P.E('state.battingTeam'), leadOf(sit())], ['B', ['B', 'TRAIL', 230]]);

  eq('no panel script errors', realErrors(P.errors), []);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
