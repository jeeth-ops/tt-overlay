// 🎯 BOWLER PROFILE & PITCH MAP — the server side (pitch-map.js is the
// module both panels inline; server.js only stores what it cleans).
//
//   PART 1 — server.js functions, cut out of the file (never copied):
//     • sanitizePitch: a spot in metres is kept (rounded, clamped, line and
//       length worked out again); a full toss is its own kind; anything else
//       is dropped
//     • setBallPitch: onto that delivery only, never the score; a ball not
//       stored yet → retry; a bad spot → refused for good; an undone ball
//       (or one moved to ballsArchive) → let go
//     • the public ball log, a recovery restore and both panel-state
//       rebuilds (resume / a correction) keep each delivery's spot; a
//       penalty never has one; the match lock covers setBallPitch
//   PART 2 — the REAL server.js (test/server-boot.js, in-memory MongoDB):
//     • logBall stores a spot that came with the ball; setBallPitch sets,
//       moves and clears it; undo → let go
//     • POST /api/players/bowling: on the player's own profile (by id, an id
//       made offline, a name), cleaned; null clears; one player at a time;
//       another account's player left alone; 401 / 403
//     • POST /api/players/bowling/lookup: read-only, in the order asked,
//       follows merges (mergedInto, a removed duplicate's forwarding record),
//       a surviving profile never told reads a merged duplicate's (but not
//       one the scorer cleared), two players sharing a name never borrow each
//       other's, another account's player is never read
//     • Player Merge & Management: the master keeps a duplicate's profile
//
//   node test/cricket/pitch-map-server-test.js
const H = require('./server-harness.js');
const PM = require('../../pitch-map.js');

let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const src = H.src;
const fnFrom = (names, deps) => new Function(...Object.keys(deps), names.map(n => H.grab(n)).join('\n') + '\nreturn { ' + names.join(', ') + ' };')(...Object.values(deps));

