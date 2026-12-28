// 🧊 GLOBAL LIVE SCORE & OVERLAY FREEZE — the owner's one switch
// (publish-freeze.js, /api/admin/publish-freeze, Owner Admin → Dashboard).
//
//   A. the switch on its own, over the in-memory MongoDB: stored first or
//      not at all, read back after a restart (never written by one), a
//      setting that cannot be read means publishing normally
//   B. the REAL server.js, every check the owner asked for:
//      1. ON: the panels stay connected and keep scoring; every ball is
//         stored; the public overlays, scorecards and score APIs stand still
//      2. a second account scoring another match: stored, public frozen
//      3. two matches at once (and a third that did not move)
//      4. OFF: every page that moved gets the latest whole state, once —
//         no replay, no duplicates, the panels never reconnect
//      5. anyone but the owner: 403, nothing changes
//      6. a restart while ON (a second server on the same database) stays ON
//      7. the overlays (vMix / OBS / the Stream Engine's browser source)
//         stay connected with their graphics, and follow again after
//      8. clips are still received and every ball is still captured
//      9. the switch's own password: none set — nothing changes; set,
//         checked on every change, kept only as a salted hash, changed only
//         with the current one; five wrong tries, then a wait
//
//   node test/cricket/publish-freeze-test.js
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

