// Retired Hurt pressed by mistake — the REAL cricket-scorecard.html (jsdom).
// On a finished match the owner sees:
//   • "Pressed by mistake? Join into one line" on a retired-hurt line whose
//     batter has another line in the same innings;
//   • "Pressed by mistake? Remove this note" on a batter's only line when it
//     says "(retired hurt, returned)".
// Confirming sends the fix to the server and the card reloads. Nobody else
// sees the buttons; a real retired hurt (one line) gets none either.
// (Names made up.)
//
//   node test/cricket/join-retired-hurt-ui-test.js
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const TWICE = 'Asha Rao', NOTE = 'Meera Iyer';
const ROWS = () => [
  { name: 'Kavya Shah', runs: 24, balls: 56, fours: 4, sixes: 0, out: true, howOut: 'c †Wicket Keeper b Bowler One', inningsNo: 1 },
  { name: NOTE, runs: 14, balls: 58, fours: 0, sixes: 0, out: true, howOut: 'retired out', retiredHurtCount: 1, inningsNo: 1 },
  { name: TWICE, runs: 2, balls: 12, fours: 0, sixes: 0, out: false, retiredHurt: true, retiredHurtCount: 1, howOut: 'retired hurt', inningsNo: 1 },
  { name: TWICE, runs: 8, balls: 18, fours: 1, sixes: 0, out: true, howOut: 'b Bowler Two', inningsNo: 1 },
  { name: 'Neha Patil', runs: 8, balls: 9, fours: 1, sixes: 0, out: true, howOut: 'b Bowler Three', inningsNo: 1 },
  { name: 'Riya Hurt', runs: 5, balls: 7, fours: 1, sixes: 0, out: false, retiredHurt: true, retiredHurtCount: 1, howOut: 'retired hurt', inningsNo: 1 }
];
const record = (rows, extra) => Object.assign({
  matchId: 'M1', roomId: 'R1', teamA: { name: 'Team A', short: 'TA' }, teamB: { name: 'Team B', short: 'TB' },
  battingCard: { A: rows, B: [] }, bowlingCard: { A: [], B: [{ name: 'Bowler Two', overs: 4, balls: 0, maidens: 0, runs: 20, wickets: 1, inningsNo: 1 }] },
  scoreA: { runs: 61, wickets: 4, overs: '20.0' }, scoreB: { runs: 62, wickets: 0, overs: '10.0' },
  inningsArchive: [{ no: 1, team: 'A', runs: 61, wickets: 4, overs: '20.0' }, { no: 2, team: 'B', runs: 62, wickets: 0, overs: '10.0' }],
  winningTeam: 'B', liveSyncedAt: 1
}, extra || {});

function boot(){
  let html = fs.readFileSync(path.join(__dirname, '..', '..', 'cricket-scorecard.html'), 'utf8');
  html = html.replace(/<script[^>]*\bsrc=[^>]*><\/script>/g, '');
  const vc = new VirtualConsole(); const errors = [];
  vc.on('jsdomError', e => errors.push(e.message));
  const calls = [];
  const state = { rec: record(ROWS()) };
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://example.test/cricket-scorecard?history=1&match=M1', virtualConsole: vc,
    beforeParse(w){
      w.firebase = { initializeApp(){}, auth: () => ({ currentUser: null, onAuthStateChanged(cb){ setTimeout(() => cb(null), 30); } }) };
      w.firebase.auth.GoogleAuthProvider = function(){};
      w.io = () => ({ on(){}, emit(){}, connected: false, disconnect(){}, removeAllListeners(){} });
      w.matchMedia = () => ({ matches: false, addListener(){}, removeListener(){}, addEventListener(){}, removeEventListener(){} });
      w.IntersectionObserver = class { observe(){} unobserve(){} disconnect(){} };
      w.ResizeObserver = class { observe(){} unobserve(){} disconnect(){} };
      w.HTMLMediaElement.prototype.load = () => {}; w.HTMLMediaElement.prototype.pause = () => {};
      w.confirm = () => true; w.alert = () => {};
      w.fetch = (url, opts) => {
        url = String(url);
        let body = null; try { body = opts && opts.body ? JSON.parse(opts.body) : null; } catch(e) {}
        calls.push({ url, method: (opts && opts.method) || 'GET', body });
        const json = (o, status) => Promise.resolve({ ok: (status || 200) < 400, status: status || 200, json: () => Promise.resolve(o) });
        if(/\/api\/public\/match\/M1$/.test(url)) return json({ success: true, match: JSON.parse(JSON.stringify(state.rec)) });
        if(/\/join-retired-hurt$/.test(url)){
          // the server's answer: one line now (the reload then reads it)
          const rows = state.rec.battingCard.A.filter(r => !(r.name === TWICE && r.retiredHurt));
          const a = rows.find(r => r.name === TWICE); Object.assign(a, { runs: 10, balls: 30 });
          state.rec = record(rows, { liveSyncedAt: (state.rec.liveSyncedAt || 1) + 1 });
          return json({ success: true, row: a, roomUpdated: true });
        }
        if(/\/clear-retired-hurt-note$/.test(url)){
          const rows = state.rec.battingCard.A.map(r => r.name === NOTE ? Object.assign({}, r, { retiredHurtCount: 0 }) : r);
          state.rec = record(rows, { liveSyncedAt: (state.rec.liveSyncedAt || 1) + 1 });
          return json({ success: true, row: rows.find(r => r.name === NOTE), roomUpdated: true });
        }
        if(/\/balls$/.test(url)) return json({ success: true, roster: [], balls: [] });
        if(/\/api\/clips\//.test(url)) return json({ success: true, clips: [] });
        return json({ success: false });
      };
    }
  });
  dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
  return { w: dom.window, E: (c) => dom.window.eval(c), calls, errors, state };
}
const rows = (P) => [...P.w.document.querySelectorAll('#batting-table-body tr')].map(tr => {
  const b = tr.querySelector('[data-rh-join]');
  return { text: tr.querySelector('td').textContent.replace(/\s+/g, ' ').trim(), btn: b ? b.dataset.rhJoin : null };
});
const until = async (fn, ms) => { const t0 = Date.now(); while(Date.now() - t0 < (ms || 3000)){ const v = fn(); if(v) return v; await sleep(25); } return null; };
const asOwner = async (P) => { P.E('isOwner = true; lastSnapshotSignature = null; loadMatchSnapshot(getMatchId())'); await until(() => rows(P).some(x => x.btn)); };
const click = (P, sel) => P.w.document.querySelector(sel).dispatchEvent(new P.w.Event('click', { bubbles: true }));
const lineOf = (P, name) => rows(P).filter(x => x.text.startsWith(name));

