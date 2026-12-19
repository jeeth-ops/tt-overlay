/* ⚽ Football broadcast graphics on the REAL server (server.js with
   football-graphics-server.js, in-memory MongoDB, test Firebase tokens),
   over HTTP and the /football-graphics socket:

     • sign-in; every team, player and match is its owner's alone
     • squads: a shirt number is worn once per team; a rename or a new
       number keeps the player's id — and so the photo and video it owns
     • player videos: streamed to a file (never into the database as
       Base64); H.264 / WebM only — HEVC refused with how to fix it; a
       replacement changes that one player's video; remove, upload again;
       served with byte ranges; an old versioned link moves to the new one
     • matches: an overlay joins with the match key (and never sees the key
       or the owner), the manager with the sign-in; a line-up holds only the
       team's own players; a new team clears that side's line-up
     • graphics show only what is true: a team chosen, a line-up entered,
       the taker from the attacking team, the goalkeeper from the other;
       a penalty's outcome never changes the score
     • the server's timers: a timed graphic ends by itself; the line-up's
       auto-advance moves on and stops at the last player
     • the line-up on air follows an edited line-up
     • outputs: only an overlay that joined reports; monitors are marked;
       a closed overlay drops out; reconnecting gets what is on air
     • two matches never mix; a deleted match tells its overlays
     • the pages are served, the server's own code is not

     node test/football/server.test.js
*/
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { bootServer, request } = require('../server-boot.js');
const { connectFg } = require('./fg-socket.js');
const { makeMedia, seedMatch, putFile, api, auth } = require('./fixtures.js');
const G = require('../../football-graphics.js');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 600) : '')); }
}
function head(t) { console.log('\n=== ' + t + ' ==='); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms) { const end = Date.now() + (ms || 6000); while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(40); } return null; }

// a plain GET (no redirects followed) → { status, headers, buf }
function get(port, url, headers) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: url, headers: headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}
// an upload that announces `bytes` and sends none: the answer comes first
function announceOnly(port, url, type, bytes, tok) {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port, method: 'PUT', path: url, headers: Object.assign({ 'Content-Type': type, 'Content-Length': bytes }, auth(tok)) }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(buf); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json }); r.destroy(); });
    });
    r.on('error', () => resolve({ status: 0, json: null }));
    r.flushHeaders();
  });
}

const U = { op1: { uid: 'u-fg-op1', email: 'op1@example.test', email_verified: true }, op2: { uid: 'u-fg-op2', email: 'op2@example.test', email_verified: true } };

