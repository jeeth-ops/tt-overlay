// Diagnosis 1: the last ball of an over pressed on the PHONE — what the
// phone shows first (wagon wheel or next bowler), and what the laptop shows.
const { rig, sleep, until } = require('./remote-rig.js');
(async () => {
  const R = await rig({ overs: 5 });
  const { L, Ph, tap, phoneView, laptopOpen } = R;
  const log = (t, v) => console.log(t.padEnd(46), JSON.stringify(v));
  for(const k of ['0', '0', '0', '0', '0']){ await tap(k); await until(async () => (await phoneView()).queue === 0, 5000); }
  log('after 5 dots, phone', await phoneView());
  await tap('4');   // the 6th legal ball: a FOUR → wheel qualifies, over complete
  await until(async () => (await phoneView()).queue === 0, 5000);
  await sleep(400);
  log('6th ball = 4 · laptop overlays open', await laptopOpen());
  log('6th ball = 4 · laptop topmost (z-index)', await L.evaluate(() => { const els = [...document.querySelectorAll('[id$="overlay"].show')].filter(e => e.id !== 'cr-remote-overlay'); return els.map(e => [e.id, getComputedStyle(e).zIndex]); }));
  log('6th ball = 4 · PHONE shows', await phoneView());
  await Ph.screenshot({ path: require('path').join(require('os').tmpdir(), 'diag-ww-phone-1.png') });
  await L.screenshot({ path: require('path').join(require('os').tmpdir(), 'diag-ww-laptop-1.png') });
  // the phone answers what it shows: pick the bowler on the phone
  console.log(JSON.stringify(R.errors));
  await R.browser.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
