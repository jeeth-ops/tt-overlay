/* 🎞️ MATCH BREAK HIGHLIGHTS — the operator page, end to end.

   Everything real but vMix and the storage bucket:
     • the REAL website (server.js, in-memory MongoDB via test/server-boot.js)
       serves cricket-break-highlights.html, this match's clips
       (/api/clips/match/:id) and their downloads (/api/clips/:id/download);
       the live score comes in over its socket, the way the Cricket Panel
       sends it;
     • the REAL Clipper Helper (clipper-helper/server.js, a temp copy of the
       whole folder) — its clip-jobs.json holds clips it "cut" earlier, so
       those play from this PC; one clip was cut on another PC and is only
       on the website;
     • Chromium runs the operator page AND the graphics page the way vMix's
       Web Browser input loads it (http://127.0.0.1:<helper>/highlights/graphics);
     • vMix: test/cricket/vmix-emulator.js (its Web Controller API, media
       that plays in real time); the bucket: a small HTTP server that counts
       every download.

   Every control of the page is used the way an operator uses it, and what
   is checked is what vMix does (Program, overlays, volumes, the inputs the
   helper adds and removes) — not only what the page says. The playout's
   own timing is the shipped one (nothing is sped up).

     node test/cricket/break-highlights-ui-test.js
*/
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn, spawnSync, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
if (spawnSync(FFMPEG, ['-version']).status !== 0) { console.log('break highlights UI: no ffmpeg — skipped'); process.exit(0); }
const { chromium } = require('playwright');
const { ObjectId } = require('mongodb');
const { bootServer } = require('../server-boot.js');
const { createVmixEmulator } = require('./vmix-emulator.js');

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, info) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; failures.push(name); console.log('  FAIL  ' + name + (info !== undefined ? ' :: ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); }
}
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const head = (t) => console.log('\n######## ' + t + ' ########');
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
function call(port, method, url, json) {
  return new Promise((resolve, reject) => {
    const body = json ? Buffer.from(JSON.stringify(json)) : null;
    const r = http.request({ host: '127.0.0.1', port, method, path: url, headers: body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {} }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const b = Buffer.concat(chunks); let j = null; try { j = JSON.parse(b.toString('utf8')); } catch (_) { /* not JSON */ } resolve({ status: res.statusCode, json: j, body: b, type: res.headers['content-type'] || '' }); });
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'break-hl-ui-'));
const HDIR = path.join(TMP, 'ClipperHelper');
const CLIPS = path.join(TMP, 'Clips');         // the helper's clips folder
const MEDIA = path.join(TMP, 'media');         // what the bucket holds; the music on the operator's PC
const REC = path.join(TMP, 'vMix Recordings');
const ROOM = 'BRKUI01';
const OTHER = 'BRKUI02';
for (const d of [HDIR, path.join(CLIPS, ROOM), MEDIA, REC]) fs.mkdirSync(d, { recursive: true });
const FONT = path.join(ROOT, 'clipper-helper', 'break-font-BigShoulders-Bold.ttf');

// ---------------------------------------------------------------- media
function makeClip(file, color, secs, tone, label) {
  const esc = (t) => t.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
  const vf = `drawtext=fontfile='${FONT}':text='${esc(label)}':fontsize=110:fontcolor=white@0.92:x=(w-tw)/2:y=(h-th)/2-40,` +
    `drawtext=fontfile='${FONT}':text='%{pts\\:hms}':fontsize=56:fontcolor=white@0.8:x=(w-tw)/2:y=h/2+90`;
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=1280x720:r=25:d=${secs}`, '-f', 'lavfi', '-i', `sine=f=${tone}:r=48000:d=${secs}`,
    '-vf', vf, '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', file]);
  return file;
}
function makePng(file, color, w, h) {
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=${w}x${h}:d=1`, '-frames:v', '1', file]);
  return file;
}
function makeMp3(file, secs, tone) {
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${tone}:r=44100:d=${secs}`, '-c:a', 'libmp3lame', '-b:a', '96k', file]);
  return file;
}
const V = {
  u1: makeClip(path.join(CLIPS, ROOM, 'SIX_11.4_Virat-Kohli.mp4'), '0x7a1020', 3.4, 440, 'CLIP · SIX'),
  u2: makeClip(path.join(MEDIA, 'bucket-u2.mp4'), '0x12603a', 7.0, 550, 'CLIP · FOUR'),
  u3: makeClip(path.join(CLIPS, ROOM, 'WICKET_2.5_Ruturaj-Gaikwad.mp4'), '0x14306e', 3.2, 660, 'CLIP · WICKET'),
  u4: makeClip(path.join(CLIPS, ROOM, 'CLIP_8.6_Shivam-Dube.mp4'), '0x6a5a10', 3.0, 770, 'CLIP · 2 RUNS'),
  u5: makeClip(path.join(CLIPS, ROOM, 'FOUR_9.1_MS-Dhoni.mp4'), '0x4a2070', 3.0, 880, 'CLIP · HIDDEN'),
  u6: makeClip(path.join(MEDIA, 'bucket-u6.mp4'), '0x205a6a', 3.0, 990, 'CLIP · FOUR (WEBSITE)'),
  x1: makeClip(path.join(MEDIA, 'bucket-x1.mp4'), '0x333333', 2.0, 300, 'OTHER MATCH'),
};
const POSTER = makePng(path.join(MEDIA, 'poster-u2.png'), '0x12603a', 320, 180);
const LOGO_PNG = makePng(path.join(MEDIA, 'logo-a.png'), '0x1a5bb8', 96, 96);
const MUSIC1 = makeMp3(path.join(MEDIA, 'Stadium Bed.mp3'), 30, 220);
const MUSIC2 = makeMp3(path.join(MEDIA, 'Crowd Loop.mp3'), 20, 330);
const HID = { u1: `${ROOM}_SIX_1798800001000`, u3: `${ROOM}_WICKET_1798800003000`, u4: `${ROOM}_CLIP_1798800004000`, u5: `${ROOM}_FOUR_1798800005000` };

(async () => {
  let browser = null, helper = null, emu = null, bucket = null, hLog = '';
  let dump = async () => {};
  try {
    // ---------------------------------------------------------------- the bucket
    const bucketHits = [];
    const BUCKET_FILES = {};
    bucket = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      bucketHits.push(u.pathname);
      const file = BUCKET_FILES[u.pathname];
      if (!file) { res.writeHead(404); res.end(); return; }
      const buf = fs.readFileSync(file);
      res.writeHead(200, { 'Content-Type': file.endsWith('.png') ? 'image/png' : 'video/mp4', 'Content-Length': buf.length, 'Access-Control-Allow-Origin': '*' });
      res.end(buf);
    });
    await new Promise((r) => bucket.listen(0, '127.0.0.1', r));
    const BUCKET = `http://127.0.0.1:${bucket.address().port}`;
    for (const k of Object.keys(V)) BUCKET_FILES[`/clips/${k}.mp4`] = V[k];
    BUCKET_FILES['/posters/u2.png'] = POSTER;
    const hitsOf = (k) => bucketHits.filter((p) => p === `/clips/${k}.mp4`).length;

    // ---------------------------------------------------------------- the website, with this match's clips
    const oid = {};
    for (const k of ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'x1']) oid[k] = new ObjectId();
    const id = (k) => oid[k].toString();
    const at = new Date(Date.now() - 3600000);
    const base = (k, extra) => Object.assign({ _id: oid[k], matchId: ROOM, status: 'COMPLETE', r2Url: `${BUCKET}/clips/${k}.mp4`, createdAt: at, isHighlight: true }, extra);
    const clipDocs = [
      base('u1', { eventType: 'SIX', runs: 6, strikerName: 'Virat Kohli', bowlerName: 'Pat Cummins', over: 11, ballInOver: 4, innings: 1, battingTeam: 'A', clipSeconds: 3.4, clipId: HID.u1 }),
      base('u2', { eventType: 'FOUR', runs: 4, strikerName: 'Rohit Sharma', bowlerName: 'Mitchell Starc', over: 4, ballInOver: 2, innings: 1, battingTeam: 'A', clipSeconds: 7, clipId: 'OTHERPC_FOUR_1798800002000', r2PosterUrl: `${BUCKET}/posters/u2.png` }),
      base('u3', { eventType: 'WICKET', runs: 0, strikerName: 'Ruturaj Gaikwad', bowlerName: 'Jasprit Bumrah', fielderName: 'Suryakumar Yadav', dismissalType: 'Caught', dismissedPlayerName: 'Ruturaj Gaikwad', over: 2, ballInOver: 5, innings: 2, battingTeam: 'B', clipSeconds: 3.2, clipId: HID.u3 }),
      base('u4', { eventType: 'CLIP', outcomeLabel: '2 runs', runs: 2, strikerName: 'Shivam Dube', bowlerName: 'Hardik Pandya', over: 8, ballInOver: 6, innings: 2, battingTeam: 'B', clipSeconds: 3, clipId: HID.u4 }),
      base('u5', { eventType: 'FOUR', runs: 4, strikerName: 'MS Dhoni', bowlerName: 'Jasprit Bumrah', over: 9, ballInOver: 1, innings: 2, battingTeam: 'B', clipSeconds: 3, clipId: HID.u5, isHighlight: false }),
      base('u6', { eventType: 'FOUR', runs: 4, strikerName: 'Tilak Varma', bowlerName: 'Deepak Chahar', over: 15, ballInOver: 3, innings: 1, battingTeam: 'A', clipSeconds: 3, clipId: 'OTHERPC_FOUR_1798800006000' }),
      // still being uploaded by the PC that cut it: not on the website yet
      base('u7', { eventType: 'CLIP', outcomeLabel: '1 run', runs: 1, strikerName: 'Ravindra Jadeja', bowlerName: 'Jasprit Bumrah', over: 9, ballInOver: 4, innings: 2, battingTeam: 'B', clipSeconds: 3, clipId: 'OTHERPC_CLIP_1798800007000', status: 'UPLOADING', r2Url: null }),
      base('x1', { matchId: OTHER, eventType: 'SIX', runs: 6, strikerName: 'Someone Else', bowlerName: 'Another Bowler', over: 1, ballInOver: 1, innings: 1, battingTeam: 'A', clipSeconds: 2 }),
    ];
    const { port, mem } = await bootServer({ seed: async (m) => { for (const d of clipDocs) await m.collection('clips').insertOne(d); } });
    const SITE = `http://127.0.0.1:${port}`;
    const clipsSnapshot = async () => JSON.stringify((await mem.collection('clips').find({}).toArray()).map((d) => Object.assign({}, d, { _id: String(d._id) })).sort((a, b) => (a._id < b._id ? -1 : 1)));
    const clipsBefore = await clipsSnapshot();

    // ---------------------------------------------------------------- vMix
    emu = createVmixEmulator({ ffmpeg: FFMPEG, loadMs: 220 });
    await emu.start();
    const cam = emu.addPermanent('Capture', 'Camera 1', { state: 'Running' });
    const score = emu.addPermanent('Browser', 'Score Overlay');
    const lower = emu.addPermanent('GT', 'Sponsor Lower Third');
    const slate = emu.addPermanent('Image', 'Break Slate');
    emu.active = cam.key;
    emu.preview = slate.key;
    emu.overlay(1, score.key);
    emu.overlay(2, lower.key);
    const clipInputs = () => emu.inputs().filter((i) => !i.permanent && i.type === 'Video');
    const musicInputs = () => emu.inputs().filter((i) => !i.permanent && (i.type === 'AudioFile' || /Music/.test(i.title)));
    const CACHE = path.join(CLIPS, '_Highlights-Cache');
    const fileOf = (k) => (HID[k] ? V[k] : path.join(CACHE, id(k) + '.mp4'));
    const inputOf = (k) => emu.inputs().find((i) => i.path === fileOf(k));
    const onProgram = (k) => { const i = inputOf(k); return !!i && emu.active === i.key; };

    // ---------------------------------------------------------------- the Clipper Helper (a temp copy of the folder)
    for (const f of fs.readdirSync(path.join(ROOT, 'clipper-helper'))) {
      const src = path.join(ROOT, 'clipper-helper', f);
      if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(HDIR, f));
    }
    const hPort = await freePort();
    fs.writeFileSync(path.join(HDIR, 'config.json'), JSON.stringify({ port: hPort, vmixRecordingFile: REC, clipsFolder: CLIPS, mainServerUrl: SITE, preRollSeconds: 15, postRollSeconds: 3 }));
    const seededJobs = ['u1', 'u3', 'u4', 'u5'].map((k, i) => ({ clipId: HID[k], matchId: ROOM, eventType: clipDocs.find((d) => d.clipId === HID[k]).eventType, status: 'SYNC_COMPLETE', websiteStatus: 'updated', localPath: V[k], localFilePath: V[k], createdAt: Date.now() - 900000 + i, updatedAt: Date.now() - 900000 + i }));
    fs.writeFileSync(path.join(HDIR, 'clip-jobs.json'), JSON.stringify(seededJobs));
    const NODE_PATH = [process.env.NODE_PATH, path.join(ROOT, 'node_modules')].filter(Boolean).join(path.delimiter);
    const startHelper = () => {
      helper = spawn(process.execPath, [path.join(HDIR, 'server.js')], { cwd: HDIR, env: Object.assign({}, process.env, { NODE_PATH, CLIPPER_NO_BROWSER: '1', FFMPEG_PATH: FFMPEG }), stdio: ['ignore', 'pipe', 'pipe'] });
      helper.stdout.on('data', (d) => { hLog += d; });
      helper.stderr.on('data', (d) => { hLog += d; });
    };
    const stopHelper = async () => { const h = helper; if (!h || h.exitCode !== null) return; h.kill('SIGTERM'); await new Promise((r) => h.once('exit', r)); };
    const H = (m, u, j) => call(hPort, m, u, j);
    const helperUp = async () => { for (let i = 0; i < 150; i++) { await sleep(100); try { if ((await H('GET', '/status')).status === 200) return true; } catch (_) { /* not yet */ } } return false; };
    startHelper();
    if (!(await helperUp())) throw new Error('the Clipper Helper did not start:\n' + hLog);
    const hs = async () => (await H('GET', '/highlights/status')).json;
    async function until(fn, ms, label) {
      const end = Date.now() + ms;
      for (;;) {
        let v;
        try { v = await fn(); } catch (_) { v = null; }
        if (v) return v;
        if (Date.now() > end) throw new Error('timed out waiting for: ' + label);
        await sleep(60);
      }
    }
    const untilOk = async (fn, ms) => { try { return await until(fn, ms, ''); } catch (_) { return null; } };
    const DUMP = process.env.BREAK_UI_DUMP || '';
    dump = async () => {
      if (DUMP) {
        const t0 = emu.log.length ? emu.log[0].at : 0;
        fs.writeFileSync(DUMP, emu.log.map((l) => `${((l.at - t0) / 1000).toFixed(3)} ${l.fn} ${l.title || ''} ${l.q.Value || ''}`).join('\n') + '\n--- program ---\n' + emu.program.map((p) => `${((p.at - t0) / 1000).toFixed(3)} ${p.title}`).join('\n') + '\n--- helper ---\n' + hLog);
      }
      console.log('--- vMix calls (last 25) ---\n' + emu.log.slice(-25).map((l) => `${new Date(l.at).toISOString().slice(17, 23)} ${l.fn} ${l.title || ''} ${JSON.stringify(l.q || {})}`).join('\n'));
      try { const st = await hs(); console.log('--- playout ---\n' + JSON.stringify({ phase: st.playout.phase, index: st.playout.index, message: st.playout.message, errors: st.playout.errors }, null, 1)); } catch (_) { /* helper gone */ }
      try { console.log('--- page toasts ---\n' + (await op.evaluate(() => window.__toasts.map((t) => (t.err ? '✗ ' : '') + t.text))).slice(-8).join('\n')); } catch (_) { /* page gone */ }
    };

    // ---------------------------------------------------------------- Chromium
    browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
    // BREAK_UI_SHOTS=<dir>: screenshots of the operator page (before PLAY, on air) and of the vMix graphics
    const SHOTS = process.env.BREAK_UI_SHOTS || '';
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    const ctx = await browser.newContext({ viewport: { width: 1680, height: 1050 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    const shot = async (p, name, full) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, name), fullPage: !!full }).catch((e) => console.log('  (screenshot ' + name + ': ' + e.message + ')')); };
    await ctx.addInitScript(() => {
      window.__toasts = [];
      document.addEventListener('DOMContentLoaded', () => {
        const box = document.getElementById('toast');
        if (box) new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) window.__toasts.push({ err: n.classList.contains('err'), text: n.textContent }); }).observe(box, { childList: true });
      });
    });
    const pageErrors = [];
    const watch = (p, name) => { p.on('pageerror', (e) => pageErrors.push(name + ': ' + e.message)); };

    // the live score, as the Cricket Panel sends it (its socket event)
    const LOGO_A = 'data:image/png;base64,' + fs.readFileSync(LOGO_PNG).toString('base64');
    const LIVE = {
      id: ROOM,
      teamA: { name: 'Mumbai Strikers', short: 'MUM', color: '#1a5bb8', logoUrl: LOGO_A },
      teamB: { name: 'Chennai Kings', short: 'CHE', color: '#f0b429' },
      format: 'T20', matchLeague: 'AllSportsLive Premier League 2027', matchTitle: 'Match 14', venue: 'Wankhede Stadium',
      inningsNumber: 2, battingTeam: 'B', target: 187,
      score: { runs: 92, wickets: 3, overs: 10, balls: 2 },
      inningsArchive: [{ no: 1, team: 'A', runs: 186, wickets: 5, overs: '20.0' }],
    };
    const feeder = await ctx.newPage();
    await feeder.goto(SITE + '/socket.io/socket.io.js');
    await feeder.addScriptTag({ url: SITE + '/socket.io/socket.io.js' });
    await feeder.evaluate(({ room, st }) => new Promise((resolve) => {
      window.sock = io({ query: { uid: room } });
      window.sock.on('connect', () => { window.sock.emit('updateCricketScore', st); setTimeout(resolve, 300); });
    }), { room: ROOM, st: LIVE });

    // ================================================================ the page opens
    head('the page opens (the panel launcher, the live score, this match\'s clips)');
    const panel = await ctx.newPage();
    watch(panel, 'panel');
    await panel.addInitScript(() => { window.__opened = []; window.open = (u, n) => { window.__opened.push([u, n]); return null; }; });
    await panel.goto(SITE + '/cricket-panel');
    ok('the Cricket Panel has the "Match Break Highlights" card', await panel.evaluate(() => !!document.getElementById('card-break-highlights') && !!document.getElementById('open-break-highlights-btn')));
    await panel.evaluate(() => { document.getElementById('match-id').value = ''; document.getElementById('open-break-highlights-btn').click(); });
    ok('…without a Match ID it opens nothing', (await panel.evaluate(() => window.__opened.length)) === 0);
    await panel.evaluate((room) => { document.getElementById('match-id').value = room; document.getElementById('open-break-highlights-btn').click(); }, ROOM);
    const opened = await panel.evaluate(() => window.__opened);
    eq('…with one it opens this match\'s Match Break page (one window per match)', opened, [[`/cricket-break-highlights?room=${ROOM}`, `asl-break-highlights-${ROOM}`]]);
    await panel.close();

    const op = await ctx.newPage();
    watch(op, 'operator page');
    const dialogs = [];
    op.on('dialog', (d) => { dialogs.push(d.message()); d.accept(); });
    const wsSent = [];
    op.on('websocket', (ws) => ws.on('framesent', (f) => { const p = String(f.payload); if (/^42/.test(p)) { try { wsSent.push(JSON.parse(p.slice(2).replace(/^\d+/, ''))[0]); } catch (_) { wsSent.push(p.slice(0, 30)); } } }));
    const OP_URL = `${SITE}/cricket-break-highlights?room=${ROOM}&helper=http://localhost:${hPort}`;
    await op.goto(OP_URL);
    const txt = (sel) => op.$eval(sel, (e) => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
    const waitTxt = (sel, re, ms, label) => until(async () => re.test(await txt(sel)), ms || 6000, label || `${sel} ~ ${re}`);
    const S = (fn, arg) => op.evaluate(fn, arg);
    const toasts = () => S(() => window.__toasts.map((t) => (t.err ? '✗ ' : '') + t.text));
    const lastToast = async () => (await toasts()).slice(-1)[0] || '';
    const setSw = async (sel, on) => { if ((await op.isChecked(sel)) !== on) await op.click(`label.sw:has(> ${sel})`); };
    await waitTxt('#pill-helper', /^Clipper Helper$/, 8000, 'helper pill');
    ok('the Clipper Helper on this PC is found', (await op.$eval('#pill-helper', (e) => e.className)).includes('ok'));
    ok('vMix shows as not connected yet (its address is not set)', /vMix not connected/.test(await txt('#pill-vmix')), await txt('#pill-vmix'));
    ok('nothing is on air: PREVIEW ONLY', (await txt('#air')) === 'PREVIEW ONLY');
    await waitTxt('#fx-name-a', /Mumbai Strikers/, 8000, 'live score on the page');
    ok('Match Information: the teams, from the live score', (await txt('#fx-name-a')) === 'Mumbai Strikers' && (await txt('#fx-name-b')) === 'Chennai Kings', [await txt('#fx-name-a'), await txt('#fx-name-b')]);
    ok('…both sides\' figures as the scorer recorded them', (await txt('#fx-score-a')) === '186/520.0 ov' && (await txt('#fx-score-b')) === '92/310.2 ov', [await txt('#fx-score-a'), await txt('#fx-score-b')]);
    ok('…tournament, match and the chase', (await txt('#kv-tour')) === 'AllSportsLive Premier League 2027' && (await txt('#kv-title')) === 'Match 14 · Wankhede Stadium · T20' && (await txt('#kv-status')) === 'CHE need 95 runs to win · Target 187', [await txt('#kv-tour'), await txt('#kv-title'), await txt('#kv-status')]);
    ok('…the team logo from the live score, the initials where there is none', await op.$eval('#fx-logo-a img', (i) => i.src.startsWith('data:image/png')).catch(() => false) && (await txt('#fx-logo-b')) === 'CHE');
    await until(async () => (await op.$$('#clips .clip')).length === 6, 8000, 'clips listed');
    const cardIds = () => op.$$eval('#clips .clip', (cs) => cs.map((c) => c.dataset.id));
    eq('Available Clips: only this match\'s, in match order (innings → over → ball); the "not a highlight" one hidden', await cardIds(), [id('u2'), id('u1'), id('u6'), id('u3'), id('u4'), id('u7')]);
    const card = (k) => `#clips .clip[data-id="${id(k)}"]`;
    const cardText = async (k) => norm(await op.$eval(card(k), (c) => c.querySelector('.meta').innerText).catch(() => ''));
    ok('…each with the player, what happened, the over and ball, the innings', /Ruturaj Gaikwad/.test(await cardText('u3')) && /c Suryakumar Yadav b Jasprit Bumrah/.test(await cardText('u3')) && /3rd over, ball 5/.test(await cardText('u3')) && /2nd innings/.test(await cardText('u3')), await cardText('u3'));
    ok('…and the batting side', /CHE/.test(await cardText('u3')) && /MUM/.test(await cardText('u1')));
    ok('…where each clip is: on this PC (cut here) or only on the website', /On this PC/.test(await cardText('u1')) && /On the website/.test(await cardText('u2')) && /On the website/.test(await cardText('u6')), [await cardText('u1'), await cardText('u2')]);
    await op.waitForFunction(() => [...document.querySelectorAll('#clips .clip .thumb img')].every((i) => i.complete), null, { timeout: 8000 }).catch(() => {});
    const thumbs = await op.$$eval('#clips .clip', (cs) => cs.map((c) => { const i = c.querySelector('.thumb img'); return { id: c.dataset.id, src: i ? i.src : '', w: i ? i.naturalWidth : 0 }; }));
    const th = (k) => thumbs.find((t) => t.id === id(k)) || {};
    ok('…thumbnails: a frame of the clip on this PC (from the helper), the website\'s poster otherwise', th('u1').w > 0 && th('u1').src.includes(`:${hPort}/highlights/thumb/`) && th('u2').w > 0 && th('u2').src === `${BUCKET}/posters/u2.png`, thumbs);
    ok('listing the clips downloaded none of them', bucketHits.filter((p) => p.startsWith('/clips/')).length === 0, bucketHits);
    ok('Match Break Mode starts OFF (the clip and playlist sections are locked)', await S(() => document.body.classList.contains('inactive')) && /OFF/.test(await txt('#mode-t')));
    ok('…the locked playback dock stays solid (only what is in it is dimmed): nothing scrolling under it shows through', await S(() => {
      const d = document.getElementById('sec-play'), cs = getComputedStyle(d);
      return cs.opacity === '1' && !/rgba\([^)]*,\s*0?\.\d+\)|transparent/.test(cs.backgroundColor) && [...d.children].every((c) => Number(getComputedStyle(c).opacity) < 0.5);
    }));

    // ================================================================ 8 · vMix
    head('8 · vMix connection, the graphics input, the overlay channel');
    await op.fill('#v-host', '127.0.0.1');
    await op.fill('#v-port', String(emu.port));
    await op.click('#v-save');
    await waitTxt('#v-test', /✓ vMix 27\.0\.0\.49 · 4 inputs/, 6000, 'vMix test');
    ok('"Save & test connection" reaches vMix: version and inputs', true);
    await waitTxt('#pill-vmix', /vMix 27/, 4000, 'vMix pill');
    ok('…the vMix pill turns green', (await op.$eval('#pill-vmix', (e) => e.className)).includes('ok'));
    ok('…Program now: Camera 1', (await txt('#vs-prog')) === 'Camera 1');
    const liveOpts = await op.$$eval('#v-live option', (os) => os.map((o) => o.textContent));
    ok('…vMix\'s inputs offered as the live camera (none of the helper\'s own)', liveOpts.length === 5 && liveOpts.includes('1 · Camera 1 (Capture)') && liveOpts.includes('4 · Break Slate (Image)'), liveOpts);
    const logN0 = emu.log.length;
    await op.click('#v-addgfx');
    await waitTxt('#v-addgfx', /Graphics input is in vMix ✓/, 8000, 'graphics input added');
    const gIns = emu.inputs().filter((i) => i.type === 'Browser' && !i.permanent);
    ok('"Add graphics input to vMix" adds ONE Web Browser input, "ASL Highlights Graphics"', gIns.length === 1 && gIns[0].title === 'ASL Highlights Graphics', gIns.map((i) => i.title));
    ok('…showing the graphics page from the helper on this PC', gIns[0] && gIns[0].path === `http://127.0.0.1:${hPort}/highlights/graphics`, gIns[0] && gIns[0].path);
    ok('…the button cannot add a second one', await op.$eval('#v-addgfx', (b) => b.disabled));
    ok('…nothing else was sent to vMix', emu.log.slice(logN0).every((l) => l.fn === 'AddInput' || l.fn === 'SetInputName'), emu.log.slice(logN0).map((l) => l.fn));
    // what vMix's Web Browser input does: load that page at 1920×1080
    const gfx = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    watch(gfx, 'graphics page');
    await gfx.goto(gIns[0].path);
    const gstate = () => gfx.evaluate(() => window.__aslBreak && window.__aslBreak.state()).catch(() => null);
    await waitTxt('#vs-gfx', /showing the page/, 8000, 'graphics page connected');
    ok('…the page tells when vMix is showing the graphics page', true);
    await op.selectOption('#v-ch', '2');
    await waitTxt('#v-ch-note', /Busy: showing “Sponsor Lower Third”/, 4000, 'busy channel note');
    ok('an overlay channel already in use (the sponsor lower third on 2) is flagged', true);
    await op.selectOption('#v-ch', '4');
    await waitTxt('#v-ch-note', /^Free\./, 4000, 'free channel');
    ok('…overlay 4 is free and chosen', (await hs()).settings.overlayChannel === 4);
    await op.selectOption('#v-live', cam.key);
    await until(async () => (await hs()).settings.liveInputKey === cam.key, 3000, 'live input saved');
    ok('live camera input: Camera 1', true);
    await op.click('#v-bsrc button[data-v="input"]');
    await until(async () => (await hs()).settings.breakSource === 'input' && !(await op.$eval('#v-binput', (s) => s.hidden)), 3000, 'break source input');
    await op.selectOption('#v-binput', slate.key);
    await until(async () => (await hs()).settings.breakInputKey === slate.key, 3000, 'break input saved');
    ok('match-break graphics can be the operator\'s own vMix input (the break slate)', true);
    await op.click('#v-bsrc button[data-v="card"]');
    await until(async () => (await hs()).settings.breakSource === 'card', 3000, 'break source card');
    ok('…or the AllSportsLive break card', !!(await untilOk(() => op.$eval('#v-binput', (s) => s.hidden), 3000)));
    ok('the Web Controller password field is never filled back in by the page', (await op.$eval('#v-pass', (i) => i.value)) === '');

    // ================================================================ 1 · break mode
    head('1 · Match Break Mode, break type, the status line');
    await op.click('#b-activate');
    await until(async () => !(await S(() => document.body.classList.contains('inactive'))), 3000, 'mode on');
    ok('Activate Match Break Mode → the clip and playlist sections open', /Match Break Mode is ON/.test(await txt('#mode-t')), await txt('#mode-t'));
    await until(async () => (await hs()).session.matchId === ROOM, 4000, 'session for this match');
    ok('…the helper now holds a Match Break for THIS match (nothing on air)', (await hs()).playout.phase === 'idle' && emu.active === cam.key);
    for (const [v, title] of [['LUNCH', 'LUNCH BREAK'], ['TEA', 'TEA BREAK'], ['INNINGS', 'INNINGS BREAK'], ['RAIN', 'RAIN DELAY'], ['MATCH', 'MATCH BREAK']]) {
      await op.click(`#break-chips .chip[data-v="${v}"]`);
      const got = await untilOk(async () => { const s = (await hs()).session; return s.breakType === v && s.breakTitle; }, 4000);
      ok(`break type ${v} → "${got}"`, got === title || (v === 'RAIN' && /RAIN/.test(got || '')), got);
    }
    await op.click('#break-chips .chip[data-v="CUSTOM"]');
    ok('Custom → a title field appears', !(await op.$eval('#custom-wrap', (e) => e.hidden)));
    await op.fill('#custom-label', 'Bad light');
    ok('…the custom title is used', !!(await untilOk(async () => (await hs()).session.breakTitle === 'BAD LIGHT', 4000)), (await hs()).session.breakTitle);
    await op.click('#break-chips .chip[data-v="DRINKS"]');
    await until(async () => (await hs()).session.breakTitle === 'DRINKS BREAK', 4000, 'drinks');
    ok('Drinks → "DRINKS BREAK"', /DRINKS BREAK/.test(await txt('#mode-t')));
    const pvAt = (src) => until(async () => S((want) => { const v = document.getElementById('pv-video'); return v.src === want && v.currentTime > 0.3; }, src), 6000, 'preview of ' + src);
    const logW = emu.log.length;
    await op.click(card('u6') + ' [data-act="preview"]');
    await pvAt(`${BUCKET}/clips/u6.mp4`);
    ok('▶ on a clip that is only on the website plays it from the website (nothing saved on this PC)', !fs.existsSync(path.join(CACHE, id('u6') + '.mp4')) && hitsOf('u6') >= 1 && emu.log.length === logW);
    const u6Web = hitsOf('u6');   // the browser's own requests (it may ask more than once)
    await op.click('#pv-stop');

    // ================================================================ 2 · available clips
    head('2 · Available Clips: filters, multi-select, add');
    const shown = async () => (await cardIds()).length;
    await op.click('#kind-chips .chip[data-v="six"]');
    eq('Sixes', await cardIds(), [id('u1')]);
    await op.click('#kind-chips .chip[data-v="four"]');
    eq('Fours', await cardIds(), [id('u2'), id('u6')]);
    await op.click('#kind-chips .chip[data-v="wicket"]');
    eq('Wickets', await cardIds(), [id('u3')]);
    await op.click('#kind-chips .chip[data-v="other"]');
    eq('Other', (await cardIds()).sort(), [id('u4'), id('u7')].sort());
    await op.click('#kind-chips .chip[data-v="all"]');
    ok('All', (await shown()) === 6, await shown());
    ok('the team filter names the real teams', (await op.$$eval('#f-team option', (os) => os.map((o) => o.textContent))).join('|') === 'Both teams batting|Mumbai Strikers batting|Chennai Kings batting');
    await op.selectOption('#f-team', 'B');
    eq('Chennai Kings batting', await cardIds(), [id('u3'), id('u4'), id('u7')]);
    await op.selectOption('#f-team', '');
    await op.selectOption('#f-inn', '1');
    eq('1st innings', await cardIds(), [id('u2'), id('u1'), id('u6')]);
    await op.selectOption('#f-inn', '');
    await op.fill('#f-q', 'bumrah');
    await sleep(300);
    eq('search a player (the bowler here)', await cardIds(), [id('u3'), id('u7')]);
    await op.fill('#f-q', '');
    await sleep(300);
    await op.check('#f-hidden');
    await until(async () => (await shown()) === 7, 6000, 'hidden clip shown');
    ok('"Also show clips marked not a highlight" shows the hidden one', (await cardIds()).includes(id('u5')));
    await op.uncheck('#f-hidden');
    await until(async () => (await shown()) === 6, 6000, 'hidden clip gone');
    await op.click('#b-reload');
    await sleep(500);
    ok('Refresh keeps the list', (await shown()) === 6);
    ok('…the clip still being uploaded is marked, not offered as ready', /Processing/.test(await cardText('u7')), await cardText('u7'));

    // multi-select: tick in any order, added in match order
    await op.click(card('u3') + ' .meta .t');
    await op.click(card('u1') + ' .meta .t');
    ok('ticking clips selects them (several at once)', await op.$eval(card('u3'), (c) => c.classList.contains('sel')) && await op.$eval(card('u1'), (c) => c.classList.contains('sel')));
    await op.click(card('u1') + ' .meta .t');
    ok('…ticking again unselects', !(await op.$eval(card('u1'), (c) => c.classList.contains('sel'))));
    await op.click(card('u1') + ' .meta .t');
    const plIds = () => op.$$eval('#plist li.pi', (lis) => lis.map((li) => li.dataset.id));
    const helperItems = async () => (await hs()).session.items.map((x) => x.id);
    const synced = async (want, label) => { const got = await untilOk(async () => JSON.stringify(await helperItems()) === JSON.stringify(want), 4000); ok(label, !!got, await helperItems()); };
    ok('nothing is in the playlist, nothing plays by itself', (await plIds()).length === 0 && (await hs()).playout.phase === 'idle');
    await op.click('#b-add');
    eq('"Add selected" → the playlist, in match order (ticked: wicket, then six)', await plIds(), [id('u1'), id('u3')]);
    await synced([id('u1'), id('u3')], '…and the helper has the same playlist');
    ok('…the ticks clear, the cards show they are in the playlist', !(await op.$eval(card('u1'), (c) => c.classList.contains('sel'))) && await op.$eval(card('u1'), (c) => c.classList.contains('inlist') && c.querySelector('[data-act="add"]').disabled));
    await op.click('#b-selall');
    ok('"Select all shown" ticks every shown clip', (await op.$$eval('#clips .clip.sel', (cs) => cs.length)) === 6);
    await op.click('#b-selnone');
    ok('"Clear selection" unticks them', (await op.$$eval('#clips .clip.sel', (cs) => cs.length)) === 0);
    await op.click('#kind-chips .chip[data-v="four"]');
    await op.click('#b-selall');
    await op.click('#b-add');
    await op.click('#kind-chips .chip[data-v="all"]');
    eq('select all Fours + add → appended in match order, no clip twice', await plIds(), [id('u1'), id('u3'), id('u2'), id('u6')]);
    await op.click(card('u4') + ' [data-act="add"]');
    eq('a clip\'s own ＋ adds just that clip', await plIds(), [id('u1'), id('u3'), id('u2'), id('u6'), id('u4')]);

    // ================================================================ 3 · playlist
    head('3 · Selected Playlist: reorder (drag, ↑ ↓), remove, get ready, clear');
    const li = (k) => `#plist li.pi[data-id="${id(k)}"]`;
    const box = async (k) => op.$eval(li(k), (e) => { const r = e.getBoundingClientRect(); return { x: r.left + 40, top: r.top, bottom: r.bottom }; });
    // drag clip 2 (the website FOUR) onto the top half of the first one
    const from = await box('u2'), to = await box('u1');
    await op.dragAndDrop(li('u2'), li('u1'), { sourcePosition: { x: 40, y: (from.bottom - from.top) / 2 }, targetPosition: { x: 40, y: 4 } });
    eq('drag and drop → the FOUR goes first', await plIds(), [id('u2'), id('u1'), id('u3'), id('u6'), id('u4')]);
    await synced([id('u2'), id('u1'), id('u3'), id('u6'), id('u4')], '…the helper plays that order');
    await op.click(li('u3') + ' [data-act="down"]');
    eq('↓ moves a clip down', await plIds(), [id('u2'), id('u1'), id('u6'), id('u3'), id('u4')]);
    await op.click(li('u3') + ' [data-act="up"]');
    eq('↑ moves it back up', await plIds(), [id('u2'), id('u1'), id('u3'), id('u6'), id('u4')]);
    ok('…the first cannot go up, the last cannot go down', await op.$eval(li('u2') + ' [data-act="up"]', (b) => b.disabled) && await op.$eval(li('u4') + ' [data-act="down"]', (b) => b.disabled));
    await op.click(li('u6') + ' [data-act="remove"]');
    eq('✕ removes a clip', await plIds(), [id('u2'), id('u1'), id('u3'), id('u4')]);
    await synced([id('u2'), id('u1'), id('u3'), id('u4')], '…from the helper\'s playlist too');
    ok('…and its card can be added again', !(await op.$eval(card('u6') + ' [data-act="add"]', (b) => b.disabled)));
    ok('the playlist shows its length (7.0 + 3.4 + 3.2 + 3.0 s)', /4 clips · 0:17/.test(await txt('#pl-sum')), await txt('#pl-sum'));
    // the website-only clip is fetched ONCE to this PC (as soon as it is in the playlist)
    await until(async () => (await hs()).session.items.find((x) => x.id === id('u2')).media.status === 'cached', 15000, 'u2 downloaded');
    ok('the clip that is only on the website is downloaded once to this PC, before it is needed', hitsOf('u2') === 1 && fs.existsSync(path.join(CACHE, id('u2') + '.mp4')), hitsOf('u2'));
    await op.click('#b-prepare');
    await waitTxt('#pl-ready', /4 of 4 on this PC ✓/, 6000, 'all ready');
    ok('"Get clips ready on this PC" → 4 of 4 on this PC, nothing fetched twice', hitsOf('u2') === 1);
    ok('…the clips this PC cut were never downloaded', ['u1', 'u3', 'u4'].every((k) => hitsOf(k) === 0), ['u1', 'u3', 'u4'].map(hitsOf));
    const d0 = dialogs.length;
    await op.click('#b-clear');
    ok('"Clear playlist" asks first', dialogs.length === d0 + 1 && /Remove every clip/.test(dialogs[d0]));
    ok('…then empties it', (await plIds()).length === 0 && !(await op.$eval('#pl-empty', (e) => e.hidden)));
    await synced([], '…in the helper too');
    await S((ids) => window.__breakPage.addToPlaylist(ids), [id('u2'), id('u1'), id('u3'), id('u4')]);
    eq('(the playlist built again)', await plIds(), [id('u2'), id('u1'), id('u3'), id('u4')]);
    await synced([id('u2'), id('u1'), id('u3'), id('u4')], '(…and synced)');

    // ================================================================ preview
    head('Preview: this screen only, never vMix');
    const logP = emu.log.length;
    const pvState = () => op.frames().find((f) => /break-graphics\/graphics/.test(f.url())).evaluate(() => window.__aslBreak.state());
    await op.click(card('u1') + ' [data-act="preview"]');
    await pvAt(`http://localhost:${hPort}/highlights/media/${id('u1')}?h=${encodeURIComponent(HID.u1)}`);
    ok('▶ on a clip plays it in the preview, from this PC', true);
    // what the operator SEES there: the clip (red), through the graphics layer on top of it —
    // the stage scrolled to the foot of the window, clear of the sticky top bar and dock
    const pvPixel = async (fx, fy) => {
      const b = await op.$eval('.pv', (e, f) => {
        e.scrollIntoView({ block: 'end' });
        const r = e.getBoundingClientRect(), x = Math.round(r.left + r.width * f[0]), y = Math.round(r.top + r.height * f[1]);
        const hit = document.elementFromPoint(x + 2, y + 2);   // (the graphics iframe takes no pointer: it is skipped)
        return { x, y, hit: hit ? (hit.id || hit.className || hit.tagName) : null };
      }, [fx, fy]);
      const file = path.join(TMP, 'pv-' + Date.now() + '.png');
      await op.screenshot({ path: file, clip: { x: b.x, y: b.y, width: 4, height: 4 } });
      const raw = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-vf', 'crop=1:1:1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
      return { hit: b.hit, rgb: [raw[0], raw[1], raw[2]] };
    };
    const px = await pvPixel(0.82, 0.3);
    ok('…and the clip is SEEN in the preview, under its graphics (not hidden behind an opaque layer)',
      px.hit === 'pv-video' && px.rgb[0] > px.rgb[1] + 40 && px.rgb[0] > px.rgb[2] + 30 && px.rgb[1] < 120, px);
    if (SHOTS) {
      await untilOk(async () => (await pvState()).caption, 3000); await sleep(900);
      // (only for the picture: the dock left in its place at the top, so it does not cover the preview)
      await op.locator('#sec-preview').screenshot({ path: path.join(SHOTS, 'operator-preview.png'), style: '.top, .dock { position: static !important; } #toast { display: none !important; }' }).catch((e) => console.log('  (no preview picture: ' + e.message.split('\n')[0] + ')'));
    }
    ok('…marked PREVIEW ONLY — nothing is sent to vMix', /PREVIEW ONLY, nothing is sent to vMix/.test(await txt('#pv-now')));
    await until(async () => (await pvState()).caption, 4000, 'preview caption');
    ok('…with its caption as it would be on air', norm((await pvState()).captionText) === 'SIX! | Virat Kohli | off Pat Cummins · 12TH OVER · BALL 4', (await pvState()).captionText);
    await until(async () => /Ready on this PC/.test(await cardText('u6')), 8000, 'u6 shown as ready on this PC');
    ok('the website clip fetched while it was in the playlist (then taken out) shows "Ready on this PC"', true);
    await op.click(card('u6') + ' [data-act="preview"]');
    await pvAt(`http://localhost:${hPort}/highlights/media/${id('u6')}?h=${encodeURIComponent('OTHERPC_FOUR_1798800006000')}`);
    ok('…a website clip that was fetched to this PC (it was in the playlist) now previews from this PC', hitsOf('u6') === u6Web + 1, [u6Web, hitsOf('u6')]);
    await setSw('#pv-mute', true);
    ok('Mute preview', await S(() => document.getElementById('pv-video').muted));
    await setSw('#pv-mute', false);
    ok('…and unmute', !(await S(() => document.getElementById('pv-video').muted)));
    await op.click(card('u7') + ' [data-act="preview"]');
    ok('a clip the website has not got yet cannot be previewed, and the page says so', /not ready to preview yet/.test(await lastToast()), await lastToast());
    for (const k of ['opening', 'sting', 'intro', 'ending', 'break', 'clear']) {
      await op.click(`[data-pv="${k}"]`);
      const got = await untilOk(async () => (await pvState()).scene === k, 3000);
      ok(`graphics preview: ${k}`, !!got, (await pvState()).scene);
    }
    await op.fill('#status-override', 'Play resumes at 3:30 pm');
    await sleep(600);
    await op.click('[data-pv="break"]');
    await until(async () => /Play resumes at 3:30 pm/.test((await pvState()).cardText), 4000, 'status override in the break card');
    ok('the break card\'s status line can be written by the operator', /DRINKS BREAK/.test((await pvState()).cardText));
    await op.fill('#status-override', '');
    await sleep(600);
    await op.click('[data-pv="break"]');
    await until(async () => /CHE need 95 runs to win · Target 187/.test((await pvState()).cardText), 4000, 'status from the live score');
    ok('…blank → the line from the live score', true);
    await op.click('#pv-playlist');
    await until(async () => (await pvState()).scene === 'opening', 3000, 'playlist preview opening');
    await until(async () => /\(1 of 4\)/.test(await txt('#pv-now')), 6000, 'playlist preview first clip');
    ok('"Preview playlist": the opening, then the clips in order', (await S(() => document.getElementById('pv-video').src)).includes(id('u2')));
    await op.click('#pv-stop');
    ok('"Stop preview" stops it and clears the graphics', !(await S(() => document.getElementById('pv-video').getAttribute('src'))) && (await untilOk(async () => (await pvState()).scene === 'clear', 2000)));
    ok('the whole preview sent nothing to vMix and put nothing on air', emu.log.length === logP && emu.active === cam.key && (await txt('#air')) === 'PREVIEW ONLY', emu.log.slice(logP).map((l) => l.fn));

    // ================================================================ 4 · graphics settings
    head('4 · Graphics Settings');
    const G = async () => (await hs()).settings.graphics;
    for (const [sel, key] of [['#g-opening', 'opening'], ['#g-clip', 'clipGraphic'], ['#g-tag', 'cornerTag']]) {
      await setSw(sel, false);
      const off = await untilOk(async () => (await G())[key] === false, 3000);
      await setSw(sel, true);
      const on = await untilOk(async () => (await G())[key] === true, 3000);
      ok(`${sel} switches ${key} off and on`, !!off && !!on);
    }
    for (const v of ['sting', 'fade', 'cut', 'intro']) {
      await op.click(`#g-trans button[data-v="${v}"]`);
      ok(`between clips: ${v}`, !!(await untilOk(async () => (await G()).transition === v && await op.$eval(`#g-trans button[data-v="${v}"]`, (b) => b.classList.contains('on')), 3000)));
    }
    await op.click('#g-end button[data-v="break"]');
    ok('at the end: straight to the break card', !!(await untilOk(async () => (await G()).ending === 'break', 3000)));
    await op.click('#g-end button[data-v="card"]');
    ok('…or the thank-you card first', !!(await untilOk(async () => (await G()).ending === 'card', 3000)));
    await op.fill('#g-head', 'Drinks highlights');
    await op.press('#g-head', 'Enter');
    await op.$eval('#g-head', (i) => i.blur());
    ok('the headline, in capitals', !!(await untilOk(async () => (await G()).headline === 'DRINKS HIGHLIGHTS', 3000)), (await G()).headline);

    // ================================================================ 5 · music
    head('5 · Background Music: the library on this PC, licence, one track');
    await op.click('label.sw:has(> #m-on)');
    await sleep(300);
    ok('music cannot be switched on before a track is chosen', !(await op.isChecked('#m-on')) && /Choose a track first/.test(await lastToast()), await lastToast());
    await op.click('#sec-music summary');
    await op.setInputFiles('#m-file', MUSIC1);
    ok('choosing a file fills in its title', (await op.inputValue('#m-title')) === 'Stadium Bed');
    ok('…but it cannot be uploaded without the licence confirmation', await op.$eval('#m-up', (b) => b.disabled));
    await op.fill('#m-note', 'Artlist licence AL-2027-14');
    await op.check('#m-lic');
    ok('…ticking "AllSportsLive has the licence" allows it', !(await op.$eval('#m-up', (b) => b.disabled)));
    await op.click('#m-up');
    await waitTxt('#m-prog', /Added ✓/, 8000, 'track 1 uploaded');
    await until(async () => (await op.$$('#tracks .track')).length === 1, 4000, 'track listed');
    const trackRow = async (i) => norm(await op.$eval(`#tracks .track:nth-child(${i})`, (r) => r.innerText));
    ok('the track is on this PC, with its licence note', /Stadium Bed/.test(await trackRow(1)) && /licence confirmed · Artlist licence AL-2027-14/.test(await trackRow(1)), await trackRow(1));
    const A = async () => (await hs()).settings.audio;
    const t1 = (await hs()).music.tracks[0].id;
    ok('…and, the first one, it is chosen', (await A()).musicTrackId === t1 && await op.$eval('#tracks .track:nth-child(1) input', (r) => r.checked));
    ok('the file is kept in the helper\'s music folder', fs.readdirSync(path.join(HDIR, 'Highlights-Music')).some((f) => /\.mp3$/i.test(f)));
    await op.setInputFiles('#m-file', MUSIC2);
    await op.check('#m-lic');
    await op.click('#m-up');
    await until(async () => (await op.$$('#tracks .track')).length === 2, 8000, 'track 2 listed');
    const t2 = (await hs()).music.tracks.find((t) => t.id !== t1).id;
    await op.check(`#tracks input[value="${t2}"]`);
    ok('a second track can be chosen instead (one track per playlist)', !!(await untilOk(async () => (await A()).musicTrackId === t2, 3000)));
    await op.check(`#tracks input[value="${t1}"]`);
    await until(async () => (await A()).musicTrackId === t1, 3000, 'track 1 again');
    const logM = emu.log.length;
    await op.click('#tracks .track:nth-child(1) .mini.pl');
    await until(async () => (await S(() => document.getElementById('m-audio').currentTime)) > 0.3, 5000, 'music preview plays');
    ok('▶ listens to a track here (the speakers of this PC only)', (await S(() => document.getElementById('m-audio').src)) === `http://localhost:${hPort}/highlights/music/file/${t1}` && emu.log.length === logM);
    await op.click('#tracks .track:nth-child(1) .mini.pl');
    ok('…and ❚❚ stops it', await S(() => document.getElementById('m-audio').paused));
    const rowOf2 = await op.$$eval('#tracks .track', (rs, t) => rs.findIndex((r) => r.querySelector('input').value === t) + 1, t2);
    await op.click(`#tracks .track:nth-child(${rowOf2}) .mini:not(.pl)`);
    await until(async () => (await op.$$('#tracks .track')).length === 1, 4000, 'track 2 deleted');
    ok('🗑 deletes a track from this PC (after asking)', /Delete “Crowd Loop”/.test(dialogs[dialogs.length - 1]) && (await hs()).music.tracks.length === 1);
    await setSw('#m-on', true);
    ok('Background music ON', !!(await untilOk(async () => (await A()).music === true, 3000)));
    ok('nothing of the music went to vMix before PLAY', musicInputs().length === 0);

    // ================================================================ 6 · audio
    head('6 · Audio Settings');
    const slideTo = async (sel, v) => op.$eval(sel, (e, val) => { e.value = val; e.dispatchEvent(new Event('input', { bubbles: true })); }, String(v));
    await setSw('#a-clip', false);
    ok('Clip audio OFF (its volume slider is locked)', !!(await untilOk(async () => (await A()).clipAudio === false && await op.$eval('#a-cvol', (e) => e.disabled), 3000)));
    await setSw('#a-clip', true);
    ok('…and ON again', !!(await untilOk(async () => (await A()).clipAudio === true && !(await op.$eval('#a-cvol', (e) => e.disabled)), 3000)));
    await slideTo('#a-cvol', 90);
    ok('clip volume 90', !!(await untilOk(async () => (await A()).clipVolume === 90, 3000)) && (await txt('#o-cvol')) === '90%');
    await slideTo('#a-mvol', 50);
    ok('music volume 50', !!(await untilOk(async () => (await A()).musicVolume === 50, 3000)) && (await txt('#o-mvol')) === '50%');
    await slideTo('#a-fin', 1);
    await slideTo('#a-fout', 1.5);
    ok('music fade in 1 s, fade out 1.5 s', !!(await untilOk(async () => (await A()).fadeInSec === 1 && (await A()).fadeOutSec === 1.5, 3000)), await A());

    // ================================================================ 7 · playback, on vMix
    head('7 · PLAY HIGHLIGHTS → vMix (the real playout timing)');
    ok('PLAY HIGHLIGHTS is ready (vMix connected, 4 clips)', !(await op.$eval('#b-play', (b) => b.disabled)));
    await op.evaluate(() => window.scrollTo(0, 0));
    await shot(op, 'operator-page-ready.png', true);
    ok('…PAUSE / NEXT / STOP wait for it', await op.$eval('#b-pause', (b) => b.disabled) && await op.$eval('#b-next', (b) => b.disabled) && await op.$eval('#b-stop', (b) => b.disabled));
    const samples = [];
    let sampling = true;
    (async () => { while (sampling) { const a = emu.active ? emu.input(emu.active) : null; const g = await gstate(); samples.push({ t: Date.now(), a: a && { key: a.key, title: a.title, state: a.state, pos: a.pos, dur: a.dur, permanent: !!a.permanent, path: a.path }, g, ph: null }); await sleep(40); } })();
    await op.click('#b-play');
    await waitTxt('#air', /LIVE ON AIR · vMix/, 5000, 'on air');
    ok('PLAY → LIVE ON AIR', true);
    ok('…the graphics input is on overlay 4; the score overlay and the lower third stay on 1 and 2', !!(await untilOk(() => emu.overlays[4] === gIns[0].key, 4000)) && emu.overlays[1] === score.key && emu.overlays[2] === lower.key);
    await until(async () => { const g = await gstate(); return g && g.scene === 'opening' && g.covered; }, 5000, 'opening on air');
    const opening = norm((await gstate()).cardText);
    ok('the opening: ALLSPORTSLIVE PRESENTS · DRINKS HIGHLIGHTS · the teams · the tournament · the match', /ALLSPORTSLIVE PRESENTS/i.test(opening) && /DRINKS HIGHLIGHTS/.test(opening) && /MUMBAI STRIKERS/.test(opening) && /CHENNAI KINGS/.test(opening) && /ALLSPORTSLIVE PREMIER LEAGUE 2027/i.test(opening), opening);
    await until(() => musicInputs().length === 1 && musicInputs()[0].state === 'Running', 5000, 'music on');
    const mIn = musicInputs()[0];
    ok('ONE music input in vMix ("ASL HL Music · Stadium Bed"), looping', mIn.title === 'ASL HL Music · Stadium Bed' && mIn.loop === true, [mIn.title, mIn.loop]);
    await until(() => onProgram('u2') && inputOf('u2').state === 'Running', 9000, 'clip 1 on Program');
    ok('clip 1 (the FOUR, fetched from the website earlier) plays on vMix Program', true);
    await waitTxt('#now-v', /FOUR.*Rohit Sharma · 5th over · ball 2/, 3000, 'now playing');
    ok('"On air now": FOUR · Rohit Sharma · 5th over · ball 2', true, await txt('#now-v'));
    ok('"Next": SIX · Virat Kohli (2)', /SIX.*Virat Kohli \(2\)/.test(await txt('#next-v')), await txt('#next-v'));
    ok('position: Clip 1 of 4', (await txt('#t-pl')) === 'Clip 1 of 4');
    ok('output: Program is the highlight input; graphics on overlay 4; music and clip levels', /Program: ASL HL 01 · FOUR · Rohit Sharma/.test(await txt('#out-v')) && /Graphics on overlay 4 · music 23% · clip audio 90%/.test(await txt('#out-sub')), [await txt('#out-v'), await txt('#out-sub')]);
    await sleep(900);
    ok('the progress bar moves with the clip', parseFloat(await op.$eval('#prog', (e) => e.style.width)) > 5 && /^0:0[1-3]$/.test(await txt('#t-pos')), [await op.$eval('#prog', (e) => e.style.width), await txt('#t-pos')]);
    ok('under the clip\'s own sound the music sits at 45% of 50 → 23', !!(await untilOk(() => emu.volumeOf(emu.input(mIn.key)) === 23, 2000)), emu.volumeOf(emu.input(mIn.key)));
    ok('the clip plays at clip volume 90', emu.volumeOf(inputOf('u2')) === 90, emu.volumeOf(inputOf('u2')));
    await until(async () => (await gstate()).caption, 4000, 'caption');
    ok('caption on air: FOUR! · Rohit Sharma · off Mitchell Starc · 5th over · ball 2', norm((await gstate()).captionText) === 'FOUR! | Rohit Sharma | off Mitchell Starc · 5TH OVER · BALL 2', (await gstate()).captionText);
    await shot(op, 'operator-page-on-air.png', false);
    ok('the clip on air is marked in the playlist and cannot be removed', await op.$eval(li('u2'), (e) => e.classList.contains('cur')) && await op.$eval(li('u2') + ' [data-act="remove"]', (b) => b.disabled) && /ON AIR/.test(await op.$eval(li('u2'), (e) => e.innerText)));
    ok('…"play from here" and "Turn off" wait while it plays', await op.$eval(li('u3') + ' [data-act="from"]', (b) => b.disabled) && await op.$eval('#b-activate', (b) => b.disabled));
    ok('PLAY again is not possible while on air', await op.$eval('#b-play', (b) => b.disabled));

    await op.click('#b-pause');
    ok('PAUSE → the clip pauses in vMix', !!(await untilOk(() => inputOf('u2').state === 'Paused', 3000)) && /Paused/.test(await txt('#phase')));
    const pausedAt = inputOf('u2').pos;
    ok('…the music fades away with it', !!(await untilOk(() => { const m = emu.input(mIn.key); return m && (m.state === 'Paused' || emu.volumeOf(m) === 0); }, 3000)));
    await sleep(600);
    ok('…and the picture holds where it was', Math.abs(inputOf('u2').pos - pausedAt) < 30);
    ok('RESUME is offered, PAUSE is not', !(await op.$eval('#b-resume', (b) => b.disabled)) && await op.$eval('#b-pause', (b) => b.disabled));
    await op.click('#b-resume');
    ok('RESUME → it plays on from there', !!(await untilOk(() => inputOf('u2').state === 'Running' && inputOf('u2').pos >= pausedAt, 3000)) && /Playing/.test(await txt('#phase')));
    ok('…the music comes back under it', !!(await untilOk(() => emu.input(mIn.key).state === 'Running' && emu.volumeOf(emu.input(mIn.key)) === 23, 3000)));
    await slideTo('#a-mvol', 40);
    ok('music volume changed on air: 40 → 18 under the clip', !!(await untilOk(() => emu.volumeOf(emu.input(mIn.key)) === 18, 3000)), [emu.volumeOf(emu.input(mIn.key)), (await hs()).settings.audio.musicVolume, emu.log.filter((l) => l.key === mIn.key && /Volume/.test(l.fn)).map((l) => l.q.Value)]);
    await op.click('#b-next');
    await until(() => onProgram('u1') && inputOf('u1').state === 'Running', 6000, 'NEXT');
    ok('NEXT → clip 2 (the SIX) on Program', /Virat Kohli/.test(await txt('#now-v')) || !!(await untilOk(async () => /Virat Kohli/.test(await txt('#now-v')), 2000)));
    await op.click('#b-prev');
    await until(() => onProgram('u2') && inputOf('u2').state === 'Running', 6000, 'PREVIOUS');
    ok('PREVIOUS → back to clip 1', !!(await untilOk(async () => (await txt('#t-pl')) === 'Clip 1 of 4', 2000)));
    await sleep(1200);
    const before = inputOf('u2').pos;
    await op.click('#b-replay');
    await until(() => onProgram('u2') && inputOf('u2').state === 'Running' && inputOf('u2').pos < before, 6000, 'REPLAY');
    ok('REPLAY CURRENT → clip 1 from the start', true);
    await op.waitForFunction(() => !document.getElementById('b-skip').disabled, null, { timeout: 8000 });
    await sleep(300);
    const logS = emu.log.length;
    const scenesBefore = samples.length;
    await op.click('#b-skip');
    await until(() => onProgram('u1') && inputOf('u1').state === 'Running', 4000, 'SKIP');
    ok('SKIP → straight to clip 2: a cut, no card in between', !emu.log.slice(logS).some((l) => l.fn === 'Fade') && !samples.slice(scenesBefore).some((x) => x.g && ['intro', 'sting'].includes(x.g.scene)));
    // clip 2 ends by itself just as the operator presses NEXT
    await until(async () => (await hs()).playout.phase === 'transition', 6000, 'clip 2 ending by itself');
    const progN = emu.program.length;
    await op.click('#b-next');
    await until(() => onProgram('u3') && inputOf('u3').state === 'Running', 8000, 'clip 3 after clip 2 ended');
    await sleep(1400);
    ok('NEXT pressed just as a clip ends by itself: the next clip is NOT skipped as well', onProgram('u3') && inputOf('u3').state === 'Running' && !emu.program.slice(progN).some((x) => /Shivam Dube/.test(x.title || '')), emu.program.slice(progN).map((x) => x.title));
    ok('…the page says so', (await toasts()).some((t) => /Already on clip 3/.test(t)), (await toasts()).slice(-3));
    // NEXT, and STOP at once while that NEXT is still on its way
    await op.click('#b-next');
    await until(() => op.$eval('#b-next', (b) => b.disabled), 2000, 'NEXT on its way');
    ok('while a NEXT is on its way, STOP is NOT locked', !(await op.$eval('#b-stop', (b) => b.disabled)) && !(await op.$eval('#b-live', (b) => b.disabled)));
    await op.click('#b-stop');
    await until(async () => { const g = await gstate(); return g && g.scene === 'break' && g.covered; }, 6000, 'break card');
    ok('STOP → the match-break card covers the picture', true);
    const brkOk = (b) => /DRINKS BREAK/.test(b) && /MUMBAI STRIKERS/.test(b) && /186\/5/.test(b) && /CHENNAI KINGS/.test(b) && /92\/3/.test(b) && /CHE need 95 runs to win · Target 187/.test(b);
    await untilOk(async () => brkOk(norm((await gstate()).cardText)), 3000);
    const brk = norm((await gstate()).cardText);
    ok('…DRINKS BREAK, both teams, their figures, the chase — from the live score', brkOk(brk), brk);
    await until(async () => /Stopped — break graphic on air/.test(await txt('#phase')), 4000, 'stopped');
    ok('…no clip plays on behind it, the music fades out and leaves vMix', clipInputs().every((i) => i.state !== 'Running') && !!(await untilOk(() => musicInputs().length === 0, 4000)), clipInputs().map((i) => `${i.title} ${i.state}`));
    await sleep(2200);
    ok('…and the NEXT that STOP cut short never brings a clip back', (await gstate()).scene === 'break' && clipInputs().every((i) => i.state !== 'Running') && /Stopped/.test(await txt('#phase')));
    ok('…still LIVE ON AIR (the break card is on vMix)', (await txt('#air')) === 'LIVE ON AIR · vMix');
    await op.click('#b-break');
    await until(() => emu.active === cam.key, 5000, 'RETURN TO BREAK');
    ok('RETURN TO MATCH BREAK GRAPHICS → the card stays; vMix Program is cut to the live camera under it', (await gstate()).scene === 'break' && emu.overlays[4] === gIns[0].key);
    ok('…the clips leave vMix', !!(await untilOk(() => clipInputs().length === 0, 4000)), clipInputs().map((i) => i.title));
    await until(async () => /Break graphic on air/.test(await txt('#phase')), 3000, 'break phase');
    await op.click('#b-live');
    await until(async () => (await txt('#air')) === 'PREVIEW ONLY', 6000, 'back to live');
    ok('RETURN TO LIVE BROADCAST → graphics cleared, overlay 4 free again, Camera 1 on Program', (await gstate()).scene === 'clear' && !emu.overlays[4] && emu.active === cam.key);
    ok('…the score overlay and the lower third never moved', emu.overlays[1] === score.key && emu.overlays[2] === lower.key);
    ok('…the preview bus shows what it showed before (the break slate)', emu.preview === slate.key);
    ok('…nothing of the highlights is left in vMix but the graphics input', clipInputs().length === 0 && musicInputs().length === 0 && emu.inputs().filter((i) => !i.permanent).length === 1);
    ok('…the page is ready again ("Ready")', /Ready/.test(await txt('#phase')) && !(await op.$eval('#b-play', (b) => b.disabled)));

    // the whole way: never a black or frozen frame
    sampling = false;
    await sleep(80);
    const frozen = samples.filter((s) => s.a && !s.a.permanent && !(s.a.state === 'Running' && s.a.pos < s.a.dur - 20) && !(s.g && s.g.covered) && !(s.g && s.g.scene === 'paused'));
    // PAUSE is the operator's own freeze
    const pauseWindow = frozen.filter((s) => !(s.a.state === 'Paused' && s.g && ['paused', 'clip'].includes(s.g.scene)));
    ok('on vMix Program: never a black or frozen frame (PAUSE aside)', pauseWindow.length === 0, pauseWindow.slice(0, 3).map((s) => `${s.a.title} ${s.a.state} ${Math.round(s.a.pos)}/${s.a.dur} ${s.g && s.g.scene}`));

    // ================================================================ a show to its end, from a chosen clip, with a clip that cannot play
    head('7 · "Play from here", a clip that cannot be played, the show to its end');
    await S((ids) => window.__breakPage.addToPlaylist(ids), [id('u7')]);
    await synced([id('u2'), id('u1'), id('u3'), id('u4'), id('u7')], 'the clip still uploading is added last');
    await op.click(li('u3') + ' [data-act="from"]');
    await until(() => onProgram('u3') && inputOf('u3').state === 'Running', 12000, 'from clip 3');
    ok('⤴ on clip 3 → the highlights start there (after the opening)', (await txt('#t-pl')) === 'Clip 3 of 5' || !!(await untilOk(async () => (await txt('#t-pl')) === 'Clip 3 of 5', 2000)));
    await until(() => onProgram('u4') && inputOf('u4').state === 'Running', 12000, 'clip 4');
    ok('…then clip 4', true);
    await until(async () => { const g = await gstate(); return g && g.scene === 'ending' && g.covered; }, 15000, 'ending');
    ok('the clip still being uploaded is passed over: the show goes to the thank-you card', /THANK YOU FOR WATCHING/i.test(norm((await gstate()).cardText)) && /ALLSPORTSLIVE/.test(norm((await gstate()).cardText)), (await gstate()).cardText);
    await until(async () => /Finished — break graphic on air/.test(await txt('#phase')), 12000, 'finished');
    ok('…then the break card (the show ended by itself)', (await gstate()).scene === 'break');
    ok('the operator sees why clip 5 did not play', /Clip 5 skipped — /.test(await txt('#notes')) && await op.$eval(li('u7'), (e) => e.classList.contains('failed') && /⚠/.test(e.innerText)), await txt('#notes'));
    await op.click('#notes .note.err .note-x');
    await untilOk(async () => !/Clip 5 skipped — /.test(await txt('#notes')), 3000);
    ok('…and ✕ hides that error note (it does not come back)', !/Clip 5 skipped — /.test(await txt('#notes')), await txt('#notes'));
    ok('…the clip on no PC and not on the website was never played or downloaded', hitsOf('u7') === 0 && !inputOf('u7'));
    // the operator opens ANOTHER match's Match Break page while these are still on air: the way out is there too
    const other = await ctx.newPage();
    watch(other, 'other match page');
    const otherDialogs = [];
    other.on('dialog', (d) => { otherDialogs.push(d.message()); d.accept(); });
    await other.goto(`${SITE}/cricket-break-highlights?room=${OTHER}&helper=http://localhost:${hPort}`);
    await until(() => other.$eval('#b-other-live', (b) => !b.hidden && !b.disabled).catch(() => false), 8000, 'other-match banner button');
    ok('another match\'s page says these highlights are on air, with a RETURN TO LIVE button right there', /another match on air \(/.test(await other.$eval('#banner', (e) => e.textContent)));
    await other.click('#b-other-live');
    await until(async () => (await txt('#air')) === 'PREVIEW ONLY' && emu.active === cam.key && !emu.overlays[4], 8000, 'live again');
    ok('…it asks first, then RETURN TO LIVE from there ends them → Camera 1, overlay 4 free', otherDialogs.length === 1 && /End the other match/.test(otherDialogs[0]), otherDialogs);
    await until(() => other.$eval('#banner', (e) => e.hidden), 6000, 'banner gone');
    ok('…and that page is free to use (the red banner is gone)', true);
    await other.close();
    await op.click(li('u7') + ' [data-act="remove"]');
    await synced([id('u2'), id('u1'), id('u3'), id('u4')], '(clip 5 removed again)');

    // ================================================================ the break graphic without the highlights
    head('7 · RETURN TO MATCH BREAK GRAPHICS straight from live');
    ok('the break graphic can go on air before any highlight (Match Break Mode on)', !(await op.$eval('#b-break', (b) => b.disabled)));
    await op.click('#b-break');
    await until(async () => { const g = await gstate(); return g && g.scene === 'break' && g.covered && emu.overlays[4] === gIns[0].key; }, 6000, 'break card over live');
    ok('…the AllSportsLive break card over the live camera', emu.active === cam.key && clipInputs().length === 0);
    await op.click('#b-live');
    await until(async () => (await gstate()).scene === 'clear' && !emu.overlays[4], 6000, 'cleared');
    ok('…RETURN TO LIVE takes it away', emu.active === cam.key);
    await op.click('#v-bsrc button[data-v="input"]');
    await until(async () => (await hs()).settings.breakSource === 'input', 3000, 'break source input');
    await op.click('#b-break');
    await until(() => emu.active === slate.key, 6000, 'break slate on program');
    ok('with "a vMix input" as the break graphics: the break slate is cut to Program', !emu.overlays[4] || emu.overlays[4] !== gIns[0].key || (await gstate()).scene === 'clear');
    await op.click('#b-live');
    await until(() => emu.active === cam.key, 6000, 'camera back');
    ok('…and RETURN TO LIVE cuts back to Camera 1', true);
    await op.click('#v-bsrc button[data-v="card"]');

    // ================================================================ vMix drops, the helper restarts
    head('8 · vMix drops off the network; the Clipper Helper restarts');
    await emu.down();
    await waitTxt('#pill-vmix', /vMix not connected/, 12000, 'vMix lost');
    ok('vMix lost → the pill says so and PLAY waits', await op.$eval('#b-play', (b) => b.disabled) && /vMix is not connected/.test(await txt('#notes')), await txt('#notes'));
    await emu.up();
    await waitTxt('#pill-vmix', /vMix 27/, 12000, 'vMix back');
    ok('vMix back → connected again by itself, PLAY is ready', !!(await untilOk(async () => !(await op.$eval('#b-play', (b) => b.disabled)), 4000)));
    await stopHelper();
    await waitTxt('#pill-helper', /Clipper Helper offline/, 10000, 'helper offline');
    ok('the Clipper Helper stops → the page says it is offline', !(await op.$eval('#banner', (b) => b.hidden)) && /not running on this PC/.test(await txt('#banner')));
    startHelper();
    if (!(await helperUp())) throw new Error('the Clipper Helper did not start again:\n' + hLog);
    await waitTxt('#pill-helper', /^Clipper Helper$/, 10000, 'helper back');
    ok('…it starts again → the page reconnects by itself', await op.$eval('#banner', (b) => b.hidden));
    ok('…the playlist, the settings and the music are all still there', JSON.stringify(await helperItems()) === JSON.stringify([id('u2'), id('u1'), id('u3'), id('u4')]) && (await A()).music === true && (await hs()).music.tracks.length === 1 && (await G()).headline === 'DRINKS HIGHLIGHTS');

    // ================================================================ 15 · nothing else touched
    head('15 · live scoring, clips, the Clipper and the website are untouched');
    const scoring = wsSent.filter((e) => !/^ls:/.test(String(e)));
    ok('the Match Break page never sent anything to the live room (no scoring event at all)', scoring.length === 0, wsSent);
    ok('the website\'s clips are exactly as before (nothing rewritten)', (await clipsSnapshot()) === clipsBefore);
    const st = await H('GET', '/status');
    ok('the Clipper Helper\'s own /status still answers as before (+ the highlights feature)', st.status === 200 && st.json.helperVersion === '5.2' && (st.json.features || []).includes('highlights'), st.json && { v: st.json.helperVersion, f: st.json.features });
    const jobsNow = JSON.parse(fs.readFileSync(path.join(HDIR, 'clip-jobs.json'), 'utf8'));
    ok('the clips it cut are still filed the same (clip-jobs.json: status, file)', seededJobs.every((j) => { const n = jobsNow.find((x) => x.clipId === j.clipId); return n && n.status === 'SYNC_COMPLETE' && n.localPath === j.localPath && fs.existsSync(n.localPath); }));
    ok('…none of them was moved, copied or re-encoded', ['u1', 'u3', 'u4', 'u5'].every((k) => fs.existsSync(V[k])) && !fs.readdirSync(CACHE).some((f) => Object.values(HID).some((h) => f.includes(h))));
    for (const p of ['/cricket-overlay', '/cricket-panel', `/api/clips/match/${ROOM}`]) {
      const r = await call(port, 'GET', p);
      ok(`the website still serves ${p}`, r.status === 200);
    }
    ok('no page hit a JavaScript error (operator page, graphics page, Cricket Panel)', pageErrors.length === 0, pageErrors);
    ok('the helper logged no crash', !/Unhandled|TypeError|ReferenceError|FATAL/i.test(hLog), hLog.split('\n').filter((l) => /Unhandled|TypeError|ReferenceError|FATAL/i.test(l)).slice(0, 5));
    const errToasts = (await toasts()).filter((t) => t.startsWith('✗ ') && !/Choose a track first|not ready to preview yet/.test(t));
    ok('the operator saw no error message along the way (apart from the two the test asked for)', errToasts.length === 0, errToasts);
  } catch (err) {
    fail++;
    failures.push('CRASH');
    console.log('CRASH', err && err.stack || err);
    try { await dump(); } catch (_) { /* best effort */ }
    if (hLog) console.log('--- helper log (last 30 lines) ---\n' + hLog.split('\n').slice(-30).join('\n'));
  } finally {
    try { if (browser) await browser.close(); } catch (_) { /* gone */ }
    try { if (helper && helper.exitCode === null) { helper.kill('SIGTERM'); await new Promise((r) => { helper.once('exit', r); setTimeout(r, 3000); }); } } catch (_) { /* gone */ }
    try { if (emu) await emu.stop(); } catch (_) { /* gone */ }
    try { if (bucket) bucket.close(); } catch (_) { /* gone */ }
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* tmp */ }
    console.log(`\n${pass} passed, ${fail} failed`);
    if (fail) console.log('FAILED: ' + failures.join(' | '));
    process.exit(fail ? 1 : 0);
  }
})();
