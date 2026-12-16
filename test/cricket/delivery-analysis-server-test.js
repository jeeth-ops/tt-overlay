// 🏏 DELIVERY ANALYSIS — the server side (delivery-analysis.js is the module
// both panels inline; server.js only stores what it cleans).
//
//   PART 1 — server.js functions, cut out of the file (never copied):
//     • sanitizeAnalysis: the module's own cleaning — known words only, own
//       words without markup, what the response rules out dropped (a ball
//       left has no shot and no direction), a direction's region worked out
//       again from its spot; anything else is nothing
//     • setBallAnalysis: onto that delivery only, never the score; a ball not
//       stored yet → retry; a bad analysis → refused for good; an undone ball
//       (or one moved to ballsArchive) → let go
//     • the public ball log, a recovery restore and both panel-state rebuilds
//       (resume / a correction) keep each delivery's analysis; a penalty
//       never has one; the match lock covers setBallAnalysis
//   PART 2 — the REAL server.js (test/server-boot.js, in-memory MongoDB):
//     • logBall stores an analysis that came with the ball; setBallAnalysis
//       sets, replaces and clears it; the pitch spot and the wagon wheel's
//       spot stay their own fields; undo → let go
//
//   node test/cricket/delivery-analysis-server-test.js
const H = require('./server-harness.js');
const PM = require('../../pitch-map.js');
const DA = require('../../delivery-analysis.js');

let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const src = H.src;
const fnFrom = (names, deps) => new Function(...Object.keys(deps), names.map(n => H.grab(n)).join('\n') + '\nreturn { ' + names.join(', ') + ' };')(...Object.values(deps));
const strip = (a) => { if(!a) return a; const o = { ...a }; delete o.at; return o; };

