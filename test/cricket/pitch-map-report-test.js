// 🎯📑 THE MATCH REPORT'S PITCH MAPS — the Bowler Type & Pitch Map pages of
// the PDF match report, built by /match-report.js with /pitch-map.js from the
// saved balls and the bowlers' saved profiles:
//   • switch on: every bowler's own spell — the balls they bowled, the marks
//     saved on them, lengths on their own pace / spin scale, their wickets,
//     their bowling type — and the figures agree with the scorecard
//   • nothing is made up: a ball nobody marked counts as not marked, a bowler
//     nobody set up is "Bowling type not set", a run out is not the bowler's
//   • switch off, or an old match: the report is what it was, page for page
//   • the PDF (when jspdf is installed — MR_LIBS=<dir holding node_modules>):
//     the pages come right after each innings' bowling, every page titled,
//     no section of empty cards, drawn as vectors, a small file
//
//   MR_LIBS=<dir> node test/cricket/pitch-map-report-test.js
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const M = require('../../match-report.js');
const PM = require('../../pitch-map.js');
const { makeMatch } = require('./match-report-fixture.js');

let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
function lib(name){
  for(const d of [process.env.MR_LIBS, ROOT].filter(Boolean)){
    try{ return require(require.resolve(name, { paths: [d] })); }catch(e){ /* next */ }
  }
  return null;
}
const clone = (o) => JSON.parse(JSON.stringify(o));
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);

// the report test's own simulated match, with marks on most balls (seeded)
const SPIN = { 'Jugraj Mehta': 1, 'Het Patel': 1, 'Shubham Mane': 1 };
const PROFILES = [
  { name: 'Jugraj Mehta', profile: { arm: 'R', type: 'offspin', variations: ['doosra', 'armball'] } },
  { name: 'Het Patel', profile: { arm: 'L', type: 'lao', variations: ['armball'] } },
  { name: 'Yuvraj Desai', profile: { arm: 'R', type: 'fast', variations: ['yorker', 'bouncer', 'slower'] } },
  { name: 'Iqbal Abdullah', profile: { arm: 'L', type: 'fastmed', variations: [] } },
  { name: 'Shubham Mane', profile: { arm: 'R', type: 'legspin', variations: ['googly', 'topspinner'] } }
];
function marked(seed){
  const snap = makeMatch({ seed: 7 });
  let s = seed;
  const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  snap.balls.forEach(b => {
    if(b.ballType === 'PEN' || r() < 0.14) return;
    const hand = (snap.hands || {})[b.striker] === 'L' ? 'L' : 'R';
    const k = SPIN[b.bowler] ? 'spin' : 'pace';
    if(r() < 0.03){ b.pitch = PM.cleanPitch({ ft: true, hand, k }); return; }
    const off = (r() - 0.35) * 0.9;
    b.pitch = PM.cleanPitch({ x: hand === 'L' ? off : -off, y: k === 'spin' ? 2 + r() * 6 : 2.5 + r() * 9.5, hand, k });
  });
  return snap;
}
const withSwitch = (snap, on, profiles) => Object.assign(clone(snap), { pitchMap: on ? { on: true, profiles: profiles || PROFILES } : null });

