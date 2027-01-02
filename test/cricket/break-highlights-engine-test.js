/* 🎞️ MATCH BREAK HIGHLIGHTS — the playout, against a stand-in vMix.

   Nothing stood in for but vMix itself and the website's clip download:
     • the REAL playout (clipper-helper/breakHighlights.js) behind its real
       HTTP routes, exactly as the Clipper Helper mounts them;
     • the REAL graphics page in Chromium at 1920×1080 — what vMix's Web
       Browser input shows on its overlay channel — connected to the
       playout over its event stream and acknowledging its covers;
     • real MP4 clips cut by ffmpeg, a real licensed-music file;
     • vMix: test/cricket/vmix-emulator.js — its Web Controller API, with
       media that plays in real time, loads late, holds its last frame when
       it ends, and can drop off the network.

   What is checked is what vMix would put ON AIR. Every ~40 ms the test
   reads vMix's Program input (its state and position) and the graphics
   page (is the picture fully covered?). A frame is black or frozen when
   Program shows a clip that is not playing (or nothing at all) and no
   full-screen graphic covers it — that must never happen, except while
   the operator pressed PAUSE, or vMix itself could not be reached.

   The 15 cases of the brief are covered here and in
   break-highlights-ui-test.js (the operator page, with the real website
   and the real Clipper Helper). Set BREAK_SHOTS_DIR to also write what
   vMix's output would look like at each step (the clip frame on Program
   with the graphics overlay on top) and a contact sheet of them.

     NODE_PATH=$(npm root -g) node test/cricket/break-highlights-engine-test.js
*/
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
if (spawnSync(FFMPEG, ['-version']).status !== 0) { console.log('break highlights engine: no ffmpeg — skipped'); process.exit(0); }
const express = require('express');
const { chromium } = require('playwright');
const { createVmixEmulator } = require('./vmix-emulator.js');
const { createBreakHighlights, TEMP_PREFIX, GRAPHICS_TITLE } = require(path.join(ROOT, 'clipper-helper', 'breakHighlights.js'));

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

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'break-hl-'));
const CLIPS = path.join(TMP, 'clips');
const BASE = path.join(TMP, 'helper');
const MEDIA = path.join(TMP, 'media');
for (const d of [CLIPS, BASE, MEDIA]) fs.mkdirSync(d, { recursive: true });
const FONT = path.join(ROOT, 'clipper-helper', 'break-font-BigShoulders-Bold.ttf');
const SHOTS = process.env.BREAK_SHOTS_DIR ? path.resolve(process.env.BREAK_SHOTS_DIR) : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

