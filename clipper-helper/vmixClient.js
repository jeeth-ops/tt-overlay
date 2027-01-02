// ================================================================
// 🎛️ vMix HTTP API client — used only by the Match Break Highlights
// playout (breakHighlights.js). Nothing else in the Clipper talks to vMix:
// clip cutting still reads vMix's recording file and never sends vMix a
// command.
//
// vMix's Web Controller API (Settings → Web Controller, port 8088 by
// default) takes every command as one GET:
//   /api/?Function=<Name>&Input=<key>&Value=<v>&Duration=<ms>
// and GET /api/ returns the whole state as XML: inputs (key, number, type,
// title, state, position, duration, volume, muted …), the overlay
// channels, and which input is on Program (<active>) and on Preview.
//
// This file is the only place that speaks that protocol. It keeps one
// keep-alive connection, gives every call a short timeout (a hung vMix can
// never hang the playout), and remembers whether the last call worked so
// the operator sees "vMix connected / not reachable" without guessing.
// ================================================================
const http = require('http');

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXml(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return Object.prototype.hasOwnProperty.call(XML_ENTITIES, e) ? XML_ENTITIES[e] : m;
  });
}
function attrs(s) {
  const out = {};
  const re = /([A-Za-z_][\w.-]*)="([^"]*)"/g;
  let m;
  while ((m = re.exec(s))) out[m[1]] = decodeXml(m[2]);
  return out;
}
function tagText(xml, name) {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? decodeXml(m[1]).trim() : null;
}
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const bool = (v) => /^true$/i.test(String(v || ''));

// The vMix XML → a plain object. vMix's XML is flat and regular, so this
// reads it with a few patterns instead of pulling in an XML library (the
// Clipper ships as one .exe with as few dependencies as possible).
function parseState(xml) {
  const text = String(xml || '');
  if (!/<vmix[\s>]/i.test(text)) throw new Error('not a vMix API answer');
  const inputsBlock = (/<inputs>([\s\S]*?)<\/inputs>/.exec(text) || [])[1] || '';
  const inputs = [];
  const inRe = /<input\s([^>]*?)(\/>|>([\s\S]*?)<\/input>)/g;
  let m;
  while ((m = inRe.exec(inputsBlock))) {
    const a = attrs(m[1]);
    const inner = m[3] || '';
    inputs.push({
      key: a.key || '',
      number: num(a.number),
      type: a.type || '',
      title: a.title || '',
      shortTitle: a.shortTitle || '',
      state: a.state || '',
      position: num(a.position) || 0,
      duration: num(a.duration) || 0,
      loop: bool(a.loop),
      muted: bool(a.muted),
      volume: num(a.volume),
      audiobusses: a.audiobusses || '',
      // A Video input's text is its file name; children (titles, lists,
      // layers) are dropped — the playout never needs them.
      text: decodeXml(inner.replace(/<[^>]+>[\s\S]*?<\/[^>]+>|<[^>]+\/>/g, '')).trim(),
    });
  }
  const overlays = {};
  const ovBlock = (/<overlays>([\s\S]*?)<\/overlays>/.exec(text) || [])[1] || '';
  const ovRe = /<overlay\s([^>]*?)(\/>|>([\s\S]*?)<\/overlay>)/g;
  while ((m = ovRe.exec(ovBlock))) {
    const a = attrs(m[1]);
    const n = num(a.number);
    if (n == null) continue;
    const v = num((m[3] || '').trim());
    overlays[n] = v && v > 0 ? v : null;
  }
  const byNumber = new Map(inputs.map((i) => [i.number, i]));
  const byKey = new Map(inputs.map((i) => [i.key, i]));
  const active = num(tagText(text, 'active'));
  const preview = num(tagText(text, 'preview'));
  return {
    version: tagText(text, 'version') || '',
    edition: tagText(text, 'edition') || '',
    inputs,
    byKey,
    byNumber,
    overlays,
    activeNumber: active,
    previewNumber: preview,
    activeKey: (byNumber.get(active) || {}).key || null,
    previewKey: (byNumber.get(preview) || {}).key || null,
    // key of the input on each overlay channel (null = channel empty)
    overlayKeys: Object.fromEntries(Object.entries(overlays).map(([n, v]) => [n, v ? ((byNumber.get(v) || {}).key || null) : null])),
    fadeToBlack: bool(tagText(text, 'fadeToBlack')),
    recording: bool(tagText(text, 'recording')),
    streaming: bool(tagText(text, 'streaming')),
  };
}

