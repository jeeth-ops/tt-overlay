/* The preview graphics: one entry per design (graphic, concept, variant).
   Each renders into the 1920×1080 stage from DEMO data. Preview only. */
window.GFX = (function(){
  const D = DEMO, T = D.teams, L = D.live;
  const { E, crest, photo, avatar, pip, pips, tv, logo, surname } = P;
  const list = [];
  const add = (g) => { list.push(Object.assign({ version: 'v1', status: 'ready' }, g)); };

  /* ============================ G01 LIVE SCORE BUG ============================ */
  const bt = T[L.team], bw = T[L.bowlTeam];
  add({ id: 'G01-A-compact', num: 1, slug: 'live-score-bug', name: 'Live Score Bug', concept: 'A', variant: 'Compact', bg: 'footage-wide', kind: 'overlay',
    note: 'Always-on bar, bottom left. The chase strip rides on top of it during a chase.',
    html: () => `<div class="A"><div class="A-bug" style="${tv(L.team)}">
      <div class="A-bug-top"><span>Target</span><b>${L.target}</b><span class="sep"></span><span>Need</span><b class="hot">${L.need}</b><span>from</span><b class="hot">${L.ballsLeft}</b><span>balls</span><span class="sep"></span><span>CRR</span><b>${L.crr}</b><span>RRR</span><b class="hot">${L.rrr}</b></div>
      <div class="A-bug-main">
        <div class="A-seg tm tm-bg">${crest(L.team, 50)}<b>${E(bt.short)}</b></div>
        <div class="A-seg sc gl"><b>${L.runs}</b><i>-</i><b>${L.wkts}</b></div>
        <div class="A-seg ov acc-bg"><b>${L.overs}</b><span>OVERS</span></div>
        <div class="A-seg bat gl">
          <div class="A-row on"><span class="n">${E(L.striker.name)}</span><b>${L.striker.runs}*</b><i>${L.striker.balls}</i></div>
          <div class="A-row"><span class="n">${E(L.nonStriker.name)}</span><b>${L.nonStriker.runs}</b><i>${L.nonStriker.balls}</i></div>
        </div>
        <div class="A-seg bwl gl"><span class="kick">Bowling</span><div class="l"><span class="n">${E(surname(L.bowler.name))}</span><b>${L.bowler.wkts}-${L.bowler.runs}</b><i>${L.bowler.overs}</i></div></div>
        <div class="A-seg balls gl"><span class="kick">Last 6</span>${pips(L.last6)}</div>
      </div></div></div>`
  });
  add({ id: 'G01-A-expanded', num: 1, slug: 'live-score-bug', name: 'Live Score Bug', concept: 'A', variant: 'Expanded', bg: 'footage-wide', kind: 'overlay',
    note: 'Full-width two-tier bar for key moments of a chase: everything on one line.',
    html: () => `<div class="A"><div class="A-bugx" style="${tv(L.team)}">
      <div class="A-bugx-top">
        <div class="tour">${logo(30)}${E(D.tournament.short)} · ${E(D.tournament.stage)} · ${E(D.tournament.format)}</div>
        <div class="chase">${E(bt.short)} need <b>${L.need}</b> runs from <b>${L.ballsLeft}</b> balls</div>
        <div class="chips"><span class="A-chip"><span>TARGET</span><b>${L.target}</b></span><span class="A-chip"><span>CRR</span><b>${L.crr}</b></span><span class="A-chip hot"><span>RRR</span><b>${L.rrr}</b></span><span class="A-chip"><span>P'SHIP</span><b>${L.partnership.runs} <small style="font-size:15px;opacity:.7">(${L.partnership.balls})</small></b></span></div>
      </div>
      <div class="A-bugx-main">
        <div class="A-bx-team tm-bg">${crest(L.team, 66)}<div class="nm"><small>BATTING</small><b>${E(bt.name)}</b></div></div>
        <div class="A-bx-score"><span class="s num">${L.runs}<i>-</i>${L.wkts}</span><span class="o"><b>${L.overs}</b><span>OVERS</span></span></div>
        <div class="A-bx-p on"><span class="n">${E(L.striker.name)}<small>ON STRIKE</small></span><span class="l"><b>${L.striker.runs}*</b><i>(${L.striker.balls})</i></span><em>${L.striker.fours}×4 · ${L.striker.sixes}×6 · SR ${L.striker.sr}</em></div>
        <div class="A-bx-p"><span class="n">${E(L.nonStriker.name)}<small>NON-STRIKER</small></span><span class="l"><b>${L.nonStriker.runs}</b><i>(${L.nonStriker.balls})</i></span><em>${L.nonStriker.fours}×4 · ${L.nonStriker.sixes}×6 · SR ${L.nonStriker.sr}</em></div>
        <div class="A-bx-p"><span class="n">${E(L.bowler.name)}<small>BOWLING</small></span><span class="l"><b>${L.bowler.wkts}-${L.bowler.runs}</b><i>(${L.bowler.overs})</i></span><em>Econ ${L.bowler.econ} · ${L.bowler.dots} dots</em></div>
        <div class="A-bx-balls"><span class="kick">Last six balls</span><span class="r">${pips(L.last6)}</span></div>
        <div class="A-bx-opp" style="${tv(L.bowlTeam)}"><span class="t">BOWLING<br>${E(bw.short)}</span>${crest(L.bowlTeam, 50)}</div>
      </div></div></div>`
  });
  add({ id: 'G01-B-compact', num: 1, slug: 'live-score-bug', name: 'Live Score Bug', concept: 'B', variant: 'Compact', bg: 'footage-wide', kind: 'overlay',
    note: 'Three floating cards, bottom left; the chase pill sits above them.',
    html: () => `<div class="B"><div class="B-bug" style="${tv(L.team)}">
      <div class="B-chase"><span class="tg">${crest(L.team, 18)}TARGET ${L.target}</span><span>Need <b class="hot">${L.need}</b> from <b class="hot">${L.ballsLeft}</b></span><span class="sep"></span><span>RRR <b>${L.rrr}</b></span><span class="sep"></span><span>CRR <b>${L.crr}</b></span></div>
      <div class="B-row">
        <div class="card B-team"><span class="sw">${crest(L.team, 48)}</span><span class="tx"><small>${E(bt.short)}</small><b>${L.runs}<i>/</i>${L.wkts}</b></span><span class="ov"><b>${L.overs}</b><span>OVERS</span></span></div>
        <div class="card B-bat"><div class="B-pl on"><i></i><span>${E(L.striker.name)}</span><b>${L.striker.runs}*</b><em>${L.striker.balls}</em></div><div class="B-pl"><i></i><span>${E(L.nonStriker.name)}</span><b>${L.nonStriker.runs}</b><em>${L.nonStriker.balls}</em></div></div>
        <div class="card B-bowl"><div class="w"><span>${E(L.bowler.name)}</span><b>${L.bowler.wkts}/${L.bowler.runs}<em>${L.bowler.overs} ov</em></b></div><div class="pp">${pips(L.last6)}</div></div>
      </div></div></div>`
  });
  add({ id: 'G01-B-expanded', num: 1, slug: 'live-score-bug', name: 'Live Score Bug', concept: 'B', variant: 'Expanded', bg: 'footage-wide', kind: 'overlay',
    note: 'One wide card, centred: score, chase, both batters, bowler and the last six.',
    html: () => `<div class="B"><div class="B-bugx" style="${tv(L.team)};--c2:${bw.color};--cd2:${bt.dark}">
      <div class="card">
        <div class="col B-bx-team"><span class="sw">${crest(L.team, 60)}</span><span class="t"><span>${E(bt.name)}</span><b>${L.runs}<i>/</i>${L.wkts}</b><em><b>${L.overs}</b> overs · CRR <b>${L.crr}</b></em></span></div>
        <div class="col B-bx-chase"><span class="kick">The chase · target ${L.target}</span><span class="big">Need <b>${L.need}</b> from <b>${L.ballsLeft}</b> balls</span><span class="st"><div><span class="kick">RRR</span><b>${L.rrr}</b></div><div><span class="kick">Partnership</span><b>${L.partnership.runs} (${L.partnership.balls})</b></div></span></div>
        <div class="col B-bx-ppl"><span class="kick">At the crease</span><div class="B-pl on"><i></i><span>${E(L.striker.name)}</span><b>${L.striker.runs}*</b><em>${L.striker.balls}</em><span class="x">${L.striker.fours}×4 · ${L.striker.sixes}×6</span></div><div class="B-pl"><i></i><span>${E(L.nonStriker.name)}</span><b>${L.nonStriker.runs}</b><em>${L.nonStriker.balls}</em><span class="x">${L.nonStriker.fours}×4 · ${L.nonStriker.sixes}×6</span></div></div>
        <div class="col B-bx-bowl" style="${tv(L.bowlTeam)}"><span class="kick">Bowling · ${E(bw.short)}</span><div class="top"><span>${E(L.bowler.name)}</span><b>${L.bowler.wkts}/${L.bowler.runs}<em>${L.bowler.overs} ov</em></b></div><div class="pp">${pips(L.last6)}</div></div>
      </div></div></div>`
  });

  /* ============================ G02 LAST SIX BALLS ============================ */
  const L6 = [['0', '17.1', 'Dot ball'], ['4', '17.2', 'Four'], ['W', '17.3', 'Wicket'], ['Wd', '17.4', 'Wide +1'], ['6', '17.4', 'Six'], ['Nb', '17.5', 'No-ball +1']];
  add({ id: 'G02-A-onair', num: 2, slug: 'last-six-balls', name: 'Last Six Balls', concept: 'A', variant: 'On air', bg: 'footage-bowler', kind: 'overlay',
    note: 'Shown on demand or between deliveries; each kind of ball has its own colour, shape and word.',
    html: () => `<div class="A"><div class="A-l6" style="${tv(L.team)}">
      <div class="hd"><b>Last six deliveries</b><span class="kick">Over 18 · ${E(L.bowler.name)} to ${E(L.striker.name)}</span><span class="tot"><b>13</b>runs · <b>1</b>wicket</span></div>
      <div class="row">${L6.map(([k, no, w]) => `<div class="it">${pip(k)}<span class="lb">${E(w)}</span><span class="no">${no}</span></div>`).join('')}</div>
    </div></div>`
  });
  const KEY = [['0', 'Dot ball', 'No run off the ball'], ['1', 'Runs (1, 2, 3, 5)', 'White, the number of runs'], ['4', 'Four', 'Electric blue'], ['6', 'Six', 'Violet'], ['W', 'Wicket', 'Red'],
    ['Wd', 'Wide', 'Amber ring, + runs'], ['Nb', 'No-ball', 'Orange ring, + runs'], ['Lb', 'Leg-bye / Bye', 'Teal ring (LB / B)']];
  add({ id: 'G02-key', num: 2, slug: 'last-six-balls', name: 'Last Six Balls', concept: 'A+B', variant: 'Indicator key', bg: null, kind: 'full',
    note: 'Reference sheet (not for air): every delivery indicator in both concepts.',
    html: () => `<style>
      .KEY{ position:absolute; inset:0; padding:90px 120px; background:radial-gradient(70% 60% at 20% 0%, #18264f, #060912 70%); font-family:'Barlow'; color:#eef2ff; }
      .KEY h1{ font:800 64px/1 'Barlow Condensed'; font-style:italic; letter-spacing:.01em; text-transform:uppercase; }
      .KEY p{ font:600 20px/1.4 'Barlow'; color:rgba(220,228,255,.62); margin-top:10px; }
      .KEY .t{ display:grid; grid-template-columns:420px 300px 1fr 360px; margin-top:48px; border-radius:18px; overflow:hidden; border:1px solid rgba(255,255,255,.1); }
      .KEY .t > div{ display:flex; align-items:center; padding:0 28px; height:84px; border-bottom:1px solid rgba(255,255,255,.08); }
      .KEY .h{ height:56px !important; font:800 14px/1 'Barlow'; letter-spacing:.2em; text-transform:uppercase; color:rgba(220,228,255,.5); background:rgba(255,255,255,.04); }
      .KEY .n{ font:800 30px/1 'Barlow Condensed'; text-transform:uppercase; letter-spacing:.02em; }
      .KEY .d{ font:600 19px/1.2 'Barlow'; color:rgba(220,228,255,.62); }
      .KEY .ca{ background:#0b1228; gap:12px; }
      .KEY .cb{ background:#f3f5f9; gap:10px; justify-content:center; }
      .KEY .ca .pip{ width:52px; height:52px; font-size:28px; } .KEY .ca .pip.dot{ font-size:36px; } .KEY .ca .pip.wd, .KEY .ca .pip.nb, .KEY .ca .pip.lb{ font-size:19px; box-shadow:inset 0 0 0 3px currentColor; }
      .KEY .cb .pip{ width:46px; height:46px; border-radius:14px; font-size:20px; } .KEY .cb .pip.dot{ font-size:28px; } .KEY .cb .pip.wd, .KEY .cb .pip.nb, .KEY .cb .pip.lb{ font-size:15px; }
    </style><div class="KEY"><h1>Ball indicator system</h1><p>Every delivery type has its own colour, shape and short word — readable at a glance on a busy outfield. Concept A (premium, dark) and Concept B (minimal, light) side by side.</p>
      <div class="t"><div class="h">Delivery</div><div class="h ca" style="background:#0b1228">Concept A</div><div class="h">How it reads</div><div class="h" style="justify-content:center">Concept B</div>
      ${KEY.map(([k, n, d]) => `<div class="n">${E(n)}</div><div class="A ca">${k === '1' ? pip('1') + pip('2') + pip('3') : pip(k)}</div><div class="d">${E(d)}</div><div class="B cb">${k === '1' ? pip('1') + pip('2') + pip('3') : pip(k)}</div>`).join('')}
      </div></div>`
  });

  /* ============================ G03 BATTER SPOTLIGHT ============================ */
  const S = L.striker, bpct = Math.round((S.fours * 4 + S.sixes * 6) / S.runs * 100);
  add({ id: 'G03-A', num: 3, slug: 'batter-spotlight', name: 'Batter Spotlight', concept: 'A', variant: '', bg: 'footage-batter', kind: 'overlay',
    note: 'Lower third, bottom left: the cut-out photo rises out of the panel; the score bug steps aside while it is on.',
    html: () => `<div class="A"><div class="A-spot left" style="${tv(L.team)}"><div class="pnl"></div><i class="blade"></i>
      ${photo(L.team, { w: 330, h: 360 })}
      <div class="bd"><div class="tp">${crest(L.team, 34)}<span class="kick">Batter spotlight · ${E(bt.name)}</span><span class="st">Not out · on strike</span></div>
        <div class="nm">${E(S.name.split(' ')[0])} <span>${E(S.name.split(' ').slice(1).join(' '))}</span></div>
        <div class="sts"><div class="hero"><b>${S.runs}<i>*</i></b><span>Runs</span></div><div><b>${S.balls}</b><span>Balls</span></div><div><b>${S.sr}</b><span>Strike rate</span></div><div><b>${S.fours}</b><span>Fours</span></div><div><b>${S.sixes}</b><span>Sixes</span></div></div>
      </div></div></div>`
  });
  add({ id: 'G03-B', num: 3, slug: 'batter-spotlight', name: 'Batter Spotlight', concept: 'B', variant: '', bg: 'footage-batter', kind: 'overlay',
    note: 'A tall card on the right, the photo on the team colour; the play stays clear on the left.',
    html: () => `<div class="B"><div class="B-spot" style="${tv(L.team)}"><div class="card">
      <div class="top">${crest(L.team, 44)}<span class="role">Batter</span>${photo(L.team, { w: 300, h: 300 })}</div>
      <div class="bd"><span class="tm">${E(bt.name)}</span><h2>${E(S.name)}</h2><span class="pill"><i></i>Not out · on strike</span>
        <div class="hero"><b>${S.runs}*</b><span>runs off<br>${S.balls} balls</span></div>
        <div class="grid"><div><b>${S.sr}</b><span>Strike rate</span></div><div><b>${bpct}%</b><span>In boundaries</span></div><div><b>${S.fours}</b><span>Fours</span></div><div><b>${S.sixes}</b><span>Sixes</span></div></div>
      </div></div></div></div>`
  });

  /* ============================ G04 BOWLER SPOTLIGHT ============================ */
  const BW = L.bowler;
  add({ id: 'G04-A', num: 4, slug: 'bowler-spotlight', name: 'Bowler Spotlight', concept: 'A', variant: '', bg: 'footage-bowler', kind: 'overlay',
    note: 'The bowling side’s mirror of the batter spotlight: bottom right, photo on the right.',
    html: () => `<div class="A"><div class="A-spot right" style="${tv(L.bowlTeam)}"><div class="pnl"></div><i class="blade"></i>
      ${photo(L.bowlTeam, { w: 330, h: 360 })}
      <div class="bd"><div class="tp">${crest(L.bowlTeam, 34)}<span class="kick">Bowler spotlight · ${E(bw.name)}</span><span class="st">Bowling now</span></div>
        <div class="nm">${E(BW.name.split(' ')[0])} <span>${E(BW.name.split(' ').slice(1).join(' '))}</span></div>
        <div class="sts"><div class="hero"><b>${BW.wkts}-${BW.runs}</b><span>Figures</span></div><div><b>${BW.overs}</b><span>Overs</span></div><div><b>${BW.maidens}</b><span>Maidens</span></div><div><b>${BW.runs}</b><span>Runs</span></div><div><b>${BW.wkts}</b><span>Wickets</span></div><div><b>${BW.econ}</b><span>Economy</span></div></div>
        <span class="spell">Current spell <b>${BW.spell}</b> · ${E(BW.spellOvers)} · <b>${BW.dots}</b> dots</span>
      </div></div></div>`
  });
  add({ id: 'G04-B', num: 4, slug: 'bowler-spotlight', name: 'Bowler Spotlight', concept: 'B', variant: '', bg: 'footage-bowler', kind: 'overlay',
    note: 'The same tall card as the batter, with the bowler’s figures and spell.',
    html: () => `<div class="B"><div class="B-spot" style="${tv(L.bowlTeam)}"><div class="card">
      <div class="top">${crest(L.bowlTeam, 44)}<span class="role">Bowler</span>${photo(L.bowlTeam, { w: 300, h: 300 })}</div>
      <div class="bd"><span class="tm">${E(bw.name)}</span><h2>${E(BW.name)}</h2><span class="pill"><i></i>Bowling now</span>
        <div class="hero"><b>${BW.wkts}/${BW.runs}</b><span>in ${BW.overs}<br>overs</span></div>
        <div class="grid"><div><b>${BW.econ}</b><span>Economy</span></div><div><b>${BW.maidens}</b><span>Maidens</span></div><div><b>${BW.dots}</b><span>Dot balls</span></div><div><b>${BW.spell}</b><span>Current spell</span></div></div>
      </div></div></div></div>`
  });

  /* ============================ G05 PARTNERSHIP ============================ */
  const PS = L.partnership;
  add({ id: 'G05-A', num: 5, slug: 'partnership', name: 'Partnership', concept: 'A', variant: '', bg: 'footage-wide', kind: 'overlay',
    note: 'Both batters either side; the bar splits the stand between them (extras in white).',
    html: () => `<div class="A"><div class="A-pship" style="${tv(L.team)}"><div class="pnl"></div>
      ${photo(L.team, { w: 250, h: 280, cls: 'a' })}${photo(L.team, { w: 250, h: 280, cls: 'b' })}
      <div class="mid"><span class="kick">Partnership · ${PS.wkt}th wicket · ${E(bt.name)}</span>
        <div class="hero"><b>${PS.runs}</b><i>(${PS.balls} balls)</i><em>RUN RATE<b>${PS.rr}</b></em></div>
        <div class="bar"><i class="a" style="flex:${PS.a.runs}"></i><i class="x" style="flex:${PS.extras}"></i><i class="b" style="flex:${PS.b.runs}"></i></div>
        <div class="who"><div><span class="n">${E(PS.a.name)}</span><b>${PS.a.runs}<i>(${PS.a.balls})</i></b></div><span class="x">Extras ${PS.extras}</span><div><span class="n">${E(PS.b.name)}</span><b>${PS.b.runs}<i>(${PS.b.balls})</i></b></div></div>
      </div></div></div>`
  });

  /* ============================ helpers for G06–G15 ============================ */
  const first = (n) => E(String(n).split(' ')[0]);
  const last = (n) => E(String(n).split(' ').slice(1).join(' '));
  const ordn = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
  const fsTop = (chips) => `<div class="fs-top">${logo(64)}<div class="tour"><b>${E(D.tournament.name)}</b><span>${E(D.tournament.match)} · ${E(D.tournament.stage)} · ${E(D.tournament.venue)}</span></div><div class="chips">${(chips || []).map((c) => `<span${c[1] ? ' class="hot"' : ''}>${E(c[0])}</span>`).join('')}</div></div>`;
  const fsFoot = () => `<div class="fs-foot"><span>${E(D.tournament.name)} · ${E(D.tournament.format)}</span><span>${E(D.tournament.date)}</span></div>`;

  /* ============================ G06 WICKET ============================ */
  const W = D.wicket;
  const SHARDS = [[1352, 470, 70, 52, 18], [1448, 404, 36, 30, -12], [548, 452, 44, 34, 40], [1540, 522, 24, 20, 8], [470, 516, 20, 16, -30]];
  add({ id: 'G06-A', num: 6, slug: 'wicket', name: 'Wicket', concept: 'A', variant: '', bg: 'footage-batter', kind: 'overlay',
    note: 'Cinematic: a red slash wipes across with the word, then the panel rises with how he was out and the new score.',
    html: () => `<div class="A"><div class="A-wkt" style="${tv(L.team)}">
      <div class="slash"></div><div class="word">Wicket</div>
      ${SHARDS.map(([x, y, w, h, r], i) => `<i class="shard" style="left:${x}px;bottom:${y}px;width:${w}px;height:${h}px;transform:rotate(${r}deg);animation-delay:${(.2 + i * .05).toFixed(2)}s"></i>`).join('')}
      <div class="pnl"></div>
      ${photo(L.team, { w: 320, h: 350 })}
      <div class="bd">
        <div class="who"><span class="kick">Out · ${E(W.how)} · ${ordn(W.fowNo)} wicket</span><div class="nm">${first(W.name)} <span>${last(W.name)}</span></div></div>
        <div class="how"><div>Caught by<b>${E(W.fielder)}</b></div><div>Bowler<b>${E(W.bowler)}</b></div></div>
        <div class="fig"><div class="r"><b>${W.runs}</b><i>(${W.balls})</i><small>${W.fours}×4 · ${W.sixes}×6 · SR ${W.sr}</small></div>
          <div class="sc"><span>${E(bt.short)} · ${W.overs} overs</span><b>${W.score}</b><em>Stand of ${E(W.partnershipEnded)} ends</em></div></div>
      </div></div></div>`
  });
  add({ id: 'G06-B', num: 6, slug: 'wicket', name: 'Wicket', concept: 'B', variant: '', bg: 'footage-batter', kind: 'overlay',
    note: 'One clean card with a red top edge: who is out, how, his innings and the new score.',
    html: () => `<div class="B"><div class="B-wkt" style="${tv(L.team)}"><div class="card">
      <div class="ph-area">${photo(L.team, { w: 230, h: 230 })}</div>
      <div class="bd"><span class="out">Out · ${E(W.how)}</span><h2>${E(W.name)}</h2>
        <span class="how"><em>Fielder</em><b>${E(W.fielder)}</b><em>Bowler</em><b>${E(W.bowler)}</b></span>
        <span class="how sm">${W.fours}×4 · ${W.sixes}×6 · SR ${W.sr} · stand of ${E(W.partnershipEnded)} ends</span></div>
      <div class="rt"><div><b>${W.runs}<small>(${W.balls})</small></b><span>Runs (balls)</span></div><div><b>${W.score}</b><span>${E(bt.short)} · ${W.overs} overs<br>${ordn(W.fowNo)} wicket</span></div></div>
    </div></div></div>`
  });

  /* ============================ G07 MILESTONES ============================ */
  D.milestones.forEach((m) => {
    const kick = m.n === 50 ? 'Half-century' : m.n === 100 ? 'Century' : '150 up';
    add({ id: `G07-A-${m.n}`, num: 7, slug: 'milestone', name: 'Milestone', concept: 'A', variant: String(m.n), bg: 'footage-batter', kind: 'overlay',
      note: m.n === 50 ? 'Gold numerals for a fifty (this match).' : m.n === 100 ? 'Brighter gold and turning rays for a hundred (example figures).' : 'Platinum for 150 and beyond (example figures).',
      html: () => `<div class="A"><div class="A-ms m${m.n}" style="${tv(m.team)}"><div class="pnl"><div class="rays"></div></div>
        ${photo(m.team, { w: 340, h: 370 })}
        <div class="bd"><div class="tp">${crest(m.team, 36)}<span class="kick">${kick} · ${E(T[m.team].name)}</span><span class="st">${E(m.note)}</span></div>
          <div class="nm">${first(m.name)} <span>${last(m.name)}</span></div>
          <div class="line"><div><b>${m.balls}</b><span>Balls</span></div><div><b>${m.fours}</b><span>Fours</span></div><div><b>${m.sixes}</b><span>Sixes</span></div><div><b>${m.sr}</b><span>Strike rate</span></div></div></div>
        <div class="big"><b>${m.n}</b><span>${E(m.word)}</span></div>
      </div></div>`
    });
  });

  /* ============================ G08 END OF OVER ============================ */
  const O = D.over16, [needR, , needB] = O.need.split(' ');
  add({ id: 'G08-A', num: 8, slug: 'end-of-over', name: 'End of Over Summary', concept: 'A', variant: '', bg: 'footage-field', kind: 'overlay',
    note: 'Bottom-wide, between overs: the over ball by ball, the new score and the equation, the batters and the bowler.',
    html: () => `<div class="A"><div class="A-eoo" style="${tv(L.team)}">
      <div class="ov"><span>END OF OVER</span><b>${O.over}</b></div>
      <div class="mid"><div class="tp"><b>${O.runs}<em>runs</em></b><b>${O.wkts}<em>wickets</em></b></div>
        <div class="balls">${O.balls.map((b) => pip(b.k)).join('')}</div>
        <div class="ppl">${O.bat.map(([n, r, b, on]) => `<span${on ? ' class="on"' : ''}>${E(n)}<b>${r}</b><i>(${b})</i></span>`).join('')}</div></div>
      <div class="rt"><div class="sc">${crest(L.team, 54)}<b>${O.score}</b></div>
        <div class="need">Need <b>${needR}</b> off <b>${needB}</b> · RRR <b>${O.rrr}</b></div>
        <div class="bw">${E(O.bowler.name)}<b>${O.bowler.fig}</b> · econ <b>${O.bowler.econ}</b></div></div>
    </div></div>`
  });
  add({ id: 'G08-B', num: 8, slug: 'end-of-over', name: 'End of Over Summary', concept: 'B', variant: '', bg: 'footage-field', kind: 'overlay',
    note: 'A single card on the right; the over reads left to right, the numbers that matter underneath.',
    html: () => `<div class="B"><div class="B-eoo" style="${tv(L.team)}"><div class="card">
      <div class="hd"><h3>End of over ${O.over}</h3><span class="tm">${crest(L.team, 24)}${E(bt.short)}</span></div>
      <div class="big"><b>${O.runs}</b><span>runs · ${O.wkts} wickets<br>from the over</span></div>
      <div class="pp">${O.balls.map((b) => pip(b.k)).join('')}</div>
      <div class="rows"><div>Score<b>${O.score} <em>${O.over}.0 ov</em></b></div>${O.bat.map(([n, r, b]) => `<div>${E(n)}<b>${r} <em>(${b})</em></b></div>`).join('')}<div>${E(O.bowler.name)}<b>${O.bowler.fig} <em>econ ${O.bowler.econ}</em></b></div></div>
      <div class="need"><span>Need <b>${needR}</b> off <b>${needB}</b></span><span>RRR <b>${O.rrr}</b></span></div>
    </div></div></div>`
  });

  /* ============================ G09 FALL OF WICKETS ============================ */
  const I1 = D.inn1;
  add({ id: 'G09-A', num: 9, slug: 'fall-of-wickets', name: 'Fall of Wickets', concept: 'A', variant: '', bg: 'footage-field', kind: 'overlay',
    note: 'The innings as a line from 0 to the total: each wicket at its score, with the over and the batter.',
    html: () => `<div class="A"><div class="A-fow" style="${tv(I1.team)}">
      <div class="hd">${crest(I1.team, 44)}<b>Fall of wickets</b><span class="kick">${E(T[I1.team].name)} · 1st innings</span><span class="tot">${I1.runs}-${I1.wkts}<i>${I1.overs} ov</i></span></div>
      <div class="trk">${I1.fow.map(([n, sc, ov, who], i) => `<div class="wk" style="left:${(sc / I1.runs * 100).toFixed(2)}%;animation-delay:${(.5 + i * .12).toFixed(2)}s"><span class="sc">${sc}</span><span class="dot">${n}</span><span class="who"><b>${E(surname(who))}</b><span>${ov} ov</span></span></div>`).join('')}</div>
    </div></div>`
  });

  /* ============================ G10 INNINGS BREAK ============================ */
  const econ = (o, r) => { const [ov, bl] = String(o).split('.').map(Number); return (r / (ov * 6 + (bl || 0)) * 6).toFixed(2); };
  add({ id: 'G10-A', num: 10, slug: 'innings-break', name: 'Innings Break', concept: 'A', variant: '', bg: 'dim:footage-field', kind: 'full',
    note: 'Full screen between innings: the total, the target, the top three batters and bowlers, extras and the fall of wickets.',
    html: () => { const bat = I1.bat.slice().sort((a, b) => b[1] - a[1]).slice(0, 3), bowl = I1.bowl.slice().sort((a, b) => b[4] - a[4] || a[3] - b[3]).slice(0, 3), tg = I1.runs + 1;
      return `<div class="A"><div class="A-fs" style="${tv('A')};--c2:${T.B.color}">${fsTop([['Innings break', true], [D.tournament.format]])}
      <div class="A-ib">
        <div class="ttl"><span class="kick">End of the first innings</span><h1>Innings break</h1></div>
        <div class="hero">
          <div class="tm" style="${tv('A')}">${crest('A', 150)}<div class="tx"><span class="kick">${E(T.A.name)}</span><div class="tot"><b>${I1.runs}</b><i>-</i><b>${I1.wkts}</b></div><span class="ov">${I1.overs} overs · run rate ${I1.rr}</span></div></div>
          <div class="tgt glass" style="${tv('B')}"><span class="k">Target</span><div class="row">${crest('B', 64)}<b>${tg}</b></div><span class="s">${E(T.B.name)} need <b>${tg}</b> from <b>120</b> balls<br>required rate <b>${(tg / 20).toFixed(2)}</b></span></div>
        </div>
        <div class="cols">
          <div class="tbl glass" style="${tv('A')}"><div class="h"><i></i>Top batters · ${E(T.A.short)}</div>${bat.map(([n, r, b, f, x, how]) => `<div class="r"><span class="n">${E(n)}<small>${E(how)}</small></span><b>${r}${how === 'not out' ? '*' : ''}</b><i>(${b})</i><em>${f}×4 · ${x}×6</em></div>`).join('')}</div>
          <div class="tbl glass" style="${tv('B')}"><div class="h"><i></i>Top bowlers · ${E(T.B.short)}</div>${bowl.map(([n, o, md, r, w]) => `<div class="r"><span class="n">${E(n)}<small>${o} overs · ${md} maidens</small></span><b>${w}-${r}</b><i></i><em>Econ ${econ(o, r)}</em></div>`).join('')}</div>
        </div>
        <div class="strip">
          <div class="ex glass"><span class="kick">Extras</span><div class="v"><b>${I1.extras.total}</b><span class="d">WD ${I1.extras.wd} · NB ${I1.extras.nb} · LB ${I1.extras.lb}</span></div></div>
          <div class="fw glass"><span class="kick">Fall of wickets</span><div class="l">${I1.fow.map(([n, sc, ov, who]) => `<span><b><i>${n}-</i>${sc}</b><em>${E(surname(who))} · ${ov} ov</em></span>`).join('')}</div></div>
        </div>
      </div>${fsFoot()}</div></div>`; }
  });

  /* ============================ G11 TOSS ============================ */
  add({ id: 'G11-A', num: 11, slug: 'toss', name: 'Toss', concept: 'A', variant: '', bg: 'dim:footage-wide', kind: 'full',
    note: 'Full screen before play: both teams, the coin, who won the toss and what they chose.',
    html: () => { const w = D.toss.winner, l = w === 'A' ? 'B' : 'A';
      const side = (k) => `<div class="side ${k === w ? 'win' : 'lose'}" style="${tv(k)}">${crest(k, 230)}<b>${E(T[k].name)}</b><span class="won${k === w ? '' : ' ghost'}">Won the toss</span></div>`;
      return `<div class="A"><div class="A-fs" style="${tv(w)};--c2:${T[l].color}">${fsTop([['The toss', true], [D.tournament.format]])}
      <div class="A-toss">
        <div class="ttl"><span class="kick">${E(D.tournament.match)} · ${E(D.tournament.stage)}</span><h1>The toss</h1></div>
        <div class="vs">${side('A')}<div class="coin"><span>ASL</span><small>TOSS</small></div>${side('B')}</div>
        <div class="dec"><div class="bar glass">${crest(w, 46)}<span><b>${E(T[w].name)}</b> won the toss and elected to</span><span class="el">${D.toss.decision === 'bat' ? 'Bat' : 'Bowl'}</span><span>first</span></div></div>
      </div>${fsFoot()}</div></div>`; }
  });

  /* ============================ G12 PLAYING XI ============================ */
  add({ id: 'G12-A', num: 12, slug: 'playing-xi', name: 'Playing XI', concept: 'A', variant: '', bg: 'dim:footage-field', kind: 'full',
    note: 'Both elevens side by side, captain and wicketkeeper marked. Initials stand in for photos (the panel stores none).',
    html: () => `<div class="A"><div class="A-fs" style="${tv('A')};--c2:${T.B.color}">${fsTop([['Playing XI', true], [D.tournament.format]])}
      <div class="A-xi">
        <div class="ttl"><h1>Playing XI</h1><span class="phnote">Photo placeholders · initials until players have photos</span></div>
        <div class="cols">${['A', 'B'].map((k) => `<div class="team glass" style="${tv(k)}"><div class="hd tm-bg">${crest(k, 60)}<b>${E(T[k].name)}</b><span class="sh">${E(T[k].short)}</span></div>
          <ol>${D.xi[k].map(([n, r], i) => `<li${r ? ` class="${r.toLowerCase()}"` : ''}><span class="no">${i + 1}</span>${avatar(n, k, 40)}<span class="n">${E(n)}</span>${r ? `<span class="role ${r.toLowerCase()}">${r === 'C' ? 'Captain' : 'Wicketkeeper'}</span>` : ''}</li>`).join('')}</ol></div>`).join('')}</div>
      </div>${fsFoot()}</div></div>`
  });

  /* ============================ G13 MATCH RESULT ============================ */
  const R = D.result;
  add({ id: 'G13-A', num: 13, slug: 'match-result', name: 'Match Result', concept: 'A', variant: '', bg: 'dim:footage-batter', kind: 'full',
    note: 'Full screen at the end: the winner and the margin, both final scores and the Player of the Match.',
    html: () => { const w = R.winner, l = w === 'A' ? 'B' : 'A', sc = { A: R.scoreA, B: R.scoreB }, pm = R.potm;
      const hb = I1.bat.slice().sort((a, b) => b[1] - a[1])[0], bb = I1.bowl.slice().sort((a, b) => b[4] - a[4] || a[3] - b[3])[0];
      const facts = [[pm.team, `${T[pm.team].short} top score`, pm.name, `${pm.runs} (${pm.balls})`], [I1.team, `${T[I1.team].short} top score`, hb[0], `${hb[1]} (${hb[2]})`], [l === I1.team ? w : l, `${T[l === I1.team ? w : l].short} best bowling`, bb[0], `${bb[4]}-${bb[3]} (${bb[1]})`]];
      return `<div class="A"><div class="A-fs" style="${tv(w)};--c2:${T[l].color}">${fsTop([['Result', true], [D.tournament.format]])}
      <div class="A-res" style="${tv(w)}">
        <div class="ttl"><span class="kick">${E(D.tournament.stage)} · result</span><h1><span>${E(T[w].name)}</span> won by ${E(R.margin.toLowerCase())}</h1><span class="sub">${E(R.sub)}</span></div>
        <div class="teams">${[w, l].map((k) => `<div class="t ${k === w ? 'win' : 'lose glass'}" style="${tv(k)}">${crest(k, 120)}<div class="tx"><b class="nm">${E(T[k].name)}</b><span class="sc"><b>${sc[k][0]}</b><i>${sc[k][1]} overs</i></span></div>${k === w ? '<span class="chip">Winner</span>' : ''}</div>`).join('')}</div>
        <div class="potm" style="${tv(pm.team)}"><div class="pnl"></div>${photo(pm.team, { w: 300, h: 350 })}<div class="bd"><span class="kick">Player of the match</span><div class="nm">${first(pm.name)}<br><span>${last(pm.name)}</span></div><div class="fig"><b>${pm.runs}</b><i>(${pm.balls})</i></div><span class="ln">${pm.fours}×4 · ${pm.sixes}×6 · SR ${pm.sr}</span></div></div>
        <div class="facts">${facts.map(([k, lb, n, v]) => `<div class="glass" style="${tv(k)}">${crest(k, 44)}<div class="tx"><span>${E(lb)}</span><b>${E(n)}</b></div><b>${E(v)}</b></div>`).join('')}</div>
      </div>${fsFoot()}</div></div>`; }
  });

  /* ============================ G14 WAGON WHEEL ============================ */
  // the panel's own zones and angles (right-hander): 0° = straight behind the batter
  const ZONE = { fineleg: 'Fine leg', squareleg: 'Square leg', midwicket: 'Mid-wicket', midon: 'Mid-on', midoff: 'Mid-off', cover: 'Cover', point: 'Point', thirdman: 'Third man' };
  const FROM = { fineleg: 0, squareleg: 45, midwicket: 90, midon: 135, midoff: 180, cover: 225, point: 270, thirdman: 315 };
  const SHOT = { 1: ['#eef2ff', .55, 1.15], 2: ['#5eead4', .75, 1.5], 4: ['#3b82f6', 1.15, 2.3], 6: ['#c084fc', 1.4, 2.7] };
  const r1 = (n) => Math.round(n * 10) / 10;
  const polar = (r, a) => { const t = a * Math.PI / 180; return [r1(r * Math.sin(t)), r1(-r * Math.cos(t))]; };
  const shotKey = (r) => r >= 6 ? 6 : r >= 4 ? 4 : r >= 2 ? 2 : 1;
  function wheelStats(){
    const z = {}, by = { 1: [0, 0], 2: [0, 0], 4: [0, 0], 6: [0, 0] }; let tot = 0, off = 0;
    D.shots.forEach(([zone, , r, x]) => { z[zone] = (z[zone] || 0) + r; tot += r; if(x < 0) off += r; const k = shotKey(r); by[k][0]++; by[k][1] += r; });
    return { z, by, tot, off, leg: tot - off };
  }
  function wheelSvg(st){
    let defs = '', g = '';
    const zmax = Math.max(...Object.values(st.z));
    defs += `<radialGradient id="wwG" cx="0" cy="0" r="100" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#3a9a4f"/><stop offset=".62" stop-color="#237a3a"/><stop offset="1" stop-color="#145a29"/></radialGradient>`;
    defs += `<pattern id="wwM" width="240" height="16" patternUnits="userSpaceOnUse" x="-120" y="0"><rect width="240" height="8" fill="rgba(255,255,255,.045)"/></pattern>`;
    defs += `<linearGradient id="wwP" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e2cf9f"/><stop offset="1" stop-color="#c2a66e"/></linearGradient>`;
    defs += `<filter id="wwGl" x="-2" y="-2" width="5" height="5"><feGaussianBlur stdDeviation="1.4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`;
    g += `<circle r="106" fill="none" stroke="rgba(255,255,255,.05)" stroke-width="10"/><circle r="100" fill="url(#wwG)"/><circle r="100" fill="url(#wwM)"/>`;
    Object.keys(FROM).forEach((k) => {
      const a0 = FROM[k], [x0, y0] = polar(100, a0), [x1, y1] = polar(100, a0 + 45), t = (st.z[k] || 0) / zmax;
      g += `<path d="M0 0L${x0} ${y0}A100 100 0 0 1 ${x1} ${y1}Z" fill="rgba(255,196,64,${(t * .2).toFixed(3)})"/>`;
      g += `<line x1="0" y1="0" x2="${x0}" y2="${y0}" stroke="rgba(255,255,255,.14)" stroke-width=".35" stroke-dasharray="1.6 1.8"/>`;
    });
    g += `<circle r="55" fill="none" stroke="rgba(255,255,255,.4)" stroke-width=".55" stroke-dasharray="2 1.6"/><circle r="100" fill="none" stroke="#fff" stroke-width="1.3" opacity=".92"/>`;
    g += `<rect x="-9" y="-19" width="18" height="38" rx="2" fill="rgba(255,255,255,.05)"/><rect x="-3.6" y="-15" width="7.2" height="30" rx=".8" fill="url(#wwP)"/>`;
    g += `<g stroke="#fff" stroke-width=".35" opacity=".85"><line x1="-3.6" y1="-11" x2="3.6" y2="-11"/><line x1="-3.6" y1="11" x2="3.6" y2="11"/></g>`;
    D.shots.slice().sort((a, b) => a[2] - b[2]).forEach(([z, d, r, x, y], n) => {
      let px = x * 100, py = y * 100; const len = Math.hypot(px, py);
      if(r >= 4 && len){ const k = (r === 6 ? 100 : 98) / len; px *= k; py *= k; }   // a boundary reaches the rope, as in the panel
      px = r1(px); py = r1(py);
      const [c, w, dr] = SHOT[shotKey(r)], id = 'wwS' + n;
      defs += `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="-11.5" x2="${px}" y2="${py}"><stop offset="0" stop-color="${c}" stop-opacity=".08"/><stop offset="1" stop-color="${c}" stop-opacity="${r >= 4 ? 1 : .85}"/></linearGradient>`;
      g += `<line class="sh" x1="0" y1="-11.5" x2="${px}" y2="${py}" stroke="url(#${id})" stroke-width="${w}" stroke-linecap="round" style="animation-delay:${(.35 + n * .035).toFixed(2)}s"/>`;
      g += `<circle cx="${px}" cy="${py}" r="${dr}" fill="${c}"${r >= 4 ? ' filter="url(#wwGl)"' : ''}/>`;
    });
    g += `<circle cx="0" cy="-11.5" r="1.7" fill="#fff" stroke="rgba(0,0,0,.4)" stroke-width=".4"/>`;
    Object.keys(FROM).forEach((k) => {
      const [x, y] = polar(105, FROM[k] + 22.5), side = Math.abs(x) > Math.abs(y), anchor = x > 0 ? 'start' : 'end';
      const ty = r1(side ? y - 2 : y < 0 ? y - 9 : y + 6.5), v = st.z[k] || 0;
      g += `<text class="zl" x="${x}" y="${ty}" text-anchor="${anchor}">${ZONE[k].toUpperCase()}</text><text class="zv" x="${x}" y="${r1(ty + 7.6)}" text-anchor="${anchor}">${v}<tspan dx="1.6">${Math.round(v / st.tot * 100)}%</tspan></text>`;
    });
    g += `<text class="sd" x="-128" y="-108">OFF SIDE</text><text class="sd" x="128" y="-108" text-anchor="end">LEG SIDE</text>`;
    return `<svg viewBox="-134 -117 268 234" role="img" aria-label="Wagon wheel"><defs>${defs}</defs>${g}</svg>`;
  }
  add({ id: 'G14-A', num: 14, slug: 'wagon-wheel', name: 'Wagon Wheel', concept: 'A', variant: '', bg: 'dim:footage-wide', kind: 'full',
    note: 'Built only from what the panel records for every scoring shot today: zone, depth and the x/y of where the ball went.',
    html: () => { const st = wheelStats(), S = L.striker;
      return `<div class="A"><div class="A-fs" style="${tv(L.team)};--c2:${bw.color}">${fsTop([['Wagon wheel', true], [D.tournament.format]])}
      <div class="A-ww">
        <div class="fld">${wheelSvg(st)}</div>
        <div class="info">
          <div class="who glass" style="${tv(L.team)}">${photo(L.team, { w: 190, h: 206 })}<div class="tx"><div class="tp">${crest(L.team, 30)}<span class="kick">${E(bt.name)}</span></div><div class="nm">${first(S.name)} <span>${last(S.name)}</span></div><span class="ln"><b>${S.runs}*</b>(${S.balls}) · SR ${S.sr} · ${S.balls - D.shots.length} dots</span></div></div>
          <div class="card glass"><span class="kick">Scoring shots · ${D.shots.length}</span><div class="lg">${[[6, 'Sixes'], [4, 'Fours'], [2, 'Twos'], [1, 'Singles']].map(([k, t]) => `<div><i style="background:${SHOT[k][0]}"></i>${t}<b>${st.by[k][0]}<small>${st.by[k][1]} runs</small></b></div>`).join('')}</div></div>
          <div class="card glass"><span class="kick">Off side v leg side · runs</span><div class="split"><span class="off" style="flex:${st.off}">OFF ${st.off} · ${Math.round(st.off / st.tot * 100)}%</span><span class="leg" style="flex:${st.leg}">${Math.round(st.leg / st.tot * 100)}% · ${st.leg} LEG</span></div></div>
          <div class="card glass areas"><span class="kick">Favourite areas</span>${Object.entries(st.z).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v], i, arr) => `<div class="r"><span>${ZONE[k]}</span><i style="width:${(v / arr[0][1] * 100).toFixed(1)}%"></i><b>${v}</b></div>`).join('')}</div>
          <div class="chips"><span class="on">All shots</span><span>Boundaries</span><span>1s · 2s</span><em>✓ Recorded by the<br>panel today</em></div>
        </div>
      </div></div></div>`; }
  });

  /* ============================ G15 PITCH MAP ============================ */
  const RUNS = { '0': 0, '1': 1, '2': 2, '3': 3, '4': 4, '6': 6, 'W': 0, 'Wd': 1, 'Nb': 1 };
  const LEN = [['Yorker', 0, 2], ['Full', 2, 5], ['Good length', 5, 8], ['Back of a length', 8, 10], ['Short', 10, 13]];
  const LINE = [['Wide off', -1, -.45], ['Off', -.45, -.12], ['Stumps', -.12, .12], ['Leg', .12, 1]];
  function pitchStats(){
    const s = { legal: 0, runs: 0, w: 0, dots: 0, f: 0, x: 0, wd: 0, len: LEN.map(() => 0), line: LINE.map(() => 0) };
    D.pitch.forEach(([ln, l, o]) => {
      s.runs += RUNS[o] || 0; if(o !== 'Wd' && o !== 'Nb') s.legal++;
      if(o === 'W') s.w++; if(o === '0') s.dots++; if(o === '4') s.f++; if(o === '6') s.x++; if(o === 'Wd') s.wd++;
      const m = l * 13; s.len[LEN.findIndex(([, a, b]) => m >= a && m < b)]++;
      s.line[LINE.findIndex(([, a, b], i) => ln >= a && (ln < b || i === LINE.length - 1))]++;
    });
    s.n = D.pitch.length; s.overs = Math.floor(s.legal / 6) + '.' + (s.legal % 6); s.econ = (s.runs / s.legal * 6).toFixed(2);
    return s;
  }
  const PB = { dot: 'fill="#0d1430" stroke="rgba(255,255,255,.6)" stroke-width="1.6"', run: 'fill="#f3f6ff" stroke="rgba(0,0,0,.35)" stroke-width="1"',
    four: 'fill="#2563eb" stroke="#bcd3ff" stroke-width="1.4" filter="url(#pmGl)"', six: 'fill="#9333ea" stroke="#e3c4ff" stroke-width="1.4" filter="url(#pmGl)"',
    wkt: 'fill="#e11d2e" stroke="#ffd0d0" stroke-width="1.8" filter="url(#pmGl)"', wd: 'fill="rgba(251,191,36,.3)" stroke="#fbbf24" stroke-width="2.6"',
    nb: 'fill="rgba(251,146,60,.3)" stroke="#fb923c" stroke-width="2.6"', lb: 'fill="rgba(45,212,191,.3)" stroke="#2dd4bf" stroke-width="2.6"' };
  function pitchSvg(){
    const cx = 340, top = 26, bot = 900, hwT = 100, hwB = 206;
    const hw = (y) => hwT + (hwB - hwT) * (y - top) / (bot - top);
    const Ym = (m) => 86 + m * 56;            // metres from the batter's stumps → y (the stumps are at the far end)
    const X = (ln, y) => r1(cx + ln * hw(y) * .92);
    const quad = (y0, y1) => `${r1(cx - hw(y0))},${y0} ${r1(cx + hw(y0))},${y0} ${r1(cx + hw(y1))},${y1} ${r1(cx - hw(y1))},${y1}`;
    let defs = '', g = '';
    defs += `<linearGradient id="pmP" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#dcc89a"/><stop offset=".68" stop-color="#c1a36b"/><stop offset="1" stop-color="#a88b55" stop-opacity="0"/></linearGradient>`;
    defs += `<radialGradient id="pmG" cx=".5" cy=".42" r=".5"><stop offset="0" stop-color="#2c8a43" stop-opacity=".9"/><stop offset="1" stop-color="#0f3d1d" stop-opacity="0"/></radialGradient>`;
    defs += `<filter id="pmGl" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`;
    g += `<rect x="-80" y="-40" width="840" height="1000" fill="url(#pmG)"/><polygon points="${quad(top, bot)}" fill="url(#pmP)"/>`;
    LEN.forEach(([t, m0, m1], i) => {
      const y0 = Ym(m0), y1 = Ym(m1), ym = (y0 + y1) / 2, lx = r1(cx + hw(ym) + 30);
      g += `<polygon points="${quad(y0, y1)}" fill="${i % 2 ? 'rgba(0,0,0,.07)' : 'rgba(255,255,255,.07)'}"/>`;
      g += `<line x1="${r1(cx - hw(y1))}" y1="${y1}" x2="${r1(cx + hw(y1))}" y2="${y1}" stroke="rgba(255,255,255,.6)" stroke-width="1.4" stroke-dasharray="7 6"/>`;
      g += `<text class="bl" x="${lx}" y="${ym - 2}">${t.toUpperCase()}</text><text class="bm" x="${lx}" y="${ym + 17}">${m0}–${m1} m from the stumps</text>`;
    });
    [-.45, -.12, .12].forEach((ln) => { g += `<line x1="${X(ln, Ym(0))}" y1="${Ym(0)}" x2="${X(ln, Ym(13))}" y2="${Ym(13)}" stroke="rgba(40,28,8,.35)" stroke-width="1.2" stroke-dasharray="3 7"/>`; });
    const yS = Ym(0), yP = Ym(1.22);
    g += `<line x1="${r1(cx - hw(yP))}" y1="${yP}" x2="${r1(cx + hw(yP))}" y2="${yP}" stroke="#fff" stroke-width="2.4" opacity=".92"/>`;
    g += `<line x1="${r1(cx - hw(yS) * .62)}" y1="${yS}" x2="${r1(cx + hw(yS) * .62)}" y2="${yS}" stroke="#fff" stroke-width="1.6" opacity=".75"/>`;
    const sx = (k) => X(k * .12, yS);
    [-1, 0, 1].forEach((k) => { g += `<rect x="${r1(sx(k) - 2.3)}" y="${yS - 40}" width="4.6" height="40" rx="1.6" fill="#f5efe2" stroke="rgba(0,0,0,.3)" stroke-width=".6"/>`; });
    g += `<rect x="${r1(sx(-1) - 2.5)}" y="${yS - 43}" width="${r1(sx(1) - sx(-1) + 5)}" height="3.2" rx="1.6" fill="#f5efe2"/>`;
    D.pitch.forEach(([ln, l, o], i) => {
      const y = r1(Ym(l * 13)), x = X(ln, y), r = r1(9 + 7 * (y - top) / (bot - top)), b = P.BALL[o] || P.BALL['0'];
      g += `<g class="ball" style="animation-delay:${(.5 + i * .04).toFixed(2)}s"><circle cx="${x}" cy="${y}" r="${r}" ${PB[b.cls] || PB.run}/></g>`;
    });
    LINE.forEach(([t, a, b]) => { const mid = (Math.max(a, -.92) + Math.min(b, .92)) / 2; g += `<text class="ll" x="${X(mid, 872)}" y="872" text-anchor="middle">${t.toUpperCase()}</text>`; });
    return `<svg viewBox="0 0 680 932" role="img" aria-label="Pitch map (illustrative)"><defs>${defs}</defs>${g}</svg>`;
  }
  add({ id: 'G15-A', num: 15, slug: 'pitch-map', name: 'Pitch Map', concept: 'A', variant: 'Illustrative', bg: 'dim:footage-bowler', kind: 'full', status: 'needs-data',
    note: 'ILLUSTRATIVE: the panel does not record where a ball pitched today, so the dots are sample positions. The figures on the right come from data the panel does record.',
    html: () => { const s = pitchStats(), bo = L.bowler, pct = (v) => Math.round(v / s.n * 100);
      const COL = ['#38bdf8', '#22c55e', '#f6c453', '#fb923c', '#ef4444'], LCOL = ['#64748b', '#3b82f6', '#f6c453', '#a855f7'];
      return `<div class="A"><div class="A-fs" style="${tv(L.bowlTeam)};--c2:${bt.color}">${fsTop([['Pitch map', true], ['Illustrative']])}
      <div class="A-pm">
        <div class="fld">${pitchSvg()}</div>
        <div class="an">
          <div class="who">${crest(L.bowlTeam, 70)}<div class="tx"><span class="kick">Pitch map · ${E(bw.name)}</span><div class="nm">${first(bo.name)} <span>${last(bo.name)}</span></div><span class="ln">to ${E(bt.name)} · this spell · right-handers</span></div></div>
          <div class="warn"><svg viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2.5 20h19z"/><path d="M12 10v4.5M12 17.6v.1"/></svg><div><b>Illustrative only</b>The scoring panel does not record where the ball pitched, so these dots are sample positions. To go on air this needs a new "tap where it pitched" step when a ball is scored.</div></div>
          <div class="card glass"><div class="sh"><i class="ok">✓</i>From the ball-by-ball · recorded today</div>
            <div class="grid"><div><b>${s.overs}</b><span>Overs</span></div><div><b>${s.runs}</b><span>Runs</span></div><div><b>${s.w}</b><span>Wicket</span></div><div><b>${s.econ}</b><span>Economy</span></div>
              <div><b>${s.dots}</b><span>Dots · ${Math.round(s.dots / s.legal * 100)}%</span></div><div><b>${s.f}</b><span>Fours</span></div><div><b>${s.x}</b><span>Six</span></div><div><b>${s.wd}</b><span>Wide</span></div></div></div>
          <div class="card glass need"><div class="sh"><i class="no">!</i>Needs pitch data · not recorded today</div>
            <div class="cap"><span>Length</span><em>Sample</em></div><div class="sb">${s.len.map((v, i) => v ? `<span style="flex:${v};background:${COL[i]}">${v > 1 ? LEN[i][0].replace('Back of a length', 'Back') + ' ' + pct(v) + '%' : ''}</span>` : '').join('')}</div>
            <div class="cap"><span>Line</span><em>Sample</em></div><div class="sb">${s.line.map((v, i) => v ? `<span style="flex:${v};background:${LCOL[i]}">${v > 1 ? LINE[i][0] + ' ' + pct(v) + '%' : ''}</span>` : '').join('')}</div></div>
          <div class="lg">${[['0', 'Dot'], ['1', 'Runs'], ['4', 'Four'], ['6', 'Six'], ['W', 'Wicket'], ['Wd', 'Wide']].map(([k, t]) => `<div>${pip(k)}${t}</div>`).join('')}</div>
        </div>
      </div></div></div>`; }
  });

  return { list, byId: (id) => list.find((g) => g.id === id) };
})();