(async () => {
  const { port, mem } = await bootServer({ idTokens: { t1: U.op1, t2: U.op2 }, users: { [U.op1.uid]: U.op1.email, [U.op2.uid]: U.op2.email } });
  const mediaDir = path.join(os.tmpdir(), 'allsportslive-football-test-media');
  const media = makeMedia(mediaDir);
  const MEDIA_ROOT = path.join(__dirname, '..', '..', 'clips', 'football-media');
  const made = new Set();          // players whose files this run wrote (removed at the end)
  const socks = [];
  const sock = async (a) => { const s = await connectFg(port, a); socks.push(s); return s; };
  const listen = (s, ev) => { const list = []; s.on(ev, (d) => list.push(d)); return list; };
  const call = (tok, method, url, body) => request(port, method, url, body, tok ? auth(tok) : {});
  const players = mem.collection('fgPlayers');
  let r, g, j;
  try {
    head('SIGN-IN, OWNERSHIP');
    r = await call(null, 'GET', '/api/football/mine');
    ok('without a sign-in nothing is managed (401, sign in)', r.status === 401 && r.json.code === 'LOGIN_REQUIRED', r.json);
    const S = await seedMatch(port, 't1', media);
    const A = S.ids.A, B = S.ids.B, TA = S.teams.A.teamId, TB = S.teams.B.teamId;
    Object.values(A).concat(Object.values(B)).forEach((id) => made.add(id));
    ok('two squads made through the API, each player with its own id', Object.keys(A).length === 18 && Object.keys(B).length === 17 && Object.values(A).concat(Object.values(B)).every((id) => /^fgp[0-9a-f]{16}$/.test(id)));
    r = await call('t1', 'GET', '/api/football/mine');
    const rowA = r.json.teams.find((t) => t.teamId === TA);
    ok('the operator’s list: both teams with their players and videos, the match', r.status === 200 && r.json.teams.length === 2 && rowA.players === 18 && rowA.videos === 3 && r.json.matches.length === 1, r.json);
    r = await call('t2', 'GET', '/api/football/mine');
    ok('another operator sees none of it', r.status === 200 && r.json.teams.length === 0 && r.json.matches.length === 0);
    ok('…cannot open the team (403)', (await call('t2', 'GET', `/api/football/teams/${TA}`)).status === 403);
    ok('…cannot rename a player (403)', (await call('t2', 'PUT', `/api/football/players/${A['10']}`, { name: 'X' })).status === 403);
    ok('…cannot upload a player’s video (403)', (await putFile(port, `/api/football/players/${A['10']}/video`, media.clips[3], 'video/mp4', 't2')).status === 403);
    ok('…cannot open the match or change its line-up (403)', (await call('t2', 'GET', `/api/football/matches/${S.matchId}`)).status === 403 && (await call('t2', 'PUT', `/api/football/matches/${S.matchId}/lineups/A`, { slots: [] })).status === 403);
    r = await call('t1', 'DELETE', `/api/football/teams/${TA}`);
    ok('a team that plays in a match is not deleted (409)', r.status === 409, r.json);
    const spare = (await api(port, 't1', 'POST', '/api/football/teams', { name: 'Spare FC' })).team;
    r = await call('t1', 'DELETE', `/api/football/teams/${spare.teamId}`);
    ok('a team in no match is deleted', r.status === 200 && (await call('t1', 'GET', `/api/football/teams/${spare.teamId}`)).status === 404);
    g = await get(port, S.teams.A.logo);
    ok('a team logo is served to the overlays (no sign-in needed)', g.status === 200 && /image\/png/.test(g.headers['content-type']) && g.buf.length > 100, { status: g.status, url: S.teams.A.logo });

    head('SQUADS — STABLE PLAYER IDS');
    r = await call('t1', 'POST', `/api/football/teams/${TA}/players`, { players: [{ name: 'Ruben Alves', number: '40', position: 'CM' }, { name: 'Number Clash', number: '9', position: 'ST' }] });
    ok('a shirt number already worn is refused, naming who wears it', r.status === 409 && /Shirt number 9 is already worn by Samuel Okafor/.test(r.json.error) && r.json.players.length === 1, r.json);
    const ruben = r.json.players[0].playerId;
    made.add(ruben);
    const ovl = await sock({});
    j = await ovl.emitAck('fg:join', { matchId: S.matchId, key: S.key });
    ok('an overlay joins with the match key — never shown the key or the owner', j.ok && j.manage === false && !('key' in j) && !JSON.stringify(j).includes('@example.test') && j.view.teams.A.name === 'Riverside Athletic', j);
    const views = listen(ovl, 'fg:view'), airs = listen(ovl, 'fg:air'), scores = listen(ovl, 'fg:score'), clocks = listen(ovl, 'fg:clock');
    const v10 = S.videos[A['10']];
    r = await call('t1', 'PUT', `/api/football/players/${A['10']}`, { name: 'Adrian Novak-Reyes', number: '99' });
    ok('rename and a new number: the same player id, the same video', r.status === 200 && r.json.player.playerId === A['10'] && r.json.player.number === '99' && r.json.player.video && r.json.player.video.url === v10.url, r.json);
    const seen = await until(() => views.find((x) => x.view.players[A['10']] && x.view.players[A['10']].name === 'Adrian Novak-Reyes'));
    ok('…the overlay is told at once; the video and the line-up place stay', !!seen && seen.view.players[A['10']].number === '99' && seen.view.players[A['10']].video.url === v10.url && seen.view.lineups.A.slots.includes(A['10']));
    r = await call('t1', 'PUT', `/api/football/players/${A['10']}`, { number: '11' });
    ok('a new number already worn is refused', r.status === 409 && /already worn by Leo Fischer/.test(r.json.error), r.json);

    head('PLAYER VIDEOS');
    const p10 = await players.findOne({ playerId: A['10'] });
    ok('the video is a file on the server; the database holds only where it is (no Base64)', p10.video && typeof p10.video.file === 'string' && fs.existsSync(p10.video.file) && !('data' in p10.video) && JSON.stringify(p10).length < 4000, p10.video);
    const all = await players.find({}).toArray();
    ok('no player document holds video data', all.every((p) => !p.video || (!p.video.data && JSON.stringify(p.video).length < 2000)));
    g = await get(port, v10.url);
    ok('served as video/mp4 with byte ranges, cached for good under its versioned link', g.status === 200 && /video\/mp4/.test(g.headers['content-type']) && g.headers['accept-ranges'] === 'bytes' && /immutable/.test(g.headers['cache-control'] || '') && g.buf.length === p10.video.bytes, { status: g.status, h: g.headers });
    g = await get(port, v10.url, { Range: 'bytes=0-99' });
    ok('a range request gets 206 and just those bytes (seeking)', g.status === 206 && g.buf.length === 100, g.status);
    g = await get(port, `/api/football/players/${A['10']}/video?v=99`);
    ok('an old versioned link moves to the current video', g.status === 302 && g.headers.location === v10.url, { status: g.status, loc: g.headers.location });
    g = await get(port, v10.poster || '/none');
    ok('a poster frame is made for it (shown before the video plays)', !!v10.poster && g.status === 200 && /image\/jpeg/.test(g.headers['content-type']) && g.buf.length > 1000);
    const v9 = S.videos[A['9']];
    const old9 = (await players.findOne({ playerId: A['9'] })).video.file;
    r = await putFile(port, `/api/football/players/${A['9']}/video`, media.clips[3], 'video/mp4', 't1');
    ok('replace a player’s video: a new version for that player', r.status === 200 && r.json.player.playerId === A['9'] && r.json.player.video.v === v9.v + 1 && r.json.player.video.url !== v9.url, r.json);
    ok('…the replaced file is removed from the server', !!(await until(() => !fs.existsSync(old9))));
    const after10 = (await api(port, 't1', 'GET', `/api/football/teams/${TA}`)).players.find((p) => p.playerId === A['10']);
    ok('…no other player’s video changes', after10.video.url === v10.url && after10.video.bytes === v10.bytes && fs.existsSync(p10.video.file));
    const v7 = S.videos[A['7']];
    r = await call('t1', 'DELETE', `/api/football/players/${A['7']}/video`);
    ok('remove a video', r.status === 200 && r.json.player.video === null);
    ok('…its link no longer plays (404)', (await get(port, v7.url)).status === 404);
    r = await putFile(port, `/api/football/players/${A['7']}/video`, media.clips[2], 'video/mp4', 't1');
    ok('…upload again: ready under a new link', r.status === 200 && r.json.player.video && r.json.player.video.v === v7.v + 1 && r.json.player.video.url !== v7.url, r.json);
    r = await putFile(port, `/api/football/players/${ruben}/video`, media.photo, 'image/jpeg', 't1');
    ok('a picture is not a video (415)', r.status === 415, r.json);
    if (media.hevc) {
      r = await putFile(port, `/api/football/players/${ruben}/video`, media.hevc, 'video/mp4', 't1');
      ok('an iPhone HEVC video is refused, saying how to fix it (export as H.264)', r.status === 415 && /H\.264/.test(r.json.error), r.json);
    } else console.log('  (skipped: this ffmpeg cannot make an HEVC clip)');
    const empty = path.join(mediaDir, 'empty.mp4');
    fs.writeFileSync(empty, '');
    r = await putFile(port, `/api/football/players/${ruben}/video`, empty, 'video/mp4', 't1');
    ok('an empty upload is refused', r.status === 400 && /empty/.test(r.json.error), r.json);
    r = await announceOnly(port, `/api/football/players/${ruben}/video`, 'video/mp4', 300 * 1024 * 1024, 't1');
    ok('a video over 250 MB is refused before it is sent', r.status === 413 && /250 MB/.test(r.json && r.json.error), r);
    r = await putFile(port, `/api/football/players/${ruben}/video`, media.clips[1], 'video/mp4', 't1', { 'X-File-Name': '%E0%A4%A' });
    ok('a broken file name does not stop the upload', r.status === 200 && r.json.player.video.name === '%E0%A4%A', r.json);
    r = await putFile(port, `/api/football/players/${ruben}/video`, media.clips[1], 'video/mp4', 't1', { 'X-File-Name': encodeURIComponent('Ruben – गोल.mp4') });
    ok('a file name in any script is kept', r.status === 200 && r.json.player.video.name === 'Ruben – गोल.mp4', r.json && r.json.player && r.json.player.video);
    let view = (await api(port, 't1', 'GET', `/api/football/matches/${S.matchId}`)).match;
    const p8 = view.players[A['8']];
    g = await get(port, p8.photo || '/none');
    ok('a player photo is kept with the player and served', !!p8.photo && p8.video === null && g.status === 200 && /image\/jpeg/.test(g.headers['content-type']));
    r = await call('t1', 'DELETE', `/api/football/players/${B['19']}`);
    view = (await api(port, 't1', 'GET', `/api/football/matches/${S.matchId}`)).match;
    ok('a player taken off the squad leaves the roster and the line-up', r.status === 200 && !view.players[B['19']] && !view.lineups.B.subs.includes(B['19']) && view.lineups.B.subs.length === 5, view.lineups.B);

    head('MATCHES AND LINE-UPS');
    const LA = S.match.lineups.A;
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}/lineups/A`, Object.assign({}, LA, { slots: [B['1']].concat(LA.slots.slice(1)) }));
    ok('a player of the other team is never put in a line-up', r.status === 200 && r.json.lineup.slots[0] === null && r.json.lineup.slots[1] === LA.slots[1], r.json && r.json.lineup);
    await api(port, 't1', 'PUT', `/api/football/matches/${S.matchId}/lineups/A`, LA);
    const m2 = (await api(port, 't1', 'POST', '/api/football/matches', { title: 'Second match', teamA: TA, teamB: TB })).match;
    await api(port, 't1', 'PUT', `/api/football/matches/${m2.matchId}/lineups/B`, S.match.lineups.B);
    const east = (await api(port, 't1', 'POST', '/api/football/teams', { name: 'Eastgate Rovers' })).team;
    r = await call('t1', 'PUT', `/api/football/matches/${m2.matchId}`, { teamB: east.teamId });
    ok('a new away team clears the away line-up (it held the old team’s players)', r.status === 200 && r.json.match.teams.B.name === 'Eastgate Rovers' && r.json.match.lineups.B.slots.every((x) => x === null) && r.json.match.lineups.B.subs.length === 0, r.json && r.json.match && r.json.match.lineups);
    r = await call('t1', 'PUT', `/api/football/matches/${m2.matchId}`, { teamB: TA });
    ok('the same team on both sides is refused', r.status === 400, r.json);
    r = await call('t1', 'POST', '/api/football/matches', { teamA: TA, teamB: 'fgt0000000000000000' });
    ok('a match with a team that is not there is refused', r.status === 400, r.json);

    head('WHO MAY DO WHAT, OVER THE SOCKET');
    const mgr = await sock({ idToken: 't1' });
    j = await mgr.emitAck('fg:join', { matchId: S.matchId });
    ok('the manager joins with the sign-in and gets the key for the overlay link', j.ok && j.manage === true && j.key === S.key);
    const outs = listen(mgr, 'fg:outputs');
    const stranger = await sock({ idToken: 't2' });
    j = await stranger.emitAck('fg:join', { matchId: S.matchId });
    ok('another operator without the key cannot join', j.ok === false && j.error === 'not-authorised', j);
    j = await stranger.emitAck('fg:join', { matchId: S.matchId, key: 'not-the-key' });
    ok('…nor with a wrong key', j.ok === false && j.error === 'not-authorised', j);
    j = await stranger.emitAck('fg:join', { matchId: 'fgm0000000000000000' });
    ok('an unknown match is not found', j.ok === false && j.error === 'not-found', j);
    r = await stranger.emitAck('fg:cmd', { matchId: S.matchId, cmd: { action: 'sb-show', layout: 'large' } });
    ok('another operator cannot change what is on air', r.ok === false && /Not your match/.test(r.error), r);
    const anon = await sock({});
    r = await anon.emitAck('fg:cmd', { matchId: S.matchId, cmd: { action: 'clear' } });
    const r2 = await anon.emitAck('fg:score', { matchId: S.matchId, cmd: { op: 'goal', team: 'A', delta: 1 } });
    ok('an overlay (no sign-in) cannot change the graphics or the score', r.ok === false && r.code === 'LOGIN_REQUIRED' && r2.ok === false && r2.code === 'LOGIN_REQUIRED', [r, r2]);

    head('SCOREBOARD, SCORE, CLOCK — every overlay told');
    const cmd = (c, mid) => mgr.emitAck('fg:cmd', { matchId: mid || S.matchId, cmd: c });
    r = await cmd({ action: 'sb-show', layout: 'large' });
    ok('show the large scoreboard', r.ok && r.air.sb.layout === 'large', r);
    const big = await until(() => airs.find((x) => x.air.sb && x.air.sb.layout === 'large'));
    ok('…the overlay is told', !!big);
    r = await cmd({ action: 'sb-show', layout: 'compact' });
    ok('shrink to corner: the same board in the corner (no new entrance)', r.ok && r.air.sb.layout === 'compact' && big && r.air.sb.replay === big.air.sb.replay, r.air && r.air.sb);
    r = await mgr.emitAck('fg:score', { matchId: S.matchId, cmd: { op: 'goal', team: 'A', delta: 1 } });
    ok('a goal for the home team', r.ok && r.score.A === 1 && r.score.B === 0, r);
    ok('…the overlay is told', !!(await until(() => scores.find((x) => x.score.A === 1))));
    r = await mgr.emitAck('fg:clock', { matchId: S.matchId, cmd: { op: 'start' } });
    ok('kick-off: the clock runs, with the server’s time to count from', r.ok && r.clock.running && r.clock.period === '1H' && typeof r.now === 'number', r);
    ok('…the overlay is told', !!(await until(() => clocks.find((x) => x.clock.running))));
    r = await mgr.emitAck('fg:clock', { matchId: S.matchId, cmd: { op: 'added', minutes: 3 } });
    ok('stoppage time on the board', r.ok && r.clock.added === 3, r);

    head('A GRAPHIC SHOWS ONLY WHAT IS TRUE');
    const m3 = (await api(port, 't1', 'POST', '/api/football/matches', { title: 'No teams yet' })).match;
    r = await cmd({ action: 'take', scene: 'corner', data: { team: 'A' } }, m3.matchId);
    ok('no home team chosen: refused', r.ok === false && /Choose the home team first/.test(r.error), r);
    r = await cmd({ action: 'take', scene: 'lineup', data: { team: 'B' } }, m2.matchId);
    ok('no line-up entered: refused, saying where to enter it', r.ok === false && /Eastgate Rovers.*starting XI first \(Team Lineup\)/.test(r.error), r);
    r = await cmd({ action: 'take', scene: 'corner', data: { team: 'A', takerId: B['7'] } });
    ok('a corner taker from the other team: refused', r.ok === false && /Santiago Quiroga does not play for Riverside Athletic/.test(r.error), r);
    r = await cmd({ action: 'take', scene: 'penalty', data: { team: 'B', takerId: B['9'], keeperId: B['1'] } });
    ok('a penalty “faced” by a team-mate: refused — the goalkeeper is the other team’s', r.ok === false && /Andres Molina does not play for Riverside Athletic/.test(r.error), r);
    const before = (await api(port, 't1', 'GET', `/api/football/matches/${S.matchId}`)).match.score;
    const nScores = scores.length;
    const penCmd = { action: 'take', scene: 'penalty', data: { team: 'B', takerId: B['9'], keeperId: A['1'], outcome: 'goal', time: "67'" }, reqId: 'pen-1' };
    r = await cmd(penCmd);
    ok('a penalty with the outcome the operator chose (goal)', r.ok && r.air.gfx.scene === 'penalty' && r.air.gfx.data.outcome === 'goal' && r.air.gfx.data.keeperId === A['1'], r);
    await sleep(300);
    const after = (await api(port, 't1', 'GET', `/api/football/matches/${S.matchId}`)).match.score;
    ok('…the score is not changed by it', after.A === before.A && after.B === before.B && scores.length === nScores, [before, after]);
    r = await cmd(penCmd);
    ok('the same press sent again (a retry) shows nothing twice', r.ok && r.same === true, r);
    r = await cmd({ action: 'take', scene: 'freekick', data: { team: 'A', takerId: A['10'], kind: 'direct', zone: 'C', distance: 23, wall: 4, trajectory: true } });
    ok('a free kick: taker, distance and wall as entered', r.ok && r.air.gfx.scene === 'freekick' && r.air.gfx.data.distance === 23 && r.air.gfx.data.wall === 4, r);

    head('THE SERVER ENDS A TIMED GRAPHIC');
    r = await cmd({ action: 'take', scene: 'handball', data: { team: 'A', playerId: A['4'], decision: 'penalty', card: 'yellow' }, durationSec: 1 });
    const hbId = r.air && r.air.gfx && r.air.gfx.id;
    ok('a handball graphic with the referee’s decision and card as entered, 1 s on screen', r.ok && r.air.gfx.data.decision === 'penalty' && r.air.gfx.data.card === 'yellow' && r.air.gfx.durationSec === 1, r);
    const ended = await until(() => airs.find((x) => !x.air.gfx && x.air.endedId === hbId), 8000);
    ok('…it goes off air by itself, every overlay told', !!ended && ended.air.reason === 'expired', ended);

    head('LINE-UP AUTO-ADVANCE, ON THE SERVER');
    r = await cmd({ action: 'take', scene: 'lineup', data: { team: 'A', playerId: A['9'], auto: { on: true, every: 3 } } });
    ok('the line-up on Samuel Okafor (#9), auto-advance every 3 s', r.ok && r.air.gfx.data.playerId === A['9'] && r.air.gfx.data.auto.on === true, r);
    const moved = await until(() => airs.find((x) => x.air.gfx && x.air.gfx.scene === 'lineup' && x.air.gfx.data.playerId === A['7']), 9000);
    ok('…the server moves on to the next player (#7)', !!moved);
    const held = await until(() => airs.find((x) => x.air.gfx && x.air.gfx.data.playerId === A['7'] && x.air.gfx.data.auto.on === false), 6000);
    ok('…and stops on the last player', !!held);

    head('THE LINE-UP ON AIR FOLLOWS THE LINE-UP');
    const edited = Object.assign({}, LA, { slots: LA.slots.map((id) => (id === A['7'] ? A['17'] : id)), subs: LA.subs.filter((id) => id !== A['17']).concat([A['7']]) });
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}/lineups/A`, edited);
    const follow = await until(() => airs.find((x) => x.air.gfx && x.air.gfx.scene === 'lineup' && x.air.gfx.data.playerId === A['1']));
    ok('the player on air was moved to the bench: the graphic goes to the first of the XI', r.status === 200 && !!follow);

    head('ON AIR COMES FROM WHAT THE OUTPUTS SAY');
    let cur = (await api(port, 't1', 'GET', `/api/football/matches/${S.matchId}`)).match.air;
    const report = (s, extra) => s.emit('fg:output', Object.assign({ matchId: S.matchId, sb: 'compact', sbState: 'IDLE', gfxId: cur.gfx.id, scene: 'lineup', gfxState: 'VISIBLE', airSeq: cur.seq, w: 1920, h: 1080 }, extra));
    await report(stranger, { outputId: 'fake' });
    await report(ovl, { outputId: 'program1' });
    let o = await until(() => outs.find((x) => x.outputs.some((y) => y.outputId === 'program1')));
    ok('a programme output that joined the match says what it shows', !!o && o.outputs.length === 1 && o.outputs[0].monitor === false && o.outputs[0].gfxState === 'VISIBLE' && o.outputs[0].gfxId === cur.gfx.id, o);
    const mon = await sock({});
    await mon.emitAck('fg:join', { matchId: S.matchId, key: S.key, monitor: true });
    await report(mon, { outputId: 'monitor1', monitor: true });
    o = await until(() => outs.find((x) => x.outputs.length === 2));
    ok('a monitor is marked as one (the panel never counts it as on air)', !!o && o.outputs.filter((x) => x.monitor).length === 1 && o.outputs.filter((x) => !x.monitor).length === 1, o);
    r = await call('t1', 'GET', `/api/football/matches/${S.matchId}`);
    ok('a report from a socket that never joined is ignored', r.json.outputs.length === 2 && !r.json.outputs.some((x) => x.outputId === 'fake'), r.json.outputs);
    const nOuts = outs.length;
    await mon.close();
    o = await until(() => outs.length > nOuts && outs[outs.length - 1].outputs.length === 1 && outs[outs.length - 1]);
    ok('an output that closes drops out of the list', !!o && o.outputs[0].outputId === 'program1', outs[outs.length - 1]);

    head('RECONNECTING');
    cur = (await api(port, 't1', 'GET', `/api/football/matches/${S.matchId}`)).match.air;
    await ovl.close();
    const ovl2 = await sock({});
    j = await ovl2.emitAck('fg:join', { matchId: S.matchId, key: S.key });
    ok('an overlay that reconnects gets what is on air now: the same graphic, the score, the running clock', j.ok && j.air.seq === cur.seq && j.air.gfx && j.air.gfx.id === cur.gfx.id && j.air.sb.layout === 'compact' && j.score.A === 1 && j.clock.running === true && j.clock.added === 3, j && { air: j.air, score: j.score, clock: j.clock });

    head('TWO MATCHES NEVER MIX; A DELETED MATCH');
    const o2 = await sock({});
    j = await o2.emitAck('fg:join', { matchId: m2.matchId, key: m2.key });
    ok('an overlay of the second match joins with its own key', j.ok && j.air.sb.layout === null && j.score.A === 0, j);
    const airs2 = listen(o2, 'fg:air'), scores2 = listen(o2, 'fg:score'), gone2 = listen(o2, 'fg:gone'), airs1 = listen(ovl2, 'fg:air');
    await cmd({ action: 'stop', id: cur.gfx.id });
    await mgr.emitAck('fg:score', { matchId: S.matchId, cmd: { op: 'goal', team: 'B', delta: 1 } });
    await until(() => airs1.length);
    await sleep(300);
    ok('the first match’s graphics and score never reach the second’s overlay', airs1.length >= 1 && airs2.length === 0 && scores2.length === 0, { airs1: airs1.length, airs2: airs2.length });
    r = await cmd({ action: 'sb-show', layout: 'large' }, m2.matchId);
    const a2 = await until(() => airs2.find((x) => x.air.sb.layout === 'large'));
    ok('…and the second has its own on-air state', r.ok && !!a2 && a2.matchId === m2.matchId);
    r = await call('t1', 'DELETE', `/api/football/matches/${m2.matchId}`);
    ok('delete a match: its overlays are told', r.status === 200 && !!(await until(() => gone2.length)));
    ok('…it is gone', (await call('t1', 'GET', `/api/football/matches/${m2.matchId}`)).status === 404 && (await o2.emitAck('fg:join', { matchId: m2.matchId, key: m2.key })).error === 'not-found');
    r = await cmd({ action: 'clear' });
    ok('clear: the graphic and the scoreboard leave the first match', r.ok && r.air.sb.layout === null && r.air.gfx === null, r.air);

    head('TEAM COLOURS AND LOGOS — an old team unchanged, automatic or the operator’s own');
    let tv = (await api(port, 't1', 'GET', `/api/football/teams/${TB}`)).team;
    ok('a team saved with a colour before colour modes keeps it (manual), its logo on white', tv.colors.mode === 'manual' && tv.colors.primary === '#c8102e' && tv.colors.manual === '#c8102e' && tv.logoBg === '#ffffff', { colors: tv.colors, logoBg: tv.logoBg });
    const views2 = listen(ovl2, 'fg:view');
    r = await call('t1', 'PUT', `/api/football/teams/${TB}`, { colors: { primary: '#c8102e', secondary: '#ffd100', text: '#ffffff', mode: 'auto', auto: '#6A1B9A', palette: ['#6a1b9a', '#f4c20d', 'nope'] }, logoBg: 'none', logoMeta: { w: 512, h: 205, trim: [0.05, 0.05, 0.9, 0.9], bg: null, alpha: true } });
    tv = r.json && r.json.team;
    ok('Automatic: the colour read from the logo is used, the operator’s own is kept for later', r.status === 200 && tv.colors.mode === 'auto' && tv.colors.primary === '#6a1b9a' && tv.colors.manual === '#c8102e' && tv.colors.palette.join() === '#6a1b9a,#f4c20d', tv && tv.colors);
    ok('…the logo’s box (None) and its shape are stored', tv.logoBg === 'none' && tv.logoMeta && tv.logoMeta.w === 512 && tv.logoMeta.h === 205 && tv.logoMeta.alpha === true && tv.logoMeta.trim[2] === 0.9, tv && { logoBg: tv.logoBg, logoMeta: tv.logoMeta });
    const vB = await until(() => views2.find((x) => x.view.teams.B.colors.primary === '#6a1b9a'));
    ok('…every overlay of a match with the team is told (new colour, no-box logo)', !!vB && vB.view.teams.B.logoBg === 'none' && vB.view.teams.B.logoMeta.w === 512);
    r = await call('t1', 'PUT', `/api/football/teams/${TB}`, { colors: { primary: '#0b6e4f', secondary: '#ffd100', mode: 'manual', auto: '#6a1b9a', palette: ['#6a1b9a', '#f4c20d'] } });
    ok('Manual: the operator’s colour wins; the logo’s is remembered for Reset to automatic', r.status === 200 && r.json.team.colors.primary === '#0b6e4f' && r.json.team.colors.auto === '#6a1b9a' && r.json.team.colors.mode === 'manual', r.json && r.json.team && r.json.team.colors);
    r = await call('t1', 'PUT', `/api/football/teams/${TB}`, { logoBg: 'outline' });
    const vOl = await until(() => views2.find((x) => x.view.teams.B.logoBg === 'outline'));
    ok('a team’s logo can have the Outline look (stored, and every overlay of its match is told)', r.status === 200 && r.json.team.logoBg === 'outline' && !!vOl, r.json && r.json.team && r.json.team.logoBg);
    r = await call('t1', 'PUT', `/api/football/teams/${TB}`, { logoBg: 'none' });
    r = await call('t1', 'PUT', `/api/football/teams/${TB}`, { name: 'Northbridge United' });
    ok('a save that does not touch the colours leaves them as they are', r.status === 200 && r.json.team.colors.primary === '#0b6e4f' && r.json.team.logoBg === 'none', r.json && r.json.team && r.json.team.colors);
    r = await call('t1', 'PUT', `/api/football/teams/${TB}`, { logo: null, colors: { primary: '#0b6e4f', secondary: '#ffd100', mode: 'manual', auto: null, palette: [] } });
    ok('the logo removed: its shape and its colours go with it, the colour in use stays', r.status === 200 && !r.json.team.logo && r.json.team.logoMeta === null && r.json.team.colors.auto === null && r.json.team.colors.palette.length === 0 && r.json.team.colors.primary === '#0b6e4f', r.json && r.json.team);
    r = await call('t1', 'PUT', `/api/football/teams/${TB}`, { logoBg: 'url(javascript:x)', colors: { primary: 'red; background:url(x)', mode: 'weird' } });
    ok('colours and backgrounds are colours only (nothing else gets into a style)', r.status === 200 && /^#[0-9a-f]{6}$/.test(r.json.team.colors.primary) && r.json.team.logoBg === '#ffffff' && r.json.team.colors.mode === 'manual', r.json && r.json.team && { c: r.json.team.colors, bg: r.json.team.logoBg });

    head('MATCH DETAILS AND THE COMPETITION EMBLEM');
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}`, { kickoffDate: '2026-12-20', kickoffTime: '19:30', note: '  Matchday 17  ', emblemBg: 'none' });
    ok('kick-off date and time, a description, the emblem’s box: stored', r.status === 200 && r.json.match.kickoff.date === '2026-12-20' && r.json.match.kickoff.time === '19:30' && r.json.match.note === 'Matchday 17' && r.json.match.competition.logoBg === 'none', r.json && r.json.match && { k: r.json.match.kickoff, n: r.json.match.note, c: r.json.match.competition });
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}`, { emblemBg: 'outline' });
    ok('…the emblem can have the Outline look', r.status === 200 && r.json.match.competition.logoBg === 'outline', r.json && r.json.match && r.json.match.competition);
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}`, { emblemBg: 'none' });
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}`, { kickoffDate: '20/12/2026', kickoffTime: '25:00' });
    ok('a date or time not written as one is not kept', r.status === 200 && r.json.match.kickoff.date === '' && r.json.match.kickoff.time === '', r.json && r.json.match && r.json.match.kickoff);
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}/competition-logo`, { logo: 'data:image/png;base64,' + fs.readFileSync(media.flagA).toString('base64'), meta: { w: 300, h: 200, trim: [0, 0, 1, 1], alpha: false } });
    view = (await api(port, 't1', 'GET', `/api/football/matches/${S.matchId}`)).match;
    ok('the competition emblem keeps its shape (a wide emblem gets a wide box)', r.status === 200 && view.competition.logo && view.competition.logoMeta && view.competition.logoMeta.w === 300 && view.competition.logoMeta.h === 200, view.competition);
    ok('…an uploaded emblem is the one shown (Uploaded)', view.competition.emblem === 'custom' && view.competition.hasUpload === true && /competition-logo\?v=/.test(view.competition.logo) && !view.competition.anim, view.competition);
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}`, { emblem: 'nfl' });
    let cv = r.json && r.json.match && r.json.match.competition;
    ok('NFL (default) chosen: the built-in emblem, on nothing, with its own intro animation; the upload is kept', r.status === 200 && cv.emblem === 'nfl' && cv.logo === G.DEFAULT_EMBLEM.url && cv.anim === 'nfl' && cv.logoBg === 'none' && cv.logoMeta.alpha === true && cv.hasUpload === true, cv);
    for (const f of ['logo', 'ball', 'dots', 'moon', 'sun', 'letters', 'outline', 'tag']) {
      g = await get(port, G.DEFAULT_EMBLEM.base + 'nfl-' + f + '.png');
      if (g.status !== 200 || !/image\/png/.test(g.headers['content-type'])) { ok('the default emblem’s picture ' + f + ' is served', false, g.status); break; }
    }
    ok('…its picture and the parts its animation moves are served', g.status === 200);
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}`, { emblem: 'custom' });
    ok('Uploaded again: back to the match’s own emblem', r.status === 200 && r.json.match.competition.emblem === 'custom' && /competition-logo/.test(r.json.match.competition.logo), r.json && r.json.match && r.json.match.competition);
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}`, { emblem: 'none' });
    cv = r.json && r.json.match && r.json.match.competition;
    ok('None: no emblem at all', r.status === 200 && cv.emblem === 'none' && cv.logo === null && cv.logoMeta === null, cv);
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}`, { emblem: 'gold' });
    ok('…an emblem choice that is not one is refused', r.status === 400, r.status);
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}/competition-logo`, { logo: null });
    cv = r.json && r.json.match && r.json.match.competition;
    ok('the upload taken away while None is chosen: it stays None', r.status === 200 && cv.emblem === 'none' && cv.hasUpload === false, cv);
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}`, { emblem: 'custom' });
    ok('…Uploaded with nothing uploaded: refused, saying what to do', r.status === 400 && /Upload an emblem first/.test(r.json.error), r.json);
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}/competition-logo`, { logo: 'data:image/png;base64,' + fs.readFileSync(media.flagA).toString('base64'), meta: { w: 300, h: 200, trim: [0, 0, 1, 1], alpha: false } });
    ok('a new upload is shown at once', r.status === 200 && r.json.match.competition.emblem === 'custom', r.json && r.json.match && r.json.match.competition);
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}/competition-logo`, { logo: null });
    ok('…and taken away (not at None): back to the NFL emblem', r.status === 200 && r.json.match.competition.emblem === 'nfl' && r.json.match.competition.logo === G.DEFAULT_EMBLEM.url, r.json && r.json.match && r.json.match.competition);
    r = await call('t1', 'PUT', `/api/football/matches/${S.matchId}/competition-logo`, { logo: 'data:image/png;base64,' + fs.readFileSync(media.flagA).toString('base64'), meta: { w: 300, h: 200, trim: [0, 0, 1, 1], alpha: false } });

    head('THE MATCH INTRODUCTION');
    const m4 = (await api(port, 't1', 'POST', '/api/football/matches', { title: 'One team', teamA: TA })).match;
    r = await cmd({ action: 'take', scene: 'intro', data: { then: 'none' } }, m4.matchId);
    ok('only one team chosen: refused, saying where to choose them', r.ok === false && /Choose both teams first/.test(r.error), r);
    ok('a match that never had an emblem shows the NFL emblem (the default)', m4.competition.emblem === 'nfl' && m4.competition.logo === G.DEFAULT_EMBLEM.url && m4.competition.hasUpload === false, m4.competition);
    const pre = (await api(port, 't1', 'GET', `/api/football/matches/${S.matchId}`)).match;
    r = await cmd({ action: 'take', scene: 'intro', data: { then: 'large', pace: 'quick', team: 'A' } });
    ok('both teams: on air, with what comes after it and its pace', r.ok && r.air.gfx.scene === 'intro' && r.air.gfx.data.then === 'large' && r.air.gfx.data.pace === 'quick' && !('team' in r.air.gfx.data) && r.air.sb.layout === 'large', r.air);
    await cmd({ action: 'stop', id: r.air.gfx.id });
    await sleep(200);
    const post = (await api(port, 't1', 'GET', `/api/football/matches/${S.matchId}`)).match;
    ok('…the score and the clock are as they were', JSON.stringify(post.score) === JSON.stringify(pre.score) && post.clock.rev === pre.clock.rev && post.clock.running === pre.clock.running, { pre: [pre.score, pre.clock], post: [post.score, post.clock] });

    head('THE SERVER’S TIME OVER THE SOCKET; THE vMix CHECK');
    const t0 = Date.now();
    r = await ovl2.emitAck('fg:time', {});
    ok('a round trip for the time: the server’s clock, answered at once (any page may ask)', r && Math.abs(r.now - Date.now()) < 1000 && Date.now() - t0 < 1000, r);
    const pong = await Promise.all(Array.from({ length: 45 }, () => Promise.race([ovl2.emitAck('fg:time', {}).then(() => 1), sleep(1500).then(() => 0)])));
    ok('…but not without limit (40 every 10 s)', pong.reduce((a, b) => a + b, 0) <= 40, pong.reduce((a, b) => a + b, 0));
    const asked = listen(ovl2, 'fg:diag');
    r = await ovl2.emitAck('fg:diag', { matchId: S.matchId, sec: 15 });
    ok('an overlay cannot start a measurement', r.ok === false && r.code === 'LOGIN_REQUIRED', r);
    r = await stranger.emitAck('fg:diag', { matchId: S.matchId, sec: 15 });
    ok('…nor another operator', r.ok === false, r);
    r = await mgr.emitAck('fg:diag', { matchId: S.matchId, sec: 999 });
    const got = await until(() => asked.find((x) => x.matchId === S.matchId));
    ok('the operator asks: every overlay of the match is told to measure (5–60 s)', r.ok && r.sec === 60 && !!got && got.sec === 60, { r, got });
    const nOut = outs.length;
    ovl2.emit('fg:output', { matchId: S.matchId, outputId: 'program1', sb: 'compact', sbState: 'VISIBLE', w: 1920, h: 1080,
      diag: { state: 'done', sec: 15, frames: 899, fps: 59.93, fpsMin: 58, hz: 60, p50: 16.7, p95: 16.9, p99: 17.2, maxMs: 33.4, janks: 1, chrome: '103.0.5060.134', gpu: 'Google SwiftShader '.repeat(20), software: true, cores: 8, clock: { errMs: 3, lateP95: 4 }, errors: ['x'.repeat(500)], evil: '<script>' } });
    o = await until(() => outs.slice(nOut).find((x) => x.outputs.some((y) => y.diag)));
    const dg = o && o.outputs.find((y) => y.diag).diag;
    ok('…its real numbers come back to the panel, cleaned (fps, frame times, Chrome version, CPU drawing)', !!dg && dg.fps === 59.9 && dg.hz === 60 && dg.chrome === '103.0.5060.134' && dg.software === true && dg.gpu.length <= 140 && dg.errors[0].length <= 160 && !('evil' in dg) && dg.clock.errMs === 3, dg);

    head('PAGES');
    g = await get(port, '/football-graphics');
    ok('the panel page (never cached)', g.status === 200 && /text\/html/.test(g.headers['content-type']) && /football-graphics-panel\.js/.test(g.buf.toString()) && /no-cache|no-store/.test(g.headers['cache-control'] || ''), { status: g.status, cc: g.headers['cache-control'] });
    g = await get(port, '/football-graphics-overlay?match=x&key=y');
    ok('the overlay page', g.status === 200 && /text\/html/.test(g.headers['content-type']));
    g = await get(port, '/football-graphics.js');
    ok('the shared rules are served to the pages', g.status === 200 && /javascript/.test(g.headers['content-type']));
    g = await get(port, '/football-templates.html');
    ok('the football overlay picker offers the graphics system (a third card → /football-graphics)', g.status === 200 && /id="addOverlayBtnGraphics" href="\/football-graphics"/.test(g.buf.toString()) && /Search from 3 overlays/.test(g.buf.toString()));
    g = await get(port, '/football-graphics-server.js');
    ok('the server’s own code is never served', g.status === 404 && !g.buf.toString().includes('setupFootballGraphics'), g.status);
    r = await call(null, 'GET', '/api/football/time');
    ok('the server time (the overlays’ clocks count from it)', r.status === 200 && Math.abs(r.json.now - Date.now()) < 5000);
  } catch (e) {
    fail++;
    console.log('  FAIL  the run stopped: ' + (e.stack || e));
  } finally {
    for (const s of socks) await s.close().catch(() => {});
    for (const id of made) fs.rmSync(path.join(MEDIA_ROOT, id), { recursive: true, force: true });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();

