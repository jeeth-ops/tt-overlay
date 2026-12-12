// Reads back what the PDF match report draws, for the report tests
// (match-report-test, pitch-map-report-test):
//   • every text, with its page, place and size; the pictures and where they
//     go; the fill colours; the bookmarks (the report's parts, and each
//     bowler's own page under their side's bowling)
//   • each page's title: a part's kicker or the running title, both drawn
//     just under the header (y 29 / 29.5) on every page but the cover
//   • the wagon wheels, in order: each draws its two side names at 6.6 pt
//     (a left-hander's leg side on the left), then the reason when it is empty
//   • pngInfo: the size and the edge pixels of a PNG (the brand logo), to see
//     that it has no frame or corners of its own
'use strict';
const zlib = require('zlib');

const EMPTY_WHEEL = ['No ball-by-ball record', 'No runs off the bat', 'Did not face a ball', 'Shot locations not recorded', 'No shot locations recorded'];

function spyPdf(jspdf, M, model, images){
  const out = { texts: [], images: [], fills: [], marks: [], pages: 0 };
  function S(o){
    const d = new jspdf.jsPDF(o);
    const pg = () => d.internal.getCurrentPageInfo().pageNumber;
    const tx = d.text.bind(d), ai = d.addImage.bind(d), sf = d.setFillColor.bind(d);
    d.text = function(t, x, y){ out.texts.push({ t: String(t), x, y, size: d.getFontSize(), pg: pg() }); return tx.apply(null, arguments); };
    d.addImage = function(){ const a = arguments; out.images.push({ data: a[0], fmt: a[1], x: a[2], y: a[3], w: a[4], h: a[5], alias: a[6], pg: pg() }); return ai.apply(null, arguments); };
    d.setFillColor = function(r, g, b){ out.fills.push({ pg: pg(), c: [r, g, b].join() }); return sf.apply(null, arguments); };
    if(d.outline){
      const oa = d.outline.add.bind(d.outline);
      d.outline.add = function(parent, title, opt){ out.marks.push({ title: String(title), pg: opt && opt.pageNumber, kid: !!parent }); return oa(parent, title, opt); };
    }
    return d;
  }
  const doc = M.buildPdf(S, model, images || {});
  out.pages = doc.getNumberOfPages();
  out.bytes = Buffer.from(doc.output('arraybuffer'));
  out.parts = out.marks.filter(mk => !mk.kid);
  out.kids = [];
  let cur = null;
  out.marks.forEach(mk => { if(!mk.kid) cur = mk; else out.kids.push(Object.assign({ part: cur && cur.title }, mk)); });
  out.titles = {};
  out.texts.forEach(x => {
    if(x.pg > 1 && !out.titles[x.pg] && (Math.abs(x.y - 29) < 0.01 || Math.abs(x.y - 29.5) < 0.01)) out.titles[x.pg] = x.t;
  });
  out.onPages = (ps) => out.texts.filter(x => ps.includes(x.pg)).map(x => x.t);
  out.has = (t) => out.texts.some(x => x.t === t);
  out.count = (t) => out.texts.filter(x => x.t === t).length;
  out.wheels = [];
  for(let i = 0; i + 1 < out.texts.length; i++){
    const a = out.texts[i], b = out.texts[i + 1];
    if(a.size !== 6.6 || b.size !== 6.6) continue;
    if(!((a.t === 'OFF SIDE' && b.t === 'LEG SIDE') || (a.t === 'LEG SIDE' && b.t === 'OFF SIDE'))) continue;
    const next = out.texts.slice(i + 2, i + 4).map(x => x.t);
    out.wheels.push({ hand: a.t === 'LEG SIDE' ? 'L' : 'R', empty: next.find(t => EMPTY_WHEEL.includes(t)) || '', view: next.includes('RIGHT-HANDED VIEW'), pg: a.pg });
    i++;
  }
  return out;
}

// an 8-bit PNG (indexed, RGB or RGBA): its size and the colours of its outer ring of pixels
function pngInfo(buf){
  let p = 8, w = 0, h = 0, type = 0, depth = 0, plte = null;
  const idat = [];
  while(p < buf.length){
    const len = buf.readUInt32BE(p), kind = buf.toString('ascii', p + 4, p + 8), data = buf.slice(p + 8, p + 8 + len);
    if(kind === 'IHDR'){ w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; }
    else if(kind === 'PLTE') plte = data;
    else if(kind === 'IDAT') idat.push(data);
    else if(kind === 'IEND') break;
    p += 12 + len;
  }
  if(depth !== 8 || [2, 3, 6].indexOf(type) < 0) return { w, h, ring: null };
  const raw = zlib.inflateSync(Buffer.concat(idat)), bpp = type === 3 ? 1 : type === 2 ? 3 : 4, stride = w * bpp, rows = [];
  let prev = Buffer.alloc(stride);
  for(let r = 0; r < h; r++){
    const f = raw[r * (stride + 1)], line = Buffer.from(raw.slice(r * (stride + 1) + 1, (r + 1) * (stride + 1)));
    for(let i = 0; i < stride; i++){
      const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if(f === 1) v += a;
      else if(f === 2) v += b;
      else if(f === 3) v += (a + b) >> 1;
      else if(f === 4){ const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line[i] = v & 255;
    }
    rows.push(line); prev = line;
  }
  const px = (x, y) => {
    if(type === 3){ const k = rows[y][x] * 3; return [plte[k], plte[k + 1], plte[k + 2], 255]; }
    const o = x * bpp; return [rows[y][o], rows[y][o + 1], rows[y][o + 2], bpp === 4 ? rows[y][o + 3] : 255];
  };
  const ring = [];
  for(let x = 0; x < w; x++){ ring.push(px(x, 0), px(x, h - 1)); }
  for(let y = 0; y < h; y++){ ring.push(px(0, y), px(w - 1, y)); }
  return { w, h, ring, corners: [px(0, 0), px(w - 1, 0), px(0, h - 1), px(w - 1, h - 1)] };
}

module.exports = { spyPdf, pngInfo, EMPTY_WHEEL };
