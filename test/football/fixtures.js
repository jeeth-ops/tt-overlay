// Test data for the football graphics: two made-up teams with squads, small
// generated media (flag pictures, player photos, short H.264 clips made by
// ffmpeg — nothing downloaded), and a match set up through the REAL API.
//
//   const media = makeMedia(dir);                       // once per run
//   const S = await seedMatch(port, 'tok', media);      // teams, squads, line-ups, videos
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const { request } = require('../server-boot.js');

const FFMPEG = (() => { try { return require('@ffmpeg-installer/ffmpeg').path; } catch (e) { return 'ffmpeg'; } })();
const ff = (args) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y'].concat(args), { stdio: ['ignore', 'ignore', 'pipe'] });

// Squads in a formation's slot order (4-3-3: GK, LB, CB, CB, RB, CM, CM, CM, LW, ST, RW), then substitutes
const SQUADS = {
  A: { name: 'Riverside Athletic', shortName: 'RIV', coach: 'Martin Albrecht', colors: { primary: '#0a3d91', secondary: '#ffffff', text: '#ffffff' }, formation: '4-3-3',
    players: [
      ['Tomas Varga', 1, 'GK'], ['Luca Brandt', 3, 'LB'], ['Jonas Keller', 4, 'CB'], ['Rafael Ortega', 5, 'CB'], ['Elias Moreau', 2, 'RB'],
      ['Noah Lindqvist', 8, 'CM'], ['Mateo Silva', 6, 'DM'], ['Adrian Novak', 10, 'AM'], ['Leo Fischer', 11, 'LW'], ['Samuel Okafor', 9, 'ST'], ['Kai Watanabe', 7, 'RW'],
      ['Daniel Costa', 12, 'GK'], ['Hugo Martins', 14, 'CB'], ['Felix Duarte', 15, 'CM'], ['Oscar Nyberg', 16, 'CM'], ['Iker Salas', 17, 'RW'], ['Milan Horvat', 19, 'ST'], ['Victor Lemaire', 20, 'LB']
    ] },
  B: { name: 'Northbridge United', shortName: 'NBU', coach: 'Paula Iriarte', colors: { primary: '#c8102e', secondary: '#ffd100', text: '#ffffff' }, formation: '4-2-3-1',
    players: [
      ['Andres Molina', 1, 'GK'], ['Gonzalo Ibarra', 3, 'LB'], ['Diego Paredes', 2, 'CB'], ['Facundo Rivas', 6, 'CB'], ['Bruno Castillo', 4, 'RB'],
      ['Julian Ferreyra', 5, 'DM'], ['Lautaro Benitez', 8, 'CM'], ['Valentin Sosa', 11, 'LW'], ['Nicolas Acosta', 10, 'AM'], ['Santiago Quiroga', 7, 'RW'], ['Tomas Aguirre', 9, 'ST'],
      ['Emiliano Vera', 12, 'GK'], ['Matias Correa', 13, 'CB'], ['Joaquin Ledesma', 14, 'CM'], ['Ramiro Godoy', 15, 'CM'], ['Thiago Funes', 18, 'RW'], ['Agustin Medina', 19, 'ST']
    ] }
};

