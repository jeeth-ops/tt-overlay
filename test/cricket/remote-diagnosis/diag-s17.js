// Diagnosis 4 (section 17): the last ball of an over, pressed on the PHONE.
// For each case: what the phone shows, in order, answering each thing on the
// phone as an operator would; what the laptop had open; where the wagon wheel
// shot was saved (which ball, which striker).
const { rig, sleep, until } = require('./remote-rig.js');
const only = (process.argv[2] || '').split(',').filter(Boolean);
(async () => {
  const R = await rig({ overs: 30, proxy: true });
  const { L, Ph, ppx, tap, phoneView, laptopOpen } = R;
  await Ph.evaluate(() => { window.__toasts = []; const o = document.getElementById('toasts'); if(o) new MutationObserver((ms) => { ms.forEach(m => m.addedNodes.forEach(n => { if(n.textContent) window.__toasts.push(n.textContent.trim()); })); }).observe(o, { childList: true }); });
  const qEmpty = () => until(async () => (await Ph.evaluate(() => window.__crPhone.queue.length)) === 0, 15000, 30);
  const sheetInfo = () => Ph.evaluate(() => {
    const sh = document.getElementById('sheet');
    const pk = document.getElementById('pk');
    return {
      dock: document.getElementById('wwdock').classList.contains('show') ? (document.querySelector('#wwdock .wwd-t b') || {}).textContent : null,
      sheet: sh.classList.contains('show') ? (document.querySelector('#sheet-body h3') || {}).textContent : null,
      picker: pk && pk.classList.contains('show'),
      btns: sh.classList.contains('show') ? [...document.querySelectorAll('#sheet-body [data-op], #sheet-body [data-pick]')].map(b => (b.dataset.txt || b.textContent || '').trim().slice(0, 30)) : []
    };
  });
  async function lapReset(){
    // as an operator on the laptop: close what is open, then bowl dots to the 5th ball of an over
    for(let guard = 0; guard < 40; guard++){
      const st = await L.evaluate(() => {
        const open = [...document.querySelectorAll('[id$="overlay"].show')].map(e => e.id).filter(id => id !== 'cr-remote-overlay');
        if(open.includes('ww-overlay')) closeWagonWheel();
        if(open.includes('newover-modal-overlay')){ closeNewOverModal(); const b = state.bowler && state.bowler.id === 'b2' ? ['Lalit', 'b1'] : ['Manav', 'b2']; setLiveBowler(b[0], b[1]); renderPanel(); }
        const left = [...document.querySelectorAll('[id$="overlay"].show')].map(e => e.id).filter(id => id !== 'cr-remote-overlay');
        return { left, balls: state.score.balls };
      });
      if(st.left.length){ console.log('   (laptop still has open:', st.left.join(','), ')'); await sleep(300); continue; }
      if(st.balls === 5) break;
      await L.evaluate(() => recordBall('0'));
      await sleep(120);
    }
    await sleep(900);
  }
  // answer whatever the phone shows, as the operator would on the phone
  async function answer(info, log){
    if(info.dock){
      const box = await Ph.locator('#wwdock svg#ww').boundingBox();
      await Ph.mouse.click(box.x + box.width * 0.72, box.y + box.height * 0.25);
      log.push('   ↳ tapped the field on the phone wheel');
      return;
    }
    const t = info.sheet || '';
    if(/card\?/i.test(t)){ log.push('   ↳ (automatic “show card?” prompt — left alone, it answers itself)'); await sleep(2500); return; }
    if(/over complete|bowler/i.test(t)){
      const okp = await Ph.tap('#sheet-body [data-pick]', { timeout: 4000 }).then(() => true, () => false); await sleep(250);
      if(!okp){ log.push('   ! the bowler list did not open: ' + JSON.stringify(await sheetInfo()) + ' · laptop ' + JSON.stringify(await laptopOpen()) + ' · toasts ' + JSON.stringify(await Ph.evaluate(() => window.__toasts || []))); return; }
      const cur = await L.evaluate(() => state.bowler && state.bowler.name);
      const rows = Ph.locator('#pk .pk-row');
      const n = await rows.count();
      for(let i = 0; i < n; i++){ const txt = await rows.nth(i).textContent(); if(!txt.includes(cur) && !/Bowling/.test(txt)){ await rows.nth(i).tap(); break; } }
      await sleep(400);
      const st = await sheetInfo();
      if(process.env.DBG) console.log('   [dbg after row]', JSON.stringify(st), await Ph.evaluate(() => [...document.querySelectorAll('.show')].map(e => e.id || e.className).join(';')));
      if(st.sheet && /over complete|bowler/i.test(st.sheet)) await Ph.tap('#sheet-body .sb.primary', { timeout: 5000 }).catch(e => log.push('   ! could not press Set Bowler: ' + e.message.split('\n')[0]));
      log.push('   ↳ chose the next bowler on the phone');
      return;
    }
    if(/wicket|dismiss|how out/i.test(t)){
      const b = Ph.locator('#sheet-body [data-op]', { hasText: 'Bowled' }).first();
      if(await b.count()){ await b.tap(); await sleep(250); }
      const c = Ph.locator('#sheet-body .sb.primary').first();
      if(await c.count()) await c.tap();
      log.push('   ↳ Bowled + confirm on the phone');
      return;
    }
    if(/bats|batter|new bat/i.test(t)){
      const p = Ph.locator('#sheet-body [data-pick]').first();
      if(await p.count()){ await p.tap(); await sleep(250); await Ph.locator('#pk .pk-row').first().tap(); await sleep(250); }
      await Ph.tap('#sheet-body .sb.primary');
      log.push('   ↳ chose the new batter on the phone');
      return;
    }
    if(/wide|no.?ball/i.test(t)){
      const z = Ph.locator('#sheet-body [data-op]').filter({ hasText: /\+ ?0$/ }).first();
      if(await z.count()){ const tx = (await z.textContent()).trim(); await z.tap(); log.push('   ↳ pressed “' + tx + '” on the phone'); return; }
    }
    // anything else: its main button
    const c = Ph.locator('#sheet-body .sb.primary').first();
    if(await c.count()){ await c.tap(); log.push('   ↳ pressed “' + ((await c.textContent()) || '').trim().slice(0, 30) + '” on the phone'); return; }
    log.push('   ↳ (nothing to press)');
  }
  async function walk(label, maxSteps){
    const log = [];
    for(let i = 0; i < (maxSteps || 6); i++){
      await qEmpty(); await sleep(700);
      const info = await sheetInfo();
      if(!info.dock && !info.sheet){ log.push(`  ${i + 1}. phone shows nothing more`); break; }
      log.push(`  ${i + 1}. phone shows: ${info.dock ? 'WAGON WHEEL (docked) — ' + info.dock : 'SHEET — ' + info.sheet}`);
      await answer(info, log);
    }
    return log;
  }
  const lastOver = () => L.evaluate(() => {
    const log = state.ballLog || [];
    const e = log[log.length - 1];
    const shotBall = [...log].reverse().find(b => b.shot);
    return { score: `${state.score.runs}/${state.score.wickets} (${state.score.overs}.${state.score.balls})`, bowler: state.bowler && state.bowler.name,
      lastBall: e && { over: e.over, type: e.ballType, runs: e.runs, striker: e.striker, shot: e.shot ? e.shot.zone + '/' + e.shot.depth : null },
      lastShot: shotBall ? { over: shotBall.over, type: shotBall.ballType, striker: shotBall.striker, strikerId: shotBall.strikerId } : null };
  });

  const CASES = [
    ['C1', '6th ball = 2 (wheel applies)', ['2']],
    ['C2', '6th ball = dot (no wheel)', ['0']],
    ['C3', '6th ball = FOUR', ['4']],
    ['C4', '6th ball = SIX', ['6']],
    ['C5', '6th ball = WICKET', ['W']],
    ['C6', 'WIDE after the 5th ball (over not complete), then a 1', ['Wd', '1']],
    ['C7', 'NO-BALL after the 5th ball, then a 2', ['Nb', '2']],
    ['C8', '6th ball = 3, wheel SKIPPED on the phone', ['3'], 'skip'],
    ['C10', '6th ball = 2, phone network drops while the wheel/bowler is up', ['2'], 'drop'],
    ['C11', '6th ball = 2, phone page refreshed while the wheel/bowler is up', ['2'], 'refresh']
  ];
  for(const [id, title, keys, mode] of CASES){
    if(only.length && !only.includes(id)) continue;
    console.log(`\n=== ${id} ${title}`);
    await lapReset();
    for(let i = 0; i < keys.length; i++){
      await tap(keys[i]); await qEmpty(); await sleep(500);
      if(i < keys.length - 1){
        console.log(`  after ${keys[i]}: laptop open ${JSON.stringify(await laptopOpen())} · phone ${JSON.stringify(await sheetInfo())}`);
        (await walk(id, 3)).forEach(l => console.log(l));
      }
    }
    console.log(`  laptop open after the last ball: ${JSON.stringify(await laptopOpen())}`);
    if(mode === 'skip'){
      const info = await sheetInfo();
      if(info.dock){ await Ph.tap('#wwdock .wwd-skip'); console.log('  ↳ Skip pressed on the docked wheel'); }
      else console.log('  (the wheel is not what the phone shows first: ' + JSON.stringify(info) + ' — answering in the phone\'s order, then skipping the wheel when it shows)');
    }
    if(mode === 'drop'){
      console.log('  phone before the drop:', JSON.stringify(await sheetInfo()));
      ppx.kill(); ppx.drop(6000); await sleep(9000);
      await until(async () => (await phoneView()).conn === 'Synced', 20000);
      console.log('  phone after reconnect:', JSON.stringify(await sheetInfo()), (await phoneView()).conn);
    }
    if(mode === 'refresh'){
      console.log('  phone before refresh:', JSON.stringify(await sheetInfo()));
      await Ph.reload(); await until(async () => (await Ph.evaluate(() => window.__crPhone && window.__crPhone.state()[1])) === 'Synced', 15000); await sleep(800);
      console.log('  phone after refresh:', JSON.stringify(await sheetInfo()));
    }
    const log = [];
    for(let i = 0; i < 6; i++){
      await qEmpty(); await sleep(700);
      const info = await sheetInfo();
      if(!info.dock && !info.sheet){ log.push(`  ${i + 1}. phone shows nothing more`); break; }
      log.push(`  ${i + 1}. phone shows: ${info.dock ? 'WAGON WHEEL (docked) — ' + info.dock : 'SHEET — ' + info.sheet}`);
      if(mode === 'skip' && info.dock){ await Ph.tap('#wwdock .wwd-skip'); log.push('   ↳ Skip pressed on the docked wheel'); continue; }
      await answer(info, log);
    }
    log.forEach(l => console.log(l));
    await sleep(600);
    console.log('  result:', JSON.stringify(await lastOver()));
  }
  console.log('\npage errors:', JSON.stringify(R.errors));
  await R.browser.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
