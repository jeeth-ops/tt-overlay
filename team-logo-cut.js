/* 🏷️ A team's logo as the homepage's match tiles show it: only the logo,
   in a white die-cut line — the way the cricket match intro shows it (this
   follows cricket-overlay.html's logoKit; the overlay keeps its own copy, so
   neither page can break the other).
   - a logo with its own transparency: trimmed to what shows;
   - an opaque picture whose edges are all one plain white or black ground
     (a logo saved on white, its transparency lost): that ground taken back
     out from the edges in, so white inside the logo stays;
   - then the logo's own outline grown evenly all round in white (navy for
     a logo that is itself white), a soft shadow under it — drawn once into
     a picture, never a CSS filter;
   - a picture whose own design fills it (a photo, a coloured tile) is kept
     whole (kind 'tile'); one from a site that will not let it be read is
     shown as it is (kind 'raw'); one that will not load: kind 'none'.
   Each logo is read once; teamLogoCut(url) → Promise<{ kind, src, colours }>,
   teamLogoCut.peek(url) → the result once known (else null). */
const teamLogoCut = (() => {
  const cache = new Map();        // url -> { p, r }
  const MAX = 120;
  const WORK = 320;
  const CAN = typeof CanvasRenderingContext2D !== 'undefined';
  const lumOf = (r, g, b) => (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  function canvasOf(w, h){ const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
  function load(url, cors){
    return new Promise((res) => {
      const img = new Image();
      if(cors) img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => { const done = () => res(img); if(img.decode) img.decode().then(done, done); else done(); };
      img.onerror = () => res(null);
      img.src = url;
    });
  }
  // An opaque picture whose edges are ONE plain black or white ground — or
  // the grey-and-white squares of a "transparent" background that was saved
  // into the picture — that ground keyed out in place, from the edges in.
  // false = left whole.
  function keyGround(px, W, H){
    const N = W * H;
    if(W < 8 || H < 8) return false;
    const ring = [];
    for(const y of [0, 1, H - 2, H - 1]) for(let x = 0; x < W; x++) ring.push(y * W + x);
    for(let y = 2; y < H - 2; y++) for(const x of [0, 1, W - 2, W - 1]) ring.push(y * W + x);
    const mean = (ids) => { const m = [0, 0, 0]; ids.forEach(i => { m[0] += px[i * 4]; m[1] += px[i * 4 + 1]; m[2] += px[i * 4 + 2]; }); return m.map(v => v / Math.max(1, ids.length)); };
    const d3 = (i, G) => { const o = i * 4, a = px[o] - G[0], b = px[o + 1] - G[1], c = px[o + 2] - G[2]; return Math.sqrt(a * a + b * b + c * c); };
    let grounds = [mean(ring)];
    let G = grounds[0];
    const dist = (i) => grounds.length === 1 ? d3(i, grounds[0]) : Math.min(d3(i, grounds[0]), d3(i, grounds[1]));
    const fits = () => { let near = 0, dev = 0; ring.forEach(i => { const d = dist(i); if(d < 40){ near++; dev += d * d; } }); return { near, dev }; };
    let { near, dev } = fits();
    if(near < ring.length * 0.9){
      // two light greys taking turns (a checkerboard saved into the picture)
      const lum = (i) => lumOf(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
      const mid = ring.reduce((t, i) => t + lum(i), 0) / ring.length;
      const lo = ring.filter(i => lum(i) < mid), hi = ring.filter(i => lum(i) >= mid);
      if(lo.length < ring.length * 0.2 || hi.length < ring.length * 0.2) return false;
      const A = mean(lo), B = mean(hi);
      const grey = (c) => Math.min(c[0], c[1], c[2]) > 150 && Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) < 24;
      if(!grey(A) || !grey(B)) return false;
      grounds = [A, B];
      ({ near, dev } = fits());
      if(near < ring.length * 0.9) return false;                       // no plain ground all round
      G = B;
    } else {
      const black = Math.max(G[0], G[1], G[2]) < 64, white = Math.min(G[0], G[1], G[2]) > 196;
      if(!black && !white) return false;                               // a coloured ground: the logo's own tile
    }
    // how far a pixel may be from the ground and still be it (JPEG noise)
    const T1 = Math.min(64, Math.max(30, Math.sqrt(dev / near) * 3 + 22)), T2 = T1 + 72;
    const bg = new Uint8Array(N), q = new Int32Array(N);
    let qt = 0;
    const visit = (j) => { if(!bg[j] && dist(j) <= T1){ bg[j] = 1; q[qt++] = j; } };
    ring.forEach(visit);
    for(let qh = 0; qh < qt; qh++){
      const i = q[qh], x = i % W;
      if(x > 0) visit(i - 1);
      if(x < W - 1) visit(i + 1);
      if(i >= W) visit(i - W);
      if(i < N - W) visit(i + W);
    }
    if(qt < N * 0.04 || qt > N * 0.92) return false;                   // (nearly) all logo, or all ground: its own design
    for(let i = 0; i < N; i++){
      const o = i * 4;
      if(bg[i]){ px[o + 3] = 0; continue; }
      const x = i % W;
      if(!((x > 0 && bg[i - 1]) || (x < W - 1 && bg[i + 1]) || (i >= W && bg[i - W]) || (i < N - W && bg[i + W]))) continue;
      // the logo's rim: how much of it is logo, and its own colour back
      const d = dist(i);
      if(d >= T2) continue;
      const a = (d - T1) / (T2 - T1);
      if(a < 0.08){ px[o + 3] = 0; continue; }
      const g0 = grounds.length === 1 || d3(i, grounds[0]) < d3(i, grounds[1]) ? grounds[0] : grounds[1];
      for(let c = 0; c < 3; c++) px[o + c] = Math.max(0, Math.min(255, Math.round((px[o + c] - (1 - a) * g0[c]) / a)));
      px[o + 3] = Math.round(a * 255);
    }
    return true;
  }
  // The logo's own colours, strongest first — at most two, clearly apart in
  // hue: each hue weighed by how much of the logo it covers and how vivid it
  // is there (white, black and greys are not colours here). [] for a logo
  // with no colour of its own (a black / white crest, a speck of colour).
  // What the Match Intro is drawn in.
  // The logo's own colours, strongest first — at most two, clearly apart in
  // hue: each hue weighed by how much of the logo it covers and how vivid it
  // is there (white, black and greys are not colours here). [] for a logo
  // with no colour of its own (a black / white crest, a speck of colour).
  // What the Match Intro is drawn in.
  function coloursOf(px, W, H){
    const BINS = 24, wt = new Float64Array(BINS), sr = new Float64Array(BINS), sg = new Float64Array(BINS), sb = new Float64Array(BINS);
    const step = Math.max(1, Math.round(Math.sqrt(W * H / 30000)));
    let seen = 0;
    for(let y = 0; y < H; y += step) for(let xx = 0; xx < W; xx += step){
      const o = (y * W + xx) * 4;
      if(px[o + 3] < 200) continue;
      seen++;
      const r = px[o] / 255, g = px[o + 1] / 255, b = px[o + 2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2;
      if(d < 0.14 || l < 0.08 || l > 0.95) continue;
      const s = d / (1 - Math.abs(2 * l - 1));
      if(s < 0.3) continue;
      let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h = (h * 60 + 360) % 360;
      const k = Math.floor(h / 15) % BINS, w = s * (1 - 0.6 * Math.abs(2 * l - 1));
      wt[k] += w; sr[k] += px[o] * w; sg[k] += px[o + 1] * w; sb[k] += px[o + 2] * w;
    }
    if(!seen) return [];
    const near = (k) => [(k + BINS - 1) % BINS, k, (k + 1) % BINS];
    const score = (k) => near(k).reduce((t, j) => t + wt[j], 0);
    const hex = (k) => { let w = 0, r = 0, g = 0, b = 0; near(k).forEach(j => { w += wt[j]; r += sr[j]; g += sg[j]; b += sb[j]; });
      return '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v / w))).toString(16).padStart(2, '0')).join(''); };
    const order = [...Array(BINS).keys()].sort((a, b) => score(b) - score(a)), k1 = order[0];
    if(score(k1) < seen * 0.04) return [];
    const out = [hex(k1)];
    const k2 = order.find(k => Math.min(Math.abs(k - k1), BINS - Math.abs(k - k1)) >= 3 && score(k) >= score(k1) * 0.18 && score(k) >= seen * 0.03);
    if(k2 != null) out.push(hex(k2));
    return out;
  }
  function encode(c){
    return new Promise((res) => {
      try {
        if(c.toBlob && typeof URL !== 'undefined' && URL.createObjectURL) c.toBlob(b => res(b ? URL.createObjectURL(b) : null), 'image/png');
        else res(c.toDataURL('image/png'));
      } catch (e) { res(null); }
    });
  }
  function cut(img, url){
    let nw = img.naturalWidth || img.width, nh = img.naturalHeight || img.height;
    if(!nw || !nh){ nw = nh = WORK; }
    const raw = { kind: 'raw', src: url, colours: [] };
    const s = WORK / Math.max(nw, nh);
    const W = Math.max(1, Math.round(nw * s)), H = Math.max(1, Math.round(nh * s));
    const work = canvasOf(W, H), x = work.getContext('2d', { willReadFrequently: true });
    if(!x) return Promise.resolve(raw);
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(img, 0, 0, W, H);
    let data;
    try { data = x.getImageData(0, 0, W, H); } catch (e) { return Promise.resolve(raw); }   // another site's picture
    const px = data.data, N = W * H;
    let clear = 0;
    for(let i = 3; i < px.length; i += 4) if(px[i] < 250) clear++;
    let keyed = false;
    if(clear < N * 0.01){
      keyed = keyGround(px, W, H);
      if(!keyed) return Promise.resolve({ kind: 'tile', src: url, colours: coloursOf(px, W, H) });
    }
    let x0 = W, y0 = H, x1 = -1, y1 = -1, fn = 0, fl = 0;
    for(let y = 0; y < H; y++) for(let xx = 0; xx < W; xx++){
      const o = (y * W + xx) * 4, a = px[o + 3];
      if(a > 16){ if(xx < x0) x0 = xx; if(xx > x1) x1 = xx; if(y < y0) y0 = y; if(y > y1) y1 = y; }
      if(a >= 128){ fn++; fl += lumOf(px[o], px[o + 1], px[o + 2]); }
    }
    if(x1 < 0 || !fn) return Promise.resolve({ kind: 'none', src: '', colours: [] });
    if(keyed) x.putImageData(data, 0, 0);
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1, M = Math.max(cw, ch);
    const art = canvasOf(cw, ch);
    art.getContext('2d').drawImage(work, x0, y0, cw, ch, 0, 0, cw, ch);
    // the white line: the logo's own outline grown evenly all round (navy
    // round a logo that is itself mostly white, or it would vanish)
    const tone = fl / fn, back = tone > 0.84 ? '#141b2d' : '#ffffff';
    const P = Math.ceil(M * 0.1), lay = canvasOf(cw + 2 * P, ch + 2 * P), g = lay.getContext('2d');
    const sil = canvasOf(cw, ch), sg = sil.getContext('2d');
    sg.drawImage(art, 0, 0); sg.globalCompositeOperation = 'source-in'; sg.fillStyle = back; sg.fillRect(0, 0, cw, ch);
    const r = M * 0.04;
    for(let k = 0; k < 32; k++){ const t = k / 32 * Math.PI * 2; for(const f of [1, 0.6, 0.3]) g.drawImage(sil, P + Math.cos(t) * r * f, P + Math.sin(t) * r * f); }
    g.drawImage(sil, P, P);
    g.drawImage(art, P, P);
    const out = canvasOf(lay.width, lay.height), o = out.getContext('2d');
    o.shadowColor = 'rgba(0,0,0,0.45)'; o.shadowBlur = M * 0.04; o.shadowOffsetY = M * 0.02;
    o.drawImage(lay, 0, 0);
    const colours = coloursOf(px, W, H);
    return encode(out).then(src => src ? { kind: 'cut', src, colours } : { kind: 'tile', src: url, colours });
  }
  function teamLogoCut(url){
    const u = typeof url === 'string' ? url : '';
    if(!u) return Promise.resolve({ kind: 'none', src: '', colours: [] });
    let e = cache.get(u);
    if(e) return e.p;
    e = { p: null, r: null };
    cache.set(u, e);
    if(cache.size > MAX){ const [k, old] = cache.entries().next().value; cache.delete(k); if(old.r && old.r.src && old.r.src.startsWith('blob:')) URL.revokeObjectURL(old.r.src); }
    const remote = /^https?:/i.test(u) && !u.startsWith(location.origin);
    e.p = (CAN ? load(u, remote).then(img => img || (remote ? load(u, false) : null)) : Promise.resolve(null))
      .then(img => {
        if(!CAN) return { kind: 'raw', src: u, colours: [] };
        if(!img) return { kind: 'none', src: '', colours: [] };
        try { return cut(img, u); } catch (err) { return { kind: 'raw', src: u, colours: [] }; }
      })
      .then(r => { e.r = r; return r; });
    return e.p;
  }
  teamLogoCut.peek = (url) => { const e = cache.get(url); return e ? e.r : null; };
  return teamLogoCut;
})();