async function unitSuite(){
  console.log('\n######## PART 1 — server.js functions ########');
  const { sanitizeAnalysis } = fnFrom(['sanitizeAnalysis'], { DeliveryAnalysis: DA });
  eq('the words a scorer tapped are kept, one tag a group',
    strip(sanitizeAnalysis({ side: 'around', swing: 'outswing', seam: 'seamaway', pace: 'slower', response: 'controlled', shot: 'coverdrive', dir: { x: -0.84, y: 0.11, hand: 'R' }, at: 1762400000123.4 })),
    { side: 'around', swing: 'outswing', seam: 'seamaway', pace: 'slower', response: 'controlled', shot: 'coverdrive', dir: { x: -0.84, y: 0.11, hand: 'R', region: 'cover', depth: 'deep' }, v: 1 });
  eq('…and when it was last changed, as a whole number', sanitizeAnalysis({ side: 'over', at: 1762400000123.4 }).at, 1762400000123);
  eq('a tag in the wrong group, an unknown word, markup → dropped; own words kept without markup',
    strip(sanitizeAnalysis({ side: 'sideways', swing: 'googly', spin: 'googly', seam: '<script>', varText: '<b>Wobble</b> seam', response: 'evil', type: 'bouncer' })),
    { spin: 'googly', varText: 'Wobble seam', type: 'bouncer', v: 1 });
  eq('a ball left: no shot and no direction, whatever was sent', strip(sanitizeAnalysis({ response: 'left', shot: 'pull', dir: { x: 0.5, y: 0.1, hand: 'R' } })), { response: 'left', v: 1 });
  eq('played and missed: the stroke tried, never a direction', strip(sanitizeAnalysis({ response: 'playmiss', shot: 'coverdrive', dir: { x: -0.6, y: 0.2, hand: 'R' } })), { response: 'playmiss', shot: 'coverdrive', v: 1 });
  eq('an edge: which edge and where it went; a stroke played: never an edge',
    [strip(sanitizeAnalysis({ response: 'edged', edge: 'outside', dir: { region: 'thirdman' } })), strip(sanitizeAnalysis({ response: 'controlled', edge: 'outside' }))],
    [{ response: 'edged', edge: 'outside', dir: { x: null, y: null, hand: 'R', region: 'thirdman', depth: null }, v: 1 }, { response: 'controlled', v: 1 }]);
  eq('a direction\'s region is worked out again from its spot — never taken as sent',
    sanitizeAnalysis({ response: 'aggressive', dir: { x: 0.6, y: 0.2, hand: 'R', region: 'cover', depth: 'inner' } }).dir, { x: 0.6, y: 0.2, hand: 'R', region: 'midwicket', depth: 'deep' });
  eq('…for a left-hander the same spot is on the off side (the drawing is mirrored)', [sanitizeAnalysis({ response: 'aggressive', dir: { x: 0.6, y: 0.2, hand: 'L' } }).dir.region, sanitizeAnalysis({ response: 'aggressive', dir: { x: -0.84, y: 0.11, hand: 'L' } }).dir.region], ['extracover', 'midwicket']);
  eq('nothing worth keeping → nothing', [sanitizeAnalysis(null), sanitizeAnalysis('over'), sanitizeAnalysis({}), sanitizeAnalysis({ side: 'evil', at: 5 }), sanitizeAnalysis([1])], [null, null, null, null, null]);

  // the socket handler itself, cut out of server.js
  const start = src.indexOf("socket.on('setBallAnalysis'");
  const open = src.indexOf('{', src.indexOf('=>', start));
  let depth = 0, end = open;
  for(let j = open; j < src.length; j++){ if(src[j] === '{') depth++; else if(src[j] === '}'){ depth--; if(depth === 0){ end = j; break; } } }
  const body = src.slice(open, end + 1);
  const balls = H.coll([{ matchId: 'M1', ballUid: 'u1', kind: '2', runs: 2, innings: 1, over: 0, ballInOver: 1, pitch: { x: 0, y: 7, hand: 'R', k: 'pace', line: 'off', length: 'good', v: 1 } },
    { matchId: 'M1', ballUid: 'u2', kind: 'Wd', runs: 1, innings: 1, over: 0, ballInOver: 1 }]);
  const archive = H.coll([{ matchId: 'M1', ballUid: 'gone1', kind: '4', runs: 4 }]);
  const undone = new Set(['M1|u9']);
  const handler = new Function('ballsCollection', 'ballsArchiveCollection', 'safeMatchId', 'sanitizeAnalysis', 'isBallUndone', 'matchIdForClient', 'return async (data, ack) => ' + body)(
    balls, archive, (id) => id ? String(id) : null, sanitizeAnalysis, (m, u) => undone.has(m + '|' + u), null);
  const call = (d) => new Promise(r => handler(d, r));
  let ack = await call({ matchId: 'M1', ballUid: 'u1', analysis: { side: 'over', swing: 'inswing', response: 'defended', shot: 'fwddef' } });
  eq('setBallAnalysis: onto that delivery only — never the score, never its pitch spot',
    [ack.ok, balls.docs[0].analysis && balls.docs[0].analysis.swing, balls.docs[0].runs, balls.docs[0].kind, balls.docs[0].pitch.length, !!balls.docs[1].analysis], [true, 'inswing', 2, '2', 'good', false]);
  ack = await call({ matchId: 'M1', ballUid: 'u2', analysis: { side: 'around' } });
  eq('…the wide that shares 0.1 with it gets its own, by its own id', [ack.ok, balls.docs[1].analysis.side, balls.docs[0].analysis.side], [true, 'around', 'over']);
  ack = await call({ matchId: 'M1', ballUid: 'not-yet', analysis: { side: 'over' } });
  eq('a ball not stored yet → retry later', [ack.ok, ack.retry], [false, true]);
  ack = await call({ matchId: 'M1', ballUid: 'u1', analysis: { side: 'evil' } });
  eq('a bad analysis is refused, never retried, and the stored one stays', [ack.ok, ack.retry, balls.docs[0].analysis.swing], [false, false, 'inswing']);
  ack = await call({ matchId: 'M1', ballUid: 'u9', analysis: { side: 'over' } });
  eq('a ball undone on the panel → let go (the queue drops it)', [ack.ok, ack.undone], [true, true]);
  ack = await call({ matchId: 'M1', ballUid: 'gone1', analysis: { side: 'over' } });
  eq('a ball moved to ballsArchive → let go too', [ack.ok, ack.undone], [true, true]);
  ack = await call({ matchId: 'M1', analysis: { side: 'over' } });
  eq('no ball id → refused for good', [ack.ok, ack.retry], [false, false]);
  eq('the match lock covers setBallAnalysis (it writes to a match)', [/MATCH_LOCKED_EVENTS = new Set\(\[[^\]]*'setBallAnalysis'/.test(src), /MATCH_ID_EVENTS = new Set\(\[[^\]]*'setBallAnalysis'/.test(src)], [true, true]);

  const shotDeps = { PitchMap: PM, DeliveryAnalysis: DA, SHOT_ZONES: new Function(H.grabConst('SHOT_ZONES') + '; return SHOT_ZONES;')() };
  const { mapBallForPublic } = fnFrom(['sanitizeShot', 'sanitizePitch', 'sanitizeAnalysis', 'normalizeKindForPublic', 'mapBallForPublic'], shotDeps);
  eq('the public ball log carries the analysis', strip(mapBallForPublic(balls.docs[0]).analysis), { side: 'over', swing: 'inswing', response: 'defended', shot: 'fwddef', v: 1 });
  eq('…and a ball without one reads exactly as before', Object.keys(mapBallForPublic({ ballUid: 'x', kind: '1', runs: 1, over: 0, ballInOver: 2 })).includes('analysis'), false);

  const { ballDocsFromPanelState } = fnFrom(['personName', 'playerKey', 'sanitizeShot', 'sanitizePitch', 'sanitizeAnalysis', 'ballDocsFromPanelState'], shotDeps);
  const docs = ballDocsFromPanelState({ ballLog: [
    { over: '0.1', ballType: '4', runs: 4, analysis: { side: 'around', response: 'aggressive', shot: 'pull' } },
    { over: '0.2', ballType: '0', runs: 0 },
    { over: '0.2', ballType: 'PEN', runs: 5, analysis: { side: 'over' } }
  ] }, 'R7', 'U1');
  eq('a recovery restore keeps each delivery\'s analysis; one without stays without; a penalty never has one', docs.map(d => d.analysis ? d.analysis.shot || d.analysis.side : null), ['pull', null, null]);

  const more = { PitchMap: PM, DeliveryAnalysis: DA, Map };
  const rebuild = fnFrom(['sanitizePitch', 'sanitizeAnalysis', 'oversStrToBallsCount', 'cleanStreamMoreDays', 'panelStateFromSavedMatch', 'panelStateFromMatchRecord'], more);
  const stored = [
    { ballUid: 'a1', innings: 1, over: 0, ballInOver: 1, kind: '1', runs: 1, battingTeam: 'A', striker: 'Ishaan Verma', nonStriker: 'Nikhil Rao', bowler: 'Arjun Mehra', analysis: { side: 'over', pace: 'offcutter' } },
    { ballUid: 'a2', innings: 1, over: 0, ballInOver: 2, kind: '0', runs: 0, battingTeam: 'A', striker: 'Nikhil Rao', nonStriker: 'Ishaan Verma', bowler: 'Arjun Mehra' },
    { ballUid: 'a3', innings: 1, over: 0, ballInOver: 3, kind: '4', runs: 4, battingTeam: 'A', striker: 'Nikhil Rao', nonStriker: 'Ishaan Verma', bowler: 'Arjun Mehra' },
    { ballUid: 'a4', innings: 1, over: 0, ballInOver: 3, kind: 'PEN', runs: 5, battingTeam: 'A', striker: 'Nikhil Rao', nonStriker: 'Ishaan Verma', bowler: 'Arjun Mehra', analysis: { side: 'over' } }
  ];
  const rec = { teamA: { name: 'Blue' }, teamB: { name: 'Gold' }, scoreA: { runs: 10, wickets: 0, overs: '0.3' }, scoreB: { runs: 0, wickets: 0, overs: '0.0' }, battingCard: { A: [], B: [] }, bowlingCard: { A: [], B: [] } };
  const resumed = rebuild.panelStateFromSavedMatch(rec, stored, 3);
  eq('Resume (a saved match back into the panel) keeps each analysis; a penalty never has one', resumed.ballLog.map(e => e.analysis ? e.analysis.pace || e.analysis.side : null), ['offcutter', null, null, null]);
  const previous = { ballLog: [{ deliveryId: 'a2', analysis: { side: 'around', response: 'left' } }, { deliveryId: 'zz', analysis: { side: 'over' } }] };
  const corrected = rebuild.panelStateFromMatchRecord({ ...rec, inningsArchive: [] }, stored, previous);
  eq('a correction keeps the stored analyses, and one only the live ball log had (same delivery id — never by over.ball)',
    corrected.ballLog.map(e => e.analysis ? [e.deliveryId, e.analysis.side, e.analysis.response || e.analysis.pace] : null),
    [['a1', 'over', 'offcutter'], ['a2', 'around', 'left'], null, null]);
  eq('…and the score it rebuilds is the same with or without them', corrected.ballLog.map(e => [e.over, e.ballType, e.runs, e.scoreAfter]),
    rebuild.panelStateFromMatchRecord({ ...rec, inningsArchive: [] }, stored.map(b => { const c = { ...b }; delete c.analysis; return c; }), null).ballLog.map(e => [e.over, e.ballType, e.runs, e.scoreAfter]));
}

async function serverSuite(){
  console.log('\n######## PART 2 — the real server.js ########');
  const { bootServer } = require('../server-boot.js');
  const { connect } = require('../socketio-polling-client.js');
  const F = require('../player-identity-fixtures.js');
  const OWNER = 'U1';
  const { port, mem } = await bootServer({ idTokens: F.idTokens, users: { [OWNER]: F.idTokens[F.TOK.owner].email } });

  console.log('\n=== logBall / setBallAnalysis over the socket ===');
  const ROOM = 'DA' + Math.random().toString(36).slice(2, 6).toUpperCase();
  const s = await connect(port, { uid: ROOM });
  const ball = (uid, n, kind, runs, extra) => s.emitAck('logBall', Object.assign({ matchId: ROOM, uid: OWNER, ballUid: uid, innings: 1, over: 0, ballInOver: n, kind, runs, battingTeam: 'A',
    striker: 'Ishaan Verma', nonStriker: 'Nikhil Rao', bowler: 'Arjun Mehra', bowlerId: 'AM1', timestamp: 1762400000000 + n * 1000 }, extra || {}));
  await ball('d1', 1, '0', 0, { analysis: { side: 'over', swing: 'outswing', response: 'beaten', shot: 'coverdrive' }, pitch: { x: 0.1, y: 7, hand: 'R', k: 'pace' } });
  await ball('d2', 2, '4', 4, { shot: { zone: 'cover', depth: 'deep', hand: 'R', x: -0.62, y: 0.25 } });
  await ball('d3', 3, '1', 1, { analysis: { side: 'evil' } });
  await ball('d4', 4, '0', 0);
  await ball('p1', 4, 'PEN', 5, { analysis: { side: 'over' }, penalty: { runs: 5, awardedTo: 'BATTING', team: 'A' } });
  const row = async (uid) => (await mem.collection('balls').findOne({ matchId: ROOM, ballUid: uid })) || {};
  const d1 = await row('d1');
  eq('logBall: an analysis that came with the ball is stored, cleaned (a ball beaten has no shot)', strip(d1.analysis), { side: 'over', swing: 'outswing', response: 'beaten', v: 1 });
  eq('…the pitch spot stays its own field', [d1.pitch && d1.pitch.length, d1.runs, d1.kind], ['good', 0, '0']);
  eq('…a ball without one has none; a bad one is dropped; a penalty never has one', [(await row('d2')).analysis, (await row('d3')).analysis, (await row('p1')).analysis], [undefined, undefined, undefined]);
  let ack = await s.emitAck('setBallAnalysis', { matchId: ROOM, ballUid: 'd2', analysis: { side: 'around', pace: 'slower', response: 'aggressive', shot: 'coverdrive' } });
  let d2 = await row('d2');
  eq('setBallAnalysis: onto that delivery; its runs, kind and wagon wheel spot are untouched',
    [ack && ack.ok, d2.analysis && d2.analysis.shot, d2.runs, d2.kind, d2.shot && d2.shot.zone], [true, 'coverdrive', 4, '4', 'cover']);
  eq('…no direction was copied from the wagon wheel (one record each)', 'dir' in d2.analysis, false);
  ack = await s.emitAck('setBallAnalysis', { matchId: ROOM, ballUid: 'd2', analysis: { side: 'around', pace: 'slower', response: 'controlled', shot: 'xcoverdrive' } });
  d2 = await row('d2');
  eq('…corrected: replaced, not added', [d2.analysis.response, d2.analysis.shot, (await mem.collection('balls').find({ matchId: ROOM, ballUid: 'd2' }).toArray()).length], ['controlled', 'xcoverdrive', 1]);
  ack = await s.emitAck('setBallAnalysis', { matchId: ROOM, ballUid: 'd2', analysis: null });
  eq('…cleared: the field is gone, the ball and its wagon wheel spot stay', [ack && ack.ok, 'analysis' in (await row('d2')), (await row('d2')).runs, (await row('d2')).shot.zone], [true, false, 4, 'cover']);
  ack = await s.emitAck('setBallAnalysis', { matchId: ROOM, ballUid: 'd2', analysis: { swing: 'banana' } });
  eq('a bad analysis → refused for good', [ack && ack.ok, ack && ack.retry, ack && ack.error], [false, false, 'bad-analysis']);
  ack = await s.emitAck('setBallAnalysis', { matchId: ROOM, ballUid: 'never-sent', analysis: { side: 'over' } });
  eq('a ball not stored yet → retry', [ack && ack.ok, ack && ack.retry], [false, true]);
  await s.emitAck('undoBall', { matchId: ROOM, ballUid: 'd4' });
  ack = await s.emitAck('setBallAnalysis', { matchId: ROOM, ballUid: 'd4', analysis: { side: 'over' } });
  eq('an undone ball → let go, and nothing comes back', [ack && ack.ok, ack && ack.undone, !!(await mem.collection('balls').findOne({ matchId: ROOM, ballUid: 'd4' }))], [true, true, false]);
  const all = await mem.collection('balls').find({ matchId: ROOM }).toArray();
  eq('the stored score never moved: kinds and runs of every delivery as logged', all.map(b => [b.ballUid, b.kind, b.runs]).sort(), [['d1', '0', 0], ['d2', '4', 4], ['d3', '1', 1], ['p1', 'PEN', 5]]);
  await s.close();
}

(async () => {
  await unitSuite();
  await serverSuite();
  console.log(`\n================ ${pass} passed, ${fail} failed ================`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log(e); process.exit(1); });
