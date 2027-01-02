// Scratch rig: the real server, the real laptop panel (cricket-panel3, or
// opts.panel) and the real phone page (cricket-remote.html, or with opts.next
// the redesigned cricket-remote-next.html) in Chromium, paired by the QR link.
const fs = require('fs');
const path = require('path');
const REPO = require('path').resolve(__dirname, '../../..');
const F = require(path.join(REPO, 'test/merge-fixtures.js'));
const { bootServer, request } = require(path.join(REPO, 'test/server-boot.js'));
const { chromium, devices } = require(require.resolve('playwright', { paths: [REPO, require('child_process').execSync('npm root -g').toString().trim()] }));
const { proxy } = require('./netproxy.js');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const FIREBASE_STUB = `window.firebase = { initializeApp: function(){ return {}; }, auth: function(){ return { currentUser: null,
  onAuthStateChanged: function(cb){ setTimeout(function(){ cb(null); }, 0); return function(){}; }, signOut: function(){ return Promise.resolve(); } }; } };`;
const QRJS = (() => { try { return fs.readFileSync(require.resolve('qrcodejs/qrcode.min.js', { paths: [REPO] }), 'utf8'); } catch (e) { return ''; } })();
async function until(fn, ms, step){ const end = Date.now() + (ms || 8000); for(;;){ let v; try { v = await fn(); } catch(e){ v = null; } if(v) return v; if(Date.now() > end) return null; await sleep(step || 50); } }

async function rig(opts){
  opts = opts || {};
  const WORK = F.USERS.work;
  const { port, mem } = await bootServer({ users: F.EMAIL_OF, ...(opts.idTokens ? { idTokens: opts.idTokens } : {}) });
  const base = `http://127.0.0.1:${port}`;
  const lpx = opts.proxy ? await proxy(port) : null, ppx = opts.proxy ? await proxy(port) : null;
  const lbase = lpx ? `http://127.0.0.1:${lpx.port}` : base;
  const launchArgs = opts.throttle ? { headless: !opts.headed, ignoreDefaultArgs: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] } : {};
  const browser = await chromium.launch(launchArgs);
  const errors = [];
  async function ctxFor(o){
    const ctx = await browser.newContext(o);
    await ctx.route('**/*', (r) => {
      const u = r.request().url();
      if(u.startsWith('http://127.0.0.1:')) return r.continue();
      if(/qrcodejs/.test(u) && QRJS) return r.fulfill({ status: 200, contentType: 'application/javascript', body: QRJS });
      if(/gstatic\.com\/firebasejs\/.*firebase-app-compat/.test(u)) return r.fulfill({ status: 200, contentType: 'application/javascript', body: FIREBASE_STUB });
      if(/fonts\.(googleapis|gstatic)\.com/.test(u)) return r.fulfill({ status: 200, contentType: 'text/css', body: '' });
      return r.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    });
    return ctx;
  }
  const lctx = await ctxFor({ viewport: { width: 1500, height: 950 } });
  const L = await lctx.newPage();
  L.on('dialog', d => d.accept());
  L.on('pageerror', e => errors.push('laptop: ' + e.message));
  await L.goto(`${lbase}/${opts.panel || 'cricket-panel3'}?uid=${WORK.uid}`);
  await L.waitForFunction(() => typeof state !== 'undefined' && typeof socket !== 'undefined' && document.getElementById('connect-btn'), null, { timeout: 20000 });
  const ROOM = opts.room || 'RMT' + Math.random().toString(36).slice(2, 6).toUpperCase();
  await L.fill('#match-id', ROOM);
  await L.click('#connect-btn');
  await L.waitForFunction((r) => socket && socket.connected && String(socket.io.opts.query.uid) === r, ROOM, { timeout: 15000 });
  await sleep(2200);
  await L.evaluate(({ overs }) => {
    const lions = ['Arav', 'Bhavin', 'Chirag', 'Dev', 'Eshan', 'Farhan', 'Gaurav', 'Harsh', 'Ishaan', 'Jay', 'Kunal'];
    const tigers = ['Lalit', 'Manav', 'Nikhil', 'Om', 'Pranav', 'Qadir', 'Rohan', 'Sahil', 'Tanmay', 'Uday', 'Varun'];
    state.teamA.name = 'Lions XI'; state.teamA.short = 'LIO'; state.teamB.name = 'Tigers XI'; state.teamB.short = 'TIG';
    state.teamA.players = lions.map((n, i) => ({ id: 'a' + (i + 1), name: n, isXI: true }));
    state.teamB.players = tigers.map((n, i) => ({ id: 'b' + (i + 1), name: n, isXI: true }));
    state.format = 'Custom'; state.customOvers = overs; state.oversPerInnings = overs; state.battingTeam = 'A';
    state.striker = { name: 'Arav', id: 'a1', runs: 0, balls: 0, fours: 0, sixes: 0 };
    state.nonStriker = { name: 'Bhavin', id: 'a2', runs: 0, balls: 0, fours: 0, sixes: 0 };
    state.bowler = { name: 'Lalit', id: 'b1', overs: 0, balls: 0, maidens: 0, runs: 0, wickets: 0, runsThisOver: 0, wicketsThisOver: 0 };
    saveLocal(); renderPanel(); pushState(true);
  }, { overs: opts.overs || 5 });
  await sleep(400);
  // pair: the laptop's 📱 window → its QR link → the phone opens it
  // (opts.next: the laptop's "New phone design (test)" switch is on — the code opens /cricket-remote-next)
  if(opts.next) await L.evaluate(() => localStorage.setItem('cricketRemoteNextUi', '1'));
  await L.click('#cr-remote-btn');
  const link = await until(() => L.evaluate(() => document.getElementById('cr-link') && document.getElementById('cr-link').value), 8000);
  await L.evaluate(() => { const o = document.getElementById('cr-remote-overlay'); if(o) o.classList.remove('show'); });
  const pctx = await ctxFor(Object.assign({}, devices[opts.device || 'Pixel 7']));
  const Ph = await pctx.newPage();
  Ph.on('pageerror', e => errors.push('phone: ' + e.message));
  const plink = ppx ? link.replace(/^https?:\/\/[^/]+/, `http://127.0.0.1:${ppx.port}`) : link;
  await Ph.goto(plink);
  await until(() => Ph.evaluate(() => window.__crPhone && window.__crPhone.state()[1] === 'Synced'), 15000);
  const laptopOpen = () => L.evaluate(() => [...document.querySelectorAll('[id$="overlay"].show')].map(e => e.id).filter(id => id !== 'cr-remote-overlay'));
  const phoneView = () => Ph.evaluate(() => ({
    dock: document.getElementById('wwdock').classList.contains('show'),
    sheet: document.getElementById('sheet').classList.contains('show') ? (document.querySelector('#sheet-body h3') || {}).textContent || '(sheet)' : null,
    runs: (document.getElementById('runs') || {}).textContent, conn: window.__crPhone.state()[1], queue: window.__crPhone.queue.length
  }));
  const tap = (k) => Ph.tap(`#pad [data-ball="${k}"]`);
  return { lpx, ppx, plink, port, mem, base, browser, L, Ph, pctx, lctx, ROOM, link, errors, laptopOpen, phoneView, tap, request, sleep, until };
}
module.exports = { rig, sleep, until };
