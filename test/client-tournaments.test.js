// 🏷️ CLIENT TOURNAMENT PAGES (client-scorecards.js) — the REAL server.js on
// the in-memory MongoDB, and the real pages in Chromium:
//   • the AllSportsLive tournament page and its data are unchanged;
//   • a client's page for an EXISTING tournament reads the same data (same
//     matches, same points table, same leaderboards, same players / clips),
//     with the client's look on top — nothing copied, nothing changed;
//   • one client per tournament; a match of a client's tournament is never
//     given to another client; moving asks first;
//   • its matches open as client match pages with the way back; a hidden or
//     foreign match does not open; an unpublished page does not open;
//   • the client's tournaments page (hub), and all of it on the client's own
//     domain — never another client's;
//   • the owner's private tournament opens through the client link it was
//     shared on, while its public token still does not.
//
//   node test/client-tournaments.test.js        (SHOTS=<dir> saves screenshots)
const fs = require('fs');
const http = require('http');
const { chromium } = require('playwright');
const { bootServer, request } = require('./server-boot.js');
const F = require('./merge-fixtures.js');

const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome'].find((p) => fs.existsSync(p));
let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const ok = (name, v) => eq(name, !!v, true);
const FIREBASE_STUB = `window.firebase = { apps: [], initializeApp: function(){ return {}; }, auth: function(){ return { currentUser: null,
  onAuthStateChanged: function(cb){ setTimeout(function(){ cb(null); }, 0); return function(){}; }, signOut: function(){ return Promise.resolve(); } }; } };`;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const WORK = F.USERS.work, VINIT = F.USERS.vinit, OWNER = F.USERS.owner;
const TEAM = (name, short) => ({ name, short, color: '#1d4ed8', players: [1, 2, 3, 4, 5].map(i => F.P(`${short} P${i}`, `${short}-${i}`)) });
const visibleText = (html) => html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<!--[\s\S]*?-->/g, '');

function raw(port, method, path, headers){
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: headers || {} }, (res) => {
      let buf = ''; res.on('data', c => { buf += c; }); res.on('end', () => resolve({ status: res.statusCode, body: buf, headers: res.headers }));
    });
    r.on('error', reject); r.end();
  });
}

