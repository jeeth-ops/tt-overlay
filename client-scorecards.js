/* 🏷️ CLIENT SCORECARDS — a client-branded copy of a match's public scorecard.

   A client (an organiser who hired AllSportsLive to score their tournament)
   gets a link to the SAME match, the SAME live score, the SAME deliveries and
   the SAME clips — dressed in their own name, logo and colours instead of
   AllSportsLive's. Nothing is scored twice and nothing is copied:

     clients       one branding profile per client (name, logo, colours, …)
     clientLinks   one row per shared match: { code, clientId, matchId, … }
                   — a pointer to the match, never a copy of its scores

   The page is cricket-scorecard.html itself, served with the client's
   branding put in on the server (title, preview tags, brand bar, footer) and
   window.__CLIENT_SCORECARD__ telling it where its data comes from:

     /c/<client>/m/<code>                 on allsportslivestreams.com
     https://<client domain>/m/<code>     on a domain/subdomain set on the client

   Its data comes from /api/public/client/<code>/match and …/balls — the same
   matchRecords document and ball log every other scorecard reads, with the
   account behind the match taken out (see publicMatchRecord in server.js).
   Clips are the existing /api/clips/* routes, unchanged.

   Who can manage clients: only a signed-in account (a verified Firebase ID
   token — not a uid typed into a URL) that is one of the authorized creator
   accounts. Each account sees and links only its own clients and matches.

   On a client's own domain only the client scorecard and what it needs are
   answered (hostGuard): never the homepage, the panels, the admin portal or
   any other API.

   CLIENT_SCORECARDS_ENABLED=false (environment) turns the whole feature off:
   every route below then answers 404 and the domain guard steps aside. */
'use strict';

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_IMAGE_BYTES = 700 * 1024;        // one logo / sponsor / banner, decoded
const IMAGE_KINDS = ['logo', 'sponsor', 'banner'];
const IMAGE_MIME = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const HOST_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const CODE_RE = /^[A-Za-z0-9]{6,32}$/;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,40}[a-z0-9])?$/;
const DEFAULT_COLORS = { primary: '#22c55e', secondary: '#0f172a', accent: '' };
// Never a client's domain: the site's own addresses (a client on one of these
// would take the real website over).
const RESERVED_HOSTS = new Set(['allsportslivestreams.com', 'www.allsportslivestreams.com', 'auth.allsportslivestreams.com', 'localhost']);

function enabled() {
    return String(process.env.CLIENT_SCORECARDS_ENABLED || '').toLowerCase() !== 'false';
}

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
    s = s.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '').replace(/\.$/, '');
    return s;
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
function overText(sc) {
    if (!sc) return '';
    if (sc.overs !== undefined && sc.overs !== null && sc.overs !== '') {
        const o = String(sc.overs);
        if (sc.balls !== undefined && !o.includes('.') && Number(sc.balls) % 6) return `${Math.floor(Number(sc.balls) / 6)}.${Number(sc.balls) % 6}`;
        return o;
    }
    return '';
}

