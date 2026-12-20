// 🏏 BETWEEN OVERS — cricket-overlay.html in a real Chromium, with a stand-in
// socket (no server). After each over the score bar steps off air and one of
// the three between-overs cards takes its place — OVER SUMMARY, then BATTING,
// then BOWLING, one per over in turn — and then the bar comes back. The cards
// look as they always have; this checks how they come and go:
//   1. the rotation, and each card painted from the payload frozen at the
//      over's end (a new bowler on the bar meanwhile changes nothing)
//   2. the bar leaves first and the card comes in on its last fade, behind a
//      band that sweeps across its place (and takes it away again); the card
//      is gone before the bar comes back — never both on screen, and never
//      a half-faded, empty card
//   3. exactly 4 s of full card between its entrance and its exit
//   4. a duplicate delivery is ignored; a newer over supersedes cleanly
//   5. only transform and opacity are animated (no clip-path: without a GPU,
//      vMix, that repaints the whole card every frame); nothing left running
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

const CARDS = ['over-summary-card', 'batting-card-graphic', 'bowling-card-graphic'];

async function main(){
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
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
  const trace = () => ev(() => overFlow.trace.map(x => x[0]));
  const traceT = () => ev(() => overFlow.trace.slice());
  const idle = () => until(phase, p => p === 'idle', 15000);
  const text = (id) => ev((id) => { const e = document.getElementById(id); return e ? e.textContent.replace(/\s+/g, ' ').trim() : null; }, id);
  const shown = () => ev((ids) => ids.filter(id => getComputedStyle(document.getElementById(id)).display !== 'none'), CARDS);

  // every tween GSAP is asked for on a between-overs card: which properties it moves
  await ev((ids) => {
    window.__props = new Set();
    const SKIP = new Set(['duration', 'ease', 'stagger', 'delay', 'immediateRender', 'overwrite', 'onComplete', 'onStart', 'onUpdate', 'transformOrigin', 'clearProps', 'force3D', 'repeat', 'yoyo', 'id', 'paused', 'callbackScope', 'parent', 'snap', 'startAt', 'runBackwards', 'data', 'lazy', 'inherit', 'defaults']);
    const inCard = (t) => { try { const els = gsap.utils.toArray(t); return els.length && els.every(e => e && e.closest && ids.some(id => e.closest('#' + id))); } catch(e){ return false; } };
    const note = (t, ...vs) => { if(!inCard(t)) return; vs.forEach(v => v && typeof v === 'object' && Object.keys(v).forEach(k => { if(!SKIP.has(k)) window.__props.add(k); })); };
    const T = gsap.core.Timeline.prototype;
    const to = T.to, fromTo = T.fromTo, from = T.from;
    T.to = function(t, v){ note(t, v); return to.apply(this, arguments); };
    T.from = function(t, v){ note(t, v); return from.apply(this, arguments); };
    T.fromTo = function(t, a, b){ note(t, a, b); return fromTo.apply(this, arguments); };
    const gto = gsap.to, gfromTo = gsap.fromTo;
    gsap.to = function(t, v){ note(t, v); return gto.apply(this, arguments); };
    gsap.fromTo = function(t, a, b){ note(t, a, b); return gfromTo.apply(this, arguments); };
    // every frame: how much of the bar and of the card is on screen
    window.__frames = [];
    const op = (el) => { if(!el) return 0; let o = 1; for(let e = el; e && e.nodeType === 1; e = e.parentElement){ const cs = getComputedStyle(e); if(cs.display === 'none' || cs.visibility === 'hidden') return 0; o *= +cs.opacity; } return o; };
    (function tick(){
      const card = ids.map(id => document.getElementById(id)).find(e => getComputedStyle(e).display !== 'none');
      window.__frames.push([Math.round(performance.now()), +op(document.getElementById('scorecard')).toFixed(3), +op(card).toFixed(3)]);
      if(window.__frames.length > 4000) window.__frames.shift();
      requestAnimationFrame(tick);
    })();
  }, CARDS);

  await score(st());
  await wait(2200);
  eq('the bar is on air', await ev(() => hasEntered), true);

  console.log('\n# 1. over by over: the over summary, the batting card, the bowling card');
  await ev(() => { window.__frames.length = 0; });
  await send(over());
  eq('the over ends: the bar steps off air at once', await ev(() => overFlow.holdsBar()), true);
  eq('…the card is not up yet (the bar leaves first)', await shown(), []);
  await until(phase, p => p === 'holding', 3000);
  eq('first over: the OVER SUMMARY', await shown(), ['over-summary-card']);
  ok('…that over, from the payload (over 8, 11 runs)', /\b8\b/.test(await text('osc-over-num')) && /^11\b/.test(await text('osc-runs')), [await text('osc-over-num'), await text('osc-runs')]);
  // a new bowler and a new over begin on the bar while it is up (no ball yet)
  await score(st({ bowler: { name: 'Vikram Joshi', overs: 0, balls: 0, runs: 0, wickets: 0 } }));
  await wait(300);
  ok('…its bowler is the one who bowled that over (Pranav Deshmukh), not the next one on the bar', /Pranav Deshmukh/.test(await text('osc-bowler-name')) && !/Vikram/.test(await text('over-summary-card')), await text('osc-bowler-name'));
  ok('…the card looks as it always did: its header, its rows, its footer', await ev(() => { const c = document.getElementById('over-summary-card'); return !!(c.querySelector('.sc-header') && c.querySelectorAll('.sc-row').length >= 3 && c.querySelector('.sc-footer')); }));
  await idle();
  const t1 = await traceT();
  const at = (n) => { const r = t1.filter(x => x[0] === n).slice(-1)[0]; return r ? r[1] : null; };
  const held = at('exit-begin') - at('hold-begin');
  ok(`…exactly 4 s fully up between its entrance and its exit (${held} ms)`, held >= 3950 && held <= 4150, t1);
  const fr = await ev(() => window.__frames.slice());
  const both = fr.filter(f => f[1] > 0.15 && f[2] > 0.15);
  ok(`never the bar and the card on screen together (${both.length} of ${fr.length} frames)`, both.length === 0 && fr.some(f => f[2] > 0.99), both.slice(0, 5));
  const cardIn = fr.find(f => f[2] > 0.02), barGone = fr.find(f => f[1] < 0.02);
  ok('…the card starts in only as the bar has (all but) gone', cardIn && barGone && cardIn[0] >= barGone[0] - 120, { cardIn, barGone });
  const peak = fr.findIndex(f => f[2] > 0.99), cardGone = [...fr].reverse().find(f => f[2] > 0.02), barBack = fr.slice(peak).find(f => f[1] > 0.02);
  ok('…and the bar starts back only as the card is (all but) gone', cardGone && barBack && barBack[0] >= cardGone[0] - 120, { cardGone, barBack });
  const pale = fr.filter(f => f[2] > 0.05 && f[2] < 0.95);
  ok(`…the card comes and goes behind the band, whole — never a half-faded, empty box (${pale.length} frames)`, pale.length === 0, pale.slice(0, 5));
  ok('…and the band is off the screen once it is over', await ev(() => getComputedStyle(document.getElementById('cycle-sweep')).display === 'none'));
  eq('…then the bar is back and the card is gone', [await ev(() => hasEntered), await shown()], [true, []]);

  await send(over({ overNumber: 9 }));
  await until(phase, p => p === 'holding', 3000);
  eq('second over: the BATTING card', await shown(), ['batting-card-graphic']);
  ok('…its batters from the payload', /Aditya Raghavan/.test(await text('bat-card-rows')) && /Kunal Shetty/.test(await text('bat-card-rows')), await text('bat-card-rows'));
  await idle();
  await send(over({ overNumber: 10 }));
  await until(phase, p => p === 'holding', 3000);
  eq('third over: the BOWLING card', await shown(), ['bowling-card-graphic']);
  ok('…its bowlers from the payload', /Pranav Deshmukh/.test(await text('bowl-card-rows')) && /Sameer Kale/.test(await text('bowl-card-rows')), await text('bowl-card-rows'));
  await idle();
  await send(over({ overNumber: 11 }));
  await until(phase, p => p === 'holding', 3000);
  eq('fourth over: the OVER SUMMARY again', await shown(), ['over-summary-card']);

  console.log('\n# 2. duplicates and a newer over');
  eq('the same delivery again is ignored', await (async () => { await send(over({ eventId: 'bo-' + N, overNumber: 11 })); return (await trace()).slice(-1)[0]; })(), 'ignored:duplicate-event');
  eq('the same over (a new delivery) while it is up is ignored', await (async () => { await send(over({ overNumber: 11 })); return (await trace()).slice(-1)[0]; })(), 'ignored:already-showing');
  await send(over({ overNumber: 12 }));
  eq('a newer over supersedes at once: one card up, the next in turn', [(await trace()).filter(n => /^(start|supersede):/.test(n)).slice(-1)[0], await shown()], ['supersede:batting-card-graphic', ['batting-card-graphic']]);
  await idle();
  eq('…and it leaves by itself', await shown(), []);

  console.log('\n# 3. what moves, and what is left behind');
  const props = await ev(() => [...window.__props].sort());
  eq('only transform and opacity are ever animated (no clip-path)', props.filter(p => !['opacity', 'x', 'y', 'scale', 'xPercent'].includes(p)), []);
  eq('no clip-path left on any card', await ev((ids) => ids.map(id => document.getElementById(id).style.clipPath || ''), CARDS), ['', '', '']);
  eq('nothing of the cards still running once they are gone', await ev((ids) => gsap.globalTimeline.getChildren(true, true, false).filter(t => (t.targets() || []).some(e => e && e.closest && ids.some(id => e.closest('#' + id)))).length, CARDS), 0);
  eq('no script errors', errors, []);
  await browser.close();
}

main().catch(e => { console.error(e); fail++; }).finally(() => {
  console.log(`\n================  ${pass} passed, ${fail} failed  ================`);
  process.exit(fail ? 1 : 0);
});
