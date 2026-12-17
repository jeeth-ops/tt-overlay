// 🏁 THE SCORE BAR COMES BACK — cricket-overlay.html in a real Chromium, with
// a stand-in socket (no server). Three things take the bar off air: a ball
// graphic (FOUR / SIX / WICKET …), the between-overs cards and a full-size
// card (an innings or match summary, the broadcast graphics). Whichever of
// them lets go LAST brings the bar back, with the newest score.
//
// The bug: a full-size card letting go while a ball graphic was on its way
// out — after the point where the graphic puts the newest score on the bar —
// left the bar to the graphic, which had passed that point already: the bar
// stayed off air, or on an old score, until the panel's next state (between
// innings, minutes). A score arriving in a graphic's last moments, with no
// card at all, waited the same way.
//
// Each graphic's own clock is moved by hand here (its timeline, paused), so
// every case lands exactly where it means to, every run.
//
//   1. a card up, a score under it, a graphic; the card lets go as the graphic
//      leaves: the bar is back with that score
//   2. a card up, a graphic; the card lets go before the graphic's score
//      point, no new score: the bar is back, with the score it had
//   3. no card: a score arriving as a graphic leaves is on the bar after it
//   4. as before: a score under a graphic goes on the bar at its score point,
//      the bar comes in once; the operator's "hide" holds through a graphic;
//      a card still up after a graphic keeps the bar off air until it goes
//   5. a between-overs card, then a full-size card, then a graphic as the
//      full-size card lets go: the bar is back once all three are done
//   6. a score left parked by anything at all never comes back over a newer
//      one (the next graphic used to put it on the bar)
//
// Run:  node test/cricket/bar-return-test.js   (needs playwright + chromium;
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
const tryResolve = (p) => { try { return require.resolve(p); } catch(e){ return null; } };
const GSAP = tryResolve('gsap/dist/gsap.min.js');
const SOCKET = `window.__h={};window.io=function(){const s={on:(e,f)=>{(window.__h[e]=window.__h[e]||[]).push(f);return s},emit:()=>s,connected:true,disconnect(){},io:{on(){}}};setTimeout(()=>(window.__h.connect||[]).forEach(f=>f()),0);return s};window.__emit=(e,d)=>(window.__h[e]||[]).forEach(f=>f(d));`;

const TA = { name: 'Harbour Lions', short: 'HBL', color: '#1d4ed8', logoUrl: '' };
const TB = { name: 'Hilltop Rangers', short: 'HTR', color: '#b91c1c', logoUrl: '' };
const st = (runs, wickets, overs, balls, o) => Object.assign({ visible: true, format: 'T20', oversPerInnings: 20, phase: 'REGULATION', inningsNumber: 1, battingTeam: 'A', teamA: TA, teamB: TB, theme: {},
  score: { runs, wickets, overs, balls }, striker: { name: 'Aditya', id: 's1', runs: 10, balls: 8 }, nonStriker: { name: 'Kunal', id: 's2', runs: 4, balls: 5 },
  bowler: { name: 'Pranav', id: 'b1', overs, balls, runs: 12, wickets: 0 }, thisOver: [], milestonesHit: {}, target: null, inningsArchive: [], dismissedThisInnings: { A: [], B: [] } }, o || {});
const FOUR = { kind: 'FOUR', sub: 'Aditya', data: { batter: { name: 'Aditya', runs: 14, balls: 9 }, bowler: 'Pranav', batTeam: { name: TA.name, short: TA.short, color: TA.color }, bowlTeam: { name: TB.name, short: TB.short, color: TB.color } } };

async function open(browser){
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
  await page.goto('http://overlay.test/cricket-overlay.html?room=BARBACK');
  if(!(await page.evaluate(() => !!window.gsap))) throw new Error('gsap did not load — install it (npm install --no-save gsap@3.12.5) or allow cdnjs.cloudflare.com');
  return { ctx, page, errors };
}

