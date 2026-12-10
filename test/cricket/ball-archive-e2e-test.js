/* 🗂️ Ball-by-ball local archive, end to end — EVERY delivery its own video
   file on this PC, in the folder of the batsman who faced it; the website
   still gets only the highlights.

   PART A — cricket-panel.html (the REAL panel, jsdom, scored the way the
   scorer scores) → the REAL Clipper Helper (clipper-helper/server.js, from a
   temp copy) → a fragmented MP4 that ffmpeg is still writing in real time
   (what vMix writes while it records) → files under
   <recording folder>/AllSportsLive/Matches/<Tournament>/<Match>/Ball_Recordings/.
   A stand-in website counts every upload (/api/clips/ingest).

   PART B — cricket-panel3.html → the REAL Stream Engine (its own master
   recording, registered through its STREAM_ENGINE_TEST_MASTER hook).

   Every frame of the recordings carries its own time in its brightness, so
   the first and last frame of every saved delivery say exactly which
   moment of the match it holds.

     npm install --no-save jsdom express      (or NODE_PATH pointing at them)
     node test/cricket/ball-archive-e2e-test.js
*/
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn, spawnSync, execFileSync } = require('child_process');
const { JSDOM, VirtualConsole } = require('jsdom');
const BA = require('../../clipper-helper/ballArchive');

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, detail){
  if(cond){ pass++; console.log('  PASS  ' + name); }
  else { fail++; fails.push(name); console.log('  FAIL  ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')); }
}
const head = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
if(spawnSync(FFMPEG, ['-version']).status !== 0){ console.log('ball-archive e2e: no ffmpeg — skipped'); process.exit(0); }
const REPO = path.join(__dirname, '..', '..');
const NODE_PATH = process.env.NODE_PATH || path.join(REPO, 'node_modules');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
function call(port, method, url, json){
  return new Promise((resolve, reject) => {
    const body = json ? Buffer.from(JSON.stringify(json)) : null;
    const r = http.request({ host: '127.0.0.1', port, method, path: url, headers: body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {} }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch(e){} resolve({ status: res.statusCode, json: j }); });
    });
    r.on('error', reject);
    if(body) r.write(body);
    r.end();
  });
}
// The recording's own time at the first / last frame of a file.
function timeAt(file, which){
  const args = which === 'first'
    ? ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=6:2:flags=area', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', 'pipe:1']
    : ['-v', 'error', '-sseof', '-0.25', '-i', file, '-frames:v', '1', '-vf', 'scale=6:2:flags=area', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', 'pipe:1'];
  const y = execFileSync(FFMPEG, args).subarray(0, 12);
  const col = (a) => (y[a] + y[a + 1] + y[a + 6] + y[a + 7]) / 4;
  const sec = Math.round((col(0) - 16) / 3), min = Math.round((col(2) - 16) / 3), frac = Math.max(0, Math.min(0.999, (col(4) - 16) / 200));
  return min * 60 + sec + frac;
}
function probe(file){
  const r = spawnSync(FFMPEG, ['-hide_banner', '-i', file]);
  const s = String(r.stderr);
  const m = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(s);
  return { duration: m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null, video: /Video: h264/.test(s), audio: /Audio: aac/.test(s) };
}
const near = (a, b, tol) => a != null && b != null && Math.abs(a - b) <= tol;
const pad2 = (n) => String(n).padStart(2, '0');
const walk = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]) : [];
const cpuSeconds = (pid) => { try { const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' '); return (Number(f[11]) + Number(f[12])) / 100; } catch(e){ return null; } };
// what vMix writes while it records: a fragmented MP4, 25 fps, 1 s GOP, AAC audio
const GEQ = "color=black:s=384x192:r=25,format=yuv420p,geq=lum='if(lt(X,128),16+3*mod(floor(T),60),if(lt(X,256),16+3*floor(T/60),16+200*(T-floor(T))))':cb=128:cr=128";

// ---------------------------------------------------------------- stand-in website
function startSite(port){
  const site = { offline: false, hits: [], ingests: [], ingested: new Set() };
  site.server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://site');
    if(site.offline){ site.hits.push({ method: req.method, path: u.pathname, offline: true }); req.socket.destroy(); return; }
    let size = 0;
    req.on('data', (c) => { size += c.length; });
    req.on('end', () => {
      site.hits.push({ method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams), size, headers: req.headers });
      const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if(u.pathname === '/api/clips/ingest'){
        const clipId = u.searchParams.get('clipId');
        site.ingests.push({ clipId, eventType: u.searchParams.get('eventType'), size });
        site.ingested.add(clipId);
        return send(200, { success: true });
      }
      if(u.pathname.startsWith('/api/clips/status/')){
        const id = decodeURIComponent(u.pathname.split('/').pop());
        return site.ingested.has(id) ? send(200, { success: true, status: 'COMPLETE', r2Status: 'uploaded', driveStatus: 'uploaded' }) : send(404, { success: false });
      }
      send(200, { success: true });
    });
  }).listen(port, '127.0.0.1');
  return site;
}