(async () => {
  console.log('\n=== Not the owner: no button ===');
  {
    const P = boot();
    await until(() => rows(P).length >= 6);
    const r = rows(P);
    eq('the card shows the batter twice, as saved', lineOf(P, TWICE).length, 2);
    eq('…and the other batter\'s "returned" note', /returned/.test(lineOf(P, NOTE)[0].text), true);
    eq('no button for anyone but the owner', r.some(x => x.btn), false);
  }

  console.log('\n=== The owner, on a finished match: the buttons ===');
  {
    const P = boot();
    await until(() => rows(P).length >= 6);
    await asOwner(P);
    const who = (t) => ['Kavya Shah', NOTE, TWICE, 'Neha Patil', 'Riya Hurt'].find(n => t.startsWith(n));
    eq('which line gets which button', rows(P).map(x => [who(x.text), x.btn]),
      [['Kavya Shah', null], [NOTE, 'clearNote'], [TWICE, 'join'], [TWICE, null], ['Neha Patil', null], ['Riya Hurt', null]]);
    eq('…the join button is on her retired-hurt line, not the bowled one', lineOf(P, TWICE).find(x => x.btn === 'join').text.includes('Bowler Two'), false);
  }

  console.log('\n=== The owner joins the two lines ===');
  {
    const P = boot();
    await until(() => rows(P).length >= 6);
    await asOwner(P);
    click(P, '[data-rh-join="join"]');
    const modal = P.w.document.getElementById('confirm-modal-backdrop');
    eq('it asks first', modal.classList.contains('open') && P.w.document.getElementById('confirm-modal-content').textContent.includes(`Join ${TWICE}'s two lines`), true);
    eq('nothing sent before confirming', P.calls.some(c => /join-retired-hurt/.test(c.url)), false);
    P.w.document.getElementById('confirm-save-btn').click();
    const put = await until(() => P.calls.find(c => /join-retired-hurt/.test(c.url)));
    eq('confirmed: the join is sent for that match, team, innings and batter', put && [put.method, put.url.replace(/^.*\/api\/admin/, ''), put.body], ['PUT', '/cricket/match/M1/join-retired-hurt', { team: 'A', inningsNo: 1, name: TWICE }]);
    await until(() => lineOf(P, TWICE).length === 1, 4000);
    const after = lineOf(P, TWICE);
    eq('the card reloads: her once, b Bowler Two, no button', after.length === 1 && after[0].text.includes('Bowler Two') && !after[0].btn, true);
    eq('the modal closed', modal.classList.contains('open'), false);
    eq('no page errors', P.errors.filter(e => !/Not implemented|navigation/i.test(e)), []);
  }

  console.log('\n=== The owner removes the "(retired hurt, returned)" note ===');
  {
    const P = boot();
    await until(() => rows(P).length >= 6);
    await asOwner(P);
    click(P, '[data-rh-join="clearNote"]');
    const modal = P.w.document.getElementById('confirm-modal-backdrop');
    eq('it asks first', modal.classList.contains('open') && P.w.document.getElementById('confirm-modal-content').textContent.includes(`Remove the "retired hurt" note from ${NOTE}'s line`), true);
    eq('nothing sent before confirming', P.calls.some(c => /clear-retired-hurt-note/.test(c.url)), false);
    P.w.document.getElementById('confirm-save-btn').click();
    const put = await until(() => P.calls.find(c => /clear-retired-hurt-note/.test(c.url)));
    eq('confirmed: sent for that match, team, innings and batter', put && [put.method, put.url.replace(/^.*\/api\/admin/, ''), put.body], ['PUT', '/cricket/match/M1/clear-retired-hurt-note', { team: 'A', inningsNo: 1, name: NOTE }]);
    await until(() => !/returned/.test((lineOf(P, NOTE)[0] || {}).text || 'returned'), 4000);
    const m = lineOf(P, NOTE);
    eq('the card reloads: still one line, retired out, no note, no button', m.length === 1 && /retired out/.test(m[0].text) && !/returned|retired hurt/.test(m[0].text) && !m[0].btn, true);
    eq('the twice-listed batter is untouched (still two lines)', lineOf(P, TWICE).length, 2);
    eq('no page errors', P.errors.filter(e => !/Not implemented|navigation/i.test(e)), []);
  }

  console.log('\n=== A match without a result: no button ===');
  {
    const P = boot();
    P.state.rec = record(ROWS(), { winningTeam: null, matchResultText: '' });
    await until(() => rows(P).length >= 6);
    P.E('isOwner = true; lastSnapshotSignature = null; loadMatchSnapshot(getMatchId())');
    await sleep(500);
    eq('(the card is shown)', lineOf(P, TWICE).length, 2);
    eq('the owner sees no button until the match has a result', rows(P).some(x => x.btn), false);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
