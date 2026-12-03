// 🧊 The cricket overlay at rest costs nothing — in a software-rendered
// Chromium (no GPU: what vMix's browser input is), at 1920x1080 on a
// see-through page. A graphic that just sits on air — the score bar between
// balls, a scorecard, the toss, the Playing XI, the Match Intro, a player
// card — can stay up for minutes, and in vMix every frame that changes is
// drawn by the CPU. So once each one has settled, for two seconds:
//   • no CSS animation / transition / Web Animation is running
//   • no GSAP tween is running
//   • no style or layout is being recalculated
//   • no animation frames are being asked for at all (a loop of its own, or
//     GSAP's ticker left running — it goes to sleep within two seconds of
//     the last animation, and is given that time first)
// …and a whole run of graphics raises no page error.
//
// Run:  NODE_PATH=$(npm root -g) node test/cricket/overlay-idle-test.js
//       (needs playwright + a chromium, and gsap: npm install --no-save gsap)
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', '..');
let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tryResolve = (p) => { try { return require.resolve(p); } catch(e){ return null; } };
const GSAP = tryResolve('gsap/dist/gsap.min.js');
if(!GSAP){ console.log('gsap is not installed — npm install --no-save gsap'); process.exit(1); }
// a stand-in socket.io: the test plays the server (window.__emit)
const SOCKET = `window.__h={};window.io=function(){const s={on:(e,f)=>{(window.__h[e]=window.__h[e]||[]).push(f);return s},emit:()=>s,listeners:(e)=>(window.__h[e]||[]).slice(),connected:true,disconnect(){},io:{on(){}}};setTimeout(()=>(window.__h.connect||[]).forEach(f=>f()),0);return s};window.__emit=(e,d)=>(window.__h[e]||[]).forEach(f=>f(d));`;
// every animation frame the page asks for, counted (GSAP's own ticker included)
const COUNT_FRAMES = `(() => { const raf = window.requestAnimationFrame.bind(window); window.__raf = 0;
  window.requestAnimationFrame = (cb) => raf((t) => { window.__raf++; cb(t); }); })();`;

const NAMES = ['Rohit Sharma', 'Yashasvi Jaiswal', 'Mohammed Abdul Rahman Siddiqui', 'Suryakumar Yadav', 'Rishabh Pant', 'Hardik Pandya', 'Ravindra Jadeja', 'Axar Patel', 'Kuldeep Yadav', 'Jasprit Bumrah', 'Mohammed Siraj'];
function card(kind, team, opp){
  const batters = NAMES.map((n, i) => ({ id: 'p' + i, name: n, runs: [9, 2, 64, 13, 11, 0, 31, 11, 4, 6, 7][i], balls: 10 + i, fours: 1, sixes: 0, sr: '100.0', status: i === 0 ? 'striker' : i === 1 ? 'nonStriker' : i === 10 ? 'notout' : 'out', howOut: 'c Pant b Bumrah' }));
  const bowlers = ['Mohammed Abdul Rahman Siddiqui', 'Aman Khan', 'Karsh Kothari', 'Shubham Mane', 'Alim Shaikh'].map((n, i) => ({ id: 'b' + i, name: n, overs: '4.0', maidens: 0, runs: [31, 38, 29, 34, 22][i], wickets: [2, 1, 3, 2, 1][i], econ: '7.75', dots: 9, wides: 1, noBalls: 0, current: i === 1 }));
  return { kind, inningsNo: 1, label: '1ST INNINGS', live: true, batting: kind === 'bat' ? team : opp, bowling: kind === 'bat' ? opp : team,
    info: { tournament: 'Padmakar Talim Shield 2026-27', venue: 'D Y Patil University Ground', date: '2026-11-08' },
    batters: kind === 'bat' ? batters : [], bowlers: kind === 'bat' ? [] : bowlers, groups: kind === 'bat' ? [] : [{ label: 'DID NOT BOWL', names: ['Harsh Rane'] }],
    total: { runs: 167, wickets: 9, overs: '19.5', target: null, extrasTotal: 9, extras: { wd: 4, b: 1, lb: 4 } }, fow: [] };
}
let SEQ = 1;
const gfx = (mode, data, extra) => ({ seq: SEQ++, gid: 'g-' + mode + SEQ, rev: 1, mode, startedAt: Date.now(), serverNow: Date.now(), data, ...(extra || {}) });
const idle = () => ({ seq: SEQ++, gid: null, mode: null, data: null, serverNow: Date.now() });

