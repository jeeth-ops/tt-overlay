// Retired Hurt pressed by mistake — the REAL cricket-scorecard.html (jsdom):
// on a finished match, the owner sees "Pressed by mistake? Join into one
// line" on a retired-hurt line whose batter has another line in the same
// innings; confirming sends the join to the server and the card reloads with
// one line. Nobody else sees the button; a real retired hurt (one line) gets
// none either.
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

const ROWS = () => [
  { name: 'Mugdha Ghodke', runs: 24, balls: 56, fours: 4, sixes: 0, out: true, howOut: 'c †Lavanya Shetty b Manali Dakshini', inningsNo: 1 },
  { name: 'Mysha Agwan', runs: 14, balls: 58, fours: 0, sixes: 0, out: true, howOut: 'retired out', retiredHurtCount: 1, inningsNo: 1 },
  { name: 'Avani Vengurlekar', runs: 2, balls: 12, fours: 0, sixes: 0, out: false, retiredHurt: true, retiredHurtCount: 1, howOut: 'retired hurt', inningsNo: 1 },
  { name: 'Avani Vengurlekar', runs: 8, balls: 18, fours: 1, sixes: 0, out: true, howOut: 'b Prakashika Naik', inningsNo: 1 },
  { name: 'Sara Samant', runs: 8, balls: 9, fours: 1, sixes: 0, out: true, howOut: 'b Alina Mulla', inningsNo: 1 },
  { name: 'Riya Hurt', runs: 5, balls: 7, fours: 1, sixes: 0, out: false, retiredHurt: true, retiredHurtCount: 1, howOut: 'retired hurt', inningsNo: 1 }
];
const record = (rows, extra) => Object.assign({
  matchId: 'M1', roomId: 'R1', teamA: { name: 'SSC', short: 'SSC' }, teamB: { name: 'Others', short: 'OTH' },
  battingCard: { A: rows, B: [] }, bowlingCard: { A: [], B: [{ name: 'Prakashika Naik', overs: 4, balls: 0, maidens: 0, runs: 20, wickets: 1, inningsNo: 1 }] },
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
          const rows = ROWS().filter(r => !(r.name === 'Avani Vengurlekar' && r.retiredHurt));
          const a = rows.find(r => r.name === 'Avani Vengurlekar'); Object.assign(a, { runs: 10, balls: 30 });
          state.rec = record(rows, { liveSyncedAt: 2 });
          return json({ success: true, joined: a, roomUpdated: true });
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
const rows = (P) => [...P.w.document.querySelectorAll('#batting-table-body tr')].map(tr => ({ text: tr.querySelector('td').textContent.replace(/\s+/g, ' ').trim(), btn: !!tr.querySelector('[data-rh-join]') }));
const until = async (fn, ms) => { const t0 = Date.now(); while(Date.now() - t0 < (ms || 3000)){ const v = fn(); if(v) return v; await sleep(25); } return null; };

(async () => {
  console.log('\n=== Not the owner: no button ===');
  {
    const P = boot();
    await until(() => rows(P).length >= 6);
    const r = rows(P);
    eq('the card shows Avani twice, as saved', r.filter(x => /Avani/.test(x.text)).length, 2);
    eq('no join button for anyone but the owner', r.some(x => x.btn), false);
  }

  console.log('\n=== The owner, on a finished match ===');
  {
    const P = boot();
    await until(() => rows(P).length >= 6);
    P.E('isOwner = true; lastSnapshotSignature = null; loadMatchSnapshot(getMatchId())');
    await until(() => rows(P).some(x => x.btn));
    const r = rows(P);
    const withBtn = r.filter(x => x.btn).map(x => x.text.split(' retired')[0]);
    eq('one button: on Avani\'s retired-hurt line only', withBtn.length === 1 && /^Avani Vengurlekar/.test(withBtn[0]), true);
    eq('a real retired hurt (one line, never came back) gets no button', r.find(x => /Riya Hurt/.test(x.text)).btn, false);
    eq('her other line (bowled) gets no button', r.find(x => /Avani/.test(x.text) && /Prakashika/.test(x.text)).btn, false);
    P.w.document.querySelector('[data-rh-join]').dispatchEvent(new P.w.Event('click', { bubbles: true }));
    const modal = P.w.document.getElementById('confirm-modal-backdrop');
    eq('it asks first', modal.classList.contains('open') && /Join Avani Vengurlekar's two lines/.test(P.w.document.getElementById('confirm-modal-content').textContent), true);
    eq('nothing sent before confirming', P.calls.some(c => /join-retired-hurt/.test(c.url)), false);
    P.w.document.getElementById('confirm-save-btn').click();
    const put = await until(() => P.calls.find(c => /join-retired-hurt/.test(c.url)));
    eq('confirmed: the join is sent for that match, team, innings and batter', put && [put.method, put.url.replace(/^.*\/api\/admin/, ''), put.body], ['PUT', '/cricket/match/M1/join-retired-hurt', { team: 'A', inningsNo: 1, name: 'Avani Vengurlekar' }]);
    await until(() => rows(P).filter(x => /Avani/.test(x.text)).length === 1, 4000);
    const after = rows(P).filter(x => /Avani/.test(x.text));
    eq('the card reloads: Avani once, b Prakashika Naik', after.length === 1 && /Prakashika/.test(after[0].text) && !after[0].btn, true);
    eq('the modal closed', modal.classList.contains('open'), false);
    eq('no page errors', P.errors.filter(e => !/Not implemented|navigation/i.test(e)), []);
  }

  console.log('\n=== A match without a result: no button ===');
  {
    const P = boot();
    P.state.rec = record(ROWS(), { winningTeam: null, matchResultText: '' });
    await until(() => rows(P).length >= 6);
    P.E('isOwner = true; lastSnapshotSignature = null; loadMatchSnapshot(getMatchId())');
    await sleep(500);
    eq('(the card is shown)', rows(P).filter(x => /Avani/.test(x.text)).length, 2);
    eq('the owner sees no join button until the match has a result', rows(P).some(x => x.btn), false);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
