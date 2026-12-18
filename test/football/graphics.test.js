/* ⚽ Football broadcast graphics — the shared rules (football-graphics.js), pure:
   formations and line-ups, the match clock (halves, stoppage time, extra
   time), the score, what each graphic may show (the operator decides —
   nothing is decided for the referee), one scoreboard in two sizes, one
   graphic at a time, the server's timers and the line-up's auto-advance,
   and ON AIR read only from programme outputs (monitors not counted).

     node test/football/graphics.test.js
*/
const G = require('../../football-graphics.js');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')); }
}
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b }); }
function head(t) { console.log('\n=== ' + t + ' ==='); }

let seq = 100;
const ctx = (extra) => Object.assign({ nextSeq: () => ++seq }, extra || {});
const T0 = 1000000;
const S = G.SCENES;
let r, a, c, v, g;

head('FORMATIONS AND LINE-UPS');
G.FORMATION_ORDER.forEach((f) => {
  const s = G.slotsOf(f);
  ok(f + ': eleven slots, the goalkeeper first and only once, known roles, on the pitch',
    s.length === 11 && s[0].role === 'GK' && s.filter((x) => x.role === 'GK').length === 1 && s.every((x) => G.POSITIONS[x.role] && x.x >= 0 && x.x <= 100 && x.y > 0 && x.y < G.PITCH.length), s);
});
ok('the common formations are there (4-3-3, 4-4-2, 4-2-3-1, 3-5-2, 3-4-3 …)', ['4-3-3', '4-4-2', '4-2-3-1', '3-5-2', '3-4-3', '5-3-2'].every((f) => G.FORMATIONS[f]) && G.FORMATION_ORDER.length >= 14);
eq('an unknown formation falls back to 4-3-3', G.slotsOf('9-9-9'), G.slotsOf('4-3-3'));
ok('every position has a group (GK / DF / MF / FW)', Object.keys(G.POSITIONS).every((k) => /^(GK|DF|MF|FW)$/.test(G.POSITION_GROUPS[k])));
const ids = Array.from({ length: 16 }, (_, i) => 'p' + (i + 1));
let lu = G.cleanLineup({ formation: '4-4-2', slots: ids.slice(0, 11), subs: ['p12', 'p13', 'p1', 'bad id!', 'p12'], captainId: 'p14', pos: [{ x: 120, y: -5 }], label: '  Diamond  ', coach: ' Coach ' });
eq('the eleven stay in their slots', lu.slots, ids.slice(0, 11));
eq('a substitute who is in the XI, listed twice or not an id is dropped', lu.subs, ['p12', 'p13']);
eq('a captain who is not in the line-up is dropped', lu.captainId, null);
eq('a position moved by hand is kept on the pitch', lu.pos[0], { x: 98, y: 2 });
eq('the operator’s own name for the shape is kept', [lu.label, G.formationLabel(lu)], ['Diamond', 'Diamond']);
eq('…else the formation is the label', G.formationLabel(Object.assign({}, lu, { label: '' })), '4-4-2');
lu = G.cleanLineup({ slots: ['p1', 'p1', 'p2'], subs: [], captainId: 'p2' });
eq('a player holds one slot only', lu.slots.slice(0, 3), ['p1', null, 'p2']);
eq('the captain is kept when in the line-up', lu.captainId, 'p2');
eq('the XI in order, empty slots skipped', G.orderOf(lu, 'xi'), ['p1', 'p2']);
lu = G.cleanLineup({ slots: ['p1', 'x9'], subs: ['p3', 'x8'] }, (id) => id[0] === 'p');
eq('a player no longer in the squad is dropped from the XI and the bench', [lu.slots.slice(0, 2), lu.subs], [['p1', null], ['p3']]);
const pos = G.positionsOf({ formation: '4-3-3', pos: [null, { x: 40, y: 30 }] });
ok('a position placed by hand wins over the formation’s, marked as moved', pos[1].x === 40 && pos[1].y === 30 && pos[1].custom === true && !pos[0].custom, pos.slice(0, 2));

