// ✅ SQUAD SELECTION — who the Playing XI graphic shows.
//
// The bug: adding a player to a squad ticked them — every "+ Add" (and every
// Import from List, and every player added in the team editor) created the
// player with isXI: true, so a squad typed in player by player came out with
// EVERYONE selected, and the Playing XI graphic went on air with the whole
// squad unless each extra player was unticked by hand.
//
// On the REAL panel (cricket-panel.html, then cricket-panel3.html, in jsdom):
//   1. new players start unselected; the counter reads SELECTED: 0 / 4
//   2. Select all / Deselect all, and the counter with them
//   3. adding, renaming and removing a player never changes anyone else's tick
//   4. the graphic sends exactly the ticked players, in the squad's order;
//      with nobody ticked it refuses (a message, nothing sent) — never the
//      whole squad
//   5. the ticks survive a panel refresh (the saved state read back)
//   6. a player added in the team editor starts unselected too
//
//   node test/cricket/squad-selection-test.js     (npm install --no-save jsdom)
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function boot(file){
  let html = fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
  html = html.replace(/<script[^>]*\bsrc=[^>]*><\/script>/g, '');
  const vc = new VirtualConsole();
  const errors = [];
  vc.on('jsdomError', e => errors.push(e.message));
  const sent = [];
  let n = 0;
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://example.test/cricket-panel?room=SQUADSEL', virtualConsole: vc,
    beforeParse(w){
      w.io = () => ({ on(){}, emit(ev, d){ sent.push([ev, d]); }, connected: true, disconnect(){}, io: { on(){} } });
      // the server's find-or-create gives each new name its own id
      w.fetch = (url) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(/players\/resolve/.test(String(url)) ? { success: true, playerId: 'P' + (++n) } : { success: false }) });
      w.alert = () => {}; w.confirm = () => true;
      w.firebase = undefined;
      w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener(){}, removeListener(){}, addEventListener(){}, removeEventListener(){} }));
      Object.defineProperty(w.navigator, 'mediaDevices', { value: { enumerateDevices: () => Promise.resolve([]), getUserMedia: () => Promise.reject(new Error('no camera')) } });
      w.HTMLMediaElement.prototype.play = () => Promise.resolve();
      w.HTMLMediaElement.prototype.pause = () => {};
      w.IntersectionObserver = w.IntersectionObserver || class { observe(){} unobserve(){} disconnect(){} };
      w.ResizeObserver = w.ResizeObserver || class { observe(){} unobserve(){} disconnect(){} };
      w.scrollTo = () => {};
      w.crypto = w.crypto || {};
      if(!w.crypto.randomUUID) w.crypto.randomUUID = () => 'uuid-' + Math.random().toString(36).slice(2);
    }
  });
  return { w: dom.window, d: dom.window.document, E: (c) => dom.window.eval(c), errors, sent };
}
const realErrors = (errs) => errs.filter(e => !/Could not parse CSS|Not implemented/.test(e));

