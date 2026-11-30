// 🏷️ CLIENT SCORECARDS (client-scorecards.js) — the REAL server.js, booted
// here on the in-memory MongoDB, and the real scorecard page in Chromium:
//   • the website no longer hands out its own source code or a match
//     owner's account id;
//   • only a signed-in creator account can make / change clients and links —
//     a uid typed into the URL is not enough — and each account sees only
//     its own;
//   • a client link serves the SAME match (its cards, its deliveries, its
//     clips) in the client's branding, with no AllSportsLive name left on
//     the page — while the normal scorecard stays exactly as it was;
//   • moving a match to another client, switching a link off or making a
//     new code each retire the old link;
//   • on a client's own domain only the client scorecard opens.
//
//   node test/client-scorecards.test.js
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
  const { port, url } = await bootServer({
    idTokens: { 'tok-work': { uid: WORK.uid, email: WORK.email }, 'tok-vinit': { uid: VINIT.uid, email: VINIT.email }, 'tok-other': { uid: OTHER.uid, email: OTHER.email } },
    users: F.EMAIL_OF,
    seed: async (mem) => {
      const c = F.collections(mem);
      await F.addLeague(c, { ownerUid: WORK.uid, leagueKey: 'summer cup', name: 'Summer Cup', token: 'tokSummer' });
      await F.addMatch(c, { ownerUid: WORK.uid, leagueKey: 'summer cup', leagueName: 'Summer Cup', matchId: 'm-final', roomId: 'ROOM-FINAL',
        teamA: TEAM('Falcons XI', 'FAL', [1, 2, 3, 4, 5, 6]), teamB: TEAM('Rangers CC', 'RNG', [1, 2, 3, 4, 5, 6]), overs: 3 });
      await F.addMatch(c, { ownerUid: WORK.uid, leagueKey: '__single_matches__', matchId: 'm-single', roomId: 'ROOM-SINGLE',
        teamA: TEAM('Tigers', 'TIG', [1, 2, 3, 4, 5]), teamB: TEAM('Lions', 'LIO', [1, 2, 3, 4, 5]), overs: 2, seed: 3 });
    }
  });
  const as = (tok) => ({ Authorization: `Bearer ${tok}` });

  console.log('\n=== Phase 0: what the website hands out ===');
  for (const p of ['/server.js', '/client-scorecards.js', '/tennis-server.js', '/scorecard-import.js', '/package.json', '/STREAM-ENGINE-AUDIT.md', '/test/server-boot.js', '/stream-engine/server.js', '/clipper-helper/server.js', '/%73erver.js', '/SERVER.JS']) {
    eq(`${p}: not downloadable`, (await raw(port, 'GET', p)).status, 404);
  }
  for (const p of ['/asl-footer.js', '/cricket-share.js', '/clip-attribution.js', '/clip-player.js', '/scorecard-model.js', '/tennis-engine.js', '/logo.png', '/cricket-scorecard.html']) {
    eq(`${p}: pages still load it`, (await raw(port, 'GET', p)).status, 200);
  }
  let r = await request(port, 'GET', '/api/public/match/m-single');
  eq('a public single match: the scorecard is there, the owner account is not', [r.json.success, !!r.json.match.battingCard, 'ownerUid' in r.json.match, '_id' in r.json.match], [true, true, false, false]);
  r = await request(port, 'GET', '/api/public/tournament/tokSummer/match/m-final');
  eq('a public tournament match: the same', [!!r.json.match.battingCard, 'ownerUid' in r.json.match, r.json.match.roomId], [true, false, 'ROOM-FINAL']);
  r = await request(port, 'GET', '/api/public/tournament/tokSummer');
  eq('a public tournament: its match list carries no owner account', [r.json.matches.length, r.json.matches.some(m => 'ownerUid' in m), r.json.pointsTable ? 'table' : 'none'], [1, false, 'table']);

  console.log('\n=== who may manage clients ===');
  eq('no sign-in: refused', (await request(port, 'GET', '/api/clients')).status, 401);
  eq('a uid in the URL is not a sign-in', (await request(port, 'GET', `/api/clients?uid=${WORK.uid}`)).status, 401);
  eq('a made-up token: refused', (await request(port, 'GET', '/api/clients', null, as('nope'))).status, 401);
  eq('a signed-in account that is not a creator: refused', (await request(port, 'GET', '/api/clients', null, as('tok-other'))).status, 403);
  eq('a creator: an empty list to start', (await request(port, 'GET', '/api/clients', null, as('tok-work'))).json.clients, []);

  console.log('\n=== clients ===');
  eq('a client needs a name', (await request(port, 'POST', '/api/clients', { displayName: 'x' }, as('tok-work'))).status, 400);
  eq('a bad colour is refused', (await request(port, 'POST', '/api/clients', { name: 'X', colors: { primary: 'red' } }, as('tok-work'))).json.error, 'The primary colour must look like #1a2b3c');
  eq('an SVG / non-picture logo is refused', (await request(port, 'POST', '/api/clients', { name: 'X', images: { logo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' } }, as('tok-work'))).status, 400);
  eq('the website\'s own address cannot be a client domain', (await request(port, 'POST', '/api/clients', { name: 'X', domains: ['allsportslivestreams.com'] }, as('tok-work'))).status, 400);
  r = await request(port, 'POST', '/api/clients', {
    name: 'Fine Grounds Sports Network', displayName: 'FGSN', colors: { primary: '#e11d48', secondary: '#111827' },
    website: 'fgsn.example.com', contact: 'info@fgsn.example.com', tournamentName: 'FGSN Premier League 2026',
    headerText: 'Presented by FGSN', footerText: 'FGSN · Scores for every ground', domains: ['https://FGSN.Example.com/'],
    images: { logo: PNG, sponsor: PNG }
  }, as('tok-work'));
  const A = r.json.client;
  eq('created: its link name, colours, cleaned website and domain', [r.status, A.slug, A.colors.primary, A.website, A.domains, !!A.logoUrl, !!A.sponsorUrl, A.bannerUrl], [200, 'fgsn', '#e11d48', 'https://fgsn.example.com/', ['fgsn.example.com'], true, true, '']);
  r = await request(port, 'POST', '/api/clients', { name: 'Jeeth Demo Scores', displayName: 'Jeeth', colors: { primary: '#f59e0b' } }, as('tok-work'));
  const B = r.json.client;
  eq('a second client', [B.slug, B.logoUrl], ['jeeth', '']);
  eq('a client domain already used by another client is refused', (await request(port, 'PUT', `/api/clients/${B.clientId}`, { domains: ['fgsn.example.com'] }, as('tok-work'))).status, 400);
  r = await request(port, 'GET', '/api/clients', null, as('tok-work'));
  eq('the list: both, newest first, no picture data in it', [r.json.clients.map(c => c.slug), JSON.stringify(r.json).includes('iVBOR')], [['jeeth', 'fgsn'], false]);
  eq('another creator account does not see them', (await request(port, 'GET', '/api/clients', null, as('tok-vinit'))).json.clients, []);
  eq('…nor can change one', (await request(port, 'PUT', `/api/clients/${A.clientId}`, { name: 'Hijack' }, as('tok-vinit'))).status, 404);
  const logo = await raw(port, 'GET', A.logoUrl);
  eq('the logo is served as a picture', [logo.status, logo.headers['content-type'], logo.headers['x-content-type-options']], [200, 'image/png', 'nosniff']);

  console.log('\n=== a match linked to a client ===');
  eq('a client must be picked', (await request(port, 'POST', '/api/client-links', { matchId: 'm-final' }, as('tok-work'))).status, 404);
  r = await request(port, 'POST', '/api/client-links', { clientId: A.clientId, matchId: 'm-final', leagueName: 'Summer Cup', roomId: 'ROOM-FINAL', label: 'Falcons XI vs Rangers CC' }, as('tok-work'));
  let link = r.json.link;
  eq('linked: a code, its two addresses', [r.status, /^[A-Za-z0-9]{10}$/.test(link.code), link.urls.path, link.urls.domains], [200, true, `/c/fgsn/m/${link.code}`, [`https://fgsn.example.com/m/${link.code}`]]);
  eq('asking for the match\'s link gives the same one', (await request(port, 'GET', '/api/client-links?matchId=m-final', null, as('tok-work'))).json.link.code, link.code);
  eq('another account cannot read it', (await request(port, 'GET', '/api/client-links?matchId=m-final', null, as('tok-vinit'))).json.link, null);

  r = await request(port, 'GET', `/api/public/client/${link.code}/match`);
  eq('its data: the same saved scorecard, no owner account', [r.json.success, r.json.match.matchId, r.json.match.scoreA, 'ownerUid' in r.json.match], [true, 'm-final', (await request(port, 'GET', '/api/public/tournament/tokSummer/match/m-final')).json.match.scoreA, false]);
  const ballsC = await request(port, 'GET', `/api/public/client/${link.code}/balls`);
  const ballsT = await request(port, 'GET', '/api/public/tournament/tokSummer/match/m-final/balls');
  eq('its deliveries: exactly the tournament scorecard\'s', [ballsC.json.balls.length > 10, JSON.stringify(ballsC.json.balls) === JSON.stringify(ballsT.json.balls)], [true, true]);
  const clips = await request(port, 'GET', '/api/clips/match/ROOM-FINAL');
  ok('its clips: the existing clip list of the match (nothing copied)', clips.json.clips.length > 0);

  let page = await raw(port, 'GET', link.urls.path);
  const text = page.body;
  eq('the page: served, never cached', [page.status, page.headers['cache-control']], [200, 'no-cache, no-store, must-revalidate']);
  ok('…titled with the match and the client', text.includes('<title>Falcons XI vs Rangers CC — FGSN</title>'));
  ok('…a WhatsApp/social preview in the client\'s name', text.includes('<meta property="og:title" content="Falcons XI vs Rangers CC — FGSN">') && text.includes('og:image') && text.includes(`/api/public/client-image/${A.clientId}/logo`));
  ok('…the brand bar is the client\'s', text.includes('<span class="name-prefix">Scorecard by </span>FGSN</span>') && text.includes('href="https://fgsn.example.com/"'));
  ok('…the client\'s footer, sponsor and contact', text.includes('FGSN · Scores for every ground') && text.includes('Sponsored by') && text.includes('info@fgsn.example.com'));
  ok('…the client\'s colour', text.includes('--accent:#e11d48'));
  const visibleAsl = text.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<!--[\s\S]*?-->/g, '').match(/All Sports Live|AllSportsLive|allsportslivestreams\.com/gi);
  eq('…and no AllSportsLive name or address in the page itself', visibleAsl, null);
  ok('…the AllSportsLive footer script is not loaded', !text.includes('/asl-footer.js'));
  ok('…the page knows its match and data, not the account', text.includes(`"matchId":"m-final"`) && text.includes(`"api":"/api/public/client/${link.code}"`) && !text.includes(WORK.uid));
  eq('an old name in front of the code goes to the current one', [(await raw(port, 'GET', `/c/old-name/m/${link.code}`)).status, (await raw(port, 'GET', `/c/old-name/m/${link.code}`)).headers.location], [302, `/c/fgsn/m/${link.code}`]);
  eq('a made-up code: not available', (await raw(port, 'GET', '/c/fgsn/m/AAAAAAAAAA')).status, 404);
  const normal = await raw(port, 'GET', '/cricket-scorecard?match=m-final&history=1');
  ok('the normal scorecard is untouched (AllSportsLive, no client)', normal.body.includes('<title>Live Scorecard — All Sports Live</title>') && !normal.body.includes('window.__CLIENT_SCORECARD__=') && normal.body.includes('/asl-footer.js'));

  console.log('\n=== a client\'s own domain ===');
  const H = { Host: 'fgsn.example.com' };
  page = await raw(port, 'GET', `/m/${link.code}`, H);
  ok('fgsn.example.com/m/<code>: the client scorecard', page.status === 200 && page.body.includes('Scorecard by </span>FGSN'));
  for (const p of ['/admin', '/cricket-panel', '/cricket-panel3', '/index.html', '/cricket-scorecard?match=m-final', `/c/fgsn/m/${link.code}`, '/api/public/tournament/tokSummer', '/api/public/match/m-single', '/api/leagues', '/api/clients', '/recover']) {
    eq(`fgsn.example.com${p}: closed`, (await raw(port, 'GET', p, H)).status, 404);
  }
  eq('fgsn.example.com/: to the client\'s website', [(await raw(port, 'GET', '/', H)).status, (await raw(port, 'GET', '/', H)).headers.location], [302, 'https://fgsn.example.com/']);
  eq('fgsn.example.com/favicon.ico: the client\'s logo', (await raw(port, 'GET', '/favicon.ico', H)).headers.location, A.logoUrl);
  for (const p of [`/api/public/client/${link.code}/match`, '/api/clips/match/ROOM-FINAL', '/socket.io/socket.io.js', '/cricket-select.js?v=2', A.logoUrl]) {
    eq(`fgsn.example.com${p.split('?')[0]}: open (the scorecard needs it)`, (await raw(port, 'GET', p, H)).status, 200);
  }
  eq('…but not the source code there either', (await raw(port, 'GET', '/server.js', H)).status, 404);
  r = await request(port, 'POST', '/api/client-links', { clientId: B.clientId, matchId: 'm-single', roomId: 'ROOM-SINGLE' }, as('tok-work'));
  const bLink = r.json.link;
  eq('another client\'s link never opens on this client\'s domain', [(await raw(port, 'GET', `/m/${bLink.code}`, H)).status, (await raw(port, 'GET', `/api/public/client/${bLink.code}/match`, H)).status], [404, 404]);
  eq('…while it opens on its own address', (await raw(port, 'GET', bLink.urls.path)).status, 200);
  eq('a domain nobody set up: /m/<code> is not a page', (await raw(port, 'GET', `/m/${link.code}`, { Host: 'random.example.org' })).status, 404);

  console.log('\n=== switching off, new code, another client ===');
  r = await request(port, 'POST', `/api/client-links/${link.code}`, { enabled: false }, as('tok-work'));
  eq('switched off: the link shows "not available"', [r.json.link.enabled, (await raw(port, 'GET', link.urls.path)).status, (await request(port, 'GET', `/api/public/client/${link.code}/match`)).status], [false, 404, 404]);
  r = await request(port, 'POST', `/api/client-links/${link.code}`, { enabled: true }, as('tok-work'));
  eq('switched on again: it works', (await raw(port, 'GET', link.urls.path)).status, 200);
  const before = link.code;
  r = await request(port, 'POST', `/api/client-links/${link.code}`, { regenerate: true }, as('tok-work'));
  link = r.json.link;
  eq('a new code: the old link stops, the new one works', [link.code !== before, (await raw(port, 'GET', `/c/fgsn/m/${before}`)).status, (await raw(port, 'GET', link.urls.path)).status], [true, 404, 200]);
  const fgsnCode = link.code;
  r = await request(port, 'POST', '/api/client-links', { clientId: B.clientId, matchId: 'm-final', leagueName: 'Summer Cup' }, as('tok-work'));
  eq('moved to another client: a new code, and FGSN\'s old link can never show Jeeth\'s branding', [r.json.link.clientId, r.json.link.code !== fgsnCode, (await raw(port, 'GET', `/c/fgsn/m/${fgsnCode}`)).status, (await raw(port, 'GET', r.json.link.urls.path)).body.includes('Scorecard by </span>Jeeth')], [B.clientId, true, 404, true]);
  link = r.json.link;
  r = await request(port, 'POST', '/api/client-links', { clientId: A.clientId, matchId: 'm-final', leagueName: 'Summer Cup' }, as('tok-work'));
  link = r.json.link;
  eq('removing the link', [(await request(port, 'DELETE', `/api/client-links/${bLink.code}`, null, as('tok-work'))).status, (await raw(port, 'GET', bLink.urls.path)).status], [200, 404]);
  r = await request(port, 'PUT', `/api/clients/${A.clientId}`, { displayName: 'FGSN Live', images: { sponsor: null } }, as('tok-work'));
  eq('editing the branding: the same link shows it at once', [r.json.client.sponsorUrl, (await raw(port, 'GET', link.urls.path)).body.includes('Scorecard by </span>FGSN Live')], ['', true]);

  console.log('\n=== a live match (not saved yet) ===');
  r = await request(port, 'POST', '/api/client-links', { clientId: A.clientId, matchId: 'm-live-1', leagueName: 'Summer Cup', roomId: 'ROOM-LIVE-1', label: 'Hawks vs Owls' }, as('tok-work'));
  const liveLink = r.json.link;
  r = await request(port, 'GET', `/api/public/client/${liveLink.code}/match`);
  eq('before any ball: join the match\'s room', [r.json.match, r.json.roomId], [null, 'ROOM-LIVE-1']);
  ok('…the page is titled from the panel\'s label', (await raw(port, 'GET', liveLink.urls.path)).body.includes('<title>Hawks vs Owls — FGSN Live</title>'));

  console.log('\n=== the page in a browser ===');
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  async function open(path, viewport){
    const ctx = await browser.newContext({ viewport: viewport || { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await ctx.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if(u.hostname === '127.0.0.1') return route.continue();
      if(u.hostname === 'www.gstatic.com' && /firebase-app-compat/.test(u.pathname)) return route.fulfill({ contentType: 'application/javascript', body: FIREBASE_STUB });
      if(u.hostname === 'www.gstatic.com' && /firebasejs/.test(u.pathname)) return route.fulfill({ contentType: 'application/javascript', body: '' });
      return route.abort();
    });
    const pg = await ctx.newPage();
    const errors = [];
    pg.on('pageerror', (e) => errors.push(e.message));
    await pg.goto(url(path));
    await pg.waitForFunction(() => /Falcons/.test(document.body.innerText) && document.querySelectorAll('table tr, .bat-row, [class*="bat"]').length > 3, null, { timeout: 15000 });
    await pg.waitForTimeout(1200);
    return { ctx, pg, errors };
  }
  const C = await open(link.urls.path);
  const seen = await C.pg.evaluate(() => ({
    title: document.title, brand: document.querySelector('#brand-text .name').textContent,
    asl: (document.body.innerText.match(/All Sports Live|AllSportsLive/gi) || []).length,
    teams: /Falcons XI/.test(document.body.innerText) && /Rangers CC/.test(document.body.innerText),
    footer: !!document.querySelector('footer.cs-foot') && !document.querySelector('footer.asl-foot'),
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    studio: getComputedStyle(document.getElementById('hl-studio-link')).display
  }));
  eq('the client page: the match, the client\'s name and colour, no AllSportsLive text anywhere on screen', [seen.teams, seen.brand, seen.asl, seen.footer, seen.accent, seen.studio, /— FGSN Live$/.test(seen.title)], [true, 'Scorecard by FGSN Live', 0, true, '#e11d48', 'none', true]);
  eq('…no page errors', C.errors, []);
  const N = await open('/cricket-scorecard?token=tokSummer&match=m-final&history=1');
  const nseen = await N.pg.evaluate(() => ({ brand: document.querySelector('#brand-text .name').textContent, footer: !!document.querySelector('footer.asl-foot'), title: document.title }));
  eq('the normal scorecard of the same match: AllSportsLive as before', [nseen.brand, nseen.footer, / — All Sports Live$/.test(nseen.title)], ['Scorecard by All Sports Live', true, true]);
  const M = await open(link.urls.path, { width: 390, height: 844 });
  const fits = await M.pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  eq('a phone: no sideways scroll', fits, true);
  if (process.env.SHOTS) {
    fs.mkdirSync(process.env.SHOTS, { recursive: true });
    await C.pg.screenshot({ path: `${process.env.SHOTS}/client-desktop.png` });
    await M.pg.screenshot({ path: `${process.env.SHOTS}/client-phone.png`, fullPage: false });
    await N.pg.screenshot({ path: `${process.env.SHOTS}/normal-desktop.png` });
  }
  console.log('\n=== the Client Scorecard window in both cricket panels ===');
  const SIGNED_IN = FIREBASE_STUB.replace('currentUser: null', "currentUser: { uid: 'u-work', getIdToken: function(){ return Promise.resolve('tok-work'); } }")
    .replace('cb(null)', 'cb({ uid: "u-work" })');
  const PIC = Buffer.from(PNG.split(',')[1], 'base64');
  for (const panel of ['/cricket-panel', '/cricket-panel3']) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await ctx.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if(u.hostname === '127.0.0.1') return route.continue();
      if(u.hostname === 'www.gstatic.com' && /firebase-app-compat/.test(u.pathname)) return route.fulfill({ contentType: 'application/javascript', body: SIGNED_IN });
      if(u.hostname === 'www.gstatic.com' && /firebasejs/.test(u.pathname)) return route.fulfill({ contentType: 'application/javascript', body: '' });
      return route.abort();
    });
    const pg = await ctx.newPage();
    const errs = [];
    pg.on('pageerror', (e) => errs.push(e.message));
    await pg.goto(url(panel));
    await pg.waitForSelector('#csx-btn', { timeout: 20000 });
    const placed = await pg.evaluate(() => { const b = document.getElementById('csx-btn'); const p = b.previousElementSibling; return { visible: b.offsetParent !== null, after: p ? p.id : '' }; });
    eq(`${panel}: the Client Scorecard button, beside WhatsApp Match Share`, placed, { visible: true, after: 'ms-share-btn' });
    const scoreBefore = await pg.evaluate(() => JSON.stringify(state.score));
    await pg.click('#csx-btn');
    await pg.waitForFunction(() => /Give this match to a client/i.test(document.getElementById("csx-body").innerText), null, { timeout: 10000 }).catch(async (e) => { console.log("BODY:", await pg.evaluate(() => document.getElementById("csx-body").innerText), errs); throw e; });
    eq(`${panel}: it lists this account's clients`, await pg.$$eval('#csx-pick option', os => os.map(o => o.textContent)), panel === '/cricket-panel' ? ['FGSN Live', 'Jeeth'] : ['Panel Client', 'FGSN Live', 'Jeeth']);
    const name = panel === '/cricket-panel' ? 'Panel Client' : 'Panel Three Client';
    await pg.click('#csx-new');
    await pg.fill('#csf-name', name);
    await pg.fill('#csf-tour', 'Panel Cup');
    await pg.setInputFiles('input[data-kind="logo"]', { name: 'logo.png', mimeType: 'image/png', buffer: PIC });
    await pg.waitForSelector('.csx-pic img', { timeout: 5000 });
    eq(`${panel}: the name typed stays after the logo is picked`, await pg.inputValue('#csf-name'), name);
    await pg.click('#csf-save');
    await pg.waitForFunction((n) => [...document.querySelectorAll('#csx-pick option')].some(o => o.textContent === n), name, { timeout: 10000 });
    await pg.selectOption('#csx-pick', { label: name });
    await pg.click('#csx-assign');
    await pg.waitForFunction(() => /Client link for this match/i.test(document.getElementById('csx-body').innerText), null, { timeout: 10000 });
    const shown = await pg.evaluate(() => [...document.querySelectorAll('#csx .csx-url')].map(e => e.textContent));
    if (process.env.SHOTS) await pg.screenshot({ path: `${process.env.SHOTS}/panel${panel.replace('/', '-')}.png` });
    const slug = name.toLowerCase().replace(/ /g, '-');
    ok(`${panel}: the client link is shown (/c/${slug}/m/…)`, shown.length === 1 && new RegExp(`/c/${slug}/m/[A-Za-z0-9]{10}$`).test(shown[0]));
    const pth = new URL(shown[0]).pathname;
    const served = await raw(port, 'GET', pth);
    ok(`${panel}: …it opens, in the client's name, titled with the panel's match`, served.status === 200 && served.body.includes(`Scorecard by </span>${name}`) && /<title>[^<]+ vs [^<]+ — /.test(served.body));
    await pg.click('#csx-toggle');
    await pg.waitForFunction(() => /Link is OFF/.test(document.getElementById('csx-body').innerText), null, { timeout: 10000 });
    eq(`${panel}: switched off from the panel → not available`, (await raw(port, 'GET', pth)).status, 404);
    await pg.click('#csx-toggle');
    await pg.waitForFunction(() => /Link is ON/.test(document.getElementById('csx-body').innerText), null, { timeout: 10000 });
    eq(`${panel}: the panel's own match was not touched`, await pg.evaluate(() => JSON.stringify(state.score)), scoreBefore);
    eq(`${panel}: no errors from the window`, errs.filter(m => /csx|client/i.test(m)), []);
    await ctx.close();
  }
  await browser.close();

  console.log('\n=== removing a client ===');
  eq('removed: its links stop, its domain closes', [(await request(port, 'DELETE', `/api/clients/${A.clientId}`, null, as('tok-work'))).status, (await raw(port, 'GET', link.urls.path)).status, (await raw(port, 'GET', `/m/${link.code}`, H)).status], [200, 404, 404]);
  eq('…and it is gone from the list', (await request(port, 'GET', '/api/clients', null, as('tok-work'))).json.clients.map(c => c.slug), ['panel-three-client', 'panel-client', 'jeeth']);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