head('THE MATCH CLOCK');
c = G.cleanClock({});
eq('a new clock: pre-match, 45-minute halves, 15-minute extra time, stoppage shown apart', [c.period, c.half, c.et, c.split, c.running, c.ms], ['pre', 45, 15, true, false, 0]);
r = G.applyClock(c, { op: 'start' }, T0);
ok('the kick-off from pre-match starts the 1st half', r.ok && r.clock.period === '1H' && r.clock.running);
c = r.clock;
v = G.clockView(c, T0 + 61500);
eq('61.5 s later: 01:01, the 2nd minute', [v.main, v.minute, v.plus], ['01:01', "2'", null]);
c = G.applyClock(c, { op: 'pause' }, T0 + 61500).clock;
ok('pause holds the clock', !c.running && G.clockView(c, T0 + 999999).main === '01:01');
c = G.applyClock(c, { op: 'start' }, T0 + 70000).clock;
eq('resume counts on from where it stopped', G.clockView(c, T0 + 71000).main, '01:02');
c = G.applyClock(c, { op: 'set', ms: 47 * 60000 + 13000 }, T0 + 71000).clock;
v = G.clockView(c, T0 + 71000);
eq('past 45:00 the 1st half shows 45:00 +2:13 — the 45+3rd minute', [v.main, v.plus, v.minute], ['45:00', '+2:13', "45+3'"]);
c = G.applyClock(c, { op: 'added', minutes: 4 }, T0 + 71000).clock;
eq('the added time on the fourth official’s board goes with the clock', G.clockView(c, T0 + 71000).added, 4);
eq('added time over 30 minutes is refused', G.applyClock(c, { op: 'added', minutes: 31 }, T0).ok, false);
c = G.applyClock(c, { op: 'config', split: false }, T0 + 71000).clock;
eq('stoppage not shown apart: the clock runs on (47:13)', G.clockView(c, T0 + 71000).main, '47:13');
c = G.applyClock(c, { op: 'period', period: 'HT' }, T0 + 72000).clock;
ok('half-time stops the clock where the whistle blew and clears the added time', c.period === 'HT' && !c.running && c.added === 0 && G.clockView(c, T0 + 90000).main === '47:14', c);
c = G.applyClock(c, { op: 'period', period: '2H' }, T0 + 80000).clock;
ok('the 2nd half is set to 45:00 and waits for the kick-off', c.period === '2H' && !c.running && G.clockView(c, T0 + 99999).main === '45:00');
c = G.applyClock(c, { op: 'start' }, T0 + 100000).clock;
eq('…then runs on from 45:00', G.clockView(c, T0 + 160000).main, '46:00');
c = G.applyClock(c, { op: 'period', period: 'ET1' }, T0).clock;
eq('extra time starts at 90:00', G.clockView(c, T0).main, '90:00');
c = G.applyClock(c, { op: 'config', et: 10 }, T0).clock;
c = G.applyClock(c, { op: 'period', period: 'ET2' }, T0).clock;
eq('the 2nd half of 10-minute extra time starts at 100:00', G.clockView(c, T0).main, '100:00');
let c2 = G.applyClock(G.cleanClock({}), { op: 'config', half: 40 }, T0).clock;
c2 = G.applyClock(c2, { op: 'period', period: '2H' }, T0).clock;
eq('40-minute halves: the 2nd half starts at 40:00', G.clockView(c2, T0).main, '40:00');
eq('an unsupported half length is refused', G.applyClock(c2, { op: 'config', half: 50 }, T0).ok, false);
eq('a clock past 200:00 is refused', G.applyClock(c2, { op: 'set', ms: 201 * 60000 }, T0).ok, false);
eq('an adjustment over 30 minutes is refused', G.applyClock(c2, { op: 'adjust', deltaMs: 31 * 60000 }, T0).ok, false);
eq('an adjustment never takes the clock below 00:00', G.clockView(G.applyClock(G.cleanClock({ ms: 5000 }), { op: 'adjust', deltaMs: -60000 }, T0).clock, T0).main, '00:00');
r = G.applyClock(c2, { op: 'reset' }, T0);
ok('reset: pre-match, 00:00, the match format kept', r.ok && r.clock.period === 'pre' && r.clock.ms === 0 && r.clock.half === 40 && !r.clock.running);
eq('an unknown clock command is refused', G.applyClock(c2, { op: 'nope' }, T0).ok, false);
eq('an unknown period is refused', G.applyClock(c2, { op: 'period', period: '3H' }, T0).ok, false);

head('THE SCORE');
let s = G.applyScore(G.cleanScore({}), { op: 'goal', team: 'A', delta: 1 }, T0).score;
eq('a goal for the home team', [s.A, s.B, s.last.team], [1, 0, 'A']);
eq('a goal is never taken below 0 (nothing changes)', G.applyScore(G.cleanScore({}), { op: 'goal', team: 'B', delta: -1 }, T0).score, null);
eq('a goal is +1 or −1 only', G.applyScore(s, { op: 'goal', team: 'A', delta: 2 }, T0).ok, false);
r = G.applyScore(s, { op: 'set', A: 3, B: 2 }, T0);
eq('correct the score', [r.score.A, r.score.B], [3, 2]);
eq('a score over 99 is refused', G.applyScore(s, { op: 'set', A: 100, B: 0 }, T0).ok, false);
let pens = G.applyScore(s, { op: 'pens', on: true }, T0).score;
pens = G.applyScore(pens, { op: 'pens', team: 'B', delta: 1 }, T0).score;
ok('the shoot-out is counted apart from the score', pens.pens.on && pens.pens.B === 1 && pens.A === 1 && pens.B === 0, pens);
eq('reset the shoot-out', G.applyScore(pens, { op: 'pens', reset: true }, T0).score.pens.B, 0);

