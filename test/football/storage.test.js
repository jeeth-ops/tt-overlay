/* ⚽ Player videos with Cloudflare R2 set up (as on the live site): the REAL
   server.js with football-graphics-server.js, in-memory MongoDB, and a
   stand-in R2 bucket that records every upload and delete:

     • an upload goes to R2 under the player's id and version, with its
       poster; the server's own copy is removed; the database holds only
       the key and the link — never the video
     • the player's video link sends the overlay to R2 (302)
     • a replacement uploads the new version and deletes only that
       player's old files from R2; remove deletes them too
     • R2 down: the upload still succeeds, the video stays on the server and
       plays from there (and says why it is not on R2)

     node test/football/storage.test.js
*/
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

// ---- stand-in R2 (installed before server.js loads) ----
const R2 = { puts: [], deletes: [], failPuts: 0 };
class PutObjectCommand { constructor(input) { this.input = input; } }
class DeleteObjectCommand { constructor(input) { this.input = input; } }
class GetObjectCommand { constructor(input) { this.input = input; } }
class S3Client {
  constructor() { this.middlewareStack = { add() {}, addRelativeTo() {}, remove() {} }; }
  async send(cmd) {
    if (cmd instanceof PutObjectCommand) {
      if (R2.failPuts > 0) { R2.failPuts--; throw new Error('R2 is down'); }
      let bytes = 0;
      const body = cmd.input.Body;
      if (body && typeof body.on === 'function') { for await (const ch of body) bytes += ch.length; } else if (body) bytes = body.length;
      R2.puts.push({ key: cmd.input.Key, type: cmd.input.ContentType, bytes, cache: cmd.input.CacheControl });
      return {};
    }
    if (cmd instanceof DeleteObjectCommand) { R2.deletes.push(cmd.input.Key); return {}; }
    return {};
  }
}
const s3Path = require.resolve('@aws-sdk/client-s3');
require.cache[s3Path] = { id: s3Path, filename: s3Path, loaded: true, exports: { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } };
Object.assign(process.env, { R2_ACCOUNT_ID: 'test', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_BUCKET_NAME: 'clips', R2_PUBLIC_URL: 'https://clips.example.test' });

const { bootServer } = require('../server-boot.js');
const { makeMedia, seedMatch, putFile, api } = require('./fixtures.js');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 600) : '')); }
}
function head(t) { console.log('\n=== ' + t + ' ==='); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms) { const end = Date.now() + (ms || 5000); while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(40); } return null; }
function get(port, url) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: url }, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers })); }).on('error', reject);
  });
}

const USER = { uid: 'u-fg-r2', email: 'op1@example.test', email_verified: true };

(async () => {
  const { port, mem } = await bootServer({ idTokens: { tok: USER }, users: { [USER.uid]: USER.email } });
  const media = makeMedia(path.join(os.tmpdir(), 'allsportslive-football-test-media'));
  const MEDIA_ROOT = path.join(__dirname, '..', '..', 'clips', 'football-media');
  const players = mem.collection('fgPlayers');
  let ids = null;
  try {
    head('AN UPLOAD GOES TO R2');
    const S = await seedMatch(port, 'tok', media);
    ids = S.ids;
    const A = S.ids.A, B = S.ids.B;
    const p10 = await players.findOne({ playerId: A['10'] });
    const key10 = `football/players/${A['10']}/video-v1.mp4`;
    const put10 = R2.puts.find((p) => p.key === key10);
    ok('the video is uploaded to R2 under the player’s id and version, as video/mp4, cached for good', !!put10 && put10.type === 'video/mp4' && put10.bytes === p10.video.bytes && /immutable/.test(put10.cache || ''), { put10, bytes: p10.video.bytes });
    ok('…with its poster', R2.puts.some((p) => p.key === `football/players/${A['10']}/poster-v1.jpg` && p.type === 'image/jpeg'));
    ok('the database holds the key and the link — never the video', p10.video.storage === 'r2' && p10.video.r2Key === key10 && p10.video.r2Url === 'https://clips.example.test/' + key10 && p10.video.file === null && !('data' in p10.video), p10.video);
    ok('…and the server’s own copy is removed', !!(await until(() => !fs.existsSync(path.join(MEDIA_ROOT, A['10'], 'video-v1.mp4')))));
    let g = await get(port, `/api/football/players/${A['10']}/video?v=1`);
    ok('the player’s video link sends the overlay to R2', g.status === 302 && g.headers.location === 'https://clips.example.test/' + key10, { status: g.status, loc: g.headers.location });
    g = await get(port, `/api/football/players/${A['10']}/poster?v=1`);
    ok('…and the poster’s link too', g.status === 302 && g.headers.location === `https://clips.example.test/football/players/${A['10']}/poster-v1.jpg`, { status: g.status, loc: g.headers.location });

    head('REPLACE AND REMOVE');
    let r = await putFile(port, `/api/football/players/${A['9']}/video`, media.clips[3], 'video/mp4', 'tok');
    ok('replace: the new version is uploaded', r.status === 200 && r.json.player.video.v === 2 && R2.puts.some((p) => p.key === `football/players/${A['9']}/video-v2.mp4`), r.json);
    ok('…only that player’s old files are deleted from R2', R2.deletes.includes(`football/players/${A['9']}/video-v1.mp4`) && R2.deletes.includes(`football/players/${A['9']}/poster-v1.jpg`) && !R2.deletes.some((k) => k.includes(A['10']) || k.includes(A['7'])), R2.deletes);
    r = await api(port, 'tok', 'DELETE', `/api/football/players/${A['7']}/video`);
    ok('remove: its files are deleted from R2', r.success && R2.deletes.includes(`football/players/${A['7']}/video-v1.mp4`) && R2.deletes.includes(`football/players/${A['7']}/poster-v1.jpg`), R2.deletes);

    head('R2 DOWN');
    R2.failPuts = 1;
    r = await putFile(port, `/api/football/players/${B['9']}/video`, media.clips[1], 'video/mp4', 'tok');
    const b9 = await players.findOne({ playerId: B['9'] });
    ok('the upload still succeeds; the video stays on the server and says why', r.status === 200 && b9.video.storage === 'server' && /R2 is down/.test(b9.video.r2Error || '') && fs.existsSync(b9.video.file), b9.video);
    g = await get(port, r.json.player.video.url);
    ok('…and plays from the server', g.status === 200 && /video\/mp4/.test(g.headers['content-type'] || ''), g.status);
    ok('…the earlier R2 copy of that player was deleted', R2.deletes.includes(`football/players/${B['9']}/video-v1.mp4`), R2.deletes);
  } catch (e) {
    fail++;
    console.log('  FAIL  the run stopped: ' + (e.stack || e));
  } finally {
    if (ids) for (const id of Object.values(ids.A).concat(Object.values(ids.B))) fs.rmSync(path.join(MEDIA_ROOT, id), { recursive: true, force: true });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
