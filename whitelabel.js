// 🏷️ White-label scorecards.
//
// Lets a client show the SAME scoring, scorecards and clips under their own
// name, logo and domain (e.g. https://scores.clientname.com). The normal site
// is untouched: nothing here runs unless the request's Host matches a client
// in clients.json (or a preview cookie is set on the main site, see below).
//
// What a client host can open: only the public scorecard pages and the public
// data/clip APIs they call. Admin, panels, overlays, the owner site root etc.
// all answer 404 there. The tournament page is pinned to the client's own
// tournament token, so they can't browse anyone else's tournaments.
//
// Config: clients.json  { "<slug>": { name, logo, domains: [...], tournamentToken, ... } }
// Logos: put the file in client-assets/ and use "/client-assets/<file>" as logo.

const fs = require('fs');
const path = require('path');

const MAIN_HOSTS = new Set(['allsportslivestreams.com', 'www.allsportslivestreams.com', 'localhost']);
const PREVIEW_COOKIE = 'wl_preview';

let clients = {};
let byHost = {};

function load() {
    try {
        const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'clients.json'), 'utf8'));
        clients = {};
        byHost = {};
        for (const [slug, c] of Object.entries(raw)) {
            if (slug.startsWith('_') || !c || typeof c !== 'object') continue;
            clients[slug] = Object.assign({ slug }, c);
            for (const d of (c.domains || [])) byHost[String(d).toLowerCase()] = clients[slug];
        }
    } catch (e) {
        console.log('⚠️ whitelabel: clients.json not loaded —', e.message);
        clients = {}; byHost = {};
    }
}
load();

function cleanHost(req) {
    return String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
}
function readCookie(req, name) {
    const m = String(req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
    return m ? decodeURIComponent(m[1]) : null;
}
function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

// Which client (if any) is this request for?
function clientFor(req) {
    const host = cleanHost(req);
    if (byHost[host]) return byHost[host];
    // Preview on the main site (before the client's domain is connected):
    // open /wl-preview/<slug> once; the browser then sees that client's branding.
    if (MAIN_HOSTS.has(host) || host.endsWith('.onrender.com')) {
        const slug = readCookie(req, PREVIEW_COOKIE);
        if (slug && clients[slug]) return clients[slug];
    }
    return null;
}

// Files the two scorecard pages load (everything else is refused on a client host).
const STATIC_OK = new Set([
    '/page-transitions.css', '/page-transitions.js', '/fluid-ui.css',
    '/highlight-options.js', '/cricket-select.js', '/asl-footer.js',
    '/tournament-art.js', '/clip-player.js', '/clip-media.js', '/clip-attribution.js',
    '/favicon.ico', '/robots.txt',
]);
const API_OK = [
    '/api/public/', '/api/clips/', '/api/highlights/', '/api/stats/',
    '/api/scorecard-viewers/', '/api/cricket/room-state',
];

// ── Hiding where clips/pictures are stored ─────────────────────────────────
// Clips live on a storage bucket (R2_PUBLIC_URL). On a client host nothing may
// point at it: every such link in an API answer is rewritten to /wl-media/…
// on the client's own domain, and the bytes are streamed through this server
// (with Range support so video seeking still works).
const { Readable } = require('stream');
function mediaBase() { return String(process.env.R2_PUBLIC_URL || '').replace(/\/+$/, ''); }

function rewriteMedia(value, base) {
    if (typeof value === 'string') return value.startsWith(base + '/') ? '/wl-media/' + value.slice(base.length + 1) : value;
    if (Array.isArray(value)) return value.map(v => rewriteMedia(v, base));
    if (value && typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value) && typeof value.toHexString !== 'function') {
        const out = {};
        for (const k of Object.keys(value)) out[k] = rewriteMedia(value[k], base);
        return out;
    }
    return value;
}

async function proxyMedia(req, res, url) {
    const ac = new AbortController();
    res.on('close', () => ac.abort());
    const headers = {};
    if (req.headers.range) headers.Range = req.headers.range;
    const r = await fetch(url, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers, signal: ac.signal });
    res.status(r.status);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
        const v = r.headers.get(h);
        if (v) res.set(h, v);
    }
    res.set('Cache-Control', 'public, max-age=600');
    if (!r.body || req.method === 'HEAD') return res.end();
    Readable.fromWeb(r.body).on('error', () => res.end()).pipe(res);
}

