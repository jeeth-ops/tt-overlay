// 📸 Player photos + the Playing XI's PHOTOS look, end to end.
//
//   1. The server (the REAL server.js, in-memory MongoDB): a photo is kept by
//      Player ID per account — sign-in and a creator account needed; only a
//      PNG / JPEG / WebP under 420 KB; a new version on change; looked up
//      for a whole squad at once (only the ones that have one, never another
//      account's); served at a path that names neither the account nor the
//      player, cached by version; taken off again.
//   2. Cricket Panel 3 + the overlay in Chromium: 📷 on a squad row → pick a
//      picture → made smaller in the panel, saved, the thumb shows it; the
//      match state never holds a picture; the Playing XI's look follows the
//      photos (PHOTOS once a player has one) and can be set to NAMES; on air
//      PHOTOS shows one tile per player (the photo, else a silhouette; C / WK;
//      first names small, the surname big), NAMES the classic numbered bars;
//      a reloaded panel — and Cricket Panel — find the photos again by
//      Player ID. Screenshots to $SHOTS (if set).
//
//   NODE_PATH=$(npm root -g) node test/cricket/player-photos-test.js
//   (needs playwright + chromium, and gsap from node_modules or its CDN)
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const ok = (name, cond, detail) => eq(name + (cond ? '' : ` (${JSON.stringify(detail)})`), !!cond, true);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tryResolve = (p) => { try { return require.resolve(p); } catch(e){ return null; } };
const GSAP = tryResolve('gsap/dist/gsap.min.js');
const ROOT = path.join(__dirname, '..', '..');
const SHOTS = process.env.SHOTS || '';
const ROOM = 'PHOTO' + Math.random().toString(36).slice(2, 6);

// a creator account of the test's own (never a real one)
const CREATOR = 'photo-creator@example.test';
process.env.AUTHORIZED_CREATOR_EMAILS = CREATOR;

const XI_A = ['Rohit Sharma', 'Yashasvi Jaiswal', 'Shubman Gill', 'Virat Kohli', 'Suryakumar Yadav', 'Rishabh Pant', 'Hardik Pandya', 'Ravindra Jadeja', 'Axar Patel', 'Jasprit Bumrah', 'Mohammed Siraj'];
const XI_B = ['Ruturaj Gaikwad', 'Devon Conway', 'Ajinkya Rahane', 'Shivam Dube', 'Moeen Ali', 'MS Dhoni', 'Ravindra Jadeja', 'Deepak Chahar', 'Tushar Deshpande', 'Matheesha Pathirana', 'Maheesh Theekshana'];
const MATCH = {
  teamA: { name: 'Mumbai Indians', short: 'MI', color: '#1d4ed8', logoUrl: '',
    players: [...XI_A.map((n, i) => ({ id: 'MI' + i, name: n, isXI: true })), { id: 'MI99', name: 'Benched Batter', isXI: false }], captainId: 'MI0', wkId: 'MI5' },
  teamB: { name: 'Chennai Super Kings', short: 'CSK', color: '#f5c518', logoUrl: '',
    players: [{ id: 'CSK99', name: 'Benched Bowler', isXI: false }, ...XI_B.map((n, i) => ({ id: 'CSK' + i, name: n, isXI: true }))], captainId: 'CSK5', wkId: 'CSK5' },
  toss: { winner: 'B', decision: 'BOWL' }, venue: 'Wankhede Stadium, Mumbai', matchDate: '2026-10-24', matchStage: 'Final'
};

