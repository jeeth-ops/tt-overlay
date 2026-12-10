// ⚡ LIVE SYNC — the cricket score as "what changed" (live-sync.js), from the
// panel to the server and from the server to every overlay:
//   A. the codec: every state comes out byte for byte the state that went in
//      (random states and every kind of change, key order included), a ball
//      is a few hundred bytes whatever the size of the match, and a receiver
//      never takes a message that does not fit (wrong base, length, text, …)
//   B. the page glue (attach / uploader) on a stand-in socket
//   C. the REAL server.js: an overlay that takes patches and one that does
//      not (open in vMix since before the update) get the very same state on
//      every ball; the panel sends patches only once the server says so; a
//      page that joins mid-match, asks again, or sends a patch the server
//      cannot place; a page in another room; a locked match
//
//   node test/cricket/live-sync-test.js
const http = require('http');
const crypto = require('crypto');
const LiveSync = require('../../live-sync.js');

let pass = 0, fail = 0;
function ok(name, cond, info){
  if(cond){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (info !== undefined ? ' :: ' + info : '')); }
}
function eq(name, a, b){
  const A = JSON.stringify(a), B = JSON.stringify(b);
  ok(name, A === B, `got ${A && A.slice(0, 300)} expected ${B && B.slice(0, 300)}`);
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function until(what, cond, ms){
  const end = Date.now() + (ms || 5000);
  while(!cond()){
    if(Date.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(5);
  }
}
// over the wire: socket.io sends a message as JSON
const wire = (m) => (m == null ? m : JSON.parse(JSON.stringify(m)));
const text = (o) => JSON.stringify(o);
const bytes = (o) => Buffer.byteLength(JSON.stringify(o));
const clone = (o) => JSON.parse(JSON.stringify(o));
// the length a receiver counts for a state of these entries (key → value text, or → [entry texts])
const nOf = (o) => Object.keys(o).reduce((n, k) => n + k.length + (Array.isArray(o[k]) ? 2 + o[k].reduce((x, t) => x + t.length, 0) + Math.max(0, o[k].length - 1) : o[k].length), 0);

/* ------------------------------------------------------------------ */
/* random states                                                       */
/* ------------------------------------------------------------------ */
function rng(seed){
  return function(){
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// an own property whatever the key (a state parsed from JSON can have one
// called __proto__)
const put = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
const CHARS = ['a', 'Z', '0', ' ', '"', '\\', '\n', '\t', 'é', 'अ', '🏏', ' ', '<', '/', '\ud83c'];
const KEYS = ['score', 'ballLog', 'thisOver', 'striker', 'teamA', 'logo', 'x', 'y', '__proto__', 'constructor', 'toString', '1', '02', '', 'a b', 'ключ', '"q"'];
function rstr(R, n){ let s = ''; const len = Math.floor(R() * (n || 12)); for(let i = 0; i < len; i++) s += CHARS[Math.floor(R() * CHARS.length)]; return s; }
function rval(R, depth){
  const p = R();
  if(depth <= 0 || p < 0.45){
    const q = R();
    if(q < 0.2) return Math.floor(R() * 1000) - 200;
    if(q < 0.3) return R() * 100;
    if(q < 0.36) return R() < 0.5;
    if(q < 0.42) return null;
    if(q < 0.44) return 1e21 * R();
    return rstr(R);
  }
  if(p < 0.72){ const a = []; const n = Math.floor(R() * 6); for(let i = 0; i < n; i++) a.push(rval(R, depth - 1)); return a; }
  const o = {}; const n = Math.floor(R() * 5);
  for(let i = 0; i < n; i++) put(o, KEYS[Math.floor(R() * KEYS.length)], rval(R, depth - 1));
  return o;
}
function rstate(R){
  const o = {};
  const n = 3 + Math.floor(R() * 8);
  for(let i = 0; i < n; i++) put(o, KEYS[Math.floor(R() * KEYS.length)], rval(R, 3));
  const log = () => Array.from({ length: Math.floor(R() * 30) }, () => rval(R, 2));
  if(R() < 0.7){
    if(R() < 0.5){ const first = put({}, 'ballLog', log()); Object.keys(o).forEach(k => put(first, k, o[k])); return first; }   // the list before the rest
    o.ballLog = log();
  }
  return o;
}
// one change of the kind a panel makes
function mutate(R, st){
  const keys = Object.keys(st);
  const k = keys.length ? keys[Math.floor(R() * keys.length)] : 'x';
  const p = R();
  if(p < 0.25){ put(st, k, rval(R, 3)); return 'value'; }                       // a value changes
  if(p < 0.4){ if(!Array.isArray(st.ballLog)) st.ballLog = []; st.ballLog.push(rval(R, 2)); return 'append'; }   // a ball
  if(p < 0.5){ if(Array.isArray(st.ballLog) && st.ballLog.length) st.ballLog.pop(); return 'undo'; }              // an Undo
  if(p < 0.57){ if(Array.isArray(st.ballLog) && st.ballLog.length) st.ballLog[st.ballLog.length - 1] = rval(R, 2); return 'edit-last'; }
  if(p < 0.62){ if(Array.isArray(st.ballLog) && st.ballLog.length > 2) st.ballLog.splice(Math.floor(R() * st.ballLog.length), 1); return 'remove-inside'; }
  if(p < 0.7){ delete st[k]; return 'delete'; }
  if(p < 0.76){ put(st, KEYS[Math.floor(R() * KEYS.length)] + Math.floor(R() * 4), rval(R, 2)); return 'add'; }
  if(p < 0.8){ st[k] = undefined; return 'undefined'; }
  if(p < 0.84){ st[k] = () => 1; return 'function'; }
  if(p < 0.9){                                                                     // the same keys, another order
    const e = Object.keys(st).map(x => [x, st[x]]);
    for(let i = e.length - 1; i > 0; i--){ const j = Math.floor(R() * (i + 1)); [e[i], e[j]] = [e[j], e[i]]; }
    Object.keys(st).forEach(x => delete st[x]);
    e.forEach(([x, v]) => put(st, x, v));
    return 'reorder';
  }
  if(p < 0.95){ if(typeof st.logo === 'string') st.logo += 'A'; else st.logo = 'data:image/png;base64,' + 'Q'.repeat(3000); return 'logo'; }
  if(Array.isArray(st[k])){ st[k] = { was: 'array' }; return 'array-to-object'; }
  st[k] = [st[k], rval(R, 1)]; return 'to-array';
}

/* ------------------------------------------------------------------ */
/* a T20 match, the way the panel keeps it                             */
/* ------------------------------------------------------------------ */
function logo(seed, kb){
  const R = rng(seed), A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let s = 'data:image/png;base64,';
  for(let i = 0; i < kb * 1024; i++) s += A[Math.floor(R() * 64)];
  return s;
}
function newMatch(){
  const squad = (t, name) => Array.from({ length: 11 }, (_, i) => ({ id: t + i, name: name + ' ' + (i + 1), role: i < 6 ? 'Batter' : 'Bowler' }));
  const A = squad('a', 'Lions player'), B = squad('b', 'Tigers player');
  return {
    leagueName: 'Live Sync Cup', matchMode: 'T20', oversPerInnings: 20, visible: true,
    teamA: { name: 'Lions', short: 'LIO', color: '#c8102e', logoUrl: logo(1, 40), players: A },
    teamB: { name: 'Tigers', short: 'TIG', color: '#ffb81c', logoUrl: logo(2, 40), players: B },
    tournamentMatchId: 'LSCUP-1', innings: 1, battingTeam: 'A', target: null, freeHit: false,
    score: { runs: 0, wickets: 0, overs: 0, balls: 0 },
    striker: { id: 'a0', name: A[0].name, runs: 0, balls: 0, fours: 0, sixes: 0 },
    nonStriker: { id: 'a1', name: A[1].name, runs: 0, balls: 0, fours: 0, sixes: 0 },
    bowler: { id: 'b10', name: B[10].name, overs: 0, balls: 0, maidens: 0, runs: 0, wickets: 0, runsThisOver: 0, wicketsThisOver: 0 },
    thisOver: [], ballLog: [], overHistory: [],
    battingCard: { A: [], B: [] }, bowlingCard: { A: [], B: [] },
    extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, penalty: 0 },
    localRev: 1, localRevAt: 1760000000000
  };
}
// one delivery, kept the way the panel keeps it (a ball-log entry is ~650 bytes)
const OUTCOMES = ['0', '1', '1', '2', '4', '6', '0', '1', 'W', 'Wd', '1', '0'];
function bowl(st, R){
  const o = OUTCOMES[Math.floor(R() * OUTCOMES.length)];
  const legal = o !== 'Wd', runs = o === 'W' ? 0 : o === 'Wd' ? 1 : Number(o);
  const sc = st.score, bw = st.bowler;
  sc.runs += runs;
  if(o === 'W') sc.wickets++;
  if(o === 'Wd') st.extras.wides++;
  if(legal){ st.striker.balls++; sc.balls++; }
  if(o !== 'Wd' && o !== 'W'){ st.striker.runs += runs; if(runs === 4) st.striker.fours++; if(runs === 6) st.striker.sixes++; }
  bw.runs += runs; bw.runsThisOver += runs; if(legal) bw.balls++; if(o === 'W'){ bw.wickets++; bw.wicketsThisOver++; }
  st.thisOver.push(o);
  const n = st.ballLog.length;
  st.ballLog.push({ innings: 1, battingTeam: 'A', over: sc.overs + '.' + sc.balls, ballType: o, striker: st.striker.name, nonStriker: st.nonStriker.name, bowler: bw.name,
    deliveryId: crypto.createHash('md5').update('d' + n).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'), strikerId: st.striker.id, nonStrikerId: st.nonStriker.id, bowlerId: bw.id,
    bowlerFacts: { legal, runs, wicket: o === 'W' }, runsAs: null, dismissedPlayer: o === 'W' ? st.striker.name : null, dismissedPlayerId: o === 'W' ? st.striker.id : null,
    fielderId: null, wicketClip: null, runs, isWicket: o === 'W', dismissal: o === 'W' ? 'Bowled' : null, dismissalType: o === 'W' ? 'Bowled' : null, fielderName: null,
    runOutRunsCompleted: null, runOutCrossed: null, overthrow: null, phase: 'REGULATION', superOverId: null, superOverInningsId: null,
    scoreAfter: sc.runs + '-' + sc.wickets, timestamp: 1760000000000 + n * 40000 });
  if(o === 'W'){
    const next = st.teamA.players[Math.min(10, sc.wickets + 1)];
    st.striker = { id: next.id, name: next.name, runs: 0, balls: 0, fours: 0, sixes: 0 };
  } else if(runs % 2 === 1){ const x = st.striker; st.striker = st.nonStriker; st.nonStriker = x; }
  if(sc.balls === 6){
    st.overHistory.push({ overNumber: sc.overs + 1, runs: bw.runsThisOver, wickets: bw.wicketsThisOver, inningsNo: 1 });
    sc.overs++; sc.balls = 0; st.thisOver = [];
    const x = st.striker; st.striker = st.nonStriker; st.nonStriker = x;
    const b = st.teamB.players[10 - (sc.overs % 5)];
    st.bowler = { id: b.id, name: b.name, overs: 0, balls: 0, maidens: 0, runs: 0, wickets: 0, runsThisOver: 0, wicketsThisOver: 0 };
  }
  st.freeHit = false;
  st.localRev++; st.localRevAt += 40000;
}
function undo(st){
  const last = st.ballLog.pop();
  if(!last) return;
  st.score.runs -= last.runs;
  if(last.isWicket) st.score.wickets--;
  st.thisOver.pop();
  st.localRev++;
}

/* ------------------------------------------------------------------ */
/* a Socket.IO v4 client (HTTP long-polling) that behaves like the     */
/* browser one where live-sync.js needs it: listeners can be added     */
/* before it connects (nothing it receives is missed), .listeners(),   */
/* .connected, emit(…, ack), 'connect' / 'disconnect'. What it sends    */
/* goes out one request at a time, in order.                           */
/* ------------------------------------------------------------------ */
function sock(port, query){
  const base = Object.assign({ EIO: '4', transport: 'polling' }, query || {});
  const handlers = Object.create(null), acks = new Map();
  let sid = null, closed = false, nextAck = 0, posting = false;
  const queue = [], held = [];
  const request = (method, body) => new Promise((resolve, reject) => {
    const q = new URLSearchParams(base);
    if(sid) q.set('sid', sid);
    q.set('t', Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
    const headers = body != null ? { 'Content-Type': 'text/plain;charset=UTF-8', 'Content-Length': Buffer.byteLength(body) } : {};
    const r = http.request({ host: '127.0.0.1', port, method, path: '/socket.io/?' + q.toString(), headers, agent: false }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { buf += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    r.on('error', reject);
    if(body != null) r.write(body);
    r.end();
  });
  async function pump(){
    if(posting || !sid) return;
    posting = true;
    while(queue.length && !closed){
      const batch = queue.splice(0, queue.length).join('\x1e');
      try { await request('POST', batch); } catch(e){ /* the poll loop notices */ }
    }
    posting = false;
  }
  const send = (pkt) => { queue.push(pkt); pump(); };
  const fire = (ev, ...args) => (handlers[ev] || []).slice().forEach(fn => fn.apply(s, args));
  function lost(reason){
    if(closed) return;
    closed = true;
    const was = s.connected; s.connected = false;
    if(was) fire('disconnect', reason);
  }
  function handle(packet){
    if(packet === '2'){ send('3'); return; }                     // ping → pong
    if(packet === '1'){ lost('transport close'); return; }
    if(packet[0] !== '4') return;
    const type = packet[1], rest = packet.slice(2);
    if(type === '0'){
      s.connected = true;
      held.splice(0).forEach(send);
      fire('connect');
      return;
    }
    if(type === '1'){ lost('io server disconnect'); return; }
    if(type === '4'){ s.refused = rest; return; }
    const m = /^(\d*)(\[[\s\S]*)$/.exec(rest);
    if(!m) return;
    const args = JSON.parse(m[2]);
    if(type === '2'){
      s.got.push({ ev: args[0], bytes: Buffer.byteLength(m[2]), data: args[1] });
      if(m[1] !== ''){                                            // the server asked for an ack
        const id = m[1];
        args.push((...res) => send('43' + id + JSON.stringify(res)));
      }
      fire(...args);
    } else if(type === '3'){
      const fn = acks.get(Number(m[1]));
      if(fn){ acks.delete(Number(m[1])); fn(...args); }
    }
  }
  const s = {
    connected: false, got: [], sent: [], refused: null,
    on(ev, fn){ (handlers[ev] = handlers[ev] || []).push(fn); return s; },
    off(ev, fn){ if(handlers[ev]) handlers[ev] = handlers[ev].filter(f => f !== fn); return s; },
    listeners(ev){ return handlers[ev] || []; },
    emit(ev, ...args){
      let pkt = '42';
      if(args.length && typeof args[args.length - 1] === 'function'){ const id = nextAck++; acks.set(id, args.pop()); pkt += id; }
      const body = JSON.stringify([ev, ...args]);
      s.sent.push({ ev, bytes: Buffer.byteLength(body), data: args[0] });
      if(s.connected) send(pkt + body); else held.push(pkt + body);
      return s;
    },
    async close(){ if(closed) return; send('1'); await sleep(30); lost('io client disconnect'); },
    ready: null
  };
  s.ready = (async () => {
    const open = await request('GET');
    const first = open.body.split('\x1e')[0];
    if(open.status !== 200 || first[0] !== '0') throw new Error('engine.io open failed: ' + open.status + ' ' + open.body.slice(0, 120));
    sid = JSON.parse(first.slice(1)).sid;
    (async () => {
      while(!closed){
        let r;
        try { r = await request('GET'); } catch(e){ if(closed) return; await sleep(30); continue; }
        if(r.status !== 200){ lost('transport error'); return; }
        r.body.split('\x1e').filter(Boolean).forEach(handle);
      }
    })();
    send('40');
    await until('the namespace connect', () => s.connected || s.refused, 8000);
    if(s.refused) throw new Error('connect refused: ' + s.refused);
  })();
  return s;
}
// a page with live-sync.js: an overlay, or a panel (it also sends)
function overlayPage(port, room, withLs){
  const so = sock(port, withLs ? LiveSync.query({ room }) : { room });
  const states = [];
  if(withLs) LiveSync.attach(so, { liveCricketScore: 'cricket' });
  so.on('liveCricketScore', (st) => states.push(st));
  return { so, states };
}
function panelPage(port, query, withLs){
  const so = sock(port, withLs ? LiveSync.query(query) : query);
  const echoes = [];
  if(withLs){
    so.lsUp = LiveSync.uploader(so, 'cricket', 'updateCricketScore');
    LiveSync.attach(so, { liveCricketScore: 'cricket' });
  }
  so.on('liveCricketScore', (st) => echoes.push(st));
  // what cricket-panel.html's send() does
  const send = (obj) => { if(so.connected){ if(so.lsUp) so.lsUp.send(obj); else so.emit('updateCricketScore', obj); } };
  return { so, echoes, send };
}
const got = (so, ev) => so.got.filter(g => g.ev === ev);

/* ------------------------------------------------------------------ */
/* a stand-in socket for the page glue                                 */
/* ------------------------------------------------------------------ */
function fakeSocket(){
  const h = Object.create(null);
  const s = {
    connected: true, out: [],
    on(ev, fn){ (h[ev] = h[ev] || []).push(fn); return s; },
    listeners(ev){ return h[ev] || []; },
    emit(ev, ...args){ s.out.push([ev, ...args]); return s; },
    fire(ev, ...args){ (h[ev] || []).slice().forEach(fn => fn.apply(s, args)); }
  };
  return s;
}

(async () => {
  console.log('\n=== A. the codec ===');
  {
    // random states through random changes of every kind
    const R = rng(20261203);
    let trips = 0, bad = null, sameBad = null, patches = 0, fulls = 0;
    const kinds = {};
    for(let run = 0; run < 60 && !bad; run++){
      const enc = LiveSync.createEncoder(), dec = LiveSync.createDecoder();
      const st = rstate(R);
      for(let step = 0; step < 80 && !bad; step++){
        const what = step ? mutate(R, st) : 'first';
        kinds[what] = (kinds[what] || 0) + 1;
        const msg = enc.encode(st);
        if(msg.b === 0) fulls++; else patches++;
        const out = dec.apply(wire(msg));
        trips++;
        if(!out || text(out) !== text(st)) bad = { run, step, what, out: out && text(out).slice(0, 200), want: text(st).slice(0, 200) };
        else if(!enc.same(st)) sameBad = { run, step, what };
        else if(Object.keys(out).join('\u0001') !== Object.keys(JSON.parse(text(st))).join('\u0001')) bad = { run, step, what, order: true };
      }
    }
    ok(`${trips} random states (${Object.keys(kinds).length} kinds of change) all come out as the exact JSON text that went in, key order included`, !bad, JSON.stringify(bad));
    ok('…and same() knows each one as what was last sent', !sameBad, JSON.stringify(sameBad));
    ok(`…most of them as patches (${patches} patches, ${fulls} whole)`, patches > fulls * 2);
    eq('kinds of change covered', Object.keys(kinds).sort(), ['add', 'append', 'array-to-object', 'delete', 'edit-last', 'first', 'function', 'logo', 'remove-inside', 'reorder', 'to-array', 'undefined', 'undo', 'value']);
  }
  {
    const enc = LiveSync.createEncoder(), dec = LiveSync.createDecoder();
    const st = { a: 1, b: { x: [1, 2] }, c: 'long string', ballLog: [1, 2, 3] };
    const m1 = enc.encode(st);
    eq('the first message is whole (b = 0) and names its revision', [m1.v, m1.b, typeof m1.r], [1, 0, 'number']);
    dec.apply(wire(m1));
    st.ballLog.push(4);
    const m2 = enc.encode(st);
    eq('a ball: only the new entry, on the revision before', [m2.b === m1.r, m2.r === m1.r + 1, m2.c, m2.d], [true, true, { ballLog: [3, ['4']] }, undefined]);
    eq('…and the receiver has the whole state', dec.apply(wire(m2)), st);
    st.ballLog.pop(); st.ballLog.pop();
    const m3 = enc.encode(st);
    eq('an Undo: the shorter list, nothing else', [m3.c, m3.d], [{ ballLog: [2, []] }, undefined]);
    eq('…rebuilt', dec.apply(wire(m3)), st);
    const m4 = enc.encode(st);
    eq('nothing changed: an empty patch', [m4.c, m4.d, m4.b === m3.r], [undefined, undefined, true]);
    delete st.c; st.d = 5;
    const m5 = enc.encode(st);
    eq('a key gone and a key added at the end: a patch', [m5.b === m4.r, m5.d, m5.c], [true, ['c'], { d: '5' }]);
    dec.apply(wire(m4));
    eq('…rebuilt, in the same order', text(dec.apply(wire(m5))), text(st));
    const re = { d: 5, a: 1, b: st.b, ballLog: st.ballLog };
    const m6 = enc.encode(re);
    eq('the same keys in another order: sent whole, and they come out in that order', [m6.b, text(dec.apply(wire(m6)))], [0, text(re)]);
    eq('anything but a plain object is not encoded', [enc.encode(null), enc.encode([1]), enc.encode('x'), enc.encode(3)], [null, null, null, null]);
    eq('same(): false for something else', [enc.same({ d: 6, a: 1, b: st.b, ballLog: st.ballLog }), enc.same(null), LiveSync.createEncoder().same({})], [false, false, false]);
    {
      const e = LiveSync.createEncoder(), d = LiveSync.createDecoder();
      const o = { list: [1], y: 2, z: { a: 1 } };
      const t1 = text(d.apply(wire(e.encode(o))));
      o.more = [5]; o.q = 1;
      const t2 = text(d.apply(wire(e.encode(o))));
      eq('a list before other keys, and new keys after it (a list, then a value): the order is kept, whole and as a patch', [t1, t2], [text({ list: [1], y: 2, z: { a: 1 } }), text(o)]);
    }
    const snap = enc.snapshot();
    eq('snapshot(): the whole of the last state, on its revision, for a page with nothing yet', [snap.b, snap.r === m6.r, text(LiveSync.createDecoder().apply(wire(snap)))], [0, true, text(re)]);
    eq('snapshot() before anything was sent: none', LiveSync.createEncoder().snapshot(), null);
    enc.reset();
    eq('reset(): the next message is whole again', enc.encode(re).b, 0);
    const own = JSON.parse('{"__proto__":{"polluted":1},"constructor":"c","x":1}');
    const e2 = LiveSync.createEncoder(), d2 = LiveSync.createDecoder();
    const back = d2.apply(wire(e2.encode(own)));
    eq('a key called __proto__ or constructor is just a key (the same text back)…', text(back), text(own));
    const back2 = d2.apply(wire(e2.encode(JSON.parse('{"__proto__":{"polluted":2},"constructor":"c","x":2}'))));
    eq('…a patch on it too', text(back2), '{"__proto__":{"polluted":2},"constructor":"c","x":2}');
    eq('…and nothing reaches Object.prototype', ({}).polluted, undefined);
    eq('a state that is not JSON-friendly comes out as JSON makes it (undefined dropped, NaN → null, a Date → its text, -0 → 0)',
      text(LiveSync.createDecoder().apply(wire(LiveSync.createEncoder().encode({ u: undefined, n: NaN, d: new Date(0), z: -0, f: () => 1, arr: [undefined, () => 1, NaN] })))),
      text({ u: undefined, n: NaN, d: new Date(0), z: -0, f: () => 1, arr: [undefined, () => 1, NaN] }));
  }
  {
    // the size of a ball, in the middle of a T20 innings with two logos
    const R = rng(7);
    const st = newMatch();
    const enc = LiveSync.createEncoder(), dec = LiveSync.createDecoder();
    dec.apply(wire(enc.encode(st)));
    const sizes = [];
    let exact = true;
    for(let i = 0; i < 120; i++){
      bowl(st, R);
      const msg = enc.encode(st);
      sizes.push(bytes(msg));
      if(text(dec.apply(wire(msg))) !== text(st)) exact = false;
    }
    undo(st);
    const um = enc.encode(st);
    if(text(dec.apply(wire(um))) !== text(st)) exact = false;
    const whole = bytes(st), worst = Math.max(...sizes), mean = Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length);
    console.log(`        a ball: ${mean} bytes on average, ${worst} at most — the whole state after 120 balls: ${whole} bytes; an Undo: ${bytes(um)} bytes`);
    ok('120 balls and an Undo, every one rebuilt exactly', exact);
    ok('a ball is a small patch (under 3 KB, under 3% of the whole state)', worst < 3072 && worst < whole * 0.03, `worst ${worst} of ${whole}`);
    ok('…and does not grow with the match (the last over costs what the first did)', Math.max(...sizes.slice(-6)) < Math.max(...sizes.slice(0, 6)) * 1.6, sizes.slice(0, 6) + ' … ' + sizes.slice(-6));
    const lg = enc.encode(Object.assign(st, { teamA: Object.assign({}, st.teamA, { logoUrl: logo(3, 40) }) }));
    ok('a new logo goes once, as that one key', !!(lg.c && lg.c.teamA && Object.keys(lg.c).length === 1 && bytes(lg) > 40000), lg.c && Object.keys(lg.c));
    const nl = enc.encode(st);
    ok('…and the ball after it does not send it again', bytes(nl) < 200, bytes(nl));
  }
  {
    // a receiver never takes a message that does not fit, and is never left half-way
    const enc = LiveSync.createEncoder(), dec = LiveSync.createDecoder();
    const st = { score: { runs: 1 }, ballLog: ['a'] };
    const m1 = wire(enc.encode(st));
    eq('a patch before any whole state: refused', LiveSync.createDecoder().apply(Object.assign({}, m1, { b: 5 })), null);
    dec.apply(m1);
    st.ballLog.push('b'); st.score.runs = 2;
    const good = wire(enc.encode(st));
    const tries = {
      'on another revision': Object.assign({}, good, { b: good.b + 1 }),
      'another version': Object.assign({}, good, { v: 2 }),
      'no revision': Object.assign({}, good, { r: 'x' }),
      'the wrong length': Object.assign({}, good, { n: good.n + 1 }),
      'no length': Object.assign({}, good, { n: undefined }),
      // (each with the length the receiver would count, so the check under test is the one refusing it)
      'a value that is not JSON': Object.assign({}, good, { c: { score: '{"runs":' }, n: nOf({ score: '{"runs":', ballLog: ['"a"'] }) }),
      'a value that would add a key': Object.assign({}, good, { c: { score: '1,"injected":true' }, n: nOf({ score: '1,"injected":true', ballLog: ['"a"'] }) }),
      'an empty value': Object.assign({}, good, { c: { score: '' }, n: nOf({ score: '', ballLog: ['"a"'] }) }),
      'a value that is neither text nor [at, entries]': Object.assign({}, good, { c: { score: { runs: 2 } } }),
      'a list from past its end': Object.assign({}, good, { c: { ballLog: [5, ['"x"']] }, n: nOf({ score: '{"runs":1}', ballLog: ['"a"', '"x"'] }) }),
      'a list from a negative place': Object.assign({}, good, { c: { ballLog: [-1, ['"x"']] }, n: nOf({ score: '{"runs":1}', ballLog: ['"x"'] }) }),
      'a list from half a place': Object.assign({}, good, { c: { ballLog: [0.5, ['"x"']] } }),
      'a list from no place': Object.assign({}, good, { c: { ballLog: [NaN, ['"x"']] } }),
      'a list entry that is not JSON': Object.assign({}, good, { c: { ballLog: [1, ['"x']] }, n: nOf({ score: '{"runs":1}', ballLog: ['"a"', '"x'] }) }),
      'a list entry that would add an entry': Object.assign({}, good, { c: { ballLog: [1, ['"x","y"']] }, n: nOf({ score: '{"runs":1}', ballLog: ['"a"', '"x","y"'] }) }),
      'a list that is not [at, entries]': Object.assign({}, good, { c: { ballLog: ['"x"'] } }),
      'changes that are not a map': Object.assign({}, good, { c: ['"x"'] }),
      'keys gone that are not names': Object.assign({}, good, { d: [1] }),
      '"keys gone" that is not a list': Object.assign({}, good, { d: 'score' }),
      'not a message': 'hello', 'nothing': null, 'a list': [good]
    };
    const taken = Object.keys(tries).filter(k => dec.apply(tries[k]) !== null);
    eq('refused: ' + Object.keys(tries).join(' / '), taken, []);
    eq('…and after all of them, the good patch still fits (nothing was half-applied)', dec.apply(good), st);
    const huge = { v: 1, r: 9, b: 0, c: { big: JSON.stringify('x'.repeat(8000001)) } };
    huge.n = 'big'.length + huge.c.big.length;
    eq('a state bigger than 8 million characters: refused', LiveSync.createDecoder().apply(huge), null);
    eq('the rebuilt state cannot reach Object.prototype', [LiveSync.createDecoder().apply({ v: 1, r: 1, b: 0, c: JSON.parse('{"__proto__":"{\\"polluted\\":1}"}'), n: '__proto__'.length + '{"polluted":1}'.length }) !== null, ({}).polluted], [true, undefined]);
  }

  console.log('\n=== B. the page glue ===');
  {
    const so = fakeSocket();
    const seen = [], seen2 = [];
    LiveSync.attach(so, { liveCricketScore: 'cricket' });
    so.on('liveCricketScore', function(st){ seen.push([st, this === so]); });
    so.on('liveCricketScore', (st) => seen2.push(st));
    const enc = LiveSync.createEncoder();
    const st = { score: 1, ballLog: [1] };
    so.fire('ls:patch', Object.assign(wire(enc.encode(st)), { k: 'cricket' }));
    eq('attach(): a whole state reaches every liveCricketScore handler of the page, as the page\'s socket', [seen.length, seen2.length, seen[0][0], seen[0][1]], [1, 1, st, true]);
    st.ballLog.push(2);
    so.fire('ls:patch', Object.assign(wire(enc.encode(st)), { k: 'cricket' }));
    eq('…a patch: the whole state again', seen2[1], st);
    st.score = 2;
    enc.encode(st);                                                  // a patch that never arrives
    st.score = 3;
    const ahead = Object.assign(wire(enc.encode(st)), { k: 'cricket' });
    so.fire('ls:patch', ahead);
    const asks = so.out.filter(o => o[0] === 'ls:resync');
    eq('a patch it cannot place (one went missing): not shown, and it asks for the whole state', [seen2.length, asks.length, asks[0] && asks[0][1], asks[0] && typeof asks[0][2]], [2, 1, 'cricket', 'function']);
    st.score = 4;
    so.fire('ls:patch', Object.assign(wire(enc.encode(st)), { k: 'cricket' }));
    eq('…asks once, not for every patch while it waits', [seen2.length, so.out.filter(o => o[0] === 'ls:resync').length], [2, 1]);
    asks[0][2](Object.assign(wire(enc.snapshot()), { k: 'cricket' }));
    eq('…and the answer puts it back: shown', [seen2.length, seen2[seen2.length - 1]], [3, st]);
    st.score = 5;
    so.fire('ls:patch', Object.assign(wire(enc.encode(st)), { k: 'cricket' }));
    eq('…back on the stream', [seen2.length, seen2[seen2.length - 1]], [4, st]);
    const before = seen2.length;
    so.fire('liveCricketScore', { score: 99 });
    eq('a whole state sent the old way still reaches the page as always', seen2[seen2.length - 1], { score: 99 });
    st.score = 6;
    so.fire('ls:patch', Object.assign(wire(enc.encode(st)), { k: 'cricket' }));
    eq('…and the next patch asks again (what it had is not what the stream had)', [seen2.length, so.out.filter(o => o[0] === 'ls:resync').length], [before + 1, 2]);
    so.out.filter(o => o[0] === 'ls:resync')[1][2](null);
    so.fire('disconnect');
    st.score = 7;
    so.fire('ls:patch', Object.assign(wire(enc.encode(st)), { k: 'cricket' }));
    eq('after a disconnect it starts again (the next patch asks for the whole state)', so.out.filter(o => o[0] === 'ls:resync').length, 3);
    const n0 = seen2.length, r0 = so.out.length;
    so.fire('ls:patch', Object.assign(wire(LiveSync.createEncoder().encode({ x: 1 })), { k: 'tt' }));
    so.fire('ls:patch', Object.assign(wire(LiveSync.createEncoder().encode({ x: 1 })), { k: '__proto__' }));
    so.fire('ls:patch', null);
    eq('a message for another kind of state, or none: nothing happens', [seen2.length, so.out.length], [n0, r0]);
    const so2 = fakeSocket(), later = [];
    LiveSync.attach(so2, { liveCricketScore: 'cricket' });
    so2.on('liveCricketScore', () => { throw new Error('a page bug'); });
    so2.on('liveCricketScore', (s) => later.push(s));
    const ce = console.error; console.error = () => {};
    so2.fire('ls:patch', Object.assign(wire(LiveSync.createEncoder().encode({ y: 1 })), { k: 'cricket' }));
    console.error = ce;
    eq('one handler that throws does not keep the state from the others', later, [{ y: 1 }]);
  }
  {
    const so = fakeSocket();
    const up = LiveSync.uploader(so, 'cricket', 'updateCricketScore');
    const st = { score: 1, ballLog: [1] };
    up.send(st);
    eq('uploader(): before the server says it takes patches, the whole state, the old way', [so.out.length, so.out[0][0], so.out[0][1] === st, up.ready()], [1, 'updateCricketScore', true, false]);
    so.fire('ls:hello', { v: 2, up: true });
    up.send(st);
    eq('…a server on another version: still the old way', [so.out[1][0], up.ready()], ['updateCricketScore', false]);
    so.fire('ls:hello', { v: 1, up: true });
    up.send(st);
    const m1 = so.out[2];
    eq('…once it does: as a patch stream, starting whole', [m1[0], m1[1].k, m1[1].b, up.ready()], ['ls:up', 'cricket', 0, true]);
    st.ballLog.push(2);
    up.send(st);
    const m2 = so.out[3];
    eq('…then only what changed', [m2[0], m2[1].b === m1[1].r, m2[1].c], ['ls:up', true, { ballLog: [1, ['2']] }]);
    const srv = LiveSync.createDecoder();
    srv.apply(wire(m1[1]));
    eq('…which the server rebuilds into the whole state', srv.apply(wire(m2[1])), st);
    so.fire('ls:reset', 'tt');
    eq('ls:reset for another kind: ignored', so.out.length, 4);
    so.fire('ls:reset', 'cricket');
    eq('ls:reset: the last state again, whole', [so.out.length, so.out[4][0], so.out[4][1].b, text(LiveSync.createDecoder().apply(wire(so.out[4][1])))], [5, 'ls:up', 0, text(st)]);
    so.connected = false;
    up.send(st);
    eq('not connected: the old way (and the stream starts again)', so.out[5][0], 'updateCricketScore');
    so.connected = true;
    up.send(st);
    eq('…connected again: whole first', [so.out[6][0], so.out[6][1].b], ['ls:up', 0]);
    so.fire('disconnect');
    up.send(st);
    eq('after a disconnect: the old way until the server says so again', [so.out[7][0], up.ready()], ['updateCricketScore', false]);
    eq('query(): the page says it takes patches, the rest as it was', [LiveSync.query({ uid: 'M1', lockToken: 't' }), LiveSync.query()], [{ uid: 'M1', lockToken: 't', ls: 1 }, { ls: 1 }]);
  }

  console.log('\n=== C. the real server ===');
  const { bootServer } = require('../server-boot.js');
  // Firestore as it is: a document over 1 MiB is refused
  const fsWrites = [];
  const FS_MAX = 1048576;
  const { port, mem } = await bootServer({ firestoreSet: async (col, id, data) => {
    const size = Buffer.byteLength(JSON.stringify(data));
    fsWrites.push({ col, id, size, keys: Object.keys(data) });
    if(size > FS_MAX){ const e = new Error(`3 INVALID_ARGUMENT: Document 'projects/x/databases/(default)/documents/${col}/${id}' cannot be written because its size (${size} bytes) exceeds the maximum allowed size of 1,048,576 bytes.`); e.code = 3; throw e; }
  } });
  const LOCK_ROOM = 'LS-LOCK';
  await mem.collection('matchLocks').insertOne({ roomId: LOCK_ROOM, matchId: null, codeHmac: 'x' + LOCK_ROOM,
    holder: { tokenHash: crypto.createHash('sha256').update('the-real-key').digest('hex'), deviceId: 'dv1', at: Date.now() }, createdAt: Date.now() });
  const M = 'LS-M1';
  const last = (a) => a[a.length - 1];
  const avg = (a) => Math.round(a.reduce((x, y) => x + y, 0) / a.length);
  {
    const oldOv = overlayPage(port, M, false);        // open in vMix since before the update
    const newOv = overlayPage(port, M, true);
    const elsewhere = overlayPage(port, 'LS-M2', true);
    await Promise.all([oldOv.so.ready, newOv.so.ready, elsewhere.so.ready]);
    // (every room has a state from the start — the server's defaults — and a
    // page gets the room's state as it joins)
    await until('the room\'s state on joining', () => oldOv.states.length === 1 && newOv.states.length === 1 && elsewhere.states.length === 1);
    eq('on joining, an overlay gets the room\'s state — the same whether it takes patches or not', text(newOv.states[0]), text(oldOv.states[0]));
    eq('…the one that takes patches as one whole message (never the old event)', [got(newOv.so, 'ls:patch').map(g => g.data.b), got(newOv.so, 'liveCricketScore').length], [[0], 0]);
    const panel = panelPage(port, { uid: M }, true);
    await panel.so.ready;
    await until('ls:hello', () => panel.so.lsUp.ready());
    await until('the panel\'s room state', () => panel.echoes.length === 1);
    ok('the server says it takes patches (ls:hello) to a page that asks for them', panel.so.lsUp.ready());

    const R = rng(42);
    const st = newMatch();
    const legacyUp = [];
    let same = 0, count = 0;
    const mismatches = [];
    // one update from the panel; both overlays and the panel's own echo get
    // exactly one state each, and all three are the same text
    const step = async (what, obj, from) => {
      obj = obj || st; from = from || panel;
      const c0 = oldOv.states.length, c1 = newOv.states.length, c2 = panel.echoes.length;
      if(from === panel) legacyUp.push(bytes(['updateCricketScore', obj]));
      from.send(obj);
      count++;
      await until(what + ' to reach both overlays', () => oldOv.states.length > c0 && newOv.states.length > c1 && (panel.so.connected ? panel.echoes.length > c2 : true));
      const want = text(last(oldOv.states));
      if(text(last(newOv.states)) === want && (!panel.so.connected || text(last(panel.echoes)) === want) && oldOv.states.length === c0 + 1 && newOv.states.length === c1 + 1) same++;
      else mismatches.push(what);
    };
    await step('the first state');
    ok('the first state: every key the panel sent, as it sent it, on both overlays', Object.keys(st).every(k => text(last(newOv.states)[k]) === text(st[k]) && text(last(oldOv.states)[k]) === text(st[k])));
    for(let i = 0; i < 40; i++){ bowl(st, R); await step('ball ' + (i + 1)); }
    undo(st); await step('an Undo');
    bowl(st, R); await step('the ball again');
    st.freeHit = true; st.thisOver = st.thisOver.concat(['Nb']); await step('a no ball');
    delete st.freeHit; await step('a key the panel no longer sends (the server keeps the last value, for both)');
    st.teamB = Object.assign({}, st.teamB, { logoUrl: logo(9, 30) }); await step('a new logo');
    const reordered = {}; Object.keys(st).reverse().forEach(k => { reordered[k] = st[k]; });
    await step('the keys in another order', reordered);
    eq(`${count} updates (40 balls, an Undo, a no ball, a key dropped, a new logo, the keys in another order): the overlay on patches had exactly what the old overlay had, every time — and so had the panel's echo`, mismatches, []);
    ok('…every one of them', same === count, `${same} of ${count}`);
    eq('the overlay on patches was never sent the whole state the old way', got(newOv.so, 'liveCricketScore').length, 0);
    const upPatches = panel.so.sent.filter(x => x.ev === 'ls:up');
    eq('the panel sent every update as a patch (and nothing the old way)', [upPatches.length, panel.so.sent.filter(x => x.ev === 'updateCricketScore').length], [count, 0]);
    // (the 40 balls: after the join state and the first state on the way down, after the first state on the way up)
    const ballDown = got(newOv.so, 'ls:patch').slice(2, 42).map(g => g.bytes), ballOld = got(oldOv.so, 'liveCricketScore').slice(2, 42).map(g => g.bytes);
    const ballUp = upPatches.slice(1, 41).map(x => x.bytes), ballUpOld = legacyUp.slice(1, 41);
    console.log(`        a ball, panel → server: ${avg(ballUp)} bytes (the whole state: ${avg(ballUpOld)}); server → overlay: ${avg(ballDown)} bytes (the whole state: ${avg(ballOld)})`);
    ok('a ball is about a kilobyte each way instead of the whole match', avg(ballDown) < 2000 && avg(ballUp) < 2000 && avg(ballOld) > 80000 && avg(ballUpOld) > 80000);
    eq('a page in another room got none of it (only its own room\'s state, on joining)', [elsewhere.states.length, got(elsewhere.so, 'ls:patch').length], [1, 1]);

    // a page that opens mid-match (vMix input added, or refreshed)
    const lateNew = overlayPage(port, M, true), lateOld = overlayPage(port, M, false);
    await Promise.all([lateNew.so.ready, lateOld.so.ready]);
    await until('the state on joining', () => lateNew.states.length >= 1 && lateOld.states.length >= 1);
    eq('an overlay that opens mid-match: the room\'s state at once, the same for both kinds', [text(lateNew.states[0]) === text(lateOld.states[0]), text(lateNew.states[0]) === text(last(oldOv.states))], [true, true]);
    eq('…as one whole message on the stream', got(lateNew.so, 'ls:patch').map(g => g.data.b), [0]);
    const k0 = lateNew.states.length, k1 = lateOld.states.length;
    for(let i = 0; i < 6; i++){ bowl(st, R); await step('after the join, ball ' + (i + 1)); }
    await until('the late overlays', () => lateNew.states.length >= k0 + 6 && lateOld.states.length >= k1 + 6);
    eq('…and then patches like the others, the same states as the old overlay', [lateNew.states.slice(-6).map(text).join() === lateOld.states.slice(-6).map(text).join(), lateNew.states.slice(-6).map(text).join() === oldOv.states.slice(-6).map(text).join(), got(lateNew.so, 'ls:patch').slice(1).every(g => g.data.b !== 0), mismatches], [true, true, true, []]);

    // a page that lost its place asks again
    const answer = await new Promise((resolve) => newOv.so.emit('ls:resync', 'cricket', resolve));
    eq('ls:resync: the whole state, on the stream\'s revision', [answer && answer.b, answer && answer.k, text(LiveSync.createDecoder().apply(answer)) === text(last(oldOv.states))], [0, 'cricket', true]);
    eq('ls:resync for a kind it does not have: nothing', await new Promise((resolve) => newOv.so.emit('ls:resync', 'tt', resolve)), null);

    // patches the server cannot place
    const rogue = sock(port, LiveSync.query({ uid: M }));
    await rogue.ready;
    const shown = oldOv.states.length;
    rogue.emit('ls:up', { v: 1, r: 77, b: 12345, k: 'cricket', c: { score: '{"runs":999}' }, n: 5 + 12 });
    await until('ls:reset', () => got(rogue, 'ls:reset').length === 1);
    eq('a patch on a base the server does not have: refused, and the panel is asked for the whole state once', got(rogue, 'ls:reset').map(g => g.data), ['cricket']);
    rogue.emit('ls:up', Object.assign(LiveSync.createEncoder().encode({ x: 1 }), { k: 'tt' }));
    rogue.emit('ls:up', null);
    rogue.emit('ls:up', Object.assign(LiveSync.createEncoder().encode({ x: 1 }), { k: '__proto__' }));
    await sleep(400);
    eq('…a patch for a kind the server does not take, or none: dropped, nothing shown', [oldOv.states.length, got(rogue, 'ls:reset').length], [shown, 1]);
    const legacyPage = sock(port, { uid: M });
    await legacyPage.ready;
    legacyPage.emit('ls:up', Object.assign(LiveSync.createEncoder().encode({ score: { runs: 555 } }), { k: 'cricket' }));
    await sleep(400);
    eq('…a patch from a page that did not ask for patches: not taken', oldOv.states.length, shown);

    // a panel that does not have live-sync.js (not refreshed since the update)
    const oldPanel = panelPage(port, { uid: M }, false);
    await oldPanel.so.ready;
    bowl(st, R);
    await step('a ball from a panel without live-sync.js', st, oldPanel);
    eq('a panel without live-sync.js still scores: both overlays the same', mismatches, []);
    ok('…sent the old way', oldPanel.so.sent.filter(x => x.ev === 'updateCricketScore').length === 1 && !oldPanel.so.sent.some(x => x.ev === 'ls:up'));
    // and back to the new panel: its patch still builds on what IT sent last
    bowl(st, R);
    await step('the new panel again, after the old one');
    eq('…and the new panel after it: still exact', mismatches, []);

    // the panel reconnects (a dropped line)
    await panel.so.close();
    const panel2 = panelPage(port, { uid: M }, true);
    await panel2.so.ready;
    await until('ls:hello again', () => panel2.so.lsUp.ready());
    bowl(st, R);
    await step('a ball from the reconnected panel', st, panel2);
    eq('a panel that reconnects starts a new stream (whole first) and the overlays stay exact', [panel2.so.sent.filter(x => x.ev === 'ls:up')[0].data.b, mismatches], [0, []]);
    bowl(st, R);
    await step('its next ball', st, panel2);
    eq('…then patches again', [panel2.so.sent.filter(x => x.ev === 'ls:up').length, panel2.so.sent.filter(x => x.ev === 'ls:up')[1].data.b !== 0, mismatches], [2, true, []]);

    await Promise.all([oldOv, newOv, elsewhere, lateNew, lateOld].map(p => p.so.close()).concat([rogue.close(), legacyPage.close(), oldPanel.so.close(), panel2.so.close()]));
  }
  {
    // 🔒 a locked match: a patch is the update it stands for, checked the same way
    const ov = overlayPage(port, LOCK_ROOM, true);
    await ov.so.ready;
    await until('the room\'s state on joining', () => ov.states.length === 1);
    const intruder = panelPage(port, { uid: LOCK_ROOM, lockToken: 'not-the-key' }, true);
    await intruder.so.ready;
    await until('ls:hello', () => intruder.so.lsUp.ready());
    const st = newMatch();
    intruder.send(st);
    await until('matchLockDenied', () => got(intruder.so, 'matchLockDenied').length > 0);
    await sleep(300);
    eq('a locked match: a patch from a laptop without its key is refused, as the whole state would be', [got(intruder.so, 'matchLockDenied').length > 0, ov.states.length, intruder.so.sent.filter(x => x.ev === 'ls:up').length], [true, 1, 1]);
    const scorer = panelPage(port, { uid: LOCK_ROOM, lockToken: 'the-real-key' }, true);
    await scorer.so.ready;
    await until('ls:hello', () => scorer.so.lsUp.ready());
    bowl(st, rng(1));
    scorer.send(st);
    await until('the scorer\'s state', () => ov.states.length > 1);
    ok('…and from the laptop holding it, taken', Object.keys(st).every(k => text(last(ov.states)[k]) === text(st[k])));
    await Promise.all([ov.so.close(), intruder.so.close(), scorer.so.close()]);
  }

  console.log('\n=== D. a long match, a busy line ===');
  {
    // the heartbeat a page is told when it connects: a ping every 10 s, 20 s to answer
    const hs = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/socket.io/?EIO=4&transport=polling&t=hs', agent: false }, (res) => {
        let b = ''; res.setEncoding('utf8'); res.on('data', c => { b += c; }); res.on('end', () => { try { resolve(JSON.parse(b.split('\x1e')[0].slice(1))); } catch(e){ reject(e); } });
      }).on('error', reject);
    });
    eq('a page has 20 s to answer the server\'s ping (10 s cut it off while a big message was still going up a busy line)', [hs.pingInterval, hs.pingTimeout], [10000, 20000]);

    // Firestore holds a document of 1 MiB at most; a Test match's state passes it
    const ROOM = 'LS-LONG';
    const writes = () => fsWrites.filter(w => w.col === 'scorvix' && w.id === ROOM && w.keys.includes('cricketState'));
    const ov = overlayPage(port, ROOM, true);
    const panel = panelPage(port, { uid: ROOM }, true);
    await Promise.all([ov.so.ready, panel.so.ready]);
    await until('ls:hello', () => panel.so.lsUp.ready());
    await until('the room\'s state on joining', () => ov.states.length === 1);
    const st = newMatch();
    const R = rng(7);
    const ball = async () => { const n = ov.states.length; bowl(st, R); panel.send(st); await until('the ball on the overlay', () => ov.states.length > n); };
    await ball();
    await sleep(1000);
    eq('a match of normal size: saved to Firestore as always', [writes().length, writes().every(w => w.size <= FS_MAX)], [1, true]);
    // the ball log of a long Test match: past 1 MiB
    for(let i = 0; i < 1900; i++) bowl(st, R);
    panel.send(st);
    await until('the long match on the overlay', () => last(ov.states).ballLog.length === st.ballLog.length);
    await sleep(1000);
    eq(`the match passes 1 MiB (${(Buffer.byteLength(JSON.stringify(st)) / 1e6).toFixed(2)} MB): Firestore is asked once, and refuses`, [writes().length, last(writes()).size > FS_MAX], [2, true]);
    const shown0 = ov.states.length;
    for(let i = 0; i < 4; i++){ await ball(); await sleep(800); }
    eq('…the next balls: Firestore is not asked again (each refused try cost the server the whole state)', writes().length, 2);
    ok('…and every ball still reaches the overlay at once, exactly as sent', ov.states.length === shown0 + 4 && Object.keys(st).every(k => text(last(ov.states)[k]) === text(st[k])), ov.states.length - shown0);
    // a new match in that room: small again
    const fresh = newMatch();
    fresh.tournamentMatchId = 'LSCUP-2';
    panel.send(fresh);
    await until('the new match on the overlay', () => last(ov.states).tournamentMatchId === 'LSCUP-2');
    await sleep(1000);
    eq('a new match (small again): saved to Firestore again', [writes().length, last(writes()).size <= FS_MAX], [3, true]);
    await Promise.all([ov.so.close(), panel.so.close()]);
  }

  console.log(`\n================  ${pass} passed, ${fail} failed  ================`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