async function main(){
  const browser = await chromium.launch();
  const O = await open(browser);
  const ev = (fn, arg) => O.page.evaluate(fn, arg);
  const score = (s) => ev((s) => window.__emit('liveCricketScore', s), s);
  // every bar animation played to its end, so what is on screen can be read
  const settle = () => ev(() => { if(barEntryTl) barEntryTl.progress(1); if(barExitTl) barExitTl.progress(1); });
  // what the screen shows: bar on air, its score, the graphic stage, a score still parked
  const look = async () => { await settle(); return ev(() => ({
    onAir: hasEntered && getComputedStyle(document.getElementById('scorecard')).opacity === '1',
    score: lastState && lastState.score ? `${lastState.score.runs}-${lastState.score.wickets}` : null,
    graphic: document.getElementById('event-stage').classList.contains('ev-active'),
    parked: !!pendingStateUpdate
  })); };
  // a ball graphic on its own clock, stopped where it starts
  const graphic = () => ev((e) => { window.__emit('cricketEvent', e); activeEventTl.pause(); return eventState; }, FOUR);
  // the graphic's clock moved on: to the start of its hold (before its score point) …
  const toHold = () => ev(() => { activeEventTl.time(activeEventTl.labels.heroSettled, false); });
  // … to its last moments (its score point passed, the way out under way) …
  const toLeaving = () => ev(() => { activeEventTl.time(activeEventTl.duration() - 0.03, false); });
  // … and to its end
  const toEnd = () => ev(() => { activeEventTl.progress(1, false); return eventState; });
  const entries = () => ev(() => window.__entries);
  // each case starts clean: nothing parked, nothing holding the bar, this score on air
  const fresh = async (s) => { await ev(() => { pendingStateUpdate = null; }); await score(s); return look(); };
  await ev(() => { window.__entries = 0; const entry = animateEntry; animateEntry = function(){ window.__entries++; return entry.apply(this, arguments); }; });

  await score(st(40, 1, 5, 2));
  eq('the first score: the bar on air', await look(), { onAir: true, score: '40-1', graphic: false, parked: false });

  console.log('\n# 1. a card lets go as a graphic leaves');
  await ev(() => fullBar.take('t-card', 0));
  eq('a full-size card up: the bar off air', (await look()).onAir, false);
  await score(st(44, 1, 5, 3));
  eq('…a score meanwhile waits under the card', (await look()).parked, true);
  eq('a graphic starts', await graphic(), 'running');
  await toLeaving();
  eq('…past its score point, the card still up: the score still waits', await look(), { onAir: false, score: '40-1', graphic: true, parked: true });
  await ev(() => fullBar.release('t-card'));
  eq('the card lets go while the graphic leaves: the graphic still has the bar', (await look()).graphic, true);
  eq('the graphic ends', await toEnd(), 'idle');
  eq('…the bar is back, with the score from under the card', await look(), { onAir: true, score: '44-1', graphic: false, parked: false });

  console.log('\n# 2. a card lets go before a graphic\'s score point, no new score');
  eq('(a clean start)', await fresh(st(44, 1, 5, 3)), { onAir: true, score: '44-1', graphic: false, parked: false });
  await ev(() => fullBar.take('t-card', 0));
  await graphic();
  await toHold();
  await ev(() => fullBar.release('t-card'));
  eq('the card lets go under the graphic\'s hold: nothing waits', (await look()).parked, false);
  await toEnd();
  eq('the graphic ends: the bar is back, with the score it had', await look(), { onAir: true, score: '44-1', graphic: false, parked: false });

  console.log('\n# 3. no card: a score arriving as a graphic leaves');
  eq('(a clean start)', await fresh(st(44, 1, 5, 3)), { onAir: true, score: '44-1', graphic: false, parked: false });
  await graphic();
  await toLeaving();
  await score(st(48, 1, 5, 4));
  eq('a score in a graphic\'s last moments waits for it', (await look()).parked, true);
  await toEnd();
  eq('the graphic ends: that score is on the bar', await look(), { onAir: true, score: '48-1', graphic: false, parked: false });

  console.log('\n# 4. as before');
  eq('(a clean start)', await fresh(st(48, 1, 5, 4)), { onAir: true, score: '48-1', graphic: false, parked: false });
  let n = await entries();
  await graphic();
  await toHold();
  await score(st(52, 1, 5, 5));
  await toLeaving();
  eq('a score under a graphic\'s hold goes on the bar at its score point', await look(), { onAir: true, score: '52-1', graphic: true, parked: false });
  await toEnd();
  eq('…the graphic ends with the bar as it was', await look(), { onAir: true, score: '52-1', graphic: false, parked: false });
  eq('…a bar on air through a graphic never comes in again', (await entries()) - n, 0);
  await graphic();
  await score(st(52, 1, 5, 5, { visible: false }));
  await toEnd();
  eq('the operator hides the overlay during a graphic: it stays hidden after', (await look()).onAir, false);
  await score(st(52, 1, 5, 5));
  eq('…and shows it again', await look(), { onAir: true, score: '52-1', graphic: false, parked: false });
  await ev(() => fullBar.take('t-card', 0));
  await graphic();
  await toEnd();
  eq('a card still up when a graphic ends: the bar stays off air', (await look()).onAir, false);
  await ev(() => fullBar.release('t-card'));
  eq('…and comes back when the card goes', await look(), { onAir: true, score: '52-1', graphic: false, parked: false });

  console.log('\n# 5. a between-overs card, a full-size card and a graphic');
  eq('(a clean start)', await fresh(st(52, 1, 5, 5)), { onAir: true, score: '52-1', graphic: false, parked: false });
  await ev(() => overFlow.start({ eventId: 'bar-return-ov6', inningsNo: 1, battingKey: 'A', overNumber: 6, runs: 12, wickets: 0, balls: ['1', '4', '0', '2', '4', '1'], batsmen: [], bowlers: [] }));
  eq('the between-overs card takes the bar', await ev(() => overFlow.holdsBar()), true);
  await ev(() => fullBar.take('t-card', 0));
  await score(st(52, 1, 6, 0));
  const waitIdle = async () => { for(let i = 0; i < 120; i++){ if(await ev(() => overFlow.phase === 'idle')) return true; await O.page.waitForTimeout(100); } return false; };
  eq('…runs its course under the full-size card', await waitIdle(), true);
  eq('…the bar stays off air for the full-size card, the score waits', await look(), { onAir: false, score: '52-1', graphic: false, parked: true });
  await graphic();
  await toLeaving();
  await ev(() => fullBar.release('t-card'));
  await toEnd();
  eq('the full-size card lets go as a graphic leaves: the bar is back, with the new over', await look(), { onAir: true, score: '52-1', graphic: false, parked: false });
  eq('…on the new over', await ev(() => `${lastState.score.overs}.${lastState.score.balls}`), '6.0');

  console.log('\n# 6. a score parked earlier never comes back over a newer one');
  eq('(a clean start)', await fresh(st(56, 1, 6, 1)), { onAir: true, score: '56-1', graphic: false, parked: false });
  await ev((s) => { pendingStateUpdate = s; }, st(30, 0, 3, 0));     // left behind, whatever left it
  await score(st(57, 1, 6, 2));
  eq('a newer score goes on the bar', await look(), { onAir: true, score: '57-1', graphic: false, parked: false });
  await graphic();
  await toEnd();
  eq('…and a graphic after it leaves the newer score on the bar', await look(), { onAir: true, score: '57-1', graphic: false, parked: false });

  eq('no script errors', O.errors, []);
  await O.ctx.close();
  await browser.close();
}

main().catch(e => { console.error(e); fail++; }).finally(() => {
  console.log(`\n================  ${pass} passed, ${fail} failed  ================`);
  process.exit(fail ? 1 : 0);
});
