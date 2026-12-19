// 🏏 BETWEEN OVERS — cricket-overlay.html in a real Chromium, with a stand-in
// socket (no server). After each over the score bar steps off air and one
// compact panel takes its place: the over (ball by ball, runs, wickets), then
// the two batters, then the bowler of that over — all from the payload the
// panel froze at the over's end — and then the bar comes back.
//
//   1. the three faces, in order, each with its figures; the bar off air
//      before the panel builds and the panel gone before the bar returns
//   2. painted from the payload, never the live state (a new bowler on the
//      bar while it is up changes nothing)
//   3. a batter out off the last ball (no one in yet) is left out; a face
//      the payload cannot fill is skipped
//   4. a correction (the same over sent again) changes the figures where
//      they stand: no second entrance, the clock not restarted
//   5. a duplicate delivery is ignored; a newer over supersedes cleanly
//   6. the next over's first ball waiting cuts the sequence short — also
//      when it was already on the bar as the (late) over end arrived
//   7. the situation line: target / need in a chase, lead / trail in a Test,
//      neither when Match Setup has them off
//   8. only transform and opacity are animated; nothing is left running
//
// Run:  node test/cricket/between-overs-test.js   (needs playwright + chromium;
//       gsap from node_modules — npm install --no-save gsap@3.12.5 — or its CDN)
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', '..');
let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
function ok(name, cond, info){ if(cond){ pass++; console.log('  PASS  ' + name); } else { fail++; console.log(`  FAIL  ${name}` + (info !== undefined ? ' :: ' + JSON.stringify(info) : '')); } }
const tryResolve = (p) => { try { return require.resolve(p); } catch(e){ return null; } };
const GSAP = tryResolve('gsap/dist/gsap.min.js');
const SOCKET = `window.__h={};window.io=function(){const s={on:(e,f)=>{(window.__h[e]=window.__h[e]||[]).push(f);return s},emit:()=>s,connected:true,disconnect(){},io:{on(){}}};setTimeout(()=>(window.__h.connect||[]).forEach(f=>f()),0);return s};window.__emit=(e,d)=>(window.__h[e]||[]).forEach(f=>f(d));`;

const TA = { name: 'Harbour Lions', short: 'HBL', color: '#1d4ed8', logoUrl: '' };
const TB = { name: 'Hilltop Rangers', short: 'HTR', color: '#b91c1c', logoUrl: '' };
const st = (o) => Object.assign({ visible: true, format: 'T20', oversPerInnings: 20, phase: 'REGULATION', inningsNumber: 1, battingTeam: 'A', teamA: TA, teamB: TB, theme: {},
  score: { runs: 62, wickets: 2, overs: 8, balls: 0 }, striker: { name: 'Aditya Raghavan', id: 's1', runs: 34, balls: 22, fours: 4, sixes: 1 }, nonStriker: { name: 'Kunal Shetty', id: 's2', runs: 12, balls: 10, fours: 1, sixes: 0 },
  bowler: { name: 'Sameer Kale', overs: 3, balls: 0, runs: 20, wickets: 1 }, thisOver: [], milestonesHit: {}, target: null, inningsArchive: [], dismissedThisInnings: { A: [], B: [] } }, o || {});
let N = 0;
const over = (o) => Object.assign({ eventId: 'bo-' + (++N), inningsNo: 1, battingKey: 'A', overNumber: 8, overRuns: 11, overWickets: 1, balls: ['1', '4', 'W', '0', '6', '0'], format: 'T20',
  teamName: TA.name, teamShort: TA.short, teamColor: TA.color, teamLogo: '', oppTeamName: TB.name, oppTeamShort: TB.short, oppTeamColor: TB.color, oppTeamLogo: '',
  score: 62, wickets: 2, overs: 8, ballsIntoOver: 0, crr: '7.75', partnershipRuns: 18, partnershipBalls: 11, target: null,
  striker: { name: 'Aditya Raghavan', runs: 34, balls: 22, fours: 4, sixes: 1, sr: '154.5' }, nonStriker: { name: 'Kunal Shetty', runs: 12, balls: 10, fours: 1, sixes: 0, sr: '120.0' },
  bowler: { name: 'Pranav Deshmukh', overs: 3, balls: 0, maidens: 0, runs: 27, wickets: 1 },
  batsmen: [{ name: 'Rohan Iyer', runs: 9, balls: 7, out: true }, { name: 'Aditya Raghavan', runs: 34, balls: 22, striker: true, out: false }, { name: 'Kunal Shetty', runs: 12, balls: 10, nonStriker: true, out: false }],
  bowlers: [{ name: 'Sameer Kale', overs: '3', maidens: 0, runs: 20, wickets: 1, econ: '6.67' }, { name: 'Pranav Deshmukh', overs: '3', maidens: 0, runs: 27, wickets: 1, econ: '9.00', current: true }] }, o || {});

