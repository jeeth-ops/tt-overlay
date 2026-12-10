// ================================================================
// 🧊 GLOBAL LIVE SCORE & OVERLAY FREEZE — the owner's one switch
// (Owner Admin → "Global Live Score Control"; only the owner account can
// read or change it, see /api/admin/publish-freeze in server.js).
//
// While it is ON:
//   • scoring carries on exactly as before: every panel stays connected,
//     every ball is stored, the room's live state keeps moving, and other
//     panels / the scorer's own tools on the match keep seeing it;
//   • what the PUBLIC sees stays as it was when the switch went on: the
//     overlays (vMix / OBS browser sources), the LED output, the live
//     scorecard pages, the tournament pages and the public score APIs.
// When it goes OFF, each match that moved meanwhile is published once, as
// its latest whole state — never a replay of the balls in between.
//
// How: copy on write. The first time anything a public page reads is about
// to change while the switch is on — a match room's live state or graphic,
// a saved match record, a tournament's "live now" pointers — the version as
// it stands (that is, what was last published) is kept, in memory and in
// MongoDB (publishFreezeSnapshots), so a restart does not lose it. Public
// reads take the kept version; nothing kept means nothing changed. A ball
// stored while frozen is told apart by its _id (an ObjectId carries the
// second it was made).
//
// The switch is one document in `settings` (_id 'globalPublishFreeze').
// Only the owner's request writes it; a start-up only reads it. When it
// cannot be read the site publishes normally — scoring is never touched
// either way — and it is read again every 30 s.
// ================================================================
'use strict';
const crypto = require('crypto');

const SETTING_ID = 'globalPublishFreeze';
const RETRY_MS = 30000;

// A deep copy that keeps ObjectIds and Dates (a kept record goes back into
// MongoDB and out to the public pages exactly as it was read).
function deepClone(v) {
    try {
        const { BSON } = require('mongodb');
        return BSON.deserialize(BSON.serialize(v));
    } catch (e) { /* not a document BSON can take: below */ }
    try { return structuredClone(v); } catch (e) { return JSON.parse(JSON.stringify(v)); }
}

// true when `id` is an ObjectId made in or after the second `t` falls in
// (the same second counts as after: a ball stored that second may not have
// been published)
function madeSince(id, t) {
    if (!id || typeof id.getTimestamp !== 'function' || !t) return false;
    try { return id.getTimestamp().getTime() >= Math.floor(t / 1000) * 1000; } catch (e) { return false; }
}

