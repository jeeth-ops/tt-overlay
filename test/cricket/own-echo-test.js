// 🔁 THE PANEL'S OWN ECHO — both panels, on the REAL server.js
// (test/server-boot.js) with the real overlay, in Chromium.
//
// The bug: the server sends every state to the whole room — the panel that
// sent it included. Two pushes close together (a wicket, then its new batter;
// two quick edits) and the echo of the first came back after the second had
// left: its revision was lower than the panel's, which read as "the server
// is behind — the line dropped". A "🔁 Back online" toast with no outage and
// the state sent again; before the first ball, the older state was taken over
// the newer one for a moment.
//
//   1. before the first ball, two quick edits of a team name: the panel never
//      goes back to the first, and the overlay ends on the second
//   2. two pushes in one go, then two balls in one go: no "Back online", and
//      the overlay ends on the newest state
//   3. the server going back to an older state of this panel's (a copy of it
//      sent again by another page): the panel sends its newest again, no toast
//   4. another device a ball further: its state is taken; then the panel's
//      own newest push lands on the server last: the newer state goes up
//      again, no toast (the old code put it right too, with a toast)
//   5. another device's older state (three balls short): as before — the
//      panel's state goes up again and the toast says so
//   6. a dead line (it still reads "connected"), a ball, the line back:
//      "Back online — 1 ball scored offline…", and the overlay gets it
//   7. the line dropping and straight back with nothing scored meanwhile, and
//      a plain page reload: no "Back online" (the Clipper panel said it on
//      every reload: it pushes as it connects, so the server's copy of what
//      it already had came back older than the page)
//
//   node test/cricket/own-echo-test.js   (needs playwright + chromium; gsap from node_modules or its CDN)
const fs = require('fs');

let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tryResolve = (p) => { try { return require.resolve(p); } catch(e){ return null; } };
const GSAP = tryResolve('gsap/dist/gsap.min.js');