head('WHAT A GRAPHIC MAY SHOW — what the operator set, nothing invented');
const hb = G.cleanData('handball', { team: 'B', playerId: 'p4', decision: 'offence', card: 'orange', var: 'maybe', time: "78'", extra: 'x' });
eq('handball: a decision is a direct free kick or a penalty kick; no card and no VAR unless chosen', [hb.team, hb.decision, hb.card, hb.var], ['B', 'dfk', 'none', 'none']);
eq('handball: nothing beyond what the operator set (no offence judged)', Object.keys(hb).sort(), ['card', 'decision', 'media', 'playerId', 'team', 'time', 'var']);
eq('handball: the penalty decision when the operator enters it', G.cleanData('handball', { decision: 'penalty' }).decision, 'penalty');
const pen = G.cleanData('penalty', { team: 'A', takerId: 'p10', keeperId: 'q1', outcome: 'scored' });
eq('penalty: no outcome unless the operator picks one of the five', pen.outcome, null);
eq('penalty: the outcome picked', ['goal', 'saved', 'missed', 'post', 'bar'].map((o) => G.cleanData('penalty', { outcome: o }).outcome), ['goal', 'saved', 'missed', 'post', 'bar']);
ok('penalty: no score in its data (an outcome never changes the score)', !('score' in pen) && !('A' in pen) && !('B' in pen));
const cn = G.cleanData('corner', { team: 'A', side: 'X', target: 'goal', markers: Array.from({ length: 20 }, (_, i) => ({ x: i * 5, y: 99, side: 'def', n: '7a' })) });
ok('corner: left unless right; a target only from the list; up to 12 players, on the half', cn.side === 'L' && cn.target === null && cn.markers.length === 12 && cn.markers.every((m) => m.x <= 68 && m.y <= 52.5 && m.n === '7' && m.side === 'def'), cn);
ok('corner: no ball path and no target player unless asked', cn.trajectory === false && cn.targetId === null);
eq('corner: the right corner and the far post when chosen', [G.cleanData('corner', { side: 'R', target: 'far' }).side, G.cleanData('corner', { side: 'R', target: 'far' }).target], ['R', 'far']);
const fk = G.cleanData('freekick', { team: 'A', zone: 'L', distance: 24, wall: 11 });
eq('free kick: a wall of 0–7 players', fk.wall, 7);
eq('free kick: the distance shown is the one given', fk.distance, 24);
eq('free kick: no distance unless asked', G.cleanData('freekick', { zone: 'C' }).distance, null);
eq('free kick: direct unless indirect', [G.cleanData('freekick', {}).kind, G.cleanData('freekick', { kind: 'indirect' }).kind], ['direct', 'indirect']);
const zs = G.zoneSpot('C', 20);
eq('a central free kick 20 m out is 20 m from goal', [zs.x, G.distanceToGoal(zs)], [34, 20]);
eq('a free kick from the left 22 m out is 22 m from the middle of the goal', G.distanceToGoal(G.zoneSpot('L', 22)), 22);
eq('a ball placed by hand is kept where it was put', G.cleanData('freekick', { ball: { x: 50.04, y: 18.26 } }).ball, { x: 50, y: 18.3 });
const ld = G.cleanData('lineup', { team: 'C', view: 'x', list: 'bench', auto: { on: 1, every: 500 }, video: { state: 'stop' } });
ok('line-up: the home team, the introduction view, the XI, auto-advance 3–60 s, the video playing muted on a loop',
  ld.team === 'A' && ld.view === 'intro' && ld.list === 'xi' && ld.auto.on === true && ld.auto.every === 60 && ld.video.state === 'play' && ld.video.loop === true && ld.video.sound === false, ld);
eq('a player id must look like an id', G.cleanData('lineup', { playerId: '<script>' }).playerId, null);
eq('time on screen: null, “hold” and 0 mean until hidden', [G.parseDuration(null), G.parseDuration('hold'), G.parseDuration(0)], [null, null, null]);
eq('…1 to 900 seconds', [G.parseDuration(1), G.parseDuration('12'), G.parseDuration(900)], [1, 12, 900]);
ok('…anything else is not an answer', [901, -3, 'x', 0.2].every((x) => G.parseDuration(x) === undefined));

head('ONE SCOREBOARD, TWO SIZES');
a = G.idle(0);
r = G.applyCommand(a, { action: 'sb-show', layout: 'large' }, ctx(), T0);
ok('show the large scoreboard', r.ok && r.next.sb.layout === 'large' && r.next.seq > a.seq);
a = r.next;
r = G.applyCommand(a, { action: 'sb-show', layout: 'compact' }, ctx(), T0 + 1000);
ok('shrink to corner: the same board changes size — one scoreboard, no replay', r.ok && r.next.sb.layout === 'compact' && r.next.sb.replay === a.sb.replay && Object.keys(r.next.sb).length === 2);
a = r.next;
ok('showing it again in the same size changes nothing', G.applyCommand(a, { action: 'sb-show', layout: 'compact' }, ctx(), T0).same === true);
eq('an unknown size is refused', G.applyCommand(a, { action: 'sb-show', layout: 'huge' }, ctx(), T0).ok, false);
eq('replay the animation: its entrance again', G.applyCommand(a, { action: 'sb-replay' }, ctx(), T0).next.sb.replay, a.sb.replay + 1);
r = G.applyCommand(a, { action: 'sb-hide' }, ctx(), T0);
eq('hide the scoreboard', r.next.sb.layout, null);
eq('replay with no scoreboard on air is refused', G.applyCommand(r.next, { action: 'sb-replay' }, ctx(), T0).ok, false);
ok('hiding it again changes nothing', G.applyCommand(r.next, { action: 'sb-hide' }, ctx(), T0).same === true);