function setup(o) {
    const { app, rootDir } = o;
    const D = o.deps; // getters, read at request time (server.js assigns them after Mongo connects)
    let clientsCol = null, linksCol = null, ready = null;

    function collections() {
        const db = D.db();
        if (!db) return null;
        if (!clientsCol) {
            clientsCol = db.collection('clients');
            linksCol = db.collection('clientLinks');
            ready = (async () => {
                try {
                    await clientsCol.createIndex({ clientId: 1 }, { unique: true });
                    await clientsCol.createIndex({ slug: 1 }, { unique: true });
                    await clientsCol.createIndex({ ownerUid: 1, updatedAt: -1 });
                    await clientsCol.createIndex({ domains: 1 });
                    await linksCol.createIndex({ code: 1 }, { unique: true });
                    await linksCol.createIndex({ ownerUid: 1, matchId: 1 }, { unique: true });
                    await linksCol.createIndex({ clientId: 1, updatedAt: -1 });
                } catch (e) { console.log('Client scorecards index error:', e.message || e); }
                await refreshHosts();
            })();
        }
        return { clients: clientsCol, links: linksCol };
    }

    /* ---------------------------- client domains ---------------------------- */
    let hostMap = new Map(); // host -> clientId
    async function refreshHosts() {
        const c = clientsCol;
        if (!c) return;
        try {
            const docs = await c.find({ archived: { $ne: true }, 'domains.0': { $exists: true } }, { projection: { clientId: 1, domains: 1 } }).toArray();
            const next = new Map();
            docs.forEach(d => (d.domains || []).forEach(h => next.set(h, d.clientId)));
            hostMap = next;
        } catch (e) { console.log('Client domains load error:', e.message || e); }
    }
    setInterval(() => { if (clientsCol) refreshHosts(); }, 60000).unref();
    // load the domain list once Mongo is up (a client domain must be known on
    // the very first request) — on the next tick: server.js is still being
    // read when this runs
    setImmediate(() => { D.whenReady().then(() => { if (enabled()) collections(); }).catch(() => {}); });

    function hostOf(req) { return cleanHost(req.hostname || req.get('host') || ''); }
    function clientIdForHost(req) { return hostMap.get(hostOf(req)) || null; }

    // On a client's own domain the guard (below) answers first — before any
    // route of this module or of server.js.
    app.use((req, res, next) => hostGuard(req, res, next));

    /* --------------------------------- auth --------------------------------- */
    async function requireCreator(req, res, next) {
        if (!enabled()) return res.status(404).json({ success: false, error: 'Not found' });
        const decoded = await D.verifyIdTokenFull(D.extractIdToken(req));
        if (!decoded || !decoded.uid) return res.status(401).json({ success: false, error: 'Sign in again — your login could not be checked' });
        if (!D.isAuthorizedCreatorEmail(decoded.email)) return res.status(403).json({ success: false, error: 'Access Denied: this account cannot manage client scorecards' });
        await D.whenReady();
        if (!collections()) return res.status(503).json({ success: false, error: 'Database not configured' });
        await ready;
        req.csUid = decoded.uid;
        req.csEmail = decoded.email;
        next();
    }

    /* ------------------------------ shaping ------------------------------ */
    function imageUrl(client, kind) {
        const img = client.images && client.images[kind];
        return img && img.data ? `/api/public/client-image/${encodeURIComponent(client.clientId)}/${kind}?v=${img.v || 1}` : '';
    }
    function clientSummary(c) {
        return {
            clientId: c.clientId, slug: c.slug, name: c.name, displayName: c.displayName,
            colors: { ...DEFAULT_COLORS, ...(c.colors || {}) },
            website: c.website || '', contact: c.contact || '', tournamentName: c.tournamentName || '',
            headerText: c.headerText || '', footerText: c.footerText || '',
            domains: c.domains || [],
            logoUrl: imageUrl(c, 'logo'), sponsorUrl: imageUrl(c, 'sponsor'), bannerUrl: imageUrl(c, 'banner'),
            createdAt: c.createdAt, updatedAt: c.updatedAt
        };
    }
    function linkUrls(link, client) {
        const pathUrl = `/c/${client.slug}/m/${link.code}`;
        return { path: pathUrl, domains: (client.domains || []).map(h => `https://${h}/m/${link.code}`) };
    }
    function linkSummary(link, client) {
        return {
            code: link.code, clientId: link.clientId, matchId: link.matchId, leagueKey: link.leagueKey,
            label: link.label || '', enabled: link.enabled !== false, createdAt: link.createdAt, updatedAt: link.updatedAt,
            client: client ? clientSummary(client) : null,
            urls: client ? linkUrls(link, client) : null
        };
    }

    // Reads and checks a create/update body. Returns { set, unset, error }.
    async function readClientBody(body, existing) {
        const b = body || {};
        const set = {}, unset = {};
        const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
        if (!existing || has('name')) {
            const name = str(b.name, 80);
            if (!name) return { error: 'Client / organisation name is required' };
            set.name = name;
        }
        if (!existing || has('displayName')) set.displayName = str(b.displayName, 80) || set.name || (existing && existing.name);
        ['contact', 'tournamentName', 'headerText', 'footerText'].forEach(k => {
            if (has(k)) set[k] = str(b[k], k === 'footerText' || k === 'headerText' ? 200 : 120);
        });
        if (has('website')) {
            const w = cleanWebsite(b.website);
            if (w === null) return { error: 'Website must be a normal web address, like https://example.com' };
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
        if (has('domains')) {
            const list = Array.isArray(b.domains) ? b.domains : String(b.domains || '').split(/[\s,]+/);
            const hosts = [...new Set(list.map(cleanHost).filter(Boolean))].slice(0, 10);
            for (const h of hosts) {
                if (!HOST_RE.test(h)) return { error: `"${h}" is not a domain name (example: fgsn.allsportslivestreams.com)` };
                if (RESERVED_HOSTS.has(h)) return { error: `${h} is the website's own address — use a separate subdomain for a client` };
                const taken = await clientsCol.findOne({ domains: h, archived: { $ne: true }, ...(existing ? { clientId: { $ne: existing.clientId } } : {}) }, { projection: { _id: 1 } });
                if (taken) return { error: `${h} is already used by another client` };
            }
            set.domains = hosts;
        }
        if (has('slug') && b.slug) {
            const s = slugify(b.slug);
            if (!SLUG_RE.test(s)) return { error: 'Link name may use letters, numbers and dashes' };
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

    app.get('/api/clients', requireCreator, async (req, res) => {
        const docs = await clientsCol.find({ ownerUid: req.csUid, archived: { $ne: true } }).sort({ updatedAt: -1 }).limit(500).toArray();
        res.json({ success: true, clients: docs.map(clientSummary) });
    });

    app.post('/api/clients', json, requireCreator, async (req, res) => {
        try {
            const r = await readClientBody(req.body, null);
            if (r.error) return res.status(400).json({ success: false, error: r.error });
            const now = Date.now();
            const doc = {
                clientId: newCode(12), ownerUid: req.csUid,
                slug: r.set.slug || await uniqueSlug(r.set.displayName || r.set.name),
                website: '', contact: '', tournamentName: '', headerText: '', footerText: '', domains: [], images: {},
                createdAt: now, updatedAt: now
            };
            Object.keys(r.set).forEach(k => {
                if (k.startsWith('images.')) doc.images[k.slice(7)] = r.set[k];
                else doc[k] = r.set[k];
            });
            await clientsCol.insertOne(doc);
            if (doc.domains.length) await refreshHosts();
            res.json({ success: true, client: clientSummary(doc) });
        } catch (err) {
            console.log('Client create error:', err);
            res.status(500).json({ success: false, error: 'Could not save the client' });
        }
    });

    app.put('/api/clients/:clientId', json, requireCreator, async (req, res) => {
        try {
            const existing = await ownClient(req, req.params.clientId);
            if (!existing) return res.status(404).json({ success: false, error: 'Client not found' });
            const r = await readClientBody(req.body, existing);
            if (r.error) return res.status(400).json({ success: false, error: r.error });
            const update = { $set: { ...r.set, updatedAt: Date.now() } };
            if (Object.keys(r.unset).length) update.$unset = r.unset;
            await clientsCol.updateOne({ clientId: existing.clientId }, update);
            const doc = await clientsCol.findOne({ clientId: existing.clientId });
            if ('domains' in r.set) await refreshHosts();
            res.json({ success: true, client: clientSummary(doc) });
        } catch (err) {
            console.log('Client update error:', err);
            res.status(500).json({ success: false, error: 'Could not save the client' });
        }
    });

    // Removing a client keeps its record (archived) and switches its links
    // off, so a link already shared shows "not available" instead of
    // somebody else's branding.
    app.delete('/api/clients/:clientId', requireCreator, async (req, res) => {
        const existing = await ownClient(req, req.params.clientId);
        if (!existing) return res.status(404).json({ success: false, error: 'Client not found' });
        await clientsCol.updateOne({ clientId: existing.clientId }, { $set: { archived: true, archivedAt: Date.now(), domains: [], formerDomains: existing.domains || [] } });
        await linksCol.updateMany({ clientId: existing.clientId }, { $set: { enabled: false, updatedAt: Date.now() } });
        await refreshHosts();
        res.json({ success: true });
    });

    // The client link of one match (?matchId=), or every link of one client (?clientId=).
    app.get('/api/client-links', requireCreator, async (req, res) => {
        if (req.query.matchId) {
            const link = await linksCol.findOne({ ownerUid: req.csUid, matchId: str(req.query.matchId, 100) });
            if (!link) return res.json({ success: true, link: null });
            const client = await clientsCol.findOne({ clientId: link.clientId });
            return res.json({ success: true, link: linkSummary(link, client) });
        }
        if (req.query.clientId) {
            const client = await ownClient(req, req.query.clientId);
            if (!client) return res.status(404).json({ success: false, error: 'Client not found' });
            const links = await linksCol.find({ ownerUid: req.csUid, clientId: client.clientId }).sort({ updatedAt: -1 }).limit(500).toArray();
            return res.json({ success: true, links: links.map(l => linkSummary(l, client)) });
        }
        res.status(400).json({ success: false, error: 'matchId or clientId required' });
    });

    // Assign a client to a match (one client per match). Moving a match to a
    // different client gives it a NEW code: a link shared for the first
    // client must never start showing the second client's branding.
    app.post('/api/client-links', json, requireCreator, async (req, res) => {
        try {
            const b = req.body || {};
            const matchId = str(b.matchId, 100);
            if (!matchId || !/^[A-Za-z0-9_-]+$/.test(matchId)) return res.status(400).json({ success: false, error: 'This match has no id yet — set the match up first' });
            const client = await ownClient(req, b.clientId);
            if (!client) return res.status(404).json({ success: false, error: 'Pick a client first' });
            const leagueKey = D.leagueKeyFor(str(b.leagueName, 120) || D.SINGLE_MATCHES_LEAGUE_KEY());
            const roomId = D.safeMatchId(str(b.roomId, 100)) || null;
            const label = str(b.label, 120);
            const now = Date.now();
            const existing = await linksCol.findOne({ ownerUid: req.csUid, matchId });
            if (existing) {
                const set = { leagueKey, updatedAt: now, enabled: true };
                if (roomId) set.roomId = roomId;
                if (label) set.label = label;
                if (existing.clientId !== client.clientId) { set.clientId = client.clientId; set.code = newCode(10); set.previousCodes = [...(existing.previousCodes || []), existing.code].slice(-20); }
                await linksCol.updateOne({ _id: existing._id }, { $set: set });
            } else {
                await linksCol.insertOne({ code: newCode(10), ownerUid: req.csUid, clientId: client.clientId, matchId, leagueKey, roomId, label, enabled: true, createdAt: now, updatedAt: now });
            }
            const link = await linksCol.findOne({ ownerUid: req.csUid, matchId });
            res.json({ success: true, link: linkSummary(link, client) });
        } catch (err) {
            console.log('Client link save error:', err);
            res.status(500).json({ success: false, error: 'Could not save the client link' });
        }
    });

    async function ownLink(req) {
        const code = String(req.params.code || '');
        if (!CODE_RE.test(code)) return null;
        return linksCol.findOne({ code, ownerUid: req.csUid });
    }
    // on/off, plus the match's live room / label as the panel knows them now
    app.post('/api/client-links/:code', json, requireCreator, async (req, res) => {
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
        res.json({ success: true, link: linkSummary(fresh, client) });
    });
    app.delete('/api/client-links/:code', requireCreator, async (req, res) => {
        const link = await ownLink(req);
        if (!link) return res.status(404).json({ success: false, error: 'Link not found' });
        await linksCol.deleteOne({ _id: link._id });
        res.json({ success: true });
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
        if (!client) return null;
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
        const rows = await col.find({ ownerUid: link.ownerUid, matchId: link.matchId }).limit(5).toArray();
        if (!rows.length) return null;
        const single = D.SINGLE_MATCHES_LEAGUE_KEY();
        return rows.find(r => r.leagueKey === link.leagueKey) || rows.find(r => r.leagueKey !== single) || rows[0];
    }
    // The room the match is being scored in right now (the panel's live
    // pointer, kept fresh on Connect and every ball), or null.
    async function liveRoomFor(link) {
        const leagues = D.leagues();
        if (!leagues) return null;
        const doc = await leagues.findOne({ ownerUid: link.ownerUid, 'liveMatches.matchId': link.matchId }, { projection: { liveMatches: 1 } });
        const entry = doc && (doc.liveMatches || []).find(lm => lm.matchId === link.matchId);
        return (entry && entry.roomId) || null;
    }
    const finished = (m) => !!(m && (m.winningTeam || m.matchResultText || m.abandoned || m.importSource));

    app.get('/api/public/client/:code/match', async (req, res) => {
        try {
            const r = await resolveLink(req.params.code);
            if (!r || !hostAllows(req, r.client)) return res.status(404).json({ success: false, error: 'Scorecard not found' });
            res.set('Cache-Control', 'no-store');
            const match = await linkedRecord(r.link);
            // Same answer shapes as /api/public/match/:id — the page already
            // knows them: { match } → the saved scorecard; { match: null,
            // roomId } → join the live room. A match being scored right now
            // goes to its live room (every ball at once), not to the
            // part-saved copy of it.
            if (finished(match)) return res.json({ success: true, match: D.publicMatchRecord(match) });
            const live = await liveRoomFor(r.link);
            if (live) return res.json({ success: true, match: null, roomId: live });
            if (match) return res.json({ success: true, match: D.publicMatchRecord(match), roomId: r.link.roomId || match.roomId || null });
            res.json({ success: true, match: null, roomId: r.link.roomId || r.link.matchId });
        } catch (err) {
            console.log('Client scorecard match error:', err);
            res.status(500).json({ success: false, error: 'Could not load match' });
        }
    });

    app.get('/api/public/client/:code/balls', async (req, res) => {
        try {
            const r = await resolveLink(req.params.code);
            if (!r || !hostAllows(req, r.client)) return res.status(404).json({ success: false, error: 'Scorecard not found' });
            const match = await linkedRecord(r.link);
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
            res.json({ success: true, balls: rows.map(D.mapBallForPublic) });
        } catch (err) {
            console.log('Client scorecard balls error:', err);
            res.status(500).json({ success: false, error: 'Could not load ball-by-ball data' });
        }
    });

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
    const pagePath = path.join(rootDir, 'cricket-scorecard.html');
    let pageCache = { mtime: 0, html: '' };
    function basePage() {
        const st = fs.statSync(pagePath);
        if (st.mtimeMs !== pageCache.mtime) pageCache = { mtime: st.mtimeMs, html: fs.readFileSync(pagePath, 'utf8') };
        return pageCache.html;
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

    // The scorecard page in the client's branding. Everything AllSportsLive
    // puts on the page for a visitor to see is swapped or taken out here;
    // the page's own code reads brand.name for the few bits it draws itself.
    function brandedPage(req, link, client, match) {
        const s = clientSummary(client);
        const name = s.displayName || s.name;
        const colors = s.colors;
        const P = COLOR_RE.test(colors.primary) ? colors.primary : DEFAULT_COLORS.primary;
        const [pr, pg, pb] = hexToRgb(P);
        const base = absBase(req);
        const logo = s.logoUrl;
        const teams = match && match.teamA && match.teamB
            ? `${(match.teamA.name || match.teamA.short || 'Team A')} vs ${(match.teamB.name || match.teamB.short || 'Team B')}`
            : (link.label || '');
        const title = teams ? `${teams} — ${name}` : `Live Scorecard — ${name}`;
        const tour = s.tournamentName || (match && match.tournamentName) || '';
        const desc = `${tour ? tour + ' · ' : ''}Live cricket scorecard by ${name}`;
        const ogImage = s.bannerUrl || s.logoUrl;
        const pageUrl = `${base}${req.originalUrl.split('?')[0]}`;

        const config = {
            code: link.code,
            matchId: link.matchId,
            api: `/api/public/client/${link.code}`,
            brand: { name, website: s.website || '', tournament: tour }
        };
        const head = [
            `<script>window.__CLIENT_SCORECARD__=${jsonForScript(config)};</script>`,
            `<meta property="og:type" content="website">`,
            `<meta property="og:title" content="${esc(title)}">`,
            `<meta property="og:description" content="${esc(desc)}">`,
            `<meta property="og:url" content="${esc(pageUrl)}">`,
            `<meta property="og:site_name" content="${esc(name)}">`,
            ogImage ? `<meta property="og:image" content="${esc(base + ogImage)}">` : '',
            `<meta name="twitter:card" content="${s.bannerUrl ? 'summary_large_image' : 'summary'}">`,
            logo ? `<link rel="icon" href="${esc(logo)}">` : `<link rel="icon" href="data:,">`,
            `<style id="cs-brand">
  html:root:root{ --accent:${P}; --accent-soft:rgba(${pr},${pg},${pb},.14); --accent-contrast:${contrastInk(P)}; }
  html:root:root[data-theme="light"]{ --accent:${P}; --accent-soft:rgba(${pr},${pg},${pb},.10); --accent-contrast:${contrastInk(P)}; }
  #hl-studio-link{ display:none !important; }
  .vm-brand{ ${logo ? `background:#fff url('${esc(logo)}') center/contain no-repeat !important;` : 'display:none !important;'} }
  #brand-id .cs-logo{ width:34px; height:34px; border-radius:9px; display:block; object-fit:contain; background:#fff; flex:none; }
  #brand-id .cs-mono{ width:34px; height:34px; border-radius:9px; display:grid; place-items:center; flex:none; font-weight:800; font-size:15px; background:${P}; color:${contrastInk(P)}; }
  .cs-strip{ position:relative; z-index:1; max-width:1440px; margin:16px auto -2px; padding:0 24px; }
  @media (max-width:640px){ .cs-strip{ padding:0 14px; margin-top:14px; } }
  .cs-strip .cs-banner{ display:block; width:100%; max-height:180px; object-fit:cover; border-radius:14px; border:1px solid var(--border); }
  .cs-strip .cs-head{ margin-top:8px; padding:10px 14px; border-radius:12px; background:var(--accent-soft); color:var(--text); font-weight:700; font-size:13.5px; line-height:1.35; overflow-wrap:anywhere; }
  footer.cs-foot{ position:relative; z-index:1; margin-top:28px; border-top:1px solid var(--border); background:color-mix(in srgb, var(--panel) 90%, transparent); }
  footer.cs-foot .cs-row{ max-width:1440px; margin:0 auto; padding:14px 18px; display:flex; flex-wrap:wrap; align-items:center; gap:10px 18px; font-size:12.5px; color:var(--text-dim); }
  footer.cs-foot .cs-me{ display:flex; align-items:center; gap:8px; color:var(--text); font-weight:800; text-decoration:none; min-width:0; }
  footer.cs-foot .cs-me img{ width:24px; height:24px; border-radius:7px; object-fit:contain; background:#fff; flex:none; }
  footer.cs-foot .cs-txt{ overflow-wrap:anywhere; }
  footer.cs-foot .cs-sp{ display:flex; align-items:center; gap:8px; margin-left:auto; }
  footer.cs-foot .cs-sp img{ height:28px; max-width:120px; object-fit:contain; }
  @media (max-width:640px){ footer.cs-foot .cs-sp{ margin-left:0; } }
</style>`
        ].filter(Boolean).join('\n');

        const mark = logo
            ? `<img class="cs-logo" src="${esc(logo)}" width="34" height="34" alt="${esc(name)}">`
            : `<span class="cs-mono" aria-hidden="true">${esc(name.slice(0, 1).toUpperCase())}</span>`;
        const brandTag = esc(tour || s.headerText || 'Live match scorecard');
        const brandOpen = s.website ? `<a id="brand-id" href="${esc(s.website)}" target="_blank" rel="noopener">` : `<a id="brand-id">`;
        const brandBlock = `${brandOpen}
    ${mark}
    <div id="brand-text">
      <span class="name"><span class="name-prefix">Scorecard by </span>${esc(name)}</span>
      <span class="tag">${brandTag}</span>
    </div>
  </a>`;
        const visit = s.website ? `<a class="visit-btn" href="${esc(s.website)}" target="_blank" rel="noopener">Visit Website ↗</a>` : '';
        const strip = (s.bannerUrl || (s.headerText && tour))
            ? `<div class="cs-strip">${s.bannerUrl ? `<img class="cs-banner" src="${esc(s.bannerUrl)}" alt="${esc(name)}">` : ''}${s.headerText && tour ? `<div class="cs-head">${esc(s.headerText)}</div>` : ''}</div>\n`
            : '';
        const year = new Date().getFullYear();
        const footer = `<footer class="cs-foot"><div class="cs-row">
  <a class="cs-me"${s.website ? ` href="${esc(s.website)}" target="_blank" rel="noopener"` : ''}>${logo ? `<img src="${esc(logo)}" alt="">` : ''}<span>${esc(name)}</span></a>
  <span class="cs-txt">${esc(s.footerText || `© ${year} ${name}`)}</span>
  ${s.contact ? `<span class="cs-txt">${esc(s.contact)}</span>` : ''}
  ${s.sponsorUrl ? `<span class="cs-sp"><span>Sponsored by</span><img src="${esc(s.sponsorUrl)}" alt="Sponsor"></span>` : ''}
</div></footer>`;

        let html = basePage();
        html = replaceOnce(html, /<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`);
        html = replaceOnce(html, /<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(desc)}">`);
        html = replaceOnce(html, '<meta charset="UTF-8">', `<meta charset="UTF-8">\n${head}`);
        html = replaceOnce(html, /<a id="brand-id"[\s\S]*?<\/a>/, brandBlock);
        html = replaceOnce(html, /<a class="visit-btn"[^>]*>[\s\S]*?<\/a>/, visit);
        html = replaceOnce(html, '<div id="wrap"', `${strip}<div id="wrap"`);
        html = replaceOnce(html, /<footer class="asl-foot" data-asl-footer><\/footer>/, footer);
        html = replaceOnce(html, /<script src="\/asl-footer\.js[^"]*"[^>]*><\/script>/, '');
        html = html.replace(/aria-label="AllSportsLive"/g, `aria-label="${esc(name)}"`);
        return html;
    }

    function notAvailable(res, status) {
        res.status(status || 404).set('Cache-Control', 'no-store').type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Scorecard not available</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1020;color:#e8eef6;font:500 15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px}main{max-width:420px;text-align:center}h1{font-size:20px;margin:0 0 8px}p{color:#9aa6b8;margin:0}</style></head>
<body><main><h1>This scorecard is not available</h1><p>The link may have been switched off or replaced. Please ask the organiser for the current link.</p></main></body></html>`);
    }

    async function servePage(req, res, code, slug) {
        try {
            const r = await resolveLink(code);
            if (!r || !hostAllows(req, r.client)) return notAvailable(res);
            // an older /c/<name>/ in front of a valid code: the code decides — send it to the current name
            if (slug !== undefined && slug !== r.client.slug) return res.redirect(302, `/c/${r.client.slug}/m/${r.link.code}`);
            const match = await linkedRecord(r.link).catch(() => null);
            res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.type('html').send(brandedPage(req, r.link, r.client, match));
        } catch (err) {
            console.log('Client scorecard page error:', err);
            notAvailable(res, 500);
        }
    }
    app.get('/c/:slug/m/:code', (req, res, next) => {
        if (!enabled()) return next();
        servePage(req, res, req.params.code, String(req.params.slug || '').toLowerCase());
    });
    app.get('/m/:code', (req, res, next) => {
        if (!enabled() || !clientIdForHost(req)) return next();
        servePage(req, res, req.params.code);
    });

    /* --------------------- the guard on a client's domain --------------------- */
    // What a client scorecard needs, and nothing else.
    const OPEN_PREFIXES = ['/socket.io/', '/api/public/client/', '/api/public/client-image/', '/api/scorecard-viewers/', '/api/stats/player/', '/api/highlights/compile'];
    const GET_PREFIXES = ['/api/clips/'];
    const STATIC_EXT = /\.(?:js|css|png|jpe?g|webp|gif|svg|woff2?|ttf|otf)$/i;
    async function hostGuard(req, res, next) {
        if (!enabled()) return next();
        const clientId = clientIdForHost(req);
        if (!clientId) return next();
        const p = req.path;
        if (p.startsWith('/m/')) return next();
        if (OPEN_PREFIXES.some(x => p.startsWith(x))) return next();
        if ((req.method === 'GET' || req.method === 'HEAD') && GET_PREFIXES.some(x => p.startsWith(x))) return next();
        if ((req.method === 'GET' || req.method === 'HEAD') && STATIC_EXT.test(p) && !p.includes('..')) return next();
        if (p === '/' || p === '/favicon.ico') {
            try {
                const c = collections() ? await clientsCol.findOne({ clientId, archived: { $ne: true } }) : null;
                if (c && p === '/favicon.ico') { const u = imageUrl(c, 'logo'); return u ? res.redirect(302, u) : res.status(404).end(); }
                if (c && c.website) return res.redirect(302, c.website);
            } catch (e) { /* fall through */ }
        }
        return notAvailable(res);
    }

    return { hostGuard, _refreshHosts: refreshHosts };
}

module.exports = { setup, _internals: { slugify, cleanHost, cleanWebsite, contrastInk, newCode } };