function create(opts) {
    const D = opts || {};
    const log = D.log || ((...a) => console.log(...a));
    const settings = () => (D.settings && D.settings()) || null;
    const store = () => (D.snapshots && D.snapshots()) || null;

    let st = { frozen: false, freezeId: null, frozenAt: null, changedAt: null, changedBy: null };
    let ready = false, available = false, retryTimer = null, generation = 0;
    let resolveReady = null;
    const readyPromise = new Promise((r) => { resolveReady = r; });
    let chain = Promise.resolve();            // switch changes, one at a time

    const rooms = new Map();    // 'room-<id>' -> { cs, graphic, prefs (JSON text), view }
    const records = new Map();  // 'ownerUid|leagueKey|matchId' -> { absent: true } | { doc }
    const leagues = new Map();  // 'ownerUid|leagueKey' -> { liveMatches, liveRoomId, liveMatchId }

    const recordKey = (r) => (r && r.matchId != null && r.leagueKey != null ? `${r.ownerUid || ''}|${r.leagueKey}|${r.matchId}` : null);
    const leagueKeyOf = (ownerUid, leagueKey) => `${ownerUid || ''}|${leagueKey || ''}`;

    function markReady() {
        if (ready) return;
        ready = true;
        resolveReady();
    }
    function whenReady(ms) {
        if (ready) return Promise.resolve();
        return Promise.race([readyPromise, new Promise((r) => { const t = setTimeout(r, ms || 10000); if (t.unref) t.unref(); })]);
    }

    function persist(kind, key, data) {
        const col = store(), fid = st.freezeId;
        if (!col || !fid) return Promise.resolve();
        return col.updateOne({ _id: `${fid}|${kind}|${key}` }, { $set: { freezeId: fid, kind, key, at: Date.now(), ...data } }, { upsert: true })
            .catch((err) => log(`🧊 Freeze: the published ${kind} of ${key} could not be stored — it is kept in memory only (a restart before the switch goes off would lose it):`, (err && err.message) || err));
    }

    // Reads the switch (and, when it is on, what was kept) — at start-up and,
    // after a failed read, every 30 s until it works. Never writes the switch.
    async function load() {
        clearTimeout(retryTimer);
        const col = settings();
        if (!col) { markReady(); return; }      // no database: nothing can be frozen
        try {
            const doc = await col.findOne({ _id: SETTING_ID });
            const on = !!(doc && doc.frozen === true && doc.freezeId);
            const next = on
                ? { frozen: true, freezeId: String(doc.freezeId), frozenAt: Number(doc.frozenAt) || Date.now(), changedAt: doc.changedAt || null, changedBy: doc.changedBy || null }
                : { frozen: false, freezeId: null, frozenAt: null, changedAt: (doc && doc.changedAt) || null, changedBy: (doc && doc.changedBy) || null };
            const keptRooms = new Map(), keptRecords = new Map(), keptLeagues = new Map();
            const s = store();
            if (on && s) {
                const kept = await s.find({ freezeId: next.freezeId }).toArray();
                for (const k of kept) {
                    if (k.kind === 'room') keptRooms.set(k.key, { cs: k.cs, graphic: k.graphic, prefs: k.prefs, view: null });
                    else if (k.kind === 'record') keptRecords.set(k.key, k.absent ? { absent: true } : { doc: k.doc });
                    else if (k.kind === 'league') keptLeagues.set(k.key, { liveMatches: k.liveMatches || [], liveRoomId: k.liveRoomId || null, liveMatchId: k.liveMatchId || null });
                }
            }
            rooms.clear(); records.clear(); leagues.clear();
            keptRooms.forEach((v, k) => rooms.set(k, v));
            keptRecords.forEach((v, k) => records.set(k, v));
            keptLeagues.forEach((v, k) => leagues.set(k, v));
            st = next;
            available = true;
            generation++;
            if (on) log(`🧊 Global publishing freeze is ON (since ${new Date(next.frozenAt).toISOString()}) — public score and overlays stay as they were, scoring carries on (${rooms.size} room(s), ${records.size} record(s) kept)`);
            // what an earlier freeze kept is no longer needed
            if (s) s.deleteMany(on ? { freezeId: { $ne: next.freezeId } } : {}).catch(() => {});
        } catch (err) {
            available = false;
            log('🧊 The global publishing freeze setting could not be read — publishing normally (scoring is not affected); trying again in 30 s:', (err && err.message) || err);
            retryTimer = setTimeout(() => { load(); }, RETRY_MS);
            if (retryTimer.unref) retryTimer.unref();
        }
        markReady();
    }

    function status() {
        return { frozen: st.frozen, frozenAt: st.frozenAt, changedAt: st.changedAt, changedBy: st.changedBy, available, ready };
    }

    // The owner's switch. The new value is stored first; if that fails,
    // nothing changes (the caller gets the error). → { changed, status, heldRooms }
    function setFrozen(frozen, by) {
        const run = chain.then(async () => {
            await whenReady(10000);
            const col = settings();
            if (!col) throw Object.assign(new Error('The database is not connected, so the switch cannot be saved right now'), { status: 503 });
            if (!available) {
                // never write over a stored value that could not be read
                await load();
                if (!available) throw Object.assign(new Error('The stored setting could not be read — try again in a moment'), { status: 503 });
            }
            const want = !!frozen;
            if (want === st.frozen) return { changed: false, status: status(), heldRooms: [] };
            const now = Date.now();
            const next = want
                ? { frozen: true, freezeId: crypto.randomBytes(9).toString('hex'), frozenAt: now, changedAt: now, changedBy: by || null }
                : { frozen: false, freezeId: null, frozenAt: null, changedAt: now, changedBy: by || null };
            await col.updateOne({ _id: SETTING_ID }, { $set: { ...next, updatedAt: now } }, { upsert: true });
            const prevFreezeId = st.freezeId;
            const heldRooms = want ? [] : [...rooms.keys()];
            rooms.clear(); records.clear(); leagues.clear();
            st = next;
            generation++;
            if (!want && prevFreezeId) {
                const s = store();
                if (s) s.deleteMany({ freezeId: prevFreezeId }).catch(() => {});
            }
            log(want ? '🧊 Global publishing freeze turned ON by the owner' : `🧊 Global publishing freeze turned OFF by the owner — ${heldRooms.length} room(s) to publish`);
            return { changed: true, status: status(), heldRooms };
        });
        chain = run.catch(() => {});
        return run;
    }

    // ---- a match room: its live state, its graphic on air, the graphic choices ----
    // Call just BEFORE the room's cricket state / graphic / graphic choices change.
    function holdRoom(room, rs) {
        if (!st.frozen || !room || !rs || rooms.has(room)) return;
        let kept;
        try {
            kept = {
                cs: JSON.stringify(rs.cricketState === undefined ? null : rs.cricketState),
                graphic: JSON.stringify(rs.cricketGraphic || null),
                prefs: JSON.stringify(rs.cricketGraphicPrefs || null),
                view: null
            };
        } catch (e) {
            log(`🧊 Freeze: could not keep the published state of ${room}:`, e.message || e);
            return;
        }
        rooms.set(room, kept);
        persist('room', room, { cs: kept.cs, graphic: kept.graphic, prefs: kept.prefs });
    }
    // What the public is to see of a room while frozen, or null (= its current state).
    function roomView(room) {
        if (!st.frozen) return null;
        const k = rooms.get(room);
        if (!k) return null;
        if (!k.view) {
            try { k.view = { cricketState: JSON.parse(k.cs), cricketGraphic: JSON.parse(k.graphic), cricketGraphicPrefs: JSON.parse(k.prefs) }; }
            catch (e) { return null; }
        }
        return k.view;
    }

    // ---- a saved match record (matchRecords) ----
    // Call just BEFORE a record is written: `doc` is the record as it stands
    // (null when the write creates it; `filter` then names it).
    async function holdRecord(doc, filter) {
        if (!st.frozen) return;
        const key = recordKey(doc) || recordKey(filter);
        if (!key || records.has(key)) return;
        let kept;
        try { kept = doc ? { doc: deepClone(doc) } : { absent: true }; } catch (e) { log('🧊 Freeze: could not keep a match record:', e.message || e); return; }
        records.set(key, kept);
        await persist('record', key, kept.absent ? { absent: true } : { doc: kept.doc });
    }
    function publishedRecord(rec) {
        if (!st.frozen || !rec || typeof rec !== 'object') return rec;
        const k = records.get(recordKey(rec));
        if (k) return k.absent ? null : { ...k.doc };
        if (madeSince(rec._id, st.frozenAt)) return null;   // made while frozen, some other way
        return rec;
    }
    function publishedRecords(list) {
        if (!st.frozen || !Array.isArray(list)) return list;
        return list.map(publishedRecord).filter(Boolean);
    }

    // ---- deliveries (balls) ----
    function publishedBalls(list) {
        if (!st.frozen || !Array.isArray(list)) return list;
        return list.filter((b) => !(b && madeSince(b._id, st.frozenAt)));
    }

    // ---- a tournament's "live now" pointers (leagues) ----
    // Call just BEFORE the pointers of (ownerUid, leagueKey) are written.
    async function holdLeague(col, ownerUid, leagueKey) {
        if (!st.frozen || !col) return;
        const key = leagueKeyOf(ownerUid, leagueKey);
        if (leagues.has(key)) return;
        let doc = null;
        try { doc = await col.findOne({ ownerUid, leagueKey }, { projection: { liveMatches: 1, liveRoomId: 1, liveMatchId: 1 } }); }
        catch (e) { log('🧊 Freeze: could not keep a tournament\'s live pointers:', e.message || e); return; }
        if (!st.frozen || leagues.has(key)) return;
        const kept = { liveMatches: (doc && doc.liveMatches) || [], liveRoomId: (doc && doc.liveRoomId) || null, liveMatchId: (doc && doc.liveMatchId) || null };
        leagues.set(key, kept);
        await persist('league', key, kept);
    }
    function publishedLeague(doc) {
        if (!st.frozen || !doc) return doc;
        const k = leagues.get(leagueKeyOf(doc.ownerUid, doc.leagueKey));
        return k ? { ...doc, liveMatches: k.liveMatches, liveRoomId: k.liveRoomId, liveMatchId: k.liveMatchId } : doc;
    }

    return {
        load, markReady, whenReady, status, setFrozen,
        isReady: () => ready,
        isFrozen: () => st.frozen,
        generation: () => generation,
        holdRoom, roomView,
        holdRecord, publishedRecord, publishedRecords,
        publishedBalls,
        holdLeague, publishedLeague
    };
}

module.exports = { create, SETTING_ID };
