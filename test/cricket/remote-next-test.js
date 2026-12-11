// The redesigned phone page (/cricket-remote-next), in real Chromium against the
// real server and the real laptop panel, paired by the laptop's QR code with
// its "New phone design (test)" switch on — with the network failing the way
// real networks fail (test/cricket/remote-diagnosis/netproxy.js):
//
//  • pairing, its device id, and becoming the main scorer by itself;
//  • the double-tap guard; every press shown as sending → done;
//  • a press whose answer was lost is CHECKED with the laptop: "done" when it
//    reached it (no false "failed"), "not done — press again" when it never
//    did; a run is never lost and never scored twice;
//  • the phone's own dead line is found and rejoined in seconds;
//  • "laptop not answering" when the laptop's line goes silent;
//  • Undo names the ball and who scored it;
//  • the main scorer: watching, refused presses, taking over;
//  • the over's end: steps, the shot first, changing the shot, the next
//    bowler; a refresh in the middle lands on the same step.
//
//   node test/cricket/remote-next-test.js          (both panels; PANEL=cricket-panel3 for one)
const { rig, sleep, until } = require('./remote-diagnosis/remote-rig.js');
const { overEnd } = require('./remote-diagnosis/overend-helpers.js');

let passed = 0, failed = 0;
function ok(name, cond, info){
  if(cond){ passed++; console.log('  ✅ ' + name); }
  else { failed++; console.log('  ❌ ' + name + (info !== undefined ? '  →  ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); }
}

(async () => {
  if(!process.env.PANEL){
    // the server boots once per process: each panel runs in its own
    const { spawnSync } = require('child_process');
    let bad = 0;
    for(const p of ['cricket-panel3', 'cricket-panel']){
      const r = spawnSync(process.execPath, [__filename], { stdio: 'inherit', env: Object.assign({}, process.env, { PANEL: p }) });
      if(r.status !== 0) bad++;
    }
    console.log(bad ? `\n❌ ${bad} panel(s) failed` : '\n✅ both panels passed');
    process.exit(bad ? 1 : 0);
  }
  const panel = process.env.PANEL;
  const R = await rig({ overs: 30, proxy: true, next: true, panel });
  const { L, Ph, ppx, lpx, tap } = R;
  const O = overEnd(R);
  const n = () => L.evaluate(() => (state.ballLog || []).length);
  const laptopOpen = R.laptopOpen;
  // every toast the phone shows, kept for the checks
  const watchToasts = () => Ph.evaluate(() => {
    window.__toasts = [];
    new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(x => { if(x.textContent) window.__toasts.push(x.textContent); }))).observe(document.getElementById('toasts'), { childList: true });
  });
  const toasts = () => Ph.evaluate(() => window.__toasts.slice());
  const clearToasts = () => Ph.evaluate(() => { window.__toasts.length = 0; });
  const chip = () => Ph.evaluate(() => { const p = document.querySelector('#press .pp'); return p ? { cls: p.className.replace('pp ', ''), text: p.textContent } : null; });
  const conn = () => Ph.evaluate(() => window.__crPhone.state()[1]);
  const synced = () => until(async () => /^(Synced|Weak connection)$/.test(await conn()), 25000, 100);
  // nothing open on the laptop (as its operator would leave it)
  async function clearLaptop(){
    await L.evaluate(() => {
      const open = (id) => document.getElementById(id) && document.getElementById(id).classList.contains('show');
      if(open('ww-overlay')) closeWagonWheel();
      if(open('newover-modal-overlay')){ closeNewOverModal(); const b = state.bowler && state.bowler.id === 'b2' ? ['Lalit', 'b1'] : ['Manav', 'b2']; setLiveBowler(b[0], b[1]); renderPanel(); }
    });
    await until(async () => !(await laptopOpen()).some(id => id !== 'auto-card-modal-overlay'), 6000, 100);
    await sleep(500);
  }
  // a raw phone connection in the phone page (its own device id)
  await Ph.evaluate(() => {
    window.__rc = {};
    window.__mk = async (name, o) => {
      const s = io('/cricket-remote', { forceNew: true, transports: ['websocket'] });
      await new Promise(r => s.on('connect', r));
      const j = await new Promise(r => s.emit('remote:join', { session: localStorage.getItem('cricketRemoteSession'), device: o.device, label: o.label }, r));
      window.__rc[name] = s;
      return !!(j && j.ok);
    };
    window.__cmd = (name, cmd) => new Promise(r => window.__rc[name].timeout(9500).emit('remote:cmd', { cmdId: 't' + Math.random().toString(36).slice(2, 12), cmd }, (e, x) => r(e ? { error: 'timeout' } : Object.assign({}, x, { parts: undefined }))));
  });
  await watchToasts();

  console.log(`\n— pairing (${panel})`);
  ok('the laptop\'s QR code (new design switch on) opens /cricket-remote-next', /\/cricket-remote-next(\?|$)/.test(Ph.url()) || (await Ph.evaluate(() => window.__crPhone.next)) === true, Ph.url());
  ok('paired and synced', (await conn()) === 'Synced');
  const dev = await Ph.evaluate(() => window.__crPhone.device);
  ok('the phone has its own device id', /^[A-Za-z0-9_-]{8,64}$/.test(dev || ''), dev);
  await until(async () => ((await Ph.evaluate(() => window.__crPhone.op())) || {}).device === dev, 5000);
  ok('it became the main scorer by itself (nobody was)', ((await Ph.evaluate(() => window.__crPhone.op())) || {}).device === dev);
  ok('the laptop sees it with that id', (await L.evaluate(() => window.__crRemote.phones.map(p => p.device))).includes(dev));

  console.log('\n— double tap, press states');
  let n0 = await n();
  await tap('1'); await tap('1');
  await sleep(1500);
  ok('“1” tapped twice in a row → one ball', (await n()) === n0 + 1, { before: n0, after: await n() });
  ok('…and the phone says the second tap was ignored', (await toasts()).some(t => /Second “1” ignored/.test(t)), await toasts());
  await sleep(800);
  await tap('1'); await sleep(1300);
  ok('a tap after that counts again', (await n()) === n0 + 2);
  n0 = await n();
  await tap('2'); await tap('3'); await sleep(2000);
  ok('two different keys in a row are two balls', (await n()) === n0 + 2);
  const c1 = await chip();
  ok('the last press shows “done” with its time', c1 && c1.cls === 'ok' && /3 · done · \d+ ms/.test(c1.text), c1);
  await clearLaptop();

  console.log('\n— a press whose answer is lost on the way');
  await clearToasts();
  ppx.delay(150);
  n0 = await n();
  const tA = Date.now();
  await tap('Wd');
  await sleep(220);             // the press is at the laptop; its answer is still on the way…
  ppx.switchNet();              // …and the phone's line goes silent (Wi-Fi → mobile data)
  ppx.delay(0);
  const confirmed = await until(async () => { const c = await chip(); return c && c.cls === 'ok' && /confirmed after the line came back/.test(c.text) ? c : null; }, 20000, 100);
  ok(`the Wide is CONFIRMED done after the line came back (took ${((Date.now() - tA) / 1000).toFixed(1)} s)`, !!confirmed, await chip());
  ok('…the laptop has it once (its wide window is open)', (await laptopOpen()).includes('extras-modal-overlay'));
  ok('…and no false “failed” / “no answer”', !(await toasts()).some(t => /No answer|not done|NOT done|❌/.test(t)), await toasts());
  await synced();
  await O.answer('extras'); await sleep(1200);
  await clearLaptop();

  console.log('\n— a press that never reaches the laptop');
  await clearToasts();
  n0 = await n();
  ppx.switchNet();              // the line is already dead, the phone does not know yet
  await tap('Wd');
  const notDone = await until(async () => { const c = await chip(); return c && c.cls === 'bad' && /never reached the laptop/.test(c.text) ? c : null; }, 20000, 100);
  ok('the phone says plainly: it never reached the laptop — NOT done, press again', !!notDone, await chip());
  ok('…and it really was not done', (await n()) === n0 && !(await laptopOpen()).includes('extras-modal-overlay'), await laptopOpen());
  await synced();

  console.log('\n— a run while the phone\'s line dies (S2: was 25.5 s)');
  n0 = await n();
  const tS = Date.now();
  ppx.switchNet();
  await tap('1');
  const got = await until(async () => (await n()) === n0 + 1, 20000, 100);
  const tookS = (Date.now() - tS) / 1000;
  ok(`the run reaches the laptop after the line is rejoined (took ${tookS.toFixed(1)} s)`, got && tookS < 10, tookS);
  await sleep(2500);
  ok('…exactly once', (await n()) === n0 + 1);
  ok('the phone rejoined by itself (dead line found by the 2 s check)', (await Ph.evaluate(() => window.__crPhone.diag.reconnects)) >= 2);
  await synced();
  await clearLaptop();

  console.log('\n— the laptop\'s line goes silent');
  await clearToasts();
  n0 = await n();
  const tL = Date.now();
  lpx.switchNet();
  const na = await until(async () => /not answering/i.test(await conn()), 15000, 100);
  ok(`the phone shows “Laptop not answering” (took ${((Date.now() - tL) / 1000).toFixed(1)} s)`, na && Date.now() - tL < 12000, await conn());
  await tap('Wd'); await sleep(500);
  ok('a Wide meanwhile is not sent, and the phone says why', (await toasts()).some(t => /not answering — (that was not sent|only runs \(0–6\) can be saved)/.test(t)), await toasts());
  await tap('2'); await sleep(400);
  ok('a run meanwhile is saved on the phone', (await Ph.evaluate(() => window.__crPhone.queue.filter(x => x.durable).length)) === 1);
  const back = await until(async () => (await n()) === n0 + 1, 30000, 200);
  ok(`the laptop comes back by itself and the saved run is scored once (after ${((Date.now() - tL) / 1000).toFixed(1)} s)`, back && (await n()) === n0 + 1);
  await synced();
  await clearLaptop();

  console.log('\n— undo names the ball');
  await tap('0'); await sleep(1300);
  n0 = await n();
  await Ph.tap('#t-undo'); await sleep(400);
  const d1 = await Ph.evaluate(() => ({ show: document.getElementById('dlg').classList.contains('show'), h: document.getElementById('dlg-h').textContent, p: document.getElementById('dlg-p').textContent }));
  ok('Undo asks first, naming the ball and who scored it', d1.show && /Undo the last ball/.test(d1.h) && /Dot ball/.test(d1.p) && /Scored on this phone/.test(d1.p) && !/not scored on this phone/.test(d1.p), d1);
  await Ph.tap('#dlg-no'); await sleep(600);
  ok('“Keep it” → nothing undone', (await n()) === n0);
  await Ph.tap('#t-undo'); await sleep(400);
  await Ph.tap('#dlg-yes');
  ok('“Undo it” → that ball is undone', !!(await until(async () => (await n()) === n0 - 1, 5000)));
  await L.evaluate(() => recordBall('0'));
  await sleep(1200);
  await Ph.tap('#t-undo'); await sleep(400);
  const d2 = await Ph.evaluate(() => document.getElementById('dlg-p').textContent);
  ok('a ball scored on the laptop: Undo warns it was not this phone', /Scored on the laptop/.test(d2) && /not scored on this phone/.test(d2), d2);
  await Ph.tap('#dlg-no'); await sleep(400);

  console.log('\n— main scorer');
  await clearToasts();
  await Ph.evaluate(() => window.__mk('B', { device: 'devB-22222222', label: 'Phone B' }));
  const tb = await Ph.evaluate(() => window.__cmd('B', { t: 'op', op: 'claim', force: true }));
  ok('phone B takes over scoring', tb && tb.ok, tb);
  await until(() => Ph.evaluate(() => document.getElementById('watch').classList.contains('show')), 5000);
  const wv = await Ph.evaluate(() => ({ banner: document.getElementById('watch-t').textContent, chip: document.getElementById('ch-op').textContent, watching: document.body.classList.contains('watching') }));
  ok('this phone is told at once and shows that it is watching', /Phone B is scoring/.test(wv.banner) && /Watching/.test(wv.chip) && wv.watching, wv);
  n0 = await n();
  await tap('1'); await sleep(800);
  ok('a run tapped while watching is not sent — the phone says who scores', (await n()) === n0 && (await toasts()).some(t => /Phone B is the main scorer/.test(t)), await toasts());
  await Ph.tap('#t-hl'); await sleep(1500);
  const hc = await chip();
  ok('…but a clip / graphics press still goes to the laptop', hc && !/main scorer/i.test(hc.text), hc);
  await Ph.tap('#watch-take'); await sleep(400);
  ok('“Take over” asks first', await Ph.evaluate(() => document.getElementById('dlg').classList.contains('show') && /Take over scoring/.test(document.getElementById('dlg-h').textContent)));
  await Ph.tap('#dlg-yes');
  await until(async () => ((await Ph.evaluate(() => window.__crPhone.op())) || {}).device === dev, 5000);
  ok('this phone is the main scorer again', ((await Ph.evaluate(() => window.__crPhone.op())) || {}).device === dev);
  const rb = await Ph.evaluate(() => window.__cmd('B', { t: 'ball', v: '0' }));
  ok('…and phone B is refused now', rb && rb.error === 'not-operator', rb);
  await Ph.evaluate(() => window.__rc.B.close());
  await clearLaptop();

  console.log('\n— the over\'s end on the new page');
  await O.toFifthBall();
  await tap('2'); await O.qEmpty(); await sleep(600);
  const st1 = await Ph.evaluate(() => [...document.querySelectorAll('#wwdock .oe li')].map(li => li.className + ':' + li.textContent.replace(/^\d+/, '').trim()));
  ok('the docked wheel shows the steps: Shot now, Next bowler next', JSON.stringify(st1) === JSON.stringify(['now:Shot', 'next:Next bowler']), st1);
  const ball = await O.lastBall();
  await O.tapWheel(0.72, 0.25);
  await until(async () => (await O.phoneStep()) === 'bowler', 5000, 100);
  const first = await O.ballById(ball.id);
  const st2 = await Ph.evaluate(() => ({ steps: [...document.querySelectorAll('#sheet-body .oe li')].map(li => li.className), edit: (document.querySelector('#sheet-body .oe-edit') || {}).textContent || '' }));
  ok('then the bowler step: Shot done, Next bowler now', JSON.stringify(st2.steps) === JSON.stringify(['done', 'now']), st2);
  ok('…with the shot saved, named as the wheel names it, and “Change shot”', /Shot saved: [A-Z]/.test(st2.edit) && /Change shot/.test(st2.edit), st2.edit);
  await Ph.tap('#sheet-body [data-wwedit]');
  await until(async () => (await O.phoneStep()) === 'shot', 5000, 100);
  ok('“Change shot” → the wheel again, for the same ball', (await O.phoneStep()) === 'shot' && (await L.evaluate(() => ww && ww.id)) === ball.id);
  // for 0.4 s after the sheet closes a tap is shielded (a double tap's 2nd tap must not land on a key):
  // a tap on the wheel then is not lost without a word
  const shielded = await Ph.evaluate(() => document.getElementById('sheet-bg').classList.contains('shield'));
  if(shielded){ await O.tapWheel(0.25, 0.3); await sleep(150); }
  const sl = await Ph.evaluate(() => (document.getElementById('wwd-lbl') || {}).textContent || '');
  ok(shielded ? 'a tap on the wheel the moment it is back (still shielded) says “tap the spot again”' : 'the wheel was back after the 0.4 s shield (nothing to check)', !shielded || /tap the spot again/.test(sl), { shielded, sl });
  await sleep(600);
  await O.tapWheel(0.25, 0.3);
  await until(async () => (await O.phoneStep()) === 'bowler', 5000, 100);
  const second = await O.ballById(ball.id);
  ok('the new spot replaced the old one on that ball (same striker)', first && second && second.shot && (first.x !== second.x || first.y !== second.y) && second.strikerId === ball.strikerId, { first, second });
  await O.answer('bowler');
  await until(async () => !(await laptopOpen()).includes('newover-modal-overlay'), 5000, 100);
  ok('then the next bowler is set from the phone', !(await laptopOpen()).includes('newover-modal-overlay'));
  await clearLaptop();

  console.log('\n— refreshed in the middle of the over\'s end');
  await O.toFifthBall();
  await tap('4'); await O.qEmpty(); await sleep(600);
  await Ph.reload();
  await synced(); await sleep(900);
  ok('after a refresh the phone is back on the shot step', (await O.phoneStep()) === 'shot', await O.phoneStep());
  const w = await O.walk();
  ok('…then shot → bowler', JSON.stringify(w.order) === JSON.stringify(['shot', 'bowler']), w.order);

  ok('no page errors', !R.errors.length, R.errors);
  await R.browser.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
