// 🏏 DELIVERY ANALYSIS — the module (delivery-analysis.js), on its own:
//   • the inlined copies in both panels match the module (--sync rewrites them)
//   node test/cricket/delivery-analysis-test.js          run
//   node test/cricket/delivery-analysis-test.js --sync   re-inline the module into the panels
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'delivery-analysis.js'), 'utf8');
const PANELS = ['cricket-panel.html', 'cricket-panel3.html'];
const BEGIN = '/* DELIVERY-ANALYSIS:BEGIN', END = '/* DELIVERY-ANALYSIS:END */';
function split(html){
  const b = html.indexOf(BEGIN), e = html.indexOf(END);
  if(b < 0 || e < 0) return null;
  const headEnd = html.indexOf('*/', b) + 2;
  return { before: html.slice(0, headEnd), inner: html.slice(headEnd, e), after: html.slice(e) };
}
if(process.argv.includes('--sync')){
  PANELS.forEach(f => {
    const p = path.join(ROOT, f), parts = split(fs.readFileSync(p, 'utf8'));
    if(!parts) throw new Error('no DELIVERY-ANALYSIS markers in ' + f);
    fs.writeFileSync(p, parts.before + '\n' + SRC + parts.after);
    console.log('synced', f);
  });
  process.exit(0);
}
let pass = 0, fail = 0;
function eq(name, a, b){
  if(JSON.stringify(a) === JSON.stringify(b)){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log(`  FAIL  ${name} :: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); }
}
console.log('\n######## inlined copies ########');
PANELS.forEach(f => {
  const parts = split(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  eq(`${f}: carries delivery-analysis.js unchanged`, !!parts && parts.inner === '\n' + SRC, true);
});
console.log(`\n================ ${pass} passed, ${fail} failed ================`);
process.exit(fail ? 1 : 0);
