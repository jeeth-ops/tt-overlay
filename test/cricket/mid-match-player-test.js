// 🧑‍🤝‍🧑 MID-MATCH PLAYERS — add once, available everywhere, on every device.
//
// The real server.js (in-memory MongoDB), the real panel in Chromium (the
// laptop), the real Phone Remote paired to it, a second panel on the same
// match (the panel itself opened on a phone) and the real overlay:
//   T1  a player added after 5 overs joins the Playing XI and is in every
//       picker: fielder, keeper, the next over's bowler, a ball's bowler
//   T2  added from the PHONE REMOTE: on the laptop without a refresh (and
//       back on the phone's Team Squads)
//   T4  a caught wicket by that player: the Wicket Details fielder list, on
//       the laptop and in the phone's copy of the popup; the delivery keeps
//       the fielder's Player ID
//   T5  they bowl the next over (Next Over's bowler list) → on the overlay
//   T6  a batter added mid-innings comes in after a wicket → on the overlay
//   T7  a benched player is a fielder choice, marked Substitute
//   T8  Edit Scorecard (website): a squad player with no delivery yet is a
//       Correct Batsman / Bowler / Merge choice
//   T9  a second panel on the same match: a player added there shows in the
//       laptop's Team Squads at once; a tick made on the laptop after the
//       other device's update is kept (not lost on an old copy), both ways
//   T0  before the match (no toss, no ball) a new player still starts unticked
//
//   node test/cricket/mid-match-player-test.js                        (both panels)
//   node test/cricket/mid-match-player-test.js cricket-panel3.html    (one)
//   (npm install, plus npm install --no-save gsap)
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PANELS = ['cricket-panel.html', 'cricket-panel3.html'];
const arg = process.argv[2];
if(!arg){
  let bad = 0;
  for(const p of PANELS){
    console.log(`\n════ ${p} ════`);
    const r = spawnSync(process.execPath, [__filename, p], { stdio: 'inherit' });
    if(r.status !== 0) bad++;
  }
  process.exit(bad ? 1 : 0);
}

// The site owner for the Edit Scorecard routes: a test account, set before
// server.js is loaded (it reads OWNER_EMAIL once).
process.env.OWNER_EMAIL = 'owner@example.test';
const OWNER = { email: process.env.OWNER_EMAIL, uid: 'owner' };
const F = require('../merge-fixtures.js');
const { rig, sleep, until } = require('./remote-diagnosis/remote-rig.js');