// ---------------------------------------------------------------- the real panel
function bootPanel(file, localUrl, realBase){
  let html = fs.readFileSync(path.join(REPO, file), 'utf8');
  html = html.replace(/<script[^>]*\bsrc=[^>]*><\/script>/g, '');
  const vc = new VirtualConsole();
  const errors = [];
  vc.on('jsdomError', (e) => errors.push(e.message));
  const calls = [];
  const toasts = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', pretendToBeVisual: true,
    url: 'https://example.test/cricket-panel?room=ASIACUP-FINAL-01', virtualConsole: vc,
    beforeParse(w){
      w.io = () => ({ on(){}, emit(){}, connected: false, disconnect(){} });
      // The local program is REAL (this PC); everything else (the website) is a stub.
      w.fetch = async (url, opts) => {
        const u = String(url);
        let body = null;
        try { body = opts && opts.body ? JSON.parse(opts.body) : null; } catch(e){}
        if(u.startsWith(localUrl)){
          const p = u.slice(localUrl.length);
          calls.push({ path: p.split('?')[0], body, at: Date.now() });
          const o = Object.assign({}, opts || {});
          delete o.signal;
          const r = await fetch(realBase() + p, o); // rejects (like a browser) while the program is down
          const text = await r.text();
          return { ok: r.ok, status: r.status, json: async () => JSON.parse(text || 'null'), text: async () => text };
        }
        calls.push({ path: u, body, stub: true, at: Date.now() });
        return { ok: true, status: 200, json: async () => ({ success: true }), text: async () => '{}' };
      };
      Object.defineProperty(w.navigator, 'mediaDevices', { value: { enumerateDevices: () => Promise.resolve([]), getUserMedia: () => Promise.reject(new Error('no camera')) } });
      w.firebase = undefined; w.alert = () => {}; w.confirm = () => true;
      w.crypto = w.crypto || {};
      if(!w.crypto.randomUUID) w.crypto.randomUUID = () => 'uuid-' + Math.random().toString(36).slice(2);
    }
  });
  const w = dom.window;
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  const E = (code) => w.eval(code);
  const origToast = w.toast;
  if(typeof origToast === 'function') w.eval('toast = (m) => { (window.__toasts = window.__toasts || []).push(String(m)); }');
  return { w, E, calls, errors, toasts: () => w.__toasts || [], dom };
}
const click = (P, sel) => P.w.document.querySelector(sel).dispatchEvent(new P.w.Event('click', { bubbles: true }));
// Match Setup → "Record every ball on this PC" (under the wagon wheel), flipped as the operator does
const baSwitch = (P, on) => P.E(`(() => { const b = document.getElementById('ms-ball-archive'); b.checked = ${!!on}; b.dispatchEvent(new Event('change')); })()`);
const player = (name, id) => `{ name:${JSON.stringify(name)}, id:${JSON.stringify(id)}, runs:0, balls:0, fours:0, sixes:0 }`;
const bowler = (name, id) => `{ name:${JSON.stringify(name)}, id:${JSON.stringify(id)}, overs:0, balls:0, maidens:0, runs:0, wickets:0, runsThisOver:0, wicketsThisOver:0 }`;
function setupMatch(P, matchId){
  P.E(`
    state = mergeWithDefaults(null);
    state.format = 'T20'; state.oversPerInnings = 20;
    state.matchLeague = 'Asia Cup 2026';
    state.teamA = Object.assign({}, state.teamA || {}, { name:'India', short:'IND', teamId:'team-ind' });
    state.teamB = Object.assign({}, state.teamB || {}, { name:'Pakistan', short:'PAK', teamId:'team-pak' });
    state.battingTeam = 'A'; state.inningsNumber = 1;
    state.striker = ${player('Rohit Sharma', 'p-rohit')};
    state.nonStriker = ${player('Shubman Gill', 'p-gill')};
    state.bowler = ${bowler('Shaheen Afridi', 'p-shaheen')};
    state.score = { runs:0, wickets:0, overs:0, balls:0 };
    state.thisOver = [];
    history = []; pendingHighlights = []; lastAutoWicketClip = null; pendingWicketDelivery = null;
    document.getElementById('match-id').value = ${JSON.stringify(matchId)};
  `);
}
const lastDbRow = (P) => JSON.parse(P.E('JSON.stringify(ballOutbox[ballOutbox.length-1] || null)'));

