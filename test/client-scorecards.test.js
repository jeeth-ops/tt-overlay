// 🏷️ CLIENT SCORECARDS (client-scorecards.js + client-scorecard-panel.js) —
// the REAL server.js, booted here on the in-memory MongoDB, and the real
// pages in Chromium:
//   • the website no longer hands out its own source code or a match
//     owner's account id;
//   • only a signed-in creator account can manage clients — a uid typed into
//     the URL is not enough — and each account sees only its own;
//   • the dashboard's numbers are counted from the records;
//   • a client link serves the SAME match (its cards, deliveries, clips) in
//     the client's branding, with no AllSportsLive name left on the page —
//     while the normal scorecard stays exactly as it was;
//   • one client per match; several matches at once; moving a match, a link
//     switched off, a new code, a client switched off each retire the old link;
//   • a custom domain is "Connected" only after DNS points here AND the
//     address answers this app over HTTPS (DNS, HTTPS and Render are stood in
//     for — no real domain is touched); only then is it put in shared links;
//   • on a client's own domain only the client scorecard opens;
//   • the preview is the real page, and takes unsaved branding live;
//   • both cricket panels: the Client Scorecard Manager — create a client in
//     the wizard, generate the scorecard of the panel's match, domain guide.
//
//   node test/client-scorecards.test.js        (SHOTS=<dir> saves screenshots)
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
const TARGET = 'asl-test-service.onrender.com';

const WORK = F.USERS.work, VINIT = F.USERS.vinit, OTHER = F.USERS.other;
const TEAM = (name, short, ids) => ({ name, short, color: '#1d4ed8', players: ids.map((n, i) => F.P(`${name.split(' ')[0]} P${i + 1}`, `${short}-${i + 1}`)) });

function raw(port, method, path, headers){
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: headers || {} }, (res) => {
      let buf = ''; res.on('data', c => { buf += c; }); res.on('end', () => resolve({ status: res.statusCode, body: buf, headers: res.headers }));
    });
    r.on('error', reject); r.end();
  });
}

