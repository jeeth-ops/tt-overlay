// ↩️ UNDO THAT STAYS UNDONE — both panels, on the REAL server.js
// (test/server-boot.js) with the real overlay, in Chromium.
//
// The bug: Undo put back a snapshot that still carried the revision it had
// when it was taken, so every undone state went out with a LOWER revision
// than the state it replaced. Once the connection came back (or the page
// was refreshed), the server's copy from before the Undo outranked the
// panel's and was taken back — the undone balls of the current over
// returned — and the undo stack, already popped, no longer matched: the
// next Undo jumped into the previous over.
//
//   1. two Undos while the connection is dead (it still reads "connected"),
//      then a fresh connection: the undone state stays, on the panel and the
//      overlay; the next Undo takes exactly one more ball; a refresh keeps it
//   2. another device genuinely ahead (more balls than this panel has): its
//      state is taken, and this panel's old undo steps are let go — Undo
//      never jumps back past balls it did not score
//
//   node test/cricket/undo-reconnect-test.js   (needs playwright + chromium; gsap from node_modules or its CDN)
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

  for(const [file, label] of [['cricket-panel', 'Cricket Panel'], ['cricket-panel3', 'Cricket Panel 3']]){
    console.log(`\n######## ${label} (${file}.html) ########`);
    const L = (s) => `${label}: ${s}`;
    const room = 'UNDO' + file.length;
    const OV = await open(`/cricket-overlay?room=${room}`, 1280, 720);
    const P = await open(`/${file}?room=${room}`, 1500, 950);
    await connected(P.page);
    await P.page.evaluate(() => {
      state.format = 'T20'; state.battingTeam = 'A';
      state.teamA.players = ['Rohit', 'Ishan', 'Surya', 'Tilak', 'Hardik', 'Tim', 'Krunal', 'Piyush', 'Jasprit', 'Akash', 'Arjun'].map((n, i) => ({ id: 'a' + (i + 1), name: n, isXI: true }));
      state.teamB.players = [{ id: 'm1', name: 'Mukesh', isXI: true }, { id: 'r1', name: 'Raj', isXI: true }, { id: 'f1', name: 'Jadeja', isXI: true }];
      state.striker = { name: 'Rohit', id: 'a1', runs: 0, balls: 0, fours: 0, sixes: 0 };
      state.nonStriker = { name: 'Ishan', id: 'a2', runs: 0, balls: 0, fours: 0, sixes: 0 };
      setLiveBowler('Mukesh', 'm1'); renderSquadUI(); renderPanel(); pushState(true, true);
    });
    await OV.page.waitForFunction(() => window.gsap && document.getElementById('thisover-row'), null, { timeout: 15000 });
    const panel = () => P.page.evaluate(() => [`${state.score.runs}/${state.score.wickets}`, `${state.score.overs}.${state.score.balls}`, state.thisOver.join(' '), state.ballLog.length]);
    const overlay = () => OV.page.evaluate(() => { try { return lastState ? [`${lastState.score.runs}/${lastState.score.wickets}`, `${lastState.score.overs}.${lastState.score.balls}`, (lastState.thisOver || []).join(' ')] : null; } catch(e){ return null; } });
    const until = async (fn, test, ms) => { const end = Date.now() + (ms || 8000); let v; while(Date.now() < end){ v = await fn(); if(test(v)) return v; await sleep(100); } return v; };
    const undo = () => P.page.evaluate(() => document.getElementById('undo-btn').click());
    // over 1 (singles and twos — no boundary graphics holding the bar), then three balls of over 2
    for(const k of ['1', '0', '2', '1', '2', '0']){ await P.page.evaluate((k) => recordBall(k), k); await sleep(120); }
    await P.page.evaluate(() => { if(document.getElementById('newover-modal-overlay').classList.contains('show')){ closeNewOverModal(); setLiveBowler('Raj', 'r1'); renderPanel(); pushState(true, true); } });
    for(const k of ['1', '2', '1']){ await P.page.evaluate((k) => recordBall(k), k); await sleep(120); }
    eq(L('scored: 10/0 after 1.3, this over 1 2 1'), await panel(), ['10/0', '1.3', '1 2 1', 9]);
    eq(L('…the overlay shows it'), await until(overlay, v => v && v[1] === '1.3', 15000), ['10/0', '1.3', '1 2 1']);

    // 1. the connection dies without saying so: nothing this laptop sends arrives
    await P.page.evaluate(() => { const e = socket.io.engine; e.write = e.send = function(){}; });
    await undo(); await sleep(300); await undo(); await sleep(300);
    eq(L('two Undos on the dead connection → 7/0 after 1.1 on the panel'), await panel(), ['7/0', '1.1', '1', 7]);
    await P.page.evaluate(() => socket.io.engine.close());           // the line comes back
    await connected(P.page);
    await sleep(2500);
    eq(L('connection back → the undone state stays (the current over\'s undone balls do NOT come back)'), await panel(), ['7/0', '1.1', '1', 7]);
    eq(L('…and goes out to the overlay'), await until(overlay, v => v && v[1] === '1.1', 8000), ['7/0', '1.1', '1']);
    await undo();
    await sleep(800);
    eq(L('the next Undo takes exactly the next ball (over 2\'s first), never a jump into over 1'), await panel(), ['6/0', '1.0', '', 6]);
    eq(L('…the overlay too'), await until(overlay, v => v && v[1] === '1.0', 8000), ['6/0', '1.0', '']);
    await P.page.reload();
    await connected(P.page);
    await sleep(2500);
    eq(L('a refresh keeps it'), await panel(), ['6/0', '1.0', '', 6]);
    await undo();
    await sleep(800);
    eq(L('…and Undo after the refresh takes over 1\'s last ball, one step'), await panel(), ['6/0', '0.5', '1 0 2 1 2', 5]);

    // 2. another device genuinely ahead: its state, and no undo step that would jump past its balls
    await P.page.evaluate(() => recordBall('1'));
    await sleep(600);
    const ahead = await P.page.evaluate(() => {
      const s = JSON.parse(JSON.stringify(state));
      s.ballLog.push({ ...s.ballLog[s.ballLog.length - 1], over: '1.1', runs: 2, ballType: '2', scoreAfter: '9-0' });
      s.score = { runs: 9, wickets: 0, overs: 1, balls: 1 }; s.thisOver = ['2'];
      s.localRev = (s.localRev || 0) + 50; s.localRevAt = Date.now();
      return s;
    });
    await OV.page.evaluate((s) => socket.emit('updateCricketScore', s), ahead);   // as the other device sends it
    const took = await until(panel, v => v[1] === '1.1', 6000);
    eq(L('another device ahead (a ball this panel never scored) → its state is taken'), took, ['9/0', '1.1', '2', 7]);
    eq(L('…and this panel\'s undo steps from before it are let go'), await P.page.evaluate(() => history.length), 0);
    await undo();
    await sleep(600);
    eq(L('Undo then never jumps back past the other device\'s ball'), await panel(), ['9/0', '1.1', '2', 7]);
    await OV.ctx.close(); await P.ctx.close();
  }
  eq('no page errors', errors, []);
  await browser.close();
}

main().catch(e => { console.error(e); fail++; }).finally(() => {
  console.log(`\n================  ${pass} passed, ${fail} failed  ================`);
  process.exit(fail ? 1 : 0);
});