head('ONE GRAPHIC AT A TIME');
const big = G.applyCommand(G.idle(0), { action: 'sb-show', layout: 'large' }, ctx(), T0).next;
r = G.applyCommand(big, { action: 'take', scene: 'lineup', data: { team: 'A', playerId: 'p1' }, reqId: 'r1' }, ctx(), T0);
g = r.next.gfx;
eq('the line-up covers the screen: the large board leaves first, then the entrance', g.readyAt, T0 + G.SB_OUT_MS + S.lineup.enterMs);
eq('…and it stays until hidden (no time of its own)', [g.durationSec, g.expiresAt], [null, null]);
eq('no scoreboard shows under the line-up', G.sbShown(r.next), null);
eq('…but the scoreboard stays “on” — it comes back afterwards', r.next.sb.layout, 'large');
a = r.next;
ok('the same press sent again (same request id) does nothing', G.applyCommand(a, { action: 'take', scene: 'lineup', data: { team: 'A', playerId: 'p1' }, reqId: 'r1' }, ctx(), T0 + 50).same === true);
r = G.applyCommand(a, { action: 'take', scene: 'corner', data: { team: 'A' }, reqId: 'r2' }, ctx(), T0 + 3000);
g = r.next.gfx;
eq('a corner takes over: the line-up’s own exit, then the corner’s entrance', g.readyAt, T0 + 3000 + S.lineup.exitMs + S.corner.enterMs);
eq('a corner stays 10 s unless told, counted from the end of its entrance', g.expiresAt, g.readyAt + 10000);
eq('the large board stays aside for a set piece', G.sbShown(r.next), null);
const compact = G.applyCommand(G.idle(0), { action: 'sb-show', layout: 'compact' }, ctx(), T0).next;
r = G.applyCommand(compact, { action: 'take', scene: 'freekick', data: { team: 'B' } }, ctx(), T0);
eq('the corner scorebug stays up beside a set-piece graphic', G.sbShown(r.next), 'compact');
eq('…so no scoreboard exit is waited for', r.next.gfx.readyAt, T0 + S.freekick.enterMs);
a = r.next;
const id0 = a.gfx.id;
r = G.applyCommand(a, { action: 'update', id: id0, data: { wall: 4 } }, ctx(), T0 + 100);
ok('update: it changes in place — same graphic, rev 2, no new entrance', r.ok && r.next.gfx.id === id0 && r.next.gfx.rev === 2 && r.next.gfx.readyAt === a.gfx.readyAt && r.next.gfx.data.wall === 4);
a = r.next;
ok('an update for a graphic no longer on air is refused as stale', G.applyCommand(a, { action: 'update', id: 'g-old', data: { wall: 1 } }, ctx(), T0).stale === true);
ok('the same data again changes nothing', G.applyCommand(a, { action: 'update', id: id0, data: { wall: 4 } }, ctx(), T0).same === true);
r = G.applyCommand(a, { action: 'replay', id: id0 }, ctx(), T0 + 5000);
ok('replay: its exit and entrance again, its time on screen counted afresh',
  r.next.gfx.replay === 1 && r.next.gfx.readyAt === T0 + 5000 + S.freekick.exitMs + S.freekick.enterMs && r.next.gfx.expiresAt === r.next.gfx.readyAt + 12000, r.next.gfx);
a = r.next;
eq('Hold: it stays until hidden', G.applyCommand(a, { action: 'duration', id: id0, durationSec: null }, ctx(), T0 + 6000).next.gfx.expiresAt, null);
eq('a time on screen out of range is refused', G.applyCommand(a, { action: 'duration', id: id0, durationSec: 5000 }, ctx(), T0).ok, false);
r = G.applyCommand(a, { action: 'stop', id: id0 }, ctx(), T0 + 7000);
ok('hide: the graphic leaves, the scoreboard stays as it was', r.next.gfx === null && r.next.sb.layout === 'compact' && r.next.endedId === id0);
r = G.applyCommand(a, { action: 'clear' }, ctx(), T0 + 7000);
ok('clear: the graphic and the scoreboard both leave', r.next.gfx === null && r.next.sb.layout === null);
ok('an unknown graphic is refused', G.applyCommand(a, { action: 'take', scene: 'goal-celebration' }, ctx(), T0).ok === false);
ok('an unknown command is refused', G.applyCommand(a, { action: 'explode' }, ctx(), T0).ok === false);
const luUp = G.applyCommand(G.idle(0), { action: 'take', scene: 'lineup', data: { team: 'A' } }, ctx(), T0).next;
r = G.applyCommand(luUp, { action: 'sb-show', layout: 'compact' }, ctx(), T0 + 4000);
ok('“show the scoreboard” while the line-up covers the screen: the line-up gives the screen back', r.next.gfx === null && r.next.sb.layout === 'compact' && r.next.endedId === luUp.gfx.id);
ok('covers: the line-up covers both sizes; a set piece only the large board', G.covers('lineup', 'compact') && G.covers('lineup', 'large') && G.covers('penalty', 'large') && !G.covers('penalty', 'compact'));

