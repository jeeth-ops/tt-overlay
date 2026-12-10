/* The Graphics Control Center preview pages share this list. PREVIEW ONLY:
   nothing here talks to the Cricket Panel, the overlay, the server or vMix. */
window.CC = (function(){
  // the same file names tools/render.js writes
  const file = (num, slug, concept, variant) => `G${String(num).padStart(2, '0')}_${slug}${concept ? '_' + concept : ''}${variant ? '_' + variant.toLowerCase().replace(/[^a-z0-9]+/g, '-') : ''}_v1.png`;
  const groups = [
    { t: 'Live', items: [
      { n: 'G02', name: 'Last six balls', sub: 'On demand', img: file(2, 'last-six-balls', 'A', 'On air') },
      { n: 'G03', name: 'Batter spotlight', sub: 'Aarav Desai', pick: true, img: file(3, 'batter-spotlight', 'A'), on: true, left: '6 s' },
      { n: 'G04', name: 'Bowler spotlight', sub: 'Rohan Kulkarni', pick: true, img: file(4, 'bowler-spotlight', 'A') },
      { n: 'G05', name: 'Partnership', sub: '58 (34) · 4th wicket', img: file(5, 'partnership', 'A') },
      { n: 'G09', name: 'Fall of wickets', sub: '1st innings', pick: true, img: file(9, 'fall-of-wickets', 'A') }
    ] },
    { t: 'Moments · automatic', items: [
      { n: 'G06', name: 'Wicket', sub: 'Shows itself on a wicket', auto: true, img: file(6, 'wicket', 'A') },
      { n: 'G07', name: 'Milestone', sub: '50 · 100 · 150', auto: true, img: file(7, 'milestone', 'A', '50') },
      { n: 'G08', name: 'End of over', sub: 'After each over', auto: true, img: file(8, 'end-of-over', 'A'), next: 'in 4 balls' }
    ] },
    { t: 'Analysis', items: [
      { n: 'G14', name: 'Wagon wheel', sub: 'Aarav Desai', pick: true, img: file(14, 'wagon-wheel', 'A'), full: true },
      { n: 'G15', name: 'Pitch map', sub: 'Needs pitch data', off: true, img: file(15, 'pitch-map', 'A', 'Illustrative'), full: true }
    ] },
    { t: 'Full screen', items: [
      { n: 'G11', name: 'Toss', sub: 'Before play', img: file(11, 'toss', 'A'), full: true },
      { n: 'G12', name: 'Playing XI', sub: 'Both teams', img: file(12, 'playing-xi', 'A'), full: true },
      { n: 'G10', name: 'Innings break', sub: 'Total · target · top 3', img: file(10, 'innings-break', 'A'), full: true },
      { n: 'G13', name: 'Result', sub: 'Winner · Player of the Match', img: file(13, 'match-result', 'A'), full: true }
    ] }
  ];
  return { file, groups };
})();