async function unitSuite(){
  console.log('\n######## PART 1 — server.js functions ########');
  const { sanitizePitch } = fnFrom(['sanitizePitch'], { PitchMap: PM });
  eq('a spot in metres is kept, rounded to the centimetre, its line and length worked out', sanitizePitch({ x: -0.2345, y: 6.789, hand: 'R', k: 'pace', line: 'evil', length: 'evil' }),
    { x: -0.23, y: 6.79, hand: 'R', k: 'pace', line: 'outoff', length: 'good', v: 1 });
  eq('a left-hander: the same spot is outside LEG', sanitizePitch({ x: -0.2345, y: 6.789, hand: 'L', k: 'pace' }).line, 'outleg');
  eq('a spinner\'s scale: 4 m is a good length, not full', sanitizePitch({ x: 0, y: 4, hand: 'R', k: 'spin' }).length, 'good');
  eq('off the pitch → held at the edge', [sanitizePitch({ x: 9, y: 40, hand: 'R', k: 'pace' }).x, sanitizePitch({ x: 9, y: 40, hand: 'R', k: 'pace' }).y], [1.75, 22.5]);
  eq('a full toss has no spot — its own kind', sanitizePitch({ ft: true, hand: 'L', k: 'spin', x: 3 }), { ft: true, hand: 'L', k: 'spin', line: null, length: 'fulltoss', v: 1 });
  eq('anything else is dropped (no free text ever stored)', [sanitizePitch(null), sanitizePitch('good'), sanitizePitch({ x: 'abc', y: 1 }), sanitizePitch({ x: 1 }), sanitizePitch([1, 2])], [null, null, null, null, null]);

  // the socket handler itself, cut out of server.js
  const start = src.indexOf("socket.on('setBallPitch'");
  const open = src.indexOf('{', src.indexOf('=>', start));
  let depth = 0, end = open;
  for(let j = open; j < src.length; j++){ if(src[j] === '{') depth++; else if(src[j] === '}'){ depth--; if(depth === 0){ end = j; break; } } }
  const body = src.slice(open, end + 1);
  const balls = H.coll([{ matchId: 'M1', ballUid: 'u1', kind: '2', runs: 2, innings: 1, over: 0, ballInOver: 1 }, { matchId: 'M1', ballUid: 'u2', kind: 'Wd', runs: 1, innings: 1, over: 0, ballInOver: 1 }]);
  const archive = H.coll([{ matchId: 'M1', ballUid: 'gone1', kind: '4', runs: 4 }]);
  const undone = new Set(['M1|u9']);
  const handler = new Function('ballsCollection', 'ballsArchiveCollection', 'safeMatchId', 'sanitizePitch', 'isBallUndone', 'matchIdForClient', 'return async (data, ack) => ' + body)(
    balls, archive, (id) => id ? String(id) : null, sanitizePitch, (m, u) => undone.has(m + '|' + u), null);
  const call = (d) => new Promise(r => handler(d, r));
  let ack = await call({ matchId: 'M1', ballUid: 'u1', pitch: { x: 0.12, y: 7.1, hand: 'R', k: 'pace' } });
  eq('setBallPitch: onto that delivery only — never the score', [ack.ok, balls.docs[0].pitch && balls.docs[0].pitch.length, balls.docs[0].runs, balls.docs[0].kind, !!balls.docs[1].pitch], [true, 'good', 2, '2', false]);
  ack = await call({ matchId: 'M1', ballUid: 'u2', pitch: { x: -1.2, y: 1.0, hand: 'R', k: 'pace' } });
  eq('…the wide that shares 0.1 with it gets its own spot, by its own id', [ack.ok, balls.docs[1].pitch.line, balls.docs[0].pitch.line], [true, 'wideoff', 'leg']);
  ack = await call({ matchId: 'M1', ballUid: 'not-yet', pitch: { x: 0, y: 5, hand: 'R', k: 'pace' } });
  eq('a ball not stored yet → retry later', [ack.ok, ack.retry], [false, true]);
  ack = await call({ matchId: 'M1', ballUid: 'u1', pitch: { x: 'evil' } });
  eq('a bad spot is refused, never retried, and the stored one stays', [ack.ok, ack.retry, balls.docs[0].pitch.length], [false, false, 'good']);
  ack = await call({ matchId: 'M1', ballUid: 'u9', pitch: { x: 0, y: 5, hand: 'R', k: 'pace' } });
  eq('a ball undone on the panel → let go (the queue drops it)', [ack.ok, ack.undone], [true, true]);
  ack = await call({ matchId: 'M1', ballUid: 'gone1', pitch: { x: 0, y: 5, hand: 'R', k: 'pace' } });
  eq('a ball moved to ballsArchive → let go too', [ack.ok, ack.undone], [true, true]);
  ack = await call({ matchId: 'M1', pitch: { x: 0, y: 5 } });
  eq('no ball id → refused for good', [ack.ok, ack.retry], [false, false]);
  eq('the match lock covers setBallPitch (it writes to a match)', [/MATCH_LOCKED_EVENTS = new Set\(\[[^\]]*'setBallPitch'/.test(src), /MATCH_ID_EVENTS = new Set\(\[[^\]]*'setBallPitch'/.test(src)], [true, true]);

  const shotDeps = { PitchMap: PM, SHOT_ZONES: new Function(H.grabConst('SHOT_ZONES') + '; return SHOT_ZONES;')() };
  const { mapBallForPublic } = fnFrom(['sanitizeShot', 'sanitizePitch', 'normalizeKindForPublic', 'mapBallForPublic'], shotDeps);
  eq('the public ball log carries the spot', mapBallForPublic(balls.docs[0]).pitch, { x: 0.12, y: 7.1, hand: 'R', k: 'pace', line: 'leg', length: 'good', v: 1 });
  eq('…and a ball without one reads exactly as before', Object.keys(mapBallForPublic({ ballUid: 'x', kind: '1', runs: 1, over: 0, ballInOver: 2 })).includes('pitch'), false);

  const { ballDocsFromPanelState } = fnFrom(['personName', 'playerKey', 'sanitizeShot', 'sanitizePitch', 'ballDocsFromPanelState'], shotDeps);
  const docs = ballDocsFromPanelState({ ballLog: [
    { over: '0.1', ballType: '4', runs: 4, pitch: { x: 0.3, y: 9, hand: 'L', k: 'pace' } },
    { over: '0.2', ballType: '0', runs: 0 },
    { over: '0.2', ballType: 'PEN', runs: 5, pitch: { x: 0, y: 5 } }
  ] }, 'R7', 'U1');
  eq('a recovery restore keeps each delivery\'s spot; one without stays without; a penalty never has one', docs.map(d => d.pitch ? d.pitch.length : null), ['back', null, null]);

  const more = { PitchMap: PM, Map };
  const rebuild = fnFrom(['sanitizePitch', 'oversStrToBallsCount', 'cleanStreamMoreDays', 'panelStateFromSavedMatch', 'panelStateFromMatchRecord'], more);
  const stored = [
    { ballUid: 'a1', innings: 1, over: 0, ballInOver: 1, kind: '1', runs: 1, battingTeam: 'A', striker: 'Ishaan Verma', nonStriker: 'Nikhil Rao', bowler: 'Arjun Mehra', pitch: { x: -0.1, y: 7, hand: 'R', k: 'pace' } },
    { ballUid: 'a2', innings: 1, over: 0, ballInOver: 2, kind: '0', runs: 0, battingTeam: 'A', striker: 'Nikhil Rao', nonStriker: 'Ishaan Verma', bowler: 'Arjun Mehra' },
    { ballUid: 'a3', innings: 1, over: 0, ballInOver: 3, kind: '4', runs: 4, battingTeam: 'A', striker: 'Nikhil Rao', nonStriker: 'Ishaan Verma', bowler: 'Arjun Mehra' }
  ];
  const rec = { teamA: { name: 'Blue' }, teamB: { name: 'Gold' }, scoreA: { runs: 5, wickets: 0, overs: '0.3' }, scoreB: { runs: 0, wickets: 0, overs: '0.0' }, battingCard: { A: [], B: [] }, bowlingCard: { A: [], B: [] } };
  const resumed = rebuild.panelStateFromSavedMatch(rec, stored, 3);
  eq('Resume (a saved match back into the panel) keeps the spots', resumed.ballLog.map(e => e.pitch ? e.pitch.length : null), ['good', null, null]);
  const previous = { ballLog: [{ deliveryId: 'a2', pitch: { x: 0.5, y: 3, hand: 'L', k: 'pace' } }, { deliveryId: 'zz', pitch: { x: 0, y: 3, hand: 'R', k: 'pace' } }] };
  const corrected = rebuild.panelStateFromMatchRecord({ ...rec, inningsArchive: [] }, stored, previous);
  eq('a correction keeps the stored spots, and one only the live ball log had (same delivery id)', corrected.ballLog.map(e => e.pitch ? [e.deliveryId, e.pitch.line, e.pitch.length] : null),
    [['a1', 'off', 'good'], ['a2', 'outoff', 'full'], null]);
}

async function serverSuite(){
  console.log('\n######## PART 2 — the real server.js ########');
  const { bootServer, request } = require('../server-boot.js');
  const { connect } = require('../socketio-polling-client.js');
  const F = require('../player-identity-fixtures.js');
  const OWNER = 'U1', OTHER = 'U2';
  const P = (playerId, name, extra, owner) => Object.assign({ playerId, ownerUid: owner || OWNER, nameKeys: [String(name).toLowerCase()], displayName: name, createdAt: 1, updatedAt: 1 }, extra || {});
  const LAO = { arm: 'L', type: 'lao', typeOther: '', variations: ['armball'], extra: [] };
  const seed = async (mem) => {
    const c = mem.collection('players');
    for(const d of [
      P('AM1', 'Arjun Mehra', { bowling: { arm: 'R', type: 'fastmed', typeOther: '', variations: ['yorker'], extra: [] }, bowlingAt: 10 }),
      P('AM0', 'Arjun Mehraa', { nameKeys: ['#merged:AM0'], mergedInto: 'AM1', bowling: { arm: 'R', type: 'medium', typeOther: '', variations: [], extra: [] }, bowlingAt: 20 }),
      P('DV1', 'Dev Malhotra'),
      P('DV2', 'Dev Malhothra', { nameKeys: ['#merged:DV2'], mergedInto: 'DV1', bowling: { arm: 'R', type: 'legspin', typeOther: '', variations: ['googly'], extra: [] }, bowlingAt: 5 }),
      P('RB1', 'Rohan Bhatt', { bowling: null, bowlingAt: 30 }),
      P('RB2', 'Rohan Bhat', { nameKeys: ['#merged:RB2'], mergedInto: 'RB1', bowling: { arm: 'R', type: 'offspin', typeOther: '', variations: [], extra: [] }, bowlingAt: 1 }),
      P('YK1', 'Yash Kulkarni', { bowling: { arm: 'R', type: 'offspin', typeOther: '', variations: [], extra: [] } }),
      P('YK2', 'Yash Kulkarni (B)'),
      P('OT1', 'Other Account Bowler', { bowling: { arm: 'L', type: 'fast', typeOther: '', variations: [], extra: [] } }, OTHER),
      P('KS1', 'Kabir Sethi'),
      P('KS2', 'Kabir Sethhi', { bowling: LAO, bowlingAt: 7 })
    ]) await c.insertOne(d);
    await mem.collection('playerTombstones').insertOne({ _id: 'tomb:' + OWNER + ':GONE1', ownerUid: OWNER, playerId: 'GONE1', mergedInto: 'AM1', names: ['Arjun M'], at: 1 });
  };
  const { port, mem } = await bootServer({ idTokens: F.idTokens, users: { [OWNER]: F.idTokens[F.TOK.owner].email, S9: 'not-a-creator' }, seed });
  const call = (method, url, body, headers) => request(port, method, url, body, headers);
  const players = () => mem.collection('players');

  console.log('\n=== logBall / setBallPitch over the socket ===');
  const ROOM = 'PM' + Math.random().toString(36).slice(2, 6).toUpperCase();
  const s = await connect(port, { uid: ROOM });
  const ball = (uid, n, kind, runs, extra) => s.emitAck('logBall', Object.assign({ matchId: ROOM, uid: OWNER, ballUid: uid, innings: 1, over: 0, ballInOver: n, kind, runs, battingTeam: 'A',
    striker: 'Ishaan Verma', nonStriker: 'Nikhil Rao', bowler: 'Arjun Mehra', bowlerId: 'AM1', timestamp: 1762400000000 + n * 1000 }, extra || {}));
  await ball('d1', 1, '0', 0, { pitch: { x: 0.1234, y: 1.4, hand: 'R', k: 'pace' } });
  await ball('d2', 2, '1', 1);
  await ball('d3', 3, '4', 4, { pitch: { x: 'nonsense' } });
  await ball('d4', 4, '0', 0, { pitch: { ft: true, hand: 'R', k: 'pace' } });
  await ball('p1', 4, 'PEN', 5, { pitch: { x: 0, y: 6, hand: 'R', k: 'pace' }, penalty: { runs: 5, awardedTo: 'BATTING', team: 'A' } });
  const row = async (uid) => (await mem.collection('balls').findOne({ matchId: ROOM, ballUid: uid })) || {};
  eq('logBall: a spot that came with the ball is stored, cleaned', (await row('d1')).pitch, { x: 0.12, y: 1.4, hand: 'R', k: 'pace', line: 'leg', length: 'yorker', v: 1 });
  eq('…a ball without one has none; a bad one is dropped; a full toss is kept; a penalty never has one', [(await row('d2')).pitch, (await row('d3')).pitch, ((await row('d4')).pitch || {}).length, (await row('p1')).pitch], [undefined, undefined, 'fulltoss', undefined]);
  let ack = await s.emitAck('setBallPitch', { matchId: ROOM, ballUid: 'd2', pitch: { x: -0.3, y: 7.2, hand: 'R', k: 'pace' } });
  const d2 = await row('d2');
  eq('setBallPitch: the spot goes onto that delivery; its runs and kind are untouched', [ack && ack.ok, d2.pitch && d2.pitch.line, d2.pitch && d2.pitch.length, d2.runs, d2.kind], [true, 'outoff', 'good', 1, '1']);
  ack = await s.emitAck('setBallPitch', { matchId: ROOM, ballUid: 'd2', pitch: { x: -0.3, y: 11, hand: 'R', k: 'pace' } });
  eq('…moved: replaced, not added', [(await row('d2')).pitch.length, (await mem.collection('balls').find({ matchId: ROOM, ballUid: 'd2' }).toArray()).length], ['short', 1]);
  ack = await s.emitAck('setBallPitch', { matchId: ROOM, ballUid: 'd2', pitch: null });
  eq('…cleared: the field is gone, the ball stays', [ack && ack.ok, 'pitch' in (await row('d2')), (await row('d2')).runs], [true, false, 1]);
  ack = await s.emitAck('setBallPitch', { matchId: ROOM, ballUid: 'never-sent', pitch: { x: 0, y: 5, hand: 'R', k: 'pace' } });
  eq('a ball not stored yet → retry', [ack && ack.ok, ack && ack.retry], [false, true]);
  await s.emitAck('undoBall', { matchId: ROOM, ballUid: 'd4' });
  ack = await s.emitAck('setBallPitch', { matchId: ROOM, ballUid: 'd4', pitch: { x: 0, y: 5, hand: 'R', k: 'pace' } });
  eq('an undone ball → let go, and nothing comes back', [ack && ack.ok, ack && ack.undone, !!(await mem.collection('balls').findOne({ matchId: ROOM, ballUid: 'd4' }))], [true, true, false]);
  await s.close();

  console.log('\n=== POST /api/players/bowling ===');
  const save = (list, uid) => call('POST', '/api/players/bowling' + (uid === null ? '' : '?uid=' + (uid || OWNER)), { players: list });
  eq('signed out → 401; an account that is not a tournament creator → 403', [(await save([{ id: 'AM1', profile: LAO }], null)).status, (await save([{ id: 'AM1', profile: LAO }], 'S9')).status], [401, 403]);
  const before = await players().findOne({ playerId: 'AM1' });
  let r = await save([
    { id: 'AM1', name: 'Arjun Mehra', profile: { arm: 'R', type: 'fastmed', variations: ['yorker', 'bouncer', '<script>', 'yorker'], extra: ['Knuckle ball', '<b>x</b>', 'Yorker'] } },
    { name: 'Tanmay Ghosh', profile: { arm: 'R', type: 'medfast', variations: ['cutter'] } },
    { id: 'p-new-1', name: 'Samar Joshi', profile: { arm: 'R', type: 'lawrist' } },
    { id: 'AM0', name: 'Arjun Mehraa', profile: { arm: 'R', type: 'fast', variations: [] } },
    { id: 'OT1', name: 'Other Account Bowler', profile: LAO },
    { id: 'YK1', profile: 'offspin' },
    { profile: LAO }
  ]);
  const res = r.json || {};
  eq('each player answered on its own, in the order sent', (res.players || []).map(p => p.ok), [true, true, true, true, false, false, false]);
  eq('…success only when every one was stored', res.success, false);
  const am1 = await players().findOne({ playerId: 'AM1' });
  eq('stored cleaned: known variations once, the scorer\'s own kept (no markup); own words for a listed one read as it', res.players[0].profile, { arm: 'R', type: 'fastmed', typeOther: '', variations: ['yorker', 'bouncer', 'knuckle'], extra: ['x'] });
  eq('…on the player\'s own profile (by id), with when it was set', [res.players[0].playerId, typeof am1.bowlingAt], ['AM1', 'number']);
  eq('…nothing else on the profile changed', [am1.displayName, am1.nameKeys, am1.playerId], [before.displayName, before.nameKeys, before.playerId]);
  const tg = await players().findOne({ ownerUid: OWNER, nameKeys: 'tanmay ghosh' });
  eq('a name with no id: found or made, as every other player route does', [!!tg, tg && tg.bowling && tg.bowling.type, res.players[1].playerId === (tg && tg.playerId)], [true, 'medfast', true]);
  const sj = await players().findOne({ playerId: 'p-new-1' });
  eq('an id made offline: the profile is made under that same id', [!!sj, sj && sj.ownerUid, sj && sj.nameKeys, sj && sj.bowling], [true, OWNER, ['samar joshi'], { arm: 'L', type: 'lawrist', typeOther: '', variations: [], extra: [] }]);
  eq('a merged-away id writes to the surviving profile', [res.players[3].playerId, (await players().findOne({ playerId: 'AM1' })).bowling.type, (await players().findOne({ playerId: 'AM0' })).bowling.type], ['AM1', 'fast', 'medium']);
  eq('another account\'s player is left alone', [(await players().findOne({ playerId: 'OT1' })).bowling.type, (await players().find({ playerId: 'OT1' }).toArray()).length], ['fast', 1]);
  eq('no profile, or not a profile → refused for that player only', [res.players[5].error, res.players[6].error], ['profile required', 'a player is required']);
  r = await save([{ id: 'p-new-1', name: 'Samar Joshi', profile: null }]);
  eq('null clears it (told: nothing), the player stays', [r.json.success, (await players().findOne({ playerId: 'p-new-1' })).bowling, !!(await players().findOne({ playerId: 'p-new-1' }))], [true, null, true]);

  console.log('\n=== POST /api/players/bowling/lookup ===');
  await save([{ id: 'AM1', name: 'Arjun Mehra', profile: { arm: 'R', type: 'fastmed', variations: ['yorker'] } }]);
  const look = (list, uid) => call('POST', '/api/players/bowling/lookup' + (uid === null ? '' : '?uid=' + (uid || OWNER)), { players: list });
  eq('signed out → 401; not a creator → 403', [(await look([{ id: 'AM1' }], null)).status, (await look([{ id: 'AM1' }], 'S9')).status], [401, 403]);
  const count = (await players().find({}).toArray()).length;
  r = await look([
    { id: 'AM1', name: 'Arjun Mehra' }, { id: 'AM0' }, { id: 'GONE1' }, { id: 'DV1' }, { id: 'DV2' }, { id: 'RB1' },
    { id: 'YK2', name: 'Yash Kulkarni' }, { name: 'Yash Kulkarni' }, { id: 'OT1' }, { name: 'Nobody Here' }, { id: 'ghost-id', name: 'Ghost Player' }, { name: 'Tanmay  Ghosh' }
  ]);
  const got = (r.json.players || []).map(p => [p.playerId, p.profile ? p.profile.type : null]);
  eq('in the order asked', (r.json.players || []).map(p => p.id || p.name), ['AM1', 'AM0', 'GONE1', 'DV1', 'DV2', 'RB1', 'YK2', 'Yash Kulkarni', 'OT1', 'Nobody Here', 'ghost-id', 'Tanmay Ghosh']);
  eq('by id; a merged-away id and a removed duplicate\'s forwarding record read the surviving profile', got.slice(0, 3), [['AM1', 'fastmed'], ['AM1', 'fastmed'], ['AM1', 'fastmed']]);
  eq('a surviving profile never told reads the duplicate merged into it', got.slice(3, 5), [['DV1', 'legspin'], ['DV1', 'legspin']]);
  eq('…but not when the scorer cleared it on purpose', got[5], ['RB1', null]);
  eq('two players sharing a name never borrow each other\'s profile (the id decides)', [got[6], got[7]], [['YK2', null], ['YK1', 'offspin']]);
  eq('another account\'s player is never read; unknown players read nothing', [got[8], got[9], got[10]], [[null, null], [null, null], [null, null]]);
  eq('a name is matched the same way as everywhere (spaces collapsed)', got[11][1], 'medfast');
  eq('read-only: the lookup made no player', (await players().find({}).toArray()).length, count);

  console.log('\n=== Player Merge & Management keeps it ===');
  const auth = { Authorization: 'Bearer ' + F.TOK.owner };
  const pv = await call('POST', '/api/player-identity/preview', { kind: 'merge', primaryId: 'KS1', mergeIds: ['KS2'] }, auth);
  eq('preview: allowed', [pv.status, pv.json && pv.json.canExecute], [200, true]);
  const ex = await call('POST', '/api/player-identity/execute', { opId: pv.json.opId, acknowledged: true }, auth);
  let op = null;
  for(let i = 0; i < 200 && ex.status === 200; i++){
    const o = await call('GET', `/api/player-identity/ops/${pv.json.opId}`, null, auth);
    if(o.json && o.json.op && !['running', 'previewed'].includes(o.json.op.status)){ op = o.json.op; break; }
    await sleep(50);
  }
  eq('the merge completes', [ex.status, op && op.status], [200, 'completed']);
  eq('the master, never told, keeps the duplicate\'s bowling profile', (await players().findOne({ playerId: 'KS1' })).bowling, LAO);
  r = await look([{ id: 'KS1' }, { id: 'KS2', name: 'Kabir Sethhi' }]);
  eq('…and a laptop still holding the removed id reads it through the master', (r.json.players || []).map(p => [p.playerId, p.profile && p.profile.type]), [['KS1', 'lao'], ['KS1', 'lao']]);
}

(async () => {
  await unitSuite();
  await serverSuite();
  console.log(`\n================ ${pass} passed, ${fail} failed ================`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log(e); process.exit(1); });
