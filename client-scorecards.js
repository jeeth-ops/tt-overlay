/* 🏷️ CLIENT SCORECARDS — AllSportsLive's white-label cricket scorecards.

   A client (an organiser who hired AllSportsLive to score their tournament)
   gets a link to the SAME match, the SAME live score, the SAME deliveries and
   the SAME clips — dressed in their own name, logo and colours instead of
   AllSportsLive's — and, once their domain is connected, on their own address
   (scorecard.theirclub.com). Nothing is scored twice and nothing is copied:

     clients        one branding profile per client (name, logo, colours,
                    style, footer, sponsor, banner, SEO choice, on/off)
     clientLinks    one row per shared match: { code, clientId, matchId, … }
                    — a pointer to the match, never a copy of its scores
     clientDomains  one row per connected (sub)domain: its DNS / HTTPS
                    status as last checked for real (never "connected"
                    because somebody typed it)

   The page is cricket-scorecard.html itself, served with the client's
   branding put in on the server (title, preview tags, brand bar, footer,
   colours) and window.__CLIENT_SCORECARD__ telling it where its data comes
   from. Its addresses:

     /client/<client>/match/<code>    on allsportslivestreams.com (works at once)
     /c/<client>/m/<code>             the first version's form — still works
     https://<client domain>/match/<code>   once that domain is connected

   Its data comes from /api/public/client/<code>/match and …/balls — the same
   matchRecords document and ball log every other scorecard reads, with the
   account behind the match taken out (see publicMatchRecord in server.js).
   Clips are the existing /api/clips/* routes, unchanged.

   Who can manage clients: only a signed-in account (a verified Firebase ID
   token — not a uid typed into a URL) that is one of the authorized creator
   accounts. Each account sees and changes only its own clients, links and
   domains.

   On a client's own domain only the client scorecard and what it needs are
   answered (hostGuard): never the homepage, the panels, the admin portal or
   any other API.

   Custom domains: the client (or their domain administrator) adds ONE DNS
   record for a subdomain — CNAME <sub> → this service's onrender.com address
   (RENDER_EXTERNAL_HOSTNAME, which Render sets on every web service; or
   CLIENT_DOMAIN_CNAME_TARGET). The domain is also added to the service under
   Render → Custom Domains (by hand, or from the panel when RENDER_API_KEY is
   set). "Check status" then looks for real: what DNS answers for the name,
   and whether https://<domain>/.well-known/asl-client-domain/<token> reaches
   THIS app over a valid certificate. Only that last check marks it
   Connected — and only a Connected domain is ever put in a shared link.

   CLIENT_SCORECARDS_ENABLED=false (environment) turns the whole feature off:
   every route below then answers 404 and the domain guard steps aside. */
'use strict';

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const dnsp = require('dns').promises;

const MAX_IMAGE_BYTES = 700 * 1024;        // one logo / sponsor / banner, decoded
const IMAGE_KINDS = ['logo', 'sponsor', 'banner'];
const IMAGE_MIME = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const HOST_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const CODE_RE = /^[A-Za-z0-9]{6,32}$/;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,40}[a-z0-9])?$/;
const MATCH_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const DEFAULT_COLORS = { primary: '#22c55e', secondary: '#0f172a', accent: '' };
const STYLE_CHOICES = {
    background: ['theme', 'tint', 'deep'],      // the page's own wash · brand-tinted · deep brand
    logoPosition: ['left', 'center'],
    header: ['glass', 'solid', 'minimal']
};
const DEFAULT_STYLE = { background: 'theme', logoPosition: 'left', header: 'glass', preset: '' };
// Never a client's domain: the site's own addresses (a client on one of these
// would take the real website over) and hosting / storage addresses.
const RESERVED_HOSTS = new Set(['allsportslivestreams.com', 'www.allsportslivestreams.com', 'auth.allsportslivestreams.com', 'localhost']);
const RESERVED_SUFFIXES = ['.onrender.com', '.render.com', '.r2.dev', '.r2.cloudflarestorage.com', '.firebaseapp.com', '.web.app', '.localhost'];
// Two-part public suffixes, so "fgsn.co.in" is seen as a main domain (not a subdomain)
const MULTI_PART_TLDS = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'co.in', 'net.in', 'org.in', 'firm.in', 'gen.in', 'ind.in', 'edu.in', 'ac.in',
    'com.au', 'net.au', 'org.au', 'co.nz', 'org.nz', 'com.br', 'com.sg', 'com.my', 'co.za', 'com.pk', 'org.pk', 'com.bd', 'com.np', 'com.lk', 'co.jp', 'com.mx',
    'com.ar', 'com.tr', 'com.cn', 'com.hk', 'co.id', 'co.kr', 'co.th', 'com.ph', 'com.ng', 'co.ke', 'com.eg', 'com.sa', 'com.qa', 'com.kw', 'co.ae', 'com.om', 'com.bh']);
const DOMAIN_PENDING = ['dns_required', 'dns_pending', 'dns_verified', 'https_provisioning'];
const MAX_DOMAINS_PER_CLIENT = 3;
const DOMAIN_CHECK_GAP_MS = () => Number(process.env.CLIENT_DOMAIN_CHECK_GAP_MS) || 6000;
const PREVIEW_TTL_MS = 2 * 60 * 60 * 1000;

function enabled() {
    return String(process.env.CLIENT_SCORECARDS_ENABLED || '').toLowerCase() !== 'false';
}

// What the outside world is reached through. Tests swap these for stand-ins.
const hooks = {
    resolveCname: (h) => dnsp.resolveCname(h),
    resolve4: (h) => dnsp.resolve4(h),
    fetch: (url, opts) => fetch(url, opts)
};

/* ------------------------------ small helpers ------------------------------ */
const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max || 120);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// JSON that is safe inside a <script> element
const jsonForScript = (o) => JSON.stringify(o).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
function newCode(len) {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const bytes = crypto.randomBytes(len || 10);
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += abc[bytes[i] % abc.length];
    return out;
}
function slugify(s) {
    const out = String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 42).replace(/-+$/g, '');
    return out || 'client';
}
function cleanWebsite(v) {
    const s = str(v, 300);
    if (!s) return '';
    const withScheme = /^https?:\/\//i.test(s) ? s : `https://${s}`;
    try {
        const u = new URL(withScheme);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
        if (!HOST_RE.test(u.hostname.toLowerCase())) return null;
        return u.toString();
    } catch (e) { return null; }
}
function cleanHost(v) {
    let s = String(v || '').trim().toLowerCase();
    s = s.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/\.$/, '');
    return s;
}
function isMainDomain(host) {
    const parts = host.split('.');
    if (parts.length <= 2) return true;
    return parts.length === 3 && MULTI_PART_TLDS.has(parts.slice(-2).join('.'));
}
// Why a hostname cannot be a client's scorecard address, or '' when it can.
function hostProblem(host) {
    if (!host) return 'Type the address, like scorecard.clubname.com';
    if (/^\d+(\.\d+){3}$/.test(host)) return 'Use a name (like scorecard.clubname.com), not an IP address';
    if (!HOST_RE.test(host)) return `"${host}" is not a valid web address (example: scorecard.clubname.com)`;
    if (RESERVED_HOSTS.has(host)) return `${host} is the AllSportsLive website itself — use a separate subdomain for the client`;
    if (RESERVED_SUFFIXES.some(s => host.endsWith(s))) return `${host} is a hosting address, not the client's own domain`;
    if (isMainDomain(host)) return `${host} is a main domain — it usually runs the client's website and email. Use a subdomain of it instead, like scorecard.${host}`;
    if (host.split('.')[0] === 'www') return `www.… is usually the client's main website — use another name, like scorecard.${host.split('.').slice(1).join('.')}`;
    return '';
}
function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function contrastInk(hex) {
    const [r, g, b] = hexToRgb(hex).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return L > 0.4 ? '#06170c' : '#ffffff';
}
const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

/* ----------------------------- match status ----------------------------- */
const finished = (m) => !!(m && (m.winningTeam || m.matchResultText || m.abandoned || m.importSource));
function notStarted(m) {
    if (!m) return true;
    if (m.upcoming === true) return true;
    if (finished(m)) return false;
    const zero = (sc) => !sc || ((Number(sc.runs) || 0) === 0 && (Number(sc.wickets) || 0) === 0 && (!sc.overs || /^0(\.0)?$/.test(String(sc.overs))));
    return zero(m.scoreA) && zero(m.scoreB) && !((m.inningsArchive || []).length);
}
function scoreText(sc) {
    if (!sc) return '';
    const r = Number(sc.runs) || 0, w = Number(sc.wickets) || 0;
    const ov = sc.overs !== undefined && sc.overs !== null && sc.overs !== '' ? ` (${sc.overs} ov)` : '';
    return `${r}/${w}${ov}`;
}

