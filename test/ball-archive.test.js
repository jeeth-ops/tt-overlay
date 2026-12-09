// 🗂️ Ball-by-ball local archive — unit tests for clipper-helper/ballArchive.js
// (shared by the Clipper Helper and the Stream Engine). The cut itself is a
// stand-in here (it writes a small file); test/cricket/ball-archive-e2e-test.js
// cuts real video from a real growing recording.
//
//   node test/ball-archive.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const BA = require('../clipper-helper/ballArchive');

let pass = 0, fail = 0;
const tests = [];
function t(name, fn){ tests.push({ name, fn }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 4000, what = 'condition'){
  const end = Date.now() + ms;
  while(Date.now() < end){ if(await fn()) return; await sleep(15); }
  throw new Error(`timed out waiting for ${what}`);
}
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ball-archive-unit-'));
let dirN = 0;
function freshRoot(){ const d = path.join(TMP, `r${++dirN}`); fs.mkdirSync(d, { recursive: true }); return d; }
const walk = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]) : [];
const rel = (root, files) => files.map((f) => path.relative(root, f).split(path.sep).join('/')).sort();

// A stand-in cut: writes "CUT <archiveId>" so a test can tell which delivery a file holds.
function makeArchive(root, extra = {}){
  const cuts = [];
  const a = new BA.BallArchive({
    root, stateFile: path.join(root, 'state.json'),
    preRollSec: 15, postRollSec: 0, retryDelaysMs: [20, 20, 20], diskRetryMs: 30,
    diskFree: () => 500 * 1024 ** 3, log: () => {},
    cut: async (rec, partFile) => { cuts.push(rec.archiveId); fs.writeFileSync(partFile, `CUT ${rec.archiveId}`); return { ok: true, seconds: 18, mode: 'copy' }; },
    ...extra,
  });
  a.cuts = cuts;
  return a;
}
const T0 = Date.now() - 60000; // every delivery's post-roll is already over → cut at once
let seq = 0;
function ball(over, ballInOver, striker, bowler, more = {}){
  const s = typeof striker === 'string' ? { name: striker, id: 'p-' + striker.replace(/\W/g, '') } : striker;
  const b = typeof bowler === 'string' ? { name: bowler, id: 'p-' + bowler.replace(/\W/g, '') } : bowler;
  return {
    matchId: more.matchId || 'M1', deliveryId: more.deliveryId || `d${++seq}`, timestamp: more.timestamp || (T0 + seq * 1000),
    tournamentName: 'Asia Cup 2026', matchLabel: 'IND vs PAK',
    ballMeta: {
      innings: more.innings || 1, phase: more.phase || 'REGULATION', superOverNumber: more.superOverNumber || null,
      over, ballInOver, kind: more.kind || '0', legal: !['Wd', 'Nb', 'WdW', 'NbW'].includes(more.kind || '0'), runs: more.runs || 0,
      striker: s && s.name, strikerId: s && s.id, nonStriker: more.nonStriker || 'Shubman Gill', nonStrikerId: more.nonStrikerId || 'p-ShubmanGill',
      bowler: b && b.name, bowlerId: b && b.id,
      battingTeam: 'A', battingTeamName: more.team || 'India', battingTeamId: 'team-ind', bowlingTeamName: 'Pakistan',
      dismissal: more.dismissal || null,
    },
  };
}
const ballDir = (root, match = 'IND_vs_PAK_M1') => path.join(root, 'Matches', 'Asia_Cup_2026', match, 'Ball_Recordings');
const mp4s = (root, match) => rel(ballDir(root, match), walk(ballDir(root, match)).filter((f) => f.endsWith('.mp4')));

