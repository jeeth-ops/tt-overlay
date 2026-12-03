/* ============================================================
   ⚡ LIVE SYNC — the score travels as "what changed", not the
   whole match.

   Before this, every point (table tennis) and every ball (cricket)
   sent the WHOLE match state up from the panel and down to every
   overlay: both team logos as pictures, the full ball-by-ball log,
   every card. 88 KB a ball in the middle of a T20 innings and growing,
   530 KB a point with two logos — over a venue line whose upload is
   already busy carrying the live stream, that is half a second to
   several seconds before vMix shows the score.

   Now the panel and the server each keep, per connection, the exact
   text of what the other side already has, and send only:
     c  each key whose value changed, in the state's own key order:
        its value as the exact JSON text — or, for an array (the ball
        log, points history …), [index, [entries as JSON text]] from
        the first entry that changed: a new ball is one entry, an Undo
        is a shorter array, an edited last ball is that one entry
     d  keys that are gone
   A ball is now ~1 KB whatever the size of the match.

   Exact by construction: the receiver rebuilds the same JSON text the
   sender had, keys in the same order (nothing is re-serialised on the
   way), so what an overlay or the server handles is byte-for-byte the
   state it handled before. Each message names the revision it builds
   on (b) and the one it makes (r); a receiver that is not on b drops it
   and asks for the whole state again (one round trip), a full message
   (b = 0) is always taken, and a length check (n) catches anything else.

   Backward compatible both ways: only a page that loads this file and
   says so when it connects (?ls=1) is sent patches — an overlay open in
   vMix since before an update, or any page not changed, keeps getting
   the whole state exactly as before; a panel only sends patches once
   the server has said it takes them ('ls:hello').

   Used by server.js (require) and the pages (<script src="/live-sync.js">).
   Written for old browsers (vMix's own): no modern syntax.
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LiveSync = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = 1;
  var MAX_CHARS = 8000000;        // a state bigger than this is refused (never a real match)
  var hasOwn = Object.prototype.hasOwnProperty;

  // (maps without a prototype throughout, here and in what is sent: a key is
  // a key, even one called __proto__)
  function newMap() { return Object.create(null); }
  function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function elemText(v) { var t = JSON.stringify(v); return t === undefined ? 'null' : t; }
  function entryChars(e) {
    if (e.s !== undefined) return e.s.length;
    var n = 2, i;
    for (i = 0; i < e.a.length; i++) n += e.a[i].length;
    return n + (e.a.length > 1 ? e.a.length - 1 : 0);
  }
  function stateChars(keys, order) {
    var n = 0, i, k;
    for (i = 0; i < order.length; i++) { k = order[i]; n += k.length + entryChars(keys[k]); }
    return n;
  }
  // revisions only ever need to differ: a random start per encoder means two
  // encoders (another room, a server restart) never hand out the same one
  function startRev() { return Math.floor(Math.random() * 9e15) + 1; }

  /* ---------------- sender side ---------------- */
  function createEncoder() {
    var keys = null;      // key -> { s: text } | { a: [entry texts] }
    var raw = null;       // key -> last string value seen (cheap skip for long strings: logos)
    var order = [];
    var rev = 0;          // 0 = nothing sent yet: the next message is full
    var next = startRev();

    // what obj changes against what was last encoded (nothing is kept here)
    function diff(obj, whole) {
      var full = whole || !keys;
      var prevKeys = full ? newMap() : keys;
      var prevRaw = full ? newMap() : raw;
      var nk = newMap(), nr = newMap(), norder = [];
      var c = null, d = null, k, v, prev, t, elems, i, m, j;
      for (k in obj) {
        if (!hasOwn.call(obj, k)) continue;
        v = obj[k];
        if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
        prev = prevKeys[k];
        if (typeof v === 'string' && prev && prev.s !== undefined && prevRaw[k] === v) {
          nk[k] = prev; nr[k] = v; norder.push(k); continue;            // unchanged (logos are long strings)
        }
        if (Array.isArray(v)) {
          elems = new Array(v.length);
          for (j = 0; j < v.length; j++) elems[j] = elemText(v[j]);
          if (prev && prev.a) {
            m = Math.min(prev.a.length, elems.length);
            for (i = 0; i < m && prev.a[i] === elems[i]; i++) { /* shared start */ }
            if (i === elems.length && i === prev.a.length) { nk[k] = prev; norder.push(k); continue; }
          } else i = 0;
          (c || (c = newMap()))[k] = [i, elems.slice(i)];
          nk[k] = { a: elems }; norder.push(k);
          continue;
        }
        t = JSON.stringify(v);
        if (t === undefined) continue;
        if (typeof v === 'string') nr[k] = v;
        if (prev && prev.s === t) { nk[k] = prev; norder.push(k); continue; }
        (c || (c = newMap()))[k] = t;
        nk[k] = { s: t }; norder.push(k);
      }
      if (!full) {
        for (i = 0; i < order.length; i++) if (!nk[order[i]]) (d || (d = [])).push(order[i]);
        // the receiver keeps the keys it has where they are and adds new ones
        // at the end: if obj has them in another order, it gets everything
        // again, so its copy comes out in obj's own order too
        if (!keptInOrder(norder, nk)) return diff(obj, true);
      }
      return { full: full, c: c, d: d, nk: nk, nr: nr, norder: norder };
    }
    function keptInOrder(norder, nk) {
      var p = 0, i, k, added = false;
      for (i = 0; i < norder.length; i++) {
        k = norder[i];
        if (!keys[k]) { added = true; continue; }
        if (added) return false;                            // an old key after a new one
        while (p < order.length && !nk[order[p]]) p++;      // (keys gone since)
        if (order[p] !== k) return false;
        p++;
      }
      return true;
    }
    function encode(obj) {
      if (!isPlainObject(obj)) return null;
      var x = diff(obj, false);
      var msg = { v: VERSION, r: next, b: x.full ? 0 : rev };
      if (x.c) msg.c = x.c;
      if (x.d) msg.d = x.d;
      msg.n = stateChars(x.nk, x.norder);
      keys = x.nk; raw = x.nr; order = x.norder; rev = next; next = next + 1;
      return msg;
    }
    // true when obj is, key for key and in the same order, what was last encoded
    function same(obj) {
      if (!keys || !isPlainObject(obj)) return false;
      var x = diff(obj, false);
      return !x.full && !x.c && !x.d && x.norder.length === order.length;
    }
    // the whole of what was last encoded, as a full message (for a receiver
    // that has nothing yet: a page that just connected, or asked again)
    function snapshot() {
      if (!keys) return null;
      var c = newMap(), i, k;
      for (i = 0; i < order.length; i++) {
        k = order[i];
        c[k] = keys[k].a ? [0, keys[k].a] : keys[k].s;
      }
      return { v: VERSION, r: rev, b: 0, c: c, n: stateChars(keys, order) };
    }
    function reset() { keys = null; raw = null; order = []; rev = 0; }
    return { encode: encode, same: same, snapshot: snapshot, reset: reset, rev: function () { return rev; } };
  }

  /* ---------------- receiver side ---------------- */
  function createDecoder() {
    var keys = null, order = [], rev = null;

    function validText(t) {
      if (typeof t !== 'string' || !t.length) return false;
      try { JSON.parse(t); return true; } catch (e) { return false; }
    }
    // the state rebuilt from its JSON text, or null — never a half-applied one
    function apply(msg) {
      if (!msg || typeof msg !== 'object' || msg.v !== VERSION || typeof msg.r !== 'number') return null;
      var full = msg.b === 0;
      if (!full && (rev === null || msg.b !== rev || !keys)) return null;
      var nk = newMap(), norder = [], i, k, e, old, val, at, items, j;
      if (!full) { for (i = 0; i < order.length; i++) { nk[order[i]] = keys[order[i]]; norder.push(order[i]); } }
      if (msg.d !== undefined) {
        if (!Array.isArray(msg.d)) return null;
        for (i = 0; i < msg.d.length; i++) {
          k = msg.d[i];
          if (typeof k !== 'string') return null;
          if (nk[k]) { delete nk[k]; norder.splice(norder.indexOf(k), 1); }
        }
      }
      if (msg.c !== undefined) {
        if (!isPlainObject(msg.c)) return null;
        for (k in msg.c) {
          if (!hasOwn.call(msg.c, k)) continue;
          val = msg.c[k]; old = nk[k];
          if (typeof val === 'string') {
            if (!validText(val)) return null;
            e = { s: val };
          } else if (Array.isArray(val) && val.length === 2 && Array.isArray(val[1])) {
            at = val[0]; items = val[1];
            if (typeof at !== 'number' || at < 0 || at % 1 !== 0) return null;
            for (j = 0; j < items.length; j++) if (!validText(items[j])) return null;
            if (at > 0 && !(old && old.a && old.a.length >= at)) return null;
            e = { a: (at > 0 ? old.a.slice(0, at) : []).concat(items) };
          } else return null;
          if (!old) norder.push(k);                         // a new key: at the end, in the sender's order
          nk[k] = e;
        }
      }
      var n = stateChars(nk, norder);
      if (typeof msg.n !== 'number' || n !== msg.n || n > MAX_CHARS) return null;
      var parts = new Array(norder.length);
      for (i = 0; i < norder.length; i++) {
        k = norder[i]; e = nk[k];
        parts[i] = JSON.stringify(k) + ':' + (e.s !== undefined ? e.s : '[' + e.a.join(',') + ']');
      }
      var state;
      try { state = JSON.parse('{' + parts.join(',') + '}'); } catch (err) { return null; }
      keys = nk; order = norder; rev = msg.r;
      return state;
    }
    function reset() { keys = null; order = []; rev = null; }
    return { apply: apply, reset: reset, rev: function () { return rev; } };
  }

  /* ---------------- page glue (browser) ---------------- */

  // the socket query a page connects with: says it takes patches
  function query(q) {
    var out = {}, k;
    if (q) for (k in q) if (hasOwn.call(q, k)) out[k] = q[k];
    out.ls = VERSION;
    return out;
  }

  // A page that shows a live state: `map` names, per full-state event, its
  // kind — { liveCricketScore: 'cricket' } or { liveScore: 'tt' }. The
  // page's own socket.on(event, …) handlers get the state exactly as before,
  // whether it came whole or as a patch.
  function attach(socket, map) {
    var kinds = newMap(), ev;
    for (ev in map) if (hasOwn.call(map, ev)) kinds[map[ev]] = { ev: ev, dec: createDecoder(), asking: 0 };
    function dispatch(kind, state) {
      var K = kinds[kind];
      var list = socket.listeners ? socket.listeners(K.ev).slice() : [];
      for (var i = 0; i < list.length; i++) {
        if (list[i].__liveSync) continue;
        try { list[i].call(socket, state); } catch (e) { if (typeof console !== 'undefined') console.error('[live-sync] ' + K.ev + ' handler:', e); }
      }
    }
    function resync(kind) {
      var K = kinds[kind];
      if (K.asking && Date.now() - K.asking < 4000) return;
      K.asking = Date.now();
      socket.emit('ls:resync', kind, function (msg) {
        K.asking = 0;
        if (!msg) return;
        var state = K.dec.apply(msg);
        if (state) dispatch(kind, state);
      });
    }
    socket.on('ls:patch', function (msg) {
      var K = msg && kinds[msg.k];
      if (!K) return;
      var state = K.dec.apply(msg);
      if (state) { K.asking = 0; dispatch(msg.k, state); }
      else resync(msg.k);
    });
    // a whole state that did not come through here (an older server path):
    // the page's handlers take it as always; the next patch asks again
    Object.keys(kinds).forEach(function (kind) {
      var mark = function () { kinds[kind].dec.reset(); };
      mark.__liveSync = true;
      socket.on(kinds[kind].ev, mark);
    });
    socket.on('disconnect', function () { Object.keys(kinds).forEach(function (kind) { kinds[kind].dec.reset(); kinds[kind].asking = 0; }); });
    return { resync: resync };
  }

  // A panel that sends a state: send(state) puts it on the wire as a patch
  // once the server has said it takes them, else as the old whole-state event.
  function uploader(socket, kind, legacyEvent) {
    var enc = createEncoder();
    var ready = false, last = null;
    function send(state) {
      last = state;
      if (!ready || !socket.connected) { enc.reset(); socket.emit(legacyEvent, state); return; }
      var msg = enc.encode(state);
      if (!msg) { socket.emit(legacyEvent, state); return; }
      msg.k = kind;
      socket.emit('ls:up', msg);
    }
    socket.on('ls:hello', function (info) { enc.reset(); ready = !!(info && info.v === VERSION && info.up); });
    socket.on('disconnect', function () { ready = false; enc.reset(); });
    // the server did not have what this patch builds on: send everything once
    socket.on('ls:reset', function (k) { if (k !== kind) return; enc.reset(); if (last && socket.connected) send(last); });
    return { send: send, ready: function () { return ready; } };
  }

  return { VERSION: VERSION, createEncoder: createEncoder, createDecoder: createDecoder, query: query, attach: attach, uploader: uploader };
});
