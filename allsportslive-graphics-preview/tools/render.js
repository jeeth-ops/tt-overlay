// Renders the preview graphics to PNG (1920×1080) — preview only.
//   NODE_PATH=$(npm root -g) node allsportslive-graphics-preview/tools/render.js [id-filter]
// A small static server serves this folder only; nothing in the production
// app is loaded, called or changed.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'renders');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json' };

function serve(){
  return new Promise((res) => {
    const srv = http.createServer((req, rsp) => {
      const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const f = path.join(ROOT, u === '/' ? 'gallery/index.html' : u);
      if(!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()){ rsp.writeHead(404); return rsp.end('not found'); }
      rsp.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(rsp);
    }).listen(0, '127.0.0.1', () => res(srv));
  });
}
// the control-centre designs: laptop (Cricket Panel) and phone remote
const CONTROLS = [
  { code: 'CC1', name: 'Laptop Graphics Control Center', variant: 'Dark', version: 'v1', url: 'control/laptop.html?theme=dark', file: 'controls/CC1_laptop-control-center_dark_v1.png', vw: 1920, vh: 1080, sheet: true, w: 1920, h: 1080 },
  { code: 'CC1', name: 'Laptop Graphics Control Center', variant: 'Light', version: 'v1', url: 'control/laptop.html?theme=light', file: 'controls/CC1_laptop-control-center_light_v1.png', vw: 1920, vh: 1080, sheet: true, w: 1920, h: 1080 },
  { code: 'CC2', name: 'Phone Remote · Graphics', variant: 'Dark & light', version: 'v1', url: 'control/phone.html', file: 'controls/CC2_phone-remote_presentation_v1.png', vw: 1920, vh: 1080, sheet: true, w: 1920, h: 1080 },
  { code: 'CC2', name: 'Phone Remote · Graphics', variant: 'Dark · full screen', version: 'v1', url: 'control/phone.html?solo=dark', file: 'controls/CC2_phone-remote_dark_full_v1.png', vw: 390, vh: 844, dpr: 2, full: true, w: 780, h: 0 },
  { code: 'CC2', name: 'Phone Remote · Graphics', variant: 'Light · full screen', version: 'v1', url: 'control/phone.html?solo=light', file: 'controls/CC2_phone-remote_light_full_v1.png', vw: 390, vh: 844, dpr: 2, full: true, w: 780, h: 0 }
];
const fileOf = (g) => `G${String(g.num).padStart(2, '0')}_${g.slug}${g.concept ? '_' + g.concept : ''}${g.variant ? '_' + g.variant.toLowerCase().replace(/[^a-z0-9]+/g, '-') : ''}_${g.version}.png`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if(m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${base}/stage.html`);
  const all = await page.evaluate(() => GFX.list.map((g) => ({ id: g.id, num: g.num, slug: g.slug, concept: g.concept, variant: g.variant, version: g.version, name: g.name, kind: g.kind, status: g.status, note: g.note || '', bg: g.bg || '' })));
  const want = process.argv[2] ? all.filter((g) => g.id.includes(process.argv[2])) : all;
  const done = [];
  for(const g of want){
    await page.goto(`${base}/stage.html?g=${encodeURIComponent(g.id)}&still=1`);
    await page.waitForFunction(() => document.body.dataset.ready === '1');
    await page.waitForTimeout(250);
    const file = fileOf(g);
    await page.screenshot({ path: path.join(OUT, file) });
    if(g.kind === 'overlay'){
      // the same graphic on its own, with a transparent background — what vMix keys
      await page.goto(`${base}/stage.html?g=${encodeURIComponent(g.id)}&still=1&alpha=1&tag=0`);
      await page.waitForFunction(() => document.body.dataset.ready === '1');
      await page.waitForTimeout(150);
      fs.mkdirSync(path.join(OUT, 'alpha'), { recursive: true });
      await page.screenshot({ path: path.join(OUT, 'alpha', file.replace('.png', '_alpha.png')), omitBackground: true });
    }
    done.push(Object.assign({ file }, g));
    console.log('rendered', file);
  }
  // the manifest the gallery reads (all graphics, not only the ones rendered now)
  const graphics = all.map((g) => Object.assign({ file: fileOf(g), alpha: g.kind === 'overlay' ? 'alpha/' + fileOf(g).replace('.png', '_alpha.png') : null }, g));
  const manifest = { rendered: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC', graphics, controls: CONTROLS.map(({ code, name, variant, version, file, sheet, w, h }) => ({ code, name, variant, version, file, sheet: !!sheet, w, h })) };
  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1));
  fs.writeFileSync(path.join(OUT, 'manifest.js'), '/* generated by tools/render.js */\nwindow.MANIFEST = ' + JSON.stringify(manifest) + ';\n');

  // the control-centre designs and the contact sheet (they use the renders above)
  if(!process.argv[2] || process.argv[2] === 'controls'){
    fs.mkdirSync(path.join(OUT, 'controls'), { recursive: true });
    for(const c of CONTROLS){
      const p = await browser.newPage({ viewport: { width: c.vw, height: c.vh }, deviceScaleFactor: c.dpr || 1 });
      p.on('pageerror', (e) => errors.push(c.file + ': ' + e.message));
      await p.goto(`${base}/${c.url}`);
      await p.waitForFunction(() => document.body.dataset.ready === '1');
      await p.waitForTimeout(200);
      await p.screenshot({ path: path.join(OUT, c.file), fullPage: !!c.full });
      await p.close();
      console.log('rendered', c.file);
    }
    const p = await browser.newPage({ viewport: { width: 2400, height: 1200 }, deviceScaleFactor: 1 });
    await p.goto(`${base}/gallery/contact-sheet.html`);
    await p.waitForFunction(() => document.body.dataset.ready === '1');
    await p.waitForTimeout(300);
    await p.screenshot({ path: path.join(OUT, 'contact-sheet_v1.jpg'), fullPage: true, type: 'jpeg', quality: 90 });
    await p.close();
    console.log('rendered contact-sheet_v1.jpg');
  }
  if(errors.length) console.log('PAGE ERRORS', errors.slice(0, 6));
  await browser.close(); srv.close();
})().catch((e) => { console.error(e); process.exit(1); });
