// Diagnosis 3b: the laptop panel in a REAL background tab (plain Chrome, no
// automation attached while measuring: Playwright keeps pages "visible").
// Laptop: a Chrome process with two tabs — the panel, then a blank tab in front.
// Phone: Playwright (Pixel 7). Phone-side timings only.
const fs = require('fs'), path = require('path'), cp = require('child_process'), http = require('http');
const REPO = require('path').resolve(__dirname, '../../..');
const F = require(path.join(REPO, 'test/merge-fixtures.js'));
const { bootServer } = require(path.join(REPO, 'test/server-boot.js'));
const GROOT = cp.execSync('npm root -g').toString().trim();
const { chromium, devices } = require(require.resolve('playwright', { paths: [REPO, GROOT] }));
const WS = require(require.resolve('ws', { paths: [REPO] }));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, ms, step){ const end = Date.now() + (ms || 8000); for(;;){ let v; try { v = await fn(); } catch(e){ v = null; } if(v) return v; if(Date.now() > end) return null; await sleep(step || 50); } }
const getJSON = (u) => new Promise((res, rej) => http.get(u, (r) => { let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch(e){ rej(e); } }); }).on('error', rej));
// evaluate in a tab over raw CDP (Runtime only: no focus / visibility emulation)
async function evalIn(wsUrl, expr){
  const ws = new WS(wsUrl);
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  const out = await new Promise((r) => { ws.on('message', (m) => { const d = JSON.parse(m); if(d.id === 1) r(d.result && d.result.result && d.result.result.value); }); ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); });
  ws.close(); return out;
}
(async () => {
  const { port } = await bootServer({ users: F.EMAIL_OF });
  const base = `http://127.0.0.1:${port}`;
  const udd = fs.mkdtempSync(path.join(require('os').tmpdir(), 'udd-'));
  const DBG = 9300 + Math.floor(Math.random() * 300);
  const chrome = cp.spawn('/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', [`--remote-debugging-port=${DBG}`, `--user-data-dir=${udd}`, '--no-sandbox', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });
  await until(() => getJSON(`http://127.0.0.1:${DBG}/json/version`), 15000, 200);
  // set the laptop up with Playwright attached, then detach
  let b = await chromium.connectOverCDP(`http://127.0.0.1:${DBG}`);
  const ctx = b.contexts()[0];
  // offline stubs, as the test rig does
  const QRJS = (() => { try { return fs.readFileSync(require.resolve('qrcodejs/qrcode.min.js', { paths: [REPO] }), 'utf8'); } catch (e) { return ''; } })();
  const FIREBASE_STUB = `window.firebase = { initializeApp: function(){ return {}; }, auth: function(){ return { currentUser: null, onAuthStateChanged: function(cb){ setTimeout(function(){ cb(null); }, 0); return function(){}; }, signOut: function(){ return Promise.resolve(); } }; } };`;
  await ctx.route('**/*', (r) => {
    const u = r.request().url();
    if(u.startsWith('http://127.0.0.1:') || u.startsWith('about:')) return r.continue();
    if(/qrcodejs/.test(u) && QRJS) return r.fulfill({ status: 200, contentType: 'application/javascript', body: QRJS });
    if(/firebase-app-compat/.test(u)) return r.fulfill({ status: 200, contentType: 'application/javascript', body: FIREBASE_STUB });
    if(/fonts\.(googleapis|gstatic)\.com/.test(u)) return r.fulfill({ status: 200, contentType: 'text/css', body: '' });
    return r.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
  });
  const L = ctx.pages()[0];
  L.on('dialog', d => d.accept());
  await L.goto(`${base}/cricket-panel3?uid=${F.USERS.work.uid}`);
  await L.waitForFunction(() => typeof state !== 'undefined' && typeof socket !== 'undefined' && document.getElementById('connect-btn'), null, { timeout: 20000 });
  const ROOM = 'BG' + Math.random().toString(36).slice(2, 6).toUpperCase();
  await L.fill('#match-id', ROOM); await L.click('#connect-btn');
  await L.waitForFunction((r) => socket && socket.connected && String(socket.io.opts.query.uid) === r, ROOM, { timeout: 15000 });
  await sleep(2200);
  await L.evaluate(() => {
    const lions = ['Arav', 'Bhavin', 'Chirag', 'Dev', 'Eshan', 'Farhan', 'Gaurav', 'Harsh', 'Ishaan', 'Jay', 'Kunal'];
    const tigers = ['Lalit', 'Manav', 'Nikhil', 'Om', 'Pranav', 'Qadir', 'Rohan', 'Sahil', 'Tanmay', 'Uday', 'Varun'];
    state.teamA.name = 'Lions XI'; state.teamA.short = 'LIO'; state.teamB.name = 'Tigers XI'; state.teamB.short = 'TIG';
    state.teamA.players = lions.map((n, i) => ({ id: 'a' + (i + 1), name: n, isXI: true }));
    state.teamB.players = tigers.map((n, i) => ({ id: 'b' + (i + 1), name: n, isXI: true }));
    state.format = 'Custom'; state.customOvers = 50; state.oversPerInnings = 50; state.battingTeam = 'A'; state.wagonWheelOn = false;
    state.striker = { name: 'Arav', id: 'a1', runs: 0, balls: 0, fours: 0, sixes: 0 };
    state.nonStriker = { name: 'Bhavin', id: 'a2', runs: 0, balls: 0, fours: 0, sixes: 0 };
    state.bowler = { name: 'Lalit', id: 'b1', overs: 0, balls: 0, maidens: 0, runs: 0, wickets: 0, runsThisOver: 0, wicketsThisOver: 0 };
    saveLocal(); renderPanel(); pushState(true);
  });
  await sleep(400);
  await L.click('#cr-remote-btn');
  const link = await until(() => L.evaluate(() => document.getElementById('cr-link') && document.getElementById('cr-link').value), 8000);
  await L.evaluate(() => { const o = document.getElementById('cr-remote-overlay'); if(o) o.classList.remove('show'); });
  await ctx.unroute('**/*');
  await b.close();   // detach (the Chrome process keeps running)
  await sleep(500);
  const tabs = await getJSON(`http://127.0.0.1:${DBG}/json/list`);
  const lt = tabs.find(t => /cricket-panel3/.test(t.url));
  const vis = () => evalIn(lt.webSocketDebuggerUrl, 'document.visibilityState');

  // phone
  const pb = await chromium.launch();
  const pctx = await pb.newContext(Object.assign({}, devices['Pixel 7']));
  await pctx.route('**/*', (r) => { const u = r.request().url(); if(u.startsWith('http://127.0.0.1:')) return r.continue(); return r.fulfill({ status: 200, contentType: 'text/css', body: '' }); });
  const Ph = await pctx.newPage();
  await Ph.goto(link);
  await until(() => Ph.evaluate(() => window.__crPhone && window.__crPhone.state()[1] === 'Synced'), 15000);
  const tapMs = async (keys) => {
    const t = [];
    for(const k of keys){
      const t0 = Date.now(); await Ph.tap(`#pad [data-ball="${k}"]`, { timeout: 5000 }).catch(() => {});
      await until(async () => (await Ph.evaluate(() => window.__crPhone.queue.length)) === 0, 30000, 10);
      t.push(Date.now() - t0);
      await sleep(250);
    }
    return t;
  };
  const host = async (n) => JSON.stringify(await Ph.evaluate((n) => window.__crPhone.diag.cmds.slice(-n).map(c => c.host), n));
  console.log('laptop tab in front · visibility', await vis(), '· tap→confirmed ms', (await tapMs(['0', '1'])).join(', '), '· laptop work ms', await host(2));
  // a new tab in front of the panel (same window) — the panel goes to the background
  await getJSON(`http://127.0.0.1:${DBG}/json/new?about:blank`).catch(() => null);
  await new Promise((r) => { const req = http.request({ host: '127.0.0.1', port: DBG, path: '/json/new?about:blank', method: 'PUT' }, (res) => { res.resume(); res.on('end', r); }); req.on('error', r); req.end(); });
  await sleep(2000);
  console.log('another tab in front · visibility', await vis());
  console.log('panel in background · tap→confirmed ms', (await tapMs(['0', '1'])).join(', '), '· laptop work ms', await host(2));
  if(process.env.LONG){
    const mins = Number(process.env.LONG);
    console.log(`waiting ${mins} min with the panel in the background…`);
    await sleep(mins * 60 * 1000);
    console.log(`after ${mins} min · visibility`, await vis(), '· tap→confirmed ms', (await tapMs(['0', '1'])).join(', '), '· laptop work ms', await host(2));
    console.log('phone state', JSON.stringify(await Ph.evaluate(() => window.__crPhone.state())));
  }
  await pb.close(); chrome.kill('SIGKILL');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
