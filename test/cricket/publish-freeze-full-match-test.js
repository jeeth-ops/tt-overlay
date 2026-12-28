// 🧊 A WHOLE MATCH SCORED WHILE PUBLISHING IS FROZEN — then the owner turns
// the switch OFF. In Chromium, against the REAL server (in-memory MongoDB):
//
//   • the REAL Cricket Panel 3 page, signed in as a tournament creator,
//     scores a 2-over tournament match with its own scoring code
//     (recordBall, the Wicket Details and New Batsman screens, the new-over
//     bowler, Next Innings, the automatic save when the match is won)
//   • the REAL overlay page (as vMix / OBS / the Stream Engine open it), the
//     live scorecard page and the public tournament match page are open
//
//   1. the first over is scored with publishing normal
//   2. the owner freezes; the rest of innings 1, the innings break, the
//      whole chase and the result are scored — the panel stays connected,
//      every ball is stored, the result is saved, but every public page
//      and public API stays exactly where it was (also after a reload)
//   3. the owner turns it OFF: without a reload, every public page shows
//      the finished match, and the public APIs (scorecard, ball by ball,
//      points table, leaderboards, live list) are exactly what a CONTROL
//      match — the same deliveries, in another tournament, scored with
//      publishing never frozen — shows. No ball missing, none twice.
//   4. nobody else is told: the scoring panel shows the operator exactly the
//      messages the control panel did and is sent the same events, and no
//      public page or public answer has a word of a freeze, the owner or
//      the admin; anyone but the owner asking gets a plain "Access Denied"
//
//   node test/cricket/publish-freeze-full-match-test.js
//   (needs playwright + a chromium, and gsap: npm install --no-save gsap)
'use strict';
const fs = require('fs');
const { chromium } = require('playwright');
const F = require('../merge-fixtures.js');
const { bootServer, request } = require('../server-boot.js');

