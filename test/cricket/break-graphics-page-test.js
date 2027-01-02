/* 🎞️ MATCH BREAK HIGHLIGHTS — the graphics page by itself (clipper-helper/break-graphics.html).

   break-highlights-engine-test.js and break-highlights-ui-test.js run the whole
   show; this one looks at the page's own promises, scene by scene:
     A · nothing overlaps, nothing is cut, nothing leaves the safe frame — every
         graphic, with short, long and missing words, at four sizes of input;
     B · "covered" is only said when nothing of the clip is left in the picture
         (also over an opening that is still running);
     C · quick, overlapping commands: the last one is what stands, and a cleared
         page is really empty and really at rest;
     D · a page that reloads mid-show is back at once, standing still;
     E · a score that changes while its card is up: only the new figure rolls.

     NODE_PATH=$(npm root -g) node test/cricket/break-graphics-page-test.js
*/
const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');

const DIR = path.join(__dirname, '..', '..', 'clipper-helper');
const SLOW = 8;                     // B: every clock in the page runs this many times slower
let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, info) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; failures.push(name); console.log('  FAIL  ' + name + (info !== undefined ? ' :: ' + JSON.stringify(info).slice(0, 600) : '')); }
}

// ------------------------------------------------------------------ what the helper would send
const svg = (fill, text) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="330"><path d="M150 8 L290 50 C290 190 250 270 150 322 C50 270 10 190 10 50Z" fill="${fill}"/><text x="150" y="185" font-size="80" text-anchor="middle" fill="#fff" font-family="Arial" font-weight="700">${text}</text></svg>`);
const TEAMS = { A: { name: 'Mumbai Strikers', short: 'MUM', color: '#1a5bb8', logo: svg('#1a5bb8', 'MUM'), logoStyle: 'sticker' }, B: { name: 'National Cricket Club', short: 'NCC', color: '#0e7a3e', logo: svg('#0e7a3e', 'NCC'), logoStyle: 'circle' } };
const LONG = {
  teams: { A: { name: 'Navi Mumbai Corporate Premier League Warriors', short: 'NMCPLW', color: '#0b1f4d' }, B: { name: 'Thiruvananthapuram Super Kings Cricket Club', short: 'TSKCC', color: '#fde047' } },
  tournament: 'Memorial Inter-Corporate T20 Champions Trophy 2026–27', venue: 'University Sports Ground, Nerul, Navi Mumbai', details: 'Quarter-final 3 · University Sports Ground, Nerul, Navi Mumbai · Day 4 of 5',
  scoreLines: [{ team: 'A', score: '321/10', overs: '98.4 ov' }, { team: 'A', score: '245/8 d', overs: '171.0 ov' }, { team: 'B', score: '288/10', overs: '90.1 ov' }, { team: 'B', text: 'Yet to bat' }],
  status: 'Navi Mumbai Corporate Premier League Warriors lead by 278 runs with 2 wickets left on day four',
};
const matchMsg = (o, title) => ({ type: 'match', breakTitle: title || 'RAIN DELAY', graphics: { headline: 'MATCH HIGHLIGHTS' },
  match: Object.assign({ teams: TEAMS, tournament: 'Premier League 2027', title: 'Match 12', venue: 'Wankhede Stadium', format: 'T20', details: 'Match 12 · Wankhede Stadium', status: '', scoreLines: [{ team: 'A', score: '186/5', overs: '20.0 ov' }, { team: 'B', text: 'Yet to bat' }] }, o || {}) });
const ITEM = {
  wicket: { kind: 'wicket', headline: 'WICKET!', name: 'Shubman Gill', detail: 'c STEVE SMITH b PAT CUMMINS', over: '35TH OVER · BALL 6', innings: '1ST INNINGS', teamKey: 'A' },
  six: { kind: 'six', headline: 'SIX!', name: 'Virat Kohli', detail: 'off Pat Cummins', over: '12TH OVER · BALL 4', innings: '1ST INNINGS', teamKey: 'A' },
  four: { kind: 'four', headline: 'FOUR!', name: 'Rohit Sharma', detail: 'off Mitchell Starc', over: '5TH OVER · BALL 1', innings: '2ND INNINGS', teamKey: 'B' },
  extra: { kind: 'extra', headline: 'NO BALL + 4 BYES', name: '', detail: 'Bowler: Adam Zampa', over: '12TH OVER · BALL 4', innings: '1ST INNINGS', teamKey: 'A' },
  other: { kind: 'highlight', headline: 'HIGHLIGHT', name: 'Hardik Pandya', detail: 'Dot ball · Bowler: Adam Zampa', over: '12TH OVER · BALL 4', innings: '', teamKey: null },
  bare: { kind: 'extra', headline: 'WIDE', name: '', detail: '', over: '', innings: '', teamKey: null },
  long: { kind: 'wicket', headline: 'WICKET!', name: 'Venkatasubramanian Raghunathan', detail: 'c Christopher Fitzgerald-Montgomery b Mohammed Abdul Rahman Siddiqui · off a no ball', over: '132ND OVER · BALL 6', innings: '2ND INNINGS', teamKey: 'B' },
  longest: { kind: 'extra', headline: 'NO BALL + 4 LEG BYES', name: 'Christopher Fitzgerald-Montgomery', detail: 'Bowler: Venkatasubramanian Raghunathan', over: '132ND OVER · BALL 9', innings: '2ND INNINGS (SUPER OVER)', teamKey: 'A' },
};
const COVER = { sting: 400, intro: 480, opening: 720, ending: 720, break: 720 };
let seq = 10;
const scene = (name, o) => Object.assign({ type: 'scene', seq: ++seq, scene: name, at: Date.now(), revealMs: 700, coverMs: COVER[name] || 0 }, o || {});
const send = (p, m) => p.evaluate((x) => window.__aslBreak.handle(x), m);

// ------------------------------------------------------------------ what is on screen (runs in the page)
function look() {
  const st = document.getElementById('stage').getBoundingClientRect(), k = st.width / 1920, bad = [], items = [];
  const shown = (n) => { for (let e = n; e && e.id !== 'stage'; e = e.parentElement) { const c = getComputedStyle(e); if (c.visibility === 'hidden' || c.display === 'none' || c.opacity === '0') return false; } return true; };
  const box = (r) => ({ l: (r.left - st.left) / k, r: (r.right - st.left) / k, t: (r.top - st.top) / k, b: (r.bottom - st.top) / k });
  const pen = document.createElement('canvas').getContext('2d');
  // the letters themselves, not the line they stand in
  const ink = (n) => {
    const g = document.createRange(); g.selectNodeContents(n);
    const r = box(g.getBoundingClientRect()), c = getComputedStyle(n.querySelector('.ch,.rl') || n);
    pen.font = c.fontWeight + ' ' + c.fontSize + ' ' + c.fontFamily;
    const m = pen.measureText(c.textTransform === 'uppercase' ? n.textContent.toUpperCase() : n.textContent);
    r.t += m.fontBoundingBoxAscent - m.actualBoundingBoxAscent; r.b -= m.fontBoundingBoxDescent - m.actualBoundingBoxDescent;
    return r;
  };
  const add = (sel, root, whole) => root.querySelectorAll(sel).forEach((n) => { if (!shown(n) || (!whole && !n.textContent)) return; const r = whole ? box(n.getBoundingClientRect()) : ink(n); if (r.r - r.l > 1) items.push([(n.className || n.parentElement.className) + ' "' + (n.textContent || '').slice(0, 20) + '"', r, n]); });
  const card = document.querySelector('.card.on'), lt = document.getElementById('lt');
  if (card) { add('.kicker span,.mega,.tour,.details,.kind,.first,.last,.what,.when > span,.brand,.hl,.fixture,.title,.status span,.tname,.score,.mark > span,.sub,.foot .mv > span', card); add('.logo,.vs', card, true); }
  if (lt.classList.contains('on')) { add('.lt-word > div,.lt-name,.lt-sub,.lt-team span', lt); add('.lt-team .logo', lt, true); const b = box(lt.getBoundingClientRect()); if (b.l < 90 || b.r > 1830 || b.b > 890) bad.push('the caption leaves its place (or reaches the score bar) ' + JSON.stringify(b)); }
  add('#tag span', document.getElementById('stage'));
  for (const [n, r, e] of items) {
    if (r.l < 40 || r.r > 1880 || r.t < 20 || r.b > 1060) bad.push('outside the safe frame: ' + n + ' ' + [r.l, r.t, r.r, r.b].map(Math.round));
    if (getComputedStyle(e).overflow === 'hidden' && e.scrollWidth > e.clientWidth + 1) bad.push('cut: ' + n);
  }
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    const [a, x, p] = items[i], [b, y, q] = items[j];
    if (p.contains(q) || q.contains(p)) continue;
    if (Math.min(x.r, y.r) - Math.max(x.l, y.l) > 2 && Math.min(x.b, y.b) - Math.max(x.t, y.t) > 1) bad.push('overlap: ' + a + ' × ' + b);
  }
  if (document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight) bad.push('the page scrolls');
  if (!items.length) bad.push('nothing on screen');
  return bad;
}

(async () => {
  const server = http.createServer((req, res) => {
    const u = req.url.split('?')[0], f = u === '/graphics' ? 'break-graphics.html' : u === '/fonts/BigShoulders-Bold.ttf' ? 'break-font-BigShoulders-Bold.ttf' : null;
    if (!f) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': /html$/.test(f) ? 'text/html; charset=utf-8' : 'font/ttf' }); fs.createReadStream(path.join(DIR, f)).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch();
  const open = async (w, h, css) => {
    const page = await (await browser.newContext({ viewport: { width: w, height: h } })).newPage();
    page.errors = []; page.on('pageerror', (e) => page.errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/graphics`);
    await page.addStyleTag({ content: css || 'html{background:#f0f!important}' });
    await page.evaluate(() => document.fonts.load('700 100px "ASL Display"'));
    return page;
  };
  const reader = await (await browser.newContext()).newPage();
  // how much of the picture is the (magenta) clip: untouched, and through glass
  const clipIn = async (p) => reader.evaluate(async (b64) => {
    const i = new Image(); i.src = 'data:image/png;base64,' + b64; await i.decode();
    const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data; let clear = 0, any = 0;
    for (let k = 0; k < d.length; k += 4) { if (d[k] > 250 && d[k + 1] < 5 && d[k + 2] > 250) clear++; if (d[k] > 150 && d[k + 2] > 150 && d[k + 1] < 60) any++; }
    return { clear: clear / (d.length / 4), any: any / (d.length / 4) };
  }, (await p.screenshot({ type: 'png' })).toString('base64'));
  const slowDown = async (p) => {
    const cdp = await p.context().newCDPSession(p); await cdp.send('Animation.enable'); await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 / SLOW });
    await p.evaluate((K) => { const set = window.setTimeout.bind(window), now = Date.now.bind(Date), t0 = now(); window.setTimeout = (f, ms) => set(f, (ms || 0) * K); Date.now = () => t0 + (now() - t0) / K; }, SLOW);
  };
  const moving = (p) => p.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && a.effect.target.closest('.card,#lt,#tag,#frame,#cover')).map((a) => a.effect.target.className + ':' + a.effect.target.textContent));
  const jobs = [];
  const job = (fn) => jobs.push(fn);

  // ---------------------------------------------------------------- A
  const looks = [];
  for (const k of Object.keys(ITEM)) { looks.push(['caption · ' + k, null, () => scene('clip', { item: ITEM[k] })]); looks.push(['next highlight · ' + k, null, () => scene('intro', { next: ITEM[k] })]); }
  for (const c of ['opening', 'sting', 'ending', 'break']) { looks.push([c, null, () => scene(c)]); looks.push([c + ' · the longest words', [LONG, 'MAHARASHTRA DAY FELICITATION CEREMONY BR'], () => scene(c)]); }
  looks.push(['break · no teams known', [{ teams: { A: {}, B: {} }, scoreLines: [], tournament: '', venue: '' }], () => scene('break')]);
  for (const [w, h] of [[1920, 1080], [1280, 720], [854, 480], [1024, 768]]) job(async () => {
    const bad = [];
    for (const [name, m, mk] of looks) {
      const p = await open(w, h, '*,*::before,*::after{animation-duration:1ms!important;animation-delay:0ms!important;transition-duration:1ms!important;transition-delay:0ms!important}');
      await send(p, matchMsg(...(m || []))); await p.waitForTimeout(120); await send(p, mk()); await p.waitForTimeout(/^caption/.test(name) ? 700 : 850);
      for (const b of [...new Set(await p.evaluate(look)), ...p.errors].slice(0, 4)) bad.push(name + ' — ' + b);
      await p.context().close();
    }
    ok(`${w}×${h}: ${looks.length} graphics, no overlap, nothing cut, all inside the safe frame`, !bad.length, bad);
  });

  // ---------------------------------------------------------------- B
  for (const [n, mk] of [['sting', () => scene('sting', { next: ITEM.six })], ['intro', () => scene('intro', { next: ITEM.wicket })], ['break', () => scene('break')]]) job(async () => {
    const p = await open(960, 540); await send(p, matchMsg()); await p.waitForTimeout(200); await slowDown(p);
    await send(p, mk()); await p.waitForTimeout(COVER[n] * SLOW + 20);
    const m = await clipIn(p); ok(`${n}: nothing of the clip is left when it says "covered"`, m.any === 0 && await p.evaluate(() => window.__aslBreak.state().covered), m); await p.context().close();
  });
  job(async () => {
    const p = await open(960, 540); await send(p, matchMsg()); await send(p, scene('intro', { next: ITEM.six })); await p.waitForTimeout(1500); await slowDown(p);
    await send(p, scene('clip', { item: ITEM.six })); await p.waitForTimeout(420 * SLOW); const a = await clipIn(p);
    await send(p, scene('break')); await p.waitForTimeout(COVER.break * SLOW + 20); const b = await clipIn(p);
    ok('a card called while the clip is still being opened closes it again in time', a.clear > 0.02 && b.any === 0, [a, b]); await p.context().close();
  });

  // ---------------------------------------------------------------- C
  const QUICK = [() => scene('sting', { next: ITEM.six }), () => scene('clip', { item: ITEM.six }), () => scene('intro', { next: ITEM.four }), () => scene('break'), () => scene('clip', { item: ITEM.wicket }), () => scene('opening'), () => scene('ending'), () => scene('paused')];
  for (const gap of [60, 190, 420]) for (const end of ['clear', 'break', 'clip']) job(async () => {
    const p = await open(960, 540); await send(p, matchMsg());
    for (const q of QUICK) { await send(p, q()); await p.waitForTimeout(gap); }
    await send(p, scene(end, end === 'clip' ? { item: ITEM.wicket } : {})); await p.waitForTimeout(3600);
    const m = await clipIn(p), st = await p.evaluate(() => Object.assign(window.__aslBreak.state(), { cards: [...document.querySelectorAll('.card.on')].map((c) => c.id).join() })), run = await moving(p);
    const right = end === 'clear' ? m.clear === 1 && !st.cards && !run.length : end === 'break' ? m.any === 0 && st.cards === 'sc-break' && /186\/5/.test(st.cardText) : m.clear > 0.8 && st.caption && !st.cards;
    ok(`eight commands ${gap} ms apart, then ${end}: ${end === 'clear' ? 'the page is empty and at rest' : 'only that is on screen'}`, right && !p.errors.length, [m, st, run, p.errors]); await p.context().close();
  });

  // ---------------------------------------------------------------- D, E
  for (const [n, mk] of [['next highlight', () => scene('intro', { next: ITEM.wicket, resync: true })], ['break card', () => scene('break', { resync: true })], ['clip', () => scene('clip', { item: ITEM.six, resync: true, at: Date.now() - 2000 })]]) job(async () => {
    const p = await open(960, 540); await send(p, matchMsg()); await send(p, mk()); await p.waitForTimeout(60);
    const run = await moving(p), m = await clipIn(p); ok(`back in the middle of a ${n}: there at once, standing still`, !run.length && (n === 'clip' ? m.clear > 0.8 && m.clear < 1 : m.any === 0), [run, m]); await p.context().close();
  });
  job(async () => {
    const p = await open(960, 540); await send(p, matchMsg()); await send(p, scene('break')); await p.waitForTimeout(3000);
    await send(p, matchMsg({ scoreLines: [{ team: 'A', score: '187/5', overs: '20.0 ov' }, { team: 'B', text: 'Yet to bat' }] })); await p.waitForTimeout(40);
    const run = await moving(p); await p.waitForTimeout(1800);
    ok('the score changes under a break card: only the new figure rolls', run.length === 1 && /:7$/.test(run[0]) && /187\/5/.test(await p.evaluate(() => window.__aslBreak.state().cardText)), run); await p.context().close();
  });

  await Promise.all([0, 1, 2, 3].map(async () => { for (let j; (j = jobs.shift());) await j().catch((e) => ok('ran to its end', false, e.message)); }));
  await browser.close(); server.close();
  console.log(`\n${pass} passed, ${fail} failed` + (fail ? '\nFAILED: ' + failures.join(' | ') : ''));
  process.exit(fail ? 1 : 0);
})();
