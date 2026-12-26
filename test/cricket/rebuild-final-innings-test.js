// 🛠 A finished match's panel state, rebuilt on the server after a delivery
// is corrected on the website (panelStateFromMatchRecord — also used by
// Match Recovery's "Update the live room & panel").
//
// The innings that ENDS a match (a chase won) is never archived: the panel
// archives an innings only when the next one starts. The rebuild used to
// take the last ARCHIVED innings as the one on the field, so a won chase
// went back to "1st innings, the first side batting, its total" — the
// panel's own scorecard lost the winners' score ("—") and its batting /
// bowling graphics lost their innings, while the website (the saved record)
// still read right.
//
//   node test/cricket/rebuild-final-innings-test.js
const H = require('./server-harness.js');

let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const fnFrom = (names, deps) => new Function(...Object.keys(deps), names.map(n => H.grab(n)).join('\n') + '\nreturn { ' + names.join(', ') + ' };')(...Object.values(deps));
const { panelStateFromMatchRecord } = fnFrom(['sanitizePitch', 'sanitizeAnalysis', 'oversStrToBallsCount', 'cleanStreamMoreDays', 'panelStateFromMatchRecord'], { PitchMap: require('../../pitch-map.js'), Map });

const ball = (uid, innings, over, bio, kind, runs, battingTeam, striker, nonStriker, bowler, extra) => ({ ballUid: uid, innings, over, ballInOver: bio, kind, runs, battingTeam, striker, nonStriker, bowler, ...(extra || {}) });
// USA Eagles (A) 134/10 in 26.3, all out; VR Cricket (B) 137/7 in 29.2 — won by 3 wickets
const balls = [
  ball('a1', 1, 0, 1, '4', 4, 'A', 'Usa One', 'Usa Two', 'Vr Bowler'),
  ball('a2', 1, 26, 3, 'W', 0, 'A', 'Usa Ten', 'Usa Eleven', 'Vr Bowler', { dismissal: { type: 'Bowled' } }),
  ball('b1', 2, 29, 1, '0', 0, 'B', 'Harsh B', 'Vr Six', 'Rayaan T'),
  ball('b2', 2, 29, 2, '6', 6, 'B', 'Harsh B', 'Vr Six', 'Rayaan T')
];
const rec = {
  matchId: 'M1', format: 'Custom', teamA: { name: 'USA EAGLES' }, teamB: { name: 'VR CRICKET' },
  scoreA: { runs: 134, wickets: 10, overs: '26.3' }, scoreB: { runs: 137, wickets: 7, overs: '29.2' },
  inningsArchive: [{ no: 1, team: 'A', runs: 134, wickets: 10, overs: '26.3', declared: false }],
  battingCard: { A: [{ name: 'Usa Ten', runs: 2, balls: 3, out: true, inningsNo: 1 }],
    B: [{ name: 'Harsh B', runs: 40, balls: 30, fours: 3, sixes: 2, out: false, inningsNo: 2 }, { name: 'Vr Six', runs: 11, balls: 9, out: false, inningsNo: 2 }] },
  bowlingCard: { A: [{ name: 'Rayaan T', overs: 2, balls: 2, runs: 14, wickets: 1, inningsNo: 2 }], B: [{ name: 'Vr Bowler', overs: 6, balls: 3, runs: 30, wickets: 4, inningsNo: 1 }] },
  winningTeam: 'B', matchResultText: 'VC WON BY 3 WICKETS'
};
const previous = { inningsNumber: 2, battingTeam: 'B', target: 135, score: { runs: 137, wickets: 7, overs: 29, balls: 2 }, localRev: 50 };

console.log('\n######## a won chase, rebuilt after a correction ########');
let s = panelStateFromMatchRecord(rec, balls, previous);
eq('the chase stays the innings on the field: 2nd innings, VR Cricket batting', [s.inningsNumber, s.battingTeam], [2, 'B']);
eq('…on its own score: 137/7 in 29.2 (the team total less its archived innings)', s.score, { runs: 137, wickets: 7, overs: 29, balls: 2 });
eq('…the 1st innings still archived as it was (USA 134/10, 26.3)', s.inningsArchive, rec.inningsArchive);
eq('…the two at the crease and the bowler from the chase, on their figures', [s.striker.name, s.striker.runs, s.nonStriker.name, s.bowler.name, s.bowler.wickets], ['Harsh B', 40, 'Vr Six', 'Rayaan T', 1]);
eq('…the target and the result kept', [s.target, s.matchWinnerKey, s.matchResultText, s.declared], [135, 'B', 'VC WON BY 3 WICKETS', false]);