// The file a delivery must end up as, from the panel's own DB row for it
// (the canonical delivery record) — computed independently of the archive.
function expectedRel(row, teamName){
  const p = row.payload;
  const legal = !['Wd', 'Nb'].includes(p.kind);
  const ball = legal ? p.ballInOver : p.ballInOver + 1;
  const tag = p.kind === 'Wd' ? '_Wide' : p.kind === 'Nb' ? '_NoBall' : '';
  const s = BA.safeName(p.striker), b = BA.safeName(p.bowler);
  return `${teamName}/${s}/Over_${pad2(p.over + 1)}/Over_${pad2(p.over + 1)}_Ball_${pad2(ball)}${tag}_Striker_${s}_Bowler_${b}.mp4`;
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ball-archive-e2e-'));
  const recDir = path.join(tmp, 'vMix Recordings');
  fs.mkdirSync(recDir, { recursive: true });
  const sitePort = await freePort();
  const site = startSite(sitePort);
  const SITE = `http://127.0.0.1:${sitePort}`;
  const MATCH = 'ASIACUP-FINAL-01';

  // ---- the Clipper Helper, from a temp copy ----
  const hDir = path.join(tmp, 'ClipperHelper');
  fs.mkdirSync(hDir);
  for(const f of ['server.js', 'fmp4.js', 'clipOrganizer.js', 'ballArchive.js', 'package.json']) fs.copyFileSync(path.join(REPO, 'clipper-helper', f), path.join(hDir, f));
  const hPort = await freePort();
  fs.writeFileSync(path.join(hDir, 'config.json'), JSON.stringify({ port: hPort, vmixRecordingFile: recDir, clipsFolder: '', mainServerUrl: SITE, preRollSeconds: 15, postRollSeconds: 3 }));
  let helper = null, hLog = '';
  const startHelper = (env) => {
    helper = spawn(process.execPath, [path.join(hDir, 'server.js')], { cwd: hDir, env: Object.assign({}, process.env, { NODE_PATH, CLIPPER_NO_BROWSER: '1', FFMPEG_PATH: FFMPEG }, env || {}), stdio: ['ignore', 'pipe', 'pipe'] });
    helper.stdout.on('data', (d) => { hLog += d; }); helper.stderr.on('data', (d) => { hLog += d; });
  };
  const stopHelper = async () => { const h = helper; h.kill('SIGTERM'); await new Promise((r) => h.once('exit', r)); };
  const H = (m, u, j) => call(hPort, m, u, j);
  const helperUp = async () => { for(let i = 0; i < 150; i++){ await sleep(100); try { if((await H('GET', '/status')).status === 200) return true; } catch(e){} } return false; };
  const arch = async (q) => (await H('GET', `/ball-archive?matchId=${MATCH}&limit=5000${q ? '&' + q : ''}`)).json;
  const job = async (clipId) => ((await H('GET', `/clip-jobs/${encodeURIComponent(clipId)}`)).json || {}).job || null;
  const waitFor = async (fn, ms) => { const end = Date.now() + ms; let v; while(Date.now() < end){ v = await fn(); if(v) return v; await sleep(300); } return v; };

  let recorder = null, se = null, P = null;
  try {
    head('PART A · cricket-panel.html → Clipper Helper (vMix recording)');
    const recFile = path.join(recDir, 'Capture 2026-12-09.mp4');
    const W0 = Date.now();
    recorder = spawn(FFMPEG, ['-v', 'error', '-re', '-f', 'lavfi', '-i', GEQ, '-f', 'lavfi', '-i', 'sine=f=440:r=48000',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-keyint_min', '25', '-c:a', 'aac',
      '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-flush_packets', '1', '-f', 'mp4', recFile], { stdio: ['ignore', 'ignore', 'pipe'] });
    startHelper();
    ok('the Clipper Helper runs', await helperUp(), hLog.slice(-500));
    await H('POST', '/recording-start', { startedAt: W0, matchId: MATCH, mainServerUrl: SITE });
    P = bootPanel('cricket-panel.html', 'http://localhost:5005', () => `http://127.0.0.1:${hPort}`);
    ok('the panel boots without script errors', P.errors.length === 0, P.errors);
    setupMatch(P, MATCH);
    ok('Match Setup: "Record every ball on this PC" sits right under the wagon wheel switch — OFF on a PC that never switched it on',
      P.E("(() => { const r = document.getElementById('ms-ba-row'); return !!r && !!r.previousElementSibling && r.previousElementSibling.id === 'ms-ww-row' && document.getElementById('ms-ball-archive').checked === false && ballArchiveOn() === false; })()"));
    baSwitch(P, true);
    await waitFor(async () => P.toasts().some((t) => /Every ball is now recorded on this PC/.test(t)), 5000);
    ok('switched ON → "Every ball is now recorded on this PC" (the Clipper Helper answers that it can)', P.toasts().some((t) => /Every ball is now recorded on this PC/.test(t)), P.toasts());
    ok('…kept for this PC: every match on it records until switched off', P.E("localStorage.getItem('ball-archive-on')") === '1' && P.E('ballArchiveOn()') === true);
    // a full 15 s of recording exists before the first ball
    await sleep(Math.max(0, W0 + 16500 - Date.now()));
    const cpu0 = cpuSeconds(helper.pid);

    const deliveries = [];   // { label, row, team }
    const GAP = 1300;
    const recordTimes = [];
    const score = async (label, code, team) => {
      const before = lastDbRow(P);
      const t = process.hrtime.bigint();
      P.E(code);
      recordTimes.push(Number(process.hrtime.bigint() - t) / 1e6);
      const row = lastDbRow(P);
      if(!row || (before && row.uid === before.uid)) throw new Error(`"${label}" was not recorded`);
      deliveries.push({ label, row, team: team || 'India' });
      await sleep(GAP);
      return row;
    };
    const wicket = async (label, steps, inName, inId) => {
      const before = lastDbRow(P);
      P.E('openWicketModal()');
      const press = P.calls.filter((c) => c.path === '/clip' && c.body && c.body.eventType === 'WICKET').slice(-1)[0];
      await sleep(700); // the scorer picks the dismissal
      steps();
      click(P, '#wd-confirm');
      P.E(`closeNewBatsmanModal(); sendInNewBatsman(${JSON.stringify(inName)}, ${JSON.stringify(inId)});`);
      const row = lastDbRow(P);
      if(!row || (before && row.uid === before.uid)) throw new Error(`"${label}" was not recorded`);
      deliveries.push({ label, row, team: 'India', wicketPress: press && press.body.timestamp });
      await sleep(GAP);
    };
    const newBowler = (name, id) => P.E(`closeNewOverModal(); state.bowler = ${bowler(name, id)};`);

    // ---------------- over 1 — Shaheen Afridi
    await score('dot ball', "recordBall('0')");
    await score('single (strike rotates)', "recordBall('1')");
    await score('two', "recordBall('2')");
    await score('wide', "recordBall('Wd',{extraRuns:0})");
    await score('three (strike rotates)', "recordBall('3')");
    await score('FOUR', "recordBall('4')");
    await score('no-ball', "recordBall('Nb',{runsOffBat:0})");
    await score('SIX (over complete)', "recordBall('6')");
    newBowler('Haris Rauf', 'p-rauf');                        // bowler change
    // ---------------- over 2 — Haris Rauf
    await score('2 byes', "recordBall('B',{runs:2})");
    await score('1 leg-bye', "recordBall('LB',{runs:1})");
    await score('overthrow to the boundary', "recordBall('OT',{runsCompleted:1,boundary:true,crossed:true,boundaryAllowance:4})");
    await wicket('WICKET — bowled (new batsman Virat Kohli)', () => click(P, '[data-wd-type="Bowled"]'), 'Virat Kohli', 'p-virat');
    await wicket('WICKET — run out, non-striker (new batsman KL Rahul)', () => { click(P, '[data-wd-type="Run Out"]'); click(P, '[data-wd-runs="1"]'); click(P, '[data-wd-who="nonStriker"]'); click(P, '[data-wd-crossed="no"]'); }, 'KL Rahul', 'p-rahul');
    await score('dot (over 2 complete)', "recordBall('0')");
    newBowler('Shaheen Afridi', 'p-shaheen');
    const ballRoot = path.join(recDir, 'AllSportsLive', 'Matches', 'Asia_Cup_2026', `IND_vs_PAK_${MATCH}`, 'Ball_Recordings');

    // ---------------- over 3 — STORAGE FAILURE: the over folder cannot be created
    const s3 = BA.safeName(P.E('state.striker.name'));
    const blocker = path.join(ballRoot, 'India', s3, 'Over_03');
    fs.mkdirSync(path.dirname(blocker), { recursive: true });
    fs.writeFileSync(blocker, 'a FILE where the Over_03 folder has to go');
    await score('single — its folder cannot be written yet', "recordBall('1')");
    const blockedRow = deliveries[deliveries.length - 1].row;
    const blockedRec = await waitFor(async () => { const r = (await arch(`deliveryId=${blockedRow.uid}`)).records[0]; return r && r.status === 'CUT_RETRY' ? r : null; }, 15000);
    const stBlocked = (await H('GET', '/ball-archive/status')).json;
    ok('storage failure: the delivery is NOT dropped — kept, marked for retry, with the reason', blockedRec && blockedRec.status === 'CUT_RETRY' && /could not save|EEXIST|ENOTDIR/.test(blockedRec.error || ''), blockedRec && { s: blockedRec.status, e: blockedRec.error });
    ok('…and reported on /ball-archive/status (waiting + lastError)', stBlocked.waiting >= 1 && !!stBlocked.lastError, { w: stBlocked.waiting, e: stBlocked.lastError });
    await P.E('checkClipperHelperStatus()');
    const statusLine = P.E("document.getElementById('clipper-status-text').textContent");
    ok('…and on the panel\'s status line ("N balls saved locally (1 in progress)")', /\d+ balls? saved locally \(\d+ in progress\)/.test(statusLine), statusLine);
    fs.unlinkSync(blocker);                                   // the operator frees the folder

    // ---------------- UNDO, then the ball re-scored
    await score('two — then UNDONE', "recordBall('2')");
    const undoneRow = deliveries.pop().row;
    click(P, '#undo-btn');
    await sleep(400);
    await score('re-scored after the Undo: one run', "recordBall('1')");
    const rescoredRow = deliveries[deliveries.length - 1].row;

    // ---------------- APP RESTART — the helper stops with deliveries in flight
    await score('dot — still waiting for its 3 s when the helper stops', "recordBall('0')");
    const inFlightRow = deliveries[deliveries.length - 1].row;
    await stopHelper();
    await score('dot — scored while the helper is NOT running', "recordBall('0')", 'India');
    const whileDownRow = deliveries[deliveries.length - 1].row;
    const queuedWhileDown = P.E('ballArchiveQueue.length');
    ok('helper down: the delivery waits in the panel\'s outbox (scoring went on)', queuedWhileDown >= 1, queuedWhileDown);
    await sleep(600);
    const storedWhileDown = P.E("JSON.parse(localStorage.getItem('ball-archive-outbox-v1') || '[]').length");
    ok('…and is kept in browser storage as well (a panel reload loses nothing)', storedWhileDown >= 1, storedWhileDown);
    startHelper();
    ok('the helper comes back', await helperUp());
    const resumed = await waitFor(async () => {
      const a = (await arch(`deliveryId=${inFlightRow.uid}`)).records[0], b = (await arch(`deliveryId=${whileDownRow.uid}`)).records[0];
      return a && b && a.status === 'SAVED' && b.status === 'SAVED' ? [a, b] : null;
    }, 30000);
    ok('after the restart: the in-flight delivery is resumed and saved, the queued one delivered and saved', !!resumed, resumed);
    ok('…and the outbox is empty again', P.E('ballArchiveQueue.length') === 0);

    // ---------------- INTERNET DISCONNECTED
    site.offline = true;
    await score('FOUR with NO internet', "recordBall('4')");
    const offRow = deliveries[deliveries.length - 1].row;
    const offClip = P.calls.filter((c) => c.path === '/clip' && c.body && c.body.eventType === 'FOUR').slice(-1)[0].body.clipId;
    const offJob = await waitFor(async () => { const j = await job(offClip); return j && j.syncStatus === 'OFFLINE_PENDING' ? j : null; }, 40000);
    const offRec = await waitFor(async () => { const r = (await arch(`deliveryId=${offRow.uid}`)).records[0]; return r && r.status === 'SAVED' ? r : null; }, 30000);
    ok('no internet: the delivery is saved locally all the same', !!offRec && fs.existsSync(offRec.localPath));
    ok('…the FOUR highlight is cut and waits to upload (the existing offline path)', !!offJob, offJob && offJob.syncStatus);
    site.offline = false;
    await H('POST', '/sync-now', {});
    const onJob = await waitFor(async () => { const j = await job(offClip); return j && j.syncStatus === 'SYNC_COMPLETE' ? j : null; }, 60000);
    ok('back online: the highlight uploads by itself, exactly once', !!onJob && site.ingests.filter((i) => i.clipId === offClip).length === 1, site.ingests.filter((i) => i.clipId === offClip).length);

    // ---------------- LOW DISK — reported, saving goes on
    await stopHelper();
    startHelper({ BALL_ARCHIVE_CRITICAL_DISK_GB: '100000000', BALL_ARCHIVE_LOW_DISK_GB: '200000000' });
    ok('the helper restarts with the disk "almost full"', await helperUp());
    await score('single on a nearly full disk', "recordBall('1')");
    const diskRow = deliveries[deliveries.length - 1].row;
    const diskRec = await waitFor(async () => { const r = (await arch(`deliveryId=${diskRow.uid}`)).records[0]; return r && r.status === 'SAVED' ? r : null; }, 30000);
    const stDisk = (await H('GET', '/ball-archive/status')).json;
    await P.E('checkClipperHelperStatus()');
    const diskLine = P.E("document.getElementById('clipper-status-text').textContent");
    ok('low disk: never silently stops — the delivery is still saved', !!diskRec);
    ok('…the helper reports it (disk level critical, with a message)', stDisk.disk && stDisk.disk.level === 'critical' && /almost full/i.test(stDisk.disk.message || ''), stDisk.disk);
    ok('…the panel shows it on the status line and once as a toast', /DISK ALMOST FULL/.test(diskLine) && P.toasts().some((t) => /Disk almost full/.test(t)), { diskLine, toasts: P.toasts().slice(-3) });
    await P.E('checkClipperHelperStatus()');
    ok('…the toast is not repeated every poll', P.toasts().filter((t) => /Disk almost full/.test(t)).length === 1);
    await stopHelper();
    startHelper();
    ok('the helper restarts with normal disk thresholds', await helperUp());

    // ---------------- INNINGS CHANGE — Pakistan bat
    P.E(`
      state.inningsNumber = 2; state.battingTeam = 'B'; state.target = 200;
      state.score = { runs:0, wickets:0, overs:0, balls:0 }; state.thisOver = [];
      state.striker = ${player('Babar Azam', 'p-babar')};
      state.nonStriker = ${player('Mohammad Rizwan', 'p-rizwan')};
      state.bowler = ${bowler('Jasprit Bumrah', 'p-bumrah')};
    `);
    await score('2nd innings: single', "recordBall('1')", 'Pakistan');
    await score('2nd innings: wide', "recordBall('Wd',{extraRuns:0})", 'Pakistan');
    await score('2nd innings: SIX', "recordBall('6')", 'Pakistan');

    // ---------------- WEBSITE CORRECTION — the bowler of ball 0.3 was Naseem Shah
    const two = deliveries.find((d) => d.label === 'two');
    P.E(`applyServerCorrection(${JSON.stringify({
      id: 'corr-1', matchId: MATCH, deliveryId: two.row.uid, overLabel: '0.3', innings: 1, battingTeam: 'A', delta: {}, after: { kind: '2' }, clips: [],
      ballMeta: { deliveryId: two.row.uid, innings: 1, over: 0, ballInOver: 3, runs: 2, battingTeam: 'A', striker: two.row.payload.striker, strikerId: two.row.payload.strikerId,
        nonStriker: two.row.payload.nonStriker, nonStrikerId: two.row.payload.nonStrikerId, bowler: 'Naseem Shah', bowlerId: 'p-naseem', dismissal: null },
    })})`);
    two.row.payload.bowler = 'Naseem Shah'; two.row.payload.bowlerId = 'p-naseem';

    // ---------------- DUPLICATES — the same delivery sent again (twice)
    const firstBody = P.calls.find((c) => c.path === '/ball-archive' && c.body && c.body.deliveryId === deliveries[0].row.uid).body;
    const dup = (await H('POST', '/ball-archive', firstBody)).json;
    ok('the same delivery sent again is recognised as the same one', dup && dup.success && dup.duplicate === true, dup);
    P.E(`ballArchiveQueue.push({ path:'/ball-archive', body:${JSON.stringify(firstBody)}, at: Date.now(), n: 999999 }); flushBallArchiveOutbox();`);
    await sleep(1500);

    // ---------------- everything saved?
    const allSaved = await waitFor(async () => {
      const recs = (await arch()).records;
      return deliveries.every((d) => { const r = recs.find((x) => x.deliveryId === d.row.uid); return r && r.status === 'SAVED'; }) ? recs : null;
    }, 90000);
    const recs = allSaved || (await arch()).records;
    const cpu1 = cpuSeconds(helper.pid);

    head('RESULTS — every delivery, file by file');
    ok(`all ${deliveries.length} deliveries were saved`, !!allSaved, recs.filter((r) => r.status !== 'SAVED').map((r) => [r.fileName, r.status, r.error]));
    const byId = new Map(recs.map((r) => [r.deliveryId, r]));
    for(const d of deliveries){
      const r = byId.get(d.row.uid);
      const want = expectedRel(d.row, d.team);
      const got = r && r.relPath ? r.relPath.split(path.sep).join('/') : null;
      const fileOk = r && r.localPath && fs.existsSync(r.localPath);
      const pr = fileOk ? probe(r.localPath) : {};
      const wantDur = r ? (r.window.endWall - r.window.startWall) / 1000 : null;
      const f0 = fileOk ? timeAt(r.localPath, 'first') : null, f1 = fileOk ? timeAt(r.localPath, 'last') : null;
      const e0 = r ? (r.window.startWall - W0) / 1000 : null, e1 = r ? (r.window.endWall - W0) / 1000 : null;
      const ids = r && r.strikerId === d.row.payload.strikerId && r.nonStrikerId === d.row.payload.nonStrikerId && r.bowlerId === d.row.payload.bowlerId && r.over === d.row.payload.over && r.ballInOver === d.row.payload.ballInOver && r.innings === d.row.payload.innings;
      const t0ok = d.wicketPress ? r && r.t0 === d.wicketPress : r && r.t0 === d.row.payload.timestamp;
      ok(`${d.label}: ${want}`, got === want && fileOk && ids && t0ok, { got, ids, t0: r && r.t0 });
      // stream copy: starts at the keyframe at/just before the window (≤ 1 GOP = 1 s here)
      ok(`   …${pr.duration != null ? pr.duration.toFixed(1) : '?'} s, video+audio, footage ${f0 != null ? f0.toFixed(1) : '?'}–${f1 != null ? f1.toFixed(1) : '?'} s of the recording (window ${e0 != null ? e0.toFixed(1) : '?'}–${e1 != null ? e1.toFixed(1) : '?'})`,
        fileOk && pr.video && pr.audio && pr.duration >= wantDur - 0.6 && pr.duration <= wantDur + 1.4 && f0 >= e0 - 1.6 && f0 <= e0 + 0.7 && near(f1, e1, 1.0), { dur: pr.duration, wantDur, f0, e0, f1, e1 });
    }
    // the delivery that was undone: kept, in _Undone
    const undoneRec = (await arch(`includeUndone=1&deliveryId=${undoneRow.uid}`)).records[0];
    ok('the undone delivery is kept (moved to _Undone/), never deleted', undoneRec && undoneRec.undone && undoneRec.status === 'SAVED' && /^_Undone[\\/]/.test(undoneRec.relPath) && fs.existsSync(undoneRec.localPath), undoneRec && undoneRec.relPath);
    const re = byId.get(rescoredRow.uid);
    ok('the ball re-scored after the Undo reaches back to the undone ball\'s moment (both in its file)', re && re.window.startWall === undoneRec.t0 - 15000 && re.replacesDeliveryId === undoneRow.uid, re && { start: re.window.startWall, undoneT0: undoneRec && undoneRec.t0 });
    // files on disk = deliveries, exactly
    const files = walk(ballRoot).filter((f) => f.endsWith('.mp4'));
    const live = files.filter((f) => !f.includes(`${path.sep}_Undone${path.sep}`));
    ok(`exactly one file per delivery on disk (${live.length} files for ${deliveries.length} deliveries, + 1 in _Undone), no leftovers in _work`, live.length === deliveries.length && files.length === deliveries.length + 1 && walk(path.join(ballRoot, '_work')).length === 0, { live: live.length, all: files.length });
    ok('no file was overwritten or duplicated (every path is unique, no _2 copies)', new Set(live).size === live.length && !live.some((f) => /_\d\.mp4$/.test(f)));
    ok('the duplicate sends did not cut a second file (cut once)', byId.get(deliveries[0].row.uid).cutAttempts === 1);
    const twoRec = byId.get(two.row.uid);
    ok('the website correction renamed the saved file (Bowler_Naseem_Shah) — not cut again', twoRec && /_Bowler_Naseem_Shah\.mp4$/.test(twoRec.fileName) && twoRec.cutAttempts === 1 && twoRec.corrections.length === 1, twoRec && { f: twoRec.fileName, cuts: twoRec.cutAttempts });
    ok('the delivery whose folder was blocked was saved once the folder was free', byId.get(blockedRow.uid).status === 'SAVED' && byId.get(blockedRow.uid).cutAttempts >= 2, byId.get(blockedRow.uid).cutAttempts);
    // never in the non-striker's folder
    const wrong = deliveries.filter((d) => { const r = byId.get(d.row.uid); return r && r.relPath.split(path.sep)[1] !== BA.safeName(d.row.payload.striker); });
    ok('no delivery was filed under the non-striker (or anyone but its striker)', wrong.length === 0, wrong.map((d) => d.label));
    ok('every batsman who batted has a folder with player.json (the player ID inside)', ['Rohit_Sharma', 'Shubman_Gill', 'Virat_Kohli', 'KL_Rahul'].every((n) => { try { return !!JSON.parse(fs.readFileSync(path.join(ballRoot, 'India', n, 'player.json'))).playerId; } catch(e){ return false; } })
      && ['Babar_Azam', 'Mohammad_Rizwan'].every((n) => fs.existsSync(path.join(ballRoot, 'Pakistan', n, 'player.json'))));
    ok('the two innings are in their own team folders (India / Pakistan)', fs.existsSync(path.join(ballRoot, 'Pakistan', 'Babar_Azam', 'Over_01')) && !fs.existsSync(path.join(ballRoot, 'India', 'Babar_Azam')));
    // the index
    const idxFile = path.join(ballRoot, '_index', 'ball-index.jsonl');
    const csvFile = path.join(ballRoot, 'Ball_Index.csv');
    await sleep(1800);
    const csv = fs.existsSync(csvFile) ? fs.readFileSync(csvFile, 'utf8') : '';
    ok('local index: ball-index.jsonl + Ball_Index.csv, one row per delivery (undone one included, marked)', fs.existsSync(idxFile) && deliveries.every((d) => csv.includes(d.row.uid)) && csv.includes(undoneRow.uid), csv.split('\r\n').length);
    const q = (await arch('strikerId=p-rohit')).records;
    ok('searchable: by striker id (Rohit Sharma\'s deliveries)', q.length === deliveries.filter((d) => d.row.payload.strikerId === 'p-rohit').length && q.every((r) => r.strikerId === 'p-rohit'), q.length);
    const qw = (await arch('over=2')).records.filter((r) => r.wicket);
    ok('searchable: the wickets of over 2 with dismissal type / dismissed batter id', qw.length === 2 && qw.some((r) => r.wicket.type === 'Bowled') && qw.some((r) => /Run Out/.test(r.wicket.type)), qw.map((r) => r.wicket));
    const one = byId.get(deliveries[0].row.uid);
    ok('each index record has the delivery id, match, tournament, innings, team id, striker/non-striker/bowler ids, over, ball, type, runs, path, time, status',
      ['deliveryId', 'archiveId', 'matchId', 'tournamentName', 'innings', 'battingTeamId', 'strikerId', 'strikerName', 'nonStrikerId', 'bowlerId', 'bowlerName', 'overNumber', 'ballNumber', 'deliverySeq', 'deliveryType', 'runs', 'localPath', 't0', 'status'].every((k) => one[k] !== null && one[k] !== undefined), one);

    head('RESULTS — the website got ONLY the highlights');
    const highlightIds = new Set(P.calls.filter((c) => c.path === '/clip' && c.body).map((c) => c.body.clipId));
    await waitFor(async () => [...highlightIds].every((id) => site.ingested.has(id)), 60000);
    const ingestIds = site.ingests.map((i) => i.clipId);
    ok(`${highlightIds.size} highlight clips (FOUR / SIX / WICKET) uploaded, each exactly once`, [...highlightIds].every((id) => ingestIds.filter((x) => x === id).length === 1), site.ingests.map((i) => [i.eventType, i.clipId]));
    ok(`…and nothing else: ${site.ingests.length} uploads for ${deliveries.length} deliveries`, site.ingests.length === highlightIds.size && site.ingests.every((i) => ['FOUR', 'SIX', 'WICKET', 'HIGHLIGHT', 'CLIP'].includes(i.eventType)), site.ingests.map((i) => i.eventType));
    ok('no request to the website mentions the ball archive (no Ball_Recordings / AllSportsLive path, no ball-archive call)', !site.hits.some((h) => /ball-archive|Ball_Recordings|AllSportsLive/i.test(JSON.stringify([h.path, h.query, h.headers && h.headers['x-ball-meta']]))));
    ok('the panel itself never sent a ball-archive request anywhere but the local helper', !P.calls.some((c) => c.stub && /ball-archive/.test(c.path)));
    const hl = await job([...highlightIds][0]);
    ok('the highlights themselves are unchanged: 18 s clips in Clips/…/Highlights', hl && near(hl.clipSeconds, 18, 0.7) && /[\\/]Clips[\\/].*Highlights/.test(hl.localPath), hl && { s: hl.clipSeconds, p: hl.localPath });

    head('RESULTS — cost');
    const avg = recordTimes.reduce((a, b) => a + b, 0) / recordTimes.length;
    console.log(`  info  recordBall() in the panel, archive included: avg ${avg.toFixed(1)} ms, max ${Math.max(...recordTimes).toFixed(1)} ms over ${recordTimes.length} deliveries`);
    ok('scoring is not slowed: recordBall() stays well under 100 ms on average', avg < 100, avg);
    if(cpu0 != null && cpu1 != null) console.log(`  info  helper process CPU (incl. highlight uploads, excl. ffmpeg children) during the run: ${(cpu1 - cpu0).toFixed(2)} s`);
    const cutCpu = [...hLog.matchAll(/🗂️ {2}\[ball archive\] (.+?) \((\d+(?:\.\d+)?)s/g)].length;
    console.log(`  info  ${cutCpu} delivery files written by stream copy (no re-encode)`);
    ok('every delivery file was a stream copy (cut mode "copy")', recs.filter((r) => r.status === 'SAVED').every((r) => r.cutMode === 'copy'), recs.map((r) => r.cutMode));
    ok('panel: no script errors during the whole run', P.errors.length === 0, P.errors);

    head('SWITCHED OFF — the highlights only, as before');
    baSwitch(P, false);
    ok('switched OFF → it says so: the highlights carry on, the balls already saved stay', P.toasts().some((t) => /Every-ball recording off/.test(t)), P.toasts().slice(-2));
    const acc0 = P.calls.filter((c) => c.path === '/ball-archive').length, clip0 = P.calls.filter((c) => c.path === '/clip').length;
    const n0 = ((await arch()) || { records: [] }).records.length;
    P.E("closeNewOverModal(); recordBall('4')");
    await sleep(3000);
    const n1 = ((await arch()) || { records: [] }).records.length;
    ok('a FOUR scored while OFF → its highlight is cut as always; nothing goes to the ball archive, no new file',
      P.calls.filter((c) => c.path === '/clip').length === clip0 + 1 && P.calls.filter((c) => c.path === '/ball-archive').length === acc0 && n1 === n0,
      { clips: P.calls.filter((c) => c.path === '/clip').length - clip0, archive: P.calls.filter((c) => c.path === '/ball-archive').length - acc0, files: n1 - n0 });
    await P.E('checkClipperHelperStatus()');
    ok('…and the Clipper Helper status line no longer counts balls', !/saved locally/.test(P.E("document.getElementById('clipper-status-text').textContent")), P.E("document.getElementById('clipper-status-text').textContent"));
    console.log(`\n  📁 ${ballRoot}`);
    const tree = walk(ballRoot).map((f) => path.relative(ballRoot, f)).filter((f) => !f.startsWith('_index') && !f.endsWith('player.json')).sort();
    tree.forEach((f) => console.log('     ' + f));
    fs.writeFileSync(path.join(tmp, 'tree.txt'), tree.join('\n'));
    P.dom.window.close();
    P = null;
    recorder.kill('SIGINT');
    await stopHelper();
    helper = null;

    // ============================================================ PART B
    head('PART B · cricket-panel3.html → Stream Engine (its own master recording)');
    const master = path.join(tmp, 'master.mp4');
    execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', GEQ.replace('r=25,', 'r=25:d=150,'), '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=150',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '50', '-keyint_min', '50', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', master]);
    fs.cpSync(path.join(REPO, 'stream-engine'), path.join(tmp, 'stream-engine'), { recursive: true, filter: (s) => !/\.local\.json$|StreamEngineData|[\\/]buffer$|[\\/]test$/.test(s) });
    fs.cpSync(path.join(REPO, 'clipper-helper'), path.join(tmp, 'clipper-helper'), { recursive: true, filter: (s) => !/node_modules|\.exe$/.test(s) });
    const sePort = await freePort();
    const M0 = Date.now() - 100000;   // the master started 100 s ago and runs 150 s
    const dataRoot = path.join(tmp, 'se-data');
    let seLog = '';
    se = spawn(process.execPath, [path.join(tmp, 'stream-engine', 'server.js')], { env: Object.assign({}, process.env, { NODE_PATH, STREAM_ENGINE_PORT: String(sePort), STREAM_ENGINE_DATA_ROOT: dataRoot, FFMPEG_PATH: FFMPEG,
      STREAM_ENGINE_TEST_MASTER: `${master}|${M0}|150|${MATCH}-SE` }), stdio: ['ignore', 'pipe', 'pipe'] });
    se.stdout.on('data', (d) => { seLog += d; }); se.stderr.on('data', (d) => { seLog += d; });
    let seUp = false;
    for(let i = 0; i < 150 && !seUp; i++){ await sleep(100); try { seUp = (await call(sePort, 'GET', '/health')).status === 200; } catch(e){} }
    ok('the Stream Engine runs', seUp, seLog.slice(-600));
    const P3 = bootPanel('cricket-panel3.html', 'http://127.0.0.1:5006', () => `http://127.0.0.1:${sePort}`);
    ok('cricket-panel3.html boots without script errors', P3.errors.length === 0, P3.errors);
    P = P3;
    setupMatch(P3, `${MATCH}-SE`);
    ok('panel3: the switch is there too, OFF until switched on', P3.E("document.getElementById('ms-ball-archive').checked === false && ballArchiveOn() === false"));
    baSwitch(P3, true);
    await waitFor(async () => P3.toasts().some((t) => /Every ball is now recorded on this PC/.test(t)), 5000);
    ok('panel3: switched ON → the Stream Engine answers that it can record every ball', P3.toasts().some((t) => /Every ball is now recorded on this PC/.test(t)), P3.toasts());
    const d3 = [];
    const score3 = async (label, code) => { P3.E(code); d3.push({ label, row: lastDbRow(P3) }); await sleep(900); };
    await score3('dot', "recordBall('0')");
    await score3('single (strike rotates)', "recordBall('1')");
    await score3('wide', "recordBall('Wd',{extraRuns:0})");
    await score3('FOUR', "recordBall('4')");
    P3.E('openWicketModal()');
    const press3 = P3.calls.filter((c) => c.path === '/clip' && c.body && c.body.eventType === 'WICKET').slice(-1)[0];
    await sleep(500);
    click(P3, '[data-wd-type="Bowled"]'); click(P3, '#wd-confirm');
    P3.E(`closeNewBatsmanModal(); sendInNewBatsman('Virat Kohli', 'p-virat');`);
    d3.push({ label: 'WICKET — bowled', row: lastDbRow(P3), wicketPress: press3 && press3.timestamp || (press3 && press3.body.timestamp) });
    const seArch = async () => (await call(sePort, 'GET', `/ball-archive?matchId=${MATCH}-SE&limit=100`)).json;
    const seAll = await waitFor(async () => { const j = await seArch(); return j && d3.every((d) => (j.records.find((r) => r.deliveryId === d.row.uid) || {}).status === 'SAVED') ? j.records : null; }, 60000);
    ok(`Stream Engine: all ${d3.length} deliveries saved`, !!seAll, (await seArch()).records.map((r) => [r.fileName, r.status, r.error]));
    const seRoot = path.join(dataRoot, 'StreamEngineData', 'AllSportsLive', 'Matches', 'Asia_Cup_2026', `IND_vs_PAK_${MATCH}-SE`, 'Ball_Recordings');
    for(const d of d3){
      const r = (seAll || []).find((x) => x.deliveryId === d.row.uid);
      const want = expectedRel(d.row, 'India');
      const fileOk = r && fs.existsSync(r.localPath);
      const f0 = fileOk ? timeAt(r.localPath, 'first') : null;
      const e0 = r ? (r.window.startWall - M0) / 1000 : null;
      const pr = fileOk ? probe(r.localPath) : {};
      ok(`Stream Engine · ${d.label}: ${want} (${pr.duration != null ? pr.duration.toFixed(1) : '?'} s, from ${f0 != null ? f0.toFixed(1) : '?'} s — window starts ${e0 != null ? e0.toFixed(1) : '?'} s)`,
        fileOk && r.relPath.split(path.sep).join('/') === want && r.localPath.startsWith(seRoot) && f0 >= e0 - 2.2 && f0 <= e0 + 0.7 && pr.duration >= 19.4 && pr.duration <= 22.4 && (!d.wicketPress || r.t0 === d.wicketPress),
        r && { rel: r.relPath, f0, e0, dur: pr.duration, t0: r.t0, press: d.wicketPress });
    }
    const seStatus = (await call(sePort, 'GET', '/status')).json;
    ok('the Stream Engine /status reports the archive (counts, folder, disk)', seStatus && seStatus.ballArchive && seStatus.ballArchive.saved === d3.length && !!seStatus.ballArchive.folder, seStatus && seStatus.ballArchive);
    await P3.E('checkClipperHelperStatus()');
    ok('panel3 status line: "🗂️ 5 balls saved locally"', / 5 balls saved locally/.test(P3.E("document.getElementById('clipper-status-text').textContent")), P3.E("document.getElementById('clipper-status-text').textContent"));
    ok('panel3: no script errors during the run', P3.errors.length === 0, P3.errors);
  } catch(e){
    fail++; console.log('  FAIL  the run stopped: ' + (e && e.stack || e));
    console.log(hLog.slice(-3000));
  } finally {
    try { if(P) P.dom.window.close(); } catch(e){}
    try { if(recorder) recorder.kill('SIGKILL'); } catch(e){}
    try { if(helper) helper.kill('SIGKILL'); } catch(e){}
    try { if(se) se.kill('SIGKILL'); } catch(e){}
    try { site.server.close(); } catch(e){}
    if(!process.env.KEEP_TMP) setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch(e){} }, 500);
    else console.log(`\n  (kept: ${tmp})`);
    console.log(`\n================  ${pass} passed, ${fail} failed  ================`);
    if(fails.length) console.log('Failed:\n  - ' + fails.join('\n  - '));
    setTimeout(() => process.exit(fail ? 1 : 0), 800);
  }
})();
