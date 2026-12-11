// Diagnosis 5: two phones on one match, accidental double taps, phone + laptop at once.
const { rig, sleep, until } = require('./remote-rig.js');
(async () => {
  const R = await rig({ overs: 50 });
  const { L, Ph, browser } = R;
  const { devices } = require(require.resolve('playwright', { paths: [require('path').resolve(__dirname, '../../..'), require('child_process').execSync('npm root -g').toString().trim()] }));
  await L.evaluate(() => { state.wagonWheelOn = false; saveLocal(); });
  // second phone: a new QR from the laptop
  await L.click('#cr-remote-btn');
  await sleep(600);
  const link2 = await until(() => L.evaluate(() => document.getElementById('cr-link') && document.getElementById('cr-link').value), 8000);
  await L.evaluate(() => { const o = document.getElementById('cr-remote-overlay'); if(o) o.classList.remove('show'); });
  console.log('second QR is a new link:', link2 !== R.link);
  const c2 = await browser.newContext(Object.assign({}, devices['iPhone 13']));
  await c2.route('**/*', (r) => { const u = r.request().url(); if(u.startsWith('http://127.0.0.1:')) return r.continue(); return r.fulfill({ status: 200, contentType: 'text/css', body: '' }); });
  const P2 = await c2.newPage();
  await P2.goto(link2);
  console.log('phone 2 synced:', !!(await until(() => P2.evaluate(() => window.__crPhone && window.__crPhone.state()[1] === 'Synced'), 15000)));
  console.log('phone 1 still synced:', JSON.stringify(await Ph.evaluate(() => window.__crPhone.state())));
  const n = () => L.evaluate(() => (state.ballLog || []).length);
  const settle = async () => { for(const p of [Ph, P2]) await until(async () => (await p.evaluate(() => window.__crPhone.queue.length)) === 0, 15000, 30); await sleep(600); };
  const sheet = (p) => p.evaluate(() => { const d = document.getElementById('dlg'); if(d.classList.contains('show')) return 'DIALOG: ' + (d.textContent || '').replace(/\s+/g, ' ').slice(0, 260); return document.getElementById('sheet').classList.contains('show') ? (document.getElementById('sheet-body').textContent || '').replace(/\s+/g, ' ').slice(0, 220) : null; });
  const cancelDlg = async () => { for(const p of [Ph, P2]) if(await p.evaluate(() => document.getElementById('dlg').classList.contains('show'))) { await p.tap('#dlg-no'); await sleep(300); } };
  await Ph.evaluate(() => { window.__toasts = []; new MutationObserver((ms) => ms.forEach(m => m.addedNodes.forEach(x => x.textContent && window.__toasts.push(x.textContent.trim())))).observe(document.getElementById('toasts'), { childList: true }); });
  await P2.evaluate(() => { window.__toasts = []; new MutationObserver((ms) => ms.forEach(m => m.addedNodes.forEach(x => x.textContent && window.__toasts.push(x.textContent.trim())))).observe(document.getElementById('toasts'), { childList: true }); });
  const toasts = async () => ({ p1: await Ph.evaluate(() => window.__toasts.splice(0)), p2: await P2.evaluate(() => window.__toasts.splice(0)) });

  console.log('\n=== D1 accidental double tap on one phone (two taps 60 ms apart on “1”)');
  let n0 = await n();
  await Ph.tap('#pad [data-ball="1"]'); await sleep(60); await Ph.tap('#pad [data-ball="1"]');
  await settle();
  console.log('  balls added on the laptop:', (await n()) - n0, '· phone 1 sheet:', await sheet(Ph), '· toasts', JSON.stringify(await toasts()));

  console.log('\n=== D2 both phones press “1” at the same moment');
  n0 = await n();
  await Promise.all([Ph.tap('#pad [data-ball="1"]'), P2.tap('#pad [data-ball="1"]')]);
  await settle();
  console.log('  balls added:', (await n()) - n0, '· phone 1 sheet:', await sheet(Ph), '· phone 2 sheet:', await sheet(P2), '· toasts', JSON.stringify(await toasts()));
  await cancelDlg(); await settle();
  console.log('  after Cancel on the dialog · balls added:', (await n()) - n0);

  console.log('\n=== D3 phone 1 presses “4” while phone 2 presses “WICKET”');
  n0 = await n();
  await Promise.all([Ph.tap('#pad [data-ball="4"]'), P2.tap('#pad [data-ball="W"]')]);
  await settle();
  console.log('  balls added:', (await n()) - n0, '· laptop open:', JSON.stringify(await R.laptopOpen()), '· phone 1 sheet:', await sheet(Ph), '· phone 2 sheet:', await sheet(P2), '· toasts', JSON.stringify(await toasts()));
  await cancelDlg();
  await L.evaluate(() => { if(typeof closeWicketModal === 'function') closeWicketModal(); else document.getElementById('wd-overlay').classList.remove('show'); });
  await settle(); await sleep(800);
  console.log('  after closing the wicket window on the laptop · phone 1:', await sheet(Ph), '· phone 2:', await sheet(P2));

  console.log('\n=== D4 both phones press WIDE at the same moment');
  n0 = await n();
  await Promise.all([Ph.tap('#pad [data-ball="Wd"]'), P2.tap('#pad [data-ball="Wd"]')]);
  await settle();
  console.log('  balls added:', (await n()) - n0, '· laptop open:', JSON.stringify(await R.laptopOpen()), '· phone 1:', await sheet(Ph), '· phone 2:', await sheet(P2), '· toasts', JSON.stringify(await toasts()));
  await Ph.locator('#sheet-body [data-op]').filter({ hasText: /^Cancel$/ }).first().tap().catch(e => console.log('  cancel failed', e.message.split('\n')[0]));
  await settle(); await sleep(800);
  console.log('  after Cancel · laptop open:', JSON.stringify(await R.laptopOpen()), '· phone 1:', await sheet(Ph), '· phone 2:', await sheet(P2));

  console.log('\n=== D5 phone 1 presses “2” while the laptop operator scores “1” on the laptop');
  n0 = await n();
  await Promise.all([Ph.tap('#pad [data-ball="2"]'), L.evaluate(() => recordBall('1'))]);
  await settle();
  await sleep(300);
  console.log('  balls added:', (await n()) - n0, '· last two:', await L.evaluate(() => state.ballLog.slice(-2).map(b => b.ballType).join(',')), '· phone 1 sheet:', await sheet(Ph), '· toasts', JSON.stringify(await toasts()));

  await cancelDlg(); await settle();
  console.log('\n=== D5b phone 1 is OFFLINE, presses “3” (saved on the phone); meanwhile the laptop scores “0”; phone back online');
  n0 = await n();
  await Ph.context().setOffline(true); await sleep(1500);
  await Ph.tap('#pad [data-ball="3"]'); await sleep(300);
  await L.evaluate(() => recordBall('0')); await sleep(500);
  await Ph.context().setOffline(false);
  await until(async () => (await Ph.evaluate(() => window.__crPhone.state()[1])) !== 'Reconnecting', 20000);
  await sleep(4000);
  console.log('  balls added:', (await n()) - n0, '· phone 1:', await sheet(Ph), '· queue', await Ph.evaluate(() => window.__crPhone.queue.map(i => i.state).join(',')));
  await cancelDlg(); await settle();
  console.log('  after “Don’t score it” · balls added:', (await n()) - n0, '· toasts', JSON.stringify(await toasts()));

  console.log('\n=== D6 phone 2 presses UNDO right after phone 1 scored a ball');
  await Ph.evaluate(() => {}); n0 = await n();
  console.log('  before: phone 2 sheet:', await sheet(P2));
  await Ph.tap('#pad [data-ball="0"]'); await sleep(40);
  const undo = P2.locator('[data-act="undo"], #undo, button:has-text("Undo")').first();
  console.log('  undo on phone 2 found:', await undo.count());
  if(await undo.count()){ await undo.tap({ timeout: 5000 }).catch(e => console.log('  undo tap failed:', e.message.split('\n').slice(0, 1).join(''))); await sleep(500); console.log('  after Undo tap · phone 2:', await sheet(P2)); if(await P2.evaluate(() => document.getElementById('dlg').classList.contains('show'))){ await P2.tap('#dlg-yes'); } await settle(); }
  await sleep(500);
  console.log('  balls after:', (await n()) - n0, '· phone 2 sheet/dlg:', await sheet(P2), await P2.evaluate(() => { const d = document.getElementById('dlg'); return d && d.classList.contains('show') ? d.textContent.replace(/\s+/g, ' ').slice(0, 200) : null; }), '· toasts', JSON.stringify(await toasts()));

  console.log('\npage errors:', JSON.stringify(R.errors));
  await browser.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