s = panelStateFromMatchRecord({ ...rec, teamA: { name: 'USA EAGLES', logoUrl: '' }, teamB: { name: 'VR CRICKET', logoUrl: 'data:image/png;base64,NEW' } },
  balls, { ...previous, teamA: { name: 'USA EAGLES', logoUrl: 'data:image/png;base64,OLD_A' }, teamB: { name: 'VR CRICKET', logoUrl: 'data:image/png;base64,OLD_B' } });
eq('a logo too big for the record (saved as "") keeps the room\'s logo; a saved one wins', [s.teamA.logoUrl, s.teamB.logoUrl], ['data:image/png;base64,OLD_A', 'data:image/png;base64,NEW']);

console.log('\n######## the other shapes ########');
// the panel has just started the 2nd innings: nothing bowled in it yet
s = panelStateFromMatchRecord({ ...rec, scoreB: { runs: 0, wickets: 0, overs: '0.0' } }, balls.slice(0, 2),
  { inningsNumber: 2, battingTeam: 'B', target: 135, score: { runs: 0, wickets: 0, overs: 0, balls: 0 }, striker: { name: 'Vr One', runs: 0, balls: 0 }, nonStriker: { name: 'Vr Two', runs: 0, balls: 0 }, bowler: { name: 'Usa Bowler', overs: 0, balls: 0 } });
eq('a 2nd innings just begun (no ball yet) stays begun — its openers and bowler too', [s.inningsNumber, s.battingTeam, s.score.runs, s.striker.name, s.nonStriker.name, s.bowler.name], [2, 'B', 0, 'Vr One', 'Vr Two', 'Usa Bowler']);
// every innings archived (a Test that ended between innings): unchanged
const test = { ...rec, format: 'Test', inningsArchive: [rec.inningsArchive[0], { no: 2, team: 'B', runs: 137, wickets: 7, overs: '29.2', declared: true }] };
s = panelStateFromMatchRecord(test, balls, { inningsNumber: 2, battingTeam: 'B' });
eq('the last innings archived (declared): that innings, as before', [s.inningsNumber, s.battingTeam, s.score.runs, s.declared], [2, 'B', 137, true]);
// nothing archived, the 1st innings on the field
s = panelStateFromMatchRecord({ ...rec, inningsArchive: [], scoreA: { runs: 4, wickets: 0, overs: '0.1' }, scoreB: { runs: 0, wickets: 0, overs: '0.0' } }, balls.slice(0, 1), null);
eq('nothing archived yet: the 1st innings, its side and score from the deliveries', [s.inningsNumber, s.battingTeam, s.score], [1, 'A', { runs: 4, wickets: 0, overs: 0, balls: 1 }]);
// team B batted first
const bFirst = balls.map(b => ({ ...b, battingTeam: b.battingTeam === 'A' ? 'B' : 'A' }));
s = panelStateFromMatchRecord({ ...rec, inningsArchive: [{ no: 1, team: 'B', runs: 134, wickets: 10, overs: '26.3' }], scoreA: rec.scoreB, scoreB: rec.scoreA }, bFirst, null);
eq('the side that batted second is Team A: A on the field, its 137/7', [s.inningsNumber, s.battingTeam, s.score.runs, s.score.wickets], [2, 'A', 137, 7]);
// a Super Over's deliveries (innings 101+) never count as a regulation innings
s = panelStateFromMatchRecord({ ...rec, inningsArchive: [rec.inningsArchive[0], { no: 2, team: 'B', runs: 134, wickets: 8, overs: '30.0' }] },
  balls.concat([ball('s1', 101, 0, 1, '4', 4, 'A', 'Usa One', 'Usa Two', 'Vr Bowler')]), null);
eq('Super Over deliveries are not a 3rd innings', s.inningsNumber, 2);

console.log(`\n================  ${pass} passed, ${fail} failed  ================`);
process.exit(fail ? 1 : 0);
