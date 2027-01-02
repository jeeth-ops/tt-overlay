/* 🎛️ A stand-in vMix for tests: the Web Controller HTTP API on a local
   port, with inputs that behave the way vMix's do.

   • GET /api/ → the state XML vMix sends (inputs with key, number, type,
     title, state, position, duration, volume, muted; overlays; active;
     preview).
   • GET /api/?Function=…&Input=…&Value=…&Duration=… → the functions the
     Match Break playout uses: AddInput (Video | AudioFile | Browser),
     SetInputName, RemoveInput, Play, Pause, SetPosition, CutDirect, Fade,
     PreviewInput, OverlayInputNIn / OverlayInputNOut, AudioOn / AudioOff,
     AudioAutoOn / AudioAutoOff, SetVolume, SetVolumeFade, LoopOn. Anything
     else answers 500, as vMix does.
   • Media plays in real time: a Running input's position moves with the
     clock and a Video stops as "Completed" on its last frame (vMix holds
     it). A new Video input appears a moment after AddInput, first without
     a duration (still loading), then with the file's real length (read
     with ffmpeg); a file that is missing or not media never loads.
   • A Fade puts the input on Program when the fade ends.
   • Failure: .down() stops answering (connection refused) while media
     keeps playing — exactly what a network drop to the vMix PC looks
     like; .up() answers again on the same port.
   • Everything the playout did is logged: every function, every Program
     change and every volume change, with times.
*/
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