let pass = 0, fail = 0;
function ok(name, cond, info){
  if(cond){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (info !== undefined ? ' :: ' + String(info).slice(0, 600) : '')); }
}
function eq(name, a, b){
  const A = JSON.stringify(a), B = JSON.stringify(b);
  ok(name, A === B, `got ${A && A.slice(0, 600)} expected ${B && B.slice(0, 600)}`);
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function until(cond, ms){
  const end = Date.now() + (ms || 8000);
  for(;;){
    let v = false;
    try { v = await cond(); } catch(e){ v = false; }
    if(v) return true;
    if(Date.now() > end) return false;
    await sleep(100);
  }
}

const OWNER = F.USERS.owner, WORK = F.USERS.work;
const GSAP = fs.readFileSync(require.resolve('gsap/dist/gsap.min.js'), 'utf8');
const FIREBASE_STUB = `window.firebase = { initializeApp: function(){ return {}; }, auth: function(){ return { currentUser: null,
  onAuthStateChanged: function(cb){ setTimeout(function(){ cb(null); }, 0); return function(){}; }, signOut: function(){ return Promise.resolve(); } }; } };`;

// The match (2 overs a side). Innings 1, Lions: over 1 13/1 — then frozen —
// over 2 → 20/2. Innings 2, Tigers chase 21: 13/1 after an over, 24/1 in 1.3.
const INN1_OVER1 = ['4', '1', '0', '6', 'W', '2'];
const INN1_OVER2 = ['1', '1', '4', '0', 'W', '1'];
const INN2 = ['6', '4', '0', '1', 'W', '2', '4', '1', '6'];
const BALLS_TOTAL = INN1_OVER1.length + INN1_OVER2.length + INN2.length;
const LIONS = ['Arav', 'Bhavin', 'Chirag', 'Dev', 'Eshan', 'Farhan', 'Gaurav', 'Harsh', 'Ishaan', 'Jay', 'Kunal'];
const TIGERS = ['Lalit', 'Manav', 'Nikhil', 'Om', 'Pranav', 'Qadir', 'Rohan', 'Sahil', 'Tanmay', 'Uday', 'Varun'];
const BOWLERS = { 1: [['Lalit', 'b1'], ['Manav', 'b2']], 2: [['Jay', 'a10'], ['Kunal', 'a11']] };
// words that would tell someone publishing was stopped, or by whom
const TELL = /freez|frozen|owner|admin|paused|band kiya|publishing (is )?(off|stopped)|stopped by/i;

(async () => {
  const { port, mem } = await bootServer({ idTokens: { 'tok-owner': { uid: OWNER.uid, email: OWNER.email } }, users: F.EMAIL_OF });
  const base = `http://127.0.0.1:${port}`;
  // the switch's own password (a test one) is set first, then sent with each change
  await request(port, 'POST', '/api/admin/publish-freeze/key', { newKey: 'test-key-one' }, { Authorization: 'Bearer tok-owner' });
  const freeze = (on) => request(port, 'POST', '/api/admin/publish-freeze', { frozen: on, key: 'test-key-one' }, { Authorization: 'Bearer tok-owner' });
  const browser = await chromium.launch();
  const errors = [];

  async function newPage(url, viewport){
    const ctx = await browser.newContext({ viewport: viewport || { width: 1280, height: 720 } });
    await ctx.route('**/*', (r) => {
      const u = r.request().url();
      if(u.startsWith(base)) return r.continue();
      if(/cdnjs\.cloudflare\.com\/.*gsap/.test(u)) return r.fulfill({ status: 200, contentType: 'application/javascript', body: GSAP });
      if(/gstatic\.com\/firebasejs\/.*firebase-app-compat/.test(u)) return r.fulfill({ status: 200, contentType: 'application/javascript', body: FIREBASE_STUB });
      if(/fonts\.(googleapis|gstatic)\.com/.test(u)) return r.fulfill({ status: 200, contentType: 'text/css', body: '' });
      return r.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    });
    const p = await ctx.newPage();
    p.on('dialog', d => d.accept());
    p.on('pageerror', e => errors.push(url.split('?')[0] + ': ' + e.message));
    await p.goto(base + url);
    return p;
  }

  // ---- the panel, as an operator uses it ----
  async function openPanel(room, tour){
    const P = await newPage(`/cricket-panel3?uid=${WORK.uid}`, { width: 1500, height: 950 });
    await P.waitForFunction(() => typeof state !== 'undefined' && typeof socket !== 'undefined' && document.getElementById('connect-btn'), null, { timeout: 20000 });
    await P.fill('#match-id', room);
    await P.click('#connect-btn');
    await P.waitForFunction((r) => socket && socket.connected && String(socket.io.opts.query.uid) === r, room, { timeout: 15000 });
    await sleep(2200);   // (cricket-panel3 takes the room's state when it connects to a match with no ball bowled)
    await P.evaluate(({ tour, lions, tigers }) => {
      window.__drops = 0; window.__connects = 0;
      socket.on('disconnect', () => { window.__drops++; });
      socket.io.on('reconnect', () => { window.__connects++; });
      // every message the operator is shown, and every event the panel is sent
      window.__toasts = []; const shown = toast;
      toast = function(m){ try { window.__toasts.push(String(m)); } catch(e){} return shown.apply(this, arguments); };
      window.__pev = new Set(); socket.onAny((ev) => window.__pev.add(ev));
      state.matchMode = 'tournament'; state.leagueName = tour; state.matchLeague = tour;
      state.teamA.name = 'Lions XI'; state.teamA.short = 'LIO'; state.teamA.color = '#0b4ea2';
      state.teamB.name = 'Tigers XI'; state.teamB.short = 'TIG'; state.teamB.color = '#c8102e';
      state.teamA.players = lions.map((n, i) => ({ id: 'a' + (i + 1), name: n, isXI: true }));
      state.teamB.players = tigers.map((n, i) => ({ id: 'b' + (i + 1), name: n, isXI: true }));
      state.venue = 'Test Ground'; state.matchDate = '2026-12-10'; state.matchTime = '19:30';
      state.format = 'Custom'; state.customOvers = 2; state.oversPerInnings = 2; state.battingTeam = 'A';
      state.striker = { name: lions[0], id: 'a1', runs: 0, balls: 0, fours: 0, sixes: 0 };
      state.nonStriker = { name: lions[1], id: 'a2', runs: 0, balls: 0, fours: 0, sixes: 0 };
      state.bowler = { name: tigers[0], id: 'b1', overs: 0, balls: 0, maidens: 0, runs: 0, wickets: 0, runsThisOver: 0, wicketsThisOver: 0 };
      saveLocal(); renderPanel(); pushState(true); autoSyncMatchSnapshot();   // what an edit in Match Setup does
    }, { tour, lions: LIONS, tigers: TIGERS });
    await sleep(500);
    P.__overNo = { 1: 0, 2: 0 };
    return P;
  }
  // The over ended → the operator picks the next bowler in the prompt.
  async function nextOverIfDue(P){
    const due = await P.evaluate(() => document.getElementById('newover-modal-overlay').classList.contains('show') ? state.inningsNumber || 1 : 0);
    if(!due) return;
    const inn = due > 1 ? 2 : 1;
    P.__overNo[inn]++;
    const [n, id] = BOWLERS[inn][P.__overNo[inn] % 2];
    await P.evaluate(([n, id]) => { closeNewOverModal(); setLiveBowler(n, id); renderPanel(); }, [n, id]);
  }
  async function deliver(P, k){
    if(k === 'W'){
      // Wicket Details → Bowled → CONFIRM WICKET → the New Batsman screen
      await P.evaluate(() => {
        openWicketModal();
        [...document.querySelectorAll('#wd-types [data-wd-type]')].find(b => b.dataset.wdType === 'Bowled').click();
        document.getElementById('wd-confirm').click();
      });
      await P.evaluate(() => {
        if(!document.getElementById('newbat-modal-overlay').classList.contains('show')) return;
        const sel = document.getElementById('newbat-modal-select');
        const next = [...sel.options].map(x => x.value).filter(Boolean)[0];
        if(next){ sel.value = next; sel.dispatchEvent(new Event('change', { bubbles: true })); }
        document.getElementById('newbat-modal-submit').click();
      });
    } else {
      await P.evaluate((k) => recordBall(k), k);
    }
    await nextOverIfDue(P);
    await sleep(120);
  }
  async function secondInnings(P){
    await P.evaluate(() => document.getElementById('next-innings-btn').click());
    await sleep(400);
    await P.evaluate(({ tigers, lions }) => {
      ['newover-modal-overlay', 'newbat-modal-overlay'].forEach(id => { const el = document.getElementById(id); if(el && el.classList.contains('show') && id === 'newover-modal-overlay') closeNewOverModal(); });
      state.striker = { name: tigers[0], id: 'b1', runs: 0, balls: 0, fours: 0, sixes: 0 };
      state.nonStriker = { name: tigers[1], id: 'b2', runs: 0, balls: 0, fours: 0, sixes: 0 };
      state.bowler = { name: lions[9], id: 'a10', overs: 0, balls: 0, maidens: 0, runs: 0, wickets: 0, runsThisOver: 0, wicketsThisOver: 0 };
      saveLocal(); renderPanel(); pushState(true);
    }, { tigers: TIGERS, lions: LIONS });
    await sleep(300);
  }
  const panelNow = (P) => P.evaluate(() => ({ innings: state.inningsNumber || 1, battingTeam: state.battingTeam, runs: state.score.runs, wickets: state.score.wickets,
    overs: fmtOvers(state.score.overs, state.score.balls), target: state.target, result: state.matchResultText || null, tmid: state.tournamentMatchId,
    balls: (state.ballLog || []).length, connected: !!(socket && socket.connected), drops: window.__drops, reconnects: window.__connects }));

  // ---- the public pages ----
  async function openPublic(room, token){
    const OV = await newPage(`/cricket-overlay?room=${room}`);
    await OV.waitForFunction(() => window.gsap && typeof socket !== 'undefined' && socket.connected, null, { timeout: 15000 });
    await OV.evaluate(() => { window.__ev = []; socket.onAny((ev) => window.__ev.push(ev)); });
    const SC = await newPage(`/cricket-scorecard?room=${room}`, { width: 1200, height: 900 });
    await SC.waitForFunction(() => typeof socket !== 'undefined' && socket && socket.connected, null, { timeout: 15000 });
    return { OV, SC };
  }
  const ovScore = (OV) => OV.evaluate(() => lastScoreString);
  const pageText = (p) => p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
  const scLive = (SC) => SC.evaluate(() => latestState ? { runs: latestState.score.runs, wickets: latestState.score.wickets, innings: latestState.inningsNumber || 1, result: latestState.matchResultText || null } : null);

  // What the public website serves for the tournament and its match: the
  // tournament page (live list, results, points table, leaderboards), the
  // match scorecard and its ball by ball.
  async function publicView(token, tmid){
    const get = async (u) => (await request(port, 'GET', u)).json;
    const tour = await get(`/api/public/tournament/${token}`);
    const m = await get(`/api/public/tournament/${token}/match/${tmid}`);
    const b = await get(`/api/public/tournament/${token}/match/${tmid}/balls`);
    return { tournament: tour && { live: tour.live, matches: tour.matches, pointsTable: tour.pointsTable, leaderboards: tour.leaderboards }, match: m && m.match, balls: b && b.balls };
  }
  // the same view with what differs between two tournaments by design taken
  // out: ids, tokens, names of the tournament and the room, clock times
  const DROP = /^(_id|matchId|roomId|liveRoomId|liveMatchId|token|publicToken|leagueKey|leagueName|matchLeague|tournament|tournamentName|ownerUid|ballUid|deliveryId|clipId|timestamp|ts|ballTimestamp|\w*At|\w*Date|\w*Time|time|startedBy|createdBy|updatedBy|liveSyncRev|rev|localRev|seq)$/;
  function norm(v, subs){
    const s = JSON.stringify(v, (k, x) => DROP.test(k) ? undefined : x);
    return subs.reduce((acc, [from, to]) => acc.split(from).join(to), s || 'null');
  }
  const summary = (v) => v && v.match ? { scoreA: v.match.scoreA, scoreB: v.match.scoreB, winningTeam: v.match.winningTeam, resultText: v.match.resultText,
    balls: (v.balls || []).length, live: ((v.tournament && v.tournament.live && v.tournament.live.matches) || []).length,
    table: ((v.tournament && v.tournament.pointsTable) || []).map(t => [t.team || t.name, t.played, t.won, t.lost, t.points]) } : v;

  async function newTournament(name){
    const r = await request(port, 'POST', `/api/league/${encodeURIComponent(name)}/info?uid=${WORK.uid}`, { create: true, info: { season: '2026', shortName: 'MC' } });
    return r.json && r.json.token;
  }
  const record = (tmid) => mem.collection('matchRecords').findOne({ matchId: tmid });

  async function playOver(P, balls){ for(const k of balls) await deliver(P, k); }

  /* ================================================================ */
  /* CONTROL: the same match, publishing never frozen                 */
  /* ================================================================ */
  console.log('\n=== control: the same match, publishing never frozen ===');
  const TOUR_C = 'Azad Maidan Cup', ROOM_C = 'AZMFULL1';
  const TOKEN_C = await newTournament(TOUR_C);
  ok('control tournament created', !!TOKEN_C);
  const PC = await openPanel(ROOM_C, TOUR_C);
  const pubC = await openPublic(ROOM_C, TOKEN_C);
  await playOver(PC, INN1_OVER1);
  await playOver(PC, INN1_OVER2);
  ok('control: innings 1 over (20/2 in 2.0)', await until(async () => { const s = await panelNow(PC); return s.runs === 20 && s.wickets === 2; }), JSON.stringify(await panelNow(PC)));
  await secondInnings(PC);
  await playOver(PC, INN2);
  const finalC = await panelNow(PC);
  ok('control: the panel has the result', !!finalC.result && finalC.innings === 2 && finalC.runs === 24, JSON.stringify(finalC));
  ok('control: the result is saved on the website', await until(async () => { const r = await record(finalC.tmid); return r && r.winningTeam && r.resultText; }, 10000));
  await sleep(9500);   // (the result card goes out 8 s after the winning ball; the ball log rebuild after the save)
  const viewC = await publicView(TOKEN_C, finalC.tmid);
  const scC = await scLive(pubC.SC);
  const FINAL = `${finalC.runs}-${finalC.wickets}`;   // the overlay's score figures
  console.log('   control website: ' + JSON.stringify(summary(viewC)));
  // (its overlay is still showing the innings-break card here — it holds the
  //  bar off air for up to 45 s, and this chase took seconds; checked at the end)

  /* ================================================================ */
  /* FROZEN: over 1 normal, then the rest of the match frozen          */
  /* ================================================================ */
  console.log('\n=== 1. the first over, publishing normal ===');
  const TOUR_F = 'Shivaji Park Cup', ROOM_F = 'SPKFULL1';
  const TOKEN_F = await newTournament(TOUR_F);
  ok('tournament created', !!TOKEN_F);
  const PF = await openPanel(ROOM_F, TOUR_F);
  const pubF = await openPublic(ROOM_F, TOKEN_F);
  const MP = await newPage(`/score/tournament/${TOKEN_F}`, { width: 1200, height: 900 });   // the public tournament page
  await playOver(PF, INN1_OVER1);
  const s1 = await panelNow(PF);
  eq('the panel: 13/1 after the first over', [s1.runs, s1.wickets, s1.overs], [13, 1, '1.0']);
  ok('the overlay (vMix) shows 13-1', await until(async () => /13/.test(await ovScore(pubF.OV) || '')), await ovScore(pubF.OV));
  ok('the live scorecard page shows 13/1', await until(async () => { const s = await scLive(pubF.SC); return s && s.runs === 13 && s.wickets === 1; }));
  ok('the website has the match live with its 6 balls', await until(async () => {
    const v = await publicView(TOKEN_F, s1.tmid);
    return v.balls && v.balls.length === 6 && v.tournament.live && (v.tournament.live.matches || []).length === 1;
  }, 10000), JSON.stringify(summary(await publicView(TOKEN_F, s1.tmid))));
  await until(async () => { const r = await record(s1.tmid); return r && r.scoreA && r.scoreA.runs === 13; }, 6000);
  await sleep(1300);   // (nothing stored before the switch shares its second)
  const viewBefore = await publicView(TOKEN_F, s1.tmid);
  const ovBefore = await ovScore(pubF.OV);
  const scBefore = await scLive(pubF.SC);
  await MP.reload();
  await sleep(2500);
  const mpBefore = await pageText(MP);

  console.log('\n=== 2. FROZEN: the rest of the match ===');
  const on = await freeze(true);
  ok('the owner freezes publishing', on.status === 200 && on.json.frozen === true, JSON.stringify(on.json));
  await pubF.OV.evaluate(() => { window.__ev = []; });
  await playOver(PF, INN1_OVER2);
  const s2 = await panelNow(PF);
  eq('the panel: innings 1 ends 20/2 in 2.0', [s2.runs, s2.wickets, s2.overs], [20, 2, '2.0']);
  await secondInnings(PF);
  const s3 = await panelNow(PF);
  eq('the innings break: Tigers need 21', [s3.innings, s3.battingTeam, s3.target], [2, 'B', 21]);
  await playOver(PF, INN2);
  const finalF = await panelNow(PF);
  eq('the chase: 24/1 in 1.3, the match is won — on the panel', [finalF.runs, finalF.wickets, finalF.overs, finalF.result], [24, 1, '1.3', finalC.result]);
  eq('the panel stayed connected the whole match (no drop, no reconnect)', [finalF.connected, finalF.drops, finalF.reconnects], [true, 0, 0]);
  ok('every ball is stored', await until(async () => (await mem.collection('balls').countDocuments({ matchId: ROOM_F })) === BALLS_TOTAL, 8000), await mem.collection('balls').countDocuments({ matchId: ROOM_F }));
  ok('the finished match is saved (result, both innings)', await until(async () => { const r = await record(finalF.tmid); return r && r.winningTeam === 'B' && r.resultText === finalF.result && r.scoreB && r.scoreB.runs === 24; }, 10000),
    JSON.stringify(await record(finalF.tmid)).slice(0, 300));
  ok('the tournament\'s live pointer is cleared in the database', await until(async () => { const l = await mem.collection('leagues').findOne({ ownerUid: WORK.uid, leagueKey: TOUR_F.toLowerCase() }); return l && !(l.liveMatches || []).length; }, 6000));
  await sleep(9500);   // (the result card goes out 8 s after the winning ball)
  const ovDuring = await ovScore(pubF.OV);
  eq('the overlay (vMix) still shows the score from before the freeze', ovDuring, ovBefore);
  const evDuring = await pubF.OV.evaluate(() => window.__ev.slice());
  eq('…and was sent nothing about the match while frozen (no score, no innings or result card)', evDuring.filter(e => /^(liveCricketScore|ls:patch|cricket)/.test(e)), []);
  eq('the live scorecard page still shows 13/1, no result', await scLive(pubF.SC), scBefore);
  const viewDuring = await publicView(TOKEN_F, s1.tmid);
  ok('the website (tournament page, scorecard, ball by ball, points table, leaderboards) is exactly as before the freeze', JSON.stringify(viewDuring) === JSON.stringify(viewBefore),
    JSON.stringify(summary(viewDuring)) + ' vs ' + JSON.stringify(summary(viewBefore)));
  await pubF.OV.reload();
  await pubF.OV.waitForFunction(() => window.gsap && typeof socket !== 'undefined' && socket.connected, null, { timeout: 15000 });
  ok('the overlay reloaded (vMix refresh) still shows the frozen score', await until(async () => (await ovScore(pubF.OV)) === ovBefore, 8000), await ovScore(pubF.OV));
  await pubF.OV.evaluate(() => { window.__ev = []; socket.onAny((ev) => window.__ev.push(ev)); });
  await MP.reload();
  await sleep(2500);
  const mpDuring = await pageText(MP);
  ok('the public tournament page (opened again) reads exactly as before the freeze', mpDuring === mpBefore, `\n   during: ${mpDuring.slice(0, 400)}\n   before: ${mpBefore.slice(0, 400)}`);

  console.log('\n=== 3. OFF: the finished match, everywhere ===');
  const off = await freeze(false);
  eq('the owner resumes publishing: one match to publish', [off.status, off.json.frozen, off.json.republished], [200, false, 1]);
  ok('the overlay (vMix) shows the final score — no reload', await until(async () => (await ovScore(pubF.OV)) === FINAL, 8000), `${await ovScore(pubF.OV)} want ${FINAL}`);
  const evAfter = await pubF.OV.evaluate(() => window.__ev.filter(e => e === 'liveCricketScore' || e === 'ls:patch'));
  eq('…from one message (the latest whole state — no ball replayed)', evAfter.length, 1);
  ok('the live scorecard page shows the finished match, as the control\'s does', await until(async () => JSON.stringify(await scLive(pubF.SC)) === JSON.stringify(scC), 8000), JSON.stringify(await scLive(pubF.SC)) + ' want ' + JSON.stringify(scC));
  const viewAfter = await publicView(TOKEN_F, finalF.tmid);
  console.log('   website after OFF: ' + JSON.stringify(summary(viewAfter)));
  const subsF = [[ROOM_F, 'ROOM'], [finalF.tmid, 'MATCH'], [TOUR_F, 'TOUR'], [TOKEN_F, 'TOKEN']];
  const subsC = [[ROOM_C, 'ROOM'], [finalC.tmid, 'MATCH'], [TOUR_C, 'TOUR'], [TOKEN_C, 'TOKEN']];
  eq('the match scorecard = the control\'s (both innings, result)', norm(viewAfter.match, subsF), norm(viewC.match, subsC));
  eq('ball by ball = the control\'s — every ball, once', norm(viewAfter.balls, subsF), norm(viewC.balls, subsC));
  eq('…' + BALLS_TOTAL + ' balls, no ball twice', [viewAfter.balls.length, new Set(viewAfter.balls.map(b => `${b.innings}.${b.over}.${b.ballInOver}`)).size], [BALLS_TOTAL, BALLS_TOTAL]);
  eq('the points table = the control\'s', norm(viewAfter.tournament.pointsTable, subsF), norm(viewC.tournament.pointsTable, subsC));
  eq('the leaderboards = the control\'s', norm(viewAfter.tournament.leaderboards, subsF), norm(viewC.tournament.leaderboards, subsC));
  eq('the results and the live list = the control\'s (the match no longer live)', norm([viewAfter.tournament.matches, viewAfter.tournament.live], subsF), norm([viewC.tournament.matches, viewC.tournament.live], subsC));
  // the public tournament page, opened again: word for word the control's
  const MC = await newPage(`/score/tournament/${TOKEN_C}`, { width: 1200, height: 900 });
  await MP.reload();
  const pageOf = async (p, tour) => (await pageText(p)).split(tour).join('TOUR');
  let mpF = '', mpC = '';
  const same = await until(async () => { mpF = await pageOf(MP, TOUR_F); mpC = await pageOf(MC, TOUR_C); return mpC.length > 200 && mpF === mpC; }, 10000);
  ok('the public tournament page now reads exactly as the control\'s (result, stats, awards)', same, `\n   frozen : ${mpF.slice(0, 500)}\n   control: ${mpC.slice(0, 500)}`);
  ok('…and it has the finished match in it (44 runs, 3 wickets)', /44 TOTAL RUNS/i.test(mpF) && /3 TOTAL WICKETS/i.test(mpF), mpF.slice(0, 300));
  ok('the control\'s overlay, once its innings-break card is done, shows the same final score', await until(async () => (await ovScore(pubC.OV)) === FINAL, 60000), await ovScore(pubC.OV));
  const after = await panelNow(PF);
  eq('the panel never reconnected', [after.connected, after.drops, after.reconnects], [true, 0, 0]);

  console.log('\n=== 4. nobody else is told anything ===');
  // The scorers (other accounts) and viewers see no word of a freeze, of the
  // owner or of the admin: the panel shows exactly the messages and gets
  // exactly the events the control panel did, and no public page or public
  // answer carries any trace of it.
  const panelSeen = (P, tour) => P.evaluate((tour) => ({ toasts: window.__toasts.map(t => t.split(tour).join('TOUR')), events: [...window.__pev].sort(),
    words: [...new Set((document.body.innerText.match(/\b\w*(freez|frozen|owner|admin|paus|publish|resum)\w*\b/gi) || []).map(w => w.toLowerCase()))].sort() }), tour);
  const seenF = await panelSeen(PF, TOUR_F), seenC = await panelSeen(PC, TOUR_C);
  eq('the panel showed the operator no message the control panel did not', seenF.toasts.filter(t => !seenC.toasts.includes(t)), []);
  ok('…none of its messages speaks of a freeze, the owner or the admin', !seenF.toasts.some(t => TELL.test(t)), seenF.toasts.filter(t => TELL.test(t)).join(' | '));
  eq('the panel was sent no event the control panel was not', seenF.events.filter(e => !seenC.events.includes(e)), []);
  eq('the panel\'s page reads the same words as the control\'s (freeze / owner / admin / paused / publish / resume)', seenF.words, seenC.words);
  const pubTexts = { overlay: await pageText(pubF.OV), scorecard: await pageText(pubF.SC), tournament: await pageText(MP) };
  eq('no public page says anything of it', Object.entries(pubTexts).filter(([, t]) => TELL.test(t)).map(([k, t]) => k + ': ' + (t.match(TELL) || [])[0]), []);
  eq('no public answer carries anything of it (before, during, after)', [viewBefore, viewDuring, viewAfter].map(v => (JSON.stringify(v).match(/freez|frozen|publishGen|globalPublish/i) || [null])[0]), [null, null, null]);
  const pubEv = await pubF.OV.evaluate(() => [...new Set(window.__ev)].sort());
  ok('the overlay was sent no event about it', !pubEv.some(e => /freez|frozen|publish|owner|admin/i.test(e)), pubEv.join(','));
  const asCreator = await request(port, 'GET', '/api/admin/publish-freeze', null, {});
  eq('anyone but the owner asking for the switch: a plain "Access Denied", nothing more', [asCreator.status, asCreator.json], [403, { success: false, error: 'Access Denied' }]);
  ok('no page errors', errors.length === 0, errors.slice(0, 5).join(' | '));

  console.log(`\n${pass} passed, ${fail} failed`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