async function main(){
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if(u.hostname === 'cdnjs.cloudflare.com' && GSAP) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(GSAP) });
    if(u.hostname !== 'overlay.test') return route.fulfill({ status: 404, body: '' });
    if(u.pathname === '/socket.io/socket.io.js') return route.fulfill({ contentType: 'text/javascript', body: SOCKET });
    const f = path.join(ROOT, decodeURIComponent(u.pathname));
    if(f.startsWith(ROOT) && fs.existsSync(f) && fs.statSync(f).isFile()) return route.fulfill({ path: f });
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto('http://overlay.test/cricket-overlay.html?room=BETWEEN&debug=1');
  if(!(await page.evaluate(() => !!window.gsap))) throw new Error('gsap did not load — install it (npm install --no-save gsap@3.12.5) or allow cdnjs.cloudflare.com');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const wait = (ms) => page.waitForTimeout(ms);
  const score = (s) => ev((s) => window.__emit('liveCricketScore', s), s);
  const send = (d) => ev((d) => window.__emit('cricketOverSummary', d), d);
  const until = async (fn, test, ms) => { const t = Date.now(); let v; do { v = await fn(); if(test(v)) return v; await wait(50); } while(Date.now() - t < ms); return v; };
  const phase = () => ev(() => overFlow.phase);
  const face = () => ev(() => overFlow.face);
  const trace = () => ev(() => overFlow.trace.map(x => x[0]));
  const idle = () => until(phase, p => p === 'idle', 25000);
  const text = (sel) => ev((sel) => [...document.querySelectorAll(sel)].map(e => e.textContent.replace(/\s+/g, ' ').trim()), sel);
  const row = (id) => ev((id) => { const r = document.getElementById(id); return r.hidden ? null : [r.querySelector('.bo-name-txt').textContent, ...[...r.querySelectorAll(':scope > b, :scope > i')].map(c => c.textContent)]; }, id);
  const onAir = () => ev(() => document.getElementById('bo').classList.contains('on-air'));
  const ctxLines = () => text('#bo-ctx-1, #bo-ctx-2');

  // every tween GSAP is asked for on the panel: which properties it moves
  await ev(() => {
    window.__props = new Set();
    const SKIP = new Set(['duration', 'ease', 'stagger', 'delay', 'immediateRender', 'overwrite', 'onComplete', 'onStart', 'onUpdate', 'transformOrigin', 'clearProps', 'force3D', 'repeat', 'yoyo', 'id', 'paused', 'callbackScope', 'parent', 'snap', 'startAt', 'runBackwards', 'data', 'lazy', 'inherit']);
    const inBo = (t) => { try { const els = gsap.utils.toArray(t); return els.length && els.every(e => e && e.closest && e.closest('#bo')); } catch(e){ return false; } };
    const note = (t, ...vs) => { if(!inBo(t)) return; vs.forEach(v => v && Object.keys(v).forEach(k => { if(!SKIP.has(k)) window.__props.add(k); })); };
    const T = gsap.core.Timeline.prototype;
    const to = T.to, fromTo = T.fromTo, from = T.from;
    T.to = function(t, v){ note(t, v); return to.apply(this, arguments); };
    T.from = function(t, v){ note(t, v); return from.apply(this, arguments); };
    T.fromTo = function(t, a, b){ note(t, a, b); return fromTo.apply(this, arguments); };
  });

  await score(st());
  await wait(2200);
  eq('the bar is on air', await ev(() => hasEntered), true);

  console.log('\n# 1. the over, the batters, the bowler — in order');
  await send(over());
  eq('the over ends: the bar steps off air', await ev(() => overFlow.holdsBar()), true);
  eq('…the panel is not built over the leaving bar', await onAir(), false);
  await until(onAir, v => v, 2000);
  const barAtIn = await ev(() => +getComputedStyle(document.getElementById('scorecard')).opacity);
  ok('…its line draws as the bar\'s last fade ends', barAtIn < 0.9, barAtIn);
  await until(() => ev(() => +getComputedStyle(document.querySelector('#bo .bo-bg')).opacity), v => v > 0.05, 2000);
  const barAtBg = await ev(() => +getComputedStyle(document.getElementById('scorecard')).opacity);
  ok('…its background opens only once the bar has gone', barAtBg < 0.05, barAtBg);
  eq('the faces this over: the over, the batters, the bowler', await ev(() => overFlow.faces), ['sum', 'bat', 'bowl']);
  await until(phase, p => p === 'holding', 2000);
  eq('first face: the over', await face(), 'sum');
  eq('…which over', await text('#bo-over-n'), ['8']);
  eq('…ball by ball', await text('#bo-pips .bo-pip'), ['1', '4', 'W', '•', '6', '•']);
  eq('…its runs and wickets', [await text('#bo-ov-runs'), await text('#bo-ov-runs-l'), await ev(() => document.getElementById('bo-ov-wkts-w').hidden), await text('#bo-ov-wkts-w')], [['11'], ['RUNS'], false, ['1 WICKET']]);
  eq('…the partnership', await text('#bo-pship'), ['PARTNERSHIP 18 (11)']);
  eq('…the innings beside it: score, overs, run rate', [await text('#bo-score'), await text('#bo-overs'), await ctxLines()], [['62-2'], ['8.0 OV'], ['CRR 7.75', '']]);
  eq('…the batting side\'s tag', await ev(() => [...document.querySelectorAll('.bo-tag-in.on .bo-tag-txt')].map(e => e.textContent.trim())), ['HBLBATTING']);
  // a new bowler and a new over begin on the bar while it is up (no ball yet)
  await score(st({ bowler: { name: 'Vikram Joshi', overs: 0, balls: 0, runs: 0, wickets: 0 }, striker: { name: 'Kunal Shetty', runs: 12, balls: 10 }, nonStriker: { name: 'Aditya Raghavan', runs: 34, balls: 22 } }));
  await until(face, f => f === 'bat', 6000);
  await wait(800);
  eq('second face: the batters — striker first, with *', [await row('bo-bat-0'), await row('bo-bat-1'), await ev(() => getComputedStyle(document.querySelector('#bo-bat-0 .bo-star')).display !== 'none'), await ev(() => getComputedStyle(document.querySelector('#bo-bat-1 .bo-star')).display)],
    [['Aditya Raghavan', '34', '22', '4', '1', '154.5'], ['Kunal Shetty', '12', '10', '1', '0', '120.0'], true, 'none']);
  eq('…the panel never empties between faces (the background stays)', await ev(() => +getComputedStyle(document.querySelector('#bo .bo-bg')).opacity), 1);
  await until(face, f => f === 'bowl', 6000);
  await wait(800);
  eq('third face: the bowler of THAT over, never the one now on the bar', await row('bo-bowl-0'), ['Pranav Deshmukh', '3', '0', '27', '1', '9.00']);
  eq('…tagged as the bowling side', await ev(() => [...document.querySelectorAll('.bo-tag-in.on .bo-tag-txt')].map(e => e.textContent.trim())), ['HTRBOWLING']);
  await until(phase, p => p === 'exiting', 5000);
  const atExit = await ev(() => hasEntered);
  eq('the panel takes itself down first — the bar not back yet', atExit, false);
  await until(() => ev(() => !overFlow.holdsBar()), v => v, 2000);
  const bgAtReturn = await ev(() => { const b = document.querySelector('#bo .bo-bg'); return +gsap.getProperty(b, 'scaleX'); });
  ok('…the bar comes back once the background has closed', bgAtReturn < 0.25, bgAtReturn);
  await idle();
  eq('…then the bar is on air with the newest score', [await ev(() => hasEntered), await ev(() => lastState.bowler.name)], [true, 'Vikram Joshi']);
  eq('…and the panel is gone', await onAir(), false);
  const tr1 = await trace();
  eq('the order of it all', tr1.filter(n => /^(start|in|hold-begin|face|exit-begin|bar-return|card-gone|idle)/.test(n)),
    ['start:sum>bat>bowl', 'in:sum', 'hold-begin', 'face:bat', 'face:bowl', 'exit-begin', 'bar-return', 'card-gone', 'idle']);

  console.log('\n# 2. a wicket off the last ball, no one in yet; a payload with no bowler');
  await send(over({ overNumber: 9, balls: ['0', '0', '1', '0', '0', 'W'], overRuns: 1, overWickets: 1, striker: { name: '', runs: 0, balls: 0 },
    batsmen: [{ name: 'Aditya Raghavan', out: true }, { name: 'Kunal Shetty', out: false, nonStriker: true }] }));
  await until(phase, p => p === 'holding', 3000);
  eq('the batters face shows only the batter still in', [await ev(() => overFlow.faces), await row('bo-bat-0'), await row('bo-bat-1')], [['sum', 'bat', 'bowl'], ['Kunal Shetty', '12', '10', '1', '0', '120.0'], null]);
  eq('…a maiden-ish over: "1 RUN", "1 WICKET"', [await text('#bo-ov-runs-l'), await text('#bo-ov-wkts-w')], [['RUN'], ['1 WICKET']]);

  console.log('\n# 3. a correction while it is up');
  const before = (await trace()).length;
  const accent = () => ev(() => [+gsap.getProperty(document.querySelector('#bo .bo-accent'), 'scaleX'), +getComputedStyle(document.querySelector('#bo .bo-bg')).opacity]);
  await send(over({ eventId: 'corr-9', overNumber: 9, balls: ['0', '0', '1', '0', '4', 'W'], overRuns: 5, overWickets: 1, score: 66, striker: { name: '', runs: 0, balls: 0 },
    batsmen: [{ name: 'Aditya Raghavan', out: true }, { name: 'Kunal Shetty', out: false, nonStriker: true }], bowler: { name: 'Pranav Deshmukh', overs: 4, balls: 0, maidens: 0, runs: 32, wickets: 2 } }));
  const after = (await trace()).slice(before);
  eq('the same over again: the figures change where they stand', [await text('#bo-ov-runs'), await text('#bo-score'), await text('#bo-pips .bo-pip')], [['5'], ['66-2'], ['•', '•', '1', '•', '4', 'W']]);
  eq('…no second entrance (no new start, the panel fully built)', [after.filter(n => /^(start|supersede|in:)/.test(n)), after.some(n => /^updated:/.test(n)), await accent()], [[], true, [1, 1]]);
  eq('…the same delivery again is ignored', await (async () => { await send(over({ eventId: 'corr-9', overNumber: 9 })); return (await trace()).slice(-1)[0]; })(), 'ignored:duplicate-event');
  await until(face, f => f === 'bowl', 12000);
  await wait(800);
  eq('…and the bowler face, later, carries the corrected figures', await row('bo-bowl-0'), ['Pranav Deshmukh', '4', '0', '32', '2', '8.00']);

  console.log('\n# 4. a newer over supersedes');
  await send(over({ overNumber: 10, overRuns: 7, overWickets: 0, balls: ['1', '1', '1', '2', '1', '1'] }));
  eq('…at once, from its own first face', [(await trace()).filter(n => /^(start|supersede):/.test(n)).slice(-1)[0], await face()], ['supersede:sum>bat>bowl', 'sum']);
  await until(phase, p => p === 'holding', 3000);
  eq('…its own figures', [await text('#bo-over-n'), await text('#bo-ov-runs'), await ev(() => document.getElementById('bo-ov-wkts-w').hidden)], [['10'], ['7'], true]);

  console.log('\n# 5. the next over\'s first ball cuts it short');
  await score(st({ score: { runs: 63, wickets: 2, overs: 10, balls: 1 } }));
  eq('the score waits off air', await ev(() => !!pendingStateUpdate), true);
  await until(phase, p => p === 'exiting' || p === 'settling' || p === 'idle', 4000);
  eq('…the panel leaves without the batters and bowler', (await trace()).filter(n => /^(face|cut)/.test(n)).slice(-1), ['cut:live-play']);
  await idle();
  eq('…and the bar is back on the new ball', await ev(() => [hasEntered, lastState.score.overs + '.' + lastState.score.balls]), [true, '10.1']);
  // the panel sends an over's end 2.5 s late: balls of the next over scored in
  // that time are already on the bar when it lands
  await score(st({ score: { runs: 70, wickets: 2, overs: 11, balls: 2 } }));
  await wait(600);
  const lateFrom = (await trace()).length;
  await send(over({ overNumber: 11, overs: 11, ballsIntoOver: 0, score: 68 }));
  await until(phase, p => p === 'exiting' || p === 'settling' || p === 'idle', 6000);
  eq('a late over end (the next over already on air): only its first face, then gone', (await trace()).slice(lateFrom).filter(n => /^(in|face|cut):/.test(n)), ['in:sum', 'cut:live-play']);
  await idle();
  eq('…and the bar is back on the newest score', await ev(() => [hasEntered, lastState.score.overs + '.' + lastState.score.balls]), [true, '11.2']);

  console.log('\n# 6. the situation line');
  await score(st({ inningsNumber: 2, target: 151, score: { runs: 62, wickets: 2, overs: 8, balls: 0 } }));
  await wait(600);
  await send(over({ inningsNo: 2, target: 151, overNumber: 8 }));
  await until(phase, p => p === 'holding', 3000);
  eq('a chase: target, and what is needed from how many balls', await ctxLines(), ['TARGET 151', 'NEED 89 FROM 72']);
  await idle();
  await score(st({ inningsNumber: 2, target: 151, score: { runs: 62, wickets: 2, overs: 8, balls: 0 }, situation: { v: 1, showLeadTrail: true, showTargetRuns: false } }));
  await wait(600);
  await send(over({ inningsNo: 2, target: 151, overNumber: 9 }));
  await until(phase, p => p === 'holding', 3000);
  eq('"Show Target runs" off in Match Setup: no target anywhere, the run rate instead', await ctxLines(), ['CRR 7.75', '']);
  await idle();
  await score(st({ format: 'Test', oversPerInnings: 0, inningsNumber: 2, battingTeam: 'B', score: { runs: 150, wickets: 3, overs: 40, balls: 0 },
    inningsArchive: [{ no: 1, team: 'A', runs: 300, wickets: 10, overs: '90.0' }],
    situation: { v: 1, multi: true, showLeadTrail: true, showTargetRuns: true, lead: { team: 'B', runs: 150, state: 'TRAIL' } } }));
  await wait(600);
  await send(over({ format: 'Test', inningsNo: 2, battingKey: 'B', overNumber: 40, score: 150, wickets: 3, overs: 40, crr: '3.75' }));
  await until(phase, p => p === 'holding', 3000);
  eq('a Test: the lead / trail', await ctxLines(), ['CRR 3.75', 'HTR TRAIL BY 150']);
  await idle();
  await score(st({ format: 'Test', oversPerInnings: 0, inningsNumber: 2, battingTeam: 'B', score: { runs: 150, wickets: 3, overs: 41, balls: 0 },
    inningsArchive: [{ no: 1, team: 'A', runs: 300, wickets: 10, overs: '90.0' }],
    situation: { v: 1, multi: true, showLeadTrail: false, showTargetRuns: true, lead: { team: 'B', runs: 150, state: 'TRAIL' } } }));
  await wait(600);
  await send(over({ format: 'Test', inningsNo: 2, battingKey: 'B', overNumber: 41, score: 150, wickets: 3, overs: 41, crr: '3.66' }));
  await until(phase, p => p === 'holding', 3000);
  eq('"Show Lead / Trail" off: no lead or trail', await ctxLines(), ['CRR 3.66', '']);
  await idle();

  console.log('\n# 7. what moves, and what is left behind');
  const props = await ev(() => [...window.__props].sort());
  eq('only transform and opacity are ever animated', props.filter(p => !['opacity', 'x', 'y', 'scale', 'scaleX'].includes(p)), []);
  eq('nothing of the panel still running once it is gone', await ev(() => gsap.globalTimeline.getChildren(true, true, false).filter(t => (t.targets() || []).some(e => e && e.closest && e.closest('#bo'))).length), 0);
  eq('no script errors', errors, []);
  await browser.close();
}

main().catch(e => { console.error(e); fail++; }).finally(() => {
  console.log(`\n================  ${pass} passed, ${fail} failed  ================`);
  process.exit(fail ? 1 : 0);
});