// Team Squads' "Player name" + "+ Add" on a panel, as the operator types and presses them
const addOn = (page, key, name) => page.evaluate(([k, n]) => {
  const inp = document.getElementById(`squad${k}-new-name`);
  inp.value = n; inp.dispatchEvent(new Event('input', { bubbles: true }));
  document.getElementById(`squad${k}-add-btn`).click();
}, [key, name]);
let passed = 0, failed = 0;
function ok(name, cond, info){
  if(cond){ passed++; console.log('  ✅ ' + name); }
  else { failed++; console.log('  ❌ ' + name + (info !== undefined ? '  →  ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); }
}

(async () => {
  const PANEL = arg;
  const R = await rig({ overs: 20, panel: PANEL, idTokens: { 'owner-token': OWNER } });
  const { L, Ph, browser, base, ROOM, request, port } = R;

  // T0 — before the match: a new player starts unticked (the XI is picked by hand)
  const t0 = await L.evaluate(async () => {
    state.toss = { winner: null, decision: null };
    document.getElementById('squadB-new-name').value = 'Early Bird';
    await addSquadPlayer('B');
    const p = rosterPlayers('B').find(x => x.name === 'Early Bird');
    const r = p ? p.isXI : 'missing';
    state.teamB.players = state.teamB.players.filter(x => x.name !== 'Early Bird');
    renderSquadUI(); renderRosterControls(); pushState(true);
    return r;
  });
  console.log('\n— T0. before the match');
  ok('a player added before the toss and the first ball starts unticked (the XI is picked by hand)', t0 === false, t0);

  // The match starts: the toss, then 5 overs (Lalit and Manav bowling).
  await L.evaluate(() => { state.toss = { winner: 'A', decision: 'BAT' }; saveLocal(); renderPanel(); pushState(true); });
  const clear = () => L.evaluate(() => {
    const open = (id) => document.getElementById(id) && document.getElementById(id).classList.contains('show');
    if(open('ww-overlay') && typeof closeWagonWheel === 'function') closeWagonWheel();
    if(open('auto-card-modal-overlay')){ const s = document.querySelector('#auto-card-modal-overlay .btn-skip, #auto-card-modal-overlay [data-act="skip"]'); if(s) s.click(); }
    if(open('pmap-quick-overlay') && typeof pmapQuickClose === 'function') pmapQuickClose();
  });
  const BOWL = [['Lalit', 'b1'], ['Manav', 'b2']];
  let overNo = 0;
  const overOpen = () => L.evaluate(() => document.getElementById('newover-modal-overlay').classList.contains('show'));
  const ball = async (k, nextBowler) => {
    await clear();
    await L.evaluate((k) => document.querySelector(`button[data-ball="${k}"]`).click(), k);   // the panel's own key
    await sleep(150);
    await clear();
    const endOfOver = await L.evaluate(() => state.score.balls === 0 && state.score.overs > 0);
    if(endOfOver && await until(overOpen, 4000) && !nextBowler){
      overNo++;
      const [n, id] = BOWL[overNo % 2];
      await L.evaluate(([n, id]) => { closeNewOverModal(); setLiveBowler(n, id); renderPanel(); pushState(true); }, [n, id]);
    }
    await clear();
  };
  for(let i = 0; i < 30; i++) await ball(i % 3 === 0 ? '1' : '0');
  const at5 = await L.evaluate(() => `${state.score.overs}.${state.score.balls}`);

  // ───────────────── T2 / T1: added from the phone remote ─────────────────
  console.log(`\n— T1/T2. after ${at5} overs, "Zaid Khan" added to the Tigers (fielding) from the PHONE`);
  await Ph.tap('.tab[data-go="match"]');
  const SQ = '#match-secs [data-sec-card="squads"]';
  await until(() => Ph.evaluate((s) => !!document.querySelector(s), SQ), 8000);
  await Ph.evaluate((s) => { const c = document.querySelector(s); if(!c.classList.contains('open')) c.querySelector('.acc-h').click(); }, SQ);
  const INPUTS = `${SQ} input.fld[placeholder="Player name"]`;
  await until(() => Ph.evaluate((s) => document.querySelectorAll(s).length === 2, INPUTS), 6000);
  await Ph.locator(INPUTS).nth(1).fill('Zaid Khan');
  const typed = await until(() => L.evaluate(() => document.getElementById('squadB-new-name').value === 'Zaid Khan'), 4000);
  ok('the name typed on the phone is in the laptop\'s Tigers "Player name" box', !!typed);
  const addBtn = Ph.locator(`${SQ} button`, { hasText: '+ Add' }).nth(1);
  const tAdd = Date.now();
  await addBtn.tap();
  const gotZ = await until(() => L.evaluate(() => rosterPlayers('B').some(p => p.name === 'Zaid Khan')), 6000, 20);
  const dtAdd = Date.now() - tAdd;
  ok(`on the laptop without a refresh (${dtAdd} ms from the phone tap)`, !!gotZ && dtAdd < 3000, dtAdd);
  const Z = await L.evaluate(() => { const p = rosterPlayers('B').find(x => x.name === 'Zaid Khan'); return p ? { id: p.id, isXI: p.isXI } : null; });
  ok('…with a Player ID, in the Playing XI (the match is under way)', !!(Z && Z.id && Z.isXI === true), Z);
  const onPhone = await until(() => Ph.evaluate((s) => /Zaid Khan/.test(document.querySelector(s).textContent), SQ), 6000);
  ok('…and back on the phone\'s Team Squads', !!onPhone);

  const lists = await L.evaluate((zid) => ({
    fielders: fielderDropdownItems().map(i => i.label),
    nextBowlers: eligibleBowlersForNext('B').map(p => p.name),
    ballBowler: rosterPlayers('B').filter(p => inPlayingXI('B', p)).map(p => p.name),
    bowlerSelect: [...document.getElementById('bowler-roster-select').options].map(o => o.textContent),
    keeper: [...document.getElementById('squadB-wk').options].map(o => o.textContent),
    squadRow: !!document.querySelector(`#squadB-list .squad-player-row[data-id="${zid}"]`)
  }), Z && Z.id);
  ok('T1 fielder list (catch / run out / stumping) has Zaid Khan', lists.fielders.some(l => /^Zaid Khan/.test(l)), lists.fielders);
  ok('T1 next over\'s bowler list has Zaid Khan', lists.nextBowlers.includes('Zaid Khan'));
  ok('T1 a ball\'s bowler (Change Bowler / Edit) list has Zaid Khan', lists.ballBowler.includes('Zaid Khan'));
  ok('T1 the laptop\'s bowler picker has Zaid Khan', lists.bowlerSelect.some(t => /Zaid Khan/.test(t)));
  ok('T1 the keeper picker has Zaid Khan', lists.keeper.some(t => /Zaid Khan/.test(t)));
  ok('T1 the laptop\'s Team Squads lists Zaid Khan', lists.squadRow);

  // ───────────────── T4: caught by Zaid ─────────────────
  console.log('\n— T4. a caught wicket taken by Zaid Khan');
  await clear();
  await L.evaluate(() => { openWicketModal(); document.querySelector('#wd-types [data-wd-type="Caught"]').click(); });
  const wdItems = await L.evaluate(() => wdFielderDD.items().map(i => i.label));
  ok('Wicket Details: the fielder list has Zaid Khan', wdItems.some(l => /^Zaid Khan/.test(l)), wdItems);
  // the phone's copy of the popup: its fielder picker (a list opened by a tap)
  const FP = '#sheet-body button.pick';
  const fpIdx = await until(() => Ph.evaluate((s) => { const i = [...document.querySelectorAll(s)].findIndex(b => /fielder|caught by|catch/i.test(b.textContent)); return i >= 0 ? i + 1 : 0; }, FP), 8000);
  if(fpIdx) await Ph.locator(FP).nth(fpIdx - 1).tap();
  const phoneList = fpIdx ? await until(() => Ph.evaluate(() => { const l = document.getElementById('pk-list'); return l && /Zaid Khan/.test(l.textContent) ? l.textContent.replace(/\s+/g, ' ').slice(0, 200) : null; }), 6000) : null;
  ok('…and in the phone\'s copy of the popup (its fielder list)', !!phoneList, fpIdx ? await Ph.evaluate(() => (document.getElementById('pk-list') || {}).textContent) : 'no fielder picker on the phone');
  if(fpIdx) await Ph.evaluate(() => { const x = document.getElementById('pk-x'); if(x) x.click(); });
  const before = await L.evaluate(() => state.ballLog.length);
  await L.evaluate((zid) => { wdSetFielder(zid); renderWicketDetails(); document.getElementById('wd-confirm').click(); }, Z.id);
  if(await until(() => L.evaluate(() => document.getElementById('newbat-modal-overlay').classList.contains('show')), 4000)){
    await L.evaluate(() => { const s = document.getElementById('newbat-modal-select'); const v = [...s.options].map(o => o.value).filter(Boolean)[0]; s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); document.getElementById('newbat-modal-submit').click(); });
  }
  await clear();
  const wk = await L.evaluate((n) => { const b = state.ballLog.slice(n).find(x => x && x.dismissal); return b ? b.dismissal : null; }, before);
  ok('the wicket is recorded: "c Zaid Khan b Lalit"', /^c Zaid Khan b /.test(String(wk || '')), wk);
  const fs1 = await L.evaluate((zid) => { const t = (state.fieldingStats || {}).B || {}; const r = t[zid]; return r ? { name: r.name, id: r.id, catches: r.catches } : t; }, Z.id);
  ok('…his catch is in the fielding statistics under his Player ID', !!(fs1 && fs1.id === Z.id && fs1.catches === 1), fs1);
  const dbWk = await until(async () => { const rows = await R.mem.collection('balls').find({}).toArray(); const b = rows.find(x => x.dismissal && x.dismissal.fielder === 'Zaid Khan'); return b ? b.dismissal : null; }, 8000, 200);
  ok('…and on the website\'s delivery: fielder Zaid Khan, fielderId his Player ID', !!(dbWk && dbWk.fielderId === Z.id), dbWk);

  // ───────────────── T7: a benched player is a substitute fielder ─────────────────
  console.log('\n— T7. substitute fielder');
  await L.evaluate(() => { const row = document.querySelector('#squadB-list .squad-player-row[data-id="b11"]'); row.querySelector('input[type=checkbox]').click(); });
  const sub = await L.evaluate(() => ({ xi: rosterPlayers('B').find(p => p.id === 'b11').isXI, item: fielderDropdownItems().find(i => i.id === 'b11') }));
  ok('Varun benched (XI unticked): still a fielder choice, marked Substitute', sub.xi === false && !!sub.item && sub.item.sub === 'Substitute', sub);
  await L.evaluate(() => { const row = document.querySelector('#squadB-list .squad-player-row[data-id="b11"]'); row.querySelector('input[type=checkbox]').click(); });

  // ───────────────── T5: Zaid bowls the next over ─────────────────
  console.log('\n— T5. Zaid Khan bowls the next over');
  const OV = await L.evaluate(() => `${state.score.overs}.${state.score.balls}`);
  let guard = 0;
  while(!(await L.evaluate(() => state.score.balls === 5)) && guard++ < 8) await ball('0');
  await ball('0', true);   // the over's last ball: the Next Over popup stays open
  const noOpts = await L.evaluate(() => [...document.getElementById('newover-modal-select').options].map(o => o.textContent));
  ok(`the Next Over popup (after ${OV} → end of the over) lists Zaid Khan`, noOpts.some(t => /Zaid Khan/.test(t)), noOpts);
  await L.evaluate((zid) => { const s = document.getElementById('newover-modal-select'); s.value = zid; s.dispatchEvent(new Event('change', { bubbles: true })); document.getElementById('newover-modal-submit').click(); }, Z.id);
  const bowlerNow = await until(() => L.evaluate(() => state.bowler && state.bowler.name === 'Zaid Khan' ? state.bowler.id : null), 4000);
  ok('…picked: he is the bowler, by his Player ID', bowlerNow === Z.id, bowlerNow);

  // the overlay
  const GSAP = require.resolve('gsap/dist/gsap.min.js', { paths: [path.join(__dirname, '..', '..')] });
  const octx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  await octx.route('**/*', (r) => {
    const u = r.request().url();
    if(u.startsWith('http://127.0.0.1:')) return r.continue();
    if(/gsap/.test(u)) return r.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(GSAP, 'utf8') });
    if(/fonts\.(googleapis|gstatic)\.com/.test(u)) return r.fulfill({ status: 200, contentType: 'text/css', body: '' });
    return r.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
  });
  const O = await octx.newPage();
  const oerr = [];
  O.on('pageerror', e => oerr.push(e.message));
  await O.goto(`${base}/cricket-overlay.html?room=${ROOM}&debug=1`);
  await sleep(2500);
  await ball('1');
  const onAir = await until(() => O.evaluate(() => { const t = (document.getElementById('bowler-seg') || {}).textContent || ''; return /zaid/i.test(t) ? t.replace(/\s+/g, ' ').trim() : null; }), 8000);
  ok('the overlay\'s bowler is Zaid Khan', !!onAir, await O.evaluate(() => ((document.getElementById('bowler-seg') || {}).textContent || '').replace(/\s+/g, ' ')));

  // ───────────────── T6: a batter added mid-innings comes in ─────────────────
  console.log('\n— T6. "Yash Batra" added to the Lions (batting) on the laptop, comes in after a wicket');
  await addOn(L, 'A', 'Yash Batra');
  const Y = await until(() => L.evaluate(() => { const p = rosterPlayers('A').find(x => x.name === 'Yash Batra'); return p ? { id: p.id, isXI: p.isXI } : null; }), 5000);
  ok('Yash Batra is in the Lions Playing XI', !!(Y && Y.isXI === true), Y);
  const onPhoneY = await until(() => Ph.evaluate((s) => /Yash Batra/.test(document.querySelector(s).textContent), SQ), 6000);
  ok('…and on the phone (laptop → phone) without a refresh', !!onPhoneY);
  await clear();
  await L.evaluate(() => { openWicketModal(); document.querySelector('#wd-types [data-wd-type="Bowled"]').click(); });
  const newBats = await L.evaluate(() => wdEligibleNewBatters(wdSnapshot()).map(p => p.name));
  ok('Wicket Details: the incoming batter list has Yash Batra', newBats.includes('Yash Batra'), newBats);
  await L.evaluate(() => document.getElementById('wd-confirm').click());
  const nbOpen = await until(() => L.evaluate(() => document.getElementById('newbat-modal-overlay').classList.contains('show')), 4000);
  const nbOpts = nbOpen ? await L.evaluate(() => [...document.getElementById('newbat-modal-select').options].map(o => o.textContent)) : [];
  ok('the New Batsman popup lists Yash Batra', nbOpts.some(t => /Yash Batra/.test(t)), nbOpts);
  if(nbOpen) await L.evaluate((yid) => { const s = document.getElementById('newbat-modal-select'); s.value = yid; s.dispatchEvent(new Event('change', { bubbles: true })); document.getElementById('newbat-modal-submit').click(); }, Y.id);
  await clear();
  const atCrease = await L.evaluate(() => [state.striker, state.nonStriker].filter(Boolean).map(b => [b.name, b.id]));
  ok('…he is at the crease, by his Player ID', atCrease.some(([n, id]) => n === 'Yash Batra' && id === Y.id), atCrease);
  const yOnAir = await until(() => O.evaluate(() => /yash/i.test((document.getElementById('batters-seg') || {}).textContent || '')), 8000);
  ok('the overlay\'s batters show Yash Batra', !!yOnAir, await O.evaluate(() => ((document.getElementById('batters-seg') || {}).textContent || '').replace(/\s+/g, ' ')));

  // ───────────────── T8: Edit Scorecard on the website ─────────────────
  console.log('\n— T8. Edit Scorecard (website): a squad player with no delivery yet');
  await addOn(L, 'B', 'Xavier Dsouza');
  await until(() => L.evaluate(() => rosterPlayers('B').some(p => p.name === 'Xavier Dsouza')), 5000);
  await ball('0');        // any change sends the match (and its squads) to the website
  const ids = await L.evaluate(() => [state.tournamentMatchId, state.matchId, socket && socket.io && socket.io.opts.query.uid].filter(Boolean));
  let roster = null, used = null;
  const auth = { Authorization: 'Bearer owner-token' };
  await until(async () => {
    for(const id of [...new Set(ids.concat([ROOM]))]){
      const r = await request(port, 'GET', `/api/admin/cricket/match/${encodeURIComponent(id)}/balls`, null, auth);
      if(r.status === 200 && r.json && r.json.balls && r.json.balls.length && (r.json.roster || []).includes('Xavier Dsouza')){ roster = r.json.roster; used = id; return true; }
      if(r.status === 200 && r.json && r.json.balls && r.json.balls.length){ roster = r.json.roster; used = id; }
    }
    return false;
  }, 12000, 500);
  ok('Correct Batsman / Bowler / Merge Players list Xavier Dsouza (squad only, no delivery yet)', !!(roster && roster.includes('Xavier Dsouza')), { used, roster });
  ok('…and Zaid Khan and Yash Batra, each once', !!roster && roster.filter(n => n === 'Zaid Khan').length === 1 && roster.filter(n => n === 'Yash Batra').length === 1, roster);
  const other = await request(port, 'GET', `/api/admin/cricket/match/NO-SUCH-MATCH/balls`, null, auth);
  ok('T12 another match\'s list has none of this match\'s players', other.status === 200 && !(other.json.roster || []).some(n => /Xavier|Zaid|Yash/.test(n)), other.json);
  const refused = await request(port, 'GET', `/api/admin/cricket/match/${encodeURIComponent(used || ROOM)}/balls`, null, { Authorization: 'Bearer nobody' });
  ok('…the list is owner-only (401/403 without the owner\'s sign-in)', refused.status === 401 || refused.status === 403, refused.status);

  // ───────────────── T9: a second panel on the same match ─────────────────
  console.log('\n— T9. the panel itself on a second device (a phone), same match');
  const mctx = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
  await mctx.route('**/*', (r) => { const u = r.request().url(); if(u.startsWith('http://127.0.0.1:')) return r.continue(); if(/fonts\.(googleapis|gstatic)\.com/.test(u)) return r.fulfill({ status: 200, contentType: 'text/css', body: '' }); return r.fulfill({ status: 200, contentType: 'application/javascript', body: /firebase-app-compat/.test(u) ? 'window.firebase={initializeApp(){return{}},auth(){return{currentUser:null,onAuthStateChanged(cb){setTimeout(()=>cb(null),0);return()=>{}},signOut(){return Promise.resolve()}}}};' : '' }); });
  const M = await mctx.newPage();
  M.on('dialog', d => d.accept());
  const merr = [];
  M.on('pageerror', e => merr.push(e.message));
  await M.goto(`${base}/${PANEL}?uid=${F.USERS.work.uid}`);
  await M.waitForFunction(() => typeof state !== 'undefined' && typeof socket !== 'undefined' && document.getElementById('connect-btn'), null, { timeout: 20000 });
  await M.evaluate((r) => { document.getElementById('match-id').value = r; document.getElementById('connect-btn').click(); }, ROOM);
  const lLen = await L.evaluate(() => state.ballLog.length);
  const synced = await until(() => M.evaluate((n) => state.ballLog.length === n && rosterPlayers('B').some(p => p.name === 'Zaid Khan'), lLen), 12000);
  ok('the second device has the match: every ball, and Zaid Khan in the squad', !!synced);
  const tW = Date.now();
  await addOn(M, 'B', 'Wasim Raja');
  const wOnL = await until(() => L.evaluate(() => rosterPlayers('B').some(p => p.name === 'Wasim Raja')), 6000, 20);
  const dtW = Date.now() - tW;
  ok(`added on the second device: in the laptop's state (${dtW} ms)`, !!wOnL && dtW < 3000, dtW);
  const wRow = await until(() => L.evaluate(() => [...document.querySelectorAll('#squadB-list .squad-player-row input[type=text]')].some(i => i.value === 'Wasim Raja')), 4000);
  ok('…and on the laptop\'s Team Squads card, without a refresh', !!wRow);
  const wPick = await L.evaluate(() => fielderDropdownItems().some(i => /^Wasim Raja/.test(i.label)) && eligibleBowlersForNext('B').some(p => p.name === 'Wasim Raja'));
  ok('…and in the laptop\'s fielder and bowler lists', wPick);
  // the second device scores a ball (the squads unchanged): the laptop takes
  // its state — and a tick made on a row the laptop drew before that is kept
  await M.evaluate(() => recordBall('0'));
  const lAfter = await until(() => L.evaluate((n) => state.ballLog.length > n, lLen), 6000);
  ok('the ball scored on the second device is on the laptop', !!lAfter);
  await L.evaluate(() => { const row = document.querySelector('#squadB-list .squad-player-row[data-id="b10"]'); row.querySelector('input[type=checkbox]').click(); });
  const uL = await L.evaluate(() => rosterPlayers('B').find(p => p.id === 'b10').isXI);
  const uM = await until(() => M.evaluate(() => rosterPlayers('B').find(p => p.id === 'b10').isXI === false), 6000);
  ok('Uday unticked on the laptop after that update: kept on the laptop and on the second device', uL === false && !!uM, { laptop: uL, second: !!uM });
  await L.evaluate(() => { const row = document.querySelector('#squadB-list .squad-player-row[data-id="b10"]'); row.querySelector('input[type=checkbox]').click(); });
  const uBack = await until(() => M.evaluate(() => rosterPlayers('B').find(p => p.id === 'b10').isXI === true), 6000);
  ok('…ticked again: back in the XI on both', !!uBack);
  const mRow = await until(() => M.evaluate(() => [...document.querySelectorAll('#squadA-list .squad-player-row input[type=text]')].some(i => i.value === 'Yash Batra')), 4000);
  ok('the second device\'s Team Squads has the laptop\'s Yash Batra', !!mRow);

  ok('no overlay errors', !oerr.length, oerr);
  ok('no errors on the laptop or the phone', !R.errors.length, R.errors);
  ok('no errors on the second device', !merr.length, merr);
  await browser.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