let pass = 0, fail = 0;
function ok(name, cond, info){
  if(cond){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (info !== undefined ? ' :: ' + info : '')); }
}
function eq(name, a, b){
  const A = JSON.stringify(a), B = JSON.stringify(b);
  ok(name, A === B, `got ${A && A.slice(0, 400)} expected ${B && B.slice(0, 400)}`);
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function until(cond, ms){
  const end = Date.now() + (ms || 6000);
  while(!(await cond())){
    if(Date.now() > end) return false;
    await sleep(10);
  }
  return true;
}
const clone = (o) => JSON.parse(JSON.stringify(o));
const text = (o) => JSON.stringify(o);

// ---- Cloudflare R2 stand-in (a clip is stored "there") -------------------
const bucket = new Map();
class PutObjectCommand { constructor(i){ this.input = i; } }
class DeleteObjectCommand { constructor(i){ this.input = i; } }
class GetObjectCommand { constructor(i){ this.input = i; } }
class S3Client {
  async send(cmd){
    if(cmd instanceof PutObjectCommand){ bucket.set(cmd.input.Key, cmd.input.Body.length); return {}; }
    if(cmd instanceof DeleteObjectCommand){ bucket.delete(cmd.input.Key); return {}; }
    const e = new Error('NoSuchKey'); e.name = 'NoSuchKey'; throw e;
  }
}
const s3Path = require.resolve('@aws-sdk/client-s3');
require.cache[s3Path] = { id: s3Path, filename: s3Path, loaded: true, exports: { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } };
Object.assign(process.env, { R2_ACCOUNT_ID: 'test', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_BUCKET_NAME: 'clips', R2_PUBLIC_URL: 'https://clips.example.test' });

const LiveSync = require('../../live-sync.js');
const PF = require('../../publish-freeze.js');
const F = require('../merge-fixtures.js');
const { MemoryDb, ObjectId } = require('../mongo-memory.js');
const { bootServer, request } = require('../server-boot.js');

// the accounts (test/merge-fixtures.js): the owner, two authorised creators, someone else
const OWNER = F.USERS.owner, WORK = F.USERS.work, VINIT = F.USERS.vinit, OTHER = F.USERS.other;
const TOKENS = {
  'tok-owner': { uid: OWNER.uid, email: OWNER.email },
  'tok-work': { uid: WORK.uid, email: WORK.email },
  'tok-other': { uid: OTHER.uid, email: OTHER.email }
};
const AS = (t) => ({ Authorization: 'Bearer ' + t });

/* ------------------------------------------------------------------ */
/* a Socket.IO client over long-polling, as a browser page has it      */
/* (listeners before it connects, emit with an ack, 'disconnect', and  */
/* — for a page opened from another page — the Referer it sends)       */
/* ------------------------------------------------------------------ */
function sock(port, query, headers){
  const base = Object.assign({ EIO: '4', transport: 'polling' }, query || {});
  const handlers = Object.create(null), acks = new Map();
  let sid = null, closed = false, nextAck = 0, posting = false;
  const queue = [], held = [];
  const req = (method, body) => new Promise((resolve, reject) => {
    const q = new URLSearchParams(base);
    if(sid) q.set('sid', sid);
    q.set('t', Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
    const h = Object.assign({}, headers || {}, body != null ? { 'Content-Type': 'text/plain;charset=UTF-8', 'Content-Length': Buffer.byteLength(body) } : {});
    const r = http.request({ host: '127.0.0.1', port, method, path: '/socket.io/?' + q.toString(), headers: h, agent: false }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { buf += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    r.on('error', reject);
    if(body != null) r.write(body);
    r.end();
  });
  async function pump(){
    if(posting || !sid) return;
    posting = true;
    while(queue.length && !closed){
      const batch = queue.splice(0, queue.length).join('\x1e');
      try { await req('POST', batch); } catch(e){ /* the poll loop notices */ }
    }
    posting = false;
  }
  const send = (pkt) => { queue.push(pkt); pump(); };
  const fire = (ev, ...args) => (handlers[ev] || []).slice().forEach(fn => fn.apply(s, args));
  function lost(reason){
    if(closed) return;
    closed = true;
    const was = s.connected; s.connected = false;
    if(was) fire('disconnect', reason);
  }
  function handle(packet){
    if(packet === '2'){ send('3'); return; }
    if(packet === '1'){ lost('transport close'); return; }
    if(packet[0] !== '4') return;
    const type = packet[1], rest = packet.slice(2);
    if(type === '0'){ s.connected = true; held.splice(0).forEach(send); fire('connect'); return; }
    if(type === '1'){ lost('io server disconnect'); return; }
    if(type === '4'){ s.refused = rest; return; }
    const m = /^(\d*)(\[[\s\S]*)$/.exec(rest);
    if(!m) return;
    const args = JSON.parse(m[2]);
    if(type === '2'){
      s.got.push({ ev: args[0], data: args[1], at: Date.now() });
      if(m[1] !== ''){ const id = m[1]; args.push((...res) => send('43' + id + JSON.stringify(res))); }
      fire(...args);
    } else if(type === '3'){
      const fn = acks.get(Number(m[1]));
      if(fn){ acks.delete(Number(m[1])); fn(...args); }
    }
  }
  const s = {
    connected: false, got: [], refused: null,
    on(ev, fn){ (handlers[ev] = handlers[ev] || []).push(fn); return s; },
    listeners(ev){ return handlers[ev] || []; },
    emit(ev, ...args){
      let pkt = '42';
      if(args.length && typeof args[args.length - 1] === 'function'){ const id = nextAck++; acks.set(id, args.pop()); pkt += id; }
      const body = JSON.stringify([ev, ...args]);
      if(s.connected) send(pkt + body); else held.push(pkt + body);
      return s;
    },
    ack(ev, ...args){ return new Promise((resolve) => s.emit(ev, ...args, (...r) => resolve(r.length > 1 ? r : r[0]))); },
    async close(){ if(closed) return; send('1'); await sleep(30); lost('io client disconnect'); },
    ready: null
  };
  s.ready = (async () => {
    const open = await req('GET');
    const first = open.body.split('\x1e')[0];
    if(open.status !== 200 || first[0] !== '0') throw new Error('engine.io open failed: ' + open.status + ' ' + open.body.slice(0, 120));
    sid = JSON.parse(first.slice(1)).sid;
    (async () => {
      while(!closed){
        let r;
        try { r = await req('GET'); } catch(e){ if(closed) return; await sleep(30); continue; }
        if(r.status !== 200){ lost('transport error'); return; }
        r.body.split('\x1e').filter(Boolean).forEach(handle);
      }
    })();
    send('40');
    if(!(await until(() => s.connected || s.refused, 8000))) throw new Error('no namespace connect');
    if(s.refused) throw new Error('connect refused: ' + s.refused);
  })();
  return s;
}
// A page: an overlay / LED / scorecard (the public), or a panel (?role=scorer,
// or opened from a panel page). `ls`: it takes patches (live-sync.js).
function page(port, query, opts){
  opts = opts || {};
  const so = sock(port, opts.ls ? LiveSync.query(query) : query, opts.headers);
  const states = [], drops = [];
  if(opts.ls) LiveSync.attach(so, { liveCricketScore: 'cricket' });
  if(opts.upload) so.lsUp = LiveSync.uploader(so, 'cricket', 'updateCricketScore');
  so.on('liveCricketScore', (st) => states.push(st));
  so.on('disconnect', (r) => drops.push(r));
  return {
    so, states, drops,
    last: () => states[states.length - 1],
    of: (ev) => so.got.filter(g => g.ev === ev),
    send(st){ if(so.lsUp && so.lsUp.ready()) so.lsUp.send(st); else so.emit('updateCricketScore', st); }
  };
}

/* ------------------------------------------------------------------ */
/* a match as a panel keeps it                                         */
/* ------------------------------------------------------------------ */
function matchState(id, runs, wkts, balls){
  return {
    tournamentMatchId: id, leagueName: 'Freeze Cup', matchMode: 'T20', oversPerInnings: 20,
    teamA: { name: 'Lions', short: 'LIO' }, teamB: { name: 'Tigers', short: 'TIG' },
    innings: 1, battingTeam: 'A',
    score: { runs, wickets: wkts, overs: Math.floor(balls / 6), balls: balls % 6 },
    striker: { name: 'Lions 1', runs }, bowler: { name: 'Tigers 11', balls },
    ballLog: Array.from({ length: balls }, (_, i) => ({ n: i + 1 })),
    battingCard: { A: [], B: [] }, bowlingCard: { A: [], B: [] },
    localRev: balls
  };
}
let ballSeq = 0;
function ballOf(matchId, uid, over, ballInOver, kind, runs, score){
  ballSeq++;
  return { matchId, uid, ballUid: `${matchId}-b${ballSeq}`, innings: 1, over, ballInOver, kind, runs, battingTeam: 'A',
    striker: 'Lions 1', nonStriker: 'Lions 2', bowler: 'Tigers 11', score, timestamp: Date.now() };
}
const pubScore = (st) => st && st.score ? `${st.score.runs}/${st.score.wickets}` : null;

/* ------------------------------------------------------------------ */
/* what is in the database to begin with                               */
/* ------------------------------------------------------------------ */
const LEAGUE = 'freeze cup', TOKEN = 'frz-tok';
const T1 = 'FRZ-T1', T2 = 'FRZ-T2', S1 = 'FRZ-S1', C1 = 'FRZ-C1';
const SINGLE = '__single_matches__';
function record(ownerUid, leagueKey, matchId){
  return { ownerUid, leagueKey, matchId, roomId: matchId, matchDate: '2026-12-01', savedAt: '2026-12-01T10:00:00.000Z',
    format: 'T20', upcoming: false, teamA: { name: 'Lions', short: 'LIO' }, teamB: { name: 'Tigers', short: 'TIG' },
    battingCard: { A: [], B: [] }, bowlingCard: { A: [], B: [] }, winningTeam: null };
}
async function seed(mem){
  await mem.collection('leagues').insertOne({ ownerUid: WORK.uid, leagueKey: LEAGUE, displayName: 'Freeze Cup', sport: 'cricket',
    publicToken: TOKEN, createdBy: WORK.email, updatedAt: 1, info: { format: 'T20', overs: 20, teams: [] },
    liveMatches: [{ roomId: T1, matchId: T1, startedAt: 1 }], liveRoomId: T1, liveMatchId: T1 });
  await mem.collection('matchRecords').insertOne(record(WORK.uid, LEAGUE, T1));
  await mem.collection('matchRecords').insertOne(record(VINIT.uid, SINGLE, S1));
}
const publicApis = async (port) => {
  const get = async (u) => (await request(port, 'GET', u)).json;
  const tour = await get(`/api/public/tournament/${TOKEN}`);
  const m1 = await get(`/api/public/tournament/${TOKEN}/match/${T1}`);
  const b1 = await get(`/api/public/tournament/${TOKEN}/match/${T1}/balls`);
  const s1 = await get(`/api/public/match/${S1}`);
  const sb = await get(`/api/public/match/${S1}/balls`);
  return {
    tournament: tour && { matches: tour.matches, live: tour.live, pointsTable: tour.pointsTable, leaderboards: tour.leaderboards },
    match: m1 && m1.match, balls: b1 && b1.balls, single: s1 && s1.match, singleBalls: sb && sb.balls
  };
};

/* ================================================================== */
/* A. the switch on its own                                           */
/* ================================================================== */
async function moduleChecks(){
  console.log('\n=== A. the switch on its own (publish-freeze.js) ===');
  const mem = new MemoryDb();
  const logs = [];
  const make = () => PF.create({ settings: () => mem.collection('settings'), snapshots: () => mem.collection('publishFreezeSnapshots'), log: (...a) => logs.push(a.join(' ')) });
  const a = make();
  await a.load();
  eq('nothing stored: publishing normally, and a start-up writes nothing', [a.isFrozen(), a.status().available, a.isReady(), mem.collection('settings').docs.length], [false, true, true, 0]);

  mem.fail('settings', 'updateOne', { times: 1 });
  let err = null;
  try { await a.setFrozen(true, 'o'); } catch(e){ err = e; }
  eq('the switch cannot be stored → an error, and nothing changed', [!!err, a.isFrozen(), mem.collection('settings').docs.length], [true, false, 0]);

  const on = await a.setFrozen(true, 'owner-account');
  const doc = await mem.collection('settings').findOne({ _id: PF.SETTING_ID });
  eq('ON: stored first (who, when, this freeze\'s id), then in force', [on.changed, a.isFrozen(), doc.frozen, doc.changedBy, typeof doc.freezeId, doc.frozenAt === a.status().frozenAt], [true, true, true, 'owner-account', 'string', true]);
  eq('ON again: nothing changes', (await a.setFrozen(true, 'x')).changed, false);

  const rs = { cricketState: { score: { runs: 10 } }, cricketGraphic: { mode: 'none' } };
  a.holdRoom('room-X', rs);
  rs.cricketState = { score: { runs: 99 } };
  a.holdRoom('room-X', rs);            // a later change keeps the first copy
  eq('a room: the version before the first change is what the public sees', a.roomView('room-X').cricketState, { score: { runs: 10 } });
  eq('…a room that did not change: its own state (no view)', a.roomView('room-Y'), null);
  await sleep(20);
  eq('…kept in MongoDB too', (await mem.collection('publishFreezeSnapshots').find({ kind: 'room' }).toArray()).map(k => [k.key, k.freezeId === doc.freezeId]), [['room-X', true]]);

  const oldId = new ObjectId(Math.floor(Date.now() / 1000 - 60).toString(16) + '0000000000000000');
  const rec = { _id: oldId, ownerUid: 'u', leagueKey: 'l', matchId: 'm', v: 1 };
  await a.holdRecord(rec, null);
  eq('a record: what the public last saw, whatever it is now', a.publishedRecord({ ...rec, v: 2 }).v, 1);
  await a.holdRecord(null, { ownerUid: 'u', leagueKey: 'l', matchId: 'new' });
  eq('…one made while frozen: not there for the public', [a.publishedRecord({ _id: new ObjectId(), ownerUid: 'u', leagueKey: 'l', matchId: 'new' }), a.publishedRecord({ _id: new ObjectId(), ownerUid: 'u', leagueKey: 'l', matchId: 'other' })], [null, null]);
  eq('…one that has not changed: as it is', a.publishedRecord({ _id: oldId, ownerUid: 'u', leagueKey: 'l', matchId: 'same', v: 3 }).v, 3);
  eq('balls: only those stored before the switch went on', a.publishedBalls([{ _id: oldId, n: 1 }, { _id: new ObjectId(), n: 2 }]).map(b => b.n), [1]);

  // a restart: a new instance on the same database
  const settingsBefore = text(await mem.collection('settings').findOne({ _id: PF.SETTING_ID }));
  const b = make();
  await b.load();
  eq('RESTART while ON: still ON, same freeze, same "changed by"', [b.isFrozen(), b.status().changedBy, b.status().frozenAt], [true, 'owner-account', a.status().frozenAt]);
  eq('…what the public saw is still what it sees', [b.roomView('room-X').cricketState, b.publishedRecord({ ...rec, v: 2 }).v], [{ score: { runs: 10 } }, 1]);
  eq('…and the start-up did not write the setting', text(await mem.collection('settings').findOne({ _id: PF.SETTING_ID })), settingsBefore);

  // the setting cannot be read
  mem.fail('settings', 'findOne', { times: 2 });
  const c = make();
  await c.load();
  eq('the setting cannot be read: publishing normally (never a freeze by accident), switch shown as unavailable', [c.isFrozen(), c.status().available, c.isReady()], [false, false, true]);
  ok('…and it is logged', logs.some(l => /could not be read/.test(l)));
  err = null;
  try { await c.setFrozen(false, 'o'); } catch(e){ err = e; }
  eq('…a change is refused (503) rather than written over a value it could not read', [err && err.status, text(await mem.collection('settings').findOne({ _id: PF.SETTING_ID }))], [503, settingsBefore]);
  await c.load();
  eq('…read again once it can be: ON, as stored', [c.isFrozen(), c.status().available], [true, true]);

  const off = await b.setFrozen(false, 'owner-account');
  await sleep(20);
  eq('OFF: the rooms that moved are handed back to be published once; what was kept is cleared', [off.changed, off.heldRooms, b.isFrozen(), b.roomView('room-X'), mem.collection('publishFreezeSnapshots').docs.length], [true, ['room-X'], false, null, 0]);
  eq('…public reads are the stored ones again', [b.publishedRecord({ ...rec, v: 2 }).v, b.publishedBalls([{ _id: new ObjectId(), n: 2 }]).length], [2, 1]);
}

/* ================================================================== */
/* B. a second server on the same database (test 6) — run as a child  */
/* ================================================================== */
async function restartChild(dumpFile){
  const out = (name, cond, info) => process.stdout.write('RESULT ' + JSON.stringify({ name, ok: !!cond, info }) + '\n');
  const { BSON } = require('mongodb');
  const dump = BSON.EJSON.parse(fs.readFileSync(dumpFile, 'utf8'), { relaxed: true });
  const { port, mem } = await bootServer({ idTokens: TOKENS, users: F.EMAIL_OF, seed: async (m) => {
    for(const [name, docs] of Object.entries(dump.collections)) for(const d of docs) await m.collection(name).insertOne(d);
  } });
  const st = (await request(port, 'GET', '/api/admin/publish-freeze', null, AS('tok-owner'))).json;
  out('after the restart the switch is still ON, as stored (same time, same account)', st && st.frozen === true && st.changedAt === dump.status.changedAt && st.changedBy === dump.status.changedBy, text(st && { frozen: st.frozen }));
  const settingsNow = await mem.collection('settings').findOne({ _id: PF.SETTING_ID });
  out('…the start-up did not write the setting', BSON.EJSON.stringify(settingsNow, { relaxed: false }) === BSON.EJSON.stringify(dump.collections.settings.find(d => d._id === PF.SETTING_ID), { relaxed: false }));
  // an overlay (re)connecting after the restart: what the public last saw,
  // not the newer score the room has kept moving to
  const ov = page(port, { room: T1 }), ovls = page(port, { room: T1 }, { ls: true });
  const panel = page(port, { uid: T1, role: 'scorer' });
  await Promise.all([ov.so.ready, ovls.so.ready, panel.so.ready]);
  await until(() => ov.states.length && ovls.states.length && panel.states.length);
  out('…an overlay opened after the restart shows the frozen score', pubScore(ov.last()) === dump.frozenScore && pubScore(ovls.last()) === dump.frozenScore, `${pubScore(ov.last())} / ${pubScore(ovls.last())} want ${dump.frozenScore}`);
  // and scoring carries on through it
  const n = ov.states.length;
  panel.send(matchState(T1, 77, 3, 30));
  await until(() => pubScore(panel.last()) === '77/3');
  await sleep(250);
  out('…a panel keeps scoring after the restart; the overlay stays frozen', pubScore(panel.last()) === '77/3' && ov.states.length === n && panel.drops.length === 0, `${pubScore(panel.last())} ${ov.states.length - n}`);
  const apis = await publicApis(port);
  out('…the public tournament page, scorecard and ball-by-ball are still as frozen', text(apis) === text(dump.frozenApis), text(apis).slice(0, 300));
  await Promise.all([ov.so.close(), ovls.so.close(), panel.so.close()]);
  process.exit(0);
}

/* ================================================================== */
/* B. the real server                                                  */
/* ================================================================== */
async function serverChecks(){
  console.log('\n=== B. the real server ===');
  const fsWrites = [];
  const { port, mem } = await bootServer({ idTokens: TOKENS, users: F.EMAIL_OF, seed,
    firestoreSet: async (col, id, data) => { fsWrites.push({ col, id, data: clone(data), at: Date.now() }); } });
  const admin = (body, tok) => request(port, body ? 'POST' : 'GET', '/api/admin/publish-freeze', body, tok ? AS(tok) : {});
  const settingsDoc = () => mem.collection('settings').findOne({ _id: PF.SETTING_ID });

  /* ---------------- 5. who may see or touch the switch ---------------- */
  console.log('\n--- 5. only the owner ---');
  {
    const r = await admin(null, 'tok-owner');
    eq('the owner reads it: normal publishing, nothing changed yet', [r.status, r.json.frozen, r.json.available, r.json.changedBy], [200, false, true, null]);
    eq('no sign-in: 403 (read and change)', [(await admin(null)).status, (await admin({ frozen: true })).status], [403, 403]);
    eq('a signed-in creator who is not the owner: 403', [(await admin(null, 'tok-work')).status, (await admin({ frozen: true }, 'tok-work')).status], [403, 403]);
    eq('anyone else: 403', [(await admin(null, 'tok-other')).status, (await admin({ frozen: true }, 'tok-other')).status], [403, 403]);
    eq('an owner email written into the request changes nothing: 403', (await request(port, 'POST', '/api/admin/publish-freeze', { frozen: true, email: OWNER.email, ownerEmail: OWNER.email, uid: OWNER.uid }, AS('tok-other'))).status, 403);
    eq('a made-up token: 403', (await admin({ frozen: true }, 'not-a-real-token')).status, 403);
    eq('…and after all that the setting was never written', await settingsDoc(), null);
    eq('the owner, with something that is not on/off: 400, nothing written', [(await admin({ frozen: 'yes' }, 'tok-owner')).status, await settingsDoc()], [400, null]);
  }

  /* ---------------- 9. the switch's own password ---------------- */
  console.log('\n--- 9. the password on the switch ---');
  // (test passwords only; the real one is set by the owner on the live site)
  const KEY1 = 'test-key-one', KEY2 = 'test-key-two';
  const keyApi = (route, body, tok) => request(port, 'POST', '/api/admin/publish-freeze/' + route, body, tok ? AS(tok) : {});
  const keyDoc = () => mem.collection('settings').findOne({ _id: 'publishFreezeKey' });
  {
    eq('none set yet: the owner\'s view says so', (await admin(null, 'tok-owner')).json.keySet, false);
    const noKey = await admin({ frozen: true }, 'tok-owner');
    eq('…and the owner cannot freeze until there is one: 409, nothing written', [noKey.status, noKey.json.keySet, await settingsDoc()], [409, false, null]);
    eq('…unlocking before one is set: 409', (await keyApi('unlock', { key: KEY1 }, 'tok-owner')).status, 409);
    const others = [];
    for (const tok of [null, 'tok-work', 'tok-other', 'not-a-real-token']) others.push((await keyApi('key', { newKey: 'hacker-key' }, tok)).status, (await keyApi('unlock', { key: 'hacker-key' }, tok)).status);
    eq('anyone but the owner: 403 on setting and unlocking, nothing stored', [[...new Set(others)], await keyDoc()], [[403], null]);
    eq('a password too short or too long: 400', [(await keyApi('key', { newKey: 'abc' }, 'tok-owner')).status, (await keyApi('key', { newKey: 'x'.repeat(65) }, 'tok-owner')).status, await keyDoc()], [400, 400, null]);
    const set = await keyApi('key', { newKey: KEY1 }, 'tok-owner');
    const kd = await keyDoc();
    eq('the owner sets it: saved as a salted hash — the password itself nowhere', [set.status, (await admin(null, 'tok-owner')).json.keySet, /^[0-9a-f]{64}$/.test(kd.hash), /^[0-9a-f]{32}$/.test(kd.salt), JSON.stringify(kd).includes(KEY1)], [200, true, true, true, false]);
    eq('setting it again without the current one: refused, unchanged', [(await keyApi('key', { newKey: 'other-key' }, 'tok-owner')).status, (await keyDoc()).hash === kd.hash], [401, true]);
    eq('unlock: the wrong one 401, the right one 200', [(await keyApi('unlock', { key: 'nope-nope' }, 'tok-owner')).status, (await keyApi('unlock', { key: KEY1 }, 'tok-owner')).status], [401, 200]);
    eq('freezing with the wrong one: 401, nothing written', [(await admin({ frozen: true, key: 'nope-nope' }, 'tok-owner')).status, await settingsDoc()], [401, null]);
    const ch = await keyApi('key', { key: KEY1, newKey: KEY2 }, 'tok-owner');
    eq('changed with the current one: the old one no longer opens it, the new one does', [ch.status, (await keyApi('unlock', { key: KEY1 }, 'tok-owner')).status, (await keyApi('unlock', { key: KEY2 }, 'tok-owner')).status, (await keyDoc()).salt !== kd.salt], [200, 401, 200, true]);
    const audits = (await mem.collection('auditLogs').find({}).toArray()).filter(a => /password/i.test(a.action || ''));
    eq('set and changed are in Activity History, without any password in them', [audits.map(a => a.action), audits.some(a => JSON.stringify(a).includes('test-key'))], [['Freeze switch password set', 'Freeze switch password changed'], false]);
  }

  /* ---------------- the pages, before anything is frozen ---------------- */
  // match A (FRZ-T1, a tournament match of one creator): a panel that takes
  // patches (cricket-panel2), the same match on a second laptop opened before
  // this update (no ?role — known by the page it was opened from), an old
  // overlay, an overlay that takes patches, the LED wall
  const panelA = page(port, { uid: T1, role: 'scorer' }, { ls: true, upload: true });
  const laptop2 = page(port, { uid: T1 }, { headers: { Referer: `http://127.0.0.1:${port}/cricket-panel3` } });
  const ovA = page(port, { room: T1 });
  const ovAls = page(port, { room: T1 }, { ls: true });
  const ledA = page(port, { uid: T1 });
  // match B (FRZ-S1, a single match of the OTHER creator): a panel and an overlay
  const panelB = page(port, { uid: S1, lockToken: '', role: 'scorer' });
  const ovB = page(port, { room: S1 }, { ls: true });
  // match C: on air, but nobody scores it while frozen
  const panelC = page(port, { uid: C1, role: 'scorer' });
  const ovC = page(port, { room: C1 });
  const all = [panelA, laptop2, ovA, ovAls, ledA, panelB, ovB, panelC, ovC];
  await Promise.all(all.map(p => p.so.ready));
  await until(() => all.every(p => p.states.length >= 1) && panelA.so.lsUp.ready());

  panelA.send(matchState(T1, 24, 1, 12));
  panelB.send(matchState(S1, 40, 0, 18));
  panelC.send(matchState(C1, 5, 0, 3));
  const ballsBefore = [
    ballOf(T1, WORK.uid, 0, 1, '4', 4, { runs: 4, wickets: 0, overs: 0, balls: 1 }),
    ballOf(T1, WORK.uid, 0, 2, '6', 6, { runs: 10, wickets: 0, overs: 0, balls: 2 }),
    ballOf(S1, VINIT.uid, 0, 1, '1', 1, { runs: 1, wickets: 0, overs: 0, balls: 1 })
  ];
  for(const b of ballsBefore) await (b.matchId === T1 ? panelA : panelB).so.ack('logBall', b);
  ok('before: every page has the latest score', await until(() => pubScore(ovA.last()) === '24/1' && pubScore(ovAls.last()) === '24/1' && pubScore(ledA.last()) === '24/1'
    && pubScore(laptop2.last()) === '24/1' && pubScore(ovB.last()) === '40/0' && pubScore(ovC.last()) === '5/0'));
  // the saved scorecards catch up with the balls (a short debounce), then a
  // second passes so nothing stored before the switch shares its second
  await until(async () => { const r = await mem.collection('matchRecords').findOne({ matchId: T1 }); const s = await mem.collection('matchRecords').findOne({ matchId: S1 }); return r && r.liveSyncedAt && s && s.liveSyncedAt; }, 5000);
  await sleep(1200);
  const before = await publicApis(port);
  ok('before: the public pages have the match (scorecard + 2 balls of FRZ-T1, 1 ball of FRZ-S1, FRZ-T1 live)',
    before.match && before.balls.length === 2 && before.singleBalls.length === 1 && before.single && before.tournament.live.matches.length === 1,
    text({ balls: before.balls && before.balls.length, single: before.singleBalls && before.singleBalls.length }));
  const graphicBefore = ovA.of('cricketGraphicState').slice(-1)[0];
  const prefsBefore = ovA.of('cricketGraphicPrefs').slice(-1)[0];

  /* ---------------- ON ---------------- */
  console.log('\n--- 1. ON: scoring carries on, the public stands still ---');
  const frozenAtState = { A: clone(ovA.last()), Als: clone(ovAls.last()), B: clone(ovB.last()), C: clone(ovC.last()) };
  const on = await admin({ frozen: true, key: KEY2 }, 'tok-owner');
  const stOn = await settingsDoc();
  eq('the owner turns it ON: saved, with who and when', [on.status, on.json.frozen, on.json.changed, on.json.changedBy === OWNER.email, stOn && stOn.frozen, stOn && stOn.changedBy === OWNER.email], [200, true, true, true, true, true]);
  const audit = await mem.collection('auditLogs').find({}).toArray();
  ok('…recorded in Activity History', audit.some(a => /frozen/i.test(a.action || '')), text(audit.map(a => a.action)));
  const mark = Object.fromEntries(all.map((p, i) => [i, p.so.got.length]));
  const since = (p) => p.so.got.slice(mark[all.indexOf(p)]);

  // match A: balls keep coming
  const ballsDuring = [
    ballOf(T1, WORK.uid, 0, 3, 'W', 0, { runs: 10, wickets: 1, overs: 0, balls: 3 }),
    ballOf(T1, WORK.uid, 0, 4, '4', 4, { runs: 14, wickets: 1, overs: 0, balls: 4 })
  ];
  const acksA = [];
  for(const b of ballsDuring) acksA.push(await panelA.so.ack('logBall', b));
  panelA.send(matchState(T1, 30, 2, 14));
  panelA.send(matchState(T1, 36, 2, 15));
  panelA.so.emit('cricketEvent', { room: T1, event: { type: 'SIX' } });
  ok('the scoring panel keeps getting its own match (its patch stream)', await until(() => pubScore(panelA.last()) === '36/2'), pubScore(panelA.last()));
  ok('the second laptop on the same match follows every ball (two-device scoring)', await until(() => pubScore(laptop2.last()) === '36/2'), pubScore(laptop2.last()));
  eq('every ball stored while frozen is acknowledged (no retry, no error on the panel)', acksA.map(a => a && a.ok), [true, true]);
  const storedA = await mem.collection('balls').find({ matchId: T1 }).toArray();
  eq('…and is in the database', storedA.map(b => b.ballUid), [...ballsBefore.filter(b => b.matchId === T1), ...ballsDuring].map(b => b.ballUid));
  await sleep(1300);
  ok('the public overlay, the overlay that takes patches and the LED wall still show the score from before',
    pubScore(ovA.last()) === '24/1' && pubScore(ovAls.last()) === '24/1' && pubScore(ledA.last()) === '24/1',
    [ovA, ovAls, ledA].map(p => pubScore(p.last())).join(' '));
  eq('…they were sent nothing at all about the score (no state, no patch, no event)', [ovA, ovAls, ledA].map(p => since(p).filter(g => /^(liveCricketScore|ls:patch|cricket)/.test(g.ev)).map(g => g.ev)), [[], [], []]);
  eq('…the second laptop did get the event', laptop2.of('cricketEvent').map(g => g.data.type).slice(-1), ['SIX']);

  console.log('\n--- 2. another account scores another match ---');
  const ballB = ballOf(S1, VINIT.uid, 0, 2, '4', 4, { runs: 5, wickets: 0, overs: 0, balls: 2 });
  const ackB = await panelB.so.ack('logBall', ballB);
  panelB.send(matchState(S1, 52, 1, 20));
  ok('its panel gets its own score', await until(() => pubScore(panelB.last()) === '52/1'));
  eq('…its ball is stored', [ackB && ackB.ok, !!(await mem.collection('balls').findOne({ ballUid: ballB.ballUid }))], [true, true]);
  await sleep(300);
  eq('…its public overlay stays at the score from before', pubScore(ovB.last()), '40/0');

  console.log('\n--- 3. several matches ---');
  // a new overlay joining while frozen (vMix reloaded, a viewer opening the
  // live scorecard): the score the public saw, for each match
  const lateA = page(port, { room: T1 }), lateAls = page(port, { room: T1 }, { ls: true }), lateB = page(port, { room: S1 });
  await Promise.all([lateA.so.ready, lateAls.so.ready, lateB.so.ready]);
  await until(() => lateA.states.length && lateAls.states.length && lateB.states.length);
  eq('an overlay that opens now gets the frozen score — whole, exactly as the others show it', [text(lateA.last()) === text(frozenAtState.A), text(lateAls.last()) === text(frozenAtState.Als), text(lateB.last()) === text(frozenAtState.B)], [true, true, true]);
  // a page that lost its place on the patch stream asks again
  const again = await new Promise((resolve) => ovAls.so.emit('ls:resync', 'cricket', resolve));
  const dec = LiveSync.createDecoder();
  eq('…one that asks again for the stream gets the frozen score too, not the live one', pubScore(again && dec.apply(again)), '24/1');
  // a panel opened now (Resume) gets the live one
  const resumeA = page(port, { uid: T1, lockToken: '', role: 'scorer' });
  await resumeA.so.ready;
  await until(() => resumeA.states.length);
  eq('a panel opened now (Resume / second device) gets the live score, never the frozen one', pubScore(resumeA.last()), '36/2');
  // the saved scorecard keeps up internally, the public one does not
  ok('the saved scorecard of FRZ-T1 keeps up with the balls inside the database', await until(async () => {
    const r = await mem.collection('matchRecords').findOne({ matchId: T1 });
    return r && r.scoreA && r.scoreA.runs === 14;
  }, 5000), text(((await mem.collection('matchRecords').findOne({ matchId: T1 })) || {}).scoreA));
  const live = await request(port, 'POST', `/api/league/${encodeURIComponent('Freeze Cup')}/live-status?uid=${WORK.uid}`, { roomId: T2, matchId: T2, active: true });
  eq('a second match of the tournament goes live (stored)', [live.status, ((await mem.collection('leagues').findOne({ leagueKey: LEAGUE })).liveMatches || []).map(m => m.matchId)], [200, [T1, T2]]);
  await until(async () => { const r = await mem.collection('matchRecords').findOne({ matchId: S1 }); return r && r.scoreA && r.scoreA.runs === 5; }, 5000);
  const during = await publicApis(port);
  eq('the public tournament page, match scorecard and ball-by-ball (both matches) are exactly as before', text(during), text(before));

  console.log('\n--- 7. the overlays stay on air ---');
  const tossAck = await panelA.so.ack('cricketToss', { room: T1, data: { team: { name: 'Lions', short: 'LIO' }, decision: 'BAT' } });
  const prefsAck = await panelA.so.ack('cricketGraphic', { room: T1, action: 'prefs', prefs: { introDur: 30 }, reqId: 'frz-prefs', from: 'Test' });
  ok('a broadcast graphic and a graphics setting can still be used from the panel', tossAck && tossAck.ok && prefsAck && prefsAck.ok, text({ tossAck, prefsAck }).slice(0, 200));
  await sleep(300);
  eq('…the second laptop sees the graphic on air', (laptop2.of('cricketGraphicState').slice(-1)[0] || {}).data && laptop2.of('cricketGraphicState').slice(-1)[0].data.mode, 'toss');
  eq('…the public overlays are not sent it (they keep what is on screen)', [ovA, ovAls].map(p => since(p).filter(g => /^cricketGraphic/.test(g.ev)).length), [0, 0]);
  const lateG = page(port, { room: T1 });
  await lateG.so.ready;
  await until(() => lateG.of('cricketGraphicState').length && lateG.of('cricketGraphicPrefs').length);
  eq('…an overlay opening now gets the graphic and settings the public had', [lateG.of('cricketGraphicState')[0].data.mode, lateG.of('cricketGraphicPrefs')[0].data.introDur], [graphicBefore.data.mode, prefsBefore.data.introDur]);
  eq('every page stayed connected the whole time (vMix / OBS / Stream Engine sources, panels)', all.map(p => [p.so.connected, p.drops.length]), all.map(() => [true, 0]));

  console.log('\n--- 8. clips and ball capture ---');
  const clipId = `${T1}_FOUR_${Date.now()}`;
  const clip = await new Promise((resolve, reject) => {
    const body = Buffer.alloc(4096, 7);
    const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api/clips/ingest?matchId=${T1}&eventType=FOUR&timestamp=${Date.now()}&clipId=${clipId}`,
      headers: { 'Content-Type': 'video/mp4', 'Content-Length': body.length, 'X-Ball-Meta': JSON.stringify({ innings: 1, over: 0, ballInOver: 4, striker: 'Lions 1', bowler: 'Tigers 11' }) } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { try { resolve(JSON.parse(b)); } catch(e){ resolve(null); } });
    });
    r.on('error', reject); r.write(body); r.end();
  });
  ok('a clip from the Clipper / Stream Engine is received while frozen', clip && clip.success, text(clip));
  ok('…and stored', await until(async () => { const s = (await request(port, 'GET', `/api/clips/status/${clipId}`)).json; return s && s.r2Status === 'uploaded'; }, 8000));
  ok('the room\'s live state keeps going to Firestore (Resume after a restart)', await until(() => fsWrites.some(w => w.id === T1 && w.data && pubScore(w.data.cricketState) === '36/2'), 3000), text(fsWrites.filter(w => w.id === T1).map(w => pubScore(w.data && w.data.cricketState))));
  ok('…and to the match\'s Resume snapshot', await until(async () => { const s = await mem.collection('matchPanelStates').findOne({ matchId: T1 }); return s && pubScore(s.state) === '36/2'; }, 4000));

  console.log('\n--- 6. a restart while ON ---');
  {
    const { BSON } = require('mongodb');
    const names = ['settings', 'publishFreezeSnapshots', 'matchRecords', 'balls', 'leagues', 'matchPanelStates'];
    const dump = { collections: {}, status: { changedAt: on.json.changedAt, changedBy: on.json.changedBy }, frozenScore: '24/1', frozenApis: during };
    for(const n of names) dump.collections[n] = await mem.collection(n).find({}).toArray();
    ok('…the frozen versions are kept in the database', dump.collections.publishFreezeSnapshots.some(k => k.kind === 'room' && k.key === 'room-' + T1)
      && dump.collections.publishFreezeSnapshots.some(k => k.kind === 'record') && dump.collections.publishFreezeSnapshots.some(k => k.kind === 'league'),
      text(dump.collections.publishFreezeSnapshots.map(k => k.kind + ':' + k.key)));
    const file = path.join(require('os').tmpdir(), `freeze-dump-${process.pid}.json`);
    fs.writeFileSync(file, BSON.EJSON.stringify(dump, { relaxed: false }));
    const child = spawn(process.execPath, [__filename, '--restart', file], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let outText = '', errText = '';
    child.stdout.on('data', (c) => { outText += c; });
    child.stderr.on('data', (c) => { errText += c; });
    const code = await new Promise((resolve) => { const t = setTimeout(() => { child.kill(); resolve('timeout'); }, 60000); child.on('exit', (c) => { clearTimeout(t); resolve(c); }); });
    fs.unlinkSync(file);
    const results = outText.split('\n').filter(l => l.startsWith('RESULT ')).map(l => JSON.parse(l.slice(7)));
    ok('a second server started on the same database', code === 0 && results.length >= 5, `exit ${code} ${errText.slice(-400)}`);
    results.forEach(r => ok(r.name, r.ok, r.info));
  }

  /* ---------------- OFF ---------------- */
  console.log('\n--- 4. OFF: the latest, once ---');
  const pubPages = [ovA, ovAls, ledA, ovB, ovC, lateA, lateAls, lateB, lateG];
  const markOff = pubPages.map(p => p.so.got.length);
  const panelsBefore = [panelA, laptop2, panelB].map(p => [p.so.got.length, p.drops.length]);
  const off = await admin({ frozen: false, key: KEY2 }, 'tok-owner');
  eq('the owner turns it OFF: saved, the two matches that moved are published', [off.status, off.json.frozen, off.json.changed, off.json.republished, (await settingsDoc()).frozen], [200, false, true, 2, false]);
  ok('every public page of match A now shows the latest score', await until(() => [ovA, ovAls, ledA, lateA, lateAls, lateG].every(p => pubScore(p.last()) === '36/2')),
    [ovA, ovAls, ledA, lateA, lateAls, lateG].map(p => pubScore(p.last())).join(' '));
  ok('…and of match B', await until(() => [ovB, lateB].every(p => pubScore(p.last()) === '52/1')));
  eq('…exactly the state the scorer has — the overlay that takes patches too, byte for byte', [text(ovA.last()), text(ovAls.last()), text(lateAls.last())], [text(laptop2.last()), text(laptop2.last()), text(laptop2.last())]);
  await sleep(400);
  const afterOff = pubPages.map((p, i) => p.so.got.slice(markOff[i]).filter(g => g.ev === 'liveCricketScore' || g.ev === 'ls:patch').map(g => g.ev === 'ls:patch' ? 'patch b=' + g.data.b : 'whole'));
  eq('…one message each — the latest whole state, never the balls in between replayed (and nothing to the match that did not move)', afterOff,
    [['whole'], ['patch b=0'], ['whole'], ['patch b=0'], [], ['whole'], ['patch b=0'], ['whole'], ['whole']]);
  eq('…the graphic on air and the graphic settings are the scorer\'s again', [(ovA.of('cricketGraphicState').slice(-1)[0] || {}).data.gid === (laptop2.of('cricketGraphicState').slice(-1)[0] || {}).data.gid, (ovA.of('cricketGraphicPrefs').slice(-1)[0] || {}).data.introDur], [true, 30]);
  eq('the panels did not reconnect and were sent nothing extra', [panelA, laptop2, panelB].map((p, i) => [p.so.got.length === panelsBefore[i][0] || p.so.got.slice(panelsBefore[i][0]).every(g => !/^(liveCricketScore|ls:patch)$/.test(g.ev)), p.drops.length]), [[true, 0], [true, 0], [true, 0]]);
  const afterApis = await publicApis(port);
  eq('the public APIs show everything stored meanwhile: FRZ-T1 4 balls, FRZ-S1 2 balls, both FRZ-T1 and FRZ-T2 live',
    [afterApis.balls.length, afterApis.singleBalls.length, afterApis.tournament.live.matches.map(m => m.matchId), afterApis.match.scoreA && afterApis.match.scoreA.runs], [4, 2, [T1, T2], 14]);
  ok('…no ball twice', new Set(afterApis.balls.map(b => `${b.over}.${b.ballInOver}`)).size === afterApis.balls.length);

  console.log('\n--- after: publishing as always ---');
  const n0 = ovAls.of('ls:patch').length;
  panelA.send(matchState(T1, 40, 2, 16));
  ok('the next ball reaches every overlay at once, the patch-takers as a patch', await until(() => [ovA, ovAls, ledA].every(p => pubScore(p.last()) === '40/2')) && ovAls.of('ls:patch').slice(n0).every(g => g.data.b !== 0));
  eq('OFF again: nothing to do', (await admin({ frozen: false, key: KEY2 }, 'tok-owner')).json.changed, false);

  console.log('\n--- 9b. wrong passwords, again and again ---');
  {
    let tries = 0, last = 0;
    while (tries < 6 && (last = (await keyApi('unlock', { key: 'guess-' + tries }, 'tok-owner')).status) === 401) tries++;
    const right = await keyApi('unlock', { key: KEY2 }, 'tok-owner');
    eq('after five wrong ones in 15 minutes: 429 — even for the right one, and the switch cannot be changed', [last, right.status, (await admin({ frozen: true, key: KEY2 }, 'tok-owner')).status, (await settingsDoc()).frozen], [429, 429, 429, false]);
  }
  await Promise.all([...all, lateA, lateAls, lateB, lateG, resumeA].map(p => p.so.close()));
}

if(process.argv[2] === '--restart'){
  restartChild(process.argv[3]).catch((e) => { console.error(e); process.exit(1); });
} else {
  (async () => {
    await moduleChecks();
    await serverChecks();
    // (the clip this test sent, as the server keeps it on disk)
    try { fs.rmSync(path.join(__dirname, '..', '..', 'clips', T1), { recursive: true, force: true }); } catch(e){}
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  })().catch((e) => { console.error(e); process.exit(1); });
}
