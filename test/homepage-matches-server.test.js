// 🎬 Homepage shelves — each tournament's row of matches, from the REAL
// server.js over HTTP (in-memory MongoDB, Firebase tokens mapped to the test
// accounts):
//   • a cricket tournament in the list carries its latest matches as tiles:
//     the one on now first, then the newest results, then its fixtures
//   • a tile holds only what it shows (names, colours, scores, the result,
//     its stream's video) — never the record's cards, its owner, or a logo
//     held as data: (one https link is kept)
//   • a private tournament's matches never reach a visitor (the tournament
//     itself never does); the owner's own view has them
//   • a video the owner took off the homepage is not a tile's picture
//
//   node test/homepage-matches-server.test.js     (needs the repo's npm install)
const F = require('./merge-fixtures.js');

let pass = 0, fail = 0;
function eq(name, a, b) {
  if (JSON.stringify(a) === JSON.stringify(b)) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}

const DATA_LOGO = 'data:image/png;base64,' + 'A'.repeat(5000);
const rec = (ownerUid, leagueKey, matchId, at, o) => Object.assign({
  _id: new F.ObjectId(), ownerUid, leagueKey, matchId, roomId: 'room-' + matchId, matchNo: 3,
  savedAt: at, format: 'T20', upcoming: false, streamUrl: '',
  teamA: { name: 'Dr DY Patil', short: 'DYP', color: '#1d4ed8', logoUrl: DATA_LOGO }, teamB: { name: 'New Cricket Club', short: 'NCC', color: 'red', logoUrl: 'https://cdn.example.test/ncc.png' },
  scoreA: { runs: 150, wickets: 5, overs: '20.0' }, scoreB: { runs: 140, wickets: 9, overs: '20.0' }, winningTeam: 'A', matchResultText: 'DYP won by 10 runs',
  battingCard: { A: [{ name: 'Secret Card Row' }], B: [] }, bowlingCard: { A: [], B: [] }
}, o);

(async () => {
  const { bootServer } = require('./merge-server-boot.js');
  const { req } = await bootServer(async (c) => {
    const W = F.USERS.work.uid;
    await F.addLeague(c, { ownerUid: W, leagueKey: 'pub cup', name: 'Pub Cup', token: 'tokPub',
      liveMatches: [{ matchId: 'm-live', roomId: 'room-m-live', startedAt: Date.now() - 60 * 1000 }] });
    await c.records.insertOne(rec(W, 'pub cup', 'm-old', '2026-09-20T10:00:00.000Z', { matchTitle: 'Semi Final', streamUrl: 'https://youtu.be/OLDVIDEO001' }));
    await c.records.insertOne(rec(W, 'pub cup', 'm-new', '2026-10-01T10:00:00.000Z', { matchNo: 4 }));
    await c.records.insertOne(rec(W, 'pub cup', 'm-live', '2026-09-01T10:00:00.000Z', { matchNo: 5, winningTeam: null, matchResultText: '', scoreB: { runs: 0, wickets: 0, overs: '0.0' }, streamUrl: 'https://youtu.be/LIVEVIDEO01' }));
    await c.records.insertOne(rec(W, 'pub cup', 'm-next', '2026-10-05T10:00:00.000Z', { matchNo: 6, upcoming: true, winningTeam: null, matchResultText: '', scoreA: { runs: 0, wickets: 0, overs: '0.0' }, scoreB: null }));
    // the owner's own tournaments are private
    await F.addLeague(c, { ownerUid: F.USERS.owner.uid, leagueKey: 'own cup', name: 'Own Cup', token: 'tokOwn' });
    await c.records.insertOne(rec(F.USERS.owner.uid, 'own cup', 'p-1', '2026-10-02T10:00:00.000Z'));
  });
  const list = async (token) => (await req('GET', '/api/public/tournaments', null, token)).json;

  console.log('\n=== a tournament\'s row of matches ===');
  let j = await list();
  const pub = j.tournaments.find((t) => t.token === 'tokPub');
  eq('the one on now first, then the newest results, then the fixtures', pub.matches.map((m) => [m.id, m.live, m.upcoming, m.label]),
    [['m-live', true, false, 'Match 5'], ['m-new', false, false, 'Match 4'], ['m-old', false, false, 'Semi Final'], ['m-next', false, true, 'Match 6']]);
  const tile = pub.matches.find((m) => m.id === 'm-old');
  const logoUrl = tile.a.logo;
  eq('a logo saved as data: is a URL of its own (named after its content); an https one as it is', [/^\/api\/public\/team-logo\/[0-9a-f]{32}$/.test(logoUrl), tile.b.logo, [...new Set(pub.matches.map((m) => m.a.logo))].length], [true, 'https://cdn.example.test/ncc.png', 1]);
  eq('a tile: names, colours, scores, the winner, the result, its stream\'s video', Object.assign({}, tile, { a: Object.assign({}, tile.a, { logo: 'L' }) }), {
    id: 'm-old', a: { name: 'Dr DY Patil', short: 'DYP', color: '#1d4ed8', logo: 'L' }, b: { name: 'New Cricket Club', short: 'NCC', color: '', logo: 'https://cdn.example.test/ncc.png' },
    sa: { runs: 150, wickets: 5, overs: '20.0' }, sb: { runs: 140, wickets: 9, overs: '20.0' }, winner: 'A', result: 'DYP won by 10 runs', label: 'Semi Final',
    live: false, upcoming: false, at: '2026-09-20T10:00:00.000Z', venue: '', format: 'T20', video: 'OLDVIDEO001' });
  const img = await req('GET', logoUrl);
  eq('… that URL: the logo itself, cached for good, never sniffed as anything else', [img.status, img.headers['content-type'], img.headers['content-length'], /immutable/.test(img.headers['cache-control']), img.headers['x-content-type-options']], [200, 'image/png', '3750', true, 'nosniff']);
  eq('… a logo no list has shown: nothing', [(await req('GET', '/api/public/team-logo/' + '0'.repeat(32))).status, (await req('GET', '/api/public/team-logo/..%2Fserver.js')).status], [404, 404]);
  eq('… nothing else from the record (no cards, no owner, no data: in the list); an innings not begun has no score',
    [/Secret Card Row|u-work|data:image/.test(JSON.stringify(pub.matches)), pub.matches.find((m) => m.id === 'm-live').sb, pub.matches.find((m) => m.id === 'm-next').sa], [false, null, null]);
  eq('a visitor never gets a private tournament, nor any of its matches', [j.tournaments.some((t) => t.token === 'tokOwn'), JSON.stringify(j).includes('p-1')], [false, false]);
  j = await list('tok-owner');
  eq('the owner\'s own view: the private one with its row', (j.tournaments.find((t) => t.token === 'tokOwn') || { matches: [] }).matches.map((m) => m.id), ['p-1']);

  console.log('\n=== a video taken off the homepage ===');
  eq('the owner takes one off', (await req('POST', '/api/admin/streams/OLDVIDEO001/hide', {}, 'tok-owner')).status, 200);
  j = await list();
  eq('… it is no tile\'s picture any more (the tile stays)', j.tournaments.find((t) => t.token === 'tokPub').matches.find((m) => m.id === 'm-old').video, null);

  console.log(`\n================  ${pass} passed, ${fail} failed  ================`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
