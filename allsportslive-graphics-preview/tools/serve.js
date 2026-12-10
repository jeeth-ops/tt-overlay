// Serves this preview folder (and nothing else) on localhost so the gallery can
// run the live prototypes:  node allsportslive-graphics-preview/tools/serve.js [port]
// PREVIEW ONLY — it does not start, call or change the production server.
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json', '.md': 'text/plain; charset=utf-8' };
const port = Number(process.argv[2]) || 4719;
http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if(u === '/'){ res.writeHead(302, { Location: '/gallery/' }); return res.end(); }
  let f = path.join(ROOT, u.endsWith('/') ? u + 'index.html' : u);
  if(!f.startsWith(ROOT + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()){ res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`Graphics preview gallery: http://127.0.0.1:${port}/gallery/`));
