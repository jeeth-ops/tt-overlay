// 🎯 BOWLER PROFILE & PITCH MAP — the module (pitch-map.js) on its own:
//   • the inlined copies in both panels match the module (--sync rewrites them)
//   • line & length: the documented zones, right- and left-handers, pace
//     and spin scales, the full toss as its own class, the zone edges,
//     configure() replacing the tables
//   • a stored spot: metres, rounded, clamped; anything else refused
//   • a bowler's profile: only known values, left-arm types are left-arm,
//     the scorer's own variations kept (no markup), how it reads
//   • what each delivery did to its bowler — the panel's own rules (wides,
//     no balls, byes, leg byes, run outs not credited, Nb boundaries)
//   • the analysis: counts only what was saved — total vs marked, coverage,
//     shares of what they say, runs and economy per zone only with 6+ legal
//     balls, the wicket grid, per bowler, per innings and Super Over
//   • drawing units ↔ metres round-trip exactly; the SVG scene draws
//   • the pitch save queue: sent once per mark, a re-mark replaces it,
//     kept until the server says so, retried, dropped when refused for good
//   • the profile store: a save leaves the outbox only once stored, is
//     retried, wins over an older server copy; 401/403 → kept on this laptop
//
//   node test/cricket/pitch-map-test.js
//   node test/cricket/pitch-map-test.js --sync   re-inline the module into the panels
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'pitch-map.js'), 'utf8');
const PANELS = ['cricket-panel.html', 'cricket-panel3.html'];
const BEGIN = '/* PITCH-MAP:BEGIN', END = '/* PITCH-MAP:END */';
function split(html){
  const b = html.indexOf(BEGIN), e = html.indexOf(END);
  if(b < 0 || e < 0) return null;
  const headEnd = html.indexOf('*/', b) + 2;
  return { before: html.slice(0, headEnd), inner: html.slice(headEnd, e), after: html.slice(e) };
}
if(process.argv.includes('--sync')){
  PANELS.forEach(f => {
    const p = path.join(ROOT, f), parts = split(fs.readFileSync(p, 'utf8'));
    if(!parts) throw new Error('no PITCH-MAP markers in ' + f);
    fs.writeFileSync(p, parts.before + '\n' + SRC + parts.after);
    console.log('synced', f);
  });
  process.exit(0);
}