// The name is dropped into HTML text AND into JS strings of the page, so it is
// made safe for both: no quotes/backslashes/brackets/$ that could break either.
function safeName(n) {
    return String(n == null ? '' : n).replace(/['`]/g, '\u2019').replace(/[<>"\\$\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim();
}
function slugName(n) { return safeName(n).replace(/[^A-Za-z0-9]+/g, '') || 'Scorecard'; }

// Every "All Sports Live" (any spelling/case) in a page or script → the client's name.
// File names and storage keys (AllSportsLive_…, allsportslive-…) get the plain slug.
// "allsportslivestreams…" (the real web address / sign-in domain) is left alone.
function brandText(s, c) {
    const name = safeName(c.name) || 'Scorecard';
    const slug = slugName(c.name);
    const logo = c.logo || '/favicon.ico';
    return s
        .replace(/https:\/\/allsportslivestreams\.com\/?/g, '/')
        .replace(/allsportslive(?!streams)(?=[_-])/gi, () => slug)
        .replace(/all ?sports ?live(?!streams)/gi, m => (m === m.toUpperCase() ? name.toUpperCase() : name))
        .replace(/\/logo\.png/g, () => logo);
}

function brandHtml(html, c) {
    const name = safeName(c.name) || 'Scorecard';
    const logo = c.logo || '/favicon.ico';
    html = brandText(html, c)
        // the header logo is an inlined base64 image
        .replace(/(<div id="brandbar">[\s\S]*?<img[^>]*?src=")[^"]*(")/, (m, a, b) => a + esc(logo) + b);
    const cfg = { name, logo, tagline: safeName(c.tagline), accent: /^#[0-9a-f]{3,8}$/i.test(c.accent || '') ? c.accent : '' };
    const inject = '<script>window.__WL=' + JSON.stringify(cfg).replace(/</g, '\\u003c') + ';</script>'
        + '<style>.visit-btn{display:none!important}'
        + (cfg.accent ? ':root{--accent:' + cfg.accent + '}' : '') + '</style>'
        + '<link rel="icon" href="' + esc(logo) + '">';
    return html.replace(/<\/head>/i, inject + '</head>');
}

function sendBranded(res, file, c) {
    fs.readFile(path.join(__dirname, file), 'utf8', (err, html) => {
        if (err) return res.status(500).send('Page unavailable');
        res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.type('html').send(brandHtml(html, c));
    });
}

function footerJs(c) {
    const name = JSON.stringify(safeName(c.name));
    return '(function(){function r(){var l=document.querySelectorAll("[data-asl-footer]");for(var i=0;i<l.length;i++){'
        + 'l[i].style.cssText="text-align:center;padding:14px;font:500 12px system-ui,sans-serif;opacity:.65";'
        + 'l[i].textContent="\\u00a9 "+new Date().getFullYear()+" "+' + name + ';}}'
        + 'if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",r);else r();})();';
}

function middleware(req, res, next) {
    // preview switch on the main site: /wl-preview/<slug>  (and /wl-preview/off)
    const pv = req.path.match(/^\/wl-preview\/([a-z0-9_-]+)$/i);
    if (pv && !byHost[cleanHost(req)]) {
        const slug = pv[1];
        if (slug === 'off') { res.set('Set-Cookie', PREVIEW_COOKIE + '=; Path=/; Max-Age=0'); return res.redirect(302, '/'); }
        if (!clients[slug]) return res.status(404).send('Unknown client');
        res.set('Set-Cookie', PREVIEW_COOKIE + '=' + encodeURIComponent(slug) + '; Path=/; Max-Age=3600; SameSite=Lax');
        return res.redirect(302, '/');
    }

    // list for the panels' "Client Scorecard Link" (name + domain only; main site only)
    if (req.path === '/api/whitelabel/clients' && !byHost[cleanHost(req)]) {
        return res.json(Object.values(clients)
            .filter(x => x.domains && x.domains.length)
            .map(x => ({ slug: x.slug, name: x.name || x.slug, domain: String(x.domains[0]).toLowerCase() })));
    }

    const c = clientFor(req);
    if (!c) return next();

    const p = req.path;
    const token = c.tournamentToken;
    const base = mediaBase();

    // stored-file links never leave this server on a client host
    if (base) {
        const origJson = res.json.bind(res);
        res.json = (body) => origJson(rewriteMedia(body, base));
        const origRedirect = res.redirect.bind(res);
        res.redirect = function (a, b) {
            const url = typeof a === 'number' ? b : a;
            if (typeof url === 'string' && url.startsWith(base + '/')) {
                proxyMedia(req, res, url).catch(() => { if (!res.headersSent) res.status(502).end(); else res.end(); });
                return;
            }
            return origRedirect.apply(res, arguments);
        };
        if (p.startsWith('/wl-media/')) {
            const key = p.slice('/wl-media/'.length);
            if (!key || key.split('/').some(s => s === '..' || s === '')) return res.status(400).end();
            proxyMedia(req, res, base + '/' + key).catch(() => { if (!res.headersSent) res.status(502).end(); else res.end(); });
            return;
        }
    }

    if (p === '/' || p === '/index.html') {
        if (!token) return res.status(404).send('Not set up yet');
        return res.redirect(302, '/score/tournament/' + encodeURIComponent(token));
    }
    if (p === '/asl-footer.js') {
        res.type('js').set('Cache-Control', 'no-cache').send(footerJs(c));
        return;
    }
    if (p.startsWith('/score/tournament/')) {
        const parts = p.split('/').filter(Boolean);          // score, tournament, token, match?, id?
        if (parts[2] !== token) return res.status(404).send('Not found');
        if (parts[3] === 'match' && parts[4]) {
            const qs = new URLSearchParams({ token, match: parts[4], history: '1' });
            return res.redirect(302, '/cricket-scorecard?' + qs.toString());
        }
        return sendBranded(res, 'score-tournament.html', c);
    }
    if (p === '/cricket-scorecard') return sendBranded(res, 'cricket-scorecard.html', c);
    if (p === '/clip-player.js') {   // the video player has the site logo + name inside it
        return fs.readFile(path.join(__dirname, 'clip-player.js'), 'utf8', (err, js) => {
            if (err) return res.status(500).end();
            res.type('js').set('Cache-Control', 'no-cache').send(brandText(js, c));
        });
    }
    if (p.startsWith('/score/match/')) return next();       // redirects to /cricket-scorecard

    if (p.startsWith('/api/public/tournament/')) {
        const t = p.split('/')[4];
        if (t !== token) return res.status(404).json({ error: 'Not found' });
        return next();
    }
    if (p === '/api/public/tournaments') return res.json([]);
    if (API_OK.some(a => p.startsWith(a))) return next();
    if (p.startsWith('/socket.io/')) return next();
    if (p.startsWith('/client-assets/') || STATIC_OK.has(p)) return next();

    return res.status(404).send('Not found');
}

module.exports = { middleware, clientFor, reload: load };