async function run(file){
  console.log(`\n##### ${file}`);
  const P = boot(file);
  P.d.dispatchEvent(new P.w.Event('DOMContentLoaded'));
  await sleep(80);
  P.E(`state.teamA.name = 'Lions'; state.teamB.name = 'Tigers'; state.teamA.players = []; state.teamB.players = []; renderSquadUI();`);
  const add = async (k, name) => { P.d.getElementById(`squad${k}-new-name`).value = name; P.d.getElementById(`squad${k}-add-btn`).click(); await sleep(30); };
  const ticks = (k) => [...P.d.querySelectorAll(`#squad${k}-list .squad-player-row > input[type=checkbox]`)].map(b => b.checked);
  const isXI = (k) => P.E(`JSON.stringify(rosterPlayers('${k}').map(p => p.isXI !== false))`);
  const counter = (k) => P.d.getElementById(`squad${k}-sel-n`).textContent;
  const tick = (k, i, on) => { const b = [...P.d.querySelectorAll(`#squad${k}-list .squad-player-row > input[type=checkbox]`)][i]; b.checked = on; b.dispatchEvent(new P.w.Event('change')); };

  console.log('=== 1. New players start unselected ===');
  for(const nm of ['Ash', 'Bo', 'Cy', 'Di']) await add('A', nm);
  eq('1 four players added, none ticked', ticks('A'), [false, false, false, false]);
  eq('1 their records say so', JSON.parse(isXI('A')), [false, false, false, false]);
  eq('1 counter', counter('A'), 'SELECTED: 0 / 4 PLAYERS');

  console.log('=== 2. Select all / Deselect all ===');
  P.d.querySelector('[data-sel-all="A"]').click();
  eq('2 select all: all ticked', [ticks('A'), counter('A')], [[true, true, true, true], 'SELECTED: 4 / 4 PLAYERS']);
  P.d.querySelector('[data-sel-none="A"]').click();
  eq('2 deselect all: none ticked, the counter warns', [ticks('A'), counter('A'), P.d.getElementById('squadA-sel-n').classList.contains('none')], [[false, false, false, false], 'SELECTED: 0 / 4 PLAYERS', true]);
  eq('2 the other side is never touched', ticks('B'), []);

  console.log('=== 3. Add, rename, remove keep everyone else\'s tick ===');
  tick('A', 0, true); tick('A', 2, true);           // Ash and Cy
  eq('3 ticked Ash and Cy', [ticks('A'), counter('A')], [[true, false, true, false], 'SELECTED: 2 / 4 PLAYERS']);
  await add('A', 'Ed');
  eq('3 Ed added: unticked, Ash and Cy still ticked', [ticks('A'), counter('A')], [[true, false, true, false, false], 'SELECTED: 2 / 5 PLAYERS']);
  const nameIn = [...P.d.querySelectorAll('#squadA-list .squad-player-row > input[type=text]')][2];
  nameIn.value = 'Cyrus'; nameIn.dispatchEvent(new P.w.Event('input'));
  eq('3 Cy renamed Cyrus: still ticked', JSON.parse(P.E(`JSON.stringify(rosterPlayers('A').map(p => [p.name, p.isXI !== false]))`)), [['Ash', true], ['Bo', false], ['Cyrus', true], ['Di', false], ['Ed', false]]);
  [...P.d.querySelectorAll('#squadA-list .remove-player-btn')][1].click();   // Bo
  eq('3 Bo removed: only Bo\'s record goes', JSON.parse(P.E(`JSON.stringify(rosterPlayers('A').map(p => [p.name, p.isXI !== false]))`)), [['Ash', true], ['Cyrus', true], ['Di', false], ['Ed', false]]);
  eq('3 counter', counter('A'), 'SELECTED: 2 / 4 PLAYERS');

  console.log('=== 4. The graphic sends exactly the ticked players ===');
  for(const nm of ['Tom', 'Uma', 'Vic']) await add('B', nm);
  tick('B', 2, true); tick('B', 0, true);
  const xi = JSON.parse(P.E(`JSON.stringify(bcgPrepare('playingXI'))`));
  eq('4 Lions: Ash and Cyrus, in the squad\'s order', (xi.data || {}).teams ? xi.data.teams.map(t => t.players.map(p => p.name)) : xi, [['Ash', 'Cyrus'], ['Tom', 'Vic']]);
  P.d.querySelector('[data-sel-none="B"]').click();
  const none = JSON.parse(P.E(`JSON.stringify(bcgPrepare('playingXI'))`));
  eq('4 nobody ticked for Tigers: refused with a message, never the whole squad', [!!none.error, /Tigers/.test(none.error || ''), !!none.data], [true, true, false]);
  const before = P.sent.filter(([ev]) => /PlayingXI|playingXI|Lineup|broadcastGraphic/i.test(ev)).length;
  P.d.getElementById('bcg-xi-btn').click(); await sleep(30);
  const after = P.sent.filter(([ev]) => /PlayingXI|playingXI|Lineup|broadcastGraphic/i.test(ev)).length;
  eq('4 the PLAYING XI button sends nothing then', after - before, 0);
  eq('4 …and says why', /Tigers/.test(P.d.getElementById('bcg-msg').textContent) && !P.d.getElementById('bcg-msg').hidden, true);
  // the scoring pickers are not the graphic: a squad with no one ticked yet
  // still fields, bats and bowls — everyone, as before; once ticks are given,
  // the ticked players
  const pick = (k) => JSON.parse(P.E(`(() => { const was = state.battingTeam; state.battingTeam = '${k === 'B' ? 'A' : 'B'}'; const f = fieldingSidePlayers().map(p => p.name); const r = lineupRest('${k}', [], []).map(p => p.name); state.battingTeam = was; return JSON.stringify([f, r]); })()`));
  eq('4 no one ticked (Tigers): the fielder and next-batter pickers offer the whole squad', pick('B'), [['Tom', 'Uma', 'Vic'], ['Tom', 'Uma', 'Vic']]);
  eq('4 ticks given (Lions): only the ticked players', pick('A'), [['Ash', 'Cyrus'], ['Ash', 'Cyrus']]);

  console.log('=== 5. The ticks survive a refresh ===');
  tick('B', 1, true);
  const saved = P.E(`JSON.stringify(state)`);
  P.E(`state = mergeWithDefaults(JSON.parse(${JSON.stringify(saved)})); renderSquadUI();`);
  eq('5 Lions after a refresh', [ticks('A'), counter('A')], [[true, true, false, false], 'SELECTED: 2 / 4 PLAYERS']);
  eq('5 Tigers after a refresh', [ticks('B'), counter('B')], [[false, true, false], 'SELECTED: 1 / 3 PLAYERS']);

  console.log('=== 6. The team editor ===');
  P.E(`openTeamEditor('A', { teamId: 'T1', name: 'Lions', players: [{ id: 'X1', name: 'Old One', isXI: true }, { id: 'X2', name: 'Old Two', isXI: false }] }); teAddPlayer('New Guy', null);`);
  eq('6 a player added in the team editor starts unselected; the others keep theirs', JSON.parse(P.E(`JSON.stringify(teEdit.players.map(p => [p.name, p.isXI]))`)), [['Old One', true], ['Old Two', false], ['New Guy', false]]);
  P.E(`closeTeamEditor()`);

  eq('no panel script errors', realErrors(P.errors), []);
}

(async () => {
  for(const f of (process.env.PANEL ? [process.env.PANEL] : ['cricket-panel.html', 'cricket-panel3.html'])) await run(f);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