(async () => {
  const browser = await chromium.launch({ args: ['--disable-gpu', '--disable-gpu-compositing', '--force-color-profile=srgb'] });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if(u.hostname === 'cdnjs.cloudflare.com' || u.hostname === 'cdn.jsdelivr.net') return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(GSAP) });
    if(u.hostname !== 'overlay.test') return route.fulfill({ status: 404, body: '' });
    if(u.pathname === '/socket.io/socket.io.js') return route.fulfill({ contentType: 'text/javascript', body: SOCKET });
    const f = path.join(ROOT, decodeURIComponent(u.pathname));
    if(f.startsWith(ROOT) && fs.existsSync(f) && fs.statSync(f).isFile()) return route.fulfill({ path: f });
    return route.fulfill({ status: 404, body: '' });
  });
  await page.addInitScript(COUNT_FRAMES);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  await cdp.send('Performance.enable');
  await page.goto('http://overlay.test/cricket-overlay.html?room=IDLE');
  await page.evaluate(() => document.fonts.ready);
  const emit = (ev, d) => page.evaluate(([ev, d]) => window.__emit(ev, d), [ev, d]);
  const logo = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 220; c.height = 256; const x = c.getContext('2d');
    x.beginPath(); x.moveTo(110, 8); x.lineTo(210, 46); x.lineTo(196, 160); x.quadraticCurveTo(172, 222, 110, 250); x.quadraticCurveTo(48, 222, 24, 160); x.lineTo(10, 46); x.closePath();
    x.fillStyle = '#c8102e'; x.fill(); x.fillStyle = '#fff'; x.font = '900 64px sans-serif'; x.textAlign = 'center'; x.fillText('GSC', 110, 150); return c.toDataURL('image/webp', 0.86); });
  const tA = { name: 'Goregaon Sports Club', short: 'GSC', color: '#e8590c', logoUrl: logo };
  const tB = { name: 'DY Patil Sports Academy', short: 'DYP', color: '#8b1e2b', logoUrl: logo };
  const bar = (o) => Object.assign({ visible: true, format: 'T20', oversPerInnings: 20, phase: 'REGULATION', inningsNumber: 1, battingTeam: 'A', teamA: tA, teamB: tB, theme: {},
    score: { runs: 142, wickets: 4, overs: 16, balls: 2 }, striker: { name: 'Harsh Mendon', id: 's1', runs: 49, balls: 31, fours: 4, sixes: 2 }, nonStriker: { name: 'Shivansh Singh', id: 's2', runs: 22, balls: 18 },
    bowler: { name: 'Yogesh Pawar', id: 'b1', overs: 3, balls: 2, runs: 27, wickets: 1 }, thisOver: ['1', '4'], milestonesHit: {}, target: null, inningsArchive: [], dismissedThisInnings: { A: [], B: [] } }, o || {});

  // two seconds of a graphic that is just sitting there
  const metrics = async () => { const m = {}; (await cdp.send('Performance.getMetrics')).metrics.forEach(x => { m[x.name] = x.value; }); return m; };
  const gsapFrame = () => page.evaluate(() => (window.gsap ? gsap.ticker.frame : 0));
  async function settle(){
    // GSAP's ticker runs on for up to two seconds after the last animation
    // (it checks every 120 frames whether it has anything left to do)
    for(let i = 0; i < 40; i++){ const f0 = await gsapFrame(); await sleep(150); if(await gsapFrame() === f0) return; }
  }
  async function still(name){
    await settle();
    const p0 = await page.evaluate(() => ({ raf: window.__raf, gsap: window.gsap ? gsap.ticker.frame : 0 }));
    const m0 = await metrics();
    await sleep(2000);
    const m1 = await metrics();
    const p1 = await page.evaluate(() => ({ raf: window.__raf, gsap: window.gsap ? gsap.ticker.frame : 0 }));
    const seen = await page.evaluate(() => {
      const label = (el) => !el || !el.tagName ? '?' : el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.classList && el.classList.length ? '.' + [...el.classList].slice(0, 3).join('.') : '');
      const anims = document.getAnimations().filter(a => a.playState === 'running').map(a => (a.animationName || a.transitionProperty || 'animation') + ' on ' + label(a.effect && a.effect.target));
      const tweens = window.gsap ? gsap.globalTimeline.getChildren(true, true, false).filter(t => t.isActive() && t.duration() > 0).map(t => (t.targets()[0] && label(t.targets()[0])) || 'tween') : [];
      return { anims: [...new Set(anims)].slice(0, 8), tweens: [...new Set(tweens)].slice(0, 8) };
    });
    const styles = m1.RecalcStyleCount - m0.RecalcStyleCount, layouts = m1.LayoutCount - m0.LayoutCount;
    const frames = p1.raf - p0.raf;
    console.log(`        ${name}: ${styles} style / ${layouts} layout recalculations, ${frames} animation frames asked for (GSAP's ticker: ${p1.gsap - p0.gsap})`);
    eq(name + ': nothing animating (CSS / Web Animations, GSAP tweens)', seen, { anims: [], tweens: [] });
    eq(name + ': no style / layout work, no animation frames', [styles <= 2, layouts <= 1, frames <= 3], [true, true, true]);
  }

  await emit('liveCricketScore', bar());
  await sleep(4000);
  await still('the score bar, on air between balls');
  await emit('liveCricketScore', bar({ score: { runs: 146, wickets: 4, overs: 16, balls: 3 }, striker: { name: 'Harsh Mendon', id: 's1', runs: 53, balls: 32, fours: 5, sixes: 2 }, thisOver: ['1', '4', '4'] }));
  await sleep(3000);
  await still('…after a ball');
  await emit('cricketEvent', { kind: 'WICKET', text: 'WICKET', sub: 'Harsh Mendon', durationMs: 4000,
    data: { batTeam: { name: tA.name, short: tA.short, color: tA.color }, bowlTeam: { name: tB.name, short: tB.short, color: tB.color }, batter: { name: 'Harsh Mendon', runs: 53, balls: 32 }, bowler: { name: 'Yogesh Pawar' }, howOut: 'c Pant b Pawar', score: '146/5' } });
  await sleep(7000);
  await still('…after a WICKET animation');

  // the full-screen graphics, each held on air (the times: when each one has settled)
  const players = (t) => NAMES.map((n, i) => ({ id: t.short + i, name: n, role: i < 6 ? 'BAT' : 'BOWL', captain: i === 0, wk: i === 4 }));
  const graphics = [
    ['the toss', () => gfx('toss', { teamA: tA, teamB: tB, winner: 'B', decision: 'BOWL', info: {} }, { toss: { durationSec: null, readyAt: Date.now() + 2200, expiresAt: null } }), 6000],
    ['the Playing XI', () => gfx('playingXI', { teams: [{ ...tA, players: players(tA) }, { ...tB, players: players(tB) }], info: { tournament: 'T20 League' } }, { xi: { swapAt: Date.now() + 11500, endAt: Date.now() + 23900 } }), 6000],
    ['the Match Intro', () => gfx('matchIntro', { teamA: tA, teamB: tB, info: { tournament: 'Padmakar Talim Shield', venue: 'DY Patil Ground' } }, { intro: { readyAt: Date.now() + 7200, durationSec: null, expiresAt: null } }), 8000],
    ['the batting card', () => gfx('scorecard', card('bat', tA, tB), { card: { durationSec: null, readyAt: Date.now() + 1400, expiresAt: null } }), 5000],
    ['the bowling card', () => gfx('scorecard', card('bowl', tB, tA), { card: { durationSec: null, readyAt: Date.now() + 1400, expiresAt: null } }), 5000]
  ];
  for(const [name, make, settled] of graphics){
    await emit('cricketGraphicState', make());
    await sleep(settled);
    await still(name + ', held on air');
    await emit('cricketGraphicState', idle());
    await sleep(2500);
  }
  await still('the score bar again, after them all');
  await emit('cricketPlayerStat', { data: { scope: 'match', teamName: tA.name, teamShort: tA.short, teamColor: tA.color, teamLogo: '', playerName: 'Ishan Kishan', runs: 13, balls: 5, sr: '260.0', fours: 1, sixes: 1 } });
  await sleep(4000);
  await still('a player card, held on air');
  await emit('cricketHidePlayerStat', {});
  await sleep(2500);
  await still('…and after it');

  eq('no page errors through it all', errors, []);
  await browser.close();
  console.log(`\n================  ${pass} passed, ${fail} failed  ================`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