function setup(o) {
    const { app, rootDir } = o;
    const D = o.deps; // getters, read at request time (server.js assigns them after Mongo connects)
    let clientsCol = null, linksCol = null, domainsCol = null, ctCol = null, ready = null;
    const previewSecret = process.env.CLIENT_PREVIEW_SECRET || crypto.randomBytes(32).toString('hex');

    function collections() {
        const db = D.db();
        if (!db) return null;
        if (!clientsCol) {
            clientsCol = db.collection('clients');
            linksCol = db.collection('clientLinks');
            domainsCol = db.collection('clientDomains');
            ctCol = db.collection('clientTournaments');
            ready = (async () => {
                try {
                    await clientsCol.createIndex({ clientId: 1 }, { unique: true });
                    await clientsCol.createIndex({ slug: 1 }, { unique: true });
                    await clientsCol.createIndex({ ownerUid: 1, updatedAt: -1 });
                    await linksCol.createIndex({ code: 1 }, { unique: true });
                    await linksCol.createIndex({ ownerUid: 1, matchId: 1 }, { unique: true });
                    await linksCol.createIndex({ clientId: 1, updatedAt: -1 });
                    await linksCol.createIndex({ ownerUid: 1, createdAt: -1 });
                    await domainsCol.createIndex({ hostname: 1 }, { unique: true });
                    await domainsCol.createIndex({ clientId: 1 });
                    await domainsCol.createIndex({ token: 1 }, { unique: true });
                    await ctCol.createIndex({ code: 1 }, { unique: true });
                    await ctCol.createIndex({ ownerUid: 1, leagueKey: 1 }, { unique: true });
                    await ctCol.createIndex({ clientId: 1, slug: 1 }, { unique: true });
                } catch (e) { console.log('Client scorecards index error:', e.message || e); }
                await migrateLegacyDomains().catch(e => console.log('Client domain migration error:', e.message || e));
                await refreshHosts();
            })();
        }
        return { clients: clientsCol, links: linksCol, domains: domainsCol, tournaments: ctCol };
    }

    // The first version kept a client's domains as plain names on the client
    // itself. Each becomes a domain record (status: still to be checked).
    async function migrateLegacyDomains() {
        const old = await clientsCol.find({ 'domains.0': { $exists: true } }).toArray();
        for (const c of old) {
            for (const h of (c.domains || [])) {
                const host = cleanHost(h);
                if (!host || await domainsCol.findOne({ hostname: host })) continue;
                const now = Date.now();
                await domainsCol.insertOne({ hostname: host, clientId: c.clientId, ownerUid: c.ownerUid, status: 'dns_required', detail: '', provider: '', token: newCode(24), createdAt: now, updatedAt: now });
            }
            await clientsCol.updateOne({ clientId: c.clientId }, { $unset: { domains: '' } });
        }
    }

    /* ---------------------------- client domains ---------------------------- */
    let hostMap = new Map(); // host -> clientId (every domain record: a domain is reachable while it is being set up)
    async function refreshHosts() {
        if (!domainsCol) return;
        try {
            const docs = await domainsCol.find({}, { projection: { hostname: 1, clientId: 1 } }).toArray();
            const archived = new Set((await clientsCol.find({ archived: true }, { projection: { clientId: 1 } }).toArray()).map(c => c.clientId));
            const next = new Map();
            docs.forEach(d => { if (!archived.has(d.clientId)) next.set(d.hostname, d.clientId); });
            hostMap = next;
        } catch (e) { console.log('Client domains load error:', e.message || e); }
    }
    setInterval(() => { if (domainsCol) refreshHosts(); }, 60000).unref();
    // load the domain list once Mongo is up (a client domain must be known on
    // the very first request) — on the next tick: server.js is still being
    // read when this runs
    setImmediate(() => { D.whenReady().then(() => { if (enabled()) collections(); }).catch(() => {}); });

    function hostOf(req) { return cleanHost(req.hostname || req.get('host') || ''); }
    function clientIdForHost(req) { return hostMap.get(hostOf(req)) || null; }

    // On a client's own domain the guard (below) answers first — before any
    // route of this module or of server.js.
    app.use((req, res, next) => hostGuard(req, res, next));

    function cnameTarget() {
        const t = cleanHost(process.env.CLIENT_DOMAIN_CNAME_TARGET || process.env.RENDER_EXTERNAL_HOSTNAME || '');
        return t && HOST_RE.test(t) ? t : '';
    }
    function renderApi() {
        const key = process.env.RENDER_API_KEY, sid = process.env.RENDER_SERVICE_ID;
        if (!key || !sid) return null;
        return { key, sid, base: String(process.env.RENDER_API_BASE || 'https://api.render.com/v1').replace(/\/+$/, '') };
    }

    /* --------------------------------- auth --------------------------------- */
    async function requireCreator(req, res, next) {
        if (!enabled()) return res.status(404).json({ success: false, error: 'Not found' });
        const decoded = await D.verifyIdTokenFull(D.extractIdToken(req));
        if (!decoded || !decoded.uid) return res.status(401).json({ success: false, error: 'Sign in again — your login could not be checked' });
        if (!D.isAuthorizedCreatorEmail(decoded.email)) return res.status(403).json({ success: false, error: 'Access Denied: this account cannot manage client scorecards' });
        await D.whenReady();
        if (!collections()) return res.status(503).json({ success: false, error: 'The database is not available right now — try again in a minute' });
        await ready;
        req.csUid = decoded.uid;
        req.csEmail = decoded.email;
        next();
    }
    const safely = (label, fn) => async (req, res) => {
        try { await fn(req, res); }
        catch (err) {
            console.log(`${label} error:`, err);
            if (!res.headersSent) res.status(500).json({ success: false, error: 'Something went wrong on the server — nothing was changed. Try again.' });
        }
    };

    /* ------------------------------ shaping ------------------------------ */
    function imageUrl(client, kind) {
        const img = client.images && client.images[kind];
        return img && img.data ? `/api/public/client-image/${encodeURIComponent(client.clientId)}/${kind}?v=${img.v || 1}` : '';
    }
    function styleOf(c) {
        const s = { ...DEFAULT_STYLE, ...((c && c.style) || {}) };
        Object.keys(STYLE_CHOICES).forEach(k => { if (!STYLE_CHOICES[k].includes(s[k])) s[k] = DEFAULT_STYLE[k]; });
        return s;
    }
    function clientSummary(c) {
        return {
            clientId: c.clientId, slug: c.slug, name: c.name, displayName: c.displayName, shortName: c.shortName || '',
            description: c.description || '', active: c.active !== false,
            colors: { ...DEFAULT_COLORS, ...(c.colors || {}) }, style: styleOf(c), seo: { indexable: !!(c.seo && c.seo.indexable) },
            website: c.website || '', contact: c.contact || '', tournamentName: c.tournamentName || '',
            headerText: c.headerText || '', footerText: c.footerText || '',
            logoUrl: imageUrl(c, 'logo'), sponsorUrl: imageUrl(c, 'sponsor'), bannerUrl: imageUrl(c, 'banner'),
            createdAt: c.createdAt, updatedAt: c.updatedAt
        };
    }
    function domainSummary(d) {
        return {
            hostname: d.hostname, status: d.status || 'dns_required', detail: d.detail || '', provider: d.provider || '',
            dns: d.dns || null, https: d.https || null, render: d.render || null,
            lastCheckedAt: d.lastCheckedAt || null, connectedAt: d.connectedAt || null, createdAt: d.createdAt, updatedAt: d.updatedAt
        };
    }
    // the client's address once a domain is truly connected (oldest connected first), or ''
    function primaryHost(domains) {
        const ok = (domains || []).filter(d => d.status === 'connected').sort((a, b) => (a.connectedAt || a.createdAt || 0) - (b.connectedAt || b.createdAt || 0));
        return ok.length ? ok[0].hostname : '';
    }
    function linkUrls(link, client, domains) {
        const p = `/client/${client.slug}/match/${link.code}`;
        const host = primaryHost(domains);
        return {
            path: p,
            legacyPath: `/c/${client.slug}/m/${link.code}`,
            primary: host ? `https://${host}/match/${link.code}` : '',
            domains: (domains || []).map(d => ({ hostname: d.hostname, status: d.status, url: `https://${d.hostname}/match/${link.code}` }))
        };
    }
    function linkSummary(link, client, domains, info) {
        return {
            code: link.code, clientId: link.clientId, matchId: link.matchId, leagueKey: link.leagueKey, roomId: link.roomId || null,
            label: link.label || '', enabled: link.enabled !== false, createdAt: link.createdAt, updatedAt: link.updatedAt,
            client: client ? clientSummary(client) : null,
            urls: client ? linkUrls(link, client, domains) : null,
            match: info || null
        };
    }
    async function domainsOf(clientId) {
        return domainsCol.find({ clientId }).toArray();
    }

    // What the panel shows about each match: teams, tournament, date, status,
    // score — read from the same records the scorecards read. Never the logos
    // (they can be large); never anything that is not already on a scorecard.
    async function matchInfoFor(ownerUid, ids) {
        const out = new Map();
        const col = D.matchRecords();
        const matchIds = [...new Set((ids || []).filter(Boolean))];
        if (!col || !matchIds.length) return out;
        const fields = ['matchId', 'leagueKey', 'roomId', 'teamA.name', 'teamA.short', 'teamA.color', 'teamB.name', 'teamB.short', 'teamB.color',
            'matchDate', 'scheduledDate', 'savedAt', 'upcoming', 'winningTeam', 'matchResultText', 'resultText', 'abandoned', 'importSource.kind',
            'scoreA', 'scoreB', 'inningsArchive.no', 'matchTitle', 'matchNo', 'venue', 'format', 'tournamentName'];
        const projection = Object.fromEntries(fields.map(f => [f, 1]));
        const rows = await col.find({ ownerUid, matchId: { $in: matchIds } }, { projection }).toArray();
        const leagues = D.leagues() ? await D.leagues().find({ ownerUid }, { projection: { leagueKey: 1, displayName: 1, liveMatches: 1 } }).toArray() : [];
        const names = new Map(leagues.map(l => [l.leagueKey, l.displayName || l.leagueKey]));
        const live = new Map();
        leagues.forEach(l => (l.liveMatches || []).forEach(lm => { if (lm && lm.matchId) live.set(lm.matchId, lm.roomId || null); }));
        const single = D.SINGLE_MATCHES_LEAGUE_KEY();
        const byId = new Map();
        rows.forEach(r => { const prev = byId.get(r.matchId); if (!prev || (prev.leagueKey === single && r.leagueKey !== single)) byId.set(r.matchId, r); });
        matchIds.forEach(id => {
            const r = byId.get(id);
            const isLive = live.has(id);
            const info = { matchId: id, found: !!r, live: isLive };
            if (r) {
                const tn = (t, k) => String((t && (t.name || t.short)) || `Team ${k}`);
                info.teamA = tn(r.teamA, 'A'); info.teamB = tn(r.teamB, 'B');
                info.shortA = String((r.teamA && (r.teamA.short || r.teamA.name)) || 'A'); info.shortB = String((r.teamB && (r.teamB.short || r.teamB.name)) || 'B');
                info.colorA = (r.teamA && COLOR_RE.test(r.teamA.color || '') && r.teamA.color) || ''; info.colorB = (r.teamB && COLOR_RE.test(r.teamB.color || '') && r.teamB.color) || '';
                info.tournament = r.leagueKey === single ? '' : (names.get(r.leagueKey) || r.tournamentName || r.leagueKey || '');
                info.leagueKey = r.leagueKey;
                info.date = (/^\d{4}-\d{2}-\d{2}/.test(r.scheduledDate || '') && r.scheduledDate.slice(0, 10)) || (/^\d{4}-\d{2}-\d{2}/.test(r.matchDate || '') && r.matchDate.slice(0, 10)) || (r.savedAt ? String(r.savedAt).slice(0, 10) : '');
                info.title = str(r.matchTitle, 80); info.matchNo = r.matchNo || null; info.venue = str(r.venue, 80); info.format = str(r.format, 20);
                info.scoreA = scoreText(r.scoreA); info.scoreB = scoreText(r.scoreB);
                info.result = str(r.matchResultText || r.resultText || (r.abandoned ? 'Abandoned' : ''), 120);
                info.status = finished(r) ? 'completed' : isLive ? 'live' : notStarted(r) ? 'upcoming' : 'in_progress';
            } else {
                info.status = isLive ? 'live' : 'upcoming';
            }
            out.set(id, info);
        });
        return out;
    }

    // Reads and checks a create/update body. Returns { set, unset, error }.
    async function readClientBody(body, existing) {
        const b = body || {};
        const set = {}, unset = {};
        const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
        if (!existing || has('name')) {
            const name = str(b.name, 80);
            if (!name) return { error: 'The client / organisation name is required' };
            set.name = name;
        }
        if (!existing || has('displayName')) set.displayName = str(b.displayName, 80) || set.name || (existing && existing.name);
        if (has('shortName')) set.shortName = str(b.shortName, 20);
        if (has('description')) set.description = str(b.description, 300);
        ['contact', 'tournamentName', 'headerText', 'footerText'].forEach(k => {
            if (has(k)) set[k] = str(b[k], k === 'footerText' || k === 'headerText' ? 200 : 120);
        });
        if (has('website')) {
            const w = cleanWebsite(b.website);
            if (w === null) return { error: 'The website must be a normal web address, like https://example.com' };
            set.website = w;
        }
        if (has('colors') && b.colors && typeof b.colors === 'object') {
            const colors = { ...DEFAULT_COLORS, ...((existing && existing.colors) || {}) };
            for (const k of ['primary', 'secondary', 'accent']) {
                if (!Object.prototype.hasOwnProperty.call(b.colors, k)) continue;
                const v = String(b.colors[k] || '').trim();
                if (v && !COLOR_RE.test(v)) return { error: `The ${k} colour must look like #1a2b3c` };
                colors[k] = v || (k === 'accent' ? '' : DEFAULT_COLORS[k]);
            }
            set.colors = colors;
        } else if (!existing) set.colors = { ...DEFAULT_COLORS };
        if (has('style') && b.style && typeof b.style === 'object') {
            const style = styleOf(existing);
            for (const k of Object.keys(STYLE_CHOICES)) {
                if (b.style[k] === undefined) continue;
                if (!STYLE_CHOICES[k].includes(b.style[k])) return { error: `Unknown ${k} choice` };
                style[k] = b.style[k];
            }
            if (b.style.preset !== undefined) style.preset = str(b.style.preset, 30);
            set.style = style;
        }
        if (has('seo') && b.seo && typeof b.seo === 'object') set.seo = { indexable: b.seo.indexable === true };
        if (has('slug') && b.slug) {
            const s = slugify(b.slug);
            if (!SLUG_RE.test(s)) return { error: 'The link name may use letters, numbers and dashes' };
            const taken = await clientsCol.findOne({ slug: s, ...(existing ? { clientId: { $ne: existing.clientId } } : {}) }, { projection: { _id: 1 } });
            if (taken) return { error: `The link name "${s}" is taken — pick another` };
            set.slug = s;
        }
        if (b.images && typeof b.images === 'object') {
            for (const kind of IMAGE_KINDS) {
                if (!Object.prototype.hasOwnProperty.call(b.images, kind)) continue;
                const v = b.images[kind];
                if (v === null || v === '') { unset[`images.${kind}`] = ''; continue; }
                const m = IMAGE_MIME.exec(String(v));
                if (!m) return { error: `The ${kind} must be a PNG, JPG, WebP or GIF picture` };
                const data = m[2].replace(/\s+/g, '');
                const bytes = Buffer.from(data, 'base64').length;
                if (!bytes) return { error: `The ${kind} picture is empty` };
                if (bytes > MAX_IMAGE_BYTES) return { error: `The ${kind} picture is too large (max ${Math.round(MAX_IMAGE_BYTES / 1024)} KB) — use a smaller one` };
                const prevV = (existing && existing.images && existing.images[kind] && existing.images[kind].v) || 0;
                set[`images.${kind}`] = { mime: m[1], data, bytes, v: prevV + 1 };
            }
        }
        return { set, unset };
    }

    async function uniqueSlug(base) {
        let s = slugify(base), n = 1;
        while (await clientsCol.findOne({ slug: s }, { projection: { _id: 1 } })) { n++; s = `${slugify(base).slice(0, 38)}-${n}`; }
        return s;
    }
    async function ownClient(req, clientId) {
        return clientsCol.findOne({ clientId: String(clientId || ''), ownerUid: req.csUid, archived: { $ne: true } });
    }

    /* =========================== management API =========================== */
    const json = express.json({ limit: '4mb' });

    // The dashboard's summary cards — every number counted from the records.
    app.get('/api/client-scorecards/overview', requireCreator, safely('Client overview', async (req, res) => {
        const clients = await clientsCol.find({ ownerUid: req.csUid, archived: { $ne: true } }, { projection: { clientId: 1, active: 1, displayName: 1, name: 1, slug: 1 } }).toArray();
        const byId = new Map(clients.map(c => [c.clientId, c]));
        const links = (await linksCol.find({ ownerUid: req.csUid }).toArray()).filter(l => byId.has(l.clientId));
        const domains = (await domainsCol.find({ ownerUid: req.csUid }).toArray()).filter(d => byId.has(d.clientId));
        const tours = (await ctCol.find({ ownerUid: req.csUid }).toArray()).filter(t => byId.has(t.clientId));
        const recent = links.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 6);
        const domainsByClient = new Map();
        domains.forEach(d => { if (!domainsByClient.has(d.clientId)) domainsByClient.set(d.clientId, []); domainsByClient.get(d.clientId).push(d); });
        const info = await matchInfoFor(req.csUid, recent.map(l => l.matchId));
        res.json({
            success: true,
            totals: {
                clients: clients.length,
                activeClients: clients.filter(c => c.active !== false).length,
                activeScorecards: links.filter(l => l.enabled !== false && (byId.get(l.clientId) || {}).active !== false).length,
                clientMatches: links.length,
                connectedDomains: domains.filter(d => d.status === 'connected').length,
                pendingDomains: domains.filter(d => DOMAIN_PENDING.includes(d.status || 'dns_required')).length,
                problemDomains: domains.filter(d => d.status === 'config_error' || d.status === 'failed').length,
                tournaments: tours.length,
                publishedTournaments: tours.filter(t => t.published !== false && (byId.get(t.clientId) || {}).active !== false).length
            },
            recentLinks: recent.map(l => linkSummary(l, byId.get(l.clientId), domainsByClient.get(l.clientId), info.get(l.matchId)))
        });
    }));

    app.get('/api/clients', requireCreator, safely('Client list', async (req, res) => {
        const docs = await clientsCol.find({ ownerUid: req.csUid, archived: { $ne: true } }).sort({ updatedAt: -1 }).limit(1000).toArray();
        const ids = docs.map(c => c.clientId);
        const links = await linksCol.find({ ownerUid: req.csUid, clientId: { $in: ids } }, { projection: { clientId: 1, enabled: 1, updatedAt: 1, createdAt: 1, code: 1 } }).toArray();
        const domains = await domainsCol.find({ ownerUid: req.csUid, clientId: { $in: ids } }).toArray();
        const tourList = await ctCol.find({ ownerUid: req.csUid, clientId: { $in: ids } }, { projection: { clientId: 1, updatedAt: 1 } }).toArray();
        const out = docs.map(c => {
            const mine = links.filter(l => l.clientId === c.clientId);
            const doms = domains.filter(d => d.clientId === c.clientId);
            const tcount = tourList.filter(t => t.clientId === c.clientId).length;
            const last = Math.max(c.updatedAt || 0, ...mine.map(l => l.updatedAt || l.createdAt || 0), ...tourList.filter(t => t.clientId === c.clientId).map(t => t.updatedAt || 0));
            return {
                ...clientSummary(c),
                stats: { matches: mine.length, active: c.active === false ? 0 : mine.filter(l => l.enabled !== false).length, tournaments: tcount, lastActivityAt: last },
                domains: doms.map(domainSummary),
                primaryHost: primaryHost(doms)
            };
        });
        res.json({ success: true, clients: out });
    }));

    app.post('/api/clients', json, requireCreator, safely('Client create', async (req, res) => {
        const r = await readClientBody(req.body, null);
        if (r.error) return res.status(400).json({ success: false, error: r.error });
        const now = Date.now();
        const doc = {
            clientId: newCode(12), ownerUid: req.csUid, active: true,
            slug: r.set.slug || await uniqueSlug(r.set.shortName || r.set.displayName || r.set.name),
            shortName: '', description: '', website: '', contact: '', tournamentName: '', headerText: '', footerText: '',
            style: { ...DEFAULT_STYLE }, seo: { indexable: false }, images: {},
            createdAt: now, updatedAt: now
        };
        Object.keys(r.set).forEach(k => {
            if (k.startsWith('images.')) doc.images[k.slice(7)] = r.set[k];
            else doc[k] = r.set[k];
        });
        await clientsCol.insertOne(doc);
        res.json({ success: true, client: clientSummary(doc) });
    }));

    // One client with everything the profile shows: its links (with each
    // match's teams, date and status) and its domains.
    app.get('/api/clients/:clientId', requireCreator, safely('Client read', async (req, res) => {
        const c = await ownClient(req, req.params.clientId);
        if (!c) return res.status(404).json({ success: false, error: 'Client not found' });
        const links = await linksCol.find({ ownerUid: req.csUid, clientId: c.clientId }).sort({ updatedAt: -1 }).limit(1000).toArray();
        const domains = await domainsOf(c.clientId);
        const info = await matchInfoFor(req.csUid, links.map(l => l.matchId));
        res.json({
            success: true,
            client: { ...clientSummary(c), primaryHost: primaryHost(domains) },
            links: links.map(l => linkSummary(l, c, domains, info.get(l.matchId))),
            domains: domains.map(domainSummary)
        });
    }));

    app.put('/api/clients/:clientId', json, requireCreator, safely('Client update', async (req, res) => {
        const existing = await ownClient(req, req.params.clientId);
        if (!existing) return res.status(404).json({ success: false, error: 'Client not found' });
        const r = await readClientBody(req.body, existing);
        if (r.error) return res.status(400).json({ success: false, error: r.error });
        if (r.set.slug && r.set.slug !== existing.slug) r.set.previousSlugs = [...(existing.previousSlugs || []), existing.slug].slice(-20);
        const update = { $set: { ...r.set, updatedAt: Date.now() } };
        if (Object.keys(r.unset).length) update.$unset = r.unset;
        await clientsCol.updateOne({ clientId: existing.clientId }, update);
        const doc = await clientsCol.findOne({ clientId: existing.clientId });
        res.json({ success: true, client: clientSummary(doc) });
    }));

    // Every scorecard of a client on / off at once (its links keep their own
    // on/off; switching the client back on brings back exactly those).
    app.post('/api/clients/:clientId/status', json, requireCreator, safely('Client status', async (req, res) => {
        const existing = await ownClient(req, req.params.clientId);
        if (!existing) return res.status(404).json({ success: false, error: 'Client not found' });
        const active = !(req.body && req.body.active === false);
        await clientsCol.updateOne({ clientId: existing.clientId }, { $set: { active, updatedAt: Date.now() } });
        res.json({ success: true, client: clientSummary({ ...existing, active }) });
    }));

    // Removing a client keeps its record (archived) and switches its links
    // off, so a link already shared shows "not available" instead of
    // somebody else's branding; its domains are released.
    app.delete('/api/clients/:clientId', requireCreator, safely('Client delete', async (req, res) => {
        const existing = await ownClient(req, req.params.clientId);
        if (!existing) return res.status(404).json({ success: false, error: 'Client not found' });
        const doms = await domainsOf(existing.clientId);
        await clientsCol.updateOne({ clientId: existing.clientId }, { $set: { archived: true, archivedAt: Date.now(), formerDomains: doms.map(d => d.hostname) } });
        await linksCol.updateMany({ clientId: existing.clientId }, { $set: { enabled: false, updatedAt: Date.now() } });
        await domainsCol.deleteMany({ clientId: existing.clientId });
        await ctCol.deleteMany({ clientId: existing.clientId });
        await refreshHosts();
        res.json({ success: true });
    }));

    // The account's matches to pick from (newest first), each with the client
    // it already belongs to, if any.
    app.get('/api/client-scorecards/matches', requireCreator, safely('Client match list', async (req, res) => {
        const col = D.matchRecords();
        if (!col) return res.json({ success: true, matches: [] });
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 300, 1), 1000);
        const rows = await col.find({ ownerUid: req.csUid }, { projection: { matchId: 1, savedAt: 1 } }).sort({ savedAt: -1 }).limit(limit * 2).toArray();
        const ids = [...new Set(rows.map(r => r.matchId).filter(id => id && MATCH_ID_RE.test(id)))].slice(0, limit);
        const info = await matchInfoFor(req.csUid, ids);
        const links = await linksCol.find({ ownerUid: req.csUid, matchId: { $in: ids } }).toArray();
        const clientIds = [...new Set(links.map(l => l.clientId))];
        const clients = new Map((await clientsCol.find({ clientId: { $in: clientIds }, archived: { $ne: true } }, { projection: { clientId: 1, displayName: 1, name: 1 } }).toArray()).map(c => [c.clientId, c]));
        const q = str(req.query.q, 80).toLowerCase();
        let list = ids.map(id => {
            const m = info.get(id) || { matchId: id };
            const l = links.find(x => x.matchId === id);
            const c = l && clients.get(l.clientId);
            return { ...m, link: c ? { code: l.code, clientId: c.clientId, clientName: c.displayName || c.name, enabled: l.enabled !== false } : null };
        }).filter(m => m.found);
        if (q) list = list.filter(m => [m.teamA, m.teamB, m.shortA, m.shortB, m.tournament, m.title, m.venue, m.date].join(' ').toLowerCase().includes(q));
        res.json({ success: true, matches: list });
    }));

    // The client link of one match (?matchId=), or every link of one client (?clientId=).
    app.get('/api/client-links', requireCreator, safely('Client link read', async (req, res) => {
        if (req.query.matchId) {
            const link = await linksCol.findOne({ ownerUid: req.csUid, matchId: str(req.query.matchId, 100) });
            if (!link) return res.json({ success: true, link: null });
            const client = await clientsCol.findOne({ clientId: link.clientId });
            const info = await matchInfoFor(req.csUid, [link.matchId]);
            return res.json({ success: true, link: linkSummary(link, client, await domainsOf(link.clientId), info.get(link.matchId)) });
        }
        if (req.query.clientId) {
            const client = await ownClient(req, req.query.clientId);
            if (!client) return res.status(404).json({ success: false, error: 'Client not found' });
            const links = await linksCol.find({ ownerUid: req.csUid, clientId: client.clientId }).sort({ updatedAt: -1 }).limit(1000).toArray();
            const doms = await domainsOf(client.clientId);
            const info = await matchInfoFor(req.csUid, links.map(l => l.matchId));
            return res.json({ success: true, links: links.map(l => linkSummary(l, client, doms, info.get(l.matchId))) });
        }
        res.status(400).json({ success: false, error: 'matchId or clientId required' });
    }));

    // Puts one match under a client. A match belongs to one client at a time;
    // moving it to a different client gives it a NEW code — a link shared for
    // the first client must never start showing the second client's branding.
    // Returns { link, outcome: 'created' | 'kept' | 'moved' | 'conflict' }.
    async function assignMatch(uid, client, m, allowMove) {
        const matchId = str(m.matchId, 100);
        if (!matchId || !MATCH_ID_RE.test(matchId)) return { error: 'This match has no id yet — set the match up first' };
        const leagueKey = m.leagueKey ? str(m.leagueKey, 120).toLowerCase() : D.leagueKeyFor(str(m.leagueName, 120) || D.SINGLE_MATCHES_LEAGUE_KEY());
        const roomId = D.safeMatchId(str(m.roomId, 100)) || null;
        const label = str(m.label, 120);
        const now = Date.now();
        // a match of a tournament that belongs to a client is that client's:
        // giving it to another client would show two brandings for one match
        const rec = D.matchRecords() ? await D.matchRecords().findOne({ ownerUid: uid, matchId }, { projection: { leagueKey: 1 } }) : null;
        const homeKey = (rec && rec.leagueKey) || leagueKey;
        const owningTournament = await ctCol.findOne({ ownerUid: uid, leagueKey: homeKey });
        if (owningTournament && owningTournament.clientId !== client.clientId) {
            const other = await clientsCol.findOne({ clientId: owningTournament.clientId, archived: { $ne: true } }, { projection: { displayName: 1, name: 1 } });
            if (other) return { error: `This match is part of a tournament that belongs to ${other.displayName || other.name} — give the whole tournament to this client instead (Tournament Pages)`, code: 'TOURNAMENT_CLIENT' };
        }
        const existing = await linksCol.findOne({ ownerUid: uid, matchId });
        if (existing) {
            const set = { leagueKey, updatedAt: now };
            if (roomId) set.roomId = roomId;
            if (label) set.label = label;
            let outcome = 'kept';
            if (existing.clientId !== client.clientId) {
                const other = await clientsCol.findOne({ clientId: existing.clientId, archived: { $ne: true } }, { projection: { _id: 1 } });
                if (other && !allowMove) return { outcome: 'conflict', link: existing };
                set.clientId = client.clientId; set.code = newCode(10); set.enabled = true;
                set.previousCodes = [...(existing.previousCodes || []), existing.code].slice(-20);
                outcome = 'moved';
            }
            await linksCol.updateOne({ _id: existing._id }, { $set: set });
            return { outcome, link: await linksCol.findOne({ _id: existing._id }) };
        }
        const doc = { code: newCode(10), ownerUid: uid, clientId: client.clientId, matchId, leagueKey, roomId, label, enabled: true, createdAt: now, updatedAt: now };
        await linksCol.insertOne(doc);
        return { outcome: 'created', link: await linksCol.findOne({ ownerUid: uid, matchId }) };
    }

    app.post('/api/client-links', json, requireCreator, safely('Client link save', async (req, res) => {
        const b = req.body || {};
        const client = await ownClient(req, b.clientId);
        if (!client) return res.status(404).json({ success: false, error: 'Pick a client first' });
        // a single link from the panel moves the match when asked to (the panel asks first)
        const r = await assignMatch(req.csUid, client, b, b.move !== false);
        if (r.error) return res.status(r.code === 'TOURNAMENT_CLIENT' ? 409 : 400).json({ success: false, code: r.code, error: r.error });
        if (r.outcome === 'conflict') return res.status(409).json({ success: false, code: 'OTHER_CLIENT', error: 'This match already belongs to another client' });
        const info = await matchInfoFor(req.csUid, [r.link.matchId]);
        res.json({ success: true, outcome: r.outcome, link: linkSummary(r.link, client, await domainsOf(client.clientId), info.get(r.link.matchId)) });
    }));

    // Several matches at once (the wizard / Manage Matches). A match that
    // already belongs to another client is left there unless move is true.
    app.post('/api/client-links/bulk', json, requireCreator, safely('Client link bulk', async (req, res) => {
        const b = req.body || {};
        const client = await ownClient(req, b.clientId);
        if (!client) return res.status(404).json({ success: false, error: 'Pick a client first' });
        const list = Array.isArray(b.matches) ? b.matches.slice(0, 200) : [];
        if (!list.length) return res.status(400).json({ success: false, error: 'Pick at least one match' });
        const out = { created: [], kept: [], moved: [], conflicts: [], errors: [] };
        for (const m of list) {
            const r = await assignMatch(req.csUid, client, m || {}, b.move === true);
            if (r.error) { out.errors.push({ matchId: m && m.matchId, error: r.error }); continue; }
            if (r.outcome === 'conflict') {
                const other = await clientsCol.findOne({ clientId: r.link.clientId }, { projection: { displayName: 1, name: 1 } });
                out.conflicts.push({ matchId: r.link.matchId, clientName: other ? (other.displayName || other.name) : '' });
                continue;
            }
            out[r.outcome].push(r.link.matchId);
        }
        const links = await linksCol.find({ ownerUid: req.csUid, clientId: client.clientId }).sort({ updatedAt: -1 }).limit(1000).toArray();
        const doms = await domainsOf(client.clientId);
        const info = await matchInfoFor(req.csUid, links.map(l => l.matchId));
        res.json({ success: true, result: out, links: links.map(l => linkSummary(l, client, doms, info.get(l.matchId))) });
    }));

    async function ownLink(req) {
        const code = String(req.params.code || '');
        if (!CODE_RE.test(code)) return null;
        return linksCol.findOne({ code, ownerUid: req.csUid });
    }
    // on/off, plus the match's live room / label as the panel knows them now
    app.post('/api/client-links/:code', json, requireCreator, safely('Client link change', async (req, res) => {
        const link = await ownLink(req);
        if (!link) return res.status(404).json({ success: false, error: 'Link not found' });
        const b = req.body || {}, set = { updatedAt: Date.now() };
        if (typeof b.enabled === 'boolean') set.enabled = b.enabled;
        if (b.roomId) set.roomId = D.safeMatchId(str(b.roomId, 100)) || link.roomId || null;
        if (b.label) set.label = str(b.label, 120);
        if (b.regenerate === true) { set.code = newCode(10); set.previousCodes = [...(link.previousCodes || []), link.code].slice(-20); }
        await linksCol.updateOne({ _id: link._id }, { $set: set });
        const fresh = await linksCol.findOne({ _id: link._id });
        const client = await clientsCol.findOne({ clientId: fresh.clientId });
        const info = await matchInfoFor(req.csUid, [fresh.matchId]);
        res.json({ success: true, link: linkSummary(fresh, client, await domainsOf(fresh.clientId), info.get(fresh.matchId)) });
    }));
    // Takes the client off the match. Only the pointer goes — the match, its
    // tournament, scores and clips are not touched.
    app.delete('/api/client-links/:code', requireCreator, safely('Client link remove', async (req, res) => {
        const link = await ownLink(req);
        if (!link) return res.status(404).json({ success: false, error: 'Link not found' });
        await linksCol.deleteOne({ _id: link._id });
        res.json({ success: true });
    }));

    /* ============================ tournament pages ============================ */
    // A client's page for one of the account's EXISTING tournaments: a
    // pointer (clientTournaments) plus how the client wants it to look — the
    // tournament, its matches, points table and statistics are the very same
    // records the AllSportsLive tournament page reads; nothing is copied, and
    // nothing here changes the tournament itself.
    const T_IMAGE_KINDS = ['logo', 'cover', 'sponsor', 'sponsorBanner'];
    const T_IMAGE_MAX = { logo: 700 * 1024, cover: 900 * 1024, sponsor: 700 * 1024, sponsorBanner: 900 * 1024 };
    const leagueOf = (ownerUid, leagueKey) => D.leagues() ? D.leagues().findOne({ ownerUid, leagueKey }) : null;
    const isCricketLeague = (l) => !l.sport || /cricket/i.test(String(l.sport));
    function tImageUrl(ct, kind) {
        const img = ct.images && ct.images[kind];
        return img && img.data ? `/api/public/client-tournament-image/${encodeURIComponent(ct.code)}/${kind}?v=${img.v || 1}` : '';
    }
    async function uniqueTSlug(clientId, base, exceptCode) {
        let sl = slugify(base), n = 1;
        while (await ctCol.findOne({ clientId, slug: sl, ...(exceptCode ? { code: { $ne: exceptCode } } : {}) }, { projection: { _id: 1 } })) { n++; sl = `${slugify(base).slice(0, 38)}-${n}`; }
        return sl;
    }
    // Played / live / completed / upcoming of one tournament, from its records.
    async function tournamentStats(ownerUid, leagueKey, league, hidden) {
        const col = D.matchRecords();
        const hide = new Set(hidden || []);
        const rows = (col ? await col.find({ ownerUid, leagueKey }, { projection: { matchId: 1, roomId: 1, upcoming: 1, winningTeam: 1, matchResultText: 1, abandoned: 1, importSource: 1, scoreA: 1, scoreB: 1, 'inningsArchive.no': 1 } }).toArray() : []).filter(r => !hide.has(r.matchId));
        const done = new Set(rows.filter(finished).map(r => r.matchId));
        const doneRooms = new Set(rows.filter(finished).map(r => r.roomId).filter(Boolean));
        const live = ((league && league.liveMatches) || []).filter(lm => lm && !(lm.matchId && done.has(lm.matchId)) && !(lm.roomId && doneRooms.has(lm.roomId)));
        const liveIds = new Set(live.map(lm => lm.matchId).filter(Boolean));
        return {
            matches: rows.filter(r => r.upcoming !== true || liveIds.has(r.matchId)).length,
            completed: done.size,
            live: live.length,
            upcoming: rows.filter(r => r.upcoming === true && !liveIds.has(r.matchId)).length,
            total: rows.length
        };
    }
    function tournamentStatus(stats, league) {
        if (stats.live) return 'live';
        if (league && league.completed) return 'completed';
        if (stats.matches) return 'ongoing';
        return 'upcoming';
    }
    function tournamentUrls(ct, client, domains) {
        const host = primaryHost(domains);
        return {
            path: `/client/${client.slug}/tournament/${ct.slug}`,
            hubPath: `/client/${client.slug}/tournaments`,
            primary: host ? `https://${host}/tournament/${ct.slug}` : '',
            hubPrimary: host ? `https://${host}/` : ''
        };
    }
    function tournamentSummary(ct, client, league, stats, domains) {
        const o = ct.overrides || {};
        const info = (league && league.info) || {};
        return {
            code: ct.code, clientId: ct.clientId, leagueKey: ct.leagueKey, slug: ct.slug, published: ct.published !== false,
            name: o.displayName || (league && league.displayName) || ct.leagueKey,
            originalName: (league && league.displayName) || ct.leagueKey,
            season: str(info.season, 40), found: !!league,
            overrides: { displayName: o.displayName || '', description: o.description || '', headerText: o.headerText || '', footerText: o.footerText || '', colors: o.colors || {} },
            images: Object.fromEntries(T_IMAGE_KINDS.map(k => [k, tImageUrl(ct, k)])),
            hiddenMatches: ct.hiddenMatches || [],
            stats: stats || null,
            status: stats ? tournamentStatus(stats, league) : '',
            urls: client ? tournamentUrls(ct, client, domains) : null,
            createdAt: ct.createdAt, updatedAt: ct.updatedAt
        };
    }
    async function ownTournament(req) {
        const code = String(req.params.code || '');
        if (!CODE_RE.test(code)) return null;
        return ctCol.findOne({ code, ownerUid: req.csUid });
    }
    async function summariesFor(uid, cts) {
        const out = [];
        const clientsById = new Map();
        for (const ct of cts) {
            if (!clientsById.has(ct.clientId)) clientsById.set(ct.clientId, { c: await clientsCol.findOne({ clientId: ct.clientId }), d: await domainsOf(ct.clientId) });
            const cd = clientsById.get(ct.clientId);
            const league = await leagueOf(uid, ct.leagueKey);
            out.push(tournamentSummary(ct, cd.c, league, await tournamentStats(uid, ct.leagueKey, league), cd.d));
        }
        return out;
    }

    // The account's tournaments to pick from, each with the client it already belongs to.
    app.get('/api/client-scorecards/tournaments', requireCreator, safely('Client tournament list', async (req, res) => {
        const leagues = D.leagues() ? await D.leagues().find({ ownerUid: req.csUid }, { projection: { leagueKey: 1, displayName: 1, sport: 1, updatedAt: 1, liveMatches: 1, completed: 1, 'info.season': 1, 'info.shortName': 1 } }).toArray() : [];
        const single = D.SINGLE_MATCHES_LEAGUE_KEY();
        const list = leagues.filter(l => l.leagueKey && l.leagueKey !== single && isCricketLeague(l));
        const cts = await ctCol.find({ ownerUid: req.csUid }).toArray();
        const names = new Map((await clientsCol.find({ clientId: { $in: [...new Set(cts.map(c => c.clientId))] } }, { projection: { clientId: 1, displayName: 1, name: 1 } }).toArray()).map(c => [c.clientId, c.displayName || c.name]));
        const out = [];
        for (const l of list) {
            const st = await tournamentStats(req.csUid, l.leagueKey, l);
            const ct = cts.find(c => c.leagueKey === l.leagueKey);
            out.push({ leagueKey: l.leagueKey, name: l.displayName || l.leagueKey, season: str(l.info && l.info.season, 40), status: tournamentStatus(st, l), stats: st, updatedAt: l.updatedAt || 0,
                page: ct ? { code: ct.code, clientId: ct.clientId, clientName: names.get(ct.clientId) || '' } : null });
        }
        out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        res.json({ success: true, tournaments: out });
    }));

    app.get('/api/clients/:clientId/tournaments', requireCreator, safely('Client tournament pages', async (req, res) => {
        const client = await ownClient(req, req.params.clientId);
        if (!client) return res.status(404).json({ success: false, error: 'Client not found' });
        const cts = await ctCol.find({ ownerUid: req.csUid, clientId: client.clientId }).sort({ updatedAt: -1 }).toArray();
        res.json({ success: true, tournaments: await summariesFor(req.csUid, cts) });
    }));

    // GENERATE TOURNAMENT PAGE: an existing tournament under this client.
    // A tournament belongs to one client; its matches with another client's
    // own links are listed (code MATCH_CONFLICTS) and moved only when asked.
    app.post('/api/clients/:clientId/tournaments', json, requireCreator, safely('Client tournament create', async (req, res) => {
        const client = await ownClient(req, req.params.clientId);
        if (!client) return res.status(404).json({ success: false, error: 'Client not found' });
        const b = req.body || {};
        const leagueKey = str(b.leagueKey, 120).toLowerCase();
        const league = leagueKey ? await leagueOf(req.csUid, leagueKey) : null;
        if (!league || leagueKey === D.SINGLE_MATCHES_LEAGUE_KEY()) return res.status(404).json({ success: false, error: 'That tournament was not found on this account' });
        const now = Date.now();
        const existing = await ctCol.findOne({ ownerUid: req.csUid, leagueKey });
        if (existing && existing.clientId === client.clientId) {
            const [sum] = await summariesFor(req.csUid, [existing]);
            return res.json({ success: true, outcome: 'kept', tournament: sum });
        }
        if (existing && !b.move) {
            const other = await clientsCol.findOne({ clientId: existing.clientId, archived: { $ne: true } }, { projection: { displayName: 1, name: 1 } });
            if (other) return res.status(409).json({ success: false, code: 'OTHER_CLIENT', clientName: other.displayName || other.name, error: `This tournament's page belongs to ${other.displayName || other.name}` });
        }
        // its matches given to OTHER clients one by one
        const ids = D.matchRecords() ? (await D.matchRecords().find({ ownerUid: req.csUid, leagueKey }, { projection: { matchId: 1 } }).toArray()).map(r => r.matchId) : [];
        const others = (await linksCol.find({ ownerUid: req.csUid, matchId: { $in: ids }, clientId: { $ne: client.clientId } }).toArray());
        const otherNames = new Map((await clientsCol.find({ clientId: { $in: [...new Set(others.map(l => l.clientId))] }, archived: { $ne: true } }, { projection: { clientId: 1, displayName: 1, name: 1 } }).toArray()).map(c => [c.clientId, c.displayName || c.name]));
        const conflicts = others.filter(l => otherNames.has(l.clientId));
        if (conflicts.length && !b.move) {
            return res.status(409).json({ success: false, code: 'MATCH_CONFLICTS', conflicts: conflicts.map(l => ({ matchId: l.matchId, label: l.label || '', clientName: otherNames.get(l.clientId) })), error: `${conflicts.length} match${conflicts.length === 1 ? '' : 'es'} of this tournament belong${conflicts.length === 1 ? 's' : ''} to another client` });
        }
        for (const l of conflicts) {
            await linksCol.updateOne({ _id: l._id }, { $set: { clientId: client.clientId, code: newCode(10), enabled: true, updatedAt: now, previousCodes: [...(l.previousCodes || []), l.code].slice(-20) } });
        }
        let ct;
        if (existing) {
            const slug = await uniqueTSlug(client.clientId, existing.slug || league.displayName || leagueKey, existing.code);
            await ctCol.updateOne({ _id: existing._id }, { $set: { clientId: client.clientId, code: newCode(10), slug, published: true, updatedAt: now, previousCodes: [...(existing.previousCodes || []), existing.code].slice(-20) } });
            ct = await ctCol.findOne({ _id: existing._id });
        } else {
            ct = { code: newCode(10), ownerUid: req.csUid, clientId: client.clientId, leagueKey, slug: await uniqueTSlug(client.clientId, league.displayName || leagueKey), published: true, hiddenMatches: [], overrides: {}, images: {}, createdAt: now, updatedAt: now };
            await ctCol.insertOne(ct);
            ct = await ctCol.findOne({ code: ct.code });
        }
        const [sum] = await summariesFor(req.csUid, [ct]);
        res.json({ success: true, outcome: existing ? 'moved' : 'created', movedMatches: conflicts.length, tournament: sum });
    }));

    // Publish / hide, its own address, which matches show, and how it looks.
    app.put('/api/client-tournaments/:code', json, requireCreator, safely('Client tournament update', async (req, res) => {
        const ct = await ownTournament(req);
        if (!ct) return res.status(404).json({ success: false, error: 'Tournament page not found' });
        const b = req.body || {}, set = { updatedAt: Date.now() }, unset = {};
        if (typeof b.published === 'boolean') set.published = b.published;
        if (Array.isArray(b.hiddenMatches)) set.hiddenMatches = [...new Set(b.hiddenMatches.map(x => str(x, 100)).filter(x => MATCH_ID_RE.test(x)))].slice(0, 2000);
        if (b.slug) {
            const sl = slugify(b.slug);
            if (!SLUG_RE.test(sl)) return res.status(400).json({ success: false, error: 'The page name may use letters, numbers and dashes' });
            if (await ctCol.findOne({ clientId: ct.clientId, slug: sl, code: { $ne: ct.code } }, { projection: { _id: 1 } })) return res.status(400).json({ success: false, error: `"${sl}" is already used by another tournament of this client` });
            if (sl !== ct.slug) { set.slug = sl; set.previousSlugs = [...(ct.previousSlugs || []), ct.slug].slice(-20); }
        }
        if (b.overrides && typeof b.overrides === 'object') {
            const o = b.overrides, cur = ct.overrides || {}, next = { ...cur };
            if (o.displayName !== undefined) next.displayName = str(o.displayName, 120);
            if (o.description !== undefined) next.description = String(o.description == null ? '' : o.description).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1200);
            if (o.headerText !== undefined) next.headerText = str(o.headerText, 200);
            if (o.footerText !== undefined) next.footerText = str(o.footerText, 200);
            if (o.colors !== undefined) {
                const col = {};
                for (const k of ['primary', 'secondary', 'accent']) {
                    const v = String((o.colors && o.colors[k]) || '').trim();
                    if (v && !COLOR_RE.test(v)) return res.status(400).json({ success: false, error: `The ${k} colour must look like #1a2b3c` });
                    if (v) col[k] = v;
                }
                next.colors = col;
            }
            set.overrides = next;
        }
        if (b.images && typeof b.images === 'object') {
            for (const kind of T_IMAGE_KINDS) {
                if (!Object.prototype.hasOwnProperty.call(b.images, kind)) continue;
                const v = b.images[kind];
                if (v === null || v === '') { unset[`images.${kind}`] = ''; continue; }
                const m = IMAGE_MIME.exec(String(v));
                if (!m) return res.status(400).json({ success: false, error: `The ${kind === 'sponsorBanner' ? 'sponsor banner' : kind} must be a PNG, JPG, WebP or GIF picture` });
                const data = m[2].replace(/\s+/g, '');
                const bytes = Buffer.from(data, 'base64').length;
                if (!bytes || bytes > T_IMAGE_MAX[kind]) return res.status(400).json({ success: false, error: `That picture is too large (max ${Math.round(T_IMAGE_MAX[kind] / 1024)} KB) — use a smaller one` });
                const prevV = (ct.images && ct.images[kind] && ct.images[kind].v) || 0;
                set[`images.${kind}`] = { mime: m[1], data, bytes, v: prevV + 1 };
            }
        }
        const update = { $set: set };
        if (Object.keys(unset).length) update.$unset = unset;
        await ctCol.updateOne({ _id: ct._id }, update);
        tournamentCache.clear();
        const [sum] = await summariesFor(req.csUid, [await ctCol.findOne({ _id: ct._id })]);
        res.json({ success: true, tournament: sum });
    }));
    // Takes the client off the tournament: only the pointer goes.
    app.delete('/api/client-tournaments/:code', requireCreator, safely('Client tournament remove', async (req, res) => {
        const ct = await ownTournament(req);
        if (!ct) return res.status(404).json({ success: false, error: 'Tournament page not found' });
        await ctCol.deleteOne({ _id: ct._id });
        res.json({ success: true });
    }));
    // The tournament's matches, for "which matches show" (hide / show one).
    app.get('/api/client-tournaments/:code/matches', requireCreator, safely('Client tournament matches', async (req, res) => {
        const ct = await ownTournament(req);
        if (!ct) return res.status(404).json({ success: false, error: 'Tournament page not found' });
        const ids = D.matchRecords() ? (await D.matchRecords().find({ ownerUid: req.csUid, leagueKey: ct.leagueKey }, { projection: { matchId: 1, savedAt: 1 } }).sort({ savedAt: 1 }).toArray()).map(r => r.matchId) : [];
        const info = await matchInfoFor(req.csUid, ids);
        const hidden = new Set(ct.hiddenMatches || []);
        res.json({ success: true, matches: ids.map(id => ({ ...(info.get(id) || { matchId: id }), hidden: hidden.has(id) })) });
    }));

    /* ------------------------------ preview ------------------------------ */
    // A short-lived, signed address for the panel's preview: the REAL page,
    // with this client's branding, on one of the account's matches (the one
    // asked for, else the newest) — while the client has no match of its own
    // yet, and with the panel able to try unsaved branding on it live.
    function signPreview(payload) {
        const body = b64u(JSON.stringify(payload));
        const sig = b64u(crypto.createHmac('sha256', previewSecret).update(body).digest()).slice(0, 32);
        return `${body}.${sig}`;
    }
    function readPreview(token) {
        const [body, sig] = String(token || '').split('.');
        if (!body || !sig) return null;
        const want = b64u(crypto.createHmac('sha256', previewSecret).update(body).digest()).slice(0, 32);
        if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
        try {
            const p = JSON.parse(unb64u(body).toString('utf8'));
            if (!p || !p.e || p.e < Date.now()) return null;
            return p;
        } catch (e) { return null; }
    }
    app.post('/api/client-scorecards/preview', json, requireCreator, safely('Client preview', async (req, res) => {
        const b = req.body || {};
        const client = await ownClient(req, b.clientId);
        if (!client) return res.status(404).json({ success: false, error: 'Client not found' });
        const col = D.matchRecords();
        let matchId = str(b.matchId, 100);
        let rec = null;
        if (matchId && col) rec = await col.findOne({ ownerUid: req.csUid, matchId }, { projection: { matchId: 1, leagueKey: 1, roomId: 1 } });
        if (!rec && col) {
            // the client's own newest match, else the account's newest played match
            const own = await linksCol.find({ ownerUid: req.csUid, clientId: client.clientId }).sort({ updatedAt: -1 }).limit(5).toArray();
            for (const l of own) { rec = await col.findOne({ ownerUid: req.csUid, matchId: l.matchId }, { projection: { matchId: 1, leagueKey: 1, roomId: 1 } }); if (rec) break; }
            if (!rec) {
                const rows = await col.find({ ownerUid: req.csUid, winningTeam: { $exists: true, $ne: null } }, { projection: { matchId: 1, leagueKey: 1, roomId: 1 } }).sort({ savedAt: -1 }).limit(1).toArray();
                rec = rows[0] || null;
            }
        }
        if (!rec && !matchId) return res.status(404).json({ success: false, code: 'NO_MATCH', error: 'There is no saved match on this account to preview with yet' });
        const m = rec || { matchId, leagueKey: D.SINGLE_MATCHES_LEAGUE_KEY(), roomId: D.safeMatchId(str(b.roomId, 100)) || null };
        const token = signPreview({ c: client.clientId, u: req.csUid, m: m.matchId, l: m.leagueKey, r: m.roomId || null, e: Date.now() + PREVIEW_TTL_MS });
        const info = await matchInfoFor(req.csUid, [m.matchId]);
        res.json({ success: true, url: `/client-preview/${token}`, matchId: m.matchId, match: info.get(m.matchId) || null });
    }));
    // a tournament page's preview (published or not), for the panel's editor
    app.post('/api/client-scorecards/tournament-preview', json, requireCreator, safely('Client tournament preview', async (req, res) => {
        const code = String((req.body || {}).code || '');
        const ct = CODE_RE.test(code) ? await ctCol.findOne({ code, ownerUid: req.csUid }) : null;
        if (!ct) return res.status(404).json({ success: false, error: 'Tournament page not found' });
        res.json({ success: true, url: `/client-preview/${signPreview({ c: ct.clientId, u: req.csUid, t: ct.code, e: Date.now() + PREVIEW_TTL_MS })}` });
    }));
    async function resolvePreview(token) {
        if (!enabled()) return null;
        const p = readPreview(token);
        if (!p) return null;
        await D.whenReady();
        if (!collections()) return null;
        await ready;
        const client = await clientsCol.findOne({ clientId: p.c, ownerUid: p.u, archived: { $ne: true } });
        if (!client) return null;
        if (p.t) {
            const ct = await ctCol.findOne({ code: p.t, ownerUid: p.u, clientId: p.c });
            return ct ? { client, ct } : null;
        }
        return { client, link: { code: '', ownerUid: p.u, matchId: p.m, leagueKey: p.l, roomId: p.r, label: '' } };
    }

    /* ---------------------------- custom domains ---------------------------- */
    app.get('/api/client-scorecards/domain-setup', requireCreator, safely('Domain setup', async (req, res) => {
        const target = cnameTarget();
        res.json({
            success: true,
            target,
            targetSource: process.env.CLIENT_DOMAIN_CNAME_TARGET ? 'setting' : (process.env.RENDER_EXTERNAL_HOSTNAME ? 'render' : ''),
            renderApi: !!renderApi(),
            serviceName: process.env.RENDER_SERVICE_NAME || ''
        });
    }));

    async function ownDomain(req, client) {
        const host = cleanHost(req.params.hostname);
        return domainsCol.findOne({ hostname: host, clientId: client.clientId, ownerUid: req.csUid });
    }

    app.post('/api/clients/:clientId/domains', json, requireCreator, safely('Domain add', async (req, res) => {
        const client = await ownClient(req, req.params.clientId);
        if (!client) return res.status(404).json({ success: false, error: 'Client not found' });
        const b = req.body || {};
        const host = cleanHost(b.hostname || (b.subdomain && b.domain ? `${String(b.subdomain).trim()}.${String(b.domain).trim()}` : ''));
        const problem = hostProblem(host);
        if (problem) return res.status(400).json({ success: false, error: problem });
        const taken = await domainsCol.findOne({ hostname: host });
        if (taken) return res.status(409).json({ success: false, error: taken.clientId === client.clientId ? `${host} is already added for this client` : `${host} is already connected to another client` });
        const count = (await domainsOf(client.clientId)).length;
        if (count >= MAX_DOMAINS_PER_CLIENT) return res.status(400).json({ success: false, error: `A client can have up to ${MAX_DOMAINS_PER_CLIENT} domains — remove one first` });
        const now = Date.now();
        const doc = { hostname: host, clientId: client.clientId, ownerUid: req.csUid, status: 'dns_required', detail: '', provider: str(b.provider, 30), token: newCode(24), createdAt: now, updatedAt: now };
        try { await domainsCol.insertOne(doc); }
        catch (e) { return res.status(409).json({ success: false, error: `${host} is already connected to another client` }); }
        await refreshHosts();
        if (b.addToRender === true && renderApi()) await renderAdd(doc);
        res.json({ success: true, domain: domainSummary(await domainsCol.findOne({ hostname: host })) });
    }));

    app.put('/api/clients/:clientId/domains/:hostname', json, requireCreator, safely('Domain update', async (req, res) => {
        const client = await ownClient(req, req.params.clientId);
        const d = client && await ownDomain(req, client);
        if (!d) return res.status(404).json({ success: false, error: 'Domain not found' });
        await domainsCol.updateOne({ _id: d._id }, { $set: { provider: str((req.body || {}).provider, 30), updatedAt: Date.now() } });
        res.json({ success: true, domain: domainSummary(await domainsCol.findOne({ _id: d._id })) });
    }));

    app.delete('/api/clients/:clientId/domains/:hostname', requireCreator, safely('Domain remove', async (req, res) => {
        const client = await ownClient(req, req.params.clientId);
        const d = client && await ownDomain(req, client);
        if (!d) return res.status(404).json({ success: false, error: 'Domain not found' });
        let render = null;
        if (req.query.render === '1' && renderApi()) render = await renderCall('DELETE', `/custom-domains/${encodeURIComponent(d.hostname)}`).catch(e => ({ status: 0, error: e.message }));
        await domainsCol.deleteOne({ _id: d._id });
        await refreshHosts();
        res.json({ success: true, render: render ? { ok: render.status >= 200 && render.status < 300, status: render.status } : null });
    }));

    // Render's own API (optional): only when RENDER_API_KEY + RENDER_SERVICE_ID are set.
    async function renderCall(method, sub, body) {
        const api = renderApi();
        if (!api) return { status: 0, data: null, error: 'not configured' };
        const r = await hooks.fetch(`${api.base}/services/${encodeURIComponent(api.sid)}${sub}`, {
            method,
            headers: Object.assign({ Authorization: `Bearer ${api.key}`, Accept: 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}),
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(10000)
        });
        const text = await r.text().catch(() => '');
        let data = null; try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        return { status: r.status, data };
    }
    function renderDomainFrom(data, host) {
        const list = Array.isArray(data) ? data.map(x => (x && x.customDomain) || x) : [data && (data.customDomain || data)];
        return list.find(x => x && cleanHost(x.name) === host) || null;
    }
    async function renderAdd(d) {
        let render;
        try {
            const r = await renderCall('POST', '/custom-domains', { name: d.hostname });
            const cd = renderDomainFrom(r.data, d.hostname);
            if (r.status >= 200 && r.status < 300) render = { state: 'added', verification: (cd && cd.verificationStatus) || '', message: 'Added to the hosting service', at: Date.now() };
            else if (r.status === 409) render = { state: 'added', verification: '', message: 'Already on the hosting service', at: Date.now() };
            else render = { state: 'error', message: (r.data && (r.data.message || r.data.error)) || `Render answered ${r.status}`, at: Date.now() };
        } catch (e) {
            render = { state: 'error', message: 'Could not reach Render — add it by hand (step 1)', at: Date.now() };
        }
        await domainsCol.updateOne({ _id: d._id }, { $set: { render, updatedAt: Date.now() } });
        return render;
    }
    app.post('/api/clients/:clientId/domains/:hostname/render', requireCreator, safely('Domain to Render', async (req, res) => {
        const client = await ownClient(req, req.params.clientId);
        const d = client && await ownDomain(req, client);
        if (!d) return res.status(404).json({ success: false, error: 'Domain not found' });
        if (!renderApi()) return res.status(400).json({ success: false, code: 'NO_RENDER_API', error: 'Automatic Render setup is not switched on — add the domain in Render by hand (step 1)' });
        const render = await renderAdd(d);
        res.json({ success: render.state === 'added', error: render.state === 'added' ? undefined : render.message, domain: domainSummary(await domainsCol.findOne({ _id: d._id })) });
    }));

    // The real check: what DNS answers, and whether the address reaches THIS
    // app over a valid HTTPS certificate.
    async function lookup(host) {
        const out = { cname: [], a: [], error: '' };
        try { out.cname = (await hooks.resolveCname(host)).map(cleanHost); } catch (e) { out.error = e.code || 'DNS'; }
        try { out.a = await hooks.resolve4(host); } catch (e) { if (!out.cname.length) out.error = e.code || out.error || 'DNS'; }
        return out;
    }
    async function probe(host, token) {
        try {
            const r = await hooks.fetch(`https://${host}/.well-known/asl-client-domain/${token}`, { redirect: 'manual', signal: AbortSignal.timeout(9000), headers: { 'User-Agent': 'scorecard-domain-check' } });
            const body = r.status === 200 ? (await r.text().catch(() => '')).trim() : '';
            return { reached: true, status: r.status, ok: r.status === 200 && body === `asl-client-domain:${token}` };
        } catch (e) {
            const code = String((e && e.cause && (e.cause.code || e.cause.message)) || (e && (e.code || e.name)) || '');
            const tls = /CERT|SSL|TLS|EPROTO|ALTNAME|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code);
            return { reached: false, ok: false, tls, error: code || 'unreachable' };
        }
    }
    async function checkDomain(d) {
        const target = cnameTarget();
        const dns = await lookup(d.hostname);
        const p = await probe(d.hostname, d.token);
        let targetA = [];
        if (target && !dns.cname.length && dns.a.length) { try { targetA = await hooks.resolve4(target); } catch (e) { targetA = []; } }
        const cnameOk = !!target && dns.cname.includes(target);
        const aOk = !!targetA.length && dns.a.length > 0 && dns.a.every(ip => targetA.includes(ip));
        const hasDns = dns.cname.length > 0 || dns.a.length > 0;
        let render = d.render || null;
        if (renderApi() && (!render || render.state !== 'error')) {
            try {
                const r = await renderCall('POST', `/custom-domains/${encodeURIComponent(d.hostname)}/verify`);
                const g = await renderCall('GET', `/custom-domains/${encodeURIComponent(d.hostname)}`);
                const cd = renderDomainFrom(g.data, d.hostname);
                if (g.status === 404) render = { state: 'missing', message: 'Not added in Render yet', at: Date.now() };
                else if (g.status >= 200 && g.status < 300) render = { state: 'added', verification: (cd && cd.verificationStatus) || '', message: '', at: Date.now(), verifyStatus: r.status };
            } catch (e) { /* the DNS + HTTPS checks below still decide */ }
        }
        let status, detail;
        if (p.ok) {
            status = 'connected'; detail = 'The scorecard opens on this address over HTTPS.';
        } else if (!hasDns) {
            status = 'dns_pending';
            detail = 'No DNS record found for this name yet. If it was just added, DNS changes can take a while to show everywhere — check again later.';
        } else if (dns.cname.length && target && !cnameOk) {
            status = 'config_error';
            detail = `This name points to ${dns.cname[0]}, but it must point to ${target}. Change the CNAME record's target.`;
        } else if (cnameOk || aOk || (!target && hasDns)) {
            if (render && render.state === 'missing') { status = 'config_error'; detail = 'DNS is right, but the domain is not added in Render → Custom Domains yet (step 1).'; }
            else if (p.tls) { status = 'https_provisioning'; detail = 'DNS is right. The HTTPS certificate is not ready yet — this is usually done automatically after the domain is verified in Render.'; }
            else if (p.reached) { status = 'config_error'; detail = `This address opens, but not the scorecard service (it answered ${p.status}). Check that the domain is added in Render → Custom Domains.`; }
            else { status = 'dns_verified'; detail = 'DNS is right. Waiting for the hosting service to answer on this address — make sure the domain is added and verified in Render.'; }
        } else {
            status = 'config_error';
            detail = target
                ? `This name points to another server (${dns.a.slice(0, 2).join(', ')}). It needs a CNAME record pointing to ${target}. If the domain uses Cloudflare, set the record to "DNS only" (grey cloud) until it is connected.`
                : 'This name points to a server, but the scorecard service did not answer on it.';
        }
        const now = Date.now();
        const set = {
            status, detail, lastCheckedAt: now, updatedAt: now,
            dns: { cname: dns.cname.slice(0, 4), a: dns.a.slice(0, 6), target, ok: cnameOk || aOk || status === 'connected', error: dns.error || '' },
            https: { ok: p.ok, reached: !!p.reached, status: p.status || 0, tls: !!p.tls, error: p.ok ? '' : (p.error || (p.reached ? `HTTP ${p.status}` : '')) }
        };
        if (render) set.render = render;
        if (status === 'connected' && !d.connectedAt) set.connectedAt = now;
        await domainsCol.updateOne({ _id: d._id }, { $set: set });
        return domainsCol.findOne({ _id: d._id });
    }
    const lastCheck = new Map();
    app.post('/api/clients/:clientId/domains/:hostname/check', requireCreator, safely('Domain check', async (req, res) => {
        const client = await ownClient(req, req.params.clientId);
        const d = client && await ownDomain(req, client);
        if (!d) return res.status(404).json({ success: false, error: 'Domain not found' });
        const prev = lastCheck.get(d.hostname) || 0;
        if (Date.now() - prev < DOMAIN_CHECK_GAP_MS()) return res.json({ success: true, domain: domainSummary(d), cached: true });
        lastCheck.set(d.hostname, Date.now());
        if (lastCheck.size > 2000) lastCheck.clear();
        const fresh = await checkDomain(d);
        res.json({ success: true, domain: domainSummary(fresh) });
    }));

    // What the check fetches: answers only on the very domain it was made for.
    app.get('/.well-known/asl-client-domain/:token', async (req, res) => {
        if (!enabled()) return res.status(404).end();
        await D.whenReady();
        if (!collections()) return res.status(404).end();
        await ready;
        const d = await domainsCol.findOne({ token: String(req.params.token || '') }, { projection: { hostname: 1, token: 1 } });
        if (!d || d.hostname !== hostOf(req)) return res.status(404).type('text').send('not found');
        res.set('Cache-Control', 'no-store').type('text').send(`asl-client-domain:${d.token}`);
    });

    /* ============================ public side ============================ */
    // An active link and its (active) client, or null.
    async function resolveLink(code) {
        if (!enabled() || !CODE_RE.test(String(code || ''))) return null;
        await D.whenReady();
        if (!collections()) return null;
        await ready;
        const link = await linksCol.findOne({ code: String(code) });
        if (!link || link.enabled === false) return null;
        const client = await clientsCol.findOne({ clientId: link.clientId, archived: { $ne: true } });
        if (!client || client.active === false) return null;
        return { link, client };
    }
    // On a client's own domain, only that client's links open.
    function hostAllows(req, client) {
        const hostClient = clientIdForHost(req);
        return !hostClient || hostClient === client.clientId;
    }

    // The saved match record behind a link. matchId is the match's permanent
    // id; it may have moved tournament since the link was made (a single match
    // promoted into a tournament, a tournament merge), so look it up across the
    // account's tournaments, preferring its tournament over the single-match copy.
    async function linkedRecord(link) {
        const col = D.matchRecords();
        if (!col) return null;
        // 🧊 (while the owner's global publishing freeze is on: as the public last saw them)
        const pub = D.publishedRecord || ((m) => m);
        const rows = (await col.find({ ownerUid: link.ownerUid, matchId: link.matchId }).limit(5).toArray()).map(pub).filter(Boolean);
        if (!rows.length) return null;
        const single = D.SINGLE_MATCHES_LEAGUE_KEY();
        return rows.find(r => r.leagueKey === link.leagueKey) || rows.find(r => r.leagueKey !== single) || rows[0];
    }
    // The room the match is being scored in right now (the panel's live
    // pointer, kept fresh on Connect and every ball), or null.
    async function liveRoomFor(link) {
        const leagues = D.leagues();
        if (!leagues) return null;
        const found = await leagues.findOne({ ownerUid: link.ownerUid, 'liveMatches.matchId': link.matchId }, { projection: { liveMatches: 1, ownerUid: 1, leagueKey: 1 } });
        const doc = D.publishedLeague ? D.publishedLeague(found) : found;   // 🧊
        const entry = doc && (doc.liveMatches || []).find(lm => lm.matchId === link.matchId);
        return (entry && entry.roomId) || null;
    }

    async function sendMatch(res, link) {
        res.set('Cache-Control', 'no-store');
        const match = await linkedRecord(link);
        // Same answer shapes as /api/public/match/:id — the page already
        // knows them: { match } → the saved scorecard; { match: null,
        // roomId } → join the live room. A match being scored right now goes
        // to its live room (every ball at once), not to the part-saved copy;
        // a fixture shows "not started" and turns live by itself; a finished
        // match keeps showing its final scorecard — always the same link.
        if (finished(match)) return res.json({ success: true, match: D.publicMatchRecord(match) });
        const live = await liveRoomFor(link);
        if (live) return res.json({ success: true, match: null, roomId: live });
        if (match) return res.json({ success: true, match: D.publicMatchRecord(match), roomId: link.roomId || match.roomId || null });
        res.json({ success: true, match: null, roomId: link.roomId || link.matchId });
    }
    async function sendBalls(res, link) {
        const match = await linkedRecord(link);
        if (!match) return res.json({ success: true, balls: [] });
        if (match.importSource) {
            const icCol = D.importedCommentary();
            const ic = icCol ? await icCol.findOne({ _id: `${match.ownerUid}|${match.leagueKey}|${match.matchId}` }) : null;
            return res.json({ success: true, balls: [], imported: true, importedCommentary: ic ? { source: ic.source || 'scorecard-photos', innings: ic.innings || [] } : null });
        }
        const balls = D.balls();
        if (!balls) return res.json({ success: true, balls: [] });
        const candidateIds = [...new Set([match.roomId, match.matchId].filter(Boolean))];
        const rows = candidateIds.length ? await balls.find({ matchId: { $in: candidateIds } }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray() : [];
        await D.healShotsFromLiveState(rows, candidateIds).catch(() => {});
        res.json({ success: true, balls: (D.publishedBalls ? D.publishedBalls(rows) : rows).map(D.mapBallForPublic) });   // 🧊
    }
    const notFoundJson = (res) => res.status(404).json({ success: false, error: 'Scorecard not found' });

    app.get('/api/public/client/:code/match', safely('Client scorecard match', async (req, res) => {
        const r = await resolveLink(req.params.code);
        if (!r || !hostAllows(req, r.client)) return notFoundJson(res);
        await sendMatch(res, r.link);
    }));
    app.get('/api/public/client/:code/balls', safely('Client scorecard balls', async (req, res) => {
        const r = await resolveLink(req.params.code);
        if (!r || !hostAllows(req, r.client)) return notFoundJson(res);
        await sendBalls(res, r.link);
    }));
    app.get('/api/public/client-preview/:token/match', safely('Client preview match', async (req, res) => {
        const r = await resolvePreview(req.params.token);
        if (!r || clientIdForHost(req)) return notFoundJson(res);
        await sendMatch(res, r.link);
    }));
    app.get('/api/public/client-preview/:token/balls', safely('Client preview balls', async (req, res) => {
        const r = await resolvePreview(req.params.token);
        if (!r || clientIdForHost(req)) return notFoundJson(res);
        await sendBalls(res, r.link);
    }));

    app.get('/api/public/client-image/:clientId/:kind', async (req, res) => {
        if (!enabled() || !IMAGE_KINDS.includes(req.params.kind)) return res.status(404).end();
        await D.whenReady();
        if (!collections()) return res.status(404).end();
        const c = await clientsCol.findOne({ clientId: String(req.params.clientId), archived: { $ne: true } }, { projection: { [`images.${req.params.kind}`]: 1 } });
        const img = c && c.images && c.images[req.params.kind];
        if (!img || !img.data) return res.status(404).end();
        res.set('Content-Type', img.mime);
        res.set('Cache-Control', 'public, max-age=86400');
        res.set('X-Content-Type-Options', 'nosniff');
        res.send(Buffer.from(img.data, 'base64'));
    });

    /* ----------------------------- the page ----------------------------- */
    const pageCache = new Map(); // file -> { mtime, html }
    function basePage(file) {
        const fp = path.join(rootDir, file);
        const st = fs.statSync(fp);
        const hit = pageCache.get(file);
        if (hit && hit.mtime === st.mtimeMs) return hit.html;
        const html = fs.readFileSync(fp, 'utf8');
        pageCache.set(file, { mtime: st.mtimeMs, html });
        return html;
    }
    function replaceOnce(html, find, repl) {
        if (find instanceof RegExp) return html.replace(find, () => repl);
        const i = html.indexOf(find);
        return i === -1 ? html : html.slice(0, i) + repl + html.slice(i + find.length);
    }
    function absBase(req) {
        const host = req.get('host') || '';
        const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
        return `${local ? 'http' : 'https'}://${host}`;
    }
    function fixtureWhen(m) {
        const iso = (m && (/^\d{4}-\d{2}-\d{2}/.test(m.scheduledDate || '') ? m.scheduledDate : (/^\d{4}-\d{2}-\d{2}/.test(m.matchDate || '') ? m.matchDate : ''))) || '';
        if (!iso) return '';
        const [y, mo, d] = iso.slice(0, 10).split('-').map(Number);
        return new Date(Date.UTC(y, mo - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    }

    // Up to three letters for a client without a logo: its short name, else
    // the first letters of its first two words ("Fine Grounds" → "FG").
    function initials(name, short) {
        const sh = String(short || '').trim();
        if (sh && sh.length <= 3) return sh.toUpperCase();
        const w = String(name || '?').trim().split(/\s+/).filter(Boolean);
        if (w.length > 1) return (w[0][0] + w[1][0]).toUpperCase();
        return (w[0] || '?').slice(0, 2).toUpperCase();
    }
    // A header / footer line worth showing: not empty, and not just the
    // client's name again (that is already on the page).
    function meaningful(text, names) {
        const t = String(text || '').trim().toLowerCase();
        if (!t) return false;
        return !names.some(n => n && String(n).trim().toLowerCase() === t);
    }
    const ICON = {
        web: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
        tel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg>',
        mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>'
    };
    // The website and contact details as small chips a visitor can tap
    // (call, e-mail, open the site); anything else as plain text.
    function contactChips(website, contact) {
        const out = [];
        if (website) {
            let host = website;
            try { host = new URL(website).hostname.replace(/^www\./, ''); } catch (e) { /* keep */ }
            out.push(`<a class="cs-chip" href="${esc(website)}" target="_blank" rel="noopener">${ICON.web}${esc(host)}</a>`);
        }
        String(contact || '').split(/\s*[,/|;]\s*/).map(x => x.trim()).filter(Boolean).slice(0, 3).forEach(part => {
            if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(part)) out.push(`<a class="cs-chip" href="mailto:${esc(part)}">${ICON.mail}${esc(part)}</a>`);
            else if (/^\+?[\d\s().-]{7,20}$/.test(part) && part.replace(/\D/g, '').length >= 7) out.push(`<a class="cs-chip" href="tel:${esc(part.replace(/[^\d+]/g, ''))}">${ICON.tel}${esc(part)}</a>`);
            else out.push(`<span class="cs-chip">${esc(part)}</span>`);
        });
        return out.join('');
    }
    // Like the website's own footer: flush with the bottom of the page, and
    // at the bottom of the screen on a short page.
    const STICK_SCRIPT = `(function(){
  var f = document.querySelector('footer.cs-foot'); if(!f) return;
  var q = false;
  function stick(){ q = false; f.style.marginTop = ''; var base = parseFloat(getComputedStyle(f).marginTop) || 0;
    var room = window.innerHeight - (f.getBoundingClientRect().bottom + window.scrollY); if(room > 0) f.style.marginTop = (base + room) + 'px'; }
  function later(){ if(q) return; q = true; (window.requestAnimationFrame || setTimeout)(stick); }
  window.addEventListener('resize', later); window.addEventListener('load', later);
  if(window.MutationObserver) new MutationObserver(later).observe(document.body, { childList: true, subtree: true });
  later();
})();`;

    // The colour / style rules of a client page. html.cs-* classes carry the
    // choices so the panel's live preview can switch them without a reload.
    function brandCss(c) {
        const colors = { ...DEFAULT_COLORS, ...(c.colors || {}) };
        const P = COLOR_RE.test(colors.primary) ? colors.primary : DEFAULT_COLORS.primary;
        const S = COLOR_RE.test(colors.secondary) ? colors.secondary : DEFAULT_COLORS.secondary;
        const A = COLOR_RE.test(colors.accent || '') ? colors.accent : `color-mix(in srgb, ${P} 55%, #ffffff)`;
        return `
  html:root:root{ --cs-p:${P}; --cs-s:${S}; --cs-a:${A}; --cs-ink:${contrastInk(P)}; --accent:var(--cs-p); --accent-soft:color-mix(in srgb, var(--cs-p) 14%, transparent); --accent-contrast:var(--cs-ink); }
  html:root:root[data-theme="light"]{ --accent:var(--cs-p); --accent-soft:color-mix(in srgb, var(--cs-p) 10%, transparent); --accent-contrast:var(--cs-ink); }
  html.cs-bg-tint body{ background:
      radial-gradient(85% 55% at 6% 0%, color-mix(in srgb, var(--cs-p) 26%, transparent), transparent 65%),
      radial-gradient(85% 55% at 94% 0%, color-mix(in srgb, var(--cs-s) 30%, transparent), transparent 65%),
      radial-gradient(70% 50% at 50% 100%, color-mix(in srgb, var(--cs-p) 10%, transparent), transparent 70%), var(--bg) !important; }
  html.cs-bg-tint #ambient-wash span.blob-a{ background:var(--cs-p) !important; }
  html.cs-bg-tint #ambient-wash span.blob-b{ background:var(--cs-s) !important; }
  html.cs-bg-deep:root:root{ --bg:color-mix(in srgb, var(--cs-s) 55%, #04060b); --bg-soft:color-mix(in srgb, var(--cs-s) 45%, #060910); --panel:color-mix(in srgb, var(--cs-s) 30%, #0b0f18); --panel-2:color-mix(in srgb, var(--cs-s) 26%, #111725); --border:color-mix(in srgb, var(--cs-p) 18%, #222a3b); }
  html.cs-bg-deep:root:root[data-theme="light"]{ --bg:color-mix(in srgb, var(--cs-p) 8%, #f4f6f8); --bg-soft:color-mix(in srgb, var(--cs-p) 6%, #eef1f4); --panel:#ffffff; --panel-2:color-mix(in srgb, var(--cs-p) 4%, #f6f8fa); --border:color-mix(in srgb, var(--cs-p) 16%, #e3e7ec); }
  html.cs-bg-deep body{ background:radial-gradient(90% 60% at 50% -10%, color-mix(in srgb, var(--cs-p) 22%, transparent), transparent 70%), var(--bg) !important; }
  html.cs-bg-deep #ambient-wash span.blob-a, html.cs-bg-deep #ambient-wash span.blob-b{ background:var(--cs-p) !important; opacity:.5; }
  html.cs-hd-solid #brandbar{ background:var(--cs-p) !important; border-bottom-color:transparent !important; color:var(--cs-ink); }
  html.cs-hd-solid #brandbar #brand-text .tag{ color:color-mix(in srgb, var(--cs-ink) 72%, transparent); }
  html.cs-hd-solid #brandbar .visit-btn{ background:color-mix(in srgb, var(--cs-ink) 16%, transparent); color:var(--cs-ink); }
  html.cs-hd-minimal #brandbar{ background:transparent !important; border-bottom-color:transparent !important; backdrop-filter:none !important; -webkit-backdrop-filter:none !important; }
  html.cs-logo-center #brandbar{ display:grid !important; grid-template-columns:1fr auto 1fr; }
  html.cs-logo-center #brand-id{ grid-column:2; justify-self:center; }
  html.cs-logo-center #brand-actions{ grid-column:3; justify-self:end; }
  html.cs-logo-center #brandbar::before{ content:""; grid-column:1; grid-row:1; }
  @media (max-width:640px){ html.cs-logo-center #brandbar{ grid-template-columns:auto 1fr auto; } html.cs-logo-center #brand-id{ grid-column:1 / 3; justify-self:start; } html.cs-logo-center #brandbar::before{ display:none; } }
  #hl-studio-link{ display:none !important; }
  .vm-brand{ background:#fff var(--cs-logo, none) center/contain no-repeat !important; }
  html:not(.cs-has-logo) .vm-brand{ display:none !important; }
  /* the brand bar: the page's own bar, the client's mark, a hairline in its colours */
  #brandbar::after{ content:""; position:absolute; left:0; right:0; bottom:-1px; height:2px; pointer-events:none; background:linear-gradient(90deg, transparent, var(--cs-p) 18%, var(--cs-a) 82%, transparent); opacity:.85; }
  html.cs-hd-solid #brandbar::after{ display:none; }
  #brand-id .cs-logo{ width:36px; height:36px; border-radius:10px; display:block; object-fit:contain; background:#fff; flex:none; box-shadow:0 0 0 1px color-mix(in srgb, var(--text) 10%, transparent), 0 2px 8px rgba(0,0,0,.12); }
  #brand-id .cs-mono{ width:36px; height:36px; border-radius:10px; display:grid; place-items:center; flex:none; font-family:var(--font-display); font-weight:800; font-size:13.5px; letter-spacing:.03em; background:linear-gradient(135deg, var(--cs-p), color-mix(in srgb, var(--cs-p) 62%, #000)); color:var(--cs-ink); box-shadow:inset 0 1px 0 rgba(255,255,255,.22), 0 2px 8px color-mix(in srgb, var(--cs-p) 30%, transparent); }
  html.cs-hd-solid #brand-id .cs-mono{ background:var(--cs-ink); color:var(--cs-p); box-shadow:none; }
  html.cs-has-logo #brand-id .cs-mono, html:not(.cs-has-logo) #brand-id .cs-logo{ display:none; }
  /* the tournament card: banner (always whole), tournament, header text, sponsor */
  .cs-band{ position:relative; z-index:1; max-width:1440px; margin:16px auto 0; padding:0 24px; }
  .cs-band:not(.on){ display:none; }
  .cs-band .cs-card{ overflow:hidden; border-radius:var(--radius-lg, 16px); border:1px solid var(--border); background:color-mix(in srgb, var(--panel) 93%, transparent); box-shadow:var(--shadow), inset 0 1px 0 var(--card-top-light); backdrop-filter:blur(24px); -webkit-backdrop-filter:blur(24px); }
  .cs-band .cs-ban{ position:relative; height:clamp(110px, 15vw, 210px); overflow:hidden; background:var(--panel-2); }
  .cs-band:not(.has-banner) .cs-ban{ display:none; }
  .cs-band .cs-ban-bg{ position:absolute; inset:-40px; background-position:center; background-size:cover; background-repeat:no-repeat; filter:blur(28px) saturate(1.1); opacity:.6; }
  .cs-band .cs-ban img{ position:relative; display:block; width:100%; height:100%; object-fit:contain; }
  .cs-band .cs-cap{ display:flex; align-items:center; justify-content:space-between; gap:12px 18px; flex-wrap:wrap; padding:14px 18px; }
  .cs-band:not(.has-cap) .cs-cap{ display:none; }
  .cs-band.has-banner .cs-cap{ border-top:1px solid var(--border); }
  .cs-band .cs-id{ display:flex; align-items:stretch; gap:12px; min-width:0; }
  .cs-band .cs-bar{ width:4px; border-radius:4px; background:linear-gradient(180deg, var(--cs-p), var(--cs-a)); flex:none; }
  .cs-band .cs-tt{ min-width:0; padding:1px 0; }
  .cs-band .cs-tour{ display:block; font-family:var(--font-display); font-weight:800; font-size:16px; letter-spacing:-.01em; color:var(--text); line-height:1.25; overflow-wrap:anywhere; }
  .cs-band .cs-htext{ display:block; margin-top:3px; font-size:13px; color:var(--text-dim); line-height:1.4; overflow-wrap:anywhere; }
  .cs-band .cs-tour:empty, .cs-band .cs-htext:empty{ display:none; }
  .cs-spon{ display:flex; align-items:center; gap:10px; font-size:10.5px; font-weight:700; letter-spacing:.08em; text-transform:uppercase; color:var(--text-faint); white-space:nowrap; }
  .cs-spon .cs-spon-logo{ display:inline-flex; align-items:center; justify-content:center; height:38px; padding:4px 8px; border-radius:10px; background:#fff; box-shadow:0 0 0 1px rgba(0,0,0,.07); }
  .cs-spon img{ display:block; height:30px; max-width:150px; object-fit:contain; }
  .cs-band:not(.has-sponsor) .cs-spon, footer.cs-foot:not(.has-sponsor) .cs-spon{ display:none; }
  @media (max-width:640px){ .cs-band{ padding:0 14px; margin-top:14px; } .cs-band .cs-cap{ padding:12px 14px; } .cs-band .cs-tour{ font-size:15px; } }
  .cs-band .cs-crumbs{ display:flex; align-items:center; justify-content:space-between; gap:8px 12px; flex-wrap:wrap; padding:10px 18px; border-bottom:1px solid var(--border); font-size:12.5px; color:var(--text-dim); }
  .cs-band.has-crumbs:not(.has-banner):not(.has-cap) .cs-crumbs{ border-bottom:0; }
  .cs-band .cs-crumbs nav{ display:flex; align-items:center; gap:7px; min-width:0; flex-wrap:wrap; }
  .cs-band .cs-crumbs nav a{ color:var(--text-dim); text-decoration:none; font-weight:650; }
  .cs-band .cs-crumbs nav a:hover{ color:var(--text); }
  .cs-band .cs-crumbs .sep{ opacity:.45; }
  .cs-band .cs-crumbs nav b{ color:var(--text); font-weight:700; overflow-wrap:anywhere; }
  .cs-band .cs-crumbs .cs-back{ display:inline-flex; align-items:center; gap:6px; height:30px; padding:0 13px; border-radius:99px; background:var(--accent-soft); color:var(--accent); font-weight:700; text-decoration:none; white-space:nowrap; transition:filter .15s; }
  .cs-band .cs-crumbs .cs-back:hover{ filter:brightness(1.1); }
  @media (max-width:640px){ .cs-band .cs-crumbs{ padding:10px 14px; } }
  /* the footer: the same slim, full-width bar as the website's own, in the client's name and colours */
  footer.cs-foot{ position:relative; z-index:1; display:block; width:100%; max-width:none; margin:28px 0 0; padding:0; color:var(--text); background:color-mix(in srgb, var(--panel) 88%, transparent); border-top:1px solid var(--border); backdrop-filter:blur(14px); -webkit-backdrop-filter:blur(14px); font:500 12.5px/1.3 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
  footer.cs-foot::before{ content:""; position:absolute; left:0; right:0; top:-1px; height:2px; background:linear-gradient(90deg, transparent, var(--cs-p) 20%, var(--cs-a) 80%, transparent); }
  footer.cs-foot .cs-row{ max-width:1440px; margin:0 auto; display:flex; flex-wrap:wrap; align-items:center; gap:8px 16px; padding:12px 24px; }
  footer.cs-foot .cs-me{ display:flex; align-items:center; gap:9px; color:inherit; text-decoration:none; min-width:0; }
  footer.cs-foot .cs-me img, footer.cs-foot .cs-mini{ width:26px; height:26px; border-radius:8px; object-fit:contain; background:#fff; flex:none; }
  footer.cs-foot .cs-mini{ display:grid; place-items:center; background:linear-gradient(135deg, var(--cs-p), color-mix(in srgb, var(--cs-p) 62%, #000)); color:var(--cs-ink); font-weight:800; font-size:10px; letter-spacing:.03em; }
  html.cs-has-logo footer.cs-foot .cs-mini, html:not(.cs-has-logo) footer.cs-foot .cs-me img{ display:none; }
  footer.cs-foot .cs-me b{ font-size:13.5px; font-weight:800; letter-spacing:-.01em; white-space:nowrap; }
  footer.cs-foot .cs-me em{ font-style:normal; color:var(--text-faint); font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  footer.cs-foot .cs-me em:empty{ display:none; }
  footer.cs-foot .cs-links{ display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin:0 auto; }
  footer.cs-foot .cs-links:empty{ display:none; }
  footer.cs-foot .cs-links:empty + .cs-spon{ margin-left:auto; }
  footer.cs-foot:not(.has-sponsor) .cs-links:empty ~ .cs-copy{ margin-left:auto; }
  footer.cs-foot .cs-chip{ display:inline-flex; align-items:center; gap:6px; height:28px; padding:0 11px; border-radius:99px; font-size:12px; font-weight:700; text-decoration:none; color:var(--text-dim); background:color-mix(in srgb, var(--text) 6%, transparent); transition:color .2s, background .2s; white-space:nowrap; }
  footer.cs-foot a.cs-chip:hover{ color:var(--text); background:color-mix(in srgb, var(--cs-p) 16%, transparent); }
  footer.cs-foot .cs-chip svg{ width:13px; height:13px; flex:none; }
  footer.cs-foot .cs-copy{ font-size:11.5px; letter-spacing:.01em; color:var(--text-faint); white-space:nowrap; }
  footer.cs-foot .cs-copy b{ color:var(--text-dim); font-weight:700; }
  @media (max-width:760px){
    footer.cs-foot .cs-row{ padding:10px 14px; gap:8px 12px; }
    footer.cs-foot .cs-me em{ display:none; }
    footer.cs-foot .cs-links{ order:3; width:100%; margin:0; flex-wrap:nowrap; overflow-x:auto; scrollbar-width:none; -webkit-overflow-scrolling:touch; }
    footer.cs-foot .cs-links::-webkit-scrollbar{ display:none; }
    footer.cs-foot .cs-spon{ margin-left:auto; }
    footer.cs-foot .cs-copy{ order:4; width:100%; margin:0; padding-top:8px; border-top:1px solid var(--border); text-align:center; white-space:normal; font-size:11px; }
  }
  @media print{ footer.cs-foot{ display:none; } }`;
    }

    // The client's tournaments page: the same tokens, bar and footer as the
    // scorecard pages, and one card per tournament.
    const HUB_CSS = `
  :root{ --bg:#0b0e14; --bg-soft:#0f131b; --panel:#121722; --panel-2:#171f30; --border:#232c40; --text:#eef1f6; --text-dim:#8791a3; --text-faint:#576174;
    --accent:#22c55e; --accent-soft:rgba(34,197,94,.14); --live:#ef4444; --radius-lg:16px; --shadow:0 8px 30px rgba(0,0,0,.35), 0 1px 3px rgba(0,0,0,.25); --card-top-light:rgba(255,255,255,.07);
    --font-display:'Sora', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
  :root[data-theme="light"]{ --bg:#f4f6f8; --bg-soft:#eef1f4; --panel:#ffffff; --panel-2:#f6f8fa; --border:#e3e7ec; --text:#12161f; --text-dim:#5c6474; --text-faint:#99a1b0; --live:#d92b2b;
    --shadow:0 10px 34px rgba(20,25,40,.10), 0 2px 6px rgba(20,25,40,.05); --card-top-light:rgba(255,255,255,.75); }
  *{ box-sizing:border-box; }
  body{ margin:0; min-height:100vh; display:flex; flex-direction:column; color:var(--text); font:500 14px/1.45 Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; -webkit-font-smoothing:antialiased;
    background:radial-gradient(80% 50% at 0% 0%, color-mix(in srgb, var(--cs-p) 18%, transparent), transparent 65%), radial-gradient(70% 45% at 100% 0%, color-mix(in srgb, var(--cs-a) 14%, transparent), transparent 60%), var(--bg); background-attachment:fixed; }
  #brandbar{ position:sticky; top:0; z-index:40; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:10px 18px; background:color-mix(in srgb, var(--panel) 88%, transparent); backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); border-bottom:1px solid var(--border); }
  #brand-id{ display:flex; align-items:center; gap:10px; min-width:0; }
  #brand-text{ display:flex; flex-direction:column; line-height:1.15; min-width:0; }
  #brand-text .name{ font-family:var(--font-display); font-weight:800; font-size:15px; letter-spacing:.2px; }
  #brand-text .tag{ font-size:10.5px; color:var(--text-dim); font-weight:600; letter-spacing:.3px; }
  #brand-actions{ display:flex; align-items:center; gap:8px; flex:none; }
  .visit-btn{ display:flex; align-items:center; gap:6px; padding:7px 13px; border-radius:99px; background:var(--accent-soft); color:var(--accent); font-weight:700; font-size:12.5px; text-decoration:none; white-space:nowrap; }
  .icon-btn{ width:36px; height:36px; border-radius:10px; border:1px solid var(--border); background:var(--panel-2); color:var(--text); cursor:pointer; font-size:15px; }
  @media (max-width:640px){ .visit-btn{ display:none; } #brandbar{ padding:10px 14px; } }
  #wrap{ width:100%; max-width:1440px; margin:0 auto; padding:22px 24px 10px; flex:1; }
  @media (max-width:640px){ #wrap{ padding:18px 14px 8px; } }
  .hub-head h1{ margin:0; font-family:var(--font-display); font-size:clamp(24px, 3.2vw, 32px); letter-spacing:-.02em; }
  .hub-head p{ margin:6px 0 18px; color:var(--text-dim); }
  .hub-grid{ display:grid; grid-template-columns:repeat(auto-fill, minmax(300px, 1fr)); gap:16px; }
  .ht{ position:relative; display:flex; flex-direction:column; overflow:hidden; border-radius:var(--radius-lg); border:1px solid var(--border); background:color-mix(in srgb, var(--panel) 93%, transparent); box-shadow:var(--shadow), inset 0 1px 0 var(--card-top-light); color:inherit; text-decoration:none; transition:transform .18s ease, border-color .18s ease; }
  .ht:hover{ transform:translateY(-2px); border-color:color-mix(in srgb, var(--cs-p) 45%, var(--border)); }
  .ht-cover{ position:relative; aspect-ratio:16/7; background:linear-gradient(135deg, var(--cs-p), color-mix(in srgb, var(--cs-p) 45%, #000)); overflow:hidden; }
  .ht-cover img{ width:100%; height:100%; object-fit:cover; display:block; }
  .ht-cover::after{ content:""; position:absolute; inset:0; background:linear-gradient(180deg, transparent 45%, rgba(0,0,0,.35)); }
  .ht-pill{ position:absolute; top:10px; left:10px; z-index:1; display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:99px; font-size:11.5px; font-weight:800; letter-spacing:.03em; background:rgba(255,255,255,.92); color:#12161f; }
  .ht-pill i{ width:7px; height:7px; border-radius:50%; background:currentColor; }
  .ht-pill.live{ background:var(--live); color:#fff; } .ht-pill.live i{ animation:htPulse 1.6s ease-in-out infinite; }
  @keyframes htPulse{ 50%{ opacity:.35; } } @media (prefers-reduced-motion:reduce){ .ht-pill.live i{ animation:none; } }
  .ht-body{ position:relative; padding:14px 16px 16px; display:flex; flex-direction:column; gap:6px; }
  .ht-logo{ position:absolute; top:-26px; right:14px; width:52px; height:52px; border-radius:14px; background:#fff; object-fit:contain; box-shadow:0 4px 14px rgba(0,0,0,.25); border:2px solid var(--panel); }
  .ht-name{ font-family:var(--font-display); font-weight:800; font-size:17px; letter-spacing:-.01em; padding-right:58px; line-height:1.25; }
  .ht-meta{ color:var(--text-dim); font-size:12.5px; }
  .ht-stats{ display:flex; gap:14px; margin-top:6px; font-size:12.5px; color:var(--text-dim); }
  .ht-stats b{ color:var(--text); font-weight:800; }
  .ht-go{ margin-top:8px; font-weight:700; color:var(--accent); font-size:13px; }
  .hub-empty{ padding:40px 20px; text-align:center; color:var(--text-dim); border:1px dashed var(--border); border-radius:var(--radius-lg); }`;
    const HUB_SCRIPT = `(function(){
  var cfg = window.__CLIENT_SCORECARD__ || {}, list = window.__HUB__ || [];
  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
  var LABEL = { live: 'Live', ongoing: 'Ongoing', completed: 'Completed', upcoming: 'Upcoming' };
  function when(t){ var f = function(d){ if(!/^\\d{4}-\\d{2}-\\d{2}/.test(d || '')) return ''; var p = d.slice(0, 10).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
    var a = f(t.start), b = f(t.end); return a && b ? a + ' – ' + b : (a || b); }
  function card(t){
    var meta = [t.season, when(t), t.venue].filter(Boolean).join(' · ');
    return '<a class="ht" href="' + esc(cfg.tbase + t.slug) + '">'
      + '<div class="ht-cover">' + (t.cover ? '<img src="' + esc(t.cover) + '" alt="" loading="lazy">' : '') + '<span class="ht-pill ' + esc(t.status) + '"><i></i>' + esc(LABEL[t.status] || '') + '</span></div>'
      + '<div class="ht-body">' + (t.logo ? '<img class="ht-logo" src="' + esc(t.logo) + '" alt="">' : '')
      + '<div class="ht-name">' + esc(t.name) + '</div>' + (meta ? '<div class="ht-meta">' + esc(meta) + '</div>' : '')
      + '<div class="ht-stats"><span><b>' + (t.stats.matches || 0) + '</b> played</span>' + (t.stats.live ? '<span><b>' + t.stats.live + '</b> live</span>' : '') + (t.stats.upcoming ? '<span><b>' + t.stats.upcoming + '</b> upcoming</span>' : '') + '</div>'
      + '<div class="ht-go">Open tournament \\u2192</div></div></a>';
  }
  var order = { live: 0, ongoing: 1, upcoming: 2, completed: 3 };
  function draw(){
    var el = document.getElementById('hub-list'); if(!el) return;
    var l = list.slice().sort(function(a, b){ return (order[a.status] - order[b.status]); });
    el.innerHTML = l.length ? l.map(card).join('') : '<div class="hub-empty">No tournaments yet — they appear here once published.</div>';
  }
  draw();
  setInterval(function(){
    if(document.hidden || !cfg.api) return;
    fetch(cfg.api, { cache: 'no-store' }).then(function(r){ return r.json(); }).then(function(d){ if(d && d.success){ list = d.tournaments || []; draw(); } }).catch(function(){});
  }, 30000);
  var tg = document.getElementById('theme-toggle');
  if(tg) tg.addEventListener('click', function(){ var t = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light'; document.documentElement.setAttribute('data-theme', t); try{ localStorage.setItem('allsportslive-scorecard-theme', t); }catch(e){} });
})();`;

    // The panel's live preview: the real page takes branding from the panel
    // (same site only) and repaints at once — nothing is saved by this.
    const LIVE_SCRIPT = `(function(){
  function q(s){ return document.querySelector(s); }
  function qa(s){ return Array.prototype.slice.call(document.querySelectorAll(s)); }
  function set(el, v){ if(el) el.textContent = v || ''; }
  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
  function src(el, v){ if(!el) return; if(v) el.src = v; else el.removeAttribute('src'); }
  function initials(name, short){ var sh = String(short || '').trim(); if(sh && sh.length <= 3) return sh.toUpperCase();
    var w = String(name || '?').trim().split(/\\s+/).filter(Boolean); if(w.length > 1) return (w[0][0] + w[1][0]).toUpperCase(); return (w[0] || '?').slice(0, 2).toUpperCase(); }
  function same(t, list){ t = String(t || '').trim().toLowerCase(); return !t || list.some(function(n){ return n && String(n).trim().toLowerCase() === t; }); }
  var I = { web: ${JSON.stringify(ICON.web)}, tel: ${JSON.stringify(ICON.tel)}, mail: ${JSON.stringify(ICON.mail)} };
  function chips(web, contact){
    var out = [];
    if(web){ var h = web; try{ h = new URL(/^https?:/i.test(web) ? web : 'https://' + web).hostname.replace(/^www\\./, ''); }catch(e){} out.push('<a class="cs-chip" href="#">' + I.web + esc(h) + '</a>'); }
    String(contact || '').split(/\\s*[,/|;]\\s*/).filter(Boolean).slice(0, 3).forEach(function(p){
      if(/^[^\\s@]+@[^\\s@]+\\.[a-z]{2,}$/i.test(p)) out.push('<a class="cs-chip" href="#">' + I.mail + esc(p) + '</a>');
      else if(/^\\+?[\\d\\s().-]{7,20}$/.test(p) && p.replace(/\\D/g, '').length >= 7) out.push('<a class="cs-chip" href="#">' + I.tel + esc(p) + '</a>');
      else out.push('<span class="cs-chip">' + esc(p) + '</span>');
    });
    return out.join('');
  }
  window.addEventListener('message', function(e){
    if(e.origin !== location.origin || e.source !== window.parent) return;
    var d = e.data; if(!d || d.type !== 'asl-cs-brand' || !d.brand) return;
    var b = d.brand, root = document.documentElement;
    if(/^#[0-9a-f]{6}$/i.test(b.primary || '')){ root.style.setProperty('--cs-p', b.primary); root.style.setProperty('--cs-ink', b.ink || '#fff'); }
    if(/^#[0-9a-f]{6}$/i.test(b.secondary || '')) root.style.setProperty('--cs-s', b.secondary);
    root.style.setProperty('--cs-a', /^#[0-9a-f]{6}$/i.test(b.accent || '') ? b.accent : 'color-mix(in srgb, var(--cs-p) 55%, #ffffff)');
    ['theme','tint','deep'].forEach(function(k){ root.classList.toggle('cs-bg-' + k, b.background === k); });
    ['glass','solid','minimal'].forEach(function(k){ root.classList.toggle('cs-hd-' + k, b.header === k); });
    ['left','center'].forEach(function(k){ root.classList.toggle('cs-logo-' + k, b.logoPosition === k); });
    var name = b.name || 'Client', tour = b.tournament || '';
    var head = same(b.headerText, [name, b.fullName, b.shortName, tour]) ? '' : b.headerText;
    var foot = same(b.footerText, [name, b.fullName, b.shortName]) ? '' : b.footerText;
    var mono = initials(name, b.shortName);
    var nm = q('#brand-text .name'); if(nm){ var pre = (q('#brand-text .name .name-prefix') || {}).textContent || ''; nm.innerHTML = '<span class="name-prefix">' + esc(pre) + '</span>' + esc(name); }
    set(q('#brand-text .tag'), b.tag || tour || head || 'Live match scorecard');
    root.classList.toggle('cs-has-logo', !!b.logo);
    src(q('#brand-id .cs-logo'), b.logo); src(q('footer.cs-foot .cs-me img'), b.logo);
    set(q('#brand-id .cs-mono'), mono); set(q('footer.cs-foot .cs-mini'), mono);
    root.style.setProperty('--cs-logo', b.logo ? 'url("' + String(b.logo).replace(/"/g, '%22') + '")' : 'none');
    var band = q('.cs-band');
    if(band){
      band.classList.toggle('on', !!(b.banner || head));
      band.classList.toggle('has-banner', !!b.banner);
      band.classList.toggle('has-cap', !!(tour || head || b.sponsor));
      band.classList.toggle('has-sponsor', !!b.sponsor);
      src(q('.cs-band .cs-ban img'), b.banner);
      var bg = q('.cs-band .cs-ban-bg'); if(bg) bg.style.backgroundImage = b.banner ? 'url("' + String(b.banner).replace(/"/g, '%22') + '")' : '';
      set(q('.cs-band .cs-tour'), tour); set(q('.cs-band .cs-htext'), head);
    }
    qa('.cs-spon .cs-spon-logo img').forEach(function(im){ src(im, b.sponsor); });
    var f = q('footer.cs-foot');
    if(f){
      f.classList.toggle('has-sponsor', !!b.sponsor);
      set(q('footer.cs-foot .cs-me b'), name); set(q('footer.cs-foot .cs-me em'), tour || 'Live cricket scorecard');
      var links = q('footer.cs-foot .cs-links'); if(links) links.innerHTML = chips(b.website, b.contact);
      var cp = q('footer.cs-foot .cs-foot-text'); if(cp){ if(foot) cp.textContent = foot; else cp.innerHTML = '\\u00a9 ' + new Date().getFullYear() + ' <b>' + esc(name) + '</b>. All rights reserved.'; }
    }
    // a tournament page: its name, logo, about and cover
    var tn = q('#tourney-name'); if(tn && tour) tn.textContent = tour;
    var tl = q('#tourney-hero img.th-logo'); if(tl && b.tLogo) tl.src = b.tLogo;
    var ab = q('#tourney-extra .th-about'); if(ab && b.description) ab.textContent = b.description;
    var cv = q('#tourney-hero .tcover-media img'); if(cv && b.cover) cv.src = b.cover;
    if(window.__CLIENT_SCORECARD__ && window.__CLIENT_SCORECARD__.brand) window.__CLIENT_SCORECARD__.brand.name = name;
    document.title = (tour && q('#tourney-name') ? tour : document.title.replace(/ — [^—]*$/, '')) + ' — ' + name;
  });
  try{ window.parent.postMessage({ type: 'asl-cs-ready' }, location.origin); }catch(e){}
})();`;

    /* ---------------------- the client's look, on every page ---------------------- */
    // What a page shows of the client — and, on a tournament's pages, of that
    // tournament (its name, logo, cover, sponsor, its own header / footer line
    // and colours, where they are set; the client's otherwise).
    function brandModel(client, ct, league) {
        const s = clientSummary(client);
        const m = { ...s, fullName: s.name, name: s.displayName || s.name, colors: { ...s.colors } };
        if (ct) {
            const o = ct.overrides || {};
            m.tournamentName = o.displayName || (league && league.displayName) || s.tournamentName || '';
            if (o.headerText) m.headerText = o.headerText;
            if (o.footerText) m.footerText = o.footerText;
            const col = o.colors || {};
            ['primary', 'secondary', 'accent'].forEach(k => { if (COLOR_RE.test(col[k] || '')) m.colors[k] = col[k]; });
            m.sponsorUrl = tImageUrl(ct, 'sponsor') || s.sponsorUrl;
            m.coverUrl = tImageUrl(ct, 'cover');
            m.bannerUrl = m.coverUrl || s.bannerUrl;
            m.tLogoUrl = tImageUrl(ct, 'logo');
            m.sponsorBannerUrl = tImageUrl(ct, 'sponsorBanner');
            m.description = o.description || '';
        }
        m.headerText = meaningful(m.headerText, [m.name, s.name, s.shortName, m.tournamentName]) ? m.headerText : '';
        m.footerText = meaningful(m.footerText, [m.name, s.name, s.shortName]) ? m.footerText : '';
        m.mono = initials(m.name, s.shortName);
        return m;
    }
    // the addresses of a client's pages, on the domain the visitor came in on
    function pageBase(req, client, ct) {
        const onHost = !!clientIdForHost(req);
        const root = onHost ? '' : `/client/${client.slug}`;
        return { onHost, hub: onHost ? '/' : `${root}/tournaments`, t: ct ? `${root}/tournament/${ct.slug}` : '' };
    }
    function brandInner(m, prefix, tag) {
        return `<img class="cs-logo"${m.logoUrl ? ` src="${esc(m.logoUrl)}"` : ''} width="36" height="36" alt="${esc(m.name)}">
    <span class="cs-mono" aria-hidden="true">${esc(m.mono)}</span>
    <div id="brand-text">
      <span class="name"><span class="name-prefix">${esc(prefix || '')}</span>${esc(m.name)}</span>
      <span class="tag">${esc(tag || m.tournamentName || m.headerText || 'Live match scorecard')}</span>
    </div>`;
    }
    // The card under the brand bar: a banner (always whole), the tournament,
    // a header line, the sponsor — and on a tournament's match, the way back.
    function bandHtml(m, o) {
        o = o || {};
        const banner = o.banner === undefined ? m.bannerUrl : o.banner;
        const showCap = !!(m.tournamentName || m.headerText || m.sponsorUrl);
        const on = !!(banner || m.headerText || o.crumbs || o.force);
        const cls = ['cs-band', on ? 'on' : '', banner ? 'has-banner' : '', showCap ? 'has-cap' : '', m.sponsorUrl ? 'has-sponsor' : '', o.crumbs ? 'has-crumbs' : ''].filter(Boolean).join(' ');
        const sponsor = `<span class="cs-spon"><span>Sponsored by</span><span class="cs-spon-logo"><img${m.sponsorUrl ? ` src="${esc(m.sponsorUrl)}"` : ''} alt="Sponsor"></span></span>`;
        return `<section class="${cls}" aria-label="${esc(m.tournamentName || m.name)}"><div class="cs-card">
  ${o.crumbs ? `<div class="cs-crumbs">${o.crumbs}</div>` : ''}
  <div class="cs-ban"><span class="cs-ban-bg"${banner ? ` style="background-image:url('${esc(banner)}')"` : ''}></span><img${banner ? ` src="${esc(banner)}"` : ''} alt="${esc(m.tournamentName || m.name)}"></div>
  <div class="cs-cap"><div class="cs-id"><span class="cs-bar" aria-hidden="true"></span><div class="cs-tt"><b class="cs-tour">${esc(m.tournamentName)}</b><span class="cs-htext">${esc(m.headerText)}</span></div></div>${sponsor}</div>
</div></section>\n`;
    }
    function footerHtml(m) {
        const year = new Date().getFullYear();
        return `<footer class="cs-foot${m.sponsorUrl ? ' has-sponsor' : ''}" role="contentinfo"><div class="cs-row">
  <a class="cs-me"${m.website ? ` href="${esc(m.website)}" target="_blank" rel="noopener"` : ''}><img${m.logoUrl ? ` src="${esc(m.logoUrl)}"` : ''} alt="" width="26" height="26"><span class="cs-mini" aria-hidden="true">${esc(m.mono)}</span><b>${esc(m.name)}</b><em>${esc(m.tournamentName || 'Live cricket scorecard')}</em></a>
  <nav class="cs-links" aria-label="Contact">${contactChips(m.website, m.contact)}</nav>
  <span class="cs-spon"><span>Sponsored by</span><span class="cs-spon-logo"><img${m.sponsorUrl ? ` src="${esc(m.sponsorUrl)}"` : ''} alt="Sponsor"></span></span>
  <small class="cs-copy cs-foot-text">${m.footerText ? esc(m.footerText) : `© ${year} <b>${esc(m.name)}</b>. All rights reserved.`}</small>
</div></footer>
<script>${STICK_SCRIPT}</script>`;
    }
    // <head>: the page's own data + robots / canonical / social preview + the client's colours
    function headHtml(req, m, o) {
        const base = absBase(req);
        const st = m.style;
        const htmlClasses = [`cs-bg-${st.background}`, `cs-hd-${st.header}`, `cs-logo-${st.logoPosition}`, m.logoUrl ? 'cs-has-logo' : ''].filter(Boolean);
        const ogImage = o.ogImage ? (/^https?:\/\//.test(o.ogImage) ? o.ogImage : base + o.ogImage) : '';
        return [
            `<script>window.__CLIENT_SCORECARD__=${jsonForScript(o.config)};document.documentElement.classList.add(${htmlClasses.map(c => JSON.stringify(c)).join(',')});</script>`,
            `<meta name="robots" content="${o.indexable ? 'index,follow' : 'noindex,nofollow'}">`,
            o.canonical ? `<link rel="canonical" href="${esc(o.canonical)}">` : '',
            `<meta property="og:type" content="website">`,
            `<meta property="og:title" content="${esc(o.title)}">`,
            `<meta property="og:description" content="${esc(o.desc)}">`,
            o.canonical ? `<meta property="og:url" content="${esc(o.canonical)}">` : '',
            `<meta property="og:site_name" content="${esc(m.name)}">`,
            ogImage ? `<meta property="og:image" content="${esc(ogImage)}">` : '',
            ogImage ? `<meta property="og:image:alt" content="${esc(m.tournamentName || m.name)}">` : '',
            `<meta name="twitter:card" content="${o.largeImage ? 'summary_large_image' : 'summary'}">`,
            `<meta name="twitter:title" content="${esc(o.title)}">`,
            `<meta name="twitter:description" content="${esc(o.desc)}">`,
            ogImage ? `<meta name="twitter:image" content="${esc(ogImage)}">` : '',
            `<meta name="theme-color" content="${esc(m.colors.primary)}">`,
            m.logoUrl ? `<link rel="icon" href="${esc(m.logoUrl)}">` : `<link rel="icon" href="data:,">`,
            `<style id="cs-brand">${brandCss(m)}${m.logoUrl ? `\n  html:root:root{ --cs-logo:url("${esc(m.logoUrl)}"); }` : ''}\n  #brand-id{ color:inherit; text-decoration:none; }\n</style>`,
            o.preview ? `<script>${LIVE_SCRIPT}</script>` : ''
        ].filter(Boolean).join('\n');
    }
    const brandConfig = (m) => ({ name: m.name, website: m.website || '', tournament: m.tournamentName || '' });
    async function seoFor(req, client, path) {
        const domains = await domainsOf(client.clientId);
        const primary = primaryHost(domains);
        const host = hostOf(req);
        const onClientHost = !!clientIdForHost(req);
        return {
            canonical: primary ? `https://${primary}${path}` : `${absBase(req)}${onClientHost ? path : `/client/${client.slug}${path}`}`,
            indexable: onClientHost && !!(client.seo && client.seo.indexable) && primary === host
        };
    }

    // A match scorecard in the client's branding — one shared on its own
    // (opts.link), or one of a client tournament's matches (opts.ct: with the
    // tournament's look and the way back to it).
    async function brandedPage(req, opts) {
        const { link, client, match, preview, api, ct, league } = opts;
        const m = brandModel(client, ct, league);
        const b = pageBase(req, client, ct);
        const teams = match && match.teamA && match.teamB
            ? `${(match.teamA.name || match.teamA.short || 'Team A')} vs ${(match.teamB.name || match.teamB.short || 'Team B')}`
            : (link.label || '');
        const title = teams ? `${teams} — ${ct ? m.tournamentName + ' — ' : ''}${m.name}` : `Live Scorecard — ${m.name}`;
        const tour = m.tournamentName || '';
        let status = 'Live cricket scorecard';
        if (match && finished(match)) status = str(match.matchResultText || match.resultText || 'Final scorecard', 120);
        else if (match && notStarted(match)) status = `Upcoming${fixtureWhen(match) ? ' · ' + fixtureWhen(match) : ''}`;
        else if (match) status = `LIVE · ${scoreText(match.scoreA)}${match.scoreB && (match.scoreB.runs || match.scoreB.wickets) ? ' · ' + scoreText(match.scoreB) : ''}`;
        const desc = `${tour ? tour + ' · ' : ''}${status} — ${m.name}`;
        const seo = preview ? { canonical: '', indexable: false } : await seoFor(req, client, ct ? `/tournament/${ct.slug}/match/${link.matchId}` : `/match/${link.code}`);
        const config = { code: link.code || '', matchId: link.matchId, api, preview: !!preview, brand: brandConfig(m) };
        if (ct) config.tournament = { code: ct.code, name: tour, base: b.t, hub: b.hub, api: `/api/public/client-tournament/${opts.ref || ct.code}` };
        const head = headHtml(req, m, { config, title, desc, canonical: seo.canonical, indexable: seo.indexable, ogImage: m.bannerUrl || m.logoUrl, largeImage: !!m.bannerUrl, preview });
        const brandHref = ct ? ` href="${esc(b.hub)}"` : (m.website ? ` href="${esc(m.website)}" target="_blank" rel="noopener"` : '');
        const brandBlock = `<a id="brand-id"${brandHref}>
    ${brandInner(m, 'Scorecard by ')}
  </a>`;
        const visit = m.website ? `<a class="visit-btn" href="${esc(m.website)}" target="_blank" rel="noopener">Visit Website ↗</a>` : '';
        const crumbs = ct ? `<nav aria-label="You are here"><a href="${esc(b.hub)}">${esc(m.name)}</a><span class="sep">›</span><a href="${esc(b.t)}">${esc(tour)}</a><span class="sep">›</span><b>${esc(teams || 'Match')}</b></nav><a class="cs-back" href="${esc(b.t)}">← Back to tournament</a>` : '';
        let html = basePage('cricket-scorecard.html');
        html = replaceOnce(html, /<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`);
        html = replaceOnce(html, /<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(desc)}">`);
        html = replaceOnce(html, '<meta charset="UTF-8">', `<meta charset="UTF-8">\n${head}`);
        html = replaceOnce(html, /<a id="brand-id"[\s\S]*?<\/a>/, brandBlock);
        html = replaceOnce(html, /<a class="visit-btn"[^>]*>[\s\S]*?<\/a>/, visit);
        html = replaceOnce(html, '<div id="wrap"', `${bandHtml(m, { crumbs })}<div id="wrap"`);
        html = replaceOnce(html, /<footer class="asl-foot" data-asl-footer><\/footer>/, footerHtml(m));
        html = replaceOnce(html, /<script src="\/asl-footer\.js[^"]*"[^>]*><\/script>/, '');
        html = html.replace(/aria-label="AllSportsLive"/g, `aria-label="${esc(m.name)}"`);
        return { html, indexable: seo.indexable };
    }

    // A client's tournament page: the AllSportsLive tournament page itself
    // (score-tournament.html — same sections, same data, same live refresh),
    // in the client's branding, reading /api/public/client-tournament/<code>.
    async function tournamentPage(req, opts) {
        const { client, ct, league, preview, ref } = opts;
        const m = brandModel(client, ct, league);
        const b = pageBase(req, client, ct);
        const tname = m.tournamentName;
        const title = `${tname} — ${m.name}`;
        const desc = `${tname}: fixtures, live scores, results, points table and player statistics — ${m.name}`;
        const seo = preview ? { canonical: '', indexable: false } : await seoFor(req, client, `/tournament/${ct.slug}`);
        const th = league && league.thumb && /^https:\/\//.test(league.thumb.url || '') ? league.thumb.url : '';
        const ogImage = m.coverUrl || th || m.tLogoUrl || m.logoUrl;
        const config = { code: ct.code, api: `/api/public/client-tournament/${ref || ct.code}`, preview: !!preview, brand: brandConfig(m),
            tournament: { code: ct.code, name: tname, base: b.t, hub: b.hub, api: `/api/public/client-tournament/${ref || ct.code}` } };
        const head = headHtml(req, m, { config, title, desc, canonical: seo.canonical, indexable: seo.indexable, ogImage, largeImage: !!(m.coverUrl || th), preview });
        const brandBlock = `<a id="brand-id" href="${esc(b.hub)}">
    ${brandInner(m, '')}
  </a>`;
        let html = basePage('score-tournament.html');
        html = replaceOnce(html, /<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`);
        html = replaceOnce(html, /<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(desc)}">`);
        html = replaceOnce(html, '<meta charset="UTF-8">', `<meta charset="UTF-8">\n${head}`);
        html = replaceOnce(html, /<div id="brand-id">[\s\S]*?<div id="brand-text">[\s\S]*?<\/div>\s*<\/div>/, brandBlock);
        // under the cover: the tournament's own line and sponsor (the cover is the picture)
        html = replaceOnce(html, '<div id="wrap">', `${bandHtml(m, { banner: m.sponsorBannerUrl || '' })}<div id="wrap">`);
        html = replaceOnce(html, /<footer class="asl-foot" data-asl-footer><\/footer>/, footerHtml(m));
        html = replaceOnce(html, /<script src="\/asl-footer\.js[^"]*"[^>]*><\/script>/, '');
        return { html, indexable: seo.indexable };
    }

    // The client's tournaments, on one page (the client domain's home page).
    async function hubData(client) {
        const cts = await ctCol.find({ clientId: client.clientId, published: { $ne: false } }).sort({ updatedAt: -1 }).toArray();
        const out = [];
        for (const ct of cts) {
            const league = await leagueOf(ct.ownerUid, ct.leagueKey);
            if (!league) continue;
            const st = await tournamentStats(ct.ownerUid, ct.leagueKey, league, ct.hiddenMatches);
            const info = league.info || {};
            const th = league.thumb && /^https:\/\//.test(league.thumb.url || '') ? league.thumb.url : '';
            const logo = tImageUrl(ct, 'logo') || (/^https:\/\//.test(info.logoUrl || '') ? info.logoUrl : '');
            out.push({ slug: ct.slug, name: (ct.overrides && ct.overrides.displayName) || league.displayName || ct.leagueKey, season: str(info.season, 40),
                start: str(info.startDate, 20), end: str(info.endDate, 20), venue: str([info.venue, info.city].filter(Boolean).join(', '), 80),
                status: tournamentStatus(st, league), stats: st, cover: tImageUrl(ct, 'cover') || th, logo });
        }
        return out;
    }
    async function hubPage(req, client) {
        const m = brandModel(client);
        const b = pageBase(req, client);
        const list = await hubData(client);
        const seo = await seoFor(req, client, '/tournaments');
        const title = `Tournaments — ${m.name}`;
        const desc = `Live scores, fixtures, results and points tables of ${m.name}'s cricket tournaments.`;
        const config = { hub: true, api: `/api/public/client-hub/${client.clientId}`, tbase: b.onHost ? '/tournament/' : `/client/${client.slug}/tournament/`, brand: brandConfig(m) };
        const head = headHtml(req, m, { config, title, desc, canonical: seo.canonical, indexable: seo.indexable, ogImage: m.bannerUrl || m.logoUrl, largeImage: !!m.bannerUrl });
        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
${head}
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Sora:wght@600;700;800&family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<script>(function(){ var t = null; try{ t = localStorage.getItem('allsportslive-scorecard-theme'); }catch(e){} if(t !== 'light' && t !== 'dark') t = (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark'; document.documentElement.setAttribute('data-theme', t); })();</script>
<style>${HUB_CSS}</style>
</head>
<body>
<div id="brandbar">
  <a id="brand-id" href="${esc(b.hub)}">
    ${brandInner(m, '', 'Tournaments & live scores')}
  </a>
  <div id="brand-actions">${m.website ? `<a class="visit-btn" href="${esc(m.website)}" target="_blank" rel="noopener">Visit Website ↗</a>` : ''}<button class="icon-btn" id="theme-toggle" type="button" aria-label="Light or dark">◐</button></div>
</div>
${bandHtml({ ...m, tournamentName: '' }, { banner: m.bannerUrl })}
<main id="wrap">
  <div class="hub-head"><h1>Tournaments</h1><p>Live scores, fixtures, results and points tables.</p></div>
  <div id="hub-list" class="hub-grid"></div>
</main>
${footerHtml({ ...m, tournamentName: '' })}
<script>window.__HUB__=${jsonForScript(list)};</script>
<script>${HUB_SCRIPT}</script>
</body>
</html>`;
    }

    function notAvailable(res, status, what) {
        res.status(status || 404).set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex').type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Not available</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1020;color:#e8eef6;font:500 15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px}main{max-width:420px;text-align:center}h1{font-size:20px;margin:0 0 8px}p{color:#9aa6b8;margin:0}</style></head>
<body><main><h1>This ${what || 'scorecard'} is not available</h1><p>The link may have been switched off or replaced. Please ask the organiser for the current link.</p></main></body></html>`);
    }
    const sendPage = (res, page, noStore) => {
        res.set('Cache-Control', noStore ? 'no-store' : 'no-cache, no-store, must-revalidate');
        if (!page.indexable) res.set('X-Robots-Tag', 'noindex');
        res.type('html').send(page.html);
    };

    async function servePage(req, res, code, slug) {
        try {
            const r = await resolveLink(code);
            if (!r || !hostAllows(req, r.client)) return notAvailable(res);
            // an older /client/<name>/ in front of a valid code: the code decides — send it to the current name
            if (slug !== undefined && slug !== r.client.slug) return res.redirect(302, `/client/${r.client.slug}/match/${r.link.code}`);
            const match = await linkedRecord(r.link).catch(() => null);
            sendPage(res, await brandedPage(req, { link: r.link, client: r.client, match, api: `/api/public/client/${r.link.code}` }));
        } catch (err) {
            console.log('Client scorecard page error:', err);
            notAvailable(res, 500);
        }
    }
    const lower = (s) => String(s || '').toLowerCase();
    app.get('/client/:slug/match/:code', (req, res, next) => { if (!enabled()) return next(); servePage(req, res, req.params.code, lower(req.params.slug)); });
    app.get('/c/:slug/m/:code', (req, res, next) => { if (!enabled()) return next(); servePage(req, res, req.params.code, lower(req.params.slug)); });
    app.get(['/match/:code', '/m/:code'], (req, res, next) => {
        if (!enabled() || !clientIdForHost(req)) return next();
        servePage(req, res, req.params.code);
    });
    app.get('/client-preview/:token', async (req, res, next) => {
        if (!enabled()) return next();
        try {
            const r = await resolvePreview(req.params.token);
            if (!r || clientIdForHost(req)) return notAvailable(res);
            if (r.ct) {
                const league = await leagueOf(r.ct.ownerUid, r.ct.leagueKey);
                if (!league) return notAvailable(res, 404, 'tournament');
                return sendPage(res, await tournamentPage(req, { client: r.client, ct: r.ct, league, preview: true, ref: req.params.token }), true);
            }
            const match = await linkedRecord(r.link).catch(() => null);
            sendPage(res, await brandedPage(req, { link: r.link, client: r.client, match, preview: true, api: `/api/public/client-preview/${req.params.token}` }), true);
        } catch (err) {
            console.log('Client preview page error:', err);
            notAvailable(res, 500);
        }
    });

    /* --------------------------- tournament: public --------------------------- */
    const tournamentCache = new Map(); // code -> { expiresAt, payload }
    // A live client tournament page by its code (or a signed preview of one):
    // { ct, client, league } — or null when it is not (or no longer) public.
    async function resolveTournamentRef(ref, req) {
        if (!enabled()) return null;
        await D.whenReady();
        if (!collections()) return null;
        await ready;
        let ct = null, client = null, preview = false;
        if (String(ref || '').includes('.')) {
            const r = await resolvePreview(ref);
            if (!r || !r.ct || clientIdForHost(req)) return null;
            ({ ct, client } = r); preview = true;
        } else {
            if (!CODE_RE.test(String(ref || ''))) return null;
            ct = await ctCol.findOne({ code: String(ref) });
            if (!ct || ct.published === false) return null;
            client = await clientsCol.findOne({ clientId: ct.clientId, archived: { $ne: true } });
            if (!client || client.active === false) return null;
            if (!hostAllows(req, client)) return null;
        }
        const league = await leagueOf(ct.ownerUid, ct.leagueKey);
        if (!league) return null;
        return { ct, client, league, preview };
    }
    function lighten(hex, amt) {
        const [r, g, b] = hexToRgb(hex).map(v => Math.round(v + (255 - v) * amt));
        return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
    }
    async function tournamentPayload(r) {
        // (🧊 a new key when the owner's global publishing freeze goes on or off)
        const key = `${r.ct.code}|${r.ct.updatedAt || 0}|${r.client.updatedAt || 0}|${D.publishGeneration ? D.publishGeneration() : 0}`;
        const hit = tournamentCache.get(key);
        if (hit && hit.expiresAt > Date.now()) return hit.payload;
        const raw = await D.buildPublicTournamentPayload(r.league);
        const m = brandModel(r.client, r.ct, r.league);
        const out = { ...raw, displayName: m.tournamentName, info: { ...(raw.info || {}) }, client: { name: m.name } };
        if (m.tLogoUrl) out.info.logoUrl = m.tLogoUrl;
        if (m.description) out.info.description = m.description;
        const hidden = new Set(r.ct.hiddenMatches || []);
        if (hidden.size) out.matches = (raw.matches || []).filter(x => !hidden.has(x.matchId));
        // the page takes its colours from its picture: the client's colours instead
        const P = m.colors.primary, A = COLOR_RE.test(m.colors.accent || '') ? m.colors.accent : lighten(P, 0.35);
        const base = raw.thumb ? { ...raw.thumb } : { url: '', x: 50, y: 50 };
        out.thumb = m.coverUrl ? { url: m.coverUrl, x: 50, y: 50, w: null, h: null, palette: [P, A] } : { ...base, palette: [P, A] };
        if (tournamentCache.size > 500) tournamentCache.clear();
        tournamentCache.set(key, { payload: out, expiresAt: Date.now() + 4000 });
        return out;
    }
    const tFound = (res) => res.status(404).json({ success: false, error: 'Tournament not found' });
    app.get('/api/public/client-tournament/:ref', safely('Client tournament data', async (req, res) => {
        const r = await resolveTournamentRef(req.params.ref, req);
        if (!r) return tFound(res);
        res.set('Cache-Control', 'no-store');
        res.json(await tournamentPayload(r));
    }));
    // the same player / clip / highlights routes as the AllSportsLive page, for this tournament
    const viaHandler = (name) => safely(`Client tournament ${name}`, async (req, res) => {
        const r = await resolveTournamentRef(req.params.ref, req);
        if (!r) return tFound(res);
        const h = D.publicTournamentHandlers()[name];
        if (!h) return res.status(503).json({ success: false, error: 'Not available' });
        req.csTournamentDoc = r.league;
        req.params.token = `client-${r.ct.code}`;
        return h(req, res);
    });
    app.get('/api/public/client-tournament/:ref/players', viaHandler('players'));
    app.get('/api/public/client-tournament/:ref/player-clips', viaHandler('playerClips'));
    app.post('/api/public/client-tournament/:ref/highlights/compile', json, viaHandler('compile'));
    app.post('/api/public/client-tournament/:ref/highlights/compile-all-players', json, viaHandler('compileAllPlayers'));
    // one of its matches: only a (visible) match of this very tournament
    async function tournamentMatchRef(r, matchId) {
        if (!MATCH_ID_RE.test(String(matchId || '')) || (r.ct.hiddenMatches || []).includes(matchId)) return null;
        const col = D.matchRecords();
        const rec = col ? await col.findOne({ ownerUid: r.ct.ownerUid, leagueKey: r.ct.leagueKey, matchId }, { projection: { matchId: 1, roomId: 1, teamA: 1, teamB: 1 } }) : null;
        const live = ((r.league.liveMatches) || []).find(lm => lm && lm.matchId === matchId);
        if (!rec && !live) return null;
        const t = rec && rec.teamA && rec.teamB ? `${rec.teamA.name || rec.teamA.short || 'Team A'} vs ${rec.teamB.name || rec.teamB.short || 'Team B'}` : '';
        return { code: '', ownerUid: r.ct.ownerUid, matchId, leagueKey: r.ct.leagueKey, roomId: (rec && rec.roomId) || (live && live.roomId) || null, label: t };
    }
    app.get('/api/public/client-tournament/:ref/m/:matchId/match', safely('Client tournament match', async (req, res) => {
        const r = await resolveTournamentRef(req.params.ref, req);
        const link = r && await tournamentMatchRef(r, req.params.matchId);
        if (!link) return notFoundJson(res);
        await sendMatch(res, link);
    }));
    app.get('/api/public/client-tournament/:ref/m/:matchId/balls', safely('Client tournament balls', async (req, res) => {
        const r = await resolveTournamentRef(req.params.ref, req);
        const link = r && await tournamentMatchRef(r, req.params.matchId);
        if (!link) return notFoundJson(res);
        await sendBalls(res, link);
    }));
    app.get('/api/public/client-tournament-image/:code/:kind', async (req, res) => {
        if (!enabled() || !T_IMAGE_KINDS.includes(req.params.kind) || !CODE_RE.test(String(req.params.code || ''))) return res.status(404).end();
        await D.whenReady();
        if (!collections()) return res.status(404).end();
        const ct = await ctCol.findOne({ code: String(req.params.code) }, { projection: { [`images.${req.params.kind}`]: 1 } });
        const img = ct && ct.images && ct.images[req.params.kind];
        if (!img || !img.data) return res.status(404).end();
        res.set('Content-Type', img.mime).set('Cache-Control', 'public, max-age=86400').set('X-Content-Type-Options', 'nosniff');
        res.send(Buffer.from(img.data, 'base64'));
    });
    app.get('/api/public/client-hub/:clientId', safely('Client hub', async (req, res) => {
        await D.whenReady();
        if (!enabled() || !collections()) return res.status(404).json({ success: false });
        await ready;
        const client = await clientsCol.findOne({ clientId: String(req.params.clientId), archived: { $ne: true } });
        if (!client || client.active === false || !hostAllows(req, client)) return res.status(404).json({ success: false, error: 'Not found' });
        res.set('Cache-Control', 'no-store').json({ success: true, tournaments: await hubData(client) });
    }));

    // the pages — by the client's name on allsportslivestreams.com, or bare on its own domain
    async function clientBySlug(slug) {
        await D.whenReady();
        if (!enabled() || !collections()) return null;
        await ready;
        const sl = lower(slug);
        return (await clientsCol.findOne({ slug: sl, archived: { $ne: true } })) || (await clientsCol.findOne({ previousSlugs: sl, archived: { $ne: true } }));
    }
    async function tournamentBySlug(client, tslug) {
        const sl = lower(tslug);
        return (await ctCol.findOne({ clientId: client.clientId, slug: sl })) || (await ctCol.findOne({ clientId: client.clientId, previousSlugs: sl }));
    }
    // GET a client page: kind 'hub' | 'tournament' | 'match'
    async function serveClientPage(req, res, client, kind, tslug, matchId) {
        try {
            if (!client || client.active === false || !hostAllows(req, client)) return notAvailable(res, 404, kind === 'match' ? 'scorecard' : 'page');
            const b = pageBase(req, client);
            const root = b.onHost ? '' : `/client/${client.slug}`;
            if (!b.onHost && req.params.cslug && lower(req.params.cslug) !== client.slug) return res.redirect(302, req.originalUrl.replace(/^\/client\/[^/]+/, `/client/${client.slug}`));
            if (kind === 'hub') {
                const list = await hubData(client);
                if (!list.length && b.onHost) return client.website ? res.redirect(302, client.website) : notAvailable(res, 404, 'page');
                res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
                const seo = await seoFor(req, client, '/tournaments');
                if (!seo.indexable) res.set('X-Robots-Tag', 'noindex');
                return res.type('html').send(await hubPage(req, client));
            }
            const ct = await tournamentBySlug(client, tslug);
            if (!ct || ct.published === false) return notAvailable(res, 404, kind === 'match' ? 'scorecard' : 'tournament');
            if (ct.slug !== lower(tslug)) return res.redirect(302, `${root}/tournament/${ct.slug}${kind === 'match' ? `/match/${encodeURIComponent(matchId)}` : ''}`);
            const league = await leagueOf(ct.ownerUid, ct.leagueKey);
            if (!league) return notAvailable(res, 404, 'tournament');
            if (kind === 'tournament') return sendPage(res, await tournamentPage(req, { client, ct, league }));
            const r = { ct, client, league };
            const link = await tournamentMatchRef(r, matchId);
            if (!link) return notAvailable(res);
            const match = await linkedRecord(link).catch(() => null);
            sendPage(res, await brandedPage(req, { link, client, match, ct, league, api: `/api/public/client-tournament/${ct.code}/m/${encodeURIComponent(matchId)}` }));
        } catch (err) {
            console.log('Client page error:', err);
            notAvailable(res, 500, 'page');
        }
    }
    app.get('/client/:cslug/tournaments', async (req, res, next) => { if (!enabled()) return next(); serveClientPage(req, res, await clientBySlug(req.params.cslug), 'hub'); });
    app.get('/client/:cslug/tournament/:tslug', async (req, res, next) => { if (!enabled()) return next(); serveClientPage(req, res, await clientBySlug(req.params.cslug), 'tournament', req.params.tslug); });
    app.get('/client/:cslug/tournament/:tslug/match/:matchId', async (req, res, next) => { if (!enabled()) return next(); serveClientPage(req, res, await clientBySlug(req.params.cslug), 'match', req.params.tslug, req.params.matchId); });
    const hostClient = async (req) => { const id = clientIdForHost(req); return id ? clientsCol.findOne({ clientId: id, archived: { $ne: true } }) : null; };
    app.get('/tournaments', async (req, res, next) => { if (!enabled() || !clientIdForHost(req)) return next(); serveClientPage(req, res, await hostClient(req), 'hub'); });
    app.get('/tournament/:tslug', async (req, res, next) => { if (!enabled() || !clientIdForHost(req)) return next(); serveClientPage(req, res, await hostClient(req), 'tournament', req.params.tslug); });
    app.get('/tournament/:tslug/match/:matchId', async (req, res, next) => { if (!enabled() || !clientIdForHost(req)) return next(); serveClientPage(req, res, await hostClient(req), 'match', req.params.tslug, req.params.matchId); });

    /* --------------------- the guard on a client's domain --------------------- */
    // What a client's pages need, and nothing else.
    const OPEN_PREFIXES = ['/socket.io/', '/api/public/client/', '/api/public/client-image/', '/api/public/client-tournament/', '/api/public/client-tournament-image/', '/api/public/client-hub/', '/api/scorecard-viewers/', '/api/stats/player/', '/api/highlights/compile', '/.well-known/asl-client-domain/'];
    const GET_PREFIXES = ['/api/clips/'];
    const STATIC_EXT = /\.(?:js|css|png|jpe?g|webp|gif|svg|woff2?|ttf|otf)$/i;
    async function hostGuard(req, res, next) {
        if (!enabled()) return next();
        const clientId = clientIdForHost(req);
        if (!clientId) return next();
        const p = req.path;
        if (/^\/(?:match|m)\/[^/]+\/?$/.test(p)) return next();
        if (/^\/tournaments\/?$/.test(p) || /^\/tournament\/[^/]+(?:\/match\/[^/]+)?\/?$/.test(p)) return next();
        if (OPEN_PREFIXES.some(x => p.startsWith(x))) return next();
        if ((req.method === 'GET' || req.method === 'HEAD') && GET_PREFIXES.some(x => p.startsWith(x))) return next();
        if ((req.method === 'GET' || req.method === 'HEAD') && STATIC_EXT.test(p) && !p.includes('..')) return next();
        if (p === '/' || p === '/favicon.ico' || p === '/robots.txt') {
            try {
                const c = collections() ? await clientsCol.findOne({ clientId, archived: { $ne: true } }) : null;
                if (p === '/robots.txt') {
                    const host = hostOf(req);
                    const d = domainsCol ? await domainsCol.findOne({ hostname: host }) : null;
                    const open = !!(c && c.seo && c.seo.indexable && c.active !== false && d && d.status === 'connected');
                    return res.type('text').set('Cache-Control', 'public, max-age=3600').send(open ? 'User-agent: *\nAllow: /match/\nAllow: /tournament/\nAllow: /tournaments\nDisallow: /api/\nDisallow: /m/\n' : 'User-agent: *\nDisallow: /\n');
                }
                if (c && p === '/favicon.ico') { const u = imageUrl(c, 'logo'); return u ? res.redirect(302, u) : res.status(404).end(); }
                // the home page: the client's tournaments (else its own website)
                if (c) return serveClientPage(req, res, c, 'hub');
            } catch (e) { /* fall through */ }
        }
        return notAvailable(res, 404, 'page');
    }

    return { hostGuard, _refreshHosts: refreshHosts };
}

module.exports = { setup, _testHooks: hooks, _internals: { slugify, cleanHost, cleanWebsite, contrastInk, newCode, hostProblem, isMainDomain } };
