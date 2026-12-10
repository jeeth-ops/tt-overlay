// A TCP proxy between a browser and the server that can fail the way real
// phone networks fail:
//   switchNet()  — Wi-Fi ↔ mobile data / screen lock: every open connection
//                  goes silent for ever (no FIN, no RST: packets just vanish);
//                  new connections work at once.
//   drop(ms)     — a tunnel / weak signal: nothing moves either way (old and new
//                  connections), then everything that was held is delivered, in order.
//   kill()       — the line is cut hard: every connection is reset.
//   delay(ms)    — one-way extra latency on every chunk (both directions).
const net = require('net');
function proxy(targetPort){
  const conns = new Set();
  let dropUntil = 0, extra = 0;
  const server = net.createServer((c) => {
    const s = net.connect(targetPort, '127.0.0.1');
    const k = { c, s, dead: false, timers: new Set() };
    conns.add(k);
    const pipe = (from, to) => {
      const q = [];
      let timer = null;
      const flush = () => {
        timer = null;
        if(k.dead) { q.length = 0; return; }
        const now = Date.now();
        while(q.length && now >= Math.max(q[0].at, dropUntil)){ const b = q.shift().buf; if(!to.destroyed) to.write(b); }
        if(q.length){ timer = setTimeout(flush, Math.max(5, Math.max(q[0].at, dropUntil) - now)); }
      };
      from.on('data', (buf) => {
        if(k.dead) return;                       // a silent connection: swallowed
        q.push({ buf, at: Date.now() + extra });
        if(!timer) flush();
      });
      k.timers.add(() => { if(timer) clearTimeout(timer); q.length = 0; });
    };
    pipe(c, s); pipe(s, c);
    const end = () => { conns.delete(k); try{ c.destroy(); }catch(e){} try{ s.destroy(); }catch(e){} };
    c.on('error', end); s.on('error', end); c.on('close', end); s.on('close', end);
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res({
    port: server.address().port,
    open: () => [...conns].filter(k => !k.dead).length,
    switchNet(){ conns.forEach(k => { k.dead = true; k.timers.forEach(f => f()); }); },
    drop(ms){ dropUntil = Date.now() + ms; },
    kill(){ conns.forEach(k => { try{ k.c.resetAndDestroy ? k.c.resetAndDestroy() : k.c.destroy(); }catch(e){} }); },
    delay(ms){ extra = ms; },
    close(){ conns.forEach(k => { try{ k.c.destroy(); k.s.destroy(); }catch(e){} }); server.close(); }
  })));
}
module.exports = { proxy };
