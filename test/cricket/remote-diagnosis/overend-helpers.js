// The end of an over, seen from the phone: what step the phone shows, what the
// laptop shows on top, and how an operator answers each step on the phone.
// Shared by remote-overend-test.js and remote-next-test.js.
const { sleep, until } = require('./remote-rig.js');

const STEP_OF_OVERLAY = { 'ww-overlay': 'shot', 'newover-modal-overlay': 'bowler', 'midover-bowler-overlay': 'bowler',
  'wd-overlay': 'wicket', 'wicket-modal-overlay': 'wicket', 'caught-modal-overlay': 'wicket', 'stumped-modal-overlay': 'wicket', 'runout-modal-overlay': 'wicket',
  'newbat-modal-overlay': 'batter', 'extras-modal-overlay': 'extras', 'auto-card-modal-overlay': 'card' };

function overEnd(R){
  const { L, Ph } = R;
  const qEmpty = () => until(async () => (await Ph.evaluate(() => window.__crPhone.queue.length)) === 0, 15000, 30);
  // what the phone shows now, as a step
  const phoneStep = () => Ph.evaluate(() => {
    if(document.getElementById('wwdock').classList.contains('show')) return 'shot';
    // the pitch, a phone-only step after the shot (a ball scored on the phone, the pitch map on)
    const pd = document.getElementById('pmdock');
    if(pd && pd.classList.contains('show')) return 'pitch';
    const sh = document.getElementById('sheet');
    if(!sh.classList.contains('show')) return null;
    const t = (document.querySelector('#sheet-body h3') || {}).textContent || '';
    if(/card\?/i.test(t)) return 'card';
    if(/where did it go|wagon/i.test(t)) return 'shot';
    if(/where did it pitch/i.test(t)) return 'pitch';
    if(/over complete|bowler/i.test(t)) return 'bowler';
    if(/wicket|dismiss|how out/i.test(t)) return 'wicket';
    if(/bats|batter/i.test(t)) return 'batter';
    if(/wide|no.?ball/i.test(t)) return 'extras';
    return 'other:' + t;
  });
  // what the laptop operator sees on top (highest z-index, then the last in the page)
  const laptopTop = () => L.evaluate((map) => {
    const els = [...document.querySelectorAll('[id$="overlay"].show')].filter(e => e.id !== 'cr-remote-overlay');
    let top = null, z = -Infinity;
    els.forEach(e => { const zi = Number(getComputedStyle(e).zIndex) || 0; if(zi >= z){ z = zi; top = e; } });
    return top ? (map[top.id] || top.id) : null;
  }, STEP_OF_OVERLAY);
  const lastBall = () => L.evaluate(() => { const l = state.ballLog || []; const e = l[l.length - 1]; return e ? { id: e.deliveryId, over: e.over, kind: e.ballType, striker: e.striker, strikerId: e.strikerId, shot: e.shot ? e.shot.zone + '/' + e.shot.depth : null } : null; });
  const ballById = (id) => L.evaluate((id) => { const e = (state.ballLog || []).find(b => b.deliveryId === id); return e ? { over: e.over, striker: e.striker, strikerId: e.strikerId, shot: e.shot ? e.shot.zone + '/' + e.shot.depth : null, x: e.shot && e.shot.x, y: e.shot && e.shot.y } : null; }, id);
  async function toFifthBall(){
    for(let guard = 0; guard < 40; guard++){
      const st = await L.evaluate(() => {
        const open = [...document.querySelectorAll('[id$="overlay"].show')].map(e => e.id).filter(id => id !== 'cr-remote-overlay');
        if(open.includes('ww-overlay')) closeWagonWheel();
        // (the pitch map on: the laptop's own pitch popup after its ball — skipped, as an operator would)
        if(open.includes('pmap-quick-overlay')) try{ pmapUI().closeQuick(); }catch(e){}
        if(open.includes('newover-modal-overlay')){ closeNewOverModal(); const b = state.bowler && state.bowler.id === 'b2' ? ['Lalit', 'b1'] : ['Manav', 'b2']; setLiveBowler(b[0], b[1]); renderPanel(); }
        const left = [...document.querySelectorAll('[id$="overlay"].show')].map(e => e.id).filter(id => id !== 'cr-remote-overlay');
        return { left, balls: state.score.balls };
      });
      if(st.left.length){ await sleep(300); continue; }
      if(st.balls === 5) break;
      await L.evaluate(() => recordBall('0'));
      await sleep(100);
    }
    await sleep(900);
  }
  async function tapWheel(fx, fy){
    const box = await Ph.locator('#wwdock svg#ww').boundingBox();
    await Ph.mouse.click(box.x + box.width * (fx || 0.72), box.y + box.height * (fy || 0.25));
  }
  // the pitch: a tap on the drawing (good length, off stump by default), docked or in the sheet
  async function tapPitch(x, y){
    const pt = await Ph.evaluate(([x, y]) => {
      const svg = document.querySelector('#pmdock.show .pms-pitch svg.pmap-svg') || document.querySelector('#sheet.show .pms-pitch svg.pmap-svg'), PM = window.PitchMap;
      if(!svg || !PM) return null;
      const r = svg.getBoundingClientRect(), vb = PM.viewBox('batting', true);
      const s = Math.min(r.width / vb.w, r.height / vb.h);
      const ox = r.left + (r.width - vb.w * s) / 2, oy = r.top + (r.height - vb.h * s) / 2;
      const [u, v] = PM.toView(x, y);
      return [ox + (u - vb.x) * s, oy + (v - vb.y) * s];
    }, [x == null ? -0.1 : x, y == null ? 6.5 : y]);
    if(pt) await Ph.touchscreen.tap(pt[0], pt[1]);
    return !!pt;
  }
  async function answer(step){
    if(step === 'shot'){ await tapWheel(); return; }
    if(step === 'pitch'){
      await until(() => Ph.evaluate(() => !!document.querySelector('#pmdock.show .pms-pitch svg.pmap-svg, #sheet.show .pms-pitch svg.pmap-svg')), 6000, 40);
      await sleep(350);   // the dock settles (a fade of .3 s)
      await tapPitch(); return;
    }
    if(step === 'bowler'){
      await Ph.tap('#sheet-body [data-pick]', { timeout: 4000 }); await sleep(250);
      const cur = await L.evaluate(() => state.bowler && state.bowler.name);
      const rows = Ph.locator('#pk .pk-row'); const n = await rows.count();
      for(let i = 0; i < n; i++){ const t = await rows.nth(i).textContent(); if(!t.includes(cur) && !/Bowling/.test(t)){ await rows.nth(i).tap(); break; } }
      await sleep(350);
      await Ph.tap('#sheet-body .sb.primary', { timeout: 4000 }).catch(() => {});
      return;
    }
    if(step === 'wicket'){
      await Ph.locator('#sheet-body [data-op]', { hasText: 'Bowled' }).first().tap(); await sleep(250);
      await Ph.locator('#sheet-body .sb.primary').first().tap(); return;
    }
    if(step === 'batter'){
      const p = Ph.locator('#sheet-body [data-pick]').first();
      if(await p.count()){ await p.tap(); await sleep(250); await Ph.locator('#pk .pk-row').first().tap(); await sleep(250); }
      await Ph.tap('#sheet-body .sb.primary'); return;
    }
    if(step === 'extras'){ await Ph.locator('#sheet-body [data-op]').filter({ hasText: /\+ ?0$/ }).first().tap(); return; }
    if(step === 'card'){ await sleep(2500); return; }   // the automatic “show card?” prompt answers itself
  }
  // answer everything the phone shows, in its order; record the order and whether the laptop's top matched
  async function walk(opts){
    opts = opts || {};
    const order = [], mismatches = [];
    for(let i = 0; i < 8; i++){
      await qEmpty();
      // a picked shot closes the laptop's wheel 0.7 s later, then the next step shows
      const step = await until(phoneStep, 2600, 100);
      if(!step) break;
      if(step !== 'card'){
        // the pitch is the phone's own step: the laptop already shows what comes after it
        const lt = await laptopTop();
        if(step !== 'pitch' && lt !== step) mismatches.push(`phone ${step} / laptop ${lt}`);
        order.push(step);
      }
      if(!(opts.onStep && await opts.onStep(step, order.length))) await answer(step);
      // the answered step leaves the phone first (a picked shot stays on screen until the laptop closes its wheel)
      await until(async () => (await phoneStep()) !== step, 5000, 80);
    }
    return { order, mismatches };
  }
  return { phoneStep, laptopTop, lastBall, ballById, toFifthBall, tapWheel, tapPitch, answer, walk, qEmpty };
}
module.exports = { overEnd, STEP_OF_OVERLAY };
