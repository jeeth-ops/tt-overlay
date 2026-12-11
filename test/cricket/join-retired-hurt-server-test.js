/* Retired Hurt pressed by mistake — the REAL server code (joinRetiredHurtRows,
   joinRetiredHurtLine, panelStateFromMatchRecord — extracted from server.js
   by name) against an in-memory database.

   The case from a real match: a batter was marked Retired Hurt by mistake at
   2 (12), carried on on a NEW line from 0 and was bowled for 8 (18), so the
   scorecard showed her twice. Joining must leave one line, 10 (30), with her
   real dismissal, and change nothing else.

     node test/cricket/join-retired-hurt-server-test.js
*/
const { build, coll, clone } = require('./server-harness');

let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const ACTOR = 'owner@example.test';
const NAMES = ['personName', 'playerKey', 'safeMatchId', 'joinRetiredHurtRows', 'panelStateFromMatchRecord', 'oversStrToBallsCount', 'cleanStreamMoreDays',
  'deriveBallFacts', 'isSuperOverBall', 'buildLiveCardsFromBallsArray'];
const ASYNC = ['joinRetiredHurtLine'];

const A_ROWS = () => [
  { name: 'Mugdha Ghodke', runs: 24, balls: 56, fours: 4, sixes: 0, out: true, howOut: 'c †Lavanya Shetty b Manali Dakshini', inningsNo: 1 },
  { name: 'Mysha Agwan', runs: 14, balls: 58, fours: 0, sixes: 0, out: true, howOut: 'retired out', retiredHurtCount: 1, inningsNo: 1 },
  { name: 'Avani Vengurlekar', id: 'p-avani', runs: 2, balls: 12, fours: 0, sixes: 0, out: false, retiredHurt: true, retiredHurtCount: 1, howOut: 'retired hurt', inningsNo: 1 },
  { name: 'Avani Vengurlekar', runs: 8, balls: 18, fours: 1, sixes: 0, out: true, howOut: 'b Prakashika Naik', dismissalType: 'Bowled', bowlerName: 'Prakashika Naik', inningsNo: 1 },
  { name: 'Sara Samant', runs: 8, balls: 9, fours: 1, sixes: 0, out: true, howOut: 'b Alina Mulla', inningsNo: 1 }
];
const B_ROWS = () => [{ name: 'Lavanya Shetty', runs: 40, balls: 30, fours: 5, sixes: 1, out: false, howOut: 'not out', inningsNo: 2 }];