(async () => {
  process.env.RENDER_EXTERNAL_HOSTNAME = TARGET;
  process.env.CLIENT_DOMAIN_CHECK_GAP_MS = '1200';
  const { port, url, mem } = await bootServer({
    idTokens: { 'tok-work': { uid: WORK.uid, email: WORK.email }, 'tok-vinit': { uid: VINIT.uid, email: VINIT.email }, 'tok-other': { uid: OTHER.uid, email: OTHER.email } },
    users: F.EMAIL_OF,
    seed: async (mem) => {
      const c = F.collections(mem);
      await F.addLeague(c, { ownerUid: WORK.uid, leagueKey: 'summer cup', name: 'Summer Cup', token: 'tokSummer' });
      await F.addMatch(c, { ownerUid: WORK.uid, leagueKey: 'summer cup', leagueName: 'Summer Cup', matchId: 'm-final', roomId: 'ROOM-FINAL',
        teamA: TEAM('Falcons XI', 'FAL', [1, 2, 3, 4, 5, 6]), teamB: TEAM('Rangers CC', 'RNG', [1, 2, 3, 4, 5, 6]), overs: 3 });
      await F.addMatch(c, { ownerUid: WORK.uid, leagueKey: '__single_matches__', matchId: 'm-single', roomId: 'ROOM-SINGLE',
        teamA: TEAM('Tigers', 'TIG', [1, 2, 3, 4, 5]), teamB: TEAM('Lions', 'LIO', [1, 2, 3, 4, 5]), overs: 2, seed: 3 });
      await F.addMatch(c, { ownerUid: WORK.uid, leagueKey: 'summer cup', leagueName: 'Summer Cup', matchId: 'm-semi', roomId: 'ROOM-SEMI',
        teamA: TEAM('Hawks', 'HWK', [1, 2, 3, 4, 5]), teamB: TEAM('Owls', 'OWL', [1, 2, 3, 4, 5]), overs: 2, seed: 7 });
      await F.addMatch(c, { ownerUid: VINIT.uid, leagueKey: 'other cup', leagueName: 'Other Cup', matchId: 'm-vinit', roomId: 'ROOM-VINIT',
        teamA: TEAM('Kings', 'KNG', [1, 2, 3, 4, 5]), teamB: TEAM('Queens', 'QNS', [1, 2, 3, 4, 5]), overs: 2, seed: 9 });
    }
  });
  const H = require('../client-scorecards.js')._testHooks;
  const as = (tok) => ({ Authorization: `Bearer ${tok}` });

  console.log('\n=== Phase 0: what the website hands out ===');
  for (const p of ['/server.js', '/client-scorecards.js', '/tennis-server.js', '/package.json', '/CLIENT-SCORECARDS.md', '/test/server-boot.js', '/stream-engine/server.js', '/%73erver.js', '/SERVER.JS']) {
    eq(`${p}: not downloadable`, (await raw(port, 'GET', p)).status, 404);
  }
  for (const p of ['/asl-footer.js', '/cricket-share.js', '/client-scorecard-panel.js', '/clip-player.js', '/logo.png', '/cricket-scorecard.html']) {
    eq(`${p}: pages still load it`, (await raw(port, 'GET', p)).status, 200);
  }
  let r = await request(port, 'GET', '/api/public/match/m-single');
  eq('a public single match: the scorecard is there, the owner account is not', [r.json.success, !!r.json.match.battingCard, 'ownerUid' in r.json.match], [true, true, false]);
  r = await request(port, 'GET', '/api/public/tournament/tokSummer');
  eq('a public tournament: its match list carries no owner account', [r.json.matches.length, r.json.matches.some(m => 'ownerUid' in m)], [2, false]);

  console.log('\n=== who may manage clients ===');
  eq('no sign-in: refused', (await request(port, 'GET', '/api/clients')).status, 401);
  eq('a uid in the URL is not a sign-in', (await request(port, 'GET', `/api/clients?uid=${WORK.uid}`)).status, 401);
  eq('a signed-in account that is not a creator: refused', (await request(port, 'GET', '/api/client-scorecards/overview', null, as('tok-other'))).status, 403);
  r = await request(port, 'GET', '/api/client-scorecards/overview', null, as('tok-work'));
  eq('a creator: the dashboard starts at zero (no made-up numbers)', r.json.totals, { clients: 0, activeClients: 0, activeScorecards: 0, clientMatches: 0, connectedDomains: 0, pendingDomains: 0, problemDomains: 0, tournaments: 0, publishedTournaments: 0 });

  console.log('\n=== clients ===');
  eq('a client needs a name', (await request(port, 'POST', '/api/clients', { displayName: 'x' }, as('tok-work'))).json.error, 'The client / organisation name is required');
  eq('a bad colour is refused', (await request(port, 'POST', '/api/clients', { name: 'X', colors: { primary: 'red' } }, as('tok-work'))).json.error, 'The primary colour must look like #1a2b3c');
  eq('an unknown style choice is refused', (await request(port, 'POST', '/api/clients', { name: 'X', style: { header: 'neon' } }, as('tok-work'))).status, 400);
  eq('an SVG / non-picture logo is refused', (await request(port, 'POST', '/api/clients', { name: 'X', images: { logo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' } }, as('tok-work'))).status, 400);
  r = await request(port, 'POST', '/api/clients', {
    name: 'Fine Grounds Sports Network', displayName: 'FGSN', shortName: 'FGSN', description: 'Club cricket in the city',
    colors: { primary: '#e11d48', secondary: '#111827' }, style: { background: 'tint', header: 'solid', logoPosition: 'center', preset: 'crimson' },
    website: 'fgsn.example.com', contact: 'info@fgsn.example.com', tournamentName: 'FGSN Premier League 2026',
    headerText: 'Presented by FGSN', footerText: 'FGSN · Scores for every ground', images: { logo: PNG, sponsor: PNG }
  }, as('tok-work'));
  const A = r.json.client;
  eq('created: link name from the short name, colours, style, cleaned website, active', [r.status, A.slug, A.colors.primary, A.style, A.website, A.active, !!A.logoUrl, A.seo], [200, 'fgsn', '#e11d48', { background: 'tint', logoPosition: 'center', header: 'solid', preset: 'crimson' }, 'https://fgsn.example.com/', true, true, { indexable: false }]);
  r = await request(port, 'POST', '/api/clients', { name: 'Jeeth Demo Scores', displayName: 'Jeeth', colors: { primary: '#f59e0b' } }, as('tok-work'));
  const B = r.json.client;
  eq('a second client (no logo, default style)', [B.slug, B.logoUrl, B.style.header], ['jeeth', '', 'glass']);
  r = await request(port, 'GET', '/api/clients', null, as('tok-work'));
  eq('the directory: both, with their counts, and no picture data in it', [r.json.clients.map(c => c.displayName), r.json.clients.map(c => c.stats.matches), JSON.stringify(r.json).includes('iVBOR')], [['Jeeth', 'FGSN'], [0, 0], false]);
  eq('another creator account does not see them', (await request(port, 'GET', '/api/clients', null, as('tok-vinit'))).json.clients, []);
  eq('…nor can change one', (await request(port, 'PUT', `/api/clients/${A.clientId}`, { name: 'Hijack' }, as('tok-vinit'))).status, 404);
  const logo = await raw(port, 'GET', A.logoUrl);
  eq('the logo is served as a picture', [logo.status, logo.headers['content-type'], logo.headers['x-content-type-options']], [200, 'image/png', 'nosniff']);

  console.log('\n=== the account\'s matches, and putting them under a client ===');
  r = await request(port, 'GET', '/api/client-scorecards/matches', null, as('tok-work'));
  const ms = Object.fromEntries(r.json.matches.map(m => [m.matchId, m]));
  eq('the matches to pick from: this account\'s only, with teams, tournament and status', [Object.keys(ms).sort(), ms['m-final'].teamA, ms['m-final'].tournament, ms['m-final'].status, ms['m-single'].tournament, ms['m-final'].link], [['m-final', 'm-semi', 'm-single'], 'Falcons XI', 'Summer Cup', 'completed', '', null]);
  eq('…and searchable', (await request(port, 'GET', '/api/client-scorecards/matches?q=hawks', null, as('tok-work'))).json.matches.map(m => m.matchId), ['m-semi']);
  r = await request(port, 'POST', '/api/client-links', { clientId: A.clientId, matchId: 'm-final', leagueName: 'Summer Cup', roomId: 'ROOM-FINAL', label: 'Falcons XI vs Rangers CC' }, as('tok-work'));
  let link = r.json.link;
  eq('one click: the link of the match, at once — no domain needed', [r.json.outcome, /^[A-Za-z0-9]{10}$/.test(link.code), link.urls.path, link.urls.primary, link.match.teamA, link.match.status], ['created', true, `/client/fgsn/match/${link.code}`, '', 'Falcons XI', 'completed']);
  r = await request(port, 'POST', '/api/client-links/bulk', { clientId: B.clientId, matches: [{ matchId: 'm-final', leagueKey: 'summer cup' }, { matchId: 'm-single', leagueKey: '__single_matches__' }, { matchId: 'bad id!' }] }, as('tok-work'));
  eq('several at once: a match of another client is not taken over without asking', [r.json.result.created, r.json.result.conflicts, r.json.result.errors.length], [['m-single'], [{ matchId: 'm-final', clientName: 'FGSN' }], 1]);
  const bSingle = r.json.links.find(l => l.matchId === 'm-single');
  r = await request(port, 'POST', '/api/client-links/bulk', { clientId: A.clientId, matches: [{ matchId: 'm-final', leagueKey: 'summer cup' }, { matchId: 'm-semi', leagueKey: 'summer cup' }] }, as('tok-work'));
  eq('the same match again for the same client: kept, same link', [r.json.result.kept, r.json.result.created, r.json.links.find(l => l.matchId === 'm-final').code], [['m-final'], ['m-semi'], link.code]);
  r = await request(port, 'GET', '/api/client-scorecards/overview', null, as('tok-work'));
  eq('the dashboard counts them', [r.json.totals.clients, r.json.totals.clientMatches, r.json.totals.activeScorecards, r.json.recentLinks.length], [2, 3, 3, 3]);
  r = await request(port, 'GET', '/api/clients', null, as('tok-work'));
  eq('…and the directory', r.json.clients.map(c => [c.displayName, c.stats.matches, c.stats.active]), [['Jeeth', 1, 1], ['FGSN', 2, 2]]);

  console.log('\n=== the client page ===');
  r = await request(port, 'GET', `/api/public/client/${link.code}/match`);
  eq('its data: the same saved scorecard, no owner account', [r.json.match.matchId, r.json.match.scoreA, 'ownerUid' in r.json.match], ['m-final', (await request(port, 'GET', '/api/public/tournament/tokSummer/match/m-final')).json.match.scoreA, false]);
  const ballsC = await request(port, 'GET', `/api/public/client/${link.code}/balls`);
  const ballsT = await request(port, 'GET', '/api/public/tournament/tokSummer/match/m-final/balls');
  eq('its deliveries: exactly the tournament scorecard\'s', [ballsC.json.balls.length > 10, JSON.stringify(ballsC.json.balls) === JSON.stringify(ballsT.json.balls)], [true, true]);
  let page = await raw(port, 'GET', link.urls.path);
  let text = page.body;
  eq('served, never cached, kept out of search (the address on allsportslivestreams.com)', [page.status, page.headers['cache-control'], page.headers['x-robots-tag'], text.includes('<meta name="robots" content="noindex,nofollow">')], [200, 'no-cache, no-store, must-revalidate', 'noindex', true]);
  ok('…titled with the match and the client', text.includes('<title>Falcons XI vs Rangers CC — FGSN</title>'));
  ok('…a WhatsApp/social preview: client, tournament, result, logo', text.includes('<meta property="og:title" content="Falcons XI vs Rangers CC — FGSN">') && /og:description" content="FGSN Premier League 2026 · [^"]+ — FGSN"/.test(text) && text.includes(`/api/public/client-image/${A.clientId}/logo`));
  ok('…canonical: its own address while no domain is connected', text.includes(`<link rel="canonical" href="http://127.0.0.1:${port}/client/fgsn/match/${link.code}">`));
  ok('…the brand bar, footer, sponsor, contact, colour and style are the client\'s', text.includes('<span class="name-prefix">Scorecard by </span>FGSN</span>') && text.includes('FGSN · Scores for every ground') && text.includes('Sponsored by') && text.includes('info@fgsn.example.com') && text.includes('--cs-p:#e11d48') && text.includes('"cs-bg-tint","cs-hd-solid","cs-logo-center","cs-has-logo"'));
  const visibleAsl = text.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<!--[\s\S]*?-->/g, '').match(/All Sports Live|AllSportsLive|allsportslivestreams\.com/gi);
  eq('…and no AllSportsLive name or address in the page itself', visibleAsl, null);
  ok('…the page knows its match and data, not the account', text.includes('"matchId":"m-final"') && text.includes(`"api":"/api/public/client/${link.code}"`) && !text.includes(WORK.uid));
  eq('the first version\'s address still works', (await raw(port, 'GET', `/c/fgsn/m/${link.code}`)).status, 200);
  eq('an old name in front of the code goes to the current one', (await raw(port, 'GET', `/client/old-name/match/${link.code}`)).headers.location, `/client/fgsn/match/${link.code}`);
  eq('a made-up code: not available (and not indexed)', [(await raw(port, 'GET', '/client/fgsn/match/AAAAAAAAAA')).status, (await raw(port, 'GET', '/client/fgsn/match/AAAAAAAAAA')).headers['x-robots-tag']], [404, 'noindex']);
  const normal = await raw(port, 'GET', '/cricket-scorecard?match=m-final&history=1');
  ok('the normal scorecard is untouched (AllSportsLive, no client)', normal.body.includes('<title>Live Scorecard — All Sports Live</title>') && !normal.body.includes('window.__CLIENT_SCORECARD__=') && normal.body.includes('/asl-footer.js'));

  console.log('\n=== on/off ===');
  r = await request(port, 'POST', `/api/client-links/${link.code}`, { enabled: false }, as('tok-work'));
  eq('a link switched off: "not available"', [r.json.link.enabled, (await raw(port, 'GET', link.urls.path)).status], [false, 404]);
  await request(port, 'POST', `/api/client-links/${link.code}`, { enabled: true }, as('tok-work'));
  r = await request(port, 'POST', `/api/clients/${A.clientId}/status`, { active: false }, as('tok-work'));
  eq('the whole client switched off: every one of its links stops', [r.json.client.active, (await raw(port, 'GET', link.urls.path)).status, (await request(port, 'GET', '/api/client-scorecards/overview', null, as('tok-work'))).json.totals.activeScorecards], [false, 404, 1]);
  await request(port, 'POST', `/api/clients/${A.clientId}/status`, { active: true }, as('tok-work'));
  eq('…and back on: the same links work again', (await raw(port, 'GET', link.urls.path)).status, 200);
  const before = link.code;
  link = (await request(port, 'POST', `/api/client-links/${link.code}`, { regenerate: true }, as('tok-work'))).json.link;
  eq('a new code: the old link stops, the new one works', [link.code !== before, (await raw(port, 'GET', `/client/fgsn/match/${before}`)).status, (await raw(port, 'GET', link.urls.path)).status], [true, 404, 200]);

  console.log('\n=== a custom domain: only "Connected" when it really is ===');
  r = await request(port, 'GET', '/api/client-scorecards/domain-setup', null, as('tok-work'));
  eq('the DNS target is this service\'s own Render address (from Render\'s setting, not made up)', [r.json.target, r.json.targetSource, r.json.renderApi], [TARGET, 'render', false]);
  const addDom = (h, cid) => request(port, 'POST', `/api/clients/${cid || A.clientId}/domains`, { hostname: h }, as('tok-work'));
  for (const [h, why] of [['fgsn.com', 'main domain'], ['www.fgsn.com', 'www.'], ['fgsn.co.in', 'main domain'], ['1.2.3.4', 'IP address'], ['allsportslivestreams.com', 'AllSportsLive website'], ['myapp.onrender.com', 'hosting address'], ['not a host', 'not a valid']]) {
    r = await addDom(h);
    ok(`"${h}" is refused (${why})`, r.status === 400 && r.json.error.includes(why));
  }
  r = await request(port, 'POST', `/api/clients/${A.clientId}/domains`, { domain: 'fgsn.example.com', subdomain: 'scorecard' }, as('tok-work'));
  eq('scorecard + fgsn.example.com → scorecard.fgsn.example.com, "DNS record needed"', [r.json.domain.hostname, r.json.domain.status], ['scorecard.fgsn.example.com', 'dns_required']);
  const HOST = 'scorecard.fgsn.example.com';
  eq('the same domain for another client: refused', (await addDom(HOST, B.clientId)).json.error, `${HOST} is already connected to another client`);
  eq('…and another account cannot touch it', (await request(port, 'POST', `/api/clients/${A.clientId}/domains/${HOST}/check`, null, as('tok-vinit'))).status, 404);
  link = (await request(port, 'GET', `/api/client-links?matchId=m-final`, null, as('tok-work'))).json.link;
  eq('a domain that is not connected is never the shared address', [link.urls.primary, link.urls.domains.map(d => d.status)], ['', ['dns_required']]);

  // the outside world, stood in for
  const dnsTable = {};
  let httpsMode = 'down';
  const realFetch = H.fetch;
  H.resolveCname = async (h) => { const e = dnsTable[h]; if (e && e.cname) return [e.cname]; const err = new Error('no'); err.code = 'ENODATA'; throw err; };
  H.resolve4 = async (h) => { if (h === TARGET) return ['216.24.57.1']; const e = dnsTable[h]; if (e && e.a) return e.a; if (e && e.cname === TARGET) return ['216.24.57.1']; const err = new Error('no'); err.code = 'ENOTFOUND'; throw err; };
  H.fetch = async (u, opts) => {
    const x = new URL(u);
    if (x.hostname === '127.0.0.1') return realFetch(u, opts);
    if (httpsMode === 'tls') { const e = new TypeError('fetch failed'); e.cause = { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }; throw e; }
    if (httpsMode === 'other') return new Response('<html>parked domain</html>', { status: 200 });
    if (httpsMode === 'down') { const e = new TypeError('fetch failed'); e.cause = { code: 'ECONNREFUSED' }; throw e; }
    const res = await raw(port, 'GET', x.pathname, { Host: x.hostname });
    return new Response(res.body, { status: res.status });
  };
  const check = async () => { await new Promise(r => setTimeout(r, 1300)); return (await request(port, 'POST', `/api/clients/${A.clientId}/domains/${HOST}/check`, null, as('tok-work'))).json.domain; };
  let d = await check();
  eq('no DNS record yet: "DNS verification pending", told it can take a while', [d.status, /can take a while/.test(d.detail)], ['dns_pending', true]);
  dnsTable[HOST] = { cname: 'wrong-target.example.net' };
  d = await check();
  eq('a CNAME to the wrong place: a configuration error that says what to change', [d.status, d.detail.includes('wrong-target.example.net') && d.detail.includes(TARGET)], ['config_error', true]);
  dnsTable[HOST] = { a: ['93.184.216.34'] };
  d = await check();
  eq('pointing at another server: a configuration error (with the Cloudflare tip)', [d.status, /DNS only/.test(d.detail)], ['config_error', true]);
  dnsTable[HOST] = { cname: TARGET };
  d = await check();
  eq('DNS right, the service not answering yet: "DNS verified", not connected', [d.status, d.dns.ok, d.https.ok], ['dns_verified', true, false]);
  httpsMode = 'tls';
  d = await check();
  eq('DNS right, certificate not ready: "HTTPS provisioning"', d.status, 'https_provisioning');
  httpsMode = 'other';
  d = await check();
  eq('an address that opens something else: not connected', d.status, 'config_error');
  eq('the check answers only on its own domain', [(await raw(port, 'GET', `/.well-known/asl-client-domain/${'x'.repeat(24)}`, { Host: HOST })).status], [404]);
  httpsMode = 'ok';
  d = await check();
  eq('DNS right and the scorecard answers over HTTPS: CONNECTED', [d.status, !!d.connectedAt, d.https.ok], ['connected', true, true]);
  eq('…checking again within seconds just shows the last result', (await request(port, 'POST', `/api/clients/${A.clientId}/domains/${HOST}/check`, null, as('tok-work'))).json.cached, true);
  link = (await request(port, 'GET', `/api/client-links?matchId=m-final`, null, as('tok-work'))).json.link;
  eq('now the client\'s domain is the address to share', link.urls.primary, `https://${HOST}/match/${link.code}`);
  page = await raw(port, 'GET', link.urls.path);
  ok('…and the allsportslivestreams.com address names it as canonical', page.body.includes(`<link rel="canonical" href="https://${HOST}/match/${link.code}">`));
  r = await request(port, 'GET', '/api/client-scorecards/overview', null, as('tok-work'));
  eq('the dashboard: 1 connected domain, 0 pending', [r.json.totals.connectedDomains, r.json.totals.pendingDomains], [1, 0]);

  console.log('\n=== the client\'s own domain ===');
  const HH = { Host: HOST };
  page = await raw(port, 'GET', `/match/${link.code}`, HH);
  ok(`${HOST}/match/<code>: the client scorecard (not indexed: the client did not ask for it)`, page.status === 200 && page.body.includes('Scorecard by </span>FGSN') && page.body.includes('content="noindex,nofollow"'));
  eq('robots.txt there: keep out', (await raw(port, 'GET', '/robots.txt', HH)).body, 'User-agent: *\nDisallow: /\n');
  await request(port, 'PUT', `/api/clients/${A.clientId}`, { seo: { indexable: true } }, as('tok-work'));
  page = await raw(port, 'GET', `/match/${link.code}`, HH);
  eq('the client allows search: indexed on its own domain only', [page.body.includes('content="index,follow"'), page.headers['x-robots-tag'], (await raw(port, 'GET', link.urls.path)).headers['x-robots-tag']], [true, undefined, 'noindex']);
  eq('…robots.txt: the scorecards open, the API not', (await raw(port, 'GET', '/robots.txt', HH)).body, 'User-agent: *\nAllow: /match/\nAllow: /tournament/\nAllow: /tournaments\nDisallow: /api/\nDisallow: /m/\n');
  for (const p of ['/admin', '/cricket-panel', '/cricket-panel3', '/index.html', '/cricket-scorecard?match=m-final', `/client/fgsn/match/${link.code}`, '/api/public/tournament/tokSummer', '/api/public/match/m-single', '/api/leagues', '/api/clients', '/api/client-scorecards/overview', '/recover', '/client-preview/abc']) {
    eq(`${HOST}${p}: closed`, (await raw(port, 'GET', p, HH)).status, 404);
  }
  eq(`${HOST}/: to the client's website`, (await raw(port, 'GET', '/', HH)).headers.location, 'https://fgsn.example.com/');
  for (const p of [`/api/public/client/${link.code}/match`, '/api/clips/match/ROOM-FINAL', '/socket.io/socket.io.js', '/cricket-select.js?v=2', A.logoUrl]) {
    eq(`${HOST}${p.split('?')[0]}: open (the scorecard needs it)`, (await raw(port, 'GET', p, HH)).status, 200);
  }
  eq('…but not the source code there either', (await raw(port, 'GET', '/server.js', HH)).status, 404);
  eq('another client\'s link never opens on this client\'s domain', [(await raw(port, 'GET', `/match/${bSingle.code}`, HH)).status, (await raw(port, 'GET', `/api/public/client/${bSingle.code}/match`, HH)).status], [404, 404]);
  eq('a domain nobody set up: /match/<code> is not a page', (await raw(port, 'GET', `/match/${link.code}`, { Host: 'random.example.org' })).status, 404);

  console.log('\n=== Render, automatically (optional — only with an API key) ===');
  const renderCalls = [];
  const fakeRender = http.createServer((req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      renderCalls.push([req.method, req.url, req.headers.authorization, body]);
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url.endsWith('/custom-domains')) { res.statusCode = 201; return res.end(JSON.stringify([{ id: 'cdm-1', name: JSON.parse(body).name, verificationStatus: 'unverified' }])); }
      if (req.url.endsWith('/verify')) { res.statusCode = 202; return res.end(''); }
      if (req.method === 'GET') { res.statusCode = 200; return res.end(JSON.stringify({ id: 'cdm-1', name: decodeURIComponent(req.url.split('/').pop()), verificationStatus: 'verified' })); }
      res.statusCode = 204; res.end();
    });
  });
  await new Promise(res => fakeRender.listen(0, '127.0.0.1', res));
  const HOST2 = 'live.jeeth.example.com';
  r = await addDom(HOST2, B.clientId);
  eq('without a Render key: "add it in Render by hand"', (await request(port, 'POST', `/api/clients/${B.clientId}/domains/${HOST2}/render`, null, as('tok-work'))).json.code, 'NO_RENDER_API');
  process.env.RENDER_API_KEY = 'rnd_test_key'; process.env.RENDER_SERVICE_ID = 'srv-test'; process.env.RENDER_API_BASE = `http://127.0.0.1:${fakeRender.address().port}/v1`;
  eq('with one: the panel knows', (await request(port, 'GET', '/api/client-scorecards/domain-setup', null, as('tok-work'))).json.renderApi, true);
  r = await request(port, 'POST', `/api/clients/${B.clientId}/domains/${HOST2}/render`, null, as('tok-work'));
  eq('"Add to Render": the domain is added to this service through Render\'s API', [r.json.success, r.json.domain.render.state, renderCalls[0].slice(0, 3), JSON.parse(renderCalls[0][3])], [true, 'added', ['POST', '/v1/services/srv-test/custom-domains', 'Bearer rnd_test_key'], { name: HOST2 }]);
  r = await request(port, 'DELETE', `/api/clients/${B.clientId}/domains/${HOST2}?render=1`, null, as('tok-work'));
  eq('removing it (and from Render, when asked)', [r.json.success, r.json.render.ok, renderCalls.pop().slice(0, 2)], [true, true, ['DELETE', `/v1/services/srv-test/custom-domains/${HOST2}`]]);
  delete process.env.RENDER_API_KEY; delete process.env.RENDER_SERVICE_ID; delete process.env.RENDER_API_BASE;
  fakeRender.close();

  console.log('\n=== the preview ===');
  r = await request(port, 'POST', '/api/client-scorecards/preview', { clientId: B.clientId }, as('tok-work'));
  eq('a client with a match: previewed on its own match', [r.json.success, r.json.matchId], [true, 'm-single']);
  r = await request(port, 'POST', '/api/client-scorecards/preview', { clientId: B.clientId, matchId: 'm-semi' }, as('tok-work'));
  const prevUrl = r.json.url;
  page = await raw(port, 'GET', prevUrl);
  ok('the preview is the real page in the client\'s branding, never indexed, with the live-preview hook', page.status === 200 && page.body.includes('Scorecard by </span>Jeeth') && page.body.includes('noindex') && page.body.includes("d.type !== 'asl-cs-brand'") && page.body.includes('"preview":true'));
  eq('…its data is that match', (await request(port, 'GET', `/api/public/client-preview/${prevUrl.split('/').pop()}/match`)).json.match.matchId, 'm-semi');
  const tampered = prevUrl.slice(0, -3) + (prevUrl.endsWith('aaa') ? 'bbb' : 'aaa');
  eq('a changed preview address: refused', [(await raw(port, 'GET', tampered)).status, (await raw(port, 'GET', prevUrl, HH)).status], [404, 404]);
  eq('another account cannot make a preview of this client', (await request(port, 'POST', '/api/client-scorecards/preview', { clientId: B.clientId }, as('tok-vinit'))).status, 404);

  console.log('\n=== the page in a browser ===');
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  const route = (signedIn) => async (rt) => {
    const u = new URL(rt.request().url());
    if (u.hostname === '127.0.0.1') return rt.continue();
    const stub = signedIn ? SIGNED_IN : FIREBASE_STUB;
    if (u.hostname === 'www.gstatic.com' && /firebase-app-compat/.test(u.pathname)) return rt.fulfill({ contentType: 'application/javascript', body: stub });
    if (u.hostname === 'www.gstatic.com' && /firebasejs/.test(u.pathname)) return rt.fulfill({ contentType: 'application/javascript', body: '' });
    if (u.hostname === 'cdnjs.cloudflare.com' && /qrcode/.test(u.pathname)) { try { return rt.fulfill({ contentType: 'application/javascript', body: fs.readFileSync(require.resolve('qrcodejs/qrcode.min.js'), 'utf8') }); } catch (e) { return rt.abort(); } }
    return rt.abort();
  };
  const SIGNED_IN = FIREBASE_STUB.replace('currentUser: null', "currentUser: { uid: 'u-work', getIdToken: function(){ return Promise.resolve('tok-work'); } }").replace('cb(null)', 'cb({ uid: "u-work" })');
  async function open(path, viewport){
    const ctx = await browser.newContext({ viewport: viewport || { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await ctx.route('**/*', route(false));
    const pg = await ctx.newPage();
    const errors = [];
    pg.on('pageerror', (e) => errors.push(e.message));
    await pg.goto(url(path));
    await pg.waitForFunction(() => /Falcons/.test(document.body.innerText), null, { timeout: 15000 });
    await pg.waitForTimeout(1200);
    return { ctx, pg, errors };
  }
  const C = await open(link.urls.path);
  const seen = await C.pg.evaluate(() => ({
    title: document.title, brand: document.querySelector('#brand-text .name').textContent,
    asl: (document.body.innerText.match(/All Sports Live|AllSportsLive/gi) || []).length,
    footer: !!document.querySelector('footer.cs-foot') && !document.querySelector('footer.asl-foot'),
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    p: getComputedStyle(document.documentElement).getPropertyValue('--cs-p').trim(),
    header: getComputedStyle(document.getElementById('brandbar')).backgroundColor,
    studio: getComputedStyle(document.getElementById('hl-studio-link')).display
  }));
  eq('the client page: the match, the client\'s name, colour (solid header), no AllSportsLive text on screen', [seen.brand, seen.asl, seen.footer, seen.p, seen.header, seen.studio, /— FGSN$/.test(seen.title)], ['Scorecard by FGSN', 0, true, '#e11d48', 'rgb(225, 29, 72)', 'none', true]);
  eq('…no page errors', C.errors, []);
  const N = await open('/cricket-scorecard?token=tokSummer&match=m-final&history=1');
  const nseen = await N.pg.evaluate(() => ({ brand: document.querySelector('#brand-text .name').textContent, footer: !!document.querySelector('footer.asl-foot'), title: document.title }));
  eq('the normal scorecard of the same match: AllSportsLive as before', [nseen.brand, nseen.footer, / — All Sports Live$/.test(nseen.title)], ['Scorecard by All Sports Live', true, true]);
  const M = await open(link.urls.path, { width: 390, height: 844 });
  eq('a phone: no sideways scroll', await M.pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  if (process.env.SHOTS) {
    fs.mkdirSync(process.env.SHOTS, { recursive: true });
    await C.pg.screenshot({ path: `${process.env.SHOTS}/client-desktop.png` });
    await M.pg.screenshot({ path: `${process.env.SHOTS}/client-phone.png` });
  }
  await Promise.all([C.ctx.close(), N.ctx.close(), M.ctx.close()]);

  // the preview takes unsaved branding live from the panel (same site only)
  {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 });
    await ctx.route('**/*', route(false));
    const pg = await ctx.newPage();
    await pg.goto(url('/cricket-scorecard.html'));
    await pg.evaluate((src) => new Promise((res) => {
      const f = document.createElement('iframe'); f.id = 'pv'; f.style.width = '1100px'; f.style.height = '700px';
      window.addEventListener('message', (e) => { if (e.data && e.data.type === 'asl-cs-ready') res(); });
      f.src = src; document.body.appendChild(f);
    }), prevUrl);
    await pg.evaluate(() => document.getElementById('pv').contentWindow.postMessage({ type: 'asl-cs-brand', brand: { name: 'Live Name Club', primary: '#2563eb', secondary: '#0b1220', header: 'minimal', background: 'deep', logoPosition: 'left', footerText: 'Typed just now', tag: 'Draft tag' } }, location.origin));
    await pg.waitForTimeout(300);
    const live = await pg.evaluate(() => { const w = document.getElementById('pv').contentWindow, dd = w.document; return { name: dd.querySelector('#brand-text .name').textContent, p: w.getComputedStyle(dd.documentElement).getPropertyValue('--cs-p').trim(), deep: dd.documentElement.classList.contains('cs-bg-deep'), foot: dd.querySelector('footer.cs-foot .cs-foot-text').textContent, tag: dd.querySelector('#brand-text .tag').textContent }; });
    eq('the preview repaints as the branding is typed (nothing saved)', live, { name: 'Scorecard by Live Name Club', p: '#2563eb', deep: true, foot: 'Typed just now', tag: 'Draft tag' });
    eq('…and the saved client is unchanged', (await request(port, 'GET', `/api/clients/${B.clientId}`, null, as('tok-work'))).json.client.displayName, 'Jeeth');
    await ctx.close();
  }

  // a LIVE match: the client link joins the match's room and follows every ball the panel sends
  {
    const { connect } = require('./socketio-polling-client.js');
    const ROOM = 'ROOM-LIVE-' + Date.now().toString(36);
    const lr = (await request(port, 'POST', '/api/client-links', { clientId: B.clientId, matchId: 'm-live-' + ROOM.slice(-6), leagueName: 'Summer Cup', roomId: ROOM, label: 'Hawks vs Owls' }, as('tok-work'))).json.link;
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
    await ctx.route('**/*', route(false));
    const pg = await ctx.newPage();
    const errors = []; pg.on('pageerror', (e) => errors.push(e.message));
    await pg.goto(url(lr.urls.path));
    await pg.waitForFunction(() => /hasn't started yet/.test(document.body.innerText), null, { timeout: 15000 });
    ok('a live link opened before the first ball: "not started yet", in the client\'s branding', await pg.evaluate(() => /Scorecard by Jeeth/.test(document.querySelector('#brand-text .name').textContent)));
    const panelSock = await connect(port, { uid: ROOM });
    const liveState = (runs, wk, balls) => ({ teamA: { name: 'Hawks', short: 'HWK', color: '#1d4ed8' }, teamB: { name: 'Owls', short: 'OWL', color: '#b91c1c' }, battingTeam: 'A', inningsNumber: 1,
      score: { runs, wickets: wk, overs: `${Math.floor(balls / 6)}.${balls % 6}`, balls }, oversPerInnings: 20, format: 'T20', ballLog: [], battingCard: { A: [], B: [] }, bowlingCard: { A: [], B: [] }, extras: {}, fallOfWickets: {} });
    panelSock.emit('updateCricketScore', liveState(37, 2, 27));
    await pg.waitForFunction(() => /37/.test(document.body.innerText) && !/hasn't started yet/.test(document.body.innerText), null, { timeout: 15000 });
    ok('the panel scores: the client link shows it at once (37/2), through the same live room', true);
    panelSock.emit('updateCricketScore', liveState(41, 2, 28));
    await pg.waitForFunction(() => /41/.test(document.body.innerText), null, { timeout: 10000 });
    ok('…and the next ball (41/2)', true);
    eq('…no page errors', errors, []);
    await panelSock.close().catch(() => {});
    await ctx.close();
  }

  // an owner correction of a finished match reaches the client link (it reads the same record)
  {
    const lnk = (await request(port, 'GET', '/api/client-links?matchId=m-final', null, as('tok-work'))).json.link;
    const before = (await request(port, 'GET', `/api/public/client/${lnk.code}/match`)).json.match.scoreA.runs;
    await mem.collection('matchRecords').updateOne({ ownerUid: WORK.uid, matchId: 'm-final', leagueKey: 'summer cup' }, { $set: { 'scoreA.runs': before + 5, ownerCorrectedAt: Date.now() } });
    const after = (await request(port, 'GET', `/api/public/client/${lnk.code}/match`)).json.match.scoreA.runs;
    eq('a score corrected in the original record shows on the client link — nothing to copy or re-sync', [after, (await request(port, 'GET', '/api/public/tournament/tokSummer/match/m-final')).json.match.scoreA.runs], [before + 5, before + 5]);
  }

  await runPanelTests({ browser, port, url, route, raw, as, A, B, HOST, dnsTable, setHttps: (m) => { httpsMode = m; }, TARGET });
  await browser.close();

  console.log('\n=== removing a client ===');
  eq('removed: its links stop, its domain is released', [(await request(port, 'DELETE', `/api/clients/${A.clientId}`, null, as('tok-work'))).status, (await raw(port, 'GET', link.urls.path)).status, (await raw(port, 'GET', `/match/${link.code}`, HH)).status], [200, 404, 404]);
  eq('…its matches and scores are untouched', (await request(port, 'GET', '/api/public/tournament/tokSummer/match/m-final')).json.match.matchId, 'm-final');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// The Client Scorecard Manager inside both cricket panels.
async function runPanelTests(o){
  const { browser, port, url, route, raw, as, B, dnsTable, setHttps, TARGET } = o;
  const PIC = Buffer.from(PNG.split(',')[1], 'base64');
  const big = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAQ0lEQVR42u3PQQ0AAAgEoGtwfRpYWsEfBCiZ3uYqKioqKioqKioqKioqKioqKioqKioqKioqKioqKioqKioqKioqKir6hAWg5wFhOe30BQAAAABJRU5ErkJggg==', 'base64');
  for (const panel of ['/cricket-panel', '/cricket-panel3']) {
    console.log(`\n=== ${panel}: the Client Scorecard Manager ===`);
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await ctx.route('**/*', route(true));
    const pg = await ctx.newPage();
    const errs = [];
    pg.on('pageerror', (e) => errs.push(e.message));
    await pg.goto(url(panel));
    await pg.waitForSelector('#csm-open', { timeout: 20000 });
    eq(`${panel}: the button sits beside WhatsApp Match Share`, await pg.evaluate(() => { const b = document.getElementById('csm-open'); return [b.offsetParent !== null, b.previousElementSibling && b.previousElementSibling.id]; }), [true, 'ms-share-btn']);
    const scoreBefore = await pg.evaluate(() => JSON.stringify(state.score));
    await pg.click('#csm-open');
    await pg.waitForFunction(() => /Create a client scorecard/.test(document.getElementById('csm-main').innerText) && document.querySelector('#csm .csm-stat'), null, { timeout: 15000 });
    const totals = (await request(port, 'GET', '/api/client-scorecards/overview', null, as('tok-work'))).json.totals;
    const shown = await pg.$$eval('#csm .csm-stat', els => els.map(e => [e.querySelector('span').textContent, e.querySelector('b').textContent]));
    eq(`${panel}: the dashboard cards show the real totals`, shown.slice(0, 6), [['Total clients', String(totals.clients)], ['Tournament pages', String(totals.publishedTournaments)], ['Active client scorecards', String(totals.activeScorecards)], ['Total client matches', String(totals.clientMatches)], ['Connected custom domains', String(totals.connectedDomains)], ['Domains pending verification', String(totals.pendingDomains)]]);
    await pg.keyboard.press('4'); await pg.keyboard.press('w'); await pg.keyboard.press('1');
    eq(`${panel}: keys pressed while it is open never score on the panel behind it`, await pg.evaluate(() => JSON.stringify(state.score)), scoreBefore);

    // one click: this match → a client
    await pg.selectOption('#csm-quick-client', { label: 'Jeeth' });
    await pg.click('[data-a="quick-generate"]');
    await pg.waitForFunction(() => /YOUR CLIENT SCORECARD IS READY/.test(document.getElementById('csm-main').innerText), null, { timeout: 15000 });
    const readyUrl = await pg.$eval('#csm .csm-ready .csm-url span', e => e.textContent);
    ok(`${panel}: GENERATE CLIENT SCORECARD → ready at once (${readyUrl.replace(/^https?:\/\/[^/]+/, '')})`, /\/client\/jeeth\/match\/[A-Za-z0-9]{10}$/.test(readyUrl));
    const served = await raw(port, 'GET', new URL(readyUrl).pathname);
    ok(`${panel}: …that link opens as Jeeth's scorecard, titled with the panel's match`, served.status === 200 && served.body.includes('Scorecard by </span>Jeeth') && /<title>[^<]+ vs [^<]+ — Jeeth<\/title>/.test(served.body));
    await pg.waitForFunction(() => { const f = document.getElementById('csm-ready'); try { return f && f.contentDocument && /Jeeth/.test(f.contentDocument.title); } catch (e) { return false; } }, null, { timeout: 15000 });
    ok(`${panel}: …and its preview beside it is the real page`, true);

    // the wizard
    const name = panel === '/cricket-panel' ? 'Northside Cricket Club' : 'Eastgate Sports Trust';
    await pg.click('#csm .csm-top [data-a="wizard"]');
    await pg.waitForSelector('[data-f="name"]');
    await pg.click('[data-a="wiz-next"]');
    eq(`${panel}: step 1 asks for the name first`, await pg.textContent('#csm-wiz-err'), 'The organisation / client name is needed');
    await pg.fill('[data-f="name"]', name);
    await pg.fill('[data-f="displayName"]', name.split(' ')[0] + ' CC');
    await pg.setInputFiles('input[data-pic="logo"]', { name: 'logo.png', mimeType: 'image/png', buffer: big });
    await pg.waitForSelector('img[data-thumb="logo"]');
    eq(`${panel}: …the typed name stays after a logo is picked`, await pg.inputValue('[data-f="name"]'), name);
    await pg.click('[data-a="wiz-next"]');
    await pg.waitForFunction(() => /Step 2 of 5/.test(document.getElementById('csm-main').innerText), null, { timeout: 10000 });
    await pg.waitForFunction(() => { const f = document.getElementById('csm-pv'); try { return f && f.contentDocument && f.contentDocument.querySelector('#brand-text .name'); } catch (e) { return false; } }, null, { timeout: 15000 });
    await pg.click('[data-a="preset"][data-v="royal"]');
    await pg.fill('[data-f="footerText"]', 'Typed in the wizard');
    await pg.waitForFunction(() => { const f = document.getElementById('csm-pv'); const d = f.contentDocument; return f.contentWindow.getComputedStyle(d.documentElement).getPropertyValue('--cs-p').trim() === '#2563eb' && /Typed in the wizard/.test(d.querySelector('footer.cs-foot').textContent); }, null, { timeout: 5000 });
    ok(`${panel}: step 2: the live preview (the real page) repaints with the preset and the typed footer`, true);
    await pg.click('[data-a="wiz-next"]');
    await pg.waitForFunction(() => /Step 3 of 5/.test(document.getElementById('csm-main').innerText) && document.querySelector('#csm-mlist [data-pick]'), null, { timeout: 10000 });
    const pickId = panel === '/cricket-panel' ? 'm-semi' : 'm-final';
    await pg.check(`#csm-mlist [data-pick="${pickId}"]`);
    await pg.check('[data-f="move"]');
    await pg.click('[data-a="wiz-next"]');
    await pg.waitForFunction(() => /Step 4 of 5/.test(document.getElementById('csm-main').innerText), null, { timeout: 10000 });
    const genUrl = await pg.$eval('#csm .csm-url span', e => e.textContent);
    ok(`${panel}: step 3 → 4: the public link is generated for the picked match`, /\/client\/[a-z0-9-]+\/match\/[A-Za-z0-9]{10}$/.test(genUrl));
    await pg.click('[data-a="wiz-next"]');
    await pg.waitForFunction(() => /YOUR CLIENT SCORECARD IS READY/.test(document.getElementById('csm-main').innerText), null, { timeout: 10000 });
    const page2 = await raw(port, 'GET', new URL(genUrl).pathname);
    ok(`${panel}: step 5: ready — the link is the new client's, in its colour`, page2.status === 200 && page2.body.includes(`Scorecard by </span>${name.split(' ')[0]} CC`) && page2.body.includes('--cs-p:#2563eb') && page2.body.includes('Typed in the wizard'));

    // QR + preview checks
    await pg.click('#csm .csm-ready [data-a="link-qr"]');
    await pg.waitForSelector('#csm-qr canvas', { timeout: 10000 });
    ok(`${panel}: a QR code of the link (PNG / SVG download)`, await pg.$eval('#csm-qr canvas', c => c.width >= 200));
    await pg.click('[data-a="modal-close"]');
    await pg.click('#csm .csm-ready [data-a="link-preview"]');
    await pg.waitForFunction(() => /Match data loads/.test((document.getElementById('csm-checks') || {}).innerText || ''), null, { timeout: 15000 });
    const checks = await pg.$$eval('#csm-checks > div', d => d.map(x => [x.className, x.innerText.replace(/\s+/g, ' ').trim()]));
    eq(`${panel}: the preview checks the real link (opens, right client, name, colour, no ASL, data)`, checks.slice(0, 7).map(c => c[0]).filter(c => c === 'n'), []);
    await pg.click('[data-a="device"][data-v="mobile"]');
    eq(`${panel}: …and shows it at phone size`, await pg.$eval('#csm-pvm', f => f.getAttribute('width')), '390');
    if (process.env.SHOTS) await pg.screenshot({ path: `${process.env.SHOTS}/manager-preview${panel.replace('/', '-')}.png` });
    await pg.click('[data-a="modal-close"]');

    if (panel === '/cricket-panel') {
      // the client profile and the domain guide
      await pg.click('#csm .csm-ready [data-a="open-client"][data-tab="domain"]');
      await pg.waitForSelector('[data-f="dom-domain"]', { timeout: 10000 });
      await pg.fill('[data-f="dom-domain"]', 'northside.com');
      await pg.click('[data-a="dom-add"]');
      await pg.waitForFunction(() => document.querySelector('#csm-dom-err') && /main domain|subdomain/.test(document.querySelector('#csm-dom-err').textContent) || /scorecard\.northside\.com/.test(document.getElementById('csm-main').innerText), null, { timeout: 10000 });
      await pg.waitForFunction(() => /scorecard\.northside\.com/.test(document.getElementById('csm-main').innerText) && /The DNS record to add/.test(document.getElementById('csm-main').innerText), null, { timeout: 10000 });
      const dns = await pg.$$eval('#csm .csm-dns .v', v => v.map(x => x.textContent));
      eq(`${panel}: Domain: scorecard + northside.com → the exact record to add (CNAME scorecard → this service)`, dns.slice(0, 3), ['CNAME', 'scorecard', TARGET]);
      await pg.click('[data-a="dom-prov"][data-v="cloudflare"]');
      ok(`${panel}: …provider steps (Cloudflare: "DNS only")`, /DNS only/.test(await pg.innerText('#csm-main')));
      ok(`${panel}: …and never "delete email records"`, /Never delete or change the MX, SPF, DKIM/.test(await pg.innerText('#csm-main')));
      await pg.evaluate(() => { window.__copied = ''; navigator.clipboard.writeText = (t) => { window.__copied = t; return Promise.resolve(); }; });
      await pg.click('[data-a="dom-copy-msg"]');
      const msg = await pg.evaluate(() => window.__copied);
      ok(`${panel}: "Copy instructions" — a message for the client's domain admin, no passwords asked`, msg.includes('Type:   CNAME') && msg.includes(`Target: ${TARGET}`) && /Never send account passwords/.test(msg));
      setHttps('down'); // no DNS record yet: nothing on the internet reaches this address
      await new Promise(r => setTimeout(r, 1300));
      await pg.click('#csm .csm-g [data-a="dom-check"]');
      await pg.waitForFunction(() => /DNS verification pending/.test(document.getElementById('csm-main').innerText), null, { timeout: 10000 });
      ok(`${panel}: Refresh status with no record yet: "DNS verification pending" (not connected)`, true);
      dnsTable['scorecard.northside.com'] = { cname: TARGET }; setHttps('ok');
      await new Promise(r => setTimeout(r, 1300));
      await pg.click('#csm .csm-card [data-a="dom-check"]');
      await pg.waitForFunction(() => /CUSTOM DOMAIN CONNECTED/.test(document.getElementById('csm-main').innerText), null, { timeout: 10000 });
      const connUrl = await pg.$eval('#csm .csm-ready .csm-url span', e => e.textContent);
      ok(`${panel}: once DNS + HTTPS really work: CUSTOM DOMAIN CONNECTED, and it becomes the link (${connUrl})`, /^https:\/\/scorecard\.northside\.com\/match\/[A-Za-z0-9]{10}$/.test(connUrl));
      if (process.env.SHOTS) await pg.screenshot({ path: `${process.env.SHOTS}/manager-domain.png`, fullPage: false });
      await pg.click('[data-a="tab"][data-v="matches"]');
      await pg.waitForSelector('#csm .csm-table');
      ok(`${panel}: Matches tab: the match, its status and its custom-domain link`, /Custom domain/.test(await pg.innerText('#csm .csm-table')));
      await pg.click('[data-a="tab"][data-v="branding"]');
      await pg.waitForFunction(() => { const f = document.getElementById('csm-pv'); try { return f && f.contentDocument && f.contentDocument.querySelector('#brand-text .name'); } catch (e) { return false; } }, null, { timeout: 15000 });
      if (process.env.SHOTS) await pg.screenshot({ path: `${process.env.SHOTS}/manager-branding.png` });
      await pg.click('[data-a="go"][data-v="home"]');
      await pg.waitForSelector('#csm .csm-client');
      if (process.env.SHOTS) await pg.screenshot({ path: `${process.env.SHOTS}/manager-dashboard.png` });
      // a phone
      await pg.setViewportSize({ width: 390, height: 844 });
      await pg.waitForTimeout(200);
      eq(`${panel}: on a phone: no sideways scroll in the workspace`, await pg.evaluate(() => { const m = document.getElementById('csm-main'); return m.scrollWidth <= m.clientWidth + 1; }), true);
      if (process.env.SHOTS) await pg.screenshot({ path: `${process.env.SHOTS}/manager-phone.png` });
      await pg.setViewportSize({ width: 1440, height: 900 });
    }
    await pg.keyboard.press('Escape');
    eq(`${panel}: Esc closes it; the panel's own match was never touched`, [await pg.evaluate(() => document.getElementById('csm').classList.contains('open')), await pg.evaluate(() => JSON.stringify(state.score))], [false, scoreBefore]);
    eq(`${panel}: no errors from the workspace`, errs.filter(m => /csm|client|scorecard/i.test(m)), []);
    await ctx.close();
  }
}