// generated pictures and clips → { flagA, flagB, emblem, photo, clips: [path...] } (files under dir)
function makeMedia(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const f = (n) => path.join(dir, n);
  const out = { flagA: f('flag-a.png'), flagB: f('flag-b.png'), emblem: f('emblem.png'), photo: f('photo.jpg'), clips: [f('clip-1.mp4'), f('clip-2.mp4'), f('clip-3.mp4'), f('clip-4.mp4')], hevc: f('clip-hevc.mp4') };
  if (!fs.existsSync(out.flagA)) ff(['-f', 'lavfi', '-i', 'color=c=0x0a3d91:s=300x200', '-vf', 'drawbox=x=100:y=0:w=100:h=200:color=white:t=fill', '-frames:v', '1', out.flagA]);
  if (!fs.existsSync(out.flagB)) ff(['-f', 'lavfi', '-i', 'color=c=0xc8102e:s=300x200', '-vf', 'drawbox=x=0:y=66:w=300:h=68:color=0xffd100:t=fill', '-frames:v', '1', out.flagB]);
  if (!fs.existsSync(out.emblem)) ff(['-f', 'lavfi', '-i', 'color=c=0xffffff:s=256x256', '-vf', 'drawbox=x=48:y=48:w=160:h=160:color=0x22d3a6:t=fill,drawbox=x=88:y=88:w=80:h=80:color=0x0b1017:t=fill', '-frames:v', '1', out.emblem]);
  if (!fs.existsSync(out.photo)) ff(['-f', 'lavfi', '-i', 'color=c=0x3a4a5a:s=480x600', '-vf', 'drawbox=x=150:y=90:w=180:h=220:color=0xd9b99b:t=fill,drawbox=x=60:y=330:w=360:h=270:color=0x0a3d91:t=fill', '-frames:v', '1', '-q:v', '4', out.photo]);
  const src = ['testsrc2=s=1280x720:r=25:d=6', 'smptehdbars=s=1280x720:r=25:d=6', 'rgbtestsrc=s=1280x720:r=25:d=6', 'testsrc=s=1280x720:r=25:d=6'];
  out.clips.forEach((file, i) => {
    if (!fs.existsSync(file)) ff(['-f', 'lavfi', '-i', src[i], '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file]);
  });
  if (!fs.existsSync(out.hevc)) { try { ff(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=2', '-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1', out.hevc]); } catch (e) { out.hevc = null; } }
  return out;
}
const dataUrl = (file, type) => `data:${type};base64,${fs.readFileSync(file).toString('base64')}`;
const auth = (tok) => ({ Authorization: 'Bearer ' + tok });

// a raw upload (the panel streams a file this way)
function putFile(port, url, file, type, tok, extra) {
  return new Promise((resolve, reject) => {
    const size = fs.statSync(file).size;
    const r = http.request({ host: '127.0.0.1', port, method: 'PUT', path: url,
      headers: Object.assign({ 'Content-Type': type, 'Content-Length': size, 'X-File-Name': path.basename(file) }, auth(tok), extra || {}) }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(buf); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json }); });
    });
    r.on('error', reject);
    fs.createReadStream(file).pipe(r);
  });
}

async function api(port, tok, method, url, body) {
  const r = await request(port, method, url, body, auth(tok));
  if (r.status !== 200) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
}

// two teams, their squads, a match with line-ups and four player videos
async function seedMatch(port, tok, media, opts) {
  opts = opts || {};
  const ids = { A: {}, B: {} }, teams = {};
  for (const side of ['A', 'B']) {
    const sq = SQUADS[side];
    const t = await api(port, tok, 'POST', '/api/football/teams', { name: sq.name, shortName: sq.shortName, coach: sq.coach, colors: sq.colors, formation: sq.formation,
      logo: media && opts.logos !== false ? dataUrl(side === 'A' ? media.flagA : media.flagB, 'image/png') : undefined });
    teams[side] = t.team;
    const made = await api(port, tok, 'POST', `/api/football/teams/${t.team.teamId}/players`, { players: sq.players.map((p) => ({ name: p[0], number: String(p[1]), position: p[2] })) });
    made.players.forEach((p) => { ids[side][p.number] = p.playerId; });
  }
  const m = (await api(port, tok, 'POST', '/api/football/matches', { title: 'Matchday test', venue: 'Test Ground', competition: 'Test Cup', teamA: teams.A.teamId, teamB: teams.B.teamId, half: 45 })).match;
  if (media && opts.emblem !== false) await api(port, tok, 'PUT', `/api/football/matches/${m.matchId}/competition-logo`, { logo: dataUrl(media.emblem, 'image/png') });
  for (const side of ['A', 'B']) {
    const sq = SQUADS[side];
    const nums = sq.players.map((p) => String(p[1]));
    await api(port, tok, 'PUT', `/api/football/matches/${m.matchId}/lineups/${side}`, {
      formation: sq.formation, slots: nums.slice(0, 11).map((n) => ids[side][n]), subs: nums.slice(11).map((n) => ids[side][n]),
      captainId: ids[side][side === 'A' ? '10' : '9']
    });
  }
  const videos = {};
  if (media && opts.videos !== false) {
    const plan = [['A', '10', 0], ['A', '9', 1], ['A', '7', 2], ['B', '9', 3]];
    for (const [side, num, i] of plan) {
      const r = await putFile(port, `/api/football/players/${ids[side][num]}/video`, media.clips[i], 'video/mp4', tok);
      if (r.status !== 200) throw new Error('video upload → ' + r.status + ' ' + JSON.stringify(r.json));
      videos[ids[side][num]] = r.json.player.video;
    }
    await api(port, tok, 'PUT', `/api/football/players/${ids.A['8']}/photo`, { photo: dataUrl(media.photo, 'image/jpeg') });
  }
  const full = (await api(port, tok, 'GET', `/api/football/matches/${m.matchId}`)).match;
  return { matchId: m.matchId, key: full.key, teams, ids, videos, match: full };
}

module.exports = { SQUADS, makeMedia, seedMatch, putFile, api, dataUrl, auth, FFMPEG };