head('THE SERVER’S TIMERS (settle) AND AUTO-ADVANCE');
const hbAir = G.applyCommand(G.idle(0), { action: 'take', scene: 'handball', data: { team: 'A' }, durationSec: 5 }, ctx(), T0).next;
eq('nothing is due before the end', G.settle(hbAir, hbAir.gfx.expiresAt - 1, ctx()), null);
r = G.settle(hbAir, hbAir.gfx.expiresAt, ctx());
ok('at the end the graphic goes off air', r && r.gfx === null && r.reason === 'expired' && r.endedId === hbAir.gfx.id);
eq('nextDueAt: when it ends', G.nextDueAt(hbAir), hbAir.gfx.expiresAt);
const order = ['p1', 'p2', 'p3', 'p4'];
const oc = ctx({ order: () => order });
let au = G.applyCommand(G.idle(0), { action: 'take', scene: 'lineup', data: { team: 'A', playerId: 'p1', auto: { on: true, every: 5 } } }, ctx(), T0).next;
eq('auto-advance: the first turn counts from the end of the entrance', G.autoDueAt(au.gfx), au.gfx.readyAt + 5000);
r = G.settle(au, au.gfx.readyAt + 5000, oc);
eq('…then the next player', r.gfx.data.playerId, 'p2');
r = G.settle(au, au.gfx.readyAt + 15001, oc);
eq('after the server was away for two more turns it catches up (the 4th player)', r.gfx.data.playerId, 'p4');
ok('…and holds on the last player', r.gfx.data.auto.on === false);
au = G.applyCommand(G.idle(0), { action: 'take', scene: 'lineup', data: { team: 'A', playerId: 'p4', auto: { on: true, every: 5 } } }, ctx(), T0).next;
r = G.settle(au, au.gfx.readyAt + 6000, oc);
ok('auto-advance on the last player just stops', r.gfx.data.playerId === 'p4' && r.gfx.data.auto.on === false);
au = G.applyCommand(G.idle(0), { action: 'take', scene: 'lineup', data: { team: 'A', playerId: 'p1', auto: { on: true, every: 5 } } }, ctx(), T0).next;
r = G.applyCommand(au, { action: 'update', data: { playerId: 'p3' } }, ctx(), au.gfx.readyAt + 4000);
eq('a player picked by hand gets a full turn', G.autoDueAt(r.next.gfx), au.gfx.readyAt + 4000 + 5000);
r = G.applyCommand(r.next, { action: 'update', data: { video: { nonce: 'next' } } }, ctx(), T0 + 9000);
eq('the video’s Replay is a new nonce on every press', r.next.gfx.data.video.nonce, 1);
r = G.applyCommand(r.next, { action: 'update', data: { auto: { on: false } } }, ctx(), T0 + 9500);
eq('auto-advance off: nothing more is due', G.nextDueAt(r.next), null);

head('ON AIR — only what a programme output really shows');
const air = G.applyCommand(G.applyCommand(G.idle(0), { action: 'sb-show', layout: 'compact' }, ctx(), T0).next, { action: 'take', scene: 'corner', data: { team: 'A' } }, ctx(), T0).next;
const gid = air.gfx.id;
const out = (o) => Object.assign({ at: T0 + 1000, monitor: false, sb: 'compact', sbState: 'VISIBLE', gfxId: gid, scene: 'corner', gfxState: 'VISIBLE', airSeq: air.seq }, o);
eq('no output connected: ON AIR, with a warning', G.sceneCard('corner', air, [], T0 + 1000).warn, true);
eq('a monitor alone is not an output on air', G.sceneCard('corner', air, [out({ monitor: true })], T0 + 1000).warn, true);
eq('a programme output that shows it: ON AIR', G.sceneCard('corner', air, [out()], T0 + 1000).k, 'on');
eq('…while it is coming in: taking to air', G.sceneCard('corner', air, [out({ gfxState: 'ENTERING' })], T0 + 1000).k, 'taking');
eq('an output that could not draw it says so', G.sceneCard('corner', air, [out({ gfxState: 'IDLE', gfxId: null, failed: { id: gid, error: 'x' } })], T0 + 1000).k, 'failed');
eq('a report older than 45 s is not believed', G.sceneCard('corner', air, [out({ at: T0 - G.OUTPUT_FRESH_MS })], T0 + 1000).warn, true);
eq('another graphic is off air', G.sceneCard('penalty', air, [out()], T0 + 1000), null);
eq('the scoreboard: ON AIR when an output shows it', G.sbCard(air, [out()], T0 + 1000).k, 'on');
eq('the large board under a set piece: stepped aside, coming back', G.sbCard(Object.assign({}, air, { sb: { layout: 'large', replay: 0 } }), [out()], T0 + 1000).k, 'waiting');
const pa = G.publicAir(Object.assign({}, air, { gfx: Object.assign({}, air.gfx, { reqId: 'secret' }) }), T0);
ok('what the panels and overlays get: the label and what shows, never the request id', pa.gfx.label === 'Corner kick' && pa.shown === 'compact' && !('reqId' in pa.gfx) && pa.timing.sbOutMs === G.SB_OUT_MS);

