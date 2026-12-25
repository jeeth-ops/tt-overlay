// 🏅 MILESTONE BAND — FIFTY / HUNDRED, TEAM 50 UP and POWERPLAY ENDS on the
// score bar (cricket-overlay.html, #event-mband), in a real Chromium:
//   - what each one says, and that no running score is on any of them;
//   - the counter ends on the milestone's own number, one mark per 10 runs;
//   - names of any length stay inside their room, at 1920 and 854 wide;
//   - white type or dark, readable on the team's colour (a white team too);
//   - POWERPLAY ENDS: five fielders beyond the ring (four in an ODI), all
//     of them inside the bar;
//   - afterwards the live bar is back; the other milestones keep their card.
//
// Run:  NODE_PATH=$(npm root -g) node test/cricket/milestone-band-test.js
//       (needs playwright + a chromium, and gsap: npm install --no-save gsap)
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const ROOT = path.join(__dirname, '..', '..');
const GSAP = require.resolve('gsap/dist/gsap.min.js');
const SOCKET = `window.__h={};window.io=()=>{const s={on:(e,f)=>{(__h[e]=__h[e]||[]).push(f);return s},emit:()=>s,connected:true,disconnect(){},io:{on(){}}};return s};`;
let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
async function overlay(browser, o){
  const w = o.w || 1920;
  const page = await (await browser.newContext({ viewport: { width: w, height: Math.round(w * 9 / 16) } })).newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  await page.route('**/*', (r) => {
    const u = new URL(r.request().url());
    if(/gsap/.test(u.pathname)) return r.fulfill({ contentType: 'text/javascript', path: GSAP });
    if(u.pathname === '/socket.io/socket.io.js') return r.fulfill({ contentType: 'text/javascript', body: SOCKET });
    const f = path.join(ROOT, decodeURIComponent(u.pathname));
    return u.hostname === 'overlay.test' && fs.existsSync(f) && fs.statSync(f).isFile() ? r.fulfill({ path: f }) : r.fulfill({ status: 404, body: '' });
  });
  await page.goto('http://overlay.test/cricket-overlay.html?room=MB&debug=1');
  await page.evaluate(([color, format]) => __h.liveCricketScore.forEach(f => f({ visible: true, format, oversPerInnings: 20, phase: 'REGULATION', inningsNumber: 1, battingTeam: 'A',
    teamA: { name: 'Goregaon Sports Club', short: 'GSC', color, logoUrl: '' }, teamB: { name: 'DY Patil Sports Academy', short: 'DYP', color: '#8b1e2b', logoUrl: '' }, theme: {},
    score: { runs: 54, wickets: 1, overs: 6, balls: 0 }, striker: { name: 'Rohit Sharma', id: 's1', runs: 50, balls: 32 }, nonStriker: { name: 'Ishan', id: 's2', runs: 2, balls: 1 },
    bowler: { name: 'Pawar', id: 'b1', overs: 1, balls: 0, runs: 9, wickets: 0 }, thisOver: [], milestonesHit: {}, target: null, inningsArchive: [], dismissedThisInnings: { A: [], B: [] } })), [o.color || '#e8590c', o.format || 'T20']);
  await page.waitForTimeout(2500);
  return page;
}
// the graphic while it holds (its own timeline, moved there)
const show = (page, evt) => page.evaluate((evt) => {
  if(activeEventTl) activeEventTl.time(activeEventTl.duration(), false);
  playEvent(evt);
  activeEventTl.pause(); activeEventTl.time(3.2, false);
  const q = (id) => document.getElementById(id), vis = (e) => !!e && e.getClientRects().length > 0;
  const band = q('event-mband'), box = band.getBoundingClientRect(), nm = q('mband-name'), t = (id) => vis(q(id)) ? q(id).textContent : '';
  const digits = [...document.querySelectorAll('#mband-num .mband-dg')].map(d => { const r = d.getBoundingClientRect(), m = (r.top + r.bottom) / 2; const b = [...d.querySelectorAll('b')].find(x => { const y = x.getBoundingClientRect(); return y.top <= m && y.bottom >= m; }); return b ? b.textContent : '?'; }).join('');
  const men = [...document.querySelectorAll('#mband-field .msf-m')].map(e => e.getBoundingClientRect());
  const ring = document.querySelector('#mband-field .msf-r'), rr = ring && ring.getBoundingClientRect();
  return { on: q('event-stage').classList.contains('mband-on'), number: vis(q('mband-plate')) ? digits : '', marks: vis(q('mband-scale')) ? q('mband-scale').children.length : 0,
    name: t('mband-name'), side: t('mband-side'), up: t('mband-up'), word: t('mband-word'), text: band.innerText,
    fits: !vis(nm) || (nm.scrollWidth <= nm.clientWidth + 1 && nm.getBoundingClientRect().bottom <= box.bottom && (!vis(q('mband-word')) || nm.getBoundingClientRect().right <= q('mband-word').getBoundingClientRect().left + 1)),
    ink: getComputedStyle(nm).color, num: getComputedStyle(q('mband-plate')).color,
    out: vis(q('mband-field')) ? men.filter(m => { const x = (m.left + m.right) / 2; return x < rr.left || x > rr.right; }).length : null,
    inside: men.every(m => m.top >= box.top - 0.5 && m.bottom <= box.bottom + 0.5) };
}, evt);
const E = {
  fifty: { kind: 'FIFTY', text: 'Rohit Sharma 50', sub: 'off 32 balls' }, hundred: { kind: 'HUNDRED', text: 'Rohit Sharma 100', sub: 'off 58 balls' },
  team: { kind: 'TEAM_MILESTONE', text: '50 UP', sub: 'GSC' }, pp: { kind: 'POWERPLAY_END', text: 'POWERPLAY ENDS', sub: '54-1' },
  long: { kind: 'HUNDRED', text: 'Venkatanarasimharajuvaripeta Subramaniam Chandrasekharan Iyer 200', sub: '' }
};
(async () => {
  const browser = await chromium.launch();
  const suites = [
    async () => {
      const p = await overlay(browser, {});
      let v = await show(p, E.fifty);
      eq('FIFTY: 50, the batter, the team, the word', [v.on, v.number, v.name, v.side, v.word, v.marks], [true, '50', 'Rohit Sharma', 'Goregaon Sports Club', 'FIFTY', 5]);
      eq('FIFTY: no balls and no score on it', /32|54/.test(v.text), false);
      v = await show(p, E.hundred);
      eq('HUNDRED: 100, ten marks', [v.number, v.word, v.marks], ['100', 'HUNDRED', 10]);
      v = await show(p, E.team);
      eq('TEAM 50 UP: the team, no player', [v.number, v.up, v.name, v.word, v.marks], ['50', 'UP', 'Goregaon Sports Club', '', 5]);
      v = await show(p, Object.assign({}, E.team, { text: '400 UP' }));
      eq('TEAM 400 UP', [v.number.trim(), v.marks, v.fits], ['400', 40, true]);
      v = await show(p, E.long);
      eq('a very long name beside DOUBLE HUNDRED stays in its room', [v.number, v.word, v.fits], ['200', 'DOUBLE HUNDRED', true]);
      v = await show(p, E.pp);
      eq('POWERPLAY ENDS: the words alone, five fielders out, all in the bar', [v.word, v.number, v.name, v.marks, v.out, v.inside], ['POWERPLAY ENDS', '', '', 0, 5, true]);
      eq('POWERPLAY ENDS: no score on it', /54/.test(v.text), false);
      const after = await p.evaluate(() => { activeEventTl.time(activeEventTl.duration(), false); return [document.getElementById('event-stage').classList.contains('ev-active'), eventState, getComputedStyle(document.getElementById('score-value')).opacity]; });
      eq('afterwards the live bar is back', after, [false, 'idle', '1']);
      v = await show(p, { kind: 'PARTNERSHIP', text: '50 PARTNERSHIP', sub: 'Rohit Sharma & Ishan' });
      eq('the other milestones keep their card', [v.on, await p.evaluate(() => document.getElementById('ec-word').textContent)], [false, 'PARTNERSHIP']);
      eq('no script errors', p.errors, []);
    },
    async () => {
      const p = await overlay(browser, { color: '#ffffff', format: 'ODI', w: 854 });
      let v = await show(p, E.team);
      eq('a white team: dark type, white number on a dark plate', [v.ink !== 'rgb(255, 255, 255)', v.num], [true, 'rgb(255, 255, 255)']);
      v = await show(p, E.long);
      eq('854 wide: a very long name stays in its room', v.fits, true);
      v = await show(p, E.pp);
      eq('ODI: four fielders out, all in the bar', [v.out, v.inside], [4, true]);
      eq('no script errors (854, ODI)', p.errors, []);
    }
  ];
  await Promise.all(suites.map(s => s()));
  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
