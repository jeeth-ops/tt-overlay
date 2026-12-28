// 🔟 The homepage's Top 10, picked by the owner — the REAL server.js over
// HTTP (in-memory MongoDB, Firebase tokens mapped to the test accounts):
//   • none picked: the list carries no Top 10 (the homepage ranks them by
//     matches played)
//   • only the owner account may set it (403 for anyone else, signed out
//     included); a bad sport, a bad token or more than ten: refused
//   • set: shown to everyone at once (the cached list is dropped), in the
//     owner's order — but a private tournament the owner put in it never
//     reaches a visitor, not even its token; the owner's own view keeps it
//   • an empty list gives the ranking back; every change is in the audit log
//
//   node test/homepage-top10-server.test.js     (needs the repo's npm install)
const F = require('./merge-fixtures.js');

let pass = 0, fail = 0;
function eq(name, a, b) {
  if (JSON.stringify(a) === JSON.stringify(b)) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}

(async () => {
  const { bootServer } = require('./merge-server-boot.js');
  const { c, req } = await bootServer(async (c) => {
    const work = F.USERS.work.uid, owner = F.USERS.owner.uid;
    await F.addLeague(c, { ownerUid: work, leagueKey: 'pub cup', name: 'Pub Cup', token: 'tokPub' });
    await F.addLeague(c, { ownerUid: work, leagueKey: 'city cup', name: 'City Cup', token: 'tokCity' });
    await F.addLeague(c, { ownerUid: owner, leagueKey: 'own cup', name: 'Own Cup', token: 'tokOwn' });   // the owner's own: private
  });
  const list = async (token) => (await req('GET', '/api/public/tournaments', null, token)).json;
  const set = (body, token) => req('POST', '/api/admin/top10', body, token);

  console.log('\n=== none picked ===');
  let j = await list();
  eq('the list carries no Top 10 yet', j.top10, {});

  console.log('\n=== only the owner ===');
  const tries = [];
  for (const tok of [null, 'tok-work', 'tok-vinit', 'tok-other', 'tok-unverified']) tries.push((await set({ sport: 'cricket', tokens: ['tokCity'] }, tok)).status);
  eq('signed out or any other account: refused', [...new Set(tries)], [403]);
  eq('… and nothing changed', (await list()).top10, {});
  const bad = [
    await set({ sport: 'kabaddi', tokens: ['tokPub'] }, 'tok-owner'),
    await set({ sport: 'cricket', tokens: 'tokPub' }, 'tok-owner'),
    await set({ sport: 'cricket', tokens: ['tok Pub'] }, 'tok-owner'),
    await set({ sport: 'cricket', tokens: ['tokPub', 'tokPub'] }, 'tok-owner'),
    await set({ sport: 'cricket', tokens: Array.from({ length: 11 }, (_, i) => 'tok' + i) }, 'tok-owner')
  ];
  eq('the owner: a sport not on the homepage, no list, a bad token, the same one twice, eleven — refused', bad.map((r) => r.status), [400, 400, 400, 400, 400]);

  console.log('\n=== set ===');
  const ok = await set({ sport: 'cricket', tokens: ['tokCity', 'tokOwn', 'tokPub'] }, 'tok-owner');
  eq('the owner sets it', [ok.status, ok.json.tokens], [200, ['tokCity', 'tokOwn', 'tokPub']]);
  j = await list();
  eq('a visitor sees it at once, in that order — without the private one', j.top10, { cricket: ['tokCity', 'tokPub'] });
  eq('… the private one is nowhere in what a visitor gets', JSON.stringify(j).includes('tokOwn'), false);
  eq('the owner\'s own view keeps it', (await list('tok-owner')).top10, { cricket: ['tokCity', 'tokOwn', 'tokPub'] });
  eq('another account\'s view: as a visitor\'s', (await list('tok-work')).top10, { cricket: ['tokCity', 'tokPub'] });
  await set({ sport: 'football', tokens: ['tokPub'] }, 'tok-owner');
  eq('a sport\'s list only holds that sport\'s tournaments (Pub Cup is cricket)', [(await list()).top10, (await list('tok-owner')).top10], [{ cricket: ['tokCity', 'tokPub'] }, { cricket: ['tokCity', 'tokOwn', 'tokPub'] }]);

  console.log('\n=== back to the ranking ===');
  eq('an empty list', (await set({ sport: 'cricket', tokens: [] }, 'tok-owner')).status, 200);
  await set({ sport: 'football', tokens: [] }, 'tok-owner');
  eq('… gives the ranking back', (await list()).top10, {});

  console.log('\n=== the record ===');
  const audits = (await c.audits.find({}).toArray()).filter((a) => /Top 10/.test(a.action));
  eq('every change in the audit log, by the owner', audits.map((a) => [a.action, a.target, a.previousValue, a.newValue, a.performedBy === F.EMAIL_OF[F.USERS.owner.uid]]), [
    ['Set homepage Top 10', 'cricket', 'automatic', 'tokCity,tokOwn,tokPub', true],
    ['Set homepage Top 10', 'football', 'automatic', 'tokPub', true],
    ['Set homepage Top 10', 'cricket', 'tokCity,tokOwn,tokPub', 'automatic', true],
    ['Set homepage Top 10', 'football', 'tokPub', 'automatic', true]]);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
