/* DEMO DATA — illustrative figures for the design preview ONLY.
   Fictional teams and players; nothing here comes from or goes to the
   production database. The figures add up (totals = batters + extras,
   bowlers' overs = innings overs, CRR / RRR from the score) so the designs
   are judged on believable numbers. */
window.DEMO = (function(){
  const T = {
    A: { key: 'A', name: 'Harbour City Strikers', short: 'HCS', color: '#1d4fd8', dark: '#0a1f63', light: '#6e9bff', ink: '#ffffff' },
    B: { key: 'B', name: 'Royal Valley Riders', short: 'RVR', color: '#e3a700', dark: '#6b4700', light: '#ffd34d', ink: '#1b1300' }
  };
  const xi = {
    A: [['Vihaan Rao', 'C'], ['Ishaan Patil'], ['Arjun Nair', 'WK'], ['Siddharth Iyer'], ['Dev Malhotra'], ['Neil Fernandes'], ['Yuvan Shetty'], ['Om Joshi'], ['Rohan Kulkarni'], ['Kunal Bhosale'], ['Pranav Gupta']],
    B: [['Aarav Desai'], ['Advait Sawant'], ['Reyansh Kapoor', 'C'], ['Shaurya Rane', 'WK'], ['Kabir Menon'], ['Atharv Kale'], ['Rudra Jadhav'], ['Krish Mehta'], ['Arnav Pawar'], ['Ayaan Shaikh'], ['Tejas Naik']]
  };
  return {
    label: 'DEMO DATA — illustrative figures, fictional teams and players',
    tournament: { name: 'AllSportsLive Showcase Cup 2026', short: 'SHOWCASE CUP 2026', match: 'Match 14', stage: 'Semi-final', format: 'T20', venue: 'Showcase Ground, Navi Mumbai', date: '14 Nov 2026' },
    teams: T,
    xi,
    toss: { winner: 'A', decision: 'bat' },
    // 1st innings — Harbour City Strikers
    inn1: {
      team: 'A', runs: 186, wkts: 6, overs: '20.0', rr: '9.30',
      extras: { total: 11, wd: 6, nb: 2, lb: 3, b: 0 },
      bat: [['Ishaan Patil', 64, 42, 6, 3, 'c Kapoor b Pawar'], ['Vihaan Rao', 41, 27, 3, 2, 'c Rane b Shaikh'], ['Siddharth Iyer', 33, 19, 2, 2, 'b Naik'], ['Dev Malhotra', 12, 9, 1, 0, 'c Desai b Pawar'], ['Arjun Nair', 9, 8, 1, 0, 'c Rane b Shaikh'], ['Neil Fernandes', 8, 7, 0, 1, 'c Kale b Mehta'], ['Yuvan Shetty', 6, 4, 1, 0, 'not out'], ['Om Joshi', 2, 2, 0, 0, 'not out']],
      bowl: [['Arnav Pawar', '4.0', 0, 29, 2], ['Ayaan Shaikh', '4.0', 0, 35, 2], ['Tejas Naik', '4.0', 0, 38, 1], ['Krish Mehta', '4.0', 0, 41, 1], ['Rudra Jadhav', '4.0', 0, 40, 0]],
      fow: [[1, 22, '2.4', 'Arjun Nair'], [2, 71, '7.5', 'Vihaan Rao'], [3, 118, '12.3', 'Ishaan Patil'], [4, 139, '15.1', 'Siddharth Iyer'], [5, 160, '17.4', 'Dev Malhotra'], [6, 181, '19.3', 'Neil Fernandes']]
    },
    // 2nd innings — Royal Valley Riders, live at 16.2 overs
    live: {
      team: 'B', bowlTeam: 'A', runs: 142, wkts: 3, overs: '16.2', crr: '8.69', target: 187, need: 45, ballsLeft: 22, rrr: '12.27',
      striker: { name: 'Aarav Desai', runs: 68, balls: 41, fours: 6, sixes: 4, sr: '165.85' },
      nonStriker: { name: 'Kabir Menon', runs: 21, balls: 17, fours: 2, sixes: 1, sr: '123.53' },
      bowler: { name: 'Rohan Kulkarni', overs: '3.2', maidens: 0, runs: 27, wkts: 1, econ: '8.10', dots: 8, spell: '1.2-0-11-0', spellOvers: 'overs 15 & 17' },
      partnership: { runs: 58, balls: 34, rr: '10.24', a: { name: 'Aarav Desai', runs: 35, balls: 17 }, b: { name: 'Kabir Menon', runs: 21, balls: 17 }, extras: 2, wkt: 4 },
      // the last six deliveries, oldest first (the bar shows the over break)
      last6: [{ k: '0', ov: 16 }, { k: '6', ov: 16 }, { k: '1', ov: 16 }, { k: '2', ov: 16 }, { k: '1', ov: 17 }, { k: '2', ov: 17 }],
      fow: [[1, 31, '3.5', 'Advait Sawant'], [2, 59, '7.2', 'Reyansh Kapoor'], [3, 84, '10.4', 'Shaurya Rane']]
    },
    // end of the 16th over
    over16: { over: 16, runs: 15, wkts: 0, balls: [{ k: '1' }, { k: '4' }, { k: 'Wd' }, { k: '0' }, { k: '6' }, { k: '1' }, { k: '2' }], score: '139-3', bowler: { name: 'Yuvan Shetty', fig: '3-0-26-0', econ: '8.67' }, bat: [['Aarav Desai', 67, 40, true], ['Kabir Menon', 19, 16, false]], need: '48 off 24', rrr: '12.00' },
    // the wicket at 16.3
    wicket: { name: 'Kabir Menon', runs: 21, balls: 18, fours: 2, sixes: 1, sr: '116.67', how: 'Caught', fielder: 'Arjun Nair', bowler: 'Rohan Kulkarni', text: 'c Arjun Nair b Rohan Kulkarni', score: '142-4', overs: '16.3', fowNo: 4, partnershipEnded: '58 (35)' },
    milestones: [
      { n: 50, word: 'FIFTY', name: 'Aarav Desai', team: 'B', runs: 50, balls: 29, fours: 5, sixes: 3, sr: '172.41', note: 'This match' },
      { n: 100, word: 'HUNDRED', name: 'Ishaan Patil', team: 'A', runs: 100, balls: 61, fours: 9, sixes: 5, sr: '163.93', note: 'Example — T20' },
      { n: 150, word: 'RUNS', name: 'Vihaan Rao', team: 'A', runs: 150, balls: 108, fours: 14, sixes: 6, sr: '138.89', note: 'Example — ODI' }
    ],
    result: { winner: 'B', text: 'Royal Valley Riders won by 4 wickets', margin: '4 WICKETS', sub: 'with 2 balls remaining', scoreA: ['186-6', '20.0'], scoreB: ['188-6', '19.4'],
      potm: { name: 'Aarav Desai', team: 'B', runs: '87*', balls: 52, fours: 8, sixes: 5, sr: '167.31' } },
    // wagon wheel: Aarav Desai's scoring shots (zone, depth, runs, x, y) — the same fields the panel records today
    shots: [
      ['midwicket', 'deep', 6, 0.72, 0.32], ['midon', 'deep', 6, 0.38, 0.86], ['midwicket', 'deep', 6, 0.92, 0.12], ['squareleg', 'deep', 6, 0.95, -0.22],
      ['cover', 'deep', 4, -0.82, 0.48], ['point', 'deep', 4, -0.97, 0.02], ['cover', 'deep', 4, -0.66, 0.72], ['fineleg', 'deep', 4, 0.48, -0.86], ['midoff', 'deep', 4, -0.36, 0.9], ['thirdman', 'deep', 4, -0.52, -0.82],
      ['midwicket', 'inner', 1, 0.36, 0.12], ['midon', 'inner', 1, 0.14, 0.42], ['cover', 'inner', 1, -0.34, 0.24], ['point', 'inner', 1, -0.42, 0.02], ['squareleg', 'inner', 1, 0.44, -0.08], ['fineleg', 'inner', 1, 0.2, -0.38],
      ['midoff', 'inner', 1, -0.18, 0.44], ['cover', 'inner', 1, -0.28, 0.34], ['midwicket', 'inner', 1, 0.3, 0.26], ['thirdman', 'inner', 1, -0.22, -0.36], ['squareleg', 'inner', 1, 0.46, -0.16], ['point', 'inner', 1, -0.4, -0.08],
      ['midwicket', 'deep', 2, 0.62, 0.42], ['cover', 'deep', 2, -0.64, 0.4], ['squareleg', 'deep', 2, 0.7, -0.2], ['midon', 'deep', 2, 0.18, 0.66]
    ],
    // pitch map — ILLUSTRATIVE ONLY: the panel does not record where a ball pitched today.
    // Rohan Kulkarni's 20 legal balls + 1 wide (27 runs, 8 dots, 2×4, 1×6, 1 wicket), so the
    // figures the panel DOES record (runs, dots, boundaries, extras) agree with his 3.2-0-27-1.
    pitch: [
      // [line -1 wide off … 1 wide leg, length 0 = yorker … 1 = bouncer, outcome]
      [-0.35, 0.42, '0'], [-0.28, 0.5, '1'], [-0.4, 0.36, '0'], [-0.2, 0.46, '4'], [-0.3, 0.55, '0'], [-0.48, 0.4, 'W'],
      [-0.12, 0.3, '2'], [-0.05, 0.12, '0'], [0.02, 0.08, '1'], [-0.22, 0.62, '2'], [-0.6, 0.48, 'Wd'], [-0.32, 0.44, '0'],
      [-0.25, 0.7, '6'], [-0.18, 0.38, '0'], [0.1, 0.34, '2'], [-0.38, 0.52, '1'], [-0.08, 0.86, '0'], [-0.3, 0.4, '0'],
      [-0.42, 0.3, '4'], [-0.26, 0.47, '1'], [-0.34, 0.58, '2']
    ]
  };
})();
