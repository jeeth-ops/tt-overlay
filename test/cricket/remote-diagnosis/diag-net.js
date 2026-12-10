// Diagnosis 2: what the phone and the laptop really do when the phone's
// network fails the way phones fail. Proxy between each browser and the server.
const { rig, sleep, until } = require('./remote-rig.js');
const only = process.argv[2] || '';
(async () => {
  const R = await rig({ overs: 50, proxy: true });
  const { L, Ph, ppx, lpx, tap, phoneView } = R;
  await L.evaluate(() => { state.wagonWheelOn = false; saveLocal(); });
  const lapN = () => L.evaluate(() => (state.ballLog || []).length);
  const lapLog = () => L.evaluate(() => (state.ballLog || []).map(b => (b.ballType || '') + (b.runs != null ? b.runs : '')).join(' '));
  const snap = async () => {
    const p = await Ph.evaluate(() => ({ s: window.__crPhone.state()[1], q: window.__crPhone.queue.length, qs: window.__crPhone.queue.map(i => i.state).join(','),
      toast: (document.querySelector('.toast.show, #toast.show') || {}).textContent || '', runs: (document.getElementById('runs') || {}).textContent })).catch(e => ({ err: e.message.slice(0, 40) }));
    return Object.assign(p, { lap: await lapN() });
  };
  async function watch(ms, stopWhen){
    const out = []; const t0 = Date.now(); let last = '';
    while(Date.now() - t0 < ms){
      const v = await snap(); const k = JSON.stringify(v);
      if(k !== last){ out.push(((Date.now() - t0) / 1000).toFixed(1) + 's ' + k); last = k; }
      if(stopWhen && stopWhen(v)) break;
      await sleep(200);
    }
    return out;
  }
  async function clearOver(){
    await L.evaluate(() => {
      const o = document.getElementById('newover-modal-overlay');
      if(o && o.classList.contains('show')){ closeNewOverModal(); const b = state.bowler && state.bowler.id === 'b2' ? ['Lalit', 'b1'] : ['Manav', 'b2']; setLiveBowler(b[0], b[1]); renderPanel(); }
    });
    await sleep(300);
  }
  // close whatever popup the laptop shows (as the operator would, on the laptop)
  async function dismiss(){
    await L.evaluate(() => { document.querySelectorAll('[id$="overlay"].show').forEach(e => { if(e.id === 'cr-remote-overlay') return; const x = e.querySelector('[onclick*="close"], .close, button.cancel, [data-close]'); if(x) x.click(); e.classList.remove('show'); }); });
    await sleep(600);
  }
  await Ph.evaluate(() => { window.__toasts = []; const o = document.getElementById('toasts'); if(o) new MutationObserver((ms) => { ms.forEach(m => m.addedNodes.forEach(n => { if(n.textContent) window.__toasts.push(n.textContent.trim()); })); }).observe(o, { childList: true }); });
  const head = (t) => console.log('\n=== ' + t);
  const run = (k) => !only || only.split(',').includes(k);

  if(run('S1')){
    head('S1 baseline: 5 runs pressed one after another on the phone (same machine, no extra delay)');
    const t = [];
    for(const k of ['1', '0', '2', '0', '1']){
      const t0 = Date.now(); await tap(k);
      await until(async () => (await Ph.evaluate(() => window.__crPhone.queue.length)) === 0, 8000, 10);
      t.push(Date.now() - t0); await clearOver();
    }
    console.log('tap → laptop confirmed (ms):', t.join(', '));
    console.log('phone measured:', JSON.stringify(await Ph.evaluate(() => window.__crPhone.diag.cmds.slice(-5))));
  }

  if(run('S1b')){
    head('S1b 250 ms each way (≈ a 4G line, 500 ms round trip)');
    ppx.delay(250);
    const t = [];
    for(const k of ['0', '1']){
      const t0 = Date.now(); await tap(k);
      const firstSeen = await until(async () => (await Ph.evaluate(() => window.__crPhone.queue.length)) === 0, 10000, 10);
      t.push(Date.now() - t0); await clearOver();
    }
    console.log('tap → laptop confirmed (ms):', t.join(', '));
    ppx.delay(0);
    await sleep(500);
  }

  if(run('S2')){
    head('S2 Wi-Fi → mobile data switch (old connection goes silent), then a RUN (1) is pressed');
    await clearOver();
    const n0 = await lapN();
    ppx.switchNet(); await sleep(300);
    await tap('1');
    (await watch(45000, (v) => v.lap > n0 && v.q === 0 && v.s === 'Synced')).forEach(l => console.log('  ' + l));
    console.log('  laptop balls added:', (await lapN()) - n0);
  }

  if(run('S3')){
    head('S3 network switch, then a WIDE is pressed (not a run: not saved on the phone)');
    await clearOver();
    const n0 = await lapN();
    ppx.switchNet(); await sleep(300);
    await tap('Wd');
    (await watch(45000, (v) => v.q === 0 && v.s === 'Synced')).forEach(l => console.log('  ' + l));
    await sleep(1500); await clearOver();
    console.log('  laptop balls added:', (await lapN()) - n0, '·', JSON.stringify(await snap()), '· laptop open:', JSON.stringify(await R.laptopOpen()));
    console.log('  phone toasts seen:', JSON.stringify(await Ph.evaluate(() => window.__toasts || [])));
    await dismiss();
  }

  if(run('S4')){
    head('S4 signal gone for 12 s (data held, then delivered) — a WIDE pressed at the start');
    await clearOver(); await L.evaluate(() => { document.querySelectorAll('.show[id$="overlay"]').forEach(e => { if(e.id !== 'cr-remote-overlay') e.classList.remove('show'); }); });
    const n0 = await lapN();
    ppx.drop(12000); await sleep(200);
    await tap('Wd');
    (await watch(30000, (v) => v.lap > n0 && v.q === 0 && v.s === 'Synced')).forEach(l => console.log('  ' + l));
    await sleep(1500);
    console.log('  laptop balls added:', (await lapN()) - n0, '· laptop open:', JSON.stringify(await R.laptopOpen()), '· phone:', JSON.stringify(await phoneView()));
    console.log('  phone toasts seen:', JSON.stringify(await Ph.evaluate(() => window.__toasts || [])));
    await dismiss();
  }

  if(run('S5')){
    head('S5 signal gone for 12 s — a RUN (2) pressed at the start');
    await clearOver();
    const n0 = await lapN();
    ppx.drop(12000); await sleep(200);
    await tap('2');
    (await watch(30000, (v) => v.lap > n0 && v.q === 0 && v.s === 'Synced')).forEach(l => console.log('  ' + l));
    await sleep(1500);
    console.log('  laptop balls added:', (await lapN()) - n0);
  }

  if(run('S7')){
    head('S7 airplane mode (browser offline) for 8 s — 1, 2 and a WIDE pressed, then back');
    await clearOver();
    const n0 = await lapN();
    await R.pctx.setOffline(true); await sleep(1200);
    console.log('  after 1.2 s offline:', JSON.stringify(await snap()));
    await tap('1'); await sleep(150); await tap('2'); await sleep(150); await tap('Wd'); await sleep(400);
    console.log('  pressed 1, 2, Wd:', JSON.stringify(await snap()));
    await sleep(6000);
    console.log('  stored on phone:', await Ph.evaluate(() => localStorage.getItem('cricketRemoteQueue')));
    await R.pctx.setOffline(false);
    (await watch(30000, (v) => v.q === 0 && v.s === 'Synced' && v.lap >= n0 + 2)).forEach(l => console.log('  ' + l));
    await sleep(1000);
    console.log('  laptop balls added:', (await lapN()) - n0, '· last:', (await lapLog()).split(' ').slice(-3).join(' '));
  }

  if(run('S6')){
    head('S6 LAPTOP switches network (its connection goes silent) — phone presses 1');
    await clearOver();
    const n0 = await lapN();
    lpx.switchNet(); await sleep(300);
    await tap('1');
    (await watch(60000, (v) => v.lap > n0 && v.q === 0 && v.s === 'Synced')).forEach(l => console.log('  ' + l));
    console.log('  laptop balls added:', (await lapN()) - n0);
    console.log('  laptop socket:', JSON.stringify(await L.evaluate(() => ({ connected: socket.connected }))));
  }

  console.log('\npage errors:', JSON.stringify(R.errors));
  await R.browser.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