const PM = require('../../pitch-map.js');
let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function syncSuite(){
  console.log('\n######## inlined copies ########');
  PANELS.forEach(f => {
    const parts = split(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    eq(`${f}: carries pitch-map.js unchanged`, !!parts && parts.inner === '\n' + SRC, true);
  });
}

function zonesSuite(){
  console.log('\n######## line & length ########');
  const L = PM.classifyLine, N = PM.classifyLength;
  // a right-hander's off side is to the bowler's LEFT (negative x)
  eq('right-hander: middle, middle & off, off stump, outside off, wide outside off', [L(0, 'R'), L(-0.05, 'R'), L(-0.12, 'R'), L(-0.3, 'R'), L(-0.8, 'R')], ['middle', 'midoff', 'off', 'outoff', 'wideoff']);
  eq('right-hander: middle & leg, leg stump, outside leg, wide outside leg', [L(0.05, 'R'), L(0.12, 'R'), L(0.3, 'R'), L(0.8, 'R')], ['midleg', 'leg', 'outleg', 'wideleg']);
  eq('a left-hander mirrors it (the same spot is outside LEG)', [L(-0.3, 'L'), L(0.3, 'L'), L(-0.12, 'L'), L(0.12, 'L')], ['outleg', 'outoff', 'leg', 'off']);
  eq('zone edges are half-open (from <= offset < to)', [L(-0.03, 'R'), L(-0.09, 'R'), L(-0.15, 'R'), L(-0.55, 'R'), L(0.03, 'R')], ['midoff', 'off', 'outoff', 'wideoff', 'middle']);
  eq('pace lengths', [N(0.5, 'pace'), N(1.99, 'pace'), N(2, 'pace'), N(7, 'pace'), N(9, 'pace'), N(11, 'pace'), N(13, 'pace')], ['yorker', 'yorker', 'full', 'good', 'back', 'short', 'bouncer']);
  eq('spin lengths are fuller', [N(1, 'spin'), N(3, 'spin'), N(4.5, 'spin'), N(6, 'spin'), N(8, 'spin'), N(10, 'spin')], ['yorker', 'full', 'good', 'back', 'short', 'bouncer']);
  eq('a spinner\'s "bouncer" is a short ball', PM.lengthZone('bouncer', 'spin').label, 'Short ball');
  eq('the full toss is its own class, not a length on the pitch', [PM.classify({ ft: true }), PM.lengthZone('fulltoss').label], [{ line: null, length: 'fulltoss' }, 'Full toss']);
  eq('every documented line covers the whole width once', PM.LINES.map(z => z.id), ['wideoff', 'outoff', 'off', 'midoff', 'middle', 'midleg', 'leg', 'outleg', 'wideleg']);
  // configure: a new pace scale (yorker under 1.5 m) — and back
  const before = PM.LENGTHS.pace.slice();
  PM.configure({ lengths: { pace: [
    { id: 'yorker', label: 'Yorker', from: -Infinity, to: 1.5 }, { id: 'full', label: 'Full', from: 1.5, to: 6 }, { id: 'good', label: 'Good length', from: 6, to: 8 },
    { id: 'back', label: 'Back of a length', from: 8, to: 10 }, { id: 'short', label: 'Short', from: 10, to: 12 }, { id: 'bouncer', label: 'Bouncer', from: 12, to: Infinity }] } });
  eq('configure() replaces a scale', N(1.8, 'pace'), 'full');
  PM.configure({ lengths: { pace: [{ id: 'nonsense', from: 0, to: 1 }] } });
  eq('…a malformed table is ignored', N(1.8, 'pace'), 'full');
  PM.configure({ lengths: { pace: before } });
  eq('…and the documented one comes back', N(1.8, 'pace'), 'yorker');
}

function pitchSuite(){
  console.log('\n######## a stored spot ########');
  const c = PM.cleanPitch;
  eq('metres, rounded to the centimetre, classified again (the sent line/length are ignored)', c({ x: -0.1234, y: 7.456, hand: 'R', k: 'pace', line: 'x', length: 'y' }), { x: -0.12, y: 7.46, hand: 'R', k: 'pace', line: 'off', length: 'good', v: 1 });
  eq('clamped to the drawable pitch', [c({ x: -5, y: -9, hand: 'R' }).x, c({ x: -5, y: -9, hand: 'R' }).y, c({ x: 5, y: 99, hand: 'R' }).y], [-1.75, -1.5, 22.5]);
  eq('a full toss keeps only hand and scale', c({ ft: 1, x: 3, y: 4, hand: 'L', k: 'spin' }), { ft: true, hand: 'L', k: 'spin', line: null, length: 'fulltoss', v: 1 });
  eq('refused: nothing, text, half a spot, not a number', [c(null), c('4'), c({ x: 1 }), c({ x: 'a', y: 2 }), c({ x: NaN, y: 1 }), c({ x: Infinity, y: 1 })], [null, null, null, null, null, null]);
  eq('unknown hand / scale fall back to right-hander / pace', [c({ x: 0, y: 1, hand: '?', k: '?' }).hand, c({ x: 0, y: 1, hand: '?', k: '?' }).k], ['R', 'pace']);
  eq('samePitch: equal after cleaning; a full toss is not a spot', [PM.samePitch({ x: 0.101, y: 5, hand: 'R' }, { x: 0.1, y: 5.001, hand: 'R' }), PM.samePitch({ ft: true }, { x: 0, y: 0 }), PM.samePitch(null, null)], [true, false, true]);
  eq('describe()', [PM.describe({ x: -0.3, y: 7, hand: 'R', k: 'pace' }), PM.describe({ ft: true })], ['Good length · Outside off', 'Full toss']);
}

function profileSuite(){
  console.log('\n######## the bowler\'s profile ########');
  const c = PM.cleanProfile;
  eq('only known values are kept', c({ arm: 'R', type: 'fastmed', variations: ['yorker', 'bogus', 'yorker', 'bouncer'], extra: [] }), { arm: 'R', type: 'fastmed', typeOther: '', variations: ['yorker', 'bouncer'], extra: [] });
  eq('left-arm orthodox / wrist spin are left-arm by name', [c({ arm: 'R', type: 'lao' }).arm, c({ type: 'lawrist' }).arm], ['L', 'L']);
  eq('the scorer\'s own type and variations: kept, cleaned of markup, no duplicates of a known one', c({ type: 'other', typeOther: ' <i>Round-arm</i>  slingers ', extra: ['Knuckle ball', 'knuckle BALL', 'Yorker', '<b>Wobble seam</b>', ''] }),
    { arm: '', type: 'other', typeOther: 'Round-arm slingers', variations: ['yorker'], extra: ['Knuckle ball', 'Wobble seam'] });
  eq('at most 8 of the scorer\'s own', c({ arm: 'L', extra: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'] }).extra.length, 8);
  eq('nothing set → no profile', [c({}), c(null), c({ arm: 'X', type: 'nope' })], [null, null, null]);
  eq('how it reads', [PM.profileText({ arm: 'R', type: 'fastmed' }), PM.profileText({ type: 'lao' }), PM.profileText({ type: 'lawrist' }), PM.profileText({ arm: 'L' }), PM.profileText({ arm: 'R', type: 'other', typeOther: 'Slinger' })],
    ['Right-arm fast medium', 'Left-arm orthodox', 'Left-arm wrist spin (Chinaman)', 'Left-arm bowler', 'Right-arm slinger']);
  eq('short form', [PM.profileShort({ arm: 'R', type: 'fastmed' }), PM.profileShort({ arm: 'L', type: 'legspin' })], ['RA · Fast-med', 'LA · Leg spin']);
  eq('off spin and leg spin take either arm, as they always did', [c({ arm: 'L', type: 'offspin' }), c({ arm: 'L', type: 'legspin' }).type, c({ type: 'offspin' }).arm, PM.profileText({ arm: 'L', type: 'offspin' }), PM.profileText({ arm: 'R', type: 'legspin' })],
    [{ arm: 'L', type: 'offspin', typeOther: '', variations: [], extra: [] }, 'legspin', '', 'Left-arm off spin', 'Right-arm leg spin']);
  // a profile saved with a type, a variation or a description the setup no longer offers reads as it was saved
  eq('kept: medium slow and other spin', [c({ arm: 'L', type: 'medslow' }).type, PM.groupOf({ type: 'medslow' }), PM.groupOf({ type: 'otherspin' }), PM.profileText({ arm: 'L', type: 'medslow' }), PM.profileText({ arm: 'R', type: 'otherspin', typeOther: 'Flat darts' }), c({ type: 'otherspin', typeOther: ' darts ' }).typeOther],
    ['medslow', 'pace', 'spin', 'Left-arm medium slow', 'Right-arm other spin (Flat darts)', 'darts']);
  eq('kept: the variations a profile was saved with', [c({ arm: 'R', type: 'fast', variations: ['knuckle', 'wideyorker', 'seam', 'slider', 'flipper', 'yorker'] }).variations, PM.variationLabels({ type: 'fast', variations: ['knuckle', 'yorker'] })],
    [['knuckle', 'wideyorker', 'seam', 'slider', 'flipper', 'yorker'], ['Knuckle ball', 'Yorker']]);
  eq('kept: the description a profile was saved with (cleaned; alone it is a profile)', [c({ arm: 'R', type: 'fast', desc: ' Skiddy, <b>hits</b> the deck ' }).desc, c({ desc: 'Tall' }), c({ desc: '   ' })],
    ['Skiddy, hits the deck', { arm: '', type: '', typeOther: '', variations: [], extra: [], desc: 'Tall' }, null]);
  eq('the setup offers the list it always did', [PM.TYPES.filter(t => !t.kept).map(t => t.label), PM.VARIATIONS.filter(v => !v.kept).map(v => v.label).length],
    [['Fast', 'Fast medium', 'Medium fast', 'Medium', 'Off spin', 'Leg spin', 'Left-arm orthodox', 'Left-arm wrist spin', 'Other'], 16]);
  eq('variation labels: known first, then the scorer\'s own', PM.variationLabels({ type: 'legspin', variations: ['googly', 'topspinner'], extra: ['Flipper'] }), ['Googly', 'Top spinner', 'Flipper']);
  eq('pace / spin scale from the type (no type → pace)', ['legspin', 'offspin', 'lao', 'lawrist', 'fast', 'medium', 'other'].map(t => PM.groupOf({ type: t })).concat([PM.groupOf({ arm: 'R' }), PM.groupOf(null)]),
    ['spin', 'spin', 'spin', 'spin', 'pace', 'pace', 'pace', 'pace', 'pace']);
  const store = PM.createProfileStore({});
  store.set({ id: 'ks', name: 'Kabir Sethi' }, { arm: 'R', type: 'legspin' });
  eq('kindOf: a spinner (by id or by name) on the spin scale, anyone else on the pace scale', [store.kindOf({ id: 'ks' }), store.kindOf({ name: 'kabir  sethi' }), store.kindOf({ name: 'Nobody' })], ['spin', 'spin', 'pace']);
}

// a small innings, as the panel's ball log holds it
function innings(){
  let n = 0;
  const e = (over, ballType, runs, o) => Object.assign({ deliveryId: 'd' + (++n), innings: 1, battingTeam: 'A', over, ballType, runs, striker: 'Ishaan Verma', strikerId: 'iv', bowler: 'Arjun Mehra', bowlerId: 'am' }, o || {});
  return [
    e('0.1', '0', 0, { pitch: { x: -0.1, y: 7, hand: 'R', k: 'pace' }, bowlerFacts: { legal: true, runs: 0, wicket: false } }),
    e('0.2', '4', 4, { pitch: { x: -0.4, y: 11, hand: 'R', k: 'pace' }, bowlerFacts: { legal: true, runs: 4, wicket: false } }),
    e('0.2', 'Wd', 1, { pitch: { x: 1.2, y: 9, hand: 'R', k: 'pace' }, bowlerFacts: { legal: false, runs: 1, wicket: false } }),
    e('0.3', 'W', 0, { isWicket: true, dismissalType: 'Bowled', pitch: { x: -0.05, y: 1.5, hand: 'R', k: 'pace' }, bowlerFacts: { legal: true, runs: 0, wicket: true } }),
    e('0.4', 'LB', 1, { bowlerFacts: { legal: true, runs: 0, wicket: false } }),
    e('0.5', 'W', 0, { isWicket: true, dismissalType: 'Run Out', pitch: { x: 0, y: 6.5, hand: 'R', k: 'pace' }, bowlerFacts: { legal: true, runs: 0, wicket: false } }),
    e('0.5', 'Nb', 5, { nbRunsAs: 'bat', boundary: true, pitch: { ft: true, hand: 'R', k: 'pace' }, bowlerFacts: { legal: false, runs: 5, wicket: false } }),
    e('0.6', '2', 2, { bowler: 'Kabir Sethi', bowlerId: 'ks', striker: 'Nikhil Rao', strikerId: 'nr', pitch: { x: 0.3, y: 4, hand: 'L', k: 'spin' }, bowlerFacts: { legal: true, runs: 2, wicket: false } }),
    { ballType: 'PEN', runs: 5, innings: 1, deliveryId: 'pen' },
    e('0.1', '6', 6, { innings: 101, phase: 'SUPER_OVER', superOverId: 'so1', superOverInningsId: 'so1-1', pitch: { x: 0, y: 3, hand: 'R', k: 'pace' }, bowlerFacts: { legal: true, runs: 6, wicket: false } })
  ];
}

function factsSuite(){
  console.log('\n######## what each delivery did ########');
  const log = innings(), f = log.map(PM.factsOf);
  eq('legal balls', f.map(x => x.legal), [true, true, false, true, true, true, false, true, true, true]);
  eq('outcomes (wicket, six, four, extra, dot, runs)', log.slice(0, 8).map(e => PM.outcomeOf(PM.factsOf(e))), ['dot', 'four', 'extra', 'wicket', 'dot', 'wicket', 'four', 'runs']);
  eq('a run out is a wicket on the ball, not the bowler\'s', [f[5].anyWicket, f[5].wicket], [true, false]);
  eq('a no ball hit for four off the bat is a four (5 to the bowler)', [f[6].four, f[6].runs, f[6].noBall], [true, 5, true]);
  eq('a leg bye costs the bowler nothing', [f[4].runs, f[4].dot], [0, true]);
  eq('an older row with no bowlerFacts: worked out the same way', PM.factsOf({ ballType: 'B', runs: 2 }).runs, 0);
  eq('result text', [PM.resultText(log[2]), PM.resultText(log[3]), PM.resultText(log[4]), PM.resultText(log[6])], ['wide', 'WICKET — bowled', '1 leg bye', 'FOUR']);
  eq('glyphs', log.slice(0, 8).map(e => PM.ballGlyph(e)), ['•', '4', 'wd', 'W', '1lb', 'W', '5nb', '2']);
  eq('a penalty is not a delivery', PM.isDelivery(log[8]), false);
  eq('phase keys: innings, Super Over', [PM.phaseKeyOf(log[0]), PM.phaseKeyOf(log[9])], ['R1', 'Sso1-1']);
}

function analysisSuite(){
  console.log('\n######## the analysis ########');
  const log = innings();
  const a = PM.analyse(log, { innings: 1, bowler: 'Arjun Mehra', bowlerId: 'am' });
  eq('only this innings, this bowler (no penalty, no Super Over, no other bowler)', [a.total, a.legal], [7, 5]);
  eq('marked vs total, coverage', [a.mapped, a.pitched, a.fullTosses, a.coverage], [6, 5, 1, 86]);
  eq('figures from the saved facts', [a.runs, a.wickets, a.dots, a.fours, a.wides, a.noBalls, a.overs, a.econ], [10, 1, 4, 2, 1, 1, '0.5', '12.00']);
  // dots: the dot ball, the wicket ball, the leg bye and the run out — nothing off the bat, nothing against the bowler
  eq('lengths: share of the marked balls', [a.lengths.good.count, a.lengths.short.count, a.lengths.back.count, a.lengths.yorker.count, a.lengths.fulltoss.count, a.lengths.good.pct], [2, 1, 1, 1, 1, 33]);
  eq('lines: share of the balls that pitched (a full toss has no line)', [a.lines.off.count, a.lines.outoff.count, a.lines.wideleg.count, a.lines.midoff.count, a.lines.middle.count, a.lines.outoff.pct], [1, 1, 1, 1, 1, 20]);
  eq('zone economy only with 6+ legal balls (never from 1 or 2)', Object.keys(a.lengths).map(k => a.lengths[k].econ).filter(Boolean), []);
  eq('the wicket grid holds the bowler\'s wickets only (not the run out)', a.grid, { midoff: { yorker: 1 } });
  eq('yorker / good / short %', [a.yorkerPct, a.goodPct, a.shortPct], [17, 33, 17]);
  eq('the unmarked ball is listed, not guessed', a.unmapped.map(m => m.over), ['0.4']);
  const so = PM.analyse(log, { phaseKey: 'Sso1-1', superOver: true });
  eq('the Super Over has its own', [so.total, so.mapped, so.runs], [1, 1, 6]);
  const ks = PM.analyse(log, { innings: 1, bowler: 'Kabir Sethi' }, { kindOf: () => 'spin' });
  eq('a spinner\'s balls on the spin scale (4 m: good length, not full); a left-hander\'s line from his off side', [ks.markers[0].length, ks.markers[0].line], ['good', 'outoff']);
  const kp = PM.analyse(log, { innings: 1, bowler: 'Kabir Sethi' }, { kindOf: () => 'pace' });
  eq('the bowler\'s type now decides the scale (corrected to pace: the same 4 m reads full)', kp.markers[0].length, 'full');
  eq('per bowler', PM.analyse(log, { innings: 1 }).bowlers.map(b => [b.name, b.balls, b.mapped, b.overs]), [['Arjun Mehra', 7, 6, '0.5'], ['Kabir Sethi', 1, 1, '0.1']]);
  const none = PM.analyse([], {});
  eq('no deliveries: zeros, no NaN', [none.coverage, none.econ, none.yorkerPct, none.dotPct], [0, '0.00', 0, 0]);
  // 12 legal balls on a good length: economy shows
  const many = Array.from({ length: 12 }, (_, i) => ({ deliveryId: 'g' + i, innings: 1, over: '0.' + (i + 1), ballType: '1', runs: 1, bowler: 'X', pitch: { x: 0, y: 7, hand: 'R', k: 'pace' } }));
  eq('…and with 12 legal balls in a zone it does', PM.analyse(many, {}).lengths.good.econ, '6.00');
  eq('a bowler named on some balls by id and on older ones by name only: both counted', PM.deliveries([{ ballType: '1', bowler: 'Arjun Mehra', bowlerId: 'am' }, { ballType: '1', bowler: 'arjun  mehra' }], { bowler: 'Arjun Mehra', bowlerId: 'am' }).length, 2);
}

function drawSuite(){
  console.log('\n######## drawing ########');
  const xs = [-1.75, -0.55, -0.15, -0.07, 0, 0.03, 0.2, 1.1, 1.75];
  eq('across: metres → units → metres is exact', xs.map(x => Math.round(PM.unmapX(PM.mapX(x)) * 1e6) / 1e6), xs);
  eq('down: the same', [0, 2, 7.25, 20.12].map(y => Math.round(PM.unmapY(PM.mapY(y)) * 1e6) / 1e6), [0, 2, 7.25, 20.12]);
  eq('the stumps take a quarter of the width (±15 cm → ±26 of ±100)', [PM.mapX(0.15), PM.mapX(-0.15)], [26, -26]);
  const svg = PM.sceneSvg({ range: 'full', rail: true, hand: 'R', k: 'pace', uid: 't' });
  eq('the scene: both sets of stumps, the length zones, the rail', [(svg.match(/url\(#t-stump\)/g) || []).length, /data-len="good"/.test(svg), /GOOD LENGTH/.test(svg)], [6, true, true]);
  // each length: its own colour, its name inside its own band, its metres on the rail — where the rules put it
  for(const k of ['pace', 'spin']){
    const sc = PM.sceneSvg({ range: 'full', rail: true, hand: 'R', k, uid: 'z' }), zones = PM.LENGTHS[k];
    const rects = [...sc.matchAll(/<rect class="pmap-len" data-len="(\w+)" x="[^"]*" y="([\d.]+)" width="[^"]*" height="([\d.]+)" fill="(#[0-9a-f]+)"/g)].map(m => ({ id: m[1], y0: +m[2], y1: +m[2] + +m[3], fill: m[4] }));
    eq(`${k}: six bands, each in its own colour`, rects.map(r => r.id + ' ' + r.fill), zones.map(z => z.id + ' ' + PM.ZONE_TINT[z.id]));
    eq(`${k}: each band starts and ends at its length's metres`, rects.slice(1).map(r => r.y0), zones.slice(1).map(z => PM.mapY(z.from)));
    const names = [...sc.matchAll(/<text class="pmap-len-t" data-len="(\w+)" x="[^"]*" y="([\d.]+)"[^>]*>([^<]*)</g)].map(m => ({ id: m[1], y: +m[2], t: m[3] }));
    eq(`${k}: every name inside its own band`, [names.map(n => n.t), names.every(n => { const r = rects.find(q => q.id === n.id); return !!r && n.y > r.y0 && n.y < r.y1; })], [zones.map(z => z.label.toUpperCase()), true]);
    const rail = [...sc.matchAll(/class="pmap-rail-bar" stroke="(#[0-9a-f]+)"\/><text[^>]*class="pmap-rail-m">([^<]*)</g)].map(m => m[2] + ' ' + m[1]);
    eq(`${k}: the rail, in metres from the stumps, in the same colours`, [rail, /FROM THE STUMPS/.test(sc)],
      [zones.map(z => (isFinite(z.to) ? (Math.max(0, z.from)) + '–' + z.to + ' m' : z.from + '+ m') + ' ' + PM.ZONE_TINT[z.id]), true]);
  }
  eq('a marker: halo, ring, dot; a wicket gets the cross', [/pmap-m-halo/.test(PM.markerSvg({ id: 'a', x: 0, y: 5, outcome: 'dot' })), /pmap-m-x/.test(PM.markerSvg({ id: 'b', x: 0, y: 5, outcome: 'wicket', wicket: true }))], [true, true]);
}

async function queueSuite(){
  console.log('\n######## the pitch save queue ########');
  const mem = {};
  const storage = { getItem: (k) => mem[k] || null, setItem: (k, v) => { mem[k] = String(v); } };
  const sent = [];
  let reply = () => ({ ok: true }), online = true, held = [];
  const Q = PM.createPitchQueue({ storage, connected: () => online, emit: (p, ack) => { sent.push(p); const r = reply(p); if(r === 'hold') held.push(ack); else ack(r); } });
  Q.put('M1', 'd1', { x: -0.1, y: 7, hand: 'R', k: 'pace' });
  eq('a mark is sent at once, cleaned, by the delivery\'s own id', [sent.length, sent[0].ballUid, sent[0].matchId, sent[0].pitch.length], [1, 'd1', 'M1', 'good']);
  eq('…and leaves the queue when the server says it is stored', Q.size(), 0);
  online = false;
  Q.put('M1', 'd2', { x: 0, y: 3, hand: 'R', k: 'pace' });
  Q.put('M1', 'd2', { x: 0, y: 11, hand: 'R', k: 'pace' });
  eq('offline: kept (a re-mark replaces the queued one)', [sent.length, Q.size(), Q.items()[0].pitch.length], [1, 1, 'short']);
  eq('…in this laptop\'s storage too (a reload keeps it)', JSON.parse(mem['cricket-ball-pitch-queue']).length, 1);
  const Q2 = PM.createPitchQueue({ storage, connected: () => true, emit: (p, ack) => { sent.push(p); ack({ ok: false, retry: true }); } });
  Q2.flush();
  eq('a reload: the queue comes back and is sent; "not yet" keeps it', [sent.length, Q2.size()], [2, 1]);
  online = true; reply = () => 'hold';
  Q.flush(); Q.flush();
  eq('one send at a time per mark while its answer is out', sent.length, 3);
  held.forEach(ack => ack({ ok: false, retry: false, error: 'bad-pitch' }));
  eq('refused for good → dropped', Q.size(), 0);
  reply = () => ({ ok: false, retry: false, locked: true });
  Q.put('M1', 'd3', null);
  eq('a clear is sent as null; a locked match keeps it for later', [sent[sent.length - 1].pitch, Q.size()], [null, 1]);
}

async function storeSuite(){
  console.log('\n######## the profile store ########');
  const mem = {}, toasts = [];
  const storage = { getItem: (k) => mem[k] || null, setItem: (k, v) => { mem[k] = String(v); } };
  const server = { am: { arm: 'R', type: 'fastmed', variations: ['yorker'] } };
  let status = 200, calls = [], down = false;
  const fetch = async (url, init) => {
    calls.push(url);
    if(down) throw new Error('offline');
    const body = JSON.parse(init.body);
    if(status !== 200) return { ok: false, status, json: async () => ({ success: false }) };
    if(/lookup/.test(url)) return { ok: true, status, json: async () => ({ players: body.players.map(p => ({ playerId: p.id || null, profile: server[p.id] || null })) }) };
    return { ok: true, status, json: async () => ({ players: body.players.map(p => { server[p.id] = p.profile; return { ok: true, playerId: p.id }; }) }) };
  };
  let changes = 0;
  const S = PM.createProfileStore({ storage, fetch, url: (p) => p + '?uid=U1', ownerUid: () => 'U1', toast: (m) => toasts.push(m), onChange: () => changes++ });
  await S.lookup([{ id: 'am', name: 'Arjun Mehra' }, { id: 'ks', name: 'Kabir Sethi' }]);
  eq('lookup: what the server holds, by id', [S.get({ id: 'am' }).type, S.get({ id: 'ks' }), S.known({ id: 'ks' })], ['fastmed', null, true]);
  eq('…also found by name afterwards; changes announced', [S.get({ name: 'arjun mehra' }).type, changes > 0], ['fastmed', true]);
  const n = calls.length;
  await S.lookup([{ id: 'am', name: 'Arjun Mehra' }]);
  eq('asked once per session (no repeated network calls)', calls.length, n);
  S.set({ id: 'ks', name: 'Kabir Sethi' }, { arm: 'L', type: 'lao', variations: ['armball'] });
  eq('a save shows at once', S.get({ id: 'ks' }).type, 'lao');
  await sleep(20);
  eq('…is stored on the server and leaves the outbox', [server.ks && server.ks.type, S.pending()], ['lao', 0]);
  eq('…with a toast that says so', toasts.some(t => /saved/.test(t)), true);
  down = true;
  S.set({ id: 'dv', name: 'Dev Malhotra' }, { arm: 'R', type: 'legspin' });
  await sleep(20);
  eq('offline: kept in the outbox, in storage (a reload keeps it)', [S.pending(), Object.keys(JSON.parse(mem['cricket-bowler-profile-outbox'])).length], [1, 1]);
  server.dv = { arm: 'R', type: 'offspin' }; // an older copy on the server
  down = false;
  await S.lookup([{ id: 'dv', name: 'Dev Malhotra' }], true);
  eq('a save still on its way wins over the server\'s older copy', S.get({ id: 'dv' }).type, 'legspin');
  await S.flush();
  eq('back online: sent, stored', [server.dv.type, S.pending()], ['legspin', 0]);
  status = 403;
  S.set({ id: 'rb', name: 'Rohan Bhatt' }, { arm: 'R', type: 'medium' });
  await sleep(20);
  eq('an account that may not save players: kept on this laptop, said once', [S.get({ id: 'rb' }).type, S.pending(), toasts.some(t => /cannot save/.test(t))], ['medium', 0, true]);
  status = 200;
  // two players with the same name (two ids): never each other's profile
  await S.lookup([{ id: 'am2', name: 'Arjun Mehra' }]);
  eq('the same name, another player: not the namesake\'s profile', [S.get({ id: 'am2', name: 'Arjun Mehra' }), S.known({ id: 'am2' }), S.get({ id: 'am', name: 'Arjun Mehra' }).type], [null, true, 'fastmed']);
  eq('…nor before its own lookup: unknown by its id', [S.get({ id: 'am3', name: 'Arjun Mehra' }), S.known({ id: 'am3', name: 'Arjun Mehra' })], [null, false]);
  // the new bowler asked about while the whole side's lookup is still on its way
  const c0 = calls.length;
  const side = S.lookup([{ id: 'zs', name: 'Zubin Shah' }, { id: 'zp', name: 'Zane Pinto' }]);
  const one = S.lookup([{ id: 'zp', name: 'Zane Pinto' }]).then(() => S.known({ id: 'zp' }));
  eq('a lookup for a player already being asked: one call, settled with that answer', [await one, calls.length - c0], [true, 1]);
  await side;
  const signedOut = PM.createProfileStore({ storage: null, fetch, url: (p) => p, ownerUid: () => '', toast: (m) => toasts.push(m) });
  signedOut.set({ name: 'Yash Kulkarni' }, { arm: 'R', type: 'offspin' });
  eq('signed out: kept on this laptop only, never sent', [signedOut.get({ name: 'Yash Kulkarni' }).type, signedOut.pending()], ['offspin', 0]);
}

(async () => {
  syncSuite();
  zonesSuite();
  pitchSuite();
  profileSuite();
  factsSuite();
  analysisSuite();
  drawSuite();
  await queueSuite();
  await storeSuite();
  console.log(`\n================ ${pass} passed, ${fail} failed ================`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log(e); process.exit(1); });
