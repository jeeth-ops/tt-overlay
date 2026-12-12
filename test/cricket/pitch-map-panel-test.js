// 🎯 BOWLER TYPE & PITCH MAP in the panels — the Match Setup switch (off by
// default, this match only, independent of the wagon wheel), the card under
// the bowler card, a mark kept on its own delivery and sent by its id, a
// bowler's type kept on the player, the match report's pitch map pages (on:
// the saved types of every bowler of the match, one lookup for any never
// asked about; off: none, nothing asked), what a paired phone is shown and
// the marks it sends (by the ball's id: a ball no longer one of the last few,
// or a spot off the pitch, refused), and the scoring never touched.
// Both panels, each on its own.
//
//   node test/cricket/pitch-map-panel-test.js            (both panels)
//   node test/cricket/pitch-map-panel-test.js panel3     (Stream Engine only)
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function boot(file, opts){
  opts = opts || {};
  let html = fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
  html = html.replace(/<script[^>]*\bsrc=[^>]*><\/script>/g, '');
  const vc = new VirtualConsole();
  const errors = [];
  vc.on('jsdomError', e => errors.push(e.message));
  vc.on('error', e => errors.push(String(e && e.message || e)));
  const emits = [], calls = [];
  const server = { profiles: {}, ack: { ok: true }, online: true };
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    url: opts.url || 'https://example.test/cricket-panel?room=PM&uid=owner-uid-1',
    beforeParse(w){
      w.io = () => ({ on(){}, emit(ev, payload, ack){ emits.push({ ev, payload }); if(typeof ack === 'function') ack(ev === 'setBallPitch' ? server.ack : { ok: true }); }, get connected(){ return server.online; }, disconnect(){}, io: { on(){} } });
      w.fetch = (url, init) => {
        const u = String(url), body = init && init.body ? JSON.parse(init.body) : null;
        calls.push({ url: u, body });
        const reply = (status, d) => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(d) });
        if(/\/api\/players\/bowling\/lookup/.test(u)) return reply(200, { success: true, players: body.players.map(p => ({ id: p.id, name: p.name, playerId: p.id || null, profile: server.profiles[p.id] || server.profiles['n:' + p.name] || null })) });
        if(/\/api\/players\/bowling(\?|$)/.test(u)) { body.players.forEach(p => { server.profiles[p.id || 'n:' + p.name] = p.profile; }); return reply(200, { success: true, players: body.players.map(p => ({ ok: true, playerId: p.id || 'new-id' })) }); }
        return reply(404, { success: false });
      };
      w.firebase = { initializeApp(){}, auth: () => ({ currentUser: null, onAuthStateChanged(){}, signInWithPopup(){}, signOut(){} }), firestore: () => ({}) };
      w.firebase.auth.GoogleAuthProvider = function(){};
      w.alert = () => {}; w.confirm = () => true;
      w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener(){}, removeListener(){}, addEventListener(){}, removeEventListener(){} }));
      Object.defineProperty(w.navigator, 'mediaDevices', { value: { enumerateDevices: () => Promise.resolve([]), getUserMedia: () => Promise.reject(new Error('no camera')) } });
      w.HTMLMediaElement.prototype.play = () => Promise.resolve();
      w.HTMLMediaElement.prototype.pause = () => {};
      w.AbortSignal.timeout = w.AbortSignal.timeout || (() => undefined);
      w.IntersectionObserver = w.IntersectionObserver || class { observe(){} unobserve(){} disconnect(){} };
      w.ResizeObserver = w.ResizeObserver || class { observe(){} unobserve(){} disconnect(){} };
      w.scrollTo = () => {};
    }
  });
  const w = dom.window;
  return { w, errors, emits, calls, server, E: (c) => w.eval(c), $: (s) => w.document.querySelector(s), J: (x) => JSON.parse(w.eval(`JSON.stringify(${x})`)),
    text: (s) => { const el = w.document.querySelector(s); return el ? el.textContent.replace(/\s+/g, ' ').trim() : null; } };
}
const click = (P, sel) => { const el = typeof sel === 'string' ? P.$(sel) : sel; if(!el) throw new Error('no element ' + sel); el.dispatchEvent(new P.w.Event('click', { bubbles: true })); };
const key = (P, k) => P.w.document.body.dispatchEvent(new P.w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const change = (P, sel, checked) => { const el = P.$(sel); el.checked = checked; el.dispatchEvent(new P.w.Event('change', { bubbles: true })); };

const BAT = ['Ishaan Verma', 'Nikhil Rao', 'Pranav Joshi', 'Tarun Bedi', 'Omkar Pillai', 'Yash Kulkarni', 'Rehan Qureshi', 'Siddharth Nair', 'Aditya Menon', 'Farhan Ali', 'Gautam Iyer'];
const BOWL = [['Arjun Mehra', 'b0'], ['Kabir Sethi', 'b1'], ['Dev Malhotra', 'b2'], ['Rohan Bhatia', 'b3'], ['Vikram Chauhan', 'b4'], ['Manav Kapoor', 'b5'], ['Neel Desai', 'b6'], ['Samar Gill', 'b7'], ['Uday Saxena', 'b8'], ['Harsh Vora', 'b9'], ['Laksh Tandon', 'b10']];
function setup(P, extra){
  P.E(`
    if(typeof closeWagonWheel === 'function') closeWagonWheel();
    if(typeof pmapUIRef !== 'undefined' && pmapUIRef){ pmapUIRef.closeSheet(); }
    state = mergeWithDefaults(null);
    state.format = 'T20'; state.battingTeam = 'A';
    document.getElementById('match-id').value = 'PM';
    state.teamA.name = 'Riverside Rangers'; state.teamA.short = 'RR';
    state.teamB.name = 'Hilltop Hawks'; state.teamB.short = 'HH';
    state.teamA.players = ${JSON.stringify(BAT)}.map((n, i) => ({ id: 'a' + i, name: n, isXI: true }));
    state.teamB.players = ${JSON.stringify(BOWL)}.map(([n, id]) => ({ id, name: n, isXI: true }));
    state.striker    = { name:'Ishaan Verma', id:'a0', runs:0, balls:0, fours:0, sixes:0 };
    state.nonStriker = { name:'Nikhil Rao', id:'a1', runs:0, balls:0, fours:0, sixes:0 };
    state.bowler = { name:'Arjun Mehra', id:'b0', overs:0, balls:0, maidens:0, runs:0, wickets:0, runsThisOver:0, wicketsThisOver:0 };
    ${extra || ''}
    history = []; ballOutbox = [];
    try{ ['cricket-ball-shot-queue', 'cricket-ball-pitch-queue', 'cricket-ball-pitch-marks'].forEach(k => localStorage.removeItem(k)); }catch(e){}
    renderPanel();
  `);
  P.emits.length = 0;
}
const cardShown = (P) => { const c = P.$('#card-pitch'); return !!(c && !c.hidden); };
const lastBall = (P) => P.J('state.ballLog[state.ballLog.length - 1]');
const pitchEmits = (P) => P.emits.filter(e => e.ev === 'setBallPitch');
const scoreNow = (P) => P.J('[state.score.runs, state.score.wickets, state.score.overs, state.score.balls, state.striker.name, state.bowler.name, state.bowler.runs, state.bowler.wickets, state.ballLog.length]');

async function panelSuite(file, label){
  console.log(`\n######## ${label} — ${file} ########`);
  const P = boot(file);
  await sleep(80);
  const L = s => `${label}: ${s}`;
  setup(P);
  await sleep(10);

  /* ---------- the switch ---------- */
  const row = P.$('#ms-pm-row');
  eq(L('Match Setup has the switch, right under the wagon wheel\'s'), [!!row, row && row.previousElementSibling && row.previousElementSibling.id, !!P.$('#ms-pitchmap')], [true, 'ms-ww-row', true]);
  eq(L('the same switch markup as the wagon wheel\'s'), [row.className, !!row.querySelector('label.switch input[type=checkbox] + .slider')], ['ms-toggle', true]);
  eq(L('off by default — a new match and every older one (no setting saved)'), [P.J('pmapOn()'), P.$('#ms-pitchmap').checked, P.J('state.pitchMapOn === undefined')], [false, false, true]);
  eq(L('off: no card on the page at all, nothing asked of the server'), [cardShown(P), P.calls.filter(c => /bowling/.test(c.url)).length], [false, 0]);

  // scoring with it off: exactly as before
  P.E(`recordBall('1')`); P.E(`if(typeof closeWagonWheel === 'function') closeWagonWheel()`); P.E(`recordBall('0')`); await sleep(10);
  eq(L('off: balls are scored as always, nothing marked, nothing sent'), [P.J('state.score.runs'), P.J('state.ballLog.every(e => !("pitch" in e))'), pitchEmits(P).length, cardShown(P)], [1, true, 0, false]);

  /* ---------- on ---------- */
  setup(P);
  change(P, '#ms-pitchmap', true);
  await sleep(30);
  eq(L('on: kept in this match\'s state (synced and saved with it)'), [P.J('state.pitchMapOn'), P.J('JSON.parse(localStorage.getItem("cricket-panel-state") || "{}").pitchMapOn'), P.emits.some(e => e.payload && e.payload.pitchMapOn === true)], [true, true, true]);
  eq(L('on: the wagon wheel is not touched'), P.J('wwOn()'), true);
  eq(L('on: the card shows, right after the bowler card'), [cardShown(P), P.$('#card-pitch') && P.$('#card-pitch').previousElementSibling && P.$('#card-pitch').previousElementSibling.id], [true, 'card-bowler']);
  eq(L('the card names the bowler'), /Arjun Mehra/.test(P.text('#pmap-hero')), true);
  const look = P.calls.filter(c => /bowling\/lookup/.test(c.url));
  eq(L('turning it on asks the server once for the bowling side\'s types (one call, with this account)'), [look.length >= 1, look.length <= 2, look.every(c => /uid=owner-uid-1/.test(c.url))], [true, true, true]);
  const names = [].concat(...look.map(c => c.body.players.map(p => p.name)));
  eq(L('… the bowler and the fielding XI, each once'), [names.includes('Arjun Mehra'), names.includes('Laksh Tandon'), names.includes('Ishaan Verma'), new Set(names).size === names.length], [true, true, false, true]);

  /* ---------- a mark ---------- */
  P.E(`recordBall('4')`); P.E(`if(typeof closeWagonWheel === 'function') closeWagonWheel()`);
  await sleep(20);
  const before = scoreNow(P);
  const b4 = lastBall(P);
  P.E(`pmapSavePitch(state.ballLog[state.ballLog.length - 1], { x: -0.3, y: 7, hand: 'R', k: 'pace' })`);
  await sleep(20);
  const marked = lastBall(P);
  eq(L('a mark is kept on that delivery, classified'), [marked.deliveryId === b4.deliveryId, marked.pitch && marked.pitch.line, marked.pitch && marked.pitch.length], [true, 'outoff', 'good']);
  eq(L('… the score, strike, bowler and ball count are exactly what they were'), scoreNow(P), before);
  let sent = pitchEmits(P).slice(-1)[0];
  eq(L('… sent to the server by that delivery\'s id (setBallPitch)'), [!!sent, sent && sent.payload.ballUid === b4.deliveryId, sent && sent.payload.matchId, sent && sent.payload.pitch.line], [true, true, 'PM', 'outoff']);
  eq(L('… and nothing waits on this laptop once the server has it'), P.J(`JSON.parse(localStorage.getItem('cricket-ball-pitch-queue') || '[]').length`), 0);
  eq(L('the card shows the mark as saved'), /✓ saved/.test(P.text('#pmap-cap-read')), true);

  // offline: kept, then sent
  P.server.online = false;
  P.E(`recordBall('0')`); await sleep(10);
  P.E(`pmapSavePitch(state.ballLog[state.ballLog.length - 1], { x: 0.02, y: 1.2, hand: 'R', k: 'pace' })`);
  await sleep(10);
  eq(L('offline: the mark is kept on the ball and in the queue (a reload keeps it)'), [lastBall(P).pitch.length, P.J(`JSON.parse(localStorage.getItem('cricket-ball-pitch-queue') || '[]').length`)], ['yorker', 1]);
  P.server.online = true;
  P.E(`pmapFlush()`); await sleep(10);
  eq(L('back online: sent, and the queue is empty'), [pitchEmits(P).slice(-1)[0].payload.pitch.length, P.J(`JSON.parse(localStorage.getItem('cricket-ball-pitch-queue') || '[]').length`)], ['yorker', 0]);

  // the ball not yet sent itself: its mark goes with it
  P.E(`ballOutbox = [{ uid: state.ballLog[state.ballLog.length - 1].deliveryId, payload: { matchId: 'PM', kind: '0' }, queuedAt: Date.now(), sentAt: 0 }]`);
  P.E(`pmapSavePitch(state.ballLog[state.ballLog.length - 1], { x: 0.02, y: 9, hand: 'R', k: 'pace' })`);
  eq(L('a ball still in the outbox carries its mark with it'), P.J('ballOutbox[0].payload.pitch.length'), 'back');
  P.E('ballOutbox = []');

  // clear
  P.E(`pmapSavePitch(state.ballLog[state.ballLog.length - 1], null)`); await sleep(10);
  sent = pitchEmits(P).slice(-1)[0];
  eq(L('Clear takes the mark off the ball and off the server'), [lastBall(P).pitch === undefined, sent.payload.pitch], [true, null]);

  // full toss button on the card
  click(P, '#card-pitch [data-pmap-ft]'); await sleep(10);
  eq(L('Full toss (card button): its own class, no line'), [lastBall(P).pitch.ft, lastBall(P).pitch.length, lastBall(P).pitch.line], [true, 'fulltoss', null]);

  /* ---------- wides / no-balls: never the wrong ball ---------- */
  setup(P, 'state.pitchMapOn = true;');
  P.E(`recordBall('Wd')`); await sleep(10);
  const wd = lastBall(P);
  P.E(`pmapSavePitch(state.ballLog[state.ballLog.length - 1], { x: -1.1, y: 6, hand: 'R', k: 'pace' })`); // a right-hander's off side is the bowler's left (−x)
  P.E(`recordBall('1')`); P.E(`if(typeof closeWagonWheel === 'function') closeWagonWheel()`); await sleep(10);
  eq(L('a wide keeps its own mark; the ball bowled again starts unmarked'), [P.J(`state.ballLog.find(e => e.deliveryId === '${wd.deliveryId}').pitch.line`), lastBall(P).pitch === undefined, lastBall(P).deliveryId !== wd.deliveryId], ['wideoff', true, true]);

  /* ---------- undo ---------- */
  setup(P, 'state.pitchMapOn = true;');
  P.E(`recordBall('2')`); P.E(`if(typeof closeWagonWheel === 'function') closeWagonWheel()`);
  P.E(`recordBall('1')`); P.E(`if(typeof closeWagonWheel === 'function') closeWagonWheel()`);
  await sleep(10);
  const first = P.J('state.ballLog[0].deliveryId');
  P.E(`pmapSavePitch(state.ballLog[0], { x: 0, y: 7.5, hand: 'R', k: 'pace' })`);
  await sleep(10);
  click(P, '#undo-btn');
  await sleep(60);
  eq(L('Undo of the next ball: the earlier ball keeps the mark made after it was bowled'), [P.J('state.ballLog.length'), P.J('state.ballLog[0].deliveryId') === first, P.J('state.ballLog[0].pitch && state.ballLog[0].pitch.length')], [1, true, 'good']);
  click(P, '#undo-btn');
  await sleep(60);
  eq(L('Undo of the marked ball itself: it is gone, mark and all'), [P.J('state.ballLog.length'), P.J('JSON.stringify(state).includes("7.5")')], [0, false]);

  /* ---------- off again: nothing lost ---------- */
  setup(P, 'state.pitchMapOn = true;');
  P.E(`recordBall('3')`); P.E(`if(typeof closeWagonWheel === 'function') closeWagonWheel()`); await sleep(10);
  P.E(`pmapSavePitch(state.ballLog[state.ballLog.length - 1], { x: 0.1, y: 11, hand: 'R', k: 'pace' })`); await sleep(10);
  P.E('renderMatchSetup()');
  change(P, '#ms-pitchmap', false); await sleep(20);
  eq(L('off again: the card hides, the mark stays on the ball'), [cardShown(P), P.J('state.pitchMapOn'), lastBall(P).pitch.length], [false, false, 'short']);
  const sentBefore = pitchEmits(P).length;
  P.E(`recordBall('2')`); P.E(`if(typeof closeWagonWheel === 'function') closeWagonWheel()`); await sleep(10);
  eq(L('off: scoring carries on, nothing asked, nothing sent'), [P.J('state.score.runs'), pitchEmits(P).length - sentBefore, cardShown(P)], [5, 0, false]);
  change(P, '#ms-pitchmap', true); await sleep(20);
  eq(L('back on: the same marks show again'), [cardShown(P), P.J('state.ballLog.filter(e => e.pitch).length')], [true, 1]);

  /* ---------- the four combinations ---------- */
  const combo = async (ww, pm) => {
    setup(P, `state.wagonWheelOn = ${ww}; state.pitchMapOn = ${pm};`);
    await sleep(10);
    P.E(`recordBall('2')`); await sleep(10);
    const wheel = P.$('#ww-overlay').classList.contains('show');
    P.E(`if(typeof closeWagonWheel === 'function') closeWagonWheel()`);
    P.E(`recordBall('Wd')`); P.E(`recordBall('Nb', { runsOffBat: 1 })`); P.E(`if(typeof closeWagonWheel === 'function') closeWagonWheel()`);
    P.E(`recordBall('W', { dismissalType: 'Bowled' })`); await sleep(20);
    return [wheel, cardShown(P), P.J('[state.score.runs, state.score.wickets, state.score.balls, state.ballLog.length]')];
  };
  const c11 = await combo(true, true), c10 = await combo(true, false), c01 = await combo(false, true), c00 = await combo(false, false);
  eq(L('wagon wheel ON × pitch map ON'), c11.slice(0, 2), [true, true]);
  eq(L('wagon wheel ON × pitch map OFF'), c10.slice(0, 2), [true, false]);
  eq(L('wagon wheel OFF × pitch map ON'), c01.slice(0, 2), [false, true]);
  eq(L('wagon wheel OFF × pitch map OFF'), c00.slice(0, 2), [false, false]);
  eq(L('… the same score in all four'), [c11[2], c10[2], c01[2]].every(s => JSON.stringify(s) === JSON.stringify(c00[2])), true);

  /* ---------- keys ---------- */
  setup(P, 'state.pitchMapOn = true;');
  await sleep(10);
  key(P, '1'); await sleep(10); P.E(`if(typeof closeWagonWheel === 'function') closeWagonWheel()`);
  eq(L('with the card showing, the scoring keys still score'), P.J('state.score.runs'), 1);
  click(P, '#card-pitch [data-pmap-open]'); await sleep(10);
  eq(L('the full pitch map opens'), !!(P.$('#pmap-overlay') && P.$('#pmap-overlay').classList.contains('show')), true);
  key(P, '4'); await sleep(10);
  eq(L('… and while it is open a key never scores by accident'), P.J('state.score.runs'), 1);
  key(P, 'Escape'); await sleep(10);
  eq(L('Esc closes it'), P.$('#pmap-overlay').classList.contains('show'), false);
  key(P, '4'); await sleep(10); P.E(`if(typeof closeWagonWheel === 'function') closeWagonWheel()`);
  eq(L('… and the keys score again'), P.J('state.score.runs'), 5);

  /* ---------- the bowler's type ---------- */
  setup(P, 'state.pitchMapOn = true;');
  await sleep(20);
  const btn = P.$('#pmap-hero [data-pmap-prof]');
  eq(L('no type yet: the card says "Not set up" and offers "＋ Set up bowler" (never asked ball by ball)'), [!!btn, btn && /Set up bowler/.test(btn.textContent), /Not set up/.test(P.text('#pmap-hero')), !!P.$('.pmap-prof-ov.show, #pmap-prof.show')], [true, true, true, false]);
  click(P, btn); await sleep(10);
  const ed = P.$('#pmap-prof');
  eq(L('the editor opens for that bowler'), [!!ed, ed && ed.classList.contains('show'), ed && /Arjun Mehra/.test(ed.textContent)], [true, true, true]);
  click(P, ed.querySelector('[data-arm="R"]'));
  click(P, ed.querySelector('[data-type="fastmed"]'));
  click(P, ed.querySelector('[data-var="yorker"]'));
  click(P, ed.querySelector('[data-pmap-save]'));
  await sleep(30);
  const saved = P.calls.filter(c => /\/api\/players\/bowling\?/.test(c.url)).slice(-1)[0];
  eq(L('saved on the player (by id, with this account)'), [!!saved, saved && saved.body.players[0].id, saved && saved.body.players[0].profile.type, saved && /uid=owner-uid-1/.test(saved.url)], [true, 'b0', 'fastmed', true]);
  eq(L('the card shows it, marked complete'), [/Right-arm fast medium/.test(P.text('#pmap-hero')), /Profile saved/.test(P.text('#pmap-hero')), /Edit/.test(P.text('#pmap-hero [data-pmap-prof]'))], [true, true, true]);
  eq(L('no scoring change from any of it'), P.J('[state.score.runs, state.ballLog.length]'), [0, 0]);

  /* ---------- the match report ---------- */
  key(P, '1'); await sleep(10); P.E(`if(typeof closeWagonWheel === 'function') closeWagonWheel()`);
  // an earlier spell by a bowler this laptop never asked the server about (scored on another laptop)
  P.server.profiles.h7 = { arm: 'L', type: 'legspin', variations: ['googly'] };
  P.E(`state.ballLog.unshift({ innings: 1, battingTeam: 'A', over: '0.1', ballType: '0', runs: 0, striker: 'Ishaan Verma', bowler: 'Old Spinner', bowlerId: 'h7', deliveryId: 'old-1', bowlerFacts: { legal: true, runs: 0 } })`);
  P.E(`
    window.__pdf = []; window.ExcelJS = undefined;
    window.jspdf = { jsPDF: function(){} };
    MatchReport.buildPdf = (J, m) => { window.__pdf.push({ on: m.pitch && m.pitch.on, looked: window.__looked() }); return { output: () => new Blob(['%PDF']) }; };
    mrSaveBlob = () => {};
  `);
  const lookups = () => P.calls.filter(c => /bowling\/lookup/.test(c.url));
  P.w.__looked = () => lookups().length;
  const before0 = lookups().length;
  await P.w.eval(`mrExport(['pdf'])`);
  const ask = lookups().slice(before0);
  eq(L('report, switch on: first one lookup, only for the bowler never asked about'), [ask.length, ask[0] && ask[0].body.players.map(p => p.id), P.J('window.__pdf.length'), P.J('window.__pdf[0].looked') === before0 + 1], [1, ['h7'], 1, true]);
  eq(L('… then the PDF is built with the pitch map pages on'), P.J('window.__pdf[0].on'), true);
  const rep = P.J('mrSnapshot().pitchMap');
  eq(L('… each bowler of the match with their saved type (both spells)'), [rep && rep.on, rep && rep.profiles.map(p => [p.name, p.profile.arm, p.profile.type]).sort()],
    [true, [['Arjun Mehra', 'R', 'fastmed'], ['Old Spinner', 'L', 'lawrist']]]);
  await P.w.eval(`mrExport(['pdf'])`);
  eq(L('… a second report asks the server nothing more'), [lookups().length - before0, P.J('window.__pdf.length')], [1, 2]);
  P.E(`pmapSetOn(false)`); await sleep(20);
  await P.w.eval(`mrExport(['pdf'])`);
  eq(L('report, switch off: no pitch map pages, nothing asked'), [P.J('mrSnapshot().pitchMap'), P.J('window.__pdf[2].on'), lookups().length - before0], [null, false, 1]);
  eq(L('… and the scoring is what it was'), P.J('[state.score.runs, state.ballLog.length]'), [1, 2]);

  /* ---------- the phone remote (what cricket-remote-host.js passes on) ---------- */
  const lastId = P.J('state.ballLog[state.ballLog.length - 1].deliveryId');
  const mark = (o) => P.J(`pmapRemoteMark(${JSON.stringify(o)})`);
  eq(L('phone: nothing to show while off, a mark refused (nothing saved)'), [P.J('pmapRemoteView()'), mark({ id: lastId, x: 0, y: 7 }).error, lastBall(P).pitch === undefined], [null, 'disabled', true]);
  P.E(`pmapSetOn(true)`); await sleep(20);
  const pv = P.J('pmapRemoteView()');
  eq(L('phone: on — the last balls by their delivery ids, the newest last, nothing marked yet'), [pv && pv.v, pv && pv.balls[pv.balls.length - 1].id === lastId, pv && pv.balls.every(b => b.mark === null), pv && pv.scope], [1, true, true, 'this innings']);
  const n0 = pitchEmits(P).length, sc0 = scoreNow(P);
  const r1 = mark({ id: lastId, x: -0.3, y: 7, hand: 'R' });
  await sleep(20);
  eq(L('phone: a mark is saved on that ball by its id, as the card saves one (and sent to the server)'),
    [r1.ok, r1.ball.id, r1.ball.mark.text, r1.ball.mark.sub, lastBall(P).pitch.line, pitchEmits(P).length > n0 && pitchEmits(P).slice(-1)[0].payload.ballUid],
    [true, lastId, 'Good length', 'Outside off', 'outoff', lastId]);
  const r2 = mark({ id: lastId, x: 0.3, y: 7, hand: 'L' });
  eq(L('phone: drawn for the other hand, the same side of the stumps for this batter (off stays off)'), [r2.ok, lastBall(P).pitch.x, lastBall(P).pitch.line], [true, -0.3, 'outoff']);
  const r3 = mark({ id: lastId, ft: true });
  eq(L('phone: a full toss'), [r3.ok, r3.ball.mark.ft, lastBall(P).pitch.ft], [true, true, true]);
  const r4 = mark({ id: lastId, clear: true });
  eq(L('phone: cleared'), [r4.ok, r4.ball.mark, lastBall(P).pitch === undefined], [true, null, true]);
  eq(L('phone: a ball that is not one of the last balls is refused, never put on another'), [mark({ id: 'gone-ball', x: 0, y: 7 }).error, lastBall(P).pitch === undefined], ['stale', true]);
  eq(L('phone: a spot off the pitch is refused'), [mark({ id: lastId, x: 5, y: 7 }).error, mark({ id: lastId, x: 0, y: 40 }).error, mark({ id: lastId, x: 'a', y: 7 }).error, mark({ id: lastId, x: null, y: null }).error, mark({ id: lastId }).error], ['bad-request', 'bad-request', 'bad-request', 'bad-request', 'bad-request']);
  eq(L('phone: none of it changes the score'), scoreNow(P), sc0);
  P.E(`pmapSetOn(false)`); await sleep(20);

  /* ---------- a new match ---------- */
  P.E(`state.pitchMapOn = true; pushState(true)`);
  P.E(`state = mergeWithDefaults(JSON.parse(JSON.stringify(state)))`);
  eq(L('the switch survives a reload of the match'), P.J('pmapOn()'), true);
  P.E(`state = defaultState(); renderPanel(); renderMatchSetup();`); await sleep(20);
  eq(L('a different match starts off (never flips in an unrelated match)'), [P.J('pmapOn()'), P.$('#ms-pitchmap').checked, cardShown(P)], [false, false, false]);

  eq(L('no page errors'), P.errors.filter(e => !/Not implemented|getContext|scrollIntoView/.test(e)), []);
}

(async () => {
  const only = process.argv[2];
  if(!only || only === 'panel') await panelSuite('cricket-panel.html', 'CLIPPER');
  if(!only || only === 'panel3') await panelSuite('cricket-panel3.html', 'STREAM ENGINE');
  console.log(`\n================ ${pass} passed, ${fail} failed ================`);
  process.exit(fail ? 1 : 0);
})();