(async () => {
  process.env.CLIENT_DOMAIN_CHECK_GAP_MS = '1';
  const { port, url, mem } = await bootServer({
    idTokens: { 'tok-work': { uid: WORK.uid, email: WORK.email }, 'tok-vinit': { uid: VINIT.uid, email: VINIT.email }, 'tok-owner': { uid: OWNER.uid, email: OWNER.email } },
    users: F.EMAIL_OF,
    seed: async (memDb) => {
      const c = F.collections(memDb);
      await F.addLeague(c, { ownerUid: WORK.uid, leagueKey: 'summer cup', name: 'Summer Cup', token: 'tokSummer', info: { format: 'T20', overs: 20, venue: 'Oval', season: '2027', description: 'The original about text', teams: [] } });
      await F.addMatch(c, { ownerUid: WORK.uid, leagueKey: 'summer cup', leagueName: 'Summer Cup', matchId: 'sc-1', roomId: 'ROOM-SC1', teamA: TEAM('Falcons XI', 'FAL'), teamB: TEAM('Rangers CC', 'RNG'), overs: 3, matchNo: 1 });
      await F.addMatch(c, { ownerUid: WORK.uid, leagueKey: 'summer cup', leagueName: 'Summer Cup', matchId: 'sc-2', roomId: 'ROOM-SC2', teamA: TEAM('Hawks', 'HWK'), teamB: TEAM('Owls', 'OWL'), overs: 2, seed: 5, matchNo: 2 });
      await c.records.insertOne({ ownerUid: WORK.uid, leagueKey: 'summer cup', matchId: 'sc-3', upcoming: true, teamA: { name: 'Lions', short: 'LIO' }, teamB: { name: 'Tigers', short: 'TIG' }, scheduledDate: '2027-02-10', savedAt: '2026-11-30T10:00:00.000Z' });
      await F.addLeague(c, { ownerUid: WORK.uid, leagueKey: 'winter cup', name: 'Winter Cup', token: 'tokWinter' });
      await F.addMatch(c, { ownerUid: WORK.uid, leagueKey: 'winter cup', leagueName: 'Winter Cup', matchId: 'wc-1', roomId: 'ROOM-WC1', teamA: TEAM('Kings', 'KNG'), teamB: TEAM('Queens', 'QNS'), overs: 2, seed: 9 });
      await F.addLeague(c, { ownerUid: WORK.uid, leagueKey: 'autumn cup', name: 'Autumn Cup', token: 'tokAutumn' });
      await F.addMatch(c, { ownerUid: WORK.uid, leagueKey: 'autumn cup', leagueName: 'Autumn Cup', matchId: 'ac-1', roomId: 'ROOM-AC1', teamA: TEAM('Bulls', 'BUL'), teamB: TEAM('Bears', 'BEA'), overs: 2, seed: 13 });
      await F.addMatch(c, { ownerUid: WORK.uid, leagueKey: 'autumn cup', leagueName: 'Autumn Cup', matchId: 'ac-2', roomId: 'ROOM-AC2', teamA: TEAM('Wolves', 'WLV'), teamB: TEAM('Foxes', 'FOX'), overs: 2, seed: 15 });
      await F.addLeague(c, { ownerUid: WORK.uid, leagueKey: 'spring cup', name: 'Spring Cup', token: 'tokSpring' });
      await F.addMatch(c, { ownerUid: WORK.uid, leagueKey: 'spring cup', leagueName: 'Spring Cup', matchId: 'sp-1', roomId: 'ROOM-SP1', teamA: TEAM('Stags', 'STG'), teamB: TEAM('Hares', 'HAR'), overs: 2, seed: 17 });
      await F.addLeague(c, { ownerUid: VINIT.uid, leagueKey: 'other cup', name: 'Other Cup', token: 'tokOther' });
      await F.addLeague(c, { ownerUid: OWNER.uid, leagueKey: 'private cup', name: 'Private Cup', token: 'tokPrivate' });
      await F.addMatch(c, { ownerUid: OWNER.uid, leagueKey: 'private cup', leagueName: 'Private Cup', matchId: 'pc-1', roomId: 'ROOM-PC1', teamA: TEAM('Sharks', 'SHK'), teamB: TEAM('Eagles', 'EGL'), overs: 2, seed: 11 });
    }
  });
  const as = (tok) => ({ Authorization: `Bearer ${tok}` });
  const ORIG = (await request(port, 'GET', '/api/public/tournament/tokSummer')).json;

  console.log('\n=== the AllSportsLive tournament page, unchanged ===');
  eq('its data: 2 played + 1 fixture, a points table, leaderboards', [ORIG.success, ORIG.matches.length, !!ORIG.pointsTable, !!(ORIG.leaderboards && ORIG.leaderboards.topRuns)], [true, 3, true, true]);
  eq('…and its page', (await raw(port, 'GET', '/score/tournament/tokSummer')).status, 200);
  eq('the owner\'s private tournament stays private by its public token', (await request(port, 'GET', '/api/public/tournament/tokPrivate')).status, 404);

  console.log('\n=== a client, and its tournament pages ===');
  const A = (await request(port, 'POST', '/api/clients', { name: 'Fine Grounds Sports Network', displayName: 'FGSN Cricket', shortName: 'FG', slug: 'fgsn-cricket', colors: { primary: '#e11d48', secondary: '#111827' }, website: 'https://fgsn.example.com', contact: '+91 98765 43210', images: { logo: PNG, sponsor: PNG } }, as('tok-work'))).json.client;
  const B = (await request(port, 'POST', '/api/clients', { name: 'Jeeth Demo', displayName: 'Jeeth', colors: { primary: '#f59e0b' } }, as('tok-work'))).json.client;
  let r = await request(port, 'GET', '/api/client-scorecards/tournaments', null, as('tok-work'));
  const tl = Object.fromEntries(r.json.tournaments.map(t => [t.leagueKey, t]));
  eq('the account\'s tournaments to pick from (not single matches, not another account\'s)', [Object.keys(tl).sort(), tl['summer cup'].name, tl['summer cup'].stats.matches, tl['summer cup'].stats.upcoming, tl['summer cup'].page], [['autumn cup', 'spring cup', 'summer cup', 'winter cup'], 'Summer Cup', 2, 1, null]);
  eq('another account cannot list them', (await request(port, 'GET', '/api/client-scorecards/tournaments', null, as('tok-vinit'))).json.tournaments.map(t => t.leagueKey), ['other cup']);
  eq('a tournament of another account cannot be given to a client', (await request(port, 'POST', `/api/clients/${A.clientId}/tournaments`, { leagueKey: 'other cup' }, as('tok-work'))).status, 404);
  r = await request(port, 'POST', `/api/clients/${A.clientId}/tournaments`, { leagueKey: 'summer cup' }, as('tok-work'));
  let T = r.json.tournament;
  eq('GENERATE TOURNAMENT PAGE: a working link at once, no domain needed', [r.json.outcome, T.slug, T.urls.path, T.urls.primary, T.published, T.status, T.stats.matches], ['created', 'summer-cup', '/client/fgsn-cricket/tournament/summer-cup', '', true, 'ongoing', 2]);
  eq('…asking again keeps the same page', (await request(port, 'POST', `/api/clients/${A.clientId}/tournaments`, { leagueKey: 'summer cup' }, as('tok-work'))).json.outcome, 'kept');
  r = await request(port, 'POST', `/api/clients/${B.clientId}/tournaments`, { leagueKey: 'summer cup' }, as('tok-work'));
  eq('another client cannot take it without asking', [r.status, r.json.code, r.json.clientName], [409, 'OTHER_CLIENT', 'FGSN Cricket']);
  r = await request(port, 'POST', '/api/client-links', { clientId: B.clientId, matchId: 'sc-1', leagueName: 'Summer Cup' }, as('tok-work'));
  eq('a match of FGSN\'s tournament is never given to another client on its own', [r.status, r.json.code], [409, 'TOURNAMENT_CLIENT']);
  r = await request(port, 'POST', '/api/client-links', { clientId: A.clientId, matchId: 'sc-1', leagueName: 'Summer Cup' }, as('tok-work'));
  eq('…to its own client it is', r.json.success, true);
  // a match given to Jeeth on its own, then its whole tournament to FGSN
  const wl = (await request(port, 'POST', '/api/client-links', { clientId: B.clientId, matchId: 'wc-1', leagueName: 'Winter Cup' }, as('tok-work'))).json.link;
  r = await request(port, 'POST', `/api/clients/${A.clientId}/tournaments`, { leagueKey: 'winter cup' }, as('tok-work'));
  eq('the tournament of a match that is Jeeth\'s: asks first (lists it)', [r.status, r.json.code, r.json.conflicts.map(c => [c.matchId, c.clientName])], [409, 'MATCH_CONFLICTS', [['wc-1', 'Jeeth']]]);
  r = await request(port, 'POST', `/api/clients/${A.clientId}/tournaments`, { leagueKey: 'winter cup', move: true }, as('tok-work'));
  const W = r.json.tournament;
  const wlNow = (await request(port, 'GET', '/api/client-links?matchId=wc-1', null, as('tok-work'))).json.link;
  eq('…moved: the match is FGSN\'s now, with a new code (Jeeth\'s old link stops)', [r.json.movedMatches, wlNow.clientId, wlNow.code !== wl.code, (await raw(port, 'GET', `/client/jeeth/match/${wl.code}`)).status], [1, A.clientId, true, 404]);

  console.log('\n=== its data: the same tournament, the client\'s look ===');
  r = await request(port, 'GET', `/api/public/client-tournament/${T.code}`);
  let P = r.json;
  eq('the same matches, points table and leaderboards as the AllSportsLive page', [P.matches.map(m => m.matchId), JSON.stringify(P.pointsTable) === JSON.stringify(ORIG.pointsTable), JSON.stringify(P.leaderboards) === JSON.stringify(ORIG.leaderboards)], [ORIG.matches.map(m => m.matchId), true, true]);
  eq('…no owner account in it; the client\'s colours drive its look', [P.matches.some(m => 'ownerUid' in m), P.thumb.palette[0], P.client.name], [false, '#e11d48', 'FGSN Cricket']);
  r = await request(port, 'PUT', `/api/client-tournaments/${T.code}`, { overrides: { displayName: 'FGSN Premier League 2027', description: 'Twelve teams, one city.', headerText: 'Presented by FGSN', footerText: 'FGSN · Cricket for everyone' }, images: { logo: PNG, cover: PNG, sponsorBanner: PNG }, hiddenMatches: ['sc-2'] }, as('tok-work'));
  T = r.json.tournament;
  eq('the tournament\'s own presentation saved (name, about, logo, cover, hidden match)', [T.name, T.originalName, !!T.images.logo, !!T.images.cover, T.hiddenMatches], ['FGSN Premier League 2027', 'Summer Cup', true, true, ['sc-2']]);
  P = (await request(port, 'GET', `/api/public/client-tournament/${T.code}`)).json;
  eq('…on the page: its name, about, logo and cover; the hidden match left out; the standings unchanged', [P.displayName, P.info.description, /client-tournament-image\/.*\/logo/.test(P.info.logoUrl), /\/cover\?v=/.test(P.thumb.url), P.matches.map(m => m.matchId), JSON.stringify(P.pointsTable) === JSON.stringify(ORIG.pointsTable)], ['FGSN Premier League 2027', 'Twelve teams, one city.', true, true, ['sc-1', 'sc-3'], true]);
  eq('…and the AllSportsLive page still has its own name and every match', [(await request(port, 'GET', '/api/public/tournament/tokSummer')).json.displayName, (await request(port, 'GET', '/api/public/tournament/tokSummer')).json.matches.length], ['Summer Cup', 3]);
  const pl = await request(port, 'GET', `/api/public/client-tournament/${T.code}/players`);
  const plO = await request(port, 'GET', '/api/public/tournament/tokSummer/players');
  eq('its players (highlights panel): the same handler, the same answer', [pl.status, JSON.stringify(pl.json) === JSON.stringify(plO.json)], [200, true]);
  const pc = await request(port, 'GET', `/api/public/client-tournament/${T.code}/player-clips?name=${encodeURIComponent('FAL P1')}`);
  const pcO = await request(port, 'GET', `/api/public/tournament/tokSummer/player-clips?name=${encodeURIComponent('FAL P1')}`);
  eq('…its player clips too', [pc.status, JSON.stringify(pc.json) === JSON.stringify(pcO.json)], [200, true]);
  eq('a match of it: the same saved scorecard', (await request(port, 'GET', `/api/public/client-tournament/${T.code}/m/sc-1/match`)).json.match.scoreA, (await request(port, 'GET', '/api/public/tournament/tokSummer/match/sc-1')).json.match.scoreA);
  eq('…a hidden match, or another tournament\'s, does not open', [(await request(port, 'GET', `/api/public/client-tournament/${T.code}/m/sc-2/match`)).status, (await request(port, 'GET', `/api/public/client-tournament/${T.code}/m/wc-1/match`)).status], [404, 404]);

  console.log('\n=== its pages ===');
  let page = await raw(port, 'GET', T.urls.path);
  ok('the tournament page: served, kept out of search on allsportslivestreams.com', page.status === 200 && page.headers['x-robots-tag'] === 'noindex');
  ok('…titled and previewed in the client\'s name', page.body.includes('<title>FGSN Premier League 2027 — FGSN Cricket</title>') && page.body.includes('og:title" content="FGSN Premier League 2027 — FGSN Cricket"') && /og:image" content="[^"]+\/cover\?v=/.test(page.body));
  ok('…the brand bar leads to the client\'s tournaments; its footer and line are the client\'s', page.body.includes(`<a id="brand-id" href="/client/fgsn-cricket/tournaments">`) && page.body.includes('FGSN · Cricket for everyone') && page.body.includes('Presented by FGSN') && page.body.includes('tel:+919876543210'));
  eq('…no AllSportsLive name or address in the page itself', visibleText(page.body).match(/All Sports Live|AllSportsLive|allsportslivestreams\.com/gi), null);
  ok('…it reads the client tournament data', page.body.includes(`"api":"/api/public/client-tournament/${T.code}"`) && page.body.includes('"base":"/client/fgsn-cricket/tournament/summer-cup"'));
  page = await raw(port, 'GET', `${T.urls.path}/match/sc-1`);
  ok('a match of it: the client scorecard, with the way back to the tournament', page.status === 200 && page.body.includes('Scorecard by </span>FGSN Cricket') && page.body.includes('← Back to tournament') && page.body.includes(`href="/client/fgsn-cricket/tournament/summer-cup"`) && page.body.includes('<b>Falcons XI vs Rangers CC</b>'));
  ok('…titled with match, tournament and client', page.body.includes('<title>Falcons XI vs Rangers CC — FGSN Premier League 2027 — FGSN Cricket</title>'));
  eq('…a hidden match: not available', (await raw(port, 'GET', `${T.urls.path}/match/sc-2`)).status, 404);
  eq('an old page name goes to the current one', [(await request(port, 'PUT', `/api/client-tournaments/${T.code}`, { slug: 'fgsn-pl-2027' }, as('tok-work'))).json.tournament.urls.path, (await raw(port, 'GET', '/client/fgsn-cricket/tournament/summer-cup/match/sc-1')).headers.location], ['/client/fgsn-cricket/tournament/fgsn-pl-2027', '/client/fgsn-cricket/tournament/fgsn-pl-2027/match/sc-1']);
  T = (await request(port, 'GET', `/api/clients/${A.clientId}/tournaments`, null, as('tok-work'))).json.tournaments.find(t => t.code === T.code);
  page = await raw(port, 'GET', '/client/fgsn-cricket/tournaments');
  ok('the client\'s tournaments page lists both of its tournaments', page.status === 200 && page.body.includes('"name":"FGSN Premier League 2027"') && page.body.includes('"name":"Winter Cup"') && page.body.includes('<h1>Tournaments</h1>'));
  eq('…and has no AllSportsLive name in it', visibleText(page.body).match(/All Sports Live|AllSportsLive/gi), null);
  await request(port, 'PUT', `/api/client-tournaments/${W.code}`, { published: false }, as('tok-work'));
  eq('an unpublished page: gone from the list, its link not available', [(await request(port, 'GET', `/api/public/client-hub/${A.clientId}`)).json.tournaments.map(t => t.slug), (await raw(port, 'GET', W.urls.path)).status, (await request(port, 'GET', `/api/public/client-tournament/${W.code}`)).status], [['fgsn-pl-2027'], 404, 404]);

  console.log('\n=== the owner\'s private tournament, shared through a client ===');
  const O = (await request(port, 'POST', '/api/clients', { name: 'Owner Client', displayName: 'Owner Client' }, as('tok-owner'))).json.client;
  const OT = (await request(port, 'POST', `/api/clients/${O.clientId}/tournaments`, { leagueKey: 'private cup' }, as('tok-owner'))).json.tournament;
  eq('its client page opens (shared on purpose), its public token still does not', [(await request(port, 'GET', `/api/public/client-tournament/${OT.code}`)).json.matches.length, (await raw(port, 'GET', OT.urls.path)).status, (await request(port, 'GET', '/api/public/tournament/tokPrivate')).status], [1, 200, 404]);

  console.log('\n=== the client\'s own domain ===');
  const HOST = 'scorecard.fgsn.example.com';
  await request(port, 'POST', `/api/clients/${A.clientId}/domains`, { hostname: HOST }, as('tok-work'));
  const H = require('../client-scorecards.js')._testHooks;
  H.resolveCname = async (h) => [process.env.RENDER_EXTERNAL_HOSTNAME || 'svc.onrender.com'];
  H.fetch = async (u) => { const x = new URL(u); const res = await raw(port, 'GET', x.pathname, { Host: x.hostname }); return new Response(res.body, { status: res.status }); };
  const dom = (await request(port, 'POST', `/api/clients/${A.clientId}/domains/${HOST}/check`, null, as('tok-work'))).json.domain;
  eq('connected (DNS + HTTPS stood in for)', dom.status, 'connected');
  T = (await request(port, 'GET', `/api/clients/${A.clientId}/tournaments`, null, as('tok-work'))).json.tournaments.find(t => t.code === T.code);
  eq('the tournament\'s address to share is now the client\'s domain', [T.urls.primary, T.urls.hubPrimary], [`https://${HOST}/tournament/fgsn-pl-2027`, `https://${HOST}/`]);
  const HH = { Host: HOST };
  page = await raw(port, 'GET', '/', HH);
  ok(`${HOST}/: the client's tournaments`, page.status === 200 && page.body.includes('<h1>Tournaments</h1>') && page.body.includes('"tbase":"/tournament/"'));
  page = await raw(port, 'GET', '/tournament/fgsn-pl-2027', HH);
  ok(`${HOST}/tournament/fgsn-pl-2027: the tournament page, canonical on the client's domain`, page.status === 200 && page.body.includes(`<link rel="canonical" href="https://${HOST}/tournament/fgsn-pl-2027">`) && page.body.includes('"base":"/tournament/fgsn-pl-2027"') && page.body.includes('<a id="brand-id" href="/">'));
  page = await raw(port, 'GET', '/tournament/fgsn-pl-2027/match/sc-1', HH);
  ok(`${HOST}/tournament/…/match/sc-1: the match, the way back on the same domain`, page.status === 200 && page.body.includes('href="/tournament/fgsn-pl-2027"') && page.body.includes(`<link rel="canonical" href="https://${HOST}/tournament/fgsn-pl-2027/match/sc-1">`));
  for (const p of [`/api/public/client-tournament/${T.code}`, `/api/public/client-tournament/${T.code}/players`, `/api/public/client-hub/${A.clientId}`, '/tournament-art.js']) {
    eq(`${HOST}${p}: open (the page needs it)`, (await raw(port, 'GET', p, HH)).status, 200);
  }
  for (const p of [`/api/public/client-tournament/${OT.code}`, `/client/fgsn-cricket/tournament/fgsn-pl-2027`, '/score/tournament/tokSummer', '/api/public/tournament/tokSummer', '/cricket-panel', '/score-tournament.html']) {
    eq(`${HOST}${p}: closed (another client's, or AllSportsLive's)`, (await raw(port, 'GET', p, HH)).status, 404);
  }
  await request(port, 'PUT', `/api/clients/${A.clientId}`, { seo: { indexable: true } }, as('tok-work'));
  eq('robots.txt there opens the tournament pages too, once the client allows search', (await raw(port, 'GET', '/robots.txt', HH)).body, 'User-agent: *\nAllow: /match/\nAllow: /tournament/\nAllow: /tournaments\nDisallow: /api/\nDisallow: /m/\n');

  console.log('\n=== in a browser ===');
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 1 });
  await ctx.route('**/*', (rt) => {
    const u = new URL(rt.request().url());
    if (u.hostname === '127.0.0.1') return rt.continue();
    if (u.hostname === 'www.gstatic.com' && /firebase-app-compat/.test(u.pathname)) return rt.fulfill({ contentType: 'application/javascript', body: FIREBASE_STUB });
    if (u.hostname === 'www.gstatic.com' && /firebasejs/.test(u.pathname)) return rt.fulfill({ contentType: 'application/javascript', body: '' });
    return rt.abort();
  });
  const pg = await ctx.newPage();
  const errs = []; pg.on('pageerror', (e) => errs.push(e.message));
  await pg.goto(url(T.urls.path));
  await pg.waitForFunction(() => document.getElementById('tourney-name') && document.querySelectorAll('.mcard').length >= 2, null, { timeout: 15000 });
  await pg.waitForTimeout(600);
  const seen = await pg.evaluate(() => ({
    name: document.getElementById('tourney-name').textContent, title: document.title,
    brand: document.querySelector('#brand-text .name').textContent,
    asl: (document.body.innerText.match(/All Sports Live|AllSportsLive/gi) || []).length,
    hrefs: [...document.querySelectorAll('a.mcard')].map(a => a.getAttribute('href')),
    tabs: [...document.querySelectorAll('.tab-btn')].map(b => b.textContent.trim()),
    footer: !!document.querySelector('footer.cs-foot') && !document.querySelector('footer.asl-foot'),
    logo: (document.querySelector('#tourney-hero img.th-logo') || {}).getAttribute ? document.querySelector('#tourney-hero img.th-logo').getAttribute('src') : ''
  }));
  eq('the page: the tournament under the client\'s name, its own tabs, no AllSportsLive', [seen.name, seen.title, seen.brand, seen.asl, seen.footer, seen.tabs], ['FGSN Premier League 2027', 'FGSN Premier League 2027 — FGSN Cricket', 'FGSN Cricket', 0, true, ['Matches', 'Points Table', 'Leaderboards']]);
  eq('…its matches open as the client\'s match pages', seen.hrefs, ['/client/fgsn-cricket/tournament/fgsn-pl-2027/match/sc-1']);
  ok('…its own logo in the hero', /client-tournament-image\/.+\/logo/.test(seen.logo));
  if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await pg.screenshot({ path: `${process.env.SHOTS}/tournament.png` }); }
  await pg.click('a.mcard');
  await pg.waitForFunction(() => /falcons/i.test(document.body.innerText) && document.querySelector('.cs-back'), null, { timeout: 15000 });
  await pg.waitForTimeout(800);
  const mseen = await pg.evaluate(() => ({ path: location.pathname, back: document.querySelector('.cs-back').getAttribute('href'), crumbs: document.querySelector('.cs-crumbs nav').innerText.replace(/\s+/g, ' '), asl: (document.body.innerText.match(/All Sports Live|AllSportsLive/gi) || []).length }));
  eq('clicking it: the client match page, the trail and the way back', [mseen.path, mseen.back, mseen.crumbs, mseen.asl], ['/client/fgsn-cricket/tournament/fgsn-pl-2027/match/sc-1', '/client/fgsn-cricket/tournament/fgsn-pl-2027', 'FGSN Cricket › FGSN Premier League 2027 › Falcons XI vs Rangers CC', 0]);
  if (process.env.SHOTS) await pg.screenshot({ path: `${process.env.SHOTS}/tournament-match.png` });
  await pg.click('.cs-back');
  await pg.waitForFunction(() => document.getElementById('tourney-name'), null, { timeout: 15000 });
  eq('← Back to tournament: back on the tournament page', await pg.evaluate(() => location.pathname), '/client/fgsn-cricket/tournament/fgsn-pl-2027');
  await pg.goto(url('/client/fgsn-cricket/tournaments'));
  await pg.waitForSelector('.ht');
  eq('the client\'s tournaments page: one card per published tournament, opening it', await pg.$$eval('.ht', a => a.map(x => [x.querySelector('.ht-name').textContent, x.getAttribute('href')])), [['FGSN Premier League 2027', '/client/fgsn-cricket/tournament/fgsn-pl-2027']]);
  if (process.env.SHOTS) await pg.screenshot({ path: `${process.env.SHOTS}/hub.png` });
  await pg.setViewportSize({ width: 390, height: 844 });
  for (const p of [T.urls.path, `${T.urls.path}/match/sc-1`, '/client/fgsn-cricket/tournaments']) {
    await pg.goto(url(p)); await pg.waitForTimeout(1500);
    eq(`a phone, ${p.replace('/client/fgsn-cricket', '')}: no sideways scroll`, await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    if (process.env.SHOTS) await pg.screenshot({ path: `${process.env.SHOTS}/phone-${p.split('/').pop()}.png` });
  }
  eq('no page errors', errs, []);
  await runPanel({ browser, url, port, A, as });
  await browser.close();

  console.log('\n=== taking it away ===');
  eq('removing the page: its link stops, the tournament and its matches are untouched', [(await request(port, 'DELETE', `/api/client-tournaments/${T.code}`, null, as('tok-work'))).status, (await raw(port, 'GET', '/client/fgsn-cricket/tournament/fgsn-pl-2027')).status, (await request(port, 'GET', '/api/public/tournament/tokSummer')).json.matches.length], [200, 404, 3]);
  eq('…and the match it held can now be given to another client', (await request(port, 'POST', '/api/client-links', { clientId: B.clientId, matchId: 'sc-2', leagueName: 'Summer Cup' }, as('tok-work'))).json.success, true);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// The Client Scorecard Manager in a cricket panel: Tournament Pages.
async function runPanel({ browser, url, port, A, as }){
  console.log('\n=== the panel: Tournament Pages ===');
  const SIGNED_IN = FIREBASE_STUB.replace('currentUser: null', "currentUser: { uid: 'u-work', getIdToken: function(){ return Promise.resolve('tok-work'); } }").replace('cb(null)', 'cb({ uid: "u-work" })');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await ctx.route('**/*', (rt) => {
    const u = new URL(rt.request().url());
    if (u.hostname === '127.0.0.1') return rt.continue();
    if (u.hostname === 'www.gstatic.com' && /firebase-app-compat/.test(u.pathname)) return rt.fulfill({ contentType: 'application/javascript', body: SIGNED_IN });
    if (u.hostname === 'www.gstatic.com' && /firebasejs/.test(u.pathname)) return rt.fulfill({ contentType: 'application/javascript', body: '' });
    if (u.hostname === 'cdnjs.cloudflare.com' && /qrcode/.test(u.pathname)) { try { return rt.fulfill({ contentType: 'application/javascript', body: fs.readFileSync(require.resolve('qrcodejs/qrcode.min.js'), 'utf8') }); } catch (e) { return rt.abort(); } }
    return rt.abort();
  });
  const pg = await ctx.newPage();
  const errs = []; pg.on('pageerror', (e) => errs.push(e.message));
  await pg.goto(url('/cricket-panel3'));
  await pg.waitForSelector('#csm-open', { timeout: 20000 });
  await pg.click('#csm-open');
  await pg.waitForSelector('#csm .csm-stat', { timeout: 15000 });
  const tp = await pg.$$eval('#csm .csm-stat', els => els.map(e => [e.querySelector('span').textContent, e.querySelector('b').textContent]).find(x => x[0] === 'Tournament pages'));
  eq('the dashboard counts the published tournament pages', tp, ['Tournament pages', '1']);
  await pg.click(`#csm [data-a="open-client"][data-id="${A.clientId}"][data-tab="tournaments"]`);
  await pg.waitForSelector('#csm .csm-tcard', { timeout: 10000 });
  eq('the client\'s Tournament Pages: its pages, published and hidden', (await pg.$$eval('#csm .csm-tcard', cs => cs.map(c => [c.querySelector('.csm-name').textContent, c.querySelector('.csm-pub').textContent.trim()]))).sort(), [['FGSN Premier League 2027', 'Published'], ['Winter Cup', 'Hidden']]);
  ok('…with the client overview (tournaments, published, matches, live, completed, domain)', (await pg.$$eval('#csm .csm-ostats .csm-stat span', s => s.map(x => x.textContent))).join('|').startsWith('Tournaments|Published pages|Total matches|Live matches|Completed|Custom domain'));
  // + ADD TOURNAMENT → GENERATE TOURNAMENT PAGE
  await pg.click('#csm [data-a="t-add-open"]');
  await pg.waitForSelector('#csm-tlist [data-tpick="autumn cup"]', { timeout: 10000 });
  eq('the account\'s tournaments, the ones already this client\'s marked "Added"', (await pg.$$eval('#csm-tlist .csm-mi', r => r.map(x => [x.querySelector('b').textContent, /Added/.test(x.innerText)]))).sort(), [['Autumn Cup', false], ['Spring Cup', false], ['Summer Cup', true], ['Winter Cup', true]]);
  await pg.check('#csm-tlist [data-tpick="autumn cup"]');
  await pg.click('#csm [data-a="t-generate"]');
  await pg.waitForFunction(() => /YOUR TOURNAMENT PAGE IS READY/.test(document.getElementById('csm-modal-layer').innerText), null, { timeout: 10000 });
  const tlink = await pg.$eval('#csm-modal-layer .csm-url span', e => e.textContent);
  // (FGSN's domain is connected: the link is on it)
  ok(`GENERATE TOURNAMENT PAGE → ready at once, on the client's own domain (${tlink})`, tlink === 'https://scorecard.fgsn.example.com/tournament/autumn-cup');
  const viaLink = (u) => raw(port, 'GET', new URL(u).pathname, { Host: new URL(u).hostname });
  const served = await viaLink(tlink);
  ok('…that page opens in FGSN\'s branding', served.status === 200 && served.body.includes('<title>Autumn Cup — FGSN Cricket</title>'));
  // its branding, with the live preview of the real page
  await pg.click('#csm-modal-layer [data-a="t-edit"]');
  await pg.waitForSelector('[data-tf="displayName"]');
  await pg.waitForFunction(() => { const f = document.getElementById('csm-tpv'); try { return f && f.contentDocument && f.contentDocument.getElementById('tourney-name'); } catch (e) { return false; } }, null, { timeout: 20000 });
  await pg.fill('[data-tf="displayName"]', 'FGSN Autumn Classic');
  await pg.fill('[data-tf="headerText"]', 'Under lights at the Oval');
  await pg.waitForFunction(() => { const d = document.getElementById('csm-tpv').contentDocument; return d.getElementById('tourney-name').textContent === 'FGSN Autumn Classic' && /Under lights at the Oval/.test(d.querySelector('.cs-band .cs-htext').textContent); }, null, { timeout: 5000 });
  ok('Tournament branding: the real tournament page repaints as you type (nothing saved yet)', true);
  if (process.env.SHOTS) await pg.screenshot({ path: `${process.env.SHOTS}/panel-t-editor.png` });
  await pg.click('[data-a="t-save"]');
  await pg.waitForFunction(() => /saved/.test(document.getElementById('csm-toasts').innerText), null, { timeout: 10000 });
  const autumnCode = (await request(port, 'GET', `/api/clients/${A.clientId}/tournaments`, null, as('tok-work'))).json.tournaments.find(t => t.leagueKey === 'autumn cup');
  eq('…saved: the page shows it (the AllSportsLive tournament keeps its name)', [autumnCode.name, (await request(port, 'GET', `/api/public/client-tournament/${autumnCode.code}`)).json.displayName, (await request(port, 'GET', '/api/public/tournament/tokAutumn')).json.displayName], ['FGSN Autumn Classic', 'FGSN Autumn Classic', 'Autumn Cup']);
  await pg.click('[data-a="t-back"]');
  await pg.waitForSelector('#csm .csm-tcard');
  // which matches show
  await pg.click(`#csm [data-a="t-matches"][data-t="${autumnCode.code}"]`);
  await pg.waitForSelector('[data-tshow="ac-2"]');
  await pg.uncheck('[data-tshow="ac-2"]');
  await pg.click('[data-a="t-matches-save"]');
  await pg.waitForFunction(() => /hidden from the page/.test(document.getElementById('csm-toasts').innerText), null, { timeout: 10000 });
  eq('Matches shown: one match unticked → hidden from the page only', (await request(port, 'GET', `/api/public/client-tournament/${autumnCode.code}`)).json.matches.map(m => m.matchId), ['ac-1']);
  // hide the page
  await pg.click(`#csm [data-a="t-publish"][data-t="${autumnCode.code}"]`);
  await pg.click('[data-a="cf-yes"]');
  await pg.waitForFunction(() => /hidden/.test(document.getElementById('csm-toasts').innerText), null, { timeout: 10000 });
  eq('Hide page: not available, until published again', (await viaLink(tlink)).status, 404);
  const pl = (await request(port, 'GET', `/api/clients/${A.clientId}/tournaments`, null, as('tok-work'))).json.tournaments.find(t => t.leagueKey === 'summer cup');
  // QR + preview of a tournament page
  await pg.click(`#csm [data-a="t-qr"][data-t="${pl.code}"]`);
  await pg.waitForSelector('#csm-qr canvas', { timeout: 10000 });
  ok('a QR code of the tournament link', true);
  await pg.click('[data-a="modal-close"]');
  await pg.click(`#csm [data-a="t-preview"][data-t="${pl.code}"]`);
  await pg.waitForFunction(() => /Points table|No points table/.test((document.getElementById('csm-checks') || {}).innerText || ''), null, { timeout: 15000 });
  eq('Preview: the real page, checked (opens, right client, name, no ASL, data, matches, table)', await pg.$$eval('#csm-checks > div.n', d => d.map(x => x.innerText)), []);
  if (process.env.SHOTS) await pg.screenshot({ path: `${process.env.SHOTS}/panel-t-preview.png` });
  await pg.click('[data-a="modal-close"]');
  if (process.env.SHOTS) { await pg.click('[data-a="tab"][data-v="tournaments"]'); await pg.waitForTimeout(300); await pg.screenshot({ path: `${process.env.SHOTS}/panel-tournaments.png` }); }
  // the wizard: a new client with a tournament page in one go
  await pg.click('#csm .csm-top [data-a="wizard"]');
  await pg.fill('[data-f="name"]', 'Eastgate Sports Trust');
  await pg.click('[data-a="wiz-next"]');
  await pg.waitForFunction(() => /Step 2 of 5/.test(document.getElementById('csm-main').innerText), null, { timeout: 10000 });
  await pg.click('[data-a="wiz-next"]');
  await pg.waitForSelector('#csm-tlist [data-tpick="spring cup"]', { timeout: 10000 });
  await pg.check('#csm-tlist [data-tpick="spring cup"]');
  await pg.click('[data-a="wiz-next"]');
  await pg.waitForFunction(() => /Step 4 of 5/.test(document.getElementById('csm-main').innerText), null, { timeout: 15000 });
  ok('wizard step 3 → 4: the tournament page link, made with the client', /tournament page/.test(await pg.innerText('#csm-main')) && /\/tournament\/spring-cup/.test(await pg.innerText('#csm-main')));
  await pg.click('[data-a="wiz-next"]');
  await pg.waitForFunction(() => /YOUR CLIENT SCORECARD IS READY/.test(document.getElementById('csm-main').innerText) && document.querySelector('[data-a="t-copy"]'), null, { timeout: 10000 });
  ok('…step 5: ready, with "Copy tournament link" and the tournament page preview', /Copy tournament link/i.test(await pg.innerText("#csm-main")) && /Tournament page preview/i.test(await pg.innerText('#csm-main')));
  eq('no errors from the workspace', errs.filter(m => /csm|client|scorecard|tournament/i.test(m)), []);
  await ctx.close();
}