// ------------------------------------------------------------ names
t('names are filesystem-safe and readable', () => {
  assert.strictEqual(BA.safeName('Rohit Sharma'), 'Rohit_Sharma');
  assert.strictEqual(BA.safeName("Kevin O'Brien"), 'Kevin_OBrien');
  assert.strictEqual(BA.safeName('José Buttler'), 'Jose_Buttler');
  assert.strictEqual(BA.safeName('A/B:C*D?'), 'A_B_C_D');
  assert.strictEqual(BA.safeName('  M. S.  Dhoni (c) '), 'M._S._Dhoni_(c)');
  assert.strictEqual(BA.safeName('CON'), 'CON_x');
  assert.strictEqual(BA.safeName('', 'Unknown'), 'Unknown');
  assert.strictEqual(BA.safeName('विराट कोहली'), 'विराट_कोहली');
  assert.ok(BA.safeName('x'.repeat(200)).length <= 60);
});
t('file name = Over_XX_Ball_XX_Striker_<S>_Bowler_<B>.mp4 (the requested format)', () => {
  const m = { over: 0, ballInOver: 1, kind: '0', strikerName: 'Rohit Sharma', bowlerName: 'Jasprit Bumrah' };
  assert.strictEqual(BA.archiveFileName(m), 'Over_01_Ball_01_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4');
  assert.strictEqual(BA.archiveFileName({ ...m, over: 9, ballInOver: 6 }), 'Over_10_Ball_06_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4');
});
t('a Wide / No Ball is named after the legal ball being attempted, and tagged', () => {
  const m = { over: 0, strikerName: 'Rohit Sharma', bowlerName: 'Jasprit Bumrah' };
  assert.strictEqual(BA.archiveFileName({ ...m, ballInOver: 0, kind: 'Wd' }), 'Over_01_Ball_01_Wide_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4');
  assert.strictEqual(BA.archiveFileName({ ...m, ballInOver: 2, kind: 'Nb' }), 'Over_01_Ball_03_NoBall_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4');
  assert.strictEqual(BA.archiveFileName({ ...m, ballInOver: 2, kind: 'WdW' }), 'Over_01_Ball_03_Wide_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4');
  assert.strictEqual(BA.deliveryType({ kind: 'LB' }), 'LegBye');
  assert.strictEqual(BA.deliveryType({ kind: 'B' }), 'Bye');
});
t('Test match innings 3/4 and Super Overs never collide with innings 1/2', () => {
  const m = { over: 0, ballInOver: 1, kind: '1', strikerName: 'A', bowlerName: 'B' };
  assert.strictEqual(BA.archiveFileName({ ...m, innings: 2 }), 'Over_01_Ball_01_Striker_A_Bowler_B.mp4');
  assert.strictEqual(BA.archiveFileName({ ...m, innings: 3 }), 'Inn3_Over_01_Ball_01_Striker_A_Bowler_B.mp4');
  assert.strictEqual(BA.archiveFileName({ ...m, innings: 101, phase: 'SUPER_OVER', superOverNumber: 1 }), 'Super_Over_1_Over_01_Ball_01_Striker_A_Bowler_B.mp4');
  assert.strictEqual(BA.overFolderName({ ...m, innings: 4 }), 'Inn4_Over_01');
});
t('unknown parts become XX / Unknown — a delivery is never refused for missing names', () => {
  assert.strictEqual(BA.archiveFileName({}), 'Over_XX_Ball_XX_Striker_Unknown_Bowler_Unknown.mp4');
  assert.ok(BA.isUnassigned({ over: 1, ballInOver: 1 }));
  assert.ok(!BA.isUnassigned({ over: 1, ballInOver: 1, strikerId: 'p1' }));
});
t('ffmpeg arguments: stream copy, video + audio, no re-encode', () => {
  const a = BA.copyCutArgs({ input: 'in.mp4', seekSec: 12.3456, durationSec: 18, outFile: 'o.mp4' });
  assert.deepStrictEqual(a.slice(a.indexOf('-ss'), a.indexOf('-ss') + 6), ['-ss', '12.346', '-i', 'in.mp4', '-t', '18.000']);
  assert.ok(a.join(' ').includes('-c copy') && a.join(' ').includes('-map 0:a:0?') && !a.includes('libx264'));
});