head('THE SERVER’S TIME ON EACH SCREEN — round trips on the monotonic clock');
{
  // the true server time is mono + 1e9; a round trip: t0, one-way there (d1), one-way back (d2)
  let mono = 0;
  const OFF = 1e9;
  const st = new G.ServerTime(() => mono);
  const trip = (t0, d1, d2) => { mono = t0 + d1 + d2; return st.add(t0, mono, t0 + d1 + OFF); };
  ok('before any round trip the server’s time is unknown (the screen waits for one, never guesses)', isNaN(st.now()) && !st.ready());
  ok('an answer without the server’s time, a negative or a 60 s+ round trip is ignored', !st.add(0, -5, 1e12) && !st.add(0, 61000, 1e12) && !st.add(0, 10, undefined) && st.samples.length === 0);
  trip(1000, 10, 1490);   // a slow first answer (the way back held up 1.5 s)
  const firstErr = st.now() - (mono + OFF);
  ok('a slow first answer is used, its error within half the round trip', Math.abs(firstErr) <= 750, firstErr);
  trip(3000, 4, 4);
  ok('a quick round trip replaces it: the server’s time to within a few ms', Math.abs(st.now() - (mono + OFF)) <= 4 && st.info().rttMs === 8, { err: st.now() - (mono + OFF), info: st.info() });
  trip(5000, 300, 50);    // a later, slower one (asymmetric)
  ok('a later, slower round trip does not move it', Math.abs(st.now() - (mono + OFF)) <= 4, st.now() - (mono + OFF));
  const realNow = Date.now;
  Date.now = () => realNow() + 5000;   // this PC’s wall clock is stepped 5 s
  const stepped = st.now() - (mono + OFF);
  Date.now = realNow;
  ok('stepping this PC’s wall clock moves nothing (only the monotonic clock is read)', Math.abs(stepped) <= 4, stepped);
  mono += 10 * 60000;
  st.choose(mono);
  ok('it runs at this device’s steady rate: 10 minutes later still exact (no drift, no frames counted)', Math.abs(st.now() - (mono + OFF)) <= 4 && st.info().errMs <= 64, { err: st.now() - (mono + OFF), info: st.info() });
  trip(mono, 50, 50);
  ok('an aged estimate gives way to a fresh one with a smaller error bound', st.info().rttMs === 100 && Math.abs(st.now() - (mono + OFF)) <= 1, st.info());
  st.forget();
  trip(mono + 1000, 400, 400);
  ok('after a sleep or a clock step (forget), the next round trip decides at once', st.info().rttMs === 800 && st.samples.length === 1, st.info());
}
{
  const c = { period: '1H', running: true, ms: 600250, at: 5000 };
  eq('the next second of a running clock: 10:00.250 → in 750 ms', G.clockNextChange(c, 5000), 750);
  eq('…exactly on a second: a full second', G.clockNextChange(c, 5750), 1000);
  eq('a paused clock never changes by itself', G.clockNextChange(Object.assign({}, c, { running: false }), 5000), null);
  // a screen that wakes up late (slow rendering, a busy CPU) still shows the true second, and never drifts
  let worst = 0, wrongs = 0, t = 5000, rnd = 7;
  for (let i = 0; i < 900; i++) {   // 15 minutes of seconds
    rnd = (rnd * 1103515245 + 12345) % 2147483648;
    t += G.clockNextChange(c, t) + (rnd % 400);   // each wake 0–400 ms late
    const shown = G.clockView(c, t).ms, truth = 600250 + (t - 5000);
    if (Math.floor(shown / 1000) !== Math.floor(truth / 1000)) wrongs++;
    worst = Math.max(worst, Math.abs(shown - truth));
  }
  ok('15 minutes of late wake-ups (0–400 ms each): every second shown is the true one, no drift', wrongs === 0 && worst === 0, { wrongs, worst, end: G.clockView(c, t).main });
}

head('TEAM COLOURS — from the logo, or the operator’s own');
eq('a team saved before colour modes keeps its colour (manual)', G.teamColors({ primary: '#123456' }).primary, '#123456');
v = G.teamColors({ mode: 'auto', auto: '#6a1b9a', primary: '#c8102e', palette: ['#6a1b9a', '#f4c20d', 'junk'] });
ok('Automatic: the logo’s colour is used; the operator’s own is kept for Manual', v.primary === '#6a1b9a' && v.manual === '#c8102e' && v.mode === 'auto' && v.palette.join() === '#6a1b9a,#f4c20d', v);
eq('Automatic without a colour read from a logo: the operator’s colour', G.teamColors({ mode: 'auto', primary: '#c8102e' }).primary, '#c8102e');
eq('Manual always wins over the logo’s colour', G.teamColors({ mode: 'manual', auto: '#6a1b9a', primary: '#c8102e' }).primary, '#c8102e');
ok('the digits on a colour: white on dark red, near-black on yellow (WCAG contrast)', G.inkFor('#c8102e') === '#ffffff' && G.inkFor('#f4c20d') !== '#ffffff' && G.inkFor('#ffffff') !== '#ffffff');
{
  let worst = 99;
  for (let i = 0; i < 4096; i++) { const c = '#' + [i >> 8, (i >> 4) & 15, i & 15].map((x) => (x * 17).toString(16).padStart(2, '0')).join(''); worst = Math.min(worst, G.contrast(c, G.inkFor(c))); }
  ok('…and they always read: on any of 4,096 colours at least 4.3 : 1 (WCAG asks 3 : 1 for big bold digits)', worst >= 4.3, worst);
}
eq('a logo box: white by default, a colour, none, or the Outline look', [G.logoBg(undefined), G.logoBg('#0B1017'), G.logoBg('none'), G.logoBg('outline'), G.logoBg('junk'), G.logoBg('Outline')], ['#ffffff', '#0b1017', 'none', 'outline', '#ffffff', '#ffffff']);
ok('the Outline look is a thin line (under 4% of the logo) inside the room drawn round it', G.OUTLINE.line > 0 && G.OUTLINE.line < 0.04 && G.OUTLINE.pad > G.OUTLINE.line + G.OUTLINE.blur + G.OUTLINE.drop);
eq('…and nothing to draw without a picture', [G.outlineLogo(null, null, null), G.outlineLogo({ naturalWidth: 0, naturalHeight: 0 }, null, null)], [null, null]);