function modelSuite(){
  console.log('\n######## the model ########');
  const base = marked(99);
  const old = clone(base); delete old.pitchMap; // a match saved before the switch existed
  const mOn = M.buildModel(withSwitch(base, true));
  const mOff = M.buildModel(withSwitch(base, false));
  const mOld = M.buildModel(old);
  eq('switch on / off / an old match', [mOn.pitch.on, mOff.pitch.on, mOld.pitch.on], [true, false, false]);
  eq('off and old: no bowler gets a pitch map', [mOff, mOld].map(m => m.innings.some(i => i.bowling.some(w => 'pitch' in w))), [false, false]);
  eq('off: the model is the old match\'s, field for field', JSON.stringify(Object.assign({}, mOff, { generatedAt: 0, pitch: 0 })) === JSON.stringify(Object.assign({}, mOld, { generatedAt: 0, pitch: 0 })), true);
  eq('on: every bowler of both innings has one', mOn.innings.map(i => i.bowling.every(w => w.pitch && w.pitch.a)), [true, true]);

  mOn.innings.forEach(inn => {
    const L = s => `inn ${inn.no}: ${s}`;
    const balls = base.balls.filter(b => b.innings === inn.no && PM.isDelivery(b));
    const of = (w) => balls.filter(b => b.bowler === w.name);
    eq(L('each spell is the bowler\'s own deliveries'), inn.bowling.map(w => w.pitch.a.total), inn.bowling.map(w => of(w).length));
    eq(L('marked = the balls with a saved mark, never more'), inn.bowling.map(w => w.pitch.a.mapped), inn.bowling.map(w => of(w).filter(b => b.pitch).length));
    eq(L('…and every other ball is listed as not marked'), inn.bowling.map(w => w.pitch.a.unmapped.length), inn.bowling.map(w => of(w).filter(b => !b.pitch).length));
    eq(L('runs and wickets agree with the scorecard'), inn.bowling.map(w => [w.pitch.a.runs, w.pitch.a.wickets]), inn.bowling.map(w => [w.runs, w.wickets]));
    eq(L('wides / no balls agree with the scorecard'), inn.bowling.map(w => [w.pitch.a.wides, w.pitch.a.noBalls]), inn.bowling.map(w => [w.wd, w.nb]));
    eq(L('each marker sits where it was saved'), inn.bowling.every(w => w.pitch.a.markers.every(mk => {
      const b = of(w).find(x => (x.deliveryId || '') === mk.id) || of(w)[Number(mk.id.slice(1))];
      return mk.ft ? !!(b && b.pitch && b.pitch.ft) : !!(b && b.pitch && b.pitch.x === mk.x && b.pitch.y === mk.y);
    })), true);
  });

  const bowl = (name) => { for(const i of mOn.innings){ const w = i.bowling.find(x => x.name === name); if(w) return w; } return null; };
  const jm = bowl('Jugraj Mehta'), yd = bowl('Yuvraj Desai'), none = mOn.innings[0].bowling.concat(mOn.innings[1].bowling).find(w => !PROFILES.some(p => p.name === w.name));
  eq('a saved profile is shown as set: type, arm, variations', [jm.pitch.text, jm.pitch.vars, yd.pitch.text, yd.pitch.vars], ['Right-arm off spin', ['Doosra', 'Arm ball'], 'Right-arm fast', ['Yorker', 'Bouncer', 'Slower ball']]);
  eq('a bowler nobody set up: no type made up', [none.pitch.profile, none.pitch.text, none.pitch.vars], [null, '', []]);
  eq('lengths on the bowler\'s own scale: spinner on the spin scale, quick on the pace scale', [jm.pitch.kind, yd.pitch.kind,
    jm.pitch.a.markers.filter(mk => !mk.ft).every(mk => mk.length === PM.classifyLength(mk.y, 'spin')),
    yd.pitch.a.markers.filter(mk => !mk.ft).every(mk => mk.length === PM.classifyLength(mk.y, 'pace'))], ['spin', 'pace', true, true]);
  // the profile decides the scale, not how the ball was tagged when it was marked
  const re = withSwitch(base, true, PROFILES.map(p => p.name === 'Yuvraj Desai' ? { name: p.name, profile: { arm: 'R', type: 'offspin' } } : p));
  const yd2 = M.buildModel(re).innings.map(i => i.bowling.find(w => w.name === 'Yuvraj Desai')).find(Boolean);
  eq('a profile corrected later re-reads the same marks on the new scale', yd2.pitch.a.markers.filter(mk => !mk.ft).every(mk => mk.length === PM.classifyLength(mk.y, 'spin') && mk.k === 'spin'), true);
  eq('lengths and lines add up to the marked balls', mOn.innings.map(i => i.bowling.every(w => sum(Object.values(w.pitch.a.lengths), z => z.count) === w.pitch.a.mapped
    && sum(Object.values(w.pitch.a.lines), z => z.count) === w.pitch.a.pitched && w.pitch.a.pitched + w.pitch.a.fullTosses === w.pitch.a.mapped)), [true, true]);

  // a run out off a marked ball: drawn where it fell, never counted as the bowler's
  const ro = clone(base), rb = ro.balls.find(b => b.isWicket && b.dismissalType === 'Run Out');
  rb.pitch = PM.cleanPitch({ x: -0.3, y: 7, hand: 'R', k: SPIN[rb.bowler] ? 'spin' : 'pace' });
  const rw = M.buildModel(withSwitch(ro, true)).innings.find(i => i.no === rb.innings).bowling.find(w => w.name === rb.bowler);
  const rmk = rw.pitch.a.markers.find(mk => mk.wicket && !mk.credited);
  eq('a run out: shown on the map as a wicket that fell, not credited, the batter named', [!!rmk, rmk && rmk.how, rmk && rmk.out, rw.pitch.a.wickets === rw.wickets], [true, 'Run Out', rb.dismissedPlayer, true]);
  // a wide keeps its own mark and is not a legal ball
  const wd = clone(base), wb = wd.balls.find(b => b.ballType === 'Wd');
  wb.pitch = PM.cleanPitch({ x: -1.1, y: 6.5, hand: 'R', k: 'pace' });
  const ww = M.buildModel(withSwitch(wd, true)).innings.find(i => i.no === wb.innings).bowling.find(w => w.name === wb.bowler);
  const wmk = ww.pitch.a.markers.find(mk => mk.ballType === 'Wd' && mk.x === -1.1);
  eq('a wide keeps its own mark, wide outside off, not a legal ball', [!!wmk, wmk && wmk.line, wmk && wmk.legal, wmk && wmk.outcome], [true, 'wideoff', false, 'extra']);
  // a super over's balls are not the innings' spell
  const so = clone(base);
  so.balls.push({ innings: 3, battingTeam: 'A', over: '0.1', ballType: '4', runs: 4, striker: 'Aman Khan', bowler: 'Yuvraj Desai', superOverId: 'X-SO1', phase: 'SUPER_OVER', bowlerFacts: { legal: true, runs: 4 }, pitch: PM.cleanPitch({ x: 0, y: 1, hand: 'R', k: 'pace' }) });
  const ys = M.buildModel(withSwitch(so, true)).innings.map(i => i.bowling.find(w => w.name === 'Yuvraj Desai')).find(Boolean);
  eq('a super over ball is not counted in the innings\' pitch map', [ys.pitch.a.total, ys.pitch.a.mapped], [yd.pitch.a.total, yd.pitch.a.mapped]);
  // a broken mark is dropped, not drawn
  const bad = clone(base); bad.balls.forEach(b => { if(b.pitch && !b.pitch.ft) b.pitch = { x: 'abc', y: null }; });
  const bm = M.buildModel(withSwitch(bad, true));
  eq('a broken mark is not drawn anywhere (only the full tosses stay)', bm.innings.every(i => i.bowling.every(w => w.pitch.a.markers.every(mk => mk.ft))), true);
  return { base };
}