function probeMs(ffmpeg, file) {
  if (!fs.existsSync(file)) return null;
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' });
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.stderr || '');
  if (!m) return null;
  const ms = Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000);
  return ms > 0 ? ms : null;
}
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function createVmixEmulator(opts) {
  opts = opts || {};
  const ffmpeg = opts.ffmpeg || 'ffmpeg';
  const loadMs = opts.loadMs == null ? 250 : opts.loadMs;
  const inputs = [];
  let active = null, preview = null;
  const overlays = { 1: null, 2: null, 3: null, 4: null };
  const log = [];          // { at, fn, q, key, title, permanent, type } — the input as it was when the call came
  const hooks = [];         // { fn, match, cb } run once, after vMix answered that function
  const dupAdds = [];      // AddInput of a file that already had an input (or one on its way)
  const pendingAdds = new Set();
  const program = [];      // { at, key, title }
  const volumes = [];      // { at, key, title, level }
  let server = null, port = opts.port || 0, isDown = false;
  const sockets = new Set();
  const timers = new Set();
  const later = (ms, fn) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };

  function now() { return Date.now(); }
  function byKey(k) { return inputs.find((i) => i.key === k) || null; }
  function find(ref) {
    if (ref == null || ref === '') return null;
    const s = String(ref);
    return byKey(s) || inputs.find((i) => String(i.number) === s) || inputs.find((i) => i.title === s) || null;
  }
  function renumber() { inputs.forEach((i, n) => { i.number = n + 1; }); }
  function settle(i) {
    if (i.state !== 'Running') return;
    const t = now();
    i.pos += t - i.since;
    i.since = t;
    if (i.dur > 0 && i.pos >= i.dur) {
      if (i.loop) i.pos = i.pos % i.dur;
      else { i.pos = i.dur; i.state = i.type === 'Video' || i.type === 'AudioFile' ? 'Completed' : 'Paused'; }
    }
  }
  function volumeOf(i) {
    if (!i.fade) return i.volume;
    const t = now();
    const f = i.fade;
    if (t >= f.end) { i.volume = f.to; i.fade = null; return i.volume; }
    return Math.round(f.from + (f.to - f.from) * ((t - f.start) / (f.end - f.start)));
  }
  function setProgram(key) {
    active = key;
    const i = byKey(key);
    program.push({ at: now(), key, title: i ? i.title : null });
  }
  function noteVolume(i, level) { volumes.push({ at: now(), key: i.key, title: i.title, level }); }
  function add(type, value, title) {
    const key = crypto.randomUUID();
    const rec = { key, number: 0, type, title: title || path.basename(value), path: value, state: 'Paused', pos: 0, dur: 0, since: now(), loop: false, muted: false, volume: 100, audioAuto: type === 'Video', fade: null, loaded: false, permanent: !!opts.permanentAdd };
    inputs.push(rec);
    renumber();
    return rec;
  }
  // the inputs a real show already has (cameras, the score overlay …)
  function addPermanent(type, title, extra) {
    const rec = add(type, title, title);
    Object.assign(rec, { loaded: true, permanent: true }, extra || {});
    return rec;
  }

  function xml() {
    inputs.forEach(settle);
    const inp = inputs.map((i) => {
      const a = `key="${i.key}" number="${i.number}" type="${esc(i.type)}" title="${esc(i.title)}" shortTitle="${esc(i.title)}" state="${i.state}" position="${Math.round(i.pos)}" duration="${Math.round(i.dur)}" loop="${i.loop ? 'True' : 'False'}" muted="${i.muted ? 'True' : 'False'}" volume="${volumeOf(i)}" balance="0" solo="False" audiobusses="M"`;
      return `<input ${a}>${esc(i.type === 'Browser' ? i.path : path.basename(i.path || i.title))}</input>`;
    }).join('\n');
    const num = (k) => { const i = byKey(k); return i ? i.number : 0; };
    const ov = Object.keys(overlays).map((n) => (overlays[n] && byKey(overlays[n]) ? `<overlay number="${n}">${num(overlays[n])}</overlay>` : `<overlay number="${n}" />`)).join('\n');
    return `<vmix>\n<version>27.0.0.49</version>\n<edition>4K</edition>\n<preset>C:\\Shows\\test.vmix</preset>\n<inputs>\n${inp}\n</inputs>\n<overlays>\n${ov}\n</overlays>\n<preview>${num(preview)}</preview>\n<active>${num(active)}</active>\n<fadeToBlack>False</fadeToBlack>\n<recording>False</recording>\n<external>False</external>\n<streaming>False</streaming>\n<playList>False</playList>\n<multiCorder>False</multiCorder>\n<fullscreen>False</fullscreen>\n<audio><master volume="100" muted="False" /></audio>\n</vmix>`;
  }

  function fn(name, q) {
    const i = find(q.get('Input'));
    const need = () => { if (!i) throw new Error('Input not found'); return i; };
    const value = q.get('Value');
    let m;
    switch (name) {
      case 'AddInput': {
        const [type, ...rest] = String(value || '').split('|');
        const target = rest.join('|');
        if (type === 'Browser') { later(loadMs, () => { const r = add('Browser', target, target); r.loaded = true; }); return; }
        if (type !== 'Video' && type !== 'AudioFile') throw new Error('Unsupported input type');
        if (pendingAdds.has(target) || inputs.some((x) => x.path === target)) dupAdds.push({ at: now(), path: target });
        pendingAdds.add(target);
        // vMix adds the input, then loads the file; a file it cannot open never gets a length
        later(Math.round(loadMs * 0.5), () => {
          pendingAdds.delete(target);
          const r = add(type, target, path.basename(target));
          later(loadMs, () => { const d = probeMs(ffmpeg, target); if (d) { r.dur = d; r.loaded = true; } });
        });
        return;
      }
      case 'SetInputName': need().title = String(value || ''); return;
      case 'RemoveInput': {
        const r = need();
        if (active === r.key) active = null;
        if (preview === r.key) preview = null;
        for (const n of Object.keys(overlays)) if (overlays[n] === r.key) overlays[n] = null;
        inputs.splice(inputs.indexOf(r), 1);
        r.removedAt = now();
        renumber();
        return;
      }
      case 'Play': { const r = need(); settle(r); if (r.state === 'Completed' && !r.loop) { r.pos = 0; } r.state = 'Running'; r.since = now(); return; }
      case 'Pause': { const r = need(); settle(r); if (r.state === 'Running') r.state = 'Paused'; return; }
      case 'SetPosition': { const r = need(); settle(r); r.pos = Math.max(0, Math.min(r.dur || 0, Number(value) || 0)); if (r.state === 'Completed') r.state = 'Paused'; r.since = now(); return; }
      case 'CutDirect': setProgram(need().key); return;
      case 'Cut': { if (preview) setProgram(preview); return; }
      case 'Fade': { const r = need(); const d = Number(q.get('Duration')) || 500; later(d, () => { if (byKey(r.key)) setProgram(r.key); }); return; }
      case 'PreviewInput': preview = need().key; return;
      case 'LoopOn': need().loop = true; return;
      case 'LoopOff': need().loop = false; return;
      case 'AudioOn': need().muted = false; return;
      case 'AudioOff': need().muted = true; return;
      case 'AudioAutoOn': need().audioAuto = true; return;
      case 'AudioAutoOff': need().audioAuto = false; return;
      case 'SetVolume': { const r = need(); r.fade = null; r.volume = Math.max(0, Math.min(100, Math.round(Number(value) || 0))); noteVolume(r, r.volume); return; }
      case 'SetVolumeFade': {
        const r = need();
        const [v, ms] = String(value || '').split(',').map(Number);
        const from = volumeOf(r);
        r.fade = { from, to: Math.max(0, Math.min(100, Math.round(v))), start: now(), end: now() + (ms || 0) };
        noteVolume(r, r.fade.to);
        return;
      }
      default:
        if ((m = /^OverlayInput([1-4])(In|Out|Off)?$/.exec(name))) {
          const ch = m[1];
          if (m[2] === 'Out' || m[2] === 'Off') { overlays[ch] = null; return; }
          const r = need();
          overlays[ch] = m[2] === 'In' ? r.key : (overlays[ch] === r.key ? null : r.key);
          return;
        }
        throw new Error('Function not found');
    }
  }

  function handler(req, res) {
    const u = new URL(req.url, 'http://x');
    if (u.pathname !== '/api' && u.pathname !== '/api/') { res.writeHead(404); res.end(); return; }
    if (opts.password) {
      const want = 'Basic ' + Buffer.from(`${opts.user || ''}:${opts.password}`).toString('base64');
      if (req.headers.authorization !== want) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="vMix"' }); res.end('Unauthorized'); return; }
    }
    const name = u.searchParams.get('Function');
    if (!name) { res.writeHead(200, { 'Content-Type': 'text/xml' }); res.end(xml()); return; }
    const t = u.searchParams.get('Input') ? find(u.searchParams.get('Input')) : null;
    log.push({ at: now(), fn: name, q: Object.fromEntries(u.searchParams), key: t ? t.key : null, title: t ? t.title : null, permanent: t ? !!t.permanent : null, type: t ? t.type : null });
    try { fn(name, u.searchParams); res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('Function completed successfully.'); }
    catch (err) { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end(err.message); }
    // a test's one-shot hook: e.g. lose the network right after vMix took an AddInput
    const hook = hooks.findIndex((h) => h.fn === name && (!h.match || h.match(u.searchParams)));
    if (hook >= 0) { const h = hooks.splice(hook, 1)[0]; setImmediate(() => h.cb(u.searchParams)); }
  }

  function listen() {
    return new Promise((resolve, reject) => {
      server = http.createServer(handler);
      server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => { port = server.address().port; resolve(port); });
    });
  }

  return {
    start: listen,
    get port() { return port; },
    // network to the vMix PC lost (media keeps playing in vMix)
    down() { if (isDown) return Promise.resolve(); isDown = true; for (const s of sockets) s.destroy(); return new Promise((r) => server.close(() => r())); },
    up() { if (!isDown) return Promise.resolve(); isDown = false; return listen(); },
    stop() { for (const t of timers) clearTimeout(t); for (const s of sockets) s.destroy(); return new Promise((r) => (server && !isDown ? server.close(() => r()) : r())); },
    addPermanent,
    input: (ref) => { const i = find(ref); if (i) settle(i); return i; },
    inputs: () => { inputs.forEach(settle); return inputs.slice(); },
    get active() { return active; },
    set active(k) { setProgram(k); },
    get preview() { return preview; },
    set preview(k) { preview = k; },
    overlays,
    overlay: (n, key) => { overlays[n] = key; },
    volumeOf: (i) => volumeOf(i),
    log, program, volumes, dupAdds,
    after: (fnName, match, cb) => { hooks.push({ fn: fnName, match, cb }); },
    calls: (name) => log.filter((l) => l.fn === name),
  };
}

module.exports = { createVmixEmulator, probeMs };