async function main(){
  const { chromium } = require('playwright');
  const { bootServer } = require('../server-boot.js');
  const { port } = await bootServer();
  const browser = await chromium.launch();
  const errors = [];
  async function open(url, w, h){
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    // every toast a panel shows, kept for the checks below (through a reload too)
    await ctx.addInitScript(() => {
      window.__toasts = [];
      document.addEventListener('DOMContentLoaded', () => {
        const el = document.getElementById('toast');
        if(el) new MutationObserver(() => window.__toasts.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
      });
    });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(url + ': ' + e.message));
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if(u.hostname === '127.0.0.1') return route.continue();
      if(/gsap/.test(u.pathname) && GSAP) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(GSAP) });
      if(/\.js$/.test(u.pathname)) return route.fulfill({ contentType: 'text/javascript', body: '' });
      if(/fonts\.googleapis/.test(u.hostname)) return route.fulfill({ contentType: 'text/css', body: '' });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`http://127.0.0.1:${port}${url}`);
    return { ctx, page };
  }
  const connected = (page) => page.waitForFunction(() => { try { return socket && socket.connected; } catch(e){ return false; } }, null, { timeout: 15000 });
  const until = async (fn, test, ms) => { const end = Date.now() + (ms || 8000); let v; while(Date.now() < end){ v = await fn(); if(test(v)) return v; await sleep(100); } return v; };

  for(const [file, label] of [['cricket-panel', 'Cricket Panel'], ['cricket-panel3', 'Cricket Panel 3']]){
    console.log(`\n######## ${label} (${file}.html) ########`);
    const L = (s) => `${label}: ${s}`;
    const room = 'ECHO' + file.length;
    const OV = await open(`/cricket-overlay?room=${room}`, 1280, 720);
    const P = await open(`/${file}?room=${room}`, 1500, 950);
    await connected(P.page);
    await P.page.evaluate(() => {
      state.format = 'T20'; state.battingTeam = 'A';
      state.teamA.players = ['Arav', 'Bilal', 'Chirag', 'Dev', 'Eshan', 'Farhan', 'Gagan', 'Harsh', 'Ishaan', 'Jai', 'Kabir'].map((n, i) => ({ id: 'a' + (i + 1), name: n, isXI: true }));
      state.teamB.players = [{ id: 'm1', name: 'Manav', isXI: true }, { id: 'r1', name: 'Rohan', isXI: true }];
      state.striker = { name: 'Arav', id: 'a1', runs: 0, balls: 0, fours: 0, sixes: 0 };
      state.nonStriker = { name: 'Bilal', id: 'a2', runs: 0, balls: 0, fours: 0, sixes: 0 };
      setLiveBowler('Manav', 'm1'); renderSquadUI(); renderPanel(); pushState(true, true);
    });
    await OV.page.waitForFunction(() => window.gsap && document.getElementById('thisover-row'), null, { timeout: 15000 });
    await sleep(1500);
    const backOnline = () => P.page.evaluate(() => window.__toasts.filter(t => /Back online/.test(t)));
    const clearToasts = () => P.page.evaluate(() => { window.__toasts = []; });
    const panel = () => P.page.evaluate(() => [`${state.score.runs}/${state.score.wickets}`, `${state.score.overs}.${state.score.balls}`, state.ballLog.length]);
    const overlay = () => OV.page.evaluate(() => { try { return lastState ? [`${lastState.score.runs}/${lastState.score.wickets}`, `${lastState.score.overs}.${lastState.score.balls}`] : null; } catch(e){ return null; } });
    await clearToasts();

    // 1. before the first ball: two quick edits — the echo of the first comes back after the second left
    await P.page.evaluate(() => {
      window.__names = [];
      socket.on('liveCricketScore', () => window.__names.push(state.teamA.name));   // after the panel's own handler
      state.teamA.name = 'Riverside One'; pushState(true);
      state.teamA.name = 'Riverside Two'; pushState(true);
    });
    await sleep(1500);
    const names = await P.page.evaluate(() => window.__names);
    eq(L('before the first ball, two quick edits: both come back from the server'), names.length >= 2, true);
    eq(L('…and the panel never goes back to the first'), names.filter(n => n !== 'Riverside Two'), []);
    eq(L('…the panel ends on the second'), await P.page.evaluate(() => state.teamA.name), 'Riverside Two');
    eq(L('…and so does the overlay'), await until(() => OV.page.evaluate(() => lastState && lastState.teamA ? lastState.teamA.name : null), v => v === 'Riverside Two'), 'Riverside Two');
    eq(L('…no "Back online" toast'), await backOnline(), []);

    // 2. a ball, then two pushes in one go, then two balls in one go
    await P.page.evaluate(() => recordBall('1'));
    await sleep(800);
    await clearToasts();
    await P.page.evaluate(() => { pushState(true); pushState(true); });
    await sleep(1500);
    eq(L('two pushes in one go → no "Back online" toast'), await backOnline(), []);
    const old = await P.page.evaluate(() => JSON.parse(JSON.stringify(lastBroadcastState)));   // a state this panel sent
    await P.page.evaluate(() => { recordBall('2'); recordBall('1'); });
    await sleep(1500);
    eq(L('two balls in one go → no "Back online" toast'), await backOnline(), []);
    eq(L('…the panel: 4/0 after 0.3'), await panel(), ['4/0', '0.3', 3]);
    eq(L('…and the overlay ends there too'), await until(overlay, v => v && v[1] === '0.3'), ['4/0', '0.3']);

    // 3. the server goes back to an older state of this panel's (another page sends a copy of it again)
    await OV.page.evaluate((s) => socket.emit('updateCricketScore', s), old);
    await sleep(1500);
    eq(L('the server back on an older state of the panel\'s → the panel\'s newest goes up again'), await until(overlay, v => v && v[1] === '0.3'), ['4/0', '0.3']);
    eq(L('…the panel keeps its own'), await panel(), ['4/0', '0.3', 3]);
    eq(L('…with no "Back online" toast'), await backOnline(), []);

    // 4. another device a ball further: taken; then this panel's own newest push lands on the server last
    const newest = await P.page.evaluate(() => JSON.parse(JSON.stringify(lastBroadcastState)));   // the newest state this panel sent
    const further = await P.page.evaluate(() => {
      const s = JSON.parse(JSON.stringify(state));
      s.ballLog.push({ ...s.ballLog[s.ballLog.length - 1], over: '0.4', runs: 1, ballType: '1', scoreAfter: '5-0' });
      s.score = { runs: 5, wickets: 0, overs: 0, balls: 4 }; s.thisOver = [...(s.thisOver || []), '1'];
      s.localRev = (s.localRev || 0) + 50; s.localRevAt = Date.now();
      return s;
    });
    await OV.page.evaluate((s) => socket.emit('updateCricketScore', s), further);
    eq(L('another device a ball further → its state is taken'), await until(panel, v => v[1] === '0.4'), ['5/0', '0.4', 4]);
    await clearToasts();
    await OV.page.evaluate((s) => socket.emit('updateCricketScore', s), newest);   // (as the server takes this panel's push last)
    await sleep(1500);
    eq(L('the panel\'s own newest push landing on the server last → the newer state goes up again'), await until(overlay, v => v && v[1] === '0.4'), ['5/0', '0.4']);
    eq(L('…the panel keeps the newer state'), await panel(), ['5/0', '0.4', 4]);
    eq(L('…with no "Back online" toast'), await backOnline(), []);

    // 5. another device's older state (three balls short): taken as before
    await OV.page.evaluate((s) => socket.emit('updateCricketScore', s), { ...old, localRevAt: (old.localRevAt || 0) + 7 });
    await sleep(1500);
    eq(L('another device\'s older state → the panel\'s goes up again'), await until(overlay, v => v && v[1] === '0.4'), ['5/0', '0.4']);
    eq(L('…the panel keeps its own'), await panel(), ['5/0', '0.4', 4]);
    eq(L('…and says so, as before'), (await backOnline()).map(t => /3 balls scored offline/.test(t)), [true]);
    await clearToasts();

    // 6. a genuine outage: the line dies without saying so, a ball, the line back
    await P.page.evaluate(() => { const e = socket.io.engine; e.write = e.send = function(){}; });
    await P.page.evaluate(() => recordBall('1'));
    await sleep(300);
    eq(L('a dead line, a ball → the panel: 6/0 after 0.5'), await panel(), ['6/0', '0.5', 5]);
    await P.page.evaluate(() => socket.io.engine.close());           // the line comes back
    await connected(P.page);
    await sleep(2500);
    eq(L('the line back → "Back online — 1 ball scored offline"'), (await backOnline()).map(t => /1 ball scored offline/.test(t)), [true]);
    eq(L('…and the overlay gets it'), await until(overlay, v => v && v[1] === '0.5'), ['6/0', '0.5']);
    eq(L('…the panel keeps it'), await panel(), ['6/0', '0.5', 5]);

    // 7. no outage at all: the line drops and comes straight back, then a plain page reload
    await clearToasts();
    await P.page.evaluate(() => socket.io.engine.close());
    await connected(P.page);
    await sleep(2500);
    eq(L('the line drops and comes straight back, nothing scored meanwhile → no "Back online" toast'), await backOnline(), []);
    eq(L('…the panel as it was'), await panel(), ['6/0', '0.5', 5]);
    await P.page.reload();
    await connected(P.page);
    await sleep(2500);
    eq(L('a plain page reload → no "Back online" toast'), await backOnline(), []);
    eq(L('…the panel as it was'), await panel(), ['6/0', '0.5', 5]);
    eq(L('…and the overlay'), await until(overlay, v => v && v[1] === '0.5'), ['6/0', '0.5']);
    await OV.ctx.close(); await P.ctx.close();
  }
  eq('no page errors', errors, []);
  await browser.close();
}

main().catch(e => { console.error(e); fail++; }).finally(() => {
  console.log(`\n================  ${pass} passed, ${fail} failed  ================`);
  process.exit(fail ? 1 : 0);
});