function pdfSuite(ctx){
  console.log('\n######## the PDF ########');
  const jspdf = lib('jspdf');
  if(!jspdf){ console.log('  SKIP  PDF checks — jspdf not installed (set MR_LIBS)'); return; }
  // every text drawn, with its page; the page titles (drawn at y = 25)
  function run(model){
    const out = { texts: [], titles: {}, images: [], fills: [], pages: 0 };
    function S(o){
      const d = new jspdf.jsPDF(o), tx = d.text.bind(d), ai = d.addImage.bind(d), sf = d.setFillColor.bind(d);
      d.setFillColor = function(r, g, b){ out.fills.push({ pg: d.internal.getCurrentPageInfo().pageNumber, c: [r, g, b].join() }); return sf.apply(null, arguments); };
      d.text = function(t, x, yy){
        const pg = d.internal.getCurrentPageInfo().pageNumber;
        out.texts.push({ t: String(t), pg });
        if(Math.abs(yy - 25) < 0.01) out.titles[pg] = String(t);
        return tx.apply(null, arguments);
      };
      d.addImage = function(){ out.images.push(arguments[6]); return ai.apply(null, arguments); };
      return d;
    }
    const doc = M.buildPdf(S, model, {});
    out.pages = doc.getNumberOfPages();
    out.flow = Object.keys(out.titles).map(Number).sort((a, b) => a - b).map(p => out.titles[p]);
    out.on = (re) => out.texts.filter(x => re.test(out.titles[x.pg] || '')).map(x => x.t);
    out.bytes = Buffer.from(doc.output('arraybuffer'));
    return out;
  }
  const mOn = M.buildModel(withSwitch(ctx.base, true));
  const on = run(mOn), off = run(M.buildModel(withSwitch(ctx.base, false)));
  const oldSnap = clone(ctx.base); delete oldSnap.pitchMap;
  const old = run(M.buildModel(oldSnap));
  eq('off: the same pages and titles as an old match', [off.pages, off.flow], [old.pages, old.flow]);
  eq('off: no pitch map page', off.flow.some(t => /^PITCH MAPS/.test(t)), false);
  const pm = on.flow.filter(t => /^PITCH MAPS/.test(t));
  eq('on: the old pages are all still there, in order, plus only the pitch map pages', on.flow.filter(t => !/^PITCH MAPS/.test(t)), off.flow);
  eq('on: the page count grows by the pitch map pages only', on.pages - off.pages, pm.length);
  eq('on: every page has its title (no blank page)', on.flow.length, on.pages - 1);
  const lbl = (i) => i.label.toUpperCase(), sh = (k) => mOn.teams[k].short.toUpperCase(), opp = (k) => k === 'A' ? 'B' : 'A';
  mOn.innings.forEach((inn, n) => {
    // the bowling heading is a page title, or drawn under the batting when it fits there
    const head = 'PITCH MAPS  ·  ' + sh(opp(inn.team)) + ' BOWLING  ·  ' + lbl(inn), bowlHead = 'BOWLING  ·  ' + sh(opp(inn.team)) + '  ·  ' + lbl(inn);
    const pages = Object.keys(on.titles).map(Number);
    const pmPages = pages.filter(p => on.titles[p].indexOf(head) === 0), first = Math.min(...pmPages), last = Math.max(...pmPages);
    const bowlPages = on.texts.filter(x => x.t.indexOf(bowlHead) === 0).map(x => x.pg);
    const nextTitle = n + 1 < mOn.innings.length ? 'SCORECARD  ·  ' + lbl(mOn.innings[n + 1]) : 'PLAYER PERFORMANCES';
    const nextPg = pages.find(p => on.titles[p] === nextTitle);
    eq(`inn ${inn.no}: the pitch maps follow that innings' bowling, on pages of their own, before what comes next`,
      [pmPages.length > 0, bowlPages.length > 0 && Math.max(...bowlPages) === first - 1, last - first + 1 === pmPages.length, nextPg === last + 1],
      [true, true, true, true]);
  });
  const txt = on.on(/^PITCH MAPS/);
  const all = mOn.innings.reduce((a, i) => a.concat(i.bowling), []);
  eq('every bowler of both sides has a card', all.every(w => txt.some(t => t.indexOf(M.pdfSafe(w.name)) === 0)), true);
  eq('…with their saved bowling type, or "Bowling type not set"', [txt.includes('Right-arm off spin'), txt.includes('Left-arm orthodox'), txt.includes('Right-arm fast'),
    txt.filter(t => t === 'Bowling type not set').length], [true, true, true, all.filter(w => !w.pitch.text).length]);
  eq('…and their variations', [txt.includes('Variations: Doosra, Arm ball'), txt.includes('Variations: Googly, Top spinner')], [true, true]);
  eq('how much of each spell was marked, as counted', all.filter(w => w.pitch.a.mapped).every(w => txt.includes(w.pitch.a.mapped + ' of ' + w.pitch.a.total + ' balls marked  ·  ' + w.pitch.a.coverage + '%')), true);
  eq('the scale named on each card: spin for a spinner, pace for a quick', [txt.filter(t => /on the spin lengths$/.test(t)).length, txt.filter(t => /on the pace lengths$/.test(t)).length],
    [all.filter(w => w.pitch.a.mapped && w.pitch.kind === 'spin').length, all.filter(w => w.pitch.a.mapped && w.pitch.kind !== 'spin').length]);
  eq('the spin scale\'s own last length, "Short ball", on a spinner\'s rail', txt.includes('SHORT BALL'), true);
  // each length in its own colour, the one the screen gives it (the rail's bar), on every pitch page with a map
  const tint = (hex) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join();
  const pmFills = on.fills.filter(f => /^PITCH MAPS/.test(on.titles[f.pg] || '')).map(f => f.c);
  eq('every length its own colour, as on the screen (yorker … bouncer)', PM.LENGTH_ORDER.filter(id => PM.ZONE_TINT[id]).map(id => pmFills.includes(tint(PM.ZONE_TINT[id]))),
    PM.LENGTH_ORDER.filter(id => PM.ZONE_TINT[id]).map(() => true));
  eq('…and none of them on a page without a pitch map', off.fills.some(f => Object.values(PM.ZONE_TINT).map(tint).includes(f.c)), false);
  eq('drawn as vectors: no picture embedded for a pitch map', on.images.filter(n => n !== 'brand' && !/^logo/.test(n || '')).length, 0);
  eq('a real PDF file, still small (' + Math.round(on.bytes.length / 1024) + ' KB)', [on.bytes.slice(0, 5).toString(), on.bytes.length < 1400 * 1024], ['%PDF-', true]);

  // a bowler with no ball marked: the small card, saying so — nothing drawn for them
  const part = clone(ctx.base); part.balls.forEach(b => { if(b.bowler === 'Yuvraj Desai') delete b.pitch; });
  const pmd = M.buildModel(withSwitch(part, true)), yd = pmd.innings.map(i => i.bowling.find(w => w.name === 'Yuvraj Desai')).find(Boolean);
  const pt = run(pmd).on(/^PITCH MAPS/);
  eq('a bowler nobody marked: a short card that says so, no map made up', [yd.pitch.a.mapped, pt.includes('None of the ' + yd.pitch.a.total + ' balls was marked on the pitch map'), pt.some(t => /^\d+ of \d+ balls marked/.test(t) && t.indexOf(yd.pitch.a.total + ' balls') > 0 && t.indexOf('0 of') === 0)], [0, true, false]);
  // switch on but nothing marked and no bowler set up: no section of empty cards
  const bare = clone(ctx.base); bare.balls.forEach(b => { delete b.pitch; });
  const bareRun = run(M.buildModel(withSwitch(bare, true, [])));
  eq('on, nothing marked, no profile: no pitch map pages at all', [bareRun.pages, bareRun.flow.some(t => /^PITCH MAPS/.test(t))], [off.pages, false]);
  // switch on, no marks, but profiles saved: the profiles and figures, no map
  const profRun = run(M.buildModel(withSwitch(bare, true)));
  const pr = profRun.on(/^PITCH MAPS/);
  eq('on, nothing marked but profiles saved: short cards with the types, no pitch drawn', [profRun.flow.some(t => /^PITCH MAPS/.test(t)), pr.includes('Right-arm off spin'), pr.includes('OFF SIDE')], [true, true, false]);
  // an old saved match, opened with the switch on: builds, says nothing was marked
  let ok = true; try{ run(M.buildModel(withSwitch(makeMatch({ seed: 5 }), true))).bytes.length; }catch(e){ ok = false; console.log(e); }
  eq('an older match (no marks anywhere) still builds with the switch on', ok, true);
  // names outside the PDF font never break it
  const odd = clone(ctx.base), ob = odd.balls.find(b => b.bowler === 'Jugraj Mehta' && b.pitch);
  odd.balls.filter(b => b.bowler === 'Jugraj Mehta').forEach(b => { b.bowler = 'जुगराज “Jug” Mehta'; });
  odd.innings.forEach(i => (i.bowling || []).forEach(w => { if(w.name === 'Jugraj Mehta') w.name = 'जुगराज “Jug” Mehta'; }));
  ok = !!ob; try{ run(M.buildModel(withSwitch(odd, true, [{ name: 'जुगराज “Jug” Mehta', profile: { arm: 'R', type: 'offspin' } }]))).bytes.length; }catch(e){ ok = false; console.log(e); }
  eq('a name outside the PDF font never breaks the pitch map pages', ok, true);
}

(async () => {
  const ctx = modelSuite();
  pdfSuite(ctx);
  console.log(`\n================ ${pass} passed, ${fail} failed ================`);
  process.exit(fail ? 1 : 0);
})();