head('A LOGO’S OWN PIXELS — trimmed margin, background, colours');
{
  const W = 40, H = 40;
  const img = (fn) => { const px = new Uint8ClampedArray(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const c = fn(x, y); px.set(c, (y * W + x) * 4); } return px; };
  const T = [0, 0, 0, 0], WH = [255, 255, 255, 255], RED = [200, 16, 46, 255], BLUE = [10, 61, 145, 255], YEL = [244, 194, 13, 255];
  const inBox = (x, y) => x >= 10 && x < 30 && y >= 8 && y < 32;
  a = G.analyseLogo(img((x, y) => (inBox(x, y) ? (x < 20 ? RED : YEL) : T)), W, H);
  ok('a see-through PNG: its empty margin is trimmed, see-through noted, its colours read', a.alpha && !a.bg && Math.abs(a.trim[0] - 9 / 40) < 0.001 && Math.abs(a.trim[2] - 22 / 40) < 0.001 && a.palette.slice().sort().join() === '#c8102e,#f4c20d' && a.auto === a.palette[0], a);
  a = G.analyseLogo(img((x, y) => (inBox(x, y) ? (x < 26 ? RED : YEL) : T)), W, H);
  eq('…the colour that fills most of it is the team’s', a.auto, '#c8102e');
  a = G.analyseLogo(img((x, y) => (inBox(x, y) ? RED : WH)), W, H);
  ok('a crest on a white JPEG: the white frame is its own background — trimmed, never counted as a colour', a.bg === '#ffffff' && !a.alpha && a.trim[0] > 0.2 && a.palette.join() === '#c8102e', a);
  a = G.analyseLogo(img((x, y) => (y < 13 || y >= 27 ? BLUE : WH)), W, H);
  ok('a flag whose colour runs to its edges is kept whole (blue | white | blue)', a.bg === null && a.trim.join() === '0,0,1,1' && a.auto === '#0a3d91' && a.palette.indexOf('#ffffff') > 0, a);
  a = G.analyseLogo(img(() => RED), W, H);
  ok('a badge that fills its picture: kept whole, its colour read', a.trim.join() === '0,0,1,1' && a.auto === '#c8102e', a);
  a = G.analyseLogo(img((x, y) => (inBox(x, y) ? WH : T)), W, H);
  ok('a white logo on see-through: white is all it has, so white it is', a.auto === '#ffffff' && a.alpha, a);
  eq('nothing drawn: no colour, nothing trimmed', G.analyseLogo(img(() => T), W, H).auto, null);
  eq('stored facts about a logo are cleaned (a trim inside 0–1)', G.cleanLogoMeta({ w: 300.4, h: 'x', trim: [-1, 0.5, 2, 0.4], bg: 'red', alpha: 1 }), { w: 300, h: 0, trim: [0, 0.5, 1, 0.4], bg: null, alpha: true });
  eq('…and a trim too small to be a picture is ignored', G.cleanLogoMeta({ w: 10, h: 10, trim: [0, 0, 0.01, 1] }).trim, [0, 0, 1, 1]);
  // how much of a see-through logo's own edge is white (white lettering runs into a white Outline)
  const ring = (x, y) => (x - 20) * (x - 20) + (y - 20) * (y - 20);
  a = G.analyseLogo(img((x, y) => (ring(x, y) <= 64 ? WH : ring(x, y) <= 144 ? RED : T)), W, H);
  ok('a logo with a red edge: little of its edge is white (the Outline suits it)', a.rimLight < 0.1, a.rimLight);
  a = G.analyseLogo(img((x, y) => (ring(x, y) <= 64 ? RED : ring(x, y) <= 144 ? WH : T)), W, H);
  ok('a logo with a white edge: most of its edge is white (None suits it)', a.rimLight > 0.9, a.rimLight);
}

