/* AllSportsLive cricket graphics — design gallery. PREVIEW ONLY: it shows the
   proposed designs; nothing here is connected to the live app or vMix.
   Served:      node tools/serve.js  → http://127.0.0.1:<port>/
   Standalone:  gallery/AllSportsLive-graphics-gallery.html (everything embedded) */
(function(){
  const M = window.MANIFEST, EMB = window.GALLERY_EMBED || null;
  const app = document.getElementById('app');
  const E = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const img = (p) => EMB ? (EMB.img[p] || '') : '../renders/' + p;
  const brand = EMB ? EMB.logo : '../assets/brand/allsportslive-logo.png';
  const byNum = {};
  M.graphics.forEach((g) => (byNum[g.num] = byNum[g.num] || []).push(g));
  const NUMS = Object.keys(byNum).map(Number).sort((a, b) => a - b);
  const byId = (id) => M.graphics.find((g) => g.id === id);
  const label = (g) => [g.concept === 'A' || g.concept === 'B' ? 'Version ' + g.concept : g.concept === 'A+B' ? 'A + B' : g.concept, g.variant].filter(Boolean).join(' · ');
  const hasAB = (n) => byNum[n].some((g) => g.concept === 'A') && byNum[n].some((g) => g.concept === 'B');
  const needsData = (n) => byNum[n].some((g) => g.status === 'needs-data');

  // what each graphic shows and where the numbers come from today
  // y = recorded or worked out by the system today · p = placeholder in this preview · n = new data needed
  const DATA = {
    1: [['y', 'Score, wickets, overs, CRR, RRR, target, runs and balls needed'], ['y', 'Striker, non-striker and the current bowler'], ['y', 'The last six balls (0–6, W, Wd, Nb, B, LB)'], ['y', "Team colours and the team's uploaded logo"], ['p', 'The crest shown is a placeholder — the project has no cricket team logos']],
    2: [['y', 'Ball type and runs of every delivery'], ['y', 'Over, bowler and batter of each ball']],
    3: [['y', 'Runs, balls, 4s, 6s, strike rate, not out / on strike'], ['p', 'Player photo — placeholder; the panel stores no player photos yet']],
    4: [['y', 'Overs, maidens, runs, wickets, economy, dot balls'], ['y', 'Current spell — worked out from the ball log'], ['p', 'Player photo — placeholder']],
    5: [['y', 'Partnership runs, balls and run rate — from the ball log'], ['y', "Each batter's share, and extras"], ['p', 'Player photos — placeholders']],
    6: [['y', 'How out, the fielder and the bowler — saved with the wicket'], ['y', 'His innings, the new score, the stand that ended'], ['p', 'Player photo — placeholder']],
    7: [['y', 'Milestone spotted from the batter’s runs (50 / 100 / 150)'], ['y', 'Balls, 4s, 6s, strike rate'], ['p', 'Player photo — placeholder · the 100 and 150 use example figures']],
    8: [['y', 'The over ball by ball — the panel already sends an over summary'], ['y', 'Score, the equation, both batters, the bowler']],
    9: [['y', 'Fall of wickets: number, score, over and batter']],
    10: [['y', 'Total, overs, run rate, extras'], ['y', 'Top three batters and bowlers, fall of wickets, target']],
    11: [['y', 'Toss winner and decision — the panel’s Toss card'], ['p', 'Crests are placeholders for the uploaded logos']],
    12: [['y', 'Playing XI, captain and wicketkeeper'], ['p', 'Initials stand in for photos']],
    13: [['y', 'Result, margin, balls remaining'], ['y', 'Player of the Match — the panel already picks one (impact score)'], ['p', 'Player photo — placeholder']],
    14: [['y', 'Zone, depth and x / y of every scoring shot — recorded today'], ['y', 'Runs by area, off side v leg side, value of each shot']],
    15: [['n', 'Where each ball pitched (line and length) — NOT recorded today'], ['y', 'Overs, runs, wicket, economy, dots, boundaries, wides'], ['n', 'Needs a new “tap where it pitched” step in the scoring panel before it can go on air']]
  };
  const PLACE = { 1: 'Always on · bottom left (compact) or full width (expanded)', 2: 'Lower third · between deliveries', 3: 'Lower third, bottom left (A) · tall card, right (B)', 4: 'Lower third, bottom right (A) · tall card, right (B)', 5: 'Lower third · centred',
    6: 'Full-width slash + lower third (A) · centred card (B)', 7: 'Lower third · full width', 8: 'Lower third, full width (A) · card, right (B)', 9: 'Lower third · full width', 10: 'Full screen', 11: 'Full screen', 12: 'Full screen', 13: 'Full screen', 14: 'Full screen', 15: 'Full screen' };
  const VERDICT = { 15: 'Design ready — needs your decision on capturing pitch data first.' };

  const st = { view: 'g', id: byNum[1][0].id, mode: 'footage', cc: 'dark' };
  function fromHash(){
    const h = new URLSearchParams(location.hash.slice(1));
    if(h.has('overview')){ st.view = 'overview'; return; }
    if(h.has('controls')){ st.view = 'controls'; return; }
    if(h.has('approve')){ st.view = 'approve'; return; }
    st.view = 'g';
    if(h.get('g') && byId(h.get('g'))) st.id = h.get('g');
    if(h.get('m')) st.mode = h.get('m');
  }
  function toHash(){
    const h = st.view === 'g' ? `g=${st.id}&m=${st.mode}` : st.view;
    if(location.hash.slice(1) !== h) history.replaceState(null, '', '#' + h);
  }

  function side(){
    const g = st.view === 'g' ? byId(st.id) : null;
    return `<aside class="g-side"><div class="g-brand"><img src="${brand}" alt=""><div><b>Cricket graphics</b><span>Design gallery · v1</span></div></div>
      <div class="g-pv">PREVIEW ONLY · not integrated, not on air · demo data</div>
      <div class="g-sec">Graphics</div><div class="g-nav">${NUMS.map((n) => { const f = byNum[n][0]; return `<button data-num="${n}" class="${g && g.num === n ? 'on' : ''}"><span class="n">G${pad(n)}</span><span class="t">${E(f.name)}</span><span class="b">${hasAB(n) ? '<i class="ab">A/B</i>' : ''}${byNum[n].length > 1 && !hasAB(n) ? `<i>${byNum[n].length}</i>` : ''}${needsData(n) ? '<i class="nd">DATA</i>' : ''}</span></button>`; }).join('')}</div>
      <div class="g-sec">More</div><div class="g-nav">
        <button data-view="overview" class="${st.view === 'overview' ? 'on' : ''}"><span class="n">ALL</span><span class="t">Overview</span></button>
        <button data-view="controls" class="${st.view === 'controls' ? 'on' : ''}"><span class="n">CC</span><span class="t">Control centres</span></button>
        <button data-view="approve" class="${st.view === 'approve' ? 'on' : ''}"><span class="n">✓</span><span class="t">Review &amp; approve</span></button></div></aside>`;
  }

  function stageBox(g, mode, lbl){
    const tag = lbl ? `<span class="lbl">${E(lbl)}</span>` : '';
    if(mode === 'alpha' && g.alpha && !EMB) return `<div class="stage chk">${tag}<img src="${img(g.alpha)}" alt="" data-zoom="${E(g.alpha)}"></div>`;
    if(mode === 'alpha') return `<div class="stage chk" data-live="${E(g.id)}" data-alpha="1">${tag}</div>`;
    if(mode === 'live') return `<div class="stage" data-live="${E(g.id)}">${tag}<div class="tools"><button data-replay>↻ Replay</button></div></div>`;
    return `<div class="stage">${tag}<img src="${img(g.file)}" alt="${E(g.name)}" data-zoom="${E(g.file)}"></div>`;
  }

  function viewGraphic(){
    const g = byId(st.id), list = byNum[g.num], ab = hasAB(g.num), i = NUMS.indexOf(g.num);
    const modes = [['footage', 'On footage'], g.kind === 'overlay' ? ['alpha', 'Transparent (vMix key)'] : null, ['live', 'Animated'], ab ? ['compare', 'Compare A / B'] : null].filter(Boolean);
    if(!modes.some((m) => m[0] === st.mode)) st.mode = 'footage';
    let body;
    if(st.mode === 'compare'){
      const other = list.find((x) => x.concept !== g.concept && (x.concept === 'A' || x.concept === 'B') && x.variant === g.variant) || list.find((x) => x.concept !== g.concept && (x.concept === 'A' || x.concept === 'B'));
      const [a, b] = g.concept === 'A' ? [g, other] : [other, g];
      body = `<div class="cmp">${stageBox(a, 'footage', 'Version A · Premium')}${stageBox(b, 'footage', 'Version B · Minimal')}</div>`;
    } else body = stageBox(g, st.mode);
    const d = DATA[g.num] || [];
    return `<main class="g-main">
      <div class="g-head"><div><div class="k">G${pad(g.num)} · ${ab ? 'two concepts' : list.length > 1 ? list.length + ' versions' : 'single design'} · ${E(PLACE[g.num] || '')}</div><h1>${E(g.name)}</h1></div><span class="sp"></span>
        ${g.status === 'needs-data' ? '<span class="chip nd"><i></i>Needs data decision</span>' : '<span class="chip ok"><i></i>Ready for your review</span>'}
        <div class="g-pn"><button data-go="${NUMS[(i - 1 + NUMS.length) % NUMS.length]}" title="Previous (←)">←</button><button data-go="${NUMS[(i + 1) % NUMS.length]}" title="Next (→)">→</button></div></div>
      <div class="g-bar"><div class="tabs">${list.map((x) => `<button data-id="${E(x.id)}" class="${x.id === g.id ? 'on' : ''}">${E(label(x) || 'Design')}<small>${E(x.version)}</small></button>`).join('')}</div>
        <div class="modes">${modes.map(([k, t]) => `<button data-mode="${k}" class="${st.mode === k ? 'on' : ''}">${t}</button>`).join('')}</div><span class="sp"></span><span class="vh">History: ${E(g.version)} (current) — earlier versions stay listed here after changes</span></div>
      ${body}
      <div class="g-info">
        <div class="card"><h3>The design</h3><p>${E(g.note)}</p><p>${g.concept === 'A' ? 'Version A — Premium international: night-blue glass, angled cuts, team-colour light, condensed heavy type.' : g.concept === 'B' ? 'Version B — Modern minimal: white cards, soft depth, Manrope, the score reads first.' : 'Ball indicator reference for both versions.'}</p>${VERDICT[g.num] ? `<p><b style="color:var(--warn)">${E(VERDICT[g.num])}</b></p>` : ''}</div>
        <div class="card"><h3>Data it uses</h3><ul>${d.map(([k, t]) => `<li><i class="${k}">${k === 'y' ? '✓' : k === 'p' ? '◦' : '!'}</i><span>${E(t)}</span></li>`).join('')}</ul></div>
        <div class="card files"><h3>Files</h3><div><span>Screenshot · 1920 × 1080</span><code>renders/${E(g.file)}</code></div>${g.alpha ? `<div><span>Transparent PNG (vMix key)</span><code>renders/${E(g.alpha)}</code></div>` : ''}<div><span>Prototype</span><code>stage.html?g=${E(g.id)}</code></div></div>
      </div>
      <div class="say"><span>To approve this design, say <kbd>APPROVE G${pad(g.num)}${ab ? ' VERSION ' + g.concept : ''}</kbd>.</span><span>For changes, describe them — only the preview changes, as a new version, and this one stays to compare.</span><span><b>Nothing is merged</b> until you say <kbd>MERGE IT</kbd>, <kbd>MERGE GRAPHIC ${pad(g.num)}</kbd> or <kbd>MERGE ALL APPROVED GRAPHICS</kbd>.</span></div>
    </main>`;
  }

  function viewOverview(){
    return `<main class="g-main"><div class="g-head"><div><div class="k">${M.graphics.length} designs · 15 graphics · rendered ${E(M.rendered)}</div><h1>Overview</h1></div></div>
      <div class="ov-grid">${M.graphics.map((g) => `<button data-id="${E(g.id)}"><div class="im"><img src="${img(g.file)}" alt="" loading="lazy"></div><div class="t"><b>G${pad(g.num)}</b><span>${E(g.name)}</span></div><div class="m"><span class="chip">${E(label(g) || 'Design')}</span><span class="chip">${E(g.version)}</span>${g.status === 'needs-data' ? '<span class="chip nd">Needs data</span>' : ''}</div></button>`).join('')}</div></main>`;
  }

  function viewControls(){
    const C = M.controls, lap = C.find((c) => c.code === 'CC1' && c.variant.toLowerCase() === st.cc) || C[0];
    const sheet = C.find((c) => c.code === 'CC2' && c.sheet), fd = C.find((c) => /Dark · full/.test(c.variant)), fl = C.find((c) => /Light · full/.test(c.variant));
    return `<main class="g-main"><div class="g-head"><div><div class="k">Proposed · for the Cricket Panel and its phone remote · Panel 3 is not changed</div><h1>Control centres</h1></div></div>
      <div class="g-bar"><div class="tabs"><button data-cc="dark" class="${st.cc === 'dark' ? 'on' : ''}">Laptop · dark</button><button data-cc="light" class="${st.cc === 'light' ? 'on' : ''}">Laptop · light</button></div><span class="sp"></span><span class="vh">${E(lap.version)}</span></div>
      <div class="stage"><img src="${img(lap.file)}" alt="" data-zoom="${E(lap.file)}"></div>
      <div class="g-info"><div class="card"><h3>Laptop · Graphics Control Center</h3><p>Program (on air) and Preview (up next) monitors, the score bug as a three-way switch, and every graphic as one button — tap on, tap off. Red is on air; AUTO marks graphics that show themselves.</p></div>
        <div class="card"><h3>Rules on the right</h3><p>Automatic wicket, milestone and end-of-over graphics, the approved look (A or B), time on air and safety — one lower third at a time, and full screen needs a second tap.</p></div>
        <div class="card"><h3>Not built yet</h3><p>This is a picture of the design. The live panel, the overlay and vMix are unchanged until you approve and say MERGE IT.</p></div></div>
      <h2 class="g-sec" style="margin:28px 0 0">Phone remote</h2>
      <div class="stage" style="margin-top:14px"><img src="${img(sheet.file)}" alt="" data-zoom="${E(sheet.file)}"></div>
      <div class="phones">${[[fd, 'Dark · scroll'], [fl, 'Light · scroll']].map(([c, t]) => c ? `<div><div class="phone"><div><img src="${img(c.file)}" alt=""></div></div><div class="cap">${t}</div></div>` : '').join('')}</div></main>`;
  }

  function viewApprove(){
    const rows = NUMS.map((n) => { const L = byNum[n], f = L[0];
      return `<tr><td><span class="n">G${pad(n)}</span><b>${E(f.name)}</b></td><td>${L.map((x) => E(label(x) || 'Design')).join('<br>')}</td><td>${needsData(n) ? '<span class="chip nd">Needs data decision</span>' : '<span class="chip ok">Ready for review</span>'}</td><td>${E(VERDICT[n] || ((DATA[n] || []).some((d) => d[0] === 'p') ? 'Uses only data the system has; photo / logo shown as a placeholder.' : 'Uses only data the system has today.'))}</td><td><kbd style="font:700 12px/1 Inter;color:var(--acc2)">APPROVE G${pad(n)}${hasAB(n) ? ' VERSION A / B' : ''}</kbd></td></tr>`; }).join('');
    return `<main class="g-main"><div class="g-head"><div><div class="k">Phase 7 · your decision</div><h1>Review &amp; approve</h1></div></div>
      <div class="rules">
        <div class="card"><h3>1 · Approve</h3><p>Name the graphic and, where there are two, the version: <b>“APPROVE G06 VERSION A”</b>. Approving one graphic approves only that one.</p></div>
        <div class="card"><h3>2 · Ask for changes</h3><p>Describe them. Only this preview changes; it is rendered again as v2 and v1 stays here to compare. Asking for changes is not approval.</p></div>
        <div class="card"><h3>3 · Merge — only when you say so</h3><p>Nothing reaches the live panel, overlay or vMix until you say <b>“MERGE IT”</b>, <b>“MERGE GRAPHIC 06”</b> or <b>“MERGE ALL APPROVED GRAPHICS”</b>. Silence is not approval.</p></div></div>
      <table class="ap-table"><thead><tr><th>Graphic</th><th>Designs</th><th>Status</th><th>Notes</th><th>To approve</th></tr></thead><tbody>${rows}</tbody></table></main>`;
  }

  let ro = null;
  function mountLive(){
    if(ro) ro.disconnect();
    ro = new ResizeObserver((es) => es.forEach((e) => { const f = e.target.querySelector('iframe.live'); if(f) f.style.transform = `scale(${e.target.clientWidth / 1920})`; }));
    app.querySelectorAll('[data-live]').forEach((box) => {
      const g = byId(box.dataset.live), alpha = box.dataset.alpha === '1';
      const f = document.createElement('iframe'); f.className = 'live'; f.title = 'Live prototype'; f.setAttribute('scrolling', 'no');
      const P = { g: g.id, still: alpha ? 1 : null, alpha: alpha ? 1 : null, tag: alpha ? 0 : 1 };
      if(EMB) f.srcdoc = EMB.stage.replace('<!--STAGE_PARAMS-->', `<script>window.STAGE_PARAMS=${JSON.stringify(P)};<\/script>`);
      else f.src = `../stage.html?g=${encodeURIComponent(g.id)}${alpha ? '&still=1&alpha=1&tag=0' : ''}`;
      box.prepend(f); ro.observe(box);
    });
  }

  function render(){
    toHash();
    const main = st.view === 'overview' ? viewOverview() : st.view === 'controls' ? viewControls() : st.view === 'approve' ? viewApprove() : viewGraphic();
    app.innerHTML = `<div class="g-wrap">${side()}${main}</div>`;
    mountLive();
    document.title = (st.view === 'g' ? `G${pad(byId(st.id).num)} ${byId(st.id).name} — ` : '') + 'AllSportsLive cricket graphics · gallery (preview)';
  }

  function lightbox(file){
    const box = document.createElement('div'); box.className = 'lb';
    box.innerHTML = `<div class="top"><b>${E(file.split('/').pop())}</b><span>${EMB ? 'Embedded copy — the full-resolution PNG is in renders/' : 'Full resolution'}</span><span class="sp"></span><button data-fit>Fit / 100%</button><button data-close>Close (Esc)</button></div><div class="sc fit"><img src="${img(file)}" alt=""></div>`;
    document.body.appendChild(box);
    box.addEventListener('click', (e) => { if(e.target.closest('[data-close]') || e.target === box.querySelector('.sc')) box.remove(); else if(e.target.closest('[data-fit]') || e.target.tagName === 'IMG') box.querySelector('.sc').classList.toggle('fit'); });
  }

  app.addEventListener('click', (e) => {
    const t = e.target.closest('button, [data-zoom]'); if(!t) return;
    if(t.dataset.num){ st.view = 'g'; st.id = byNum[t.dataset.num][0].id; }
    else if(t.dataset.go){ st.view = 'g'; st.id = byNum[t.dataset.go][0].id; }
    else if(t.dataset.id){ st.view = 'g'; st.id = t.dataset.id; }
    else if(t.dataset.mode){ st.mode = t.dataset.mode; }
    else if(t.dataset.view){ st.view = t.dataset.view; }
    else if(t.dataset.cc){ st.cc = t.dataset.cc; }
    else if(t.hasAttribute('data-replay')){ const f = t.closest('.stage').querySelector('iframe'); if(f){ if(EMB){ const s = f.srcdoc; f.srcdoc = ''; f.srcdoc = s; } else f.src = f.src; } return; }
    else if(t.dataset.zoom){ lightbox(t.dataset.zoom); return; }
    else return;
    render(); window.scrollTo({ top: 0 });
  });
  document.addEventListener('keydown', (e) => {
    if(document.querySelector('.lb')){ if(e.key === 'Escape') document.querySelector('.lb').remove(); return; }
    if(st.view !== 'g') return;
    const n = byId(st.id).num, i = NUMS.indexOf(n);
    if(e.key === 'ArrowRight'){ st.id = byNum[NUMS[(i + 1) % NUMS.length]][0].id; render(); }
    else if(e.key === 'ArrowLeft'){ st.id = byNum[NUMS[(i - 1 + NUMS.length) % NUMS.length]][0].id; render(); }
    else if(e.key === 'f' || e.key === 'F'){ lightbox(byId(st.id).file); }
  });
  window.addEventListener('hashchange', () => { fromHash(); render(); });
  fromHash(); render();
})();
