// The phone remote's connection, in real Chromium against the real server and
// the real laptop panel (Panel3), with the network failing the way real
// networks fail (test/cricket/remote-diagnosis/netproxy.js):
//
//  • the laptop is asked "are you there?" every 3 s: a laptop whose line went
//    silent is "not answering" for its phones within seconds, and the laptop
//    drops the dead line itself and comes back — instead of ~30 s;
//  • "was my press done?" — a question that changes nothing, answered by the
//    laptop from what it did;
//  • a device id on every press, the MAIN SCORER lock (one phone scores, the
//    others watch; a take-over is said out loud; the laptop can switch it),
//    and who scored the last ball (for Undo);
//  • one phone disconnected alone, the others stay;
//  • the current phone page (which knows none of this) keeps working.
//
//   node test/cricket/remote-link-test.js
const { rig, sleep, until } = require('./remote-diagnosis/remote-rig.js');

let passed = 0, failed = 0;
function ok(name, cond, info){
  if(cond){ passed++; console.log('  ✅ ' + name); }
  else { failed++; console.log('  ❌ ' + name + (info !== undefined ? '  →  ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); }
}

(async () => {
  const R = await rig({ overs: 30, proxy: true, panel: process.env.PANEL || 'cricket-panel3' });
  const { L, Ph, lpx } = R;
  const n = () => L.evaluate(() => (state.ballLog || []).length);
  // raw phone connections inside the phone page (its own socket.io client), each with its own device id
  await Ph.evaluate(() => {
    window.__rc = {};
    window.__mk = async (name, o) => {
      const s = io('/cricket-remote', { forceNew: true, transports: ['websocket'] });
      const c = { s, events: [], parts: {} };
      s.onAny((ev, d) => { c.events.push({ ev, d, at: Date.now() }); if(ev === 'remote:part') c.parts[d.k] = d.v; });
      await new Promise(r => s.on('connect', r));
      const j = await new Promise(r => s.emit('remote:join', { session: o.pair ? undefined : localStorage.getItem('cricketRemoteSession'), pair: o.pair, device: o.device, label: o.label }, r));
      if(j && j.parts) Object.assign(c.parts, j.parts);
      c.session = j && j.session;
      window.__rc[name] = c;
      return Object.assign({}, j, { parts: undefined });
    };
    window.__cmd = (name, cmd, cmdId, seq) => new Promise(r => window.__rc[name].s.timeout(9500).emit('remote:cmd', { cmdId: cmdId || ('t' + Math.random().toString(36).slice(2, 12)), cmd, seq }, (e, x) => r(e ? { error: 'timeout' } : Object.assign({}, x, { parts: undefined }))));
    window.__ask = (name, ev, d) => new Promise(r => window.__rc[name].s.timeout(9500).emit(ev, d, (e, x) => r(e ? { error: 'timeout' } : x)));
    window.__ev = (name, ev) => window.__rc[name].events.filter(x => x.ev === ev).map(x => Object.assign({ at: x.at }, x.d));
  });
  const mk = (name, o) => Ph.evaluate(([name, o]) => window.__mk(name, o), [name, o]);
  const cmd = (name, c, id, seq) => Ph.evaluate(([name, c, id, seq]) => window.__cmd(name, c, id, seq), [name, c, id, seq]);
  const ask = (name, ev, d) => Ph.evaluate(([name, ev, d]) => window.__ask(name, ev, d), [name, ev, d]);
  const evs = (name, ev) => Ph.evaluate(([name, ev]) => window.__ev(name, ev), [name, ev]);
  const part = (name, k) => Ph.evaluate(([name, k]) => window.__rc[name].parts[k], [name, k]);
  const dot = async (name, id) => cmd(name, { t: 'ball', v: '0', expect: { n: await n() } }, id);

  console.log('\n— the laptop is asked, phones are told');
  const j1 = await mk('A', { device: 'devA-11111111', label: 'Phone A' });
  ok('a phone page that keeps a device id joins with it', j1 && j1.ok, j1);
  ok('…and is told the laptop is answering, and what this server can do', j1.answering === true && Array.isArray(j1.caps) && j1.caps.includes('status'), j1);
  await sleep(3600);
  const ping = await ask('A', 'remote:ping', {});
  ok('ping: the laptop answered the server within the last few seconds', ping.answering === true && ping.beatAge != null && ping.beatAge < 4000 && typeof ping.hostRtt === 'number', ping);
  const lphones = await L.evaluate(() => window.__crRemote.phones.map(p => ({ label: p.label, device: p.device })));
  ok('the laptop sees that phone with its device id', lphones.some(p => p.device === 'devA-11111111'), lphones);
  ok('the laptop learned what the server can do', (await L.evaluate(() => window.__crRemote.link.serverCaps)).includes('beat'));

  console.log('\n— "was my press done?"');
  const n0 = await n();
  const r1 = await dot('A', 'pressAAA001');
  ok('a dot from phone A is scored', r1.ok && r1.recorded && (await n()) === n0 + 1, r1);
  const st = await ask('A', 'remote:status', { ids: ['pressAAA001', 'pressNEVER01'] });
  ok('status: the press that was done → done, scored', st.ok && st.st.pressAAA001 && st.st.pressAAA001.state === 'done' && st.st.pressAAA001.ok && st.st.pressAAA001.recorded, st);
  ok('status: a press the laptop never got → unknown', st.ok && st.st.pressNEVER01 && st.st.pressNEVER01.state === 'unknown', st);
  ok('status: asking changed nothing', (await n()) === n0 + 1);
  const bad = await ask('A', 'remote:status', { ids: ['x'] });
  ok('status: a malformed id is refused', bad.ok === false && bad.error === 'bad-request', bad);
  const sc = await part('A', 'score');
  ok('the last ball says who scored it (Phone A) and what it was', sc && sc.last && sc.last.by === 'Phone A' && sc.last.byDevice === 'devA-11111111' && sc.last.kind !== undefined && sc.last.bowler, sc && sc.last);
  await L.evaluate(() => recordBall('0'));
  await until(async () => { const s = await part('A', 'score'); return s && s.last && s.last.n === n0 + 2; }, 4000);
  const sc2 = await part('A', 'score');
  ok('a ball scored on the laptop says "Laptop"', sc2 && sc2.last && sc2.last.by === 'Laptop' && sc2.last.byDevice === null, sc2 && sc2.last);

  console.log('\n— 🎯 main scorer');
  await mk('B', { device: 'devB-22222222', label: 'Phone B' });
  const c1 = await cmd('A', { t: 'op', op: 'claim' });
  ok('phone A becomes the main scorer (nobody held it)', c1.ok, c1);
  await until(async () => { const o = await part('B', 'op'); return o && o.device === 'devA-11111111'; }, 4000);
  ok('phone B is told who the main scorer is', ((await part('B', 'op')) || {}).label === 'Phone A', await part('B', 'op'));
  const nB = await n();
  const rb = await dot('B');
  ok('a press from phone B is refused — nothing scored', rb.ok === false && rb.error === 'not-operator' && /Phone A/.test(rb.message) && (await n()) === nB, rb);
  const ra = await dot('A');
  ok('phone A still scores', ra.ok && ra.recorded, ra);
  // the current phone page (no device id) under the lock: refused, and its queue is not stuck
  const nOld = await n();
  await R.tap('0');
  await sleep(1500);
  const oldView = await Ph.evaluate(() => ({ q: window.__crPhone.queue.length, toast: [...document.querySelectorAll('#toasts > *')].map(t => t.textContent).join(' | ') }));
  ok('the current phone page under the lock: not scored, told why, nothing stuck', (await n()) === nOld && oldView.q === 0 && /main scorer/i.test(oldView.toast), oldView);
  const cb = await cmd('B', { t: 'op', op: 'claim' });
  ok('phone B asking while phone A is connected → "Phone A is the main scorer", nothing changes', cb.ok === false && cb.error === 'operator-busy' && cb.holder === 'Phone A', cb);
  const cf = await cmd('B', { t: 'op', op: 'claim', force: true });
  ok('phone B taking over (said so) → B is the main scorer', cf.ok, cf);
  await until(async () => (await evs('A', 'remote:toast')).some(t => /took over/.test(t.text)), 4000);
  ok('phone A is told at once that B took over', (await evs('A', 'remote:toast')).some(t => /Phone B took over scoring from Phone A/.test(t.text)), await evs('A', 'remote:toast'));
  const ra2 = await dot('A');
  ok('now phone A is refused', ra2.ok === false && ra2.error === 'not-operator', ra2);
  const rb2 = await dot('B');
  ok('…and phone B scores', rb2.ok && rb2.recorded, rb2);
  const nL = await n();
  await L.evaluate(() => recordBall('0'));
  ok('the laptop itself is never stopped by the lock', (await n()) === nL + 1);
  // the holder's phone is gone: another phone can take it without forcing
  await Ph.evaluate(() => window.__rc.B.s.close());
  await sleep(600);
  const ca = await cmd('A', { t: 'op', op: 'claim' });
  ok('the main scorer\'s phone disconnected → phone A takes it back without forcing', ca.ok, ca);
  // the laptop switches it
  await L.click('#cr-remote-btn');
  await until(() => L.evaluate(() => !!document.querySelector('#cr-phones [data-cr-free]')), 4000);
  ok('the laptop\'s phone window names the main scorer', await L.evaluate(() => /Main scorer/.test(document.getElementById('cr-phones').textContent) && /Phone A/.test(document.getElementById('cr-phones').textContent)));
  await L.click('#cr-phones [data-cr-free]');
  await until(async () => (await part('A', 'op')) === null, 4000);
  ok('laptop: "Let any phone score" frees it — phones are told', (await part('A', 'op')) === null);
  const nFree = await n();
  await R.tap('0');
  await until(async () => (await n()) === nFree + 1, 6000);
  ok('…and the current phone page scores again', (await n()) === nFree + 1);
  await mk('C', { device: 'devC-33333333', label: 'Phone C' });
  await until(() => L.evaluate(() => !!document.querySelector('#cr-phones [data-cr-op="devC-33333333"]')), 4000);
  await L.click('#cr-phones [data-cr-op="devC-33333333"]');
  await until(async () => ((await part('A', 'op')) || {}).device === 'devC-33333333', 4000);
  ok('laptop: "Make main scorer" hands it to phone C', ((await part('A', 'op')) || {}).device === 'devC-33333333');
  await L.click('#cr-phones [data-cr-free]');
  await sleep(300);

  console.log('\n— one phone disconnected alone');
  // a second pairing: a fresh QR code on the laptop
  const oldLink = await L.evaluate(() => document.getElementById('cr-link').value);
  await L.click('#cr-new');
  const link2 = await until(() => L.evaluate((o) => { const v = document.getElementById('cr-link').value; return v && v !== o ? v : null; }, oldLink), 6000);
  const pair2 = new URL(link2).searchParams.get('pair');
  const jd = await mk('D', { pair: pair2, device: 'devD-44444444', label: 'Phone D' });
  ok('phone D pairs with its own QR code', jd.ok, jd);
  const sidD = await until(() => L.evaluate(() => { const p = window.__crRemote.phones.find(x => x.device === 'devD-44444444'); return p && p.sid; }), 4000);
  await until(() => L.evaluate((sid) => !!document.querySelector(`#cr-phones [data-cr-kick="${sid}"]`), sidD), 4000);
  await L.click(`#cr-phones [data-cr-kick="${sidD}"]`);
  await until(async () => (await evs('D', 'remote:revoked')).length > 0, 5000);
  ok('laptop: "Disconnect" on phone D → phone D is told it is disconnected', (await evs('D', 'remote:revoked')).length > 0);
  const sessD = await Ph.evaluate(() => window.__rc.D.session);
  await Ph.evaluate(() => window.__rc.D.s.close());
  const jd2 = await Ph.evaluate(async (session) => {
    const s = io('/cricket-remote', { forceNew: true, transports: ['websocket'] });
    await new Promise(r => s.on('connect', r));
    const j = await new Promise(r => s.emit('remote:join', { session, device: 'devD-44444444', label: 'Phone D' }, r));
    s.close(); return j;
  }, sessD);
  ok('…and cannot come back with its old pairing', jd2.ok === false && jd2.error === 'revoked', jd2);
  ok('the other phones stay connected (the phone page still synced)', (await Ph.evaluate(() => window.__crPhone.state()[1])) === 'Synced');
  const kept = await until(() => L.evaluate(() => JSON.parse(localStorage.getItem('cricketRemoteRevoked:' + currentMatchId()) || '[]')).then(l => l.length ? l : null), 3000);
  ok('the laptop keeps the list for its next registration', kept && kept.includes(sidD), { kept, sidD, keys: await L.evaluate(() => Object.keys(localStorage).filter(k => /cricketRemote/.test(k))) });
  await L.evaluate(() => { const o = document.getElementById('cr-remote-overlay'); o.classList.remove('show'); });

  // (the over may have ended: the next bowler, as the laptop operator would)
  await L.evaluate(() => { if(document.getElementById('newover-modal-overlay').classList.contains('show')){ closeNewOverModal(); setLiveBowler('Manav', 'b2'); renderPanel(); } });
  await sleep(300);

  console.log('\n— the laptop\'s line goes silent (network switch on the laptop)');
  const t0 = Date.now();
  const nBefore = await n();
  lpx.switchNet();
  const notAns = await until(async () => (await evs('A', 'remote:host')).find(e => e.at > t0 && e.answering === false), 15000, 100);
  ok(`phones are told "laptop not answering" within 10 s (took ${notAns ? ((notAns.at - t0) / 1000).toFixed(1) : '—'} s)`, notAns && notAns.at - t0 <= 10000, notAns);
  const back = await until(async () => (await evs('A', 'remote:host')).find(e => e.at > t0 && e.answering === true), 30000, 100);
  ok(`the laptop dropped the dead line itself and is answering again within 20 s (took ${back ? ((back.at - t0) / 1000).toFixed(1) : '—'} s — it was 28.6 s)`, back && back.at - t0 <= 20000, back);
  const link = await L.evaluate(() => window.__crRemote.link);
  ok('…by its own check (not the 30 s browser timeout)', link.reconnects >= 1, link);
  await until(() => L.evaluate(() => socket && socket.connected), 10000);
  ok('the panel\'s match connection is back too', await L.evaluate(() => socket && socket.connected));
  const rAfter = await dot('A');
  ok('a press after it is scored on the laptop', rAfter.ok && rAfter.recorded && (await n()) === nBefore + 1, rAfter);
  await until(() => Ph.evaluate(() => window.__crPhone.state()[1] === 'Synced'), 8000);
  ok('the current phone page is still synced', (await Ph.evaluate(() => window.__crPhone.state()[1])) === 'Synced');

  ok('no page errors', !R.errors.length, R.errors);
  await R.browser.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