// cfg(): { host, port, user, password } read on every call, so a change in
// the operator's vMix settings applies to the very next command.
function createVmixClient(cfg, opts = {}) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
  const callTimeoutMs = opts.callTimeoutMs || 2500;
  const stateTimeoutMs = opts.stateTimeoutMs || 2500;
  const health = { connected: false, lastOkAt: 0, lastError: null, lastErrorAt: 0, version: '', edition: '', failures: 0 };

  function target() {
    const c = cfg() || {};
    const host = String(c.host || '127.0.0.1').trim() || '127.0.0.1';
    const port = Math.min(65535, Math.max(1, Number(c.port) || 8088));
    const headers = {};
    if (c.user || c.password) headers.Authorization = 'Basic ' + Buffer.from(`${c.user || ''}:${c.password || ''}`).toString('base64');
    return { host, port, headers };
  }

  function get(pathAndQuery, timeoutMs) {
    return new Promise((resolve, reject) => {
      const t = target();
      const req = http.request({ host: t.host, port: t.port, path: pathAndQuery, method: 'GET', headers: t.headers, agent }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error(`vMix did not answer within ${timeoutMs} ms`)));
      req.on('error', reject);
      req.end();
    });
  }
  function noteOk() {
    health.connected = true; health.lastOkAt = Date.now(); health.failures = 0;
  }
  function noteFail(err) {
    health.failures++;
    health.lastError = friendlyError(err);
    health.lastErrorAt = Date.now();
    // one slow answer on a busy vMix is not "disconnected"; three in a row is
    if (health.failures >= 3 || /ECONNREFUSED|EHOSTUNREACH|ENOTFOUND|401/.test(String(err && (err.code || err.message)))) health.connected = false;
  }

  // One command. Resolves with vMix's answer text; rejects on no answer or
  // on an HTTP error (vMix answers 500 for an unknown function or input).
  async function call(fn, params = {}) {
    const q = new URLSearchParams({ Function: fn });
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
    let r;
    try {
      r = await get(`/api/?${q.toString()}`, callTimeoutMs);
    } catch (err) { noteFail(err); err.vmixDown = true; throw err; } // no answer at all (not a refusal)
    if (r.status === 401) { const e = new Error('vMix asked for a user name and password (Web Controller password)'); noteFail(e); throw e; }
    noteOk();
    if (r.status !== 200) throw new Error(`vMix refused ${fn}: ${String(r.body || '').trim().slice(0, 160) || 'HTTP ' + r.status}`);
    return r.body;
  }

  async function state() {
    let r;
    try {
      r = await get('/api/', stateTimeoutMs);
    } catch (err) { noteFail(err); err.vmixDown = true; throw err; }
    if (r.status === 401) { const e = new Error('vMix asked for a user name and password (Web Controller password)'); noteFail(e); throw e; }
    if (r.status !== 200) { const e = new Error(`vMix answered HTTP ${r.status}`); noteFail(e); throw e; }
    let s;
    try { s = parseState(r.body); } catch (err) { noteFail(err); throw err; }
    noteOk();
    health.version = s.version; health.edition = s.edition;
    return s;
  }

  return {
    call,
    state,
    health: () => ({ ...health, ...target(), headers: undefined }),
    close: () => agent.destroy(),
  };
}

function friendlyError(err) {
  const code = String((err && err.code) || '');
  const msg = String((err && err.message) || err || '');
  if (code === 'ECONNREFUSED') return 'vMix is not answering on that address — is vMix open, with Settings → Web Controller switched on?';
  if (code === 'EHOSTUNREACH' || code === 'ENOTFOUND') return 'That vMix address cannot be reached from this PC';
  if (/did not answer/.test(msg)) return 'vMix is too slow to answer (busy, or frozen)';
  return msg.slice(0, 200);
}

module.exports = { createVmixClient, parseState, decodeXml };