// ---------------------------------------------------------------- media
function makeClip(file, color, secs, tone, label) {
  const esc = (t) => t.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
  const vf = `drawtext=fontfile='${FONT}':text='${esc(label)}':fontsize=110:fontcolor=white@0.92:x=(w-tw)/2:y=(h-th)/2-40,` +
    `drawtext=fontfile='${FONT}':text='%{pts\\:hms}':fontsize=56:fontcolor=white@0.8:x=(w-tw)/2:y=h/2+90`;
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=1280x720:r=25:d=${secs}`, '-f', 'lavfi', '-i', `sine=f=${tone}:r=48000:d=${secs}`,
    '-vf', vf, '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', file]);
  return file;
}
const hex = (n) => n.toString(16).padStart(24, '0');
const F = {
  c1: makeClip(path.join(CLIPS, 'SIX_11.4_Virat-Kohli.mp4'), '0x7a1020', 3.6, 440, 'CLIP 1 · SIX'),
  c2: makeClip(path.join(MEDIA, 'cloud-c2.mp4'), '0x12603a', 3.2, 550, 'CLIP 2 · FOUR'),
  c3: makeClip(path.join(CLIPS, 'WICKET_15.1_Shubman-Gill.mp4'), '0x14306e', 3.4, 660, 'CLIP 3 · WICKET'),
  c4: makeClip(path.join(CLIPS, 'CLIP_17.6_Hardik-Pandya.mp4'), '0x6a5a10', 3.2, 770, 'CLIP 4 · 2 RUNS'),
  c5: makeClip(path.join(MEDIA, 'cloud-c5.mp4'), '0x4a2070', 3.2, 880, 'CLIP 5 · SIX'),
};
F.bad4 = path.join(CLIPS, 'FOUR_3.2_broken.mp4');
fs.writeFileSync(F.bad4, 'this is not a video file — a half-written clip '.repeat(200));
const MUSIC = path.join(MEDIA, 'bed.mp3');
execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=220:r=44100:d=30', '-c:a', 'libmp3lame', '-b:a', '96k', MUSIC]);
const CAMERA_PNG = path.join(MEDIA, 'camera.png');
const SLATE_PNG = path.join(MEDIA, 'slate.png');
execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=1:d=1', '-vf', `drawtext=fontfile='${FONT}':text='LIVE CAMERA (vMix input 1)':fontsize=90:fontcolor=white:box=1:boxcolor=black@0.6:x=(w-tw)/2:y=80`, '-frames:v', '1', CAMERA_PNG]);
execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x0a2656:s=1920x1080:d=1', '-vf', `drawtext=fontfile='${FONT}':text='OPERATOR BREAK SLATE (vMix input)':fontsize=90:fontcolor=0xf5c518:x=(w-tw)/2:y=(h-th)/2`, '-frames:v', '1', SLATE_PNG]);

const MATCH = {
  teams: { A: { name: 'Mumbai Strikers', short: 'MUM', color: '#1a5bb8' }, B: { name: 'Chennai Kings', short: 'CHE', color: '#f0b429' } },
  tournament: 'AllSportsLive Premier League 2027', title: 'Match 14', venue: 'Wankhede Stadium', format: 'T20',
  scoreLines: [{ team: 'A', score: '186/5', overs: '20.0 ov' }, { team: 'B', score: '92/3', overs: '10.2 ov' }],
  status: 'CHE need 95 runs to win · Target 187',
};
const C = {
  c1: { id: hex(1), helperClipId: 'h1', clip: { eventType: 'SIX', runs: 6, striker: 'Virat Kohli', bowler: 'Pat Cummins', over: 11, ballInOver: 4, innings: 1, battingTeam: 'A' } },
  c2: { id: hex(2), helperClipId: '', clip: { eventType: 'FOUR', runs: 4, striker: 'Rohit Sharma', bowler: 'Mitchell Starc', over: 4, ballInOver: 2, innings: 1, battingTeam: 'A' } },
  c3: { id: hex(3), helperClipId: 'h3', clip: { eventType: 'WICKET', striker: 'Shubman Gill', bowler: 'Pat Cummins', fielder: 'Steve Smith', dismissalType: 'Caught', over: 15, ballInOver: 1, innings: 1, battingTeam: 'A' } },
  c4: { id: hex(4), helperClipId: 'h4', clip: { eventType: 'CLIP', outcome: '2 runs', striker: 'Hardik Pandya', bowler: 'Adam Zampa', over: 17, ballInOver: 6, innings: 1, battingTeam: 'A' } },
  c5: { id: hex(5), helperClipId: '', clip: { eventType: 'SIX', runs: 6, striker: 'Travis Head', bowler: 'Jasprit Bumrah', over: 2, ballInOver: 3, innings: 2, battingTeam: 'B' } },
  bad1: { id: hex(11), helperClipId: 'gone1', clip: { eventType: 'FOUR', striker: 'Ishan Kishan', bowler: 'Nathan Lyon', over: 6, ballInOver: 1, innings: 1, battingTeam: 'A' } },
  bad2: { id: hex(12), helperClipId: '', clip: { eventType: 'SIX', striker: 'Suryakumar Yadav', bowler: 'Nathan Lyon', over: 7, ballInOver: 3, innings: 1, battingTeam: 'A' } },
  bad3: { id: hex(13), helperClipId: '', clip: { eventType: 'FOUR', striker: 'Tilak Varma', bowler: 'Adam Zampa', over: 9, ballInOver: 5, innings: 1, battingTeam: 'A' } },
  bad4: { id: hex(14), helperClipId: 'h14', clip: { eventType: 'FOUR', striker: 'Tim David', bowler: 'Adam Zampa', over: 3, ballInOver: 2, innings: 1, battingTeam: 'A' } },
  bad5: { id: 'not-a-clip-id', helperClipId: '', clip: { eventType: 'SIX', striker: 'Nobody', over: 1, ballInOver: 1, innings: 1, battingTeam: 'A' } },
};
const LOCAL = { h1: F.c1, h3: F.c3, h4: F.c4, h14: F.bad4, gone1: path.join(CLIPS, 'deleted-by-hand.mp4') };
const CAPTION = {
  c1: 'SIX! | Virat Kohli | off Pat Cummins · 12TH OVER · BALL 4',
  c2: 'FOUR! | Rohit Sharma | off Mitchell Starc · 5TH OVER · BALL 2',
  c3: 'WICKET! | Shubman Gill | c Steve Smith b Pat Cummins · 16TH OVER · BALL 1',
  c4: 'HIGHLIGHT | Hardik Pandya | 2 runs · Bowler: Adam Zampa · 18TH OVER · BALL 6',
  c5: 'SIX! | Travis Head | off Jasprit Bumrah · 3RD OVER · BALL 3',
};
const fileOf = { [hex(1)]: F.c1, [hex(3)]: F.c3, [hex(4)]: F.c4 };

// ---------------------------------------------------------------- the stand-in website (clip downloads only)
const siteDownloads = [];
const cloud = { [hex(2)]: F.c2, [hex(5)]: F.c5, [hex(12)]: 'corrupt', [hex(13)]: 'processing' };
const site = express();
site.get('/api/clips/:id/download', (req, res) => {
  siteDownloads.push(req.params.id);
  const f = cloud[req.params.id];
  if (f === 'processing') return res.status(202).json({ success: false, error: 'Clip is still processing — try again shortly' });
  if (f === 'corrupt') { res.set('Content-Type', 'video/mp4'); return res.end(crypto.randomBytes(80000)); }
  if (!f) return res.status(404).json({ success: false, error: 'Clip not found' });
  res.set('Content-Type', 'video/mp4');
  res.set('Content-Length', String(fs.statSync(f).size));
  fs.createReadStream(f).pipe(res);
});
const listen = (app) => new Promise((r) => { const s = http.createServer(app).listen(0, '127.0.0.1', () => r(s)); });

// ---------------------------------------------------------------- HTTP to the playout
let APORT = 0;
function api(method, url, body, headers) {
  return new Promise((resolve, reject) => {
    const raw = Buffer.isBuffer(body) ? body : body !== undefined ? Buffer.from(JSON.stringify(body)) : null;
    const h = Object.assign({}, raw ? { 'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json', 'Content-Length': raw.length } : {}, headers || {});
    const r = http.request({ host: '127.0.0.1', port: APORT, method, path: '/highlights' + url, headers: h }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (_) { /* not json */ } resolve({ status: res.statusCode, json: j }); });
    });
    r.on('error', reject);
    if (raw) r.write(raw);
    r.end();
  });
}
const cmd = (c, extra) => api('POST', '/command', Object.assign({ cmd: c, controllerId: 'W1', matchId: 'M1' }, extra || {}));

(async () => {
  const siteSrv = await listen(site);
  const SITE = `http://127.0.0.1:${siteSrv.address().port}`;
  const emu = createVmixEmulator({ ffmpeg: FFMPEG, loadMs: 220 });
  await emu.start();
  const cam = emu.addPermanent('Capture', 'Camera 1', { state: 'Running' });
  const score = emu.addPermanent('Browser', 'Score Overlay');
  const lower = emu.addPermanent('GT', 'Sponsor Lower Third');
  const slate = emu.addPermanent('Image', 'Break Slate');
  emu.active = cam.key;
  emu.preview = slate.key;
  emu.overlay(1, score.key);
  emu.overlay(2, lower.key);
  const PERM = new Set([cam.key, score.key, lower.key, slate.key]);

  // the playout, mounted the way the Clipper Helper mounts it (swappable: case G restarts it)
  const app = express();
  let current = null;
  app.use('/highlights', (req, res, next) => current.router(req, res, next));
  const appSrv = await listen(app);
  APORT = appSrv.address().port;
  const helperLog = [];
  const TIMING = { openingHoldMs: 1800, endingHoldMs: 1600, introHoldMs: 900, heldAfterMs: 1200, addTimeoutMs: 2500, prepareTimeoutMs: 6000, stopMusicFadeMs: 600, returnMusicFadeMs: 500, musicDuckMs: 400, idlePollMs: 400 };
  const make = () => createBreakHighlights({
    baseDir: BASE, getClipsDir: () => CLIPS, websiteOrigin: () => SITE, ffmpegPath: FFMPEG, port: APORT, version: '5.2', timing: TIMING,
    findLocalClip: (h) => LOCAL[h] || null,
    log: (...a) => helperLog.push(a.join(' ')),
  });
  current = make();
  const eng = () => current;
  const status = () => eng().status();
  async function until(fn, ms, label) {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error('timed out waiting for: ' + label + ' (phase ' + status().playout.phase + ') ' + status().playout.message + ' :: ' + JSON.stringify(status().playout.errors.slice(0, 4)));
      await sleep(40);
    }
  }
  const phase = () => status().playout.phase;
  const curId = () => (status().playout.current || {}).id || null;
  const activeInput = () => (emu.active ? emu.input(emu.active) : null);
  const clipInputs = () => emu.inputs().filter((i) => !i.permanent && i.type === 'Video');
  const musicInputs = () => emu.inputs().filter((i) => !i.permanent && (i.type === 'AudioFile' || /Music/.test(i.title)));
  const inputOf = (id) => emu.inputs().find((i) => i.path === (fileOf[id] || path.join(CLIPS, '_Highlights-Cache', id + '.mp4')));

  // ---------------------------------------------------------------- vMix connection + the graphics input
  head('vMix connection and the graphics input (section 8)');
  let r = await api('POST', '/vmix/settings', { vmix: { host: '127.0.0.1', port: emu.port } });
  ok('vMix settings saved, the connection answers', r.status === 200 && r.json.vmix.connected === true, r.json && r.json.vmix);
  r = await api('POST', '/vmix/test', {});
  ok('"Save & test connection" reads vMix (version, inputs)', r.status === 200 && r.json.version === '27.0.0.49' && r.json.inputs === 4, r.json);
  ok('the vMix inputs are offered for "Live camera input" and the break input', status().vmix.inputs.map((i) => i.title).join(',') === 'Camera 1,Score Overlay,Sponsor Lower Third,Break Slate', status().vmix.inputs);
  r = await api('POST', '/vmix/settings', { vmix: { password: 'secret-pass' } });
  ok('the Web Controller password is never sent back to a page', r.json.settings.vmix.hasPassword === true && !JSON.stringify(r.json).includes('secret-pass'));
  await api('POST', '/vmix/settings', { vmix: { password: '' } });
  r = await api('POST', '/vmix/graphics-input', {});
  ok('"Add graphics input to vMix" adds ONE Web Browser input, named for the operator', r.status === 200 && emu.inputs().filter((i) => i.type === 'Browser' && !i.permanent).length === 1 && emu.input(r.json.key).title === GRAPHICS_TITLE, r.json);
  const gKey = r.json.key;
  const gUrl = emu.input(gKey).path;
  ok('…at the helper\'s own address (works without the internet)', gUrl === `http://127.0.0.1:${APORT}/highlights/graphics`, gUrl);
  r = await api('POST', '/vmix/graphics-input', {});
  ok('pressing it again does not add a second one', r.json.key === gKey && emu.inputs().filter((i) => i.type === 'Browser' && !i.permanent).length === 1);

  // the graphics page, as vMix's Web Browser input shows it
  const browser = await chromium.launch();
  const gctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const gpage = await gctx.newPage();
  const pageErrors = [];
  gpage.on('pageerror', (e) => pageErrors.push(e.message));
  await gpage.goto(gUrl);
  await until(() => status().graphics.pageConnected, 5000, 'graphics page connected');
  ok('the graphics page connects to the playout', status().graphics.pageConnected === true && status().graphics.inputKey === gKey);
  const gstate = () => gpage.evaluate(() => window.__aslBreak.state()).catch(() => null);

  // ---------------------------------------------------------------- what is on air, every ~40 ms
  let samples = [];
  let sampling = false;
  async function sampler() {
    while (sampling) {
      const g = await gstate();
      const a = activeInput();
      const m = musicInputs()[0];
      const p = eng()._test.play;
      samples.push({
        t: Date.now(), phase: p.phase, onAir: p.onAir, g,
        active: a && { key: a.key, title: a.title, state: a.state, pos: a.pos, dur: a.dur, muted: a.muted, permanent: !!a.permanent, type: a.type, path: a.path },
        music: m && { vol: emu.volumeOf(m), state: m.state },
        clips: clipInputs().length, ov: Object.assign({}, emu.overlays),
      });
      await sleep(30);
    }
  }
  function startSampling() { samples = []; sampling = true; sampler(); }
  async function stopSampling() { sampling = false; await sleep(60); return samples; }
  // black or frozen on air: Program shows a clip that is not playing (or nothing) with no full cover
  function badFrames(list) {
    const bad = [];
    for (const s of list) {
      if (!s.onAir || ['paused', 'held'].includes(s.phase)) continue;
      if (!s.active) { bad.push(`${s.t} nothing on Program`); continue; }
      if (s.active.permanent) continue;
      const running = s.active.state === 'Running' && s.active.pos < s.active.dur - 20;
      if (!running && !(s.g && s.g.covered)) bad.push(`${s.phase}: "${s.active.title}" ${s.active.state} at ${Math.round(s.active.pos)}/${s.active.dur} ms, cover ${s.g && s.g.cover}${s.g && s.g.covered ? ' (full)' : ''}`);
    }
    return bad;
  }
  function captionsSeen(list) { return [...new Set(list.filter((s) => s.g && s.g.caption).map((s) => norm(s.g.captionText)))]; }
  function scenesSeen(list) { const out = []; for (const s of list) if (s.g && (!out.length || out[out.length - 1] !== s.g.scene)) out.push(s.g.scene); return out; }
  function cardSeen(list, scene) { const s = list.filter((x) => x.g && x.g.scene === scene && x.g.covered && x.g.cardText).pop(); return s ? s.g.cardText : ''; }
  function programOrder(list) { const out = []; for (const s of list) { if (!s.active || s.active.permanent) continue; if (s.active.state !== 'Running') continue; const name = path.basename(s.active.path); if (out[out.length - 1] !== name) out.push(name); } return out; }
  // music while a clip with its own sound plays: never above the ducked level once the duck has settled
  function loudMusic(list, duck, settleMs) {
    const bad = [];
    let runKey = null, runStart = 0;
    for (const s of list) {
      const playing = s.active && !s.active.permanent && s.active.state === 'Running' && !s.active.muted && !['paused', 'held'].includes(s.phase);
      if (!playing) { runKey = null; continue; }
      if (s.active.key !== runKey) { runKey = s.active.key; runStart = s.t; }
      if (s.music && s.t - runStart > settleMs && s.music.vol > duck + 1) bad.push(`music ${s.music.vol} over "${s.active.title}" ${s.t - runStart} ms in`);
    }
    return bad;
  }
  // every vMix call on an input that is not the playout's own (cameras, the score overlay …)
  let logFrom = 0;
  function foreignCalls(allowed) {
    return emu.log.slice(logFrom).filter((l) => l.permanent && !(allowed || []).some((a) => a.fn === l.fn && a.key === l.key)).map((l) => `${l.fn} ${l.title}`);
  }
  function otherOverlays(list) { return list.filter((s) => s.ov[1] !== score.key || s.ov[2] !== lower.key).length; }

  // ---------------------------------------------------------------- what vMix would put on air (for the eyes)
  let shotN = 0;
  const shots = [];
  async function grab(label) {
    if (!SHOTS) return;
    const n = String(++shotN).padStart(2, '0');
    const ov = path.join(TMP, `ov-${n}.png`);
    fs.writeFileSync(ov, await gpage.screenshot({ omitBackground: true }));
    const a = activeInput();
    let bg;
    if (a && !a.permanent && a.type === 'Video') bg = ['-ss', (Math.max(0, Math.min(a.pos, a.dur - 80)) / 1000).toFixed(2), '-i', a.path];
    else if (a && a.key === cam.key) bg = ['-loop', '1', '-i', CAMERA_PNG];
    else if (a && a.key === slate.key) bg = ['-loop', '1', '-i', SLATE_PNG];
    else bg = ['-f', 'lavfi', '-i', 'color=c=black:s=1920x1080:d=1'];
    const out = path.join(SHOTS, `${n}-${label}.png`);
    try {
      execFileSync(FFMPEG, ['-v', 'error', '-y', ...bg, '-i', ov, '-filter_complex', '[0:v]scale=1920:1080,setsar=1[b];[b][1:v]overlay=0:0', '-frames:v', '1', out]);
      const small = path.join(TMP, `sm-${n}.jpg`);
      execFileSync(FFMPEG, ['-v', 'error', '-y', '-i', out, '-vf', 'scale=640:-2', '-q:v', '3', small]);
      shots.push({ file: out, small, label: `${n} · ${label.replace(/-/g, ' ')}`, program: a ? a.title : '(nothing)' });
    } catch (e) { console.log('   (could not compose ' + label + ': ' + e.message + ')'); }
  }
  // grabs each new look of the output once it has settled (cover in, caption up …)
  function director(prefix) {
    if (!SHOTS) return () => {};
    const seen = new Set();
    let live = true;
    (async () => {
      while (live) {
        const g = await gstate();
        if (g) {
          const full = g.covered && ['opening', 'sting', 'intro', 'ending', 'break'].includes(g.scene);
          const k = full ? g.scene : g.scene === 'clip' && g.caption ? 'clip:' + g.captionText.slice(0, 24) : g.scene === 'paused' ? 'paused' : null;
          if (k && !seen.has(k)) {
            seen.add(k);
            // a card once every line of it is in; a caption once it has slid in
            if (full && g.scene !== 'sting') await gpage.waitForFunction(() => { const c = document.querySelector('.card.on:not(.off)'); return !!c && [...c.querySelectorAll('.ln')].every((n) => getComputedStyle(n).opacity === '1'); }, null, { timeout: 1500, polling: 30 }).catch(() => {});
            else if (!full) await sleep(g.caption ? 700 : 200);
            const g2 = await gstate();
            if (g2 && g2.scene === g.scene && (!g.caption || g2.caption)) await grab(`${prefix}-${g.scene}${g.caption ? '-' + g.captionText.split('|')[0].replace(/[^A-Z]/gi, '').toLowerCase() : ''}`);
          }
        }
        await sleep(30);
      }
    })();
    return () => { live = false; };
  }

  // ---------------------------------------------------------------- the session for this match
  const session = (items, extra) => api('POST', '/session', Object.assign({ controllerId: 'W1', matchId: 'M1', site: SITE, breakType: 'DRINKS', match: MATCH, items: items.map((k) => C[k]) }, extra || {}));

  // ================================================================ A
  head('A · music OFF, clip audio ON, sting, opening + thank-you card (cases 1, 2, 3, 7, 8, 11, 12)');
  r = await session(['c1', 'c3', 'c2', 'c4']);
  ok('a playlist of four clips is kept by the playout, in the order given', r.status === 200 && r.json.session.items.map((x) => x.id).join() === [C.c1, C.c3, C.c2, C.c4].map((x) => x.id).join());
  r = await session(['c1', 'c2', 'c3', 'c4']);
  ok('reordered (clip 2 before clip 3): the new order is the one that plays', r.json.session.items.map((x) => x.id).join() === [C.c1, C.c2, C.c3, C.c4].map((x) => x.id).join());
  const media0 = Object.fromEntries(r.json.session.items.map((x) => [x.id, x.media.status]));
  eq('where each clip is: cut on this PC, or only on the website', media0, { [hex(1)]: 'local', [hex(2)]: 'cloud', [hex(3)]: 'local', [hex(4)]: 'local' });
  ok('nothing was sent to vMix by building the playlist', emu.log.filter((l) => l.fn !== 'AddInput' && l.fn !== 'SetInputName').length === 0 && clipInputs().length === 0, emu.log.map((l) => l.fn));
  await api('POST', '/prepare', {});
  await until(() => (status().session.items.find((x) => x.id === hex(2)) || {}).media.status === 'cached', 10000, 'c2 downloaded');
  ok('the website-only clip is downloaded ONCE to this PC before it is needed', siteDownloads.filter((x) => x === hex(2)).length === 1 && fs.existsSync(path.join(CLIPS, '_Highlights-Cache', hex(2) + '.mp4')));
  ok('the local clips were not downloaded at all', !siteDownloads.includes(hex(1)) && !siteDownloads.includes(hex(3)) && !siteDownloads.includes(hex(4)));
  r = await api('POST', '/settings', { graphics: { opening: true, clipGraphic: true, cornerTag: true, transition: 'sting', ending: 'card', headline: 'Match Highlights' }, audio: { music: false, clipAudio: true, clipVolume: 100 } });
  ok('graphics settings saved (headline in capitals)', r.json.settings.graphics.headline === 'MATCH HIGHLIGHTS' && r.json.settings.graphics.transition === 'sting');

  logFrom = emu.log.length;
  startSampling();
  let stopGrabs = director('A');
  const p1 = cmd('play');
  await sleep(30);
  const p2 = await cmd('play');
  ok('a second PLAY while the first is starting is refused (no second show)', p2.status === 409, p2.json && p2.json.error);
  r = await p1;
  ok('PLAY HIGHLIGHTS → on air', r.status === 200 && r.json.success, r.json && r.json.error);
  ok('…the graphics input is on overlay channel 4 only', emu.overlays[4] === gKey && emu.overlays[1] === score.key && emu.overlays[2] === lower.key);
  r = await cmd('play');
  ok('PLAY again while on air is refused', r.status === 409, r.json && r.json.error);
  await until(() => phase() === 'finished', 40000, 'show A finished');
  await sleep(400);
  stopGrabs();
  let S = await stopSampling();
  let bad = badFrames(S);
  ok('no black or frozen frame on air from the opening to the break card', bad.length === 0, bad.slice(0, 5));
  eq('the clips played in playlist order, each exactly once', programOrder(S), ['SIX_11.4_Virat-Kohli.mp4', hex(2) + '.mp4', 'WICKET_15.1_Shubman-Gill.mp4', 'CLIP_17.6_Hardik-Pandya.mp4']);
  const capsA = captionsSeen(S);
  for (const k of ['c1', 'c2', 'c3', 'c4']) ok(`caption for ${k}: "${CAPTION[k]}"`, capsA.includes(CAPTION[k]), capsA);
  ok('no caption ever showed anything but these four', capsA.every((c) => Object.values(CAPTION).includes(c)), capsA);
  const scA = scenesSeen(S);
  ok('the show: opening → clip → sting → clip → sting → clip → sting → clip → ending → break', scA.join(' ') === 'clear opening clip sting clip sting clip sting clip ending break', scA.join(' '));
  const op = cardSeen(S, 'opening').toUpperCase();
  ok('opening card: ALLSPORTSLIVE PRESENTS · MATCH HIGHLIGHTS · the teams · the tournament · the match', ['ALLSPORTS', 'PRESENTS', 'MATCH HIGHLIGHTS', 'MUMBAI STRIKERS', 'CHENNAI KINGS', 'ALLSPORTSLIVE PREMIER LEAGUE 2027', 'WANKHEDE STADIUM'].every((w) => op.includes(w)), op);
  const en = cardSeen(S, 'ending').toUpperCase();
  ok('ending card: THANK YOU FOR WATCHING · ALLSPORTSLIVE · MATCH HIGHLIGHTS', ['THANK YOU FOR WATCHING', 'ALLSPORTS', 'MATCH HIGHLIGHTS'].every((w) => en.includes(w)), en);
  const br = cardSeen(S, 'break').toUpperCase();
  ok('break card: DRINKS BREAK · both teams with the scorer\'s figures · the target', ['DRINKS BREAK', 'MUMBAI STRIKERS', '186/5', 'CHENNAI KINGS', '92/3', 'NEED 95 RUNS TO WIN'].every((w) => br.includes(w)), br);
  ok('no music input was added (music OFF)', emu.calls('AddInput').every((l) => !/^AudioFile\|/.test(l.q.Value)) && !S.some((s) => s.music));
  const audioA = emu.log.slice(logFrom).filter((l) => ['AudioAutoOn', 'AudioAutoOff', 'AudioOff', 'SetVolume'].includes(l.fn) && !l.permanent);
  ok('every clip plays with its own sound at the clip volume (AudioAutoOn + SetVolume 100)', audioA.filter((l) => l.fn === 'AudioAutoOn').length === 4 && audioA.filter((l) => l.fn === 'SetVolume' && l.q.Value === '100').length === 4 && !audioA.some((l) => l.fn === 'AudioOff'), audioA.map((l) => l.fn + ' ' + (l.q.Value || '')));
  ok('at most three clips were in vMix at any moment (previous, current, next)', Math.max(...S.map((s) => s.clips)) <= 3, Math.max(...S.map((s) => s.clips)));
  ok('no clip was added to vMix twice', emu.dupAdds.length === 0, emu.dupAdds);
  ok('the score overlay (1) and the sponsor lower third (2) stayed on their channels the whole time', otherOverlays(S) === 0);
  ok('the finished show keeps the break card on air, the last clip paused behind it', status().graphics.scene === 'break' && activeInput().state === 'Paused' && S[S.length - 1].g.covered);
  ok('the playout never touched Camera 1, the score overlay or the break slate', foreignCalls().length === 0, foreignCalls());

  head('A · RETURN TO LIVE BROADCAST (case 12)');
  startSampling();
  r = await cmd('return-live');
  S = await stopSampling();
  ok('RETURN TO LIVE → Program is Camera 1 again', r.status === 200 && emu.active === cam.key, r.json && r.json.error);
  ok('…the graphics clear and the graphics input leaves overlay 4 (it was free before)', status().graphics.scene === 'clear' && !emu.overlays[4]);
  ok('…every temporary input is gone from vMix', clipInputs().length === 0 && musicInputs().length === 0, clipInputs().map((i) => i.title));
  ok('…the preview bus is back on what it showed before (the break slate)', emu.preview === slate.key);
  ok('…the score overlay and the lower third are untouched', emu.overlays[1] === score.key && emu.overlays[2] === lower.key);
  ok('…the cut to live happened under the break card (no frozen frame on the way out)', badFrames(S).length === 0, badFrames(S));
  eq('the playout is idle', [phase(), status().playout.onAir], ['idle', false]);
  ok('Camera 1 was only cut to — nothing else sent to it', foreignCalls([{ fn: 'CutDirect', key: cam.key }, { fn: 'PreviewInput', key: slate.key }]).length === 0, foreignCalls());
  r = await cmd('return-live');
  ok('RETURN TO LIVE when already live does nothing', r.status === 200 && r.json.ignored === true);

  // ================================================================ B
  head('B · music ON, next-highlight cards, PAUSE / RESUME / REPLAY / NEXT / PREVIOUS / SKIP / STOP (cases 4, 5, 9, 10, 11)');
  r = await api('POST', '/music/upload?name=bed.mp3&title=Stadium%20Bed', fs.readFileSync(MUSIC));
  ok('a track without the licence confirmation is refused', r.status === 400 && /licen/i.test(r.json.error), r.json);
  r = await api('POST', '/music/upload?name=notes.mp3&licence=confirmed', crypto.randomBytes(40000));
  ok('a file that is not audio is refused', r.status === 400, r.json);
  r = await api('POST', '/music/upload?name=bed.mp3&title=Stadium%20Bed&note=Artlist%20licence%20AL-1234&licence=confirmed', fs.readFileSync(MUSIC));
  ok('a licensed track is added to the music library on this PC', r.status === 200 && r.json.track.licensed === true && r.json.track.durationSec === 30, r.json);
  const track1 = r.json.track.id;
  r = await api('POST', '/music/upload?name=bed2.mp3&title=Second%20Bed&licence=confirmed', fs.readFileSync(MUSIC));
  const track2 = r.json.track.id;
  r = await api('GET', '/music');
  ok('the library lists both, with their licence', r.json.tracks.length === 2 && r.json.tracks.every((t) => t.licensed));
  r = await api('POST', '/settings', { audio: { music: true, musicTrackId: track1, musicVolume: 80, fadeInSec: 1, fadeOutSec: 1, clipAudio: true }, graphics: { transition: 'intro', opening: true, ending: 'card' } });
  ok('music ON with a chosen track', r.json.settings.audio.music === true && r.json.settings.audio.musicTrackId === track1);
  r = await session(['c1', 'c2', 'c3', 'c4', 'c5']);
  await api('POST', '/prepare', {});
  await until(() => (status().session.items.find((x) => x.id === hex(5)) || {}).media.status === 'cached', 10000, 'c5 downloaded');
  ok('clip 2 is not downloaded again for the second show', siteDownloads.filter((x) => x === hex(2)).length === 1);

  logFrom = emu.log.length;
  startSampling();
  stopGrabs = director('B');
  r = await cmd('play');
  ok('PLAY → on air with music', r.status === 200 && status().playout.music && status().playout.music.trackId === track1, r.json && r.json.error);
  const mIn = musicInputs();
  ok('ONE music input in vMix, looping, its sound on', mIn.length === 1 && mIn[0].loop === true && mIn[0].muted === false && mIn[0].state === 'Running', mIn.map((i) => ({ t: i.title, loop: i.loop, m: i.muted, s: i.state })));
  const mKey = mIn[0].key;
  await until(() => curId() === hex(1) && phase() === 'playing', 8000, 'c1 playing');
  await sleep(900);
  ok('under clip 1 (its own sound on) the music sits at 45% of 80 → 36', emu.volumeOf(emu.input(mKey)) === 36, emu.volumeOf(emu.input(mKey)));
  r = await cmd('pause');
  const posPaused = emu.input(inputOf(hex(1)).key).pos;
  ok('PAUSE → clip 1 paused in vMix, the playout says paused', r.status === 200 && phase() === 'paused' && inputOf(hex(1)).state === 'Paused', phase());
  await sleep(700);
  ok('…the clip stays where it was', Math.abs(inputOf(hex(1)).pos - posPaused) < 5);
  ok('…the music faded out and paused with it', emu.volumeOf(emu.input(mKey)) === 0 && emu.input(mKey).state === 'Paused', [emu.volumeOf(emu.input(mKey)), emu.input(mKey).state]);
  let g = await gstate();
  ok('…the caption is off the paused picture, the corner tag stays', g.scene === 'paused' && !g.caption && g.tag, g);
  r = await cmd('resume');
  await sleep(120);
  ok('RESUME → clip 1 plays on from where it paused', r.status === 200 && phase() === 'playing' && inputOf(hex(1)).state === 'Running' && inputOf(hex(1)).pos >= posPaused && inputOf(hex(1)).pos < posPaused + 400, [posPaused, inputOf(hex(1)).pos]);
  await sleep(700);
  ok('…the music comes back, ducked (36)', emu.input(mKey).state === 'Running' && emu.volumeOf(emu.input(mKey)) === 36, emu.volumeOf(emu.input(mKey)));
  const posBefore = inputOf(hex(1)).pos;
  r = await cmd('replay');
  ok('REPLAY CURRENT → clip 1 from the start again (under a sting)', r.status === 200 && curId() === hex(1) && inputOf(hex(1)).pos < 500 && posBefore > 600, [posBefore, inputOf(hex(1)).pos]);
  r = await cmd('next');
  ok('NEXT → clip 2 (after the next-highlight card)', r.status === 200 && curId() === hex(2) && emu.active === inputOf(hex(2)).key && inputOf(hex(2)).state === 'Running');
  r = await api('POST', '/settings', { audio: { musicVolume: 50 } });
  await sleep(500);
  ok('music volume changed on air: 50 → 23 under the clip (45%)', emu.volumeOf(emu.input(mKey)) === 23, emu.volumeOf(emu.input(mKey)));
  r = await api('POST', '/settings', { audio: { musicTrackId: track2 } });
  ok('the track cannot change while it plays (one track per playlist)', r.status === 409, r.json);
  r = await cmd('previous');
  ok('PREVIOUS → back to clip 1', r.status === 200 && curId() === hex(1) && emu.active === inputOf(hex(1)).key);
  const stingsBefore = scenesSeen(samples).filter((x) => x === 'sting' || x === 'intro').length;
  r = await cmd('skip');
  await sleep(150);
  const stingsAfter = scenesSeen(samples).filter((x) => x === 'sting' || x === 'intro').length;
  ok('SKIP → clip 2 at once, a straight cut (no card)', r.status === 200 && curId() === hex(2) && emu.active === inputOf(hex(2)).key && stingsAfter === stingsBefore, [stingsBefore, stingsAfter]);
  const rn = await Promise.all([cmd('next'), cmd('next')]);
  ok('two NEXT at once move one clip, not two', rn.filter((x) => x.json && x.json.ignored).length === 1 && curId() === hex(3), rn.map((x) => x.json && (x.json.message || x.json.error)).concat(curId()));
  // the page sends the clip the operator was looking at: if the playout moved
  // on by itself meanwhile (the clip ended as NEXT was pressed), no extra skip
  r = await cmd('next', { at: 1 });
  ok('a NEXT for clip 2 that arrives once clip 3 is already on → ignored, clip 3 is not skipped', r.status === 200 && r.json.ignored === true && /Already on clip 3/.test(r.json.message) && curId() === hex(3), r.json);
  r = await cmd('replay', { at: 1 });
  ok('…REPLAY for clip 2 in the same moment replays clip 2 (the one the operator saw)', r.status === 200 && curId() === hex(2) && emu.active === inputOf(hex(2)).key && inputOf(hex(2)).state === 'Running', [r.json && r.json.message, curId()]);
  r = await cmd('next', { at: 1 });
  ok('…and NEXT from it goes on to clip 3', r.status === 200 && !r.json.ignored && curId() === hex(3), r.json);
  await sleep(800);
  // STOP with a NEXT right behind it, in the same moment (the NEXT gets in the
  // queue before the STOP has begun): it waits its turn, then does nothing
  const stopP = eng().command('stop', { controllerId: 'W1', matchId: 'M1' });
  const queuedNext = eng().command('next', { controllerId: 'W1', matchId: 'M1' });
  await sleep(20);
  const phaseDuringStop = phase();
  const lateNext = await cmd('next'); // …and one pressed while the STOP runs
  const rStop = await stopP;
  const rNext = await queuedNext;
  ok('STOP midway → the match-break card is on air', rStop.ok && phase() === 'stopped' && status().graphics.scene === 'break', rStop.error);
  ok('…the playout says "ending" while it stops, never "playing"', phaseDuringStop === 'ending', phaseDuringStop);
  ok('…a NEXT queued right behind the STOP does not bring the show back', rNext.ignored === true && phase() === 'stopped' && status().graphics.scene === 'break' && curId() === hex(3), rNext);
  ok('…nor one pressed while the STOP runs', (lateNext.status === 409 || (lateNext.json && lateNext.json.ignored === true)) && phase() === 'stopped', lateNext.json);
  g = await gstate();
  ok('…fully covering the picture', g.covered === true && g.scene === 'break');
  ok('…clip 3 paused behind it', inputOf(hex(3)).state === 'Paused');
  ok('…the music faded out and its input left vMix', musicInputs().length === 0 && emu.volumes.filter((v) => v.key === mKey).pop().level === 0);
  r = await cmd('stop');
  ok('STOP again does nothing', r.status === 200 && r.json.ignored === true);
  r = await cmd('return-break');
  ok('RETURN TO MATCH BREAK GRAPHICS → the break card stays, Program is cut to the live camera under it', r.status === 200 && phase() === 'break' && emu.active === cam.key && status().graphics.scene === 'break' && emu.overlays[4] === gKey, [phase(), emu.active === cam.key]);
  ok('…the clips leave vMix', clipInputs().length === 0);
  r = await cmd('return-live');
  stopGrabs();
  S = await stopSampling();
  ok('RETURN TO LIVE from the break card → clear, live camera on air, overlay 4 free', r.status === 200 && phase() === 'idle' && status().graphics.scene === 'clear' && !emu.overlays[4] && emu.active === cam.key);
  bad = badFrames(S);
  ok('no black or frozen frame through all of it (PAUSE aside)', bad.length === 0, bad.slice(0, 5));
  const loud = loudMusic(S, 36, 900);
  ok('the music never played above its ducked level over the clips\' sound', loud.length === 0, loud.slice(0, 4));
  ok('the music ran continuously across clips (paused only by PAUSE)', S.filter((s) => s.music && s.phase === 'playing' && s.music.state !== 'Running').length === 0);
  ok('only one music input was ever added', emu.calls('AddInput').slice(0).filter((l) => /^AudioFile\|/.test(l.q.Value)).length === 1);
  ok('the playout touched no input of its own show but the clips, the music and its graphics', foreignCalls([{ fn: 'CutDirect', key: cam.key }, { fn: 'PreviewInput', key: slate.key }]).length === 0, foreignCalls());
  ok('the score overlay and lower third stayed', otherOverlays(S) === 0);

  // STOP / RETURN TO LIVE pressed while PLAY is still on its way (before
  // anything is on air): the PLAY is called off, nothing goes on air
  for (const stopper of ['return-live', 'stop']) {
    const logC = emu.log.length;
    const pPlay = eng().command('play', { controllerId: 'W1', matchId: 'M1' });
    const pStop = eng().command(stopper, { controllerId: 'W1', matchId: 'M1' });
    const [rp, rs] = await Promise.all([pPlay, pStop]);
    await sleep(300);
    ok(`${stopper.toUpperCase()} pressed right after PLAY → the PLAY is called off, nothing goes on air`, rp.ok && rp.ignored === true && rs.ok && !status().playout.onAir && phase() === 'idle' && !emu.overlays[4] && emu.active === cam.key && status().graphics.scene === 'clear', [rp.message, rs.message || rs.error, phase()]);
    ok('…vMix was not touched at all', emu.log.slice(logC).length === 0, emu.log.slice(logC).map((l) => l.fn));
  }

  // ================================================================ C
  head('C · clip audio OFF, music ON at full level, fades, no opening, straight to the operator\'s break input (cases 6, 11)');
  r = await api('POST', '/settings', { audio: { clipAudio: false, music: true, musicTrackId: track2, musicVolume: 70, fadeInSec: 0.5, fadeOutSec: 0.5 }, graphics: { opening: false, transition: 'fade', ending: 'break' } });
  ok('the track can change once the highlights are off air', r.status === 200 && r.json.settings.audio.musicTrackId === track2);
  r = await api('POST', '/vmix/settings', { breakSource: 'input', breakInputKey: slate.key });
  ok('match-break graphics: the operator\'s own vMix input', r.json.settings.breakSource === 'input' && r.json.settings.breakInputKey === slate.key);
  await session(['c3', 'c1', 'c4']);
  logFrom = emu.log.length;
  startSampling();
  stopGrabs = director('C');
  r = await cmd('play');
  ok('PLAY (no opening) → on air', r.status === 200, r.json && r.json.error);
  await until(() => phase() === 'finished', 30000, 'show C finished');
  await sleep(300);
  stopGrabs();
  S = await stopSampling();
  const audioC = emu.log.slice(logFrom).filter((l) => !l.permanent && ['AudioAutoOn', 'AudioAutoOff', 'AudioOff', 'AudioOn'].includes(l.fn) && l.type === 'Video');
  ok('clip audio OFF: every clip muted in vMix (AudioAutoOff + AudioOff), none turned on', audioC.filter((l) => l.fn === 'AudioOff').length === 3 && audioC.filter((l) => l.fn === 'AudioAutoOff').length === 3 && !audioC.some((l) => l.fn === 'AudioOn' || l.fn === 'AudioAutoOn'), audioC.map((l) => l.fn));
  const underClips = S.filter((s) => s.music && s.active && !s.active.permanent && s.active.state === 'Running' && s.t - S[0].t > 1500);
  ok('with the clips muted the music plays at its own level (70), not ducked', underClips.length > 10 && underClips.every((s) => s.music.vol === 70), [...new Set(underClips.map((s) => s.music.vol))]);
  ok('between clips: vMix fades (no cards)', emu.log.slice(logFrom).filter((l) => l.fn === 'Fade' && !l.permanent).length === 3 && !scenesSeen(S).includes('sting') && !scenesSeen(S).includes('intro'), scenesSeen(S));
  eq('the clips played in playlist order', programOrder(S), ['WICKET_15.1_Shubman-Gill.mp4', 'SIX_11.4_Virat-Kohli.mp4', 'CLIP_17.6_Hardik-Pandya.mp4']);
  ok('at the end: straight to the operator\'s break slate (a vMix fade), no thank-you card', emu.active === slate.key && !scenesSeen(S).includes('ending') && status().graphics.scene === 'clear');
  ok('…the music faded out and left vMix', musicInputs().length === 0);
  bad = badFrames(S);
  ok('no black or frozen frame', bad.length === 0, bad.slice(0, 5));
  r = await cmd('return-live');
  ok('RETURN TO LIVE from the break slate → a fade to Camera 1, everything cleaned up', r.status === 200 && emu.active === cam.key && clipInputs().length === 0 && !emu.overlays[4] && phase() === 'idle');
  ok('the break slate and camera were only cut/faded to', foreignCalls([{ fn: 'Fade', key: slate.key }, { fn: 'Fade', key: cam.key }, { fn: 'CutDirect', key: slate.key }, { fn: 'CutDirect', key: cam.key }, { fn: 'PreviewInput', key: slate.key }]).length === 0, foreignCalls());
  await api('POST', '/vmix/settings', { breakSource: 'card', breakInputKey: '' });

  // ================================================================ D
  head('D · missing clips, bad downloads, a file vMix cannot play (case 13)');
  await api('POST', '/settings', { audio: { clipAudio: true, music: false }, graphics: { opening: true, transition: 'sting', ending: 'card' } });
  r = await session(['bad1', 'c1', 'bad2', 'bad3', 'bad4', 'c4', 'bad5']);
  ok('a playlist with broken clips is accepted (each is checked on its own)', r.status === 200 && r.json.session.items.length === 7);
  await api('POST', '/prepare', {});
  await until(() => { const m = Object.fromEntries(status().session.items.map((x) => [x.id, x.media.status])); return m[hex(11)] === 'missing' && m[hex(12)] === 'missing' && m[hex(13)] === 'processing'; }, 15000, 'bad downloads settled');
  const mD = Object.fromEntries(status().session.items.map((x) => [x.id, x.media.status + (x.media.error ? ' — ' + x.media.error : '')]));
  ok('the operator sees why: gone from the website / not a playable video / still processing / not a clip', /missing — This clip is not on the website/.test(mD[hex(11)]) && /missing — The downloaded file is not a playable video/.test(mD[hex(12)]) && /processing/.test(mD[hex(13)]) && /missing/.test(mD['not-a-clip-id']), mD);
  ok('the corrupt download left nothing behind in the cache', !fs.existsSync(path.join(CLIPS, '_Highlights-Cache', hex(12) + '.mp4')) && !fs.existsSync(path.join(CLIPS, '_Highlights-Cache', hex(12) + '.mp4.part')));
  logFrom = emu.log.length;
  startSampling();
  stopGrabs = director('D');
  r = await cmd('play');
  ok('PLAY with a broken first clip still goes on air', r.status === 200, r.json && r.json.error);
  await until(() => phase() === 'finished', 40000, 'show D finished');
  await sleep(400);
  stopGrabs();
  S = await stopSampling();
  eq('only the two good clips played, in order', programOrder(S), ['SIX_11.4_Virat-Kohli.mp4', 'CLIP_17.6_Hardik-Pandya.mp4']);
  const errs = status().playout.errors.map((e) => e.text).join(' | ');
  ok('each broken clip is named in the errors and was skipped', [1, 3, 4, 5, 7].every((n) => new RegExp(`Clip ${n} (skipped|will be skipped)`).test(errs)), errs);
  ok('the file vMix could not load does not stay behind in vMix', !emu.inputs().some((i) => i.path === F.bad4));
  bad = badFrames(S);
  ok('no black or frozen frame while broken clips were passed over', bad.length === 0, bad.slice(0, 5));
  ok('the show still ended properly (thank-you card, then the break card)', scenesSeen(S).slice(-2).join(' ') === 'ending break', scenesSeen(S));
  // a broken clip is never announced: every player named on a card is one whose clip then played
  const namedD = [...new Set(S.filter((x) => x.g && x.g.covered && ['intro', 'sting'].includes(x.g.scene) && x.g.cardText).map((x) => x.g.cardText))];
  ok('no card ever named a player whose clip did not play (Tim David\'s file is broken)', namedD.every((t) => !/TIM DAVID/i.test(t)), namedD);
  await cmd('return-live');
  ok('back to live, nothing left in vMix', emu.active === cam.key && clipInputs().length === 0 && !emu.overlays[4]);

  // ================================================================ E
  head('E · vMix drops off the network and comes back (case 14)');
  await session(['c1', 'c4', 'c3']);
  await emu.down();
  r = await cmd('play');
  ok('PLAY while vMix cannot be reached is refused with the reason', r.status === 503 && /not connected/i.test(r.json.error), r.json);
  await emu.up();
  await until(() => status().vmix.connected, 4000, 'vMix back');
  startSampling();
  r = await cmd('play');
  ok('PLAY once vMix answers', r.status === 200, r.json && r.json.error);
  await until(() => curId() === hex(1) && phase() === 'playing', 8000, 'c1 playing');
  await sleep(500);
  await emu.down();
  const downAt = Date.now();
  await until(() => phase() === 'held', 4000, 'held after vMix lost');
  ok('vMix silent → the playout holds and says why (nothing is sent meanwhile)', /vMix stopped answering/.test(status().playout.message) && status().vmix.connected === false, status().playout.message);
  ok('…within a moment of the drop', Date.now() - downAt < TIMING.heldAfterMs + 900, Date.now() - downAt);
  await sleep(300);
  await emu.up();
  await until(() => phase() === 'playing', 3000, 'playing again');
  ok('vMix back while clip 1 still plays → the show carries on by itself', curId() === hex(1) && inputOf(hex(1)).state === 'Running', status().playout.errors[0]);
  await until(() => curId() === hex(4) && phase() === 'playing', 8000, 'c4 playing');
  await sleep(400);
  await emu.down();
  await until(() => phase() === 'held', 4000, 'held again');
  await sleep(3400); // clip 4 runs out inside vMix meanwhile
  ok('(clip 4 ran to its end inside vMix while it could not be reached)', inputOf(hex(4)).state === 'Completed');
  const upAt = Date.now();
  await emu.up();
  await until(() => curId() === hex(3) && emu.active === inputOf(hex(3)).key && inputOf(hex(3)).state === 'Running', 5000, 'c3 on air after reconnect');
  const recover = Date.now() - upAt;
  ok('vMix back after the clip ended → straight on with the next clip', /clip had finished/.test(status().playout.errors.map((e) => e.text).join(' ')), status().playout.errors.slice(0, 2));
  ok(`…the held last frame was replaced within ${recover} ms of vMix answering`, recover < 2500, recover);
  await cmd('stop');
  await cmd('return-live');
  S = await stopSampling();
  const outage = S.filter((s) => s.phase === 'held').length;
  // the frozen frame vMix held while it could not be reached stays until the cut above
  bad = badFrames(S.filter((s) => !(s.t >= upAt && s.t <= upAt + recover + 60)));
  ok('apart from the outage itself, no black or frozen frame', bad.length === 0 && outage > 0, bad.slice(0, 5));
  ok('back to live, nothing left in vMix', emu.active === cam.key && clipInputs().length === 0 && !emu.overlays[4]);

  // vMix drops the moment it has taken the AddInput for the next clip (the
  // input appears in vMix, the helper never sees it): that input is used once
  // vMix answers again, never added a second time, never called broken
  await session(['c1', 'c3']);
  const dup0 = emu.dupAdds.length;
  let dropAt = 0;
  emu.after('AddInput', (q) => q.get('Value') === 'Video|' + F.c3, () => { dropAt = Date.now(); emu.down(); });
  r = await cmd('play');
  await until(() => dropAt > 0, 9000, 'vMix lost just after the AddInput of clip 3');
  await sleep(TIMING.addTimeoutMs + 700); // longer than the helper waits for a new input
  const c3item = () => status().session.items.find((x) => x.id === hex(3)) || {};
  ok('vMix lost while it loaded the next clip → that clip is not called broken', !c3item().failed, c3item().failed);
  await emu.up();
  await until(() => curId() === hex(3) && inputOf(hex(3)) && emu.active === inputOf(hex(3)).key && inputOf(hex(3)).state === 'Running', 9000, 'c3 on air after the drop');
  ok('…it plays once vMix answers, from the input vMix made before the drop (no second AddInput)', emu.dupAdds.length === dup0 && clipInputs().filter((i) => i.path === F.c3).length === 1, emu.dupAdds.slice(dup0));
  ok('…renamed as a highlights input, so it is cleaned up with the show', /^ASL HL 02 /.test(inputOf(hex(3)).title), inputOf(hex(3)).title);
  await cmd('stop');
  await cmd('return-live');
  ok('…and nothing is left in vMix after RETURN TO LIVE', emu.active === cam.key && clipInputs().length === 0 && !emu.overlays[4], clipInputs().map((i) => i.title));

  // ================================================================ F
  head('F · one show at a time: two windows, two matches, double clicks, other websites');
  await session(['c1', 'c4']);
  r = await cmd('play');
  await until(() => phase() === 'playing', 8000, 'F playing');
  r = await api('POST', '/command', { cmd: 'play', controllerId: 'W2', matchId: 'M1' });
  ok('PLAY from a second Match Break window is refused', r.status === 409, r.json && r.json.error);
  r = await api('POST', '/session', { controllerId: 'W2', matchId: 'M1', items: [C.c3] });
  ok('…and it cannot change the playlist that is on air', r.status === 409 && r.json.code === 'OTHER_WINDOW');
  r = await api('POST', '/session', { controllerId: 'W9', matchId: 'M2', items: [C.c3] });
  ok('another match cannot take over the helper while these highlights are on air', r.status === 409 && r.json.code === 'OTHER_MATCH');
  r = await api('POST', '/command', { cmd: 'stop', controllerId: 'W9', matchId: 'M2' });
  ok('…nor press STOP on them', r.status === 409 && r.json.code === 'OTHER_MATCH');
  r = await session(['c4']);
  ok('the clip on air cannot be removed from the playlist while it plays', r.status === 409 && curId() === hex(1));
  r = await session(['c1', 'c4', 'c1']);
  ok('a clip cannot be in the playlist twice', r.status === 400);
  r = await session(['c1', 'c3', 'c4']);
  ok('a clip can be added to the playlist while the show is on air', r.status === 200 && r.json.session.items.length === 3);
  r = await api('POST', '/vmix/settings', { overlayChannel: 3 });
  ok('the overlay channel cannot move under the show', r.json.settings.overlayChannel === 4);
  r = await api('POST', '/command', { cmd: 'stop', controllerId: 'W1', matchId: 'M1' }, { Origin: 'https://evil.example' });
  ok('a page on another website cannot drive vMix through the helper', r.status === 403 && r.json.code === 'WRONG_SITE' && phase() === 'playing');
  r = await api('POST', '/command', { cmd: 'stop' }, { Origin: 'null' });
  ok('…nor a sandboxed frame or a file (Origin: null)', r.status === 403);
  r = await api('POST', '/command', { cmd: 'pause' }, { Origin: SITE.replace('127.0.0.1', 'localhost') });
  ok('a page of this website / this PC can', r.status === 200 && phase() === 'paused');
  await cmd('stop');
  r = await api('POST', '/command', { cmd: 'return-live', controllerId: 'W9', matchId: 'M2' });
  ok('…but RETURN TO LIVE works from another match\'s page (the way out is never locked): the show ends', r.status === 200 && !status().playout.onAir && phase() === 'idle' && !emu.overlays[4], r.json && (r.json.message || r.json.error));
  r = await api('POST', '/vmix/settings', { overlayChannel: 2 });
  r = await session(['c1']);
  const logN = emu.log.length;
  r = await cmd('play');
  ok('PLAY when the chosen overlay channel is busy (the sponsor lower third) is refused', r.status === 409 && r.json.code === 'OVERLAY_BUSY', r.json);
  ok('…and nothing at all was changed in vMix', emu.log.length === logN && emu.active === cam.key && emu.overlays[2] === lower.key && phase() === 'idle', emu.log.slice(logN).map((l) => l.fn));
  await api('POST', '/vmix/settings', { overlayChannel: 4 });

  // vMix not showing the graphics page (a wrong address, a build without it): nothing goes on air
  // over vMix's own error page — PLAY waits a moment for the page, then says what to do
  await gpage.goto('about:blank');
  await until(() => !status().graphics.pageConnected, 5000, 'graphics page gone');
  ok('status: this build has the graphics page, and vMix is not showing it right now', status().graphics.pageInBuild === true && status().graphics.pageConnected === false, status().graphics);
  const logG = emu.log.length, tG = Date.now();
  r = await cmd('play');
  ok('PLAY while vMix is not showing the graphics page is refused, after a moment\'s wait for it', r.status === 409 && r.json.code === 'GRAPHICS_PAGE_NOT_SHOWING' && /Reload/.test(r.json.error) && Date.now() - tG >= eng()._test.T.pageWaitMs - 150, r.json);
  ok('…and nothing at all was changed in vMix (no overlay, Program untouched)', emu.log.length === logG && emu.active === cam.key && !emu.overlays[4] && phase() === 'idle', emu.log.slice(logG).map((l) => l.fn));
  const waiting = cmd('play');
  await sleep(400);
  const tS = Date.now();
  await cmd('stop');
  r = await waiting;
  ok('…STOP during that wait ends it at once — still nothing on air', Date.now() - tS < 1500 && r.status === 200 && r.json.ignored === true && !status().playout.onAir && emu.log.length === logG, [Date.now() - tS, r.json && (r.json.message || r.json.error)]);
  const coming = cmd('play');
  await sleep(600);
  await gpage.goto(gUrl);
  r = await coming;
  ok('…the page back within that moment (vMix reloading it, a Clipper Helper restart): PLAY carries on and goes on air', r.status === 200 && status().playout.onAir === true && emu.overlays[4] === gKey, r.json && (r.json.message || r.json.error));
  await cmd('stop');
  await cmd('return-live');
  // RETURN TO LIVE with no live input chosen and none noted at PLAY (a show restored from disk):
  // Program already shows the operator's own camera, so that is the live picture — no error
  r = await cmd('return-break');   // the break card, over the live camera
  ok('(the break card is on air over the camera)', r.status === 200 && emu.active === cam.key && emu.overlays[4] === gKey, r.json && (r.json.message || r.json.error));
  eng()._test.play.pre = null;
  const logL = emu.log.length;
  r = await cmd('return-live');
  ok('RETURN TO LIVE with no live input chosen: the camera already on Program is kept — no "which input?" error', r.status === 200 && emu.active === cam.key && !status().playout.onAir && !emu.overlays[4], [r.json && (r.json.message || r.json.error), emu.log.slice(logL).map((l) => l.fn)]);
  // …and with no live picture known at all (vMix put the graphics input itself on Program): it
  // never gets stuck — the highlights leave, Program is left as it is, and the operator is told
  r = await cmd('return-break');
  emu.active = gKey;
  eng()._test.play.pre = null;
  r = await cmd('return-live');
  ok('RETURN TO LIVE with no live picture anywhere: still ends the show (graphics off, mode free), says to pick the live input', r.status === 200 && r.json.warning === true && /Live camera input/.test(r.json.message) && !status().playout.onAir && !emu.overlays[4] && phase() === 'idle', r.json);
  emu.active = cam.key;

  // ================================================================ G
  head('G · the Clipper Helper restarts mid-show');
  await api('POST', '/settings', { audio: { music: true, musicTrackId: track1, musicVolume: 60, clipAudio: true } });
  await session(['c1', 'c4', 'c3']);
  startSampling();
  r = await cmd('play');
  await until(() => curId() === hex(1) && phase() === 'playing', 8000, 'G c1 playing');
  await sleep(500);
  await eng().shutdown();
  current = make();
  ok('after a restart the playout comes back HELD (never resumes by itself)', phase() === 'held' && /restarted/.test(status().playout.message), status().playout.message);
  await until(() => status().graphics.pageConnected, 5000, 'graphics page reconnected');
  ok('the graphics page reconnects by itself', true);
  await sleep(3400); // clip 1 ends meanwhile
  r = await cmd('resume');
  ok('RESUME → on with the next clip', r.status === 200 && curId() === hex(4) && emu.active === inputOf(hex(4)).key && inputOf(hex(4)).state === 'Running', r.json && (r.json.message || r.json.error));
  await cmd('stop');
  r = await cmd('return-live');
  S = await stopSampling();
  ok('RETURN TO LIVE after the restart still removes the inputs the first run added (clips and music)', r.status === 200 && clipInputs().length === 0 && musicInputs().length === 0 && emu.active === cam.key && !emu.overlays[4], emu.inputs().filter((i) => !i.permanent).map((i) => i.title));
  ok('the graphics input stays in vMix for next time (and nothing else of the show)', emu.inputs().filter((i) => !i.permanent).map((i) => i.key).join() === gKey);

  // ================================================================ the build
  head('a Clipper Helper build that left the graphics page out');
  {
    // this very engine, loaded from a folder without the page and its font (as a build that left them out)
    const dir = path.join(TMP, 'build-without-page'), exeDir = path.join(TMP, 'exe-folder');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(exeDir, { recursive: true });
    for (const f of ['breakHighlights.js', 'vmixClient.js', 'break-labels.js']) fs.copyFileSync(path.join(ROOT, 'clipper-helper', f), path.join(dir, f));
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
    fs.writeFileSync(path.join(exeDir, 'highlights-settings.json'), JSON.stringify({ vmix: { host: '127.0.0.1', port: 9 } }));   // (no vMix: it only reads)
    const e2 = require(path.join(dir, 'breakHighlights.js')).createBreakHighlights({ baseDir: exeDir, getClipsDir: () => CLIPS, websiteOrigin: () => SITE, ffmpegPath: FFMPEG, port: 0, version: '5.2', findLocalClip: () => null, log: () => {} });
    const app2 = express();
    app2.use('/highlights', e2.router);
    const srv2 = await listen(app2);
    const get = (u) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: srv2.address().port, path: '/highlights' + u }, (res) => {
      const b = []; res.on('data', (c) => b.push(c)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(b) }));
    }).on('error', reject));
    let g = await get('/graphics'), f = await get('/fonts/BigShoulders-Bold.ttf');
    ok('the page left out of a build: /graphics says what to do (not a blank page), the font is a 404', g.status === 500 && /next to ClipperHelper\.exe/.test(g.body.toString()) && f.status === 404, [g.status, f.status]);
    ok('…and the status tells the operator page so', e2.status().graphics.pageInBuild === false);
    const PAGE = path.join(ROOT, 'clipper-helper', 'break-graphics.html');
    fs.copyFileSync(PAGE, path.join(exeDir, 'break-graphics.html'));
    fs.copyFileSync(FONT, path.join(exeDir, 'break-font-BigShoulders-Bold.ttf'));
    g = await get('/graphics'); f = await get('/fonts/BigShoulders-Bold.ttf');
    ok('…a copy put next to ClipperHelper.exe is served at once (page and font)', g.status === 200 && g.body.equals(fs.readFileSync(PAGE)) && f.status === 200 && f.body.length === fs.statSync(FONT).size && e2.status().graphics.pageInBuild === true, [g.status, f.status]);
    const src = fs.readFileSync(path.join(ROOT, 'clipper-helper', 'breakHighlights.js'), 'utf8');
    ok('the build itself carries both: they are read as path.join(__dirname, \'<name>\'), the form pkg bundles', ['break-graphics.html', 'break-font-BigShoulders-Bold.ttf'].every((n) => src.includes(`path.join(__dirname, '${n}')`)));
    await e2.shutdown();
    srv2.close();
  }

  // ================================================================ end
  head('the graphics page itself');
  ok('no script error on the graphics page through all the shows', pageErrors.length === 0, pageErrors);
  ok('the helper never logged a crash', !helperLog.some((l) => /TypeError|ReferenceError|Cannot read/.test(l)), helperLog.filter((l) => /TypeError|ReferenceError|Cannot read/.test(l)));

  if (SHOTS && shots.length) {
    const sheet = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const cells = shots.map((s) => `<figure><img src="data:image/jpeg;base64,${fs.readFileSync(s.small).toString('base64')}"><figcaption><b>${s.label}</b><span>vMix Program: ${s.program.replace(/</g, '&lt;')}</span></figcaption></figure>`).join('');
    await sheet.setContent(`<html><body style="margin:0;background:#111;font:14px system-ui;color:#eee"><h1 style="margin:16px 20px;font-size:20px">Match Break Highlights — what vMix puts on air (stand-in vMix: Program input frame + the graphics input on overlay 4)</h1><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px;padding:0 20px 20px">${cells}</div><style>figure{margin:0}img{width:100%;display:block;border-radius:6px}figcaption{display:flex;flex-direction:column;padding:4px 2px}figcaption span{opacity:.6;font-size:12px}</style></body></html>`);
    await sheet.waitForTimeout(400);
    await sheet.screenshot({ path: path.join(SHOTS, 'contact-sheet.png'), fullPage: true });
    console.log(`\n   ${shots.length} output frames + contact-sheet.png in ${SHOTS}`);
  }

  await browser.close();
  await eng().shutdown();
  await emu.stop();
  appSrv.close(); siteSrv.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('FAILED: ' + failures.join(' · '));
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.log('CRASH', err && err.stack || err); process.exit(1); });
