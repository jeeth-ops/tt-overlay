/* Retired Hurt pressed by mistake — the REAL server code (joinRetiredHurtRows,
   clearRetiredHurtNote, fixRetiredHurtLine, panelStateFromMatchRecord —
   extracted from server.js by name) against an in-memory database.

   The case from a real match (names made up here): a batter was marked
   Retired Hurt by mistake at 2 (12), carried on on a NEW line from 0 and was
   bowled for 8 (18), so the scorecard showed her twice. Joining must leave
   one line, 10 (30), with her real dismissal, and change nothing else. In
   the same match another batter resumed her own line after the same
   mistake, so her line says "(retired hurt, returned)": removing that note
   must change nothing else either.

     node test/cricket/join-retired-hurt-server-test.js
*/
const { build, coll, clone } = require('./server-harness');

let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const ACTOR = 'the-owner';
const NAMES = ['personName', 'playerKey', 'safeMatchId', 'joinRetiredHurtRows', 'clearRetiredHurtNote', 'panelStateFromMatchRecord', 'oversStrToBallsCount', 'cleanStreamMoreDays',
  'deriveBallFacts', 'isSuperOverBall', 'buildLiveCardsFromBallsArray'];
const ASYNC = ['fixRetiredHurtLine'];

const TWICE = 'Asha Rao';     // retired hurt by mistake, then a new line from 0
const NOTE = 'Meera Iyer';    // retired hurt by mistake, resumed her own line
const A_ROWS = () => [
  { name: 'Kavya Shah', runs: 24, balls: 56, fours: 4, sixes: 0, out: true, howOut: 'c †Wicket Keeper b Bowler One', inningsNo: 1 },
  { name: NOTE, runs: 14, balls: 58, fours: 0, sixes: 0, out: true, howOut: 'retired out', retiredHurtCount: 1, inningsNo: 1 },
  { name: TWICE, id: 'p-asha', runs: 2, balls: 12, fours: 0, sixes: 0, out: false, retiredHurt: true, retiredHurtCount: 1, howOut: 'retired hurt', inningsNo: 1 },
  { name: TWICE, runs: 8, balls: 18, fours: 1, sixes: 0, out: true, howOut: 'b Bowler Two', dismissalType: 'Bowled', bowlerName: 'Bowler Two', inningsNo: 1 },
  { name: 'Neha Patil', runs: 8, balls: 9, fours: 1, sixes: 0, out: true, howOut: 'b Bowler Three', inningsNo: 1 }
];
const B_ROWS = () => [{ name: 'Opener B', runs: 40, balls: 30, fours: 5, sixes: 1, out: false, howOut: 'not out', inningsNo: 2 }];

function world(opts){
  opts = opts || {};
  const rec = Object.assign({
    matchId: 'M1', roomId: 'R1', ownerUid: 'owner', leagueKey: 'lg',
    teamA: { name: 'Team A' }, teamB: { name: 'Team B' },
    battingCard: { A: A_ROWS(), B: B_ROWS() }, bowlingCard: { A: [], B: [{ name: 'Bowler Two', overs: 4, balls: 0, runs: 20, wickets: 1, inningsNo: 1 }] },
    scoreA: { runs: 70, wickets: 5, overs: '20.0' }, scoreB: { runs: 71, wickets: 2, overs: '15.0' },
    inningsArchive: [{ no: 1, team: 'A', runs: 70, wickets: 5, overs: '20.0' }, { no: 2, team: 'B', runs: 71, wickets: 2, overs: '15.0' }],
    winningTeam: 'B'
  }, opts.rec || {});
  const w = { balls: coll(opts.balls || []), clips: coll([]), records: coll([rec]), archive: coll([]), rooms: {}, emits: [], audits: [] };
  if(opts.room) w.rooms['room-R1'] = { cricketState: opts.room };
  w.api = build(w, NAMES, ASYNC, []);
  return w;
}
const rec = (w) => w.records.docs[0];
const twice = (rows) => rows.filter(r => r.name === TWICE);
const join = (w, o) => w.api.fixRetiredHurtLine((o && o._match) || 'M1', Object.assign({ team: 'A', inningsNo: 1, name: TWICE }, o || {}), ACTOR);
const clearNote = (w, o) => w.api.fixRetiredHurtLine('M1', Object.assign({ action: 'clearNote', team: 'A', inningsNo: 1, name: NOTE }, o || {}), ACTOR);