head('A LOGO SAVED ON ITS OWN BACKGROUND — taken out when asked');
{
  const W = 120, H = 60;
  const img = (fn) => { const px = new Uint8ClampedArray(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const c = fn(x, y); px.set(c, (y * W + x) * 4); } return px; };
  const at = (px, x, y) => Array.from(px.slice((y * W + x) * 4, (y * W + x) * 4 + 4));
  // a screenshot: a soft dark shade top to bottom, white lettering and a red ball on it
  const shade = (y) => [20 + Math.round(y * 1.0), 26 + Math.round(y * 1.1), 38 + Math.round(y * 1.2), 255];
  const word = (x, y) => x >= 14 && x < 70 && y >= 18 && y < 42 && !(x >= 30 && x < 36 && y >= 24 && y < 36);   // a white block with a hole in it
  const ball = (x, y) => (x - 92) * (x - 92) + (y - 30) * (y - 30) <= 196;
  const shot = img((x, y) => (word(x, y) ? [255, 255, 255, 255] : ball(x, y) ? [219, 31, 38, 255] : shade(y)));
  let r = G.removeGround(shot, W, H);
  ok('a logo on a soft shaded background: the background is taken out, edges inwards', !!r && at(r.px, 0, 0)[3] === 0 && at(r.px, W - 1, H - 1)[3] === 0 && at(r.px, 4, 50)[3] === 0 && r.removed > 0.5 && r.removed < 0.9, r && r.removed);
  ok('…the logo itself is untouched: its white and its red stay whole and solid', !!r && at(r.px, 50, 30).join() === '255,255,255,255' && at(r.px, 92, 30).join() === '219,31,38,255', r && [at(r.px, 50, 30), at(r.px, 92, 30)]);
  ok('…a piece of background closed in by the logo stays (only what reaches the edges goes)', !!r && at(r.px, 32, 30)[3] === 255, r && at(r.px, 32, 30));
  const a2 = r && G.analyseLogo(r.px, W, H);
  ok('…it is now see-through, trimmed to the logo, and reads as white-edged (so None, not Outline)', !!a2 && a2.alpha && a2.trim[0] > 0.08 && a2.trim[2] < 0.85 && a2.rimLight > 0.35, a2);
  const flag = img((x, y) => (y < 20 ? [200, 16, 46, 255] : y < 40 ? [255, 255, 255, 255] : [10, 61, 145, 255]));
  eq('a flag (stripes to its edges) has no background to take out: it is the design', G.removeGround(flag, W, H), null);
  const bleed = img((x, y) => ((x - 110) * (x - 110) + (y - 30) * (y - 30) <= 400 ? [219, 31, 38, 255] : shade(y)));
  eq('a logo that runs off the picture’s edge: left as it is', G.removeGround(bleed, W, H), null);
  const clear = img((x, y) => (word(x, y) ? [255, 255, 255, 255] : [0, 0, 0, 0]));
  eq('a picture that is see-through already: nothing to do', G.removeGround(clear, W, H), null);
  eq('a picture that is all one colour: nothing to keep, left as it is', G.removeGround(img(() => [40, 50, 60, 255]), W, H), null);
  // the logo's edge, half logo and half background (smoothing), keeps the logo's colour, not a dark fringe
  const soft = img((x, y) => (word(x, y) ? [255, 255, 255, 255] : x === 13 && y >= 18 && y < 42 ? [138, 141, 147, 255] : ball(x, y) ? [219, 31, 38, 255] : shade(y)));
  r = G.removeGround(soft, W, H);
  const e = r && at(r.px, 13, 30);
  ok('…a half-covered edge pixel becomes the logo’s white, half see-through (no dark fringe)', !!e && e[0] > 240 && e[1] > 240 && e[2] > 240 && e[3] > 80 && e[3] < 200, e);
}
{
  const sq = G.logoFit(100, 100, 1), wide = G.logoFit(100, 100, 3), tall = G.logoFit(100, 100, 0.5), wbox = G.logoFit(175, 100, 2.4);
  ok('a square crest takes the same share of a square box', Math.abs(sq.w * sq.h - 6600) < 20 && sq.w === sq.h, sq);
  ok('a wide flag: as wide as the box, never cropped, never stretched', wide.w === 100 && Math.abs(wide.h - 33.3) < 0.1, wide);
  ok('a tall shield: as tall as the box, in its own shape', tall.h === 100 && tall.w === 50, tall);
  ok('a wide competition emblem in a wider box: whole', wbox.w <= 175 && wbox.h <= 100 && Math.abs(wbox.w / wbox.h - 2.4) < 0.01, wbox);
}

head('THE MATCH INTRODUCTION');
ok('a graphic of its own, full screen, first in the list', S.intro && S.intro.cover === 'full' && G.ORDER[0] === 'intro');
eq('what it holds: what comes after it, and its pace — nothing else', G.cleanData('intro', { then: 'compact', pace: 'slow', team: 'A', score: 9 }), { then: 'compact', pace: 'slow' });
eq('unknown choices fall back (nothing after it, standard pace)', G.cleanData('intro', { then: 'x', pace: 'warp' }), { then: 'none', pace: 'standard' });
eq('its entrance takes as long as the pace says', [G.enterMsOf('intro', { pace: 'quick' }), G.enterMsOf('intro', {}), G.enterMsOf('intro', { pace: 'slow' })], [Math.round(S.intro.enterMs * 0.7), S.intro.enterMs, Math.round(S.intro.enterMs * 1.35)]);
r = G.applyCommand(G.idle(0), { action: 'take', scene: 'intro', data: { then: 'none', pace: 'quick' } }, ctx(), T0);
ok('taken live: on air once its quick entrance is done', r.ok && r.next.gfx.scene === 'intro' && r.next.gfx.readyAt === T0 + Math.round(S.intro.enterMs * 0.7) && !r.next.sb.layout, r.next);
r = G.applyCommand(G.idle(0), { action: 'take', scene: 'intro', data: { then: 'compact' } }, ctx(), T0);
ok('“then the corner scorebug”: set behind it now, it comes in as the introduction leaves', r.ok && r.next.sb.layout === 'compact' && r.next.gfx.scene === 'intro', r.next.sb);
const clk0 = { period: '1H', running: true, ms: 123000, at: T0 }, sc0 = { A: 2, B: 1 };
const before = JSON.stringify([clk0, sc0]);
r = G.applyCommand(G.idle(0), { action: 'take', scene: 'intro', data: { then: 'large' } }, ctx({ clock: clk0, score: sc0 }), T0);
ok('it never touches the clock or the score', JSON.stringify([clk0, sc0]) === before && !('clock' in r.next) && !('score' in r.next));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