// ------------------------------------------------------------ routing
t('dot ball → the STRIKER\'s folder; non-striker gets a folder but never the file', async () => {
  const root = freshRoot(); const a = makeArchive(root);
  const r = a.accept(ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah'));
  assert.ok(r.success && !r.duplicate);
  await waitFor(() => a.status('M1').saved === 1, 4000, 'saved');
  assert.deepStrictEqual(mp4s(root), ['India/Rohit_Sharma/Over_01/Over_01_Ball_01_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4']);
  const gill = path.join(ballDir(root), 'India', 'Shubman_Gill');
  assert.ok(fs.existsSync(path.join(gill, 'player.json')), 'non-striker folder created');
  assert.strictEqual(walk(gill).filter((f) => f.endsWith('.mp4')).length, 0, 'no video in the non-striker folder');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ballDir(root), 'India', 'Rohit_Sharma', 'player.json'))).playerId, 'p-RohitSharma');
  a.stop();
});
t('strike rotation: the next ball goes to the new striker\'s folder', async () => {
  const root = freshRoot(); const a = makeArchive(root);
  a.accept(ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah', { kind: '1', runs: 1 }));
  a.accept(ball(0, 2, 'Shubman Gill', 'Jasprit Bumrah', { nonStriker: 'Rohit Sharma', nonStrikerId: 'p-RohitSharma' }));
  await waitFor(() => a.status('M1').saved === 2);
  assert.deepStrictEqual(mp4s(root), [
    'India/Rohit_Sharma/Over_01/Over_01_Ball_01_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4',
    'India/Shubman_Gill/Over_01/Over_01_Ball_02_Striker_Shubman_Gill_Bowler_Jasprit_Bumrah.mp4',
  ]);
  a.stop();
});
t('player identity is the ID: two "Rahul Sharma"s get two folders; a renamed player keeps his', async () => {
  const root = freshRoot(); const a = makeArchive(root);
  a.accept(ball(0, 1, { name: 'Rahul Sharma', id: 'p-111111' }, 'Bowler One'));
  a.accept(ball(0, 2, { name: 'Rahul Sharma', id: 'p-222222' }, 'Bowler One'));
  a.accept(ball(0, 3, { name: 'Rahul Sharma Jr', id: 'p-111111' }, 'Bowler One'));
  await waitFor(() => a.status('M1').saved === 3);
  const files = mp4s(root);
  assert.deepStrictEqual(files.map((f) => f.split('/')[1]), ['Rahul_Sharma', 'Rahul_Sharma', 'Rahul_Sharma_222222']);
  assert.ok(files[1].endsWith('Over_01_Ball_03_Striker_Rahul_Sharma_Jr_Bowler_Bowler_One.mp4'), files[1]);
  a.stop();
});
t('no striker known → Unassigned/, kept in the index (never discarded)', async () => {
  const root = freshRoot(); const a = makeArchive(root);
  const b = ball(0, 1, null, 'Bowler One');
  a.accept(b);
  await waitFor(() => a.status('M1').saved === 1);
  assert.deepStrictEqual(mp4s(root), ['Unassigned/Over_01/Over_01_Ball_01_Striker_Unknown_Bowler_Bowler_One.mp4']);
  assert.strictEqual(a.status('M1').unassigned, 1);
  // …and re-filed once the striker is known
  await a.correct({ matchId: 'M1', deliveryId: b.deliveryId, ballMeta: { striker: 'Virat Kohli', strikerId: 'p-VK' } });
  assert.deepStrictEqual(mp4s(root), ['India/Virat_Kohli/Over_01/Over_01_Ball_01_Striker_Virat_Kohli_Bowler_Bowler_One.mp4']);
  a.stop();
});
t('two matches never mix (same teams, same tournament)', async () => {
  const root = freshRoot(); const a = makeArchive(root);
  a.accept(ball(0, 1, 'Rohit Sharma', 'Shaheen Afridi', { matchId: 'M1' }));
  a.accept(ball(0, 1, 'Rohit Sharma', 'Shaheen Afridi', { matchId: 'M2' }));
  await waitFor(() => a.status('M1').saved === 1 && a.status('M2').saved === 1);
  assert.strictEqual(mp4s(root, 'IND_vs_PAK_M1').length, 1);
  assert.strictEqual(mp4s(root, 'IND_vs_PAK_M2').length, 1);
  a.stop();
});

// ------------------------------------------------------------ never twice, never overwritten
t('the same delivery sent again is ONE job and ONE file', async () => {
  const root = freshRoot(); const a = makeArchive(root);
  const b = ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah');
  a.accept(b);
  const again = a.accept(b);
  assert.ok(again.duplicate);
  await waitFor(() => a.status('M1').saved === 1);
  assert.ok(a.accept(b).duplicate);
  await sleep(80);
  assert.strictEqual(a.cuts.length, 1);
  assert.strictEqual(mp4s(root).length, 1);
  a.stop();
});
t('never overwrite: a name already taken gets _2 (and the existing file is untouched)', async () => {
  const root = freshRoot(); const a = makeArchive(root);
  const dir = path.join(ballDir(root), 'India', 'Rohit_Sharma', 'Over_01');
  fs.mkdirSync(dir, { recursive: true });
  const existing = path.join(dir, 'Over_01_Ball_01_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4');
  fs.writeFileSync(existing, 'ORIGINAL');
  a.accept(ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah'));
  a.accept(ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah'));
  await waitFor(() => a.status('M1').saved === 2);
  assert.strictEqual(fs.readFileSync(existing, 'utf8'), 'ORIGINAL');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), [
    'Over_01_Ball_01_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4',
    'Over_01_Ball_01_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah_2.mp4',
    'Over_01_Ball_01_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah_3.mp4',
  ]);
  a.stop();
});
t('wides and no-balls are their own files; delivery sequence counts every delivery of the over', async () => {
  const root = freshRoot(); const a = makeArchive(root);
  a.accept(ball(0, 0, 'Rohit Sharma', 'Jasprit Bumrah', { kind: 'Wd', runs: 1 }));
  a.accept(ball(0, 0, 'Rohit Sharma', 'Jasprit Bumrah', { kind: 'Wd', runs: 1 }));
  a.accept(ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah', { kind: '0' }));
  a.accept(ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah', { kind: 'Nb', runs: 1 }));
  await waitFor(() => a.status('M1').saved === 4);
  assert.deepStrictEqual(mp4s(root).map((f) => f.split('/').pop()), [
    'Over_01_Ball_01_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4',
    'Over_01_Ball_01_Wide_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4',
    'Over_01_Ball_01_Wide_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah_2.mp4',
    'Over_01_Ball_02_NoBall_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4',
  ]);
  assert.deepStrictEqual(a.search({ matchId: 'M1' }).map((r) => [r.deliveryType, r.ballNumber, r.deliverySeq]), [['Wide', 1, 1], ['Wide', 1, 2], ['Dot', 1, 3], ['NoBall', 2, 4]]);
  a.stop();
});

// ------------------------------------------------------------ undo / corrections
t('Undo keeps the footage (moved to _Undone/), before and after the cut', async () => {
  const root = freshRoot(); const a = makeArchive(root);
  const b1 = ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah');
  a.accept(b1);
  await waitFor(() => a.status('M1').saved === 1);
  await a.undo({ matchId: 'M1', deliveryId: b1.deliveryId });
  // undone before its post-roll is over → cut straight into _Undone
  const b2 = ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah', { timestamp: Date.now() + 300 });
  const a2 = makeArchive(root, { postRollSec: 0 });
  a.stop();
  a2.accept(b2);
  await a2.undo({ matchId: 'M1', deliveryId: b2.deliveryId });
  await waitFor(() => a2.cuts.length === 1);
  await sleep(60);
  assert.deepStrictEqual(mp4s(root), [
    '_Undone/Over_01_Ball_01_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah.mp4',
    '_Undone/Over_01_Ball_01_Striker_Rohit_Sharma_Bowler_Jasprit_Bumrah_2.mp4',
  ]);
  assert.strictEqual(a2.status('M1').undone, 2);
  assert.strictEqual(a2.search({ matchId: 'M1' }).length, 0, 'undone deliveries are hidden from a normal search');
  assert.strictEqual(a2.search({ matchId: 'M1', includeUndone: true }).length, 2);
  a2.stop();
});
t('a website correction renames / moves the file — never re-cuts it', async () => {
  const root = freshRoot(); const a = makeArchive(root);
  const b = ball(4, 3, 'Rohit Sharma', 'Haris Rauf', { kind: 'W', dismissal: { type: 'Caught', batter: 'Rohit Sharma', batterId: 'p-RohitSharma' } });
  a.accept(b);
  await waitFor(() => a.status('M1').saved === 1);
  const r = await a.correct({ matchId: 'M1', deliveryId: b.deliveryId, ballMeta: { striker: 'Virat Kohli', strikerId: 'p-VK', bowler: 'Naseem Shah', bowlerId: 'p-NS', kind: '4', runs: 4, dismissal: null }, source: 'website correction' });
  assert.ok(r.success && r.changed.includes('strikerId') && r.changed.includes('wicket'));
  assert.deepStrictEqual(mp4s(root), ['India/Virat_Kohli/Over_05/Over_05_Ball_03_Striker_Virat_Kohli_Bowler_Naseem_Shah.mp4']);
  const rec = a.search({ deliveryId: b.deliveryId, matchId: 'M1' })[0];
  assert.strictEqual(rec.wicket, null);
  assert.strictEqual(rec.deliveryType, 'Four');
  assert.strictEqual(rec.corrections.length, 1);
  assert.strictEqual(a.cuts.length, 1, 'not cut again');
  assert.strictEqual(fs.readFileSync(rec.localPath, 'utf8'), `CUT ${rec.archiveId}`);
  a.stop();
});
t('the re-score window after an Undo reaches back to the undone ball (bounded)', () => {
  const root = freshRoot(); const a = makeArchive(root);
  const now = Date.now();
  const r = a.accept({ ...ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah', { timestamp: now }), preRollFrom: now - 20000 });
  const rec = a.search({ matchId: 'M1' }).find((x) => x.archiveId === r.archiveId);
  assert.strictEqual(rec.window.startWall, now - 35000);
  const r2 = a.accept({ ...ball(0, 2, 'Rohit Sharma', 'Jasprit Bumrah', { timestamp: now }), preRollFrom: now - 600000 });
  const rec2 = a.search({ matchId: 'M1' }).find((x) => x.archiveId === r2.archiveId);
  assert.strictEqual(rec2.window.startWall, now - 60000, 'never more than 60 s before the ball');
  a.stop();
});

// ------------------------------------------------------------ index, search, restart
t('local index: JSONL + CSV + search by player id / over / bowler', async () => {
  const root = freshRoot(); const a = makeArchive(root);
  a.accept(ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah', { kind: '4', runs: 4 }));
  a.accept(ball(0, 2, 'Rohit Sharma', 'Jasprit Bumrah', { kind: '1', runs: 1 }));
  a.accept(ball(1, 1, 'Shubman Gill', 'Mohammed Siraj', { kind: 'W', dismissal: { type: 'Bowled', batter: 'Shubman Gill', batterId: 'p-ShubmanGill' } }));
  await waitFor(() => a.status('M1').saved === 3);
  a.stop(); // flushes the CSV
  assert.strictEqual(a.search({ matchId: 'M1', strikerId: 'p-RohitSharma' }).length, 2);
  assert.strictEqual(a.search({ matchId: 'M1', over: 2 }).length, 1);
  assert.strictEqual(a.search({ matchId: 'M1', bowler: 'siraj' })[0].wicket.type, 'Bowled');
  assert.strictEqual(a.search({ matchId: 'M1', playerId: 'p-ShubmanGill' }).length, 3, 'non-striker counts as a participant');
  const idx = path.join(ballDir(root), '_index', 'ball-index.jsonl');
  const last = new Map(); fs.readFileSync(idx, 'utf8').trim().split('\n').map(JSON.parse).forEach((r) => last.set(r.archiveId, r));
  assert.strictEqual(last.size, 3);
  for(const r of last.values()){
    for(const k of ['archiveId', 'matchId', 'tournamentName', 'innings', 'battingTeamId', 'strikerId', 'strikerName', 'nonStrikerId', 'bowlerId', 'bowlerName', 'over', 'ballNumber', 'deliveryType', 'runs', 'localPath', 't0', 'status']) assert.ok(r[k] !== undefined && r[k] !== null, `${k} in index`);
  }
  const csv = fs.readFileSync(path.join(ballDir(root), 'Ball_Index.csv'), 'utf8');
  const lines = csv.replace(/^﻿/, '').trim().split('\r\n');
  assert.strictEqual(lines.length, 4);
  assert.ok(lines[0].startsWith('Innings,Over,Ball,Delivery_In_Over,Delivery_Type'));
  assert.ok(lines[3].includes('Wicket') && lines[3].includes('Bowled'));
});
t('restart: an unsaved delivery is resumed and cut once; a saved one is never cut again', async () => {
  const root = freshRoot();
  const a = makeArchive(root);
  const b1 = ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah');
  a.accept(b1);
  await waitFor(() => a.status('M1').saved === 1);
  // b2 is accepted but the program "crashes" before its post-roll is over
  const b2 = ball(0, 2, 'Rohit Sharma', 'Jasprit Bumrah', { timestamp: Date.now() + 150 });
  a.accept(b2);
  a.stop();
  assert.strictEqual(a.cuts.length, 1);
  const a2 = makeArchive(root);
  const res = a2.resume();
  assert.strictEqual(res.resumed, 1);
  await waitFor(() => a2.status('M1').saved === 2, 4000, 'resumed delivery saved');
  assert.deepStrictEqual(a2.cuts, [`M1_BALL_${b2.deliveryId}`]);
  // the same delivery re-sent by the panel's outbox after the restart: still one
  assert.ok(a2.accept(b2).duplicate && a2.accept(b1).duplicate);
  a2.stop();
  // a saved file deleted by hand is reported, not silently forgotten
  fs.unlinkSync(a2.search({ matchId: 'M1', deliveryId: b1.deliveryId })[0].localPath);
  const a3 = makeArchive(root);
  assert.strictEqual(a3.resume().missing, 1);
  assert.strictEqual(a3.status('M1').missing, 1);
  a3.stop();
});

// ------------------------------------------------------------ failures
t('no footage → NO_FOOTAGE, the delivery stays in the index', async () => {
  const root = freshRoot();
  const a = makeArchive(root, { cut: async () => ({ ok: false, final: true, noFootage: true, error: 'vMix was not recording' }) });
  a.accept(ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah'));
  await waitFor(() => a.status('M1').noFootage === 1);
  assert.strictEqual(a.search({ matchId: 'M1' })[0].error, 'vMix was not recording');
  a.stop();
});
t('a failed cut is retried until it succeeds', async () => {
  const root = freshRoot(); let n = 0;
  const a = makeArchive(root, { cut: async (rec, part) => { if(++n < 3) return { ok: false, retryable: true, error: 'recording not flushed yet' }; fs.writeFileSync(part, 'x'); return { ok: true, seconds: 18 }; } });
  a.accept(ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah'));
  await waitFor(() => a.status('M1').saved === 1);
  assert.strictEqual(a.search({ matchId: 'M1' })[0].cutAttempts, 3);
  a.stop();
});
t('storage failure (disk full / folder not writable): kept, shown as an error, retried — never dropped', async () => {
  const root = freshRoot(); let full = true;
  const a = makeArchive(root, { cut: async (rec, part) => { if(full) return { ok: false, retryable: true, error: 'ENOSPC: no space left on device, write' }; fs.writeFileSync(part, 'x'); return { ok: true }; } });
  a.accept(ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah'));
  await waitFor(() => a.search({ matchId: 'M1' })[0].status === 'CUT_RETRY');
  const st = a.status('M1');
  assert.ok(/DISK FULL/.test(st.lastError), st.lastError);
  assert.strictEqual(st.waiting, 1);
  full = false;
  await waitFor(() => a.status('M1').saved === 1, 4000, 'saved once space is back');
  a.stop();

  // the archive folder itself cannot be created (a FILE is in the way)
  const blocked = path.join(freshRoot(), 'AllSportsLive');
  fs.writeFileSync(blocked, 'not a folder');
  const b = makeArchive(blocked, { stateFile: path.join(path.dirname(blocked), 'state.json') });
  const r = b.accept(ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah'));
  assert.ok(r.success, 'accepted (held in memory) even though the folder cannot be written');
  await waitFor(() => b.search({ matchId: 'M1' })[0].status === 'CUT_RETRY', 4000, 'retrying');
  assert.ok(b.status('M1').lastError);
  fs.unlinkSync(blocked);
  await waitFor(() => b.status('M1').saved === 1, 4000, 'saved once the folder is writable');
  b.stop();
});
t('low / critical disk space is reported (and nothing is deleted)', () => {
  const root = freshRoot(); let free = 50 * 1024 ** 3;
  const a = makeArchive(root, { diskFree: () => free });
  assert.strictEqual(a.checkDisk().level, 'ok');
  free = 5 * 1024 ** 3; assert.strictEqual(a.checkDisk().level, 'low');
  free = 1 * 1024 ** 3; const d = a.checkDisk();
  assert.strictEqual(d.level, 'critical');
  assert.ok(/nothing is deleted/.test(d.message));
  a.stop();
});
t('turned off in the config → refuses politely (highlights are unaffected)', () => {
  const a = makeArchive(freshRoot(), { enabled: false });
  const r = a.accept(ball(0, 1, 'Rohit Sharma', 'Jasprit Bumrah'));
  assert.ok(!r.success && r.disabled);
  a.stop();
});
t('the module never touches the network', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'clipper-helper', 'ballArchive.js'), 'utf8');
  assert.ok(!/require\(['"](https?|net|dns|axios|node-fetch)['"]\)/.test(src) && !/\bfetch\(/.test(src));
});

(async () => {
  for(const { name, fn } of tests){
    try { await fn(); pass++; console.log('  PASS  ' + name); }
    catch(e){ fail++; console.log('  FAIL  ' + name + ' :: ' + (e && e.stack || e)); }
  }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch(_){}
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