(async () => {
  console.log('\n=== Twice in one innings: joined into one line ===');
  {
    const w = world({ room: { tournamentMatchId: 'M1', localRev: 5, battingCard: { A: A_ROWS(), B: B_ROWS() } } });
    const before = clone(rec(w));
    const r = await join(w);
    eq('no error', r.error, undefined);
    const a = twice(rec(w).battingCard.A);
    eq('one line now', a.length, 1);
    eq('…10 (30), one four, no six', [a[0].runs, a[0].balls, a[0].fours, a[0].sixes], [10, 30, 1, 0]);
    eq('…her real dismissal kept: b Bowler Two', [a[0].out, a[0].howOut, a[0].dismissalType, !!a[0].retiredHurt], [true, 'b Bowler Two', 'Bowled', false]);
    eq('…no "retired hurt, returned" note', a[0].retiredHurtCount || 0, 0);
    eq('…the player id from the first line carried over', a[0].id, 'p-asha');
    eq('every other batter of that innings untouched', rec(w).battingCard.A.filter(x => x.name !== TWICE), before.battingCard.A.filter(x => x.name !== TWICE));
    eq('order kept', rec(w).battingCard.A.map(x => x.name), ['Kavya Shah', NOTE, TWICE, 'Neha Patil']);
    eq('the other team\'s card untouched', rec(w).battingCard.B, before.battingCard.B);
    eq('bowling, team totals, innings, result untouched', [rec(w).bowlingCard, rec(w).scoreA, rec(w).scoreB, rec(w).inningsArchive, rec(w).winningTeam], [before.bowlingCard, before.scoreA, before.scoreB, before.inningsArchive, before.winningTeam]);
    eq('the batters still add up to the same runs and balls', [rec(w).battingCard.A.reduce((n, x) => n + x.runs, 0), rec(w).battingCard.A.reduce((n, x) => n + x.balls, 0)], [before.battingCard.A.reduce((n, x) => n + x.runs, 0), before.battingCard.A.reduce((n, x) => n + x.balls, 0)]);
    eq('marked as an owner correction (a later panel save keeps it)', typeof rec(w).ownerCorrectedAt, 'number');
    eq('written once', w.recordWrites, 1);
    eq('audited, with both old lines', [w.audits.length, w.audits[0][1], w.audits[0][3].rows.length], [1, 'Owner joined a retired-hurt line', 2]);
    const room = w.rooms['room-R1'].cricketState;
    eq('the match\'s room got the corrected copy', [r.roomUpdated, twice(room.battingCard.A).length, room.tournamentMatchId], [true, 1, 'M1']);
    eq('…sent to the pages in the room', w.emits.filter(e => e.ev === 'liveCricketScore' && e.room === 'room-R1').length, 1);
    eq('…with a higher revision, so a reconnecting panel takes it', room.localRev > 5, true);
    const again = await join(w);
    eq('doing it twice: refused, nothing changes', [again.status, w.recordWrites, twice(rec(w).battingCard.A)[0].runs], [400, 1, 10]);
  }

  console.log('\n=== Name typed differently (case, double space) ===');
  {
    const w = world();
    const r = await join(w, { name: 'asha  RAO' });
    eq('joined', [r.error, twice(rec(w).battingCard.A).length], [undefined, 1]);
  }

  console.log('\n=== Found by the room id too ===');
  {
    const w = world();
    const r = await join(w, { _match: 'R1' });
    eq('joined', [r.error, r.matchId, twice(rec(w).battingCard.A).length], [undefined, 'M1', 1]);
  }

  console.log('\n=== Never touches a room that now holds another match ===');
  {
    const other = { tournamentMatchId: 'M2', battingCard: { A: [{ name: 'Someone', runs: 3 }], B: [] } };
    const w = world({ room: clone(other) });
    const r = await join(w);
    eq('record joined, room left alone', [twice(rec(w).battingCard.A).length, r.roomUpdated, w.rooms['room-R1'].cricketState, w.emits.length], [1, false, other, 0]);
  }

  console.log('\n=== A match still being scored: refused ===');
  {
    const w = world({ rec: { winningTeam: null } });
    const r = await join(w);
    eq('409, nothing written', [r.status, /still being scored/.test(r.error), w.recordWrites || 0, twice(rec(w).battingCard.A).length], [409, true, 0, 2]);
    const w2 = world({ rec: { winningTeam: null, matchResultText: 'No result' } });
    const r2 = await join(w2);
    eq('a match with a result text only (no result) counts as finished', [r2.error, twice(rec(w2).battingCard.A).length], [undefined, 1]);
  }

  console.log('\n=== Nothing to join: refused, nothing written ===');
  for(const [what, input, rows] of [
    ['a batter with no retired-hurt line', { name: 'Neha Patil' }, null],
    ['a real retired hurt who never came back (one line only)', {}, A_ROWS().filter(r => !(r.name === TWICE && !r.retiredHurt))],
    ['the wrong innings', { inningsNo: 2 }, null],
    ['the wrong team', { team: 'B' }, null],
    ['no team', { team: undefined }, null],
    ['no name', { name: undefined }, null],
    ['an unknown match', { _match: 'NOPE' }, null]
  ]){
    const w = world(rows ? { rec: { battingCard: { A: rows, B: B_ROWS() } } } : {});
    const before = clone(rec(w).battingCard);
    const r = await join(w, input);
    eq(`${what}: refused (${r.status})`, [!!r.error, w.recordWrites || 0, w.audits.length], [true, 0, 0]);
    eq(`${what}: card unchanged`, rec(w).battingCard, before);
  }

  console.log('\n=== The "(retired hurt, returned)" note removed, nothing else ===');
  {
    const w = world({ room: { tournamentMatchId: 'M1', localRev: 5, battingCard: { A: A_ROWS(), B: B_ROWS() } } });
    const before = clone(rec(w));
    const r = await clearNote(w);
    eq('no error', r.error, undefined);
    const m = rec(w).battingCard.A.find(x => x.name === NOTE);
    eq('the note is gone', m.retiredHurtCount, 0);
    eq('her figures and dismissal as they were: 14 (58), retired out', [m.runs, m.balls, m.fours, m.sixes, m.out, m.howOut], [14, 58, 0, 0, true, 'retired out']);
    eq('every other line untouched (both lines of the other batter still there)', rec(w).battingCard.A.filter(x => x.name !== NOTE), before.battingCard.A.filter(x => x.name !== NOTE));
    eq('the other team, bowling, totals, result untouched', [rec(w).battingCard.B, rec(w).bowlingCard, rec(w).scoreA, rec(w).scoreB, rec(w).winningTeam], [before.battingCard.B, before.bowlingCard, before.scoreA, before.scoreB, before.winningTeam]);
    eq('owner correction, audited as such', [typeof rec(w).ownerCorrectedAt, w.audits[0][1]], ['number', 'Owner removed a retired-hurt note']);
    eq('the room got it too', [r.roomUpdated, w.rooms['room-R1'].cricketState.battingCard.A.find(x => x.name === NOTE).retiredHurtCount], [true, 0]);
    const again = await clearNote(w);
    eq('twice: refused (no note left), nothing written', [again.status, w.recordWrites], [400, 1]);
  }

  console.log('\n=== Both fixes on the real match: everything else the same ===');
  {
    const w = world();
    const before = clone(rec(w));
    await join(w);
    await clearNote(w);
    const A = rec(w).battingCard.A;
    eq('the card: four lines, the joined batter once', A.map(x => x.name), ['Kavya Shah', NOTE, TWICE, 'Neha Patil']);
    eq('14 (58) retired out, no note', [A[1].runs, A[1].balls, A[1].howOut, A[1].retiredHurtCount], [14, 58, 'retired out', 0]);
    eq('10 (30) b Bowler Two, no note', [A[2].runs, A[2].balls, A[2].fours, A[2].howOut, A[2].retiredHurtCount || 0, !!A[2].retiredHurt], [10, 30, 1, 'b Bowler Two', 0, false]);
    eq('the first and last batters exactly as they were', [A[0], A[3]], [before.battingCard.A[0], before.battingCard.A[4]]);
    eq('everything else exactly as it was', [rec(w).battingCard.B, rec(w).bowlingCard, rec(w).scoreA, rec(w).scoreB, rec(w).inningsArchive, rec(w).winningTeam], [before.battingCard.B, before.bowlingCard, before.scoreA, before.scoreB, before.inningsArchive, before.winningTeam]);
  }

  console.log('\n=== Remove a note: refused when it does not fit ===');
  for(const [what, input, extra] of [
    ['the twice-listed batter before her lines are joined (join instead)', { name: TWICE }, null],
    ['a line with no note', { name: 'Neha Patil' }, null],
    ['a match still being scored', {}, { winningTeam: null }]
  ]){
    const w = world(extra ? { rec: extra } : {});
    const before = clone(rec(w).battingCard);
    const r = await clearNote(w, input);
    eq(`${what}: refused (${r.status}), card unchanged`, [!!r.error, w.recordWrites || 0, rec(w).battingCard], [true, 0, before]);
  }

  console.log('\n=== A Test match: the same batter\'s other innings is never mixed in ===');
  {
    const rows = A_ROWS().concat([{ name: TWICE, runs: 30, balls: 40, fours: 3, sixes: 1, out: true, howOut: 'lbw b X', inningsNo: 3 }]);
    const w = world({ rec: { battingCard: { A: rows, B: B_ROWS() } } });
    await join(w);
    eq('innings 1 joined, innings 3 line as it was', twice(rec(w).battingCard.A).map(x => [x.inningsNo, x.runs, x.balls]), [[1, 10, 30], [3, 30, 40]]);
  }

  console.log('\n=== The same line a rebuild from the ball log gives ===');
  {
    // her 30 balls in the log (both stints under her name): 2 runs in the first 12,
    // 8 in the next 18 with one four, bowled on the last
    const balls = [];
    let t = 1000;
    const push = (kind, runs, dismissal) => balls.push({ matchId: 'M1', innings: 1, battingTeam: 'A', over: Math.floor(balls.length / 6), ballInOver: balls.length % 6 + 1, kind, runs,
      striker: TWICE, strikerKey: 'asha rao', nonStriker: 'Neha Patil', nonStrikerKey: 'neha patil', bowler: 'Bowler Two', bowlerKey: 'bowler two', dismissal, timestamp: (t += 10) });
    for(let i = 0; i < 12; i++) push(i < 2 ? '1' : '0', i < 2 ? 1 : 0, null);
    for(let i = 0; i < 18; i++){
      if(i === 17) push('W', 0, { type: 'Bowled', batter: TWICE });
      else if(i === 5) push('4', 4, null);
      else push((i >= 9 && i < 13) ? '1' : '0', (i >= 9 && i < 13) ? 1 : 0, null);
    }
    const w = world({ balls });
    await join(w);
    const joined = twice(rec(w).battingCard.A)[0];
    const rebuilt = w.api.buildLiveCardsFromBallsArray(balls.map(clone)).battingCard.A.filter(r => r.name === TWICE);
    eq('the ball log has her once too', rebuilt.length, 1);
    eq('…with the same figures and dismissal', [rebuilt[0].runs, rebuilt[0].balls, rebuilt[0].fours, rebuilt[0].howOut], [joined.runs, joined.balls, joined.fours, joined.howOut]);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