// a stand-in portrait, drawn in the browser: a cut-out (see-through PNG) or a studio photo (JPEG)
function portraitIn(o){
  const c = document.createElement('canvas'); c.width = o.w || 400; c.height = o.h || 500;
  const x = c.getContext('2d'), W = c.width, H = c.height;
  if(!o.cut){ const g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#9aa3ad'); g.addColorStop(1, '#4b535c'); x.fillStyle = g; x.fillRect(0, 0, W, H); }
  x.fillStyle = o.jersey; x.beginPath(); x.moveTo(W * .08, H); x.quadraticCurveTo(W * .1, H * .62, W * .5, H * .6); x.quadraticCurveTo(W * .9, H * .62, W * .92, H); x.fill();
  x.fillStyle = o.skin; x.fillRect(W * .42, H * .48, W * .16, H * .14);
  x.beginPath(); x.ellipse(W * .5, H * .36, W * .17, H * .16, 0, 0, Math.PI * 2); x.fill();
  x.fillStyle = '#1b1410'; x.beginPath(); x.ellipse(W * .5, H * .26, W * .18, H * .08, 0, Math.PI, 0); x.fill();
  x.fillStyle = 'rgba(255,255,255,.9)'; x.font = `900 ${Math.round(H * .12)}px sans-serif`; x.textAlign = 'center'; x.fillText(String(o.no), W * .5, H * .9);
  return o.cut ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', .85);
}

async function main(){
  const { bootServer, request } = require('../server-boot.js');
  const { port, mem } = await bootServer({ users: { owner: CREATOR, other: CREATOR, fan: 'fan@example.test' } });
  const base = `http://127.0.0.1:${port}`;
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const errors = { overlay: [], panel3: [], panel: [] };
  async function open(kind, url, w, h, uid){
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    if(uid) await ctx.addInitScript((u) => { try { localStorage.setItem('scorvix_uid', u); } catch(e){} }, uid);
    const page = await ctx.newPage();
    page.on('pageerror', e => errors[kind].push(e.message));
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if(u.hostname === '127.0.0.1') return route.continue();
      if(u.hostname === 'cdnjs.cloudflare.com' && /gsap/.test(u.pathname) && GSAP) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(GSAP) });
      if(/\.js$/.test(u.pathname)) return route.fulfill({ contentType: 'text/javascript', body: '' });
      if(/fonts\.googleapis/.test(u.hostname)) return route.fulfill({ contentType: 'text/css', body: '' });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(base + url);
    return { ctx, page };
  }
  const get = (u) => new Promise((resolve, reject) => require('http').get(base + u, (res) => {
    const ch = []; res.on('data', d => ch.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(ch) }));
  }).on('error', reject));

  try {
    const OV = await open('overlay', `/cricket-overlay?room=${ROOM}`, 1920, 1080);
    await OV.page.waitForFunction(() => window.gsap && document.getElementById('bcg'), null, { timeout: 15000 });
    const make = (o) => OV.page.evaluate(portraitIn, o);

    /* ---------------- 1. the server ---------------- */
    console.log('\n######## 1. The server: a photo per Player ID, per account ########');
    const png = await make({ cut: true, jersey: '#1d4ed8', skin: '#c68e6b', no: 45 });
    const jpg = await make({ cut: false, jersey: '#1d4ed8', skin: '#b07a58', no: 18 });
    const put = (uid, body) => request(port, 'PUT', `/api/players/photo${uid ? '?uid=' + uid : ''}`, body);
    eq('no sign-in → refused', (await put('', { id: 'MI0', photo: png })).status, 401);
    eq('not a creator account → refused', (await put('fan', { id: 'MI0', photo: png })).status, 403);
    eq('no Player ID → refused', (await put('owner', { photo: png })).status, 400);
    eq('not a picture → refused', (await put('owner', { id: 'MI0', photo: 'data:text/plain;base64,aGVsbG8=' })).status, 400);
    eq('a picture over 420 KB → refused', (await put('owner', { id: 'MI0', photo: 'data:image/png;base64,' + Buffer.alloc(430 * 1024, 7).toString('base64') })).status, 400);
    let r = await put('owner', { id: 'MI0', photo: png });
    ok('a PNG → saved, at a path naming neither the account nor the player', r.status === 200 && /^\/api\/player-photo\/[0-9a-f]{32}\?v=1$/.test(r.json.url) && !/owner|MI0/.test(r.json.url), r.json);
    let pic = await get(r.json.url);
    eq('…served as itself, cached by version', [pic.status, pic.headers['content-type'], /immutable/.test(pic.headers['cache-control']), pic.body.equals(Buffer.from(png.split(',')[1], 'base64'))], [200, 'image/png', true, true]);
    r = await put('owner', { id: 'MI0', photo: jpg });
    ok('changed → a new version (a browser source fetches it again)', /\?v=2$/.test(r.json.url), r.json);
    eq('…now the JPEG', (await get(r.json.url)).headers['content-type'], 'image/jpeg');
    const look = (uid, ids) => request(port, 'POST', `/api/players/photos?uid=${uid}`, { ids });
    r = await look('owner', ['MI0', 'MI1', 'MI0', '', null]);
    eq('a squad looked up at once → only the players with one', Object.keys(r.json.photos), ['MI0']);
    eq('another account, the same Player ID → not its photo', (await look('other', ['MI0'])).json.photos, {});
    ok('the database keeps it apart from every match', (await mem.collection('playerPhotos').find({}).toArray()).length === 1);
    r = await put('owner', { id: 'MI0', photo: null });
    eq('taken off → gone', [r.json.url, (await look('owner', ['MI0'])).json.photos], [null, {}]);
    eq('…its path answers 404', (await get('/api/player-photo/' + 'a'.repeat(32))).status, 404);

    /* ---------------- 2. Cricket Panel 3 + the overlay ---------------- */
    console.log('\n######## 2. Cricket Panel 3 + the overlay ########');
    // photos for most of both XIs, as an operator would add them (a few left without one)
    const skins = ['#c68e6b', '#a46b4a', '#d7a27d', '#8d5a3b'];
    for(const [key, list, jersey] of [['MI', XI_A, '#1d4ed8'], ['CSK', XI_B, '#f5c518']]){
      for(let i = 0; i < list.length; i++){
        if(i === 3 || i === 8) continue;   // no photo: a silhouette
        if(key === 'MI' && i === 0) continue; // Rohit: added through the panel below
        const d = await make({ cut: i % 3 !== 2, jersey, skin: skins[i % 4], no: i + 1 });
        const s = await put('owner', { id: key + i, photo: d });
        if(s.status !== 200) throw new Error('could not seed a photo: ' + JSON.stringify(s.json));
      }
    }
    const P3 = await open('panel3', `/cricket-panel3?room=${ROOM}`, 1500, 950, 'owner');
    await P3.page.waitForFunction(() => { try { return socket && socket.connected; } catch(e){ return false; } }, null, { timeout: 15000 });
    await P3.page.evaluate((M) => {
      Object.assign(state.teamA, JSON.parse(JSON.stringify(M.teamA)));
      Object.assign(state.teamB, JSON.parse(JSON.stringify(M.teamB)));
      state.toss = { ...M.toss }; state.venue = M.venue; state.matchDate = M.matchDate; state.matchStage = M.matchStage;
      renderSquadUI(); renderPanel();
    }, MATCH);
    const thumbs = (P) => P.page.evaluate(() => ['A', 'B'].map(k => [...document.querySelectorAll(`#squad${k}-list .squad-photo`)].map(b => b.classList.contains('has') ? 1 : 0).join('')));
    const until = async (fn, test, ms) => { const end = Date.now() + (ms || 8000); let v; while(Date.now() < end){ v = await fn(); if(test(v)) return v; await sleep(100); } return v; };
    let t = await until(() => thumbs(P3), v => v[0].includes('1'));
    eq('the squads come up with each saved photo on its player (📷 per row)', t, ['011011110110', '011101111011']);

    // 📷 on Rohit Sharma's row → pick a picture (a big one: the panel makes it smaller)
    const big = await make({ cut: true, jersey: '#1d4ed8', skin: '#c68e6b', no: 45, w: 1600, h: 2000 });
    const chooser = P3.page.waitForEvent('filechooser');
    await P3.page.click('#squadA-list .squad-player-row[data-id="MI0"] .squad-photo');
    await (await chooser).setFiles({ name: 'rohit.png', mimeType: 'image/png', buffer: Buffer.from(big.split(',')[1], 'base64') });
    t = await until(() => thumbs(P3), v => v[0][0] === '1');
    eq('📷 → pick a picture → saved, the thumb shows it', t[0], '111011110110');
    const saved = await mem.collection('playerPhotos').find({ playerId: 'MI0' }).toArray();
    ok('…made smaller in the panel first (at most 480 × 600, under 400 KB), the cut-out kept see-through (PNG)',
      saved.length === 1 && saved[0].type === 'image/png' && Buffer.from(saved[0].data, 'base64').length < 400 * 1024 && Buffer.from(saved[0].data, 'base64').readUInt32BE(16) <= 480, saved.map(s => s.type));
    ok('the match state never holds a picture (only the squad as it was)', await P3.page.evaluate(() => !/data:image|player-photo/.test(JSON.stringify(state.teamA) + JSON.stringify(state.teamB))));
    // a photo already on: change / remove
    await P3.page.click('#squadA-list .squad-player-row[data-id="MI1"] .squad-photo');
    eq('📷 on a player with a photo → Change photo / Remove photo', await P3.page.evaluate(() => [...document.querySelectorAll('.squad-photo-menu button')].map(b => b.textContent)), ['Change photo', 'Remove photo']);
    await P3.page.click('.squad-photo-menu button[data-a="remove"]');
    t = await until(() => thumbs(P3), v => v[0][1] === '0');
    eq('…Remove → off the player', t[0], '101011110110');
    const back = await make({ cut: true, jersey: '#1d4ed8', skin: '#a46b4a', no: 2 });
    await put('owner', { id: 'MI1', photo: back });   // (back on, for the graphic)
    await P3.page.evaluate(() => { delete squadPhotoAsked.MI1; loadSquadPhotos(); });
    await until(() => thumbs(P3), v => v[0][1] === '1');

    const seg = () => P3.page.evaluate(() => [...document.querySelectorAll('#bcg-xi-look button')].filter(b => b.getAttribute('aria-checked') === 'true').map(b => b.dataset.v)[0]);
    eq('the Playing XI\'s look: PHOTOS by itself, now its players have photos', await seg(), 'photos');
    ok('…the tile says how many have one', /photos 1[0-9]\/22/.test(await P3.page.evaluate(() => document.querySelector('#bcg-xi-btn small').textContent)));

    const ov = () => OV.page.evaluate(() => {
      const s = [...document.querySelectorAll('#bcg .bcg-scene')].filter(x => !x.dataset.leaving)[0];
      const page = s && s.querySelector('.xi-page[style*="visible"]');
      if(!page) return { mode: s ? s.dataset.mode : null };
      const tiles = [...page.querySelectorAll('.xi-tile')];
      return { mode: s.dataset.mode, phase: s.dataset.phase, photos: !!s.querySelector('.xi-photos'), bars: page.querySelectorAll('.xi-bar').length,
        tiles: tiles.length, pics: tiles.map(x => { const im = x.querySelector('img.xi-img'); return im && im.complete && im.naturalWidth > 0 ? 1 : 0; }).join(''),
        names: tiles.map(x => (x.querySelector('.xi-fn') ? x.querySelector('.xi-fn').textContent + ' ' : '') + x.querySelector('.xi-ln').textContent),
        tags: tiles.filter(x => x.querySelector('.xi-tag')).map(x => x.querySelector('.xi-ln').textContent + ':' + [...x.querySelectorAll('.xi-tag')].map(g => g.textContent).join('+')),
        inside: tiles.every(x => { const a = x.getBoundingClientRect(); return a.left >= 0 && a.right <= innerWidth && a.top >= 0 && a.bottom <= innerHeight; }),
        cut: [...page.querySelectorAll('.xi-ln, .xi-fn')].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent) };
    });
    await P3.page.click('#bcg-xi-mode button[data-v="hold"]');
    await sleep(400);
    await P3.page.click('#bcg-xi-btn');
    let o = await until(ov, v => v.phase === 'team1' && v.tiles === 11);
    await sleep(2200);
    o = await ov();
    eq('PLAYING XI · PHOTOS on air → one tile per player of team one, the benched one left out', [o.mode, o.photos, o.tiles, o.bars], ['playingXI', true, 11, 0]);
    eq('…each saved photo in its tile; the two without one a silhouette', o.pics, '11101111011');
    eq('…first names small, the surname big, in the saved order', o.names, XI_A);
    eq('…captain and keeper marked', o.tags, ['Sharma:C', 'Pant:WK']);
    ok('…every tile inside the picture, no name cut short', o.inside && !o.cut.length, o);
    if(SHOTS) await OV.page.screenshot({ path: path.join(SHOTS, 'xi-photos-team1.png') });
    await P3.page.click('#bcg-xi-skip');
    o = await until(ov, v => v.phase === 'team2', 4000);
    await sleep(2600);
    o = await ov();
    eq('Next team → team two\'s tiles (captain + keeper the same man)', [o.tiles, o.pics, o.tags], [11, '11101111011', ['Dhoni:C+WK']]);
    if(SHOTS) await OV.page.screenshot({ path: path.join(SHOTS, 'xi-photos-team2.png') });
    await P3.page.click('#bcg-xi-btn');
    await until(ov, v => !v.mode, 5000);

    // NAMES: the classic Playing XI, as before
    await P3.page.click('#bcg-xi-look button[data-v="names"]');
    await until(seg, v => v === 'names');
    await sleep(300);
    await P3.page.click('#bcg-xi-btn');
    o = await until(ov, v => v.phase === 'team1', 4000);
    await sleep(2200);
    o = await OV.page.evaluate(() => { const s = document.querySelector('#bcg .bcg-scene:not([data-leaving])'); const p = s && s.querySelector('.xi-page[style*="visible"]');
      return { photos: !!s.querySelector('.xi-photos'), bars: p.querySelectorAll('.xi-bar').length, tiles: p.querySelectorAll('.xi-tile').length, names: [...p.querySelectorAll('.xi-nm')].map(e => e.textContent) }; });
    eq('NAMES picked → the classic numbered bars, no photos', [o.photos, o.bars, o.tiles, o.names], [false, 11, 0, XI_A]);
    if(SHOTS) await OV.page.screenshot({ path: path.join(SHOTS, 'xi-names.png') });
    await P3.page.click('#bcg-xi-btn');
    await until(ov, v => !v.mode, 5000);

    // a later visit: the photos come back by Player ID — in Panel 3 reloaded, and in Cricket Panel
    await P3.page.reload();
    await P3.page.waitForFunction(() => { try { return socket && socket.connected; } catch(e){ return false; } }, null, { timeout: 15000 });
    await P3.page.evaluate((M) => { Object.assign(state.teamA, JSON.parse(JSON.stringify(M.teamA))); Object.assign(state.teamB, JSON.parse(JSON.stringify(M.teamB))); renderSquadUI(); }, MATCH);
    eq('Panel 3 reloaded → the photos are back on their players', await until(() => thumbs(P3), v => v[0].startsWith('11')), ['111011110110', '011101111011']);
    const P1 = await open('panel', `/cricket-panel?room=${ROOM}`, 1500, 950, 'owner');
    await P1.page.waitForFunction(() => typeof renderSquadUI === 'function', null, { timeout: 15000 });
    await P1.page.evaluate((M) => { Object.assign(state.teamA, JSON.parse(JSON.stringify(M.teamA))); Object.assign(state.teamB, JSON.parse(JSON.stringify(M.teamB))); renderSquadUI(); }, MATCH);
    eq('Cricket Panel → the same photos on the same players', await until(() => thumbs(P1), v => v[0].startsWith('11')), ['111011110110', '011101111011']);
    if(SHOTS){
      await P3.page.evaluate(() => document.getElementById('card-team-squads').scrollIntoView());
      await P3.page.locator('#card-team-squads').screenshot({ path: path.join(SHOTS, 'panel3-squads.png') });
      await P3.page.locator('#card-broadcast-graphics').screenshot({ path: path.join(SHOTS, 'panel3-graphics.png') });
    }
    eq('no page errors', errors, { overlay: [], panel3: [], panel: [] });
  } finally {
    await browser.close();
  }
}

main().then(() => {
  console.log(`\n================  ${pass} passed, ${fail} failed  ================`);
  process.exit(fail ? 1 : 0);
}).catch(e => { console.error(e); process.exit(1); });