function world(opts){
  opts = opts || {};
  const rec = Object.assign({
    matchId: 'M1', roomId: 'R1', ownerUid: 'owner', leagueKey: 'lg',
    teamA: { name: 'SSC' }, teamB: { name: 'Others' },
    battingCard: { A: A_ROWS(), B: B_ROWS() }, bowlingCard: { A: [], B: [{ name: 'Prakashika Naik', overs: 4, balls: 0, runs: 20, wickets: 1, inningsNo: 1 }] },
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
const avani = (rows) => rows.filter(r => /avani/i.test(r.name));

(async () => {
  console.log('\n=== The real case: Avani twice in one innings ===');
  {
    const w = world({ room: { tournamentMatchId: 'M1', localRev: 5, battingCard: { A: A_ROWS(), B: B_ROWS() } } });
    const before = clone(rec(w));
    const r = await w.api.joinRetiredHurtLine('M1', { team: 'A', inningsNo: 1, name: 'Avani Vengurlekar' }, ACTOR);
    eq('no error', r.error, undefined);
    const a = avani(rec(w).battingCard.A);
    eq('one Avani line now', a.length, 1);
    eq('…10 (30), one four, no six', [a[0].runs, a[0].balls, a[0].fours, a[0].sixes], [10, 30, 1, 0]);
    eq('…her real dismissal kept: b Prakashika Naik', [a[0].out, a[0].howOut, a[0].dismissalType, !!a[0].retiredHurt], [true, 'b Prakashika Naik', 'Bowled', false]);
    eq('…no "retired hurt, returned" note', a[0].retiredHurtCount || 0, 0);
    eq('…the player id from the first line carried over', a[0].id, 'p-avani');
    eq('every other batter of that innings untouched', rec(w).battingCard.A.filter(x => !/avani/i.test(x.name)), before.battingCard.A.filter(x => !/avani/i.test(x.name)));
    eq('order kept (her line stays between Mysha and Sara)', rec(w).battingCard.A.map(x => x.name), ['Mugdha Ghodke', 'Mysha Agwan', 'Avani Vengurlekar', 'Sara Samant']);
    eq('the other team\'s card untouched', rec(w).battingCard.B, before.battingCard.B);
    eq('bowling, team totals, innings, result untouched', [rec(w).bowlingCard, rec(w).scoreA, rec(w).scoreB, rec(w).inningsArchive, rec(w).winningTeam], [before.bowlingCard, before.scoreA, before.scoreB, before.inningsArchive, before.winningTeam]);
    eq('team A batters still add up to the same runs and balls', [rec(w).battingCard.A.reduce((n, x) => n + x.runs, 0), rec(w).battingCard.A.reduce((n, x) => n + x.balls, 0)], [before.battingCard.A.reduce((n, x) => n + x.runs, 0), before.battingCard.A.reduce((n, x) => n + x.balls, 0)]);
    eq('marked as an owner correction (a later panel save keeps it)', typeof rec(w).ownerCorrectedAt, 'number');
    eq('written once', w.recordWrites, 1);
    eq('audited, with both old lines', [w.audits.length, w.audits[0][1], w.audits[0][3].rows.length], [1, 'Owner joined a retired-hurt line', 2]);
    const room = w.rooms['room-R1'].cricketState;
    eq('the match\'s room got the corrected copy', [r.roomUpdated, avani(room.battingCard.A).length, room.tournamentMatchId], [true, 1, 'M1']);
    eq('…sent to the pages in the room', w.emits.filter(e => e.ev === 'liveCricketScore' && e.room === 'room-R1').length, 1);
    eq('…with a higher revision, so a reconnecting panel takes it', room.localRev > 5, true);
    const again = await w.api.joinRetiredHurtLine('M1', { team: 'A', inningsNo: 1, name: 'Avani Vengurlekar' }, ACTOR);
    eq('doing it twice: refused, nothing changes', [again.status, w.recordWrites, avani(rec(w).battingCard.A)[0].runs], [400, 1, 10]);
  }

  console.log('\n=== Name typed differently (case, double space) ===');
  {
    const w = world();
    const r = await w.api.joinRetiredHurtLine('M1', { team: 'A', inningsNo: 1, name: 'avani  VENGURLEKAR' }, ACTOR);
    eq('joined', [r.error, avani(rec(w).battingCard.A).length], [undefined, 1]);
  }

  console.log('\n=== Found by the room id too ===');
  {
    const w = world();
    const r = await w.api.joinRetiredHurtLine('R1', { team: 'A', inningsNo: 1, name: 'Avani Vengurlekar' }, ACTOR);
    eq('joined', [r.error, r.matchId, avani(rec(w).battingCard.A).length], [undefined, 'M1', 1]);
  }

  console.log('\n=== Never touches a room that now holds another match ===');
  {
    const other = { tournamentMatchId: 'M2', battingCard: { A: [{ name: 'Someone', runs: 3 }], B: [] } };
    const w = world({ room: clone(other) });
    const r = await w.api.joinRetiredHurtLine('M1', { team: 'A', inningsNo: 1, name: 'Avani Vengurlekar' }, ACTOR);
    eq('record joined, room left alone', [avani(rec(w).battingCard.A).length, r.roomUpdated, w.rooms['room-R1'].cricketState, w.emits.length], [1, false, other, 0]);
  }

  console.log('\n=== A match still being scored: refused ===');
  {
    const w = world({ rec: { winningTeam: null } });
    const r = await w.api.joinRetiredHurtLine('M1', { team: 'A', inningsNo: 1, name: 'Avani Vengurlekar' }, ACTOR);
    eq('409, nothing written', [r.status, /still being scored/.test(r.error), w.recordWrites || 0, avani(rec(w).battingCard.A).length], [409, true, 0, 2]);
    const w2 = world({ rec: { winningTeam: null, matchResultText: 'No result' } });
    const r2 = await w2.api.joinRetiredHurtLine('M1', { team: 'A', inningsNo: 1, name: 'Avani Vengurlekar' }, ACTOR);
    eq('a match with a result text only (no result) counts as finished', [r2.error, avani(rec(w2).battingCard.A).length], [undefined, 1]);
  }

  console.log('\n=== Nothing to join: refused, nothing written ===');
  for(const [what, input, rows] of [
    ['a batter with no retired-hurt line', { team: 'A', inningsNo: 1, name: 'Sara Samant' }, null],
    ['a real retired hurt who never came back (one line only)', { team: 'A', inningsNo: 1, name: 'Avani Vengurlekar' }, A_ROWS().filter(r => !(r.name === 'Avani Vengurlekar' && !r.retiredHurt))],
    ['the wrong innings', { team: 'A', inningsNo: 2, name: 'Avani Vengurlekar' }, null],
    ['the wrong team', { team: 'B', inningsNo: 1, name: 'Avani Vengurlekar' }, null],
    ['no team', { inningsNo: 1, name: 'Avani Vengurlekar' }, null],
    ['no name', { team: 'A', inningsNo: 1 }, null],
    ['an unknown match', { team: 'A', inningsNo: 1, name: 'Avani Vengurlekar', _match: 'NOPE' }, null]
  ]){
    const w = world(rows ? { rec: { battingCard: { A: rows, B: B_ROWS() } } } : {});
    const before = clone(rec(w).battingCard);
    const r = await w.api.joinRetiredHurtLine(input._match || 'M1', input, ACTOR);
    eq(`${what}: refused (${r.status})`, [!!r.error, w.recordWrites || 0, w.audits.length], [true, 0, 0]);
    eq(`${what}: card unchanged`, rec(w).battingCard, before);
  }

  console.log('\n=== A Test match: the same batter\'s other innings is never mixed in ===');
  {
    const rows = A_ROWS().concat([{ name: 'Avani Vengurlekar', runs: 30, balls: 40, fours: 3, sixes: 1, out: true, howOut: 'lbw b X', inningsNo: 3 }]);
    const w = world({ rec: { battingCard: { A: rows, B: B_ROWS() } } });
    await w.api.joinRetiredHurtLine('M1', { team: 'A', inningsNo: 1, name: 'Avani Vengurlekar' }, ACTOR);
    const a = avani(rec(w).battingCard.A);
    eq('innings 1 joined, innings 3 line as it was', a.map(x => [x.inningsNo, x.runs, x.balls]), [[1, 10, 30], [3, 30, 40]]);
  }

  console.log('\n=== The same line a rebuild from the ball log gives ===');
  {
    // her 30 balls in the log (both stints under her name): 2 runs in the first 12,
    // 8 in the next 18 with one four, bowled on the last
    const balls = [];
    let t = 1000;
    const push = (kind, runs, dismissal) => balls.push({ matchId: 'M1', innings: 1, battingTeam: 'A', over: Math.floor(balls.length / 6), ballInOver: balls.length % 6 + 1, kind, runs,
      striker: 'Avani Vengurlekar', strikerKey: 'avani vengurlekar', nonStriker: 'Sara Samant', nonStrikerKey: 'sara samant', bowler: 'Prakashika Naik', bowlerKey: 'prakashika naik', dismissal, timestamp: (t += 10) });
    for(let i = 0; i < 12; i++) push(i < 2 ? '1' : '0', i < 2 ? 1 : 0, null);
    for(let i = 0; i < 18; i++){
      if(i === 17) push('W', 0, { type: 'Bowled', batter: 'Avani Vengurlekar' });
      else if(i === 5) push('4', 4, null);
      else push(i < 9 ? '0' : i < 13 ? '1' : '0', (i >= 9 && i < 13) ? 1 : 0, null);
    }
    const w = world({ balls });
    await w.api.joinRetiredHurtLine('M1', { team: 'A', inningsNo: 1, name: 'Avani Vengurlekar' }, ACTOR);
    const joined = avani(rec(w).battingCard.A)[0];
    const rebuilt = w.api.buildLiveCardsFromBallsArray(balls.map(clone)).battingCard.A.filter(r => /avani/i.test(r.name));
    eq('the ball log has her once too', rebuilt.length, 1);
    eq('…with the same figures and dismissal', [rebuilt[0].runs, rebuilt[0].balls, rebuilt[0].fours, rebuilt[0].howOut], [joined.runs, joined.balls, joined.fours, joined.howOut]);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
