const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const LiveSync = require('./live-sync.js');
const admin = require('firebase-admin');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegInstallerPath = require('@ffmpeg-installer/ffmpeg').path;
ffmpeg.setFfmpegPath(ffmpegInstallerPath);
const { google } = require('googleapis');
const { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const { spawn } = require('child_process');

// ================================================================
// ☁️ CLOUDFLARE R2 — where clips live for their first (public-facing)
// year on the website. R2 is S3-compatible, so we talk to it with the
// same AWS SDK everyone uses for S3 — just pointed at Cloudflare's
// endpoint instead of Amazon's. Safe init (same pattern as Firebase/
// Mongo/Drive above): missing env vars just disable this feature
// instead of crashing the whole server.
// ================================================================
let r2Client = null;
const R2_BUCKET_NAME = process.env.R2_BUCKET_NAME;
const R2_PUBLIC_URL = process.env.R2_PUBLIC_URL; // e.g. https://clips.yourdomain.com (custom domain on the bucket, no trailing slash)
const clipMedia = require('./clip-media'); // faststart/poster/cache-header/Range helpers — see clip-media.js
// 🎯 THE clip-ownership rule (delivery snapshot → players), shared with
// both cricket panels — see clip-attribution.js.
const ClipAttribution = require('./clip-attribution');
// 🔀 Merge Tournaments engine — see tournament-merge.js and the MERGE
// TOURNAMENTS section further down.
const TournamentMerge = require('./tournament-merge');
// 🧬 Player Merge & Management — see player-identity.js and the PLAYER
// MERGE & MANAGEMENT section further down.
const PlayerIdentity = require('./player-identity');
// 🎯 Bowler profile & pitch map — the same module both cricket panels inline;
// here it only cleans what is stored (a ball's pitch spot, a bowler's
// profile). See pitch-map.js and the BOWLER PROFILE section further down.
const PitchMap = require('./pitch-map.js');
// 🏏 Ball-by-ball delivery analysis (over / around the wicket, the variation,
// what the batter did, the shot and its direction) — the same module both
// panels inline; here it only cleans what is stored on a delivery.
const DeliveryAnalysis = require('./delivery-analysis.js');
const ScorecardImport = require('./scorecard-import');
const ScorecardExtract = require('./scorecard-extract');
if (R2_PUBLIC_URL && /\.r2\.dev(\/|$)/i.test(R2_PUBLIC_URL)) {
    // r2.dev is Cloudflare's rate-limited development URL: it is NOT served through the CDN cache, so
    // every first view of every clip is a cold read from the bucket. Attach a custom domain to the bucket
    // (Cloudflare dashboard -> R2 -> bucket -> Settings -> Custom Domains) and set R2_PUBLIC_URL to it.
    console.log('⚠️  R2_PUBLIC_URL points at *.r2.dev — clips will NOT be edge-cached. Use a custom domain on the bucket for fast first playback.');
}

if (process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY) {
    r2Client = new S3Client({
        region: 'auto',
        endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
        credentials: {
            accessKeyId: process.env.R2_ACCESS_KEY_ID,
            secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
        },
        // 🐛 Newer @aws-sdk/client-s3 versions default to adding a
        // streaming trailer checksum (x-amz-checksum-crc32) on PutObject.
        // R2 doesn't handle that the same way S3 does — the request
        // "succeeds" from the SDK's point of view (no thrown error) but
        // the object never actually lands in the bucket (0 B, no file
        // listed, yet the R2 dashboard still counts it as an operation —
        // exactly what was happening here). Forcing this to
        // WHEN_REQUIRED stops the SDK from attaching that checksum
        // unless we explicitly ask for one.
        requestChecksumCalculation: 'WHEN_REQUIRED'
    });
    console.log('☁️  Cloudflare R2 client ready');
} else {
    console.log('⚠️  R2 env vars not set — clips will only go to Drive until they are.');
}

// Safe Initialization to prevent crashes on Render if environment variables are missing
try {
    if (process.env.FIREBASE_PRIVATE_KEY) {
        admin.initializeApp({
            credential: admin.credential.cert({
                projectId: process.env.FIREBASE_PROJECT_ID || "scorvix-faf0e",
                clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
                privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
            })
        });
    } else {
        admin.initializeApp({
            projectId: "scorvix-faf0e"
        });
    }
} catch (e) {
    console.log("Firebase Admin Init Error:", e);
}

const db = admin.firestore();
const app = express();

// ================================================================
// Hide hosting identity: disable Express's default header, and
// redirect any request that comes in on the Render default domain
// (*.onrender.com) over to the real custom domain instead.
// ================================================================
app.disable('x-powered-by');

// 🛟 The site must never die in the middle of someone's upload. Node 18+
// kills the whole process on a single unhandled promise rejection, and
// Render then takes ~15 s to come back — during which every in-flight
// request (a clip being uploaded, for instance) just gets its connection
// closed with no answer at all. Whatever the stray rejection was, losing
// the server over it is always worse. Logged loudly so it still gets fixed.
process.on('unhandledRejection', (err) => {
    console.log('❌ Unhandled promise rejection (server kept running):', (err && err.stack) || err);
});
process.on('uncaughtException', (err) => {
    console.log('❌ Uncaught exception (server kept running):', (err && err.stack) || err);
});

// Never redirect Render's own health check / uptime pings, or the
// redirect could make Render think the service is down and restart it.
// Add any other health-check path you've set in Render's dashboard here.
const HEALTH_CHECK_PATHS = ['/', '/health', '/healthz'];
app.use((req, res, next) => {
    const host = req.get('host');
    if (host && host.includes('onrender.com') && !HEALTH_CHECK_PATHS.includes(req.path)) {
        return res.redirect(301, `https://allsportslivestreams.com${req.originalUrl}`);
    }
    next();
});

// 🏷️ CLIENT SCORECARDS — a match's public scorecard in a client's own
// branding, from the same match data (see client-scorecards.js). Set up this
// early so that, on a client's own domain, its guard answers before anything
// else: only the client scorecard and what it needs open there — never the
// homepage, the panels or the admin portal. Everything it reads is looked up
// at request time (the database connects a moment after start-up).
const clientScorecards = require('./client-scorecards').setup({
    app,
    rootDir: __dirname,
    deps: {
        db: () => mongoDb,
        whenReady: () => whenMongoReady(),
        matchRecords: () => matchRecordsCollection,
        leagues: () => leaguesCollection,
        balls: () => ballsCollection,
        importedCommentary: () => importedCommentaryCollection,
        publicMatchRecord: (m) => publicMatchRecord(m),
        mapBallForPublic: (b) => mapBallForPublic(b),
        healShotsFromLiveState: (balls, ids) => healShotsFromLiveState(balls, ids),
        leagueKeyFor: (n) => leagueKeyFor(n),
        SINGLE_MATCHES_LEAGUE_KEY: () => SINGLE_MATCHES_LEAGUE_KEY,
        safeMatchId: (id) => safeMatchId(id),
        verifyIdTokenFull: (t) => verifyIdTokenFull(t),
        extractIdToken: (req) => extractIdToken(req),
        isAuthorizedCreatorEmail: (e) => isAuthorizedCreatorEmail(e),
        // a client's tournament page reads the same tournament data and serves
        // the same player / clip / highlights handlers as the AllSportsLive one
        buildPublicTournamentPayload: (doc) => { backfillThumbPalette(doc); return buildPublicTournamentPayload(doc); },
        publicTournamentHandlers: () => publicTournamentHandlers,
        // 🧊 the owner's global publishing freeze (see publish-freeze.js)
        publishedRecord: (m) => publishFreeze.publishedRecord(m),
        publishedLeague: (doc) => publishFreeze.publishedLeague(doc),
        publishedBalls: (rows) => publishFreeze.publishedBalls(rows),
        publishGeneration: () => publishFreeze.generation()
    }
});

const server = http.createServer(app);

// ================================================================
// 🍃 MONGODB — source of truth for raw ball-by-ball data.
// Firestore (above) keeps the current live SCOREBOARD STATE (what the
// overlay renders right now, small doc, overwritten constantly).
// MongoDB keeps every single ball ever bowled as its own document —
// the permanent match log that Excel export / stats / clips reference
// later. These two are deliberately separate concerns.
// Safe init (same pattern as Firebase above): server must not crash if
// MONGODB_URI isn't set yet — it just logs and features that need Mongo
// no-op until it's configured.
// ================================================================
let mongoDb = null;
let ballsCollection = null;
let matchesCollection = null;
let clipsCollection = null;
let deletedClipsCollection = null; // 🪦 clips the owner deleted — see DELETED CLIPS below
let leaguesCollection = null;
let templatesCollection = null;
let auditLogsCollection = null;
let settingsCollection = null;
let matchRecordsCollection = null;
// 🛟 One full panel-state snapshot PER MATCH (keyed by the match's permanent
// tournamentMatchId) — so "Resume" never depends on whatever match currently
// happens to occupy that match's live room. See /api/cricket/match-resume-state.
let matchPanelStatesCollection = null;
let matchLocksCollection = null;   // 🔒 match lock codes — see MATCH LOCK CODES
let matchLockSecret = null;
let playersCollection = null;
let teamsCollection = null;
// 🛟 Append-only version history of every match record (see
// versionMatchRecord below) — the safety net that makes any overwrite of a
// saved scorecard reversible from the Recovery Centre (/recover).
let matchVersionsCollection = null;
// 🛟 Deliveries the Recovery Centre's clean-up takes out of the ball log are
// moved here, never deleted outright, so a wrong call can always be undone.
let ballsArchiveCollection = null;
// 🔀 MERGE TOURNAMENTS — one doc per merge (its plan, progress, checks and
// outcome), a copy of every document a merge changes (for resume /
// rollback), and one lock per tournament while a merge runs.
let tournamentMergesCollection = null;
let tournamentMergeBackupsCollection = null;
let tournamentMergeLocksCollection = null;
let tournamentMerge = null;
// 🧬 PLAYER MERGE & MANAGEMENT — one doc per operation (its preview, stages,
// verification and outcome), a copy of every document it changes (rollback),
// a lock per account, and one forwarding record per Player ID a merge
// removed (playerTombstones: the id → the master it was merged into).
let playerIdentityOpsCollection = null;
let playerIdentityBackupsCollection = null;
let playerIdentityLocksCollection = null;
let playerTombstonesCollection = null;
let playerIdentity = null;
let scorecardImportsCollection = null;
let scorecardImportPhotosCollection = null;
let importedCommentaryCollection = null;
// 🖼️ The Highlight Studio's thumbnails (one per match · subject · design ·
// shape), kept so they can be reopened on any device: the JPEG in R2 when it
// is set up, else in the document itself. Net-new, starts empty.
let highlightThumbsCollection = null;
let scorecardImport = null;
// 🧊 GLOBAL LIVE SCORE & OVERLAY FREEZE — the owner's switch (see
// publish-freeze.js): what a public page last saw of a match, kept while the
// switch is on so that is what the public keeps seeing. Net-new, starts empty.
let publishFreezeSnapshotsCollection = null;
const publishFreeze = require('./publish-freeze').create({
    settings: () => settingsCollection,
    snapshots: () => publishFreezeSnapshotsCollection
});

// 🛟 STARTUP — connectMongo() runs in the background while the server is
// already answering requests (a cold start on the host takes a few
// seconds). Whatever depends on the database being there — a tournament's
// match list, whether a match is locked, starting a fixture — waits for it
// (whenMongoReady, a few seconds at most) instead of answering "no
// matches" / "not locked" in those first moments.
let mongoInitDone = false;
let mongoInitResolve = null;
const mongoInit = new Promise(resolve => { mongoInitResolve = resolve; });
function whenMongoReady(ms) {
    if (mongoInitDone) return Promise.resolve();
    return Promise.race([mongoInit, new Promise(resolve => setTimeout(resolve, ms || 8000))]);
}
async function connectMongo() {
    try { await connectMongoOnce(); }
    finally { mongoInitDone = true; mongoInitResolve(); publishFreeze.markReady(); }
}
async function connectMongoOnce() {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
        console.log('⚠️  MONGODB_URI not set — ball-by-ball logging & clips are disabled until it is.');
        return;
    }
    try {
        const client = new MongoClient(uri);
        await client.connect();
        mongoDb = client.db(process.env.MONGODB_DB_NAME || 'scorvix');
        ballsCollection = mongoDb.collection('balls');
        matchesCollection = mongoDb.collection('matches');
        clipsCollection = mongoDb.collection('clips');
        deletedClipsCollection = mongoDb.collection('deletedClips');
        leaguesCollection = mongoDb.collection('leagues');
        // 🛡️ Owner Admin Portal — templates (Broadcasting tab), auditLogs
        // (every admin action, append-only) and settings (single doc of
        // safe global config). All three are net-new, real, and start
        // empty — nothing here is seeded with fake data.
        templatesCollection = mongoDb.collection('templates');
        auditLogsCollection = mongoDb.collection('auditLogs');
        settingsCollection = mongoDb.collection('settings');
        // 🧊 The owner's global publishing freeze is known before anything
        // is published after a start (a read only — see publish-freeze.js).
        publishFreezeSnapshotsCollection = mongoDb.collection('publishFreezeSnapshots');
        await publishFreeze.load();
        // 🩹 FIX (see comment block above matchRecordsCollection's queries
        // below): one document PER MATCH, instead of every match an owner
        // has ever saved living inside one giant array field on a single
        // league document. That old design hits MongoDB's hard 16MB
        // per-document limit once an owner accumulates enough matches over
        // months/years — after which saving (and sometimes reading) ANY
        // match under that owner/league starts failing, which is exactly
        // the "old matches won't load" symptom this fixes. Matches now
        // scale to unlimited history with no per-owner size ceiling.
        matchRecordsCollection = mongoDb.collection('matchRecords');
        try {
            highlightThumbsCollection = mongoDb.collection('highlightThumbs');
            await highlightThumbsCollection.createIndex({ key: 1 }, { unique: true });
            await highlightThumbsCollection.createIndex({ matchId: 1, updatedAt: -1 });
            await highlightThumbsCollection.createIndex({ token: 1 }, { unique: true });
        } catch (e) {
            console.log('highlightThumbs init error (thumbnails stay on the device that made them):', e.message || e);
            highlightThumbsCollection = null;
        }
        try {
            matchPanelStatesCollection = mongoDb.collection('matchPanelStates');
            await matchPanelStatesCollection.createIndex({ matchId: 1 }, { unique: true });
        } catch (e) {
            console.log('matchPanelStates init error (Resume fallback disabled):', e.message || e);
            matchPanelStatesCollection = null;
        }
        try {
            matchLocksCollection = mongoDb.collection('matchLocks');
            await matchLocksCollection.createIndex({ roomId: 1 }, { unique: true });
            await matchLocksCollection.createIndex({ codeHmac: 1 }, { unique: true });
            await matchLocksCollection.createIndex({ matchId: 1 });
            matchLockSecret = await loadMatchLockSecret(mongoDb);
            if (!matchLockSecret) throw new Error('no secret');
        } catch (e) {
            console.log('matchLocks init error (match codes disabled):', e.message || e);
            matchLocksCollection = null;
        }
        // 🌟 GLOBAL PLAYER PROFILES — one permanent playerId per real person,
        // per owner account, instead of every ball/clip/stats query matching
        // purely on a lowercased name string (playerKey). A playerId doc
        // holds every nameKey (spelling variant) that has ever been merged
        // into it, so "Rohit Sharma" and "Rohit S" typed on two different
        // devices can be reconciled into one identity without losing either
        // match's history — see resolvePlayerId() and the /api/players
        // routes below. nameKeys is intentionally an array (not a single
        // field) so merges are just a $push, never a rewrite of history.
        playersCollection = mongoDb.collection('players');
        // 🏏 SAVED TEAMS — one reusable team per owner + name (see the SAVED
        // TEAMS routes). Match records keep their own snapshot of each team,
        // so editing a saved team never rewrites a played match.
        teamsCollection = mongoDb.collection('teams');
        // 🛟 See the MATCH DATA SAFETY NET section below.
        matchVersionsCollection = mongoDb.collection('matchRecordVersions');
        ballsArchiveCollection = mongoDb.collection('ballsArchive');
        // Fast lookups: all balls of a match in bowling order, and one
        // match doc per matchId.
        await ballsCollection.createIndex({ matchId: 1, innings: 1, over: 1, ballInOver: 1 });
        await matchesCollection.createIndex({ matchId: 1 }, { unique: true });
        await clipsCollection.createIndex({ matchId: 1, createdAt: 1 });
        await clipsCollection.createIndex({ matchId: 1, innings: 1, over: 1, ballInOver: 1 });
        // Canonical job identity (see buildClipId/finalizeClip) — sparse
        // because clips ingested before this field existed have none;
        // unique so two ingests of the exact same event can never create
        // two docs (finalizeClip upserts on this instead of inserting).
        await clipsCollection.createIndex({ clipId: 1 }, { unique: true, sparse: true });
        await deletedClipsCollection.createIndex({ clipId: 1 }, { unique: true });
        // Restart-safe retry sweep scans exactly this shape of query.
        await clipsCollection.createIndex({ status: 1, retryCount: 1 });
        // 🔗 Clip ↔ player linking (see "PLAYER IDENTITY FOR CLIPS & STATS"
        // below): fast "this player's clips" lookups scoped to one match,
        // one owner's whole account (career), or filtered by clip type.
        await clipsCollection.createIndex({ matchId: 1, strikerKey: 1, eventType: 1 });
        // Wicket clips belong to the batter who was given out (a non-striker
        // run out is not the striker's dismissal) — see clipBatterKey().
        await clipsCollection.createIndex({ matchId: 1, dismissedPlayerKey: 1, eventType: 1 });
        await clipsCollection.createIndex({ deliveryId: 1 }, { sparse: true });
        await clipsCollection.createIndex({ matchId: 1, bowlerKey: 1, eventType: 1 });
        await clipsCollection.createIndex({ ownerUid: 1, strikerKey: 1, createdAt: -1 });
        await clipsCollection.createIndex({ ownerUid: 1, bowlerKey: 1, createdAt: -1 });
        await clipsCollection.createIndex({ matchId: 1, battingTeam: 1, eventType: 1 });
        // One doc per (owner, league) pair — owner-scoped so two different
        // customers naming a league the same thing (e.g. "Summer Cup") never
        // collide/overwrite each other. ownerUid comes from the logged-in
        // Firebase user (see index.html's `scorvix_uid`), matching how the
        // rest of this app already identifies "whose data is whose".
        await leaguesCollection.createIndex({ ownerUid: 1, leagueKey: 1 }, { unique: true });
        // Public tournament portal links (see /api/league/:name/public-link) —
        // sparse because most league docs never mint one.
        await leaguesCollection.createIndex({ publicToken: 1 }, { unique: true, sparse: true });
        // 🩹 matchRecords indexes — one doc per match now (see comment above
        // matchRecordsCollection's assignment). ownerUid+leagueKey+matchId is
        // unique (the owner-scoped save/list/delete path); leagueKey+matchId
        // and leagueKey+roomId cover the public lookup paths, which never
        // carry an ownerUid (see GET /api/public/match/:id).
        await matchRecordsCollection.createIndex({ ownerUid: 1, leagueKey: 1, matchId: 1 }, { unique: true });
        await matchRecordsCollection.createIndex({ leagueKey: 1, matchId: 1 });
        await matchRecordsCollection.createIndex({ leagueKey: 1, roomId: 1 });
        // playerId is globally unique; nameKeys is multikey so a lookup by
        // any one of a player's known spelling variants, scoped to their
        // owner, resolves straight to the right playerId doc.
        await playersCollection.createIndex({ playerId: 1 }, { unique: true });
        await playersCollection.createIndex({ ownerUid: 1, nameKeys: 1 }, { unique: true });
        await teamsCollection.createIndex({ ownerUid: 1, teamId: 1 }, { unique: true });
        await teamsCollection.createIndex({ ownerUid: 1, nameKey: 1 }, { unique: true });
        await matchVersionsCollection.createIndex({ ownerUid: 1, matchId: 1, versionedAt: -1 });
        await ballsArchiveCollection.createIndex({ matchId: 1, archivedAt: -1 });
        // 🛟 One row per delivery, even if the panel has to send it more than
        // once. ballUid is minted client-side per delivery (see the ball
        // outbox in cricket-panel*.html) so a retried/queued ball can never
        // land twice; sparse because every ball logged before the outbox
        // existed has none.
        await ballsCollection.createIndex({ ballUid: 1 }, { unique: true, sparse: true });
        await initTournamentMerge();
        await initScorecardImport();
        await initPlayerIdentity(); // (after the import: it rewrites imported commentary too)
        console.log('🍃 MongoDB connected —', mongoDb.databaseName);
        dedupeCrossTournamentMatches(); // background, never blocks startup
        backfillClipDeliveryIds().catch(err => console.log('Clip delivery backfill error:', err.message || err)); // background

        // 🩹 One-time migration: move any matches still embedded in a league
        // doc's `matches[]` array (the old, size-limited design) into their
        // own matchRecords documents, then strip the array off the league
        // doc so it shrinks back down. Guarded by a flag in `settings` so it
        // only ever runs once, and is safe to leave in permanently — every
        // future boot just does one cheap findOne and skips.
        await migrateEmbeddedMatchesToOwnDocs();
    } catch (err) {
        console.log('MongoDB connection error:', err);
    }
}

// 🆔 OLDER CLIPS → THEIR DELIVERY. A clip from before deliveryId existed
// is linked to its ball row once, when exactly one delivery at its over.ball
// fits it (ClipAttribution.legacyDeliveryForClip — the same striker, an event
// that delivery can have been). Two that fit (a wicket at 19.5 and a Wide +
// Run Out also at 19.5) or none: the clip is left as it was and marked, never
// given a guess. Clips of the last 10 minutes are left for the panel's own
// classify, which names the delivery itself. Every clip is looked at once.
async function backfillClipDeliveryIds() {
    if (!clipsCollection || !ballsCollection) return { linked: 0, ambiguous: 0, none: 0 };
    const counts = { linked: 0, ambiguous: 0, none: 0 };
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (;;) {
        const batch = await clipsCollection.find({
            deliveryId: { $in: [null] }, deliveryBackfill: { $exists: false }, deliveryDeleted: { $ne: true },
            over: { $ne: null }, ballInOver: { $ne: null }, createdAt: { $not: { $gte: cutoff } }
        }).limit(300).toArray();
        if (!batch.length) break;
        const byMatch = new Map();
        batch.forEach(c => { if (!byMatch.has(c.matchId)) byMatch.set(c.matchId, []); byMatch.get(c.matchId).push(c); });
        for (const [matchId, clips] of byMatch) {
            const balls = (await ballsCollection.find({ matchId, over: { $in: [...new Set(clips.map(c => c.over))] } }).toArray()).filter(b => b.kind !== 'PEN');
            for (const c of clips) {
                const slot = balls.filter(b => (Number(b.innings) || 1) === (Number(c.innings) || 1) && b.over === c.over && b.ballInOver === c.ballInOver);
                const fits = slot.filter(b => ClipAttribution.clipFitsBall(c, b));
                const one = fits.length === 1 ? fits[0] : null;
                const mark = one && one.ballUid ? 'linked' : fits.length > 1 ? 'ambiguous' : 'none';
                counts[mark]++;
                await clipsCollection.updateOne({ _id: c._id, deliveryId: { $in: [null] } },
                    { $set: { deliveryBackfill: mark, deliveryBackfillAt: Date.now(), ...(mark === 'linked' ? { deliveryId: String(one.ballUid), deliveryNamed: false } : {}) } });
            }
            if (typeof invalidateClipsCache === 'function') invalidateClipsCache(matchId);
        }
    }
    if (counts.linked || counts.ambiguous) console.log(`🆔 Older clips → their delivery: ${counts.linked} linked, ${counts.ambiguous} left (more than one delivery fits), ${counts.none} with no delivery that fits`);
    return counts;
}

// 🩹 See the big comment above matchRecordsCollection's assignment: this
// moves every match still sitting inside a league doc's old `matches[]`
// array into its own matchRecords document, then $unsets that array so the
// league doc stops growing without bound. Runs once (settings flag), is
// idempotent, and never touches a league doc that has nothing to migrate.
async function migrateEmbeddedMatchesToOwnDocs() {
    if (!leaguesCollection || !matchRecordsCollection || !settingsCollection) return;
    try {
        const flag = await settingsCollection.findOne({ _id: 'matchRecordsMigration' });
        if (flag && flag.done) return;

        const cursor = leaguesCollection.find(
            { matches: { $exists: true, $not: { $size: 0 } } },
            { projection: { ownerUid: 1, leagueKey: 1, matches: 1 } }
        );
        let leaguesMigrated = 0, matchesMigrated = 0;
        while (await cursor.hasNext()) {
            const doc = await cursor.next();
            const matches = doc.matches || [];
            if (!matches.length) continue;
            const ops = matches
                .filter(m => m && m.matchId)
                .map(m => ({
                    updateOne: {
                        filter: { ownerUid: doc.ownerUid, leagueKey: doc.leagueKey, matchId: m.matchId },
                        update: { $setOnInsert: { ownerUid: doc.ownerUid, leagueKey: doc.leagueKey }, $set: m },
                        upsert: true
                    }
                }));
            if (ops.length) {
                await matchRecordsCollection.bulkWrite(ops, { ordered: false });
                matchesMigrated += ops.length;
            }
            // Shrink the league doc back down now that its matches live in
            // their own documents — this is the whole point of the fix.
            await leaguesCollection.updateOne({ _id: doc._id }, { $unset: { matches: '' } });
            leaguesMigrated++;
        }
        await settingsCollection.updateOne(
            { _id: 'matchRecordsMigration' },
            { $set: { done: true, leaguesMigrated, matchesMigrated, migratedAt: Date.now() } },
            { upsert: true }
        );
        if (leaguesMigrated) {
            console.log(`🩹 Migrated ${matchesMigrated} matches out of ${leaguesMigrated} oversized league docs into matchRecords.`);
        }
    } catch (err) {
        console.log('matchRecords migration error (will retry next boot):', err);
    }
}

connectMongo();

// ================================================================
// 📁 GOOGLE DRIVE (service account) — uploads finished clips straight
// into a folder the operator owns. One-time setup: create a service
// account in Google Cloud, put its JSON key in GOOGLE_SERVICE_ACCOUNT_JSON,
// and have the operator share their Drive folder with that account's
// email (Editor access). No per-operator login/OAuth needed after that
// — but since the SERVICE ACCOUNT (not the operator) technically owns
// any file it creates, uploads only stay reliable long-term on a paid
// Google Workspace / Shared Drive folder — a personal Gmail account's
// folder can start rejecting uploads once the service account's own
// (near-zero) storage quota fills up. This was a deliberate trade-off
// for simplicity (paste-a-link, no OAuth popups) over that reliability.
// ================================================================
let driveClient = null;
// Captured from the service account JSON at init — surfaced in error
// messages / system-health so the owner knows exactly which email a
// Drive file/folder needs to be shared with (see uploadClipToDrive and
// the manual "Attach Clip" routes below).
let DRIVE_SERVICE_ACCOUNT_EMAIL = null;
// Per-match Drive connection state (OAuth token+folder, or a legacy
// service-account folder id) — a match can be connected to Drive
// independently of whether/how its video is being recorded.
// { matchId: { driveOAuth: {accessToken, folderId, connectedAt}, driveFolderId } }
const driveConnections = {};
function initDriveClient() {
    const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if (!raw) {
        console.log('⚠️  GOOGLE_SERVICE_ACCOUNT_JSON not set — Drive upload is disabled until it is.');
        return;
    }
    try {
        const creds = JSON.parse(raw);
        const auth = new google.auth.JWT(
            creds.client_email,
            null,
            creds.private_key,
            ['https://www.googleapis.com/auth/drive']
        );
        driveClient = google.drive({ version: 'v3', auth });
        DRIVE_SERVICE_ACCOUNT_EMAIL = creds.client_email;
        console.log('📁 Google Drive service account ready:', creds.client_email);
    } catch (err) {
        console.log('Drive credentials parse error:', err);
    }
}
initDriveClient();

// Accepts either a full folder share link (…/folders/<id>?usp=sharing)
// or a bare folder ID pasted directly.
function extractDriveFolderId(link) {
    if (!link) return null;
    const trimmed = link.trim();
    const folderMatch = trimmed.match(/folders\/([a-zA-Z0-9_-]+)/);
    if (folderMatch) return folderMatch[1];
    if (/^[a-zA-Z0-9_-]{10,}$/.test(trimmed)) return trimmed;
    return null;
}

// Same idea as extractDriveFolderId above, but for a single FILE link
// (…/file/d/<id>/view, …?id=<id>, or a bare file id) — used by the
// manual "Attach Clip from Drive" route below.
function extractDriveFileId(link) {
    if (!link) return null;
    const trimmed = link.trim();
    const fileMatch = trimmed.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) || trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (fileMatch) return fileMatch[1];
    if (/^[a-zA-Z0-9_-]{10,}$/.test(trimmed)) return trimmed;
    return null;
}

// Builds this clip's canonical identity — the SAME string every leg of
// the pipeline (local Stream Engine, Render, R2 key, Drive filename,
// Mongo doc) keys off of. Deterministic from matchId+eventType+
// eventTimestamp so a retried/duplicate request for the exact same
// event always resolves to the exact same clipId — never a second,
// duplicate upload or a second Mongo doc for one real event.
function buildClipId(matchId, eventType, eventTimestamp) {
    return `${safeMatchId(matchId)}_${String(eventType || 'CLIP').toUpperCase()}_${eventTimestamp}`;
}

// Deterministic filename — NOT time-of-upload-based (the old version
// baked Date.now() into the name, so every retry minted a brand new
// filename/key — the opposite of idempotent: a clip retried 3 times
// before succeeding could leave 3 different half-uploaded objects
// behind instead of ever cleanly reusing/overwriting the one true one).
function buildClipFileName(clipId) {
    return `${clipId}.mp4`;
}

// Fire-and-forget — never blocks the clip pipeline. If no folder has
// been set for this match yet, it just logs and skips (clip file still
// stays on the server's disk either way).
//
// Two ways a match can be connected to Drive, tried in this order:
//  1. Per-user OAuth (driveConnections[matchId].driveOAuth) — operator
//     clicked "Connect Google Drive" and picked their own folder via the
//     Picker. No manual sharing needed, but the access token only lives
//     ~1hr — if it's expired/revoked the upload just fails and logs it;
//     recording itself is completely unaffected either way.
//  2. Legacy service-account folder (driveFolderId) — operator manually
//     shared a folder with the service account's email and pasted the link.
//
// Idempotent: if this clipId is already marked 'uploaded' in Mongo
// (e.g. the retry sweep and an in-flight finalizeClip() raced), this
// returns true immediately without uploading a second copy.
async function uploadClipToDrive(clipId, matchId, filePath) {
    // 'failed' here means a previous attempt already ran for this clip —
    // the only case where Drive might already be holding a copy we don't
    // know about, and so the only case worth paying for the lookup below.
    let priorDriveStatus = null;
    if (clipsCollection) {
        try {
            const existing = await clipsCollection.findOne({ clipId }, { projection: { driveStatus: 1 } });
            if (existing && existing.driveStatus === 'uploaded') return true;
            priorDriveStatus = existing ? existing.driveStatus || null : null;
        } catch (err) { /* fall through and attempt the upload anyway */ }
    }

    const conn = driveConnections[matchId];
    const oauth = conn && conn.driveOAuth;

    let uploadClient = null;
    let folderId = null;

    if (oauth && oauth.accessToken) {
        const userAuth = new google.auth.OAuth2();
        userAuth.setCredentials({ access_token: oauth.accessToken });
        uploadClient = google.drive({ version: 'v3', auth: userAuth });
        folderId = oauth.folderId;
    } else if (driveClient) {
        uploadClient = driveClient;
        folderId = conn && conn.driveFolderId;
        if (!folderId && matchesCollection) {
            try {
                const doc = await matchesCollection.findOne({ matchId });
                folderId = doc && doc.driveFolderId;
            } catch (err) { console.log('Mongo drive-folder lookup error:', err); }
        }
    }

    if (!uploadClient || !folderId) {
        console.log(`No Drive connection for match ${matchId} — clip stays local only: ${filePath}`);
        if (clipsCollection) await clipsCollection.updateOne({ clipId }, { $set: { driveStatus: 'failed', driveError: 'No Drive connection configured for this match' } }).catch(() => {});
        return false;
    }

    const fileName = buildClipFileName(clipId);

    // 🩹 Self-heal, on RETRIES ONLY: if a previous attempt actually created
    // this file in Drive but still reported failure (e.g. the write-after-
    // upload race fixed below, before this fix existed), don't upload a
    // second copy — find the one that's already there and adopt it. Skipped
    // on a clip's first attempt, where nothing can be there yet and the
    // extra round-trip would only delay every single upload.
    if (priorDriveStatus === 'failed') try {
        const existingFile = await uploadClient.files.list({
            q: `name = '${fileName.replace(/'/g, "\\'")}' and '${folderId}' in parents and trashed = false`,
            fields: 'files(id, webViewLink)',
            pageSize: 1
        });
        const found = existingFile.data && existingFile.data.files && existingFile.data.files[0];
        if (found) {
            if (clipsCollection) {
                await clipsCollection.updateOne(
                    { clipId },
                    { $set: { driveStatus: 'uploaded', driveFileId: found.id, driveUrl: found.webViewLink, driveUploadedAt: Date.now() }, $unset: { driveError: '' } }
                ).catch(() => {});
            }
            console.log(`☁️  Drive already has ${fileName} (from an earlier attempt) — reusing it instead of uploading again`);
            return true;
        }
    } catch (err) {
        // Lookup failing is not fatal — just fall through to a normal upload.
    }

    // Step 1: the upload itself. Only a failure HERE means Drive doesn't
    // have the file — anything after this point must never be allowed to
    // turn a real success back into a reported failure.
    let uploadRes;
    try {
        uploadRes = await uploadClient.files.create({
            requestBody: { name: fileName, parents: [folderId] },
            media: { mimeType: 'video/mp4', body: fs.createReadStream(filePath) },
            fields: 'id, webViewLink'
        });
    } catch (err) {
        console.log(`Drive upload error (${fileName}):`, err.message || err);
        if (clipsCollection) {
            await clipsCollection.updateOne({ clipId }, { $set: { driveStatus: 'failed', driveError: String(err.message || err).slice(0, 500) } }).catch(() => {});
        }
        return false;
    }
    console.log(`☁️  Uploaded to Drive: ${fileName}`);

    // Step 2: record it. The file is genuinely in Drive now — a transient
    // Mongo hiccup here must NEVER be reported as an upload failure (that
    // used to make the retry sweep upload a DUPLICATE copy of the exact
    // same clip on its next pass, and kept the "tick" from ever showing
    // even though the clip was already safely on Drive). Retry the write
    // a few times instead; if it still doesn't stick, the self-heal lookup
    // above will find this file next time round rather than re-uploading.
    if (clipsCollection) {
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                await clipsCollection.updateOne(
                    { clipId },
                    { $set: { driveStatus: 'uploaded', driveFileId: uploadRes.data.id, driveUrl: uploadRes.data.webViewLink, driveUploadedAt: Date.now() }, $unset: { driveError: '' } }
                );
                break;
            } catch (err) {
                console.log(`Drive status write for ${clipId} failed (attempt ${attempt}/3):`, err.message || err);
                if (attempt < 3) await new Promise((r) => setTimeout(r, 400 * attempt));
            }
        }
    }
    return true;
}

// Uploads a clip to Cloudflare R2 (same shape as uploadClipToDrive above)
// and saves the public playback URL on the clip's Mongo record — this is
// the URL the scorecard's video player actually points at for anything
// less than a year old. Mongo NEVER stores the video bytes — only this
// small metadata doc (matchId, playerKeys, eventType, r2Url/driveUrl).
// The actual .mp4 lives only in R2 (and optionally Drive); see
// finalizeClip below, which only deletes the local Render-disk copy
// once BOTH of these uploads confirm success, so Render's disk is
// never the permanent home for video either, and a clip is never lost
// to a premature delete while one leg is still failing/retrying.
//
// Idempotent (same reasoning as uploadClipToDrive above) — and the R2
// key itself is deterministic (matches/<matchId>/clips/<clipId>.mp4),
// so even if the idempotency check below ever raced, a retried PutObject
// for the same clipId simply overwrites the same object rather than
// creating a duplicate.
async function uploadClipToR2(clipId, matchId, filePath) {
    if (!r2Client || !R2_BUCKET_NAME) {
        console.log(`No R2 connection configured — clip stays Drive-only: ${filePath}`);
        if (clipsCollection) await clipsCollection.updateOne({ clipId }, { $set: { r2Status: 'failed', r2Error: 'R2 not configured on this server' } }).catch(() => {});
        return false;
    }
    if (clipsCollection) {
        try {
            const existing = await clipsCollection.findOne({ clipId }, { projection: { r2Status: 1 } });
            if (existing && existing.r2Status === 'uploaded') return true;
        } catch (err) { /* fall through and attempt the upload anyway */ }
    }

    const key = `matches/${matchId}/clips/${clipId}.mp4`;

    // Step 1: the upload itself. Only a failure HERE means R2 doesn't have
    // the bytes — anything after this point must never turn a real success
    // back into a reported failure (see the matching fix in
    // uploadClipToDrive above for the exact bug this avoids: a transient
    // Mongo hiccup right after a real upload was making the clip retry
    // forever and never show as done, even though the object already
    // existed in R2 the whole time).
    try {
        // Reading the whole clip into a Buffer (clips are only a few MB —
        // well within memory limits) instead of streaming it lets the SDK
        // know the exact Content-Length upfront and skips the chunked/
        // trailer-checksum upload path entirely — the combination that was
        // causing R2 to accept the request (hence the operation count going
        // up) but never actually store the bytes (hence 0 B / no object).
        const fileBuffer = fs.readFileSync(filePath);
        await r2Client.send(new PutObjectCommand({
            Bucket: R2_BUCKET_NAME,
            Key: key,
            Body: fileBuffer,
            ContentLength: fileBuffer.length,
            ContentType: 'video/mp4',
            // Clips are immutable (deterministic key per clipId) — let browsers and the Cloudflare
            // edge keep them for a year instead of revalidating / re-fetching from R2 every view.
            CacheControl: clipMedia.CLIP_CACHE_CONTROL
        }));
    } catch (err) {
        console.log(`R2 upload error (${key}):`, err.message || err);
        if (clipsCollection) {
            await clipsCollection.updateOne({ clipId }, { $set: { r2Status: 'failed', r2Error: String(err.message || err).slice(0, 500) } }).catch(() => {});
        }
        return false;
    }
    console.log(`☁️  Uploaded to R2: ${key}`);

    // Step 2: record it. Retry the write a few times rather than ever
    // reporting this leg as failed once the bytes are genuinely in R2 —
    // the deterministic key means a later retry (from a stale status)
    // simply overwrites the same object, so this can never create a
    // duplicate the way a Drive miss used to.
    const publicUrl = R2_PUBLIC_URL ? `${R2_PUBLIC_URL}/${key}` : null;
    if (clipsCollection) {
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                await clipsCollection.updateOne(
                    { clipId },
                    { $set: { r2Status: 'uploaded', r2Key: key, r2Url: publicUrl, r2UploadedAt: Date.now() }, $unset: { r2Error: '' } }
                );
                break;
            } catch (err) {
                console.log(`R2 status write for ${clipId} failed (attempt ${attempt}/3):`, err.message || err);
                if (attempt < 3) await new Promise((r) => setTimeout(r, 400 * attempt));
            }
        }
    }
    return true;
}

// Poster JPEG for the <video poster> (best-effort: a failure here never affects the clip itself).
async function uploadClipPosterToR2(clipId, matchId, posterPath) {
    if (!r2Client || !R2_BUCKET_NAME || !posterPath) return false;
    const key = `matches/${matchId}/clips/${clipId}.jpg`;
    try {
        const body = fs.readFileSync(posterPath);
        await r2Client.send(new PutObjectCommand({
            Bucket: R2_BUCKET_NAME, Key: key, Body: body, ContentLength: body.length,
            ContentType: 'image/jpeg', CacheControl: clipMedia.CLIP_CACHE_CONTROL
        }));
        if (clipsCollection && R2_PUBLIC_URL) {
            await clipsCollection.updateOne({ clipId }, { $set: { r2PosterKey: key, r2PosterUrl: `${R2_PUBLIC_URL}/${key}` } });
        }
        return true;
    } catch (err) {
        console.log(`R2 poster upload error (${key}):`, err.message || err);
        return false;
    }
}

const io = new Server(server, {
    cors: { origin: "*", methods: ["GET", "POST"] },
    // A ping every 10 s; a page has 20 s to answer it. The answer travels
    // behind whatever that page is already sending, and in a long match one
    // message can be big — a Test match's whole state on reconnect (1 MB and
    // more), a graphic with its crests — on a venue line whose upload also
    // carries the live stream. At 10 s the server gave up on a page that was
    // still sending, the page connected again and sent it all again: the
    // overlay and the phone remote cut off over and over on a good line.
    // A dead line is still noticed within ~30 s.
    pingInterval: 10000,
    pingTimeout: 20000,
    // One message from a panel may be big: the whole match on (re)connect,
    // or a graphic that carries both crests and the tournament's. At the
    // 1 MB default a bigger one does not fail alone — the server drops the
    // whole connection, the panel connects again, sends it again, and is
    // dropped again, over and over, for that one match.
    maxHttpBufferSize: 8e6
});

// ⚡ LIVE SYNC (see live-sync.js) — the cricket state goes out as "what
// changed" to the pages that take it that way, and whole to every other.
// A page that connects with ?ls=1 is kept in a twin room "<room>#ls" of
// every room it is in (wherever the handlers below move it), so one emit
// reaches the patch-takers and `.except()` keeps them out of the whole one.
const LS_TWIN = '#ls';
const lsSocket = (s) => !!(s && s.handshake && s.handshake.query && String(s.handshake.query.ls) === String(LiveSync.VERSION));
// 🧊 GLOBAL PUBLISHING FREEZE (see publish-freeze.js) — who is "the public".
// A match room holds the scorer's own pages (the panels, the player helper's
// operator page) and the pages the public sees (overlays in vMix / OBS, the
// LED output, the live scorecard). While the owner's freeze is on, only the
// public's copy stands still; the scorer's pages keep getting everything, so
// a panel that opens or reconnects always gets the latest state.
// A page is the scorer's when it says so (?role=scorer — the panels do),
// when it was opened from a panel page (the Referer of its connection, so a
// panel opened before this update counts too), or as soon as it sends any
// scoring. Every other page is the public's: it is kept in "<room>#pub" too
// (and "<room>#publs" when it takes patches), so `.except()` can leave it out.
const PUB_TWIN = '#pub';
const PUBLS_TWIN = '#publs';
const isTwinRoom = (room) => room.endsWith(LS_TWIN) || room.endsWith(PUB_TWIN) || room.endsWith(PUBLS_TWIN);
const SCORER_PAGE_RE = /^\/(?:cricket-panel[23]?(?:\.html)?|t\/[^/]+\/panel|player-helper(?:\.html)?)\/?$/i;
function isScorerHandshake(h) {
    const q = (h && h.query) || {};
    if (q.role === 'scorer') return true;
    const ref = h && h.headers && h.headers.referer;
    if (!ref) return false;
    try { return SCORER_PAGE_RE.test(new URL(String(ref)).pathname); } catch (e) { return false; }
}
io.use((socket, next) => { socket.data.pub = !isScorerHandshake(socket.handshake); next(); });
function makeScorerSocket(socket) {
    if (!socket.data.pub) return;
    socket.data.pub = false;
    for (const r of [...socket.rooms]) if (r.endsWith(PUB_TWIN) || r.endsWith(PUBLS_TWIN)) socket.leave(r);
}
io.of('/').adapter.on('join-room', (room, id) => {
    if (typeof room !== 'string' || room === id || isTwinRoom(room)) return;
    const s = io.of('/').sockets.get(id);
    if (!s) return;
    const ls = lsSocket(s);
    if (ls) s.join(room + LS_TWIN);
    if (s.data && s.data.pub) {
        s.join(room + PUB_TWIN);
        if (ls) s.join(room + PUBLS_TWIN);
    }
});
io.of('/').adapter.on('leave-room', (room, id) => {
    if (typeof room !== 'string' || room === id || isTwinRoom(room)) return;
    const s = io.of('/').sockets.get(id);
    if (s) { s.leave(room + LS_TWIN); s.leave(room + PUB_TWIN); s.leave(room + PUBLS_TWIN); }
});
// A room's cricket messages: to everyone in it — or, while the owner's
// freeze is on, to the scorer's pages only.
function cricketRoomOut(room) {
    return publishFreeze.isFrozen() ? io.to(room).except(room + PUB_TWIN) : io.to(room);
}
// Per room, the patch stream its takers are on (an encoder of the last state
// sent them); gone with the last of them.
const cricketPatchStreams = new Map();
io.of('/').adapter.on('delete-room', (room) => {
    if (typeof room === 'string' && room.endsWith(LS_TWIN)) cricketPatchStreams.delete(room.slice(0, -LS_TWIN.length));
});
// The room's cricket state to everyone in it — the whole of it as always, or
// as a patch on the room's stream. (🧊 While the owner's freeze is on, to
// the scorer's pages only: the public keeps what it has.)
function emitCricketState(room, cs) {
    const frozen = publishFreeze.isFrozen();
    let whole = io.to(room).except(room + LS_TWIN);
    if (frozen) whole = whole.except(room + PUB_TWIN);
    whole.emit('liveCricketScore', cs);
    streamCricketState(room, cs, null, frozen);
}
// `cs` as the next patch on the room's stream, to its takers (`skip`: one
// socket it is not for; `scorerOnly`: not to the public's pages — the
// freeze — which then get a whole message when it ends)
function streamCricketState(room, cs, skip, scorerOnly) {
    const takers = io.of('/').adapter.rooms.get(room + LS_TWIN);
    if (!takers || !takers.size) { cricketPatchStreams.delete(room); return; }
    let enc = cricketPatchStreams.get(room), msg = null;
    if (!enc) { enc = LiveSync.createEncoder(); cricketPatchStreams.set(room, enc); }
    try { msg = enc.encode(cs); } catch (e) { msg = null; }
    let to = io.to(room + LS_TWIN);
    if (scorerOnly) to = to.except(room + PUB_TWIN);
    if (skip) to = to.except(skip);
    if (!msg) { cricketPatchStreams.delete(room); to.emit('liveCricketScore', cs); return; }  // not a plain state: whole, and the stream starts again
    msg.k = 'cricket';
    to.emit('ls:patch', msg);
}
// A full message putting one patch-taker on the room's stream (as it joins,
// or when it lost its place), or null if `cs` cannot go that way.
function cricketStreamSnapshot(room, socket, cs) {
    if (!cs || typeof cs !== 'object' || Array.isArray(cs)) return null;
    let enc = cricketPatchStreams.get(room);
    try {
        if (enc && !enc.same(cs)) {
            // the room's copy changed without being sent (loaded from storage
            // after the last send): the stream's other takers get that now, so
            // the stream stays the room's copy (a page that takes the whole
            // state gets it with the next send, as it always did)
            streamCricketState(room, cs, socket.id, publishFreeze.isFrozen());
            enc = cricketPatchStreams.get(room);
        }
        if (!enc) { enc = LiveSync.createEncoder(); cricketPatchStreams.set(room, enc); enc.encode(cs); }
        const msg = enc.snapshot();
        if (msg) msg.k = 'cricket';
        return msg;
    } catch (e) { return null; }
}
function sendCricketStateTo(socket, room, cs) {
    // 🧊 a public page while the owner's freeze is on: what the public last
    // saw of this room, whole (its patch stream starts again when it ends)
    if (socket.data.pub && publishFreeze.isFrozen()) {
        const v = publishFreeze.roomView(room);
        const out = v ? v.cricketState : cs;
        if (out) socket.emit('liveCricketScore', out);
        return;
    }
    const msg = lsSocket(socket) ? cricketStreamSnapshot(room, socket, cs) : null;
    if (msg) socket.emit('ls:patch', msg); else socket.emit('liveCricketScore', cs);
}
// 🧊 A public page that lost its place on the stream while frozen: a full
// message of what the public last saw (its own encoder — the room's stream
// carries on for the scorer's pages).
function frozenStreamSnapshot(room, cs) {
    const v = publishFreeze.roomView(room);
    const out = v ? v.cricketState : cs;
    if (!out || typeof out !== 'object' || Array.isArray(out)) return null;
    try {
        const enc = LiveSync.createEncoder();
        enc.encode(out);
        const msg = enc.snapshot();
        if (msg) msg.k = 'cricket';
        return msg;
    } catch (e) { return null; }
}
// 🧊 The freeze ended: a room that moved while it was on goes to its public
// pages once — its latest whole state, its graphic on air and the graphic
// choices. Not a replay: whatever happened in between is in that state.
function republishCricketRoom(room) {
    const rs = roomStates[room];
    if (!rs) return;
    const cs = rs.cricketState;
    if (cs) {
        io.to(room + PUB_TWIN).except(room + PUBLS_TWIN).emit('liveCricketScore', cs);
        const takers = io.of('/').adapter.rooms.get(room + PUBLS_TWIN);
        if (takers && takers.size) {
            let msg = null;
            try {
                let enc = cricketPatchStreams.get(room);
                if (enc && !enc.same(cs)) { streamCricketState(room, cs, null, true); enc = cricketPatchStreams.get(room); }
                if (!enc) { enc = LiveSync.createEncoder(); cricketPatchStreams.set(room, enc); enc.encode(cs); }
                msg = enc.snapshot();
            } catch (e) { msg = null; }
            if (msg) { msg.k = 'cricket'; io.to(room + PUBLS_TWIN).emit('ls:patch', msg); }
            else io.to(room + PUBLS_TWIN).emit('liveCricketScore', cs);
        }
    }
    io.to(room + PUB_TWIN).emit('cricketGraphicState', bcgPublic(rs.cricketGraphic || bcgIdle()));
    io.to(room + PUB_TWIN).emit('cricketGraphicPrefs', bcgPrefsOf(rs));
}

// 🔒 The static file server below serves this whole project folder, which
// also holds the server's own source code (this file, the sport servers,
// the import/merge engines), the test suite, the local-PC helper folders and
// the notes. None of those is ever loaded by a page — they are only
// require()d here or run on the operator's PC — so they are answered with a
// plain 404 instead of being downloadable by anyone who guesses the name.
// Every file a page really loads (the panels, scorecards, overlays, their
// .js/.css, images, launcher zips) is untouched.
const SERVER_ONLY_FILES = new Set([
    'server.js', 'tennis-server.js', 'volleyball-server.js', 'football-graphics-server.js',
    'clip-media.js', 'cricket-remote.js', 'highlight-edit.js', 'highlight-wheel.js',
    'player-helper.js', 'player-identity.js', 'scorecard-extract.js', 'scorecard-import.js',
    'tennis-draw.js', 'tennis-report.js', 'tournament-merge.js',
    'volleyball-pdf.js', 'volleyball-report.js', 'volleyball-stats.js',
    'client-scorecards.js', 'publish-freeze.js', 'package.json', 'package-lock.json'
]);
const SERVER_ONLY_DIRS = ['test', 'stream-engine', 'clipper-helper', 'tennis-clipper-helper', 'volleyball-clipper-helper', 'node_modules', 'media', 'recordings', 'clips'];
function isServerOnlyPath(reqPath) {
    let p;
    try { p = decodeURIComponent(String(reqPath || '')); } catch (e) { return true; }
    p = p.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\/+/, '').toLowerCase();
    if (!p) return false;
    const first = p.split('/')[0];
    if (SERVER_ONLY_DIRS.includes(first)) return true;
    if (!p.includes('/') && SERVER_ONLY_FILES.has(p)) return true;
    if (p.endsWith('.md')) return true;
    return false;
}
app.use((req, res, next) => {
    if ((req.method === 'GET' || req.method === 'HEAD') && isServerOnlyPath(req.path)) return res.status(404).send('Not found');
    next();
});

app.use(express.static(__dirname, {
    setHeaders(res, filePath) {
        // Same reasoning as sendHtmlNoCache() below: never let a browser or
        // CDN cache an .html page across deploys. Other static assets
        // (images/video/css/js) keep normal caching.
        if (filePath.endsWith('.html')) {
            res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
    }
}));
// A tournament carries its logo + the teams' small logos — more than the
// default 100kb body. Parsed here first; the global parser then skips it.
app.use('/api/league/:name/info', express.json({ limit: '3mb' }));
// 📷 Scorecard import: a corrected scorecard with two team logos is larger
// than the default 100kb (the photos themselves go up one by one as raw
// images, see the import router).
app.use('/api/scorecard-import', express.json({ limit: '2mb' }));
// 🏐 Volleyball: a team or tournament carries its logo (see volleyball-server.js).
app.use('/api/volleyball', express.json({ limit: '2mb' }));
// 🎾 Tennis: a player's portrait or a tournament logo (see tennis-server.js).
app.use('/api/tennis', express.json({ limit: '2mb' }));
// ⚽ Football graphics: a team logo, a player photo or a competition emblem
// (see football-graphics-server.js; player videos stream in raw, not as JSON).
app.use('/api/football', express.json({ limit: '3mb' }));
// 📸 Cricket: a player's photo (see PLAYER PHOTOS) — a picture, more than 100kb.
app.use('/api/players/photo', express.json({ limit: '1mb' }));
app.use(express.json());

// 👥 Player Helper — phone picks player names for the operator (see player-helper.js).
const playerHelper = require('./player-helper').setup({
    app, io,
    getRoomState: (room) => getRoomState(room),
    getCollection: () => (mongoDb ? mongoDb.collection('playerHelperLinks') : null),
});
// 📱 Phone Remote — a paired phone scores THROUGH the laptop panel; the
// laptop presses its own buttons, so overlay + clipper work as always
// (see cricket-remote.js).
require('./cricket-remote').setup({
    io, safeMatchId,
    getMatchLock: (roomId) => getMatchLock(roomId),
    lockTokenMatches: (lock, token) => lockTokenMatches(lock, token),
    getSecret: () => process.env.CRICKET_REMOTE_SECRET || matchLockSecret,
    whenReady: () => whenMongoReady(),
});
app.get('/cricket-remote', (req, res) => sendHtmlNoCache(res, __dirname + '/cricket-remote.html'));
// the redesigned phone page, side by side with the current one while it is tested
// (same pairing, same messages; the laptop's QR window can point to either)
app.get('/cricket-remote-next', (req, res) => sendHtmlNoCache(res, __dirname + '/cricket-remote-next.html'));
app.get('/player-helper', (req, res) => sendHtmlNoCache(res, __dirname + '/player-helper.html'));
app.get('/ph/:token', (req, res) => sendHtmlNoCache(res, __dirname + '/player-helper-mobile.html'));

// ================================================================
// 🎬 RECORDING + CLIPS
// Video capture and clip cutting happen ENTIRELY on the operator's own
// PC (see stream-engine/ — the local Stream Engine) and are NEVER sent
// here as continuous footage. Render only ever receives a short,
// already-finished clip (~20s .mp4) via /api/clips/ingest below, plus
// ordinary score/control traffic over Socket.IO.
//
// 🩹 REMOVED (audit finding): this file used to also expose
// /api/recording/start, /api/recording/chunk (up to 25MB of raw video
// per request!) and /api/recording/stop, backed by videoSource.js —
// an earlier ("Part 1") design where the BROWSER streamed continuous
// footage straight to Render's own disk. Nothing in the current panel
// calls these anymore (superseded by the local Stream Engine), but the
// endpoints were still live and reachable — a direct violation of
// "Render must never process/proxy 1080p video". Removed entirely,
// along with the cutClip()/videoSource-backed path and the Socket.IO
// 'requestClip' handler that invoked it. finalizeClip() below (used by
// /api/clips/ingest) is unaffected — it already only ever receives a
// finished clip file, never continuous video.
// ================================================================
function safeMatchId(id) {
    return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
}
const CLIPS_DIR = path.join(__dirname, 'clips'); // holds a finished clip only briefly, until R2 + Drive both confirm (see finalizeClip)

// Operator pastes their Drive folder's share link once (per match) —
// we resolve it to a folder ID and remember it both in-memory (fast
// path for uploads right after a clip is cut) and in Mongo (survives
// a server restart mid-match).
app.post('/api/set-drive-folder', async (req, res) => {
    const matchId = safeMatchId(req.body.matchId);
    const folderId = extractDriveFolderId(req.body.folderLink);
    if (!matchId || !folderId) {
        return res.status(400).json({ success: false, error: 'Valid matchId and Drive folder link are required' });
    }

    driveConnections[matchId] = driveConnections[matchId] || {};
    driveConnections[matchId].driveFolderId = folderId;
    if (matchesCollection) {
        try {
            await matchesCollection.updateOne({ matchId }, { $set: { matchId, driveFolderId: folderId } }, { upsert: true });
        } catch (err) { console.log('Mongo set-drive-folder error:', err); }
    }
    res.json({ success: true, folderId });
});

// 🔗 Per-user Google Drive connect (Picker flow) — operator signs into
// their OWN Google account in the browser, picks/creates a folder from
// their own Drive via the Picker widget, and the resulting short-lived
// access token + folder id land here. No manual "share this folder with
// our service account" step required. We verify the token can actually
// see the folder before accepting it, so a stale/bad token fails loudly
// here instead of silently on the first clip upload. The token is kept
// in memory only (not persisted to Mongo) since it expires in ~1hr —
// if it goes stale mid-match the operator just clicks "Connect" again.
app.post('/api/set-drive-folder-oauth', async (req, res) => {
    const matchId = safeMatchId(req.body.matchId);
    const { accessToken, folderId } = req.body;
    if (!matchId || !accessToken || !folderId) {
        return res.status(400).json({ success: false, error: 'matchId, accessToken and folderId are required' });
    }

    try {
        const userAuth = new google.auth.OAuth2();
        userAuth.setCredentials({ access_token: accessToken });
        const drive = google.drive({ version: 'v3', auth: userAuth });
        try {
            await drive.files.get({ fileId: folderId, fields: 'id, name' });
        } catch (firstErr) {
            // Picker-granted access can take a moment to propagate — one retry after a short wait.
            await new Promise(r => setTimeout(r, 1500));
            await drive.files.get({ fileId: folderId, fields: 'id, name' });
        }
    } catch (err) {
        console.log('Drive OAuth verify error:', err.message || err);
        return res.status(400).json({ success: false, error: 'Could not verify Drive access — please reconnect' });
    }

    driveConnections[matchId] = driveConnections[matchId] || {};
    driveConnections[matchId].driveOAuth = { accessToken, folderId, connectedAt: Date.now() };

    if (matchesCollection) {
        try {
            // Only the folder id is persisted — never the access token.
            await matchesCollection.updateOne({ matchId }, { $set: { matchId, driveFolderId: folderId, driveMode: 'oauth' } }, { upsert: true });
        } catch (err) { console.log('Mongo set-drive-folder-oauth error:', err); }
    }

    res.json({ success: true, folderId });
});

// Computes the one overall `status` field from the two independent
// upload legs — this is what the retry sweep, the admin dashboard and
// GET /api/clips/status/:clipId all key off of, instead of every reader
// re-deriving it from r2Status/driveStatus individually.
function computeClipStatus(r2Status, driveStatus) {
    if (r2Status === 'uploaded' && driveStatus === 'uploaded') return 'COMPLETE';
    if (r2Status === 'failed' || driveStatus === 'failed') return 'RETRY_PENDING';
    return 'UPLOADING';
}

// 🛡️ Mongo rejects an update whose $set and $setOnInsert touch the SAME
// field ("would create a conflict at ..."), and that rejection would fail
// the whole clip write — including the player/ball attachment. $set always
// carries the fresher value (it is what this request actually knows), so
// anything it writes is dropped from the insert-only defaults. Belt and
// braces around the two clip upserts below, both of which now merge in
// metadata from the offline queue.
function insertOnlyDefaults(setDoc, defaults) {
    const out = {};
    for (const [k, v] of Object.entries(defaults)) if (!(k in setDoc)) out[k] = v;
    return out;
}

// ================================================================
// 🔗 finalizeClip — called by /api/clips/ingest below once a FINISHED
// clip file (cut locally, on the operator's own PC, by the local
// Stream Engine — see stream-engine/server.js — or by the legacy
// ClipperHelper.exe path) has been handed to us whole as raw bytes.
// This does EXACTLY the same thing for either source: link it to real
// player identities via the canonical ball, upsert the Mongo job doc
// the clips/stats APIs (and the retry sweep) read, upload to R2 +
// Drive, then clean up the local copy — but ONLY once BOTH uploads
// have confirmed success (see the retry sweep further down for what
// happens when they haven't yet).
//
// Idempotent by clipId: a duplicate /api/clips/ingest for the exact
// same event (e.g. the Stream Engine's own retry queue re-sending a
// clip whose first attempt actually landed but whose ack was lost to a
// network blip) upserts the SAME doc instead of creating a second one,
// and re-attempts only whichever upload leg(s) haven't already
// succeeded — never a duplicate R2 object or Drive file (see the
// idempotency guards inside uploadClipToR2/uploadClipToDrive above).
// ================================================================
// 🔗 Everything that links a clip to Match → Innings → Over → Ball →
// Batsman → Bowler (→ fielder/dismissal), resolved from the canonical
// ball (logged via `logBall`, the permanent source of truth) with the
// panel-supplied ballMeta as fallback. Shared by finalizeClip (at ingest)
// and /api/clips/classify (HIGHLIGHTS clips, linked once the operator has
// entered the ball's outcome).
async function computeClipLinkage(matchId, ballMeta, uid, eventType) {
    // A HIGHLIGHTS press is cut before its delivery exists: the ballMeta it
    // comes with is the moment of the press, and whatever delivery sits at
    // that over.ball is an earlier one — its delivery is named when the
    // outcome is recorded (/api/clips/classify), never guessed here.
    const pressOnly = String(eventType || '').toUpperCase() === 'HIGHLIGHT' && !(ballMeta && ballMeta.deliveryId);
    const canonicalBall = pressOnly ? null : await findCanonicalBall(matchId, ballMeta, eventType);
    const ownerUid = await resolveOwnerUidForMatch(matchId, uid || (canonicalBall && canonicalBall.ownerUid));
    // personName() unwraps any stray {name,...} object (old data, or
    // any future client that sends one) into a clean string — see the
    // comment on personName() near playerKey() for why this matters.
    const striker = personName(canonicalBall && canonicalBall.striker) || personName(ballMeta && ballMeta.striker);
    const bowler = personName(canonicalBall && canonicalBall.bowler) || personName(ballMeta && ballMeta.bowler);
    const nonStriker = personName(canonicalBall && canonicalBall.nonStriker) || personName(ballMeta && ballMeta.nonStriker);
    const dismissal = (canonicalBall && canonicalBall.dismissal) || (ballMeta && ballMeta.dismissal) || null;
    const battingTeam = (canonicalBall && canonicalBall.battingTeam) || (ballMeta && ballMeta.battingTeam) || null;
    // 🌟 Prefer the canonical ball's already-resolved playerIds (same
    // identity the ball itself was logged under) and only fall back
    // to a fresh resolve if this clip has no matching ball yet.
    // 🌟 Order of trust: the canonical ball's own resolved id → the roster
    // id the event itself carried (strikerId/bowlerId, exactly what the
    // logBall handler prefers) → a name-based resolve. This matters most
    // for a clip that synced hours later from an offline queue: its ball
    // row may not exist yet, but the ids captured at the press do, so the
    // clip still attaches to the right player instead of guessing from a
    // name string.
    const strikerPlayerId = (canonicalBall && canonicalBall.strikerPlayerId) || (ownerUid ? await resolvePlayerIdExplicit(ownerUid, ballMeta && ballMeta.strikerId, striker) : (ballMeta && ballMeta.strikerId) || null);
    const nonStrikerPlayerId = (canonicalBall && canonicalBall.nonStrikerPlayerId) || (ownerUid ? await resolvePlayerIdExplicit(ownerUid, ballMeta && ballMeta.nonStrikerId, nonStriker) : (ballMeta && ballMeta.nonStrikerId) || null);
    const bowlerPlayerId = (canonicalBall && canonicalBall.bowlerPlayerId) || (ownerUid ? await resolvePlayerIdExplicit(ownerUid, ballMeta && ballMeta.bowlerId, bowler) : (ballMeta && ballMeta.bowlerId) || null);
    const fielderPlayerId = (canonicalBall && canonicalBall.dismissalFielderPlayerId) || (ownerUid ? await resolvePlayerIdExplicit(ownerUid, dismissal && dismissal.fielderId, dismissal && dismissal.fielder) : null);
    // 🏏 WHO WAS GIVEN OUT — frozen by the panel when the operator
    // confirmed the wicket (dismissal.batter/batterId on the ball row,
    // dismissedPlayer* on the clip's own ballMeta). Never inferred from
    // whoever is at the crease now. For a row from before this field
    // existed, every dismissal but a Run Out is the delivery's striker; a
    // legacy Run Out with no named batter stays the striker, exactly as
    // every clip was attributed before.
    const dismissedFromBall = canonicalBall && canonicalBall.dismissal && canonicalBall.dismissal.batter
        ? { name: personName(canonicalBall.dismissal.batter), id: canonicalBall.dismissedPlayerId || null, rosterId: canonicalBall.dismissal.batterId || null } : null;
    const metaDismissedName = personName(ballMeta && (ballMeta.dismissedPlayer || (ballMeta.dismissal && ballMeta.dismissal.batter)));
    const metaDismissedId = (ballMeta && (ballMeta.dismissedPlayerId || (ballMeta.dismissal && ballMeta.dismissal.batterId))) || null;
    let dismissedName = null, dismissedPlayerId = null;
    if (dismissal && !/retired/i.test(String(dismissal.type || ''))) {
        if (dismissedFromBall) {
            dismissedName = dismissedFromBall.name;
            dismissedPlayerId = dismissedFromBall.id || (ownerUid ? await resolvePlayerIdExplicit(ownerUid, dismissedFromBall.rosterId, dismissedName) : dismissedFromBall.rosterId);
        } else if (metaDismissedName || metaDismissedId) {
            dismissedName = metaDismissedName;
            dismissedPlayerId = ownerUid ? await resolvePlayerIdExplicit(ownerUid, metaDismissedId, metaDismissedName) : metaDismissedId;
        } else {
            dismissedName = striker;
            dismissedPlayerId = strikerPlayerId;
        }
        // The same batter as the striker? Then it is the striker's identity.
        if (dismissedName && playerKey(dismissedName) === playerKey(striker)) dismissedPlayerId = dismissedPlayerId || strikerPlayerId;
        if (dismissedName && playerKey(dismissedName) === playerKey(nonStriker)) dismissedPlayerId = dismissedPlayerId || nonStrikerPlayerId;
    }
    return {
        ownerUid: ownerUid || null,
        linkedToCanonicalBall: !!canonicalBall,
        over: canonicalBall ? canonicalBall.over : (ballMeta && ballMeta.over),
        ballInOver: canonicalBall ? canonicalBall.ballInOver : (ballMeta && ballMeta.ballInOver),
        innings: canonicalBall ? canonicalBall.innings : (ballMeta && ballMeta.innings),
        runs: canonicalBall ? canonicalBall.runs : (ballMeta && ballMeta.runs),
        battingTeam,
        strikerName: striker, strikerKey: playerKey(striker), strikerPlayerId,
        nonStrikerName: nonStriker, nonStrikerKey: playerKey(nonStriker), nonStrikerPlayerId,
        bowlerName: bowler, bowlerKey: playerKey(bowler), bowlerPlayerId,
        dismissalType: dismissal && dismissal.type ? dismissal.type : null,
        fielderName: personName(dismissal && dismissal.fielder),
        fielderKey: playerKey(dismissal && dismissal.fielder), fielderPlayerId,
        dismissedPlayerName: dismissedName || null, dismissedPlayerKey: playerKey(dismissedName), dismissedPlayerId: dismissedPlayerId || null,
        // The delivery this clip belongs to (the ball row's ballUid), and
        // whether it was NAMED (the panel's own id for it) rather than the one
        // delivery at its over.ball it fits — only a named one is kept when a
        // later update names none (see linkFieldsKeepingDelivery).
        deliveryId: (canonicalBall && canonicalBall.ballUid) || (ballMeta && ballMeta.deliveryId) || null,
        deliveryNamed: !!(ballMeta && ballMeta.deliveryId),
    };
}

// Whose clip is this on the batting side? A wicket belongs to the batter
// who was given out; everything else to the delivery's striker. Older
// wicket docs without dismissedPlayerKey fall back to the striker.
function clipBatterKey(c) {
    if (!c) return null;
    if (c.eventType === 'WICKET' && c.dismissedPlayerKey) return c.dismissedPlayerKey;
    return c.strikerKey || null;
}

// A clip is shown in the public Highlights sections (match, player,
// team, scorecard, compiled reels) unless it was explicitly kept out:
// HIGHLIGHTS-button clips start hidden (isHighlight:false) until the
// operator's "Add this clip to Highlights?" answer — or a default-YES
// outcome (4, 6, wicket, boundary extras) — sets isHighlight:true.
// Clips from before this field existed have no isHighlight and stay visible.
// A classified clip whose video never arrived (cut failed) isn't listed either.
const HIGHLIGHT_VISIBLE = { isHighlight: { $ne: false }, status: { $ne: 'AWAITING_CLIP' } };

async function finalizeClip({ clipId, matchId, eventType, eventTimestamp, ballMeta, uid, outFile, offsetStartSec, offsetEndSec, clipMeta }) {
    clipId = clipId || buildClipId(matchId, eventType, eventTimestamp);
    // 🪦 The owner deleted this clip: a copy sent again is dropped, never re-created.
    if (await isClipDeleted(clipId)) {
        console.log(`🪦 [CLIP] clipId=${clipId} was deleted by the owner — this copy is dropped, not brought back`);
        if (outFile) fs.unlink(outFile, () => {});
        return { clipId, r2Ok: false, driveOk: false, deleted: true };
    }
    if (clipsCollection) {
        const link = await computeClipLinkage(matchId, ballMeta, uid, eventType);
        const { linkedToCanonicalBall, ...linkFields } = link;
        // 🧾 Offline-queue metadata (see /api/clips/attach for the same
        // fields): kept on the doc from the very first ingest, so a clip
        // that was cut with no internet carries its tournament/match/ball
        // identity even before the attach stage runs.
        const offlineFields = clipMeta ? {
            tournamentId: clipMeta.tournamentId || null,
            tournamentName: clipMeta.tournamentName || clipMeta.tournamentId || null,
            tournamentMatchId: clipMeta.tournamentMatchId || null,
            matchLabel: clipMeta.matchLabel || null,
            ballLabel: clipMeta.ballLabel || null,
            battingTeamId: clipMeta.battingTeamId || null,
            bowlingTeamId: clipMeta.bowlingTeamId || null,
            bowlingTeam: clipMeta.bowlingTeam || null,
            eventId: clipMeta.eventId || null,
            clipStart: clipMeta.clipStart || null,
            clipEnd: clipMeta.clipEnd || null,
            clipSeconds: clipMeta.clipSeconds || null,
            localFilename: clipMeta.filename || null,
            cutOffline: !!clipMeta.cutOffline,
            cutAt: clipMeta.cutAt || null,
            ...(clipMeta.outcomeLabel ? { outcomeLabel: String(clipMeta.outcomeLabel).slice(0, 60) } : {}),
            // Only an explicit YES/NO is honoured — never a null that would
            // undo the operator's Highlights decision.
            ...(clipMeta.isHighlight === true || clipMeta.isHighlight === false ? { isHighlight: clipMeta.isHighlight, highlightPending: false } : {}),
        } : {};
        const isHighlightButtonClip = eventType === 'HIGHLIGHT';
        // The helper already knows the operator's YES/NO for this clip (it
        // is told locally, so it works offline). When it does, that answer
        // is written in $set below — so the $setOnInsert default must NOT
        // also touch isHighlight, or Mongo rejects the whole update for
        // writing the same path twice.
        const explicitHighlight = Object.prototype.hasOwnProperty.call(offlineFields, 'isHighlight');
        // A re-send of a clip the website already has (the helper retries when
        // an acknowledgement got lost) must not re-upload a leg that already
        // succeeded — Drive would get a second copy of the file.
        const prior = await clipsCollection.findOne({ clipId }, { projection: { r2Status: 1, driveStatus: 1 } }).catch(() => null);
        const legR2 = prior && prior.r2Status === 'uploaded' ? 'uploaded' : 'pending';
        const legDrive = prior && prior.driveStatus === 'uploaded' ? 'uploaded' : 'pending';
        // Runtime fields refreshed on every ingest (including a retry-forward
        // of the same clip) — see the comments on each below.
        const setFields = {
            // filePath always points at THIS Render process's current temp
            // copy (the previous one, if any, is long gone after a restart)
            // so the retry sweep below reads from disk correctly rather than
            // from a stale path.
            filePath: outFile,
            status: 'LOCAL_RECEIVED',
            ...offlineFields,
            r2Status: legR2, driveStatus: legDrive,
            lastReceivedAt: Date.now(),
            // A fresh copy (first ingest, or the helper re-sending after a
            // Render restart wiped the temp disk) gets a full set of
            // retries again.
            retryCount: 0,
        };
        await clipsCollection.updateOne(
            { clipId },
            {
                $setOnInsert: insertOnlyDefaults(setFields, {
                    clipId, matchId, eventType, ballMeta: ballMeta || null,
                    eventTimestamp, offsetStartSec: offsetStartSec ?? null, offsetEndSec: offsetEndSec ?? null,
                    createdAt: Date.now(),
                    // --- player/dismissal linking, for the clips & stats APIs ---
                    // (a HIGHLIGHTS clip the operator already classified has
                    // these from /api/clips/classify — $setOnInsert keeps them)
                    ...linkFields,
                    // HIGHLIGHTS-button clips are cut before the ball's outcome
                    // exists; they stay out of the public Highlights until
                    // /api/clips/classify links and approves them.
                    ...(isHighlightButtonClip && !explicitHighlight ? { isHighlight: false, highlightPending: true } : {}),
                }),
                $set: setFields,
                $unset: { permanentFailureReason: '', needsReuploadAt: '' }
            },
            { upsert: true }
        );
        invalidateClipsCache(matchId);
    }
    console.log(`🎬 [CLIP RECEIVED] clipId=${clipId} matchId=${matchId} eventType=${eventType} localPath=${outFile}`);

    // Upload to R2 + Drive in parallel — independent of each other (one
    // failing never blocks or undoes the other), THEN delete the local
    // Render-disk copy ONLY once BOTH have confirmed success. This is
    // the only place video bytes ever touch Render's disk, and only for
    // as long as it takes both uploads to confirm (or, if one is
    // failing, until the retry sweep below finishes the job later) —
    // MongoDB never sees the video itself, only this clip doc's
    // metadata (matchId, player keys, eventType, r2Url/driveUrl).
    // 🚀 Make the clip fast on its FIRST play, for every viewer: move the MP4 index (moov) to the
    // front of the file (stream copy, no re-encode) and cut a poster frame. Done ONCE here, before
    // either upload, so R2 and Drive both receive the optimised bytes and every retry re-uses them.
    // Best-effort — on any failure the original file is uploaded exactly as before.
    const posterPath = `${outFile}.poster.jpg`;
    const optimized = await clipMedia.optimizeClipFile(outFile, { ffmpegPath: ffmpegInstallerPath, posterPath });
    if (clipsCollection) {
        clipsCollection.updateOne({ clipId }, { $set: { optimizedAt: Date.now(), faststartFixed: optimized.faststartFixed } }).catch(() => {});
    }

    console.log(`[R2] upload started — clipId=${clipId}`);
    console.log(`[DRIVE] upload started — clipId=${clipId}`);
    const [r2Ok, driveOk] = await Promise.all([
        uploadClipToR2(clipId, matchId, outFile),
        uploadClipToDrive(clipId, matchId, outFile),
        optimized.posterPath ? uploadClipPosterToR2(clipId, matchId, optimized.posterPath) : null
    ]);
    if (optimized.posterPath) fs.unlink(optimized.posterPath, () => {});
    console.log(`[R2] ${r2Ok ? 'success' : 'failure'} — clipId=${clipId}`);
    console.log(`[DRIVE] ${driveOk ? 'success' : 'failure'} — clipId=${clipId}`);
    // Deleted while it was uploading: take back off R2 what just landed.
    if (await removeIfDeletedMeanwhile(clipId, matchId)) {
        fs.unlink(outFile, () => {});
        return { clipId, r2Ok: false, driveOk: false, deleted: true };
    }

    if (clipsCollection) {
        await clipsCollection.updateOne({ clipId }, { $set: { status: computeClipStatus(r2Ok ? 'uploaded' : 'failed', driveOk ? 'uploaded' : 'failed') } }).catch(() => {});
    }

    if (r2Ok && driveOk) {
        fs.unlink(outFile, (err) => {
            if (err) console.log(`Local clip cleanup error (${outFile}):`, err.message || err);
            else console.log(`🧹 Removed local clip copy (now safely in both R2 and Drive): ${outFile}`);
        });
    } else {
        // At least one upload failed — the local file is the ONLY safe
        // copy right now, so it is NEVER deleted here. The retry sweep
        // (setInterval below) picks this doc up on its next tick (it
        // scans Mongo for status:'RETRY_PENDING', not memory, so this
        // survives a Render restart too) and retries only the leg(s)
        // that failed — the clip is never re-cut, never lost.
        console.log(`⚠️  Clip retained locally pending retry (R2 ${r2Ok ? 'ok' : 'FAILED'}, Drive ${driveOk ? 'ok' : 'FAILED'}): ${outFile}`);
    }
    return { clipId, r2Ok, driveOk };
}

// ================================================================
// 🔁 CLIP UPLOAD RETRY SWEEP — restart-safe: reads Mongo, not memory,
// so a Render restart mid-retry loses nothing; the very next tick after
// boot picks up exactly where things stood. Runs periodically, finds
// every clip doc still needing an upload, and retries ONLY the leg(s)
// that failed — never re-cuts the video, never re-uploads a leg that
// already succeeded. A doc that exhausts MAX_CLIP_RETRY_ATTEMPTS is
// marked FAILED_PERMANENT (loud, not silent) but its local file is
// NEVER deleted — it stays recoverable for manual intervention.
// ================================================================
const CLIP_RETRY_INTERVAL_MS = 10 * 1000;
const CLIP_COPY_MISSING_REASON = 'Local Render-disk copy is missing — cannot retry';
// Downloads a clip back from R2 into Render's temp folder so a pending
// Drive upload can finish after a restart. Returns the path, or null.
async function restoreClipCopyFromR2(doc) {
    if (doc.r2Status !== 'uploaded' || !doc.r2Url) return null;
    try {
        const r = await fetch(doc.r2Url);
        if (!r.ok) return null;
        const buf = Buffer.from(await r.arrayBuffer());
        if (!buf.length) return null;
        const dir = path.join(CLIPS_DIR, safeMatchId(doc.matchId) || 'unknown');
        await fs.promises.mkdir(dir, { recursive: true });
        const file = path.join(dir, `${doc.clipId}.mp4`);
        await fs.promises.writeFile(file, buf);
        await clipsCollection.updateOne({ clipId: doc.clipId }, { $set: { filePath: file } }).catch(() => {});
        return file;
    } catch (err) {
        console.log(`[CLIP RETRY] clipId=${doc.clipId} — R2 restore failed:`, err.message || err);
        return null;
    }
}
const MAX_CLIP_RETRY_ATTEMPTS = 15; // ~ up to a few hours of backoff-spaced attempts across a match
// Most failures that actually recover (a blipped connection, a moment of
// Drive/R2 rate-limiting) recover within seconds, so the first few
// attempts come fast — a clip mid-match shouldn't sit on "retrying" for
// half a minute before anything is even tried again. It still backs off
// steeply for the genuinely-broken cases (expired Google token, deleted
// folder) rather than hammering: ~8s, 14s, 23s, 39s, 1m, 2m, 3m … 15m,
// which across MAX_CLIP_RETRY_ATTEMPTS still spans a couple of hours.
function clipRetryBackoffMs(retryCount) {
    return Math.min(8 * 1000 * Math.pow(1.7, retryCount), 15 * 60 * 1000);
}
async function runClipRetrySweep() {
    if (!clipsCollection) return;
    let candidates;
    try {
        candidates = await clipsCollection.find({ $or: [
            {
                status: { $in: ['RETRY_PENDING', 'LOCAL_RECEIVED'] }, // LOCAL_RECEIVED here means a crash happened mid-upload last time
                retryCount: { $lt: MAX_CLIP_RETRY_ATTEMPTS },
            },
            // Older builds gave up as soon as a Render restart wiped the
            // temp copy — pick those up once more so they can recover.
            { status: 'FAILED_PERMANENT', permanentFailureReason: CLIP_COPY_MISSING_REASON },
        ] }).limit(25).toArray(); // bounded per tick — a burst of failures drains over several ticks, never floods R2/Drive at once
    } catch (err) {
        console.log('Clip retry sweep — Mongo query error:', err.message || err);
        return;
    }

    for (const doc of candidates) {
        const lastTouch = Math.max(doc.lastRetryAt || 0, doc.lastReceivedAt || 0, doc.createdAt || 0);
        const dueAt = lastTouch + clipRetryBackoffMs(doc.retryCount || 0);
        if (Date.now() < dueAt) continue; // not due yet — backoff still in effect

        if (!doc.filePath || !fs.existsSync(doc.filePath)) {
            // Render's disk is temporary: a restart/deploy wipes the copy
            // while a leg is still pending. Rebuild it from R2 when R2 has
            // it; otherwise ask the Clipper Helper (which keeps the clip on
            // the operator's PC) to send it again.
            const restored = await restoreClipCopyFromR2(doc);
            if (!restored) {
                if (doc.status !== 'NEEDS_REUPLOAD') {
                    await clipsCollection.updateOne({ clipId: doc.clipId }, { $set: { status: 'NEEDS_REUPLOAD', needsReuploadAt: Date.now() }, $unset: { permanentFailureReason: '' } }).catch(() => {});
                    console.log(`[CLIP RETRY] clipId=${doc.clipId} — Render copy gone and not in R2 yet; asking the helper to re-send`);
                }
                continue;
            }
            doc.filePath = restored;
            if (doc.status === 'FAILED_PERMANENT') {
                // Given up by an older build only because the copy was gone —
                // it has a real copy again, so give it a full set of retries.
                doc.retryCount = 0;
                await clipsCollection.updateOne({ clipId: doc.clipId }, { $set: { retryCount: 0 } }).catch(() => {});
            }
            console.log(`[CLIP RETRY] clipId=${doc.clipId} — Render copy was gone; restored it from R2`);
        }

        console.log(`[CLIP RETRY] clipId=${doc.clipId} attempt=${(doc.retryCount || 0) + 1}/${MAX_CLIP_RETRY_ATTEMPTS} — r2=${doc.r2Status} drive=${doc.driveStatus}`);
        await clipsCollection.updateOne({ clipId: doc.clipId }, { $set: { lastRetryAt: Date.now() }, $inc: { retryCount: 1 } }).catch(() => {});

        const needsR2 = doc.r2Status !== 'uploaded';
        const needsDrive = doc.driveStatus !== 'uploaded';
        const [r2Ok, driveOk] = await Promise.all([
            needsR2 ? uploadClipToR2(doc.clipId, doc.matchId, doc.filePath) : Promise.resolve(true),
            needsDrive ? uploadClipToDrive(doc.clipId, doc.matchId, doc.filePath) : Promise.resolve(true),
        ]);

        if (await removeIfDeletedMeanwhile(doc.clipId, doc.matchId)) { fs.unlink(doc.filePath, () => {}); continue; }
        const newRetryCount = (doc.retryCount || 0) + 1;
        if (r2Ok && driveOk) {
            await clipsCollection.updateOne({ clipId: doc.clipId }, { $set: { status: 'COMPLETE' }, $unset: { permanentFailureReason: '' } }).catch(() => {});
            fs.unlink(doc.filePath, () => {
                console.log(`🧹 [CLIP RETRY] clipId=${doc.clipId} — retry succeeded, local copy removed`);
            });
        } else if (newRetryCount >= MAX_CLIP_RETRY_ATTEMPTS) {
            await clipsCollection.updateOne({ clipId: doc.clipId }, { $set: { status: 'FAILED_PERMANENT', permanentFailureReason: `Gave up after ${newRetryCount} attempts (R2 ${r2Ok ? 'ok' : 'failed'}, Drive ${driveOk ? 'ok' : 'failed'})` } }).catch(() => {});
            console.log(`[CLIP RETRY] clipId=${doc.clipId} — exhausted retries, marking FAILED_PERMANENT (local file kept for manual recovery)`);
        } else {
            await clipsCollection.updateOne({ clipId: doc.clipId }, { $set: { status: computeClipStatus(r2Ok ? 'uploaded' : 'failed', driveOk ? 'uploaded' : 'failed') } }).catch(() => {});
        }
    }
}
// Give Mongo a moment to finish connecting on boot, then run regularly.
setTimeout(runClipRetrySweep, 15 * 1000);
setInterval(runClipRetrySweep, CLIP_RETRY_INTERVAL_MS);

// Polled by the local Stream Engine (which forwards the clip here) and,
// through it, the panel's live per-clip status UI — this is how a
// retry that completes minutes after the original request still
// reaches the operator's screen instead of the panel only ever knowing
// what the original synchronous response said.
app.get('/api/clips/status/:clipId', async (req, res) => {
    if (!clipsCollection) return res.status(503).json({ success: false, error: 'Mongo not connected' });
    try {
        // 🪦 Deleted by the owner. Never a 404: the Clipper helper reads "no
        // such clip" as "the website lost its copy" and sends it again. Both
        // legs read as done, so an uploader of any version has nothing left
        // to send and stops; the attach an older helper sends next is dropped.
        if (await isClipDeleted(req.params.clipId)) {
            return res.json({ success: true, clipId: req.params.clipId, status: 'DELETED', deleted: true, r2Status: 'uploaded', driveStatus: 'uploaded' });
        }
        const doc = await clipsCollection.findOne(
            { clipId: req.params.clipId },
            // r2Key/driveFileId are here so the local helper can record the
            // REAL destination references it ended up with (see the queue
            // record's r2Destination/driveDestination) rather than assuming.
            { projection: { clipId: 1, status: 1, r2Status: 1, driveStatus: 1, r2Key: 1, r2Url: 1, driveFileId: 1, driveUrl: 1, retryCount: 1, createdAt: 1, r2Error: 1, driveError: 1, permanentFailureReason: 1, isHighlight: 1, over: 1, ballInOver: 1, innings: 1, strikerPlayerId: 1, bowlerPlayerId: 1 } }
        );
        if (!doc) return res.status(404).json({ success: false, error: 'No clip job with that clipId' });
        res.json({ success: true, ...doc });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message || String(err) });
    }
});

// ================================================================
// 🏷️ HIGHLIGHTS CLASSIFICATION — the panel's HIGHLIGHTS button cuts a
// clip at the moment of the ball, before its outcome is known. Once the
// operator records the outcome (and answers "Add this clip to
// Highlights? YES/NO", or it's a default-YES outcome), the panel posts
// here to link the clip to Match → Innings → Over → Ball → Batsman →
// Bowler → Outcome and set whether it appears in the Highlights.
//
// Order-independent: this may arrive BEFORE the clip itself has been
// uploaded (the clip is cut ~3s after the press and uploaded after that;
// the outcome can be entered sooner). It then creates the clip doc with
// the linkage + decision, and the later ingest (finalizeClip) keeps them
// ($setOnInsert). Idempotent — re-sending the same answer is harmless.
//
// POST /api/clips/classify
// { clipId, matchId, eventTimestamp, isHighlight, eventType, outcomeLabel, ballMeta }
// Only HIGHLIGHTS-button clips (clipId "<matchId>_HIGHLIGHT_<ms>") can be
// classified here, so this route can't re-label any other clip.
// ================================================================
const CLASSIFY_EVENT_TYPES = new Set(['FOUR', 'SIX', 'WICKET', 'CLIP']);
// 🆔 A clip whose delivery was named (the panel's own id for it) keeps it. A
// later update that names none (a guess from the moment of the press, an
// older helper sending it again) never moves it to whichever delivery shares
// its over.ball; an update that does name one (the panel re-labelling it
// after an Undo) is taken as sent. Returns the link fields to write.
async function linkFieldsKeepingDelivery(clipId, ballMeta, linkFields) {
    if (ballMeta && ballMeta.deliveryId) return linkFields;
    const prev = await clipsCollection.findOne({ clipId }, { projection: { deliveryId: 1, deliveryNamed: 1 } }).catch(() => null);
    if (!prev || !prev.deliveryId) return linkFields;
    // named → kept; and an update that finds no delivery at all never takes one away
    return prev.deliveryNamed === true || !linkFields.deliveryId ? {} : linkFields;
}

app.post('/api/clips/classify', async (req, res) => {
    if (!clipsCollection) return res.status(503).json({ success: false, error: 'Mongo not connected' });
    const body = req.body || {};
    const matchId = safeMatchId(body.matchId);
    const clipId = String(body.clipId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    // HIGHLIGHTS clips, and the automatic WICKET clip (re-labelled when
    // the "wicket" turns out to be Retired Hurt, which is not a dismissal).
    const m = /_(?:HIGHLIGHT|WICKET)_(\d{10,})$/.exec(clipId);
    if (!matchId || !m || !clipId.startsWith(`${matchId}_`)) {
        return res.status(400).json({ success: false, error: 'clipId must be a HIGHLIGHTS or WICKET clip of this match' });
    }
    if (await isClipDeleted(clipId)) return res.json({ success: true, clipId, status: 'DELETED', deleted: true });
    const eventType = CLASSIFY_EVENT_TYPES.has(String(body.eventType || '').toUpperCase()) ? String(body.eventType).toUpperCase() : 'CLIP';
    const isHighlight = body.isHighlight === true;
    const ballMeta = body.ballMeta && typeof body.ballMeta === 'object' ? body.ballMeta : null;
    try {
        const link = await computeClipLinkage(matchId, ballMeta, null, eventType);
        const { linkedToCanonicalBall, ...computed } = link;
        const linkFields = await linkFieldsKeepingDelivery(clipId, ballMeta, computed);
        await clipsCollection.updateOne(
            { clipId },
            {
                $set: {
                    ...linkFields,
                    eventType,
                    isHighlight,
                    highlightPending: false,
                    outcomeLabel: body.outcomeLabel ? String(body.outcomeLabel).slice(0, 60) : null,
                    classifiedBallMeta: ballMeta,
                    classifiedAt: Date.now(),
                },
                $setOnInsert: {
                    clipId, matchId,
                    eventTimestamp: Number(body.eventTimestamp) || Number(m[1]),
                    ballMeta,
                    createdAt: Date.now(),
                    retryCount: 0,
                    status: 'AWAITING_CLIP', // the clip file itself hasn't arrived yet — ingest fills the rest in
                    r2Status: 'pending', driveStatus: 'pending',
                },
            },
            { upsert: true }
        );
        invalidateClipsCache(matchId);
        console.log(`🏷️ [CLIP CLASSIFIED] clipId=${clipId} ${isHighlight ? 'HIGHLIGHT' : 'normal clip'} ${eventType} ${body.outcomeLabel || ''} over=${linkFields.over}.${linkFields.ballInOver} linked=${linkedToCanonicalBall}`);
        res.json({ success: true, clipId, isHighlight, eventType, linkedToCanonicalBall });
    } catch (err) {
        console.log(`Clip classify error (${clipId}):`, err.message || err);
        res.status(500).json({ success: false, error: 'Could not classify clip' });
    }
});

// ================================================================
// 📡 CONNECTIVITY PROBE — the cheapest possible "is the internet back?"
// answer for the operator's local Clipper Helper. No database, no auth,
// no work: while a laptop is offline this is the ONLY request it makes
// (once every 10 s), instead of repeatedly throwing whole clip uploads at
// a dead connection. See clipper-helper/server.js → probeInternet().
// ================================================================
app.get('/api/ping', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, t: Date.now() });
});

// ================================================================
// 📌 OFFLINE CLIP ATTACHMENT — the last stage of the Clipper Helper's
// sync pipeline. The clip's bytes are already in R2 (and Drive); this
// writes/refreshes the clip's place in the match:
//
//   tournament → match → innings → over → ball → event → players
//
// using the ids captured at the MOMENT OF THE EVENT on the operator's PC
// (see clipMetaFor() in clipper-helper/server.js), not names, filenames or
// "whatever is on screen now". That is what makes a clip cut while the
// laptop was offline — and uploaded three hours later — attach to the same
// 8.5 SIX, the same striker and the same bowler it would have attached to
// instantly.
//
// Idempotent by clipId: the helper may call this again after a restart, a
// timeout, or a corrected outcome. It always updates the SAME clip doc
// (clipId is uniquely indexed), so it can never create a duplicate clip
// record, a duplicate ball attachment or a duplicate player clip.
// It never touches r2Status/driveStatus/filePath — the upload legs are
// owned by finalizeClip and the retry sweep.
// ================================================================
app.post('/api/clips/attach', async (req, res) => {
    if (!clipsCollection) return res.status(503).json({ success: false, error: 'Mongo not connected' });
    const body = req.body || {};
    const meta = (body.clipMeta && typeof body.clipMeta === 'object') ? body.clipMeta : body;
    const matchId = safeMatchId(meta.matchId || body.matchId);
    const clipId = String(meta.clipId || body.clipId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!matchId || !clipId) return res.status(400).json({ success: false, error: 'matchId and clipId are required' });
    // A clipId always starts with its own match's id (see buildClipId), so
    // this route can never be used to touch another match's clip.
    if (!clipId.startsWith(`${matchId}_`)) return res.status(400).json({ success: false, error: 'clipId does not belong to this match' });
    // 🪦 Deleted by the owner — acknowledged (the helper is done with it), never re-created.
    if (await isClipDeleted(clipId)) return res.json({ success: true, clipId, status: 'DELETED', deleted: true });

    const ballMeta = (body.ballMeta && typeof body.ballMeta === 'object') ? body.ballMeta : clipBallMetaFromClipMeta(meta);
    try {
        const refinedType = String(meta.outcomeType || meta.eventType || '').toUpperCase();
        const link = await computeClipLinkage(matchId, ballMeta, null, refinedType);
        const { linkedToCanonicalBall, ...computed } = link;
        const linkFields = await linkFieldsKeepingDelivery(clipId, ballMeta, computed);
        // Only the fields the offline queue is authoritative about. Upload
        // state, file paths and retry counters are deliberately untouched.
        const set = {
            ...linkFields,
            ballMeta,
            offlineQueued: true,
            offlineSyncedAt: Date.now(),
            tournamentId: meta.tournamentId || null,
            tournamentName: meta.tournamentName || meta.tournamentId || null,
            tournamentMatchId: meta.tournamentMatchId || null,
            matchLabel: meta.matchLabel || null,
            ballLabel: meta.ballLabel || null,
            battingTeamId: meta.battingTeamId || null,
            bowlingTeamId: meta.bowlingTeamId || null,
            bowlingTeam: meta.bowlingTeam || null,
            eventId: meta.eventId || null,
            clipStart: meta.clipStart || null,
            clipEnd: meta.clipEnd || null,
            clipSeconds: meta.clipSeconds || null,
            localFilename: meta.filename || null,
            cutOffline: !!meta.cutOffline,
            cutAt: meta.cutAt || null,
        };
        if (meta.outcomeLabel) set.outcomeLabel = String(meta.outcomeLabel).slice(0, 60);
        // The trigger's event type can be refined once the outcome is known
        // (a HIGHLIGHTS press that turned out to be a SIX). Restricted to
        // the same safe set /api/clips/classify uses.
        const refined = String(meta.outcomeType || '').toUpperCase();
        if (CLASSIFY_EVENT_TYPES.has(refined)) set.eventType = refined;
        // Only an explicit decision is written — never a null that would
        // undo the operator's "Add to Highlights? YES/NO" answer.
        if (meta.isHighlight === true || meta.isHighlight === false) {
            set.isHighlight = meta.isHighlight;
            set.highlightPending = false;
        }
        await clipsCollection.updateOne(
            { clipId },
            {
                $set: set,
                // insertOnlyDefaults drops anything $set already writes
                // (e.g. a refined eventType), which Mongo would otherwise
                // reject as a conflicting path.
                $setOnInsert: insertOnlyDefaults(set, {
                    clipId, matchId,
                    eventType: String(meta.eventType || 'CLIP').toUpperCase(),
                    eventTimestamp: Number(meta.timestamp) || Number(meta.eventTimestamp) || Date.now(),
                    createdAt: Date.now(),
                    retryCount: 0,
                    // The bytes are handled by /api/clips/ingest; if this
                    // ever runs first, the doc waits for them exactly like
                    // a classified-but-not-yet-uploaded clip does.
                    status: 'AWAITING_CLIP',
                    r2Status: 'pending', driveStatus: 'pending',
                }),
            },
            { upsert: true }
        );
        invalidateClipsCache(matchId);
        const doc = await clipsCollection.findOne({ clipId }, { projection: { r2Url: 1, driveFileId: 1, status: 1, r2Status: 1, driveStatus: 1, innings: 1, over: 1, ballInOver: 1, strikerName: 1, strikerPlayerId: 1, bowlerName: 1, bowlerPlayerId: 1, deliveryId: 1 } }).catch(() => null) || {};
        // (what the clip is attached to now — a delivery it already named is kept)
        Object.assign(linkFields, { innings: doc.innings, over: doc.over, ballInOver: doc.ballInOver, strikerName: doc.strikerName, strikerPlayerId: doc.strikerPlayerId, bowlerName: doc.bowlerName, bowlerPlayerId: doc.bowlerPlayerId });
        console.log(`📌 [CLIP ATTACHED] clipId=${clipId} match=${matchId} innings=${linkFields.innings} over=${linkFields.over}.${linkFields.ballInOver} ${set.outcomeLabel || ''} striker=${linkFields.strikerName || '?'}(${linkFields.strikerPlayerId || '-'}) bowler=${linkFields.bowlerName || '?'}(${linkFields.bowlerPlayerId || '-'}) canonicalBall=${linkedToCanonicalBall}${set.cutOffline ? ' [cut offline]' : ''}`);
        res.json({
            success: true, clipId, linkedToCanonicalBall,
            attachedTo: {
                matchId, innings: linkFields.innings, over: linkFields.over, ballInOver: linkFields.ballInOver,
                strikerPlayerId: linkFields.strikerPlayerId || null, bowlerPlayerId: linkFields.bowlerPlayerId || null,
                deliveryId: doc.deliveryId || null,
                isHighlight: set.isHighlight === undefined ? null : set.isHighlight,
            },
            r2Status: doc && doc.r2Status, driveStatus: doc && doc.driveStatus, status: doc && doc.status,
        });
    } catch (err) {
        console.log(`Clip attach error (${clipId}):`, err.message || err);
        res.status(500).json({ success: false, error: 'Could not attach clip' });
    }
});

// The helper sends both a ballMeta (the shape this file already links by)
// and a clipMeta; this rebuilds the former from the latter for any caller
// that only sends the clipMeta.
function clipBallMetaFromClipMeta(meta) {
    if (!meta) return null;
    return {
        innings: meta.innings ?? undefined,
        over: meta.over ?? undefined,
        ballInOver: meta.ballInOver ?? undefined,
        battingTeam: meta.battingTeam || undefined,
        striker: meta.strikerName || undefined,
        nonStriker: meta.nonStrikerName || undefined,
        bowler: meta.bowlerName || undefined,
        strikerId: meta.strikerId || null,
        nonStrikerId: meta.nonStrikerId || null,
        bowlerId: meta.bowlerId || null,
        deliveryId: meta.deliveryId || null,
        dismissal: meta.dismissal || null,
        dismissedPlayer: meta.dismissedPlayerName || null,
        dismissedPlayerId: meta.dismissedPlayerId || null,
    };
}

// ================================================================
// 🖥️ EXTERNAL CLIP INGEST — for the local Stream Engine (the current,
// active pipeline — see stream-engine/server.js, which cuts the clip
// from its own local buffer using NVENC-adjacent ffmpeg and forwards
// the finished .mp4 here) and the legacy ClipperHelper.exe path. We do
// NOT trust the operator's PC with R2 or Drive credentials — this
// endpoint receives the plain video file and does the exact same
// player-linking + R2/Drive upload via the shared finalizeClip()
// function. That's what makes every clip source show up in the
// scorecard's "clips by player" view identically.
//
// POST /api/clips/ingest?matchId=...&eventType=FOUR|SIX|WICKET&timestamp=<ms>&clipId=...
// Body: raw video/mp4 bytes.
// Header 'X-Ball-Meta': optional JSON string with whatever the panel
// already knows about the ball (striker/nonStriker/bowler/dismissal/
// battingTeam/over/ballInOver/innings/runs). Even without it,
// finalizeClip() still tries to resolve the real player names via
// findCanonicalBall() using matchId + timestamp-derived over/ballInOver.
//
// 🔒 Responds ONLY once the file is durably written to Render's disk —
// never before, unlike the previous version which acknowledged success
// before even writing the bytes (a real "false success" — a write or
// finalizeClip failure right after would have been invisible to the
// caller). It still does NOT wait for R2/Drive (that can take a while
// and is independently retried — see the retry sweep above), so the
// response reports 'LOCAL_RECEIVED' + the clipId, and the caller polls
// GET /api/clips/status/:clipId for the eventual R2/Drive outcome.
// ================================================================
app.post('/api/clips/ingest', express.raw({ type: '*/*', limit: '60mb' }), async (req, res) => {
    const ingestStartedAt = Date.now();
    const matchId = safeMatchId(req.query.matchId);
    const eventType = String(req.query.eventType || 'CLIP').toUpperCase();
    const eventTimestamp = parseInt(req.query.timestamp, 10) || Date.now();
    const clipId = req.query.clipId ? String(req.query.clipId).replace(/[^a-zA-Z0-9_-]/g, '') : buildClipId(matchId, eventType, eventTimestamp);
    if (!matchId) return res.status(400).json({ success: false, error: 'matchId required' });
    if (!req.body || !req.body.length) return res.status(400).json({ success: false, error: 'Empty clip body' });

    // First line of the log, before anything can go slow or wrong: proof in
    // Render's own logs that the request actually arrived, how big it was
    // and for which clip. Without it, a clip upload that dies with no
    // answer is indistinguishable from one that never reached the server.
    console.log(`⬇️  [INGEST] clipId=${clipId} matchId=${matchId} bytes=${req.body ? req.body.length : 0} ua=${(req.headers['user-agent'] || 'none').slice(0, 40)}`);
    // 🪦 A clip the owner deleted, sent again (the helper's or the Stream
    // Engine's retry): acknowledged so the sender stops, and dropped.
    if (await isClipDeleted(clipId)) {
        console.log(`🪦 [INGEST] clipId=${clipId} was deleted by the owner — acknowledged and dropped`);
        return res.json({ success: true, clipId, status: 'DELETED', deleted: true });
    }

    let ballMeta = null;
    try {
        if (req.headers['x-ball-meta']) ballMeta = JSON.parse(req.headers['x-ball-meta']);
    } catch (err) { /* bad JSON from an old helper version — just skip linking-by-ballMeta */ }
    // 🧾 The offline queue's own record of the event (clipper-helper →
    // clipMetaFor): tournament/match labels, the ball label, both teams,
    // the player ids and whether this clip was cut while the laptop had no
    // internet. Additive — an older helper simply doesn't send it.
    let clipMeta = null;
    try {
        if (req.headers['x-clip-meta']) clipMeta = JSON.parse(req.headers['x-clip-meta']);
    } catch (err) { /* ignore a malformed envelope — ballMeta above still links the clip */ }
    if (!ballMeta && clipMeta) ballMeta = clipBallMetaFromClipMeta(clipMeta);

    const clipDir = path.join(CLIPS_DIR, matchId);
    if (!fs.existsSync(clipDir)) fs.mkdirSync(clipDir, { recursive: true });
    // Deterministic, clipId-based filename — a retried forward of the
    // exact same clip (e.g. after a network blip) overwrites the same
    // temp file on Render's disk instead of littering a new one per
    // attempt.
    const outFile = path.join(clipDir, `${clipId}.mp4`);

    try {
        await new Promise((resolve, reject) => {
            fs.writeFile(outFile, req.body, (err) => err ? reject(err) : resolve());
        });
    } catch (err) {
        console.log(`External clip ingest write error (${matchId}/${eventType}):`, err.message || err);
        return res.status(500).json({ success: false, clipId, error: 'Could not write clip to disk: ' + (err.message || err) });
    }

    // Acknowledge receipt now that the file is actually, durably on
    // disk — R2/Drive upload continues in the background; poll
    // /api/clips/status/:clipId for that outcome.
    res.json({ success: true, clipId, status: 'LOCAL_RECEIVED' });
    console.log(`✅ [INGEST] clipId=${clipId} acknowledged in ${Date.now() - ingestStartedAt}ms (R2/Drive continue in the background)`);

    try {
        await finalizeClip({ clipId, matchId, eventType, eventTimestamp, ballMeta, uid: null, outFile, clipMeta });
    } catch (err) {
        console.log(`External clip ingest error (${matchId}/${eventType}):`, err.message || err);
    }
});

// 🔐 Verifies a Firebase ID token and returns the real, cryptographically-
// confirmed uid — or null if it's missing/invalid/expired. This is the only
// trustworthy way to know who someone actually is; a uid supplied in a URL
// or socket payload can be typed/guessed/copied by anyone, but an ID token
// is signed by Firebase and can't be forged.
async function verifyFirebaseIdToken(idToken) {
    if (!idToken) return null;
    try {
        const decoded = await admin.auth().verifyIdToken(idToken);
        return decoded.uid;
    } catch (err) {
        return null;
    }
}

// ================================================================
// 🛡️ OWNER ADMIN PORTAL — server-side authorization.
// This is the ONLY place that decides who is the owner. The rule is
// exactly: authenticatedUser.email === OWNER_EMAIL, verified against a
// cryptographically-signed Firebase ID token — never trusted from a
// client-supplied email/uid the way ownerUid is elsewhere in this file.
// Set OWNER_EMAIL as an env var in production; the literal below is
// only a local-dev fallback so this still works before env vars are wired up.
// ================================================================
const OWNER_EMAIL = process.env.OWNER_EMAIL || 'chhayajeeth@gmail.com';

// Verifies the token AND returns the decoded token (has .email, .uid) —
// unlike verifyFirebaseIdToken above (which only hands back a uid), the
// owner check needs the token's verified email.
async function verifyIdTokenFull(idToken) {
    if (!idToken) return null;
    try {
        return await admin.auth().verifyIdToken(idToken);
    } catch (err) {
        return null;
    }
}

function extractIdToken(req) {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) return authHeader.slice(7);
    return (req.body && req.body.idToken) || req.query.idToken || null;
}

// Every /api/admin/* route uses this. On success it attaches
// req.ownerEmail / req.ownerUid; on failure it responds and stops the
// chain — the route handler never even runs for a non-owner.
async function requireOwner(req, res, next) {
    const idToken = extractIdToken(req);
    const decoded = await verifyIdTokenFull(idToken);
    if (!decoded || decoded.email !== OWNER_EMAIL) {
        return res.status(403).json({ success: false, error: 'Access Denied' });
    }
    req.ownerEmail = decoded.email;
    req.ownerUid = decoded.uid;
    next();
}

// ================================================================
// 🔐 GMAIL-BASED CREATOR ACCESS CONTROL — cricket "Select Sport" /
// tournament create/manage.
//
// Exactly these 3 Gmail accounts may see "Select Sport", pick Cricket, and
// create/edit/delete a tournament. Everyone else — signed out, or signed in
// with any other Gmail — is a read-only visitor of PUBLIC tournaments only.
//
// workallsportslive@gmail.com and vinitkrkr1@gmail.com's cricket
// tournaments are PUBLIC (listed + viewable by anyone). chhayajeeth@gmail.com's
// are PRIVATE — never listed, searched, or reachable by anyone except
// chhayajeeth@gmail.com, even via a direct/guessed public link.
//
// Configurable via env vars so this list can change without a redeploy of
// code; the literals are the agreed defaults / local-dev fallback.
// ================================================================
const AUTHORIZED_CREATOR_EMAILS = (process.env.AUTHORIZED_CREATOR_EMAILS
    ? process.env.AUTHORIZED_CREATOR_EMAILS.split(',').map(e => e.trim().toLowerCase()).filter(Boolean)
    : ['workallsportslive@gmail.com', 'vinitkrkr1@gmail.com', 'chhayajeeth@gmail.com']
);
const PRIVATE_CREATOR_EMAILS = new Set(
    (process.env.PRIVATE_CREATOR_EMAILS || 'chhayajeeth@gmail.com')
        .split(',').map(e => e.trim().toLowerCase()).filter(Boolean)
);
function isAuthorizedCreatorEmail(email) {
    return !!email && AUTHORIZED_CREATOR_EMAILS.includes(String(email).toLowerCase());
}
function isPrivateCreatorEmail(email) {
    return !!email && PRIVATE_CREATOR_EMAILS.has(String(email).toLowerCase());
}
// The 2 authorized emails whose tournaments are public (allowlist minus the
// private set) — computed once, used by the homepage directory below.
const PUBLIC_CREATOR_EMAILS = AUTHORIZED_CREATOR_EMAILS.filter(e => !isPrivateCreatorEmail(e));

// uid -> real account email, resolved via Firebase Admin SDK (never trusts
// a client-supplied email) and cached briefly since these don't change.
const uidEmailCache = new Map(); // uid -> { email, expiresAt }
const UID_EMAIL_CACHE_TTL_MS = 5 * 60 * 1000;
async function getVerifiedEmailForUid(uid) {
    if (!uid) return null;
    const hit = uidEmailCache.get(uid);
    if (hit && hit.expiresAt > Date.now()) return hit.email;
    try {
        const user = await admin.auth().getUser(uid);
        const email = (user.email || '').toLowerCase();
        uidEmailCache.set(uid, { email, expiresAt: Date.now() + UID_EMAIL_CACHE_TTL_MS });
        return email;
    } catch (err) {
        return null;
    }
}

// email -> uid, the reverse lookup, used by the homepage's public
// tournaments directory (needs each public creator's uid to query leagues).
const uidByEmailCache = new Map(); // email -> { uid, expiresAt }
async function getUidForEmail(email) {
    const key = String(email || '').toLowerCase();
    if (!key) return null;
    const hit = uidByEmailCache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.uid;
    try {
        const user = await admin.auth().getUserByEmail(key);
        uidByEmailCache.set(key, { uid: user.uid, expiresAt: Date.now() + UID_EMAIL_CACHE_TTL_MS });
        return user.uid;
    } catch (err) {
        console.log(`getUidForEmail(${key}) — account may not have signed in yet:`, err.message);
        return null;
    }
}

// 🛡️ Real server-side gate for every tournament create/edit/delete route
// below (NOT just the "Select Sport"/"Create Tournament" buttons being
// hidden in the UI — those are convenience only). Resolves the REAL
// account email for the request's ownerUid via the Admin SDK (a client
// cannot lie about which email a uid belongs to) and rejects unless it's
// one of the 3 authorized Gmail accounts.
async function requireAuthorizedCreator(req, res, next) {
    const ownerUid = ownerUidFrom(req);
    if (!ownerUid) return res.status(401).json({ success: false, error: 'Login required (missing uid)' });
    const email = await getVerifiedEmailForUid(ownerUid);
    if (!isAuthorizedCreatorEmail(email)) {
        return res.status(403).json({ success: false, error: 'Access Denied: your account is not authorized to create or manage tournaments' });
    }
    req.creatorEmail = email;
    next();
}

// Resolves whether a league doc is private — used to keep it out of every
// public list/token/API response for anyone else.
//
// Default (no explicit per-tournament choice) is still derived from the
// creator's account, same as always. But the owner (chhayajeeth@gmail.com)
// can flip ANY single tournament public/private regardless of who created
// it or their account default, via `doc.visibilityOverride` ('public' |
// 'private') — set only through POST /api/admin/tournaments/:ownerUid/:leagueKey/manage.
// An explicit override always wins over the creator-account default.
function effectiveIsPrivate(doc, creatorEmail) {
    if (doc && doc.visibilityOverride === 'private') return true;
    if (doc && doc.visibilityOverride === 'public') return false;
    return isPrivateCreatorEmail(creatorEmail);
}
async function isPrivateLeagueDoc(doc) {
    if (!doc) return false;
    if (doc.visibilityOverride === 'private') return true;
    if (doc.visibilityOverride === 'public') return false;
    if (!doc.ownerUid) return false;
    const email = await getVerifiedEmailForUid(doc.ownerUid);
    return isPrivateCreatorEmail(email);
}

// The verified (Firebase ID token) email of whoever is making this
// request, or null if there isn't a valid one attached. Used only to let
// chhayajeeth@gmail.com view their OWN private tournaments through the
// public portal routes — everyone else gets a 404 for those, same as if
// the tournament didn't exist.
async function verifiedRequesterEmail(req) {
    const idToken = extractIdToken(req);
    const decoded = await verifyIdTokenFull(idToken);
    return decoded ? decoded.email : null;
}

// Append-only trail of what the owner did, when, to what, and the
// before/after value — shown in the Audit Logs tab.
// `extra` (optional) merges additional indexed fields onto the log doc —
// used by the ball-correction/undo flow below to stamp `matchId` + `ballId`
// so the inline scorecard's "recent corrections" panel and "Undo last
// change" button can query by match without scanning every audit entry.
async function logAuditAction(ownerEmail, action, target, previousValue, newValue, extra) {
    if (!auditLogsCollection) return;
    try {
        await auditLogsCollection.insertOne({
            action, target,
            previousValue: previousValue === undefined ? null : previousValue,
            newValue: newValue === undefined ? null : newValue,
            performedBy: ownerEmail,
            timestamp: Date.now(),
            ...(extra || {})
        });
    } catch (err) {
        console.log('Audit log write error:', err);
    }
}

// 🔐 Lets the panel owner generate a "control token" so a second device
// (e.g. phone, via the Control-from-Mobile QR) can operate their SAME match
// — without exposing their real uid, and without letting anyone who merely
// obtains the link hijack someone else's room. Only someone holding a valid
// Firebase ID token for the room's real owner can mint a token for that room.
app.post('/api/create-control-token', async (req, res) => {
    const ownerUid = await verifyFirebaseIdToken(req.body.idToken);
    if (!ownerUid) return res.status(401).json({ success: false, error: 'Invalid or expired login' });

    const token = crypto.randomBytes(24).toString('hex');
    try {
        await db.collection('controlTokens').doc(token).set({
            room: `room-${ownerUid}`,
            ownerUid,
            createdAt: Date.now()
        });
        res.json({ success: true, token });
    } catch (err) {
        console.log('Control token creation error:', err);
        res.status(500).json({ success: false });
    }
});

// ================================================================
// 🏆 LEAGUE / TOURNAMENT DATABASE — MongoDB-backed so the same league's
// match history (and the automatic Team/Player/Bowler "Tournament" cards
// built from it) shows up identically no matter which laptop/browser the
// cricket-panel is opened from. Keyed by (ownerUid, leagueKey) — leagueKey
// is the league name, case/whitespace-insensitive, same matching rule the
// panel already used for its old localStorage-only version of this.
//
// ownerUid comes straight from the client (see cricket-panel.html — it
// reads the same `scorvix_uid` that index.html sets in localStorage after
// Google sign-in). It is NOT cryptographically verified here, same trust
// level the rest of this server already uses to route TT/Football rooms.
// It's still enough to stop two unrelated customers' leagues from ever
// colliding, which is the actual risk being guarded against — someone
// deliberately spoofing their own localStorage to read another account's
// league data would need the stronger Firebase-ID-token verification the
// /api/create-control-token route uses, which can be layered on later.
// ================================================================
function leagueKeyFor(name) {
    // 🩹 FIX: same class of bug as playerKey() above — collapse internal
    // whitespace too, not just leading/trailing, so "DY Patil Trophy" and
    // "DY Patil  Trophy" (double space) are recognized as the SAME
    // tournament instead of silently forking into two. This only affects
    // NEW tournament names going forward — it does not retroactively merge
    // any tournament whose leagueKey was already saved with a double space
    // before this fix.
    return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// 🏷️ SPORT DETECTION — /api/league/:name/match is generic and is called by
// every panel (cricket-panel, tt-panel, football-panel all point at the
// same league-save flow), but no caller has ever sent an explicit "which
// sport is this" field. Historically the only signal has been the
// tournament name itself (e.g. operators prefixing table-tennis tournaments
// with "TT::"), which is how a TT tournament ("TT::Amitabh") ended up
// showing on the public, cricket-only Tournaments section.
//
// Going forward, callers SHOULD pass an explicit `sport` in the save-match
// body (cricket-panel.html / tt-panel.html / football-panel.html can send
// `sport: 'cricket' | 'tabletennis' | 'football'`) — that's stored as-is and
// wins over any name guessing. Until every panel is updated to send it, this
// name-based fallback keeps existing/legacy tournaments correctly sorted.
function detectSportFromName(name) {
    const n = String(name || '').trim().toLowerCase();
    if (/^tt[\s:_-]|table[\s-]?tennis/.test(n)) return 'tabletennis';
    if (/^(fb|foot)[\s:_-]|football/.test(n)) return 'football';
    return 'cricket';
}
// 🏟️ The sports the homepage lists, one tab each. The cricket panel's
// tournaments say 'cricket'; the TT panel's records say 'tt' (and their
// tournaments are named "TT::<name>"). A doc saved before `sport` existed is
// placed by its name, the same guess used when it was saved; a sport the
// homepage has no tab for keeps its own value, so it lands in no tab rather
// than the wrong one.
const HOMEPAGE_SPORTS = new Set(['cricket', 'football', 'tabletennis']);
function normalizeSport(sport, name) {
    const s = String(sport || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (!s) return detectSportFromName(name);
    if (s === 'tt' || s === 'tabletennis' || s === 'pingpong') return 'tabletennis';
    if (s === 'soccer') return 'football';
    return s;
}
// The name a visitor reads: without the panel's own "TT::" / "FB::" prefix.
function publicTournamentName(doc) {
    const raw = String((doc && (doc.displayName || doc.leagueKey)) || '').trim();
    return raw.replace(/^(tt|fb|foot(ball)?)\s*::\s*/i, '') || raw;
}

// ================================================================
// 🖼️ TOURNAMENT THUMBNAILS — the 16:9 picture on a tournament's card on
// the homepage. Only chhayajeeth@gmail.com sets, moves or removes one: the
// routes sit on adminRouter, whose requireOwner checks a verified Firebase
// ID token for exactly that account — nothing the client says about who it
// is counts. The picture lives in R2 next to the clips, under a random key
// that names nothing; the league doc keeps only a small reference
// { key, url, type, w, h, bytes, focus: { x, y }, at, by } plus thumbV,
// which counts every change: each edit names the thumbV it started from and
// loses (409) if another one landed first, so a stale tab never overwrites a
// newer picture. A picture is only ever listed with its tournament, under
// the tournament's own visibility rules.
// ================================================================
const TOURNAMENT_THUMB_MAX_BYTES = Math.max(256 * 1024, Number(process.env.TOURNAMENT_THUMB_MAX_BYTES) || 8 * 1024 * 1024);
const TOURNAMENT_THUMB_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const TOURNAMENT_THUMB_MIN_WIDTH = 480; // of the 16:9 frame it fills — sharp on a phone
// A picture's real format and pixel size, read from its own bytes — never
// from the file name or the Content-Type it came with. null: not a JPEG,
// PNG or WebP (or a broken one).
function imageInfo(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 32) return null;
    if (buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a && buf.toString('ascii', 12, 16) === 'IHDR') {
        return { type: 'image/png', w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    }
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        // walk the segments to the frame header (SOF0..SOF15, not DHT/JPG/DAC)
        let i = 2;
        while (i + 9 < buf.length) {
            if (buf[i] !== 0xff) return null;
            const marker = buf[i + 1];
            if (marker === 0xff) { i++; continue; }
            if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { i += 2; continue; }
            if (marker === 0xd9 || marker === 0xda) return null;
            if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                return { type: 'image/jpeg', w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
            }
            i += 2 + buf.readUInt16BE(i + 2);
        }
        return null;
    }
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
        const chunk = buf.toString('ascii', 12, 16);
        if (chunk === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
            return { type: 'image/webp', w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
        }
        if (chunk === 'VP8L' && buf[20] === 0x2f) {
            const bits = buf.readUInt32LE(21);
            return { type: 'image/webp', w: (bits & 0x3fff) + 1, h: ((bits >>> 14) & 0x3fff) + 1 };
        }
        if (chunk === 'VP8X') return { type: 'image/webp', w: buf.readUIntLE(24, 3) + 1, h: buf.readUIntLE(27, 3) + 1 };
    }
    return null;
}
// What the 16:9 frame centres on, in % of the picture (the CSS
// object-position of the card's image): 50/50 unless the owner moved it.
function cleanThumbFocus(v) {
    const n = Number(v);
    return v === '' || v == null || !Number.isFinite(n) ? 50 : Math.round(Math.min(100, Math.max(0, n)) * 10) / 10;
}
// The picture as a card shows it — no storage key, no uploader. palette:
// its own colours ('#rrggbb', see thumbPalette), null until they are read.
function publicThumb(t) {
    if (!t || !t.key || !t.url) return null;
    return { url: t.url, x: cleanThumbFocus(t.focus && t.focus.x), y: cleanThumbFocus(t.focus && t.focus.y), w: Number(t.w) || null, h: Number(t.h) || null,
        palette: Array.isArray(t.palette) ? t.palette.filter(c => /^#[0-9a-f]{6}$/.test(c)).slice(0, 2) : null };
}
// 🎨 A picture's own colours — the tournament page dresses itself in them
// (accents, glow) and the homepage card glows in them: the most vivid hue
// the picture is made of, and a second one at least 60° away when it has
// one. [] for a picture with no real colour (the token's colours are used).
// rgb: raw 8-bit RGB triplets of a small copy of the picture.
function thumbPaletteOfPixels(rgb) {
    const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
    let px = 0, vivid = 0;
    for (let i = 0; i + 2 < rgb.length; i += 3) {
        const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
        const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 510;
        const s = max === min ? 0 : (max - min) / (255 - Math.abs(max + min - 255));
        px++;
        if (s < 0.2 || l < 0.12 || l > 0.9) continue;      // greys, near-black, near-white
        vivid++;
        const h = max === r ? ((g - b) / (max - min) + 6) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4;
        const bin = bins[Math.floor(h * 2) % 12];          // 30° hues
        const w = s * (1 - Math.abs(2 * l - 1));            // vivid mid-tones count most
        bin.w += w; bin.r += r * w; bin.g += g * w; bin.b += b * w;
    }
    if (!px || vivid < px * 0.04) return [];
    const ranked = bins.map((bin, k) => Object.assign({ k }, bin)).filter(bin => bin.w > 0).sort((x, y) => y.w - x.w);
    const hex = bin => '#' + [bin.r, bin.g, bin.b].map(v => Math.round(v / bin.w).toString(16).padStart(2, '0')).join('');
    const first = ranked[0];
    const second = ranked.find(bin => { const d = Math.abs(bin.k - first.k); return Math.min(d, 12 - d) >= 2 && bin.w >= first.w * 0.12; });
    return second ? [hex(first), hex(second)] : [hex(first)];
}
// ffmpeg reads the picture (JPEG, PNG or WebP) down to 32×18 pixels for
// that — from a file: the bundled ffmpeg cannot read every WebP from a
// pipe. null when it cannot (nothing breaks — the token's colours are used).
function thumbPalette(buf) {
    return new Promise((resolve) => {
        const file = path.join(os.tmpdir(), `thumb-colours-${crypto.randomBytes(8).toString('hex')}`);
        let done = false, timer = null;
        const finish = (v) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            fs.unlink(file, () => {});
            resolve(v);
        };
        fs.writeFile(file, buf, (err) => {
            if (err) return finish(null);
            let proc;
            try {
                proc = spawn(ffmpegInstallerPath, ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=32:18:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] });
            } catch (e) { return finish(null); }
            const out = [];
            timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (e) { /* gone */ } finish(null); }, 8000);
            proc.stdout.on('data', d => out.push(d));
            proc.on('error', () => finish(null));
            proc.on('close', code => {
                const rgb = Buffer.concat(out);
                finish(code === 0 && rgb.length >= 32 * 18 * 3 ? thumbPaletteOfPixels(rgb) : null);
            });
        });
    });
}
// A picture saved before its colours were read gets them the first time its
// tournament is shown: read back from R2, one at a time, each once per run,
// and only ever set on that same picture (a newer one is left alone).
const thumbPaletteTried = new Set();
let thumbPaletteQueue = Promise.resolve();
function backfillThumbPalette(doc) {
    const thumb = doc && doc.thumb;
    if (!thumb || !thumb.key || Array.isArray(thumb.palette) || thumbPaletteTried.has(thumb.key)) return;
    if (!r2Client || !R2_BUCKET_NAME || !leaguesCollection) return;
    thumbPaletteTried.add(thumb.key);
    thumbPaletteQueue = thumbPaletteQueue.then(async () => {
        try {
            const obj = await r2Client.send(new GetObjectCommand({ Bucket: R2_BUCKET_NAME, Key: thumb.key }));
            const palette = await thumbPalette(Buffer.from(await obj.Body.transformToByteArray()));
            if (!palette) return;
            const saved = await leaguesCollection.updateOne({ ownerUid: doc.ownerUid, leagueKey: doc.leagueKey, 'thumb.key': thumb.key }, { $set: { 'thumb.palette': palette } });
            if (saved && saved.modifiedCount) invalidateTournamentCaches(doc.publicToken);
        } catch (err) {
            console.log(`Tournament thumbnail colours (${thumb.key}):`, err.message || err);
        }
    });
}
// An old picture's object, once no tournament points at it any more — best
// effort: a failure only leaves an unused object behind, never a broken card.
async function deleteThumbObject(key) {
    if (!key || !r2Client || !R2_BUCKET_NAME) return false;
    try {
        if (leaguesCollection && await leaguesCollection.countDocuments({ 'thumb.key': key })) return false;
        await r2Client.send(new DeleteObjectCommand({ Bucket: R2_BUCKET_NAME, Key: key }));
        return true;
    } catch (err) {
        console.log(`Tournament thumbnail cleanup error (${key}):`, err.message || err);
        return false;
    }
}

const SINGLE_MATCHES_LEAGUE_KEY = '__single_matches__'; // must match SINGLE_MATCHES_NAME in cricket-panel.html
function ownerUidFrom(req) {
    const uid = (req.query.uid || (req.body && req.body.uid) || '').toString().trim();
    return uid || null;
}

// 🩹 Every match now lives in its own matchRecords document (see the big
// comment above matchRecordsCollection's assignment in connectMongo) instead
// of inside a league doc's `matches[]` array. This helper is the read path
// every "all matches for a league" caller below shares.
async function getLeagueMatches(ownerUid, leagueKey) {
    return matchRecordsCollection.find({ ownerUid, leagueKey }).sort({ savedAt: 1 }).toArray();
}

// 🧹 One match = one tournament. Before the panel bound each match to its
// own tournament, browsing another tournament while a match was on the
// panel could save a COPY of it (same matchId) into the tournament being
// viewed. This finds those copies and keeps only the match's original
// home — the tournament it was first saved in (oldest _id) — carrying
// over the newest score into it, then removes the stray copies (and any
// stale "live" pointer they left). Single-match history copies are left
// alone. Idempotent; runs at startup.
async function dedupeCrossTournamentMatches() {
    if (!matchRecordsCollection || !leaguesCollection) return;
    const SINGLE_KEY = leagueKeyFor('__single_matches__');
    try {
        const groups = await matchRecordsCollection.aggregate([
            { $match: { leagueKey: { $ne: SINGLE_KEY }, matchId: { $type: 'string' } } },
            { $group: { _id: { ownerUid: '$ownerUid', matchId: '$matchId' }, n: { $sum: 1 } } },
            { $match: { n: { $gt: 1 } } }
        ]).toArray();
        for (const g of groups) {
            const { ownerUid, matchId } = g._id;
            const copies = await matchRecordsCollection.find({ ownerUid, matchId, leagueKey: { $ne: SINGLE_KEY } }).sort({ _id: 1 }).toArray();
            if (copies.length < 2) continue;
            const home = copies[0];
            const newest = copies.reduce((a, b) => String(b.savedAt || '') > String(a.savedAt || '') ? b : a, home);
            if (newest !== home) {
                const { _id, leagueKey, ...content } = newest;
                await matchRecordsCollection.updateOne({ _id: home._id }, { $set: { ...content, leagueKey: home.leagueKey } });
            }
            const strays = copies.slice(1);
            await matchRecordsCollection.deleteMany({ _id: { $in: strays.map(c => c._id) } });
            for (const c of strays) {
                await leaguesCollection.updateOne({ ownerUid, leagueKey: c.leagueKey, liveMatchId: matchId }, { $set: { liveMatchId: null, liveRoomId: null } });
                await leaguesCollection.updateOne({ ownerUid, leagueKey: c.leagueKey }, { $pull: { liveMatches: { matchId } } });
            }
            console.log(`🧹 Match ${matchId}: kept in "${home.leagueKey}", removed stray cop${strays.length === 1 ? 'y' : 'ies'} from ${strays.map(c => `"${c.leagueKey}"`).join(', ')}`);
        }
    } catch (err) {
        console.log('Cross-tournament duplicate cleanup error:', err.message || err);
    }
}

// GET /api/cricket/room-state/:roomId — the full saved panel state of one
// live match room (the same thing the overlay receives on join). The panel's
// "Resume" uses it to switch back to an earlier match without mixing it
// with the one currently loaded.
app.get('/api/cricket/room-state/:roomId', async (req, res) => {
    const roomId = String(req.params.roomId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!roomId || roomId === 'default') return res.status(400).json({ success: false, error: 'roomId required' });
    try {
        const roomState = await getRoomState(`room-${roomId}`);
        const cs = roomState && roomState.cricketState;
        // A room that never had a panel in it only holds the server's
        // overlay defaults — no ball log / batting card.
        if (!cs || !cs.battingCard || !Array.isArray(cs.ballLog)) return res.status(404).json({ success: false, error: 'No saved match in this room' });
        res.json({ success: true, roomId, state: cs });
    } catch (err) {
        console.log('Room state fetch error:', err.message || err);
        res.status(500).json({ success: false, error: 'Could not load match' });
    }
});

// ================================================================
// 🛟 RESUME FALLBACK — a saved match whose live room no longer holds it.
//
// "Resume" first asks /api/cricket/room-state/:roomId. That only works while
// the match's room STILL holds that match. A room can end up holding a
// different match (matches saved before every new match got its own room,
// a panel opened on another match's ?room= link, ...), and then the panel
// used to refuse: "this match's room now holds a different match".
//
// GET /api/cricket/match-resume-state/:matchId?uid= returns the best copy of
// the match's full panel state that still exists, without touching any room:
//   1. the per-match snapshot (kept for every match from now on)
//   2. otherwise a rebuild from the saved match record (+ its ball log when
//      that room only ever held this one match)
// The result is only ever LOADED into the panel; nothing is written anywhere.
// ================================================================
function panelStateFromSavedMatch(rec, balls, prevRev) {
    const squadOf = (side) => {
        const sq = rec['squad' + side];
        const base = { ...(rec['team' + side] || {}) };
        if (sq && Array.isArray(sq.players)) {
            base.players = sq.players.map(p => ({ ...p }));
            base.captainId = sq.captainId || null;
            base.wkId = sq.wkId || null;
        }
        return base;
    };
    const archive = (rec.inningsArchive || []).map(i => ({ ...i })).sort((a, b) => a.no - b.no);
    const lastArch = archive.length ? archive[archive.length - 1] : null;
    const lastBall = balls.length ? balls[balls.length - 1] : null;
    const inningsNumber = Math.max(lastBall ? (Number(lastBall.innings) || 1) : 1, lastArch ? lastArch.no + 1 : 1);

    let battingTeam;
    if (lastBall && (Number(lastBall.innings) || 1) === inningsNumber) battingTeam = lastBall.battingTeam === 'B' ? 'B' : 'A';
    else if (lastArch) battingTeam = lastArch.team === 'A' ? 'B' : 'A';
    else {
        const rows = (side) => ((rec.battingCard || {})[side] || []).some(r => (r.inningsNo || 1) === inningsNumber);
        battingTeam = (!rows('A') && rows('B')) ? 'B' : 'A';
    }
    const bowlingTeam = battingTeam === 'A' ? 'B' : 'A';

    // Live innings = the team's saved total minus the innings already archived.
    const tot = (battingTeam === 'A' ? rec.scoreA : rec.scoreB) || {};
    const mine = archive.filter(i => i.team === battingTeam);
    const runs = Math.max(0, (Number(tot.runs) || 0) - mine.reduce((n, i) => n + (Number(i.runs) || 0), 0));
    const legal = Math.max(0, oversStrToBallsCount(tot.overs) - mine.reduce((n, i) => n + oversStrToBallsCount(i.overs), 0));
    const wickets = Number(tot.wickets) || 0;

    // The two at the crease and the live bowler are held as tiles; the saved
    // record carries a COPY of them as card rows — take them back out of the
    // cards so they are not counted twice once play carries on.
    const batRows = ((rec.battingCard || {})[battingTeam] || []).map(r => ({ ...r }));
    const bowlRows = ((rec.bowlingCard || {})[bowlingTeam] || []).map(r => ({ ...r }));
    const inLive = (r) => (r.inningsNo || 1) === inningsNumber;
    const takeBatter = (name) => {
        if (!name) return null;
        const i = batRows.findIndex(r => r.name === name && inLive(r) && !r.out && !r.retiredHurt);
        return i >= 0 ? batRows.splice(i, 1)[0] : null;
    };
    const stName = lastBall ? lastBall.striker : '';
    const nsName = lastBall ? lastBall.nonStriker : '';
    const dismissedLast = !!(lastBall && lastBall.dismissal);
    const stRow = takeBatter(stName), nsRow = takeBatter(nsName);
    const tile = (name, r) => ({ name: name || '', runs: (r && r.runs) || 0, balls: (r && r.balls) || 0, fours: (r && r.fours) || 0, sixes: (r && r.sixes) || 0 });
    let bowlTile = { name: '', overs: 0, balls: 0, maidens: 0, runs: 0, wickets: 0, runsThisOver: 0, wicketsThisOver: 0 };
    if (lastBall && lastBall.bowler) {
        let bi = -1;
        bowlRows.forEach((r, idx) => { if (r.name === lastBall.bowler && inLive(r)) bi = idx; });
        if (bi >= 0) {
            const r = bowlRows.splice(bi, 1)[0];
            bowlTile = { ...bowlTile, ...r, runsThisOver: 0, wicketsThisOver: 0 };
        } else bowlTile.name = lastBall.bowler;
    }

    // Ball log — same shape the panel keeps.
    const running = {};
    const ballLog = balls.map(b => {
        const inn = Number(b.innings) || 1;
        if (!running[inn]) running[inn] = { runs: 0, wickets: 0 };
        running[inn].runs += b.runs || 0;
        if (b.dismissal) running[inn].wickets++;
        return {
            innings: inn, battingTeam: b.battingTeam === 'B' ? 'B' : 'A',
            deliveryId: b.ballUid || null,
            over: `${b.over}.${b.ballInOver}`, ballType: b.kind,
            striker: b.striker || '', nonStriker: b.nonStriker || '', bowler: b.bowler || '',
            runs: b.runs || 0, isWicket: !!b.dismissal,
            dismissal: b.dismissal ? (b.dismissal.type || 'Out') : null,
            dismissalType: b.dismissal ? (b.dismissal.type || null) : null,
            fielderName: b.dismissal ? (b.dismissal.fielder || null) : null,
            scoreAfter: `${running[inn].runs}-${running[inn].wickets}`,
            // 🎯 where it pitched (Bowler Type & Pitch Map), so a resumed
            // match keeps its pitch map
            ...(b.pitch && sanitizePitch(b.pitch) ? { pitch: sanitizePitch(b.pitch) } : {}),
            // 🏏 …and each delivery's analysis (over / around, the variation,
            // what the batter did, the shot and where it went)
            ...(b.kind !== 'PEN' && b.analysis && sanitizeAnalysis(b.analysis) ? { analysis: sanitizeAnalysis(b.analysis) } : {}),
            timestamp: b.timestamp || 0
        };
    });

    const finished = !!rec.winningTeam;
    const first = archive.find(i => i.no === 1);
    const target = (!finished && inningsNumber === 2 && first && !/test/i.test(rec.format || '')) ? (Number(first.runs) || 0) + 1 : null;

    return {
        format: rec.format || 'T20',
        venue: rec.venue || '',
        streamUrl: rec.streamUrl || '',
        streamMoreDays: cleanStreamMoreDays(rec.streamMoreDays),
        streamPerDay: !!rec.streamPerDay,
        dayLabel: String(rec.dayLabel || '').slice(0, 24),
        dayNumber: rec.dayNumber || 1,
        teamA: squadOf('A'),
        teamB: squadOf('B'),
        battingTeam,
        inningsNumber,
        score: { runs, wickets, overs: Math.floor(legal / 6), balls: legal % 6 },
        target,
        striker: dismissedLast ? tile('', null) : tile(stName, stRow),
        nonStriker: tile(nsName === stName ? '' : nsName, nsRow),
        bowler: bowlTile,
        battingCard: { A: battingTeam === 'A' ? batRows : ((rec.battingCard || {}).A || []), B: battingTeam === 'B' ? batRows : ((rec.battingCard || {}).B || []) },
        bowlingCard: { A: bowlingTeam === 'A' ? bowlRows : ((rec.bowlingCard || {}).A || []), B: bowlingTeam === 'B' ? bowlRows : ((rec.bowlingCard || {}).B || []) },
        extras: rec.extras || { A: {}, B: {} },
        fallOfWickets: rec.fallOfWickets || { A: [], B: [] },
        inningsArchive: archive,
        ballLog,
        matchWinnerKey: rec.winningTeam || null,
        matchResultText: rec.matchResultText || '',
        milestonesHit: rec.winningTeam ? { 'match-result': true } : {},
        tournamentMatchId: rec.matchId,
        // High revision so a panel that joins the room adopts THIS, instead of
        // the other match that room now holds (see the liveCricketScore handler).
        localRev: (Number(prevRev) || 0) + 100000,
        localRevAt: Date.now(),
        rebuiltFromRecordAt: Date.now()
    };
}

app.get('/api/cricket/match-resume-state/:matchId', async (req, res) => {
    const matchId = String(req.params.matchId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const ownerUid = ownerUidFrom(req);
    if (!matchId) return res.status(400).json({ success: false, error: 'matchId required' });
    if (!ownerUid) return res.status(401).json({ success: false, error: 'Login required (missing uid)' });
    if (!matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const rec = await matchRecordsCollection.findOne({ ownerUid, matchId });
        if (!rec) return res.status(404).json({ success: false, error: 'Match not found' });

        // 1) the match's own snapshot — unless the owner corrected the saved
        //    scorecard AFTER it was taken (then the record is the newer truth).
        if (matchPanelStatesCollection) {
            const snap = await matchPanelStatesCollection.findOne({ matchId });
            const st = snap && snap.state;
            const correctedAt = rec.ownerCorrectedAt ? new Date(rec.ownerCorrectedAt).getTime() : 0;
            if (st && st.battingCard && Array.isArray(st.ballLog) && st.tournamentMatchId === matchId
                && !(correctedAt && correctedAt > (snap.updatedAt || 0))) {
                return res.json({ success: true, source: 'snapshot', state: st });
            }
        }

        // 2) rebuild from the saved record. The ball log is only used when this
        //    room never held another match (else its balls are mixed together).
        const roomId = safeMatchId(rec.roomId || '');
        let balls = [];
        let ballsUsed = false;
        if (roomId && ballsCollection) {
            const shared = await matchRecordsCollection.countDocuments({ ownerUid, roomId: rec.roomId, matchId: { $ne: matchId } });
            if (!shared) {
                balls = await ballsCollection.find({ matchId: { $in: [rec.matchId, rec.roomId].filter(Boolean) } })
                    .sort({ innings: 1, over: 1, ballInOver: 1, timestamp: 1 }).toArray();
                const dropped = new Set(findRescoredDeliveries(balls).map(x => x.ball));
                balls = balls.filter(b => !dropped.has(b));
                ballsUsed = balls.length > 0;
            }
        }
        let prevRev = 0;
        try {
            if (roomId) {
                const rs = await getRoomState(`room-${roomId}`);
                prevRev = Number(rs && rs.cricketState && rs.cricketState.localRev) || 0;
            }
        } catch (e) { /* revision is only a nicety */ }
        const state = panelStateFromSavedMatch(rec, balls, prevRev);
        res.json({ success: true, source: 'rebuilt', ballLogRestored: ballsUsed, state });
    } catch (err) {
        console.log('match-resume-state error:', err.message || err);
        res.status(500).json({ success: false, error: 'Could not load match' });
    }
});

// GET /api/whoami?uid= — resolves the REAL account email for a
// (client-supplied, unverified) Firebase uid via the Admin SDK, same trust
// level as the rest of this uid-based league API (see the big comment
// above ownerUidFrom). Used by cricket-panel.html to decide whether to show
// the "✏️ Edit Scorecard (Delete a Ball)" tool — that ability is meant for
// chhayajeeth@gmail.com only, so the panel checks here rather than trusting
// a client-side flag it could just as easily lie to itself about.
app.get('/api/whoami', async (req, res) => {
    const uid = ownerUidFrom(req);
    if (!uid) return res.json({ success: true, email: null });
    try {
        const email = await getVerifiedEmailForUid(uid);
        res.json({ success: true, email: email || null });
    } catch (err) {
        console.log('whoami error:', err);
        res.json({ success: true, email: null });
    }
});

// GET /api/leagues?uid= — every tournament name this owner has ever saved
// a match to, server-side (leaguesCollection), NOT just this one browser's
// localStorage. Powers the panel's "Tournament" dropdown so a SECOND
// device/laptop signed into the same account sees every existing
// tournament immediately — no need to retype the exact name and hope it
// matches the leagueKey the first device already created.
app.get('/api/leagues', requireAuthorizedCreator, async (req, res) => {
    const ownerUid = ownerUidFrom(req);
    if (!ownerUid) return res.status(401).json({ success: false, error: 'Login required (missing uid)' });
    if (!leaguesCollection) return res.json({ success: true, leagues: [] });
    try {
        const docs = await leaguesCollection.find({ ownerUid, leagueKey: { $ne: SINGLE_MATCHES_LEAGUE_KEY } })
            .project({ leagueKey: 1, displayName: 1, updatedAt: 1, completed: 1 })
            .sort({ updatedAt: -1 })
            .toArray();
        // latest first, with when each last changed and whether it is completed (the panel's list shows both)
        const leagues = docs.map(d => ({ leagueKey: d.leagueKey, displayName: d.displayName || d.leagueKey, updatedAt: d.updatedAt || null, completed: !!d.completed }));
        res.json({ success: true, leagues });
    } catch (err) {
        console.log('Leagues list error:', err);
        res.status(500).json({ success: false, error: 'Could not load tournament list' });
    }
});

// All matches saved under a league/tournament name, for one owner.
// 🔐 Gated: only an authorized creator account can read its own
// tournament-management data through this route (the public, read-only
// view for everyone else is the separate /api/public/tournament/:token
// section further below).
app.get('/api/league/:name', requireAuthorizedCreator, async (req, res) => {
    const leagueKey = leagueKeyFor(req.params.name);
    const ownerUid = ownerUidFrom(req);
    if (!leagueKey) return res.status(400).json({ success: false, error: 'League name required' });
    if (!ownerUid) return res.status(401).json({ success: false, error: 'Login required (missing uid)' });
    await whenMongoReady();
    // No database (not configured, or not connected yet): say so. An empty
    // "success" here made the panel replace its saved list with nothing — a
    // fixture made on another laptop vanished, and its ▶ Start with it.
    if (!matchRecordsCollection) return res.status(503).json({ success: false, retry: true, error: 'The match database is not available right now' });
    try {
        const matches = await getLeagueMatches(ownerUid, leagueKey);
        // Also hand back whether the tournament has been marked completed
        // (see POST /api/league/:name/complete below), so the panel can show
        // the real current state of the "Mark Tournament as Completed"
        // button instead of guessing/always defaulting to "not completed".
        let completed = false, info = null, token = null;
        if (leaguesCollection) {
            const doc = await leaguesCollection.findOne({ ownerUid, leagueKey }, { projection: { completed: 1, info: 1, publicToken: 1 } });
            completed = !!(doc && doc.completed);
            info = (doc && doc.info) || null;
            token = (doc && doc.publicToken) || null;
        }
        res.json({ success: true, matches, completed, info, token });
    } catch (err) {
        console.log('League fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load league data' });
    }
});

// ================================================================
// 🔒 MATCH LOCK CODES — an operator may lock a match with a short code
// (6-7 letters + digits, typed by the operator twice, or made here when none
// is given) when scheduling or creating it. Only a laptop that
// has entered that code can score it, and only ONE laptop at a time: the
// laptop that enters the code becomes the holder (it gets a random key,
// kept in that browser), and any laptop that held it before is told it
// moved. Every scoring write for a locked room — the live state, each
// ball, undo, bowler fixes, wagon-wheel shots, the overlay graphics, the
// match record and the live-status ping — is checked against the
// holder's key here, on the server; the panel only asks for the code.
// Matches without a lock work exactly as before. Viewers (overlay,
// scorecard, website) never need a code.
// The code itself is stored only as an HMAC (to find a lock by code and
// keep codes unique) and as an encrypted copy the owner can read in the
// admin portal (Firebase-verified owner only). Keys are stored hashed.
// ================================================================
const MATCH_LOCK_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const MATCH_LOCK_LEN = 7;
async function loadMatchLockSecret(dbh) {
    if (process.env.MATCH_LOCK_SECRET && process.env.MATCH_LOCK_SECRET.length >= 16) return process.env.MATCH_LOCK_SECRET;
    const col = dbh.collection('serverSecrets');
    await col.updateOne({ _id: 'matchLock' }, { $setOnInsert: { secret: crypto.randomBytes(32).toString('hex'), createdAt: Date.now() } }, { upsert: true });
    const doc = await col.findOne({ _id: 'matchLock' });
    return doc && doc.secret;
}
function genMatchLockCode() {
    for (;;) {
        let s = '';
        for (let i = 0; i < MATCH_LOCK_LEN; i++) s += MATCH_LOCK_ALPHABET[crypto.randomInt(MATCH_LOCK_ALPHABET.length)];
        if (/[0-9]/.test(s) && /[A-Z]/.test(s)) return s; // always letters AND numbers
    }
}
// an operator's own code: 6 or 7 characters, letters AND numbers
function matchLockCodeOk(c) { return /^[A-Z0-9]{6,7}$/.test(c) && /[A-Z]/.test(c) && /[0-9]/.test(c); }
function normMatchLockCode(v) { return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12); }
function matchLockHmac(code) { return crypto.createHmac('sha256', matchLockSecret).update('code:' + code).digest('hex'); }
function matchLockEncKey() { return crypto.createHash('sha256').update('enc:' + matchLockSecret).digest(); }
function encryptLockCode(code) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', matchLockEncKey(), iv);
    const enc = Buffer.concat([c.update(code, 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), enc].map(b => b.toString('base64')).join('.');
}
function decryptLockCode(s) {
    try {
        const [iv, tag, enc] = String(s).split('.').map(x => Buffer.from(x, 'base64'));
        const d = crypto.createDecipheriv('aes-256-gcm', matchLockEncKey(), iv);
        d.setAuthTag(tag);
        return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
    } catch (e) { return null; }
}
function hashLockToken(t) { return crypto.createHash('sha256').update(String(t || '')).digest('hex'); }
function sameHex(a, b) {
    const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
    return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}
function lockTokenMatches(lock, token) {
    return !!(lock && lock.holder && lock.holder.tokenHash && token && sameHex(hashLockToken(token), lock.holder.tokenHash));
}
// Every room asks this on every scoring write, so it is cached (locked and
// unlocked alike) and refreshed the moment a lock changes. A database
// hiccup never stops scoring: the last known answer is used.
const matchLockCache = new Map(); // roomId -> { lock, at }
const MATCH_LOCK_CACHE_MS = 15000;
function cacheMatchLock(roomId, lock) {
    if (matchLockCache.size > 5000) matchLockCache.clear();
    matchLockCache.set(roomId, { lock: lock || null, at: Date.now() });
}
async function getMatchLock(roomId) {
    if (!matchLocksCollection || !roomId) return null;
    const c = matchLockCache.get(roomId);
    if (c && Date.now() - c.at < MATCH_LOCK_CACHE_MS) return c.lock;
    try {
        return await readMatchLock(roomId);
    } catch (e) {
        return c ? c.lock : null;
    }
}
// One read of a room's lock at a time, whoever asks; the answer goes in the cache.
const matchLockReads = new Map(); // roomId -> the read in flight
function readMatchLock(roomId) {
    let p = matchLockReads.get(roomId);
    if (!p) {
        p = matchLocksCollection.findOne({ roomId }).then(lock => { cacheMatchLock(roomId, lock); return lock || null; });
        p.catch(() => {}).then(() => matchLockReads.delete(roomId));
        matchLockReads.set(roomId, p);
    }
    return p;
}
// The check in front of every scoring event of a socket. Those events wait
// for it one after another, so a slow database (a read taking seconds, or
// hanging while the driver reconnects) used to hold up everything a panel
// sent behind it — a graphic tapped on air came back "No answer from the
// server". Now: the last known answer at once, the fresh one read meanwhile
// for the next event; a room never asked yet waits a few seconds at most.
const MATCH_LOCK_FIRST_READ_MS = 3000;
async function matchLockForEvent(roomId) {
    if (!matchLocksCollection || !roomId) return null;
    const c = matchLockCache.get(roomId);
    if (c && Date.now() - c.at < MATCH_LOCK_CACHE_MS) return c.lock;
    const read = readMatchLock(roomId);
    if (c) { read.catch(() => {}); return c.lock; }
    let timer = null;
    try {
        return await Promise.race([read, new Promise(resolve => { timer = setTimeout(() => resolve(null), MATCH_LOCK_FIRST_READ_MS); })]);
    } catch (e) {
        return null;
    } finally {
        clearTimeout(timer);
    }
}
async function matchLockForRecord(roomId, matchId) {
    if (!matchLocksCollection) return null;
    const room = safeMatchId(roomId);
    if (room) { const l = await getMatchLock(room); if (l) return l; }
    if (matchId) { try { return await matchLocksCollection.findOne({ matchId: String(matchId) }); } catch (e) { return null; } }
    return null;
}
// Which room a scoring socket event writes to — the same rule each handler
// uses for itself.
const MATCH_LOCKED_EVENTS = new Set(['updateCricketScore', 'liveCricketScore', 'cricketEvent', 'cricketToss', 'cricketHideToss', 'cricketGraphic',
    'cricketInningsSummary', 'cricketMatchSummary', 'cricketHideInningsSummary', 'cricketHideMatchSummary',
    'cricketPlayerStat', 'cricketHidePlayerStat', 'cricketBowlerStat', 'cricketHideBowlerStat', 'cricketTeamStat', 'cricketHideTeamStat',
    'cricketPointsTable', 'cricketHidePointsTable', 'cricketPlayerHistory', 'cricketHidePlayerHistory', 'cricketTeamHistory', 'cricketHideTeamHistory',
    'cricketOverSummary', 'logBall', 'reassignBowler', 'setBallShot', 'setBallPitch', 'setBallAnalysis', 'undoBall']);
const MATCH_ID_EVENTS = new Set(['logBall', 'reassignBowler', 'setBallShot', 'setBallPitch', 'setBallAnalysis', 'undoBall']);
function lockTargetRoomId(ev, data, fallback) {
    const d = data && typeof data === 'object' ? data : {};
    const strip = (v) => safeMatchId(String(v || '').replace(/^room-/, ''));
    if (MATCH_ID_EVENTS.has(ev)) return strip(d.matchId || d.room || fallback);
    return strip(d.room || d.id || d.uid || fallback);
}
// Wrong codes: 6 tries per room per 15 minutes from one address, then a
// 10-minute pause (and 30 tries in all from one address) — a 7-character
// code cannot be guessed at that rate.
const matchLockTries = new Map();
function lockTryKey(req, roomId) {
    const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || 'ip?';
    return [ip + '|' + roomId, ip + '|*'];
}
function lockTriesBlocked(keys) {
    return keys.some(k => { const e = matchLockTries.get(k); return e && e.until && e.until > Date.now(); });
}
function lockTryFailed(keys) {
    keys.forEach((k, i) => {
        const limit = i === 0 ? 6 : 30;
        let e = matchLockTries.get(k);
        if (!e || Date.now() - e.first > 15 * 60000) e = { n: 0, first: Date.now(), until: 0 };
        e.n++;
        if (e.n >= limit) { e.until = Date.now() + 10 * 60000; e.n = 0; e.first = Date.now(); }
        matchLockTries.set(k, e);
    });
    if (matchLockTries.size > 20000) matchLockTries.clear();
}
function lockPublicView(lock, req) {
    return { locked: !!lock, held: !!(lock && lock.holder), you: lockTokenMatches(lock, req.get('x-match-key')) };
}

// Lock a match (operator's choice). claim:true = this laptop is scoring it now.
app.post('/api/match-lock', requireAuthorizedCreator, async (req, res) => {
    if (!matchLocksCollection || !matchLockSecret) return res.status(503).json({ success: false, error: 'Match codes are not available right now' });
    const ownerUid = ownerUidFrom(req);
    const roomId = safeMatchId((req.body && req.body.roomId) || '');
    const matchId = String((req.body && req.body.matchId) || '').slice(0, 100) || null;
    const deviceId = String((req.body && req.body.deviceId) || '').slice(0, 64);
    if (!roomId) return res.status(400).json({ success: false, error: 'Match ID required' });
    // the operator's own code (typed twice on the panel) — or one made here
    const wanted = req.body && req.body.code != null && req.body.code !== '' ? normMatchLockCode(req.body.code) : null;
    if (wanted !== null && !matchLockCodeOk(wanted)) return res.status(400).json({ success: false, code: 'BAD_CODE', error: 'The code needs 6 or 7 characters with letters AND numbers' });
    // "already used" answers are limited like wrong codes, so codes cannot be probed
    const tryKeys = lockTryKey(req, 'create');
    if (wanted && lockTriesBlocked(tryKeys)) return res.status(429).json({ success: false, code: 'TOO_MANY', error: 'Too many tries — wait 10 minutes and try again' });
    try {
        const existing = await matchLocksCollection.findOne({ roomId });
        if (existing) return res.status(409).json({ success: false, code: 'ALREADY_LOCKED', error: 'This match already has a code' });
        for (let i = 0; i < (wanted ? 1 : 8); i++) {
            const code = wanted || genMatchLockCode();
            const token = req.body && req.body.claim ? crypto.randomBytes(24).toString('hex') : null;
            const doc = {
                roomId, matchId, ownerUid, codeHmac: matchLockHmac(code), codeEnc: encryptLockCode(code),
                createdBy: req.creatorEmail || null, createdAt: Date.now(),
                holder: token ? { tokenHash: hashLockToken(token), deviceId, since: Date.now() } : null
            };
            try {
                await matchLocksCollection.insertOne(doc);
                cacheMatchLock(roomId, doc);
                return res.json({ success: true, roomId, code, token });
            } catch (e) {
                if (!(e && e.code === 11000)) throw e;
                if (await matchLocksCollection.findOne({ roomId })) return res.status(409).json({ success: false, code: 'ALREADY_LOCKED', error: 'This match already has a code' });
                if (wanted) {
                    lockTryFailed(tryKeys);
                    return res.status(409).json({ success: false, code: 'CODE_TAKEN', error: 'This code is already used by another match — choose a different code' });
                }
                // the code was already taken by another match — draw a new one
            }
        }
        res.status(500).json({ success: false, error: 'Could not make a unique code — try again' });
    } catch (err) {
        console.log('Match lock create error:', err);
        res.status(500).json({ success: false, error: 'Could not lock the match' });
    }
});
// Is this room locked, and is the caller (X-Match-Key) its scoring laptop?
app.get('/api/match-lock/:roomId', async (req, res) => {
    const roomId = safeMatchId(req.params.roomId);
    if (!roomId) return res.status(400).json({ success: false });
    await whenMongoReady();
    // The lock store not being there (yet) is not "not locked": a locked
    // match must not open without its code in the first seconds after a
    // restart. The panel reads this as "the code cannot be checked".
    if (!matchLocksCollection) return res.status(503).json({ success: false, error: 'Match codes are not available right now' });
    try {
        const lock = await matchLocksCollection.findOne({ roomId });
        cacheMatchLock(roomId, lock);
        res.json({ success: true, ...lockPublicView(lock, req) });
    } catch (e) { res.status(500).json({ success: false }); }
});
// Enter the code: this laptop becomes the one scoring the match; the one
// before it is told (matchLockTaken) and can no longer write.
app.post('/api/match-lock/:roomId/claim', async (req, res) => {
    const roomId = safeMatchId(req.params.roomId);
    if (!roomId) return res.status(400).json({ success: false, error: 'Match ID required' });
    if (!matchLocksCollection || !matchLockSecret) return res.status(503).json({ success: false, error: 'Match codes are not available right now' });
    const keys = lockTryKey(req, roomId);
    if (lockTriesBlocked(keys)) return res.status(429).json({ success: false, code: 'TOO_MANY', error: 'Too many wrong codes — wait 10 minutes and try again' });
    try {
        const lock = await matchLocksCollection.findOne({ roomId });
        if (!lock) return res.json({ success: true, locked: false, token: null });
        const code = normMatchLockCode(req.body && req.body.code);
        if (!matchLockCodeOk(code) || !sameHex(matchLockHmac(code), lock.codeHmac)) {
            lockTryFailed(keys);
            return res.status(403).json({ success: false, code: 'WRONG_CODE', error: 'Wrong code for this match' });
        }
        const deviceId = String((req.body && req.body.deviceId) || '').slice(0, 64);
        const token = crypto.randomBytes(24).toString('hex');
        const holder = { tokenHash: hashLockToken(token), deviceId, since: Date.now() };
        await matchLocksCollection.updateOne({ roomId }, { $set: { holder } });
        cacheMatchLock(roomId, { ...lock, holder });
        io.to(`room-${roomId}`).emit('matchLockTaken', { roomId, deviceId });
        res.json({ success: true, locked: true, token });
    } catch (err) {
        console.log('Match lock claim error:', err);
        res.status(500).json({ success: false, error: 'Could not check the code — try again' });
    }
});
// Remove the lock — the laptop scoring it (its key) can.
app.delete('/api/match-lock/:roomId', async (req, res) => {
    const roomId = safeMatchId(req.params.roomId);
    if (!matchLocksCollection || !roomId) return res.status(400).json({ success: false });
    try {
        const lock = await matchLocksCollection.findOne({ roomId });
        if (!lock) return res.json({ success: true });
        if (!lockTokenMatches(lock, req.get('x-match-key'))) return res.status(403).json({ success: false, error: 'Only the laptop scoring this match can remove its code' });
        await matchLocksCollection.deleteOne({ roomId });
        cacheMatchLock(roomId, null);
        io.to(`room-${roomId}`).emit('matchLockRemoved', { roomId });
        res.json({ success: true });
    } catch (e) { res.status(500).json({ success: false }); }
});
// 🛡️ Owner (Firebase-verified, admin portal): every locked match with its
// code, and removing a lock (a forgotten code).
app.get('/api/admin/match-locks', requireOwner, async (req, res) => {
    if (!matchLocksCollection) return res.json({ success: true, locks: [] });
    try {
        const locks = await matchLocksCollection.find({}).sort({ createdAt: -1 }).limit(300).toArray();
        const ids = locks.map(l => l.matchId).filter(Boolean);
        const recs = ids.length && matchRecordsCollection
            ? await matchRecordsCollection.find({ matchId: { $in: ids } }, { projection: { matchId: 1, leagueKey: 1, matchNo: 1, 'teamA.name': 1, 'teamB.name': 1, upcoming: 1, winningTeam: 1 } }).toArray() : [];
        const byId = new Map(recs.map(r => [r.matchId, r]));
        res.json({ success: true, locks: locks.map(l => {
            const r = byId.get(l.matchId) || {};
            return { roomId: l.roomId, matchId: l.matchId || null, code: decryptLockCode(l.codeEnc), createdBy: l.createdBy || null, createdAt: l.createdAt,
                held: !!l.holder, heldSince: l.holder ? l.holder.since : null,
                match: r.teamA || r.teamB ? `${(r.teamA && r.teamA.name) || 'Team A'} vs ${(r.teamB && r.teamB.name) || 'Team B'}` : null,
                tournament: r.leagueKey || null, matchNo: r.matchNo || null, status: r.winningTeam ? 'finished' : r.upcoming ? 'upcoming' : (r.matchId ? 'live' : null) };
        }) });
    } catch (e) { res.status(500).json({ success: false, error: 'Could not load locked matches' }); }
});
app.delete('/api/admin/match-locks/:roomId', requireOwner, async (req, res) => {
    const roomId = safeMatchId(req.params.roomId);
    if (!matchLocksCollection || !roomId) return res.status(400).json({ success: false });
    try {
        await matchLocksCollection.deleteOne({ roomId });
        cacheMatchLock(roomId, null);
        io.to(`room-${roomId}`).emit('matchLockRemoved', { roomId });
        if (typeof logAuditAction === 'function') logAuditAction(req.ownerEmail, 'match-lock-remove', { roomId }).catch(() => {});
        res.json({ success: true });
    } catch (e) { res.status(500).json({ success: false }); }
});

// 🏆 Create / edit a tournament from the panel's Create Tournament form.
// create:true refuses a name that already exists (409) so two tournaments can
// never silently merge; otherwise it updates the details. Either way the
// tournament gets its public token now and shows on the public pages at once.
app.post('/api/league/:name/info', requireAuthorizedCreator, async (req, res) => {
    const leagueKey = leagueKeyFor(req.params.name);
    const ownerUid = ownerUidFrom(req);
    const displayName = String(req.params.name || '').trim().slice(0, 80);
    if (!leagueKey || !displayName) return res.status(400).json({ success: false, error: 'Tournament name required' });
    if (!ownerUid) return res.status(401).json({ success: false, error: 'Login required (missing uid)' });
    if (leagueKey === SINGLE_MATCHES_LEAGUE_KEY) return res.status(400).json({ success: false, error: 'That name is reserved' });
    if (!leaguesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    if (mergeLockResponse(res, ownerUid, leagueKey)) return;
    try {
        const create = !!(req.body && req.body.create);
        const info = sanitizeTournamentInfo(req.body && req.body.info);
        const existing = await leaguesCollection.findOne({ ownerUid, leagueKey }, { projection: { _id: 1, publicToken: 1, displayName: 1 } });
        if (create && existing) {
            return res.status(409).json({ success: false, code: 'TOURNAMENT_EXISTS', token: existing.publicToken || null,
                error: `"${existing.displayName || displayName}" already exists — pick it from the list` });
        }
        const now = Date.now();
        await leaguesCollection.updateOne(
            { ownerUid, leagueKey },
            {
                $set: { ownerUid, leagueKey, displayName, info, sport: 'cricket', updatedAt: now },
                $setOnInsert: { createdBy: req.creatorEmail || null, createdAt: now }
            },
            { upsert: true }
        );
        const token = await ensureLeaguePublicToken(ownerUid, leagueKey);
        invalidateTournamentCaches(token);
        res.json({ success: true, created: !existing, token, url: token ? `/score/tournament/${token}` : null, displayName, info });
    } catch (err) {
        console.log('Tournament info save error:', err);
        res.status(500).json({ success: false, error: 'Could not save the tournament' });
    }
});

// Upserts one match record into a league by matchId — re-saving after a
// correction (or the panel's automatic save-on-victory) updates the same
// entry instead of duplicating it, same as the old localStorage version.
// 🩹 This is now a single atomic upsert on that ONE match's own document —
// no more read-the-whole-league-then-rewrite-the-whole-array, so saving one
// match can never be slowed down or size-capped by every other match this
// owner has ever saved, and two saves landing at the same time can't clobber
// each other's matches the way the old whole-array $set could.
app.post('/api/league/:name/match', requireAuthorizedCreator, async (req, res) => {
    const leagueKey = leagueKeyFor(req.params.name);
    const ownerUid = ownerUidFrom(req);
    const record = req.body;
    if (!leagueKey) return res.status(400).json({ success: false, error: 'League name required' });
    if (!ownerUid) return res.status(401).json({ success: false, error: 'Login required (missing uid)' });
    if (!record || !record.matchId) return res.status(400).json({ success: false, error: 'Match record with matchId required' });
    await whenMongoReady();
    if (!matchRecordsCollection || !leaguesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    if (mergeLockResponse(res, ownerUid, leagueKey, record.matchId)) return;
    if (playerIdentityLockResponse(res, ownerUid, record.matchId, record.roomId)) return;
    try {
        // ▶ A fixture is never written over a match that has started: a
        // laptop still showing the old fixture (with its blank scorecard)
        // would otherwise wipe the live — or finished — scores.
        if (record.upcoming === true) {
            const started = await matchRecordsCollection.findOne({ ownerUid, leagueKey, matchId: record.matchId, upcoming: { $ne: true } }, { projection: { _id: 1 } });
            if (started) return res.status(409).json({ success: false, code: 'ALREADY_STARTED', error: 'This match has already started — the fixture can no longer be changed' });
        }
        // 🔒 A locked match is saved only by the laptop scoring it (its key).
        // A fixture can still be edited before anyone has started it.
        const lock = await matchLockForRecord(record.roomId, record.matchId);
        if (lock && !lockTokenMatches(lock, req.get('x-match-key'))) {
            const stored = await matchRecordsCollection.findOne({ ownerUid, leagueKey, matchId: record.matchId }, { projection: { upcoming: 1 } });
            // (same room only — a fixture edit can never move the match out of its lock)
            if (!(record.upcoming === true && (!stored || stored.upcoming === true) && safeMatchId(record.roomId || '') === lock.roomId)) {
                return res.status(423).json({ success: false, code: 'MATCH_LOCKED', error: 'This match is locked — enter its code on the panel to score it' });
            }
        }
        // a match locked before its record existed (Create New Match) learns its matchId here
        if (lock && !lock.matchId && record.matchId && lockTokenMatches(lock, req.get('x-match-key'))) {
            const mid = String(record.matchId).slice(0, 100);
            matchLocksCollection.updateOne({ roomId: lock.roomId }, { $set: { matchId: mid } }).then(() => cacheMatchLock(lock.roomId, { ...lock, matchId: mid })).catch(() => {});
        }
        // 🩹 CLIPS FIX: clips are cut and tagged with the live *roomId*
        // (see cutClip()/io.on('connection') above), never with this
        // record's matchId — a tournament match's matchId is a separate
        // UUID minted client-side (ensureTournamentMatchId()), so without
        // this, clips recorded during the live broadcast become
        // unreachable the moment the match is saved under its tournament
        // matchId. The panel already tells us this mapping while the
        // match is live, via /api/league/:name/live-status (roomId +
        // matchId together) — so if the save payload itself doesn't carry
        // a roomId, backfill it from that same league doc here, before
        // it's potentially lost when a later active:false ping prunes the
        // liveMatches entry.
        // 🔒 One match lives in ONE tournament. A save that would create a
        // copy of this matchId in a second tournament is refused (the panel
        // saves to the match's own tournament; this also stops an older
        // panel on another laptop). A copy in the single-match history is
        // moved, since a single match can be promoted into a tournament.
        const SINGLE_KEY = leagueKeyFor('__single_matches__');
        const alreadyHere = await matchRecordsCollection.findOne({ ownerUid, leagueKey, matchId: record.matchId }, { projection: { _id: 1 } });
        if (!alreadyHere) {
            const elsewhere = await matchRecordsCollection.find({ ownerUid, matchId: record.matchId, leagueKey: { $ne: leagueKey } }, { projection: { leagueKey: 1 } }).toArray();
            const otherTournament = elsewhere.find(m => m.leagueKey !== SINGLE_KEY);
            if (otherTournament && leagueKey !== SINGLE_KEY) {
                const owner = await leaguesCollection.findOne({ ownerUid, leagueKey: otherTournament.leagueKey }, { projection: { displayName: 1 } });
                return res.status(409).json({ success: false, code: 'MATCH_IN_OTHER_TOURNAMENT', tournament: (owner && owner.displayName) || otherTournament.leagueKey, error: 'This match belongs to another tournament' });
            }
            if (otherTournament && leagueKey === SINGLE_KEY) {
                return res.status(409).json({ success: false, code: 'MATCH_IN_OTHER_TOURNAMENT', error: 'This match belongs to a tournament' });
            }
            if (elsewhere.length && leagueKey !== SINGLE_KEY) {
                await matchRecordsCollection.deleteMany({ ownerUid, matchId: record.matchId, leagueKey: SINGLE_KEY });
            }
        }
        let roomId = record.roomId || null;
        if (!roomId) {
            const liveDoc = await leaguesCollection.findOne(
                { ownerUid, leagueKey },
                { projection: { liveMatches: 1, liveMatchId: 1, liveRoomId: 1 } }
            );
            if (liveDoc) {
                const liveEntry = (liveDoc.liveMatches || []).find(lm => lm.matchId === record.matchId);
                roomId = (liveEntry && liveEntry.roomId)
                    || (liveDoc.liveMatchId === record.matchId ? liveDoc.liveRoomId : null)
                    || null;
            }
        }
        // 🛟 Every save goes through the safety net (see MATCH DATA SAFETY
        // NET below): the doc as it stands is snapshotted into
        // matchRecordVersions first, and a payload that would delete an
        // innings this match already has saved — a panel that reloaded
        // into an older state, a second device that never saw the rest of
        // the match — keeps the fuller version instead of erasing it.
        // ?force=1 (the Recovery Centre, and an operator who has been
        // shown what they are about to overwrite) skips the guard.
        let incomingRecord = { ...record, roomId: roomId || record.roomId || null, ownerUid, leagueKey, savedAt: record.savedAt || new Date().toISOString() };
        // 🧮 A finished match with the panel's list of its deliveries: the
        // ball log is lined up with the panel first (reconcileBallLogWithPanel).
        // The list itself is not part of the record.
        delete incomingRecord.deliveryIds; delete incomingRecord.deliveryIdsComplete;
        const ballLogIds = [...new Set([incomingRecord.roomId, record.matchId].filter(Boolean).map(id => safeMatchId(String(id))).filter(Boolean))];
        const lined = record.winningTeam && record.deliveryIdsComplete === true && Array.isArray(record.deliveryIds)
            ? await reconcileBallLogWithPanel(ballLogIds, record.deliveryIds, { A: record.scoreA, B: record.scoreB }, req.creatorEmail || ownerUid)
            : { removed: 0 };
        // 🛡️ A FINISHED match whose scorecard the owner has corrected/merged
        // (ownerCorrectedAt) must not be rolled back by a later panel save —
        // the panel still holds the pre-correction cards in memory, so
        // "Save This Match" (or an auto-sync) would bring the old names back.
        // For such a record the corrected cards/score stay; other fields
        // (venue, logos, result text...) still update. ?force=1 overrides.
        if (req.query.force !== '1') {
            const stored = await matchRecordsCollection.findOne({ ownerUid, leagueKey, matchId: record.matchId });
            if (stored && stored.ownerCorrectedAt && stored.winningTeam) {
                ['battingCard', 'bowlingCard', 'extras', 'fallOfWickets', 'partnerships', 'scoreA', 'scoreB', 'inningsArchive', 'winningTeam'].forEach(k => {
                    if (stored[k] !== undefined) incomingRecord[k] = stored[k];
                });
                incomingRecord.ownerCorrectedAt = stored.ownerCorrectedAt;
                console.log('🛡️ Panel save kept owner-corrected scorecard for match', record.matchId);
            }
        }
        const guard = await writeMatchRecordSafely(
            { ownerUid, leagueKey, matchId: record.matchId },
            incomingRecord,
            { upsert: true, force: req.query.force === '1', reason: 'panel save' }
        );
        // Rebuilt from the lined-up log, so the saved cards and totals are the
        // panel's — also where the stored cards were kept above.
        if (lined.removed) await syncMatchRecordFromBalls(ownerUid, ballLogIds[0], { force: true, panel: true, reason: 'ball log lined up with the panel' });
        // League doc itself stays tiny now — just metadata (displayName,
        // publicToken, live pointer). matches[] is intentionally never
        // written here anymore.
        // Prefer an explicit sport sent by the panel; fall back to guessing
        // from the tournament name for panels that don't send it yet.
        const sport = record.sport || req.body.sport || detectSportFromName(req.params.name);
        await leaguesCollection.updateOne(
            { ownerUid, leagueKey },
            {
                $set: { ownerUid, leagueKey, displayName: (req.params.name || '').trim(), sport, updatedAt: Date.now() },
                // 🏷️ createdBy: locked in once, on first save, to whichever
                // authorized creator account actually made it (req.creatorEmail
                // comes from requireAuthorizedCreator's verified ID token, never
                // a client-supplied value). $setOnInsert so it's never
                // overwritten by a later save under the same league — used only
                // by the Owner Admin Panel to show "Created by" (see
                // GET /api/admin/tournaments/search); never exposed publicly.
                $setOnInsert: { createdBy: req.creatorEmail || null }
            },
            { upsert: true }
        );
        // 🏆 on the public pages at once — the tournament gets its public
        // token with its first save, and the short caches are dropped.
        try { invalidateTournamentCaches(await ensureLeaguePublicToken(ownerUid, leagueKey)); } catch (e) { console.log('Tournament publish error:', e); }
        const matches = await getLeagueMatches(ownerUid, leagueKey);
        res.json({
            success: true,
            matches,
            // Non-empty only when this save tried to remove cricket the
            // saved match already had; the panel turns it into a visible
            // warning instead of letting it pass silently.
            protectedGroups: guard.lost.map(l => ({ group: l.key, hadBalls: l.was.balls, sentBalls: l.now.balls }))
        });
    } catch (err) {
        console.log('League save error:', err);
        res.status(500).json({ success: false, error: 'Could not save match' });
    }
});

// ▶ START AN UPCOMING MATCH — the moment a fixture becomes the match being
// scored, on whichever of the account's laptops presses ▶ Start. ONE
// conditional update (this owner, this tournament, this matchId, still
// upcoming) flips it, so two laptops pressing ▶ Start together cannot both
// start it: the second is told it has started. A locked fixture needs its
// key (its code, entered on the laptop starting it). The laptop that started
// it asking again (a retry after a lost answer) is told it started. Nothing
// else in the record changes here — the panel then saves the started match
// the usual way, under the same matchId.
app.post('/api/league/:name/match/:matchId/start', requireAuthorizedCreator, async (req, res) => {
    const leagueKey = leagueKeyFor(req.params.name);
    const ownerUid = ownerUidFrom(req);
    const matchId = String(req.params.matchId || '').slice(0, 100);
    const deviceId = String((req.body && req.body.deviceId) || '').slice(0, 64) || null;
    if (!leagueKey || !matchId) return res.status(400).json({ success: false, error: 'Tournament and match required' });
    if (!ownerUid) return res.status(401).json({ success: false, error: 'Login required (missing uid)' });
    await whenMongoReady();
    if (!matchRecordsCollection) return res.status(503).json({ success: false, retry: true, error: 'The match database is not available right now' });
    if (mergeLockResponse(res, ownerUid, leagueKey, matchId)) return;
    try {
        const rec = await matchRecordsCollection.findOne({ ownerUid, leagueKey, matchId }, { projection: { upcoming: 1, roomId: 1, locked: 1, startedBy: 1, startedAt: 1 } });
        if (!rec) return res.status(404).json({ success: false, code: 'NOT_FOUND', error: 'This match is not in this tournament any more' });
        // (that it has started is said before any key is asked for — a laptop
        // with an old list must not take a locked match's key for nothing)
        const startedHere = !!(deviceId && rec.startedBy && rec.startedBy.deviceId === deviceId);
        if (rec.upcoming !== true && !startedHere) return res.status(409).json({ success: false, code: 'ALREADY_STARTED', startedAt: rec.startedAt || null, error: 'This match has already been started on another laptop' });
        if (rec.locked && !matchLocksCollection) return res.status(503).json({ success: false, error: 'Match codes are not available right now — try again' });
        const lock = await matchLockForRecord(rec.roomId, matchId);
        if (lock && !lockTokenMatches(lock, req.get('x-match-key'))) {
            return res.status(423).json({ success: false, code: 'MATCH_LOCKED', error: 'This match is locked — enter its code to start it' });
        }
        if (rec.upcoming !== true) return res.json({ success: true, code: 'STARTED', startedAt: rec.startedAt || null, again: true });
        const startedAt = Date.now();
        if (publishFreeze.isFrozen()) await publishFreeze.holdRecord(await matchRecordsCollection.findOne({ ownerUid, leagueKey, matchId }), { ownerUid, leagueKey, matchId });
        const r = await matchRecordsCollection.updateOne(
            { ownerUid, leagueKey, matchId, upcoming: true },
            { $set: { upcoming: false, startedAt, startedBy: { deviceId, email: req.creatorEmail || null } } }
        );
        if (!r || !r.matchedCount) return res.status(409).json({ success: false, code: 'ALREADY_STARTED', error: 'This match has just been started on another laptop' });
        res.json({ success: true, code: 'STARTED', startedAt });
    } catch (err) {
        console.log('Match start error:', err);
        res.status(500).json({ success: false, error: 'Could not start the match — try again' });
    }
});

// Removes one match from a league.
app.delete('/api/league/:name/match/:matchId', requireAuthorizedCreator, async (req, res) => {
    const leagueKey = leagueKeyFor(req.params.name);
    const ownerUid = ownerUidFrom(req);
    if (!leagueKey) return res.status(400).json({ success: false, error: 'League name required' });
    if (!ownerUid) return res.status(401).json({ success: false, error: 'Login required (missing uid)' });
    if (!matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    if (mergeLockResponse(res, ownerUid, leagueKey, req.params.matchId)) return;
    try {
        const lock = await matchLockForRecord(null, req.params.matchId);
        if (lock && !lockTokenMatches(lock, req.get('x-match-key'))) {
            return res.status(423).json({ success: false, code: 'MATCH_LOCKED', error: 'This match is locked — only the laptop scoring it (with its code) can delete it' });
        }
        await matchRecordsCollection.deleteOne({ ownerUid, leagueKey, matchId: req.params.matchId });
        try {
            const lg = leaguesCollection && await leaguesCollection.findOne({ ownerUid, leagueKey }, { projection: { publicToken: 1 } });
            invalidateTournamentCaches(lg && lg.publicToken);
        } catch (e) { /* the short cache runs out by itself */ }
        const matches = await getLeagueMatches(ownerUid, leagueKey);
        res.json({ success: true, matches });
    } catch (err) {
        console.log('League delete error:', err);
        res.status(500).json({ success: false, error: 'Could not delete match' });
    }
});

// 🩹 NEW: deletes an ENTIRE tournament/league — the league doc itself
// (name, publicToken, sport, live pointer) plus every match saved under it.
// Nothing previously removed the league doc: deleting all of a tournament's
// matches one-by-one via the route above left an empty "ghost" tournament
// (0 matches, publicToken still set) behind forever, which is why deleted
// tournaments kept reappearing on the public Tournaments section.
app.delete('/api/league/:name', requireAuthorizedCreator, async (req, res) => {
    const leagueKey = leagueKeyFor(req.params.name);
    const ownerUid = ownerUidFrom(req);
    if (!leagueKey) return res.status(400).json({ success: false, error: 'League name required' });
    if (!ownerUid) return res.status(401).json({ success: false, error: 'Login required (missing uid)' });
    if (leagueKey === SINGLE_MATCHES_LEAGUE_KEY) return res.status(400).json({ success: false, error: 'Cannot delete the single-matches bucket' });
    if (!leaguesCollection || !matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    if (mergeLockResponse(res, ownerUid, leagueKey)) return;
    try {
        const gone = await leaguesCollection.findOne({ ownerUid, leagueKey }, { projection: { thumb: 1 } });
        await matchRecordsCollection.deleteMany({ ownerUid, leagueKey });
        await leaguesCollection.deleteOne({ ownerUid, leagueKey });
        publicTournamentsListCache = null; // don't serve the stale list for up to 8s
        if (gone && gone.thumb && gone.thumb.key) deleteThumbObject(gone.thumb.key); // its card picture, best effort
        res.json({ success: true });
    } catch (err) {
        console.log('League (tournament) delete error:', err);
        res.status(500).json({ success: false, error: 'Could not delete tournament' });
    }
});

// 🏁 Marks a tournament as finished/not-finished. "Completed" on the public
// Tournaments section previously just meant "has ≥1 saved match" — which
// made a tournament that's still ongoing (only 1 of many matches played so
// far) show as "Completed" the moment its first match was saved. Now
// "Completed" only ever comes from this explicit flag, set by the operator
// when the tournament is actually over (see status logic in
// /api/public/tournaments below).
app.post('/api/league/:name/complete', requireAuthorizedCreator, async (req, res) => {
    const leagueKey = leagueKeyFor(req.params.name);
    const ownerUid = ownerUidFrom(req);
    const completed = !!(req.body && req.body.completed);
    if (!leagueKey) return res.status(400).json({ success: false, error: 'League name required' });
    if (!ownerUid) return res.status(401).json({ success: false, error: 'Login required (missing uid)' });
    if (!leaguesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    if (mergeLockResponse(res, ownerUid, leagueKey)) return;
    try {
        await leaguesCollection.updateOne(
            { ownerUid, leagueKey },
            { $set: { completed, completedAt: completed ? Date.now() : null } }
        );
        publicTournamentsListCache = null; // reflect the change immediately, not after up to 8s
        res.json({ success: true, completed });
    } catch (err) {
        console.log('League complete-toggle error:', err);
        res.status(500).json({ success: false, error: 'Could not update tournament status' });
    }
});

// ================================================================
// 🌐 PUBLIC SCORECARD SYSTEM
// Read-only, token-based public access to tournament & standalone match
// data. Builds entirely on the existing `leagues` collection (tournaments
// and single matches are both already permanently stored there, upserted
// by permanent matchId — see /api/league/:name/match above) — no
// duplicate data store, no risk of drifting from the admin panel's source
// of truth.
//
// Security model: public viewers never see ownerUid or any other
// internal id. Tournaments are addressed by a random, permanent
// `publicToken` minted once (via /api/league/:name/public-link) and
// stored on the league doc. Standalone matches are addressed by the
// match's own permanent matchId (already a crypto-random UUID minted
// client-side in cricket-panel.html's ensureTournamentMatchId()) — no
// extra token needed there. Every /api/public/* route strips ownerUid
// before responding.
// ================================================================
function generatePublicToken() {
    return crypto.randomBytes(9).toString('base64url'); // ~12 chars, URL-safe
}

// 🏆 TOURNAMENT INFO — what the panel's Create / Edit Tournament form saves on
// the league doc: dates, venue, organiser, logo, default match format and
// the participating teams. Every field is checked and capped; anything else
// is dropped, so nothing unvetted ever reaches the public pages.
const TOURNAMENT_FORMATS = new Set(['T20', 'ODI', 'Test', 'Custom']);
function sanitizeTournamentInfo(raw) {
    const r = (raw && typeof raw === 'object') ? raw : {};
    const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
    const date = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '';
    const color = (v) => /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(v || '')) ? String(v) : '';
    const logo = (v, max) => {
        const s = String(v || '').trim();
        if (/^https:\/\/[^\s"'<>]+$/i.test(s) && s.length <= 600) return s;
        if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s) && s.length <= max) return s;
        return '';
    };
    const overs = Math.floor(Number(r.overs));
    const startDate = date(r.startDate);
    let endDate = date(r.endDate);
    if (startDate && endDate && endDate < startDate) endDate = startDate;
    const seen = new Set();
    const teams = (Array.isArray(r.teams) ? r.teams : []).map(t => ({
        name: str(t && t.name, 60), short: str(t && t.short, 8).toUpperCase(), color: color(t && t.color),
        teamId: str(t && t.teamId, 64) || null, logoUrl: logo(t && t.logoUrl, 40000)
    })).filter(t => t.name && !seen.has(t.name.toLowerCase()) && seen.add(t.name.toLowerCase())).slice(0, 40);
    return {
        shortName: str(r.shortName, 16), season: str(r.season, 24), startDate, endDate,
        venue: str(r.venue, 80), city: str(r.city, 60), organizer: str(r.organizer, 80),
        description: str(r.description, 500),
        format: TOURNAMENT_FORMATS.has(r.format) ? r.format : 'T20',
        overs: overs >= 1 && overs <= 100 ? overs : null,
        logoUrl: logo(r.logoUrl, 300000),
        color: color(r.color),
        teams
    };
}
// The bits a public LIST shows (no logo / description — kept light).
function tournamentInfoSummary(info) {
    if (!info) return null;
    return { shortName: info.shortName || '', season: info.season || '', startDate: info.startDate || '', endDate: info.endDate || '',
        venue: info.venue || '', city: info.city || '', format: info.format || '', overs: info.overs || null, teamCount: (info.teams || []).length };
}
// Every tournament gets its permanent public token the moment it exists (not
// only when someone presses "Copy Public Link"), so it shows on the
// Tournaments page straight away. Race-safe: only a doc still without a
// token is given one.
async function ensureLeaguePublicToken(ownerUid, leagueKey) {
    if (!leaguesCollection || !leagueKey || leagueKey === SINGLE_MATCHES_LEAGUE_KEY) return null;
    for (let i = 0; i < 3; i++) {
        const doc = await leaguesCollection.findOne({ ownerUid, leagueKey }, { projection: { publicToken: 1 } });
        if (!doc) return null;
        if (doc.publicToken) return doc.publicToken;
        const token = generatePublicToken();
        try {
            const r = await leaguesCollection.updateOne({ ownerUid, leagueKey, publicToken: null }, { $set: { publicToken: token } });
            if (r && r.matchedCount) return token;
        } catch (e) {
            if (!(e && e.code === 11000)) throw e; // a token clash: try another
        }
    }
    const again = await leaguesCollection.findOne({ ownerUid, leagueKey }, { projection: { publicToken: 1 } });
    return (again && again.publicToken) || null;
}
// A save / create shows on the Tournaments list and the tournament page at
// once instead of after the short caches run out.
function invalidateTournamentCaches(token) {
    publicTournamentsListCache = null;
    if (token) publicTournamentCache.delete(token);
}

// Real overs string ("12.4" = 12 overs + 4 balls) -> float overs, for NRR.
function oversToFloat(overs) {
    const parts = String(overs || '0.0').split('.');
    const o = parseInt(parts[0], 10) || 0;
    const b = parseInt(parts[1], 10) || 0;
    return o + (b / 6);
}
function fmtOversLike(o, b) { return `${o || 0}.${b || 0}`; }

// Standard cricket points table: 2 pts win, 1 pt tie, 0 loss/no-result.
// NRR = (runs scored / overs faced) - (runs conceded / overs bowled),
// summed across every match saved under this tournament so far.
// 📅 A fixture scheduled from the panel ("Schedule Upcoming Match") is a
// normal match record with upcoming:true until the panel starts it. It has
// no cricket in it yet, so it never counts as a played match.
function isUpcomingRecord(m) { return !!(m && m.upcoming === true); }
function playedMatches(matches) { return (matches || []).filter(m => !isUpcomingRecord(m)); }

function computePointsTable(matches) {
    matches = playedMatches(matches);
    const table = {}; // key: lowercased team name -> row
    const ensure = (name) => {
        // 🩹 FIX: collapse internal whitespace too (same class of bug as
        // playerKey()/leagueKeyFor() above) — "Chennai XI" and
        // "Chennai  XI" (double space) must be the SAME team row, not two.
        // score-tournament.html's computeFormGuide() mirrors this exact
        // key for its W/L/T form-guide dots — keep both in sync.
        const key = (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
        if (!key) return null;
        if (!table[key]) {
            table[key] = {
                team: (name || '').trim(), played: 0, won: 0, lost: 0, tied: 0, noResult: 0,
                points: 0, runsFor: 0, oversFor: 0, runsAgainst: 0, oversAgainst: 0
            };
        }
        return table[key];
    };
    matches.forEach(m => {
        const rowA = ensure(m.teamA && m.teamA.name);
        const rowB = ensure(m.teamB && m.teamB.name);
        if (!rowA || !rowB) return;
        const scoreA = m.scoreA || { runs: 0, overs: '0.0' };
        const scoreB = m.scoreB || { runs: 0, overs: '0.0' };

        rowA.played++; rowB.played++;
        rowA.runsFor += scoreA.runs || 0; rowA.oversFor += oversToFloat(scoreA.overs);
        rowA.runsAgainst += scoreB.runs || 0; rowA.oversAgainst += oversToFloat(scoreB.overs);
        rowB.runsFor += scoreB.runs || 0; rowB.oversFor += oversToFloat(scoreB.overs);
        rowB.runsAgainst += scoreA.runs || 0; rowB.oversAgainst += oversToFloat(scoreA.overs);

        if (m.winningTeam === 'A') { rowA.won++; rowA.points += 2; rowB.lost++; }
        else if (m.winningTeam === 'B') { rowB.won++; rowB.points += 2; rowA.lost++; }
        else if (m.winningTeam === 'TIE') { rowA.tied++; rowB.tied++; rowA.points += 1; rowB.points += 1; }
        else { rowA.noResult++; rowB.noResult++; } // still in progress / no result recorded
    });
    return Object.values(table).map(r => ({
        ...r,
        nrr: Number((((r.oversFor > 0 ? r.runsFor / r.oversFor : 0) - (r.oversAgainst > 0 ? r.runsAgainst / r.oversAgainst : 0))).toFixed(3))
    })).sort((a, b) => (b.points - a.points) || (b.nrr - a.nrr));
}

// Batting/bowling leaderboards aggregated from every saved match's
// battingCard/bowlingCard — the same full scorecards already persisted
// per match, just rolled up across the whole tournament.
function computeLeaderboards(matches) {
    matches = playedMatches(matches);
    const batters = {};
    const bowlers = {};
    matches.forEach(m => {
        ['A', 'B'].forEach(k => {
            (m.battingCard && m.battingCard[k] || []).forEach(b => {
                if (!b || !b.name) return;
                // 🩹 FIX: was its own inline `b.name.trim().toLowerCase()` — a
                // THIRD copy of the same name-key logic that playerKey()
                // already centralizes, and one that never got the
                // whitespace-collapse fix applied there. That divergence
                // meant tournament leaderboards could show "Karsh Kothari"
                // and "Karsh  Kothari" as two separate rows with split
                // stats, even though every other part of the system (balls,
                // clips) already treated them as one player. Calling the
                // shared playerKey() here instead — rather than patching
                // this copy too — means there's now exactly ONE place that
                // defines what a player name-key is, so this can't drift
                // out of sync again.
                const key = playerKey(b.name);
                if (!batters[key]) batters[key] = { name: b.name.trim(), innings: 0, runs: 0, balls: 0, fours: 0, sixes: 0, fifties: 0, hundreds: 0, highScore: 0, srRuns: 0 };
                const row = batters[key];
                row.innings++; row.runs += b.runs || 0;
                // 📷 A scorecard imported from photos can leave balls faced
                // unknown (null): that innings stays out of the strike rate
                // instead of counting as runs off zero balls.
                if (typeof b.balls === 'number' && isFinite(b.balls)) { row.balls += b.balls; row.srRuns += b.runs || 0; }
                row.fours += b.fours || 0; row.sixes += b.sixes || 0;
                if ((b.runs || 0) > row.highScore) row.highScore = b.runs || 0;
                if ((b.runs || 0) >= 100) row.hundreds++;
                else if ((b.runs || 0) >= 50) row.fifties++;
            });
            (m.bowlingCard && m.bowlingCard[k] || []).forEach(b => {
                if (!b || !b.name) return;
                const key = playerKey(b.name); // 🩹 same fix as batters above — see comment there
                if (!bowlers[key]) bowlers[key] = { name: b.name.trim(), innings: 0, overs: 0, runs: 0, wickets: 0, bestFigures: '0/0' };
                const row = bowlers[key];
                row.innings++; row.overs += oversToFloat(fmtOversLike(b.overs, b.balls)); row.runs += b.runs || 0; row.wickets += b.wickets || 0;
                const [bw, br] = row.bestFigures.split('/').map(Number);
                if ((b.wickets || 0) > bw || ((b.wickets || 0) === bw && (b.runs || 0) < br)) row.bestFigures = `${b.wickets || 0}/${b.runs || 0}`;
            });
        });
    });
    const topRuns = Object.values(batters).map(({ srRuns, ...r }) => ({ ...r, average: r.innings ? (r.runs / r.innings).toFixed(2) : '0.00', strikeRate: r.balls ? ((srRuns / r.balls) * 100).toFixed(2) : '0.00' }))
        .sort((a, b) => b.runs - a.runs).slice(0, 15);
    const topWickets = Object.values(bowlers).map(r => ({ ...r, overs: Number(r.overs.toFixed(1)), economy: r.overs ? (r.runs / r.overs).toFixed(2) : '0.00' }))
        .sort((a, b) => (b.wickets - a.wickets) || (a.runs - b.runs)).slice(0, 15);
    return { topRuns, topWickets };
}

// ================================================================
// 🔗 PLAYER IDENTITY FOR CLIPS & STATS
// The codebase already has a de-facto global player key: computeLeaderboards
// above keys every batter/bowler by `name.trim().toLowerCase()` so the same
// player rolls up correctly across every match saved under a tournament.
// We reuse that exact convention (rather than inventing a separate players
// collection/ID) so a player is automatically the same identity in clips,
// match stats, tournament stats and career stats — and requires no schema
// migration of anything already saved.
// ================================================================
function playerKey(name) {
    // 🩹 FIX: collapse internal whitespace too, not just leading/trailing.
    // Before this, "Karsh Kothari" and "Karsh  Kothari" (double space —
    // e.g. from a phone keyboard's autocorrect, or copy-paste from a
    // printed team sheet) normalized to two DIFFERENT nameKeys, which
    // silently fragmented that player into two separate identities
    // (separate stats, separate clips) despite being the exact scenario
    // duplicate-protection is supposed to catch.
    return String(personName(name) || '').trim().toLowerCase().replace(/\s+/g, ' ') || null;
}

// 🛡️ Defense-in-depth: some client somewhere (past or future) might send
// a whole {name, runs, balls,...} object instead of a plain name string
// for striker/bowler/nonStriker/fielder — that's exactly what silently
// turned every strikerKey/bowlerKey into the literal text "[object
// Object]" for every ball ever logged, until the panel-side fix. Every
// place that turns one of these fields into a name/key now goes through
// this first, so a stray object never breaks linking again.
function personName(x) {
    if (!x) return null;
    if (typeof x === 'string') return x.trim() || null;
    if (typeof x === 'object' && typeof x.name === 'string') return x.name.trim() || null;
    return null; // don't stringify unknown shapes into "[object Object]"
}

// ================================================================
// 🌟 GLOBAL PLAYER PROFILES (playerId) — see playersCollection comment in
// connectMongo. Every ball/clip is still keyed by nameKey (playerKey(name))
// for backward compatibility with every existing query in this file; a
// playerId doc is a thin, mergeable layer ON TOP that groups one or more
// nameKeys under one permanent identity, so a scorer's typo/variant on a
// second device doesn't fragment a player's stats.
// ================================================================

// Find-or-create the playerId for (ownerUid, name). Memoized in-process
// since this gets called on every single ball logged — avoids a Mongo
// round-trip for the common case of the same four names repeating over and
// over within one match.
const playerIdCache = new Map(); // `${ownerUid}::${nameKey}` -> playerId
// 🩹 After two player profiles are merged, every cached name -> id entry that
// still points at the merged-away id must follow the merge. Before this the
// cache kept handing out the dead id until the server restarted, so a player
// typed/added after a merge could silently fork back onto the old identity.
function repointPlayerIdCache(fromPlayerId, intoPlayerId) {
    if (!fromPlayerId || !intoPlayerId) return;
    for (const [k, v] of playerIdCache) if (v === fromPlayerId) playerIdCache.set(k, intoPlayerId);
}
// Names whose owning profile changed (a tournament merge's player changes
// undone) — the next lookup reads the profile again.
function forgetPlayerIdCache(ownerUid, nameKeys) {
    if (!ownerUid || !Array.isArray(nameKeys)) return;
    nameKeys.forEach(k => playerIdCache.delete(`${ownerUid}::${k}`));
}
// Follows mergedInto links (max 5 hops) so a squad that still remembers an id
// that was later merged resolves to the surviving profile.
// A profile that Player Merge & Management removed has no doc any more — its
// forwarding record (playerTombstones) says which master it went into, so a
// laptop still holding the old id never brings the duplicate back.
async function canonicalPlayerId(ownerUid, playerId) {
    if (!playersCollection || !ownerUid || !playerId) return playerId;
    let id = playerId;
    for (let i = 0; i < 5; i++) {
        const doc = await playersCollection.findOne({ playerId: id, ownerUid }, { projection: { mergedInto: 1 } });
        let next = doc ? doc.mergedInto : null;
        if (!doc && playerTombstonesCollection) {
            const t = await playerTombstonesCollection.findOne({ ownerUid, playerId: id });
            next = t ? t.mergedInto : null;
        }
        if (!next || next === id) return id;
        id = next;
    }
    return id;
}
async function resolvePlayerId(ownerUid, name) {
    const nameKey = playerKey(name);
    if (!nameKey || !ownerUid || !playersCollection) return null;
    const cacheKey = `${ownerUid}::${nameKey}`;
    if (playerIdCache.has(cacheKey)) return playerIdCache.get(cacheKey);
    try {
        const existing = await playersCollection.findOne({ ownerUid, nameKeys: nameKey });
        if (existing) {
            playerIdCache.set(cacheKey, existing.playerId);
            return existing.playerId;
        }
        const playerId = crypto.randomBytes(6).toString('hex'); // 12-char id
        await playersCollection.insertOne({
            playerId, ownerUid, nameKeys: [nameKey],
            displayName: personName(name) || String(name).trim(),
            createdAt: Date.now(), updatedAt: Date.now()
        });
        playerIdCache.set(cacheKey, playerId);
        return playerId;
    } catch (err) {
        // Unique-index race: two balls for a brand-new player logged at
        // nearly the same instant can both miss the findOne above and both
        // try to insert — the loser just re-looks-up instead of erroring.
        if (err && err.code === 11000) {
            const existing = await playersCollection.findOne({ ownerUid, nameKeys: nameKey });
            if (existing) { playerIdCache.set(cacheKey, existing.playerId); return existing.playerId; }
        }
        console.log('resolvePlayerId error:', err);
        return null;
    }
}

// 🌟 Same job as resolvePlayerId() above, but for callers that already
// know the player's identity from a client-side roster (see cricket-panel
// TEAM SQUADS) instead of having to guess it from a name string. Upserts
// the SAME playersCollection doc under the client's own ID rather than
// generating a new hex one, so two players who happen to share a name
// (even on different teams) never collide into a single profile — the
// exact failure mode name-only resolution can't avoid. Falls back to the
// normal name-based resolvePlayerId() when no explicit ID is given, so
// every caller/client that doesn't send one behaves exactly as before.
async function resolvePlayerIdExplicit(ownerUid, explicitId, name){
  if(!explicitId) return resolvePlayerId(ownerUid, name);
  if(!ownerUid || !playersCollection) return explicitId;
  const nameKey = playerKey(name);
  // 🩹 An id that was merged into another profile must not be upserted back to
  // life (that re-attached the name to the dead profile and split the player
  // in two again) — use the surviving profile instead.
  try{ explicitId = await canonicalPlayerId(ownerUid, explicitId); }catch(e){}
  try{
    await playersCollection.updateOne(
      { playerId: explicitId, ownerUid },
      {
        $setOnInsert: { playerId: explicitId, ownerUid, createdAt: Date.now(), displayName: personName(name) || String(name || '').trim() },
        $set: { updatedAt: Date.now() },
        ...(nameKey ? { $addToSet: { nameKeys: nameKey } } : {})
      },
      { upsert: true }
    );
  }catch(err){
    console.log('resolvePlayerIdExplicit error:', err);
  }
  return explicitId;
}

// 🏏 BATTING HAND — right- or left-handed is the player's own, permanent
// preference: it lives on their profile (players.batHand, 'L' | 'R'), keyed
// by playerId — never on a team or a match — so the same player comes up
// with the same hand in every team and every later match. A profile that
// has never been told stays without the field (the panel shows right-hand
// until the scorer picks one).
function normalizeBatHand(h) { return h === 'L' || h === 'R' ? h : null; }
// { asked id -> 'L' | 'R' } for the players of one owner that have a hand
// set; an id that was merged into another profile reads the surviving one.
async function batHandsFor(ownerUid, ids) {
    const out = {};
    const asked = [...new Set((ids || []).filter(x => typeof x === 'string' && x))];
    if (!playersCollection || !ownerUid || !asked.length) return out;
    const at = new Map(asked.map(id => [id, id])); // asked id -> profile looked at (follows merges)
    for (let hop = 0; hop < 5 && at.size; hop++) {
        const docs = await playersCollection.find({ ownerUid, playerId: { $in: [...new Set(at.values())] } },
            { projection: { playerId: 1, batHand: 1, mergedInto: 1 } }).toArray();
        const byId = new Map(docs.map(d => [d.playerId, d]));
        // (a profile a merge removed: its forwarding record)
        const missing = [...new Set(at.values())].filter(x => !byId.has(x));
        if (missing.length && playerTombstonesCollection) {
            (await playerTombstonesCollection.find({ ownerUid, playerId: { $in: missing } }).toArray()).forEach(t => byId.set(t.playerId, { playerId: t.playerId, mergedInto: t.mergedInto }));
        }
        for (const [id, cur] of [...at]) {
            const d = byId.get(cur);
            if (d && d.mergedInto && d.mergedInto !== cur) { at.set(id, d.mergedInto); continue; }
            const h = d && normalizeBatHand(d.batHand);
            if (h) out[id] = h;
            at.delete(id);
        }
    }
    return out;
}
// Stores a player's hand on their profile. A player with an id the panel
// made (added offline) gets their profile under that same id; a name with no
// id goes through the usual find-or-create. Returns the profile's playerId,
// or null when it could not be stored (never another account's profile).
async function setPlayerBatHand(ownerUid, id, name, hand) {
    hand = normalizeBatHand(hand);
    if (!playersCollection || !ownerUid || !hand) return null;
    let playerId = typeof id === 'string' && id.trim() ? id.trim().slice(0, 64) : null;
    playerId = playerId ? await canonicalPlayerId(ownerUid, playerId) : await resolvePlayerId(ownerUid, name);
    if (!playerId) return null;
    const now = Date.now();
    const set = { $set: { batHand: hand, batHandAt: now, updatedAt: now } };
    let r = await playersCollection.updateOne({ ownerUid, playerId }, set);
    if (!r.matchedCount && String(name || '').trim()) {
        // (an id that is another account's player is left alone)
        if (await playersCollection.findOne({ playerId }, { projection: { _id: 1 } })) return null;
        await resolvePlayerIdExplicit(ownerUid, playerId, name);
        r = await playersCollection.updateOne({ ownerUid, playerId }, set);
    }
    return r.matchedCount ? playerId : null;
}

// 🎯 BOWLER PROFILE — arm, type (fast … left-arm wrist spin, or the scorer's
// own) and variations are the player's own, permanent profile, exactly like
// the batting hand: it lives on their profile (players.bowling), keyed by
// playerId — never on a team or a match — so a bowler set up once comes up
// the same in every later match and tournament. Only known values are
// stored (pitch-map.js cleanProfile); a profile cleared by the scorer is
// stored as null (told: nothing), a profile never set has no field.
// Spelling corrections and merges: an id that was merged into another
// profile reads and writes the surviving one, and when the surviving one
// was never told, a profile left on a duplicate that was merged into it
// (whose document a merge keeps) is read in its place.
function cleanBowlingProfile(p) {
    try { return PitchMap.cleanProfile(p); } catch (e) { return null; }
}
// [{ id?, name? }] → in the same order: { playerId, profile } (null, null when
// unknown). Read-only: never creates a profile. An id is looked up by id only
// (following merges) — two players sharing a name never borrow each other's
// profile; a name with no id reads the profile that name resolves to.
async function bowlingProfilesFor(ownerUid, list) {
    const rows = (list || []).map(p => ({ id: p && p.id ? String(p.id) : null, key: p && !p.id ? playerKey(p.name) : null, doc: null }));
    if (!playersCollection || !ownerUid || !rows.length) return rows.map(() => ({ playerId: null, profile: null }));
    const proj = { projection: { playerId: 1, bowling: 1, mergedInto: 1 } };
    const at = new Map(rows.filter(r => r.id).map(r => [r.id, r.id])); // asked id -> profile looked at (follows merges)
    const found = new Map();
    for (let hop = 0; hop < 5 && at.size; hop++) {
        const want = [...new Set(at.values())];
        const byId = new Map((await playersCollection.find({ ownerUid, playerId: { $in: want } }, proj).toArray()).map(d => [d.playerId, d]));
        const missing = want.filter(x => !byId.has(x));
        if (missing.length && playerTombstonesCollection) {
            (await playerTombstonesCollection.find({ ownerUid, playerId: { $in: missing } }).toArray()).forEach(t => byId.set(t.playerId, { playerId: t.playerId, mergedInto: t.mergedInto, gone: true }));
        }
        for (const [id, cur] of [...at]) {
            const d = byId.get(cur);
            if (d && d.mergedInto && d.mergedInto !== cur) { at.set(id, d.mergedInto); continue; }
            if (d && !d.gone) found.set(id, d);
            at.delete(id);
        }
    }
    const keys = [...new Set(rows.filter(r => r.key).map(r => r.key))];
    const byKey = new Map();
    if (keys.length) {
        (await playersCollection.find({ ownerUid, nameKeys: { $in: keys } }, { projection: { playerId: 1, bowling: 1, nameKeys: 1 } }).toArray())
            .forEach(d => (d.nameKeys || []).forEach(k => { if (keys.includes(k) && !byKey.has(k)) byKey.set(k, d); }));
    }
    rows.forEach(r => { r.doc = r.id ? (found.get(r.id) || null) : (byKey.get(r.key) || null); });
    // never told on the surviving profile: one left on a duplicate merged into it
    const untold = [...new Set(rows.filter(r => r.doc && r.doc.bowling === undefined).map(r => r.doc.playerId))];
    const fromMerged = new Map();
    if (untold.length) {
        (await playersCollection.find({ ownerUid, mergedInto: { $in: untold }, bowling: { $type: 'object' } }, { projection: { mergedInto: 1, bowling: 1, bowlingAt: 1 } }).toArray())
            .sort((a, b) => (Number(b.bowlingAt) || 0) - (Number(a.bowlingAt) || 0))
            .forEach(d => { if (!fromMerged.has(d.mergedInto)) fromMerged.set(d.mergedInto, d.bowling); });
    }
    return rows.map(r => {
        if (!r.doc) return { playerId: null, profile: null };
        const own = r.doc.bowling === undefined ? fromMerged.get(r.doc.playerId) : r.doc.bowling;
        return { playerId: r.doc.playerId, profile: cleanBowlingProfile(own) };
    });
}
// Stores a bowler's profile (or clears it: profile null) — the same rules as
// setPlayerBatHand: an id the panel made (added offline) gets its profile
// under that same id, a name with no id goes through the usual find-or-
// create, an id that is another account's player is left alone. Returns the
// profile's playerId, or null when it could not be stored.
async function setPlayerBowling(ownerUid, id, name, profile) {
    if (!playersCollection || !ownerUid) return null;
    let playerId = typeof id === 'string' && id.trim() ? id.trim().slice(0, 64) : null;
    playerId = playerId ? await canonicalPlayerId(ownerUid, playerId) : await resolvePlayerId(ownerUid, name);
    if (!playerId) return null;
    const now = Date.now();
    const set = { $set: { bowling: cleanBowlingProfile(profile), bowlingAt: now, updatedAt: now } };
    let r = await playersCollection.updateOne({ ownerUid, playerId }, set);
    if (!r.matchedCount && String(name || '').trim()) {
        if (await playersCollection.findOne({ playerId }, { projection: { _id: 1 } })) return null;
        await resolvePlayerIdExplicit(ownerUid, playerId, name);
        r = await playersCollection.updateOne({ ownerUid, playerId }, set);
    }
    return r.matchedCount ? playerId : null;
}


// queries can match on "any of this player's known spellings" instead of
// just one. Returns [] if the playerId doesn't exist (caller should treat
// that as "no results" rather than falling back to raw playerId as a key).
async function nameKeysForPlayerId(playerId) {
    if (!playersCollection || !playerId) return [];
    try {
        let doc = await playersCollection.findOne({ playerId }, { projection: { nameKeys: 1 } });
        // an id Player Merge & Management removed: its master's spellings
        if (!doc && playerTombstonesCollection) {
            const t = await playerTombstonesCollection.findOne({ playerId });
            if (t) doc = await playersCollection.findOne({ ownerUid: t.ownerUid, playerId: await canonicalPlayerId(t.ownerUid, t.mergedInto) }, { projection: { nameKeys: 1 } });
        }
        return ((doc && doc.nameKeys) || []).filter(k => !String(k).startsWith('#'));
    } catch (err) {
        console.log('nameKeysForPlayerId error:', err);
        return [];
    }
}

// Resolves which owner a matchId belongs to, without requiring the caller
// to already know it. Fast path: the client can pass `uid` directly (same
// trust level as ownerUidFrom() above — see the comment on that function).
// Fallback: search leaguesCollection for whichever league (tournament OR
// the reserved __single_matches__ league) has this matchId saved — this
// works with ZERO client changes since every match is already saved there
// by matchId. Used to stamp clips/balls with an ownerUid so a player's
// clips/stats can be queried across their whole account ("career"), not
// just within one match.
const ownerUidByMatchCache = new Map(); // small in-memory memo; matchId -> ownerUid
async function resolveOwnerUidForMatch(matchId, hintUid) {
    if (hintUid) { ownerUidByMatchCache.set(matchId, hintUid); return hintUid; }
    if (ownerUidByMatchCache.has(matchId)) return ownerUidByMatchCache.get(matchId);
    if (!matchRecordsCollection) return null;
    try {
        const doc = await matchRecordsCollection.findOne(
            { matchId },
            { projection: { ownerUid: 1 } }
        );
        const uid = (doc && doc.ownerUid) || null;
        if (uid) ownerUidByMatchCache.set(matchId, uid);
        return uid;
    } catch (err) {
        console.log('resolveOwnerUidForMatch error:', err);
        return null;
    }
}

// Looks up the canonical ball (written by the `logBall` socket handler,
// the permanent source of truth) that a requested clip's window is centred
// on, so the clip can be linked to real player identities/dismissal data
// instead of trusting only whatever the panel happened to send as ballMeta.
//
// 🔒 It must be the SAME delivery, not just one at the same over.ball:
//   - a clip that carries its deliveryId is matched by the ball's ballUid
//     (the panel mints one id per delivery for both) — exact, always;
//   - otherwise (older panels / clips) over.ball alone is ambiguous — a
//     Wide or No Ball shares its over.ball with the ball before it, so a
//     wicket clip on 12.5 used to be linked to a Wide bowled to the NEW
//     batsman straight afterwards and take his name. The candidate must
//     also agree with the clip's own striker, and a WICKET clip must land
//     on a delivery that has a dismissal (ClipAttribution.sameDelivery).
// No consistent match → null, and the clip keeps the identity captured
// at the delivery (its own ballMeta) instead of borrowing a neighbour's.
//   - a clip that names its delivery is linked to THAT row or to none: if
//     the row is not stored yet (still in the panel's outbox), no other
//     delivery at the same over.ball stands in for it;
//   - without a deliveryId the slot must hold exactly ONE delivery the
//     clip fits (ClipAttribution.legacyDeliveryForClip) — two that fit
//     (a wicket at 19.5, then a Wide + Run Out also at 19.5) is no answer.
async function findCanonicalBall(matchId, ballMeta, eventType) {
    if (!ballsCollection || !ballMeta) return null;
    try {
        if (ballMeta.deliveryId) {
            return await ballsCollection.findOne({ matchId, ballUid: String(ballMeta.deliveryId) });
        }
        const query = { matchId };
        if (ballMeta.innings !== undefined && ballMeta.innings !== null) query.innings = ballMeta.innings;
        if (ballMeta.over !== undefined && ballMeta.over !== null) query.over = ballMeta.over;
        if (ballMeta.ballInOver !== undefined && ballMeta.ballInOver !== null) query.ballInOver = ballMeta.ballInOver;
        if (query.over === undefined || query.ballInOver === undefined) return null; // nothing specific enough to match on
        const candidates = await ballsCollection.find(query).sort({ timestamp: -1 }).limit(10).toArray();
        const et = String(eventType || '').toUpperCase();
        return ClipAttribution.legacyDeliveryForClip({
            innings: ballMeta.innings, over: ballMeta.over, ballInOver: ballMeta.ballInOver, eventType: et,
            striker: personName(ballMeta.striker), strikerId: ballMeta.strikerId,
            dismissedPlayer: personName(ballMeta.dismissedPlayer || (ballMeta.dismissal && ballMeta.dismissal.batter)) || null
        }, candidates.filter(b => b.kind !== 'PEN'));
    } catch (err) {
        console.log('findCanonicalBall error:', err);
        return null;
    }
}

// Mint (or fetch, if already minted) a tournament's permanent public
// token. Idempotent — calling it again for the same tournament always
// returns the same token, so a link the operator already shared never
// breaks.
app.post('/api/league/:name/public-link', requireAuthorizedCreator, async (req, res) => {
    const leagueKey = leagueKeyFor(req.params.name);
    const ownerUid = ownerUidFrom(req);
    if (!leagueKey) return res.status(400).json({ success: false, error: 'League name required' });
    if (!ownerUid) return res.status(401).json({ success: false, error: 'Login required (missing uid)' });
    if (leagueKey === SINGLE_MATCHES_LEAGUE_KEY) return res.status(400).json({ success: false, error: 'Single matches get their own link per match, not a collection link' });
    if (!leaguesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const existing = await leaguesCollection.findOne({ ownerUid, leagueKey });
        if (existing && existing.publicToken) {
            return res.json({ success: true, token: existing.publicToken, url: `/score/tournament/${existing.publicToken}` });
        }
        const token = generatePublicToken();
        await leaguesCollection.updateOne(
            { ownerUid, leagueKey },
            { $set: { ownerUid, leagueKey, displayName: (req.params.name || '').trim(), publicToken: token, updatedAt: Date.now() }, $setOnInsert: { matches: [] } },
            { upsert: true }
        );
        res.json({ success: true, token, url: `/score/tournament/${token}` });
    } catch (err) {
        console.log('Public link creation error:', err);
        res.status(500).json({ success: false, error: 'Could not create public link' });
    }
});

// "Which match is currently live" pointer for a tournament's public
// portal — the panel calls this when a tournament match starts/stops
// being scored. Deliberately separate from the /match save route: this
// never touches the permanent matches[] array, so it can never corrupt
// or overwrite saved match data even if it fails or races.
app.post('/api/league/:name/live-status', requireAuthorizedCreator, async (req, res) => {
    let leagueKey = leagueKeyFor(req.params.name);
    const ownerUid = ownerUidFrom(req);
    if (!leagueKey) return res.status(400).json({ success: false, error: 'League name required' });
    if (!ownerUid) return res.status(401).json({ success: false, error: 'Login required (missing uid)' });
    if (!leaguesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const { roomId, matchId, active } = req.body || {};
    if (mergeLockResponse(res, ownerUid, leagueKey, matchId || '')) return;
    try {
        const lock = await matchLockForRecord(roomId, matchId);
        if (lock && !lockTokenMatches(lock, req.get('x-match-key'))) return res.status(423).json({ success: false, code: 'MATCH_LOCKED' });
        // 🔀 A laptop still on a tournament that was merged away keeps
        // pinging under the old name — the match now lives in the
        // destination, so its "Live now" pointer goes there (instead of
        // re-creating the deleted tournament as an empty shell).
        const mergedHome = (tournamentMerge && matchId) ? await tournamentMerge.redirectLeagueKey(ownerUid, leagueKey, matchId) : null;
        if (mergedHome) leagueKey = mergedHome;
        // 🧊 the "Live now" pointers the public last saw, kept while the owner's freeze is on
        await publishFreeze.holdLeague(leaguesCollection, ownerUid, leagueKey);
        // 🩹 liveMatches is an ARRAY, not a single field — the same
        // tournament can have MULTIPLE matches being scored at once, each
        // on its own device/room (Laptop 1 → Match A, Laptop 2 → Match B,
        // same tournament, same account). The old singular liveRoomId/
        // liveMatchId meant a second match starting silently kicked the
        // first match's viewers off the public portal's "Live Now" card.
        // liveRoomId/liveMatchId are still kept, mirroring whichever match
        // most recently pinged, purely so any older frontend reading only
        // those singular fields keeps working exactly as before.
        if (active === false) {
            if (matchId) {
                await leaguesCollection.updateOne({ ownerUid, leagueKey }, { $pull: { liveMatches: { matchId } } });
            }
            const doc = await leaguesCollection.findOne({ ownerUid, leagueKey }, { projection: { liveMatches: 1 } });
            const remaining = (doc && doc.liveMatches) || [];
            const mostRecent = remaining[remaining.length - 1] || null;
            await leaguesCollection.updateOne(
                { ownerUid, leagueKey },
                { $set: { liveRoomId: mostRecent ? mostRecent.roomId : null, liveMatchId: mostRecent ? mostRecent.matchId : null, updatedAt: Date.now() } },
                { upsert: true }
            );
        } else {
            // Drop any existing entry for this matchId first so a re-ping
            // (every ball, debounced) never creates duplicate array entries.
            await leaguesCollection.updateOne({ ownerUid, leagueKey }, { $pull: { liveMatches: { matchId } } });
            await leaguesCollection.updateOne(
                { ownerUid, leagueKey },
                {
                    $push: { liveMatches: { roomId: roomId || null, matchId: matchId || null, startedAt: Date.now() } },
                    $set: { liveRoomId: roomId || null, liveMatchId: matchId || null, updatedAt: Date.now() }
                },
                { upsert: true }
            );
        }
        res.json({ success: true });
    } catch (err) {
        console.log('Live-status update error:', err);
        res.status(500).json({ success: false });
    }
});

// ---- PUBLIC, READ-ONLY endpoints — no uid/auth, the token itself is the
// access control, and ownerUid is never included in any response. -------

// 🔒 A saved match record as the public may see it. The stored document also
// carries the account that owns it (ownerUid — which the panel routes accept
// as who is asking) and, for a match imported from photos, the importer's
// email; neither belongs on a public scorecard. Everything the scorecard
// pages read (teams, cards, innings, result, roomId, …) is left exactly as
// stored. Returns a copy; the stored record is never touched.
function publicMatchRecord(m) {
    if (!m || typeof m !== 'object') return m;
    const out = { ...m };
    delete out.ownerUid;
    delete out._id;
    if (out.importSource && typeof out.importSource === 'object') {
        out.importSource = { ...out.importSource };
        delete out.importSource.importedBy;
    }
    return out;
}

// 🚀 Tiny in-memory TTL cache for the public tournament portal — this is
// the one endpoint every one of a tournament's viewers polls repeatedly
// (potentially thousands at once, see the 5,000-concurrent-viewer target),
// and it does real work every call: pulling every saved match for the
// league AND recomputing the points table + leaderboards from scratch. A
// short TTL means a live tournament still updates within a few seconds of
// a new ball, but a burst of simultaneous requests only recomputes once
// instead of once per viewer. Deliberately process-memory (not Redis) to
// avoid a new infra dependency for a single-process win; safe to swap for
// Redis later if this ever runs across multiple server instances.
const PUBLIC_CACHE_TTL_MS = 4000;
const publicTournamentCache = new Map(); // token -> { expiresAt, payload }
function getCached(cache, key) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.payload;
    return null;
}
function setCached(cache, key, payload, ttlMs) {
    cache.set(key, { payload, expiresAt: Date.now() + ttlMs });
}

// Full tournament portal payload: sanitized match list + live pointer +
// points table + leaderboards, all computed fresh from matchRecords (one
// doc per match — see the big comment above matchRecordsCollection's
// assignment) instead of a legacy matches[] array on the league doc.
app.get('/api/public/tournament/:token', async (req, res) => {
    if (!leaguesCollection || !matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const doc = await leaguesCollection.findOne({ publicToken: req.params.token });
        if (!doc) {
            const moved = await mergedTournamentRedirect(req, req.params.token);
            return res.status(404).json(moved ? { success: false, error: 'Tournament not found', movedTo: moved.token } : { success: false, error: 'Tournament not found' });
        }

        // 🔒 PRIVACY: chhayajeeth@gmail.com's tournaments are private. Even
        // with a valid/guessed token, nobody but a verified chhayajeeth
        // request gets the data — respond exactly like an unknown token so
        // existence can't be inferred either.
        if (await isPrivateLeagueDoc(doc)) {
            const requesterEmail = await verifiedRequesterEmail(req);
            if (!isPrivateCreatorEmail(requesterEmail)) {
                return res.status(404).json({ success: false, error: 'Tournament not found' });
            }
        }

        backfillThumbPalette(doc);
        const cached = getCached(publicTournamentCache, req.params.token);
        if (cached) return res.json(cached);
        const payload = await buildPublicTournamentPayload(doc);
        setCached(publicTournamentCache, req.params.token, payload, PUBLIC_CACHE_TTL_MS);
        res.json(payload);
    } catch (err) {
        console.log('Public tournament fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load tournament' });
    }
});

// The tournament portal's data for one tournament doc (its matches, live
// pointer, points table, leaderboards, picture) — the one place it is put
// together: GET /api/public/tournament/:token above, and a client's branded
// tournament page (client-scorecards.js), which reads the very same data.
async function buildPublicTournamentPayload(doc) {
    // 🧊 While the owner's freeze is on: the matches and "Live now" pointers
    // as the public last saw them (see publish-freeze.js).
    const frozen = publishFreeze.isFrozen();
    if (frozen) doc = publishFreeze.publishedLeague(doc);
    const matches = publishFreeze.publishedRecords(await getLeagueMatches(doc.ownerUid, doc.leagueKey));

    // 🩹 FIX: a "Live Now" pointer can go stale not just when a match
    // finishes under ITS OWN tournament (already handled client-side
    // via liveRoomAlreadyFinished) but also when the operator started
    // scoring it under the WRONG tournament by mistake — the live
    // ping landed on THIS tournament's doc, but the match was
    // ultimately SAVED (and is genuinely finished) under a completely
    // different leagueKey. The old check only ever looked at this
    // tournament's own `matches` array, so it could never see a
    // completion that happened elsewhere, and a finished match from
    // another tournament kept showing as live here forever. matchId
    // is globally unique (same source of truth used everywhere else —
    // see findCanonicalBall etc.), so check completion across ALL
    // leagues, not just this one, and self-heal the stored pointer
    // once we find a stale entry.
    const rawLiveMatches = doc.liveMatches || [];
    let liveMatches = rawLiveMatches;
    if (rawLiveMatches.length) {
        const matchIds = rawLiveMatches.map(m => m.matchId).filter(Boolean);
        const roomIds = rawLiveMatches.map(m => m.roomId).filter(Boolean);
        const orClauses = [];
        if (matchIds.length) orClauses.push({ matchId: { $in: matchIds } });
        if (roomIds.length) orClauses.push({ roomId: { $in: roomIds } });
        let finishedElsewhere = orClauses.length
            ? await matchRecordsCollection.find(
                { $or: orClauses, winningTeam: { $exists: true, $ne: null } },
                { projection: frozen ? undefined : { matchId: 1, roomId: 1 } }
            ).toArray()
            : [];
        // (frozen: only what had finished in what the public last saw)
        if (frozen) finishedElsewhere = publishFreeze.publishedRecords(finishedElsewhere).filter(m => m && m.winningTeam);
        const finishedMatchIds = new Set(finishedElsewhere.map(m => m.matchId).filter(Boolean));
        const finishedRoomIds = new Set(finishedElsewhere.map(m => m.roomId).filter(Boolean));
        liveMatches = rawLiveMatches.filter(m =>
            !(m.matchId && finishedMatchIds.has(m.matchId)) && !(m.roomId && finishedRoomIds.has(m.roomId))
        );
        if (liveMatches.length !== rawLiveMatches.length && frozen) {
            // frozen: the kept pointers are not written back (the self-heal
            // below runs again once the freeze is off)
            const mostRecent = liveMatches[liveMatches.length - 1] || null;
            doc = { ...doc, liveRoomId: mostRecent ? mostRecent.roomId : null, liveMatchId: mostRecent ? mostRecent.matchId : null };
        } else if (liveMatches.length !== rawLiveMatches.length) {
            const mostRecent = liveMatches[liveMatches.length - 1] || null;
            await leaguesCollection.updateOne(
                { _id: doc._id },
                { $set: { liveMatches, liveRoomId: mostRecent ? mostRecent.roomId : null, liveMatchId: mostRecent ? mostRecent.matchId : null } }
            );
            doc.liveRoomId = mostRecent ? mostRecent.roomId : null;
            doc.liveMatchId = mostRecent ? mostRecent.matchId : null;
        }
    }

    return {
        success: true,
        displayName: doc.displayName || '',
        info: doc.info ? { ...doc.info, teams: (doc.info.teams || []).map(t => ({ name: t.name, short: t.short, color: t.color, logoUrl: t.logoUrl })) } : null,
        matches: matches.map(publicMatchRecord),
        // roomId/matchId: most-recently-active match, for older
        // frontends. matches: every match currently live under this
        // tournament at once (see the live-status route comment above).
        live: { roomId: doc.liveRoomId || null, matchId: doc.liveMatchId || null, matches: liveMatches },
        pointsTable: computePointsTable(matches),
        leaderboards: computeLeaderboards(matches),
        // the page dresses itself in its picture (or its own colours)
        sport: normalizeSport(doc.sport, doc.displayName || doc.leagueKey),
        thumb: publicThumb(doc.thumb)
    };
}

// One specific match's full scorecard within a tournament.
app.get('/api/public/tournament/:token/match/:matchId', async (req, res) => {
    if (!leaguesCollection || !matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const doc = await leaguesCollection.findOne({ publicToken: req.params.token });
        if (!doc) {
            const moved = await mergedTournamentRedirect(req, req.params.token);
            return res.status(404).json(moved
                ? { success: false, error: 'Tournament not found', movedTo: moved.token, matchId: moved.matchIdMap[req.params.matchId] || req.params.matchId }
                : { success: false, error: 'Tournament not found' });
        }

        // 🔒 Same private-tournament rule as /api/public/tournament/:token above.
        if (await isPrivateLeagueDoc(doc)) {
            const requesterEmail = await verifiedRequesterEmail(req);
            if (!isPrivateCreatorEmail(requesterEmail)) {
                return res.status(404).json({ success: false, error: 'Tournament not found' });
            }
        }

        // 🧊 (while the owner's freeze is on: as the public last saw it)
        const match = publishFreeze.publishedRecord(await matchRecordsCollection.findOne({ ownerUid: doc.ownerUid, leagueKey: doc.leagueKey, matchId: req.params.matchId }));
        if (match) return res.json({ success: true, displayName: doc.displayName || '', match: publicMatchRecord(match) });

        // 🩹 LIVE FALLBACK FIX: this used to 404 ("Match not found") for any
        // match that hasn't been saved yet — i.e. every in-progress
        // tournament match, since matchRecordsCollection only gets a row
        // via autoSyncMatchSnapshot()/saveMatchToLeague() in cricket-panel.html.
        // cricket-scorecard.html's loadMatchSnapshot() already expects (and
        // handles) success:true + match:null + roomId here to fall back to
        // a live socket join — the standalone /api/public/match/:id route
        // already does exactly this — but this tournament route never sent
        // it, so opening an in-progress tournament match's link just showed
        // "Could not load this match's scorecard right now." (or, once a
        // page silently ignored the error, sat stuck on "Connecting" with no
        // room to actually join). doc.liveMatches is kept up to date by
        // pingTournamentLiveStatus() in cricket-panel.html (fires on Connect
        // and every ball).
        const liveEntry = (publishFreeze.publishedLeague(doc).liveMatches || []).find(lm => lm.matchId === req.params.matchId);
        if (liveEntry && liveEntry.roomId) {
            return res.json({ success: true, displayName: doc.displayName || '', match: null, roomId: liveEntry.roomId });
        }

        return res.status(404).json({ success: false, error: 'Match not found' });
    } catch (err) {
        console.log('Public tournament match fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load match' });
    }
});

// Ball-by-ball log for a finished tournament match's Commentary card/full
// commentary page — same match resolution as the route above, then reads
// straight off ballsCollection (the permanent source of truth every other
// correction/clip feature already reads), mapped to the public shape via
// mapBallForPublic(). Balls are recorded under the match's LIVE roomId, not
// its permanent tournament matchId (see the roomId-vs-matchId comments
// elsewhere in this file), so this matches on `match.roomId || match.matchId`
// exactly like the existing clip-lookup fallbacks do. Returns an empty list
// (not a 404) for a match with no recorded balls yet, so the client can
// simply skip rendering commentary rather than treating it as an error.
app.get('/api/public/tournament/:token/match/:matchId/balls', async (req, res) => {
    if (!leaguesCollection || !matchRecordsCollection || !ballsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const doc = await leaguesCollection.findOne({ publicToken: req.params.token });
        if (!doc) return res.status(404).json({ success: false, error: 'Tournament not found' });

        if (await isPrivateLeagueDoc(doc)) {
            const requesterEmail = await verifiedRequesterEmail(req);
            if (!isPrivateCreatorEmail(requesterEmail)) {
                return res.status(404).json({ success: false, error: 'Tournament not found' });
            }
        }

        const match = publishFreeze.publishedRecord(await matchRecordsCollection.findOne({ ownerUid: doc.ownerUid, leagueKey: doc.leagueKey, matchId: req.params.matchId }));
        if (!match) return res.json({ success: true, balls: [] });
        // 📷 A match imported from scorecard photos has no deliveries. Its
        // commentary, when photos of it were imported, is display text only.
        if (match.importSource) {
            const ic = importedCommentaryCollection ? await importedCommentaryCollection.findOne({ _id: `${match.ownerUid}|${match.leagueKey}|${match.matchId}` }) : null;
            return res.json({ success: true, balls: [], imported: true, importedCommentary: ic ? { source: ic.source || 'scorecard-photos', innings: ic.innings || [] } : null });
        }

        // Try both possible ids balls could be filed under (roomId is the
        // live-recording id, matchId is the permanent tournament id — see
        // the roomId-vs-matchId comments elsewhere in this file) rather than
        // picking one with `||` and giving up if that guess is wrong.
        const candidateIds = [...new Set([match.roomId, match.matchId].filter(Boolean))];
        const balls = candidateIds.length
            ? await ballsCollection.find({ matchId: { $in: candidateIds } }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray()
            : [];
        // 🎯 shots marked on the panel that never reached a stored delivery
        await healShotsFromLiveState(balls, candidateIds).catch(err => console.log('Shot heal error:', err));
        res.json({ success: true, balls: publishFreeze.publishedBalls(balls).map(mapBallForPublic) });
    } catch (err) {
        console.log('Public tournament match balls fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load ball-by-ball data' });
    }
});

// 👁 WATCHING NOW — how many people have a match's scorecard open. Each open
// scorecard page checks in every 20 s with its own random viewer id (one per
// browser, so two tabs are one person) and checks out when it is closed; one
// not heard from for 50 s has gone. In memory only: a count of who has the
// page open right now — nothing about who they are, nothing stored. Bounded
// (matches, viewers per match) so a flood of made-up ids cannot grow it.
const scorecardViewers = new Map(); // match id -> Map(viewer id -> last check-in ms)
const SCORECARD_VIEWER_TTL_MS = 50000;
const SCORECARD_VIEWER_MATCH_CAP = 5000;
const SCORECARD_VIEWERS_PER_MATCH_CAP = 100000;
function sweepScorecardViewers(now) {
    for (const [key, viewers] of scorecardViewers) {
        for (const [id, seen] of viewers) if (now - seen > SCORECARD_VIEWER_TTL_MS) viewers.delete(id);
        if (!viewers.size) scorecardViewers.delete(key);
    }
}
function scorecardWatching(key, now) {
    const viewers = scorecardViewers.get(key);
    if (!viewers) return 0;
    for (const [id, seen] of viewers) if (now - seen > SCORECARD_VIEWER_TTL_MS) viewers.delete(id);
    if (!viewers.size) { scorecardViewers.delete(key); return 0; }
    return viewers.size;
}
setInterval(() => sweepScorecardViewers(Date.now()), 60000).unref();
app.post('/api/scorecard-viewers/:matchId', (req, res) => {
    const key = safeMatchId(req.params.matchId).slice(0, 80);
    const viewer = String(req.query.viewer || '');
    if (!key || key === 'default' || !/^[A-Za-z0-9_-]{8,64}$/.test(viewer)) return res.status(400).json({ success: false, error: 'bad request' });
    const now = Date.now();
    let viewers = scorecardViewers.get(key);
    if (req.query.leave === '1') {
        if (viewers) viewers.delete(viewer);
    } else {
        if (!viewers) {
            if (scorecardViewers.size >= SCORECARD_VIEWER_MATCH_CAP) sweepScorecardViewers(now);
            if (scorecardViewers.size < SCORECARD_VIEWER_MATCH_CAP) { viewers = new Map(); scorecardViewers.set(key, viewers); }
        }
        if (viewers && (viewers.has(viewer) || viewers.size < SCORECARD_VIEWERS_PER_MATCH_CAP)) viewers.set(viewer, now);
    }
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, watching: scorecardWatching(key, now) });
});

// A standalone match's public page, addressed by its own permanent
// matchId (or the live "connection id"/roomId it was broadcast under
// before it was ever saved). Deliberately searches across ALL owners'
// __single_matches__ matchRecords by matchId/roomId rather than needing an
// ownerUid, since a public link never carries one.
app.get('/api/public/match/:id', async (req, res) => {
    if (!matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const id = req.params.id;
    try {
        // 🧊 (while the owner's freeze is on: as the public last saw it)
        const match = publishFreeze.publishedRecord(await matchRecordsCollection.findOne({
            leagueKey: SINGLE_MATCHES_LEAGUE_KEY,
            $or: [{ matchId: id }, { roomId: id }]
        }));
        if (match) return res.json({ success: true, match: publicMatchRecord(match) });

        // 🩹 ROOM-ID MISMATCH FIX: `id` here is the match's PERMANENT
        // tournamentMatchId (what "Copy Match Link" shares), which is NEVER
        // the same value as the panel's actual live broadcast room (the
        // "Match ID" connection field / currentMatchId() in
        // cricket-panel.html — see ensureTournamentMatchId()'s comment
        // there). Before any ball is recorded, no matchRecordsCollection
        // entry exists yet to resolve that via the query above, so we used
        // to just hand `id` straight back as the roomId to join — which
        // only worked by coincidence and left viewers stuck on
        // "Connecting" the moment a match link was opened right at kickoff.
        // The panel now pings /api/league/:name/live-status for standalone
        // matches too (see pingTournamentLiveStatus() — fires on Connect
        // and every ball, not just for tournament matches), recording the
        // real roomId this permanent id is currently broadcasting under.
        // Look that up here instead of guessing.
        if (leaguesCollection) {
            const liveDoc = publishFreeze.publishedLeague(await leaguesCollection.findOne(
                { leagueKey: SINGLE_MATCHES_LEAGUE_KEY, 'liveMatches.matchId': id },
                { projection: { liveMatches: 1, ownerUid: 1, leagueKey: 1 } }
            ));
            const liveEntry = liveDoc && (liveDoc.liveMatches || []).find(lm => lm.matchId === id);
            if (liveEntry && liveEntry.roomId) {
                return res.json({ success: true, match: null, roomId: liveEntry.roomId });
            }
        }

        // Not saved yet and no live pointer found either — either the
        // broadcaster hasn't hit Connect yet, or the id is simply wrong.
        // Falling back to `id` itself keeps old links (from before this
        // fix, where the shared id and the room genuinely were the same
        // value) working exactly as before.
        res.json({ success: true, match: null, roomId: id });
    } catch (err) {
        console.log('Public match fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load match' });
    }
});

// Ball-by-ball log for a finished standalone match — mirrors the tournament
// version above (same roomId-vs-matchId resolution, same mapBallForPublic()
// shape), just resolved via the standalone matchId/roomId lookup instead of
// a tournament token.
app.get('/api/public/match/:id/balls', async (req, res) => {
    if (!matchRecordsCollection || !ballsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const id = req.params.id;
    try {
        const match = publishFreeze.publishedRecord(await matchRecordsCollection.findOne({
            leagueKey: SINGLE_MATCHES_LEAGUE_KEY,
            $or: [{ matchId: id }, { roomId: id }]
        }));
        if (!match) return res.json({ success: true, balls: [] });

        const candidateIds = [...new Set([match.roomId, match.matchId].filter(Boolean))];
        const balls = candidateIds.length
            ? await ballsCollection.find({ matchId: { $in: candidateIds } }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray()
            : [];
        // 🎯 shots marked on the panel that never reached a stored delivery
        await healShotsFromLiveState(balls, candidateIds).catch(err => console.log('Shot heal error:', err));
        res.json({ success: true, balls: publishFreeze.publishedBalls(balls).map(mapBallForPublic) });
    } catch (err) {
        console.log('Public match balls fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load ball-by-ball data' });
    }
});

// ================================================================
// 🏠 HOMEPAGE TOURNAMENTS DIRECTORY — public, read-only, no auth.
// "All tournaments" means every cricket league, from any of the 3
// authorized creators, that (a) has a public link AND (b) is currently
// PUBLIC — same trust model as /api/public/tournament/:token above, just
// listed instead of requiring the token up front. A tournament's
// visibility is normally its creator's account default
// (chhayajeeth@gmail.com's are private by default) but the owner can flip
// any single tournament public/private regardless of creator via
// doc.visibilityOverride — see effectiveIsPrivate() above, which is what
// actually filters this list. Cards on the homepage link straight to the
// existing /score/tournament/:token page, which already renders matches,
// scorecards, stats and clips — nothing is duplicated here.
// ================================================================

const PUBLIC_TOURNAMENTS_CACHE_TTL_MS = 8000;
let publicTournamentsListCache = null; // { expiresAt, payload }

// ▶️ The latest YouTube streams of a tournament, for the homepage's "Latest
// streams": the "YouTube live link" the operator put on each match (the same
// link the public scorecard already plays). A match being scored right now
// first, then the newest; a fixture not started yet is left out, and so is
// any video the owner took off the homepage (`hidden`). Only the
// 11-character video id leaves the server, never the pasted text.
// "Live" means the panel pinged live-status for that match lately (each
// ping re-stamps startedAt) — a pointer left behind by a match that never
// signed off does not keep a weeks-old stream "live".
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const LIVE_STREAM_FRESH_MS = 6 * 60 * 60 * 1000;
function youTubeVideoId(url) {
    const m = String(url || '').trim().match(/(?:youtube\.com\/watch\?(?:.*&)?v=|youtube\.com\/live\/|youtube\.com\/embed\/|youtube\.com\/shorts\/|youtu\.be\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : '';
}
// 📺 A Test match can carry a YouTube link per day: streamUrl is Day 1,
// streamMoreDays holds Day 2, Day 3, Day 4 (cricket panel). Any other format
// can too when the panel's "Stream link for each day" is on (streamPerDay).
function cleanStreamMoreDays(list) {
    const a = Array.isArray(list) ? list.slice(0, 3) : [];
    while (a.length < 3) a.push('');
    return a.map(u => String(u || '').trim().slice(0, 300));
}
// The stream to show for a match right now: in a Test, the latest day with a
// playable link; otherwise (or when no later day has one) streamUrl.
function currentStreamUrlOf(m) {
    if (m && (/test/i.test(m.format || '') || m.streamPerDay)) {
        const days = cleanStreamMoreDays(m.streamMoreDays);
        for (let i = days.length - 1; i >= 0; i--) if (youTubeVideoId(days[i])) return days[i];
    }
    return (m && m.streamUrl) || '';
}
function tournamentStreams(matches, liveMatches, max = 3, hidden = null, now = Date.now()) {
    const live = new Set((liveMatches || [])
        .filter(m => m && m.matchId && Number(m.startedAt) > now - LIVE_STREAM_FRESH_MS)
        .map(m => m.matchId));
    const seen = new Set();
    const streams = [];
    (matches || []).forEach(m => {
        const videoId = youTubeVideoId(currentStreamUrlOf(m));
        if (!videoId || seen.has(videoId) || (hidden && hidden.has(videoId))) return;
        const isLive = !!(m.matchId && live.has(m.matchId));
        if (isUpcomingRecord(m) && !isLive) return;
        seen.add(videoId);
        const side = (t) => (t && (t.short || t.name)) || '';
        streams.push({
            videoId,
            title: [side(m.teamA), side(m.teamB)].filter(Boolean).join(' vs '),
            label: m.matchTitle || (m.matchNo != null && m.matchNo !== '' ? `Match ${m.matchNo}` : ''),
            at: m.savedAt || null,
            live: isLive
        });
    });
    return streams
        .sort((a, b) => (b.live - a.live) || String(b.at || '').localeCompare(String(a.at || '')))
        .slice(0, max);
}

// 🛡️ Team logos for the homepage's match tiles. A logo the panel saved as
// data: is far too big to go in a list every visitor loads, so each is served
// on a URL of its own, named after its content (/api/public/team-logo/<hash>):
// the list stays small, and a browser fetches each team's logo once, however
// many tiles show it. The store is filled as the list is built — so it holds
// only logos of tournaments that list showed to whoever asked (a private
// tournament's only for the owner's own view: its URL is in no one else's
// list, and the hash cannot be guessed) — and keeps the latest few hundred.
// After a restart the next list fills it again.
const HOME_LOGO_STORE_MAX = 400;
const HOME_LOGO_MAX_CHARS = 160000;
const homeLogoStore = new Map();
function homeLogoUrl(v) {
    const s = String(v || '');
    if (/^https:\/\/[^\s"'<>]{1,500}$/i.test(s)) return s;
    const m = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=]+)$/i.exec(s);
    if (!m || s.length > HOME_LOGO_MAX_CHARS) return '';
    const hash = crypto.createHash('sha256').update(s).digest('hex').slice(0, 32);
    if (homeLogoStore.has(hash)) homeLogoStore.delete(hash);   // newest last
    else if (homeLogoStore.size >= HOME_LOGO_STORE_MAX) homeLogoStore.delete(homeLogoStore.keys().next().value);
    homeLogoStore.set(hash, { type: 'image/' + m[1].toLowerCase().replace('jpg', 'jpeg'), buf: Buffer.from(m[2], 'base64') });
    return '/api/public/team-logo/' + hash;
}
app.get('/api/public/team-logo/:hash', (req, res) => {
    const hit = /^[0-9a-f]{32}$/.test(req.params.hash) ? homeLogoStore.get(req.params.hash) : null;
    res.set('X-Content-Type-Options', 'nosniff');
    if (!hit) return res.status(404).set('Cache-Control', 'no-store').end();
    res.set({ 'Content-Type': hit.type, 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Security-Policy': "default-src 'none'" });
    res.send(hit.buf);
});

// 🎬 The homepage's rows of matches: a cricket tournament's latest matches as
// tiles — the ones on now first, then the newest results, then fixtures. Only
// what a tile shows: names, colours, scores, the result, each team's logo (an
// https link as it is, one held as data: on its own URL — homeLogoUrl). The
// stream's video unless the owner took it off the homepage.
const HOME_MATCH_TILES_MAX = 12;
function homeMatchTiles(matches, liveMatches, hidden = null, max = HOME_MATCH_TILES_MAX, now = Date.now()) {
    const live = new Set((liveMatches || [])
        .filter(m => m && m.matchId && Number(m.startedAt) > now - LIVE_STREAM_FRESH_MS)
        .map(m => m.matchId));
    const side = (t) => ({
        name: cleanStreamText(t && t.name, 60),
        short: cleanStreamText(t && t.short, 8),
        color: /^#[0-9a-f]{6}$/i.test(String((t && t.color) || '')) ? t.color : '',
        logo: t && t.logoUrl   // made a URL below, for the tiles kept only
    });
    const played = (s) => !!(s && (Number(s.runs) || Number(s.wickets) || oversStrToBallsCount(s.overs)));
    const score = (s) => played(s) ? { runs: Number(s.runs) || 0, wickets: Number(s.wickets) || 0, overs: cleanStreamText(s.overs, 8) } : null;
    return (matches || []).filter(m => m && m.matchId).map(m => {
        const video = youTubeVideoId(currentStreamUrlOf(m));
        return {
            id: String(m.matchId).slice(0, 100),
            a: side(m.teamA), b: side(m.teamB),
            sa: score(m.scoreA), sb: score(m.scoreB),
            winner: m.winningTeam === 'A' || m.winningTeam === 'B' ? m.winningTeam : null,
            result: cleanStreamText(m.matchResultText, 90),
            label: cleanStreamText(m.matchTitle || (m.matchNo != null && m.matchNo !== '' ? `Match ${m.matchNo}` : ''), 40),
            live: live.has(m.matchId),
            upcoming: isUpcomingRecord(m),
            at: m.savedAt || null,
            venue: cleanStreamText(m.venue, 60),
            format: cleanStreamText(m.format, 20),
            video: video && !(hidden && hidden.has(video)) ? video : null
        };
    })
        .sort((x, y) => (y.live - x.live) || (x.upcoming - y.upcoming) || String(y.at || '').localeCompare(String(x.at || '')))
        .slice(0, max)
        .map(t => { t.a.logo = homeLogoUrl(t.a.logo); t.b.logo = homeLogoUrl(t.b.logo); return t; });
}

// 🔟 The homepage's Top 10, picked by the owner (the /api/admin/top10 route):
// for each sport, the tournaments in the order the owner set — none set, the
// homepage ranks them by matches played. One settings document —
// { lists: { <sport>: [<publicToken>, …] } }.
const HOME_TOP10_ID = 'homepageTop10';
const HOME_TOP10_TOKEN_RE = /^[A-Za-z0-9_-]{1,100}$/;
function cleanTop10Tokens(v) {
    const seen = new Set();
    return (Array.isArray(v) ? v : []).map(x => String(x == null ? '' : x)).filter(x => HOME_TOP10_TOKEN_RE.test(x) && !seen.has(x) && seen.add(x)).slice(0, 10);
}
// a sport's Top 10, of the tournaments of that sport in the list being sent
// (one the viewer may not see is left out — its token too); emptied lists go
function homeTop10For(lists, tournaments) {
    const sportOf = new Map(tournaments.map(t => [t.token, t.sport || 'cricket']));
    const out = {};
    Object.entries(lists || {}).forEach(([sp, toks]) => {
        const keep = toks.filter(tok => sportOf.get(tok) === sp);
        if (keep.length) out[sp] = keep;
    });
    return out;
}
async function getHomeTop10() {
    const out = {};
    if (!settingsCollection) return out;
    try {
        const doc = await settingsCollection.findOne({ _id: HOME_TOP10_ID });
        Object.entries((doc && doc.lists) || {}).forEach(([sp, toks]) => {
            if (!HOMEPAGE_SPORTS.has(sp)) return;
            const list = cleanTop10Tokens(toks);
            if (list.length) out[sp] = list;
        });
    } catch (err) {
        console.log('Homepage Top 10 read error:', err.message || err);
    }
    return out;
}

// The owner's own say over "Latest streams" (chhayajeeth@gmail.com only, via
// the /api/admin/streams routes): any YouTube video added by hand, and any
// video taken off the homepage. One settings document —
// { items: { <videoId>: { videoId, state: 'added' | 'hidden', wasAdded,
//   title, label, tournament, at, by } } } — read with every tournament list.
const STREAM_PICKS_ID = 'homepageStreams';
function cleanStreamText(v, max) {
    return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
async function getStreamPicks() {
    const picks = { added: [], hidden: [] };
    if (!settingsCollection) return picks;
    try {
        const doc = await settingsCollection.findOne({ _id: STREAM_PICKS_ID });
        Object.values((doc && doc.items) || {})
            .filter(it => it && YOUTUBE_ID_RE.test(it.videoId || ''))
            .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
            .forEach(it => {
                const pick = { videoId: it.videoId, title: it.title || '', label: it.label || '', tournament: it.tournament || '', at: it.at || null };
                if (it.state === 'added') picks.added.push(pick);
                else if (it.state === 'hidden') picks.hidden.push(pick);
            });
    } catch (err) {
        console.log('Homepage streams read error:', err.message || err);
    }
    return picks;
}
// A video's own title, from YouTube's oEmbed (no API key) — used when the
// owner adds a video without typing one. '' when YouTube cannot be reached.
async function youTubeTitle(videoId) {
    try {
        const url = 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + videoId);
        const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
        if (!r.ok) return '';
        const j = await r.json();
        return cleanStreamText(j && j.title, 120);
    } catch (err) {
        return '';
    }
}

app.get('/api/public/tournaments', async (req, res) => {
    if (!leaguesCollection || !matchRecordsCollection) return res.json({ success: true, tournaments: [] });
    try {
        // 🔐 OWNER VIEW: only when the request carries a verified Firebase ID
        // token for the exact OWNER_EMAIL account (chhayajeeth@gmail.com —
        // never trusted from anything client-supplied) do we include EVERY
        // creator's tournaments here, private ones included, each tagged
        // with who made it and whether it's private. This response is never
        // written into publicTournamentsListCache — that cache is shared by
        // every anonymous visitor, and must never end up holding private
        // data or creator emails.
        const requesterEmail = await verifiedRequesterEmail(req);
        const isOwnerViewer = requesterEmail === OWNER_EMAIL;

        if (isOwnerViewer) {
            const picks = await getStreamPicks();
            const hiddenStreams = new Set(picks.hidden.map(h => h.videoId));
            const ownerUids = await Promise.all(AUTHORIZED_CREATOR_EMAILS.map(getUidForEmail));
            const uidToEmail = new Map(AUTHORIZED_CREATOR_EMAILS.map((email, i) => [ownerUids[i], email]));
            const validUids = ownerUids.filter(Boolean);
            if (validUids.length === 0) return res.json({ success: true, tournaments: [], ownerView: true, streamPicks: picks });

            const leagues = await leaguesCollection.find({
                ownerUid: { $in: validUids },
                leagueKey: { $ne: SINGLE_MATCHES_LEAGUE_KEY },
                publicToken: { $exists: true, $ne: null }
            }).project({ ownerUid: 1, leagueKey: 1, displayName: 1, publicToken: 1, updatedAt: 1, liveMatches: 1, sport: 1, completed: 1, statusOverride: 1, visibilityOverride: 1, createdBy: 1, info: 1, thumb: 1, thumbV: 1 }).toArray();

            const allTournaments = await Promise.all(leagues.map(async doc => {
                backfillThumbPalette(doc);
                const sport = normalizeSport(doc.sport, doc.displayName || doc.leagueKey);
                const matches = await getLeagueMatches(doc.ownerUid, doc.leagueKey);
                const isLive = !!(doc.liveMatches && doc.liveMatches.length > 0);
                const creatorEmail = doc.createdBy || uidToEmail.get(doc.ownerUid) || null;
                const isPrivate = effectiveIsPrivate(doc, creatorEmail);
                return {
                    // Owner-view needs the raw identifiers so the Manage
                    // control can target this exact tournament regardless of
                    // who created it — never present in the public response.
                    ownerUid: doc.ownerUid,
                    leagueKey: doc.leagueKey,
                    token: doc.publicToken,
                    name: publicTournamentName(doc),
                    status: doc.statusOverride || (isLive ? 'live' : (doc.completed ? 'completed' : (playedMatches(matches).length > 0 ? 'ongoing' : 'upcoming'))),
                    statusOverride: doc.statusOverride || null,
                    matchCount: playedMatches(matches).length,
                    upcomingCount: matches.filter(m => m && m.upcoming === true).length,
                    info: tournamentInfoSummary(doc.info),
                    streams: sport === 'cricket' ? tournamentStreams(matches, doc.liveMatches, 3, hiddenStreams) : [],
                    // the homepage's row of this tournament's matches
                    matches: sport === 'cricket' ? homeMatchTiles(publishFreeze.publishedRecords(matches), doc.liveMatches, hiddenStreams) : [],
                    updatedAt: doc.updatedAt || 0,
                    sport,
                    thumb: publicThumb(doc.thumb),
                    // the version an edit of the thumbnail starts from (owner view only)
                    thumbV: Number(doc.thumbV) || 0,
                    // Owner-only fields — never present in the normal (cached,
                    // anonymous) response below.
                    createdBy: creatorEmail || 'Unknown',
                    isPrivate,
                    visibility: isPrivate ? 'private' : 'public',
                    visibilityOverride: doc.visibilityOverride || null
                };
            }));

            // Every sport the homepage has a tab for (its Cricket / Football /
            // Table Tennis navigation picks between them).
            const tournaments = allTournaments.filter(t => HOMEPAGE_SPORTS.has(t.sport));
            tournaments.sort((a, b) => {
                if ((a.status === 'live') !== (b.status === 'live')) return a.status === 'live' ? -1 : 1;
                return (b.updatedAt || 0) - (a.updatedAt || 0);
            });
            // the owner also sees what was taken off, to put it back
            return res.json({ success: true, tournaments, ownerView: true, streamPicks: picks, top10: homeTop10For(await getHomeTop10(), tournaments) });
        }

        if (publicTournamentsListCache && publicTournamentsListCache.expiresAt > Date.now()) {
            return res.json(publicTournamentsListCache.payload);
        }
        // 🔒 Query every authorized creator (not just the "public" ones) —
        // visibility is now decided per-tournament (doc.visibilityOverride,
        // set only by the owner) on top of the creator-account default, so a
        // normally-private creator's tournament can be flipped public (and
        // vice versa) and this list has to see it to filter it correctly.
        // effectiveIsPrivate() below is what actually keeps private ones out.
        const picks = await getStreamPicks();
        const hiddenStreams = new Set(picks.hidden.map(h => h.videoId));
        const streamPicks = { added: picks.added };
        const ownerUids = await Promise.all(AUTHORIZED_CREATOR_EMAILS.map(getUidForEmail));
        const validUids = ownerUids.filter(Boolean);
        if (validUids.length === 0) return res.json({ success: true, tournaments: [], streamPicks });

        const leagues = await leaguesCollection.find({
            ownerUid: { $in: validUids },
            leagueKey: { $ne: SINGLE_MATCHES_LEAGUE_KEY },
            publicToken: { $exists: true, $ne: null }
        }).project({ ownerUid: 1, leagueKey: 1, displayName: 1, publicToken: 1, updatedAt: 1, liveMatches: 1, sport: 1, completed: 1, statusOverride: 1, visibilityOverride: 1, createdBy: 1, info: 1, thumb: 1 }).toArray();

        const allTournaments = (await Promise.all(leagues.map(async doc => {
            const creatorEmail = doc.createdBy || await getVerifiedEmailForUid(doc.ownerUid);
            const sport = normalizeSport(doc.sport, doc.displayName || doc.leagueKey);
            if (!HOMEPAGE_SPORTS.has(sport)) return null;
            // 🔒 Never let a private tournament (creator default OR explicit
            // owner override) reach an anonymous/non-owner visitor — not in
            // this list, not in its match count, nothing.
            if (effectiveIsPrivate(doc, creatorEmail)) return null;
            backfillThumbPalette(doc);
            const matches = await getLeagueMatches(doc.ownerUid, doc.leagueKey);
            const isLive = !!(doc.liveMatches && doc.liveMatches.length > 0);
            return {
                token: doc.publicToken,
                name: publicTournamentName(doc),
                // Manual override (set only via the owner-only admin route
                // POST /api/admin/tournaments/:ownerUid/:leagueKey/manage)
                // always wins. Otherwise: 'live' while a match is actually
                // live, 'completed' only once the operator has explicitly
                // marked the WHOLE tournament finished (doc.completed) — NOT
                // just "has a saved match", 'ongoing' once matches exist but
                // it isn't finished yet, else 'upcoming'.
                status: doc.statusOverride || (isLive ? 'live' : (doc.completed ? 'completed' : (playedMatches(matches).length > 0 ? 'ongoing' : 'upcoming'))),
                matchCount: playedMatches(matches).length,
                upcomingCount: matches.filter(m => m && m.upcoming === true).length,
                info: tournamentInfoSummary(doc.info),
                // Latest streams on the homepage are the cricket matches' links
                streams: sport === 'cricket' ? tournamentStreams(matches, doc.liveMatches, 3, hiddenStreams) : [],
                // the homepage's row of this tournament's matches (a private
                // tournament never got this far — nor did any of its matches)
                matches: sport === 'cricket' ? homeMatchTiles(publishFreeze.publishedRecords(matches), doc.liveMatches, hiddenStreams) : [],
                updatedAt: doc.updatedAt || 0,
                // Legacy docs saved before `sport` existed on the league doc
                // don't have it stored — normalizeSport falls back to the
                // same name-based guess used at save time.
                sport,
                // the card picture (owner-set, 16:9 on the card) — or null
                thumb: publicThumb(doc.thumb)
            };
        }))).filter(Boolean);

        // Cricket, Football and Table Tennis — the homepage's sport tabs pick
        // between them (a TT tournament shows under Table Tennis by its own
        // name, never among the cricket ones). The same visibility rules as
        // always: a private tournament never got this far.
        const tournaments = allTournaments;

        tournaments.sort((a, b) => {
            if ((a.status === 'live') !== (b.status === 'live')) return a.status === 'live' ? -1 : 1;
            return (b.updatedAt || 0) - (a.updatedAt || 0);
        });

        // the owner's own Top 10s, of the tournaments in this list only (a
        // private one the owner pinned is no one else's to see, not even its token)
        const top10 = homeTop10For(await getHomeTop10(), tournaments);
        const payload = { success: true, tournaments, streamPicks, top10 };
        publicTournamentsListCache = { payload, expiresAt: Date.now() + PUBLIC_TOURNAMENTS_CACHE_TTL_MS };
        res.json(payload);
    } catch (err) {
        console.log('Public tournaments list error:', err);
        res.status(500).json({ success: false, tournaments: [] });
    }
});

// 🎬 CLIPS API — read-only, metadata-first (per REQUIREMENT: scorecard
// loads text/stats + clip metadata only; the actual video is fetched only
// when the user taps WATCH/DOWNLOAD). Every route here returns clipId +
// small fields + a playable URL — never raw file paths, R2 keys, or Drive
// credentials. matchId/strikerKey/bowlerKey/battingTeam are all indexed
// (see connectMongo above) so these stay fast even with thousands of
// clips across a tournament.
// ================================================================

// Trims a raw clip Mongo doc down to exactly what the frontend needs.
function serializeClip(c) {
    return {
        clipId: c._id.toString(),
        matchId: c.matchId,
        eventType: c.eventType,                 // 'FOUR' | 'SIX' | 'WICKET' | 'CLIP'
        outcome: c.outcomeLabel || null,        // e.g. 'Wide +4', '2 runs' — set for HIGHLIGHTS-button clips
        isHighlight: c.isHighlight !== false,   // false = HIGHLIGHTS clip answered NO (commentary only)
        dismissalType: c.dismissalType || null,  // 'Bowled' | 'Caught' | 'LBW' | 'Run Out' | 'Stumped' | 'Hit Wicket' | ...
        over: c.over, ballInOver: c.ballInOver, innings: c.innings,
        runs: c.runs, battingTeam: c.battingTeam,
        striker: c.strikerName || null, bowler: c.bowlerName || null,
        nonStriker: c.nonStrikerName || null, fielder: c.fielderName || null,
        // Who was given out on a WICKET clip (the non-striker on a
        // non-striker run out); null on every other clip.
        dismissedPlayer: c.dismissedPlayerName || null,
        dismissedPlayerId: c.dismissedPlayerId || null,
        deliveryId: c.deliveryId || null,
        ready: !!(c.r2Url || c.driveUrl),
        // Coarse job status for the commentary "WATCH REPLAY" UI, which
        // needs to tell "still cutting/uploading" apart from "gave up" —
        // `ready` alone can't distinguish those. Mirrors computeClipStatus's
        // vocabulary (COMPLETE/RETRY_PENDING/FAILED_PERMANENT/UPLOADING);
        // falls back to deriving it from `ready` for any older doc that
        // predates the `status` field.
        status: c.status || (c.r2Url || c.driveUrl ? 'COMPLETE' : 'UPLOADING'),
        watchUrl: `/api/clips/${c._id}/watch`,
        // Direct CDN URL (no redirect hop, no per-view server work). The player falls back to
        // watchUrl if this ever fails (e.g. object aged out of R2 -> Drive fallback).
        playbackUrl: (c.r2Url && c.r2Status !== 'failed') ? c.r2Url : null,
        posterUrl: c.r2PosterUrl || null,
        downloadUrl: `/api/clips/${c._id}/download`,
        createdAt: c.createdAt,
        // Highlights library extras (additive — existing readers ignore them):
        // clip length, the ball/event identity, and the two upload legs so the
        // card can tell "uploading" from "retrying" from "unavailable".
        duration: c.clipSeconds || null,
        eventId: c.eventId || null,
        battingTeamId: c.battingTeamId || null,
        strikerPlayerId: c.strikerPlayerId || null,
        bowlerPlayerId: c.bowlerPlayerId || null,
        fielderPlayerId: c.fielderPlayerId || null,
        r2Status: c.r2Status || null,
        driveStatus: c.driveStatus || null,
        // The Clipper Helper's own id for the clip: lets the Match Break
        // Highlights playout find the file it already cut on the vMix PC
        // instead of downloading it again.
        helperClipId: c.clipId || null
    };
}

// 🏏 Older clips (cut before `innings` was stored on the clip doc) have
// innings === undefined. Derive it from the match's own ball records — but
// only when it is unambiguous: either the match only ever had one innings,
// or exactly one ball at that over.ball (with the same striker, when known)
// exists. Anything still ambiguous is left untouched (client treats it as
// innings 1, as it always did) rather than guessed wrong.
async function backfillClipInnings(matchId, clips) {
    const missing = clips.filter(c => c.innings == null);
    if (!missing.length || !ballsCollection) return clips;
    try {
        const balls = await ballsCollection.find({ matchId }, { projection: { innings: 1, over: 1, ballInOver: 1, striker: 1 } }).toArray();
        const inningsSet = new Set(balls.map(b => b.innings).filter(n => n != null));
        for (const c of missing) {
            if (inningsSet.size === 1) { c.innings = [...inningsSet][0]; continue; }
            let cand = balls.filter(b => b.over === c.over && b.ballInOver === c.ballInOver && b.innings != null);
            if (cand.length > 1 && c.strikerName) {
                const byName = cand.filter(b => personName(b.striker) === c.strikerName);
                if (byName.length) cand = byName;
            }
            const inn = new Set(cand.map(b => b.innings));
            if (inn.size === 1) c.innings = [...inn][0];
        }
    } catch (err) {
        console.log('Clip innings backfill skipped:', err.message || err);
    }
    return clips;
}

// GET /api/clips/match/:matchId?type=FOUR|SIX|WICKET&playerKey=...&team=A|B&limit=&skip=
// 🚀 Tiny in-memory TTL cache for match/team clip listings — the scorecard's
// Highlights panel polls these two routes every 20s, PER VIEWER, with no
// caching before this. At a few thousand concurrent viewers on one match
// that was hundreds of uncached MongoDB queries per second for a list that
// almost never changes second-to-second (a new clip only ever appears after
// its ~10s+ post-event recording/processing window anyway, so an 8s cache
// adds no perceptible delay). Keyed per-matchId (not a single global key)
// so a correction/new clip on one match can be invalidated instantly
// without touching any other match's cached list — same TTL-cache shape as
// publicTournamentCache above, just bucketed by matchId for cheap targeted
// invalidation instead of one key per token.
const CLIPS_CACHE_TTL_MS = 8000;
const clipsListCache = new Map(); // `${matchId}::${variant}` -> { expiresAt, payload }
function invalidateClipsCache(matchId) {
    if (!matchId) return;
    const prefix = `${matchId}::`;
    for (const key of clipsListCache.keys()) {
        if (key.startsWith(prefix)) clipsListCache.delete(key);
    }
}

app.get('/api/clips/match/:matchId', async (req, res) => {
    if (!clipsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const matchId = safeMatchId(req.params.matchId);
    // ?all=1 — commentary wants EVERY cut clip, including HIGHLIGHTS-button
    // clips answered NO (hidden from Highlights, still a replay on the ball).
    const includeHidden = req.query.all === '1';
    const query = includeHidden ? { matchId, status: { $ne: 'AWAITING_CLIP' } } : { matchId, ...HIGHLIGHT_VISIBLE };
    if (req.query.type) query.eventType = String(req.query.type).toUpperCase();
    if (req.query.team) query.battingTeam = String(req.query.team).toUpperCase();
    if (req.query.playerKey) {
        const pk = playerKey(req.query.playerKey);
        query.$or = [{ strikerKey: pk }, { bowlerKey: pk }, { fielderKey: pk }, { dismissedPlayerKey: pk }];
    }
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 100);
    const skip = Math.max(parseInt(req.query.skip, 10) || 0, 0);
    const cacheKey = `${matchId}::match::${includeHidden ? 'all' : 'vis'}::${req.query.type || ''}::${req.query.team || ''}::${req.query.playerKey || ''}::${limit}::${skip}`;
    const cached = getCached(clipsListCache, cacheKey);
    if (cached) return res.json(cached);
    try {
        // Sort by the real ball sequence (innings → over → ball) with _id as a
        // final tiebreak so skip/limit paging is stable — sorting on over/ball
        // alone let same-numbered balls from two innings swap places between
        // pages, silently dropping or repeating clips past the first 100.
        const clips = await clipsCollection.find(query).sort({ innings: 1, over: 1, ballInOver: 1, _id: 1 }).skip(skip).limit(limit).toArray();
        await backfillClipInnings(matchId, clips);
        const payload = { success: true, clips: clips.map(serializeClip) };
        setCached(clipsListCache, cacheKey, payload, CLIPS_CACHE_TTL_MS);
        res.json(payload);
    } catch (err) {
        console.log('Clips-by-match fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load clips' });
    }
});

// GET /api/clips/team/:matchId/:teamKey — every team wicket clip (run outs,
// catches, LBW, bowled, stumped, hit wicket, ...) for that side in this match.
app.get('/api/clips/team/:matchId/:teamKey', async (req, res) => {
    if (!clipsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const matchId = safeMatchId(req.params.matchId);
    const teamKey = String(req.params.teamKey || '').toUpperCase();
    const cacheKey = `${matchId}::team::${teamKey}`;
    const cached = getCached(clipsListCache, cacheKey);
    if (cached) return res.json(cached);
    try {
        const clips = await clipsCollection.find({ matchId, battingTeam: teamKey, eventType: 'WICKET', ...HIGHLIGHT_VISIBLE })
            .sort({ innings: 1, over: 1, ballInOver: 1, _id: 1 }).toArray();
        await backfillClipInnings(matchId, clips);
        const payload = { success: true, clips: clips.map(serializeClip) };
        setCached(clipsListCache, cacheKey, payload, CLIPS_CACHE_TTL_MS);
        res.json(payload);
    } catch (err) {
        console.log('Team-clips fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load team clips' });
    }
});

// GET /api/clips/player/:playerKey?scope=match|tournament|career&matchId=&leagueName=&uid=
// Returns clips grouped the way the scorecard displays them (spec section 4):
// batting: { fours, sixes, dismissal }, bowling: { wickets }.
// Shared core for both /api/clips/player/:playerKey and
// /api/players/:playerId/clips — pk may be a single nameKey or an array of
// nameKeys (merged playerId aliases). Returns a result object rather than
// writing to res, same pattern as runPlayerStatsQuery above.
async function runPlayerClipsQuery(pk, req) {
    if (!clipsCollection) return { httpError: 503, message: 'Database not configured' };
    const pkSet = new Set(Array.isArray(pk) ? pk : [pk]);
    const pkList = [...pkSet];
    const scope = req.query.scope || 'match';

    let matchFilter = null; // null = no matchId restriction (career, or tournament resolved below)
    if (scope === 'match') {
        if (!req.query.matchId) return { httpError: 400, message: 'matchId required for scope=match' };
        matchFilter = { $in: [safeMatchId(req.query.matchId)] };
    } else if (scope === 'tournament') {
        const leagueKey = leagueKeyFor(req.query.leagueName);
        const ownerUid = ownerUidFrom(req);
        if (!leagueKey || !ownerUid || !matchRecordsCollection) return { httpError: 400, message: 'leagueName and uid required for scope=tournament' };
        const ids = await matchRecordsCollection.find({ ownerUid, leagueKey }, { projection: { matchId: 1 } }).toArray();
        matchFilter = { $in: ids.map(m => m.matchId) };
    }
    // scope === 'career' (or 'season', best-effort — no explicit season
    // field exists on matches yet, so career and season currently return
    // the same set; filter by year client-side using each clip's createdAt
    // until a real season field is added) — no matchId restriction, just
    // ownerUid if we have one, so results stay scoped to one account.

    const base = { $or: [{ strikerKey: { $in: pkList } }, { bowlerKey: { $in: pkList } }, { fielderKey: { $in: pkList } }, { dismissedPlayerKey: { $in: pkList } }], ...HIGHLIGHT_VISIBLE };
    if (matchFilter) base.matchId = matchFilter;
    const ownerUid = ownerUidFrom(req);
    if (!matchFilter && ownerUid) base.ownerUid = ownerUid;

    const clips = await clipsCollection.find(base).sort({ createdAt: -1 }).limit(300).toArray();
    // 🩹 FIX: a clip manually attached via the "attach clip to ANY ball"
    // owner tool (see adminRouter '/clips/attach/upload' & '/clips/attach/
    // drive') isn't always a FOUR/SIX/WICKET — the owner can tag an
    // ordinary delivery as plain "CLIP" (OTHER / GENERAL CLIP in the
    // attach form). Before this fix, only FOUR/SIX/WICKET were ever
    // bucketed here, so a general-tagged clip silently vanished from
    // every player-scoped view (this batting/bowling drawer AND the
    // tournament leaderboard drawer, which both call this same function)
    // even though it correctly showed up in /api/clips/match/:matchId
    // (Match Highlights), which lists every clip unfiltered by type.
    // batting.other / bowling.other now catch anything that isn't one of
    // the three recognised event types, keyed to whichever side of the
    // ball (striker or bowler) this player was on.
    const out = { fours: [], sixes: [], dismissal: [], wickets: [], battingOther: [], bowlingOther: [] };
    clips.forEach(c => {
        const s = serializeClip(c);
        // Batting side = the delivery's striker, except a wicket, which is
        // the dismissed batter's (a non-striker run out is not the
        // striker's dismissal, and IS the non-striker's).
        const isStriker = pkSet.has(clipBatterKey(c));
        const isBowler = pkSet.has(c.bowlerKey);
        if (isStriker && c.eventType === 'FOUR') out.fours.push(s);
        else if (isStriker && c.eventType === 'SIX') out.sixes.push(s);
        else if (isStriker && c.eventType === 'WICKET') out.dismissal.push(s);
        else if (isStriker) out.battingOther.push(s);
        if (isBowler && c.eventType === 'WICKET') out.wickets.push(s);
        else if (isBowler && c.eventType !== 'FOUR' && c.eventType !== 'SIX') out.bowlingOther.push(s);
    });
    return {
        scope,
        batting: { fours: out.fours, sixes: out.sixes, dismissal: out.dismissal, other: out.battingOther },
        bowling: { wickets: out.wickets, other: out.bowlingOther }
    };
}

app.get('/api/clips/player/:playerKey', async (req, res) => {
    const pk = playerKey(req.params.playerKey);
    if (!pk) return res.status(400).json({ success: false, error: 'playerKey required' });
    try {
        const result = await runPlayerClipsQuery(pk, req);
        if (result.httpError) return res.status(result.httpError).json({ success: false, error: result.message });
        res.json({ success: true, playerKey: pk, ...result });
    } catch (err) {
        console.log('Player-clips fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load player clips' });
    }
});

// GET /api/players/:playerId/clips?scope=match|tournament|career&...
app.get('/api/players/:playerId/clips', async (req, res) => {
    const pks = await nameKeysForPlayerId(req.params.playerId);
    if (!pks.length) return res.status(404).json({ success: false, error: 'Player not found' });
    try {
        const result = await runPlayerClipsQuery(pks, req);
        if (result.httpError) return res.status(result.httpError).json({ success: false, error: result.message });
        res.json({ success: true, playerId: req.params.playerId, ...result });
    } catch (err) {
        console.log('Player-clips (by playerId) fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load player clips' });
    }
});

// Quick existence check before trusting a saved r2Url — once clips start
// getting deleted from R2 after ~1 year (retention plan), the Mongo record
// still has r2Url sitting on it forever unless someone remembers to clear
// it. A HEAD request is cheap and confirms the object is actually still
// there before we redirect/stream a viewer to it; on any failure (404,
// network error, whatever) we treat it as "not on R2 anymore" and let the
// caller fall back to Drive instead of handing back a dead link.
// Cached (10 min positive / 30 s negative) and coalesced: this used to be an uncached HEAD to R2 on
// EVERY open of EVERY clip, sitting in front of the redirect — pure added latency on first play.
const r2ObjectExists = clipMedia.createExistenceCache(async (url) => {
    try {
        const headRes = await fetch(url, { method: 'HEAD' });
        return headRes.ok;
    } catch (err) {
        return false;
    }
});

// Resolves a clip's actual playable URL server-side — the frontend never
// talks to R2/Drive directly and no credentials/keys ever reach the client.
async function resolvePlayableClip(clipId) {
    if (!clipsCollection) return null;
    const { ObjectId } = require('mongodb');
    let _id;
    try { _id = new ObjectId(clipId); } catch { return null; }
    return clipsCollection.findOne({ _id });
}

// GET /api/clips/:clipId/watch — plays inline in the scorecard's own video
// modal. R2 is preferred (public CDN URL, cheap to redirect to, cached at
// the edge — see uploadClipToR2 above); if R2 doesn't have it anymore (or
// never did) and only Drive has it, we proxy the bytes through our own
// server instead of sending the user to Drive's UI.
app.get('/api/clips/:clipId/watch', async (req, res) => {
    try {
        const clip = await resolvePlayableClip(req.params.clipId);
        if (!clip) return res.status(404).json({ success: false, error: 'Clip not found' });
        if (clip.r2Url && await r2ObjectExists(clip.r2Url)) {
            res.set('Cache-Control', 'public, max-age=600'); // the redirect itself is cacheable now
            return res.redirect(302, clip.r2Url);
        }
        if (clip.driveFileId && driveClient) {
            // Range-aware proxy (206/Content-Range/Accept-Ranges/Content-Length) so seeking works
            // and abandoned ranges release their Drive stream — see clip-media.js pipeDriveClip.
            return await clipMedia.pipeDriveClip(driveClient, clip.driveFileId, req, res);
        }
        res.status(202).json({ success: false, error: 'Clip is still processing — try again shortly' });
    } catch (err) {
        console.log('Clip watch error:', err);
        res.status(500).json({ success: false, error: 'Could not load clip' });
    }
});

// GET /api/clips/:clipId/download — forces a same-origin download instead
// of opening the file's Drive/R2 page. R2 clips are fetched server-side and
// re-streamed with Content-Disposition: attachment (R2 itself doesn't set
// that header on plain object URLs); if the R2 fetch fails (object gone —
// e.g. past the 1-year retention window) we fall back to Drive the same
// way /watch does, instead of erroring out; Drive clips use the same proxy
// path as /watch, just with the attachment header added.
app.get('/api/clips/:clipId/download', async (req, res) => {
    try {
        const clip = await resolvePlayableClip(req.params.clipId);
        if (!clip) return res.status(404).json({ success: false, error: 'Clip not found' });
        const filename = `${clip.eventType || 'clip'}_over-${clip.over ?? ''}.${clip.ballInOver ?? ''}_${clip.strikerName || clip.bowlerName || ''}.mp4`.replace(/\s+/g, '-');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Type', 'video/mp4');
        if (clip.r2Url) {
            try {
                const r2Res = await fetch(clip.r2Url);
                if (r2Res.ok && r2Res.body) {
                    const { Readable } = require('stream');
                    return Readable.fromWeb(r2Res.body).pipe(res);
                }
                console.log(`R2 fetch not OK for clip ${clip._id} (status ${r2Res.status}) — falling back to Drive`);
            } catch (r2Err) {
                console.log(`R2 fetch error for clip ${clip._id}, falling back to Drive:`, r2Err.message || r2Err);
            }
            // R2 missing/failed — fall through to the Drive branch below
            // instead of returning an error, same recovery as /watch.
        }
        if (clip.driveFileId && driveClient) {
            const driveRes = await driveClient.files.get({ fileId: clip.driveFileId, alt: 'media' }, { responseType: 'stream' });
            driveRes.data.on('error', () => res.end());
            return driveRes.data.pipe(res);
        }
        res.status(202).json({ success: false, error: 'Clip is still processing — try again shortly' });
    } catch (err) {
        console.log('Clip download error:', err);
        res.status(500).json({ success: false, error: 'Could not download clip' });
    }
});

// ================================================================
// 🎞️ HIGHLIGHT COMPILATION — combines several already-finalized clips
// into ONE downloadable MP4 (Player / Team / Sixes / Fours / Wickets /
// Full-Match highlight reels). This is a PRESENTATION layer over the
// clips cutClip()/finalizeClip() above already produced — it never
// recalculates stats or touches scoring data, and it decides "which clips
// belong to this selection" using the EXACT same query shapes as the
// read-only /api/clips/* routes above, so an admin's clip reassignment
// (section 16 of the spec) is picked up automatically next time someone
// compiles — there is no second, parallel notion of ownership to keep
// in sync.
//
// Compiling can take from a few seconds (2-3 clips) to a couple of
// minutes (a full match), so this runs as a background JOB rather than
// blocking one HTTP request:
//   POST /api/highlights/compile              -> { jobId }
//   GET  /api/highlights/compile/:id/status    -> { status, progress, message }
//   GET  /api/highlights/compile/:id/download  -> streams the finished MP4
//
// Jobs live in memory only (a server restart loses an in-progress job —
// acceptable; the user just retries) and every temp file is cleaned up
// automatically, either right after download or by the sweep below —
// same "never leave temp junk behind" principle the chunk-recording code
// near the top of this file already follows.
// ================================================================
const os = require('os');
const HIGHLIGHTS_TMP_DIR = path.join(os.tmpdir(), 'scorvix-highlights');
if (!fs.existsSync(HIGHLIGHTS_TMP_DIR)) fs.mkdirSync(HIGHLIGHTS_TMP_DIR, { recursive: true });

const compileJobs = new Map(); // jobId -> { status, progress, message, matchId, outFile, workDir, included, skipped, createdAt, error }
const COMPILE_JOB_TTL_MS = 30 * 60 * 1000; // 30 min — plenty for the user to hit Download

function newCompileJobId() {
    return `hl_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}
function setCompileJob(jobId, patch) {
    const job = compileJobs.get(jobId);
    if (!job) return;
    // a cancelled job stays cancelled (its last steps may still report in)
    if (job.cancelRequested && patch.status !== 'cancelled') return;
    Object.assign(job, patch);
    if (['ready', 'error', 'cancelled'].includes(job.status) && !job.finishedAt) job.finishedAt = Date.now();
}
// Deletes a job's temp files + record. Called after a successful download
// and by the periodic sweep below for anyone who never comes back for it.
function cleanupCompileJob(jobId) {
    const job = compileJobs.get(jobId);
    if (!job) return;
    compileJobs.delete(jobId);
    if (job.abort && !['ready', 'error', 'cancelled'].includes(job.status)) { try { job.abort.abort(); } catch (e) { /* done */ } }
    if (job.outFile) fs.unlink(job.outFile, () => {});
    if (job.workDir) fs.rm(job.workDir, { recursive: true, force: true }, () => {});
}
// A finished job's file is kept COMPILE_JOB_TTL_MS from when it finished (a
// long render used to leave little time to download it); a job still running
// is left alone — a 200-clip video can take longer than that to make — unless
// it has been at it for six hours (stuck).
const COMPILE_JOB_MAX_RUN_MS = 6 * 60 * 60 * 1000;
setInterval(() => {
    const now = Date.now();
    for (const [jobId, job] of compileJobs.entries()) {
        const done = ['ready', 'error', 'cancelled'].includes(job.status);
        if (done ? now - (job.finishedAt || job.createdAt) > COMPILE_JOB_TTL_MS : now - job.createdAt > COMPILE_JOB_MAX_RUN_MS) cleanupCompileJob(jobId);
    }
}, 5 * 60 * 1000);

// Chronological order: innings, then over, then ball-in-over — the same
// fields every clip doc already carries (see serializeClip above). This is
// match order, not clip-creation order (creation order can drift slightly
// because R2/Drive uploads finish at different speeds for different clips).
// _tourneySeq is only ever set by the tournament-wide highlight routes
// below (a clip's index into that tournament's own match order); it's
// undefined/0 for every ordinary match-scoped compile, so this sort is
// 100% backward compatible with the single-match callers above.
function chronologicalClipOrder(clips) {
    return clips.slice().sort((a, b) =>
        (a._tourneySeq || 0) - (b._tourneySeq || 0) ||
        (a.innings || 1) - (b.innings || 1) ||
        (a.over || 0) - (b.over || 0) ||
        (a.ballInOver || 0) - (b.ballInOver || 0) ||
        new Date(a.createdAt || 0) - new Date(b.createdAt || 0)
    );
}
// A clip can legitimately match more than one filter (e.g. a WICKET clip
// is both "this bowler's highlights" and "Team A all wickets") — never
// let the same clip play twice inside one compiled video.
function dedupeClipsById(clips) {
    const seen = new Set();
    return clips.filter(c => {
        const id = c._id.toString();
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
    });
}

// Downloads one clip to a local temp file — R2 first, Drive fallback,
// same resolution order /watch and /download already use above. Returns
// the local path, or null if the clip is unavailable everywhere (section
// 13: the compile job skips this clip rather than failing outright).
async function downloadClipToTemp(clip, workDir, index) {
    const localPath = path.join(workDir, `clip_${String(index).padStart(4, '0')}.mp4`);
    if (clip.r2Url) {
        try {
            const r2Res = await fetch(clip.r2Url);
            if (r2Res.ok && r2Res.body) {
                const { Readable } = require('stream');
                await new Promise((resolve, reject) => {
                    const dest = fs.createWriteStream(localPath);
                    Readable.fromWeb(r2Res.body).pipe(dest);
                    dest.on('finish', resolve);
                    dest.on('error', reject);
                });
                return localPath;
            }
        } catch (err) {
            console.log(`Compile: R2 fetch failed for clip ${clip._id}, trying Drive:`, err.message || err);
        }
    }
    if (clip.driveFileId && driveClient) {
        try {
            const driveRes = await driveClient.files.get({ fileId: clip.driveFileId, alt: 'media' }, { responseType: 'stream' });
            await new Promise((resolve, reject) => {
                const dest = fs.createWriteStream(localPath);
                driveRes.data.pipe(dest);
                driveRes.data.on('error', reject);
                dest.on('finish', resolve);
                dest.on('error', reject);
            });
            return localPath;
        } catch (err) {
            console.log(`Compile: Drive fetch failed for clip ${clip._id}:`, err.message || err);
        }
    }
    return null;
}

// Concats an ordered list of local mp4 files into one output file. Tries
// ffmpeg's concat DEMUXER first (stream copy — fast, no re-encode);
// every clip in this project comes from the SAME pipeline (cutClip's
// ffmpeg step above, always re-encoded to a consistent H.264/AAC mp4), so
// the fast path covers the overwhelming majority of compilations. If
// stream-copy concat fails (a mismatched clip slipping through, e.g. from
// ClipperHelper.exe with different source settings), fall back to the
// concat FILTER, which re-encodes and tolerates mismatched inputs at the
// cost of more time.
function concatClipsToFile(localPaths, outFile, workDir) {
    return new Promise((resolve, reject) => {
        const listFile = path.join(workDir, 'concat_list.txt');
        fs.writeFileSync(listFile, localPaths.map(p => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));

        ffmpeg()
            .input(listFile)
            .inputOptions(['-f concat', '-safe 0'])
            .outputOptions(['-c copy'])
            .on('error', () => {
                const cmd = ffmpeg();
                localPaths.forEach(p => cmd.input(p));
                const filterInputs = localPaths.map((_, i) => `[${i}:v:0][${i}:a:0]`).join('');
                cmd.complexFilter(`${filterInputs}concat=n=${localPaths.length}:v=1:a=1[outv][outa]`)
                    .outputOptions(['-map [outv]', '-map [outa]'])
                    .on('error', reject)
                    .on('end', resolve)
                    .save(outFile);
            })
            .on('end', resolve)
            .save(outFile);
    });
}

// ================================================================
// 🎬 PRO EDIT — a downloaded highlights video is edited like a broadcast
// package (see highlight-edit.js): a title card with the player (or team),
// their team's badge and their figures, every clip briefly tagged with its
// event, player, over and bowler, a silent branded band wipe between clips
// (the clips' own sound is the only sound), and an end card. The viewer picks
// the shape — 16:9 (YouTube) or 9:16 (Reels / Shorts / status) — and whether
// each clip gets its animated wagon wheel (from its delivery's own shot). Each clip's edited segment is cached (by clip and
// what its tag says), so a clip that was in an earlier video costs nothing the
// next time; ffmpeg runs one at a time at low priority, so live scoring on
// this server never waits behind an edit. Anything that goes wrong falls back
// to the plain joined video — a download never fails because of the edit.
// HIGHLIGHT_PRO=0 turns it off; HIGHLIGHT_PRO_MAX_CLIPS caps how many clips
// get the full edit (a whole match of clips is joined plain, quickly).
// ================================================================
const { createHighlightEditor, cardForClip } = require('./highlight-edit');
const HIGHLIGHT_PRO_ON = process.env.HIGHLIGHT_PRO !== '0';
const HIGHLIGHT_PRO_MAX_CLIPS = Number(process.env.HIGHLIGHT_PRO_MAX_CLIPS) || 30;
let highlightEditor = null;
function getHighlightEditor() {
    if (!highlightEditor) {
        highlightEditor = createHighlightEditor({
            ffmpegPath: process.env.HIGHLIGHT_FFMPEG || ffmpegInstallerPath,
            cacheDir: path.join(HIGHLIGHTS_TMP_DIR, 'pro-cache'),
            maxHeight: Number(process.env.HIGHLIGHT_MAX_HEIGHT) || undefined,
            // ffmpegs at once (default: one per CPU this server really has but one — one on a small one)
            parallel: Number(process.env.HIGHLIGHT_PARALLEL) || undefined,
            // HIGHLIGHT_ENCODER=nvenc on a machine with an NVIDIA GPU (and HIGHLIGHT_FFMPEG pointing at an
            // ffmpeg built with NVENC): used only after a test encode works there, else x264
            encoder: process.env.HIGHLIGHT_ENCODER || undefined,
            // HIGHLIGHT_SFX=0: no sound design under the opening and the end card; HIGHLIGHT_LEVEL=0: clips at their own level
            sfx: process.env.HIGHLIGHT_SFX !== '0', level: process.env.HIGHLIGHT_LEVEL !== '0',
            log: (m) => console.log('[HIGHLIGHT-EDIT]', m)
        });
    }
    return highlightEditor;
}
// Which version of a clip's video this is: a re-cut clip (same id, new file)
// must never reuse the old clip's edited segment.
function proClipKey(c) {
    return [String(c._id), c.r2Key || c.driveFileId || '', c.r2UploadedAt || c.driveUploadedAt || '', c.clipSeconds || ''].join('|');
}
const PRO_PILL = { all: 'ALL HIGHLIGHTS', sixes: 'ALL SIXES', fours: 'ALL FOURS', boundaries: 'FOURS & SIXES', dismissals: 'DISMISSALS', wickets: 'WICKETS', other: 'MORE HIGHLIGHTS' };
const PRO_KIND = { sixes: 'SIX', fours: 'FOUR', boundaries: 'SIX', dismissals: 'WICKET', wickets: 'WICKET' };
// "4 SIXES · 2 FOURS · 1 WICKET" — what is in the video.
function proCountsLine(clips) {
    const n = { SIX: 0, FOUR: 0, WICKET: 0, CLIP: 0 };
    clips.forEach(c => { const e = String(c.eventType || '').toUpperCase(); n[e in n ? e : 'CLIP']++; });
    const part = (k, one, many) => n[k] ? `${n[k]} ${n[k] === 1 ? one : many}` : '';
    return [part('SIX', 'SIX', 'SIXES'), part('FOUR', 'FOUR', 'FOURS'), part('WICKET', 'WICKET', 'WICKETS'), part('CLIP', 'HIGHLIGHT', 'HIGHLIGHTS')].filter(Boolean).join('  ·  ');
}
// A player's name as the clips spell it (the request only carries a key).
function proPlayerName(clips, pk) {
    for (const c of clips) {
        if (c.strikerKey === pk && c.strikerName) return c.strikerName;
        if (c.bowlerKey === pk && c.bowlerName) return c.bowlerName;
        if (c.dismissedPlayerKey === pk && c.dismissedPlayerName) return c.dismissedPlayerName;
    }
    return '';
}
// The title card's name: the first name(s) small above, the surname big.
function proSplitName(name) {
    const w = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (w.length < 2) return { first: '', title: w[0] || '' };
    const cut = w.length > 2 && /^(jr|sr|ii|iii|iv)\.?$/i.test(w[w.length - 1]) ? w.length - 2 : w.length - 1;
    return { first: w.slice(0, cut).join(' '), title: w.slice(cut).join(' ') };
}
// A team as the title card shows it. Its badge only when it is an embedded
// image: a link is never fetched by the server.
function proTeam(t) {
    if (!t || !(t.name || t.short)) return null;
    const logo = /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(String(t.logoUrl || '')) ? t.logoUrl : '';
    return { name: t.name || t.short, short: t.short || '', color: t.color || '', logo };
}
// A player's figures over saved matches (one match, or a tournament's), from
// their scorecards — and the team they played for (in the latest of them).
function proPlayerFigures(matches, pk) {
    const f = { matches: 0, bat: { runs: 0, balls: 0, fours: 0, sixes: 0 }, bowl: { balls: 0, runs: 0, wickets: 0 }, team: null };
    (matches || []).forEach(m => {
        let side = null;
        ['A', 'B'].forEach(k => {
            ((m.battingCard && m.battingCard[k]) || []).forEach(b => {
                if (!b || playerKey(b.name) !== pk) return;
                side = k;
                f.bat.runs += b.runs || 0; f.bat.balls += b.balls || 0; f.bat.fours += b.fours || 0; f.bat.sixes += b.sixes || 0;
            });
            ((m.bowlingCard && m.bowlingCard[k]) || []).forEach(b => {
                if (!b || playerKey(b.name) !== pk) return;
                side = side || k;
                f.bowl.balls += (parseInt(b.overs, 10) || 0) * 6 + (b.balls || 0); f.bowl.runs += b.runs || 0; f.bowl.wickets += b.wickets || 0;
            });
        });
        if (side) { f.matches++; f.team = m['team' + side] || f.team; }
    });
    return f;
}
const proPlural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// The figures under the name (at most four): batting for a batter's video,
// bowling for a bowler's, some of both for "all" when they did both.
function proStatCells(f, category) {
    const bat = f.bat, bowl = f.bowl;
    const batted = bat.balls > 0 || bat.runs > 0, bowled = bowl.balls > 0;
    const batCells = () => [{ value: String(bat.runs), label: 'RUNS', sub: proPlural(bat.balls, 'BALL', 'BALLS') },
        { value: String(bat.sixes), label: bat.sixes === 1 ? 'SIX' : 'SIXES' }, { value: String(bat.fours), label: bat.fours === 1 ? 'FOUR' : 'FOURS' },
        ...(bat.balls > 0 ? [{ value: (bat.runs * 100 / bat.balls).toFixed(1), label: 'STRIKE RATE' }] : [])];
    const bowlCells = () => [{ value: String(bowl.wickets), label: bowl.wickets === 1 ? 'WICKET' : 'WICKETS', sub: proPlural(bowl.runs, 'RUN', 'RUNS') },
        { value: `${Math.floor(bowl.balls / 6)}.${bowl.balls % 6}`, label: 'OVERS' }, { value: (bowl.runs * 6 / bowl.balls).toFixed(2), label: 'ECONOMY' }];
    if (category === 'wickets') return bowled ? bowlCells() : [];
    if (['sixes', 'fours', 'boundaries', 'dismissals'].includes(category)) return batted ? batCells() : [];
    if (batted && bowled) return [...batCells().slice(0, 2), ...bowlCells().slice(0, 2)];
    return batted ? batCells() : bowled ? bowlCells() : [];
}
// The viewer's choices for an edited download: its shape (16:9 for YouTube,
// 9:16 for Reels / Shorts / status) and whether each clip gets its wagon wheel.
function proOptionsFrom(body) {
    const b = body || {};
    return { format: String(b.format || '') === '9:16' ? '9:16' : '16:9', wheel: b.wheel === true || b.wheel === 'true' || b.wheel === 1 || b.wheel === '1' };
}
// What each clip's wagon wheel needs from its delivery: the shot the scorer
// tapped, the runs, how a wicket fell. A clip names its delivery (deliveryId =
// the ball's ballUid); an older clip is matched on its innings, over and ball,
// and only to a delivery of its own kind. → Map clip _id → wheel data.
async function proWheelData(clips) {
    const out = new Map();
    if (!ballsCollection) return out;
    const byMatch = new Map();
    clips.forEach(c => { if (c && c.matchId) { if (!byMatch.has(c.matchId)) byMatch.set(c.matchId, []); byMatch.get(c.matchId).push(c); } });
    for (const [matchId, list] of byMatch) {
        try {
            const uids = [...new Set(list.map(c => c.deliveryId).filter(Boolean).map(String))];
            const overs = [...new Set(list.filter(c => !c.deliveryId && c.over != null).map(c => c.over))];
            const ors = [...(uids.length ? [{ ballUid: { $in: uids } }] : []), ...(overs.length ? [{ over: { $in: overs } }] : [])];
            if (!ors.length) continue;
            const balls = await ballsCollection.find({ matchId, $or: ors },
                { projection: { ballUid: 1, innings: 1, over: 1, ballInOver: 1, kind: 1, runs: 1, dismissal: 1, shot: 1, timestamp: 1 } }).toArray();
            const byUid = new Map(balls.filter(b => b.ballUid).map(b => [String(b.ballUid), b]));
            list.forEach(c => {
                const ev = String(c.eventType || '').toUpperCase();
                let b = c.deliveryId ? byUid.get(String(c.deliveryId)) : null;
                if (!b && !c.deliveryId) {
                    b = balls.filter(x => x.over === c.over && x.ballInOver === c.ballInOver && (x.innings || 1) === (c.innings || 1))
                        .filter(x => ev === 'WICKET' ? !!x.dismissal : ev === 'SIX' ? String(x.kind) === '6' : ev === 'FOUR' ? String(x.kind) === '4' : true)
                        .sort((a, z) => (z.timestamp || 0) - (a.timestamp || 0))[0] || null;
                }
                if (b) out.set(String(c._id), { event: ev, runs: b.runs || 0, how: (b.dismissal && b.dismissal.type) || c.dismissalType || '', shot: sanitizeShot(b.shot) });
            });
        } catch (e) { /* this match's clips go without a wheel */ }
    }
    return out;
}
// A team's innings (side 'A' / 'B') as figures: the score, its sixes and fours.
function proTeamCells(m, side) {
    const s = m && m['score' + side];
    if (!s || s.runs == null) return [];
    const rows = (m.battingCard && m.battingCard[side]) || [];
    const sum = (key) => rows.reduce((n, b) => n + ((b && b[key]) || 0), 0);
    return [{ value: `${s.runs || 0}/${s.wickets || 0}`, label: 'SCORE', sub: s.overs ? `${s.overs} OVERS` : '' },
        { value: String(sum('sixes')), label: 'SIXES' }, { value: String(sum('fours')), label: 'FOURS' }];
}
// The saved match a clip key (roomId or matchId) belongs to, and its tournament's name.
async function proMatchContext(matchKey) {
    if (!matchRecordsCollection || !matchKey) return {};
    try {
        const m = await matchRecordsCollection.findOne({ $or: [{ roomId: matchKey }, { matchId: matchKey }] },
            { projection: { teamA: 1, teamB: 1, matchTitle: 1, ownerUid: 1, leagueKey: 1, battingCard: 1, bowlingCard: 1, scoreA: 1, scoreB: 1, matchResultText: 1, venue: 1 } });
        if (!m) return {};
        let tournament = '';
        if (leaguesCollection && m.leagueKey && m.leagueKey !== SINGLE_MATCHES_LEAGUE_KEY) {
            const lg = await leaguesCollection.findOne({ ownerUid: m.ownerUid, leagueKey: m.leagueKey }, { projection: { displayName: 1 } });
            tournament = (lg && lg.displayName) || '';
        }
        const nm = (t) => (t && (t.name || t.short)) || '';
        const sh = (t) => (t && (t.short || t.name)) || '';
        return { teamA: nm(m.teamA), teamB: nm(m.teamB), shortA: sh(m.teamA), shortB: sh(m.teamB), title: m.matchTitle || '', tournament, result: m.matchResultText || '', rec: m };
    } catch (e) { return {}; }
}
const proVs = (a, b) => (a && b ? `${a} vs ${b}` : (a || b || ''));
// The title card of a scorecard (one match) download: who or what, the match,
// what the video holds, and the figures behind it.
async function proTitleForMatchCompile(body, matchId, clips) {
    const ctx = await proMatchContext(matchId);
    const venue = (ctx.rec && ctx.rec.venue) || '';   // the opening shows it with the match
    const type = String(body.type || '').toLowerCase();
    const category = String(body.category || '').toLowerCase();
    const team = String(body.team || '').toUpperCase();
    const side = team === 'A' || team === 'B' ? team : '';
    const teamName = side ? ctx['team' + side] : '';
    const kicker = ctx.tournament || 'MATCH HIGHLIGHTS';
    const vs = proVs(ctx.shortA, ctx.shortB);
    const line = [vs, ctx.title].filter(Boolean).join('  ·  ');
    const meta = proCountsLine(clips);
    if (type === 'player') {
        const pk = playerKey(body.playerKey);
        const fig = ctx.rec ? proPlayerFigures([ctx.rec], pk) : null;
        return { kicker, line, ...proSplitName(proPlayerName(clips, pk) || 'PLAYER'), pill: category ? PRO_PILL[category] || 'HIGHLIGHTS' : 'MATCH HIGHLIGHTS', meta,
            stats: fig ? proStatCells(fig, category) : [], team: proTeam(fig && fig.team), kind: PRO_KIND[category] || 'BRAND', venue };
    }
    const teamStats = side ? proTeamCells(ctx.rec, side) : [];
    const teamCard = side && ctx.rec ? proTeam(ctx.rec['team' + side]) : null;
    if (type === 'sixes' || type === 'fours' || type === 'wickets') {
        return { kicker, line, title: teamName || proVs(ctx.teamA, ctx.teamB) || 'MATCH HIGHLIGHTS', pill: type === 'wickets' ? 'ALL WICKETS' : PRO_PILL[type], meta,
            stats: teamStats, team: teamCard, kind: PRO_KIND[type], venue };
    }
    if (type === 'team') return { kicker, line, title: teamName || 'TEAM HIGHLIGHTS', pill: 'TEAM HIGHLIGHTS', meta, stats: teamStats, team: teamCard, kind: 'BRAND', venue };
    const both = ['A', 'B'].map(k => { const c = proTeamCells(ctx.rec, k)[0]; return c && { ...c, label: ctx['short' + k] || `TEAM ${k}` }; }).filter(Boolean);
    return { kicker, line: [ctx.title, ctx.result].filter(Boolean).join('  ·  '), title: vs || 'MATCH HIGHLIGHTS', pill: 'FULL MATCH HIGHLIGHTS', meta, stats: both,
        teams: ctx.rec ? [proTeam(ctx.rec.teamA), proTeam(ctx.rec.teamB)].filter(Boolean) : [], kind: 'BRAND', venue };
}

// Each clip's batting side as its tag shows it — the team's colour, short
// name and badge — from the clip's own match record (a wicket's batter is of
// the batting side too). → Map clip _id → { name, short, color, logo }.
async function proClipTeams(clips) {
    const out = new Map(), byMatch = new Map();
    for (const c of clips) if (c && c.matchId && (c.battingTeam === 'A' || c.battingTeam === 'B')) byMatch.set(c.matchId, null);
    for (const id of byMatch.keys()) {
        const ctx = await proMatchContext(id);
        byMatch.set(id, ctx && ctx.rec ? { A: proTeam(ctx.rec.teamA), B: proTeam(ctx.rec.teamB) } : null);
    }
    for (const c of clips) {
        const m = c && byMatch.get(c.matchId), t = m && m[c.battingTeam];
        if (t) out.set(String(c._id), t);
    }
    return out;
}

// Runs one compilation job end-to-end: order -> dedupe -> download each
// locally -> concat -> mark ready. Updates job.progress throughout so the
// frontend's polling UI (spec section 12: "Collecting clips... / Combining
// videos... 35%") reflects real work, not a fake bar.
// pro: { title } or { makeTitle(clips) }, and the viewer's { format, wheel } (proOptionsFrom) —
// edit it like a broadcast package (see PRO EDIT above);
// without it (or past HIGHLIGHT_PRO_MAX_CLIPS, or if the edit fails) the clips
// are joined plain, exactly as before.
// opts (the Highlight Studio): keepOrder — the clips' order is the
// operator's, not match order; strict — a clip that cannot be loaded or
// played fails the job, naming it (never a video quietly missing a clip),
// and the edit never falls back to a plain join; maxPro — how many clips
// still get the full edit. A job can be cancelled (job.abort).
async function runCompileJob(jobId, clipDocs, pro, opts = {}) {
    const job = compileJobs.get(jobId);
    if (!job) return;
    job.abort = new AbortController();
    // each stage's own count, for the studio's dashboard (stages can overlap:
    // the title card is made alongside the clips)
    const stageMap = {};
    const stage = (name, done, total, extra) => {
        stageMap[name] = { done, total, at: (stageMap[name] && stageMap[name].at) || Date.now(), end: done >= total ? Date.now() : null };
        setCompileJob(jobId, { stage: name, stageDone: done, stageTotal: total, stageMap, ...(extra || {}) });
    };
    const cancelled = () => { const j = compileJobs.get(jobId); return !j || j.cancelRequested; };
    const ordered = opts.keepOrder ? dedupeClipsById(clipDocs) : dedupeClipsById(chronologicalClipOrder(clipDocs));
    if (!ordered.length) {
        setCompileJob(jobId, { status: 'error', error: 'No highlights available for this selection yet.' });
        return;
    }

    const workDir = path.join(HIGHLIGHTS_TMP_DIR, jobId);
    fs.mkdirSync(workDir, { recursive: true });
    setCompileJob(jobId, { workDir, status: 'collecting', progress: 0, message: 'Collecting clips...' });

    // ⚡ Three clips at a time (they used to come one after another), kept in
    // order (match order — or the studio's own).
    const editing = !!(pro && HIGHLIGHT_PRO_ON && ordered.length <= (opts.maxPro || HIGHLIGHT_PRO_MAX_CLIPS));
    stage('collect', 0, ordered.length);
    const collectShare = editing ? 22 : 50; // the edit gets most of the bar
    const local = new Array(ordered.length).fill(null);
    let nextIdx = 0, fetched = 0;
    const fetchWorker = async () => {
        while (nextIdx < ordered.length) {
            const i = nextIdx++;
            if (cancelled()) return;
            local[i] = await downloadClipToTemp(ordered[i], workDir, i);
            fetched++;
            setCompileJob(jobId, { progress: Math.round((fetched / ordered.length) * collectShare), message: `Collecting clips... (${fetched}/${ordered.length})` });
            stage('collect', fetched, ordered.length);
        }
    };
    await Promise.all([fetchWorker(), fetchWorker(), fetchWorker()]);
    if (cancelled()) { fs.rm(workDir, { recursive: true, force: true }, () => {}); return; }
    const kept = ordered.map((clip, i) => ({ clip, file: local[i] })).filter(x => x.file);
    const localPaths = kept.map(x => x.file);
    const skipped = ordered.length - kept.length;
    // a selected clip that could not be loaded: named, and (studio) the job stops
    const clipLabel = (c) => `${String(c.eventType || 'CLIP').toUpperCase()}${c.over != null ? ` ${c.over}.${c.ballInOver}` : ''}${c.strikerName ? ` · ${c.strikerName}` : ''}`;
    const missing = ordered.map((c, i) => local[i] ? null : { clipId: String(c._id), label: clipLabel(c), reason: 'could not be downloaded' }).filter(Boolean);
    if (opts.strict && missing.length) {
        setCompileJob(jobId, { status: 'error', stage: 'collect', missing, error: `${missing.length} of the ${ordered.length} selected clips could not be loaded — ${missing.slice(0, 3).map(m => m.label).join(', ')}${missing.length > 3 ? '…' : ''}. Remove them or try again.` });
        fs.rm(workDir, { recursive: true, force: true }, () => {});
        return;
    }

    if (!localPaths.length) {
        setCompileJob(jobId, { status: 'error', error: 'None of the clips for this selection could be loaded.' });
        fs.rm(workDir, { recursive: true, force: true }, () => {});
        return;
    }

    if (editing) {
        const outFile = path.join(HIGHLIGHTS_TMP_DIR, `${jobId}.mp4`);
        const editor = getHighlightEditor();
        setCompileJob(jobId, { status: 'editing', progress: collectShare + 1,
            message: editor.queueLength() > 0 ? 'Waiting for another highlight video to finish…' : 'Editing your highlights…' });
        try {
            const title = typeof pro.makeTitle === 'function' ? await pro.makeTitle(kept.map(x => x.clip)) : (pro.title || {});
            const wheels = pro.wheel ? await proWheelData(kept.map(x => x.clip)) : null;
            const sides = await proClipTeams(kept.map(x => x.clip));
            const made = await editor.renderHighlight({
                clips: kept.map(x => {
                    const team = sides.get(String(x.clip._id)) || null;
                    return { file: x.file, clipKey: proClipKey(x.clip), card: cardForClip(x.clip, team), team, wheel: (wheels && wheels.get(String(x.clip._id))) || null };
                }),
                title, out: outFile, workDir, format: pro.format, wheel: !!pro.wheel, strict: !!opts.strict, signal: job.abort.signal,
                dropSources: !!opts.strict, // (strict never falls back to a plain join, so a clip's file can go once it is edited)
                onProgress: (f, msg) => setCompileJob(jobId, { progress: Math.min(99, collectShare + 1 + Math.round(f * (98 - collectShare))), message: msg }),
                onStage: (name, done, total) => stage(name, done, total)
            });
            if (cancelled()) { fs.unlink(outFile, () => {}); fs.rm(workDir, { recursive: true, force: true }, () => {}); return; }
            const m = made || {};
            setCompileJob(jobId, { status: 'ready', stage: 'ready', progress: 100, message: 'Download Ready', outFile, included: m.included != null ? m.included : localPaths.length,
                skipped: skipped + (m.skipped || 0), edited: true, format: pro.format === '9:16' ? '9:16' : '16:9', wheel: !!pro.wheel, renderSec: m.seconds || null, reused: m.reused == null ? null : m.reused,
                profile: m.profile ? `${m.profile.w}x${m.profile.h} ${m.profile.fps} fps` : '' });
            fs.rm(workDir, { recursive: true, force: true }, () => {});
            return;
        } catch (err) {
            fs.unlink(outFile, () => {});
            if (err && err.cancelled || cancelled()) {
                setCompileJob(jobId, { status: 'cancelled', message: 'Cancelled', error: null });
                fs.rm(workDir, { recursive: true, force: true }, () => {});
                return;
            }
            if (opts.strict) {
                const bad = (err && err.unusable || []).map(i => kept[i] && { clipId: String(kept[i].clip._id), label: clipLabel(kept[i].clip), reason: 'could not be played' }).filter(Boolean);
                console.log(`Compile job ${jobId} (studio) failed:`, err.message || err);
                setCompileJob(jobId, { status: 'error', missing: bad, error: bad.length ? `${bad.length} selected clip(s) could not be played — ${bad.slice(0, 3).map(m => m.label).join(', ')}. Remove them or try again.`
                    : `The video could not be made (${String(err.message || err).slice(0, 160)}). Try again.` });
                fs.rm(workDir, { recursive: true, force: true }, () => {});
                return;
            }
            console.log(`Compile job ${jobId}: pro edit failed, joining the clips plain instead:`, err.message || err);
        }
    }

    setCompileJob(jobId, { status: 'combining', progress: 55, message: 'Combining videos...' });
    const outFile = path.join(HIGHLIGHTS_TMP_DIR, `${jobId}.mp4`);
    const tick = setInterval(() => {
        const cur = compileJobs.get(jobId);
        if (cur && cur.status === 'combining' && cur.progress < 90) setCompileJob(jobId, { progress: cur.progress + 3, message: `Combining videos... ${cur.progress + 3}%` });
    }, 800);
    try {
        await concatClipsToFile(localPaths, outFile, workDir);
        clearInterval(tick);
        setCompileJob(jobId, { status: 'ready', progress: 100, message: 'Download Ready', outFile, included: localPaths.length, skipped });
    } catch (err) {
        clearInterval(tick);
        console.log(`Compile job ${jobId} ffmpeg error:`, err.message || err);
        setCompileJob(jobId, { status: 'error', error: 'Could not combine clips into a video.' });
    } finally {
        // Per-clip local downloads are no longer needed once concat has run
        // (success or fail) — only the finished outFile (if any) and the
        // job record stick around, same cleanup discipline as the rest of
        // the clip pipeline.
        fs.rm(workDir, { recursive: true, force: true }, () => {});
    }
}

// Resolves which clips belong to a compile request, reusing the exact
// same query shapes as the read-only clips endpoints above (never a
// second, parallel definition of "this player's"/"this team's" clips).
async function clipsForCompileRequest(body) {
    const matchId = safeMatchId(body.matchId);
    if (!matchId) return { error: 'matchId required' };
    const type = String(body.type || '').toLowerCase();

    if (type === 'player') {
        const pk = playerKey(body.playerKey);
        if (!pk) return { error: 'playerKey required' };
        // category (optional): just one kind of his clips — his fours, his
        // sixes, both, the wickets he took... (see selectPlayerHighlightClips).
        // Without one, every clip he is part of, as before.
        const category = body.category == null ? '' : String(body.category).toLowerCase();
        if (category && !PLAYER_HIGHLIGHT_CATEGORIES.includes(category)) return { error: 'Unknown category' };
        const clips = await clipsCollection.find({
            matchId, $or: [{ strikerKey: pk }, { bowlerKey: pk }, { fielderKey: pk }, { dismissedPlayerKey: pk }], ...HIGHLIGHT_VISIBLE
        }).toArray();
        return { matchId, clips: category ? selectPlayerHighlightClips(clips, pk, category) : clips };
    }
    if (type === 'team') {
        const team = String(body.team || '').toUpperCase();
        if (!team) return { error: 'team required' };
        const clips = await clipsCollection.find({ matchId, battingTeam: team, ...HIGHLIGHT_VISIBLE }).toArray();
        return { matchId, clips };
    }
    if (type === 'sixes' || type === 'fours' || type === 'wickets') {
        const team = String(body.team || '').toUpperCase();
        const eventType = type === 'sixes' ? 'SIX' : type === 'fours' ? 'FOUR' : 'WICKET';
        const query = { matchId, eventType, ...HIGHLIGHT_VISIBLE };
        if (team) query.battingTeam = team;
        const clips = await clipsCollection.find(query).toArray();
        return { matchId, clips };
    }
    if (type === 'full') {
        const clips = await clipsCollection.find({ matchId, ...HIGHLIGHT_VISIBLE }).toArray();
        return { matchId, clips };
    }
    return { error: 'Unknown compile type' };
}

// POST /api/highlights/compile  { matchId, type, playerKey?, category?, team?, format?, wheel? }
// format '9:16' | '16:9' and wheel (bool): the viewer's choices for the edited video.
// Clips are strictly matchId-scoped (section 19) — the query shapes above
// never let a request for one matchId pull in another match's clips, and
// the jobId returned here is random/unguessable and tied 1:1 to the
// matchId it was built from, so knowing a jobId for one match's download
// never exposes another match's file.
app.post('/api/highlights/compile', async (req, res) => {
    if (!clipsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        if (String((req.body || {}).type || '').toLowerCase() === 'custom') return await startStudioCompile(req, res);
        const resolved = await clipsForCompileRequest(req.body || {});
        if (resolved.error) return res.status(400).json({ success: false, error: resolved.error });
        if (!resolved.clips.length) {
            return res.json({ success: true, empty: true, message: 'No highlights available for this selection yet.' });
        }
        const jobId = newCompileJobId();
        compileJobs.set(jobId, {
            status: 'queued', progress: 0, message: 'Preparing highlights...',
            matchId: resolved.matchId, createdAt: Date.now(), included: 0, skipped: 0
        });
        const body = req.body || {};
        runCompileJob(jobId, resolved.clips, { makeTitle: (clips) => proTitleForMatchCompile(body, resolved.matchId, clips), ...proOptionsFrom(body) }).catch(err => {
            console.log(`Compile job ${jobId} crashed:`, err.message || err);
            setCompileJob(jobId, { status: 'error', error: 'Something went wrong combining these clips.' });
        });
        res.json({ success: true, jobId });
    } catch (err) {
        console.log('Compile-start error:', err);
        res.status(500).json({ success: false, error: 'Could not start highlight compilation' });
    }
});

// Room on this server's disk for a studio video before it starts (a long one
// is gigabytes): its clips (about 6 Mbit/s each), their edited copies, the
// video itself, and some to spare. → null when there is room, else { need, free } bytes.
function studioDiskShort(clips) {
    let free;
    try { const st = fs.statfsSync(HIGHLIGHTS_TMP_DIR); free = st.bavail * st.bsize; } catch (e) { return null; }
    const secs = clips.reduce((n, c) => n + (Number(c.clipSeconds) || 15), 0);
    const need = secs * 0.75 * 1048576 * 2.2 + 300 * 1048576;
    return free < need ? { need, free } : null;
}
// The Highlight Studio's render: its clips in its order, strict, kept for
// the job's lifetime. The same request while one is still running is that
// job (a double click never starts a second render).
async function startStudioCompile(req, res) {
    const who = await studioAccess(req, res);
    if (!who) return;
    const body = req.body || {};
    const r = await studioClips(body);
    if (r.error) return res.status(400).json({ success: false, error: r.error, missing: r.missing || [] });
    if (!(await studioCanOpenMatch(who, r.matchId))) return res.status(404).json({ success: false, error: 'Match not found' });
    const subject = studioSubject(body), o = proOptionsFrom(body);
    const sig = require('crypto').createHash('sha1').update(JSON.stringify({ m: r.matchId, t: !!r.tour, ids: body.clipIds, subject, o })).digest('hex');
    for (const [id, j] of compileJobs.entries()) {
        if (j.studioSig === sig && !['ready', 'error', 'cancelled'].includes(j.status)) return res.json({ success: true, jobId: id, existing: true });
    }
    const short = studioDiskShort(r.clips);
    if (short) return res.status(507).json({ success: false, error: `Not enough disk space on the server for ${r.clips.length} clips (about ${(short.need / 1073741824).toFixed(1)} GB needed, ${(short.free / 1073741824).toFixed(1)} GB free). Render fewer clips at a time.` });
    const running = [...compileJobs.values()].filter(j => j.studio && !['ready', 'error', 'cancelled'].includes(j.status)).length;
    if (running >= HIGHLIGHT_STUDIO_MAX_JOBS) return res.status(429).json({ success: false, busy: true, error: `${running} studio videos are being made right now — start this one when one of them is done.` });
    const jobId = newCompileJobId();
    compileJobs.set(jobId, { status: 'queued', stage: 'prepare', progress: 0, message: 'Preparing clips…', matchId: r.matchId, createdAt: Date.now(), startedAt: Date.now(),
        included: 0, skipped: 0, total: r.clips.length, studio: true, keep: true, studioSig: sig, stages: STUDIO_STAGES, ownerUid: who.uid });
    runCompileJob(jobId, r.clips, { makeTitle: (clips) => studioTitle(subject, r, clips), ...o },
        { keepOrder: true, strict: true, maxPro: HIGHLIGHT_STUDIO_MAX_CLIPS }).catch(err => {
        console.log(`Studio job ${jobId} crashed:`, err.message || err);
        setCompileJob(jobId, { status: 'error', error: 'Something went wrong making this video — try again.' });
    });
    res.json({ success: true, jobId });
}

// GET /api/highlights/compile/:jobId/status
app.get('/api/highlights/compile/:jobId/status', (req, res) => {
    const job = compileJobs.get(req.params.jobId);
    if (!job) return res.status(404).json({ success: false, error: 'Job not found or expired' });
    res.json({
        success: true, status: job.status, progress: job.progress, message: job.message,
        error: job.error || null, included: job.included, skipped: job.skipped,
        edited: !!job.edited, // titles & transitions were added (the pro edit)
        format: job.edited ? job.format || '16:9' : null, wheel: !!(job.edited && job.wheel),
        // the studio's dashboard: the stage really running and how far it is, the clock, what was missing
        stage: job.stage || null, stageDone: job.stageDone == null ? null : job.stageDone, stageTotal: job.stageTotal == null ? null : job.stageTotal,
        total: job.total || null, studio: !!job.studio, elapsedMs: Date.now() - (job.startedAt || job.createdAt),
        renderSec: job.renderSec || null, reused: job.reused == null ? null : job.reused, profile: job.profile || null, missing: job.missing || [],
        stageMap: job.stageMap || null
    });
});

// GET /api/highlights/compile/:jobId/download?name=... — streams the
// finished MP4, then cleans up (temp file + job record) once the response
// finishes — generated files are never kept around past this (section 11).
app.get('/api/highlights/compile/:jobId/download', (req, res) => {
    const job = compileJobs.get(req.params.jobId);
    if (!job || job.status !== 'ready' || !job.outFile || !fs.existsSync(job.outFile)) {
        return res.status(404).json({ success: false, error: 'Highlight file not ready or has expired' });
    }
    // job.kind === 'zip' only for the "download all players" tournament
    // package below (runAllPlayersZipJob) — every other compile job in
    // this file produces a plain .mp4, so the default stays mp4.
    const isZip = job.kind === 'zip';
    const ext = isZip ? 'zip' : 'mp4';
    const defaultName = isZip ? 'AllSportsLive_Tournament_Player_Highlights' : 'highlights';
    // ?inline=1 — the Highlight Studio's player watches a studio video in the
    // page: served with byte ranges (so it can be seeked), not as an
    // attachment, and the file stays (a studio video is kept until its job
    // expires). Every other download is unchanged.
    if (req.query.inline === '1' && job.keep && !isZip) {
        return res.sendFile(job.outFile, { headers: { 'Content-Type': 'video/mp4', 'Cache-Control': 'private, no-store' } }, (err) => {
            if (err && !res.headersSent) res.status(404).json({ success: false, error: 'Highlight file not ready or has expired' });
        });
    }
    const filename = `${req.query.name || defaultName}.${ext}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', isZip ? 'application/zip' : 'video/mp4');
    const stream = fs.createReadStream(job.outFile);
    stream.pipe(res);
    // (a studio video stays until its job expires: it may be downloaded again)
    stream.on('close', () => { if (!job.keep) cleanupCompileJob(req.params.jobId); });
    stream.on('error', () => { try { res.end(); } catch (e) {} });
});


// ================================================================
// 🎛️ HIGHLIGHT STUDIO (highlight-studio.html) — the operator builds ONE
// highlights package from a match's clips: picks them (filters, search),
// orders them by hand, picks the shape and the wheel, and watches the real
// render. Built on the same pieces as every download above — the same
// visible-clip query (HIGHLIGHT_VISIBLE), the same R2-then-Drive fetch, the
// same pro edit (highlight-edit.js) and its segment cache — so nothing here
// is a second notion of which clips a match has.
//   GET  /api/highlights/studio/:matchId           the match (teams, logos,
//        colours, tournament) and every visible clip, in ball order
//   POST /api/highlights/compile { type:'custom', clipIds:[…in play order],
//        subject:{ type, playerKey, category, team }, format, wheel }
//   POST /api/highlights/compile/:jobId/cancel      stops it, frees the CPU
//   POST /api/highlights/title  { matchId, subject, clipIds }  the verified
//        words and figures for the title card and the thumbnails
//   GET  /api/highlights/frames/:clipId            stills from the clip,
//        sharpest first, for a thumbnail's photo
// A studio job is strict: a selected clip that cannot be loaded or played
// fails the job, naming it — never a video quietly missing a clip. Its
// video is kept for the job's lifetime (download it more than once).
// ================================================================
const HIGHLIGHT_STUDIO_MAX_CLIPS = Number(process.env.HIGHLIGHT_STUDIO_MAX_CLIPS) || 400;
// the stages a job goes through, as the studio's dashboard lists them
const STUDIO_STAGES = ['prepare', 'collect', 'probe', 'assets', 'intro', 'clips', 'outro', 'encode', 'validate', 'ready'];
// studio videos being made at once (each is a long, CPU-heavy job)
const HIGHLIGHT_STUDIO_MAX_JOBS = Number(process.env.HIGHLIGHT_STUDIO_MAX_JOBS) || 2;

// The studio is an operator's tool: a verified sign-in (Firebase ID token)
// of one of the accounts that may manage tournaments (the same ones as
// everywhere else — never a uid or email the page just states). → the
// decoded token, or null (the response has been sent).
async function studioAccess(req, res) {
    const decoded = await verifyIdTokenFull(extractIdToken(req));
    if (!decoded) { res.status(401).json({ success: false, signIn: true, error: 'Sign in to use the Highlight Studio' }); return null; }
    if (!isAuthorizedCreatorEmail(decoded.email)) { res.status(403).json({ success: false, error: 'This account cannot use the Highlight Studio' }); return null; }
    return decoded;
}
// A private tournament's match (or a private creator's own match) only for
// its creator — the same rule as the public portal.
async function studioCanOpenMatch(decoded, matchId) {
    if (!matchRecordsCollection || !matchId) return true;
    const rec = await matchRecordsCollection.findOne({ $or: [{ roomId: matchId }, { matchId }] }, { projection: { ownerUid: 1, leagueKey: 1 } });
    if (!rec || !rec.ownerUid || rec.ownerUid === decoded.uid) return true;
    if (leaguesCollection && rec.leagueKey && rec.leagueKey !== SINGLE_MATCHES_LEAGUE_KEY) {
        const lg = await leaguesCollection.findOne({ ownerUid: rec.ownerUid, leagueKey: rec.leagueKey });
        if (lg) return !(await isPrivateLeagueDoc(lg));
    }
    return !isPrivateCreatorEmail(await getVerifiedEmailForUid(rec.ownerUid));
}

// The tournament a studio match is part of — its creator's league (never the
// "single matches" list) — and every saved match of it in the order they
// were saved, each with the key its clips carry (roomId, else matchId).
// → { name, matches, keys } | null
async function studioTournamentOf(matchKey) {
    if (!matchRecordsCollection || !leaguesCollection || !matchKey) return null;
    const rec = await matchRecordsCollection.findOne({ $or: [{ roomId: matchKey }, { matchId: matchKey }] }, { projection: { ownerUid: 1, leagueKey: 1 } });
    if (!rec || !rec.ownerUid || !rec.leagueKey || rec.leagueKey === SINGLE_MATCHES_LEAGUE_KEY || rec.leagueKey === leagueKeyFor(SINGLE_MATCHES_LEAGUE_KEY)) return null;
    const lg = await leaguesCollection.findOne({ ownerUid: rec.ownerUid, leagueKey: rec.leagueKey }, { projection: { displayName: 1 } });
    if (!lg) return null;
    // the league's matches as getLeagueMatches() lists them, with only what the
    // studio reads (the scorecards, never the innings archive)
    const all = await matchRecordsCollection.find({ ownerUid: rec.ownerUid, leagueKey: rec.leagueKey },
        { projection: { roomId: 1, matchId: 1, teamA: 1, teamB: 1, matchTitle: 1, matchResultText: 1, venue: 1, battingCard: 1, bowlingCard: 1, scoreA: 1, scoreB: 1, savedAt: 1 } })
        .sort({ savedAt: 1 }).toArray();
    const seen = new Set(), matches = [];
    for (const m of all) {
        const key = m.roomId || m.matchId;
        if (!key || seen.has(key)) continue;
        seen.add(key); matches.push(m);
    }
    return { name: lg.displayName || '', matches, keys: matches.map(m => m.roomId || m.matchId) };
}
// A tournament's match as the studio lists it: "GSC vs DYP · Final".
function studioMatchLabel(m) {
    const sh = (t) => (t && (t.short || t.name)) || '';
    return [proVs(sh(m.teamA), sh(m.teamB)), m.matchTitle].filter(Boolean).join(' · ') || 'Match';
}

app.get('/api/highlights/studio/:matchId', async (req, res) => {
    if (!clipsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const matchId = safeMatchId(req.params.matchId);
    if (!matchId) return res.status(400).json({ success: false, error: 'matchId required' });
    try {
        const who = await studioAccess(req, res);
        if (!who) return;
        if (!(await studioCanOpenMatch(who, matchId))) return res.status(404).json({ success: false, error: 'Match not found' });
        // ?scope=tournament: every match of this match's tournament — each
        // player's clips from all of them, in the order the matches were played
        const tour = await studioTournamentOf(matchId);
        const wholeTournament = req.query.scope === 'tournament';
        if (wholeTournament && !tour) return res.status(400).json({ success: false, error: 'This match is not part of a tournament' });
        const keys = wholeTournament ? tour.keys : [matchId];
        const clips = await clipsCollection.find({ matchId: { $in: keys }, ...HIGHLIGHT_VISIBLE }).sort({ innings: 1, over: 1, ballInOver: 1, _id: 1 }).limit(wholeTournament ? 6000 : 2000).toArray();
        for (const key of keys) { const mine = clips.filter(c => c.matchId === key); if (mine.length) await backfillClipInnings(key, mine); }
        if (wholeTournament) {
            const order = new Map(keys.map((k, i) => [k, i]));
            clips.sort((a, b) => (order.get(a.matchId) - order.get(b.matchId)) || ((a.innings || 1) - (b.innings || 1)) || ((a.over || 0) - (b.over || 0)) || ((a.ballInOver || 0) - (b.ballInOver || 0)) || String(a._id).localeCompare(String(b._id)));
        }
        const ctx = await proMatchContext(matchId);
        const rec = ctx.rec || null;
        // how each team shows its logo (Teams in the panel: Sticker / Circle and
        // its backing colour) lives in the panel's saved state, not the record
        let live = {};
        try {
            const snap = matchPanelStatesCollection ? await matchPanelStatesCollection.findOne({ matchId }) : null;
            live = (snap && snap.state) || {};
        } catch (e) { /* the default look */ }
        const team = (t, k) => {
            if (!t) return null;
            const lt = live['team' + k] || {};
            const same = lt.logoUrl && lt.logoUrl === t.logoUrl;
            return { name: t.name || t.short || '', short: t.short || '', color: t.color || '', logo: (proTeam(t) || {}).logo || '',
                logoStyle: same && lt.logoStyle === 'circle' ? 'circle' : 'sticker', logoBg: same && /^#[0-9a-f]{6}$/i.test(lt.logoBg || '') ? lt.logoBg : '#ffffff' };
        };
        res.json({
            success: true,
            match: { matchId, title: ctx.title || '', tournament: ctx.tournament || '', result: ctx.result || '', venue: (rec && rec.venue) || '',
                teams: { A: team(rec && rec.teamA, 'A'), B: team(rec && rec.teamB, 'B') } },
            // which clips: this match's, or (scope=tournament) the whole tournament's
            scope: wholeTournament ? 'tournament' : 'match',
            // the tournament this match is part of (null for a single match): its
            // matches, in order, and every team in it with its colour and badge
            tournament: tour ? (() => {
                const teams = new Map();
                tour.matches.forEach(m => [m.teamA, m.teamB].forEach(t => { const T = proTeam(t); if (T && !teams.has(T.name)) teams.set(T.name, T); }));
                return { name: tour.name, matches: tour.matches.map((m, i) => ({ key: tour.keys[i], label: studioMatchLabel(m), title: m.matchTitle || '', result: m.matchResultText || '', venue: m.venue || '',
                    teamA: (proTeam(m.teamA) || {}).name || '', teamB: (proTeam(m.teamB) || {}).name || '' })), teams: [...teams.values()] };
            })() : null,
            clips: clips.map(c => {
                const out = { ...serializeClip(c), keys: { striker: c.strikerKey || null, bowler: c.bowlerKey || null, fielder: c.fielderKey || null, dismissed: c.dismissedPlayerKey || null } };
                if (wholeTournament) {
                    // the clip's own match and its batting side's team (A and B are that match's)
                    const m = tour.matches[tour.keys.indexOf(c.matchId)];
                    const T = m && (c.battingTeam === 'A' || c.battingTeam === 'B') ? proTeam(m['team' + c.battingTeam]) : null;
                    out.matchLabel = m ? studioMatchLabel(m) : '';
                    out.team = T ? { name: T.name, short: T.short, color: T.color } : null;
                }
                return out;
            }),
            // the edit's own lengths (s, at 30 fps): the opening and the end card, for the timeline's estimate
            // and how this server edits: its encoder, how many clips at once
            edit: (() => { const e = getHighlightEditor(), f = e.cardFrames({ fps: 30 }); return { intro: f.intro / 30, outro: f.outro / 30, encoder: e.encoder, parallel: e.parallel }; })()
        });
    } catch (err) {
        console.log('Highlight studio load error:', err);
        res.status(500).json({ success: false, error: 'Could not load this match\'s clips' });
    }
});

// The clips a studio request names, in the order it names them: every one
// this match's, visible, and named once. → { clips } | { error }
async function studioClips(body) {
    const matchId = safeMatchId(body.matchId);
    if (!matchId) return { error: 'matchId required' };
    const ids = Array.isArray(body.clipIds) ? body.clipIds.map(String) : [];
    if (!ids.length) return { error: 'Pick at least one clip' };
    if (ids.length > HIGHLIGHT_STUDIO_MAX_CLIPS) return { error: `At most ${HIGHLIGHT_STUDIO_MAX_CLIPS} clips in one video` };
    if (new Set(ids).size !== ids.length) return { error: 'A clip is in the list twice' };
    const { ObjectId } = require('mongodb');
    const oids = [];
    for (const id of ids) { if (!ObjectId.isValid(id)) return { error: `Unknown clip ${id}` }; oids.push(new ObjectId(id)); }
    // scope 'tournament': a clip of any match of this match's tournament
    let keys = [matchId], tour = null;
    if (String(body.scope || '') === 'tournament') {
        tour = await studioTournamentOf(matchId);
        if (!tour) return { error: 'This match is not part of a tournament' };
        keys = tour.keys;
    }
    const found = await clipsCollection.find({ _id: { $in: oids }, matchId: { $in: keys }, ...HIGHLIGHT_VISIBLE }).toArray();
    const byId = new Map(found.map(c => [String(c._id), c]));
    const missing = ids.filter(id => !byId.has(id));
    if (missing.length) return { error: `${missing.length} of the selected clips are not this ${tour ? 'tournament' : 'match'}'s highlights any more`, missing };
    return { matchId, clips: ids.map(id => byId.get(id)), tour };
}
// What the title card / thumbnails are about: a player (and which of their
// clips), a team, or the whole match — the same subject shapes as the
// scorecard downloads.
function studioSubject(body) {
    const s = (body && body.subject) || {};
    const type = ['player', 'team', 'sixes', 'fours', 'wickets', 'full'].includes(String(s.type)) ? String(s.type) : 'full';
    return { type, playerKey: s.playerKey || '', category: PLAYER_HIGHLIGHT_CATEGORIES.includes(String(s.category || '')) ? String(s.category) : '', team: String(s.team || '').toUpperCase(),
        teamName: String(s.teamName || '').trim().slice(0, 80) };
}
// A headline for the thumbnails from what the clips really are (never a
// claim the clips do not show) — the operator can change it.
function studioHeadline(subject, clips, tournament) {
    const n = { SIX: 0, FOUR: 0, WICKET: 0 };
    clips.forEach(c => { const e = String(c.eventType || '').toUpperCase(); if (e in n) n[e]++; });
    const only = (k) => Object.keys(n).every(x => x === k ? n[x] > 0 : n[x] === 0);
    const pl = (v, one, many) => `${v} ${v === 1 ? one : many}`;
    if (only('SIX')) return n.SIX >= 2 ? pl(n.SIX, 'SIX', 'SIXES') : 'MAXIMUM';
    if (only('FOUR')) return n.FOUR >= 2 ? pl(n.FOUR, 'FOUR', 'FOURS') : 'BOUNDARY';
    if (only('WICKET')) return subject.type === 'player' && subject.category === 'wickets' ? (n.WICKET >= 2 ? `${pl(n.WICKET, 'WICKET', 'WICKETS')}` : 'WICKET') : (n.WICKET >= 2 ? pl(n.WICKET, 'WICKET', 'WICKETS') : 'WICKET');
    if (n.SIX && n.FOUR && !n.WICKET) return 'SIXES & FOURS';
    if (subject.type === 'player') return subject.category === 'wickets' ? 'BOWLING HIGHLIGHTS' : 'BATTING HIGHLIGHTS';
    if (subject.type === 'team') return 'TEAM HIGHLIGHTS';
    return tournament ? 'TOURNAMENT HIGHLIGHTS' : 'MATCH HIGHLIGHTS';
}
// The title card of a studio video over a whole tournament: the player's
// (or the team's, or the tournament's) figures over every match of it, from
// the saved scorecards — never one match's.
function proTitleForStudioTournament(subject, tour, clips) {
    const kicker = tour.name || 'TOURNAMENT HIGHLIGHTS', meta = proCountsLine(clips);
    const nm = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    if (subject.type === 'player') {
        const pk = playerKey(subject.playerKey);
        const fig = proPlayerFigures(tour.matches, pk);
        const opp = [...new Set(tour.matches.map(m => opponentLabelForPlayer(m, pk)).filter(Boolean))];
        const line = [nm(fig.matches, 'MATCH', 'MATCHES'), opp.length && opp.length <= 4 ? 'vs ' + opp.join(', ') : ''].filter(Boolean).join('  ·  ');
        return { kicker, line, ...proSplitName(proPlayerName(clips, pk) || 'PLAYER'), pill: subject.category ? PRO_PILL[subject.category] || 'TOURNAMENT HIGHLIGHTS' : 'TOURNAMENT HIGHLIGHTS', meta,
            stats: proStatCells(fig, subject.category), team: proTeam(fig.team), kind: PRO_KIND[subject.category] || 'BRAND', venue: '', matches: fig.matches };
    }
    if (subject.type === 'team' && subject.teamName) {
        const tn = subject.teamName, isIt = (t) => !!t && (t.name === tn || t.short === tn);
        let runs = 0, sixes = 0, fours = 0, team = null, n = 0;
        tour.matches.forEach(m => {
            const side = isIt(m.teamA) ? 'A' : isIt(m.teamB) ? 'B' : null;
            if (!side) return;
            n++; team = m['team' + side];
            runs += (m['score' + side] && m['score' + side].runs) || 0;
            ((m.battingCard && m.battingCard[side]) || []).forEach(b => { sixes += (b && b.sixes) || 0; fours += (b && b.fours) || 0; });
        });
        return { kicker, line: nm(n, 'MATCH', 'MATCHES'), title: tn, pill: 'TEAM HIGHLIGHTS', meta,
            stats: n ? [{ value: String(n), label: n === 1 ? 'MATCH' : 'MATCHES' }, { value: String(runs), label: 'RUNS' }, { value: String(sixes), label: 'SIXES' }, { value: String(fours), label: 'FOURS' }] : [],
            team: proTeam(team), kind: 'BRAND', venue: '', matches: n };
    }
    let sixes = 0, fours = 0;
    tour.matches.forEach(m => ['A', 'B'].forEach(k => ((m.battingCard && m.battingCard[k]) || []).forEach(b => { sixes += (b && b.sixes) || 0; fours += (b && b.fours) || 0; })));
    const n = tour.matches.length;
    return { kicker: 'TOURNAMENT HIGHLIGHTS', line: nm(n, 'MATCH', 'MATCHES'), title: tour.name || 'TOURNAMENT', pill: 'TOURNAMENT HIGHLIGHTS', meta,
        stats: [{ value: String(n), label: n === 1 ? 'MATCH' : 'MATCHES' }, { value: String(sixes), label: 'SIXES' }, { value: String(fours), label: 'FOURS' }], teams: [], kind: 'BRAND', venue: '', matches: n };
}
// The title card of a studio video: one match's, or the whole tournament's.
function studioTitle(subject, r, clips) {
    return r.tour ? proTitleForStudioTournament(subject, r.tour, clips) : proTitleForMatchCompile(subject, r.matchId, clips);
}
app.post('/api/highlights/title', async (req, res) => {
    if (!clipsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const who = await studioAccess(req, res);
        if (!who) return;
        const body = req.body || {};
        const r = await studioClips(body);
        if (r.error) return res.status(400).json({ success: false, error: r.error, missing: r.missing || [] });
        if (!(await studioCanOpenMatch(who, r.matchId))) return res.status(404).json({ success: false, error: 'Match not found' });
        const subject = studioSubject(body);
        const title = await studioTitle(subject, r, r.clips);
        const n = { SIX: 0, FOUR: 0, WICKET: 0, CLIP: 0 };
        r.clips.forEach(c => { const e = String(c.eventType || '').toUpperCase(); n[e in n ? e : 'CLIP']++; });
        res.json({ success: true, title, counts: { sixes: n.SIX, fours: n.FOUR, wickets: n.WICKET, other: n.CLIP, total: r.clips.length }, headline: studioHeadline(subject, r.clips, !!r.tour),
            scope: r.tour ? 'tournament' : 'match' });
    } catch (err) {
        console.log('Highlight title error:', err);
        res.status(500).json({ success: false, error: 'Could not read the match for the title' });
    }
});

// 📸 Stills from one clip for a thumbnail's photo: a handful of frames from
// the part of the clip the shot is in (the clip ends a few seconds after
// the scorer's press, made once the ball is dead), each scored for
// sharpness (the variance of its edges, on a small grey copy — a blurred
// frame of a fast shot scores low), sharpest first. Cached per clip
// version; one clip at a time on this server.
const STUDIO_FRAMES_DIR = path.join(HIGHLIGHTS_TMP_DIR, 'frames');
fs.mkdirSync(STUDIO_FRAMES_DIR, { recursive: true });
let studioFrameChain = Promise.resolve();
function studioFfmpeg(args, opts = {}) {
    return new Promise((resolve, reject) => {
        const { spawn } = require('child_process');
        const p = spawn(ffmpegInstallerPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
        const out = [];
        let err = '';
        p.stdout.on('data', (d) => out.push(d));
        p.stderr.on('data', (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
        const t = setTimeout(() => p.kill('SIGKILL'), opts.timeoutMs || 60000);
        p.on('error', (e) => { clearTimeout(t); reject(e); });
        p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(err.trim().slice(-400) || `ffmpeg exit ${code}`)); });
    });
}
async function studioSharpness(file) {
    // 160 x 90 grey: the mean squared Laplacian
    const raw = await studioFfmpeg(['-i', file, '-vf', 'scale=160:90,format=gray', '-f', 'rawvideo', 'pipe:1']);
    const W = 160, H = 90;
    if (raw.length < W * H) return 0;
    let sum = 0, n = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        const i = y * W + x, l = 4 * raw[i] - raw[i - 1] - raw[i + 1] - raw[i - W] - raw[i + W];
        sum += l * l; n++;
    }
    return Math.round(sum / n);
}
app.get('/api/highlights/frames/:clipId', async (req, res) => {
    if (!clipsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const { ObjectId } = require('mongodb');
        if (!ObjectId.isValid(req.params.clipId)) return res.status(400).json({ success: false, error: 'Unknown clip' });
        const who = await studioAccess(req, res);
        if (!who) return;
        const clip = await clipsCollection.findOne({ _id: new ObjectId(req.params.clipId), ...HIGHLIGHT_VISIBLE });
        if (!clip || !(await studioCanOpenMatch(who, clip.matchId))) return res.status(404).json({ success: false, error: 'Unknown clip' });
        const n = Math.max(2, Math.min(8, parseInt(req.query.n, 10) || 6));
        const key = require('crypto').createHash('sha1').update(proClipKey(clip) + '|' + n).digest('hex');
        const dir = path.join(STUDIO_FRAMES_DIR, key), index = path.join(dir, 'index.json');
        if (!fs.existsSync(index)) {
            const job = studioFrameChain.then(async () => {
                if (fs.existsSync(index)) return;
                const work = fs.mkdtempSync(path.join(HIGHLIGHTS_TMP_DIR, 'fr-'));
                try {
                    const file = await downloadClipToTemp(clip, work, 0);
                    if (!file) throw new Error('This clip could not be loaded');
                    const info = await getHighlightEditor().probe(file);
                    if (!info) throw new Error('This clip could not be read');
                    // the shot: from a third of the way in to a little before the end
                    const a = Math.max(0, info.duration * 0.3), b = Math.max(a + 0.5, info.duration - 1.6);
                    const tmp = fs.mkdtempSync(path.join(STUDIO_FRAMES_DIR, 'tmp-'));
                    const frames = [];
                    for (let i = 0; i < n; i++) {
                        const t = a + (b - a) * (n === 1 ? 0.5 : i / (n - 1));
                        const f = path.join(tmp, `f${i}.jpg`);
                        await studioFfmpeg(['-ss', t.toFixed(2), '-i', file, '-frames:v', '1', '-vf', "scale='min(1920,iw)':-2", '-q:v', '2', f]);
                        frames.push({ t: Math.round(t * 100) / 100, file: `f${i}.jpg`, score: await studioSharpness(f), w: info.width, h: info.height });
                    }
                    frames.sort((x, y) => y.score - x.score);
                    fs.writeFileSync(path.join(tmp, 'index.json'), JSON.stringify({ frames, duration: info.duration }));
                    fs.rmSync(dir, { recursive: true, force: true });
                    fs.renameSync(tmp, dir);
                } finally {
                    fs.rm(work, { recursive: true, force: true }, () => {});
                }
            });
            studioFrameChain = job.catch(() => {});
            await job;
        }
        const meta = JSON.parse(fs.readFileSync(index, 'utf8'));
        const now = new Date();
        try { fs.utimesSync(dir, now, now); } catch (e) { /* best effort */ }
        res.json({ success: true, duration: meta.duration, frames: meta.frames.map(f => ({ t: f.t, score: f.score, w: f.w, h: f.h,
            dataUrl: 'data:image/jpeg;base64,' + fs.readFileSync(path.join(dir, f.file)).toString('base64') })) });
    } catch (err) {
        console.log('Highlight frames error:', err.message || err);
        res.status(500).json({ success: false, error: err.message || 'Could not take stills from this clip' });
    }
});
// old stills go after a day
setInterval(() => {
    try {
        const now = Date.now();
        fs.readdirSync(STUDIO_FRAMES_DIR).forEach(n => {
            const f = path.join(STUDIO_FRAMES_DIR, n);
            try { if (now - fs.statSync(f).mtimeMs > 24 * 3600 * 1000) fs.rm(f, { recursive: true, force: true }, () => {}); } catch (e) { /* gone */ }
        });
    } catch (e) { /* best effort */ }
}, 60 * 60 * 1000);

// 🖼️ The studio's thumbnails, kept for the match (any device can reopen
// them). One per match · subject · design · shape: saving again replaces it.
//   POST   /api/highlights/thumbs/:matchId?subject=&mode=&variation=&format=&name=&headline=
//          body: the JPEG itself (Content-Type: image/jpeg), 1920x1080 or 1080x1920
//   GET    /api/highlights/thumbs/:matchId            the list (no pictures)
//   GET    /api/highlights/thumbs/file/:token.jpg     one picture (its token is its key)
//   DELETE /api/highlights/thumbs/:matchId/:token
const STUDIO_THUMB_MAX_BYTES = 6 * 1048576;
// a JPEG's size from its frame header (SOF0-3) → { w, h } or null
function jpegSize(buf) {
    if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
    for (let i = 2; i + 9 < buf.length;) {
        if (buf[i] !== 0xff) { i++; continue; }
        const m = buf[i + 1], len = buf.readUInt16BE(i + 2);
        if (m >= 0xc0 && m <= 0xc3) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
        i += 2 + len;
    }
    return null;
}
const thumbBytes = (b) => { if (!b) return null; if (Buffer.isBuffer(b)) return b; const raw = Buffer.from(b.buffer || []); return typeof b.length === 'function' ? raw.subarray(0, b.length()) : raw; };
const thumbOut = (d) => ({ token: d.token, key: d.key, subject: d.subject, mode: d.mode, variation: d.variation, format: d.format, name: d.name, headline: d.headline || '',
    width: d.width, height: d.height, bytes: d.bytes, storage: d.storage, createdAt: d.createdAt, updatedAt: d.updatedAt, url: `/api/highlights/thumbs/file/${d.token}.jpg` });
app.post('/api/highlights/thumbs/:matchId', express.raw({ type: 'image/jpeg', limit: STUDIO_THUMB_MAX_BYTES }), async (req, res) => {
    if (!highlightThumbsCollection) return res.status(503).json({ success: false, error: 'Thumbnails cannot be kept on the server right now' });
    try {
        const who = await studioAccess(req, res);
        if (!who) return;
        const matchId = safeMatchId(req.params.matchId);
        if (!matchId || !(await studioCanOpenMatch(who, matchId))) return res.status(404).json({ success: false, error: 'Match not found' });
        const q = req.query || {};
        const mode = q.mode === 'photo' ? 'photo' : q.mode === 'graphic' ? 'graphic' : null;
        const variation = [1, 2, 3].includes(Number(q.variation)) ? Number(q.variation) : null;
        const format = q.format === '9:16' ? '9:16' : q.format === '16:9' ? '16:9' : null;
        const subject = String(q.subject || 'full').slice(0, 120);
        if (!mode || !variation || !format) return res.status(400).json({ success: false, error: 'mode, variation and format required' });
        const buf = Buffer.isBuffer(req.body) ? req.body : null;
        const size = jpegSize(buf);
        const want = format === '9:16' ? { w: 1080, h: 1920 } : { w: 1920, h: 1080 };
        if (!size) return res.status(400).json({ success: false, error: 'Not a JPEG picture' });
        if (size.w !== want.w || size.h !== want.h) return res.status(400).json({ success: false, error: `A ${format} thumbnail is ${want.w} x ${want.h} (this one is ${size.w} x ${size.h})` });
        const key = [matchId, subject, mode, variation, format].join('|');
        const old = await highlightThumbsCollection.findOne({ key });
        const token = (old && old.token) || require('crypto').randomBytes(16).toString('hex');
        const name = String(q.name || `AllSportsLive_${mode}_Variation${variation}_${format === '9:16' ? '9x16' : '16x9'}.jpg`).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 140);
        const now = new Date();
        const doc = { key, token, matchId, subject, mode, variation, format, name, headline: String(q.headline || '').slice(0, 60), width: size.w, height: size.h,
            bytes: buf.length, ownerUid: who.uid, updatedAt: now, createdAt: (old && old.createdAt) || now };
        if (r2Client && R2_BUCKET_NAME) {
            const r2Key = `highlight-thumbs/${matchId}/${token}.jpg`;
            await r2Client.send(new PutObjectCommand({ Bucket: R2_BUCKET_NAME, Key: r2Key, Body: buf, ContentLength: buf.length, ContentType: 'image/jpeg', CacheControl: 'no-cache' }));
            Object.assign(doc, { storage: 'r2', r2Key, data: null });
        } else {
            const { Binary } = require('mongodb');
            Object.assign(doc, { storage: 'db', r2Key: null, data: new Binary(buf) });
        }
        await highlightThumbsCollection.replaceOne({ key }, doc, { upsert: true });
        res.json({ success: true, thumb: thumbOut(doc) });
    } catch (err) {
        console.log('Highlight thumbnail save error:', err.message || err);
        res.status(500).json({ success: false, error: 'Could not keep this thumbnail on the server' });
    }
});
app.get('/api/highlights/thumbs/file/:file', async (req, res) => {
    if (!highlightThumbsCollection) return res.status(404).end();
    try {
        const token = String(req.params.file || '').replace(/\.jpg$/i, '');
        if (!/^[0-9a-f]{32}$/.test(token)) return res.status(404).end();
        const d = await highlightThumbsCollection.findOne({ token });
        if (!d) return res.status(404).end();
        let body = null;
        if (d.storage === 'r2' && r2Client && R2_BUCKET_NAME && d.r2Key) {
            const obj = await r2Client.send(new GetObjectCommand({ Bucket: R2_BUCKET_NAME, Key: d.r2Key }));
            body = Buffer.from(await obj.Body.transformToByteArray());
        } else body = thumbBytes(d.data);
        if (!body) return res.status(404).end();
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'private, no-cache');
        if (req.query.download) res.setHeader('Content-Disposition', `attachment; filename="${String(d.name).replace(/[^A-Za-z0-9_.-]/g, '_')}"`);
        res.end(body);
    } catch (err) {
        console.log('Highlight thumbnail read error:', err.message || err);
        res.status(500).end();
    }
});
app.get('/api/highlights/thumbs/:matchId', async (req, res) => {
    if (!highlightThumbsCollection) return res.json({ success: true, thumbs: [], unavailable: true });
    try {
        const who = await studioAccess(req, res);
        if (!who) return;
        const matchId = safeMatchId(req.params.matchId);
        if (!matchId || !(await studioCanOpenMatch(who, matchId))) return res.status(404).json({ success: false, error: 'Match not found' });
        const list = await highlightThumbsCollection.find({ matchId }, { projection: { data: 0 } }).sort({ updatedAt: -1 }).limit(200).toArray();
        res.json({ success: true, thumbs: list.map(thumbOut) });
    } catch (err) {
        console.log('Highlight thumbnails list error:', err.message || err);
        res.status(500).json({ success: false, error: 'Could not list the thumbnails' });
    }
});
app.delete('/api/highlights/thumbs/:matchId/:token', async (req, res) => {
    if (!highlightThumbsCollection) return res.status(503).json({ success: false });
    try {
        const who = await studioAccess(req, res);
        if (!who) return;
        const matchId = safeMatchId(req.params.matchId);
        if (!matchId || !(await studioCanOpenMatch(who, matchId))) return res.status(404).json({ success: false, error: 'Match not found' });
        const d = await highlightThumbsCollection.findOne({ matchId, token: String(req.params.token) });
        if (!d) return res.status(404).json({ success: false, error: 'Not found' });
        if (d.storage === 'r2' && d.r2Key && r2Client && R2_BUCKET_NAME) { try { await r2Client.send(new DeleteObjectCommand({ Bucket: R2_BUCKET_NAME, Key: d.r2Key })); } catch (e) { /* gone already */ } }
        await highlightThumbsCollection.deleteOne({ key: d.key });
        res.json({ success: true });
    } catch (err) {
        console.log('Highlight thumbnail delete error:', err.message || err);
        res.status(500).json({ success: false, error: 'Could not delete this thumbnail' });
    }
});

app.post('/api/highlights/compile/:jobId/cancel', async (req, res) => {
    const who = await studioAccess(req, res);
    if (!who) return;
    const job = compileJobs.get(req.params.jobId);
    if (!job || !job.studio) return res.status(404).json({ success: false, error: 'Job not found or expired' });
    if (job.ownerUid && job.ownerUid !== who.uid && who.email !== OWNER_EMAIL) return res.status(403).json({ success: false, error: 'Only whoever started this video can cancel it' });
    if (['ready', 'error', 'cancelled'].includes(job.status)) return res.json({ success: true, status: job.status });
    job.cancelRequested = true;
    if (job.abort) job.abort.abort();
    setCompileJob(req.params.jobId, { status: 'cancelled', message: 'Cancelled', error: null });
    res.json({ success: true, status: 'cancelled' });
});

// ================================================================
// 🏆 TOURNAMENT-WIDE PLAYER HIGHLIGHTS (public, token-scoped)
// Upgrades the leaderboard's clip icon (score-tournament.html) from a
// small match-by-match list into a full "player highlights" experience:
// Sixes / Fours / Dismissals / Bowling Wickets pooled across the WHOLE
// tournament, each with an individual download, a per-category "Download
// All ___" MP4, a "Download All Player Highlights" complete-tournament MP4,
// and a tournament-level "Download All Players" ZIP.
//
// Nothing here is a second, parallel notion of ownership or stats:
// - Player identity reuses playerKey() exactly — the same nameKey every
//   ball/clip/leaderboard row in this file is already keyed by (section 9:
//   "Karsh Kothari" already rolls up across every match under one key,
//   whitespace/case differences included — see playerKey()'s own comment).
// - Which clips belong to a player reuses the exact same
//   strikerKey/bowlerKey query shape as /api/clips/player/:playerKey above,
//   just $in a tournament's matchIds instead of one matchId — so an admin's
//   clip reassignment (section 11) is picked up automatically here too,
//   with no cache of "who owns this clip" kept anywhere.
// - Compilation reuses the exact same job/progress/ffmpeg pipeline as
//   POST /api/highlights/compile above (section 12-14): background job,
//   R2-then-Drive per-clip fetch, stream-copy concat with a filter-concat
//   fallback, temp files cleaned up whether the job succeeds or fails.
// ================================================================

// Resolves a public tournament token into { doc, ownerUid, leagueKey,
// matches } — same lookup + privacy gate as GET /api/public/tournament/:token
// above, factored out so every route below shares exactly one place that
// decides "is this token allowed to see this tournament's data" instead of
// repeating (and risking drifting) that check per route.
async function resolvePublicTournamentForHighlights(req, token) {
    if (!leaguesCollection || !matchRecordsCollection || !clipsCollection) return { httpError: 503, message: 'Database not configured' };
    // 🏷️ a client's branded tournament page: the tournament its link was
    // made for (client-scorecards.js has already checked the link) — the
    // owner chose to share it, so the private-tournament gate does not apply
    if (req.csTournamentDoc) {
        const d = req.csTournamentDoc;
        return { doc: d, ownerUid: d.ownerUid, leagueKey: d.leagueKey, displayName: d.displayName || '', matches: await getLeagueMatches(d.ownerUid, d.leagueKey) };
    }
    const doc = await leaguesCollection.findOne({ publicToken: token });
    if (!doc) return { httpError: 404, message: 'Tournament not found' };
    if (await isPrivateLeagueDoc(doc)) {
        const requesterEmail = await verifiedRequesterEmail(req);
        if (!isPrivateCreatorEmail(requesterEmail)) return { httpError: 404, message: 'Tournament not found' };
    }
    const matches = publishFreeze.publishedRecords(await getLeagueMatches(doc.ownerUid, doc.leagueKey));   // 🧊
    return { doc, ownerUid: doc.ownerUid, leagueKey: doc.leagueKey, displayName: doc.displayName || '', matches };
}

// The routes below, by name — a client's branded tournament page
// (client-scorecards.js) serves the same handlers for its tournament.
const publicTournamentHandlers = {};

// Which opponent this player faced in one saved match — same lookup
// score-tournament.html's own buildMatchEntry() already does client-side
// for the per-match report (section 10: every clip keeps its match
// context), ported here so server-built category lists can carry a
// "Match N vs Opponent" label without an extra round trip per clip.
function opponentLabelForPlayer(match, pk) {
    if (!match) return '';
    const inCard = (card) => (card || []).some(r => r && playerKey(r.name) === pk);
    let teamKey = null;
    if (inCard(match.battingCard && match.battingCard.A) || inCard(match.bowlingCard && match.bowlingCard.A)) teamKey = 'A';
    else if (inCard(match.battingCard && match.battingCard.B) || inCard(match.bowlingCard && match.bowlingCard.B)) teamKey = 'B';
    if (!teamKey) return '';
    const oppTeam = teamKey === 'A' ? match.teamB : match.teamA;
    return (oppTeam && (oppTeam.short || oppTeam.name)) || '';
}

// GET /api/public/tournament/:token/players — lightweight roster for the
// leaderboard's "Download All Players Highlights" panel (section 8): just
// names + a clip-count per category, never clip content/video URLs, so
// opening this list never pulls video metadata for players nobody has
// asked about yet (section 17: metadata first, video only on demand).
app.get('/api/public/tournament/:token/players', publicTournamentHandlers.players = async (req, res) => {
    try {
        const ctx = await resolvePublicTournamentForHighlights(req, req.params.token);
        if (ctx.httpError) return res.status(ctx.httpError).json({ success: false, error: ctx.message });

        const { topRuns, topWickets } = computeLeaderboards(ctx.matches);
        const names = new Map(); // pk -> display name
        topRuns.forEach(r => names.set(playerKey(r.name), r.name));
        topWickets.forEach(r => names.set(playerKey(r.name), r.name));
        // 🩹 CLIPS FIX: clips are tagged with the live capture room id, not
        // this tournament's saved matchId — see the roomId backfill comment
        // on POST /api/league/:name/match. Match against roomId when we
        // have one, falling back to matchId for older records saved before
        // that backfill existed.
        const matchIds = ctx.matches.map(m => m.roomId || m.matchId);
        const pkList = [...names.keys()];
        const counts = new Map(pkList.map(pk => [pk, { sixes: 0, fours: 0, dismissals: 0, wickets: 0, other: 0 }]));

        if (matchIds.length && pkList.length) {
            const clips = await clipsCollection.find({
                matchId: { $in: matchIds },
                $or: [{ strikerKey: { $in: pkList } }, { bowlerKey: { $in: pkList } }, { dismissedPlayerKey: { $in: pkList } }],
                ...HIGHLIGHT_VISIBLE,
            }, { projection: { matchId: 1, strikerKey: 1, bowlerKey: 1, dismissedPlayerKey: 1, eventType: 1 } }).toArray();
            clips.forEach(c => {
                // 🩹 FIX: a clip manually attached to an ordinary ball (tagged
                // plain "CLIP", not a six/four/wicket) used to be counted
                // nowhere here, so a player with only general clips showed
                // totalClips:0 and their "Download" button stayed disabled.
                const batterKey = clipBatterKey(c);
                if (counts.has(batterKey)) {
                    const row = counts.get(batterKey);
                    if (c.eventType === 'SIX') row.sixes++;
                    else if (c.eventType === 'FOUR') row.fours++;
                    else if (c.eventType === 'WICKET') row.dismissals++;
                    else row.other++;
                }
                if (counts.has(c.bowlerKey)) {
                    if (c.eventType === 'WICKET') counts.get(c.bowlerKey).wickets++;
                    else if (c.eventType !== 'SIX' && c.eventType !== 'FOUR') counts.get(c.bowlerKey).other++;
                }
            });
        }

        const players = pkList.map(pk => {
            const c = counts.get(pk);
            return { name: names.get(pk), playerKey: pk, clipCounts: c, totalClips: c.sixes + c.fours + c.dismissals + c.wickets + c.other };
        }).sort((a, b) => b.totalClips - a.totalClips);

        res.json({ success: true, displayName: ctx.displayName, players });
    } catch (err) {
        console.log('Tournament players fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load tournament players' });
    }
});

// GET /api/public/tournament/:token/player-clips?name=... — every clip
// this player is linked to (as striker or bowler) across the WHOLE
// tournament, split into the 4 sections the highlights panel shows
// (sections 2-5): sixes, fours, dismissals (this player given out) and
// bowlingWickets (wickets they took as a bowler) — plus their tournament
// batting/bowling line (section 20), so the panel never has to make a
// second call for the summary numbers.
app.get('/api/public/tournament/:token/player-clips', publicTournamentHandlers.playerClips = async (req, res) => {
    try {
        const ctx = await resolvePublicTournamentForHighlights(req, req.params.token);
        if (ctx.httpError) return res.status(ctx.httpError).json({ success: false, error: ctx.message });
        const name = String(req.query.name || '').trim();
        const pk = playerKey(name);
        if (!pk) return res.status(400).json({ success: false, error: 'name required' });

        // 🩹 CLIPS FIX: clips are tagged with the live capture room id, not
        // this tournament's saved matchId — see the roomId backfill comment
        // on POST /api/league/:name/match. Every lookup below must key off
        // that same roomId (falling back to matchId for older records saved
        // before the backfill existed), since that's the value actually
        // stored on clip docs' own matchId field.
        const clipId = (m) => m.roomId || m.matchId;
        const matchIds = ctx.matches.map(clipId);
        const matchIndex = new Map(ctx.matches.map((m, i) => [clipId(m), i])); // tournament order — getLeagueMatches sorts by savedAt asc
        const matchById = new Map(ctx.matches.map(m => [clipId(m), m]));

        const clips = matchIds.length
            ? await clipsCollection.find({ matchId: { $in: matchIds }, $or: [{ strikerKey: pk }, { bowlerKey: pk }, { dismissedPlayerKey: pk }], ...HIGHLIGHT_VISIBLE }).toArray()
            : [];

        function decorate(c) {
            const s = serializeClip(c);
            s.matchIndex = matchIndex.has(c.matchId) ? matchIndex.get(c.matchId) + 1 : null; // 1-based "Match N"
            s.opponent = opponentLabelForPlayer(matchById.get(c.matchId), pk);
            return s;
        }
        const order = (a, b) => (a.matchIndex || 0) - (b.matchIndex || 0) || (a.innings || 1) - (b.innings || 1) || (a.over || 0) - (b.over || 0) || (a.ballInOver || 0) - (b.ballInOver || 0);

        const sixes = [], fours = [], dismissals = [], wickets = [], others = [];
        clips.forEach(c => {
            const isBatter = clipBatterKey(c) === pk;
            if (isBatter && c.eventType === 'SIX') sixes.push(decorate(c));
            else if (isBatter && c.eventType === 'FOUR') fours.push(decorate(c));
            else if (isBatter && c.eventType === 'WICKET') dismissals.push(decorate(c));
            else if (isBatter) others.push(decorate(c));
            if (c.bowlerKey === pk && c.eventType === 'WICKET') wickets.push(decorate(c));
            else if (c.bowlerKey === pk && c.eventType !== 'SIX' && c.eventType !== 'FOUR') others.push(decorate(c));
        });
        [sixes, fours, dismissals, wickets, others].forEach(arr => arr.sort(order));

        const performance = computeSinglePlayerRollup(ctx.matches, pk); // section 20 — same rollup the leaderboard itself is built from

        res.json({
            success: true, name, playerKey: pk,
            performance,
            // 🩹 FIX: "others" (manually attached general clips — see
            // adminRouter '/clips/attach/upload') used to be silently
            // dropped here — this endpoint feeds the "Player Highlights"
            // panel's category counts AND totalClips, so a player with
            // ONLY general clips showed 0 everywhere and "No video clips
            // were recorded" even though clips existed and appeared fine
            // in that match's own Match Highlights.
            categories: { sixes, fours, dismissals, wickets, other: others },
            totalClips: sixes.length + fours.length + dismissals.length + wickets.length + others.length
        });
    } catch (err) {
        console.log('Tournament player-clips fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load player highlights' });
    }
});

// The clips one player-highlights compile includes — the tournament one
// below and the scorecard's match one (clipsForCompileRequest). category:
// 'all' | 'sixes' | 'fours' | 'boundaries' (his 4s and 6s, nothing else) |
// 'dismissals' | 'wickets' | 'other'; matchKey (optional) keeps only that
// one match's clips — the clips' own matchId, i.e. the room id they were
// captured under (see /player-clips above).
const PLAYER_HIGHLIGHT_CATEGORIES = ['all', 'sixes', 'fours', 'boundaries', 'dismissals', 'wickets', 'other'];
function selectPlayerHighlightClips(clips, pk, category, matchKey) {
    const isBatter = (c) => clipBatterKey(c) === pk;
    if (matchKey) clips = clips.filter(c => c.matchId === matchKey);
    if (category === 'sixes') return clips.filter(c => isBatter(c) && c.eventType === 'SIX');
    if (category === 'fours') return clips.filter(c => isBatter(c) && c.eventType === 'FOUR');
    if (category === 'boundaries') return clips.filter(c => isBatter(c) && (c.eventType === 'FOUR' || c.eventType === 'SIX'));
    if (category === 'dismissals') return clips.filter(c => isBatter(c) && c.eventType === 'WICKET');
    if (category === 'wickets') return clips.filter(c => c.bowlerKey === pk && c.eventType === 'WICKET');
    // 🩹 FIX: "other" (a general clip manually attached to a non-
    // boundary/non-wicket ball) is its own download category now, and
    // "all" includes it too — before this it was invisible to every
    // tournament-wide compile, including "Download All Player
    // Highlights" itself.
    if (category === 'other') return clips.filter(c => (isBatter(c) && !['SIX', 'FOUR', 'WICKET'].includes(c.eventType)) || (c.bowlerKey === pk && !['SIX', 'FOUR', 'WICKET'].includes(c.eventType)));
    return clips.filter(c => isBatter(c) || (c.bowlerKey === pk && c.eventType !== 'SIX' && c.eventType !== 'FOUR'));
}

// POST /api/public/tournament/:token/highlights/compile  { name, category, match?, format?, wheel? }
// category: one of PLAYER_HIGHLIGHT_CATEGORIES (above);
// match: one match's clip key (roomId || matchId) to cut only that match.
// Same background-job pipeline as POST /api/highlights/compile above, just
// resolving its clip list tournament-wide. Clips are ordered
// Tournament -> Match -> Innings -> Over -> Ball (section 6) via
// _tourneySeq (see chronologicalClipOrder above), never by upload order.
app.post('/api/public/tournament/:token/highlights/compile', publicTournamentHandlers.compile = async (req, res) => {
    try {
        const ctx = await resolvePublicTournamentForHighlights(req, req.params.token);
        if (ctx.httpError) return res.status(ctx.httpError).json({ success: false, error: ctx.message });
        const name = String((req.body && req.body.name) || '').trim();
        const pk = playerKey(name);
        if (!pk) return res.status(400).json({ success: false, error: 'name required' });
        const category = String((req.body && req.body.category) || 'all').toLowerCase();

        // 🩹 CLIPS FIX: see the matching comment in /player-clips above —
        // clips are tagged with roomId, not the tournament's saved matchId.
        const matchIds = ctx.matches.map(m => m.roomId || m.matchId);
        const matchIndex = new Map(ctx.matches.map((m, i) => [m.roomId || m.matchId, i]));
        if (!matchIds.length) return res.json({ success: true, empty: true, message: 'No highlights available for this player yet.' });
        const matchKey = String((req.body && req.body.match) || '').trim();
        if (matchKey && !matchIds.includes(matchKey)) return res.status(400).json({ success: false, error: 'That match is not part of this tournament' });

        const clips = await clipsCollection.find({ matchId: matchKey || { $in: matchIds }, $or: [{ strikerKey: pk }, { bowlerKey: pk }, { dismissedPlayerKey: pk }], ...HIGHLIGHT_VISIBLE }).toArray();
        const selected = selectPlayerHighlightClips(clips, pk, category, matchKey);

        if (!selected.length) return res.json({ success: true, empty: true, message: matchKey ? 'No highlights for this player in that match yet.' : 'No highlights available for this player yet.' });
        selected.forEach(c => { c._tourneySeq = matchIndex.get(c.matchId) || 0; });

        const jobId = newCompileJobId();
        compileJobs.set(jobId, {
            status: 'queued', progress: 0, message: 'Preparing highlights...',
            matchId: `tournament:${req.params.token}`, createdAt: Date.now(), included: 0, skipped: 0
        });
        // Title card: the tournament, the player and their team, the match (or
        // how many), what the video holds and their figures over those matches.
        const oneMatch = matchKey ? ctx.matches.find(m => (m.roomId || m.matchId) === matchKey) : null;
        const short = (t) => (t && (t.short || t.name)) || '';
        const makeTitle = (clips) => {
            const fig = proPlayerFigures(oneMatch ? [oneMatch] : ctx.matches, pk);
            const nMatches = fig.matches || new Set(clips.map(c => c.matchId)).size;
            const line = oneMatch ? [proVs(short(oneMatch.teamA), short(oneMatch.teamB)), oneMatch.matchTitle].filter(Boolean).join('  ·  ') : `${nMatches} MATCH${nMatches === 1 ? '' : 'ES'}`;
            return { kicker: ctx.displayName || 'TOURNAMENT HIGHLIGHTS', line, ...proSplitName(name), pill: PRO_PILL[category] || 'HIGHLIGHTS',
                meta: proCountsLine(clips), stats: proStatCells(fig, category), team: proTeam(fig.team), kind: PRO_KIND[category] || 'BRAND' };
        };
        runCompileJob(jobId, selected, { makeTitle, ...proOptionsFrom(req.body) }).catch(err => {
            console.log(`Tournament compile job ${jobId} crashed:`, err.message || err);
            setCompileJob(jobId, { status: 'error', error: 'Something went wrong combining these clips.' });
        });
        res.json({ success: true, jobId });
    } catch (err) {
        console.log('Tournament compile-start error:', err);
        res.status(500).json({ success: false, error: 'Could not start highlight compilation' });
    }
});

// Builds one complete-highlights MP4 per player (reusing the same
// download/concat helpers a normal compile job uses), skipping any player
// with zero downloadable clips rather than producing an empty file for
// them (section 15), then packages every player's MP4 into one ZIP
// (section 8) — never merges different players' clips into one video.
async function runAllPlayersZipJob(jobId, names, byPlayer) {
    const job = compileJobs.get(jobId);
    if (!job) return;
    const workDir = path.join(HIGHLIGHTS_TMP_DIR, jobId);
    fs.mkdirSync(workDir, { recursive: true });
    setCompileJob(jobId, { workDir, status: 'collecting', progress: 0, message: 'Preparing player highlights...' });

    const players = [...byPlayer.entries()].filter(([, clips]) => clips.length > 0);
    const entries = [];
    let skippedPlayers = 0;
    for (let i = 0; i < players.length; i++) {
        const [pk, clips] = players[i];
        const displayName = names.get(pk) || pk;
        const ordered = dedupeClipsById(chronologicalClipOrder(clips));
        const playerDir = path.join(workDir, `p${i}`);
        fs.mkdirSync(playerDir, { recursive: true });
        const localPaths = [];
        for (let j = 0; j < ordered.length; j++) {
            const local = await downloadClipToTemp(ordered[j], playerDir, j);
            if (local) localPaths.push(local);
        }
        setCompileJob(jobId, {
            progress: Math.round(((i + 1) / players.length) * 80),
            message: `Compiling ${displayName}... (${i + 1}/${players.length})`
        });
        if (!localPaths.length) { skippedPlayers++; fs.rm(playerDir, { recursive: true, force: true }, () => {}); continue; }
        const safeName = displayName.replace(/[^a-zA-Z0-9_.-]+/g, '_') || `player_${i}`;
        const playerOut = path.join(workDir, `${safeName}_Highlights.mp4`);
        try {
            await concatClipsToFile(localPaths, playerOut, playerDir);
            entries.push({ name: `${safeName}_Highlights.mp4`, filePath: playerOut });
        } catch (err) {
            console.log(`All-players zip: could not compile ${displayName}:`, err.message || err);
            skippedPlayers++;
        }
        fs.rm(playerDir, { recursive: true, force: true }, () => {});
    }

    if (!entries.length) {
        setCompileJob(jobId, { status: 'error', error: 'No player highlights could be compiled for this tournament.' });
        fs.rm(workDir, { recursive: true, force: true }, () => {});
        return;
    }

    setCompileJob(jobId, { status: 'combining', progress: 85, message: 'Packaging ZIP...' });
    const outFile = path.join(HIGHLIGHTS_TMP_DIR, `${jobId}.zip`);
    try {
        await writeZipFile(entries, outFile);
        setCompileJob(jobId, { status: 'ready', progress: 100, message: 'Download Ready', outFile, included: entries.length, skipped: skippedPlayers, kind: 'zip' });
    } catch (err) {
        console.log(`All-players zip job ${jobId} zip error:`, err.message || err);
        setCompileJob(jobId, { status: 'error', error: 'Could not package the highlights ZIP.' });
    } finally {
        fs.rm(workDir, { recursive: true, force: true }, () => {});
    }
}

// ---- Minimal ZIP writer (STORE method — no re-compression) -----------
// Every entry here is already an H.264/AAC .mp4 (already compressed by
// cutClip's ffmpeg step), so deflating it again inside the zip would cost
// real CPU/time for essentially no size benefit — STORE just wraps the
// files with a standard ZIP central directory so any unzip tool can open
// and extract each player's file individually.
function crc32(buf) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) {
        let c = (crc ^ buf[i]) & 0xFF;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        crc = (crc >>> 8) ^ c;
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}
function dosDateTime(d) {
    const time = ((d.getHours() & 0x1F) << 11) | ((d.getMinutes() & 0x3F) << 5) | ((Math.floor(d.getSeconds() / 2)) & 0x1F);
    const date = (((d.getFullYear() - 1980) & 0x7F) << 9) | (((d.getMonth() + 1) & 0x0F) << 5) | (d.getDate() & 0x1F);
    return { time, date };
}
function writeZipFile(entries, outFile) {
    return new Promise((resolve, reject) => {
        try {
            const out = fs.createWriteStream(outFile);
            const central = [];
            let offset = 0;
            const { time, date } = dosDateTime(new Date());

            entries.forEach(entry => {
                const data = fs.readFileSync(entry.filePath);
                const crc = crc32(data);
                const nameBuf = Buffer.from(entry.name, 'utf8');
                const localHeader = Buffer.alloc(30);
                localHeader.writeUInt32LE(0x04034b50, 0);
                localHeader.writeUInt16LE(20, 4);
                localHeader.writeUInt16LE(0, 6);
                localHeader.writeUInt16LE(0, 8); // STORE, no compression
                localHeader.writeUInt16LE(time, 10);
                localHeader.writeUInt16LE(date, 12);
                localHeader.writeUInt32LE(crc, 14);
                localHeader.writeUInt32LE(data.length, 18);
                localHeader.writeUInt32LE(data.length, 22);
                localHeader.writeUInt16LE(nameBuf.length, 26);
                localHeader.writeUInt16LE(0, 28);
                out.write(localHeader);
                out.write(nameBuf);
                out.write(data);
                central.push({ nameBuf, crc, size: data.length, offset, time, date });
                offset += 30 + nameBuf.length + data.length;
            });

            const centralStart = offset;
            central.forEach(e => {
                const rec = Buffer.alloc(46);
                rec.writeUInt32LE(0x02014b50, 0);
                rec.writeUInt16LE(20, 4);
                rec.writeUInt16LE(20, 6);
                rec.writeUInt16LE(0, 8);
                rec.writeUInt16LE(0, 10); // STORE
                rec.writeUInt16LE(e.time, 12);
                rec.writeUInt16LE(e.date, 14);
                rec.writeUInt32LE(e.crc, 16);
                rec.writeUInt32LE(e.size, 20);
                rec.writeUInt32LE(e.size, 24);
                rec.writeUInt16LE(e.nameBuf.length, 28);
                rec.writeUInt16LE(0, 30);
                rec.writeUInt16LE(0, 32);
                rec.writeUInt16LE(0, 34);
                rec.writeUInt16LE(0, 36);
                rec.writeUInt32LE(0, 38);
                rec.writeUInt32LE(e.offset, 42);
                out.write(rec);
                out.write(e.nameBuf);
                offset += 46 + e.nameBuf.length;
            });
            const centralSize = offset - centralStart;
            const end = Buffer.alloc(22);
            end.writeUInt32LE(0x06054b50, 0);
            end.writeUInt16LE(0, 4);
            end.writeUInt16LE(0, 6);
            end.writeUInt16LE(central.length, 8);
            end.writeUInt16LE(central.length, 10);
            end.writeUInt32LE(centralSize, 12);
            end.writeUInt32LE(centralStart, 16);
            end.writeUInt16LE(0, 20);
            out.end(end);
            out.on('finish', resolve);
            out.on('error', reject);
        } catch (err) { reject(err); }
    });
}

// POST /api/public/tournament/:token/highlights/compile-all-players
// (section 8) — builds each player's complete-highlights MP4 (same
// selection as category:'all' above) then zips them together. Reuses the
// exact same status/download routes as every other compile job; job.kind
// === 'zip' is what tells the download route (above) to serve it as a
// .zip with the right Content-Type instead of a .mp4.
app.post('/api/public/tournament/:token/highlights/compile-all-players', publicTournamentHandlers.compileAllPlayers = async (req, res) => {
    try {
        const ctx = await resolvePublicTournamentForHighlights(req, req.params.token);
        if (ctx.httpError) return res.status(ctx.httpError).json({ success: false, error: ctx.message });
        // 🩹 CLIPS FIX: see the matching comment in /player-clips above —
        // clips are tagged with roomId, not the tournament's saved matchId.
        const matchIds = ctx.matches.map(m => m.roomId || m.matchId);
        if (!matchIds.length) return res.json({ success: true, empty: true, message: 'No highlights available for this tournament yet.' });
        const matchIndex = new Map(ctx.matches.map((m, i) => [m.roomId || m.matchId, i]));

        const { topRuns, topWickets } = computeLeaderboards(ctx.matches);
        const names = new Map();
        topRuns.forEach(r => names.set(playerKey(r.name), r.name));
        topWickets.forEach(r => names.set(playerKey(r.name), r.name));
        const pkList = [...names.keys()];
        if (!pkList.length) return res.json({ success: true, empty: true, message: 'No players found for this tournament yet.' });

        const clips = await clipsCollection.find({
            matchId: { $in: matchIds },
            // 🩹 FIX: general/"other" clips were excluded from this query
            // entirely (only SIX/FOUR/WICKET for the striker, WICKET for
            // the bowler) — matching the same gap fixed above, so a
            // manually-attached general clip never made it into anyone's
            // ZIP entry either.
            $or: [{ strikerKey: { $in: pkList } }, { bowlerKey: { $in: pkList } }, { dismissedPlayerKey: { $in: pkList } }],
            ...HIGHLIGHT_VISIBLE,
        }).toArray();
        clips.forEach(c => { c._tourneySeq = matchIndex.get(c.matchId) || 0; });

        const byPlayer = new Map(pkList.map(pk => [pk, []]));
        clips.forEach(c => {
            const batterKey = clipBatterKey(c);
            if (names.has(batterKey)) byPlayer.get(batterKey).push(c);
            if (names.has(c.bowlerKey) && c.bowlerKey !== batterKey && c.eventType !== 'SIX' && c.eventType !== 'FOUR') byPlayer.get(c.bowlerKey).push(c);
        });

        const jobId = newCompileJobId();
        compileJobs.set(jobId, {
            status: 'queued', progress: 0, message: 'Preparing player highlights...',
            matchId: `tournament-all:${req.params.token}`, createdAt: Date.now(), included: 0, skipped: 0, kind: 'zip'
        });
        runAllPlayersZipJob(jobId, names, byPlayer).catch(err => {
            console.log(`All-players zip job ${jobId} crashed:`, err.message || err);
            setCompileJob(jobId, { status: 'error', error: 'Something went wrong building the player highlights package.' });
        });
        res.json({ success: true, jobId });
    } catch (err) {
        console.log('Tournament all-players compile-start error:', err);
        res.status(500).json({ success: false, error: 'Could not start highlight compilation' });
    }
});

// ================================================================
// 📊 PLAYER STATS API — MATCH scope aggregates straight from ballsCollection
// (the permanent, correction-safe ball-by-ball log), so it's always
// recomputed fresh rather than cached/stale (REQUIREMENT #13). TOURNAMENT/
// CAREER scope reuses the same battingCard/bowlingCard rollup logic as
// computeLeaderboards above, filtered to one player, across every match
// saved for that league (tournament) or every league this owner has
// (career) — same global playerKey identity throughout.
// ================================================================

// Best-effort batting/bowling line for one player from one match's raw
// balls. Cricket-rule note: byes/leg-byes add to the team total but are
// NOT credited as batsman runs; wides are NOT a faced ball. Run-outs are
// NOT credited as a bowler wicket. A maiden over is one bowled entirely by
// this bowler (6 legal deliveries, no wides/no-balls) with zero runs
// conceded off it (including byes/leg-byes charged against the over).
// Adjust here if cricket-panel.html's `kind`/`dismissal.type` strings
// differ from the values assumed below.
async function computeMatchPlayerStats(matchId, pk) {
    // pk may be a single nameKey (existing callers) or an array of nameKeys
    // — a merged playerId's aliases (see nameKeysForPlayerId). Normalize to
    // a Set once so every ball only pays for one membership check.
    const pkSet = new Set(Array.isArray(pk) ? pk : [pk]);
    const isPk = (v) => pkSet.has(v);
    const balls = await ballsCollection.find({ matchId, $or: [{ strikerKey: { $in: [...pkSet] } }, { bowlerKey: { $in: [...pkSet] } }, { dismissedPlayerKey: { $in: [...pkSet] } }] }).toArray();
    const bat = { runs: 0, balls: 0, fours: 0, sixes: 0, out: false, howOut: null };
    const bowl = { balls: 0, runs: 0, wickets: 0, wides: 0, noballs: 0 };
    const oversBowled = {}; // `${innings}-${over}` -> { legalBalls, runs }
    balls.forEach(b => {
        if (isPk(b.strikerKey) && b.kind !== 'Wd') {
            bat.balls++;
            if (b.kind !== 'B' && b.kind !== 'LB') bat.runs += b.runs || 0;
            if (b.kind === '4') bat.fours++;
            if (b.kind === '6') bat.sixes++;
        }
        // Out = the batter the delivery names as given out (dismissal.batter,
        // frozen at the wicket); the striker only for rows that predate it.
        const outKey = b.dismissal ? (b.dismissedPlayerKey || (b.dismissal.batter ? playerKey(b.dismissal.batter) : b.strikerKey)) : null;
        if (outKey && isPk(outKey)) {
            bat.out = true;
            bat.howOut = b.dismissal.type || null;
        }
        if (isPk(b.bowlerKey) && b.kind !== 'B' && b.kind !== 'LB') {
            const isLegal = b.kind !== 'Wd' && b.kind !== 'Nb';
            if (isLegal) bowl.balls++;
            if (b.kind === 'Wd') bowl.wides++;
            if (b.kind === 'Nb') bowl.noballs++;
            bowl.runs += b.runs || 0;
            if (b.dismissal && b.dismissal.type && b.dismissal.type.toLowerCase() !== 'run out') bowl.wickets++;

            const overKey = `${b.innings || 1}-${b.over}`;
            if (!oversBowled[overKey]) oversBowled[overKey] = { legalBalls: 0, runs: 0 };
            if (isLegal) oversBowled[overKey].legalBalls++;
            oversBowled[overKey].runs += b.runs || 0;
        }
    });
    const maidens = Object.values(oversBowled).filter(o => o.legalBalls === 6 && o.runs === 0).length;
    return {
        batting: { runs: bat.runs, balls: bat.balls, fours: bat.fours, sixes: bat.sixes, out: bat.out, howOut: bat.howOut, strikeRate: bat.balls ? Number(((bat.runs / bat.balls) * 100).toFixed(2)) : 0 },
        bowling: { overs: `${Math.floor(bowl.balls / 6)}.${bowl.balls % 6}`, maidens, runs: bowl.runs, wickets: bowl.wickets, wides: bowl.wides, noballs: bowl.noballs, economy: bowl.balls ? Number((bowl.runs / (bowl.balls / 6)).toFixed(2)) : 0 }
    };
}

// Filters computeLeaderboards' per-match rollup down to a single player,
// across whatever set of saved matches[] is passed in (one tournament, or
// every league belonging to an owner for career).
function computeSinglePlayerRollup(matches, pk) {
    // pk may be a single nameKey or an array of nameKeys (merged playerId
    // aliases) — see computeMatchPlayerStats for the same normalization.
    const pkSet = new Set(Array.isArray(pk) ? pk : [pk]);
    const { topRuns, topWickets } = computeLeaderboards(matches);
    return {
        batting: topRuns.find(r => pkSet.has(playerKey(r.name))) || null,
        bowling: topWickets.find(r => pkSet.has(playerKey(r.name))) || null
    };
}

// Shared core for both /api/stats/player/:playerKey and the newer
// /api/players/:playerId/stats — pk here may be a single nameKey or an
// array of nameKeys (a merged playerId's aliases). Returns a plain result
// object (or an { httpError, message } shape) rather than writing to res
// directly, so both routes can attach their own identifier field
// (playerKey vs playerId) to the JSON response.
async function runPlayerStatsQuery(pk, req) {
    const scope = req.query.scope || 'match';
    if (scope === 'match') {
        if (!ballsCollection) return { httpError: 503, message: 'Database not configured' };
        if (!req.query.matchId) return { httpError: 400, message: 'matchId required for scope=match' };
        const stats = await computeMatchPlayerStats(safeMatchId(req.query.matchId), pk);
        return { scope, ...stats };
    }
    if (!matchRecordsCollection) return { httpError: 503, message: 'Database not configured' };
    if (scope === 'tournament') {
        const leagueKey = leagueKeyFor(req.query.leagueName);
        const ownerUid = ownerUidFrom(req);
        if (!leagueKey || !ownerUid) return { httpError: 400, message: 'leagueName and uid required for scope=tournament' };
        const matches = await getLeagueMatches(ownerUid, leagueKey);
        const stats = computeSinglePlayerRollup(matches, pk);
        return { scope, ...stats };
    }
    // career (and season, best-effort — see note on the clips endpoint
    // above): every match across every league this owner has saved.
    const ownerUid = ownerUidFrom(req);
    if (!ownerUid) return { httpError: 400, message: 'uid required for scope=career' };
    const allMatches = await matchRecordsCollection.find({ ownerUid }).toArray();
    const stats = computeSinglePlayerRollup(allMatches, pk);
    return { scope, ...stats };
}

// Shared core for both /api/stats/player/:playerKey/tournaments and
// /api/players/:playerId/tournaments — same pk-as-string-or-array contract
// as runPlayerStatsQuery above.
async function runPlayerTournamentHistory(pk, req) {
    if (!leaguesCollection || !matchRecordsCollection) return { httpError: 503, message: 'Database not configured' };
    const ownerUid = ownerUidFrom(req);
    if (!ownerUid) return { httpError: 400, message: 'uid required' };
    const pkSet = new Set(Array.isArray(pk) ? pk : [pk]);
    const leagues = await leaguesCollection.find({ ownerUid, leagueKey: { $ne: SINGLE_MATCHES_LEAGUE_KEY } })
        .project({ leagueKey: 1, displayName: 1, updatedAt: 1 }).toArray();
    const tournaments = (await Promise.all(leagues.map(async doc => {
        const matches = await getLeagueMatches(ownerUid, doc.leagueKey);
        const stats = computeSinglePlayerRollup(matches, pk);
        if (!stats.batting && !stats.bowling) return null; // player never appeared in this tournament
        return {
            leagueName: doc.displayName || doc.leagueKey,
            matchesPlayed: matches.filter(m => {
                return ['A', 'B'].some(k =>
                    ((m.battingCard && m.battingCard[k]) || []).some(b => pkSet.has(playerKey(b.name))) ||
                    ((m.bowlingCard && m.bowlingCard[k]) || []).some(b => pkSet.has(playerKey(b.name)))
                );
            }).length,
            updatedAt: doc.updatedAt || 0,
            batting: stats.batting,
            bowling: stats.bowling
        };
    })))
        .filter(Boolean)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    return { tournaments };
}

// GET /api/stats/player/:playerKey?scope=match|tournament|career&matchId=&leagueName=&uid=
app.get('/api/stats/player/:playerKey', async (req, res) => {
    const pk = playerKey(req.params.playerKey);
    if (!pk) return res.status(400).json({ success: false, error: 'playerKey required' });
    try {
        const result = await runPlayerStatsQuery(pk, req);
        if (result.httpError) return res.status(result.httpError).json({ success: false, error: result.message });
        res.json({ success: true, playerKey: pk, ...result });
    } catch (err) {
        console.log('Player-stats fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load player stats' });
    }
});

// GET /api/stats/player/:playerKey/tournaments?uid=
// TOURNAMENT HISTORY — one row per tournament this player has ever
// appeared in for this owner, each with that tournament's own totals
// (same rollup as scope=tournament above, just run once per league doc
// instead of once). This is what powers the "2024 — Tournament A — 421
// Runs" style breakdown on the player profile, on top of the single
// flattened scope=career number. Sorted most-recent-first by the
// tournament's last updatedAt so a player's newest form shows up top.
app.get('/api/stats/player/:playerKey/tournaments', async (req, res) => {
    const pk = playerKey(req.params.playerKey);
    if (!pk) return res.status(400).json({ success: false, error: 'playerKey required' });
    try {
        const result = await runPlayerTournamentHistory(pk, req);
        if (result.httpError) return res.status(result.httpError).json({ success: false, error: result.message });
        res.json({ success: true, playerKey: pk, ...result });
    } catch (err) {
        console.log('Player-tournament-history fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load tournament history' });
    }
});

// ================================================================
// 🌟 GLOBAL PLAYER PROFILE ROUTES — playerId-addressed versions of the
// stats/tournaments endpoints above, plus search (typeahead for the
// scoring panel) and merge (dedup two profiles created for the same real
// person under slightly different spellings). See playersCollection
// comment in connectMongo and resolvePlayerId above for the data model.
// ================================================================

// GET /api/players/search?uid=&q= — typeahead for the panel's player name
// inputs. Matching on a name that's ALREADY a known player (rather than
// letting the scorer free-type a fresh variant every time) is what keeps
// nameKeys from fragmenting in the first place.
// 🔐 GATED (added — was previously open to anyone who knew/guessed a uid,
// unlike every other account-mutating route in this file): lets a caller
// see the FULL private player roster for an account. Read-only, but it's
// still an account's private customer/roster data, not public clip/stat
// data — matches the same requireAuthorizedCreator gate as the
// league-management routes.
app.get('/api/players/search', requireAuthorizedCreator, async (req, res) => {
    if (!playersCollection) return res.json({ success: true, players: [] });
    const ownerUid = ownerUidFrom(req);
    const q = String(req.query.q || '').trim().toLowerCase();
    if (!ownerUid || q.length < 2) return res.json({ success: true, players: [] });
    try {
        const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const players = await playersCollection.find({ ownerUid, displayName: { $regex: escaped, $options: 'i' } })
            .project({ playerId: 1, displayName: 1, batHand: 1 }).limit(10).toArray();
        // (hand: the player's batting hand from their profile, when it is set)
        res.json({ success: true, players: players.map(p => ({ _id: p._id, playerId: p.playerId, displayName: p.displayName, ...(normalizeBatHand(p.batHand) ? { hand: p.batHand } : {}) })) });
    } catch (err) {
        console.log('Player search error:', err);
        res.status(500).json({ success: false, players: [] });
    }
});

// POST /api/players/resolve  { uid, name } — find-or-create a playerId for
// a name. The panel can call this as soon as a scorer commits a player
// name (instead of only implicitly via logBall), so the playerId is known
// before the first ball is even bowled.
// 🔐 GATED (added) — this WRITES to an account's player database
// (find-or-create). Before this, anyone who knew/guessed a uid could
// spam-create fake player docs in a completely different account.
app.post('/api/players/resolve', requireAuthorizedCreator, async (req, res) => {
    const ownerUid = ownerUidFrom(req) || req.body.uid;
    const name = req.body.name;
    if (!ownerUid || !String(name || '').trim()) return res.status(400).json({ success: false, error: 'uid and name required' });
    try {
        const playerId = await resolvePlayerId(ownerUid, name);
        if (!playerId) return res.status(503).json({ success: false, error: 'Database not configured' });
        res.json({ success: true, playerId });
    } catch (err) {
        console.log('Player resolve error:', err);
        res.status(500).json({ success: false, error: 'Could not resolve player' });
    }
});

// POST /api/players/canonicalize  { uid, ids: [...] } — maps each saved player id
// to the surviving id if it was merged into another profile (unchanged
// otherwise). Create New Match calls this so an old squad never brings back a
// merged-away id. Read-only: creates nothing. `hands` is each player's
// batting hand from their profile (only the ones that have one), so a
// squad loaded into a new match comes up left- / right-handed by itself.
app.post('/api/players/canonicalize', requireAuthorizedCreator, async (req, res) => {
    const ownerUid = ownerUidFrom(req) || (req.body && req.body.uid);
    const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.filter(x => typeof x === 'string' && x).slice(0, 200) : [];
    if (!ownerUid) return res.status(400).json({ success: false, error: 'uid required' });
    try {
        const map = {};
        for (const id of ids) map[id] = await canonicalPlayerId(ownerUid, id);
        res.json({ success: true, map, hands: await batHandsFor(ownerUid, ids) });
    } catch (err) {
        console.log('Player canonicalize error:', err);
        res.status(500).json({ success: false, error: 'Could not check players' });
    }
});

// POST /api/players/hand?uid=  { players: [{ id?, name?, hand: 'L' | 'R' }] }
// — the scorer picked a batter's hand: it is stored on that player's profile
// (see BATTING HAND above), so every later match knows it. Each player is
// answered on its own (ok + the profile's playerId); success is true only
// when every one was stored, so the panel never says "saved" for one that
// was not.
app.post('/api/players/hand', requireAuthorizedCreator, async (req, res) => {
    if (!playersCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const ownerUid = ownerUidFrom(req);
    const list = Array.isArray(req.body && req.body.players) ? req.body.players.slice(0, 60) : [];
    if (!list.length) return res.status(400).json({ success: false, error: 'players required' });
    const players = [];
    for (const p of list) {
        const id = p && typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 64) : null;
        const name = String((p && p.name) || '').trim().replace(/\s+/g, ' ').slice(0, 60);
        const hand = normalizeBatHand(p && p.hand);
        if (!hand || (!id && !name)) { players.push({ id, name, ok: false, error: 'hand and a player required' }); continue; }
        try {
            const playerId = await setPlayerBatHand(ownerUid, id, name, hand);
            players.push(playerId ? { id, name, playerId, hand, ok: true } : { id, name, ok: false, error: 'Player not found' });
        } catch (err) {
            console.log('Player hand save error:', err);
            players.push({ id, name, ok: false, error: 'Could not save' });
        }
    }
    res.json({ success: players.every(p => p.ok), players });
});

// 📸 PLAYER PHOTOS (cricket) — a player's photo belongs to their Player ID,
// per owner account, in a collection of its own: never in the match state
// (Firestore keeps at most 1 MiB a match, and every page is sent that state).
// The Team Squads of Cricket Panel / Panel 3 put one on a player; the
// Playing XI graphic shows it (its PHOTOS look), in this match and in every
// later one that player plays. The picture is served at a path that names
// neither the account nor the player (a hash of both), with its version, so
// a vMix / OBS browser source keeps it cached until it is changed.
const PLAYER_PHOTO_MAX_BYTES = 420 * 1024;
const PLAYER_PHOTO_TYPES = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
function playerPhotosColl() { return mongoDb ? mongoDb.collection('playerPhotos') : null; }
function playerPhotoKey(ownerUid, playerId) { return crypto.createHash('sha256').update(`${ownerUid}\u0000${playerId}`).digest('hex').slice(0, 32); }
function playerPhotoUrl(doc) { return `/api/player-photo/${doc._id}?v=${doc.v || 1}`; }
function playerPhotoId(v) { return typeof v === 'string' && v.trim() && v.trim().length <= 64 ? v.trim() : null; }
// a data URL → { type, data (base64) }; null for none; undefined when it is not a picture we keep
function cleanPlayerPhoto(v) {
    if (v === null || v === '') return null;
    const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(v || ''));
    if (!m) return undefined;
    const bytes = Buffer.from(m[2], 'base64');
    if (!bytes.length || bytes.length > PLAYER_PHOTO_MAX_BYTES) return undefined;
    return { type: PLAYER_PHOTO_TYPES[m[1]], data: bytes.toString('base64') };
}
// POST /api/players/photos?uid=  { ids: [...] } → { photos: { id: url } } (only the ones that have one)
app.post('/api/players/photos', requireAuthorizedCreator, async (req, res) => {
    const c = playerPhotosColl();
    if (!c) return res.status(503).json({ success: false, error: 'Database not configured' });
    const ownerUid = ownerUidFrom(req);
    const ids = [...new Set((Array.isArray(req.body && req.body.ids) ? req.body.ids : []).map(playerPhotoId).filter(Boolean))].slice(0, 200);
    try {
        const keys = new Map(ids.map(id => [playerPhotoKey(ownerUid, id), id]));
        const docs = keys.size ? await c.find({ _id: { $in: [...keys.keys()] } }).project({ v: 1 }).toArray() : [];
        const photos = {};
        docs.forEach(d => { photos[keys.get(d._id)] = playerPhotoUrl(d); });
        res.json({ success: true, photos });
    } catch (err) {
        console.log('Player photos lookup error:', err);
        res.status(500).json({ success: false, error: 'Could not load the photos' });
    }
});
// PUT /api/players/photo?uid=  { id, photo: data URL | null } → { url } (null: taken off)
app.put('/api/players/photo', requireAuthorizedCreator, async (req, res) => {
    const c = playerPhotosColl();
    if (!c) return res.status(503).json({ success: false, error: 'Database not configured' });
    const ownerUid = ownerUidFrom(req);
    const id = playerPhotoId(req.body && req.body.id);
    if (!id) return res.status(400).json({ success: false, error: 'Which player? (Player ID missing)' });
    const photo = cleanPlayerPhoto(req.body && req.body.photo);
    if (photo === undefined) return res.status(400).json({ success: false, error: 'The photo must be a PNG, JPEG or WebP under 420 KB' });
    const _id = playerPhotoKey(ownerUid, id);
    try {
        if (!photo) {
            await c.deleteOne({ _id });
            return res.json({ success: true, url: null });
        }
        await c.updateOne({ _id },
            { $set: { ownerUid, playerId: id, type: photo.type, data: photo.data, updatedAt: new Date() }, $inc: { v: 1 } },
            { upsert: true });
        const saved = await c.findOne({ _id }, { projection: { v: 1 } });
        res.json({ success: true, url: playerPhotoUrl(saved || { _id, v: 1 }) });
    } catch (err) {
        console.log('Player photo save error:', err);
        res.status(500).json({ success: false, error: 'Could not save the photo' });
    }
});
// GET /api/player-photo/:key — the picture itself (public: the overlay shows it)
app.get('/api/player-photo/:key', async (req, res) => {
    const c = playerPhotosColl();
    const key = String(req.params.key || '');
    if (!c || !/^[0-9a-f]{32}$/.test(key)) return res.status(404).end();
    try {
        const doc = await c.findOne({ _id: key }, { projection: { type: 1, data: 1, v: 1 } });
        if (!doc || !doc.data) return res.status(404).end();
        res.set('Content-Type', doc.type || 'image/jpeg');
        res.set('Cache-Control', req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache');
        res.set('Access-Control-Allow-Origin', '*');
        res.send(Buffer.from(doc.data, 'base64'));
    } catch (err) {
        res.status(500).end();
    }
});

// POST /api/players/bowling?uid=  { players: [{ id?, name?, profile }] }
// — the scorer set up (or changed) a bowler's profile: arm, type, variations
// (see BOWLER PROFILE above). Stored on that player's profile, so every later
// match knows it; `profile: null` clears it. Each player is answered on its
// own, in the order sent (ok + the profile's playerId); success is true only
// when every one was stored.
app.post('/api/players/bowling', requireAuthorizedCreator, async (req, res) => {
    if (!playersCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const ownerUid = ownerUidFrom(req);
    const list = Array.isArray(req.body && req.body.players) ? req.body.players.slice(0, 60) : [];
    if (!list.length) return res.status(400).json({ success: false, error: 'players required' });
    const players = [];
    for (const p of list) {
        const id = p && typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 64) : null;
        const name = String(personName(p && p.name) || '').replace(/\s+/g, ' ').slice(0, 60);
        const sent = p ? p.profile : undefined;
        if (!id && !name) { players.push({ id, name, ok: false, error: 'a player is required' }); continue; }
        if (sent === undefined || (sent !== null && typeof sent !== 'object')) { players.push({ id, name, ok: false, error: 'profile required' }); continue; }
        const profile = cleanBowlingProfile(sent);
        try {
            const playerId = await setPlayerBowling(ownerUid, id, name, profile);
            players.push(playerId ? { id, name, playerId, profile, ok: true } : { id, name, ok: false, error: 'Player not found' });
        } catch (err) {
            console.log('Bowler profile save error:', err);
            players.push({ id, name, ok: false, error: 'Could not save' });
        }
    }
    res.json({ success: players.every(p => p.ok), players });
});

// POST /api/players/bowling/lookup?uid=  { players: [{ id?, name? }] } — the
// bowlers' saved profiles, in the order asked: { id, name, playerId, profile }
// (profile null: never set up). Read-only — never creates a profile; follows
// merges (see bowlingProfilesFor).
app.post('/api/players/bowling/lookup', requireAuthorizedCreator, async (req, res) => {
    const ownerUid = ownerUidFrom(req);
    const list = (Array.isArray(req.body && req.body.players) ? req.body.players.slice(0, 60) : []).map(p => ({
        id: p && typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 64) : null,
        name: String(personName(p && p.name) || '').replace(/\s+/g, ' ').slice(0, 60)
    }));
    if (!list.length) return res.json({ success: true, players: [] });
    try {
        const found = await bowlingProfilesFor(ownerUid, list);
        res.json({ success: true, players: list.map((p, i) => ({ id: p.id, name: p.name, playerId: found[i].playerId, profile: found[i].profile })) });
    } catch (err) {
        console.log('Bowler profile lookup error:', err);
        res.status(500).json({ success: false, error: 'Could not read bowler profiles' });
    }
});

// POST /api/players/:playerId/merge  { uid, intoNameKeys: [...] } — folds
// another set of nameKeys (typically every alias of a duplicate playerId
// created by mistake) into this playerId, then leaves the duplicate doc's
// nameKeys empty so it stops matching anything new. Historical balls/clips
// already stamped with the OLD playerId keep that value (we never rewrite
// history), but since stats are computed live from nameKeys — not from the
// stamped playerId — merging here immediately unifies their stats. The
// stamped playerId fields are for provenance/debugging, not the query key.
// 🔐 GATED (added) — THIS IS THE IMPORTANT ONE. Merging two players is
// destructive and permanent (one identity's nameKeys get wiped and folded
// into the other — stats/clips for both immediately become one player,
// and there's no "undo merge"). Before this fix it had ZERO auth check —
// anyone who knew or guessed an account's uid could corrupt that
// account's player stats/clip attribution with a single POST. Now
// requires the same verified-owner check as every other account-mutating
// route in this file.
app.post('/api/players/:playerId/merge', requireAuthorizedCreator, async (req, res) => {
    if (!playersCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const ownerUid = ownerUidFrom(req) || req.body.uid;
    const { fromPlayerId } = req.body || {};
    if (!ownerUid || !fromPlayerId) return res.status(400).json({ success: false, error: 'uid and fromPlayerId required' });
    if (fromPlayerId === req.params.playerId) return res.status(400).json({ success: false, error: 'Cannot merge a player into itself' });
    try {
        const [into, from] = await Promise.all([
            playersCollection.findOne({ playerId: req.params.playerId, ownerUid }),
            playersCollection.findOne({ playerId: fromPlayerId, ownerUid })
        ]);
        if (!into || !from) return res.status(404).json({ success: false, error: 'Player not found' });
        const mergedKeys = [...new Set([...(into.nameKeys || []), ...(from.nameKeys || [])])];
        await playersCollection.updateOne({ _id: from._id }, { $set: { nameKeys: [], mergedInto: into.playerId, updatedAt: Date.now() } });
        await playersCollection.updateOne({ _id: into._id }, { $set: { nameKeys: mergedKeys, updatedAt: Date.now() } });
        repointPlayerIdCache(from.playerId, into.playerId);
        res.json({ success: true, playerId: into.playerId, nameKeys: mergedKeys });
    } catch (err) {
        console.log('Player merge error:', err);
        res.status(500).json({ success: false, error: 'Could not merge players' });
    }
});

// GET /api/players/:playerId?uid= — profile (display name + known aliases)
app.get('/api/players/:playerId', async (req, res) => {
    if (!playersCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        let profile = await playersCollection.findOne({ playerId: req.params.playerId });
        let mergedFrom = null;
        if (!profile && playerTombstonesCollection) {
            const t = await playerTombstonesCollection.findOne({ playerId: req.params.playerId });
            if (t) { mergedFrom = t.playerId; profile = await playersCollection.findOne({ ownerUid: t.ownerUid, playerId: await canonicalPlayerId(t.ownerUid, t.mergedInto) }); }
        }
        if (!profile) return res.status(404).json({ success: false, error: 'Player not found' });
        res.json({ success: true, playerId: profile.playerId, displayName: profile.displayName, aliases: (profile.nameKeys || []).filter(k => !String(k).startsWith('#')), ...(mergedFrom ? { mergedFrom } : {}) });
    } catch (err) {
        console.log('Player profile fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load player' });
    }
});

// GET /api/players/:playerId/stats?scope=match|tournament|career&... — same
// contract as /api/stats/player/:playerKey, addressed by the permanent
// playerId instead of a raw name string, and automatically covering every
// nameKey ever merged into this playerId.
app.get('/api/players/:playerId/stats', async (req, res) => {
    const pks = await nameKeysForPlayerId(req.params.playerId);
    if (!pks.length) return res.status(404).json({ success: false, error: 'Player not found' });
    try {
        const result = await runPlayerStatsQuery(pks, req);
        if (result.httpError) return res.status(result.httpError).json({ success: false, error: result.message });
        res.json({ success: true, playerId: req.params.playerId, ...result });
    } catch (err) {
        console.log('Player-stats (by playerId) fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load player stats' });
    }
});

// GET /api/players/:playerId/tournaments?uid=
app.get('/api/players/:playerId/tournaments', async (req, res) => {
    const pks = await nameKeysForPlayerId(req.params.playerId);
    if (!pks.length) return res.status(404).json({ success: false, error: 'Player not found' });
    try {
        const result = await runPlayerTournamentHistory(pks, req);
        if (result.httpError) return res.status(result.httpError).json({ success: false, error: result.message });
        res.json({ success: true, playerId: req.params.playerId, ...result });
    } catch (err) {
        console.log('Player-tournament-history (by playerId) fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load tournament history' });
    }
});

// ================================================================
// 🏏 SAVED TEAMS — a team created once (name, logo, colour, players with
// their permanent player ids) and reused for every later match, instead
// of being re-typed. One document per owner + team name: saving a team
// whose name already exists never makes "D Y Patil 2" — it is refused
// (or, with mode 'ensure', the existing team is handed back).
//
// Played matches are untouched by any of this: each match record keeps
// its own copy of the teams as they were (teamA/teamB + squadA/squadB),
// and only carries the teamId as a reference. Changing a saved team's
// logo or players later changes future matches only.
//
// Players are never minted here on a whim: a player picked from the
// account's player list keeps their id (resolvePlayerIdExplicit), and a
// typed name goes through the same find-or-create the squad "+ Add" uses
// (resolvePlayerId), so an existing player is reused, not duplicated.
// ================================================================
function teamNameKey(name) { return String(name || '').trim().toLowerCase().replace(/\s+/g, ' '); }
const TEAM_LOGO_MAX_CHARS = 400000; // a panel-compressed logo is ~5–40 KB
function sanitizeTeamColor(c) {
    const v = String(c || '').trim();
    return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v) ? v : '';
}
// '' = no logo; null = not an acceptable logo (caller refuses the save)
function sanitizeTeamLogo(u) {
    const v = String(u || '').trim();
    if (!v) return '';
    if (v.length > TEAM_LOGO_MAX_CHARS) return null;
    if (/^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(v)) return v;
    if (/^https:\/\/[^\s"'<>]+$/i.test(v)) return v;
    return null;
}
// hands: { playerId -> 'L' | 'R' } from the players' own profiles (batHandsFor)
// — a player's hand is shown with the team, never stored on it. rev counts
// the saves of the team, so a laptop holding an older copy can be told
// (TEAM_CHANGED) instead of saving over a newer squad.
function publicTeam(doc, hands) {
    if (!doc) return null;
    return {
        teamId: doc.teamId, name: doc.name, short: doc.short || '', color: doc.color || '', logoUrl: doc.logoUrl || '',
        players: (doc.players || []).map(p => ({ id: p.id, name: p.name, isXI: p.isXI !== false, ...(hands && hands[p.id] ? { hand: hands[p.id] } : {}) })),
        captainId: doc.captainId || null, wkId: doc.wkId || null,
        rev: Number(doc.rev) || 0,
        createdAt: doc.createdAt || null, updatedAt: doc.updatedAt || null
    };
}
async function publicTeamWithHands(ownerUid, doc) {
    if (!doc) return null;
    return publicTeam(doc, await batHandsFor(ownerUid, (doc.players || []).map(p => p.id)));
}
// input: { teamId?, name, short?, color?, logoUrl?, players:[{id?,name,isXI?,hand?}], captainId?, wkId?, baseRev? }
// mode: 'save' (default) | 'ensure' (an existing team of that name is returned as-is)
// A player's `hand` ('L' | 'R'), when given, is stored on that player's
// profile (only send it for a hand the scorer just picked). baseRev, when
// given, is the rev of the copy the change was made on: a team saved since
// then is not written over (409 TEAM_CHANGED, with the team as it is now).
async function saveTeamRecord(ownerUid, input, opts) {
    opts = opts || {};
    input = input || {};
    if (!teamsCollection) return { status: 503, body: { success: false, error: 'Database not configured' } };
    const name = String(input.name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!name) return { status: 400, body: { success: false, error: 'Team name required' } };
    const nameKey = teamNameKey(name);
    const logoUrl = sanitizeTeamLogo(input.logoUrl);
    if (logoUrl === null) return { status: 400, body: { success: false, error: 'The logo must be a PNG, JPG or WebP image (or an https link) under 300 KB' } };
    const color = sanitizeTeamColor(input.color);
    const short = String(input.short || '').trim().slice(0, 6);
    const teamId = typeof input.teamId === 'string' && input.teamId.trim() ? input.teamId.trim() : null;

    const sameName = await teamsCollection.findOne({ ownerUid, nameKey });
    if (!teamId && sameName) {
        if (opts.mode === 'ensure') return { status: 200, body: { success: true, team: await publicTeamWithHands(ownerUid, sameName), reused: true } };
        return { status: 409, body: { success: false, code: 'TEAM_EXISTS', error: `A team called "${sameName.name}" already exists — pick it from Existing Teams`, team: await publicTeamWithHands(ownerUid, sameName) } };
    }
    if (teamId && sameName && sameName.teamId !== teamId) {
        return { status: 409, body: { success: false, code: 'TEAM_EXISTS', error: `Another team is already called "${sameName.name}"`, team: await publicTeamWithHands(ownerUid, sameName) } };
    }
    let existing = null;
    const baseRev = input.baseRev == null || input.baseRev === '' ? null : Number(input.baseRev);
    const changedSince = async (doc) => ({ status: 409, body: { success: false, code: 'TEAM_CHANGED',
        error: `"${doc.name}" was changed on another device after you opened it`, team: await publicTeamWithHands(ownerUid, doc) } });
    if (teamId) {
        existing = await teamsCollection.findOne({ ownerUid, teamId });
        if (!existing) return { status: 404, body: { success: false, error: 'Team not found' } };
        if (baseRev !== null && (Number(existing.rev) || 0) !== baseRev) return changedSince(existing);
    }

    const players = [];
    const seen = new Set();
    const handsNotSaved = [];
    for (const p of (Array.isArray(input.players) ? input.players : []).slice(0, 60)) {
        const pname = String((p && p.name) || '').trim().replace(/\s+/g, ' ').slice(0, 60);
        if (!pname) continue;
        const given = p && typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 64) : null;
        let id = given ? await resolvePlayerIdExplicit(ownerUid, given, pname) : await resolvePlayerId(ownerUid, pname);
        if (!id) id = given; // no player database — keep what the panel had
        if (!id) return { status: 503, body: { success: false, error: 'Players could not be registered — try again' } };
        if (seen.has(id)) continue;
        seen.add(id);
        players.push({ id, name: pname, isXI: !(p && p.isXI === false) });
        const hand = normalizeBatHand(p && p.hand);
        if (hand && !(await setPlayerBatHand(ownerUid, id, pname, hand).catch(() => null))) handsNotSaved.push(pname);
    }
    const captainId = players.some(p => p.id === input.captainId) ? input.captainId : null;
    const wkId = players.some(p => p.id === input.wkId) ? input.wkId : null;
    const now = Date.now();
    const fields = { name, nameKey, short, color, logoUrl, players, captainId, wkId, updatedAt: now };
    const extra = handsNotSaved.length ? { handsNotSaved } : {};

    if (existing) {
        const rev = (Number(existing.rev) || 0) + 1;
        // (only over the copy that was read — a save from another laptop in between is not lost)
        const r = await teamsCollection.updateOne({ ownerUid, teamId, ...(existing.rev == null ? { rev: { $exists: false } } : { rev: existing.rev }) }, { $set: { ...fields, rev } });
        if (!r.matchedCount) return changedSince(await teamsCollection.findOne({ ownerUid, teamId }) || existing);
        return { status: 200, body: { success: true, team: await publicTeamWithHands(ownerUid, { ...existing, ...fields, rev }), ...extra } };
    }
    const doc = { ownerUid, teamId: 't_' + crypto.randomBytes(6).toString('hex'), ...fields, rev: 1, createdAt: now, createdBy: opts.creatorEmail || null };
    try {
        await teamsCollection.insertOne(doc);
    } catch (err) {
        if (err && err.code === 11000) { // saved at the same instant from another laptop
            const again = await teamsCollection.findOne({ ownerUid, nameKey });
            if (again) return opts.mode === 'ensure'
                ? { status: 200, body: { success: true, team: await publicTeamWithHands(ownerUid, again), reused: true } }
                : { status: 409, body: { success: false, code: 'TEAM_EXISTS', error: `A team called "${again.name}" already exists`, team: await publicTeamWithHands(ownerUid, again) } };
        }
        throw err;
    }
    return { status: 201, body: { success: true, team: await publicTeamWithHands(ownerUid, doc), ...extra } };
}

// 🛟 SAVED TEAMS FROM BEFORE THE SQUAD WAS KEPT — once per account, the first
// time its teams are loaded:
//   • a saved team with NO players gets the squad (same player ids) of the
//     latest match it played in — by its teamId, else by its name. A team
//     that has players is never touched.
//   • a player's batting hand that so far was only noted on match squads
//     (hand 'L') goes onto their profile — only when the profile has no hand
//     yet, and only when the latest match that player was in says so.
// Only empty fields are filled; nothing is removed. Marked done in settings.
const profileBackfillRuns = new Map(); // ownerUid -> promise (one run at a time)
function backfillOwnerProfiles(ownerUid) {
    if (!ownerUid || !teamsCollection || !matchRecordsCollection || !playersCollection || !settingsCollection) return Promise.resolve(null);
    if (!profileBackfillRuns.has(ownerUid)) {
        profileBackfillRuns.set(ownerUid, runOwnerProfileBackfill(ownerUid).catch(err => {
            console.log('Saved team / player backfill error (will retry):', err);
            profileBackfillRuns.delete(ownerUid);
            return null;
        }));
    }
    return profileBackfillRuns.get(ownerUid);
}
async function runOwnerProfileBackfill(ownerUid) {
    const flagId = 'profileBackfill:' + ownerUid;
    const flag = await settingsCollection.findOne({ _id: flagId });
    if (flag && flag.done) return flag;
    const records = (await matchRecordsCollection.find({ ownerUid },
        { projection: { matchId: 1, savedAt: 1, updatedAt: 1, upcoming: 1, 'teamA.name': 1, 'teamA.teamId': 1, 'teamB.name': 1, 'teamB.teamId': 1, squadA: 1, squadB: 1 } }).toArray())
        .filter(r => r && !r.upcoming)
        .sort((a, b) => String(a.savedAt || '').localeCompare(String(b.savedAt || '')) || (Number(a.updatedAt) || 0) - (Number(b.updatedAt) || 0));
    const squadByTeamId = new Map(), squadByName = new Map(), handOf = new Map(); // latest wins
    for (const r of records) {
        for (const side of ['A', 'B']) {
            const t = r['team' + side] || {}, sq = r['squad' + side];
            const list = sq && Array.isArray(sq.players) ? sq.players.filter(p => p && p.id && String(p.name || '').trim()) : [];
            if (!list.length) continue;
            const squad = { matchId: r.matchId, captainId: sq.captainId || null, wkId: sq.wkId || null,
                players: list.map(p => ({ id: String(p.id), name: String(p.name).trim(), isXI: p.impactIn ? false : p.impactOut ? true : p.isXI !== false })) };
            if (t.teamId) squadByTeamId.set(t.teamId, squad);
            if (teamNameKey(t.name)) squadByName.set(teamNameKey(t.name), squad);
            list.forEach(p => handOf.set(String(p.id), { hand: p.hand === 'L' ? 'L' : null, name: String(p.name).trim() }));
        }
    }
    let teams = 0, hands = 0;
    for (const t of await teamsCollection.find({ ownerUid }).toArray()) {
        if ((t.players || []).length) continue;
        const sq = squadByTeamId.get(t.teamId) || squadByName.get(t.nameKey || teamNameKey(t.name));
        if (!sq) continue;
        const players = [], seen = new Set();
        for (const p of sq.players) {
            const id = await resolvePlayerIdExplicit(ownerUid, p.id, p.name);
            if (!id || seen.has(id)) continue;
            seen.add(id);
            players.push({ id, name: p.name.slice(0, 60), isXI: p.isXI });
        }
        if (!players.length) continue;
        const r = await teamsCollection.updateOne({ ownerUid, teamId: t.teamId, ...(t.rev == null ? { rev: { $exists: false } } : { rev: t.rev }) },
            { $set: { players, captainId: seen.has(sq.captainId) ? sq.captainId : null, wkId: seen.has(sq.wkId) ? sq.wkId : null,
                rev: (Number(t.rev) || 0) + 1, updatedAt: Date.now(), squadFromMatch: sq.matchId || null } });
        if (r.matchedCount) teams++;
    }
    for (const [id, h] of handOf) {
        if (h.hand !== 'L') continue;
        const playerId = await canonicalPlayerId(ownerUid, id);
        let r = await playersCollection.updateOne({ ownerUid, playerId, batHand: { $exists: false } }, { $set: { batHand: 'L', batHandAt: Date.now(), batHandFrom: 'match-squad' } });
        if (!r.matchedCount && !(await playersCollection.findOne({ ownerUid, playerId }, { projection: { _id: 1 } }))) {
            await resolvePlayerIdExplicit(ownerUid, playerId, h.name);
            r = await playersCollection.updateOne({ ownerUid, playerId, batHand: { $exists: false } }, { $set: { batHand: 'L', batHandAt: Date.now(), batHandFrom: 'match-squad' } });
        }
        if (r.matchedCount) hands++;
    }
    const done = { done: true, teams, hands, at: Date.now() };
    await settingsCollection.updateOne({ _id: flagId }, { $set: done }, { upsert: true });
    if (teams || hands) console.log(`🛟 Saved teams of ${ownerUid}: ${teams} squad(s) filled from their latest match, ${hands} batting hand(s) moved onto player profiles.`);
    return done;
}

// GET /api/teams?uid= — this account's saved teams, A→Z, each player with
// their batting hand (from their profile).
app.get('/api/teams', requireAuthorizedCreator, async (req, res) => {
    if (!teamsCollection) return res.json({ success: true, teams: [] });
    try {
        const ownerUid = ownerUidFrom(req);
        await backfillOwnerProfiles(ownerUid);
        const docs = await teamsCollection.find({ ownerUid }).toArray();
        const hands = await batHandsFor(ownerUid, docs.flatMap(d => (d.players || []).map(p => p.id)));
        res.json({ success: true, teams: docs.map(d => publicTeam(d, hands)).sort((a, b) => a.name.localeCompare(b.name)) });
    } catch (err) {
        console.log('Teams fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load teams' });
    }
});

// POST /api/teams?uid=  { team: {...}, mode?: 'save' | 'ensure' }
app.post('/api/teams', requireAuthorizedCreator, async (req, res) => {
    try {
        const body = req.body || {};
        const r = await saveTeamRecord(ownerUidFrom(req), body.team, { mode: body.mode === 'ensure' ? 'ensure' : 'save', creatorEmail: req.creatorEmail });
        res.status(r.status).json(r.body);
    } catch (err) {
        console.log('Team save error:', err);
        res.status(500).json({ success: false, error: 'Could not save the team' });
    }
});

// ================================================================
// 💬 SUPPORT CHATBOT — answers visitor questions on the marketing site
// (index.html) using Claude. Grounded with a short product brief so it
// sticks to real Scorvix features/FAQ instead of guessing at pricing or
// capabilities that don't exist. Requires ANTHROPIC_API_KEY to be set;
// safe no-op (friendly error) if it isn't, same pattern as the other
// optional integrations above.
// ================================================================
const SUPPORT_SYSTEM_PROMPT = `You are the support assistant embedded on Scorvix's website (a browser-based broadcast graphics tool for live sports scoreboards/overlays).

Ground truth about Scorvix — only state things from this brief; if asked something not covered here (pricing, roadmap dates, something you're unsure of), say you're not certain and suggest the visitor reach out to the team directly rather than guessing:
- What it is: a browser-based control panel + browser-source overlay for live sports scoreboards, controllable from a phone or laptop, no software install.
- Sports supported today: Table Tennis, Football, Cricket (more sports planned).
- Setup: sign in with Google, open the control panel, paste the unique overlay link into streaming software as a browser source.
- Works with: OBS Studio, vMix, Streamlabs, or any software supporting browser-source inputs.
- Live updates: every change in the control panel (score, timer, team colors, logos) reflects on the overlay instantly.
- Security: each user signs in with Google and gets a private, unique overlay room only they control.
- Cricket-specific: ball-by-ball scoring, batting/bowling cards, Excel export, and a League/Tournament mode that tracks stats across multiple matches saved under the same league name.

Style: concise, friendly, plain language, no more than a few sentences unless the visitor asks for detail. Never invent features, pricing, or timelines not listed above.`;

app.post('/api/support-chat', async (req, res) => {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
        return res.status(503).json({ success: false, error: 'Support chat is not configured yet.' });
    }
    const incoming = Array.isArray(req.body.messages) ? req.body.messages : [];
    if (!incoming.length) return res.status(400).json({ success: false, error: 'messages required' });

    // Keep only the last 12 turns and hard-cap message length — visitor
    // input, never trust it blindly for size going into an LLM call.
    const messages = incoming.slice(-12).map(m => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: String(m.content || '').slice(0, 2000)
    }));

    try {
        const response = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01'
            },
            body: JSON.stringify({
                model: 'claude-sonnet-4-6',
                max_tokens: 400,
                system: SUPPORT_SYSTEM_PROMPT,
                messages
            })
        });
        const data = await response.json();
        if (!response.ok) {
            console.log('Support chat API error:', data);
            return res.status(502).json({ success: false, error: 'Support chat is temporarily unavailable.' });
        }
        const reply = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
        res.json({ success: true, reply: reply || "Sorry, I didn't catch that — could you rephrase?" });
    } catch (err) {
        console.log('Support chat error:', err);
        res.status(500).json({ success: false, error: 'Support chat is temporarily unavailable.' });
    }
});

// ================================================================
// 🎯 SPORT TEMPLATES — public read, owner-only write.
// index.html's loadDynamicSports() has been calling /api/get-sports
// since before this route existed (it was 404ing silently). This is
// the real implementation, backed by the new `templates` Mongo
// collection — no mock data, just genuinely empty until the owner
// adds one from the Admin Portal.
// ================================================================
app.get('/api/get-sports', async (req, res) => {
    if (!templatesCollection) return res.json([]);
    try {
        const sports = await templatesCollection.find({}, { projection: { panelCode: 0, overlayCode: 0, overlays: 0 } }).sort({ createdAt: 1 }).toArray();
        res.json(sports.map(s => ({ name: s.name, icon: s.icon, slug: s.slug })));
    } catch (err) {
        console.log('get-sports error:', err);
        res.json([]);
    }
});

// ================================================================
// 🛡️ OWNER ADMIN PORTAL API — every route below requires requireOwner.
// A normal user hitting any of these (even with a valid login, even by
// guessing the URL) gets a 403 Access Denied — this is the real
// server-side enforcement the frontend button/page cannot substitute for.
// ================================================================
const adminRouter = express.Router();
adminRouter.use(requireOwner);

// ---- 🧊 GLOBAL LIVE SCORE & OVERLAY FREEZE (owner-only, see publish-freeze.js) ----
// GET: the switch as it stands. POST { frozen: true | false }: on / off.
// Only the owner account reaches these (requireOwner above: a verified
// Firebase ID token whose email is OWNER_EMAIL — never an email the request
// names); anyone else gets 403 before they run. Nothing else on the site
// reads or shows the switch.
//
// 🔒 On top of the owner sign-in, the switch has its own password: the
// Owner Admin card stays blurred until it is typed, and every change sends
// it again. Only its scrypt hash (with a random salt) is kept, in the
// settings collection — never the password, never in the code. The owner
// sets it the first time (POST /publish-freeze/key); changing it needs the
// current one. Wrong tries: five in 15 minutes, then 15 minutes' wait.
const FREEZE_KEY_ID = 'publishFreezeKey';
const FREEZE_KEY_WINDOW_MS = 15 * 60 * 1000, FREEZE_KEY_MAX_FAILS = 5;
let freezeKeyFails = [];
const freezeKeyHash = (key, salt) => new Promise((resolve, reject) =>
    crypto.scrypt(key, Buffer.from(salt, 'hex'), 32, { N: 16384, r: 8, p: 1 }, (err, out) => err ? reject(err) : resolve(out)));
function freezeKeyOk(v) { return typeof v === 'string' && v.length >= 4 && v.length <= 64; }
function freezeKeyLockedOut() {
    const now = Date.now();
    freezeKeyFails = freezeKeyFails.filter(t => now - t < FREEZE_KEY_WINDOW_MS);
    return freezeKeyFails.length >= FREEZE_KEY_MAX_FAILS;
}
async function freezeKeyIsSet() {
    if (!settingsCollection) return false;
    const doc = await settingsCollection.findOne({ _id: FREEZE_KEY_ID });
    return !!(doc && doc.hash && doc.salt);
}
// 'ok' | 'unset' | 'wrong' | 'locked' | 'unavailable'
async function checkFreezeKey(key) {
    if (!settingsCollection) return 'unavailable';
    if (freezeKeyLockedOut()) return 'locked';
    const doc = await settingsCollection.findOne({ _id: FREEZE_KEY_ID });
    if (!doc || !doc.hash || !doc.salt) return 'unset';
    if (!freezeKeyOk(key)) { freezeKeyFails.push(Date.now()); return 'wrong'; }
    const got = await freezeKeyHash(key, doc.salt), want = Buffer.from(doc.hash, 'hex');
    if (got.length === want.length && crypto.timingSafeEqual(got, want)) return 'ok';
    freezeKeyFails.push(Date.now());
    return 'wrong';
}
function refuseFreezeKey(res, r) {
    if (r === 'unset') return res.status(409).json({ success: false, keySet: false, error: 'Set a password for the freeze switch first' });
    if (r === 'locked') return res.status(429).json({ success: false, error: 'Too many wrong passwords — try again in 15 minutes' });
    if (r === 'unavailable') return res.status(503).json({ success: false, error: 'The database is not reachable right now' });
    return res.status(401).json({ success: false, error: 'Wrong password' });
}
async function publishFreezeView() {
    const s = publishFreeze.status();
    let keySet = false;
    try { keySet = await freezeKeyIsSet(); } catch (e) { /* shown as not set: nothing can change without it */ }
    return { success: true, frozen: s.frozen, frozenAt: s.frozenAt, changedAt: s.changedAt, changedBy: s.changedBy, available: !!(s.available && settingsCollection), keySet };
}
adminRouter.get('/publish-freeze', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await publishFreezeView());
});
// the password typed on the card: right or not (nothing else changes)
adminRouter.post('/publish-freeze/unlock', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const r = await checkFreezeKey(req.body && req.body.key);
        if (r !== 'ok') return refuseFreezeKey(res, r);
        res.json({ success: true });
    } catch (err) {
        console.log('Freeze password check error:', (err && err.message) || err);
        res.status(500).json({ success: false, error: 'Could not check the password' });
    }
});
// set the password (first time), or change it (with the current one)
adminRouter.post('/publish-freeze/key', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const body = req.body || {};
    if (!freezeKeyOk(body.newKey)) return res.status(400).json({ success: false, error: 'The new password must be 4 to 64 characters' });
    try {
        const r = await checkFreezeKey(body.key);
        if (r !== 'ok' && r !== 'unset') return refuseFreezeKey(res, r);
        const salt = crypto.randomBytes(16).toString('hex');
        const hash = (await freezeKeyHash(body.newKey, salt)).toString('hex');
        await settingsCollection.updateOne({ _id: FREEZE_KEY_ID }, { $set: { hash, salt, algo: 'scrypt-16384-8-1', updatedAt: Date.now(), updatedBy: req.ownerEmail } }, { upsert: true });
        await logAuditAction(req.ownerEmail, r === 'unset' ? 'Freeze switch password set' : 'Freeze switch password changed', 'Global live score control', null, null);
        res.json({ success: true, keySet: true });
    } catch (err) {
        console.log('Freeze password save error:', (err && err.message) || err);
        res.status(500).json({ success: false, error: 'Could not save the password' });
    }
});
adminRouter.post('/publish-freeze', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const want = req.body && req.body.frozen;
    if (typeof want !== 'boolean') return res.status(400).json({ success: false, error: 'frozen must be true or false' });
    try {
        const k = await checkFreezeKey(req.body.key);
        if (k !== 'ok') return refuseFreezeKey(res, k);
        const before = publishFreeze.isFrozen();
        const r = await publishFreeze.setFrozen(want, req.ownerEmail);
        if (r.changed) {
            // the public pages' short caches hold what they last worked out
            publicTournamentCache.clear();
            publicTournamentsListCache = null;
            // off: each match that moved meanwhile goes to its public pages once, whole
            if (!want) {
                for (const room of r.heldRooms) {
                    try { republishCricketRoom(room); } catch (e) { console.log(`🧊 Could not publish ${room} after the freeze:`, e.message || e); }
                }
            }
            await logAuditAction(req.ownerEmail, want ? 'Global live score & overlays frozen' : 'Global live score & overlays resumed',
                'All live matches', { frozen: before }, { frozen: want });
        }
        res.json({ ...(await publishFreezeView()), changed: r.changed, republished: r.heldRooms.length });
    } catch (err) {
        console.log('Global publishing freeze change error:', (err && err.message) || err);
        res.status((err && err.status) || 500).json({ success: false, error: (err && err.status) ? err.message : 'Could not save the setting — nothing was changed' });
    }
});

// ---- Tournaments: manual status override (owner-only) ----
// Lets ONLY the verified owner (requireOwner — real Firebase-token email
// check, not a client-supplied uid) force what a tournament's card shows on
// the public Tournaments section — e.g. flip a "Live" card to "Completed"
// or back — regardless of what the actual match data would compute.
// status: 'live' | 'completed' | 'ongoing' | 'upcoming' to force it, or
// null/omitted to clear the override and go back to automatic status.
adminRouter.post('/tournaments/:leagueKey/status', async (req, res) => {
    if (!leaguesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const leagueKey = leagueKeyFor(req.params.leagueKey);
    const allowed = ['live', 'completed', 'ongoing', 'upcoming', null];
    const status = req.body && req.body.status ? String(req.body.status) : null;
    if (!leagueKey) return res.status(400).json({ success: false, error: 'League key required' });
    if (!allowed.includes(status)) return res.status(400).json({ success: false, error: 'status must be live, completed, ongoing, upcoming, or null' });
    try {
        // req.ownerUid comes straight from requireOwner's verified ID token
        // (this whole router is chhayajeeth-only) — no extra lookup needed.
        const ownerUid = req.ownerUid;
        if (mergeLockResponse(res, ownerUid, leagueKey)) return;
        const before = await leaguesCollection.findOne({ ownerUid, leagueKey }, { projection: { statusOverride: 1, displayName: 1 } });
        if (!before) return res.status(404).json({ success: false, error: 'Tournament not found' });
        await leaguesCollection.updateOne(
            { ownerUid, leagueKey },
            status ? { $set: { statusOverride: status } } : { $unset: { statusOverride: '' } }
        );
        publicTournamentsListCache = null; // reflect the change immediately, not after up to 8s
        await logAuditAction(req.ownerEmail, 'Tournament status override', before.displayName || leagueKey, before.statusOverride || null, status);
        res.json({ success: true, status });
    } catch (err) {
        console.log('Tournament status override error:', err);
        res.status(500).json({ success: false, error: 'Could not update tournament status' });
    }
});

// ---- Tournaments: status + visibility manager (owner-only, ANY creator) ----
// Powers the "Manage" control on every tournament card on index.html. Unlike
// the route above (which is pinned to req.ownerUid — the OWNER's own
// tournaments only), this one takes the target tournament's ownerUid
// explicitly in the URL, exactly like the existing cross-owner
// /tournaments/search and /tournament/:ownerUid/:leagueKey routes above, so
// chhayajeeth@gmail.com can flip the status/visibility of ANY tournament —
// workallsportslive@gmail.com's, vinitkrkr1@gmail.com's, or their own —
// regardless of who created it. Authorization is still 100% server-side:
// adminRouter.use(requireOwner) above already rejected anyone whose verified
// Firebase ID token isn't chhayajeeth@gmail.com before this handler even
// runs — nothing here trusts a client-supplied email, uid, or role.
//
// Body: { status?: 'live'|'ongoing'|'completed'|'upcoming'|null,
//          visibility?: 'public'|'private'|null }
// Either or both may be sent; only the fields actually present are changed
// (matches, players, clips, leaderboard, creator and every other field on
// the tournament doc are left untouched). null clears that override and
// falls back to the automatic value.
adminRouter.post('/tournaments/:ownerUid/:leagueKey/manage', async (req, res) => {
    if (!leaguesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const ownerUid = String(req.params.ownerUid || '').trim();
    const leagueKey = leagueKeyFor(req.params.leagueKey);
    if (!ownerUid || !leagueKey) return res.status(400).json({ success: false, error: 'Tournament identifier required' });
    if (leagueKey === SINGLE_MATCHES_LEAGUE_KEY) return res.status(400).json({ success: false, error: 'Cannot manage the single-matches bucket' });

    const body = req.body || {};
    const hasStatus = Object.prototype.hasOwnProperty.call(body, 'status');
    const hasVisibility = Object.prototype.hasOwnProperty.call(body, 'visibility');
    if (!hasStatus && !hasVisibility) return res.status(400).json({ success: false, error: 'status or visibility required' });

    const allowedStatus = ['live', 'ongoing', 'completed', 'upcoming', null];
    const allowedVisibility = ['public', 'private', null];
    const status = hasStatus ? (body.status ? String(body.status) : null) : undefined;
    const visibility = hasVisibility ? (body.visibility ? String(body.visibility) : null) : undefined;
    if (hasStatus && !allowedStatus.includes(status)) return res.status(400).json({ success: false, error: 'status must be live, ongoing, completed, upcoming, or null' });
    if (hasVisibility && !allowedVisibility.includes(visibility)) return res.status(400).json({ success: false, error: 'visibility must be public, private, or null' });
    if (mergeLockResponse(res, ownerUid, leagueKey)) return;

    try {
        const before = await leaguesCollection.findOne(
            { ownerUid, leagueKey },
            { projection: { statusOverride: 1, visibilityOverride: 1, displayName: 1, publicToken: 1 } }
        );
        // Validate the tournament ID for real — a caller can't reach another
        // tournament just by editing ownerUid/leagueKey in the request, they
        // can only ever act on a doc that genuinely exists at that address.
        if (!before) return res.status(404).json({ success: false, error: 'Tournament not found' });

        const setFields = {};
        const unsetFields = {};
        if (hasStatus) { if (status) setFields.statusOverride = status; else unsetFields.statusOverride = ''; }
        if (hasVisibility) { if (visibility) setFields.visibilityOverride = visibility; else unsetFields.visibilityOverride = ''; }
        const update = {};
        if (Object.keys(setFields).length) update.$set = setFields;
        if (Object.keys(unsetFields).length) update.$unset = unsetFields;

        // Only the two override fields are ever touched here — matches,
        // players, clips, leaderboards, creator and every other field on the
        // tournament doc are left exactly as they were.
        await leaguesCollection.updateOne({ ownerUid, leagueKey }, update);

        publicTournamentsListCache = null; // reflect on the homepage immediately, not after up to 8s
        if (before.publicToken) publicTournamentCache.delete(before.publicToken); // ditto for the tournament's own public page

        const previousStatus = before.statusOverride || null;
        const previousVisibility = before.visibilityOverride || null;
        const newStatus = hasStatus ? status : previousStatus;
        const newVisibility = hasVisibility ? visibility : previousVisibility;

        await logAuditAction(
            req.ownerEmail,
            'Tournament status/visibility update',
            before.displayName || leagueKey,
            { previousStatus, previousVisibility },
            { newStatus, newVisibility },
            { changedBy: req.ownerEmail, changedAt: new Date(), previousStatus, newStatus, previousVisibility, newVisibility }
        );

        res.json({ success: true, status: newStatus, visibility: newVisibility });
    } catch (err) {
        console.log('Tournament manage error:', err);
        res.status(500).json({ success: false, error: 'Could not update tournament' });
    }
});

// ---- Tournaments: the card thumbnail (owner-only, ANY creator's tournament) ----
// Same addressing and gate as /manage above (adminRouter → requireOwner).
//   PUT    …/thumbnail?x=&y=&expect=   the picture itself (image/jpeg | png | webp)
//   POST   …/thumbnail/focus           { x, y, expect } — what the 16:9 frame shows
//   DELETE …/thumbnail?expect=         back to the designed fallback
// `expect` is the thumbV the edit started from (0: never had one). The new
// picture is stored first and the doc pointed at it only after that worked,
// so a failed upload or a failed save leaves the old picture exactly as it
// was (and a new object that never got pointed at is removed again).
const readThumbBody = (() => {
    const parse = express.raw({ type: Object.keys(TOURNAMENT_THUMB_TYPES), limit: TOURNAMENT_THUMB_MAX_BYTES });
    return (req, res, next) => parse(req, res, (err) => {
        if (!err) return next();
        if (err.type === 'entity.too.large') {
            const mb = TOURNAMENT_THUMB_MAX_BYTES / 1048576;
            return res.status(413).json({ success: false, error: `That picture is too big — up to ${mb >= 1 ? `${Math.round(mb * 10) / 10} MB` : `${Math.round(TOURNAMENT_THUMB_MAX_BYTES / 1024)} KB`}` });
        }
        return res.status(400).json({ success: false, error: 'Could not read that picture' });
    });
})();
async function thumbTarget(req, res) {
    if (!leaguesCollection) { res.status(503).json({ success: false, error: 'Database not configured' }); return null; }
    const ownerUid = String(req.params.ownerUid || '').trim();
    const leagueKey = leagueKeyFor(req.params.leagueKey);
    if (!ownerUid || !leagueKey || leagueKey === SINGLE_MATCHES_LEAGUE_KEY) { res.status(400).json({ success: false, error: 'Tournament identifier required' }); return null; }
    if (mergeLockResponse(res, ownerUid, leagueKey)) return null;
    // a real tournament at that address — editing the ids reaches nothing else
    const doc = await leaguesCollection.findOne({ ownerUid, leagueKey }, { projection: { thumb: 1, thumbV: 1, displayName: 1, publicToken: 1 } });
    if (!doc) { res.status(404).json({ success: false, error: 'Tournament not found' }); return null; }
    return { ownerUid, leagueKey, doc, v: Number(doc.thumbV) || 0 };
}
function expectedThumbV(raw) {
    if (raw === undefined || raw === null || raw === '') return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : null;
}
function thumbConflict(res, doc) {
    return res.status(409).json({ success: false, code: 'THUMB_CHANGED', error: 'This thumbnail was just changed somewhere else — showing the newest one now',
        thumb: publicThumb(doc && doc.thumb), thumbV: Number(doc && doc.thumbV) || 0 });
}
const atThumbV = (t, v) => ({ ownerUid: t.ownerUid, leagueKey: t.leagueKey, thumbV: v ? v : { $in: [null, 0] } });
async function currentThumbDoc(t) {
    return leaguesCollection.findOne({ ownerUid: t.ownerUid, leagueKey: t.leagueKey }, { projection: { thumb: 1, thumbV: 1 } });
}

adminRouter.put('/tournaments/:ownerUid/:leagueKey/thumbnail', readThumbBody, async (req, res) => {
    try {
        const t = await thumbTarget(req, res);
        if (!t) return;
        const expect = expectedThumbV(req.query.expect);
        if (expect === null) return res.status(400).json({ success: false, error: 'expect (the thumbnail version this edit started from) is required' });
        if (expect !== t.v) return thumbConflict(res, t.doc);
        const buf = Buffer.isBuffer(req.body) ? req.body : null;
        if (!buf || !buf.length) return res.status(415).json({ success: false, error: 'Send a JPG, PNG or WebP picture' });
        const info = imageInfo(buf);
        if (!info) return res.status(415).json({ success: false, error: 'That file is not a JPG, PNG or WebP picture' });
        if (!(info.w > 0 && info.h > 0) || info.w > 12000 || info.h > 12000) return res.status(422).json({ success: false, error: 'That picture\'s size could not be read' });
        if (Math.min(info.w, info.h * 16 / 9) < TOURNAMENT_THUMB_MIN_WIDTH) {
            return res.status(422).json({ success: false, error: `That picture is too small for a sharp card — it needs at least ${TOURNAMENT_THUMB_MIN_WIDTH} × ${Math.round(TOURNAMENT_THUMB_MIN_WIDTH * 9 / 16)}` });
        }
        if (!r2Client || !R2_BUCKET_NAME || !R2_PUBLIC_URL) return res.status(503).json({ success: false, error: 'Picture storage (R2) is not set up on this server — nothing was changed' });

        const key = `tournament-thumbs/${crypto.randomBytes(12).toString('hex')}.${TOURNAMENT_THUMB_TYPES[info.type]}`;
        const colours = thumbPalette(buf);   // read while it uploads
        try {
            await r2Client.send(new PutObjectCommand({
                Bucket: R2_BUCKET_NAME, Key: key, Body: buf, ContentLength: buf.length, ContentType: info.type,
                CacheControl: 'public, max-age=31536000, immutable' // a new picture always gets a new key
            }));
        } catch (err) {
            console.log(`Tournament thumbnail upload error (${key}):`, err.message || err);
            return res.status(502).json({ success: false, error: 'Could not store the picture — the old one is unchanged, try again' });
        }
        const thumb = {
            key, url: `${R2_PUBLIC_URL}/${key}`, type: info.type, w: info.w, h: info.h, bytes: buf.length,
            focus: { x: cleanThumbFocus(req.query.x), y: cleanThumbFocus(req.query.y) }, at: Date.now(), by: req.ownerEmail
        };
        const palette = await colours;
        if (palette) thumb.palette = palette;   // else read later (backfillThumbPalette)
        let saved;
        try {
            saved = await leaguesCollection.updateOne(atThumbV(t, expect), { $set: { thumb, thumbV: expect + 1 } });
        } catch (err) {
            await deleteThumbObject(key);
            throw err;
        }
        if (!saved || !saved.matchedCount) {
            await deleteThumbObject(key);
            const now = await currentThumbDoc(t);
            return now ? thumbConflict(res, now) : res.status(404).json({ success: false, error: 'Tournament not found' });
        }
        const old = t.doc.thumb && t.doc.thumb.key;
        if (old && old !== key) await deleteThumbObject(old);
        invalidateTournamentCaches(t.doc.publicToken);
        await logAuditAction(req.ownerEmail, 'Tournament thumbnail set', t.doc.displayName || t.leagueKey,
            old ? { url: t.doc.thumb.url } : null, { url: thumb.url, w: thumb.w, h: thumb.h, bytes: thumb.bytes, focus: thumb.focus });
        res.json({ success: true, thumb: publicThumb(thumb), thumbV: expect + 1 });
    } catch (err) {
        console.log('Tournament thumbnail save error:', err);
        res.status(500).json({ success: false, error: 'Could not save the thumbnail — the old one is unchanged' });
    }
});

adminRouter.post('/tournaments/:ownerUid/:leagueKey/thumbnail/focus', async (req, res) => {
    try {
        const t = await thumbTarget(req, res);
        if (!t) return;
        const body = req.body || {};
        const expect = expectedThumbV(body.expect);
        if (expect === null) return res.status(400).json({ success: false, error: 'expect (the thumbnail version this edit started from) is required' });
        if (expect !== t.v) return thumbConflict(res, t.doc);
        if (!t.doc.thumb || !t.doc.thumb.key) return res.status(404).json({ success: false, error: 'This tournament has no thumbnail yet' });
        const focus = { x: cleanThumbFocus(body.x), y: cleanThumbFocus(body.y) };
        const saved = await leaguesCollection.updateOne(atThumbV(t, expect), { $set: { 'thumb.focus': focus, thumbV: expect + 1 } });
        if (!saved.matchedCount) return thumbConflict(res, (await currentThumbDoc(t)) || t.doc);
        invalidateTournamentCaches(t.doc.publicToken);
        await logAuditAction(req.ownerEmail, 'Tournament thumbnail position', t.doc.displayName || t.leagueKey, t.doc.thumb.focus || null, focus);
        res.json({ success: true, thumb: publicThumb(Object.assign({}, t.doc.thumb, { focus })), thumbV: expect + 1 });
    } catch (err) {
        console.log('Tournament thumbnail focus error:', err);
        res.status(500).json({ success: false, error: 'Could not move the thumbnail' });
    }
});

adminRouter.delete('/tournaments/:ownerUid/:leagueKey/thumbnail', async (req, res) => {
    try {
        const t = await thumbTarget(req, res);
        if (!t) return;
        const expect = expectedThumbV(req.query.expect);
        if (expect === null) return res.status(400).json({ success: false, error: 'expect (the thumbnail version this edit started from) is required' });
        if (expect !== t.v) return thumbConflict(res, t.doc);
        if (!t.doc.thumb) return res.json({ success: true, thumb: null, thumbV: t.v });
        const saved = await leaguesCollection.updateOne(atThumbV(t, expect), { $unset: { thumb: '' }, $set: { thumbV: expect + 1 } });
        if (!saved.matchedCount) return thumbConflict(res, (await currentThumbDoc(t)) || t.doc);
        await deleteThumbObject(t.doc.thumb.key);
        invalidateTournamentCaches(t.doc.publicToken);
        await logAuditAction(req.ownerEmail, 'Tournament thumbnail removed', t.doc.displayName || t.leagueKey, { url: t.doc.thumb.url || null }, null);
        res.json({ success: true, thumb: null, thumbV: expect + 1 });
    } catch (err) {
        console.log('Tournament thumbnail remove error:', err);
        res.status(500).json({ success: false, error: 'Could not remove the thumbnail' });
    }
});

// ================================================================
// 🛡️ OWNER GLOBAL CORRECTION & MANAGEMENT — chhayajeeth@gmail.com only.
// Everything below sits on adminRouter (requireOwner already verified the
// caller's real Firebase ID token IS chhayajeeth@gmail.com — see the
// `adminRouter.use(requireOwner)` line above; nothing here re-checks email
// because the whole router already did). Lets the owner open ANY creator's
// ANY tournament/match/clip — workallsportslive@gmail.com's,
// vinitkrkr1@gmail.com's, or their own — and correct it.
//
// Deliberately reuses the exact same matchRecordsCollection /
// leaguesCollection / clipsCollection documents the live scoring panels and
// public scorecard already read from — no parallel/duplicate data store.
// Tournament leaderboards, points table and player stats are NEVER stored;
// computePointsTable()/computeLeaderboards()/runPlayerStatsQuery() already
// recompute them fresh from matchRecords on every read (see those functions
// above), so correcting a match's saved record is the entire fix — nothing
// downstream needs a manual recalculation step. We only need to clear the
// two short-lived response caches below so the very next read reflects it
// immediately instead of after their normal TTL.
// ================================================================

// Finds a league doc across ALL owners by name (partial, case-insensitive)
// so the owner can locate a tournament without already knowing its ownerUid
// — the Cricket Data tab's list is capped at 50 most-recently-updated, which
// isn't enough to find an older tournament to correct.
adminRouter.get('/tournaments/search', async (req, res) => {
    if (!leaguesCollection || !matchRecordsCollection) return res.json({ success: true, tournaments: [] });
    const q = (req.query.q || '').trim();
    try {
        const filter = { leagueKey: { $ne: SINGLE_MATCHES_LEAGUE_KEY } };
        if (q) filter.displayName = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
        const leagues = await leaguesCollection.find(filter)
            .project({ ownerUid: 1, leagueKey: 1, displayName: 1, updatedAt: 1, sport: 1, publicToken: 1, createdBy: 1, completed: 1, statusOverride: 1, visibilityOverride: 1, liveMatches: 1 })
            .sort({ updatedAt: -1 }).limit(200).toArray();
        const tournaments = await Promise.all(leagues.map(async l => {
            const matchCount = await matchRecordsCollection.countDocuments({ ownerUid: l.ownerUid, leagueKey: l.leagueKey, upcoming: { $ne: true } });
            const creatorEmail = l.createdBy || await getVerifiedEmailForUid(l.ownerUid);
            // 🩹 FIX: statusOverride/publicStatus were being queried (see the
            // .project() above) but never put on the response object, so the
            // admin panel's Explorer grid and dashboard "Live Right Now" /
            // "Completed" counters — which read t.statusOverride/t.publicStatus
            // (see tournamentEffectiveStatus() and loadDashboardExtras() in
            // admin.html) — always fell back to 'upcoming' / 0. Same
            // computation as GET /api/admin/cricket, so both routes now agree.
            const isLive = !!(l.liveMatches && l.liveMatches.length > 0);
            const publicStatus = l.statusOverride || (isLive ? 'live' : (l.completed ? 'completed' : (matchCount > 0 ? 'ongoing' : 'upcoming')));
            const isPrivate = effectiveIsPrivate(l, creatorEmail);
            return {
                ownerUid: l.ownerUid, leagueKey: l.leagueKey, displayName: l.displayName || l.leagueKey,
                sport: l.sport || 'cricket', matchCount, updatedAt: l.updatedAt || null,
                publicToken: l.publicToken || null,
                publicStatus, statusOverride: l.statusOverride || null,
                // "Created by" — this is the one place in the whole app this
                // is ever surfaced (Owner Admin Panel only, never the public
                // API/homepage).
                createdBy: creatorEmail || 'Unknown',
                isPrivate, visibility: isPrivate ? 'private' : 'public',
                visibilityOverride: l.visibilityOverride || null
            };
        }));
        res.json({ success: true, tournaments });
    } catch (err) {
        console.log('Admin tournament search error:', err);
        res.status(500).json({ success: false, error: 'Could not search tournaments' });
    }
});

// Full match list for one tournament (any owner) — the correction screen's
// data source. Same matchRecordsCollection the public scorecard reads.
adminRouter.get('/tournament/:ownerUid/:leagueKey', async (req, res) => {
    if (!leaguesCollection || !matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const { ownerUid } = req.params;
    const leagueKey = leagueKeyFor(req.params.leagueKey);
    try {
        const league = await leaguesCollection.findOne({ ownerUid, leagueKey });
        if (!league) return res.status(404).json({ success: false, error: 'Tournament not found' });
        const matches = await getLeagueMatches(ownerUid, leagueKey);
        const creatorEmail = league.createdBy || await getVerifiedEmailForUid(ownerUid);
        const isPrivate = effectiveIsPrivate(league, creatorEmail);
        res.json({
            success: true,
            league: {
                ownerUid, leagueKey, displayName: league.displayName || leagueKey,
                sport: league.sport || 'cricket', publicToken: league.publicToken || null,
                createdBy: creatorEmail || 'Unknown', isPrivate,
                visibility: isPrivate ? 'private' : 'public',
                visibilityOverride: league.visibilityOverride || null,
                statusOverride: league.statusOverride || null
            },
            matches
        });
    } catch (err) {
        console.log('Admin tournament fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load tournament' });
    }
});

// 🚫 REMOVED — this used to let the admin panel replaceOne() an ENTIRE
// matchRecordsCollection doc from a hand-edited JSON blob (runs, wickets,
// battingCard/bowlingCard entries, winningTeam — anything), completely
// bypassing ballsCollection and the ball-by-ball recalculation engine
// (buildLiveCardsFromBallsArray/correctDelivery below). That's exactly the
// "duplicate/contradictory source of truth" and "unsafe aggregate-only
// correction" pattern the match-correction system now explicitly avoids —
// any score/delivery correction goes through PUT /cricket/ball/:ballId (or
// the bowler/batsman bulk-correction endpoints) instead, which always
// derives every downstream total fresh from the canonical balls and can
// never leave this doc holding numbers that don't add up to any real
// sequence of deliveries. The admin.html UI that called this was removed
// in the same pass — score/delivery corrections now live only on the
// match's own scorecard page (cricket-scorecard.html's 🔒 Edit Scorecard).

// Deletes an ENTIRE tournament: the league doc, every match saved under it,
// and every clip belonging to those matches. Frontend shows a confirmation
// modal before ever calling this (see admin.html) — there is no undo.
adminRouter.delete('/tournament/:ownerUid/:leagueKey', async (req, res) => {
    if (!leaguesCollection || !matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const { ownerUid } = req.params;
    const leagueKey = leagueKeyFor(req.params.leagueKey);
    try {
        const league = await leaguesCollection.findOne({ ownerUid, leagueKey });
        if (!league) return res.status(404).json({ success: false, error: 'Tournament not found' });
        if (mergeLockResponse(res, ownerUid, leagueKey)) return;

        const matches = await matchRecordsCollection.find({ ownerUid, leagueKey }, { projection: { matchId: 1 } }).toArray();
        const matchIds = matches.map(m => m.matchId).filter(Boolean);

        if (clipsCollection && matchIds.length) {
            await clipsCollection.deleteMany({ matchId: { $in: matchIds } });
        }
        await matchRecordsCollection.deleteMany({ ownerUid, leagueKey });
        await leaguesCollection.deleteOne({ ownerUid, leagueKey });

        if (league.publicToken) publicTournamentCache.delete(league.publicToken);
        publicTournamentsListCache = null;

        await logAuditAction(req.ownerEmail, 'Delete tournament', league.displayName || leagueKey, { matchesDeleted: matchIds.length }, null);
        res.json({ success: true, deletedMatches: matchIds.length });
    } catch (err) {
        console.log('Owner tournament delete error:', err);
        res.status(500).json({ success: false, error: 'Could not delete tournament' });
    }
});

// ---- Clip correction ----
// Full (untrimmed) clip docs for one match — includes strikerKey/bowlerKey/
// fielderKey, which the public /api/clips/match/:matchId route deliberately
// hides (see serializeClip above) but the owner needs to see/edit here.
adminRouter.get('/clips/match/:matchId', async (req, res) => {
    if (!clipsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const clips = await clipsCollection.find({ matchId: safeMatchId(req.params.matchId) }).sort({ over: 1, ballInOver: 1 }).toArray();
        res.json({ success: true, clips: clips.map(c => ({ ...c, clipId: c._id.toString(), _id: undefined })) });
    } catch (err) {
        console.log('Admin clips fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load clips' });
    }
});

// 🆔 Links older clips (no deliveryId) to their delivery now, the same pass
// the server makes on start (see backfillClipDeliveryIds) — for clips that
// were still waiting when it ran. Owner only (adminRouter).
adminRouter.post('/clips/backfill-deliveries', async (req, res) => {
    if (!clipsCollection || !ballsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const counts = await backfillClipDeliveryIds();
        await logAuditAction(req.ownerEmail, 'Linked older clips to their deliveries', null, null, counts);
        res.json({ success: true, ...counts });
    } catch (err) {
        console.log('Clip delivery backfill error:', err);
        res.status(500).json({ success: false, error: 'Could not link the older clips' });
    }
});

// Corrects a clip that got attached to the wrong player/event. Any of these
// fields may be sent; only the ones present are changed. Renaming
// striker/bowler/fielder also recomputes their *Key (playerKey() —lower-
// cased, trimmed name) so the clip keeps showing up correctly in that
// player's stats/clip listings — the *Key, not the *Name, is what
// scorecard/clip queries actually match on.
adminRouter.put('/clips/:clipId', async (req, res) => {
    if (!clipsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const { ObjectId } = require('mongodb');
    let _id;
    try { _id = new ObjectId(req.params.clipId); } catch { return res.status(400).json({ success: false, error: 'Invalid clip id' }); }
    const body = req.body || {};
    const set = {};
    if (body.matchId !== undefined) set.matchId = safeMatchId(body.matchId);
    if (body.eventType !== undefined) set.eventType = String(body.eventType).toUpperCase();
    if (body.dismissalType !== undefined) set.dismissalType = body.dismissalType || null;
    if (body.battingTeam !== undefined) set.battingTeam = String(body.battingTeam).toUpperCase();
    if (body.over !== undefined) set.over = Number(body.over) || 0;
    if (body.ballInOver !== undefined) set.ballInOver = Number(body.ballInOver) || 0;
    if (body.innings !== undefined) set.innings = Number(body.innings) || 1;
    if (body.runs !== undefined) set.runs = Number(body.runs) || 0;
    if (body.strikerName !== undefined) { set.strikerName = body.strikerName || null; set.strikerKey = playerKey(body.strikerName); }
    if (body.bowlerName !== undefined) { set.bowlerName = body.bowlerName || null; set.bowlerKey = playerKey(body.bowlerName); }
    if (body.nonStrikerName !== undefined) { set.nonStrikerName = body.nonStrikerName || null; }
    if (body.fielderName !== undefined) { set.fielderName = body.fielderName || null; set.fielderKey = playerKey(body.fielderName); }
    // Reassigning a wicket clip's dismissed batter (the owner of a WICKET
    // clip). The old id no longer describes the new name, so it is cleared.
    if (body.dismissedPlayerName !== undefined) { set.dismissedPlayerName = body.dismissedPlayerName || null; set.dismissedPlayerKey = playerKey(body.dismissedPlayerName); set.dismissedPlayerId = null; }
    if (Object.keys(set).length === 0 && body.deliveryId === undefined) return res.status(400).json({ success: false, error: 'No correctable fields provided' });
    try {
        // 🆔 The delivery the clip belongs to follows the correction: named
        // outright (deliveryId), or — when its innings / over / ball moved —
        // the one delivery at the new over.ball it fits; none, or more than
        // one there, leaves it naming no delivery rather than the old one.
        if (body.deliveryId !== undefined || set.over !== undefined || set.ballInOver !== undefined || set.innings !== undefined || set.matchId !== undefined) {
            const cur = await clipsCollection.findOne({ _id });
            if (!cur) return res.status(404).json({ success: false, error: 'Clip not found' });
            const next = { ...cur, ...set };
            if (body.deliveryId !== undefined) {
                const want = body.deliveryId ? String(body.deliveryId) : null;
                if (want && !(ballsCollection && await ballsCollection.findOne({ matchId: next.matchId, ballUid: want }))) return res.status(400).json({ success: false, error: 'That delivery is not part of this match' });
                set.deliveryId = want; set.deliveryNamed = !!want;
            } else if (ballsCollection) {
                const slot = await ballsCollection.find({ matchId: next.matchId, innings: Number(next.innings) || 1, over: next.over, ballInOver: next.ballInOver }).toArray();
                const fit = ClipAttribution.legacyDeliveryForClip({ ...next, innings: Number(next.innings) || 1 }, slot.filter(b => b.kind !== 'PEN'));
                set.deliveryId = (fit && fit.ballUid) || null; set.deliveryNamed = false;
            }
        }
        // (updateOne + findOne: findOneAndUpdate answers { value } on one
        // driver version and the document itself on the next — this route
        // read .value and so answered "Clip not found" for every clip)
        const upd = await clipsCollection.updateOne({ _id }, { $set: set });
        if (!upd || !upd.matchedCount) return res.status(404).json({ success: false, error: 'Clip not found' });
        const saved = await clipsCollection.findOne({ _id });
        invalidateClipsCache(saved.matchId);
        await logAuditAction(req.ownerEmail, 'Owner clip correction', req.params.clipId, null, set);
        res.json({ success: true, clip: serializeClip(saved) });
    } catch (err) {
        console.log('Owner clip correction error:', err);
        res.status(500).json({ success: false, error: 'Could not save clip correction' });
    }
});

// ================================================================
// 🪦 DELETED CLIPS — an owner's delete is final.
// The uploaders on the operator's laptop keep every clip they cut and send
// it again whenever the website seems not to have it: the Clipper helper
// re-sends a clip whose status comes back "not found" (it reads that as a
// website that lost its copy) and when the ball's details change later;
// the Stream Engine retries a send whose answer got lost; a late attach /
// classify upserts the record. Each of those used to bring a deleted clip
// straight back — onto Cloudflare R2 and into the scorecard. So the id of
// every deleted clip is kept in deletedClips, and every way in (ingest,
// attach, classify, status, finalizeClip, the retry sweep) checks it. Any
// of its files R2 / Drive refused to delete at the time are listed on that
// record, and runDeletedClipCleanup keeps trying until they are gone.
// ================================================================
async function isClipDeleted(clipId) {
    if (!deletedClipsCollection || !clipId) return false;
    try { return !!(await deletedClipsCollection.findOne({ clipId: String(clipId) }, { projection: { _id: 1 } })); }
    catch (err) { return false; }
}
// Every R2 object a clip can own — its video and its poster — by the keys
// it recorded and by the keys they are always written under (in case the
// write of a key was lost after its upload).
function clipR2Keys(clip) {
    const keys = [clip.r2Key, clip.r2PosterKey];
    if (clip.clipId && clip.matchId) keys.push(`matches/${clip.matchId}/clips/${clip.clipId}.mp4`, `matches/${clip.matchId}/clips/${clip.clipId}.jpg`);
    return [...new Set(keys.filter(Boolean))];
}
// Removes these R2 objects and this Drive file, each on its own, and says
// what is left (r2Left / driveLeft) so that can be retried. A file that is
// already gone counts as removed.
async function removeClipObjects(r2Keys, driveFileId) {
    const results = { r2: null, drive: null, r2Left: [], driveLeft: null };
    if (r2Keys.length && r2Client && R2_BUCKET_NAME) {
        for (const key of r2Keys) {
            try { await r2Client.send(new DeleteObjectCommand({ Bucket: R2_BUCKET_NAME, Key: key })); }
            catch (err) { console.log(`R2 delete error (${key}):`, err.message || err); results.r2Left.push(key); }
        }
        results.r2 = results.r2Left.length ? 'failed' : 'deleted';
    }
    if (driveFileId && driveClient) {
        try {
            await driveClient.files.delete({ fileId: driveFileId });
            results.drive = 'deleted';
        } catch (err) {
            if (err && (err.code === 404 || (err.response && err.response.status === 404))) results.drive = 'deleted';
            else { console.log(`Drive delete error (${driveFileId}):`, err.message || err); results.drive = 'failed'; results.driveLeft = driveFileId; }
        }
    }
    return results;
}
// A clip's files off R2 (video + poster) and Drive.
async function deleteClipStorage(clip) {
    return removeClipObjects(clipR2Keys(clip), clip.driveFileId || null);
}
// Deletes a clip for good: marked deleted FIRST (so a copy sent again in
// the middle of this is already refused), then its record, then its files.
// Files that could not be removed stay listed on the mark for the sweep.
async function deleteClipForGood(clip, by) {
    if (clip.clipId && deletedClipsCollection) {
        await deletedClipsCollection.updateOne({ clipId: clip.clipId },
            { $set: { clipId: clip.clipId, matchId: clip.matchId || null, eventType: clip.eventType || null, deletedAt: Date.now(), deletedBy: by || null } },
            { upsert: true });
    }
    await clipsCollection.deleteOne({ _id: clip._id });
    invalidateClipsCache(clip.matchId);
    const storage = await deleteClipStorage(clip);
    if (clip.clipId && deletedClipsCollection && (storage.r2Left.length || storage.driveLeft)) {
        await deletedClipsCollection.updateOne({ clipId: clip.clipId }, { $set: { cleanupPending: true, r2Left: storage.r2Left, driveLeft: storage.driveLeft } }).catch(() => {});
    }
    return storage;
}
// A clip deleted while one of its uploads was still running: whatever just
// landed on R2 comes straight back off. true = it was deleted, stop here.
async function removeIfDeletedMeanwhile(clipId, matchId) {
    if (!(await isClipDeleted(clipId))) return false;
    const left = await removeClipObjects(clipR2Keys({ clipId, matchId }), null);
    if (left.r2Left.length) await deletedClipsCollection.updateOne({ clipId }, { $set: { cleanupPending: true, r2Left: left.r2Left } }).catch(() => {});
    console.log(`🪦 [CLIP] clipId=${clipId} was deleted while it uploaded — taken back off R2`);
    return true;
}
// Retries the files deleted clips still have on R2 / Drive.
async function runDeletedClipCleanup() {
    if (!deletedClipsCollection) return;
    let rows;
    try { rows = await deletedClipsCollection.find({ cleanupPending: true }).limit(20).toArray(); }
    catch (err) { return; }
    for (const row of rows) {
        const left = await removeClipObjects(row.r2Left || [], row.driveLeft || null);
        const done = !left.r2Left.length && !left.driveLeft;
        await deletedClipsCollection.updateOne({ clipId: row.clipId }, { $set: done
            ? { cleanupPending: false, r2Left: [], driveLeft: null, cleanedAt: Date.now() }
            : { r2Left: left.r2Left, driveLeft: left.driveLeft } }).catch(() => {});
    }
}
setInterval(() => { runDeletedClipCleanup().catch(() => {}); }, 10 * 60 * 1000);

adminRouter.delete('/clips/:clipId', async (req, res) => {
    if (!clipsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const { ObjectId } = require('mongodb');
    let _id;
    try { _id = new ObjectId(req.params.clipId); } catch { return res.status(400).json({ success: false, error: 'Invalid clip id' }); }
    try {
        const clip = await clipsCollection.findOne({ _id });
        if (!clip) return res.status(404).json({ success: false, error: 'Clip not found' });
        const storage = await deleteClipForGood(clip, req.ownerEmail);
        await logAuditAction(req.ownerEmail, 'Delete clip', req.params.clipId, null, storage);
        res.json({ success: true, storage });
    } catch (err) {
        console.log('Owner clip delete error:', err);
        res.status(500).json({ success: false, error: 'Could not delete clip' });
    }
});

// ================================================================
// 📎 MANUAL CLIP ATTACH (Owner-only) — for a ball whose data is correct
// but whose auto-cut clip never made it anywhere: missed by both R2 and
// Drive (or wasn't cut at all), yet the .mp4 exists somewhere — either
// sitting on the owner's own laptop, or already uploaded to their own
// Google Drive.
//
// Both routes below feed the file into the EXACT SAME finalizeClip()
// pipeline every other clip goes through (player/ball linking + R2 +
// Drive upload) — so the attached clip shows up in "clips by player",
// highlight reels, the Fall of Wickets strip, etc. exactly like a
// normally auto-cut clip. No separate/parallel code path to keep in sync.
//
// Ball identification: pass over/ballInOver/innings (numbers). These are
// matched against ballsCollection by finalizeClip's own findCanonicalBall()
// call — the same lookup every other clip already uses — so
// striker/bowler/dismissal/playerIds are resolved automatically from the
// real scored ball. striker/bowler/nonStriker/battingTeam/runs/dismissal
// below are only a fallback for the rare case no matching ball is found.
// ================================================================
function parseAttachBallMeta(src) {
    const num = (v) => (v === undefined || v === null || v === '' ? undefined : Number(v));
    const dismissalType = src.dismissalType;
    const fielder = src.fielder;
    return {
        over: num(src.over), ballInOver: num(src.ballInOver), innings: num(src.innings),
        striker: src.striker || undefined, bowler: src.bowler || undefined, nonStriker: src.nonStriker || undefined,
        battingTeam: src.battingTeam || undefined, runs: num(src.runs),
        dismissal: (dismissalType || fielder) ? { type: dismissalType || 'Out', fielder: fielder || undefined } : undefined
    };
}

// 🔒 In-process lock, keyed by exactly the ball an attach is targeting
// (matchId+innings+over+ballInOver+eventType) — guards against two
// owner devices/tabs attaching to the SAME event at the same instant
// and ending up with two clip docs for one ball. A server restart clears
// it, which is fine: it only needs to hold for the few seconds one
// attach request takes, not survive across restarts.
const attachLocks = new Set();
function attachLockKey({ matchId, innings, over, ballInOver, eventType }) {
    return `${matchId}::${innings ?? '_'}::${over ?? '_'}::${ballInOver ?? '_'}::${eventType}`;
}

// Looks for a clip that already covers this exact ball/event — the same
// (matchId, innings, over, ballInOver) triple every clip doc already
// carries (see finalizeClip above). Used to block accidental duplicate
// attachment (spec section 12) unless the owner explicitly asks to replace.
async function findExistingClipForBall({ matchId, innings, over, ballInOver }) {
    if (!clipsCollection || over === undefined || ballInOver === undefined) return null;
    const query = { matchId };
    if (innings !== undefined) query.innings = innings;
    query.over = over;
    query.ballInOver = ballInOver;
    return clipsCollection.findOne(query);
}

// 🎯 The delivery a manual attach / replace is for. The scorecard names the
// delivery itself (ballId — the row's _id — or its deliveryId): two
// deliveries can share an over.ball (a wicket at 19.5, then a Wide + Run Out
// also at 19.5), so a replace on one must never touch the other's clip. An
// over.ball alone is enough only when one delivery there is, or fits the
// event; more than one → refused, never a guess. { ball } (null = no ball
// log for it: the clip carries the details sent) or { status, error }.
async function resolveAttachDelivery(matchId, src, eventType) {
    if (!ballsCollection) return { ball: null };
    const { ObjectId } = require('mongodb');
    let ball = null;
    if (src.ballId) {
        let _id;
        try { _id = new ObjectId(String(src.ballId)); } catch { return { status: 400, error: 'Invalid delivery id' }; }
        ball = await ballsCollection.findOne({ _id, matchId });
        if (!ball) return { status: 404, error: 'That delivery is not part of this match' };
    } else if (src.deliveryId) {
        ball = await ballsCollection.findOne({ matchId, ballUid: String(src.deliveryId) });
        if (!ball) return { status: 404, error: 'That delivery is not part of this match' };
    } else {
        const m = parseAttachBallMeta(src);
        if (m.over === undefined || m.ballInOver === undefined) return { ball: null };
        const q = { matchId, over: m.over, ballInOver: m.ballInOver };
        if (m.innings !== undefined) q.innings = m.innings;
        const slot = (await ballsCollection.find(q).toArray()).filter(b => b.kind !== 'PEN');
        if (!slot.length) return { ball: null };
        ball = slot.length === 1 ? slot[0] : ClipAttribution.legacyDeliveryForClip({ ...m, eventType, striker: m.striker }, slot);
        if (!ball) return { status: 409, code: 'AMBIGUOUS_DELIVERY', error: `More than one delivery is numbered ${m.over}.${m.ballInOver} — attach the clip from that delivery's own row.` };
    }
    // A delivery from before ids were minted gets its own now, so the clip
    // can name it (an id only this row will ever carry).
    if (!ball.ballUid) {
        const uid = `legacy_${String(ball._id)}`;
        await ballsCollection.updateOne({ _id: ball._id, ballUid: { $exists: false } }, { $set: { ballUid: uid } });
        ball = await ballsCollection.findOne({ _id: ball._id });
    }
    return { ball };
}
// What an attach to that target replaces: the clips of THAT delivery only
// (or, with no ball log for it, the old one-clip-per-over.ball rule).
async function clipsAtAttachTarget(matchId, target, ballMeta) {
    if (target.ball) return findClipsForDelivery(target.ball);
    const one = await findExistingClipForBall({ matchId, innings: ballMeta.innings, over: ballMeta.over, ballInOver: ballMeta.ballInOver });
    return one ? [one] : [];
}
const attachTargetLockKey = (matchId, target, ballMeta, eventType) => target.ball
    ? `${matchId}::delivery::${target.ball.ballUid}`
    : attachLockKey({ matchId, innings: ballMeta.innings, over: ballMeta.over, ballInOver: ballMeta.ballInOver, eventType });

// POST /api/admin/clips/attach/upload?matchId=...&eventType=FOUR|SIX|WICKET
//      &over=&ballInOver=&innings=&striker=&bowler=&nonStriker=&battingTeam=
//      &runs=&dismissalType=&fielder=&replace=true
// Body: raw video bytes — the owner picks an .mp4 straight from their laptop.
adminRouter.post('/clips/attach/upload', express.raw({ type: '*/*', limit: '80mb' }), async (req, res) => {
    const matchId = safeMatchId(req.query.matchId);
    const eventType = String(req.query.eventType || 'CLIP').toUpperCase();
    if (!matchId) return res.status(400).json({ success: false, error: 'matchId required' });
    if (!req.body || !req.body.length) return res.status(400).json({ success: false, error: 'Empty clip file' });

    const target = await resolveAttachDelivery(matchId, req.query, eventType);
    if (target.error) return res.status(target.status).json({ success: false, error: target.error, code: target.code || null });
    const ballMeta = target.ball ? clipBallMetaFromBall(target.ball) : parseAttachBallMeta(req.query);
    const replace = String(req.query.replace || '').toLowerCase() === 'true';
    const lockKey = attachTargetLockKey(matchId, target, ballMeta, eventType);
    if (attachLocks.has(lockKey)) return res.status(409).json({ success: false, error: 'Another attach is already in progress for this ball — try again in a moment' });
    attachLocks.add(lockKey);

    try {
        const existing = await clipsAtAttachTarget(matchId, target, ballMeta);
        if (existing.length && !replace) {
            return res.status(409).json({ success: false, error: 'This ball already has a clip attached', existingClipId: existing[0]._id.toString() });
        }

        const clipDir = path.join(CLIPS_DIR, matchId);
        if (!fs.existsSync(clipDir)) fs.mkdirSync(clipDir, { recursive: true });
        const outFile = path.join(clipDir, `${eventType}_manual_${Date.now()}.mp4`);
        await new Promise((resolve, reject) => fs.writeFile(outFile, req.body, (err) => err ? reject(err) : resolve()));
        const made = await finalizeClip({ matchId, eventType, eventTimestamp: Date.now(), ballMeta, uid: req.ownerUid, outFile });
        // The old clip(s) of THIS delivery go only once the new one is in
        // place — a failed attach never leaves the event with no clip.
        // (for good: the helper must not send a replaced clip back)
        if (replace) for (const c of existing) await deleteClipForGood(c, req.ownerEmail);
        await logAuditAction(req.ownerEmail, replace ? 'Manually replaced clip (upload)' : 'Manually attached clip (upload)', matchId, null, ballMeta);
        res.json({ success: true, clipId: made && made.clipId, deliveryId: ballMeta.deliveryId || null, replaced: replace ? existing.map(c => String(c._id)) : [] });
    } catch (err) {
        console.log('Manual clip attach (upload) error:', err.message || err);
        res.status(500).json({ success: false, error: 'Could not attach clip' });
    } finally {
        attachLocks.delete(lockKey);
    }
});

// POST /api/admin/clips/attach/drive
// Body (JSON): { matchId, eventType, driveLink (or driveFileId), over,
//   ballInOver, innings, striker, bowler, nonStriker, battingTeam, runs,
//   dismissalType, fielder, replace }
// For a clip that already made it to Google Drive but was never linked to
// its ball in the scorecard. The Drive file must be shared (Viewer is
// enough) with the service account email logged at startup — see
// DRIVE_SERVICE_ACCOUNT_EMAIL — or set to "Anyone with the link can view",
// same requirement as the existing "Connect Google Drive" folder feature.
adminRouter.post('/clips/attach/drive', async (req, res) => {
    const body = req.body || {};
    const matchId = safeMatchId(body.matchId);
    const eventType = String(body.eventType || 'CLIP').toUpperCase();
    const fileId = extractDriveFileId(body.driveFileId || body.driveLink);
    if (!matchId) return res.status(400).json({ success: false, error: 'matchId required' });
    if (!fileId) return res.status(400).json({ success: false, error: 'A valid Drive file link or file ID is required' });
    if (!driveClient) return res.status(503).json({ success: false, error: 'Drive is not configured on the server' });

    const target = await resolveAttachDelivery(matchId, body, eventType);
    if (target.error) return res.status(target.status).json({ success: false, error: target.error, code: target.code || null });
    const ballMeta = target.ball ? clipBallMetaFromBall(target.ball) : parseAttachBallMeta(body);
    const replace = body.replace === true || String(body.replace || '').toLowerCase() === 'true';
    const lockKey = attachTargetLockKey(matchId, target, ballMeta, eventType);
    if (attachLocks.has(lockKey)) return res.status(409).json({ success: false, error: 'Another attach is already in progress for this ball — try again in a moment' });
    attachLocks.add(lockKey);

    let outFile = null;
    try {
        const existing = await clipsAtAttachTarget(matchId, target, ballMeta);
        if (existing.length && !replace) {
            return res.status(409).json({ success: false, error: 'This ball already has a clip attached', existingClipId: existing[0]._id.toString() });
        }

        const clipDir = path.join(CLIPS_DIR, matchId);
        if (!fs.existsSync(clipDir)) fs.mkdirSync(clipDir, { recursive: true });
        outFile = path.join(clipDir, `${eventType}_manual_${Date.now()}.mp4`);
        const driveRes = await driveClient.files.get({ fileId, alt: 'media' }, { responseType: 'stream' });
        await new Promise((resolve, reject) => {
            const dest = fs.createWriteStream(outFile);
            driveRes.data.on('error', reject);
            dest.on('error', reject);
            dest.on('finish', resolve);
            driveRes.data.pipe(dest);
        });

        const made = await finalizeClip({ matchId, eventType, eventTimestamp: Date.now(), ballMeta, uid: req.ownerUid, outFile });
        // Only remove the OLD clip record(s) of THIS delivery once the new
        // clip is in place — if the Drive fetch above had failed, the
        // existing clip stays exactly as it was (spec section 15: never
        // leave the event with no clip because of a failed replace).
        // (for good: the helper must not send the replaced clip back)
        if (replace) for (const c of existing) await deleteClipForGood(c, req.ownerEmail);
        await logAuditAction(req.ownerEmail, replace ? 'Manually replaced clip (Drive)' : 'Manually attached clip (Drive)', matchId, null, { fileId, ...ballMeta });
        res.json({ success: true, clipId: made && made.clipId, deliveryId: ballMeta.deliveryId || null, replaced: replace ? existing.map(c => String(c._id)) : [] });
    } catch (err) {
        console.log('Manual clip attach (Drive) error:', err.message || err);
        if (outFile) fs.unlink(outFile, () => {});
        res.status(400).json({
            success: false,
            error: `Could not read that Drive file — share it (Viewer) with ${DRIVE_SERVICE_ACCOUNT_EMAIL || 'the Drive service account'}, or set it to "Anyone with the link can view", then try again.`
        });
    } finally {
        attachLocks.delete(lockKey);
    }
});

// ================================================================
// 🎯 BALL-BY-BALL CORRECTION ENGINE (Owner-only)
//
// Everything above (Correct Match, Correct Clip) edits a CACHED total
// directly — exactly the anti-pattern a real scoring system must avoid.
// This section instead treats one delivery (a document in ballsCollection)
// as the source of truth: the owner edits the delivery, the engine
// re-derives kind/runs for it, simulates the WHOLE match's derived state
// with that one ball swapped in (buildLiveCardsFromBallsArray — same rules
// buildLiveCardsFromBalls() already uses live), runs consistency checks,
// and only writes + resyncs matchRecordsCollection if everything holds
// together. Tournament leaderboards/points table need no extra step here —
// they already recompute fresh from matchRecordsCollection on every read
// (see computeLeaderboards/computePointsTable above).
//
// `kind` on a ball is still a single bucket ('0'-'6' | 'W' | 'Wd' | 'Nb' |
// 'B' | 'LB'), matching how logBall has always written it — but `dismissal`
// is a SEPARATE field on the ball document, independent of `kind`, so a
// wicket on a Wide or No Ball is representable without any schema change:
// kind stays 'Wd'/'Nb' (correctly non-legal, no ball faced) and dismissal
// is still attached. buildBallFromCorrection() below only allows the
// dismissal types the Laws of Cricket actually permit off each: Run Out or
// Stumped off a Wide, Run Out or Hit Wicket off a No Ball — a batsman can
// never be Bowled/Caught/LBW off a delivery that was never legal, so those
// combinations are still rejected with a clear error. NOTE: this fix is
// scoped to the correction engine only — the live-scoring wicket modal in
// cricket-panel.html still can't INPUT a wicket-on-extra live; it can only
// be added afterwards here as a correction.
// ================================================================

// 🌟 'overthrow' (MCC Law 19.8) added alongside the original four extra
// types — a batted-shot delivery where a misfield lets the total run
// (completed runs + boundary allowance) exceed what a normal stroke could
// account for. Credited entirely to the striker (kind 'OT'), same as any
// other shot off the bat — see buildBallFromCorrection() below and the
// matching live-scoring implementation in cricket-panel.html's recordBall()
// 'OT' case. An overthrow AFTER a Wide/No-Ball/Bye/Leg-Bye is NOT this type
// — it's just a bigger number on that extra's own existing 'extras' field,
// exactly like the live panel already handles it.
const VALID_EXTRA_TYPES = new Set(['none', 'wide', 'noball', 'bye', 'legbye', 'overthrow']);

// Derives law-consistent per-delivery facts (Laws 21/22/23/26 of the MCC
// Laws of Cricket — No ball, Wide, Bye, Leg bye) from the existing single
// `kind` + team-run-delta `runs` a ball document already stores. Purely
// read-only/derived — never changes how kind/runs are written elsewhere.
// `ball` (optional) is the stored delivery: on a No Ball its nbRunsAs says
// whether the runs beyond the 1-run penalty came off the bat ('bat', also the
// meaning of a row from before the field existed), as byes or as leg byes.
function deriveBallFacts(kind, runs, ball) {
    const total = Number(runs) || 0;
    switch (kind) {
        case 'Wd': return { legalBall: false, extraType: 'wide', runsOffBat: 0, extraRuns: total };
        case 'Nb': {
            const as = ball && (ball.nbRunsAs === 'bye' || ball.nbRunsAs === 'legbye') ? ball.nbRunsAs : 'bat';
            const more = Math.max(0, total - 1);
            const bat = as === 'bat' ? more : 0;
            return { legalBall: false, extraType: 'noball', runsOffBat: bat, extraRuns: total - bat, nbRunsAs: as, nbExtraRuns: as === 'bat' ? 0 : more };
        }
        case 'B': return { legalBall: true, extraType: 'bye', runsOffBat: 0, extraRuns: total };
        case 'LB': return { legalBall: true, extraType: 'legbye', runsOffBat: 0, extraRuns: total };
        // 🏏 A PENALTY AWARD, not a delivery: it consumes no legal ball, is
        // credited to no batsman and is charged to no bowler. Its runs are
        // penalty extras belonging to whichever side the award was made to
        // (which is what battingTeam carries on a 'PEN' document).
        case 'PEN': return { legalBall: false, extraType: 'penalty', runsOffBat: 0, extraRuns: total };
        // 🏏 A DISMISSAL THAT IS NOT A DELIVERY — Run Out (Mankaded) before
        // the ball is bowled, Timed Out, Retired Out. A wicket falls; no ball
        // is bowled, nobody faces anything, nothing is charged to a bowler.
        case 'OUT': return { legalBall: false, extraType: 'none', runsOffBat: 0, extraRuns: 0 };
        default: return { legalBall: true, extraType: 'none', runsOffBat: total, extraRuns: 0 }; // '0'-'6' and 'W'
    }
}

// 📖 PUBLIC BALL-LOG MAPPER — reshapes a raw ballsCollection doc (kind/
// ballInOver/dismissal, the admin/correction-engine schema) into the same
// per-ball field names the LIVE scorecard's socket-fed ballLog already uses
// (ballType/isWicket) — see commentaryLine()/ballBadgeInfo() in
// cricket-scorecard.html. Only 'Wd'/'Nb' need relabeling (WD/NB); every
// other kind ('0'-'6','W','B','LB') already matches. Strips internal-only
// fields (strikerKey/bowlerKey/_id) that a public viewer has no use for.
function normalizeKindForPublic(kind) {
    if (kind === 'Wd') return 'WD';
    if (kind === 'Nb') return 'NB';
    if (kind === 'PEN') return 'PEN'; // a penalty AWARD, not a delivery — see deriveBallFacts
    return kind;
}
// 🎯 WAGON WHEEL — where the scorer said the ball went. Only a known region
// is ever stored (the label is derived from it, never sent as free text).
const SHOT_ZONES = new Set(['fineleg', 'squareleg', 'midwicket', 'midon', 'midoff', 'cover', 'point', 'thirdman']);
function sanitizeShot(s) {
    if (!s || typeof s !== 'object' || !SHOT_ZONES.has(String(s.zone))) return null;
    const num = (v) => (typeof v === 'number' && isFinite(v)) ? Math.max(-1.2, Math.min(1.2, Math.round(v * 1000) / 1000)) : null;
    return { zone: String(s.zone), depth: s.depth === 'deep' ? 'deep' : 'inner', hand: s.hand === 'L' ? 'L' : 'R', x: num(s.x), y: num(s.y) };
}
// 🎯 PITCH MAP — where the scorer said the ball pitched (Bowler Type & Pitch
// Map switch): metres on the pitch, never screen pixels, with the striker's
// hand and the length scale; line and length are worked out again from
// those (pitch-map.js cleanPitch). A full toss is its own kind, with no spot.
// Anything else is dropped, never stored as sent.
function sanitizePitch(p) {
    try { return PitchMap.cleanPitch(p); } catch (e) { return null; }
}
// 🏏 DELIVERY ANALYSIS — what the scorer tagged on a delivery beyond its
// score (delivery-analysis.js cleanAnalysis): only known tags, a direction
// whose region is worked out again from its spot, short own words. Never
// touches the score.
function sanitizeAnalysis(a) {
    try { return DeliveryAnalysis.cleanAnalysis(a); } catch (e) { return null; }
}
// 🎯 WAGON WHEEL SHOTS, HEALED FROM THE PANEL'S OWN BALL LOG.
// A shot marked on the panel goes two ways: onto that delivery in the
// panel's ball log (the room's live state: what live commentary shows) and,
// through setBallShot, onto the stored delivery here (what a finished
// match's commentary shows). The second one could fail on the panel without
// a trace — its retry queue lived only in browser storage, and a full storage
// dropped it (fixed in the panels) — so a finished match lost shots its live
// commentary had shown: the Harris Shield final kept 108 of 301.
// The room's live state still holds every one of them, on the SAME delivery
// id the stored row carries. A shot is copied across only onto a delivery
// that has none, and only when the id, the innings, the over and the ball
// all agree. Nothing is guessed: a delivery the live state does not know,
// or one that disagrees, keeps no shot. At most once a minute per match.
const SHOT_HEAL_GAP_MS = 60 * 1000;
const shotHealAt = new Map(); // match ids -> last attempt
async function healShotsFromLiveState(balls, roomIds) {
    if (!ballsCollection || !Array.isArray(balls) || !balls.length || !Array.isArray(roomIds) || !roomIds.length) return 0;
    const missing = balls.filter(b => b && b.ballUid && !b.shot && b.kind !== 'PEN');
    if (!missing.length) return 0;
    const key = roomIds.join('|'), now = Date.now();
    if (now - (shotHealAt.get(key) || 0) < SHOT_HEAL_GAP_MS) return 0;
    if (shotHealAt.size > 5000) shotHealAt.clear();
    shotHealAt.set(key, now);
    const live = new Map();
    for (const id of roomIds) {
        const rs = await getRoomState(`room-${id}`);
        const log = rs && rs.cricketState && Array.isArray(rs.cricketState.ballLog) ? rs.cricketState.ballLog : [];
        log.forEach(e => { if (e && e.deliveryId && e.shot && !live.has(String(e.deliveryId))) live.set(String(e.deliveryId), e); });
    }
    if (!live.size) return 0;
    const ops = [];
    missing.forEach(b => {
        const e = live.get(String(b.ballUid));
        const shot = e && sanitizeShot(e.shot);
        if (!shot) return;
        const [ov, bl] = String(e.over == null ? '' : e.over).split('.');
        if (Number(e.innings || 1) !== Number(b.innings || 1) || Number(ov) !== Number(b.over) || Number(bl || 0) !== Number(b.ballInOver)) return;
        ops.push({ updateOne: { filter: { _id: b._id, shot: { $exists: false } }, update: { $set: { shot, shotRecoveredAt: now } } } });
        b.shot = shot;
    });
    if (!ops.length) return 0;
    await ballsCollection.bulkWrite(ops, { ordered: false });
    console.log(`🎯 [SHOTS] ${roomIds.join('/')}: ${ops.length} wagon wheel shot(s) copied from the panel's ball log onto their stored deliveries`);
    return ops.length;
}
function mapBallForPublic(b) {
    return {
        // 🆔 The delivery's own id (the ball row's ballUid) — what its clips
        // name; over.ball repeats on a Wide / No Ball, so it is never the key.
        deliveryId: b.ballUid || null,
        innings: b.innings || 1,
        over: b.over,
        ballInOver: b.ballInOver,
        ballType: normalizeKindForPublic(b.kind),
        runs: b.runs || 0,
        striker: b.striker || '',
        nonStriker: b.nonStriker || '',
        bowler: b.bowler || '',
        battingTeam: b.battingTeam === 'B' ? 'B' : 'A',
        isWicket: !!b.dismissal,
        dismissal: b.dismissal || null,
        ...(typeof b.boundary === 'boolean' ? { boundary: b.boundary } : {}),
        ...(b.nbRunsAs ? { nbRunsAs: b.nbRunsAs } : {}),
        ...(sanitizeShot(b.shot) ? { shot: sanitizeShot(b.shot) } : {}),
        ...(b.pitch && sanitizePitch(b.pitch) ? { pitch: sanitizePitch(b.pitch) } : {}),
        ...(b.analysis && sanitizeAnalysis(b.analysis) ? { analysis: sanitizeAnalysis(b.analysis) } : {}),
        // When it was bowled: the scorecard tells a new match from an old one by
        // its first ball (per-over wagon wheels show only on new ones).
        ...(Number(b.timestamp) > 0 ? { timestamp: Number(b.timestamp) } : {})
    };
}

// Re-derives the single kind/runs pair from the Edit Delivery screen's
// composite input (runs off bat, extras, extra type, wicket) — the ONE
// place in the file that has to understand the richer editable shape.
// Throws a plain, owner-facing Error on any contradictory combination
// (see "IMPORTANT — Do not allow contradictory combinations" in the spec)
// instead of guessing/silently coercing it into something scoreable.
function buildBallFromCorrection(input) {
    const runsOffBat = Math.max(0, Number(input.runsOffBat) || 0);
    const extraRuns = Math.max(0, Number(input.extras) || 0);
    const extraType = VALID_EXTRA_TYPES.has(input.extraType) ? input.extraType : 'none';
    const isWicket = !!input.wicket;

    if (extraType === 'wide' && runsOffBat > 0) throw new Error('A Wide cannot carry runs off the bat — the striker never faced it.');
    if ((extraType === 'bye' || extraType === 'legbye') && runsOffBat > 0) throw new Error('Byes/Leg Byes are never credited as runs off the bat.');
    // Overthrow's actual run value lives in "runs off bat" (it's credited
    // to the striker, same field a plain shot uses), not in the "extras"
    // field the other extra types use — so it's excluded from this check.
    if (extraType !== 'none' && extraType !== 'overthrow' && extraRuns <= 0 && extraType !== 'noball') throw new Error(`Extra type is "${extraType}" but Extras is 0 — enter the runs run/extra runs.`);
    if (extraType === 'overthrow' && isWicket) throw new Error('An Overthrow delivery can\'t also be marked as a wicket here — record the dismissal as a Run Out instead, with the completed runs (including any overthrow) in "Runs off bat".');
    const WIDE_LEGAL_DISMISSALS = new Set(['Run Out', 'Stumped']);
    const NOBALL_LEGAL_DISMISSALS = new Set(['Run Out', 'Hit Wicket']);
    if (isWicket && extraType === 'wide' && !WIDE_LEGAL_DISMISSALS.has(input.dismissalType)) {
        throw new Error('Only a Run Out or Stumped dismissal can happen on a Wide — the batsman cannot be Bowled, Caught, LBW or Hit Wicket off a delivery that was never legal.');
    }
    if (isWicket && extraType === 'noball' && !NOBALL_LEGAL_DISMISSALS.has(input.dismissalType)) {
        throw new Error('Only a Run Out or Hit Wicket dismissal can happen on a No Ball — Bowled, Caught, LBW and Stumped are not out off a No Ball under the Laws of Cricket.');
    }
    if (isWicket && extraType === 'none' && ['Bowled', 'LBW', 'Stumped', 'Hit Wicket', 'Caught'].includes(input.dismissalType) && runsOffBat > 0) {
        throw new Error(`${input.dismissalType} ends the delivery dead — it can't also carry runs off the bat. Use Run Out if runs were completed.`);
    }

    let kind, totalRuns;
    if (isWicket && extraType === 'none') { kind = 'W'; totalRuns = runsOffBat; }         // e.g. Run Out completed runs; 0 for a clean dismissal
    else if (extraType === 'wide') { kind = 'Wd'; totalRuns = extraRuns; }
    else if (extraType === 'noball') { kind = 'Nb'; totalRuns = 1 + runsOffBat; }          // 1 penalty always + bat runs
    else if (extraType === 'bye') { kind = 'B'; totalRuns = extraRuns; }
    else if (extraType === 'legbye') { kind = 'LB'; totalRuns = extraRuns; }
    // Overthrow (Law 19.8) — legal delivery, credited entirely to the
    // striker like any other shot off the bat, deliberately uncapped at 6
    // (a genuine overthrow can total more than a normal boundary — see the
    // VALID_EXTRA_TYPES comment above).
    else if (extraType === 'overthrow') { kind = 'OT'; totalRuns = runsOffBat; }
    else { kind = String(Math.min(6, runsOffBat)); totalRuns = runsOffBat; }               // '0'..'6' off-the-bat delivery
    return { kind, runs: totalRuns, isWicket };
}

// 🔁 STRIKE ROTATION REVIEW (spec: "historical edit replay")
// Correcting an earlier delivery can change how many runs were actually run
// between the wickets, which can change who SHOULD be on strike for every
// later ball in that innings. We deliberately do NOT silently rewrite the
// striker/nonStriker recorded on later balls — that data also carries "who
// batted this ball" identity (especially the new batsman after a wicket,
// which nothing in the ball data lets us derive). Instead this walks the
// innings forward applying the mechanical Laws-of-Cricket rules (odd runs
// run = strike swaps, 6th legal ball of an over = ends swap, a wicket means
// we can't know which end the new batsman resumed at so we resync ground
// truth from what was actually recorded and keep going) and returns every
// point where the recorded striker diverges from what the corrected
// sequence implies — self-healing after each flag so one real divergence
// doesn't cascade into dozens of false positives for the rest of the
// innings. This is advisory: correctDelivery() only surfaces the NEW
// divergences a specific correction introduces, for the owner to review
// (and fix via the same Edit Delivery form) — same conservative pattern as
// resultMayNeedReview below.
function findStrikeInconsistencies(inningsBalls) {
    const issues = [];
    let striker = null, nonStriker = null, legalInOver = 0, resetNeeded = true;
    inningsBalls.forEach(b => {
        if (resetNeeded) {
            striker = b.striker; nonStriker = b.nonStriker; legalInOver = 0; resetNeeded = false;
        } else if (b.striker && striker && b.striker !== striker) {
            issues.push({
                innings: b.innings || 1, over: b.over, ballInOver: b.ballInOver,
                recordedStriker: b.striker, recordedNonStriker: b.nonStriker,
                expectedStriker: striker, expectedNonStriker: nonStriker
            });
            striker = b.striker; nonStriker = b.nonStriker; // self-heal from the recorded value so this doesn't cascade
        }
        const facts = deriveBallFacts(b.kind, b.runs, b);
        // Runs actually RUN between the wickets (as opposed to runs credited
        // to the team): a Wide's first run is the automatic penalty, not run;
        // a No Ball's bat runs (if any) are run, its 1-run penalty is not.
        const runsRun = (facts.extraType === 'wide' || facts.extraType === 'noball') ? Math.max(0, (b.runs || 0) - 1)
            : (b.runs || 0);
        let swap = (runsRun % 2) === 1;
        if (facts.legalBall) { legalInOver++; if (legalInOver === 6) { swap = !swap; legalInOver = 0; } }
        if (swap) { const t = striker; striker = nonStriker; nonStriker = t; }
        if (b.dismissal) resetNeeded = true; // next ball's batsman-at-that-end can't be derived, resync from what's recorded
    });
    return issues;
}
function strikeIssueKey(i) { return `${i.innings}-${i.over}-${i.ballInOver}-${i.recordedStriker}`; }

// Post-correction sanity checks (VALIDATION section of the spec) — run
// against the SIMULATED full match, before anything is written. Kept
// conservative: only flags structural impossibilities (more than 10
// wickets, more than 6 legal balls in one over), never a legitimate but
// unusual passage of play, so it never blocks a real correction with a
// false positive.
//
// 🩹 FIX: this used to validate ONLY the after-state (`balls`) in
// isolation. That meant if a match already had a pre-existing data
// problem — say a duplicate/mis-recorded delivery left over 0 sitting at
// 7 "legal" balls from some earlier bug, nothing to do with the
// correction being made right now — EVERY future correction on that
// match (even ones that don't touch that over at all, like a pure bowler
// reattribution or a no-op resave) would get permanently blocked here,
// since the after-state always still contained that same pre-existing 7.
// There would be no way to ever save anything on that match again short
// of hand-editing the database.
// Now takes the BEFORE-state too and only reports a violation that got
// WORSE because of THIS correction (after > before, on top of being over
// the structural limit) — the exact same "only surface what THIS edit
// introduces" philosophy findStrikeInconsistencies() above already uses.
// A correction can still never make a new violation, but it's no longer
// held hostage by a violation that already existed before it ran.
function validateCorrectedBalls(balls, beforeBalls) {
    const errors = [];
    const count = (list) => {
        const wicketsByInnings = {}, legalByOver = {};
        list.forEach(b => {
            const ik = b.innings || 1;
            wicketsByInnings[ik] = (wicketsByInnings[ik] || 0) + (b.dismissal ? 1 : 0);
            if (deriveBallFacts(b.kind, b.runs, b).legalBall) {
                const ok = `${ik}-${b.over}`;
                legalByOver[ok] = (legalByOver[ok] || 0) + 1;
            }
        });
        return { wicketsByInnings, legalByOver };
    };
    const after = count(balls);
    const before = beforeBalls ? count(beforeBalls) : { wicketsByInnings: {}, legalByOver: {} };
    Object.entries(after.wicketsByInnings).forEach(([ik, w]) => {
        if (w > 10 && w > (before.wicketsByInnings[ik] || 0)) errors.push(`This correction creates a scoring inconsistency: innings ${ik} would have ${w} wickets — only 10 are possible.`);
    });
    Object.entries(after.legalByOver).forEach(([ok, n]) => {
        if (n > 6 && n > (before.legalByOver[ok] || 0)) { const [ik, ov] = ok.split('-'); errors.push(`This correction creates a scoring inconsistency: over ${ov} of innings ${ik} would have ${n} legal deliveries — an over can only have 6. Please review the delivery.`); }
    });
    return errors;
}

// ================================================================
// 🎬 DELIVERY ↔ CLIP LINK (owner corrections + the Advanced Clip Editor)
//
// A clip belongs to ONE delivery (its deliveryId = the ball row's
// ballUid). When the owner corrects that delivery, the clip follows it:
// players, dismissal, dismissed batter and event (4 → 6, 6 → W …) are
// rewritten on the clip doc from the corrected delivery. The video file,
// its R2 object and its Drive file are never touched — R2/Drive keys are
// built from clipId, which never changes, so nothing is re-cut or
// re-uploaded for a metadata correction.
// ================================================================

// Which side each player is on, for the editor's pickers and for
// validateRosterPlacement(): the squads the panel set up (room state,
// with roster ids) plus everyone recorded on this match's deliveries.
async function matchRosters(matchId) {
    const out = { A: { name: 'Team A', players: [], hasSquad: false }, B: { name: 'Team B', players: [], hasSquad: false } };
    const addP = (team, name, id, from) => {
        const n = personName(name), k = playerKey(n);
        if (!k) return;
        const list = out[team].players;
        const ex = list.find(p => p.key === k);
        if (ex) { if (!ex.id && id) ex.id = String(id); return; }
        list.push({ key: k, name: n, id: id ? String(id) : null, from });
    };
    const rec = matchRecordsCollection
        ? await matchRecordsCollection.findOne({ $or: [{ matchId }, { roomId: matchId }] }, { projection: { matchId: 1, teamA: 1, teamB: 1, squadA: 1, squadB: 1 } }).catch(() => null)
        : null;
    try {
        const rs = await getRoomState(`room-${matchId}`);
        const cs = rs && rs.cricketState;
        // 🧑‍🤝‍🧑 The room's squads only while it still holds THIS match: a room
        // is used again by the next match, whose squads are other players.
        const sameMatch = cs && (!cs.tournamentMatchId || cs.tournamentMatchId === matchId || (rec && cs.tournamentMatchId === rec.matchId));
        if (sameMatch) ['A', 'B'].forEach(t => {
            const team = cs['team' + t];
            if (!team) return;
            if (team.name || team.short) out[t].name = team.name || team.short;
            (team.players || []).forEach(p => { if (p && p.name) { addP(t, p.name, p.id, 'squad'); out[t].hasSquad = true; } });
        });
    } catch (e) { /* no live room — the deliveries below still give both sides */ }
    if (rec) {
        if (rec.teamA && rec.teamA.name) out.A.name = rec.teamA.name;
        if (rec.teamB && rec.teamB.name) out.B.name = rec.teamB.name;
        // 🧑‍🤝‍🧑 The match's own squads, which the panel sends with every
        // snapshot (a couple of seconds after any change once a ball is
        // scored): a player added mid-match who has not batted, bowled or
        // fielded yet is on no delivery, so only this lists them.
        ['A', 'B'].forEach(t => {
            const sq = rec['squad' + t];
            (sq && Array.isArray(sq.players) ? sq.players : []).forEach(p => { if (p && p.name) { addP(t, p.name, p.id, 'squad'); out[t].hasSquad = true; } });
        });
    }
    if (ballsCollection) {
        const balls = await ballsCollection.find({ matchId }).toArray();
        balls.forEach(b => {
            if (b.kind === 'PEN') return;
            const bt = b.battingTeam === 'B' ? 'B' : 'A', bowlT = bt === 'A' ? 'B' : 'A';
            addP(bt, b.striker, b.strikerId, 'match');
            addP(bt, b.nonStriker, b.nonStrikerId, 'match');
            addP(bowlT, b.bowler, b.bowlerId, 'match');
            if (b.dismissal && b.dismissal.fielder) addP(bowlT, b.dismissal.fielder, b.dismissal.fielderId, 'match');
        });
    }
    ['A', 'B'].forEach(t => out[t].players.sort((a, b) => a.name.localeCompare(b.name)));
    return out;
}

// The batting side must bat, the bowling side must bowl and field. With a
// squad set up for a side, a player must be IN that squad; without one,
// a player already recorded for the OTHER side is refused.
function validateRosterPlacement(rosters, battingTeam, people) {
    const bt = battingTeam === 'B' ? 'B' : 'A';
    const bowlT = bt === 'A' ? 'B' : 'A';
    const has = (team, name) => !!(rosters[team] && rosters[team].players.some(p => p.key === playerKey(name)));
    const label = (team) => (rosters[team] && rosters[team].name) || `Team ${team}`;
    const check = (name, team, role) => {
        if (!name) return null;
        const other = team === 'A' ? 'B' : 'A';
        const bad = (rosters[team] && rosters[team].hasSquad) ? !has(team, name) : (has(other, name) && !has(team, name));
        return bad ? `This delivery cannot be saved because the selected ${role} (${name}) is not part of the ${team === bt ? 'batting' : 'bowling'} team (${label(team)}).` : null;
    };
    return check(people.striker, bt, 'batsman') || check(people.nonStriker, bt, 'non-striker')
        || check(people.bowler, bowlT, 'bowler') || check(people.fielder, bowlT, 'fielder');
}

// Per-player differences one delivery correction makes, computed with the
// SAME rules as the full rebuild (buildLiveCardsFromBallsArray on the
// delivery alone, before vs after) — what a live panel adds to its own
// running totals (see applyDeliveryCorrection in clip-attribution.js).
function deliveryCorrectionDelta(before, after) {
    const cb = buildLiveCardsFromBallsArray([before]);
    const ca = buildLiveCardsFromBallsArray([after]);
    const bt = before.battingTeam === 'B' ? 'B' : 'A';
    const bowlT = bt === 'A' ? 'B' : 'A';
    const byKey = (rows) => { const m = new Map(); (rows || []).forEach(r => m.set(playerKey(r.name), r)); return m; };
    const n = (v) => Number(v) || 0;
    const bb = byKey(cb.battingCard[bt]), ba = byKey(ca.battingCard[bt]);
    const batting = [];
    new Set([...bb.keys(), ...ba.keys()]).forEach(k => {
        const b = bb.get(k) || {}, a = ba.get(k) || {};
        const row = {
            name: a.name || b.name, runs: n(a.runs) - n(b.runs), balls: n(a.balls) - n(b.balls),
            fours: n(a.fours) - n(b.fours), sixes: n(a.sixes) - n(b.sixes),
            outBefore: !!b.out, outAfter: !!a.out,
            howOut: a.howOut || null, dismissalType: a.dismissalType || null,
            fielderName: a.fielderName || null, bowlerName: a.bowlerName || null
        };
        if (row.runs || row.balls || row.fours || row.sixes || row.outBefore || row.outAfter) batting.push(row);
    });
    const wb = byKey(cb.bowlingCard[bowlT]), wa = byKey(ca.bowlingCard[bowlT]);
    const balls = (r) => n(r.overs) * 6 + n(r.balls);
    const bowling = [];
    new Set([...wb.keys(), ...wa.keys()]).forEach(k => {
        const b = wb.get(k) || {}, a = wa.get(k) || {};
        const row = { name: a.name || b.name, balls: balls(a) - balls(b), runs: n(a.runs) - n(b.runs), wickets: n(a.wickets) - n(b.wickets) };
        if (row.balls || row.runs || row.wickets) bowling.push(row);
    });
    const extras = {};
    ['wd', 'nb', 'b', 'lb'].forEach(x => { const d = n(ca.extras[bt][x]) - n(cb.extras[bt][x]); if (d) extras[x] = d; });
    return {
        legalChanged: deriveBallFacts(before.kind, before.runs, before).legalBall !== deriveBallFacts(after.kind, after.runs, after).legalBall,
        team: { runs: n(after.runs) - n(before.runs), wickets: (after.dismissal ? 1 : 0) - (before.dismissal ? 1 : 0), extras },
        batting, bowling
    };
}

// Clip-doc fields that come from the delivery (see computeClipLinkage for
// the same fields at ingest time).
function clipLinkFromBall(ball) {
    const d = ball.dismissal || null;
    const isOut = !!(d && !/retired/i.test(String(d.type || '')));
    const ev = ClipAttribution.clipEventForBall(ball);
    const dismissedName = isOut ? (personName(d.batter) || personName(ball.striker) || null) : null;
    return {
        deliveryId: ball.ballUid || null, deliveryNamed: !!ball.ballUid,
        innings: ball.innings, over: ball.over, ballInOver: ball.ballInOver,
        runs: ball.runs, battingTeam: ball.battingTeam || null,
        strikerName: personName(ball.striker) || null, strikerKey: playerKey(ball.striker), strikerPlayerId: ball.strikerPlayerId || null,
        nonStrikerName: personName(ball.nonStriker) || null, nonStrikerKey: playerKey(ball.nonStriker), nonStrikerPlayerId: ball.nonStrikerPlayerId || null,
        bowlerName: personName(ball.bowler) || null, bowlerKey: playerKey(ball.bowler), bowlerPlayerId: ball.bowlerPlayerId || null,
        dismissalType: d ? (d.type || null) : null,
        fielderName: d ? (personName(d.fielder) || null) : null, fielderKey: d ? playerKey(d.fielder) : null,
        fielderPlayerId: d ? (ball.dismissalFielderPlayerId || null) : null,
        dismissedPlayerName: dismissedName, dismissedPlayerKey: playerKey(dismissedName),
        dismissedPlayerId: isOut ? (ball.dismissedPlayerId || (playerKey(dismissedName) === playerKey(ball.striker) ? ball.strikerPlayerId : null) || null) : null,
        eventType: ev.eventType, outcomeLabel: ev.outcomeLabel,
    };
}

// The ballMeta a local Clipper Helper / Stream Engine files a clip by —
// so a correction made on the website re-files the clip on the operator's
// laptop too (through the panel, see cricketDeliveryCorrected there).
function clipBallMetaFromBall(ball) {
    const d = ball.dismissal || null;
    return {
        deliveryId: ball.ballUid || null, innings: ball.innings, over: ball.over, ballInOver: ball.ballInOver,
        runs: ball.runs, battingTeam: ball.battingTeam || null,
        striker: ball.striker || null, nonStriker: ball.nonStriker || null, bowler: ball.bowler || null,
        strikerId: ball.strikerId || null, nonStrikerId: ball.nonStrikerId || null, bowlerId: ball.bowlerId || null,
        dismissal: d ? { type: d.type || null, fielder: d.fielder || null, fielderId: d.fielderId || null, batter: d.batter || null, batterId: d.batterId || null } : null,
        dismissedPlayer: d ? (d.batter || ball.striker || null) : null,
        dismissedPlayerId: d ? (d.batterId || null) : null,
    };
}

function serializeClipForEditor(c) {
    if (!c) return null;
    return {
        ...serializeClip(c),
        helperClipId: c.clipId || null,
        eventType: c.eventType || null, outcomeLabel: c.outcomeLabel || null,
        isHighlight: c.isHighlight !== false,
        strikerPlayerId: c.strikerPlayerId || null, bowlerPlayerId: c.bowlerPlayerId || null,
        dismissedPlayer: c.dismissedPlayerName || null, dismissedPlayerId: c.dismissedPlayerId || null,
        deliveryId: c.deliveryId || null,
    };
}

// Every clip of ONE delivery: by deliveryId; a clip from before deliveryId
// existed only when it fits this delivery (same over.ball, striker and
// event — ClipAttribution.clipFitsBall) and no other delivery at that
// over.ball: a Wide sharing 12.5 with a FOUR never takes its clip, and a
// clip two deliveries could both be stays where it is.
async function findClipsForDelivery(ball) {
    if (!clipsCollection || !ball) return [];
    const byUid = ball.ballUid ? await clipsCollection.find({ matchId: ball.matchId, deliveryId: String(ball.ballUid) }).toArray() : [];
    const sameSlot = await clipsCollection.find({ matchId: ball.matchId, innings: ball.innings, over: ball.over, ballInOver: ball.ballInOver }).toArray();
    const others = (ballsCollection && sameSlot.some(c => !c.deliveryId))
        ? (await ballsCollection.find({ matchId: ball.matchId, innings: ball.innings, over: ball.over, ballInOver: ball.ballInOver }).toArray())
            .filter(b => String(b._id) !== String(ball._id) && b.kind !== 'PEN')
        : [];
    const legacy = sameSlot.filter(c => !c.deliveryId && ClipAttribution.clipFitsBall(c, ball) && !others.some(o => ClipAttribution.clipFitsBall(c, o)));
    const seen = new Set();
    return [...byUid, ...legacy].filter(c => { const k = String(c._id); if (seen.has(k)) return false; seen.add(k); return true; });
}

// Rewrites those clips from the corrected delivery. All-or-nothing: if
// any write fails, the ones already written are put back and it throws.
// Returns the clips as they were BEFORE (for the caller's own rollback).
async function relinkClipsForDelivery(original, corrected) {
    if (!clipsCollection) return [];
    const clips = await findClipsForDelivery(original);
    const link = clipLinkFromBall(corrected);
    const done = [];
    try {
        for (const c of clips) {
            await clipsCollection.updateOne({ _id: c._id }, { $set: { ...link, relinkedAt: Date.now() } });
            done.push(c);
        }
    } catch (err) {
        for (const c of done) await clipsCollection.replaceOne({ _id: c._id }, c).catch(() => {});
        throw err;
    }
    return done;
}

async function isMatchFinished(matchId) {
    if (!matchRecordsCollection) return false;
    const rec = await matchRecordsCollection.findOne({ $or: [{ matchId }, { roomId: matchId }] }, { projection: { winningTeam: 1, matchResultText: 1 } }).catch(() => null);
    return !!(rec && (rec.winningTeam || rec.matchResultText));
}

// 📡 Tells every open view of the match: the panel adds the differences
// into its running totals and re-files the clip locally; scorecard pages
// reload clips and the saved scorecard. Kept on the room for 12 h so a
// panel that was offline catches up when it asks (getCricketCorrections).
// A finished match also gets its corrected scorecard pushed into the room
// (the same rebuild the Recovery Centre's "push live" uses), marked as
// already containing this correction so nothing is counted twice.
const CORRECTION_REPLAY_MS = 12 * 60 * 60 * 1000;
async function announceDeliveryCorrection(original, corrected, delta) {
    const matchId = original.matchId;
    return announceMatchChange(matchId, {
        id: `corr_${String(original._id)}_${Date.now()}`,
        matchId, ballId: String(original._id), deliveryId: original.ballUid || null,
        innings: original.innings || 1, battingTeam: original.battingTeam === 'B' ? 'B' : 'A',
        overLabel: `${original.over}.${original.ballInOver}`,
        legalChanged: !!(delta && delta.legalChanged),
        before: { kind: original.kind, runs: original.runs, striker: original.striker, nonStriker: original.nonStriker, bowler: original.bowler, dismissal: original.dismissal || null },
        after: { kind: corrected.kind, runs: corrected.runs, striker: corrected.striker, nonStriker: corrected.nonStriker, bowler: corrected.bowler, dismissal: corrected.dismissal || null },
        delta,
        clips: (await findClipsForDelivery(corrected)).map(c => ({ clipId: c.clipId || null, id: String(c._id), eventType: c.eventType || null, outcomeLabel: c.outcomeLabel || null, isHighlight: c.isHighlight !== false })),
        ballMeta: clipBallMetaFromBall(corrected)
    });
}
async function announceMatchChange(matchId, ev) {
    ev = { matchId, ...ev, at: Date.now() };
    try {
        const room = `room-${matchId}`;
        const rs = await getRoomState(room);
        if (await isMatchFinished(matchId) && matchRecordsCollection && ballsCollection) {
            const rec = await matchRecordsCollection.findOne({ $or: [{ matchId }, { roomId: matchId }] });
            if (rec) {
                const lookupIds = [...new Set([rec.matchId, rec.roomId, matchId].filter(Boolean))];
                const balls = await ballsCollection.find({ matchId: { $in: lookupIds } }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();
                const next = panelStateFromMatchRecord(rec, balls, rs.cricketState);
                next.appliedCorrections = [...((rs.cricketState && rs.cricketState.appliedCorrections) || []), ev.id].slice(-200);
                publishFreeze.holdRoom(room, rs);
                rs.cricketState = next;
                emitCricketState(room, next);
                try { await db.collection('scorvix').doc(matchId).set({ cricketState: next }, { merge: true }); } catch (e) { /* the room copy is already right */ }
                ev.statePushed = true;
            }
        }
        rs.cricketCorrections = (rs.cricketCorrections || []).filter(e => Date.now() - e.at < CORRECTION_REPLAY_MS).concat(ev).slice(-50);
        cricketRoomOut(room).emit('cricketDeliveryCorrected', ev);
    } catch (err) {
        console.log('announceDeliveryCorrection error:', err.message || err);
    }
    return ev;
}

// The delivery a clip belongs to: by deliveryId, else the canonical ball
// at its over.ball that agrees with the clip's own striker.
async function findDeliveryForClip(clip) {
    if (!ballsCollection || !clip) return null;
    if (clip.deliveryId) {
        const b = await ballsCollection.findOne({ matchId: clip.matchId, ballUid: String(clip.deliveryId) });
        if (b) return b;
    }
    if (clip.over == null || clip.ballInOver == null) return null;
    return findCanonicalBall(clip.matchId, {
        innings: clip.innings == null ? undefined : clip.innings, over: clip.over, ballInOver: clip.ballInOver,
        striker: clip.strikerName || undefined, dismissedPlayer: clip.dismissedPlayerName || undefined
    }, clip.eventType || null);
}

// What the editor's form starts from: the delivery expressed as the
// correction engine's own input (see buildBallFromCorrection).
function correctionInputFromBall(ball) {
    const d = ball.dismissal || null;
    const runs = Number(ball.runs) || 0;
    const base = { runsOffBat: 0, extras: 0, extraType: 'none' };
    switch (ball.kind) {
        case 'Wd': Object.assign(base, { extraType: 'wide', extras: runs }); break;
        case 'Nb': Object.assign(base, { extraType: 'noball', runsOffBat: Math.max(0, runs - 1), extras: 1 }); break;
        case 'B': Object.assign(base, { extraType: 'bye', extras: runs }); break;
        case 'LB': Object.assign(base, { extraType: 'legbye', extras: runs }); break;
        case 'OT': Object.assign(base, { extraType: 'overthrow', runsOffBat: runs }); break;
        default: base.runsOffBat = runs;
    }
    return {
        ...base,
        wicket: !!d, dismissalType: d ? (d.type || 'Bowled') : null,
        fielder: d ? (d.fielder || '') : '', fielderId: d ? (d.fielderId || null) : null,
        dismissed: d && d.batter && playerKey(d.batter) === playerKey(ball.nonStriker) ? 'nonStriker' : 'striker',
        striker: ball.striker || '', strikerId: ball.strikerId || null,
        nonStriker: ball.nonStriker || '', nonStrikerId: ball.nonStrikerId || null,
        bowler: ball.bowler || '', bowlerId: ball.bowlerId || null,
    };
}


// 🧱 THE DELIVERY ASSEMBLER — one delivery document from the editor's
// input: kind/runs by the Laws (buildBallFromCorrection), the players with
// their roster ids, who was given out (and by whom), and the global player
// ids. Used by Edit Delivery and the Advanced Clip Editor (correctDelivery)
// AND by Insert Ball (insertDelivery), so a ball typed into any of them is
// the same delivery a live panel would have logged.
// `original` is the delivery being corrected, or the empty template of the
// delivery being inserted. Returns { ball, kind, runs } or { errors }.
async function assembleDelivery(original, input, opts, ownerUid, actorEmail) {
    opts = opts || {};
    let kind, runs, isWicket;
    try { ({ kind, runs, isWicket } = buildBallFromCorrection(input)); }
    catch (err) { return { errors: [err.message] }; }

    const strikerName = input.striker !== undefined ? personName(input.striker) : original.striker;
    const nonStrikerName = input.nonStriker !== undefined ? personName(input.nonStriker) : original.nonStriker;
    const bowlerName = input.bowler !== undefined ? personName(input.bowler) : original.bowler;
    const fielderName = isWicket ? (personName(input.fielder) || null) : null;
    const dismissalType = isWicket ? (input.dismissalType || 'Bowled') : null;
    // Roster id of a player on this delivery: the one sent with the edit,
    // else the one the delivery already carried — but only while it is
    // still the same player (a renamed slot never keeps the old id).
    const keepId = (sentId, newName, oldName, oldId) => {
        if (sentId !== undefined && sentId !== null && sentId !== '') return String(sentId);
        return playerKey(newName) === playerKey(oldName) ? (oldId || null) : null;
    };
    const strikerId = keepId(input.strikerId, strikerName, original.striker, original.strikerId);
    const nonStrikerId = keepId(input.nonStrikerId, nonStrikerName, original.nonStriker, original.nonStrikerId);
    const bowlerId = keepId(input.bowlerId, bowlerName, original.bowler, original.bowlerId);
    const origDis = original.dismissal || {};
    const fielderId = isWicket ? keepId(input.fielderId, fielderName, origDis.fielder, origDis.fielderId) : null;

    // Identity checks for the Advanced Clip Editor. Not applied to the
    // older Edit Delivery path, which must keep working on old matches
    // whose deliveries were scored with no bowler name at all.
    if (opts.strict) {
        if (!strikerName) return { errors: ['Choose the batsman who faced this delivery.'] };
        if (!bowlerName) return { errors: ['Choose the bowler of this delivery.'] };
        if (nonStrikerName && playerKey(nonStrikerName) === playerKey(strikerName)) return { errors: ['The striker and the non-striker cannot be the same player.'] };
        if (playerKey(bowlerName) === playerKey(strikerName) || (nonStrikerName && playerKey(bowlerName) === playerKey(nonStrikerName))) return { errors: ['The bowler cannot also be one of the batters on this delivery.'] };
    }

    // 🏏 WHO WAS GIVEN OUT — part of the delivery, never inferred later.
    // Every dismissal but a Run Out takes the striker. A Run Out takes
    // whichever of THIS delivery's two batters was named (by the editor),
    // else keeps the batter the delivery already recorded if they are
    // still one of the two, else the striker (the old default).
    let dismissedName = null, dismissedRosterId = null;
    if (isWicket) {
        if (dismissalType !== 'Run Out') {
            dismissedName = strikerName; dismissedRosterId = strikerId;
        } else {
            const named = personName(input.dismissedPlayer) || (input.dismissed === 'nonStriker' ? nonStrikerName : input.dismissed === 'striker' ? strikerName : null);
            const pick = named || (origDis.batter && [strikerName, nonStrikerName].some(n => playerKey(n) === playerKey(origDis.batter)) ? origDis.batter : null);
            if (!pick && opts.strict) return { errors: ['Run Out: choose which batter was out — the striker or the non-striker.'] };
            // An old Run Out that never recorded its batter, edited through
            // Edit Delivery without naming one, stays unnamed — the scorecard
            // rebuild keeps resolving it the way it always has, rather than
            // this edit silently deciding it was the striker.
            dismissedName = pick || null;
            if (!dismissedName) dismissedRosterId = null;
            else if (playerKey(dismissedName) === playerKey(strikerName)) dismissedRosterId = strikerId;
            else if (playerKey(dismissedName) === playerKey(nonStrikerName)) dismissedRosterId = nonStrikerId;
            else return { errors: [`Run Out: ${dismissedName} was not one of the two batters on this delivery.`] };
        }
        if (opts.strict && dismissalType === 'Caught' && !fielderName) return { errors: ['Caught: choose the fielder who took the catch.'] };
        if (fielderName && dismissedName && playerKey(fielderName) === playerKey(dismissedName)) return { errors: ['The fielder cannot be the batter who was given out.'] };
    }
    if (opts.rosters) {
        const placement = validateRosterPlacement(opts.rosters, original.battingTeam === 'B' ? 'B' : 'A',
            { striker: strikerName, nonStriker: nonStrikerName, bowler: bowlerName, fielder: fielderName });
        if (placement) return { errors: [placement] };
    }

    const correctedBall = {
        ...original,
        kind, runs,
        striker: strikerName, strikerKey: playerKey(strikerName), strikerId,
        nonStriker: nonStrikerName, nonStrikerKey: playerKey(nonStrikerName), nonStrikerId,
        bowler: bowlerName, bowlerKey: playerKey(bowlerName), bowlerId,
        dismissal: isWicket ? { type: dismissalType, fielder: fielderName, fielderId, batter: dismissedName, batterId: dismissedRosterId,
            // a Run Out's crossing answer stays with the delivery (Law 18.12.1)
            ...(dismissalType === 'Run Out' && typeof origDis.crossed === 'boolean' ? { crossed: origDis.crossed } : {}) } : null,
        dismissalFielderKey: playerKey(fielderName),
        dismissedPlayerKey: isWicket && dismissedName ? playerKey(dismissedName) : null,
        correctionOf: original.correctionOf || original._id, // keeps the ORIGINAL id traceable across repeat corrections
        correctedAt: Date.now(), correctedBy: actorEmail || null
    };

    // Re-resolve global playerIds for anyone actually renamed (or re-picked
    // by roster id), exactly the way logBall() does for a brand-new ball —
    // keeps career/roster stats linked to the right profile.
    const reId = async (field, newName, oldName, sentId) => {
        if (!ownerUid) return;
        if (playerKey(newName) !== playerKey(oldName) || (sentId !== undefined && sentId !== null && sentId !== '')) {
            correctedBall[field] = newName ? await resolvePlayerIdExplicit(ownerUid, sentId, newName) : null;
        }
    };
    await reId('strikerPlayerId', strikerName, original.striker, input.strikerId);
    await reId('nonStrikerPlayerId', nonStrikerName, original.nonStriker, input.nonStrikerId);
    await reId('bowlerPlayerId', bowlerName, original.bowler, input.bowlerId);
    if (isWicket) {
        await reId('dismissalFielderPlayerId', fielderName, origDis.fielder, input.fielderId);
        if (dismissedName) {
            const sameAs = playerKey(dismissedName) === playerKey(strikerName) ? correctedBall.strikerPlayerId
                : playerKey(dismissedName) === playerKey(nonStrikerName) ? correctedBall.nonStrikerPlayerId : null;
            correctedBall.dismissedPlayerId = sameAs || (ownerUid ? await resolvePlayerIdExplicit(ownerUid, dismissedRosterId, dismissedName) : dismissedRosterId);
        } else {
            correctedBall.dismissedPlayerId = null;
        }
    } else {
        correctedBall.dismissalFielderPlayerId = null;
        correctedBall.dismissedPlayerId = null;
    }
    return { ball: correctedBall, kind, runs, isWicket };
}

// Runs one full delivery correction: validate → simulate → (if clean and
// not a dry run) write + resync. Returns { before, after, errors } either
// way, so the SAME function powers both the Preview screen and the real
// Save & Recalculate — the preview is never a guess at what the save will
// do, it's the actual save logic run with the write skipped.
//
// opts (all optional — the existing Edit Delivery screen passes none):
//   rosters            { A: {...}, B: {...} } from matchRosters(): the
//                      batting side's players must bat, the bowling side's
//                      must bowl/field (see validateRosterPlacement)
//   strict             Advanced Clip Editor rules: a Caught needs its
//                      fielder, a Run Out needs its dismissed batter named
//   blockLegalChange   refuse to turn a legal ball into a Wide/No Ball (or
//                      back) — used while the match is still being scored,
//                      because every later ball's position would move
async function correctDelivery(ballId, actorEmail, input, dryRun, requestOwnerUid, opts) {
    if (!ballsCollection || !matchRecordsCollection) return { errors: ['Database not configured'] };
    opts = opts || {};
    const { ObjectId } = require('mongodb');
    let _id;
    try { _id = new ObjectId(ballId); } catch { return { errors: ['Invalid delivery id'] }; }
    const original = await ballsCollection.findOne({ _id });
    if (!original) return { errors: ['Delivery not found'] };
    // 🩹 FIX: older balls (logged before ownerUid was stamped on every
    // delivery — see the same caveat in findBallsForPlayerMerge above)
    // have `original.ownerUid` as null/missing. Every downstream use of
    // "ownerUid" in this function used to read `original.ownerUid`
    // directly, so on exactly those matches the resync call at the bottom
    // (`if (original.ownerUid) await syncMatchRecordFromBalls(...)`) was
    // silently SKIPPED — the delivery itself saved fine (no error shown),
    // but the persisted battingCard/bowlingCard (and everything built from
    // it: tournament leaderboards, player-highlights stats) never got
    // refreshed, with nothing in the logs to show why. The route handler
    // below now passes the authenticated owner's own uid (req.ownerUid) as
    // a fallback, the same way the merge endpoints already do.
    const ownerUid = original.ownerUid || requestOwnerUid || null;

    // 🏏 A PENALTY AWARD ('PEN') is not a delivery and cannot be edited
    // through this screen. Its composite input (runs off bat / extras / extra
    // type / wicket) has no way to express a penalty, so re-deriving one from
    // that input would silently turn the award into an ordinary delivery —
    // crediting a batsman, charging a bowler and, for a legal kind, inventing
    // a ball that was never bowled. A penalty is corrected from the panel's
    // own penalty ledger instead, which reverses it exactly from the recorded
    // award (see removePenaltyRuns() in cricket-panel.html).
    if (original.kind === 'PEN') {
        return { errors: ['This is a penalty award, not a delivery — it has no striker, bowler or ball number, so it cannot be edited here. Remove or re-award it from the Penalty Runs ledger in the scoring panel.'] };
    }

    const assembled = await assembleDelivery(original, input, opts, ownerUid, actorEmail);
    if (assembled.errors) return { errors: assembled.errors };
    const { ball: correctedBall, kind, runs } = assembled;
    if (opts.blockLegalChange && deriveBallFacts(original.kind, original.runs).legalBall !== deriveBallFacts(kind, runs).legalBall) {
        return { errors: ['This match is still being scored: a legal delivery can\'t be turned into a Wide/No Ball (or back) from here, because every later ball in the over would move. Do it after the match, or undo and re-score it in the panel.'] };
    }

    const allBalls = await ballsCollection.find({ matchId: original.matchId }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();
    const simulated = allBalls.map(b => (String(b._id) === String(_id) ? correctedBall : b));

    const errors = validateCorrectedBalls(simulated, allBalls);
    const before = buildLiveCardsFromBallsArray(allBalls);
    const after = buildLiveCardsFromBallsArray(simulated);
    const result = { before: { ball: original, cards: before }, after: { ball: correctedBall, cards: after }, errors };

    // Only the innings this delivery belongs to can have new strike-rotation
    // divergences; compare before vs after so the owner only sees what THIS
    // correction changed, not pre-existing anomalies unrelated to this edit.
    const inningsOf = original.innings || 1;
    const beforeInnings = allBalls.filter(b => (b.innings || 1) === inningsOf);
    const afterInnings = simulated.filter(b => (b.innings || 1) === inningsOf);
    const issuesBefore = new Set(findStrikeInconsistencies(beforeInnings).map(strikeIssueKey));
    result.strikeReviewNeeded = findStrikeInconsistencies(afterInnings).filter(i => !issuesBefore.has(strikeIssueKey(i)));

    result.delta = deliveryCorrectionDelta(original, correctedBall);
    const rawClips = clipsCollection ? await findClipsForDelivery(original) : [];
    result.clipsBefore = rawClips.map(serializeClipForEditor);
    result.clipsAfter = rawClips.map(c => serializeClipForEditor({ ...c, ...clipLinkFromBall(correctedBall) }));

    if (errors.length || dryRun) return result;

    await ballsCollection.replaceOne({ _id }, correctedBall);

    // Delivery saved — now derive EVERYTHING downstream from it, per the
    // "AFTER SAVING A CORRECTION" recalculation list: this rebuilds
    // battingCard/bowlingCard/scoreA/scoreB (batting stats, bowling
    // stats, extras-affected totals, overs, wickets, team total) onto the
    // same matchRecordsCollection doc the public scorecard and tournament
    // pages already read, and busts the short-lived public caches so it's
    // visible immediately. Current/required run rate, target and match
    // result are derived FROM scoreA/scoreB by the scorecard/overlay at
    // render time already, so they follow automatically too — EXCEPT a
    // final win/loss/tie verdict on an already-completed match, which
    // this deliberately does not auto-flip (see resultMayNeedReview
    // below) rather than risk guessing a DLS/target situation wrong.
    // 🔁 ONE CORRECTION, ALL OR NOTHING. The delivery is written first; the
    // scorecard rebuild and the clip re-link follow. If either fails, the
    // delivery (and any clip already re-linked) is put back exactly as it
    // was and the scorecard rebuilt from that, so a clip can never say
    // WICKET while the scorecard still says FOUR.
    let relinked = [];
    try {
        if (ownerUid) await syncMatchRecordFromBalls(ownerUid, original.matchId, { force: true, reason: 'owner delivery correction' });
        else console.log('[syncDebug] correctDelivery: no ownerUid available (ball had none, and no requestOwnerUid was passed in) — sync skipped for match', original.matchId);
        // Every clip of THIS delivery (by deliveryId; older clips by the
        // same over.ball AND the same striker, never a neighbouring Wide)
        // now carries the corrected players, dismissal and event — the
        // video itself is untouched (no re-cut, no re-upload).
        relinked = await relinkClipsForDelivery(original, correctedBall);
    } catch (err) {
        console.log('Delivery correction failed after write — rolling back:', err);
        await ballsCollection.replaceOne({ _id }, original).catch(() => {});
        for (const c of relinked) await clipsCollection.replaceOne({ _id: c._id }, c).catch(() => {});
        if (ownerUid) await syncMatchRecordFromBalls(ownerUid, original.matchId, { force: true, reason: 'owner correction rollback' }).catch(() => {});
        return { ...result, errors: ['The correction could not be applied everywhere, so nothing was changed. Please try again.'], rolledBack: true };
    }
    result.affectedClips = relinked.map(c => String(c._id));
    if (clipsCollection) invalidateClipsCache(original.matchId);
    result.event = await announceDeliveryCorrection(original, correctedBall, result.delta);

    const existingMatch = await matchRecordsCollection.findOne({ matchId: original.matchId }, { projection: { winningTeam: 1 } });
    result.resultMayNeedReview = !!(existingMatch && existingMatch.winningTeam &&
        (before.scoreA.runs !== after.scoreA.runs || before.scoreB.runs !== after.scoreB.runs ||
         before.scoreA.wickets !== after.scoreA.wickets || before.scoreB.wickets !== after.scoreB.wickets));
    // We deliberately never auto-write the new result (a target/DLS/forfeit
    // situation can't be safely inferred from scoreA/scoreB alone) — but a
    // completed match's innings-ending conditions (overs used up / all out /
    // target reached) aren't affected by a runs-only correction, so simply
    // comparing final totals is a safe SUGGESTION for the owner to confirm
    // with one click via PUT /cricket/match/:matchId/apply-result, instead of
    // them having to work out and re-enter the winner by hand.
    if (result.resultMayNeedReview) {
        result.suggestedResult = after.scoreA.runs === after.scoreB.runs ? 'TIE' : (after.scoreA.runs > after.scoreB.runs ? 'A' : 'B');
    }

    return result;
}

// All deliveries for one match, for the Edit Delivery list — plus the
// distinct striker/non-striker/bowler names already seen in this match,
// so the correction screen's dropdowns are populated from real roster
// names instead of free text.
adminRouter.get('/cricket/match/:matchId/balls', async (req, res) => {
    if (!ballsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const matchId = safeMatchId(req.params.matchId);
        const balls = await ballsCollection.find({ matchId }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();
        // One name per player (by playerKey, as written on the deliveries):
        // everyone on a delivery, then every squad player of the match — a
        // player added mid-match is a "correct batsman / bowler" choice
        // before they have faced or bowled a ball.
        const roster = new Map();
        const add = (n) => { const k = playerKey(personName(n)); if (k && !roster.has(k)) roster.set(k, String(n).trim()); };
        balls.forEach(b => { [b.striker, b.nonStriker, b.bowler].forEach(n => { if (n) add(n); }); });
        const squads = await matchRosters(matchId).catch(() => null);
        if (squads) ['A', 'B'].forEach(t => squads[t].players.forEach(p => add(p.name)));
        res.json({
            success: true,
            roster: [...roster.values()].sort(),
            balls: balls.map(b => ({ ...b, ballId: b._id.toString(), _id: undefined }))
        });
    } catch (err) {
        console.log('Admin balls fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not load deliveries' });
    }
});

// Dry-run: shows the owner exactly what Save & Recalculate would change,
// without writing anything — powers the "BEFORE / AFTER … This correction
// will update" preview screen from the spec.
adminRouter.post('/cricket/ball/:ballId/preview', async (req, res) => {
    try {
        const result = await correctDelivery(req.params.ballId, req.ownerEmail, req.body || {}, true, req.ownerUid);
        if (result.errors && result.errors.length && !result.before) return res.status(400).json({ success: false, error: result.errors[0] });
        res.json({ success: true, ...result });
    } catch (err) {
        console.log('Ball correction preview error:', err);
        res.status(500).json({ success: false, error: 'Could not preview correction' });
    }
});

// Save & Recalculate — the real write. Refuses to save (400, with the
// specific inconsistency) rather than ever writing a delivery that fails
// validateCorrectedBalls(), matching the spec's "don't silently save
// corrupted data" requirement.
adminRouter.put('/cricket/ball/:ballId', async (req, res) => {
    try {
        const result = await correctDelivery(req.params.ballId, req.ownerEmail, req.body || {}, false, req.ownerUid);
        if (!result.before) return res.status(400).json({ success: false, error: (result.errors && result.errors[0]) || 'Could not correct delivery' });
        if (result.errors && result.errors.length) return res.status(409).json({ success: false, error: result.errors[0] });
        // Full before/after BALL DOCS (not just the trimmed kind/runs/striker/
        // bowler summary) go into previousValue/newValue here — this is what
        // lets "Undo last change" below restore the delivery exactly as it
        // was, byte for byte, rather than only being able to show a summary
        // of what changed. matchId/ballId are stamped as top-level fields
        // (see logAuditAction's `extra` param) so the scorecard's inline
        // change-history panel and undo button can query this match's
        // corrections directly instead of scanning the whole audit log.
        await logAuditAction(
            req.ownerEmail, 'Owner delivery correction',
            `Match ${result.before.ball.matchId} — Innings ${result.before.ball.innings} Over ${result.before.ball.over}.${result.before.ball.ballInOver}`,
            result.before.ball,
            result.after.ball,
            { matchId: result.before.ball.matchId, ballId: req.params.ballId }
        );
        res.json({ success: true, ...result });
    } catch (err) {
        console.log('Ball correction save error:', err);
        res.status(500).json({ success: false, error: 'Could not save correction' });
    }
});

// ================================================================
// 🎬 ADVANCED CLIP EDITOR — owner only (adminRouter → requireOwner: a
// verified Firebase ID token whose email is OWNER_EMAIL; anyone else gets
// 403 before these handlers run). It is NOT a clip-only edit: a clip is
// edited THROUGH the delivery it belongs to, with the same correction
// engine as Edit Delivery (correctDelivery → validate → simulate the whole
// match → write → rebuild the scorecard → re-link the clip(s) → announce).
// The clip itself keeps its clipId, video, R2 object and Drive file.
// ================================================================
const CLIP_EDITOR_DISMISSALS = ['Bowled', 'Caught', 'LBW', 'Stumped', 'Hit Wicket', 'Run Out'];

async function loadClipForEditor(clipIdParam) {
    const { ObjectId } = require('mongodb');
    let _id;
    try { _id = new ObjectId(String(clipIdParam)); } catch { return { status: 400, error: 'Invalid clip id' }; }
    const clip = clipsCollection ? await clipsCollection.findOne({ _id }) : null;
    if (!clip) return { status: 404, error: 'Clip not found' };
    return { clip };
}

adminRouter.get('/clips/:clipId/editor', async (req, res) => {
    if (!clipsCollection || !ballsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const { clip, status, error } = await loadClipForEditor(req.params.clipId);
        if (!clip) return res.status(status).json({ success: false, error });
        const ball = await findDeliveryForClip(clip);
        const [rosters, finished] = await Promise.all([matchRosters(clip.matchId), isMatchFinished(clip.matchId)]);
        res.json({
            success: true,
            clip: serializeClipForEditor(clip),
            delivery: ball ? {
                ballId: String(ball._id), deliveryId: ball.ballUid || null,
                matchId: ball.matchId, innings: ball.innings || 1, over: ball.over, ballInOver: ball.ballInOver,
                battingTeam: ball.battingTeam === 'B' ? 'B' : 'A',
                kind: ball.kind, runs: ball.runs, legalBall: deriveBallFacts(ball.kind, ball.runs, ball).legalBall,
                correctedAt: ball.correctedAt || null,
                input: correctionInputFromBall(ball)
            } : null,
            rosters, finished,
            dismissalTypes: CLIP_EDITOR_DISMISSALS,
            extraTypes: [...VALID_EXTRA_TYPES]
        });
    } catch (err) {
        console.log('Clip editor load error:', err);
        res.status(500).json({ success: false, error: 'Could not open this clip' });
    }
});

async function runClipEdit(req, dryRun) {
    const { clip, status, error } = await loadClipForEditor(req.params.clipId);
    if (!clip) return { status, body: { success: false, error } };
    const ball = await findDeliveryForClip(clip);
    if (!ball) {
        return { status: 409, body: { success: false, error: 'This clip is not linked to a recorded delivery, so it cannot be corrected safely here (the scorecard has nothing to update). Use the ✏️ reassign button for its player credit.' } };
    }
    const body = req.body || {};
    const input = body.delivery && typeof body.delivery === 'object' ? body.delivery : {};
    const [rosters, finished] = await Promise.all([matchRosters(clip.matchId), isMatchFinished(clip.matchId)]);
    const result = await correctDelivery(String(ball._id), req.ownerEmail, input, dryRun, req.ownerUid,
        { rosters, strict: true, blockLegalChange: !finished });
    if (!result.before) return { status: 400, body: { success: false, error: (result.errors && result.errors[0]) || 'Could not correct this delivery' } };
    const wantHighlight = typeof body.isHighlight === 'boolean' ? body.isHighlight : (clip.isHighlight !== false);
    if (dryRun) return { status: 200, body: { success: true, ...result, isHighlight: wantHighlight } };
    if (result.errors && result.errors.length) return { status: 409, body: { success: false, error: result.errors[0] } };

    if (wantHighlight !== (clip.isHighlight !== false)) {
        await clipsCollection.updateOne({ _id: clip._id }, { $set: { isHighlight: wantHighlight, highlightPending: false } });
        invalidateClipsCache(clip.matchId);
    }
    const clipAfter = await clipsCollection.findOne({ _id: clip._id });
    // Same action name as Edit Delivery, so "Undo last change" undoes a
    // clip edit too (the delivery, and its clips with it).
    await logAuditAction(
        req.ownerEmail, 'Owner delivery correction',
        `Clip edit — Match ${ball.matchId} — Innings ${ball.innings || 1} Over ${ball.over}.${ball.ballInOver}`,
        result.before.ball, result.after.ball,
        { matchId: ball.matchId, ballId: String(ball._id), clipId: String(clip._id), via: 'advanced-clip-editor',
          clipBefore: serializeClipForEditor(clip), clipAfter: serializeClipForEditor(clipAfter) }
    );
    return { status: 200, body: { success: true, ...result, clip: serializeClipForEditor(clipAfter) } };
}

adminRouter.post('/clips/:clipId/edit/preview', async (req, res) => {
    try { const r = await runClipEdit(req, true); res.status(r.status).json(r.body); }
    catch (err) { console.log('Clip edit preview error:', err); res.status(500).json({ success: false, error: 'Could not preview this change' }); }
});
adminRouter.put('/clips/:clipId/edit', async (req, res) => {
    try { const r = await runClipEdit(req, false); res.status(r.status).json(r.body); }
    catch (err) { console.log('Clip edit save error:', err); res.status(500).json({ success: false, error: 'Could not save this change' }); }
});

// ================================================================
// ➕ INSERT / DELETE A DELIVERY (owner only — adminRouter)
//
// A missing ball is a real delivery added to the match's history, not a
// row in a page. The innings is an ORDERED list of deliveries; a delivery's
// "12.4" is derived from its place in that list by the legal-ball rule
// (a Wide / No Ball keeps the position it was bowled at; the ball that
// completes an over is ".6" of that over, and the next one starts the next
// over). Inserting (or deleting) one delivery:
//
//   1. takes the innings in order (deliveryOrderCompare — the same order
//      the live panel logs in: over, ball, a legal ball before the extras
//      bowled after it, then time);
//   2. assembles the new delivery with the SAME assembler as Edit Delivery
//      and the Advanced Clip Editor (assembleDelivery);
//   3. renumbers only what actually moved, from that point on, stopping as
//      soon as the numbering agrees with what was already recorded;
//   4. optionally re-derives striker / non-striker on the following
//      deliveries (odd runs run, end of over) up to the next wicket — the
//      preview lists every ball it would swap;
//   5. validates the whole match (validateCorrectedBalls), rebuilds the
//      scorecard from the ball log (syncMatchRecordFromBalls), moves every
//      clip WITH its delivery (by deliveryId — a clip never follows a
//      position), audits it for Undo and tells every open view.
// Anything failing after the first write puts every row back.
// ================================================================
const DELIVERY_BALLS_PER_OVER = 6; // every format the panel scores (FORMAT_RULES) bowls 6-ball overs

function isLegalDelivery(b) { return !!b && b.kind !== 'PEN' && deriveBallFacts(b.kind, b.runs, b).legalBall; }

function deliveryOrderCompare(a, b) {
    return ((a.innings || 1) - (b.innings || 1))
        || ((Number(a.over) || 0) - (Number(b.over) || 0))
        || ((Number(a.ballInOver) || 0) - (Number(b.ballInOver) || 0))
        || ((isLegalDelivery(a) ? 0 : 1) - (isLegalDelivery(b) ? 0 : 1))
        || ((Number(a.timestamp) || 0) - (Number(b.timestamp) || 0))
        || String(a._id).localeCompare(String(b._id));
}

// Where the NEXT delivery starts, after `ball`: { over, done } where done
// is the legal balls already bowled in that over.
function cursorAfterDelivery(ball, bpo) {
    const o = Number(ball.over) || 0, k = Number(ball.ballInOver) || 0;
    if (k >= bpo) return { over: o + 1, done: 0 };
    return { over: o, done: Math.max(0, k) };
}
// Where `ball` itself started (the slot it occupies).
function cursorBeforeDelivery(ball) {
    const o = Number(ball.over) || 0, k = Number(ball.ballInOver) || 0;
    return { over: o, done: isLegalDelivery(ball) ? Math.max(0, k - 1) : Math.max(0, k) };
}
function labelAtCursor(cursor, legal) { return { over: cursor.over, ballInOver: legal ? cursor.done + 1 : cursor.done }; }
function advanceCursor(cursor, legal, bpo) {
    if (!legal) return cursor;
    const done = cursor.done + 1;
    return done >= bpo ? { over: cursor.over + 1, done: 0 } : { over: cursor.over, done };
}

// Renumbers seq[startIdx..] from `cursor`. Stops at the first delivery that
// already carries the number it should (everything after it was right
// before and stays untouched). Mutates seq entries; returns the moves.
function renumberDeliveries(seq, startIdx, cursor, bpo) {
    const moves = [];
    for (let i = startIdx; i < seq.length; i++) {
        const b = seq[i];
        const legal = isLegalDelivery(b);
        const want = labelAtCursor(cursor, legal);
        if (Number(b.over) === want.over && Number(b.ballInOver) === want.ballInOver) break;
        moves.push({ id: String(b._id), from: { over: b.over, ballInOver: b.ballInOver }, to: want });
        b.over = want.over; b.ballInOver = want.ballInOver;
        cursor = advanceCursor(cursor, legal, bpo);
    }
    return moves;
}

// Who is on strike for the delivery after `ball` (Laws: runs physically
// run, end of over). null after a wicket — a new batter's end can't be
// derived from the log.
function creaseAfterDelivery(ball, bpo) {
    if (!ball || ball.dismissal) return null;
    const facts = deriveBallFacts(ball.kind, ball.runs, ball);
    const runsRun = (facts.extraType === 'wide' || facts.extraType === 'noball') ? Math.max(0, (ball.runs || 0) - 1) : (ball.runs || 0);
    let s = { name: ball.striker, id: ball.strikerId || null, pid: ball.strikerPlayerId || null };
    let n = { name: ball.nonStriker, id: ball.nonStrikerId || null, pid: ball.nonStrikerPlayerId || null };
    let swap = runsRun % 2 === 1;
    if (facts.legalBall && Number(ball.ballInOver) >= bpo) swap = !swap;
    if (swap) { const t = s; s = n; n = t; }
    return { striker: s, nonStriker: n };
}

// From seq[refIdx] on: where the recorded pair is the expected pair the
// other way round, swap striker/non-striker on that delivery. Stops at the
// end of the innings, at a wicket, or where the pair itself differs.
function restrikeDeliveries(seq, refIdx, bpo) {
    const swaps = [];
    for (let i = refIdx + 1; i < seq.length; i++) {
        const exp = creaseAfterDelivery(seq[i - 1], bpo);
        const b = seq[i];
        if (!exp || !exp.striker.name || !exp.nonStriker.name) break;
        const ks = playerKey(b.striker), kn = playerKey(b.nonStriker);
        const es = playerKey(exp.striker.name), en = playerKey(exp.nonStriker.name);
        if (ks === es && kn === en) continue;
        if (ks === en && kn === es) {
            swaps.push({ id: String(b._id), over: b.over, ballInOver: b.ballInOver, from: b.striker, to: b.nonStriker });
            const t = { name: b.striker, key: b.strikerKey, id: b.strikerId, pid: b.strikerPlayerId };
            b.striker = b.nonStriker; b.strikerKey = b.nonStrikerKey; b.strikerId = b.nonStrikerId || null; b.strikerPlayerId = b.nonStrikerPlayerId || null;
            b.nonStriker = t.name; b.nonStrikerKey = t.key; b.nonStrikerId = t.id || null; b.nonStrikerPlayerId = t.pid || null;
            // the dismissal (if any) keeps its own named batter
            continue;
        }
        break;
    }
    return swaps;
}

// Per-player differences between two versions of the same deliveries (any
// number of them), by the server's own scoring rules — see
// applyDeliveryCorrection in clip-attribution.js for how a panel adds them.
function ballsDelta(beforeBalls, afterBalls) {
    const sample = beforeBalls[0] || afterBalls[0] || {};
    const bt = sample.battingTeam === 'B' ? 'B' : 'A';
    const bowlT = bt === 'A' ? 'B' : 'A';
    const cb = buildLiveCardsFromBallsArray(beforeBalls), ca = buildLiveCardsFromBallsArray(afterBalls);
    const byKey = (rows) => { const m = new Map(); (rows || []).forEach(r => m.set(playerKey(r.name), r)); return m; };
    const n = (v) => Number(v) || 0;
    const bb = byKey(cb.battingCard[bt]), ba = byKey(ca.battingCard[bt]);
    const batting = [];
    new Set([...bb.keys(), ...ba.keys()]).forEach(k => {
        const b = bb.get(k) || {}, a = ba.get(k) || {};
        const row = {
            name: a.name || b.name, runs: n(a.runs) - n(b.runs), balls: n(a.balls) - n(b.balls),
            fours: n(a.fours) - n(b.fours), sixes: n(a.sixes) - n(b.sixes),
            outBefore: !!b.out, outAfter: !!a.out, howOut: a.howOut || null, dismissalType: a.dismissalType || null,
            fielderName: a.fielderName || null, bowlerName: a.bowlerName || null
        };
        if (row.runs || row.balls || row.fours || row.sixes || row.outBefore !== row.outAfter || row.howOut !== (b.howOut || null)) batting.push(row);
    });
    const wb = byKey(cb.bowlingCard[bowlT]), wa = byKey(ca.bowlingCard[bowlT]);
    const balls = (r) => n(r.overs) * 6 + n(r.balls);
    const bowling = [];
    new Set([...wb.keys(), ...wa.keys()]).forEach(k => {
        const b = wb.get(k) || {}, a = wa.get(k) || {};
        const row = { name: a.name || b.name, balls: balls(a) - balls(b), runs: n(a.runs) - n(b.runs), wickets: n(a.wickets) - n(b.wickets) };
        if (row.balls || row.runs || row.wickets) bowling.push(row);
    });
    const extras = {};
    ['wd', 'nb', 'b', 'lb'].forEach(x => { const d = n(ca.extras[bt][x]) - n(cb.extras[bt][x]); if (d) extras[x] = d; });
    const sum = (list, f) => list.reduce((t, b) => t + f(b), 0);
    return {
        team: {
            runs: sum(afterBalls, b => n(b.runs)) - sum(beforeBalls, b => n(b.runs)),
            wickets: sum(afterBalls, b => b.dismissal ? 1 : 0) - sum(beforeBalls, b => b.dismissal ? 1 : 0),
            extras
        },
        legalBalls: sum(afterBalls, b => isLegalDelivery(b) ? 1 : 0) - sum(beforeBalls, b => isLegalDelivery(b) ? 1 : 0),
        batting, bowling
    };
}

// Overs whose deliveries now come from more than one bowler (a renumber can
// carry a ball across an over boundary) — the owner decides; Transfer Over
// fixes it in one click.
function mixedBowlerOvers(seqBefore, seqAfter, overs) {
    const bowlers = (seq, o) => new Set(seq.filter(b => Number(b.over) === o && b.bowler).map(b => playerKey(b.bowler)));
    const out = [];
    overs.forEach(o => {
        const a = bowlers(seqAfter, o), b = bowlers(seqBefore, o);
        if (a.size > 1 && a.size > b.size) out.push({ over: o, bowlers: [...new Set(seqAfter.filter(x => Number(x.over) === o).map(x => x.bowler).filter(Boolean))] });
    });
    return out;
}

function sequenceLabel(b) {
    const d = b.dismissal;
    const ev = ClipAttribution.clipEventForBall(b);
    return d ? `W (${d.type || 'out'})` : ev.outcomeLabel;
}

// Before/after lists of the overs touched, for the editor's preview.
function sequencePreview(seqBefore, seqAfter, insertedId, touchedIds) {
    const overs = [...new Set(seqAfter.filter(b => String(b._id) === insertedId || touchedIds.has(String(b._id))).map(b => Number(b.over)))].sort((a, b) => a - b);
    const shown = overs.length > 3 ? [overs[0], overs[1], overs[overs.length - 1]] : overs;
    const row = (b, tag) => ({ id: String(b._id), label: `${b.over}.${b.ballInOver}`, text: sequenceLabel(b), striker: b.striker || '', bowler: b.bowler || '', tag });
    const beforeOvers = new Set();
    seqAfter.forEach(b => { if (shown.includes(Number(b.over)) && String(b._id) !== insertedId) { const o = seqBefore.find(x => String(x._id) === String(b._id)); if (o) beforeOvers.add(Number(o.over)); } });
    shown.forEach(o => beforeOvers.add(o));
    return {
        overs: shown, moreOvers: overs.length - shown.length,
        before: seqBefore.filter(b => beforeOvers.has(Number(b.over))).map(b => row(b, null)),
        after: seqAfter.filter(b => shown.includes(Number(b.over))).map(b => row(b, String(b._id) === insertedId ? 'new' : touchedIds.has(String(b._id)) ? 'moved' : null))
    };
}

async function loadMatchSequence(matchId) {
    const all = await ballsCollection.find({ matchId }).toArray();
    all.sort(deliveryOrderCompare);
    return all;
}

// The live innings of a match still being scored: its legal-ball count is
// held by the panel too, so it is never changed from here.
async function liveInningsOf(matchId, all) {
    if (await isMatchFinished(matchId)) return null;
    return all.reduce((m, b) => Math.max(m, b.innings || 1), 0) || null;
}

// What the editor shows for a new ball at a position: its number, the
// crease and bowler the history implies, and the squads.
async function insertContext(matchId, query) {
    const all = await loadMatchSequence(matchId);
    const bpo = DELIVERY_BALLS_PER_OVER;
    const inn = Math.max(1, parseInt(query.innings, 10) || 1);
    const seq = all.filter(b => (b.innings || 1) === inn && b.kind !== 'PEN' && b.kind !== 'OUT');
    const pos = resolveInsertPosition(seq, query);
    if (pos.error) return { error: pos.error };
    const prev = seq[pos.idx - 1] || null, next = seq[pos.idx] || null;
    const cursor = prev ? cursorAfterDelivery(prev, bpo) : (next ? cursorBeforeDelivery(next) : { over: Math.max(0, parseInt(query.endOfOver, 10) || 0), done: 0 });
    const crease = prev ? creaseAfterDelivery(prev, bpo) : null;
    const pair = crease ? { striker: crease.striker, nonStriker: crease.nonStriker }
        : next ? { striker: { name: next.striker, id: next.strikerId || null }, nonStriker: { name: next.nonStriker, id: next.nonStrikerId || null } }
        : { striker: { name: '', id: null }, nonStriker: { name: '', id: null } };
    const legalLabel = labelAtCursor(cursor, true);
    const bowlerSrc = [prev, next].find(b => b && Number(b.over) === legalLabel.over) || null;
    const battingTeam = ((prev || next || {}).battingTeam === 'B') ? 'B' : ((prev || next) ? 'A' : (query.battingTeam === 'B' ? 'B' : 'A'));
    const usedUids = new Set(all.map(b => b.ballUid).filter(Boolean));
    const orphanClips = clipsCollection ? (await clipsCollection.find({ matchId }).toArray())
        .filter(c => !c.deliveryId || !usedUids.has(String(c.deliveryId)))
        .map(c => ({ id: String(c._id), eventType: c.eventType || 'CLIP', over: c.over, ballInOver: c.ballInOver, striker: c.strikerName || null, ready: !!(c.r2Url || c.driveUrl) })) : [];
    return {
        innings: inn, battingTeam, position: { idx: pos.idx, beforeId: next ? String(next._id) : null, afterId: prev ? String(prev._id) : null },
        label: { legal: legalLabel, extra: labelAtCursor(cursor, false) },
        overFull: !!(prev && Number(prev.over) === Number(query.endOfOver) && isLegalDelivery(prev) && Number(prev.ballInOver) >= bpo),
        neighbours: { prev: prev ? { id: String(prev._id), label: `${prev.over}.${prev.ballInOver}`, text: sequenceLabel(prev) } : null, next: next ? { id: String(next._id), label: `${next.over}.${next.ballInOver}`, text: sequenceLabel(next) } : null },
        input: {
            runsOffBat: 0, extras: 0, extraType: 'none', wicket: false, dismissalType: null, fielder: '', fielderId: null, dismissed: 'striker',
            striker: pair.striker.name || '', strikerId: pair.striker.id || null,
            nonStriker: pair.nonStriker.name || '', nonStrikerId: pair.nonStriker.id || null,
            bowler: (bowlerSrc && bowlerSrc.bowler) || '', bowlerId: (bowlerSrc && bowlerSrc.bowlerId) || null
        },
        orphanClips
    };
}

// position: { before: <ballId> } | { after: <ballId> } | { endOfOver: n }
function resolveInsertPosition(seq, p) {
    p = p || {};
    if (p.before) {
        const i = seq.findIndex(b => String(b._id) === String(p.before));
        return i < 0 ? { error: 'That delivery is not in this innings any more — reload the over.' } : { idx: i };
    }
    if (p.after) {
        const i = seq.findIndex(b => String(b._id) === String(p.after));
        return i < 0 ? { error: 'That delivery is not in this innings any more — reload the over.' } : { idx: i + 1 };
    }
    if (p.endOfOver !== undefined && p.endOfOver !== null && p.endOfOver !== '') {
        const o = parseInt(p.endOfOver, 10);
        if (!Number.isFinite(o) || o < 0) return { error: 'Choose an over.' };
        let i = -1;
        seq.forEach((b, k) => { if (Number(b.over) <= o) i = k; });
        return { idx: i + 1 };
    }
    return { error: 'Choose where the ball goes — before a delivery, or at the end of an over.' };
}

async function insertDelivery(matchId, body, actorEmail, dryRun, requestOwnerUid) {
    if (!ballsCollection || !matchRecordsCollection) return { errors: ['Database not configured'] };
    const { ObjectId } = require('mongodb');
    const bpo = DELIVERY_BALLS_PER_OVER;
    const all = await loadMatchSequence(matchId);
    const inn = Math.max(1, parseInt(body.innings, 10) || 1);
    const seqBefore = all.filter(b => (b.innings || 1) === inn && b.kind !== 'PEN' && b.kind !== 'OUT');
    const pos = resolveInsertPosition(seqBefore, body.position);
    if (pos.error) return { errors: [pos.error] };
    const prev = seqBefore[pos.idx - 1] || null, next = seqBefore[pos.idx] || null;
    const rec = await matchRecordsCollection.findOne({ $or: [{ matchId }, { roomId: matchId }] }, { projection: { ownerUid: 1, inningsArchive: 1 } }).catch(() => null);
    const ownerUid = (prev && prev.ownerUid) || (next && next.ownerUid) || (rec && rec.ownerUid) || requestOwnerUid || null;
    const archTeam = rec && (rec.inningsArchive || []).find(i => Number(i.no) === inn);
    const battingTeam = (prev || next) ? ((prev || next).battingTeam === 'B' ? 'B' : 'A') : ((archTeam && archTeam.team) === 'B' ? 'B' : (body.battingTeam === 'B' ? 'B' : 'A'));

    const ts = prev && next && Number(next.timestamp) > Number(prev.timestamp) ? (Number(prev.timestamp) + Number(next.timestamp)) / 2
        : prev ? (Number(prev.timestamp) || Date.now()) + 1 : next ? (Number(next.timestamp) || Date.now()) - 1 : Date.now();
    const _id = new ObjectId();
    const template = {
        _id, matchId, ownerUid, innings: inn, battingTeam, over: 0, ballInOver: 0,
        kind: '0', runs: 0, striker: '', nonStriker: '', bowler: '', dismissal: null, timestamp: ts
    };
    const rosters = await matchRosters(matchId);
    const assembled = await assembleDelivery(template, body.delivery || {}, { strict: true, rosters }, ownerUid, actorEmail);
    if (assembled.errors) return { errors: assembled.errors };
    const newBall = assembled.ball;
    delete newBall.correctionOf; delete newBall.correctedAt; delete newBall.correctedBy;
    newBall.ballUid = `ins-${String(_id)}`;
    newBall.insertedAt = Date.now(); newBall.insertedBy = actorEmail || null;
    newBall.score = null;

    const legal = isLegalDelivery(newBall);
    const liveInn = await liveInningsOf(matchId, all);
    if (legal && liveInn === inn) {
        return { errors: ['This innings is still being scored live, so a legal ball can\'t be added here (the live panel counts the balls too). Add it in the panel, or after the innings. A Wide or No Ball can be added now.'] };
    }
    const cursor = prev ? cursorAfterDelivery(prev, bpo) : (next ? cursorBeforeDelivery(next) : { over: Math.max(0, parseInt(body.position && body.position.endOfOver, 10) || 0), done: 0 });
    const label = labelAtCursor(cursor, legal);
    newBall.over = label.over; newBall.ballInOver = label.ballInOver;

    const seqAfter = seqBefore.map(b => ({ ...b }));
    seqAfter.splice(pos.idx, 0, newBall);
    const moves = renumberDeliveries(seqAfter, pos.idx + 1, advanceCursor(cursor, legal, bpo), bpo);
    const swaps = body.restrike === false ? [] : restrikeDeliveries(seqAfter, pos.idx, bpo);
    const touched = new Set([...moves.map(m => m.id), ...swaps.map(s => s.id)]);

    const others = all.filter(b => !((b.innings || 1) === inn && b.kind !== 'PEN' && b.kind !== 'OUT'));
    const simulated = others.concat(seqAfter).sort(deliveryOrderCompare);
    const errors = validateCorrectedBalls(simulated, all);
    const touchedOvers = [...new Set(seqAfter.filter(b => touched.has(String(b._id)) || b === newBall).map(b => Number(b.over)))];
    const result = {
        before: { cards: buildLiveCardsFromBallsArray(all) },
        after: { cards: buildLiveCardsFromBallsArray(simulated), ball: newBall },
        errors, inserted: { id: String(_id), deliveryId: newBall.ballUid, label: `${newBall.over}.${newBall.ballInOver}`, text: sequenceLabel(newBall) },
        moved: moves.length, swapped: swaps,
        mixedBowlerOvers: mixedBowlerOvers(seqBefore, seqAfter, touchedOvers),
        sequence: sequencePreview(seqBefore, seqAfter, String(_id), touched),
    };
    if (errors.length || dryRun) return result;

    const changedAfter = seqAfter.filter(b => touched.has(String(b._id)));
    const changedBefore = seqBefore.filter(b => touched.has(String(b._id)));
    const clipOriginals = [];
    let inserted = false, replaced = false;
    try {
        await ballsCollection.insertOne(newBall); inserted = true;
        if (changedAfter.length) { await ballsCollection.bulkWrite(changedAfter.map(b => ({ replaceOne: { filter: { _id: b._id }, replacement: b } }))); replaced = true; }
        // Which clips belong to which delivery is worked out BEFORE any
        // clip moves, so an older clip found by its position can never be
        // picked up a second time at the position another clip moved to.
        const plan = [];
        for (const b of changedAfter) {
            const old = changedBefore.find(x => String(x._id) === String(b._id));
            plan.push({ ball: b, clips: clipsCollection ? await findClipsForDelivery(old) : [] });
        }
        for (const p of plan) {
            for (const c of p.clips) {
                clipOriginals.push(c);
                await clipsCollection.updateOne({ _id: c._id }, { $set: { ...clipLinkFromBall(p.ball), relinkedAt: Date.now() } });
            }
        }
        if (body.attachClipId && clipsCollection) {
            const c = await clipsCollection.findOne({ _id: new ObjectId(String(body.attachClipId)) });
            if (!c || c.matchId !== matchId) throw Object.assign(new Error('That clip is not part of this match.'), { userFacing: true });
            clipOriginals.push(c);
            const ev = ClipAttribution.clipEventForBall(newBall);
            await clipsCollection.updateOne({ _id: c._id }, { $set: { ...clipLinkFromBall(newBall), isHighlight: typeof body.isHighlight === 'boolean' ? body.isHighlight : ev.defaultHighlight, highlightPending: false, attachedToInsertedAt: Date.now() } });
        }
        if (ownerUid) await syncMatchRecordFromBalls(ownerUid, matchId, { force: true, reason: 'owner inserted a delivery' });
    } catch (err) {
        console.log('Insert delivery failed — rolling back:', err.message || err);
        if (inserted) await ballsCollection.deleteOne({ _id }).catch(() => {});
        if (replaced) for (const b of changedBefore) await ballsCollection.replaceOne({ _id: b._id }, b).catch(() => {});
        for (const c of clipOriginals) await clipsCollection.replaceOne({ _id: c._id }, c).catch(() => {});
        if (ownerUid) await syncMatchRecordFromBalls(ownerUid, matchId, { force: true, reason: 'owner insert rollback' }).catch(() => {});
        return { ...result, errors: [err.userFacing ? err.message : 'The ball could not be added everywhere, so nothing was changed. Please try again.'], rolledBack: true };
    }
    if (clipsCollection) invalidateClipsCache(matchId);
    await logAuditAction(actorEmail, 'Owner delivery insert',
        `Match ${matchId} — Innings ${inn}: added ${newBall.over}.${newBall.ballInOver} (${sequenceLabel(newBall)})${moves.length ? `, ${moves.length} later deliveries renumbered` : ''}`,
        { balls: changedBefore, clips: clipOriginals }, { inserted: newBall, balls: changedAfter },
        { matchId, ballId: String(_id) });
    const innAfter = simulated.filter(b => (b.innings || 1) === inn && b.kind !== 'PEN' && b.kind !== 'OUT');
    const innBefore = all.filter(b => (b.innings || 1) === inn && b.kind !== 'PEN' && b.kind !== 'OUT');
    result.event = await announceMatchChange(matchId, {
        id: `ins_${String(_id)}`, kind: 'insert', deliveryId: newBall.ballUid, innings: inn, battingTeam,
        overLabel: `${newBall.over}.${newBall.ballInOver}`, legalChanged: false,
        delta: ballsDelta(innBefore, innAfter), clips: [], ballMeta: clipBallMetaFromBall(newBall)
    });
    return result;
}

async function deleteDelivery(ballId, body, actorEmail, dryRun, requestOwnerUid) {
    if (!ballsCollection || !matchRecordsCollection) return { errors: ['Database not configured'] };
    const { ObjectId } = require('mongodb');
    let _id;
    try { _id = new ObjectId(String(ballId)); } catch { return { errors: ['Invalid delivery id'] }; }
    const target = await ballsCollection.findOne({ _id });
    if (!target) return { errors: ['Delivery not found'] };
    if (target.kind === 'PEN') return { errors: ['This is a penalty award, not a delivery — remove it from the Penalty Runs ledger in the panel.'] };
    const bpo = DELIVERY_BALLS_PER_OVER;
    const matchId = target.matchId;
    const all = await loadMatchSequence(matchId);
    const inn = target.innings || 1;
    const seqBefore = all.filter(b => (b.innings || 1) === inn && b.kind !== 'PEN' && b.kind !== 'OUT');
    const idx = seqBefore.findIndex(b => String(b._id) === String(_id));
    const liveInn = await liveInningsOf(matchId, all);
    if (isLegalDelivery(target) && liveInn === inn) {
        return { errors: ['This innings is still being scored live, so a legal ball can\'t be removed here — use Undo in the panel, or do it after the innings.'] };
    }
    const seqAfter = seqBefore.map(b => ({ ...b }));
    seqAfter.splice(idx, 1);
    const moves = renumberDeliveries(seqAfter, idx, cursorBeforeDelivery(target), bpo);
    const swaps = body && body.restrike && idx > 0 ? restrikeDeliveries(seqAfter, idx - 1, bpo) : [];
    const touched = new Set([...moves.map(m => m.id), ...swaps.map(s => s.id)]);
    const others = all.filter(b => !((b.innings || 1) === inn && b.kind !== 'PEN' && b.kind !== 'OUT'));
    const simulated = others.concat(seqAfter).sort(deliveryOrderCompare);
    const errors = validateCorrectedBalls(simulated, all);
    const ownerUid = target.ownerUid || requestOwnerUid || null;
    const targetClips = clipsCollection ? await findClipsForDelivery(target) : [];
    const result = {
        before: { cards: buildLiveCardsFromBallsArray(all) }, after: { cards: buildLiveCardsFromBallsArray(simulated) },
        errors, deleted: { id: String(_id), label: `${target.over}.${target.ballInOver}`, text: sequenceLabel(target) },
        moved: moves.length, swapped: swaps, clipsUnlinked: targetClips.length,
        sequence: sequencePreview(seqBefore, seqAfter, null, touched)
    };
    if (errors.length || dryRun) return result;

    const changedAfter = seqAfter.filter(b => touched.has(String(b._id)));
    const changedBefore = seqBefore.filter(b => touched.has(String(b._id)));
    const clipOriginals = [];
    let deleted = false, replaced = false;
    try {
        if (ballsArchiveCollection) await ballsArchiveCollection.insertOne({ ...target, _id: undefined, originalBallId: String(_id), archivedAt: Date.now(), archivedBy: actorEmail, reason: 'deleted in Edit Scorecard' });
        await ballsCollection.deleteOne({ _id }); deleted = true;
        if (changedAfter.length) { await ballsCollection.bulkWrite(changedAfter.map(b => ({ replaceOne: { filter: { _id: b._id }, replacement: b } }))); replaced = true; }
        // Which clips belong to which delivery is worked out BEFORE any
        // clip moves, so an older clip found by its position can never be
        // picked up a second time at the position another clip moved to.
        const plan = [];
        for (const b of changedAfter) {
            const old = changedBefore.find(x => String(x._id) === String(b._id));
            plan.push({ ball: b, clips: clipsCollection ? await findClipsForDelivery(old) : [] });
        }
        for (const p of plan) {
            for (const c of p.clips) {
                clipOriginals.push(c);
                await clipsCollection.updateOne({ _id: c._id }, { $set: { ...clipLinkFromBall(p.ball), relinkedAt: Date.now() } });
            }
        }
        // A deleted delivery's clips stay (the video is real) but belong to
        // no delivery any more and leave the Highlights.
        for (const c of targetClips) {
            clipOriginals.push(c);
            await clipsCollection.updateOne({ _id: c._id }, { $set: { deliveryId: null, deliveryDeleted: true, isHighlight: false, highlightPending: false } });
        }
        if (ownerUid) await syncMatchRecordFromBalls(ownerUid, matchId, { force: true, reason: 'owner deleted a delivery' });
    } catch (err) {
        console.log('Delete delivery failed — rolling back:', err.message || err);
        if (deleted) await ballsCollection.insertOne(target).catch(() => {});
        if (replaced) for (const b of changedBefore) await ballsCollection.replaceOne({ _id: b._id }, b).catch(() => {});
        for (const c of clipOriginals) await clipsCollection.replaceOne({ _id: c._id }, c).catch(() => {});
        if (ownerUid) await syncMatchRecordFromBalls(ownerUid, matchId, { force: true, reason: 'owner delete rollback' }).catch(() => {});
        return { ...result, errors: ['The ball could not be removed everywhere, so nothing was changed. Please try again.'], rolledBack: true };
    }
    if (clipsCollection) invalidateClipsCache(matchId);
    await logAuditAction(actorEmail, 'Owner delivery delete',
        `Match ${matchId} — Innings ${inn}: removed ${target.over}.${target.ballInOver} (${sequenceLabel(target)})${moves.length ? `, ${moves.length} later deliveries renumbered` : ''}`,
        { deleted: target, balls: changedBefore, clips: clipOriginals }, { balls: changedAfter },
        { matchId, ballId: String(_id) });
    result.event = await announceMatchChange(matchId, {
        id: `del_${String(_id)}_${Date.now()}`, kind: 'delete', deliveryId: target.ballUid || null, innings: inn,
        battingTeam: target.battingTeam === 'B' ? 'B' : 'A', overLabel: `${target.over}.${target.ballInOver}`, legalChanged: false,
        delta: ballsDelta(seqBefore, seqAfter), clips: [], ballMeta: null
    });
    return result;
}

// Undo of an insert/delete: every row back exactly as it was.
async function undoSequenceChange(entry, actorEmail) {
    const prev = entry.previousValue || {}, nextV = entry.newValue || {};
    const matchId = entry.matchId;
    const all = await loadMatchSequence(matchId);
    if (entry.action === 'Owner delivery insert' && nextV.inserted) await ballsCollection.deleteOne({ _id: nextV.inserted._id });
    if (entry.action === 'Owner delivery delete' && prev.deleted) await ballsCollection.insertOne(prev.deleted).catch(() => {});
    for (const b of (prev.balls || [])) await ballsCollection.replaceOne({ _id: b._id }, b);
    if (clipsCollection) { for (const c of (prev.clips || [])) await clipsCollection.replaceOne({ _id: c._id }, c); invalidateClipsCache(matchId); }
    const sample = (prev.balls || [])[0] || nextV.inserted || prev.deleted || {};
    const ownerUid = sample.ownerUid || null;
    if (ownerUid) await syncMatchRecordFromBalls(ownerUid, matchId, { force: true, reason: 'owner undo of insert/delete' });
    const after = await loadMatchSequence(matchId);
    const inn = sample.innings || 1;
    await announceMatchChange(matchId, {
        id: `undo_${String(entry._id || Date.now())}`, kind: 'undo', deliveryId: null, innings: inn,
        battingTeam: sample.battingTeam === 'B' ? 'B' : 'A', overLabel: '', legalChanged: false,
        delta: ballsDelta(all.filter(b => (b.innings || 1) === inn && b.kind !== 'PEN' && b.kind !== 'OUT'), after.filter(b => (b.innings || 1) === inn && b.kind !== 'PEN' && b.kind !== 'OUT')),
        clips: [], ballMeta: null
    });
    await logAuditAction(actorEmail, entry.action === 'Owner delivery insert' ? 'Undo delivery insert' : 'Undo delivery delete', entry.target, entry.newValue, entry.previousValue, { matchId });
}

adminRouter.get('/cricket/match/:matchId/insert-context', async (req, res) => {
    if (!ballsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    if (await importedScorecardResponse(res, req.params.matchId)) return;
    try {
        const matchId = safeMatchId(req.params.matchId);
        const ctx = await insertContext(matchId, req.query || {});
        if (ctx.error) return res.status(400).json({ success: false, error: ctx.error });
        const [rosters, finished] = await Promise.all([matchRosters(matchId), isMatchFinished(matchId)]);
        res.json({ success: true, matchId, ...ctx, rosters, finished, dismissalTypes: CLIP_EDITOR_DISMISSALS });
    } catch (err) { console.log('Insert context error:', err); res.status(500).json({ success: false, error: 'Could not prepare the new ball' }); }
});
adminRouter.post('/cricket/match/:matchId/insert/preview', async (req, res) => {
    if (await importedScorecardResponse(res, req.params.matchId)) return;
    try {
        const r = await insertDelivery(safeMatchId(req.params.matchId), req.body || {}, req.ownerEmail, true, req.ownerUid);
        if (!r.before) return res.status(400).json({ success: false, error: (r.errors && r.errors[0]) || 'Could not add this ball' });
        res.json({ success: true, ...r });
    } catch (err) { console.log('Insert preview error:', err); res.status(500).json({ success: false, error: 'Could not preview this ball' }); }
});
adminRouter.post('/cricket/match/:matchId/insert', async (req, res) => {
    if (await importedScorecardResponse(res, req.params.matchId)) return;
    try {
        const r = await insertDelivery(safeMatchId(req.params.matchId), req.body || {}, req.ownerEmail, false, req.ownerUid);
        if (!r.before) return res.status(400).json({ success: false, error: (r.errors && r.errors[0]) || 'Could not add this ball' });
        if (r.errors && r.errors.length) return res.status(409).json({ success: false, error: r.errors[0] });
        res.json({ success: true, ...r });
    } catch (err) { console.log('Insert error:', err); res.status(500).json({ success: false, error: 'Could not add this ball' }); }
});
adminRouter.post('/cricket/ball/:ballId/delete/preview', async (req, res) => {
    try {
        const r = await deleteDelivery(req.params.ballId, req.body || {}, req.ownerEmail, true, req.ownerUid);
        if (!r.before) return res.status(400).json({ success: false, error: (r.errors && r.errors[0]) || 'Could not remove this ball' });
        res.json({ success: true, ...r });
    } catch (err) { console.log('Delete preview error:', err); res.status(500).json({ success: false, error: 'Could not preview removing this ball' }); }
});
adminRouter.delete('/cricket/ball/:ballId', async (req, res) => {
    try {
        const r = await deleteDelivery(req.params.ballId, req.body || {}, req.ownerEmail, false, req.ownerUid);
        if (!r.before) return res.status(400).json({ success: false, error: (r.errors && r.errors[0]) || 'Could not remove this ball' });
        if (r.errors && r.errors.length) return res.status(409).json({ success: false, error: r.errors[0] });
        res.json({ success: true, ...r });
    } catch (err) { console.log('Delete error:', err); res.status(500).json({ success: false, error: 'Could not remove this ball' }); }
});

// ================================================================
// 🎯 BOWLER CORRECTION (whole over(s) at once) — Owner-only
//
// Fixes the common operator mistake of scoring an entire over (or several)
// under the wrong bowler. Unlike correctDelivery() above — which edits
// every field of ONE delivery — this only ever touches `bowler` /
// `bowlerKey` / `bowlerPlayerId` on the affected deliveries. Every other
// recorded fact (runs, extras, wicket, striker, non-striker, over, ball)
// is copied across byte-for-byte, so the team score, batting figures and
// match progression can never change from this action.
//
// Because bowling figures (overs/runs/wickets/maidens/economy) are ALWAYS
// derived fresh from ballsCollection by buildLiveCardsFromBallsArray —
// never stored/patched directly — simply flipping bowlerKey on the
// affected balls and re-running the existing recalculation pipeline
// (syncMatchRecordFromBalls) is enough to correctly move overs, runs
// conceded, maidens AND any wicket taken in those overs from the wrong
// bowler to the right one. No separate wicket-transfer or stats-patch
// logic is needed. Tournament scorecards/leaderboards need no extra step
// either — they already read fresh from matchRecordsCollection on every
// request (see computeLeaderboards/points table above), so a correction
// on one match is visible there the moment this function returns.
// ================================================================

// All deliveries in `matchId`/`innings` currently attributed to
// `wrongBowlerKey`, restricted to the requested over numbers — the exact
// set of balls a "Correct Bowler" action should touch. Filtering on the
// WRONG bowler's key (not just over number) means that if an over the
// owner picked was actually already correct, or an over was somehow split
// between two bowler names, this never touches a delivery it wasn't asked
// to move.
function findBallsForBowlerCorrection(allBalls, innings, overs, wrongBowlerKey) {
    const overSet = new Set(overs.map(Number));
    return allBalls.filter(b => (Number(b.innings) || 1) === Number(innings) && overSet.has(Number(b.over)) && b.bowlerKey === wrongBowlerKey);
}

// Runs one full bowler correction across one or more overs: validate →
// simulate → (if clean and not a dry run) write + resync. Returns
// { before, after, errors, affectedCount, wicketsMoved, ... } — the SAME
// function powers both the Preview screen and the real Save, exactly like
// correctDelivery() above.
async function correctBowlerForOvers(matchId, actorEmail, input, dryRun, requestOwnerUid) {
    if (!ballsCollection || !matchRecordsCollection) return { errors: ['Database not configured'] };
    const innings = Number(input.innings) || 1;
    const overs = Array.isArray(input.overs) ? [...new Set(input.overs.map(Number).filter(n => Number.isFinite(n)))] : [];
    const wrongBowlerName = personName(input.wrongBowler);
    const correctBowlerName = personName(input.correctBowler);
    if (!overs.length) return { errors: ['Select at least one over to correct'] };
    if (!wrongBowlerName) return { errors: ['Select the wrong bowler'] };
    if (!correctBowlerName) return { errors: ['Select the correct bowler'] };
    if (playerKey(wrongBowlerName) === playerKey(correctBowlerName)) return { errors: ['Correct bowler is the same as the wrong bowler'] };

    const allBalls = await ballsCollection.find({ matchId }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();
    if (!allBalls.length) return { errors: ['No ball-by-ball log found for this match'] };

    const wrongBowlerKey = playerKey(wrongBowlerName);
    const targets = findBallsForBowlerCorrection(allBalls, innings, overs, wrongBowlerKey);
    if (!targets.length) return { errors: [`No deliveries found for ${wrongBowlerName} in the selected over(s) of innings ${innings}`] };

    // 🩹 Same fix as correctDelivery() above — don't rely solely on the
    // ball docs' own (possibly unstamped) ownerUid; fall back to the
    // authenticated requester's uid so the resync below never silently
    // no-ops on an older match.
    const ownerUid = targets[0].ownerUid || requestOwnerUid || null;
    const correctBowlerKey = playerKey(correctBowlerName);
    const correctBowlerPlayerId = ownerUid ? await resolvePlayerId(ownerUid, correctBowlerName) : null;
    const targetIds = new Set(targets.map(b => String(b._id)));

    const correctedById = new Map();
    targets.forEach(b => {
        correctedById.set(String(b._id), {
            ...b,
            bowler: correctBowlerName,
            bowlerKey: correctBowlerKey,
            bowlerPlayerId: correctBowlerPlayerId,
            // keeps the ORIGINAL id traceable across repeat corrections, same
            // convention correctDelivery() uses
            correctionOf: b.correctionOf || b._id,
            correctedAt: Date.now(), correctedBy: actorEmail || null
        });
    });

    const simulated = allBalls.map(b => targetIds.has(String(b._id)) ? correctedById.get(String(b._id)) : b);
    // Structural safety net (identical check correctDelivery() runs) — a
    // pure bowler swap should never actually trip this, but never skip it.
    const errors = validateCorrectedBalls(simulated, allBalls);
    const before = buildLiveCardsFromBallsArray(allBalls);
    const after = buildLiveCardsFromBallsArray(simulated);
    const wicketsMoved = targets.filter(b => !!b.dismissal).length;

    const result = {
        before: { cards: before, balls: targets },
        after: { cards: after, balls: targets.map(b => correctedById.get(String(b._id))) },
        affectedBalls: targets.map(b => ({ innings: b.innings || 1, over: b.over, ballInOver: b.ballInOver })),
        affectedCount: targets.length,
        wicketsMoved,
        wrongBowler: wrongBowlerName, correctBowler: correctBowlerName, innings, overs,
        errors
    };
    if (errors.length || dryRun) return result;

    // One write per affected delivery, same replaceOne pattern the single-
    // ball correction engine already uses — but batched into one bulk
    // round-trip so the whole over-range correction lands as close to
    // atomically as this driver allows (spec §13: "treat as one atomic
    // action"). If Mongo fails partway, re-running the SAME correction is
    // still safe: it just re-finds whichever of these balls are STILL
    // under the wrong bowler and fixes only those.
    const bulkOps = targets.map(b => ({ replaceOne: { filter: { _id: b._id }, replacement: correctedById.get(String(b._id)) } }));
    await ballsCollection.bulkWrite(bulkOps);

    if (ownerUid) await syncMatchRecordFromBalls(ownerUid, matchId, { force: true, reason: 'owner correction' });
    // 📣 The scoring panel applies the same correction to its own deliveries
    // and figures (applyRemoteBowlerReassign) — otherwise its next save
    // would carry the old bowler straight back.
    try {
        cricketRoomOut(`room-${matchId}`).emit('cricketBowlerReassigned', {
            id: `bwl_${Date.now()}`, matchId, innings, overs,
            fromBowler: wrongBowlerName, toBowler: correctBowlerName, toBowlerId: null,
            deliveryIds: targets.map(b => b.ballUid).filter(Boolean), source: 'scorecard'
        });
    } catch (e) { /* the record itself is already corrected */ }

    // Clips keep their identity (same Cloudflare video/clip id, same
    // match/over/ball) and simply follow onto the corrected bowler — never
    // deleted, re-uploaded or duplicated (spec §10).
    if (clipsCollection) {
        clipsCollection.updateMany(
            { matchId, innings, over: { $in: overs }, bowlerKey: wrongBowlerKey },
            { $set: { bowlerName: correctBowlerName, bowlerKey: correctBowlerKey } }
        ).catch(err => console.log('Clip resync after bowler correction error:', err));
    }

    return result;
}

// Dry-run preview — shows the owner exactly what Confirm Bowler Correction
// will change (bowling figures before/after for both bowlers, how many
// deliveries and wickets move) without writing anything.
adminRouter.post('/cricket/match/:matchId/correct-bowler/preview', async (req, res) => {
    try {
        const matchId = safeMatchId(req.params.matchId);
        const result = await correctBowlerForOvers(matchId, req.ownerEmail, req.body || {}, true, req.ownerUid);
        if (result.errors && result.errors.length && !result.affectedCount) return res.status(400).json({ success: false, error: result.errors[0] });
        res.json({ success: true, ...result });
    } catch (err) {
        console.log('Bowler correction preview error:', err);
        res.status(500).json({ success: false, error: 'Could not preview bowler correction' });
    }
});

// Save & Recalculate — the real write, logged as ONE atomic audit entry
// covering every affected delivery so "Undo last change" can restore all
// of them together (see the 'Owner bowler correction' branch of undo-last
// below).
adminRouter.put('/cricket/match/:matchId/correct-bowler', async (req, res) => {
    try {
        const matchId = safeMatchId(req.params.matchId);
        const result = await correctBowlerForOvers(matchId, req.ownerEmail, req.body || {}, false, req.ownerUid);
        if (result.errors && result.errors.length) return res.status(400).json({ success: false, error: result.errors[0] });
        await logAuditAction(
            req.ownerEmail, 'Owner bowler correction',
            `Match ${matchId} — Innings ${result.innings} Over(s) ${result.overs.join(', ')}: ${result.wrongBowler} → ${result.correctBowler}`,
            { balls: result.before.balls, wrongBowler: result.wrongBowler, correctBowler: result.correctBowler, innings: result.innings, overs: result.overs },
            { balls: result.after.balls },
            { matchId, ballIds: result.before.balls.map(b => String(b._id)) }
        );
        res.json({ success: true, ...result });
    } catch (err) {
        console.log('Bowler correction save error:', err);
        res.status(500).json({ success: false, error: 'Could not save bowler correction' });
    }
});

// ================================================================
// 🎯 BATSMAN CORRECTION (specific deliveries) — Owner-only
//
// Fixes the operator picking the wrong "new batsman" after a wicket, even
// many overs after the fact. Same philosophy as correctBowlerForOvers()
// above — edit the underlying ballsCollection deliveries, then let the
// existing recalculation pipeline (buildLiveCardsFromBallsArray /
// syncMatchRecordFromBalls) re-derive every batting/team stat from that —
// but selected by exact delivery (a batsman's misattributed spell isn't
// over-aligned the way a bowler's is), and with a MODE choice:
//
//   'transfer' (Keep Same Score) — only strikerKey/striker/strikerPlayerId
//   change. Runs/kind stay exactly as recorded, so the team total and
//   wicket count are structurally unchanged (they never depended on WHO
//   the striker was), and X simply inherits Y's runs/balls/4s/6s on these
//   deliveries.
//
//   'reset' (Reset Score) — same striker swap, but the BAT-credited portion
//   of runs field on these deliveries is zeroed out first (a same
//   Wide/No-ball/Bye/Leg-bye penalty, if any, is never touched — it was
//   never the batsman's runs to begin with), so X starts these deliveries
//   at 0 runs/0 balls-scored instead of inheriting Y's total. The
//   dismissal itself (if one of these deliveries is the wicket ball) is
//   never touched in either mode — no wicket is created, moved or removed.
// ================================================================

// A ball's bat-credited runs, zeroed for 'reset' mode — leaves Wd/Nb/B/LB
// completely untouched (those runs were never this batsman's to begin
// with) and preserves an existing dismissal exactly as recorded.
function zeroBatRunsForReset(kind, runs) {
    if (/^[0-6]$/.test(kind)) return { kind: '0', runs: 0 };       // plain off-the-bat delivery
    if (kind === 'W') return { kind: 'W', runs: 0 };                // keep the wicket, wipe any completed run-out runs
    return { kind, runs };                                          // Wd / Nb / B / LB — nothing to reset
}

function findBallsForBatsmanCorrection(allBalls, innings, ballIds, wrongBatsmanKey) {
    const idSet = new Set(ballIds.map(String));
    return allBalls.filter(b => (Number(b.innings) || 1) === Number(innings) && idSet.has(String(b._id)) && b.strikerKey === wrongBatsmanKey);
}

async function correctBatsmanForDeliveries(matchId, actorEmail, input, dryRun, requestOwnerUid) {
    if (!ballsCollection || !matchRecordsCollection) return { errors: ['Database not configured'] };
    const innings = Number(input.innings) || 1;
    const ballIds = Array.isArray(input.ballIds) ? input.ballIds.map(String) : [];
    const mode = input.mode === 'reset' ? 'reset' : 'transfer';
    const wrongBatsmanName = personName(input.wrongBatsman);
    const correctBatsmanName = personName(input.correctBatsman);
    if (!ballIds.length) return { errors: ['Select at least one affected delivery'] };
    if (!wrongBatsmanName) return { errors: ['Select the wrongly selected batsman'] };
    if (!correctBatsmanName) return { errors: ['Select the correct batsman'] };
    if (playerKey(wrongBatsmanName) === playerKey(correctBatsmanName)) return { errors: ['Correct batsman is the same as the wrongly selected batsman'] };

    const allBalls = await ballsCollection.find({ matchId }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();
    if (!allBalls.length) return { errors: ['No ball-by-ball log found for this match'] };

    const wrongKey = playerKey(wrongBatsmanName);
    const targets = findBallsForBatsmanCorrection(allBalls, innings, ballIds, wrongKey);
    if (!targets.length) return { errors: [`No deliveries found for ${wrongBatsmanName} in the selected deliveries of innings ${innings}`] };

    // 🩹 Same fix as correctDelivery()/correctBowlerForOvers() above.
    const ownerUid = targets[0].ownerUid || requestOwnerUid || null;
    const correctKey = playerKey(correctBatsmanName);
    const correctPlayerId = ownerUid ? await resolvePlayerId(ownerUid, correctBatsmanName) : null;
    const targetIds = new Set(targets.map(b => String(b._id)));

    const correctedById = new Map();
    targets.forEach(b => {
        const { kind, runs } = mode === 'reset' ? zeroBatRunsForReset(b.kind, b.runs) : { kind: b.kind, runs: b.runs };
        correctedById.set(String(b._id), {
            ...b, kind, runs,
            striker: correctBatsmanName, strikerKey: correctKey, strikerPlayerId: correctPlayerId,
            correctionOf: b.correctionOf || b._id,
            correctedAt: Date.now(), correctedBy: actorEmail || null
        });
    });

    const simulated = allBalls.map(b => targetIds.has(String(b._id)) ? correctedById.get(String(b._id)) : b);
    const errors = validateCorrectedBalls(simulated, allBalls);
    const before = buildLiveCardsFromBallsArray(allBalls);
    const after = buildLiveCardsFromBallsArray(simulated);

    // Advisory strike-rotation check, same pattern correctDelivery() uses —
    // a Reset Score correction changes runs actually run, which can shift
    // who should be on strike for later balls in this innings.
    const beforeInnings = allBalls.filter(b => (b.innings || 1) === innings);
    const afterInnings = simulated.filter(b => (b.innings || 1) === innings);
    const issuesBefore = new Set(findStrikeInconsistencies(beforeInnings).map(strikeIssueKey));
    const strikeReviewNeeded = findStrikeInconsistencies(afterInnings).filter(i => !issuesBefore.has(strikeIssueKey(i)));

    const result = {
        before: { cards: before, balls: targets },
        after: { cards: after, balls: targets.map(b => correctedById.get(String(b._id))) },
        affectedCount: targets.length,
        mode, wrongBatsman: wrongBatsmanName, correctBatsman: correctBatsmanName, innings,
        strikeReviewNeeded, errors
    };
    if (errors.length || dryRun) return result;

    const bulkOps = targets.map(b => ({ replaceOne: { filter: { _id: b._id }, replacement: correctedById.get(String(b._id)) } }));
    await ballsCollection.bulkWrite(bulkOps);

    if (ownerUid) await syncMatchRecordFromBalls(ownerUid, matchId, { force: true, reason: 'owner correction' });

    // Clips keep their identity (same Cloudflare video/clip id) and follow
    // onto the corrected batsman — never deleted, re-uploaded or duplicated.
    if (clipsCollection && targets.length) {
        clipsCollection.updateMany(
            { matchId, innings, strikerKey: wrongKey, $or: targets.map(b => ({ over: b.over, ballInOver: b.ballInOver })) },
            { $set: { strikerName: correctBatsmanName, strikerKey: correctKey } }
        ).catch(err => console.log('Clip resync after batsman correction error:', err));
    }

    return result;
}

// Dry-run preview — mirrors the bowler-correction preview above.
adminRouter.post('/cricket/match/:matchId/correct-batsman/preview', async (req, res) => {
    try {
        const matchId = safeMatchId(req.params.matchId);
        const result = await correctBatsmanForDeliveries(matchId, req.ownerEmail, req.body || {}, true, req.ownerUid);
        if (result.errors && result.errors.length && !result.affectedCount) return res.status(400).json({ success: false, error: result.errors[0] });
        res.json({ success: true, ...result });
    } catch (err) {
        console.log('Batsman correction preview error:', err);
        res.status(500).json({ success: false, error: 'Could not preview batsman correction' });
    }
});

// Save & Recalculate — logged as ONE atomic audit entry covering every
// affected delivery, same as the bowler correction, so "Undo last change"
// can restore all of them together.
adminRouter.put('/cricket/match/:matchId/correct-batsman', async (req, res) => {
    try {
        const matchId = safeMatchId(req.params.matchId);
        const result = await correctBatsmanForDeliveries(matchId, req.ownerEmail, req.body || {}, false, req.ownerUid);
        if (result.errors && result.errors.length) return res.status(400).json({ success: false, error: result.errors[0] });
        await logAuditAction(
            req.ownerEmail, 'Owner batsman correction',
            `Match ${matchId} — Innings ${result.innings} (${result.mode === 'reset' ? 'Reset Score' : 'Keep Same Score'}): ${result.wrongBatsman} → ${result.correctBatsman}`,
            { balls: result.before.balls, wrongBatsman: result.wrongBatsman, correctBatsman: result.correctBatsman, innings: result.innings, mode: result.mode },
            { balls: result.after.balls },
            { matchId, ballIds: result.before.balls.map(b => String(b._id)) }
        );
        res.json({ success: true, ...result });
    } catch (err) {
        console.log('Batsman correction save error:', err);
        res.status(500).json({ success: false, error: 'Could not save batsman correction' });
    }
});

// ================================================================
// 🔀 MERGE PLAYERS (duplicate spelling) — Owner-only
//
// Fixes the common data-entry mistake of the same real player being
// scored twice under slightly different spellings (e.g. "Rahul Sharma"
// vs "Rahul Sharmma"), which silently fragments their identity across
// EVERY system that keys off a player name:
//   - the MATCH scorecard — buildLiveCardsFromBallsArray (see above)
//     groups strictly by the RAW strikerKey/bowlerKey stored on each
//     ball, so two spellings show as two separate rows in the SAME
//     match's batting/bowling card;
//   - TOURNAMENT leaderboards/points — computeLeaderboards reads the
//     persisted battingCard/bowlingCard off matchRecordsCollection,
//     which is itself just a cache of buildLiveCardsFromBallsArray's
//     output, so it inherits the exact same fragmentation;
//   - CLIPS (clipsCollection) — keyed the same way for "clips by
//     player" (Player Highlights / Sixes / Fours / Wickets / Team &
//     Tournament Highlights all filter on *Key fields);
//   - the lightweight nameKeys registry (playersCollection) used only
//     to auto-resolve a name to a playerId the NEXT time it's typed.
//
// The pre-existing POST /api/players/:playerId/merge below only ever
// touched that last item (folded alias strings together for FUTURE
// resolution) — it never rewrote anything already stored, so it could
// never satisfy "combine existing figures without double-counting" or
// "clips must move to the corrected player". This merge instead follows
// the exact same philosophy as correctBowlerForOvers/
// correctBatsmanForDeliveries above: edit the underlying ballsCollection
// rows (every player-linked slot on them, everywhere they appear across
// EVERY match this account has ever scored — not just one match), then
// let the existing recalculation pipeline (buildLiveCardsFromBallsArray
// via syncMatchRecordFromBalls) re-derive every batting/bowling/team
// figure from that. Scoring/validation logic is never duplicated here,
// so a merge can never change what actually happened in a match — only
// WHO it's attributed to.
// ================================================================

// Every ball, across every match this owner has ever scored, where the
// duplicate player appears in ANY player-linked slot — striker,
// non-striker, bowler, or fielder-on-a-dismissal. A single ball can have
// the duplicate in more than one slot at once (e.g. run out by a fielder
// who is also today's non-striker), so each matching field on a ball is
// corrected independently rather than the ball being "owned" by one role.
async function findBallsForPlayerMerge(ownerUid, wrongKey) {
    if (!ballsCollection || !ownerUid || !wrongKey) return [];
    return ballsCollection.find({
        // 🩹 This platform has exactly one account (single hardcoded
        // OWNER_EMAIL — see requireOwner), so a ball with NO ownerUid
        // stamped (logged before that field existed) still belongs to
        // this same owner, not to nobody. Matching only { ownerUid } would
        // silently skip an older match's deliveries here even though the
        // account-level guard above (mergePlayersDeep) already confirmed
        // who's asking.
        $and: [
            { $or: [{ ownerUid }, { ownerUid: null }, { ownerUid: { $exists: false } }] },
            { $or: [{ strikerKey: wrongKey }, { nonStrikerKey: wrongKey }, { bowlerKey: wrongKey }, { dismissalFielderKey: wrongKey }, { dismissedPlayerKey: wrongKey }] }
        ]
    }).sort({ matchId: 1, innings: 1, over: 1, ballInOver: 1 }).toArray();
}

// Rewrites a single ball's player-linked fields wherever the duplicate
// appears on it. Every OTHER fact recorded on the ball — runs, extras,
// kind, dismissal type, over/ball numbers, score snapshot — is copied
// across byte-for-byte, so no scoring outcome can ever change from a
// merge (spec: "Preserve all existing scoring... functionality").
function mergedBallDoc(b, wrongKey, correctName, correctKey, correctPlayerId) {
    const out = { ...b };
    if (b.strikerKey === wrongKey) { out.striker = correctName; out.strikerKey = correctKey; out.strikerPlayerId = correctPlayerId; }
    if (b.nonStrikerKey === wrongKey) { out.nonStriker = correctName; out.nonStrikerKey = correctKey; out.nonStrikerPlayerId = correctPlayerId; }
    if (b.bowlerKey === wrongKey) { out.bowler = correctName; out.bowlerKey = correctKey; out.bowlerPlayerId = correctPlayerId; }
    if (b.dismissalFielderKey === wrongKey) {
        out.dismissalFielderKey = correctKey;
        out.dismissalFielderPlayerId = correctPlayerId;
        out.dismissal = b.dismissal ? { ...b.dismissal, fielder: correctName } : b.dismissal;
    }
    // The batter given out on this delivery (see logBall's dismissal.batter).
    if (b.dismissedPlayerKey === wrongKey) {
        out.dismissedPlayerKey = correctKey;
        out.dismissedPlayerId = correctPlayerId;
        out.dismissal = { ...(out.dismissal || b.dismissal || {}), batter: correctName };
    }
    // Provenance only (mirrors the correctionOf convention above) — never
    // read by any scoring/validation path, purely for debugging.
    out.mergedFromKey = wrongKey;
    out.mergedAt = Date.now();
    return out;
}

// Resolves the ownerUid for the Merge Players flow. resolveOwnerUidForMatch
// only ever checks matchRecordsCollection's own `ownerUid` field for this
// exact matchId — but the scorecard page (and every correction panel on
// it) actually works off the LIVE ROOM id, which is what ballsCollection
// is keyed by, and which can differ from the permanent matchId a finished
// match is archived under in matchRecordsCollection (see score-match.html's
// roomId-vs-matchId comment). correctBowlerForOvers/correctBatsmanForDeliveries
// above sidestep this entirely by reading ownerUid straight off whichever
// ball docs they already found; merge needs an ownerUid UP FRONT (before it
// can search across every match for that owner), so it does the same
// ballsCollection lookup explicitly, falling back to it whenever the faster
// matchRecordsCollection check comes up empty.
async function resolveOwnerUidForMerge(matchId) {
    if (!matchId) return null;
    const direct = await resolveOwnerUidForMatch(matchId);
    if (direct) return direct;
    if (!ballsCollection) return null;
    try {
        const ball = await ballsCollection.findOne({ matchId }, { projection: { ownerUid: 1 } });
        return (ball && ball.ownerUid) || null;
    } catch (err) {
        console.log('resolveOwnerUidForMerge error:', err);
        return null;
    }
}

// Runs one full player merge: validate → simulate/find → (if clean and
// not a dry run) write + resync. Returns { matches, affectedCount,
// clipCount, before, after, errors } — the SAME function powers both the
// confirmation preview and the real Confirm, exactly like the bowler and
// batsman correction engines above.
// selectedMatchIds (optional): array of matchIds. When given, ONLY deliveries
// and clips belonging to those matches move to the correct player — every
// other match keeps the duplicate name untouched. null/undefined = all
// matches (legacy behaviour). An empty array is rejected.
async function mergePlayersDeep(ownerUid, actorEmail, wrongPlayerName, correctPlayerName, dryRun, selectedMatchIds) {
    if (!ballsCollection || !matchRecordsCollection) return { errors: ['Database not configured'] };
    if (!ownerUid) return { errors: ['Could not determine which account this match belongs to'] };
    const wrongName = personName(wrongPlayerName);
    const correctName = personName(correctPlayerName);
    if (!wrongName) return { errors: ['Select the duplicate player'] };
    if (!correctName) return { errors: ['Select the correct player'] };
    const wrongKey = playerKey(wrongName);
    const correctKey = playerKey(correctName);
    // 🛡️ Prevent accidental merging of unrelated players / merging a
    // player into itself — the two most likely ways a mis-click here
    // could corrupt data that a merge can never undo just by re-merging.
    if (wrongKey === correctKey) return { errors: ['Correct player is the same as the duplicate player'] };

    const allTargets = await findBallsForPlayerMerge(ownerUid, wrongKey);
    if (!allTargets.length) return { errors: [`No deliveries found for "${wrongName}" in this account`] };
    const allMatchIds = [...new Set(allTargets.map(b => String(b.matchId)))];

    // Per-match selection: narrow the deliveries to the chosen matches only.
    let selectedSet = null;
    if (Array.isArray(selectedMatchIds)) {
        selectedSet = new Set(selectedMatchIds.map(String));
        if (!selectedSet.size) return { errors: ['Select at least one match to merge'] };
    }
    const targets = selectedSet ? allTargets.filter(b => selectedSet.has(String(b.matchId))) : allTargets;
    if (!targets.length) return { errors: [`No deliveries found for "${wrongName}" in the selected matches`] };
    // True when some matches keep the duplicate name — in that case the
    // player-profile alias fold below is skipped (the duplicate spelling is
    // still in use elsewhere, so it must keep resolving to its own profile).
    const partial = !!selectedSet && allMatchIds.some(m => !selectedSet.has(m));

    const correctPlayerId = await resolvePlayerId(ownerUid, correctName);
    const correctedById = new Map();
    targets.forEach(b => correctedById.set(String(b._id), mergedBallDoc(b, wrongKey, correctName, correctKey, correctPlayerId)));

    // Per-match breakdown for the confirmation screen — how many
    // deliveries, and in which role(s), move per affected match. This is
    // also exactly what a dry-run "preview" needs, so preview and confirm
    // share this same simulate-first pass.
    const byMatch = new Map();
    targets.forEach(b => {
        const m = byMatch.get(b.matchId) || { matchId: b.matchId, deliveries: 0, asBatsman: 0, asBowler: 0, asFielder: 0 };
        m.deliveries++;
        if (b.strikerKey === wrongKey || b.nonStrikerKey === wrongKey) m.asBatsman++;
        if (b.bowlerKey === wrongKey) m.asBowler++;
        if (b.dismissalFielderKey === wrongKey) m.asFielder++;
        byMatch.set(b.matchId, m);
    });
    const matchIds = [...byMatch.keys()];

    // Same null-safe ownerUid matching as findBallsForPlayerMerge above —
    // an older clip logged before ownerUid was stamped on clip docs still
    // belongs to this one account.
    const ownerUidClause = { $or: [{ ownerUid }, { ownerUid: null }, { ownerUid: { $exists: false } }] };
    // Clip matchId may be stored raw or sanitised — accept both spellings.
    const clipMatchVariants = selectedSet ? [...new Set([...selectedSet, ...[...selectedSet].map(safeMatchId)])] : null;
    const matchClause = clipMatchVariants ? [{ matchId: { $in: clipMatchVariants } }] : [];
    const wrongInClip = { $or: [{ strikerKey: wrongKey }, { nonStrikerKey: wrongKey }, { bowlerKey: wrongKey }, { fielderKey: wrongKey }, { dismissedPlayerKey: wrongKey }] };
    const clipFilter = { $and: [ownerUidClause, wrongInClip, ...matchClause] };
    const clipCount = clipsCollection ? await clipsCollection.countDocuments(clipFilter) : 0;
    // Per-match clip counts (over ALL of this player's clips) so the
    // confirmation screen can show/recalculate clips per checked match.
    const clipsPerMatch = new Map();
    if (clipsCollection) {
        try {
            const rows = await clipsCollection.aggregate([
                { $match: { $and: [ownerUidClause, wrongInClip] } },
                { $group: { _id: '$matchId', n: { $sum: 1 } } }
            ]).toArray();
            rows.forEach(r => clipsPerMatch.set(String(r._id), r.n));
        } catch (err) { console.log('Per-match clip count error:', err); }
    }
    byMatch.forEach(m => { m.clips = clipsPerMatch.get(String(m.matchId)) || clipsPerMatch.get(safeMatchId(m.matchId)) || 0; });

    const result = {
        wrongPlayer: wrongName, correctPlayer: correctName,
        matches: [...byMatch.values()],
        affectedCount: targets.length,
        clipCount,
        partial,
        totalMatchCount: allMatchIds.length,
        errors: []
    };
    if (dryRun) return result;

    const bulkOps = targets.map(b => ({ replaceOne: { filter: { _id: b._id }, replacement: correctedById.get(String(b._id)) } }));
    await ballsCollection.bulkWrite(bulkOps);

    // Re-derive every affected match's cards. This is what actually fixes
    // the Match Scorecard — and since the tournament scorecard/leaderboard
    // read fresh off matchRecordsCollection on every request (see
    // computeLeaderboards above), it is ALSO what fixes those, with no
    // separate tournament-side merge logic needed.
    const syncResults = await Promise.all(matchIds.map(mid => syncMatchRecordFromBalls(ownerUid, mid, { force: true, reason: 'player merge' })));
    const syncFailed = matchIds.filter((mid, i) => !(syncResults[i] && syncResults[i].synced));

    // Clips keep their identity (same Cloudflare clip, event/ball id, video
    // URL) and simply follow onto the corrected player — never deleted,
    // re-uploaded or duplicated (spec §CLIPS). Snapshotted BEFORE the write
    // so "Undo" (below) can put every one of them back exactly.
    let clipsBefore = [];
    if (clipsCollection) {
        clipsBefore = await clipsCollection.find(clipFilter).toArray();
        await Promise.all([
            clipsCollection.updateMany({ $and: [ownerUidClause, { strikerKey: wrongKey }, ...matchClause] }, { $set: { strikerName: correctName, strikerKey: correctKey, strikerPlayerId: correctPlayerId } }),
            clipsCollection.updateMany({ $and: [ownerUidClause, { nonStrikerKey: wrongKey }, ...matchClause] }, { $set: { nonStrikerName: correctName, nonStrikerKey: correctKey, nonStrikerPlayerId: correctPlayerId } }),
            clipsCollection.updateMany({ $and: [ownerUidClause, { bowlerKey: wrongKey }, ...matchClause] }, { $set: { bowlerName: correctName, bowlerKey: correctKey, bowlerPlayerId: correctPlayerId } }),
            clipsCollection.updateMany({ $and: [ownerUidClause, { fielderKey: wrongKey }, ...matchClause] }, { $set: { fielderName: correctName, fielderKey: correctKey, fielderPlayerId: correctPlayerId } }),
            clipsCollection.updateMany({ $and: [ownerUidClause, { dismissedPlayerKey: wrongKey }, ...matchClause] }, { $set: { dismissedPlayerName: correctName, dismissedPlayerKey: correctKey, dismissedPlayerId: correctPlayerId } })
        ]).catch(err => console.log('Clip resync after player merge error:', err));
        matchIds.forEach(mid => invalidateClipsCache(mid));
    }

    // Fold the duplicate's nameKeys into the correct player's profile (same
    // logic the pre-existing lightweight merge used) so a scorer typing
    // "Rahul Sharmma" again on some future match auto-resolves straight to
    // the corrected identity instead of recreating the duplicate. The
    // duplicate playersCollection doc is kept — never deleted, for audit /
    // undo — but its nameKeys are cleared so it can never match anything
    // new. Both docs are snapshotted BEFORE the change for Undo.
    let playersBefore = null;
    if (playersCollection && !partial) {
        try {
            const [into, from] = await Promise.all([
                playersCollection.findOne({ ownerUid, nameKeys: correctKey }),
                playersCollection.findOne({ ownerUid, nameKeys: wrongKey })
            ]);
            if (into && from && into.playerId !== from.playerId) {
                playersBefore = { into, from };
                const mergedKeys = [...new Set([...(into.nameKeys || []), ...(from.nameKeys || [])])];
                await playersCollection.updateOne({ _id: from._id }, { $set: { nameKeys: [], mergedInto: into.playerId, updatedAt: Date.now() } });
                await playersCollection.updateOne({ _id: into._id }, { $set: { nameKeys: mergedKeys, updatedAt: Date.now() } });
                repointPlayerIdCache(from.playerId, into.playerId);
            }
        } catch (err) { console.log('Player-profile fold after merge error:', err); }
    }

    result.syncFailed = syncFailed;
    result.before = { balls: targets, clips: clipsBefore, players: playersBefore };
    result.after = { balls: targets.map(b => correctedById.get(String(b._id))) };
    return result;
}

// Dry-run preview — shows the owner exactly what Confirm Merge will
// change (Duplicate Player / Correct Player, how many deliveries and
// clips move, broken down per match) without writing anything. Mirrors
// the bowler/batsman correction preview pattern above, and doubles as
// the spec's required "before merging, show ... require confirmation"
// safety screen.
adminRouter.post('/cricket/players/merge/preview', async (req, res) => {
    try {
        const { matchId, wrongPlayer, correctPlayer } = req.body || {};
        // 🩹 FIX: was deriving ownerUid from the match (matchRecordsCollection,
        // then ballsCollection) — but requireOwner (adminRouter.use above)
        // already verified who's making this request and put their uid right
        // on req.ownerUid. Since this whole admin surface is single-owner
        // (one hardcoded OWNER_EMAIL), that IS the account merge should
        // operate on — no per-match lookup needed, and no chance of it
        // coming back empty for an older match whose balls predate ownerUid
        // being stamped on every delivery. Falls back to the old match-based
        // resolution only in the unexpected case req.ownerUid is missing.
        const ownerUid = req.ownerUid || (matchId ? await resolveOwnerUidForMerge(safeMatchId(matchId)) : null);
        const result = await mergePlayersDeep(ownerUid, req.ownerEmail, wrongPlayer, correctPlayer, true);
        if (result.errors && result.errors.length) return res.status(400).json({ success: false, error: result.errors[0] });
        res.json({ success: true, ...result });
    } catch (err) {
        console.log('Player merge preview error:', err);
        res.status(500).json({ success: false, error: 'Could not preview player merge' });
    }
});

// Confirm — the real write, logged as ONE atomic audit entry covering
// every affected delivery/clip/profile across every match it touched, so
// "Undo last merge" can restore all of them together.
adminRouter.put('/cricket/players/merge', async (req, res) => {
    try {
        const { matchId, matchIds, wrongPlayer, correctPlayer } = req.body || {};
        // 🩹 Same fix as the preview route above — prefer the authenticated
        // owner's own uid over deriving one from the match.
        const ownerUid = req.ownerUid || (matchId ? await resolveOwnerUidForMerge(safeMatchId(matchId)) : null);
        // matchIds = the matches the owner ticked on the confirmation screen.
        // Only those matches' deliveries/clips move (see mergePlayersDeep).
        const result = await mergePlayersDeep(ownerUid, req.ownerEmail, wrongPlayer, correctPlayer, false, Array.isArray(matchIds) ? matchIds : null);
        if (result.errors && result.errors.length) return res.status(400).json({ success: false, error: result.errors[0] });
        const mergedMatchIds = result.matches.map(m => m.matchId);
        await logAuditAction(
            req.ownerEmail, 'Owner player merge',
            `${result.wrongPlayer} → ${result.correctPlayer} (${result.affectedCount} deliveries, ${result.clipCount} clips, across ${mergedMatchIds.length} match${mergedMatchIds.length === 1 ? '' : 'es'}${result.partial ? ' — selected matches only' : ''})`,
            { ownerUid, balls: result.before.balls, clips: result.before.clips, players: result.before.players, wrongPlayer: result.wrongPlayer, correctPlayer: result.correctPlayer, matchIds: mergedMatchIds },
            { balls: result.after.balls },
            { matchIds: mergedMatchIds, ballIds: result.before.balls.map(b => String(b._id)) }
        );
        res.json({ success: true, ...result });
    } catch (err) {
        console.log('Player merge save error:', err);
        res.status(500).json({ success: false, error: 'Could not merge players' });
    }
});

// Undo the most recent player merge — restores every affected delivery,
// clip and player-profile doc to its exact pre-merge state (snapshotted
// in the audit entry above), then re-runs the same recalculation pipeline
// a normal merge uses across every match the merge touched. Cross-match
// by nature, so this is a dedicated endpoint rather than reusing the
// (single-match) "Undo last change" — merging two players and correcting
// one delivery are different enough actions that conflating their undo
// history would be confusing for the owner to reason about.
adminRouter.post('/cricket/players/merge/undo', async (req, res) => {
    if (!auditLogsCollection || !ballsCollection || !matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const lastEntry = await auditLogsCollection.find({ action: 'Owner player merge' }).sort({ timestamp: -1 }).limit(1).next();
        if (!lastEntry || !lastEntry.previousValue) return res.status(404).json({ success: false, error: 'No player merge found to undo' });
        const prev = lastEntry.previousValue;
        const restoredBalls = prev.balls;
        if (!restoredBalls || !restoredBalls.length) return res.status(404).json({ success: false, error: 'Nothing to restore for that merge' });

        const bulkOps = restoredBalls.map(b => ({ replaceOne: { filter: { _id: b._id }, replacement: b } }));
        await ballsCollection.bulkWrite(bulkOps);

        const ownerUid = prev.ownerUid || restoredBalls[0].ownerUid;
        const matchIds = prev.matchIds || [...new Set(restoredBalls.map(b => b.matchId))];
        if (ownerUid) await Promise.all(matchIds.map(mid => syncMatchRecordFromBalls(ownerUid, mid, { force: true, reason: 'player merge undo' })));

        // Clips: put back the EXACT pre-merge docs we snapshotted, rather
        // than trying to reverse-derive them from field values — the
        // safest way to guarantee no clip is left half-restored.
        if (clipsCollection && prev.clips && prev.clips.length) {
            const clipOps = prev.clips.map(c => ({ replaceOne: { filter: { _id: c._id }, replacement: c } }));
            await clipsCollection.bulkWrite(clipOps).catch(err => console.log('Clip restore after merge-undo error:', err));
            matchIds.forEach(mid => invalidateClipsCache(mid));
        }

        // Player profiles: restore the duplicate's original nameKeys/
        // mergedInto and the correct player's original nameKeys list.
        if (playersCollection && prev.players && prev.players.into && prev.players.from) {
            await Promise.all([
                playersCollection.replaceOne({ _id: prev.players.into._id }, prev.players.into),
                playersCollection.replaceOne({ _id: prev.players.from._id }, prev.players.from)
            ]).catch(err => console.log('Player-profile restore after merge-undo error:', err));
        }

        await logAuditAction(
            req.ownerEmail, 'Undo player merge',
            `${prev.correctPlayer} → ${prev.wrongPlayer} (restored ${restoredBalls.length} deliveries across ${matchIds.length} match${matchIds.length === 1 ? '' : 'es'})`,
            lastEntry.newValue || null, prev,
            { matchIds }
        );
        res.json({ success: true, restoredCount: restoredBalls.length, restoredClips: (prev.clips && prev.clips.length) || 0, matchIds });
    } catch (err) {
        console.log('Player merge undo error:', err);
        res.status(500).json({ success: false, error: 'Could not undo player merge' });
    }
});

// Recent owner corrections for ONE match — powers the inline "Recent
// corrections" panel on the public scorecard (owner view only; the route
// itself is still gated by requireOwner via adminRouter.use above). Newest
// first, capped at 30 — this is a lightweight recent-activity view, not a
// full audit export (see GET /audit-logs for that).
adminRouter.get('/cricket/match/:matchId/history', async (req, res) => {
    if (!auditLogsCollection) return res.json({ success: true, entries: [] });
    try {
        const matchId = safeMatchId(req.params.matchId);
        const BOWLER_ACTIONS = new Set(['Owner bowler correction', 'Undo bowler correction']);
        const BATSMAN_ACTIONS = new Set(['Owner batsman correction', 'Undo batsman correction']);
        const MERGE_ACTIONS = new Set(['Owner player merge', 'Undo player merge']);
        const entries = await auditLogsCollection
            .find({
                $or: [
                    { matchId, action: { $in: ['Owner delivery correction', 'Undo delivery correction', 'Delete last delivery', 'Owner bowler correction', 'Undo bowler correction', 'Owner batsman correction', 'Undo batsman correction'] } },
                    // A merge is cross-match, so it's logged with a matchIds
                    // ARRAY (see the merge endpoints above) instead of a single
                    // matchId — matched separately here.
                    { matchIds: matchId, action: { $in: ['Owner player merge', 'Undo player merge'] } }
                ]
            })
            .sort({ timestamp: -1 }).limit(30).toArray();
        res.json({
            success: true,
            entries: entries.map(e => {
                // A bowler/batsman correction's previousValue/newValue is
                // { balls: [...], wrong*, correct*, innings, ... } — a
                // different shape from every other action's single-ball
                // before/after, so each gets its own summary field instead
                // of trying to force it through the ball-shaped before/after.
                if (BOWLER_ACTIONS.has(e.action)) {
                    const src = e.previousValue || e.newValue || {};
                    return {
                        action: e.action,
                        performedBy: e.performedBy,
                        timestamp: e.timestamp,
                        bowlerCorrection: {
                            innings: src.innings, overs: src.overs || [],
                            wrongBowler: src.wrongBowler, correctBowler: src.correctBowler,
                            affectedCount: (src.balls && src.balls.length) || 0
                        }
                    };
                }
                if (BATSMAN_ACTIONS.has(e.action)) {
                    const src = e.previousValue || e.newValue || {};
                    return {
                        action: e.action,
                        performedBy: e.performedBy,
                        timestamp: e.timestamp,
                        batsmanCorrection: {
                            innings: src.innings, mode: src.mode || 'transfer',
                            wrongBatsman: src.wrongBatsman, correctBatsman: src.correctBatsman,
                            affectedCount: (src.balls && src.balls.length) || 0
                        }
                    };
                }
                if (MERGE_ACTIONS.has(e.action)) {
                    const src = e.previousValue || e.newValue || {};
                    return {
                        action: e.action,
                        performedBy: e.performedBy,
                        timestamp: e.timestamp,
                        playerMerge: {
                            wrongPlayer: src.wrongPlayer, correctPlayer: src.correctPlayer,
                            affectedCount: (src.balls && src.balls.length) || 0,
                            matchCount: (src.matchIds && src.matchIds.length) || 0
                        }
                    };
                }
                return {
                    action: e.action,
                    performedBy: e.performedBy,
                    timestamp: e.timestamp,
                    ballId: e.ballId || null,
                    before: e.previousValue ? { kind: e.previousValue.kind, runs: e.previousValue.runs, striker: e.previousValue.striker, bowler: e.previousValue.bowler, dismissal: e.previousValue.dismissal, over: e.previousValue.over, ballInOver: e.previousValue.ballInOver, innings: e.previousValue.innings } : null,
                    after: e.newValue ? { kind: e.newValue.kind, runs: e.newValue.runs, striker: e.newValue.striker, bowler: e.newValue.bowler, dismissal: e.newValue.dismissal, over: e.newValue.over, ballInOver: e.newValue.ballInOver, innings: e.newValue.innings } : null
                };
            })
        });
    } catch (err) {
        console.log('Match correction history error:', err);
        res.status(500).json({ success: false, error: 'Could not load correction history' });
    }
});

// "Undo last change" (spec §12) — restores this match's most recently
// corrected delivery to its exact pre-correction state (the full ball doc
// snapshotted in that correction's audit log entry, see logAuditAction call
// above), then re-runs the SAME recalculation pipeline a normal correction
// uses (resync matchRecordsCollection from ballsCollection + resync the
// clip attached to that exact delivery) — so undo never leaves the
// scorecard, player stats or tournament leaderboard out of sync with the
// restored delivery. Safe to click more than once: each call just restores
// the same most-recent correction's "before" state again, it never chains
// backwards through older corrections.
adminRouter.post('/cricket/match/:matchId/undo-last', async (req, res) => {
    if (!auditLogsCollection || !ballsCollection || !matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const matchId = safeMatchId(req.params.matchId);
        // Looks at all three correction types together and undoes whichever
        // happened most recently — a bulk "Correct Bowler"/"Correct Batsman"
        // action is otherwise indistinguishable from a single delivery
        // correction to the owner clicking "Undo last change".
        const lastEntry = await auditLogsCollection.find({ matchId, action: { $in: ['Owner delivery correction', 'Owner bowler correction', 'Owner batsman correction', 'Owner delivery insert', 'Owner delivery delete'] } }).sort({ timestamp: -1 }).limit(1).next();
        if (!lastEntry || !lastEntry.previousValue) return res.status(404).json({ success: false, error: 'No correction found to undo for this match' });

        // An added or removed ball — every row it changed goes back.
        if (lastEntry.action === 'Owner delivery insert' || lastEntry.action === 'Owner delivery delete') {
            await undoSequenceChange(lastEntry, req.ownerEmail);
            const cards = await buildLiveCardsFromBalls(matchId);
            return res.json({ success: true, cards });
        }

        // Bulk bowler correction — restore every affected delivery's
        // pre-correction bowler attribution together, as one atomic undo.
        if (lastEntry.action === 'Owner bowler correction') {
            const prev = lastEntry.previousValue;
            const restoredBalls = prev && prev.balls;
            if (!restoredBalls || !restoredBalls.length) return res.status(404).json({ success: false, error: 'Nothing to restore for that correction' });
            const bulkOps = restoredBalls.map(b => ({ replaceOne: { filter: { _id: b._id }, replacement: b } }));
            await ballsCollection.bulkWrite(bulkOps);
            const ownerUid = restoredBalls[0].ownerUid;
            if (ownerUid) await syncMatchRecordFromBalls(ownerUid, matchId, { force: true, reason: 'owner correction' });
            if (clipsCollection) {
                clipsCollection.updateMany(
                    { matchId, innings: prev.innings, over: { $in: prev.overs || [] }, bowlerKey: playerKey(prev.correctBowler) },
                    { $set: { bowlerName: prev.wrongBowler, bowlerKey: playerKey(prev.wrongBowler) } }
                ).catch(err => console.log('Clip resync after bowler-correction undo error:', err));
            }
            await logAuditAction(
                req.ownerEmail, 'Undo bowler correction',
                `Match ${matchId} — Innings ${prev.innings} Over(s) ${(prev.overs || []).join(', ')}: ${prev.correctBowler} → ${prev.wrongBowler}`,
                lastEntry.newValue || null, prev,
                { matchId }
            );
            const cards = await buildLiveCardsFromBalls(matchId);
            return res.json({ success: true, restoredCount: restoredBalls.length, cards });
        }

        // Bulk batsman correction — restore every affected delivery's
        // pre-correction striker/runs together, as one atomic undo. Works
        // for both modes: 'reset' balls simply go back to whatever
        // kind/runs they had before the runs were zeroed out.
        if (lastEntry.action === 'Owner batsman correction') {
            const prev = lastEntry.previousValue;
            const restoredBalls = prev && prev.balls;
            if (!restoredBalls || !restoredBalls.length) return res.status(404).json({ success: false, error: 'Nothing to restore for that correction' });
            const bulkOps = restoredBalls.map(b => ({ replaceOne: { filter: { _id: b._id }, replacement: b } }));
            await ballsCollection.bulkWrite(bulkOps);
            const ownerUid = restoredBalls[0].ownerUid;
            if (ownerUid) await syncMatchRecordFromBalls(ownerUid, matchId, { force: true, reason: 'owner correction' });
            if (clipsCollection) {
                clipsCollection.updateMany(
                    { matchId, innings: prev.innings, strikerKey: playerKey(prev.correctBatsman), $or: restoredBalls.map(b => ({ over: b.over, ballInOver: b.ballInOver })) },
                    { $set: { strikerName: prev.wrongBatsman, strikerKey: playerKey(prev.wrongBatsman) } }
                ).catch(err => console.log('Clip resync after batsman-correction undo error:', err));
            }
            await logAuditAction(
                req.ownerEmail, 'Undo batsman correction',
                `Match ${matchId} — Innings ${prev.innings}: ${prev.correctBatsman} → ${prev.wrongBatsman}`,
                lastEntry.newValue || null, prev,
                { matchId }
            );
            const cards = await buildLiveCardsFromBalls(matchId);
            return res.json({ success: true, restoredCount: restoredBalls.length, cards });
        }

        const restoredBall = lastEntry.previousValue;
        const currentBall = await ballsCollection.findOne({ _id: restoredBall._id });
        await ballsCollection.replaceOne({ _id: restoredBall._id }, restoredBall);
        if (restoredBall.ownerUid) await syncMatchRecordFromBalls(restoredBall.ownerUid, matchId, { force: true, reason: 'owner correction undo' });
        // The delivery's clips go back with it (same link rule as the
        // correction itself), and every open view hears about it.
        if (currentBall) {
            await relinkClipsForDelivery(currentBall, restoredBall).catch(err => console.log('Clip relink after undo error:', err));
            if (clipsCollection) invalidateClipsCache(matchId);
            await announceDeliveryCorrection(currentBall, restoredBall, deliveryCorrectionDelta(currentBall, restoredBall));
        }
        await logAuditAction(
            req.ownerEmail, 'Undo delivery correction',
            `Match ${matchId} — Innings ${restoredBall.innings} Over ${restoredBall.over}.${restoredBall.ballInOver}`,
            lastEntry.newValue || null, restoredBall,
            { matchId, ballId: String(restoredBall._id) }
        );
        const cards = await buildLiveCardsFromBalls(matchId);
        res.json({ success: true, restored: { ...restoredBall, ballId: String(restoredBall._id), _id: undefined }, cards });
    } catch (err) {
        console.log('Undo last correction error:', err);
        res.status(500).json({ success: false, error: 'Could not undo the last correction' });
    }
});

// 🗑️ DELETE LAST DELIVERY — the server-backed twin of cricket-panel.html's
// "Undo Last Ball". The panel's own undo stack lives only in that browser's
// localStorage (a per-device in-memory snapshot list), so it goes empty the
// moment scoring continues from a different device/tab/browser session or
// local storage gets cleared — at which point the panel can undo nothing
// earlier than whatever it has personally scored, even though the actual
// ball-by-ball record for every earlier delivery still sits safely in
// ballsCollection. This function undoes straight from that DB record instead
// of a client snapshot, so it works no matter which device is asking and no
// matter how far back the match has gone — one call removes the single most
// recently RECORDED delivery for this match (optionally scoped to one
// innings) and re-derives everything downstream exactly like a correction
// save does (buildLiveCardsFromBalls → matchRecordsCollection → public cache
// bust), so scorecard/stats/leaderboard all stay consistent. Deliberately
// does NOT touch clipsCollection — unlike a correction (which keeps editing
// the SAME delivery so its clip's identity is unambiguous), a delete removes
// the identity a clip would be matched back to via innings/over/ballInOver,
// and that slot can be shared by more than one delivery (e.g. two Wides in
// the same over/ball position), so guessing which clip(s) to remove risks
// deleting an unrelated one. Any orphaned clip is left for the owner to
// clear manually from the scorecard's clip list.
//
// Shared by two routes below with two different trust levels — the actual
// deletion logic and recalculation is identical either way:
//   1. adminRouter DELETE (Firebase ID-token verified) — used by the
//      cricket-scorecard.html correction UI.
//   2. /api/cricket/... (uid + Admin-SDK email lookup, same trust level as
//      /api/whoami) — used by cricket-panel.html, which never loads the
//      Firebase client SDK and only ever knows a bare uid.
async function deleteLastBallFromDb(matchId, requestedInnings, actorEmail) {
    if (!ballsCollection || !matchRecordsCollection) return { error: 'Database not configured', status: 503 };
    // 🏏 Penalty awards are excluded. This endpoint exists to undo the last
    // DELIVERY (it is the panel's fallback for "Undo Last Ball"), and a
    // penalty is not one — if an award happened to be the most recent event,
    // deleting it here would silently remove a penalty while the operator was
    // asking for their last ball back, and would leave the panel's own penalty
    // ledger claiming an award the database no longer holds. Penalties are
    // removed from that ledger instead (removePenaltyRuns() in the panel).
    const query = requestedInnings
        ? { matchId, innings: Number(requestedInnings), kind: { $nin: ['PEN', 'OUT'] } }
        : { matchId, kind: { $nin: ['PEN', 'OUT'] } };
    // Sort by _id (Mongo's own insertion order, which is monotonically
    // chronological) rather than innings/over/ballInOver — extras (Wide/No
    // Ball) don't advance the ball-in-over counter, so more than one
    // delivery can legitimately share the same (over, ballInOver) slot, and
    // only insertion order can tell which of those was actually bowled last.
    const lastBall = await ballsCollection.find(query).sort({ _id: -1 }).limit(1).next();
    if (!lastBall) return { error: 'No deliveries recorded for this match yet', status: 404 };

    await ballsCollection.deleteOne({ _id: lastBall._id });
    if (lastBall.ownerUid) await syncMatchRecordFromBalls(lastBall.ownerUid, matchId, { force: true, reason: 'owner deleted last delivery' });

    await logAuditAction(
        actorEmail, 'Delete last delivery',
        `Match ${matchId} — Innings ${lastBall.innings || 1} Over ${lastBall.over}.${lastBall.ballInOver}`,
        lastBall, null,
        { matchId, ballId: String(lastBall._id) }
    );

    const cards = await buildLiveCardsFromBalls(matchId);
    return { deleted: { ...lastBall, ballId: String(lastBall._id), _id: undefined }, cards };
}

adminRouter.delete('/cricket/match/:matchId/last-ball', async (req, res) => {
    try {
        const matchId = safeMatchId(req.params.matchId);
        const requestedInnings = req.body && req.body.innings;
        const result = await deleteLastBallFromDb(matchId, requestedInnings, req.ownerEmail);
        if (result.error) return res.status(result.status).json({ success: false, error: result.error });
        res.json({ success: true, deleted: result.deleted, cards: result.cards });
    } catch (err) {
        console.log('Delete last ball error:', err);
        res.status(500).json({ success: false, error: 'Could not delete the last delivery' });
    }
});

// POST /api/cricket/match/:matchId/delete-last-ball — same operation as
// above, reachable by cricket-panel.html's "Undo Last Ball" button once its
// own local history/best-effort reversal is exhausted (see deleteLastBall()
// in cricket-panel.html). Gated the same way the panel's other owner-only
// features already are: resolve the client-supplied uid to a real email via
// the Admin SDK (never trust the uid's owner-ness itself) and require it to
// match OWNER_EMAIL — same check /api/whoami uses to decide whether to even
// show the Edit Scorecard button.
app.post('/api/cricket/match/:matchId/delete-last-ball', async (req, res) => {
    try {
        const uid = ownerUidFrom(req);
        const email = await getVerifiedEmailForUid(uid);
        if (!email || email !== String(OWNER_EMAIL).toLowerCase()) {
            return res.status(403).json({ success: false, error: 'Access Denied' });
        }
        const matchId = safeMatchId(req.params.matchId);
        const requestedInnings = req.body && req.body.innings;
        const result = await deleteLastBallFromDb(matchId, requestedInnings, email);
        if (result.error) return res.status(result.status).json({ success: false, error: result.error });
        res.json({ success: true, deleted: result.deleted, cards: result.cards });
    } catch (err) {
        console.log('Panel delete last ball error:', err);
        res.status(500).json({ success: false, error: 'Could not delete the last delivery' });
    }
});

// POST /api/cricket/match/:matchId/transfer-over[/preview] — panel-facing
// wrapper around correctBowlerForOvers(), the ONE bowler-correction engine
// the Scorecard also uses. Same uid -> verified-email owner gate as
// delete-last-ball above. Body: { innings, overs:[n,...], wrongBowler, correctBowler }.
async function panelTransferOver(req, res, dryRun) {
    try {
        const uid = ownerUidFrom(req);
        const email = await getVerifiedEmailForUid(uid);
        if (!email || email !== String(OWNER_EMAIL).toLowerCase()) {
            return res.status(403).json({ success: false, error: 'Access Denied' });
        }
        const matchId = safeMatchId(req.params.matchId);
        const result = await correctBowlerForOvers(matchId, email, req.body || {}, dryRun, uid);
        if (result.errors && result.errors.length && (!dryRun || !result.affectedCount)) {
            return res.status(400).json({ success: false, error: result.errors[0] });
        }
        if (!dryRun) {
            await logAuditAction(
                email, 'Owner bowler correction',
                `Match ${matchId} — Innings ${result.innings} Over(s) ${result.overs.join(', ')}: ${result.wrongBowler} → ${result.correctBowler} (panel transfer)`,
                { balls: result.before.balls, wrongBowler: result.wrongBowler, correctBowler: result.correctBowler, innings: result.innings, overs: result.overs },
                { balls: result.after.balls },
                { matchId, ballIds: result.before.balls.map(b => String(b._id)) }
            );
        }
        res.json({ success: true, ...result });
    } catch (err) {
        console.log('Panel transfer over error:', err);
        res.status(500).json({ success: false, error: 'Could not transfer the over' });
    }
}
app.post('/api/cricket/match/:matchId/transfer-over/preview', (req, res) => panelTransferOver(req, res, true));
app.post('/api/cricket/match/:matchId/transfer-over', (req, res) => panelTransferOver(req, res, false));

// Apply a (owner-reviewed, never silent) result update after a correction
// flips the score on an already-completed match — see suggestedResult on
// correctDelivery()'s return value. Recomputes the winner server-side from
// the CURRENT ball-by-ball data itself rather than trusting whatever the
// client sends, so this can't be used to set an arbitrary/incorrect result.
adminRouter.put('/cricket/match/:matchId/apply-result', async (req, res) => {
    if (!ballsCollection || !matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const matchId = safeMatchId(req.params.matchId);
        const existing = await matchRecordsCollection.findOne({ matchId }, { projection: { ownerUid: 1, leagueKey: 1, winningTeam: 1, importSource: 1 } });
        if (!existing) return res.status(404).json({ success: false, error: 'Match not found' });
        if (existing.importSource) return res.status(409).json({ success: false, code: 'IMPORTED_SCORECARD', error: 'This match was imported from a scorecard — it has no ball-by-ball log to work the result out from.' });
        const cards = await buildLiveCardsFromBalls(matchId);
        const newResult = cards.scoreA.runs === cards.scoreB.runs ? 'TIE' : (cards.scoreA.runs > cards.scoreB.runs ? 'A' : 'B');
        const previousResult = existing.winningTeam;
        await matchRecordsCollection.updateOne({ matchId }, { $set: { winningTeam: newResult, resultUpdatedAt: Date.now() } });
        if (leaguesCollection && existing.ownerUid && existing.leagueKey) {
            const league = await leaguesCollection.findOne({ ownerUid: existing.ownerUid, leagueKey: existing.leagueKey }, { projection: { publicToken: 1 } });
            if (league && league.publicToken) publicTournamentCache.delete(league.publicToken);
        }
        await logAuditAction(req.ownerEmail, 'Apply corrected match result', `Match ${matchId}`, { winningTeam: previousResult }, { winningTeam: newResult }, { matchId });
        res.json({ success: true, winningTeam: newResult });
    } catch (err) {
        console.log('Apply corrected result error:', err);
        res.status(500).json({ success: false, error: 'Could not update the match result' });
    }
});

// ================================================================
// 🩹 RETIRED HURT PRESSED BY MISTAKE — owner only.
//
// The operator pressed Retired Hurt by mistake and the batter went on
// batting on a NEW line from 0 instead of resuming her own, so one innings
// shows her twice: a "retired hurt" line and her real one. This joins them:
// the real line gets the first stint's runs, balls, 4s and 6s added and
// keeps its own dismissal; the "retired hurt" line goes. Nothing else on the
// scorecard changes. The ball-by-ball log already holds every one of her
// balls under her name, so a later rebuild from it (any other correction)
// gives the same single line.
//
// The same mistake, when the batter DID resume her own line: that line says
// "(retired hurt, returned)". clearRetiredHurtNote() takes the note off that
// one line; her runs, balls and dismissal stay exactly as they are.
//
// Finished matches only: a panel still scoring would save its own copy back.
// The record is versioned before the write (writeMatchRecordSafely), and
// the change is audited.
// ================================================================
function joinRetiredHurtRows(card, inningsNo, name) {
    const rows = Array.isArray(card) ? card : [];
    const key = playerKey(name || '');
    const inn = Number(inningsNo) || 1;
    const mine = rows.filter(r => r && (Number(r.inningsNo) || 1) === inn && playerKey(r.name || '') === key);
    const hurt = mine.filter(r => r.retiredHurt);
    const rest = mine.filter(r => !r.retiredHurt);
    if (hurt.length !== 1) return { error: hurt.length ? 'This batter has more than one retired-hurt line in this innings' : 'This batter has no retired-hurt line in this innings' };
    if (rest.length !== 1) return { error: rest.length ? 'This batter has more than one other line in this innings' : 'This batter has no other line in this innings to join it to' };
    const h = hurt[0], r = rest[0];
    const n = (v) => Number(v) || 0;
    const joined = { ...r, runs: n(h.runs) + n(r.runs), balls: n(h.balls) + n(r.balls), fours: n(h.fours) + n(r.fours), sixes: n(h.sixes) + n(r.sixes) };
    if (!joined.id && h.id) joined.id = h.id;
    return { card: rows.filter(x => x !== h).map(x => x === r ? joined : x), removed: h, kept: r, row: joined };
}

function clearRetiredHurtNote(card, inningsNo, name) {
    const rows = Array.isArray(card) ? card : [];
    const key = playerKey(name || '');
    const inn = Number(inningsNo) || 1;
    const mine = rows.filter(r => r && (Number(r.inningsNo) || 1) === inn && playerKey(r.name || '') === key);
    if (mine.some(r => r.retiredHurt)) return { error: 'This batter has a retired-hurt line in this innings: join the lines instead' };
    if (mine.length !== 1) return { error: mine.length ? 'This batter has more than one line in this innings' : 'This batter has no line in this innings' };
    const r = mine[0];
    if (!(Number(r.retiredHurtCount) > 0)) return { error: 'This line has no retired-hurt note' };
    const row = { ...r, retiredHurtCount: 0 };
    return { card: rows.map(x => x === r ? row : x), kept: r, row };
}

// input.action: 'join' (two lines → one) or 'clearNote' (one line, note off)
async function fixRetiredHurtLine(matchId, input, actorEmail) {
    if (!matchRecordsCollection) return { status: 503, error: 'Database not configured' };
    input = input || {};
    const clear = input.action === 'clearNote';
    const team = input.team === 'A' || input.team === 'B' ? input.team : null;
    const name = personName(input.name);
    const inningsNo = Number(input.inningsNo) || 1;
    if (!team || !name) return { status: 400, error: 'Say which team and which batter' };
    const rec = await matchRecordsCollection.findOne({ $or: [{ matchId }, { roomId: matchId }] });
    if (!rec) return { status: 404, error: 'Match not found' };
    if (!(rec.winningTeam || rec.matchResultText)) {
        return { status: 409, error: 'This match is still being scored. Do this once it has a result: the scoring panel would save its own copy back over it.' };
    }
    const cards = rec.battingCard || {};
    const res = (clear ? clearRetiredHurtNote : joinRetiredHurtRows)(cards[team], inningsNo, name);
    if (res.error) return { status: 400, error: res.error };
    const battingCard = { A: cards.A || [], B: cards.B || [] };
    battingCard[team] = res.card;

    const { _id, ...stored } = rec;
    const now = Date.now();
    // ownerCorrectedAt: a later panel save keeps this card (see the panel
    // save route); liveSyncedAt: open scorecard pages see a change to redraw.
    const what = clear ? 'Owner removed a retired-hurt note' : 'Owner joined a retired-hurt line';
    await writeMatchRecordSafely({ _id, matchId: rec.matchId }, { ...stored, battingCard, ownerCorrectedAt: now, liveSyncedAt: now }, { reason: what.toLowerCase() });
    await logAuditAction(actorEmail, what,
        `Match ${rec.matchId} — ${name} (innings ${inningsNo})`,
        { team, inningsNo, rows: [res.removed, res.kept].filter(Boolean) }, { team, inningsNo, row: res.row }, { matchId: rec.matchId });

    // A ?room= scorecard (and the panel) read the match's room: give it the
    // corrected copy too, but only while that room still holds this match.
    let roomUpdated = false;
    const roomId = safeMatchId(rec.roomId || rec.matchId);
    if (roomId && ballsCollection) {
        const room = `room-${roomId}`;
        const rs = await getRoomState(room);
        if (rs && rs.cricketState && String(rs.cricketState.tournamentMatchId || '') === String(rec.matchId)) {
            const lookupIds = [...new Set([rec.matchId, rec.roomId].filter(Boolean))];
            const balls = await ballsCollection.find({ matchId: { $in: lookupIds } }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();
            const next = panelStateFromMatchRecord({ ...rec, battingCard }, balls, rs.cricketState);
            publishFreeze.holdRoom(room, rs);
            rs.cricketState = next;
            emitCricketState(room, next);
            try { await db.collection('scorvix').doc(roomId).set({ cricketState: next }, { merge: true }); } catch (e) { /* the room copy is already right */ }
            roomUpdated = true;
        }
    }
    return { matchId: rec.matchId, ownerUid: rec.ownerUid || null, leagueKey: rec.leagueKey || null, team, inningsNo, row: res.row, removed: res.removed || null, roomUpdated };
}

async function retiredHurtFixRoute(req, res, action) {
    try {
        const matchId = safeMatchId(req.params.matchId);
        const result = await fixRetiredHurtLine(matchId, { ...(req.body || {}), action }, req.ownerEmail);
        if (result.error) return res.status(result.status || 400).json({ success: false, error: result.error });
        if (leaguesCollection && result.ownerUid && result.leagueKey) {
            const league = await leaguesCollection.findOne({ ownerUid: result.ownerUid, leagueKey: result.leagueKey }, { projection: { publicToken: 1 } });
            if (league && league.publicToken) publicTournamentCache.delete(league.publicToken);
        }
        res.json({ success: true, row: result.row, roomUpdated: result.roomUpdated });
    } catch (err) {
        console.log('Retired-hurt line fix error:', err);
        res.status(500).json({ success: false, error: 'Could not change the line' });
    }
}
adminRouter.put('/cricket/match/:matchId/join-retired-hurt', (req, res) => retiredHurtFixRoute(req, res, 'join'));
adminRouter.put('/cricket/match/:matchId/clear-retired-hurt-note', (req, res) => retiredHurtFixRoute(req, res, 'clearNote'));

// ---- Dashboard ----
// ================================================================
// 🛟 RECOVERY CENTRE API  (owner only — see adminRouter.use(requireOwner))
//
// Everything the Recovery Centre page (/recover) needs to put a match
// back together after part of it went missing, out of every copy that
// still exists anywhere:
//
//   • matchRecordsCollection  — the saved scorecard (what the public
//     scorecard page reads)
//   • matchRecordVersions     — every previous version of that scorecard
//     (see versionMatchRecord)
//   • ballsCollection         — the permanent delivery log
//   • Firestore scorvix/{roomId}.cricketState — the room's last live
//     panel state, which is a complete scorecard in itself
//   • the operator's own browser — the panel's localStorage state and its
//     300 undo snapshots, which the page reads locally and posts up here
//
// Nothing here ever deletes cricket: a restore is a UNION (the fuller
// side of every innings wins, via guardMatchRecordWrite) and the doc as
// it stands is always versioned first.
// ================================================================

// Everything we can find that might belong to a match, with enough detail
// to recognise it: who batted, when, how many deliveries, and whether a
// saved scorecard still points at it.
adminRouter.get('/cricket/recover/scan', async (req, res) => {
    if (!ballsCollection || !matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const q = String(req.query.q || '').trim().toLowerCase();
    const days = Math.min(400, Math.max(1, parseInt(req.query.days, 10) || 30));
    const since = Date.now() - days * 86400000;
    try {
        const perInnings = await ballsCollection.aggregate([
            { $match: { timestamp: { $gte: since } } },
            {
                $group: {
                    _id: { matchId: '$matchId', innings: '$innings' },
                    balls: { $sum: 1 },
                    // Overs are LEGAL deliveries. A wide, a no ball and a
                    // penalty award are all rows in the log but none of them
                    // is a ball of the over, so counting rows made this card
                    // quote an over count several balls ahead of the
                    // scorecard's own — 42.0 where the innings ended at 41.1.
                    legal: { $sum: { $cond: [{ $in: ['$kind', ['Wd', 'Nb', 'PEN', 'OUT']] }, 0, 1] } },
                    runs: { $sum: '$runs' },
                    wickets: { $sum: { $cond: [{ $ifNull: ['$dismissal', false] }, 1, 0] } },
                    firstAt: { $min: '$timestamp' },
                    lastAt: { $max: '$timestamp' },
                    ownerUid: { $first: '$ownerUid' },
                    battingTeam: { $first: '$battingTeam' },
                    batters: { $addToSet: '$striker' },
                    bowlers: { $addToSet: '$bowler' }
                }
            },
            { $sort: { lastAt: -1 } },
            { $limit: 400 }
        ]).toArray();

        const byMatch = {};
        perInnings.forEach(g => {
            const id = g._id.matchId;
            if (!byMatch[id]) byMatch[id] = { matchId: id, ownerUid: g.ownerUid || null, innings: [], balls: 0, firstAt: g.firstAt, lastAt: g.lastAt, players: [] };
            const m = byMatch[id];
            m.balls += g.balls;
            m.firstAt = Math.min(m.firstAt, g.firstAt);
            m.lastAt = Math.max(m.lastAt, g.lastAt);
            m.players = [...new Set(m.players.concat(g.batters || [], g.bowlers || []).filter(Boolean))].slice(0, 40);
            m.innings.push({
                no: g._id.innings || 1, balls: g.balls, legal: g.legal, runs: g.runs, wickets: g.wickets,
                battingTeam: g.battingTeam, overs: ballsToOversStr(g.legal), firstAt: g.firstAt, lastAt: g.lastAt
            });
            m.innings.sort((a, b) => a.no - b.no);
        });

        const ids = Object.keys(byMatch);
        const records = ids.length
            ? await matchRecordsCollection.find({ $or: [{ matchId: { $in: ids } }, { roomId: { $in: ids } }] }).toArray()
            : [];
        // Also surface saved matches from the window that have NO balls at
        // all under either id — the other half of the same problem.
        const savedRecent = await matchRecordsCollection.find({ savedAt: { $gte: new Date(since).toISOString() } }).sort({ savedAt: -1 }).limit(120).toArray();
        const recordFor = (id) => records.find(r => r.matchId === id || r.roomId === id) || null;

        const describe = (rec) => rec ? {
            matchId: rec.matchId, roomId: rec.roomId || null, ownerUid: rec.ownerUid, leagueKey: rec.leagueKey,
            teamA: (rec.teamA && rec.teamA.name) || '', teamB: (rec.teamB && rec.teamB.name) || '',
            format: rec.format || '', venue: rec.venue || '', savedAt: rec.savedAt || null,
            scoreA: rec.scoreA || null, scoreB: rec.scoreB || null,
            ballsHeld: footprintTotalBalls(rec), footprint: matchRecordFootprint(rec)
        } : null;

        const clipCounts = {};
        if (clipsCollection && ids.length) {
            const cg = await clipsCollection.aggregate([
                { $match: { matchId: { $in: ids } } },
                { $group: { _id: '$matchId', n: { $sum: 1 } } }
            ]).toArray();
            cg.forEach(c => { clipCounts[c._id] = c.n; });
        }

        let ballGroups = ids.map(id => {
            const rec = recordFor(id);
            const derivedBalls = byMatch[id].balls;
            return {
                ...byMatch[id],
                clips: clipCounts[id] || 0,
                savedRecord: describe(rec),
                // The tell-tale of the failure this page exists for: the
                // saved scorecard holds far more cricket than the ball log
                // does, or the other way round.
                mismatch: rec ? (footprintTotalBalls(rec) - derivedBalls) : null,
                orphan: !rec
            };
        });
        let savedGroups = savedRecent
            .filter(r => !ids.some(id => r.matchId === id || r.roomId === id))
            // 📷 an imported scorecard has no ball log by design — nothing to recover
            .filter(r => !r.importSource)
            .map(r => ({ ...describe(r), noBallLog: true }));

        if (q) {
            const hit = (txt) => String(txt || '').toLowerCase().includes(q);
            const groupHit = (g) => hit(g.matchId) || (g.players || []).some(hit) ||
                (g.savedRecord && (hit(g.savedRecord.teamA) || hit(g.savedRecord.teamB) || hit(g.savedRecord.venue) || hit(g.savedRecord.leagueKey)));
            ballGroups = ballGroups.filter(groupHit);
            savedGroups = savedGroups.filter(r => hit(r.matchId) || hit(r.roomId) || hit(r.teamA) || hit(r.teamB) || hit(r.venue) || hit(r.leagueKey));
        }
        ballGroups.sort((a, b) => b.lastAt - a.lastAt);
        res.json({ success: true, days, ballGroups, savedWithoutBalls: savedGroups });
    } catch (err) {
        console.log('Recovery scan error:', err);
        res.status(500).json({ success: false, error: 'Could not scan for match data' });
    }
});

// Every surviving copy of ONE match, side by side, so the owner can see
// exactly which source still has the missing innings before restoring.
adminRouter.get('/cricket/recover/inspect', async (req, res) => {
    if (!matchRecordsCollection || !ballsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const matchId = safeMatchId(req.query.matchId || '');
    const roomId = safeMatchId(req.query.roomId || '');
    if (!matchId && !roomId) return res.status(400).json({ success: false, error: 'matchId or roomId required' });
    try {
        const ids = [...new Set([matchId, roomId].filter(Boolean))];
        const saved = await matchRecordsCollection.findOne({ $or: [{ matchId: { $in: ids } }, { roomId: { $in: ids } }] });
        const lookupIds = [...new Set(ids.concat(saved ? [saved.matchId, saved.roomId] : []).filter(Boolean))];

        const balls = await ballsCollection.find({ matchId: { $in: lookupIds } }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();
        const fromBalls = balls.length ? buildLiveCardsFromBallsArray(balls) : null;

        // The room's last live panel state, straight out of Firestore.
        let liveState = null, liveRecord = null;
        for (const id of lookupIds) {
            try {
                const doc = await db.collection('scorvix').doc(id).get();
                const st = doc.exists && doc.data() && doc.data().cricketState;
                if (st && (st.battingCard || st.score)) {
                    liveState = { roomId: id, localRev: st.localRev || 0, localRevAt: st.localRevAt || 0 };
                    liveRecord = matchRecordFromPanelState(st, { matchId: (saved && saved.matchId) || matchId || id, roomId: id });
                    break;
                }
            } catch (e) { /* a room with no Firestore doc is normal */ }
        }

        const versions = matchVersionsCollection
            ? await matchVersionsCollection.find({ matchId: { $in: lookupIds } }, {
                projection: { record: 0 }
            }).sort({ versionedAt: -1 }).limit(80).toArray()
            : [];
        const clips = clipsCollection ? await clipsCollection.countDocuments({ matchId: { $in: lookupIds } }) : 0;

        res.json({
            success: true,
            ids: lookupIds,
            saved: saved || null,
            savedFootprint: saved ? matchRecordFootprint(saved) : null,
            savedBalls: saved ? footprintTotalBalls(saved) : 0,
            fromBalls,
            fromBallsFootprint: fromBalls ? matchRecordFootprint(fromBalls) : null,
            ballCount: balls.length,
            ballsByInnings: balls.reduce((acc, b) => { const k = b.innings || 1; acc[k] = (acc[k] || 0) + 1; return acc; }, {}),
            liveState,
            liveRecord,
            liveRecordBalls: liveRecord ? footprintTotalBalls(liveRecord) : 0,
            versions: versions.map(v => ({ id: String(v._id), versionedAt: v.versionedAt, reason: v.reason, ballsHeld: v.ballsHeld, destructive: !!v.destructive, forced: !!v.forced })),
            clips
        });
    } catch (err) {
        console.log('Recovery inspect error:', err);
        res.status(500).json({ success: false, error: 'Could not inspect this match' });
    }
});

// One saved version, in full — so the page can preview it before rolling back.
adminRouter.get('/cricket/recover/version/:id', async (req, res) => {
    if (!matchVersionsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const { ObjectId } = require('mongodb');
        const doc = await matchVersionsCollection.findOne({ _id: new ObjectId(req.params.id) });
        if (!doc) return res.status(404).json({ success: false, error: 'Version not found' });
        res.json({ success: true, version: { ...doc, id: String(doc._id) } });
    } catch (err) {
        res.status(400).json({ success: false, error: 'Bad version id' });
    }
});

// 🛟 THE RESTORE ITSELF.
// source:
//   'panelState' — a panel state posted up from the scoring laptop's
//                  localStorage (live state, or one of its undo snapshots)
//   'liveState'  — the room's last live state, from Firestore
//   'balls'      — rebuild purely from the permanent delivery log
//   'version'    — roll back to an earlier saved version
// Default behaviour is a UNION: whichever side holds more of an innings
// wins, nothing already saved is dropped. force:true overwrites instead,
// and is only ever sent after the page has shown what will be replaced.
adminRouter.post('/cricket/recover/restore', async (req, res) => {
    if (!matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const body = req.body || {};
    const source = body.source;
    const dryRun = !!body.dryRun;
    try {
        const ids = [...new Set([safeMatchId(body.matchId || ''), safeMatchId(body.roomId || '')].filter(Boolean))];
        if (!ids.length) return res.status(400).json({ success: false, error: 'matchId or roomId required' });
        let saved = await matchRecordsCollection.findOne({ $or: [{ matchId: { $in: ids } }, { roomId: { $in: ids } }] });

        // A match whose saved record was deleted outright can still be
        // rebuilt, as long as we are told where to file it.
        const ownerUid = (saved && saved.ownerUid) || body.ownerUid;
        const leagueKey = (saved && saved.leagueKey) || leagueKeyFor(body.leagueName || '__single_matches__');
        const matchId = (saved && saved.matchId) || body.matchId || ids[0];
        const roomId = (saved && saved.roomId) || body.roomId || null;
        if (!ownerUid) return res.status(400).json({ success: false, error: 'ownerUid required to rebuild a match that has no saved record' });

        let candidate = null;
        let backfilled = 0;
        const ballLogIds = [...new Set(ids.concat([matchId, roomId]).filter(Boolean))];

        if (source === 'panelState' || source === 'liveState') {
            let st = body.panelState;
            if (source === 'liveState') {
                st = null;
                for (const id of ballLogIds) {
                    try {
                        const doc = await db.collection('scorvix').doc(id).get();
                        const cs = doc.exists && doc.data() && doc.data().cricketState;
                        if (cs && (cs.battingCard || cs.score)) { st = cs; break; }
                    } catch (e) { /* no doc for this room */ }
                }
            }
            if (!st) return res.status(400).json({ success: false, error: 'No panel state to restore from' });
            candidate = matchRecordFromPanelState(st, { matchId, roomId });

            // Put the deliveries themselves back into the permanent log
            // too — not just the scorecard — so ball-by-ball, player stats
            // and clip linking come back with it. Existing deliveries are
            // matched on (innings, over, ballInOver) and left alone.
            if (body.backfillBalls !== false && ballsCollection) {
                const target = roomId || matchId;
                const have = await ballsCollection.find({ matchId: { $in: ballLogIds } }, { projection: { innings: 1, over: 1, ballInOver: 1 } }).toArray();
                // COUNTS, not presence: a wide and the delivery re-bowled
                // after it legitimately share the same (over, ballInOver),
                // so "have I seen this slot before?" would silently drop
                // the second one. Skip exactly as many as are already
                // stored for each slot, and restore the rest.
                const haveCount = {};
                have.forEach(b => { const k = `${b.innings || 1}|${b.over}|${b.ballInOver}`; haveCount[k] = (haveCount[k] || 0) + 1; });
                const docs = [];
                ballDocsFromPanelState(st, target, ownerUid).forEach((d, i) => {
                    const k = `${d.innings}|${d.over}|${d.ballInOver}`;
                    if (haveCount[k] > 0) { haveCount[k]--; return; }
                    // Position in the panel's own ball log, so a restore
                    // run twice recreates the same uids and the unique
                    // index makes the second run a no-op.
                    docs.push({ ...d, ballUid: `rec-${target}-${d.innings}-${i}` });
                });
                if (docs.length && !dryRun) {
                    try { await ballsCollection.insertMany(docs, { ordered: false }); } catch (e) { /* duplicate uids are the re-run case */ }
                }
                backfilled = docs.length;
            }
        } else if (source === 'balls') {
            if (!ballsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
            const balls = await ballsCollection.find({ matchId: { $in: ballLogIds } }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();
            if (!balls.length) return res.status(400).json({ success: false, error: 'No deliveries logged for this match' });
            candidate = {
                ...(saved || {}),
                ...buildLiveCardsFromBallsArray(balls),
                inningsArchive: inningsArchiveFromBalls(balls, saved && saved.inningsArchive)
            };
        } else if (source === 'version') {
            if (!matchVersionsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
            const { ObjectId } = require('mongodb');
            const v = await matchVersionsCollection.findOne({ _id: new ObjectId(body.versionId) });
            if (!v) return res.status(404).json({ success: false, error: 'Version not found' });
            candidate = v.record;
        } else {
            return res.status(400).json({ success: false, error: 'Unknown source' });
        }

        // Keep the saved record's identity and tournament placement — a
        // restore replaces the CRICKET, never where the match lives.
        const record = {
            ...(saved || {}),
            ...candidate,
            matchId, roomId, ownerUid, leagueKey,
            savedAt: new Date().toISOString(),
            recoveredAt: Date.now(),
            recoveredFrom: source
        };
        delete record._id;

        const before = saved ? footprintTotalBalls(saved) : 0;
        const preview = body.force ? { record, lost: [] } : guardMatchRecordWrite(saved, record);
        if (dryRun) {
            return res.json({
                success: true, dryRun: true, backfilled,
                before, after: footprintTotalBalls(preview.record),
                keptFromSaved: preview.lost.map(l => l.key),
                record: preview.record
            });
        }

        const guard = await writeMatchRecordSafely(
            { ownerUid, leagueKey, matchId },
            record,
            { upsert: true, force: !!body.force, reason: `recovery restore (${source})` }
        );
        await logAuditAction(req.ownerEmail, 'Match recovery restore',
            `Match ${matchId} — restored from ${source}`,
            { ballsHeld: before }, { ballsHeld: footprintTotalBalls(preview.record), backfilledBalls: backfilled },
            { matchId });

        // The public tournament portal caches its payload — drop it so the
        // restored scorecard is visible immediately.
        if (leaguesCollection) {
            const league = await leaguesCollection.findOne({ ownerUid, leagueKey }, { projection: { publicToken: 1 } });
            if (league && league.publicToken) publicTournamentCache.delete(league.publicToken);
        }
        const after = await matchRecordsCollection.findOne({ ownerUid, leagueKey, matchId });
        res.json({
            success: true, backfilled, before, after: footprintTotalBalls(after),
            keptFromSaved: guard.lost.map(l => l.key)
        });
    } catch (err) {
        console.log('Recovery restore error:', err);
        res.status(500).json({ success: false, error: 'Could not restore this match' });
    }
});

// Deliveries and clips that were recorded under a DIFFERENT room id than
// the one the match ended up saved under (the panel was reconnected with
// a new Match ID mid-match, say) are not lost — they are just filed under
// the wrong key. This moves them onto the match they belong to.
adminRouter.post('/cricket/recover/relink', async (req, res) => {
    if (!ballsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const from = safeMatchId((req.body && req.body.fromMatchId) || '');
    const to = safeMatchId((req.body && req.body.toMatchId) || '');
    const dryRun = !!(req.body && req.body.dryRun);
    if (!from || !to || from === to) return res.status(400).json({ success: false, error: 'Two different match ids are required' });
    try {
        const balls = await ballsCollection.countDocuments({ matchId: from });
        const clips = clipsCollection ? await clipsCollection.countDocuments({ matchId: from }) : 0;
        if (dryRun) return res.json({ success: true, dryRun: true, balls, clips });

        // originalMatchId is kept on every moved document so this is
        // reversible — nothing here throws away where the data came from.
        await ballsCollection.updateMany({ matchId: from }, { $set: { matchId: to, originalMatchId: from, relinkedAt: Date.now() } });
        if (clipsCollection) await clipsCollection.updateMany({ matchId: from }, { $set: { matchId: to, originalMatchId: from, relinkedAt: Date.now() } });

        const rec = await matchRecordsCollection.findOne({ $or: [{ matchId: to }, { roomId: to }] });
        if (rec && rec.ownerUid) await syncMatchRecordFromBalls(rec.ownerUid, to, { force: false, reason: 'recovery relink' });
        await logAuditAction(req.ownerEmail, 'Match recovery relink', `${balls} deliveries and ${clips} clips moved from ${from} to ${to}`, { from }, { to }, { matchId: to });
        res.json({ success: true, balls, clips });
    } catch (err) {
        console.log('Recovery relink error:', err);
        res.status(500).json({ success: false, error: 'Could not relink this data' });
    }
});

// Everything the ball log holds that looks like a delivery the operator
// undid and re-scored (see findRescoredDeliveries), with the totals as they
// are now and as they would be once those rows are taken out. Read-only.
adminRouter.get('/cricket/recover/rescored', async (req, res) => {
    if (!ballsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const ids = [...new Set([safeMatchId(req.query.matchId || ''), safeMatchId(req.query.roomId || '')].filter(Boolean))];
        if (!ids.length) return res.status(400).json({ success: false, error: 'matchId or roomId required' });
        const saved = await matchRecordsCollection.findOne({ $or: [{ matchId: { $in: ids } }, { roomId: { $in: ids } }] });
        const lookupIds = [...new Set(ids.concat(saved ? [saved.matchId, saved.roomId] : []).filter(Boolean))];
        const balls = await ballsCollection.find({ matchId: { $in: lookupIds } }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();

        const superseded = findRescoredDeliveries(balls);
        const dropIds = new Set(superseded.map(s => String(s.ball._id)));
        const now = buildLiveCardsFromBallsArray(balls);
        const after = buildLiveCardsFromBallsArray(balls.filter(b => !dropIds.has(String(b._id))));

        res.json({
            success: true,
            total: balls.length,
            candidates: superseded.map(s => ({
                ballId: String(s.ball._id),
                innings: s.ball.innings || 1,
                over: s.ball.over,
                ballInOver: s.ball.ballInOver,
                kind: s.ball.kind,
                runs: s.ball.runs,
                striker: s.ball.striker,
                bowler: s.ball.bowler,
                wicket: !!s.ball.dismissal,
                at: s.ball.timestamp || null,
                keptInstead: {
                    kind: s.keptInstead.kind, runs: s.keptInstead.runs,
                    striker: s.keptInstead.striker, wicket: !!s.keptInstead.dismissal,
                    at: s.keptInstead.timestamp || null
                }
            })),
            now: { scoreA: now.scoreA, scoreB: now.scoreB },
            after: { scoreA: after.scoreA, scoreB: after.scoreB }
        });
    } catch (err) {
        console.log('Rescored-delivery scan error:', err);
        res.status(500).json({ success: false, error: 'Could not scan the ball log' });
    }
});

// Moves the chosen deliveries out of the ball log into ballsArchive and
// rebuilds the saved scorecard from what is left. Nothing is destroyed: the
// rows are kept in full (with why and when), and the scorecard as it stands
// is versioned first like every other write.
adminRouter.post('/cricket/recover/drop-balls', async (req, res) => {
    if (!ballsCollection || !ballsArchiveCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const body = req.body || {};
    const ballIds = Array.isArray(body.ballIds) ? body.ballIds : [];
    if (!ballIds.length) return res.status(400).json({ success: false, error: 'Nothing selected' });
    try {
        const { ObjectId } = require('mongodb');
        const oids = ballIds.map(id => { try { return new ObjectId(String(id)); } catch (e) { return null; } }).filter(Boolean);
        if (!oids.length) return res.status(400).json({ success: false, error: 'Bad delivery ids' });

        const docs = await ballsCollection.find({ _id: { $in: oids } }).toArray();
        if (!docs.length) return res.status(404).json({ success: false, error: 'Those deliveries are not in the ball log' });

        const matchId = safeMatchId(body.matchId || docs[0].matchId);
        await ballsArchiveCollection.insertMany(docs.map(d => ({
            ...d, _id: undefined, originalBallId: String(d._id),
            archivedAt: Date.now(), archivedBy: req.ownerEmail,
            reason: body.reason || 'undone / re-scored delivery removed from the ball log'
        })), { ordered: false });
        const del = await ballsCollection.deleteMany({ _id: { $in: docs.map(d => d._id) } });

        // Rebuild from what is left. force, because this is a deliberate
        // shrink — the whole point is that the total comes DOWN.
        const rec = await matchRecordsCollection.findOne({ $or: [{ matchId }, { roomId: matchId }] });
        const ownerUid = (rec && rec.ownerUid) || docs[0].ownerUid;
        if (ownerUid) await syncMatchRecordFromBalls(ownerUid, matchId, { force: true, reason: 'removed undone deliveries' });

        await logAuditAction(req.ownerEmail, 'Removed undone deliveries',
            `Match ${matchId} — ${del.deletedCount} deliveries moved to ballsArchive`,
            docs.map(d => ({ innings: d.innings, over: d.over, ballInOver: d.ballInOver, kind: d.kind, runs: d.runs, striker: d.striker })),
            null, { matchId });

        const left = await ballsCollection.find({ matchId }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();
        const cards = buildLiveCardsFromBallsArray(left);
        // syncMatchRecordFromBalls rebuilds the cards but deliberately never
        // touches the innings list (the panel owns it during a live match).
        // After a clean-up it has to come down with the totals, or the
        // scorecard's own header keeps quoting the removed runs.
        if (rec) {
            await matchRecordsCollection.updateOne(
                { _id: rec._id },
                { $set: { inningsArchive: inningsArchiveFromBalls(left, rec.inningsArchive) } }
            );
        }
        res.json({ success: true, removed: del.deletedCount, remaining: left.length, scoreA: cards.scoreA, scoreB: cards.scoreB });
    } catch (err) {
        console.log('Drop-balls error:', err);
        res.status(500).json({ success: false, error: 'Could not remove those deliveries' });
    }
});

// The result line and a declaration are the operator's call, not something
// a ball log can know — an innings closed at 241/4 looks identical whether
// it was declared or all out for the last pair. Set them by hand here.
adminRouter.post('/cricket/recover/set-result', async (req, res) => {
    if (!matchRecordsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const body = req.body || {};
    try {
        const ids = [...new Set([safeMatchId(body.matchId || ''), safeMatchId(body.roomId || '')].filter(Boolean))];
        const saved = await matchRecordsCollection.findOne({ $or: [{ matchId: { $in: ids } }, { roomId: { $in: ids } }] });
        if (!saved) return res.status(404).json({ success: false, error: 'Match not found' });

        const patch = {};
        if (body.winningTeam !== undefined) patch.winningTeam = body.winningTeam; // 'A' | 'B' | 'TIE' | 'DRAW' | null
        if (body.matchResultText !== undefined) patch.matchResultText = String(body.matchResultText || '');
        // Per-innings declaration flags, e.g. { "2": true } — the scorecard
        // reads these off inningsArchive.
        if (body.declared && typeof body.declared === 'object') {
            const archive = (saved.inningsArchive || []).map(i => ({ ...i }));
            Object.keys(body.declared).forEach(no => {
                const entry = archive.find(i => Number(i.no) === Number(no));
                if (entry) entry.declared = !!body.declared[no];
            });
            patch.inningsArchive = archive;
        }
        if (!Object.keys(patch).length) return res.status(400).json({ success: false, error: 'Nothing to set' });

        await versionMatchRecord(saved, 'result set by hand', { forced: true });
        await matchRecordsCollection.updateOne({ _id: saved._id }, { $set: patch });
        await logAuditAction(req.ownerEmail, 'Match result set by hand', `Match ${saved.matchId}`, {
            winningTeam: saved.winningTeam || null, matchResultText: saved.matchResultText || null
        }, patch, { matchId: saved.matchId });
        if (leaguesCollection) {
            const league = await leaguesCollection.findOne({ ownerUid: saved.ownerUid, leagueKey: saved.leagueKey }, { projection: { publicToken: 1 } });
            if (league && league.publicToken) publicTournamentCache.delete(league.publicToken);
        }
        res.json({ success: true, patch });
    } catch (err) {
        console.log('Set-result error:', err);
        res.status(500).json({ success: false, error: 'Could not set the result' });
    }
});

// Everything the clean-up has taken out of this match's ball log, newest
// first. The clean-up's rule (two legal deliveries in one over.ball slot,
// the last one wins) is right for a re-score but not for every case — an
// older panel could mislabel the delivery that ends an over, which puts two
// genuine balls in one slot. So what it removed stays listed, and goes back
// one tick at a time.
adminRouter.get('/cricket/recover/archived', async (req, res) => {
    if (!ballsArchiveCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const ids = [...new Set([safeMatchId(req.query.matchId || ''), safeMatchId(req.query.roomId || '')].filter(Boolean))];
        if (!ids.length) return res.status(400).json({ success: false, error: 'matchId or roomId required' });
        const saved = await matchRecordsCollection.findOne({ $or: [{ matchId: { $in: ids } }, { roomId: { $in: ids } }] });
        const lookupIds = [...new Set(ids.concat(saved ? [saved.matchId, saved.roomId] : []).filter(Boolean))];
        const rows = await ballsArchiveCollection.find({ matchId: { $in: lookupIds } }).sort({ archivedAt: -1, innings: 1, over: 1, ballInOver: 1 }).limit(300).toArray();
        res.json({
            success: true,
            archived: rows.map(r => ({
                archiveId: String(r._id),
                innings: r.innings || 1, over: r.over, ballInOver: r.ballInOver,
                kind: r.kind, runs: r.runs, striker: r.striker, bowler: r.bowler,
                wicket: !!r.dismissal, at: r.timestamp || null,
                archivedAt: r.archivedAt, reason: r.reason || ''
            }))
        });
    } catch (err) {
        console.log('Archived-deliveries fetch error:', err);
        res.status(500).json({ success: false, error: 'Could not read the archive' });
    }
});

// Puts archived deliveries back into the ball log and rebuilds the
// scorecard. The reverse of drop-balls, row for row.
adminRouter.post('/cricket/recover/restore-balls', async (req, res) => {
    if (!ballsCollection || !ballsArchiveCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const archiveIds = Array.isArray(req.body && req.body.archiveIds) ? req.body.archiveIds : [];
    if (!archiveIds.length) return res.status(400).json({ success: false, error: 'Nothing selected' });
    try {
        const { ObjectId } = require('mongodb');
        const oids = archiveIds.map(id => { try { return new ObjectId(String(id)); } catch (e) { return null; } }).filter(Boolean);
        const rows = await ballsArchiveCollection.find({ _id: { $in: oids } }).toArray();
        if (!rows.length) return res.status(404).json({ success: false, error: 'Those deliveries are not in the archive' });

        const matchId = safeMatchId((req.body && req.body.matchId) || rows[0].matchId);
        const docs = rows.map(r => {
            const { _id, originalBallId, archivedAt, archivedBy, reason, ...ball } = r;
            // A fresh uid, so putting a row back can never collide with the
            // unique index on a ballUid it carried the first time around.
            return { ...ball, ballUid: `back-${String(_id)}` };
        });
        await ballsCollection.insertMany(docs, { ordered: false });
        await ballsArchiveCollection.deleteMany({ _id: { $in: rows.map(r => r._id) } });

        const rec = await matchRecordsCollection.findOne({ $or: [{ matchId }, { roomId: matchId }] });
        const ownerUid = (rec && rec.ownerUid) || rows[0].ownerUid;
        if (ownerUid) await syncMatchRecordFromBalls(ownerUid, matchId, { force: true, reason: 'put archived deliveries back' });

        const left = await ballsCollection.find({ matchId }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();
        if (rec) {
            await matchRecordsCollection.updateOne(
                { _id: rec._id },
                { $set: { inningsArchive: inningsArchiveFromBalls(left, rec.inningsArchive) } }
            );
        }
        const cards = buildLiveCardsFromBallsArray(left);
        await logAuditAction(req.ownerEmail, 'Put archived deliveries back', `Match ${matchId} — ${docs.length} deliveries`, null,
            docs.map(d => ({ innings: d.innings, over: d.over, ballInOver: d.ballInOver, kind: d.kind, runs: d.runs })), { matchId });
        res.json({ success: true, restored: docs.length, scoreA: cards.scoreA, scoreB: cards.scoreB });
    } catch (err) {
        console.log('Restore-balls error:', err);
        res.status(500).json({ success: false, error: 'Could not put those deliveries back' });
    }
});


// Pushes a corrected scorecard into the room the match was broadcast under,
// so the panel and any live /cricket-scorecard?room=… page stop showing the
// old copy. See panelStateFromMatchRecord above for why this is safe only
// on a match that is finished.
adminRouter.post('/cricket/recover/push-live', async (req, res) => {
    if (!matchRecordsCollection || !ballsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const ids = [...new Set([safeMatchId((req.body && req.body.matchId) || ''), safeMatchId((req.body && req.body.roomId) || '')].filter(Boolean))];
        if (!ids.length) return res.status(400).json({ success: false, error: 'matchId or roomId required' });
        const rec = await matchRecordsCollection.findOne({ $or: [{ matchId: { $in: ids } }, { roomId: { $in: ids } }] });
        if (!rec) return res.status(404).json({ success: false, error: 'Match not found' });
        const roomId = safeMatchId(rec.roomId || rec.matchId);
        if (!roomId) return res.status(400).json({ success: false, error: 'This match has no broadcast room' });

        const lookupIds = [...new Set([rec.matchId, rec.roomId].filter(Boolean))];
        const balls = await ballsCollection.find({ matchId: { $in: lookupIds } }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();

        const room = `room-${roomId}`;
        const roomState = await getRoomState(room);
        const next = panelStateFromMatchRecord(rec, balls, roomState.cricketState);
        publishFreeze.holdRoom(room, roomState);
        roomState.cricketState = next;
        emitCricketState(room, next);
        try {
            await db.collection('scorvix').doc(roomId).set({ cricketState: next }, { merge: true });
        } catch (e) {
            console.log('push-live Firestore write error:', e.message || e);
        }
        await logAuditAction(req.ownerEmail, 'Pushed corrected scorecard to the live room', `Match ${rec.matchId} → room ${roomId}`, null,
            { scoreA: rec.scoreA, scoreB: rec.scoreB, balls: balls.length }, { matchId: rec.matchId });
        res.json({ success: true, roomId, balls: balls.length, scoreA: rec.scoreA, scoreB: rec.scoreB });
    } catch (err) {
        console.log('push-live error:', err);
        res.status(500).json({ success: false, error: 'Could not update the live room' });
    }
});


// Which overs are short of deliveries, and by how many (see
// findIncompleteOvers), so a missing ball can be put back where it actually
// belongs instead of being guessed at.
adminRouter.get('/cricket/recover/gaps', async (req, res) => {
    if (!ballsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const ids = [...new Set([safeMatchId(req.query.matchId || ''), safeMatchId(req.query.roomId || '')].filter(Boolean))];
        if (!ids.length) return res.status(400).json({ success: false, error: 'matchId or roomId required' });
        const saved = await matchRecordsCollection.findOne({ $or: [{ matchId: { $in: ids } }, { roomId: { $in: ids } }] });
        const lookupIds = [...new Set(ids.concat(saved ? [saved.matchId, saved.roomId] : []).filter(Boolean))];
        const balls = await ballsCollection.find({ matchId: { $in: lookupIds } }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();
        res.json({ success: true, gaps: findIncompleteOvers(balls), total: balls.length });
    } catch (err) {
        console.log('Gap scan error:', err);
        res.status(500).json({ success: false, error: 'Could not scan for missing deliveries' });
    }
});

// Puts one delivery back into the log by hand. Deliberately plain: it takes
// exactly what a delivery is (innings, over, ball, kind, runs, who faced it,
// who bowled it), stamps it as added by the owner, and rebuilds. Use it for
// a ball the log never received, not for editing one it has — that is what
// the correction tools are for.
adminRouter.post('/cricket/recover/add-ball', async (req, res) => {
    if (!ballsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const b = req.body || {};
    try {
        const ids = [...new Set([safeMatchId(b.matchId || ''), safeMatchId(b.roomId || '')].filter(Boolean))];
        const saved = await matchRecordsCollection.findOne({ $or: [{ matchId: { $in: ids } }, { roomId: { $in: ids } }] });
        if (!saved) return res.status(404).json({ success: false, error: 'Match not found' });
        if (saved.importSource) return res.status(409).json({ success: false, code: 'IMPORTED_SCORECARD', error: 'This match was imported from a scorecard — it has no ball-by-ball log to add to.' });
        const target = safeMatchId(saved.roomId || saved.matchId);

        const innings = Math.max(1, parseInt(b.innings, 10) || 1);
        const over = Math.max(0, parseInt(b.over, 10) || 0);
        const ballInOver = Math.max(1, parseInt(b.ballInOver, 10) || 1);
        const kind = String(b.kind || '0');
        const runs = Math.max(0, parseInt(b.runs, 10) || 0);
        const striker = personName(b.striker);
        const nonStriker = personName(b.nonStriker);
        const bowler = personName(b.bowler);
        if (!striker || !bowler) return res.status(400).json({ success: false, error: 'A delivery needs a striker and a bowler' });

        const battingTeam = b.battingTeam === 'B' ? 'B' : (b.battingTeam === 'A' ? 'A' : ((saved.inningsArchive || []).find(i => Number(i.no) === innings) || {}).team || 'A');
        const doc = {
            matchId: target,
            ownerUid: saved.ownerUid || null,
            innings, over, ballInOver, kind, runs,
            battingTeam: battingTeam === 'B' ? 'B' : 'A',
            striker, strikerKey: playerKey(striker),
            nonStriker, nonStrikerKey: playerKey(nonStriker),
            bowler, bowlerKey: playerKey(bowler),
            dismissal: null,
            timestamp: Number(b.timestamp) || Date.now(),
            addedByOwnerAt: Date.now(),
            addedBy: req.ownerEmail,
            ballUid: `manual-${target}-${innings}-${over}-${ballInOver}-${Date.now()}`
        };
        await ballsCollection.insertOne(doc);
        if (saved.ownerUid) await syncMatchRecordFromBalls(saved.ownerUid, target, { force: true, reason: 'delivery added by hand' });

        const left = await ballsCollection.find({ matchId: target }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();
        await matchRecordsCollection.updateOne({ _id: saved._id }, { $set: { inningsArchive: inningsArchiveFromBalls(left, saved.inningsArchive) } });
        const cards = buildLiveCardsFromBallsArray(left);
        await logAuditAction(req.ownerEmail, 'Delivery added by hand',
            `Match ${saved.matchId} — innings ${innings}, ${over}.${ballInOver} (${kind}, ${runs})`, null, doc, { matchId: saved.matchId });
        res.json({ success: true, scoreA: cards.scoreA, scoreB: cards.scoreB });
    } catch (err) {
        console.log('Add-ball error:', err);
        res.status(500).json({ success: false, error: 'Could not add that delivery' });
    }
});

adminRouter.get('/dashboard', async (req, res) => {
    try {
        const [userList, leagueCount, matchCount, ballCount, templateCount, logEventCount] = await Promise.all([
            admin.auth().listUsers(1000).catch(() => ({ users: [] })),
            leaguesCollection ? leaguesCollection.countDocuments() : 0,
            matchesCollection ? matchesCollection.countDocuments() : 0,
            ballsCollection ? ballsCollection.countDocuments() : 0,
            templatesCollection ? templatesCollection.countDocuments() : 0,
            db.collection('analytics_logs').get().then(s => s.size).catch(() => 0)
        ]);
        const users = userList.users || [];
        const now = Date.now();
        const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;
        const newUsers30d = users.filter(u => new Date(u.metadata.creationTime).getTime() > now - THIRTY_DAYS).length;
        const activeUsers30d = users.filter(u => u.metadata.lastSignInTime && new Date(u.metadata.lastSignInTime).getTime() > now - THIRTY_DAYS).length;
        res.json({
            success: true,
            totalUsers: users.length,
            newUsers30d,
            activeUsers30d,
            disabledUsers: users.filter(u => u.disabled).length,
            leagues: leagueCount,
            matches: matchCount,
            ballsLogged: ballCount,
            templates: templateCount,
            activityEvents: logEventCount,
            liveConnections: io.engine.clientsCount
        });
    } catch (err) {
        console.log('Admin dashboard error:', err);
        res.status(500).json({ success: false, error: 'Could not load dashboard' });
    }
});

// ---- Users ----
adminRouter.get('/users', async (req, res) => {
    try {
        const pageToken = req.query.pageToken || undefined;
        const result = await admin.auth().listUsers(50, pageToken);
        res.json({
            success: true,
            nextPageToken: result.pageToken || null,
            users: result.users.map(u => ({
                uid: u.uid, email: u.email, displayName: u.displayName || null,
                photoURL: u.photoURL || null, disabled: u.disabled,
                createdAt: u.metadata.creationTime, lastSignInAt: u.metadata.lastSignInTime || null
            }))
        });
    } catch (err) {
        console.log('Admin users list error:', err);
        res.status(500).json({ success: false, error: 'Could not load users' });
    }
});

adminRouter.get('/users/search', async (req, res) => {
    const email = (req.query.email || '').trim();
    if (!email) return res.status(400).json({ success: false, error: 'email required' });
    try {
        const u = await admin.auth().getUserByEmail(email);
        res.json({ success: true, user: { uid: u.uid, email: u.email, displayName: u.displayName || null, photoURL: u.photoURL || null, disabled: u.disabled, createdAt: u.metadata.creationTime, lastSignInAt: u.metadata.lastSignInTime || null } });
    } catch (err) {
        res.status(404).json({ success: false, error: 'No user with that email' });
    }
});

adminRouter.post('/users/:uid/disable', async (req, res) => {
    if (req.params.uid === req.ownerUid) return res.status(400).json({ success: false, error: "You can't disable your own owner account" });
    try {
        await admin.auth().updateUser(req.params.uid, { disabled: true });
        await logAuditAction(req.ownerEmail, 'Suspend user', req.params.uid, { disabled: false }, { disabled: true });
        res.json({ success: true });
    } catch (err) {
        console.log('Disable user error:', err);
        res.status(500).json({ success: false, error: 'Could not disable user' });
    }
});

adminRouter.post('/users/:uid/enable', async (req, res) => {
    try {
        await admin.auth().updateUser(req.params.uid, { disabled: false });
        await logAuditAction(req.ownerEmail, 'Reactivate user', req.params.uid, { disabled: true }, { disabled: false });
        res.json({ success: true });
    } catch (err) {
        console.log('Enable user error:', err);
        res.status(500).json({ success: false, error: 'Could not enable user' });
    }
});

adminRouter.delete('/users/:uid', async (req, res) => {
    if (req.params.uid === req.ownerUid) return res.status(400).json({ success: false, error: "You can't delete your own owner account" });
    try {
        await admin.auth().deleteUser(req.params.uid);
        await logAuditAction(req.ownerEmail, 'Delete user', req.params.uid, null, null);
        res.json({ success: true });
    } catch (err) {
        console.log('Delete user error:', err);
        res.status(500).json({ success: false, error: 'Could not delete user' });
    }
});

// ---- Broadcasting / Templates ----
adminRouter.get('/templates', async (req, res) => {
    if (!templatesCollection) return res.json({ success: true, templates: [] });
    try {
        const templates = (await templatesCollection.find({}).sort({ createdAt: -1 }).toArray()).map(normalizeTemplate);
        res.json({ success: true, templates });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Could not load templates' });
    }
});

// A template ("sport") can have MULTIPLE overlays but keeps a single panel.
// Older docs only have a flat `overlayCode` string (no `overlays` array) —
// normalizeTemplate() upgrades those in-memory so every other route can
// assume `overlays` is always an array.
function normalizeTemplate(doc) {
    if (!doc) return doc;
    if (!Array.isArray(doc.overlays)) {
        doc.overlays = doc.overlayCode
            ? [{ id: 'default', name: 'Default', code: doc.overlayCode, published: true, createdAt: doc.createdAt || Date.now() }]
            : [];
    }
    return doc;
}

adminRouter.post('/templates', async (req, res) => {
    const { sportName, sportIcon, panelCode, overlayCode } = req.body || {};
    if (!sportName) return res.status(400).json({ success: false, error: 'sportName required' });
    if (!templatesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const slug = String(sportName).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    try {
        const existing = await templatesCollection.findOne({ slug });
        const now = Date.now();
        const overlays = existing ? normalizeTemplate(existing).overlays : [];
        // First save (or re-save with overlay code present) seeds/updates the
        // "Default" overlay so the simple 2-textarea flow keeps working as-is.
        if (overlayCode) {
            const defaultIdx = overlays.findIndex(o => o.id === 'default');
            const defaultOverlay = { id: 'default', name: 'Default', code: overlayCode, published: true, createdAt: now };
            if (defaultIdx >= 0) overlays[defaultIdx] = { ...overlays[defaultIdx], code: overlayCode }; else overlays.unshift(defaultOverlay);
        }
        const doc = {
            name: sportName.trim(), icon: sportIcon || '🎯', slug,
            panelCode: panelCode !== undefined ? panelCode : (existing ? existing.panelCode : ''),
            overlays,
            published: existing ? existing.published : true,
            createdAt: existing ? existing.createdAt : now,
            updatedAt: now
        };
        await templatesCollection.updateOne({ slug }, { $set: doc, $unset: { overlayCode: '' } }, { upsert: true });
        await logAuditAction(req.ownerEmail, existing ? 'Update template' : 'Create template', slug, null, { name: doc.name });
        res.json({ success: true, template: doc });
    } catch (err) {
        console.log('Create template error:', err);
        res.status(500).json({ success: false, error: 'Could not save template' });
    }
});

// ---- Overlays (multiple per sport) ----
adminRouter.post('/templates/:slug/overlays', async (req, res) => {
    if (!templatesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const { name, code } = req.body || {};
    if (!name || !name.trim()) return res.status(400).json({ success: false, error: 'Overlay name required' });
    try {
        const doc = normalizeTemplate(await templatesCollection.findOne({ slug: req.params.slug }));
        if (!doc) return res.status(404).json({ success: false, error: 'Template not found' });
        const overlay = { id: crypto.randomUUID(), name: name.trim(), code: code || '', published: true, createdAt: Date.now() };
        doc.overlays.push(overlay);
        await templatesCollection.updateOne({ slug: req.params.slug }, { $set: { overlays: doc.overlays, updatedAt: Date.now() } });
        await logAuditAction(req.ownerEmail, 'Add overlay', req.params.slug, null, { overlay: overlay.name });
        res.json({ success: true, overlay });
    } catch (err) {
        console.log('Add overlay error:', err);
        res.status(500).json({ success: false, error: 'Could not add overlay' });
    }
});

adminRouter.put('/templates/:slug/overlays/:overlayId', async (req, res) => {
    if (!templatesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const { name, code, published } = req.body || {};
    try {
        const doc = normalizeTemplate(await templatesCollection.findOne({ slug: req.params.slug }));
        if (!doc) return res.status(404).json({ success: false, error: 'Template not found' });
        const idx = doc.overlays.findIndex(o => o.id === req.params.overlayId);
        if (idx < 0) return res.status(404).json({ success: false, error: 'Overlay not found' });
        if (name !== undefined) doc.overlays[idx].name = name.trim();
        if (code !== undefined) doc.overlays[idx].code = code;
        if (published !== undefined) doc.overlays[idx].published = !!published;
        await templatesCollection.updateOne({ slug: req.params.slug }, { $set: { overlays: doc.overlays, updatedAt: Date.now() } });
        await logAuditAction(req.ownerEmail, 'Update overlay', req.params.slug, null, { overlay: doc.overlays[idx].name });
        res.json({ success: true, overlay: doc.overlays[idx] });
    } catch (err) {
        console.log('Update overlay error:', err);
        res.status(500).json({ success: false, error: 'Could not update overlay' });
    }
});

adminRouter.delete('/templates/:slug/overlays/:overlayId', async (req, res) => {
    if (!templatesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        const doc = normalizeTemplate(await templatesCollection.findOne({ slug: req.params.slug }));
        if (!doc) return res.status(404).json({ success: false, error: 'Template not found' });
        const overlays = doc.overlays.filter(o => o.id !== req.params.overlayId);
        await templatesCollection.updateOne({ slug: req.params.slug }, { $set: { overlays, updatedAt: Date.now() } });
        await logAuditAction(req.ownerEmail, 'Delete overlay', req.params.slug, null, null);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Could not delete overlay' });
    }
});

// ---- Duplicate (clone a whole sport + its overlays under a new name) ----
adminRouter.post('/templates/:slug/duplicate', async (req, res) => {
    if (!templatesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const { newName, newIcon } = req.body || {};
    if (!newName || !newName.trim()) return res.status(400).json({ success: false, error: 'New name required' });
    try {
        const src = normalizeTemplate(await templatesCollection.findOne({ slug: req.params.slug }));
        if (!src) return res.status(404).json({ success: false, error: 'Template not found' });
        const slug = String(newName).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
        const existing = await templatesCollection.findOne({ slug });
        if (existing) return res.status(409).json({ success: false, error: 'A template with that name already exists' });
        const now = Date.now();
        const doc = {
            name: newName.trim(), icon: newIcon || src.icon, slug,
            panelCode: src.panelCode || '',
            overlays: (src.overlays || []).map(o => ({ ...o, id: crypto.randomUUID() })),
            published: false, createdAt: now, updatedAt: now,
            duplicatedFrom: src.slug
        };
        await templatesCollection.insertOne(doc);
        await logAuditAction(req.ownerEmail, 'Duplicate template', slug, null, { from: src.slug, name: doc.name });
        res.json({ success: true, template: doc });
    } catch (err) {
        console.log('Duplicate template error:', err);
        res.status(500).json({ success: false, error: 'Could not duplicate template' });
    }
});

adminRouter.post('/templates/:slug/publish', async (req, res) => {
    if (!templatesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const published = !!(req.body && req.body.published);
    try {
        await templatesCollection.updateOne({ slug: req.params.slug }, { $set: { published } });
        await logAuditAction(req.ownerEmail, published ? 'Publish template' : 'Unpublish template', req.params.slug, { published: !published }, { published });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Could not update template' });
    }
});

adminRouter.delete('/templates/:slug', async (req, res) => {
    if (!templatesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        await templatesCollection.deleteOne({ slug: req.params.slug });
        await logAuditAction(req.ownerEmail, 'Delete template', req.params.slug, null, null);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Could not delete template' });
    }
});
// Kept for backward-compat with any existing client code calling the
// old (previously missing) route name.
adminRouter.post('/delete-template', async (req, res) => {
    if (!templatesCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    try {
        await templatesCollection.deleteOne({ slug: req.body.slug });
        await logAuditAction(req.ownerEmail, 'Delete template', req.body.slug, null, null);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Could not delete template' });
    }
});

// ---- Cricket Data ----
adminRouter.get('/cricket', async (req, res) => {
    try {
        // 🩹 matchCount now comes from matchRecordsCollection (one doc per
        // match) via a cheap grouped count, instead of projecting the whole
        // `matches` array out of every league doc just to read its .length —
        // that used to mean this single admin page load pulled every match
        // any of the last 50 active owners had ever saved.
        const [leagues, matchCounts, recentMatches, ballCount] = await Promise.all([
            leaguesCollection ? leaguesCollection.find({}).project({ ownerUid: 1, leagueKey: 1, displayName: 1, updatedAt: 1, liveMatches: 1, sport: 1, completed: 1, statusOverride: 1 }).sort({ updatedAt: -1 }).limit(50).toArray() : [],
            matchRecordsCollection ? matchRecordsCollection.aggregate([
                { $match: { upcoming: { $ne: true } } },
                { $group: { _id: { ownerUid: '$ownerUid', leagueKey: '$leagueKey' }, count: { $sum: 1 } } }
            ]).toArray() : [],
            matchesCollection ? matchesCollection.find({}).sort({ recordingStartedAt: -1 }).limit(50).toArray() : [],
            ballsCollection ? ballsCollection.countDocuments() : 0
        ]);
        const countKey = (ownerUid, leagueKey) => `${ownerUid}::${leagueKey}`;
        const countMap = new Map(matchCounts.map(c => [countKey(c._id.ownerUid, c._id.leagueKey), c.count]));
        const tournaments = leagues.map(l => {
            const matchCount = countMap.get(countKey(l.ownerUid, l.leagueKey)) || 0;
            const isLive = !!(l.liveMatches && l.liveMatches.length > 0);
            // Same status computation as the public /api/public/tournaments
            // route, so what the admin panel shows/edits matches what
            // visitors actually see on index.html.
            const publicStatus = l.statusOverride || (isLive ? 'live' : (l.completed ? 'completed' : (matchCount > 0 ? 'ongoing' : 'upcoming')));
            return {
                leagueKey: l.leagueKey, displayName: l.displayName || l.leagueKey,
                ownerUid: l.ownerUid, matchCount, updatedAt: l.updatedAt || null,
                sport: l.sport || 'cricket', publicStatus, statusOverride: l.statusOverride || null
            };
        });
        res.json({ success: true, tournaments, recentMatches, totalBallsLogged: ballCount });
    } catch (err) {
        console.log('Admin cricket data error:', err);
        res.status(500).json({ success: false, error: 'Could not load cricket data' });
    }
});

// ---- Analytics ----
adminRouter.get('/analytics', async (req, res) => {
    try {
        const snap = await db.collection('analytics_logs').get();
        const byDay = {};
        const byAction = {};
        const byOverlay = {};
        snap.forEach(doc => {
            const d = doc.data();
            const day = (d.time || '').split(',')[0] || 'Unknown';
            byDay[day] = (byDay[day] || 0) + 1;
            byAction[d.action || 'Unknown'] = (byAction[d.action || 'Unknown'] || 0) + 1;
            if (d.action === 'Overlay Opened') byOverlay[d.overlay || 'Unknown'] = (byOverlay[d.overlay || 'Unknown'] || 0) + 1;
        });
        res.json({
            success: true,
            totalEvents: snap.size,
            byDay: Object.entries(byDay).map(([date, count]) => ({ date, count })).slice(-30),
            byAction: Object.entries(byAction).map(([action, count]) => ({ action, count })),
            byOverlay: Object.entries(byOverlay).map(([overlay, count]) => ({ overlay, count })).sort((a, b) => b.count - a.count)
        });
    } catch (err) {
        console.log('Admin analytics error:', err);
        res.status(500).json({ success: false, error: 'Could not load analytics' });
    }
});

// ---- System Health ----
const SERVER_STARTED_AT = Date.now();
adminRouter.get('/system-health', async (req, res) => {
    let mongoOk = false;
    try { if (mongoDb) { await mongoDb.command({ ping: 1 }); mongoOk = true; } } catch (e) { mongoOk = false; }
    let firestoreOk = false;
    try { await db.collection('analytics_logs').limit(1).get(); firestoreOk = true; } catch (e) { firestoreOk = false; }
    let pendingClipRetries = 0;
    try { if (clipsCollection) pendingClipRetries = await clipsCollection.countDocuments({ status: 'RETRY_PENDING' }); } catch (e) { /* best effort */ }
    res.json({
        success: true,
        uptimeSeconds: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
        mongoConnected: mongoOk,
        firestoreConnected: firestoreOk,
        websocketConnections: io.engine.clientsCount,
        pendingClipRetries,
        driveUploadConfigured: !!driveClient,
        driveServiceAccountEmail: DRIVE_SERVICE_ACCOUNT_EMAIL || null,
        memoryUsageMb: Math.round(process.memoryUsage().rss / 1024 / 1024)
    });
});

// ---- Audit Logs ----
adminRouter.get('/audit-logs', async (req, res) => {
    if (!auditLogsCollection) return res.json({ success: true, logs: [] });
    try {
        const logs = await auditLogsCollection.find({}).sort({ timestamp: -1 }).limit(200).toArray();
        res.json({ success: true, logs });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Could not load audit logs' });
    }
});

// ---- Settings (safe global config only — one doc) ----
adminRouter.get('/settings', async (req, res) => {
    if (!settingsCollection) return res.json({ success: true, settings: {} });
    try {
        const doc = await settingsCollection.findOne({ _id: 'global' });
        res.json({ success: true, settings: (doc && doc.values) || {} });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Could not load settings' });
    }
});

adminRouter.post('/settings', async (req, res) => {
    if (!settingsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const values = (req.body && req.body.values) || {};
    try {
        const before = await settingsCollection.findOne({ _id: 'global' });
        await settingsCollection.updateOne({ _id: 'global' }, { $set: { values, updatedAt: Date.now() } }, { upsert: true });
        await logAuditAction(req.ownerEmail, 'Update settings', 'global', (before && before.values) || {}, values);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Could not save settings' });
    }
});

// ---- 🔟 Homepage Top 10 — the owner sets a sport's tournaments and their
// order (at most ten; an empty list gives the ranking by matches played
// back). Owner only (adminRouter → requireOwner); shown to everyone at once.
adminRouter.post('/top10', async (req, res) => {
    if (!settingsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const body = req.body || {};
    const sport = String(body.sport || '');
    if (!HOMEPAGE_SPORTS.has(sport)) return res.status(400).json({ success: false, error: 'Unknown sport' });
    if (!Array.isArray(body.tokens) || body.tokens.length > 10) return res.status(400).json({ success: false, error: 'Pick at most ten tournaments' });
    const tokens = cleanTop10Tokens(body.tokens);
    if (tokens.length !== body.tokens.length) return res.status(400).json({ success: false, error: 'A tournament in that list is not valid' });
    try {
        const prev = (await getHomeTop10())[sport] || [];
        const update = tokens.length
            ? { $set: { [`lists.${sport}`]: tokens, updatedAt: Date.now() } }
            : { $unset: { [`lists.${sport}`]: '' }, $set: { updatedAt: Date.now() } };
        await settingsCollection.updateOne({ _id: HOME_TOP10_ID }, update, { upsert: true });
        publicTournamentsListCache = null;
        await logAuditAction(req.ownerEmail, 'Set homepage Top 10', sport, prev.join(',') || 'automatic', tokens.join(',') || 'automatic');
        res.json({ success: true, sport, tokens });
    } catch (err) {
        console.log('Set homepage Top 10 error:', err);
        res.status(500).json({ success: false, error: 'Could not save the Top 10' });
    }
});

// ---- ▶️ Homepage "Latest streams" — add any YouTube video, take one off,
// put a removed one back. Owner only (adminRouter → requireOwner); every
// change shows on the homepage at once (the cached list is dropped).
adminRouter.post('/streams', async (req, res) => {
    if (!settingsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const body = req.body || {};
    const pasted = String(body.url || '').trim();
    const videoId = youTubeVideoId(pasted) || (YOUTUBE_ID_RE.test(pasted) ? pasted : '');
    if (!videoId) return res.status(400).json({ success: false, error: 'Paste a YouTube video link (youtube.com/watch?v=… or youtu.be/…)' });
    const title = cleanStreamText(body.title, 120) || await youTubeTitle(videoId);
    const item = { videoId, state: 'added', wasAdded: true, title, label: cleanStreamText(body.label, 80), tournament: '', at: Date.now(), by: req.ownerEmail };
    try {
        await settingsCollection.updateOne({ _id: STREAM_PICKS_ID }, { $set: { [`items.${videoId}`]: item, updatedAt: Date.now() } }, { upsert: true });
        publicTournamentsListCache = null;
        await logAuditAction(req.ownerEmail, 'Add homepage stream', videoId, null, { title: item.title, label: item.label });
        res.json({ success: true, stream: { videoId, title: item.title, label: item.label, at: item.at } });
    } catch (err) {
        console.log('Add homepage stream error:', err);
        res.status(500).json({ success: false, error: 'Could not add the video' });
    }
});

adminRouter.post('/streams/:videoId/hide', async (req, res) => {
    if (!settingsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const videoId = String(req.params.videoId || '');
    if (!YOUTUBE_ID_RE.test(videoId)) return res.status(400).json({ success: false, error: 'Not a YouTube video id' });
    const body = req.body || {};
    try {
        const doc = await settingsCollection.findOne({ _id: STREAM_PICKS_ID });
        const prev = (doc && doc.items && doc.items[videoId]) || null;
        const item = {
            videoId, state: 'hidden', wasAdded: !!(prev && prev.wasAdded),
            title: (prev && prev.title) || cleanStreamText(body.title, 120),
            label: (prev && prev.label) || cleanStreamText(body.label, 80),
            tournament: (prev && prev.tournament) || cleanStreamText(body.tournament, 120),
            at: Date.now(), by: req.ownerEmail
        };
        await settingsCollection.updateOne({ _id: STREAM_PICKS_ID }, { $set: { [`items.${videoId}`]: item, updatedAt: Date.now() } }, { upsert: true });
        publicTournamentsListCache = null;
        await logAuditAction(req.ownerEmail, 'Remove homepage stream', videoId, prev ? prev.state : 'shown', 'hidden', { title: item.title });
        res.json({ success: true });
    } catch (err) {
        console.log('Remove homepage stream error:', err);
        res.status(500).json({ success: false, error: 'Could not remove the video' });
    }
});

adminRouter.post('/streams/:videoId/restore', async (req, res) => {
    if (!settingsCollection) return res.status(503).json({ success: false, error: 'Database not configured' });
    const videoId = String(req.params.videoId || '');
    if (!YOUTUBE_ID_RE.test(videoId)) return res.status(400).json({ success: false, error: 'Not a YouTube video id' });
    try {
        const doc = await settingsCollection.findOne({ _id: STREAM_PICKS_ID });
        const prev = (doc && doc.items && doc.items[videoId]) || null;
        if (prev && prev.state === 'hidden') {
            // a video the owner had added comes back as added; one from a
            // match simply stops being hidden
            const update = prev.wasAdded
                ? { $set: { [`items.${videoId}.state`]: 'added', [`items.${videoId}.at`]: Date.now(), updatedAt: Date.now() } }
                : { $unset: { [`items.${videoId}`]: '' }, $set: { updatedAt: Date.now() } };
            await settingsCollection.updateOne({ _id: STREAM_PICKS_ID }, update);
            publicTournamentsListCache = null;
            await logAuditAction(req.ownerEmail, 'Restore homepage stream', videoId, 'hidden', prev.wasAdded ? 'added' : 'shown', { title: prev.title || '' });
        }
        res.json({ success: true });
    } catch (err) {
        console.log('Restore homepage stream error:', err);
        res.status(500).json({ success: false, error: 'Could not restore the video' });
    }
});

app.use('/api/admin', adminRouter);

// ================================================================
// 🔀 MERGE TOURNAMENTS (/merge-tournaments) — folds one tournament (the
// source) into another of the same account (the destination), reconciles
// player IDs the user confirms, checks the result and only then deletes the
// source. The engine is tournament-merge.js; this section is its door.
//
// WHO: exactly chhayajeeth@gmail.com and workallsportslive@gmail.com (the
// list is fixed in tournament-merge.js), checked on EVERY call against a
// verified Firebase ID token — never a client-supplied email or uid. Merge
// rights are separate from viewing rights: a merged destination stays as
// public or private as it was, and everyone who could see it sees the
// merged matches; nobody gains any other permission from this.
// ================================================================
async function initTournamentMerge() {
    try {
        tournamentMergesCollection = mongoDb.collection('tournamentMerges');
        tournamentMergeBackupsCollection = mongoDb.collection('tournamentMergeBackups');
        tournamentMergeLocksCollection = mongoDb.collection('tournamentMergeLocks');
        await tournamentMergesCollection.createIndex({ idempotencyKey: 1 }, { unique: true, sparse: true });
        await tournamentMergesCollection.createIndex({ ownerUid: 1, createdAt: -1 });
        await tournamentMergesCollection.createIndex({ 'source.publicToken': 1, status: 1 });
        await tournamentMergesCollection.createIndex({ status: 1 });
        await tournamentMergeBackupsCollection.createIndex({ opId: 1, coll: 1 });
        const { ObjectId } = require('mongodb');
        tournamentMerge = TournamentMerge.createTournamentMerge({
            db: {
                leagues: leaguesCollection, records: matchRecordsCollection, balls: ballsCollection, clips: clipsCollection,
                players: playersCollection, panelStates: matchPanelStatesCollection,
                merges: tournamentMergesCollection, backups: tournamentMergeBackupsCollection, locks: tournamentMergeLocksCollection
            },
            playerKey, computePointsTable, computeLeaderboards, playedMatches, footprintTotalBalls, versionMatchRecord,
            effectiveIsPrivate, getVerifiedEmailForUid, getUidForEmail, detectSportFromName,
            ownerEmail: OWNER_EMAIL, authorizedCreatorEmails: AUTHORIZED_CREATOR_EMAILS, singleMatchesLeagueKey: SINGLE_MATCHES_LEAGUE_KEY,
            invalidateTournamentCaches, invalidateClipsCache, repointPlayerIdCache, forgetPlayerIdCache, logAuditAction,
            toObjectId: (s) => (/^[0-9a-f]{24}$/i.test(String(s)) ? new ObjectId(String(s)) : s),
            log: (...a) => console.log(...a)
        });
        const cut = await tournamentMerge.recoverInterrupted();
        if (cut) console.log(`🔀 ${cut} tournament merge(s) were cut off by a restart — resume or roll back from /merge-tournaments`);
    } catch (e) {
        console.log('Tournament merge init error (merging disabled):', e.message || e);
        tournamentMerge = null;
    }
}

// Every /api/tournament-merge/* call. 401 = no / unverifiable sign-in,
// 403 = signed in, but not one of the two merge accounts.
async function requireMergeAccess(req, res, next) {
    const idToken = extractIdToken(req);
    if (!idToken) return res.status(401).json({ success: false, error: 'Sign in required' });
    const decoded = await verifyIdTokenFull(idToken);
    if (!decoded || !decoded.uid) return res.status(401).json({ success: false, error: 'Your sign-in could not be verified — sign in again' });
    if (decoded.email_verified === false || !TournamentMerge.isMergeAdminEmail(decoded.email)) {
        return res.status(403).json({ success: false, error: 'Access Denied' });
    }
    req.mergeViewer = { email: String(decoded.email).trim().toLowerCase(), uid: decoded.uid };
    next();
}

// While a merge holds a tournament, writes that would race it are refused
// for the few seconds it takes: anything on the source, and on the
// destination its tournament-wide settings and the matches the merge
// rewrites. Everything else — a live destination match included — goes on.
function mergeLockResponse(res, ownerUid, leagueKey, matchId) {
    const lock = tournamentMerge ? tournamentMerge.lockFor(ownerUid, leagueKey) : null;
    if (!lock) return false;
    if (lock.role === 'dest' && matchId !== undefined && !(lock.matchIds && lock.matchIds.has(String(matchId)))) return false;
    res.status(423).json({ success: false, code: 'TOURNAMENT_MERGE_IN_PROGRESS', error: 'This tournament is being merged right now — try again in a minute' });
    return true;
}

// An old public link of a tournament that was merged into another points at
// the destination — but only for someone allowed to see the destination (a
// private destination stays exactly as invisible as before).
async function mergedTournamentRedirect(req, token) {
    if (!tournamentMerge) return null;
    try {
        const hop = await tournamentMerge.aliasForToken(token);
        if (!hop || !hop.doc || !hop.doc.publicToken) return null;
        const isPrivate = await isPrivateLeagueDoc(hop.doc);
        if (isPrivate) {
            const requesterEmail = await verifiedRequesterEmail(req);
            if (!isPrivateCreatorEmail(requesterEmail)) return null;
        }
        return { token: hop.doc.publicToken, matchIdMap: hop.matchIdMap || {}, isPrivate };
    } catch (e) {
        return null;
    }
}
// The page routes can't see a signed-in viewer (no ID token on a page
// load), so they only redirect to a PUBLIC destination; the page's own API
// call handles the private case.
async function mergedTournamentPageRedirect(req, token) {
    if (!tournamentMerge || !leaguesCollection) return null;
    try {
        if (await leaguesCollection.findOne({ publicToken: token }, { projection: { _id: 1 } })) return null;
        const moved = await mergedTournamentRedirect(req, token);
        return moved && !moved.isPrivate ? moved : null;
    } catch (e) {
        return null;
    }
}

const mergeRouter = express.Router();
mergeRouter.use(requireMergeAccess);
function mergeReady(res) {
    if (tournamentMerge) return true;
    res.status(503).json({ success: false, error: 'Database not configured' });
    return false;
}
function mergeFail(res, err, what) {
    const status = (err && err.status) || 500;
    if (status >= 500) console.log(`Tournament merge (${what}) error:`, err);
    const body = { success: false, error: status >= 500 ? `Could not ${what}` : err.message };
    ['code', 'opId', 'blockers', 'errors'].forEach(k => { if (err && err[k] !== undefined) body[k] = err[k]; });
    res.status(status).json(body);
}
mergeRouter.get('/access', (req, res) => res.json({ success: true, allowed: true, email: req.mergeViewer.email }));
mergeRouter.get('/tournaments', async (req, res) => {
    if (!mergeReady(res)) return;
    try { res.json({ success: true, tournaments: await tournamentMerge.listTournaments(req.mergeViewer) }); }
    catch (err) { mergeFail(res, err, 'load tournaments'); }
});
mergeRouter.get('/tournaments/:ownerUid/:leagueKey', async (req, res) => {
    if (!mergeReady(res)) return;
    try { res.json({ success: true, tournament: await tournamentMerge.tournamentSummary(req.mergeViewer, { ownerUid: req.params.ownerUid, leagueKey: req.params.leagueKey }) }); }
    catch (err) { mergeFail(res, err, 'load the tournament'); }
});
mergeRouter.post('/analyze', async (req, res) => {
    if (!mergeReady(res)) return;
    try { res.json(Object.assign({ success: true }, await tournamentMerge.analyze(req.mergeViewer, req.body || {}))); }
    catch (err) { mergeFail(res, err, 'analyze the merge'); }
});
mergeRouter.post('/execute', async (req, res) => {
    if (!mergeReady(res)) return;
    try { res.status(202).json(Object.assign({ success: true }, await tournamentMerge.execute(req.mergeViewer, req.body || {}))); }
    catch (err) { mergeFail(res, err, 'start the merge'); }
});
mergeRouter.get('/ops/:opId', async (req, res) => {
    if (!mergeReady(res)) return;
    try { res.json({ success: true, op: await tournamentMerge.getOp(req.mergeViewer, req.params.opId) }); }
    catch (err) { mergeFail(res, err, 'load the merge'); }
});
mergeRouter.post('/ops/:opId/resume', async (req, res) => {
    if (!mergeReady(res)) return;
    try { res.json({ success: true, op: await tournamentMerge.resume(req.mergeViewer, req.params.opId) }); }
    catch (err) { mergeFail(res, err, 'resume the merge'); }
});
mergeRouter.post('/ops/:opId/rollback', async (req, res) => {
    if (!mergeReady(res)) return;
    try { res.json({ success: true, op: await tournamentMerge.rollback(req.mergeViewer, req.params.opId) }); }
    catch (err) { mergeFail(res, err, 'roll the merge back'); }
});
mergeRouter.post('/ops/:opId/undo-players', async (req, res) => {
    if (!mergeReady(res)) return;
    try { res.json({ success: true, op: await tournamentMerge.undoPlayers(req.mergeViewer, req.params.opId) }); }
    catch (err) { mergeFail(res, err, 'undo the player changes'); }
});
mergeRouter.post('/ops/:opId/cleanup', async (req, res) => {
    if (!mergeReady(res)) return;
    try { res.json({ success: true, op: await tournamentMerge.retryCleanup(req.mergeViewer, req.params.opId) }); }
    catch (err) { mergeFail(res, err, 'finish the clean-up'); }
});
mergeRouter.get('/history', async (req, res) => {
    if (!mergeReady(res)) return;
    try { res.json({ success: true, merges: await tournamentMerge.history(req.mergeViewer) }); }
    catch (err) { mergeFail(res, err, 'load merge history'); }
});
app.use('/api/tournament-merge', mergeRouter);

// ================================================================
// 🧬 PLAYER MERGE & MANAGEMENT — chhayajeeth@gmail.com only (fixed in
// player-identity.js, not an environment variable). Correct a player's name
// everywhere, or replace duplicate identities of one person with the master
// Player ID — previewed, staged, verified, rolled back on failure, and
// reversible from Merge History. Opened from the Owner Control Center's
// Tournaments (Tournament Manager): /admin → Player Merge & Management.
// ================================================================
async function initPlayerIdentity() {
    try {
        playerIdentityOpsCollection = mongoDb.collection('playerIdentityOps');
        playerIdentityBackupsCollection = mongoDb.collection('playerIdentityBackups');
        playerIdentityLocksCollection = mongoDb.collection('playerIdentityLocks');
        playerTombstonesCollection = mongoDb.collection('playerTombstones');
        await playerIdentityOpsCollection.createIndex({ ownerUid: 1, createdAt: -1 });
        await playerIdentityOpsCollection.createIndex({ status: 1 });
        await playerIdentityBackupsCollection.createIndex({ opId: 1, coll: 1, key: 1 });
        await playerTombstonesCollection.createIndex({ ownerUid: 1, playerId: 1 }, { unique: true });
        await playerTombstonesCollection.createIndex({ playerId: 1 });
        playerIdentity = PlayerIdentity.createPlayerIdentity({
            db: {
                players: playersCollection, teams: teamsCollection, records: matchRecordsCollection, balls: ballsCollection, clips: clipsCollection,
                leagues: leaguesCollection, panelStates: matchPanelStatesCollection, commentary: importedCommentaryCollection,
                ops: playerIdentityOpsCollection, backups: playerIdentityBackupsCollection, locks: playerIdentityLocksCollection, tombstones: playerTombstonesCollection
            },
            playerKey, computeLeaderboards, versionMatchRecord,
            authorizedCreatorEmails: AUTHORIZED_CREATOR_EMAILS, getUidForEmail,
            invalidateTournamentCaches, invalidateClipsCache, forgetPlayerIdCache, repointPlayerIdCache, logAuditAction,
            isTournamentLocked: (ownerUid, leagueKey) => !!(tournamentMerge && tournamentMerge.lockFor(ownerUid, leagueKey)),
            rooms: playerIdentityRooms,
            log: (...a) => console.log(...a)
        });
        const cut = await playerIdentity.recoverInterrupted();
        if (cut) console.log(`🧬 ${cut} player operation(s) were cut off by a restart — every document was put back`);
    } catch (e) {
        console.log('Player Merge & Management init error (disabled):', e.message || e);
        playerIdentity = null;
    }
}
// The live room of a match (the panel / overlay / /cricket-scorecard?room=
// copy): read without creating it, written in memory, in Firestore, and to
// anyone watching it.
const playerIdentityRooms = {
    async read(roomId) {
        const room = `room-${roomId}`;
        if (roomStates[room] && roomStates[room].cricketState) return roomStates[room].cricketState;
        try {
            const doc = await db.collection('scorvix').doc(roomId).get();
            return doc && doc.exists ? (doc.data().cricketState || null) : null;
        } catch (e) { return null; }
    },
    async write(roomId, cricketState) {
        const room = `room-${roomId}`;
        if (roomStates[room]) { publishFreeze.holdRoom(room, roomStates[room]); roomStates[room].cricketState = cricketState; }
        else if (publishFreeze.isFrozen()) publishFreeze.holdRoom(room, { cricketState: await playerIdentityRooms.read(roomId) });
        try { await db.collection('scorvix').doc(roomId).set({ cricketState }, { merge: true }); } catch (e) { console.log('Player identity room write error:', e.message || e); }
        try { emitCricketState(room, cricketState); } catch (e) { /* nobody watching */ }
    }
};
// A match the operation is rewriting refuses a save for those seconds.
function playerIdentityLockResponse(res, ownerUid, matchId, roomId) {
    if (!playerIdentity) return false;
    const hit = playerIdentity.lockFor(ownerUid, matchId) || (roomId ? playerIdentity.lockFor(ownerUid, roomId) : null);
    if (!hit) return false;
    res.status(423).json({ success: false, code: 'PLAYER_IDENTITY_IN_PROGRESS', error: 'A player correction is updating this match right now — save again in a few seconds' });
    return true;
}
// Every /api/player-identity/* call: 401 = no / unverifiable sign-in,
// 403 = signed in, but not chhayajeeth@gmail.com.
async function requirePlayerIdentityAdmin(req, res, next) {
    const idToken = extractIdToken(req);
    if (!idToken) return res.status(401).json({ success: false, error: 'Sign in required' });
    const decoded = await verifyIdTokenFull(idToken);
    if (!decoded || !decoded.uid) return res.status(401).json({ success: false, error: 'Your sign-in could not be verified — sign in again' });
    if (decoded.email_verified === false || !PlayerIdentity.isIdentityAdminEmail(decoded.email)) {
        return res.status(403).json({ success: false, error: 'Access Denied' });
    }
    req.identityViewer = { email: String(decoded.email).trim().toLowerCase(), uid: decoded.uid };
    next();
}
const identityRouter = express.Router();
identityRouter.use(requirePlayerIdentityAdmin);
function identityReady(res) {
    if (playerIdentity) return true;
    res.status(503).json({ success: false, error: 'Database not configured' });
    return false;
}
function identityFail(res, err, what) {
    const status = (err && err.status) || 500;
    if (status >= 500) console.log(`Player Merge & Management (${what}) error:`, err);
    const body = { success: false, error: status >= 500 ? `Could not ${what}` : err.message };
    ['code', 'changed'].forEach(k => { if (err && err[k] !== undefined) body[k] = err[k]; });
    res.status(status).json(body);
}
const identityRoute = (method, path, what, fn) => identityRouter[method](path, async (req, res) => {
    if (!identityReady(res)) return;
    try { res.json({ success: true, ...(await fn(req)) }); }
    catch (err) { identityFail(res, err, what); }
});
identityRoute('get', '/access', 'check access', async (req) => ({ allowed: true, email: req.identityViewer.email }));
identityRoute('get', '/accounts', 'load the accounts', (req) => playerIdentity.accounts(req.identityViewer));
identityRoute('get', '/overview', 'load the players', (req) => playerIdentity.overview(req.identityViewer, req.query));
identityRoute('get', '/search', 'search the players', (req) => playerIdentity.search(req.identityViewer, req.query));
identityRoute('get', '/player/:playerId', 'load the player', (req) => playerIdentity.player(req.identityViewer, { ...req.query, playerId: req.params.playerId }));
identityRoute('post', '/preview', 'preview the change', (req) => playerIdentity.preview(req.identityViewer, req.body || {}));
identityRoute('post', '/execute', 'start the change', (req) => playerIdentity.execute(req.identityViewer, req.body || {}));
identityRoute('get', '/ops', 'load the history', (req) => playerIdentity.listOps(req.identityViewer, req.query));
identityRoute('get', '/ops/:opId', 'load the operation', (req) => playerIdentity.getOp(req.identityViewer, req.params.opId));
identityRoute('post', '/ops/:opId/rollback', 'roll the change back', (req) => playerIdentity.rollback(req.identityViewer, req.params.opId));
app.use('/api/player-identity', identityRouter);

// ================================================================
// 📷 IMPORT SCORECARD FROM PHOTOS — chhayajeeth@gmail.com only.
// Photos of a finished match's scorecard (CricHeroes, MCA website…) are
// read (Claude, when ANTHROPIC_API_KEY is set), corrected by the owner and
// saved into a tournament as an ordinary completed match record. See
// scorecard-import.js. Imported matches carry `importSource` and have no
// ball-by-ball log: the rebuild-from-balls paths above leave them alone.
// ================================================================
async function initScorecardImport() {
    try {
        scorecardImportsCollection = mongoDb.collection('scorecardImports');
        scorecardImportPhotosCollection = mongoDb.collection('scorecardImportPhotos');
        importedCommentaryCollection = mongoDb.collection('importedCommentary');
        await scorecardImportsCollection.createIndex({ status: 1, updatedAt: -1 });
        // unfinished drafts and their photos clean themselves up after 30 days
        await scorecardImportsCollection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
        await scorecardImportPhotosCollection.createIndex({ draftId: 1 });
        await scorecardImportPhotosCollection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
        scorecardImport = ScorecardImport.createScorecardImport({
            db: {
                leagues: leaguesCollection, records: matchRecordsCollection, players: playersCollection, teams: teamsCollection,
                imports: scorecardImportsCollection, photos: scorecardImportPhotosCollection, commentary: importedCommentaryCollection
            },
            playerKey, computePointsTable, computeLeaderboards, playedMatches,
            resolvePlayerId, resolvePlayerIdExplicit, saveTeamRecord, forgetPlayerIdCache,
            writeMatchRecord: (filter, rec) => writeMatchRecordSafely(filter, rec, { upsert: true, reason: 'scorecard import' }),
            ensureLeaguePublicToken, invalidateTournamentCaches, logAuditAction,
            mergeLocked: (ownerUid, leagueKey) => !!(tournamentMerge && tournamentMerge.lockFor(ownerUid, leagueKey)),
            singleMatchesLeagueKey: SINGLE_MATCHES_LEAGUE_KEY,
            extractor: {
                available: () => !!process.env.ANTHROPIC_API_KEY,
                scorecard: (photos, hints) => ScorecardExtract.extractScorecard(photos, hints, { apiKey: process.env.ANTHROPIC_API_KEY }),
                commentary: (photos, hints) => ScorecardExtract.extractCommentary(photos, hints, { apiKey: process.env.ANTHROPIC_API_KEY })
            },
            log: (...a) => console.log(...a)
        });
        const cut = await scorecardImport.recoverInterrupted();
        if (cut) console.log(`📷 ${cut} scorecard import step(s) were cut off by a restart`);
    } catch (e) {
        console.log('Scorecard import init error (import disabled):', e.message || e);
        scorecardImport = null;
    }
}
// 401 = no / unverifiable sign-in, 403 = signed in as anyone but the owner.
async function requireScorecardImportAccess(req, res, next) {
    const idToken = extractIdToken(req);
    if (!idToken) return res.status(401).json({ success: false, error: 'Sign in required' });
    const decoded = await verifyIdTokenFull(idToken);
    if (!decoded || !decoded.uid) return res.status(401).json({ success: false, error: 'Your sign-in could not be verified — sign in again' });
    if (decoded.email_verified === false || String(decoded.email || '').trim().toLowerCase() !== String(OWNER_EMAIL).trim().toLowerCase()) {
        return res.status(403).json({ success: false, error: 'Access Denied' });
    }
    req.importViewer = { email: String(decoded.email).trim().toLowerCase(), uid: decoded.uid };
    next();
}
// Ball-by-ball tools refuse a match that has no ball log by design.
async function importedScorecardResponse(res, matchId) {
    if (!matchRecordsCollection) return false;
    const id = safeMatchId(matchId);
    if (!id) return false;
    const rec = await matchRecordsCollection.findOne({ $or: [{ matchId: id }, { roomId: id }] }, { projection: { importSource: 1 } });
    if (!rec || !rec.importSource) return false;
    res.status(409).json({ success: false, code: 'IMPORTED_SCORECARD', error: 'This match was imported from a scorecard — it has no ball-by-ball log to edit.' });
    return true;
}
const importRouter = express.Router();
importRouter.use(requireScorecardImportAccess);
function importReady(res) {
    if (scorecardImport) return true;
    res.status(503).json({ success: false, error: 'Database not configured' });
    return false;
}
function importFail(res, err, what) {
    const status = (err && err.status) || 500;
    if (status >= 500) console.log(`Scorecard import (${what}) error:`, err);
    const body = { success: false, error: status >= 500 && !(err && err.code) ? `Could not ${what}` : (err && err.message) || `Could not ${what}` };
    ['code', 'issues', 'verification'].forEach(k => { if (err && err[k] !== undefined) body[k] = err[k]; });
    res.status(status).json(body);
}
const importRoute = (what, fn) => async (req, res) => {
    if (!importReady(res)) return;
    try { await fn(req, res); } catch (err) { importFail(res, err, what); }
};
importRouter.get('/access', (req, res) => res.json({ success: true, allowed: true, email: req.importViewer.email }));
importRouter.get('/config', (req, res) => res.json({ success: true, reader: !!(scorecardImport && scorecardImport.readerAvailable()), model: ScorecardExtract.MODEL }));
importRouter.get('/tournaments', importRoute('load tournaments', async (req, res) => res.json({ success: true, tournaments: await scorecardImport.listTournaments(req.importViewer) })));
importRouter.get('/tournaments/:ownerUid/:leagueKey', importRoute('load the tournament', async (req, res) => res.json(Object.assign({ success: true }, await scorecardImport.tournamentContext(req.importViewer, req.params.ownerUid, req.params.leagueKey)))));
importRouter.get('/drafts', importRoute('load imports', async (req, res) => res.json({ success: true, drafts: await scorecardImport.listDrafts(req.importViewer) })));
importRouter.post('/drafts', importRoute('start the import', async (req, res) => res.status(201).json({ success: true, draft: await scorecardImport.createDraft(req.importViewer, req.body || {}) })));
importRouter.get('/drafts/:id', importRoute('load the import', async (req, res) => res.json({ success: true, draft: await scorecardImport.getDraft(req.importViewer, req.params.id) })));
importRouter.patch('/drafts/:id', importRoute('save the changes', async (req, res) => res.json({ success: true, draft: await scorecardImport.updateDraft(req.importViewer, req.params.id, req.body || {}) })));
importRouter.delete('/drafts/:id', importRoute('discard the import', async (req, res) => res.json(Object.assign({ success: true }, await scorecardImport.deleteDraft(req.importViewer, req.params.id)))));
importRouter.post('/drafts/:id/photos', express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '7mb' }), importRoute('add the photo', async (req, res) => {
    res.status(201).json({ success: true, draft: await scorecardImport.addPhoto(req.importViewer, req.params.id, req.query || {}, Buffer.isBuffer(req.body) ? req.body : null) });
}));
importRouter.put('/drafts/:id/photos', importRoute('arrange the photos', async (req, res) => res.json({ success: true, draft: await scorecardImport.updatePhotos(req.importViewer, req.params.id, (req.body || {}).photos) })));
importRouter.get('/drafts/:id/photos/:photoId', importRoute('load the photo', async (req, res) => {
    const ph = await scorecardImport.getPhoto(req.importViewer, req.params.id, req.params.photoId);
    res.set('Content-Type', ph.mediaType);
    res.set('Cache-Control', 'private, no-store');
    res.send(ph.data);
}));
importRouter.post('/drafts/:id/read', importRoute('read the photos', async (req, res) => res.status(202).json({ success: true, draft: await scorecardImport.startRead(req.importViewer, req.params.id, req.body || {}) })));
importRouter.post('/drafts/:id/analyze', importRoute('check the scorecard', async (req, res) => res.json(Object.assign({ success: true }, await scorecardImport.analyze(req.importViewer, req.params.id)))));
importRouter.post('/drafts/:id/commit', importRoute('save the match', async (req, res) => {
    const out = await scorecardImport.commit(req.importViewer, req.params.id, req.body || {});
    res.status(out.duplicate ? 200 : 201).json(Object.assign({ success: true }, out));
}));
importRouter.get('/history', importRoute('load import history', async (req, res) => res.json({ success: true, imports: await scorecardImport.history(req.importViewer) })));
importRouter.use((err, req, res, next) => {
    if (err && err.type === 'entity.too.large') return res.status(413).json({ success: false, error: 'That is too large to upload.' });
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ success: false, error: 'Bad request' });
    next(err);
});
app.use('/api/scorecard-import', importRouter);


// These pages get redeployed often (every panel/overlay update), but browsers
// and any CDN in front of Render will otherwise cache an HTML response and
// keep serving it after a fresh deploy — looking exactly like "the update
// didn't go live" even though the server has the new file. Force revalidation
// on every load so a normal reload always sees the current deployed file.
function sendHtmlNoCache(res, filePath) {
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(filePath);
}

// Routes
app.get('/', (req, res) => sendHtmlNoCache(res, __dirname + '/index.html'));
// 🛡️ Owner Admin Portal shell. This always serves the static page — it
// contains no data. Every real fact it shows comes from an authenticated
// call to /api/admin/*, which requireOwner enforces server-side above.
// A non-owner opening this URL sees the page's own "Access Denied" state,
// not any admin data.
app.get('/admin', (req, res) => sendHtmlNoCache(res, __dirname + '/admin.html'));
// 🛟 Recovery Centre — finds every surviving copy of a match (this
// browser's panel state and undo snapshots, the delivery log, the room's
// last live state, earlier saved versions) and puts it back together.
// The page shell is public; every server call inside it is owner-only.
app.get('/recover', (req, res) => sendHtmlNoCache(res, __dirname + '/match-recovery.html'));
// 🔀 Merge Tournaments wizard. The page shell is public; every call inside it
// goes to /api/tournament-merge/*, which requireMergeAccess guards.
app.get('/merge-tournaments', (req, res) => sendHtmlNoCache(res, __dirname + '/tournament-merge.html'));
// 📷 Import Scorecard from Photos. The page shell is public; every call inside
// it goes to /api/scorecard-import/*, which only chhayajeeth@gmail.com passes.
app.get('/import-scorecard', (req, res) => sendHtmlNoCache(res, __dirname + '/scorecard-import.html'));
app.get('/overlay', (req, res) => sendHtmlNoCache(res, __dirname + '/overlay.html'));
app.get('/tt-templates', (req, res) => sendHtmlNoCache(res, __dirname + '/tt-templates.html'));
app.get('/tt-panel', (req, res) => sendHtmlNoCache(res, __dirname + '/tt-panel.html'));
app.get('/tt-matchintro', (req, res) => sendHtmlNoCache(res, __dirname + '/tt-matchintro.html'));
app.get('/tt-matchintro-panel', (req, res) => sendHtmlNoCache(res, __dirname + '/tt-matchintro-panel.html'));
app.get('/tt-lowerthird', (req, res) => sendHtmlNoCache(res, __dirname + '/tt-lowerthird.html'));
app.get('/tt-lowerthird-panel', (req, res) => sendHtmlNoCache(res, __dirname + '/tt-lowerthird-panel.html'));
app.get('/cricket-templates', (req, res) => sendHtmlNoCache(res, __dirname + '/cricket-templates.html'));
app.get('/cricket-overlay', (req, res) => sendHtmlNoCache(res, __dirname + '/cricket-overlay.html'));
app.get('/cricket-panel', (req, res) => sendHtmlNoCache(res, __dirname + '/cricket-panel.html'));
app.get('/cricket-overlay2', (req, res) => sendHtmlNoCache(res, __dirname + '/cricket-overlay2.html'));
app.get('/cricket-panel2', (req, res) => sendHtmlNoCache(res, __dirname + '/cricket-panel2.html'));
app.get('/cricket-scorecard', (req, res) => sendHtmlNoCache(res, __dirname + '/cricket-scorecard.html'));
app.get('/highlight-studio', (req, res) => sendHtmlNoCache(res, __dirname + '/highlight-studio.html'));
// 🎞️ Match Break Highlights — the operator page (opened from the Cricket
// Panel's Output column) and, for its PREVIEW ONLY player, the same
// graphics page the Clipper Helper serves to vMix. The clipper-helper/
// folder itself stays private: only these three public files are served.
app.get('/cricket-break-highlights', (req, res) => sendHtmlNoCache(res, __dirname + '/cricket-break-highlights.html'));
app.get('/break-graphics/graphics', (req, res) => sendHtmlNoCache(res, __dirname + '/clipper-helper/break-graphics.html'));
app.get('/break-graphics/labels.js', (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('application/javascript').sendFile(__dirname + '/clipper-helper/break-labels.js'); });
app.get('/break-graphics/fonts/BigShoulders-Bold.ttf', (req, res) => { res.set('Cache-Control', 'public, max-age=86400'); res.type('font/ttf').sendFile(__dirname + '/clipper-helper/break-font-BigShoulders-Bold.ttf'); });
app.get('/cricket-overlay3', (req, res) => sendHtmlNoCache(res, __dirname + '/cricket-overlay3.html'));
app.get('/cricket-panel3', (req, res) => sendHtmlNoCache(res, __dirname + '/cricket-panel3.html'));
// 🖥️ LED Screen Output — ground display page. Static shell only; it joins
// the SAME Socket.IO room as the existing scoring panel/overlay (via the
// `uid` query param already handled in io.on('connection') below) and
// listens to the existing 'liveCricketScore' broadcast. No new scoring
// state, no new socket events, no separate match-data source — see
// led-output.html for details. :matchId is read client-side from the URL.
app.get('/led-output/:matchId', (req, res) => sendHtmlNoCache(res, __dirname + '/led-output.html'));

// 🧩 Generic serving routes for sports added via Admin → Broadcasting →
// Add Template (the panelCode/overlayCode the owner pastes in). Cricket /
// Football / Table Tennis keep their own dedicated hardcoded routes above;
// everything else (including brand-new custom sports) is served here
// straight out of the `templates` collection — no code changes needed to
// add a sport. Used for both the real OBS browser-source URLs and the
// Admin "Preview" button.
app.get('/t/:slug/panel', async (req, res) => {
    if (!templatesCollection) return res.status(503).send('Database not configured');
    const doc = await templatesCollection.findOne({ slug: req.params.slug });
    if (!doc) return res.status(404).send('Template not found');
    res.set('Content-Type', 'text/html').send(doc.panelCode || '<!-- No panel code saved for this template yet -->');
});
app.get('/t/:slug/overlay/:overlayId', async (req, res) => {
    if (!templatesCollection) return res.status(503).send('Database not configured');
    const doc = normalizeTemplate(await templatesCollection.findOne({ slug: req.params.slug }));
    if (!doc) return res.status(404).send('Template not found');
    const overlay = doc.overlays.find(o => o.id === req.params.overlayId);
    if (!overlay) return res.status(404).send('Overlay not found');
    res.set('Content-Type', 'text/html').send(overlay.code || '<!-- No overlay code saved yet -->');
});

// 🌐 Public scorecard system — see the "PUBLIC SCORECARD SYSTEM" section
// above for the /api/public/* + /api/league/:name/public-link routes
// these pages call. Both are static shells; all data loads client-side.
app.get('/score/tournament/:token', async (req, res) => {
    // 🔀 an old link of a tournament that was merged into another
    const moved = await mergedTournamentPageRedirect(req, req.params.token);
    if (moved) return res.redirect(302, `/score/tournament/${encodeURIComponent(moved.token)}`);
    sendHtmlNoCache(res, __dirname + '/score-tournament.html');
});
// A specific completed match inside a tournament now reuses the full
// cricket-scorecard.html viewer (same batting/bowling clip icons, Match
// Highlights, comparison charts as a live match) instead of the plainer
// score-tournament.html per-match view — see loadMatchSnapshot()/
// history=1 mode in cricket-scorecard.html.
app.get('/score/tournament/:token/match/:matchId', async (req, res) => {
    const moved = await mergedTournamentPageRedirect(req, req.params.token);
    const qs = moved
        ? new URLSearchParams({ token: moved.token, match: moved.matchIdMap[req.params.matchId] || req.params.matchId, history: '1' })
        : new URLSearchParams({ token: req.params.token, match: req.params.matchId, history: '1' });
    res.redirect(302, `/cricket-scorecard?${qs.toString()}`);
});
// A specific standalone (non-tournament) match now also reuses
// cricket-scorecard.html — if it's finished, history=1 pulls a one-shot
// snapshot via /api/public/match/:id; if it's still being played (that
// endpoint comes back with match:null + a roomId), the page transparently
// falls back to a live socket join instead of showing an error.
app.get('/score/match/:id', (req, res) => {
    const qs = new URLSearchParams({ match: req.params.id, history: '1' });
    res.redirect(302, `/cricket-scorecard?${qs.toString()}`);
});
app.get('/football-matchintro', (req, res) => sendHtmlNoCache(res, __dirname + '/football-matchintro.html'));
app.get('/football-matchintro-panel', (req, res) => sendHtmlNoCache(res, __dirname + '/football-matchintro-panel.html'));

let roomStates = {};
const firestoreWriteTimers = {}; // debounce map: targetId -> timeout handle

// 🏏 A cricket state Firestore refused as too big (a document holds at most
// 1 MiB — a long Test match's ball log passes it): its size in JSON
// characters, per room. Until the state is smaller again (a new match), it is
// not sent again — every ball of the match tried it, and each try cost the
// server the whole state turned into a request, uploaded and refused, on the
// same thread that sends every page its score. (The match itself is kept in
// matchPanelStates — Resume — which has no such limit.)
const firestoreTooBig = new Map();
const isFirestoreTooBig = (err) => /maximum allowed size|exceeds the maximum|too large|too big/i.test(String((err && (err.details || err.message)) || err || ''));
function saveCricketStateToFirestore(targetId, cricketState) {
    const refused = firestoreTooBig.get(targetId);
    if (refused) {
        let n = 0;
        try { n = JSON.stringify(cricketState).length; } catch (e) { return; }
        if (n >= refused) return;
        firestoreTooBig.delete(targetId);
    }
    db.collection("scorvix").doc(targetId).set({ cricketState }, { merge: true }).catch(err => {
        if (isFirestoreTooBig(err)) {
            let n = 0;
            try { n = JSON.stringify(cricketState).length; } catch (e) { n = 0; }
            if (n > 0) {
                if (!firestoreTooBig.has(targetId)) console.log(`Cricket state for ${targetId} is too big for Firestore (${(n / 1e6).toFixed(2)} MB of JSON) — not saved there until it is smaller; Resume keeps it`);
                firestoreTooBig.set(targetId, n);
                return;
            }
        }
        console.log("DB update error:", err);
    });
}

// ================================================================
// 🎬 BROADCAST GRAPHICS — PLAYING XI · TOSS · MATCH INTRO · MANUAL SCORECARDS
// One full-screen graphic per match room at a time, held HERE rather than
// in either panel, so Cricket Panel, Cricket Panel 3 and the overlay all see
// the same thing. A panel sends a command (cricketGraphic); the result is
// kept as roomStates[room].cricketGraphic and sent to the whole room
// (cricketGraphicState) — and again to every socket that connects, so an
// overlay reloaded mid-graphic picks it up where it is, not from the start,
// and a panel opened later shows the right button lit.
// Times are this server's clock (ms); every message carries serverNow so a
// client can place them on its own clock. Every start gets a new seq / gid:
// a stop, skip or duration change names the gid it is meant for, and one
// aimed at an earlier graphic is refused — never applied to a newer one.
// The timer that ends a graphic checks it still belongs to the graphic on
// air. Like the other overlay cards this is a moment of the broadcast, not
// match data: nothing here is written to Firestore or touches cricketState —
// choosing the innings a scorecard shows never moves the scoring innings.
// While any of them is up the overlay keeps the automatic between-overs
// cards back (they wait for the screen, see overFlow.start); they carry on
// at the next over once it is hidden.
// ================================================================
const BCG_TIMING = Object.freeze({
    xiEnterMs: 1500,    // a team's logo, name and lineup settle in…
    xiHoldMs: 10000,    // …then stay fully readable this long, per team (AUTO)
    xiSwapMs: 900,      // team one hands the screen over to team two
    tossEnterMs: 2200,  // the announcement builds; a finite duration counts from here
    introEnterMs: 7200, // the match intro's opening sequence
    cardEnterMs: 1400   // a manual batting / bowling scorecard settles in
});
const BCG_MODES = ['playingXI', 'toss', 'matchIntro', 'scorecard'];
// the graphics with a time on screen (null = Hold until hidden), and the default when none is sent
const BCG_TIMED = { toss: { key: 'toss', enter: 'tossEnterMs', def: 10 }, matchIntro: { key: 'intro', enter: 'introEnterMs', def: null }, scorecard: { key: 'card', enter: 'cardEnterMs', def: null } };
const BCG_TOSS_MAX_SEC = 3600;
// the operator's choices, shared by every panel of the match: which innings
// a manual scorecard shows (null = the live one) and how long each graphic stays
// xiLook: the Playing XI as NAMES (the numbered bars) or PHOTOS (a tile per
// player); null = PHOTOS when a player of the XI has a photo, else NAMES
const BCG_PREF_DEFAULTS = Object.freeze({ innings: null, xiMode: 'auto', xiLook: null, tossDur: 10, introDur: null, cardDur: null, rotateDur: 13 });
// 🔁 ALL INNINGS · NON-STOP: every innings' batting card, then its bowling
// card, one after another and round again until hidden — each card on air
// this long (seconds), counted from the moment it comes up.
const BCG_ROTATE_MIN_SEC = 5, BCG_ROTATE_MAX_SEC = 120, BCG_ROTATE_MAX_CARDS = 8;
function bcgRotateSec(v) {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= BCG_ROTATE_MIN_SEC && n <= BCG_ROTATE_MAX_SEC ? n : undefined;
}
let bcgSeq = Date.now();   // only ever goes up — across restarts too
const bcgTimers = {};      // room -> the timer that ends the graphic on air
function bcgStr(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max || 120); }
function bcgColor(v) { const s = String(v || '').trim(); return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s) ? s : ''; }
function bcgNum(v) { return v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v); }
// a picture the overlay may put in url(): an image data URL, http(s) or a path on this site — nothing that could end the url()
function bcgLogo(v) {
    const s = String(v || '').trim();
    if (!s || s.length > 400000) return '';
    return /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/i.test(s) || /^https?:\/\/[^\s"'()<>\\]+$/i.test(s) || /^\/[^\s"'()<>\\]+$/.test(s) ? s : '';
}
// The Match Intro's centre, as the operator set it: a logo (none, the
// tournament's, or one they uploaded) and a line of their own words in a font
// and colours they picked. Nothing is shown there unless they asked for it.
const BCG_CENTRE_FONTS = ['inter', 'anton', 'oswald', 'bebas', 'montserrat', 'teko', 'playfair', 'hindi'];
function bcgCentre(c) {
    c = c && typeof c === 'object' ? c : {};
    const logo = ['tournament', 'custom'].includes(c.logo) ? c.logo : 'none';
    const logoUrl = logo === 'custom' ? bcgLogo(c.logoUrl) : '';
    const bg = c.bg === 'teams' || c.bg === 'none' ? c.bg : (bcgColor(c.bg) || 'teams');
    return { logo: logo === 'custom' && !logoUrl ? 'none' : logo, logoUrl, text: bcgStr(c.text, 60),
        font: BCG_CENTRE_FONTS.includes(c.font) ? c.font : 'inter', color: bcgColor(c.color) || '#ffffff', bg };
}
function bcgTeam(t) {
    t = t && typeof t === 'object' ? t : {};
    return { name: bcgStr(t.name, 80), short: bcgStr(t.short, 8), color: bcgColor(t.color), logoUrl: bcgLogo(t.logoUrl) };
}
// rows of players as sent, each player once (by id, else by name), their order kept, nothing added
function bcgUnique(list, max, map) {
    const seen = new Set(), out = [];
    (Array.isArray(list) ? list : []).forEach(p => {
        if (!p || typeof p !== 'object' || out.length >= max) return;
        const name = bcgStr(p.name, 60);
        if (!name) return;
        const id = p.id == null ? null : (bcgStr(p.id, 64) || null);
        const key = id ? 'i:' + id : 'n:' + name.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ id, name, ...map(p) });
    });
    return out;
}
// a lineup as saved: its order kept, each player once, nothing added
function bcgPlayers(list) {
    return bcgUnique(list, 30, p => ({ captain: !!p.captain, keeper: !!p.keeper, impact: !!p.impact, photoUrl: bcgLogo(p.photoUrl) }));
}
function bcgInfo(m) {
    m = m && typeof m === 'object' ? m : {};
    return {
        tournament: bcgStr(m.tournament, 90), tournamentLogo: bcgLogo(m.tournamentLogo), tournamentColor: bcgColor(m.tournamentColor), matchTitle: bcgStr(m.matchTitle, 90),
        stage: bcgStr(m.stage, 60), format: bcgStr(m.format, 40), venue: bcgStr(m.venue, 90),
        date: /^\d{4}-\d{2}-\d{2}$/.test(String(m.date || '')) ? String(m.date) : ''
    };
}
const BCG_BAT_STATUS = ['out', 'notout', 'striker', 'nonStriker', 'retired'];
// A manual batting / bowling scorecard: one innings of this match, its real
// figures, and the rest of each side's squad by name only (yet to bat / did
// not bat / did not bowl / not in the XI) — never a made-up figure.
function bcgCleanScorecard(d, info) {
    const kind = d.kind === 'bat' || d.kind === 'bowl' ? d.kind : '';
    if (!kind) return { error: 'Unknown scorecard' };
    const inningsNo = Math.round(Number(d.inningsNo));
    if (!(inningsNo >= 1 && inningsNo <= 4)) return { error: 'Pick an innings first' };
    const batting = bcgTeam(d.batting), bowling = bcgTeam(d.bowling);
    if (!batting.name || !bowling.name) return { error: 'Both teams need a name' };
    const batters = bcgUnique(d.batters, 30, r => ({
        runs: bcgNum(r.runs), balls: bcgNum(r.balls), fours: bcgNum(r.fours), sixes: bcgNum(r.sixes), sr: bcgStr(r.sr, 8),
        howOut: bcgStr(r.howOut, 90), status: BCG_BAT_STATUS.includes(r.status) ? r.status : 'notout'
    }));
    const bowlers = bcgUnique(d.bowlers, 30, r => ({
        overs: bcgStr(r.overs, 8), maidens: bcgNum(r.maidens), runs: bcgNum(r.runs), wickets: bcgNum(r.wickets), econ: bcgStr(r.econ, 8),
        dots: bcgNum(r.dots), wides: bcgNum(r.wides), noBalls: bcgNum(r.noBalls), current: !!r.current
    }));
    if (kind === 'bat' && !batters.length) return { error: 'No batting in this innings yet' };
    if (kind === 'bowl' && !bowlers.length) return { error: 'No bowling figures in this innings yet' };
    const groups = (Array.isArray(d.groups) ? d.groups : []).slice(0, 4).map(g => ({
        label: bcgStr(g && g.label, 30), names: bcgUnique((g && Array.isArray(g.names) ? g.names : []).map(n => (n && typeof n === 'object' ? n : { name: n })), 40, () => ({})).map(p => p.name)
    })).filter(g => g.label && g.names.length);
    const t = d.total && typeof d.total === 'object' ? d.total : {};
    const ex = t.extras && typeof t.extras === 'object' ? t.extras : {};
    const total = {
        runs: bcgNum(t.runs), wickets: bcgNum(t.wickets), overs: bcgStr(t.overs, 10), declared: !!t.declared, target: bcgNum(t.target),
        extrasTotal: bcgNum(t.extrasTotal), extras: { wd: bcgNum(ex.wd), nb: bcgNum(ex.nb), b: bcgNum(ex.b), lb: bcgNum(ex.lb), pen: bcgNum(ex.pen) }
    };
    const fow = (Array.isArray(d.fow) ? d.fow : []).slice(0, 12).filter(f => f && typeof f === 'object').map(f => ({ wkt: bcgNum(f.wkt), runs: bcgNum(f.runs), over: bcgStr(f.over, 8) }));
    return { kind, inningsNo, label: bcgStr(d.label, 30), live: !!d.live, batting, bowling, batters, bowlers, groups, total, fow, note: bcgStr(d.note, 140), info };
}
// The cards of a non-stop scorecard, each cleaned like a single one. A panel
// sends the team / tournament logos once (logos: { A, B, tournament }) and
// each card without them (side = the batting side's key), so six cards cost
// about what one does. → { cards } or { error }
function bcgCleanRotation(r) {
    r = r && typeof r === 'object' ? r : {};
    const logos = r.logos && typeof r.logos === 'object' ? r.logos : {};
    const cards = [];
    (Array.isArray(r.cards) ? r.cards : []).slice(0, BCG_ROTATE_MAX_CARDS).forEach(d => {
        if (!d || typeof d !== 'object') return;
        const c = bcgCleanScorecard(d, bcgInfo(d.info));
        if (c.error) return;
        const side = d.side === 'B' ? 'B' : 'A';
        if (!c.batting.logoUrl) c.batting.logoUrl = bcgLogo(logos[side]);
        if (!c.bowling.logoUrl) c.bowling.logoUrl = bcgLogo(logos[side === 'A' ? 'B' : 'A']);
        if (!c.info.tournamentLogo) c.info.tournamentLogo = bcgLogo(logos.tournament);
        cards.push(c);
    });
    return cards.length ? { cards } : { error: 'No innings has a scorecard yet' };
}
// The next card of a non-stop scorecard: a graphic of its own (a new gid, so
// the overlay brings it in fresh), the round carried on.
function bcgRotateNext(g, now) {
    const R = g.rotate, index = (R.index + 1) % R.cards.length, seq = ++bcgSeq;
    return { ...g, seq, gid: 'g' + seq.toString(36), rev: 1, startedAt: now, reqId: null, data: R.cards[index],
        card: bcgTimes(now, now + BCG_TIMING.cardEnterMs, null),
        rotate: { ...R, index, nextAt: R.cards.length > 1 ? now + R.everySec * 1000 : null } };
}
// what the room is told of a round: where it is, never every card's data
function bcgRotatePublic(R) {
    const { cards, ...rest } = R;
    return { ...rest, count: cards.length, list: cards.map(c => ({ inningsNo: c.inningsNo, kind: c.kind })) };
}
// What a panel sends for a graphic, cut down to what the overlay draws —
// or { error } when the match has nothing true to show yet.
function bcgCleanData(mode, d) {
    d = d && typeof d === 'object' ? d : {};
    const info = bcgInfo(d.info);
    if (mode === 'playingXI') {
        const teams = (Array.isArray(d.teams) ? d.teams : []).slice(0, 2).map(t => ({ ...bcgTeam(t), players: bcgPlayers(t && t.players) }));
        if (teams.length !== 2 || teams.some(t => !t.name)) return { error: 'Both teams need a name' };
        const empty = teams.find(t => !t.players.length);
        if (empty) return { error: `${empty.name} has no Playing XI` };
        // PHOTOS: a tile per player (their photo, or a silhouette); else the numbered bars
        return { teams, info, look: d.look === 'photos' ? 'photos' : 'names' };
    }
    if (mode === 'scorecard') return bcgCleanScorecard(d, info);
    const teamA = bcgTeam(d.teamA), teamB = d.teamB ? bcgTeam(d.teamB) : null;
    if (mode === 'toss') {
        const winner = d.winner === 'B' && teamB ? 'B' : d.winner === 'A' ? 'A' : '';
        if (!winner || !(winner === 'A' ? teamA : teamB).name) return { error: 'No toss result recorded' };
        if (d.decision !== 'BAT' && d.decision !== 'BOWL') return { error: 'No toss decision recorded' };
        return { teamA, teamB: teamB && teamB.name ? teamB : null, winner, decision: d.decision, info };
    }
    if (mode === 'matchIntro') {
        if (!teamA.name || !teamB || !teamB.name) return { error: 'Both teams need a name' };
        return { teamA, teamB, info, centre: bcgCentre(d.centre) };
    }
    return { error: 'Unknown graphic' };
}
// seconds on screen: 1…3600, or null = until it is hidden; undefined = not a valid answer
function bcgDuration(v) {
    if (v === null || v === 'hold') return null;
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 1 && n <= BCG_TOSS_MAX_SEC ? n : undefined;
}
const BCG_BAD_TIME = `Time on screen must be 1–${BCG_TOSS_MAX_SEC} seconds, or Hold`;
// a finite time counts only once the entrance is over — from "now" when it is changed while up
function bcgTimes(now, readyAt, durationSec) {
    return { durationSec, readyAt, expiresAt: durationSec == null ? null : Math.max(now, readyAt) + durationSec * 1000 };
}
// The Playing XI's two teams. AUTO: each 10 s once it has come in, then off
// air. HOLD: no time at all — team two only on NEXT TEAM, off air only when
// hidden (swapAt / endAt null). Switching on air: to HOLD stops every clock
// where it is; to AUTO gives the team on screen its full 10 s from now
// (from the end of its entrance, if it is still coming in), then carries on.
function bcgXiTimes(g, hold, now) {
    const T = BCG_TIMING, x = g.xi || {};
    const team2 = x.swapAt != null && now >= x.swapAt;
    if (hold) return { hold: true, swapAt: team2 ? x.swapAt : null, endAt: null };
    if (!team2) {
        const swapAt = Math.max(now, g.startedAt + T.xiEnterMs) + T.xiHoldMs;
        return { hold: false, swapAt, endAt: swapAt + T.xiSwapMs + T.xiEnterMs + T.xiHoldMs };
    }
    return { hold: false, swapAt: x.swapAt, endAt: Math.max(now, x.swapAt + T.xiSwapMs + T.xiEnterMs) + T.xiHoldMs };
}
function bcgIdle() { return { seq: bcgSeq, gid: null, mode: 'none', reason: 'idle' }; }
function bcgNone(prev, reason) {
    return { seq: ++bcgSeq, gid: null, mode: 'none', reason, endedGid: (prev && prev.gid) || null, endedMode: (prev && prev.mode !== 'none' && prev.mode) || null };
}
// when the server itself takes the graphic off air (null: it stays until stopped)
function bcgEndsAt(g) {
    if (!g || g.mode === 'none') return null;
    if (g.mode === 'playingXI') return g.xi.endAt;
    const t = BCG_TIMED[g.mode];
    return t && g[t.key] ? g[t.key].expiresAt : null;
}
// One command against the graphic on air (pure: `cur` is never changed).
// → { ok, next (the new graphic, or null when nothing changes), error, stale }
function bcgApplyCommand(cur, cmd, now) {
    cmd = cmd && typeof cmd === 'object' ? cmd : {};
    const T = BCG_TIMING;
    const on = cur && cur.mode !== 'none' ? cur : null;
    const action = cmd.action;
    // aimed at the graphic on air? (a gid, when given, must be the one on air; a mode likewise)
    // (a non-stop round changes gid with every card: a command may name the round itself, rotId)
    const aimed = () => on && (!cmd.gid || cmd.gid === on.gid || (!!cmd.rotId && !!on.rotate && cmd.rotId === on.rotate.id)) && (!cmd.mode || cmd.mode === on.mode);
    if (action === 'start') {
        if (!BCG_MODES.includes(cmd.mode)) return { ok: false, next: null, error: 'Unknown graphic' };
        // the same press arriving twice (a retry) starts nothing new
        if (on && cmd.reqId && on.reqId === String(cmd.reqId).slice(0, 64)) return { ok: true, next: null };
        const rot = cmd.mode === 'scorecard' && cmd.rotate ? bcgCleanRotation(cmd.rotate) : null;
        if (rot && rot.error) return { ok: false, next: null, error: rot.error };
        const everySec = rot ? bcgRotateSec(cmd.rotate.everySec) : null;
        if (rot && everySec === undefined) return { ok: false, next: null, error: `Each card is on air ${BCG_ROTATE_MIN_SEC}–${BCG_ROTATE_MAX_SEC} seconds` };
        const data = rot ? rot.cards[0] : bcgCleanData(cmd.mode, cmd.data);
        if (data.error) return { ok: false, next: null, error: data.error };
        const timed = BCG_TIMED[cmd.mode];
        let durationSec = null;
        if (timed) {
            durationSec = bcgDuration(cmd.durationSec === undefined ? timed.def : cmd.durationSec);
            if (durationSec === undefined) return { ok: false, next: null, error: BCG_BAD_TIME };
        }
        const seq = ++bcgSeq;
        const g = { seq, gid: 'g' + seq.toString(36), rev: 1, mode: cmd.mode, startedAt: now,
            reqId: bcgStr(cmd.reqId, 64) || null, from: bcgStr(cmd.from, 24) || null, matchKey: bcgStr(cmd.matchKey, 100) || null, data };
        if (cmd.mode === 'playingXI') g.xi = bcgXiTimes(g, cmd.xiMode === 'hold', now);
        else g[timed.key] = bcgTimes(now, now + T[timed.enter], rot ? null : durationSec);
        // a non-stop round holds each card for its own time, then the next — until hidden
        if (rot) g.rotate = { id: 'r' + seq.toString(36), cards: rot.cards, index: 0, everySec, nextAt: rot.cards.length > 1 ? now + everySec * 1000 : null };
        return { ok: true, next: g };
    }
    if (action === 'stop') {
        if (!on) return { ok: true, next: null };               // already off air
        if (!aimed()) return { ok: false, next: null, stale: true, error: 'Another graphic is on air now' };
        return { ok: true, next: bcgNone(on, 'stopped') };
    }
    if (action === 'skip') {                                     // NEXT TEAM
        if (!aimed() || on.mode !== 'playingXI') return { ok: false, next: null, stale: true, error: 'Playing XI is not on air' };
        if (on.xi.swapAt != null && now >= on.xi.swapAt) return { ok: true, next: null }; // the second team is already up
        return { ok: true, next: { ...on, rev: on.rev + 1, xi: on.xi.hold ? { hold: true, swapAt: now, endAt: null }
            : { hold: false, swapAt: now, endAt: now + T.xiSwapMs + T.xiEnterMs + T.xiHoldMs } } };
    }
    if (action === 'xiMode') {
        if (!aimed() || on.mode !== 'playingXI') return { ok: false, next: null, stale: true, error: 'Playing XI is not on air' };
        const hold = cmd.xiMode === 'hold';
        if (hold === !!on.xi.hold) return { ok: true, next: null };
        return { ok: true, next: { ...on, rev: on.rev + 1, xi: bcgXiTimes(on, hold, now) } };
    }
    if (action === 'duration') {
        const timed = on && BCG_TIMED[on.mode];
        if (!aimed() || !timed) return { ok: false, next: null, stale: true, error: 'That graphic is not on air' };
        if (on.rotate) return { ok: true, next: null };            // a round: each card keeps its own time
        const durationSec = bcgDuration(cmd.durationSec);
        if (durationSec === undefined) return { ok: false, next: null, error: BCG_BAD_TIME };
        return { ok: true, next: { ...on, rev: on.rev + 1, [timed.key]: bcgTimes(now, on[timed.key].readyAt, durationSec) } };
    }
    // the panel's newer figures for the cards of a round (the card on air stays as it is)
    if (action === 'rotateCards') {
        if (!aimed() || !on.rotate) return { ok: false, next: null, stale: true, error: 'The non-stop scorecards are not on air' };
        const rot = bcgCleanRotation(cmd.rotate);
        if (rot.error) return { ok: false, next: null, error: rot.error };
        const index = Math.min(on.rotate.index, rot.cards.length - 1);
        return { ok: true, next: { ...on, rotate: { ...on.rotate, cards: rot.cards, index,
            nextAt: rot.cards.length > 1 ? (on.rotate.nextAt || now + on.rotate.everySec * 1000) : null } } };
    }
    return { ok: false, next: null, error: 'Unknown command' };
}
// The shared choices: a change is checked, kept for the room, and — when the
// graphic it is about is on air — applied to it at once (a new time from now,
// AUTO / HOLD for the Playing XI). → { prefs, next, error }
function bcgApplyPrefs(prefs, cur, p, now) {
    p = p && typeof p === 'object' ? p : {};
    const out = { ...BCG_PREF_DEFAULTS, ...(prefs || {}) };
    if ('innings' in p) {
        const n = p.innings === null ? null : Math.round(Number(p.innings));
        if (n !== null && !(n >= 1 && n <= 4)) return { error: 'Unknown innings' };
        out.innings = n;
    }
    if ('xiMode' in p) {
        if (p.xiMode !== 'auto' && p.xiMode !== 'hold') return { error: 'Playing XI is AUTO or HOLD' };
        out.xiMode = p.xiMode;
    }
    if ('xiLook' in p) {
        if (p.xiLook !== null && p.xiLook !== 'names' && p.xiLook !== 'photos') return { error: 'Playing XI is NAMES or PHOTOS' };
        out.xiLook = p.xiLook;
    }
    if ('rotateDur' in p) {
        const d = bcgRotateSec(p.rotateDur);
        if (d === undefined) return { error: `Each card is on air ${BCG_ROTATE_MIN_SEC}–${BCG_ROTATE_MAX_SEC} seconds` };
        out.rotateDur = d;
    }
    for (const k of ['tossDur', 'introDur', 'cardDur']) {
        if (!(k in p)) continue;
        const d = bcgDuration(p[k]);
        if (d === undefined) return { error: BCG_BAD_TIME };
        out[k] = d;
    }
    out.seq = ++bcgSeq;
    const on = cur && cur.mode !== 'none' ? cur : null;
    let next = null;
    if (on && on.mode === 'playingXI' && 'xiMode' in p) next = bcgApplyCommand(on, { action: 'xiMode', xiMode: out.xiMode }, now).next;
    const durKey = on && { toss: 'tossDur', matchIntro: 'introDur', scorecard: 'cardDur' }[on.mode];
    if (durKey && durKey in p) next = bcgApplyCommand(on, { action: 'duration', durationSec: out[durKey] }, now).next;
    // a round on air takes a new time per card at once: the card up now has it from when it came up
    if (on && on.rotate && 'rotateDur' in p && on.rotate.cards.length > 1)
        next = { ...on, rotate: { ...on.rotate, everySec: out.rotateDur, nextAt: Math.max(now + 1000, on.startedAt + out.rotateDur * 1000) } };
    return { prefs: out, next };
}
function bcgPrefsOf(state) { return state.cricketGraphicPrefs || (state.cricketGraphicPrefs = { ...BCG_PREF_DEFAULTS, seq: bcgSeq }); }
function bcgPublic(g) { return { ...g, ...(g && g.rotate ? { rotate: bcgRotatePublic(g.rotate) } : {}), serverNow: Date.now(), timing: BCG_TIMING }; }
// Puts a graphic (or none) on air for the room, arms its end, tells the room.
function bcgSet(room, state, g) {
    publishFreeze.holdRoom(room, state);   // 🧊 the graphic the public last saw, before it changes
    state.cricketGraphic = g;
    clearTimeout(bcgTimers[room]);
    delete bcgTimers[room];
    const end = bcgEndsAt(g);
    // a non-stop round: its next card when this one's time is up
    const turn = end == null && g && g.rotate ? g.rotate.nextAt : null;
    if (end != null || turn != null) {
        bcgTimers[room] = setTimeout(() => {
            delete bcgTimers[room];
            if (state.cricketGraphic !== g) return;            // stopped, replaced or changed since
            bcgSet(room, state, end != null ? bcgNone(g, g.mode === 'playingXI' ? 'completed' : 'expired') : bcgRotateNext(g, Date.now()));
        }, Math.max(0, (end != null ? end : turn) - Date.now()));
    }
    cricketRoomOut(room).emit('cricketGraphicState', bcgPublic(g));
}
// A panel that hears no answer sends the same command again (the same
// reqId). It is answered as it was the first time, never run twice — a
// time picked again would otherwise restart its clock, a stop would stop the
// next graphic. Kept per room, for 2 minutes, the last 40.
const BCG_REPLY_KEEP_MS = 120000;
const bcgReplies = new Map(); // room -> Map(reqId -> { ok, error, stale, at })
function bcgReplyOf(room, reqId) {
    const m = reqId ? bcgReplies.get(room) : null;
    const r = m ? m.get(reqId) : null;
    return r && Date.now() - r.at < BCG_REPLY_KEEP_MS ? r : null;
}
function bcgRemember(room, reqId, r) {
    if (!reqId) return;
    let m = bcgReplies.get(room);
    if (!m) {
        if (bcgReplies.size > 2000) bcgReplies.clear();
        bcgReplies.set(room, m = new Map());
    }
    m.set(reqId, { ok: !!r.ok, error: r.error || null, stale: !!r.stale, at: Date.now() });
    if (m.size > 40) m.delete(m.keys().next().value);
}

// ================================================================
// 🩹 FIX: MATCH SCORECARD ↔ TOURNAMENT SYNC
//
// ROOT CAUSE: matchRecordsCollection (the ONLY thing tournament pages read
// — see /api/public/tournament/:token and getLeagueMatches above) was
// previously updated ONLY when the panel client explicitly called
// POST /api/league/:name/match (match start / "save on victory"). Every
// ball in between was written to ballsCollection (via the logBall socket
// handler below) and broadcast live over the socket (via
// updateCricketScore), so the live Match Scorecard page — which reads
// straight from the socket — was instantly correct, while any Tournament
// page — which only reads matchRecordsCollection — kept showing whatever
// was last explicitly saved (typically the match's initial 0-0 shell).
// Same underlying event, two disconnected read paths.
//
// FIX: after every ball is committed to ballsCollection (the permanent
// source of truth), also rebuild that match's battingCard/bowlingCard/
// scoreA/scoreB from ballsCollection — using the EXACT same per-ball rules
// as computeMatchPlayerStats() above (byes/leg-byes aren't batter runs,
// wides aren't a faced ball, run-outs aren't a bowler wicket) — and $set
// them onto the SAME matchRecordsCollection doc the tournament already
// reads. No client changes needed, no new data store, no second scoring
// system: ballsCollection stays the one source of truth: this just keeps
// the tournament's read path from going stale. Debounced per matchId
// (900ms) so a burst of balls doesn't hammer Mongo, mirroring the same
// debounce pattern already used for Firestore writes above.
// ================================================================
const matchRecordSyncTimers = {}; // matchId -> timeout handle

async function buildLiveCardsFromBalls(matchId) {
    const balls = await ballsCollection.find({ matchId }).sort({ innings: 1, over: 1, ballInOver: 1 }).toArray();
    return buildLiveCardsFromBallsArray(balls);
}

// 🎯 Same exact derivation as buildLiveCardsFromBalls() above, factored out
// to take an in-memory balls array instead of querying Mongo. This is what
// lets the ball-correction engine (see adminRouter '/cricket/ball/:ballId'
// below) SIMULATE "what would this match look like with delivery X
// corrected" — by swapping one ball in the array — and see the resulting
// scorecard/stats BEFORE writing anything, exactly like the real
// buildLiveCardsFromBalls(matchId) does after a write. Keep these two
// functions' scoring rules identical; buildLiveCardsFromBalls is now a
// thin DB-fetching wrapper around this one so they can never drift apart.
// 🏆 Super Over deliveries are filed under their own innings (101/102 for
// Super Over 1, 103/104 for Super Over 2 …) and tagged phase 'SUPER_OVER'.
// They are a separate phase of the match: the regulation scorecard, team
// totals, extras, fall of wickets and partnerships are built WITHOUT them.
function isSuperOverBall(b) { return !!b && (b.phase === 'SUPER_OVER' || Number(b.innings) >= 100); }

function buildLiveCardsFromBallsArray(balls) {
    // Dismissals that are never the bowler's wicket.
    const BOWLER_UNCREDITED_DISMISSALS = new Set(['run out', 'run out (mankaded)', 'retired hurt', 'retired out', 'retired', 'absent hurt', 'obstructing the field', 'timed out', 'hit the ball twice', 'handled the ball']);
    balls = (balls || []).filter(b => !isSuperOverBall(b));
    const batting = { A: {}, B: {} };     // battingTeam -> strikerKey -> row
    const bowling = { A: {}, B: {} };     // bowlingTeam (bowler's own team) -> bowlerKey -> row
    const oversBowled = { A: {}, B: {} }; // bowlingTeam -> `${bowlerKey}::${innings}-${over}` -> { legalBalls, runs }
    // 🩹 CORRECTION-SAFETY FIX: this used to just forward whichever ball's
    // client-sent `score` snapshot happened to be logged LAST for a team
    // ("latestScore") — a live-only convenience that quietly breaks the
    // moment any earlier ball is corrected, since a stale snapshot from
    // before the correction would still win. A real correction engine
    // needs the team total to be a genuine SUM over the (possibly just-
    // corrected) balls, every time — never a cached/forwarded value. Same
    // for wickets and legal-ball (over) count. See deriveBallFacts() for
    // the legal-ball rule this reuses.
    const teamTotals = { A: { runs: 0, wickets: 0, legalBalls: 0 }, B: { runs: 0, wickets: 0, legalBalls: 0 } };
    // 🩹 CORRECTION-COMPLETENESS FIX: extras and fall-of-wickets used to be
    // left OUT of this rebuild entirely — a correction recalculated the
    // team total/batting/bowling correctly, but extras (wd/nb/b/lb) and
    // fallOfWickets stayed exactly as they were the moment the match was
    // last saved live, silently going stale the instant an edit touched a
    // wide/bye/leg-bye or moved a wicket to a different ball. Same genuine-
    // sum-over-canonical-balls treatment as teamTotals above, every time.
    // 🏏 `pen` = PENALTY RUNS (MCC Laws 18.10 / 18.11 / 41 / 42). Its own
    // bucket, never folded into wd/nb/b/lb: Law 18.10 expressly excludes
    // 5-run penalties from the striker's credit, and a penalty is not any of
    // the other four extras. Fed by kind 'PEN' documents — penalty AWARDS,
    // which are match events rather than deliveries (no legal ball, no
    // striker, no bowler, no wicket). See the 'PEN' handling below.
    const extras = { A: { wd: 0, nb: 0, b: 0, lb: 0, pen: 0 }, B: { wd: 0, nb: 0, b: 0, lb: 0, pen: 0 } };
    const fallOfWickets = { A: [], B: [] };

    // 🔢 CANONICAL ROW ORDER (scorecard). Batting rows are numbered by the
    // order each batter FIRST APPEARED AT THE CREASE in that innings —
    // striker or non-striker, faced a ball or not — and bowling rows by the
    // order each bowler FIRST BOWLED in that innings. Never wicket order,
    // runs, not-out status, or the order rows happen to get created below
    // (a row is only created when a batter first FACES a ball, or is
    // dismissed, so an opener who stood at the non-striker's end while
    // #3 faced would otherwise land below #3). Keys are per innings, so a
    // player's position in one innings never leaks into another. Stored as
    // battingPosition / bowlingPosition; playerId/name are untouched.
    const seqBalls = balls.filter(b => b.kind !== 'PEN' && b.kind !== 'OUT');
    const entryOrder = {};   // `${inn}` -> Map(playerKey -> { pos, name })
    const bowlOrder = {};    // `${inn}` -> Map(bowlerKey -> pos)
    seqBalls.forEach(b => {
        const inn = b.innings || 1;
        const em = entryOrder[inn] || (entryOrder[inn] = new Map());
        [[b.strikerKey, b.striker], [b.nonStrikerKey || playerKey(b.nonStriker), b.nonStriker]].forEach(([k, n]) => {
            if (k && n && !em.has(k)) em.set(k, { pos: em.size + 1, name: n });
        });
        const bm = bowlOrder[inn] || (bowlOrder[inn] = new Map());
        if (b.bowlerKey && !bm.has(b.bowlerKey)) bm.set(b.bowlerKey, bm.size + 1);
    });

    balls.forEach(b => {
        const bt = b.battingTeam === 'B' ? 'B' : 'A';
        const bowlTeam = bt === 'A' ? 'B' : 'A';
        const inn = b.innings || 1;
        const facts = deriveBallFacts(b.kind, b.runs, b);
        teamTotals[bt].runs += b.runs || 0;
        if (b.dismissal) teamTotals[bt].wickets++;
        if (facts.legalBall) teamTotals[bt].legalBalls++;

        // Extras — mirrors cricket-panel.html's live crediting exactly: a
        // Wide's FULL runs are extras (never a batsman's), a No Ball's
        // extras is always exactly the 1-run penalty (any runs off the bat
        // are the striker's, not extras — see 'runsOffBat' in
        // deriveBallFacts()), Bye/Leg Bye are always fully extras. An
        // Overthrow ('OT') is a legal delivery credited entirely to the
        // striker, so it never touches extras here, same as a plain '0'-'6'.
        if (b.kind === 'Wd') extras[bt].wd += b.runs || 0;
        else if (b.kind === 'Nb') {
            extras[bt].nb += 1;
            // Byes / leg byes off a No Ball are byes / leg byes, never the batter's.
            if (facts.nbRunsAs === 'bye') extras[bt].b += facts.nbExtraRuns;
            else if (facts.nbRunsAs === 'legbye') extras[bt].lb += facts.nbExtraRuns;
        }
        else if (b.kind === 'B') extras[bt].b += b.runs || 0;
        else if (b.kind === 'LB') extras[bt].lb += b.runs || 0;
        else if (b.kind === 'PEN') extras[bt].pen += b.runs || 0;

        // Fall of wickets — the cumulative team score/wicket count AT this
        // exact ball (teamTotals[bt] already reflects THIS ball, since it
        // was incremented just above), in the same "over.ballInOver" shape
        // cricket-panel.html/cricket-scorecard.html already read
        // (m.fallOfWickets[team] = [{wkt, runs, over, inningsNo}]).
        if (b.dismissal) {
            fallOfWickets[bt].push({ wkt: teamTotals[bt].wickets, runs: teamTotals[bt].runs, over: `${b.over}.${b.ballInOver}`, inningsNo: inn });
        }

        // 🩹 INNINGS-TAG FIX: rows used to be keyed by strikerKey/bowlerKey
        // alone, with no inningsNo ever written onto the row. The public
        // scorecard page (renderFinalSnapshot → firstBattingTeamOf, in
        // cricket-scorecard.html) relies on every batting/bowling row
        // carrying inningsNo to work out which team actually batted first —
        // without it, it silently falls back to assuming Team A batted
        // first, so whenever B actually batted first, A's card (their real
        // 2nd-innings knock) got shown under the "1st Innings" tab. Tagging
        // inningsNo here — and keying the per-player maps by player+innings,
        // not just player — also stops a player's multiple innings (Test
        // format) from being summed into one merged row.
        if (b.strikerKey && b.kind !== 'Wd' && b.kind !== 'PEN' && b.kind !== 'OUT') {
            const rowKey = `${b.strikerKey}::${inn}`;
            if (!batting[bt][rowKey]) batting[bt][rowKey] = { name: b.striker || b.strikerKey, runs: 0, balls: 0, fours: 0, sixes: 0, inningsNo: inn };
            const row = batting[bt][rowKey];
            row.balls++;
            // 🛠 ROOT-CAUSE FIX (striker over-credited on every No Ball).
            // This used to add the delivery's FULL runs to the striker for any
            // kind but a Bye/Leg Bye — which on a No Ball means the 1-run
            // no-ball PENALTY was credited to the batsman as well as being
            // counted in extras.nb. Every no ball therefore inflated the
            // batsman's score by 1 and made this card's own arithmetic
            // impossible: batters + extras came to more than the team total,
            // by exactly the number of no balls bowled. deriveBallFacts()
            // already splits a delivery into runsOffBat vs extraRuns (and the
            // comment on the extras block above already described this as the
            // intended rule) — so use it, instead of re-deciding the split
            // here and getting it wrong. runsOffBat is the full total for
            // '0'-'6', 'W' and 'OT', total-1 for 'Nb', and 0 for a
            // Wide/Bye/Leg Bye/penalty, which is exactly the crediting rule.
            row.runs += facts.runsOffBat || 0;
            if (b.kind === '4') row.fours++;
            if (b.kind === '6') row.sixes++;
            // A 4 / 6 off the bat on a No Ball is the batter's boundary only
            // when the scorer said BOUNDARY (b.boundary) — an NB + 4 that was
            // all run is four runs, not a four. A row from before that
            // question existed (boundary absent) keeps the old reading.
            if (b.kind === 'Nb' && (facts.runsOffBat === 4 || facts.runsOffBat === 6) && b.boundary !== false) {
                if (facts.runsOffBat === 4) row.fours++; else row.sixes++;
            }
        }

        // 🎯 A Bye / Leg Bye is still a ball BOWLED by the bowler (it counts
        // in his overs) — only its runs are not charged to him. It used to be
        // skipped entirely, so every bye or leg bye left the bowler a ball
        // short. A delivery with no bowler yet (scored before the bowler was
        // known) has no bowlerKey and is credited to nobody until assigned.
        if (b.bowlerKey && b.kind !== 'PEN' && b.kind !== 'OUT') {
            const rowKey = `${b.bowlerKey}::${inn}`;
            if (!bowling[bowlTeam][rowKey]) bowling[bowlTeam][rowKey] = { name: b.bowler || b.bowlerKey, balls: 0, runs: 0, wickets: 0, dots: 0, noBalls: 0, wides: 0, inningsNo: inn, _bowlerKey: b.bowlerKey };
            const row = bowling[bowlTeam][rowKey];
            const isLegal = b.kind !== 'Wd' && b.kind !== 'Nb';
            // Byes / leg byes are never the bowler's — off a No Ball he is
            // charged its penalty plus any runs off the bat only.
            const charged = (b.kind === 'B' || b.kind === 'LB') ? 0
                : b.kind === 'Nb' ? 1 + (facts.runsOffBat || 0)
                : (b.runs || 0);
            if (isLegal) row.balls++;
            row.runs += charged;
            // 0s / NB / WD columns: a dot is a legal ball off which the
            // bowler conceded nothing (a bye or leg bye is a dot for him);
            // NB and WD count DELIVERIES, not the runs that came off them.
            if (isLegal && charged === 0) row.dots++;
            if (b.kind === 'Nb') row.noBalls++;
            if (b.kind === 'Wd') row.wides++;
            // Only the dismissals the bowler is credited with.
            if (b.dismissal && b.dismissal.type && !BOWLER_UNCREDITED_DISMISSALS.has(String(b.dismissal.type).toLowerCase())) row.wickets++;

            const overKey = `${b.bowlerKey}::${inn}-${b.over}`;
            if (!oversBowled[bowlTeam][overKey]) oversBowled[bowlTeam][overKey] = { bowlerKey: b.bowlerKey, inningsNo: inn, legalBalls: 0, runs: 0 };
            if (isLegal) oversBowled[bowlTeam][overKey].legalBalls++;
            oversBowled[bowlTeam][overKey].runs += charged;
        }
    });

    // ---- WHO WAS OUT, AND HOW -------------------------------------
    // A rebuilt card used to show every batter as "not out": the rows come
    // from deliveries, and a delivery only says that a wicket fell, not
    // whose. Newer deliveries carry dismissal.batter (see the panel's
    // lastDismissedBatter); for everything logged before that, the striker
    // is the one out for every dismissal except a Run Out — and a Run Out
    // is settled by looking at the next delivery, where whichever of the
    // two at the crease is no longer there is the one who went.
    const howOutText = (type, fielder, bowler, subtype) => {
        const t = String(type || '').toLowerCase();
        const sub = String(subtype || '').toLowerCase();
        if (t === 'caught' && (sub === 'caught and bowled' || (fielder && bowler && playerKey(fielder) === playerKey(bowler)))) return `c & b ${bowler || 'bowler'}`;
        if (t === 'caught' && sub === 'caught behind') return fielder ? `c †${fielder} b ${bowler || 'bowler'}` : `c † b ${bowler || 'bowler'}`;
        if (t === 'caught') return fielder ? `c ${fielder} b ${bowler || 'bowler'}` : `c b ${bowler || 'bowler'}`;
        if (t === 'stumped') return fielder ? `st ${fielder} b ${bowler || 'bowler'}` : `st b ${bowler || 'bowler'}`;
        if (t === 'run out') return fielder ? `run out (${fielder})` : 'run out';
        if (t === 'bowled') return bowler ? `b ${bowler}` : 'b';
        if (t === 'lbw') return bowler ? `lbw b ${bowler}` : 'lbw';
        if (t === 'hit wicket') return bowler ? `hit wkt b ${bowler}` : 'hit wkt';  // the panel's own wording
        if (t === 'retired hurt') return 'retired hurt';
        if (t === 'run out (mankaded)') return fielder ? `run out (${fielder}) — mankaded` : 'run out (mankaded)';
        // Never the bowler's: the dismissal stands on its own.
        if (BOWLER_UNCREDITED_DISMISSALS.has(t)) return t;
        return bowler ? `${type} b ${bowler}` : String(type || 'out');
    };
    [...new Set(balls.map(b => b.innings || 1))].forEach(inn => {
        const seq = balls.filter(b => (b.innings || 1) === inn && b.kind !== 'PEN');  // a dismissal that is not a delivery ('OUT') still names who is out
        seq.forEach((b, i) => {
            if (!b.dismissal) return;
            const bt = b.battingTeam === 'B' ? 'B' : 'A';
            const type = b.dismissal.type || 'Out';
            let outName = b.dismissal.batter || null;
            if (!outName) {
                if (String(type).toLowerCase() === 'run out') {
                    const next = seq[i + 1];
                    const atCrease = [b.striker, b.nonStriker].filter(Boolean);
                    const stillThere = next ? [next.striker, next.nonStriker].filter(Boolean) : [];
                    outName = (next && atCrease.find(n => stillThere.indexOf(n) === -1)) || b.striker || null;
                } else {
                    outName = b.striker || null;
                }
            }
            if (!outName) return;
            const rowKey = `${playerKey(outName)}::${inn}`;
            // A non-striker run out without facing a ball has no row yet.
            if (!batting[bt][rowKey]) batting[bt][rowKey] = { name: outName, runs: 0, balls: 0, fours: 0, sixes: 0, inningsNo: inn };
            batting[bt][rowKey].out = true;
            // Out off a Wide / No Ball: the panel marks it "(Wd)" / "(Nb)" — the
            // rebuilt card says the same, so a reload never changes the text.
            const extraTag = b.kind === 'Wd' ? ' (Wd)' : b.kind === 'Nb' ? ' (Nb)' : '';
            batting[bt][rowKey].howOut = howOutText(type, b.dismissal.fielder, b.bowler, b.dismissal.subtype) + extraTag;
            batting[bt][rowKey].dismissalType = type;
            batting[bt][rowKey].fielderName = b.dismissal.fielder || null;
            batting[bt][rowKey].bowlerName = BOWLER_UNCREDITED_DISMISSALS.has(String(type).toLowerCase()) ? null : (b.bowler || null);
        });
    });

    // A batter who walked out but was never on strike and never dismissed
    // (typically the not-out non-striker when the innings ends) has no row
    // yet — without one the numbering would skip a place (1, 2, 4).
    const teamOfInnings = {};
    seqBalls.forEach(b => { teamOfInnings[b.innings || 1] = b.battingTeam === 'B' ? 'B' : 'A'; });
    Object.keys(entryOrder).forEach(inn => {
        const bt = teamOfInnings[inn] || 'A';
        entryOrder[inn].forEach((info, k) => {
            const rowKey = `${k}::${Number(inn)}`;
            if (!batting[bt][rowKey]) batting[bt][rowKey] = { name: info.name, runs: 0, balls: 0, fours: 0, sixes: 0, inningsNo: Number(inn) };
        });
    });
    const byPos = (a, b) => ((a.inningsNo || 1) - (b.inningsNo || 1)) || ((a.pos || 1e9) - (b.pos || 1e9));
    const toBattingCard = (team) => Object.entries(batting[team]).map(([rowKey, row]) => {
        const k = rowKey.slice(0, rowKey.lastIndexOf('::'));
        const e = entryOrder[row.inningsNo || 1] && entryOrder[row.inningsNo || 1].get(k);
        return {
            ...row,
            out: !!row.out,
            howOut: row.out ? row.howOut : 'not out',
            battingPosition: e ? e.pos : undefined,
            pos: e ? e.pos : undefined
        };
    }).sort(byPos).map(({ pos, ...row }) => row);
    const toBowlingCard = (team) => Object.values(bowling[team]).map(row => ({
        bowlingPosition: (bowlOrder[row.inningsNo || 1] && bowlOrder[row.inningsNo || 1].get(row._bowlerKey)) || undefined,
        name: row.name,
        overs: Math.floor(row.balls / 6),
        balls: row.balls % 6, // same (overs, balls) pair shape fmtOversLike()/computeLeaderboards already expect
        runs: row.runs,
        wickets: row.wickets,
        inningsNo: row.inningsNo,
        maidens: Object.values(oversBowled[team]).filter(o => o.bowlerKey === row._bowlerKey && o.inningsNo === row.inningsNo && o.legalBalls === 6 && o.runs === 0).length,
        dots: row.dots || 0,
        noBalls: row.noBalls || 0,
        wides: row.wides || 0
    })).sort((a, b) => ((a.inningsNo || 1) - (b.inningsNo || 1)) || ((a.bowlingPosition || 1e9) - (b.bowlingPosition || 1e9)));
    const toScore = (team) => {
        const t = teamTotals[team];
        return { runs: t.runs, wickets: t.wickets, overs: `${Math.floor(t.legalBalls / 6)}.${t.legalBalls % 6}` };
    };

    // Partnerships — one pass per innings (mirrors computeLivePartnerships()
    // in cricket-panel.html exactly: same pairKey/forWicket/runs/balls
    // algorithm), reading from these same canonical balls instead of the
    // live panel's ballLog — so a correction rebuilds this from the SAME
    // source of truth as everything else above, instead of leaving it as
    // whatever the panel last happened to save before the correction.
    // Keyed by innings NUMBER (1-4), matching m.partnerships[inningsNo] the
    // way cricket-scorecard.html already reads a saved match record.
    const partnerships = { 1: [], 2: [], 3: [], 4: [] };
    [1, 2, 3, 4].forEach(inn => {
        // 🏏 A PENALTY AWARD is excluded here. It is not a delivery: it has no
        // striker and no non-striker, so leaving it in would break the pair
        // key (making every penalty look like a new partnership) and would
        // count the award itself as a ball faced by that partnership.
        // Penalty runs belong to the team total and to extras, which the
        // pass above already handles.
        const inningsBalls = balls.filter(b => (b.innings || 1) === inn && b.kind !== 'PEN');  // 'OUT' events end a partnership but add no ball (see below)
        if (!inningsBalls.length) return;
        let cur = null, wktSoFar = 0;
        inningsBalls.forEach(b => {
            const pairKey = [b.striker || '', b.nonStriker || ''].sort().join('|');
            if (!cur || cur.pairKey !== pairKey) {
                if (cur) partnerships[inn].push(cur);
                cur = { pairKey, batters: [b.striker, b.nonStriker], runs: 0, balls: 0, forWicket: wktSoFar + 1 };
            }
            cur.runs += b.runs || 0;
            if (b.kind !== 'Wd' && b.kind !== 'Nb' && b.kind !== 'OUT') cur.balls++;
            if (b.dismissal) wktSoFar++;
        });
        if (cur) partnerships[inn].push(cur);
    });

    return {
        battingCard: { A: toBattingCard('A'), B: toBattingCard('B') },
        bowlingCard: { A: toBowlingCard('A'), B: toBowlingCard('B') },
        scoreA: toScore('A'),
        scoreB: toScore('B'),
        extras: { A: extras.A, B: extras.B },
        fallOfWickets: { A: fallOfWickets.A, B: fallOfWickets.B },
        partnerships
    };
}

// ================================================================
// 🛟 MATCH DATA SAFETY NET — version history, and "a write may never
// erase an innings".
//
// WHY THIS EXISTS. A saved match's scorecard is written from two
// completely independent directions:
//
//   1. the PANEL, which POSTs its whole in-memory record to
//      POST /api/league/:name/match on every ball (autoSyncMatchSnapshot)
//      and again when the result lands, and
//   2. this SERVER, which rebuilds battingCard/bowlingCard/scoreA/scoreB
//      from ballsCollection after every logged ball
//      (syncMatchRecordFromBalls).
//
// Both used to be blind, unconditional overwrites, which made a saved
// match only ever as complete as whichever side wrote LAST. If the
// operator's internet dropped mid-innings, the deliveries scored while
// offline never reached ballsCollection at all (logBall was fire-and-
// forget — no queue, no ack, no retry), so the very next ball that DID
// get through made the server rebuild the scorecard from a ball log that
// was missing an entire innings, and $set that over the complete one the
// panel had already saved. A whole innings disappeared from a finished
// match, and nothing anywhere kept a copy of what it used to say.
//
// Two defences, both here, plus the ball outbox in the panel (which stops
// the deliveries going missing in the first place):
//
//   • versionMatchRecord() snapshots the CURRENT doc into
//     matchRecordVersions BEFORE every write, so any overwrite stays
//     reversible from the Recovery Centre (/recover) forever.
//   • guardMatchRecordWrite() compares the incoming write to what is
//     already stored, per (card, team, innings), and refuses to let a
//     write delete an innings — or more than SHRINK_TOLERANCE_BALLS of
//     one — that the stored record already has. An undo or a correction
//     is a ball or two and passes straight through; a wipe does not.
//     Deliberate rewrites (the Recovery Centre, the owner's correction
//     tools) pass force:true and skip the guard, still versioned.
// ================================================================

// How much cricket a write is allowed to remove before it is treated as
// data loss rather than an edit. 5 overs — far beyond any real undo, far
// below the innings-sized losses this exists to stop.
const SHRINK_TOLERANCE_BALLS = 30;
const MAX_VERSIONS_PER_MATCH = 80;
// Don't snapshot on every single ball of a live match — one rolling
// version a minute per match, plus ALWAYS one whenever a write is
// destructive or forced (those are the ones anyone ever needs back).
const VERSION_MIN_INTERVAL_MS = 60000;
const lastVersionAt = {}; // matchId -> ms

function oversStrToBallsCount(overs) {
    if (overs === null || overs === undefined) return 0;
    const parts = String(overs).split('.');
    return (parseInt(parts[0], 10) || 0) * 6 + (parseInt(parts[1], 10) || 0);
}
function ballsToOversStr(balls) {
    const b = Math.max(0, Math.floor(Number(balls) || 0));
    return `${Math.floor(b / 6)}.${b % 6}`;
}

// How much cricket a saved record actually holds, split by (card, team,
// innings) — e.g. 'bat::B::2'. Only ever used to compare two versions of
// the SAME match; never for scoring or display.
function matchRecordFootprint(rec) {
    const fp = {};
    const add = (key, balls, runs) => {
        if (!fp[key]) fp[key] = { balls: 0, runs: 0, rows: 0 };
        fp[key].balls += Number(balls) || 0;
        fp[key].runs += Number(runs) || 0;
        fp[key].rows += 1;
    };
    ['A', 'B'].forEach(team => {
        ((rec && rec.battingCard && rec.battingCard[team]) || []).forEach(r => {
            add(`bat::${team}::${r.inningsNo || 1}`, r.balls, r.runs);
        });
        ((rec && rec.bowlingCard && rec.bowlingCard[team]) || []).forEach(r => {
            add(`bowl::${team}::${r.inningsNo || 1}`, (Number(r.overs) || 0) * 6 + (Number(r.balls) || 0), r.runs);
        });
    });
    return fp;
}

function footprintTotalBalls(rec) {
    const fp = matchRecordFootprint(rec);
    return Object.keys(fp).reduce((n, k) => n + (k.startsWith('bat::') ? fp[k].balls : 0), 0);
}

// Which (card, team, innings) groups would this write destroy?
function groupsLostBy(existing, incoming) {
    const was = matchRecordFootprint(existing);
    const now = matchRecordFootprint(incoming);
    const lost = [];
    Object.keys(was).forEach(key => {
        const a = was[key];
        const b = now[key] || { balls: 0, runs: 0, rows: 0 };
        if (!a.rows || (!a.balls && !a.runs)) return; // nothing real to lose
        const wipedOut = b.rows === 0;
        const shrank = (a.balls - b.balls) > SHRINK_TOLERANCE_BALLS;
        if (wipedOut || shrank) lost.push({ key, was: a, now: b });
    });
    return lost;
}

// Builds the record that should actually be written: the incoming one,
// with every group it would have destroyed put back from the stored copy.
// Returns { record, lost } — `lost` empty means the write was harmless and
// `record` is the incoming one untouched.
function guardMatchRecordWrite(existing, incoming) {
    if (!existing) return { record: incoming, lost: [] };
    const lost = groupsLostBy(existing, incoming);
    if (!lost.length) return { record: incoming, lost: [] };

    const merged = { ...incoming };
    merged.battingCard = { A: [...((incoming.battingCard && incoming.battingCard.A) || [])], B: [...((incoming.battingCard && incoming.battingCard.B) || [])] };
    merged.bowlingCard = { A: [...((incoming.bowlingCard && incoming.bowlingCard.A) || [])], B: [...((incoming.bowlingCard && incoming.bowlingCard.B) || [])] };
    merged.extras = { A: { ...((incoming.extras && incoming.extras.A) || {}) }, B: { ...((incoming.extras && incoming.extras.B) || {}) } };
    merged.fallOfWickets = { A: [...((incoming.fallOfWickets && incoming.fallOfWickets.A) || [])], B: [...((incoming.fallOfWickets && incoming.fallOfWickets.B) || [])] };
    merged.partnerships = { ...(incoming.partnerships || {}) };

    const restoredBattingTeams = new Set();
    const restoredInnings = new Set();

    lost.forEach(({ key }) => {
        const [card, team, innStr] = key.split('::');
        const inn = Number(innStr) || 1;
        const cardName = card === 'bat' ? 'battingCard' : 'bowlingCard';
        const keepRows = ((existing[cardName] && existing[cardName][team]) || []).filter(r => (r.inningsNo || 1) === inn);
        if (!keepRows.length) return;
        // Drop whatever partial rows the incoming write had for this exact
        // group and put the stored, fuller ones back in their place.
        merged[cardName][team] = merged[cardName][team].filter(r => (r.inningsNo || 1) !== inn).concat(keepRows.map(r => ({ ...r })));
        restoredInnings.add(inn);
        if (card === 'bat') restoredBattingTeams.add(team);
    });

    // A team whose batting we just put back must keep the totals that go
    // with it — a team score, its extras and its fall-of-wickets are sums
    // over that team's innings, so taking half from each side would leave
    // a scorecard whose own arithmetic no longer adds up.
    restoredBattingTeams.forEach(team => {
        const scoreKey = team === 'A' ? 'scoreA' : 'scoreB';
        if (existing[scoreKey]) merged[scoreKey] = { ...existing[scoreKey] };
        if (existing.extras && existing.extras[team]) merged.extras[team] = { ...existing.extras[team] };
        if (existing.fallOfWickets && existing.fallOfWickets[team]) merged.fallOfWickets[team] = [...existing.fallOfWickets[team]];
    });
    restoredInnings.forEach(inn => {
        if (existing.partnerships && existing.partnerships[inn]) merged.partnerships[inn] = existing.partnerships[inn];
    });
    // Never let the innings list itself shrink — it is what tells the
    // scorecard which team batted when.
    if ((existing.inningsArchive || []).length > (incoming.inningsArchive || []).length) {
        merged.inningsArchive = existing.inningsArchive;
    }
    // A result already recorded is never un-recorded by a write that is
    // simultaneously losing an innings.
    if (!merged.winningTeam && existing.winningTeam) merged.winningTeam = existing.winningTeam;

    return { record: merged, lost };
}

// Snapshots the record as it stands right now, before it is overwritten.
// Best-effort and never throws into the caller: a failed snapshot must
// never stop a match being saved.
async function versionMatchRecord(doc, reason, extra) {
    if (!matchVersionsCollection || !doc || !doc.matchId) return null;
    const important = !!(extra && (extra.destructive || extra.forced));
    const last = lastVersionAt[doc.matchId] || 0;
    if (!important && (Date.now() - last) < VERSION_MIN_INTERVAL_MS) return null;
    lastVersionAt[doc.matchId] = Date.now();
    try {
        const { _id, ...record } = doc;
        const res = await matchVersionsCollection.insertOne({
            ownerUid: doc.ownerUid || null,
            leagueKey: doc.leagueKey || null,
            matchId: doc.matchId,
            roomId: doc.roomId || null,
            reason: reason || 'write',
            versionedAt: Date.now(),
            ballsHeld: footprintTotalBalls(record),
            record,
            ...(extra || {})
        });
        const stale = await matchVersionsCollection
            .find({ ownerUid: doc.ownerUid || null, matchId: doc.matchId }, { projection: { _id: 1 } })
            .sort({ versionedAt: -1 }).skip(MAX_VERSIONS_PER_MATCH).toArray();
        if (stale.length) await matchVersionsCollection.deleteMany({ _id: { $in: stale.map(v => v._id) } });
        return res.insertedId;
    } catch (err) {
        console.log('versionMatchRecord error:', err);
        return null;
    }
}

// The ONE place a match record is written. Versions the current doc,
// runs the guard (unless forced), writes, and reports what it protected.
async function writeMatchRecordSafely(filter, incoming, opts) {
    opts = opts || {};
    const existing = await matchRecordsCollection.findOne(filter);
    // 🧊 the record the public last saw, kept while the owner's freeze is on
    await publishFreeze.holdRecord(existing, filter);
    const { record, lost } = opts.force ? { record: incoming, lost: [] } : guardMatchRecordWrite(existing, incoming);
    if (existing) {
        await versionMatchRecord(existing, opts.reason || 'write', { destructive: lost.length > 0, forced: !!opts.force });
    }
    if (lost.length) {
        console.log('🛟 Blocked a match-record write that would have erased saved cricket:', {
            matchId: filter.matchId, reason: opts.reason, lost: lost.map(l => `${l.key} ${l.was.balls}→${l.now.balls} balls`)
        });
    }
    await matchRecordsCollection.updateOne(filter, {
        $set: {
            ...record,
            ...(lost.length ? { dataLossBlockedAt: Date.now(), dataLossBlockedGroups: lost.map(l => l.key) } : {})
        }
    }, { upsert: !!opts.upsert });
    return { lost, existed: !!existing };
}

// ================================================================
// 🛟 PANEL STATE → MATCH RECORD
// The panel's own live state (what cricket-panel*.html keeps in memory,
// mirrors into localStorage on every ball, and pushes to the room's
// Firestore doc) is a complete scorecard in its own right. This turns one
// of those states into exactly the record shape matchRecordsCollection
// stores, so the Recovery Centre can rebuild a lost match out of any copy
// of it that survived — the scoring laptop's localStorage, one of its 300
// undo snapshots, or the room's last live state on the server.
// Mirrors buildMatchRecordForLeague() in cricket-panel3.html.
// ================================================================
function matchRecordFromPanelState(st, base) {
    if (!st || typeof st !== 'object') return null;
    base = base || {};
    const battingCard = { A: [...((st.battingCard && st.battingCard.A) || [])], B: [...((st.battingCard && st.battingCard.B) || [])] };
    const bowlingCard = { A: [...((st.bowlingCard && st.bowlingCard.A) || [])], B: [...((st.bowlingCard && st.bowlingCard.B) || [])] };
    const inningsNumber = Number(st.inningsNumber) || 1;
    const battingTeam = st.battingTeam === 'B' ? 'B' : 'A';
    const bowlingTeam = battingTeam === 'A' ? 'B' : 'A';

    // The batters/bowler still at the crease are not in the cards yet —
    // the panel folds them in at save time, and so must this.
    [st.striker, st.nonStriker].forEach(p => {
        if (p && p.name && !battingCard[battingTeam].some(b => b.name === p.name && (b.inningsNo || 1) === inningsNumber)) {
            battingCard[battingTeam].push({ name: p.name, runs: p.runs || 0, balls: p.balls || 0, fours: p.fours || 0, sixes: p.sixes || 0, out: false, howOut: 'not out', inningsNo: inningsNumber });
        }
    });
    const bw = st.bowler;
    if (bw && bw.name && ((bw.overs || 0) > 0 || (bw.balls || 0) > 0) && !bowlingCard[bowlingTeam].some(b => b.name === bw.name && (b.inningsNo || 1) === inningsNumber)) {
        bowlingCard[bowlingTeam].push({ ...bw, inningsNo: inningsNumber });
    }

    // Every innings this team has played, current one included.
    const archive = Array.isArray(st.inningsArchive) ? st.inningsArchive : [];
    const entries = archive.map(i => ({ no: i.no, team: i.team, archived: i }));
    if (!entries.some(e => e.no === inningsNumber)) entries.push({ no: inningsNumber, team: battingTeam, archived: null });
    entries.sort((a, b) => a.no - b.no);
    const liveScore = st.score || { runs: 0, wickets: 0, overs: 0, balls: 0 };
    const scoreForTeam = (teamKey) => {
        const mine = entries.filter(e => e.team === teamKey);
        if (!mine.length) return { runs: 0, wickets: 0, overs: '0.0' };
        let runs = 0, balls = 0, wickets = 0;
        mine.forEach(e => {
            if (e.archived) {
                runs += Number(e.archived.runs) || 0;
                balls += oversStrToBallsCount(e.archived.overs);
                wickets = Number(e.archived.wickets) || 0;
            } else {
                runs += Number(liveScore.runs) || 0;
                balls += (Number(liveScore.overs) || 0) * 6 + (Number(liveScore.balls) || 0);
                wickets = Number(liveScore.wickets) || 0;
            }
        });
        return { runs, wickets, overs: ballsToOversStr(balls) };
    };

    // Partnerships, from the panel's own ball log, by the same rules
    // computeLivePartnerships() uses.
    const partnerships = { 1: [], 2: [], 3: [], 4: [] };
    const ballLog = Array.isArray(st.ballLog) ? st.ballLog : [];
    [1, 2, 3, 4].forEach(inn => {
        const mine = ballLog.filter(b => (b.innings || 1) === inn);
        if (!mine.length) return;
        let cur = null, wkts = 0, prev = '0-0';
        mine.forEach(b => {
            const pairKey = [b.striker || '', b.nonStriker || ''].sort().join('|');
            if (!cur || cur.pairKey !== pairKey) {
                if (cur) partnerships[inn].push(cur);
                cur = { pairKey, batters: [b.striker, b.nonStriker], runs: 0, balls: 0, forWicket: wkts + 1, startScore: prev, endScore: prev };
            }
            cur.runs += Number(b.runs) || 0;
            if (['Wd', 'Nb', 'WdW', 'NbW'].indexOf(b.ballType) === -1) cur.balls++;
            if (b.isWicket) wkts++;
            cur.endScore = b.scoreAfter || cur.endScore;
            prev = b.scoreAfter || prev;
        });
        if (cur) partnerships[inn].push(cur);
    });

    return {
        matchId: base.matchId || st.tournamentMatchId || null,
        roomId: base.roomId || null,
        savedAt: new Date().toISOString(),
        venue: st.venue || '',
        streamUrl: st.streamUrl || '',
        streamMoreDays: cleanStreamMoreDays(st.streamMoreDays),
        streamPerDay: !!st.streamPerDay,
        dayLabel: String(st.dayLabel || '').slice(0, 24),
        format: st.format || 'T20',
        teamA: { name: (st.teamA && st.teamA.name) || 'Team A', short: (st.teamA && st.teamA.short) || '', color: (st.teamA && st.teamA.color) || '', logoUrl: (st.teamA && st.teamA.logoUrl) || '' },
        teamB: { name: (st.teamB && st.teamB.name) || 'Team B', short: (st.teamB && st.teamB.short) || '', color: (st.teamB && st.teamB.color) || '', logoUrl: (st.teamB && st.teamB.logoUrl) || '' },
        winningTeam: (st.milestonesHit && st.milestonesHit['match-result'] && st.matchWinnerKey) ? st.matchWinnerKey : null,
        scoreA: scoreForTeam('A'),
        scoreB: scoreForTeam('B'),
        battingCard,
        bowlingCard,
        inningsArchive: archive.map(i => ({ ...i })),
        extras: { A: { ...((st.extras && st.extras.A) || {}) }, B: { ...((st.extras && st.extras.B) || {}) } },
        fallOfWickets: { A: [...((st.fallOfWickets && st.fallOfWickets.A) || [])], B: [...((st.fallOfWickets && st.fallOfWickets.B) || [])] },
        partnerships,
        dayNumber: st.dayNumber || 1,
        dayStatus: st.dayStatus || 'LIVE'
    };
}

// A panel state's ball log, in the exact shape ballsCollection stores —
// so deliveries that never reached the server (scored while the internet
// was down) can be put back into the permanent log, not just the
// scorecard. Mirrors logBallToDb() in cricket-panel3.html.
function ballDocsFromPanelState(st, matchId, ownerUid) {
    const log = (st && Array.isArray(st.ballLog)) ? st.ballLog : [];
    return log.map(b => {
        const kind = b.ballType;
        const isWicket = kind === 'W' || kind === 'WdW' || kind === 'NbW' || !!b.isWicket;
        // A Run Out whose completed runs were byes / leg byes (see runsAs in
        // the panel) is that delivery with a dismissal, exactly as logBall stores it.
        const dbKind = (kind === 'W' && (b.runs || 0) > 0 && b.runsAs === 'bye') ? 'B'
            : (kind === 'W' && (b.runs || 0) > 0 && b.runsAs === 'legbye') ? 'LB'
            : kind === 'WdW' ? 'Wd' : kind === 'NbW' ? 'Nb' : kind;
        const parts = String(b.over || '0.0').split('.');
        return {
            matchId,
            ownerUid: ownerUid || null,
            innings: Number(b.innings) || 1,
            over: parseInt(parts[0], 10) || 0,
            ballInOver: parseInt(parts[1], 10) || 0,
            kind: dbKind,
            runs: Number(b.runs) || 0,
            battingTeam: b.battingTeam === 'B' ? 'B' : 'A',
            striker: personName(b.striker),
            strikerKey: playerKey(personName(b.striker)),
            nonStriker: personName(b.nonStriker),
            nonStrikerKey: playerKey(personName(b.nonStriker)),
            bowler: personName(b.bowler),
            bowlerKey: playerKey(personName(b.bowler)),
            dismissal: isWicket ? { type: b.dismissalType || 'Out', fielder: personName(b.fielderName) } : null,
            dismissalFielderKey: playerKey(personName(b.fielderName)),
            // the wagon wheel shot marked on this delivery, as setBallShot stores it
            ...(sanitizeShot(b.shot) ? { shot: sanitizeShot(b.shot) } : {}),
            // where it pitched, as setBallPitch stores it
            ...(kind !== 'PEN' && b.pitch && sanitizePitch(b.pitch) ? { pitch: sanitizePitch(b.pitch) } : {}),
            // the delivery's analysis, as setBallAnalysis stores it
            ...(kind !== 'PEN' && b.analysis && sanitizeAnalysis(b.analysis) ? { analysis: sanitizeAnalysis(b.analysis) } : {}),
            timestamp: Number(b.timestamp) || 0,
            recoveredAt: Date.now()
        };
    });
}

// ================================================================
// 🛟 UNDONE / RE-SCORED DELIVERIES
//
// The panel's Undo takes a delivery off the panel's own scorecard, but the
// row it already wrote to ballsCollection stays exactly where it is —
// nothing has ever removed it. That is invisible while the panel's own
// record is the one being read, and it only surfaces when a scorecard is
// rebuilt from the ball log (a correction, or a Recovery Centre restore):
// the rebuilt innings then carries both the delivery that was undone AND
// the one bowled in its place, so the total reads a few runs and a few
// balls too high.
//
// They are recognisable: a re-scored ball lands on the SAME
// (innings, over, ballInOver) as the one it replaced, and both are legal
// deliveries. A wide or a no ball legitimately shares its slot with the
// delivery re-bowled after it, so those are never candidates — only two or
// more LEGAL deliveries in one slot, of which the last one recorded is the
// one that actually counted.
//
// This only ever proposes; the owner sees the list and the resulting
// totals before anything moves, and what moves goes to ballsArchive.
// ================================================================

// One entry per innings actually bowled, derived from the ball log —
// {no, team, runs, wickets, overs, declared}. A scorecard rebuilt purely
// from deliveries has no innings list of its own, and that list is what
// tells the public page which team batted when, and carries the declaration
// flag. Only the recovery paths use this: a live sync must never touch the
// archive, because there the panel owns it. Any `declared` already recorded
// is kept — a ball log cannot know a declaration.
function inningsArchiveFromBalls(balls, existing) {
    const per = {};
    // Super Over deliveries (innings 101+) are their own section — never a
    // regulation innings in the archive the scorecard trusts.
    balls.filter(b => !isSuperOverBall(b)).forEach(b => {
        const inn = b.innings || 1;
        const team = b.battingTeam === 'B' ? 'B' : 'A';
        if (!per[inn]) per[inn] = { no: inn, team, runs: 0, wickets: 0, legalBalls: 0 };
        const e = per[inn];
        e.runs += b.runs || 0;
        if (b.dismissal) e.wickets++;
        if (deriveBallFacts(b.kind, b.runs, b).legalBall) e.legalBalls++;
    });
    const wasDeclared = {};
    (existing || []).forEach(x => { if (x && x.declared) wasDeclared[Number(x.no)] = true; });
    return Object.keys(per).map(Number).sort((a, b) => a - b).map(no => ({
        no,
        team: per[no].team,
        runs: per[no].runs,
        wickets: per[no].wickets,
        overs: ballsToOversStr(per[no].legalBalls),
        declared: !!wasDeclared[no]
    }));
}

// ================================================================
// 🛟 SAVED SCORECARD → THE ROOM'S LIVE STATE
//
// The saved record and the room's live state are two different stores with
// two different readers: the tournament/match pages read the record, while
// the panel and any /cricket-scorecard?room=… page read the live state
// straight off the socket. Repairing the record therefore leaves the panel
// and the live page still showing whatever the room last held — which,
// after this incident, is the truncated copy.
//
// This turns a corrected record (plus its deliveries) back into the panel
// state shape and pushes it into the room, so every reader agrees again.
// It is only ever for a match that is over: it carries a deliberately large
// localRev so a panel that reconnects adopts it instead of re-asserting its
// own stale copy (see the liveCricketScore handler in cricket-panel*.html).
// ================================================================
function panelStateFromMatchRecord(rec, balls, previous) {
    const archive = (rec.inningsArchive || []).map(i => ({ ...i })).sort((a, b) => (Number(a.no) || 0) - (Number(b.no) || 0));
    const lastInn = archive.length ? archive[archive.length - 1] : null;
    const archivedNo = lastInn ? (Number(lastInn.no) || 0) : 0;
    // 🐛 The innings that ENDS a match (a chase won, or the last side all out)
    // is never archived — the panel archives an innings only when the next one
    // starts. Taking the last ARCHIVED innings as the one on the field put a
    // won chase back to "1st innings, the first side batting, its total": the
    // panel's own scorecard lost the winners' score, and its batting / bowling
    // cards lost their innings. The deliveries say which innings was played
    // last and who batted it; the record's totals (the team's total less its
    // archived innings) give its score — as panelStateFromSavedMatch does.
    const regularInn = (b) => { const n = Number(b && b.innings) || 1; return n < 100 ? n : 0; };
    const playedNo = balls.reduce((m, b) => Math.max(m, regularInn(b)), 0);
    let inningsNumber = lastInn ? archivedNo : 1;
    let battingTeam = lastInn ? (lastInn.team === 'B' ? 'B' : 'A') : 'A';
    let liveScore = null, liveDeclared = !!(lastInn && lastInn.declared), keepCrease = false;
    if (playedNo > archivedNo) {
        inningsNumber = playedNo;
        const own = balls.filter(b => regularInn(b) === playedNo && (b.battingTeam === 'A' || b.battingTeam === 'B'));
        battingTeam = own.length ? own[own.length - 1].battingTeam : (lastInn ? (lastInn.team === 'A' ? 'B' : 'A') : 'A');
        const tot = (battingTeam === 'A' ? rec.scoreA : rec.scoreB) || {};
        const mine = archive.filter(i => i.team === battingTeam);
        const legal = Math.max(0, oversStrToBallsCount(tot.overs) - mine.reduce((n, i) => n + oversStrToBallsCount(i.overs), 0));
        liveScore = {
            runs: Math.max(0, (Number(tot.runs) || 0) - mine.reduce((n, i) => n + (Number(i.runs) || 0), 0)),
            wickets: Number(tot.wickets) || 0,
            overs: Math.floor(legal / 6),
            balls: legal % 6
        };
        liveDeclared = false;
    } else if (lastInn && previous && Number(previous.inningsNumber) === archivedNo + 1 && (previous.battingTeam === 'A' || previous.battingTeam === 'B')) {
        // the next innings has begun on the panel, no ball bowled in it yet
        inningsNumber = archivedNo + 1;
        battingTeam = previous.battingTeam;
        liveScore = { runs: 0, wickets: 0, overs: 0, balls: 0, ...(previous.score || {}) };
        liveDeclared = !!previous.declared;
        keepCrease = true;
    }
    const lastBalls = oversStrToBallsCount(lastInn && lastInn.overs);

    // The panel's own ball log, rebuilt from the canonical deliveries — this
    // is what its commentary, over summary and Excel export read.
    const running = {};
    // 🎯 a pitch spot the room's live ball log holds for a delivery whose
    // stored row missed it (by the delivery's own id — never by over.ball)
    // 🏏 …and its delivery analysis, the same way
    const livePitch = new Map(), liveAnalysis = new Map();
    ((previous && Array.isArray(previous.ballLog)) ? previous.ballLog : []).forEach(e => {
        if (e && e.deliveryId && e.pitch) livePitch.set(String(e.deliveryId), e.pitch);
        if (e && e.deliveryId && e.analysis) liveAnalysis.set(String(e.deliveryId), e.analysis);
    });
    const ballLog = balls.map(b => {
        const inn = b.innings || 1;
        const bt = b.battingTeam === 'B' ? 'B' : 'A';
        const spot = b.pitch || (b.ballUid ? livePitch.get(String(b.ballUid)) : null);
        const an = b.analysis || (b.ballUid ? liveAnalysis.get(String(b.ballUid)) : null);
        if (!running[inn]) running[inn] = { runs: 0, wickets: 0 };
        running[inn].runs += b.runs || 0;
        if (b.dismissal) running[inn].wickets++;
        return {
            innings: inn,
            battingTeam: bt,
            // the delivery's id, as the panel's own log keeps it (its clips name it)
            deliveryId: b.ballUid || null,
            over: `${b.over}.${b.ballInOver}`,
            ballType: b.kind,
            striker: b.striker || '',
            nonStriker: b.nonStriker || '',
            bowler: b.bowler || '',
            runs: b.runs || 0,
            isWicket: !!b.dismissal,
            dismissal: b.dismissal ? (b.dismissal.type || 'Out') : null,
            dismissalType: b.dismissal ? (b.dismissal.type || null) : null,
            fielderName: b.dismissal ? (b.dismissal.fielder || null) : null,
            scoreAfter: `${running[inn].runs}-${running[inn].wickets}`,
            // 🎯 where it pitched (Bowler Type & Pitch Map), so a corrected
            // match keeps its pitch map
            ...(spot && b.kind !== 'PEN' && sanitizePitch(spot) ? { pitch: sanitizePitch(spot) } : {}),
            ...(an && b.kind !== 'PEN' && sanitizeAnalysis(an) ? { analysis: sanitizeAnalysis(an) } : {}),
            timestamp: b.timestamp || 0
        };
    });

    // The two at the crease and the bowler in the middle of his over are
    // held separately from the cards, and the panel shows them as their own
    // tiles — so leaving the room's old ones in place means a panel that
    // reads this still shows the batters on the stale figures next to a
    // corrected total. Take them from the last delivery, with their real
    // figures out of the corrected cards.
    // (an innings just begun has no delivery yet: the panel's own crease stands)
    const lastBall = balls.length && !keepCrease ? balls[balls.length - 1] : null;
    const battingRows = ((rec.battingCard || {})[battingTeam] || []).filter(r => (r.inningsNo || 1) === inningsNumber);
    const bowlingRows = ((rec.bowlingCard || {})[battingTeam === 'A' ? 'B' : 'A'] || []).filter(r => (r.inningsNo || 1) === inningsNumber);
    const batTile = (name) => {
        const r = battingRows.find(x => x.name === name);
        return { name: name || '', runs: (r && r.runs) || 0, balls: (r && r.balls) || 0, fours: (r && r.fours) || 0, sixes: (r && r.sixes) || 0 };
    };
    const bowlTile = (name) => {
        const r = bowlingRows.find(x => x.name === name);
        return {
            name: name || '', overs: (r && r.overs) || 0, balls: (r && r.balls) || 0,
            maidens: (r && r.maidens) || 0, runs: (r && r.runs) || 0, wickets: (r && r.wickets) || 0,
            runsThisOver: 0, wicketsThisOver: 0
        };
    };

    // A panel that reconnects keeps its own copy only while its revision is
    // HIGHER than the server's, so this has to clear whatever it is holding.
    const prevRev = Number(previous && previous.localRev) || 0;
    return {
        ...(previous || {}),
        format: rec.format || (previous && previous.format) || 'T20',
        venue: rec.venue || '',
        streamUrl: rec.streamUrl || '',
        streamMoreDays: cleanStreamMoreDays(rec.streamMoreDays),
        streamPerDay: !!rec.streamPerDay,
        dayLabel: String(rec.dayLabel || '').slice(0, 24),
        // a logo too big for the record is saved there as '' — never let that
        // blank out the logo the room is still holding
        teamA: { ...((previous && previous.teamA) || {}), ...(rec.teamA || {}), ...((rec.teamA && rec.teamA.logoUrl) || !(previous && previous.teamA && previous.teamA.logoUrl) ? {} : { logoUrl: previous.teamA.logoUrl }) },
        teamB: { ...((previous && previous.teamB) || {}), ...(rec.teamB || {}), ...((rec.teamB && rec.teamB.logoUrl) || !(previous && previous.teamB && previous.teamB.logoUrl) ? {} : { logoUrl: previous.teamB.logoUrl }) },
        battingTeam,
        inningsNumber,
        score: liveScore || {
            runs: (lastInn && lastInn.runs) || 0,
            wickets: (lastInn && lastInn.wickets) || 0,
            overs: Math.floor(lastBalls / 6),
            balls: lastBalls % 6
        },
        declared: liveDeclared,
        striker: lastBall ? batTile(lastBall.striker) : ((previous && previous.striker) || { name: '', runs: 0, balls: 0, fours: 0, sixes: 0 }),
        nonStriker: lastBall ? batTile(lastBall.nonStriker) : ((previous && previous.nonStriker) || { name: '', runs: 0, balls: 0, fours: 0, sixes: 0 }),
        bowler: lastBall ? bowlTile(lastBall.bowler) : ((previous && previous.bowler) || { name: '', overs: 0, balls: 0, maidens: 0, runs: 0, wickets: 0, runsThisOver: 0, wicketsThisOver: 0 }),
        battingCard: rec.battingCard || { A: [], B: [] },
        bowlingCard: rec.bowlingCard || { A: [], B: [] },
        extras: rec.extras || { A: {}, B: {} },
        fallOfWickets: rec.fallOfWickets || { A: [], B: [] },
        inningsArchive: archive,
        ballLog,
        matchResultText: rec.matchResultText || (previous && previous.matchResultText) || '',
        matchWinnerKey: rec.winningTeam || null,
        milestonesHit: { ...((previous && previous.milestonesHit) || {}), 'match-result': !!rec.winningTeam },
        tournamentMatchId: rec.matchId,
        localRev: prevRev + 100000,
        localRevAt: Date.now(),
        repairedAt: Date.now()
    };
}

// Overs the ball log is short of. An over is six legal deliveries; one that
// holds fewer, and is not the last over of its innings, is an over where a
// delivery never reached the log — the internet dropped for a moment, or a
// ball was undone and never re-scored. That is invisible in the runs (a dot
// ball costs nothing) and shows up only as an over count that is a ball or
// two behind what the commentary itself is labelling.
function findIncompleteOvers(balls) {
    const overs = {};
    balls.forEach(b => {
        if (b.kind === 'PEN' || b.kind === 'OUT') return;
        const inn = b.innings || 1;
        const key = `${inn}|${b.over}`;
        if (!overs[key]) overs[key] = { innings: inn, over: b.over, legal: 0, rows: 0, bowler: b.bowler || null, strikers: new Set(), wicket: false, lastAt: 0 };
        const o = overs[key];
        o.rows++;
        if (b.kind !== 'Wd' && b.kind !== 'Nb') o.legal++;
        if (b.dismissal) o.wicket = true;
        if (b.striker) o.strikers.add(b.striker);
        if (b.nonStriker) o.strikers.add(b.nonStriker);
        if (!o.bowler && b.bowler) o.bowler = b.bowler;
        o.lastAt = Math.max(o.lastAt, b.timestamp || 0);
    });
    // The final over of each innings is allowed to be short — the innings
    // ended there.
    const lastOverOf = {};
    Object.values(overs).forEach(o => {
        lastOverOf[o.innings] = Math.max(lastOverOf[o.innings] || 0, Number(o.over) || 0);
    });
    return Object.values(overs)
        .filter(o => o.legal < 6 && Number(o.over) !== lastOverOf[o.innings])
        .map(o => ({
            innings: o.innings, over: o.over, legal: o.legal, missing: 6 - o.legal,
            bowler: o.bowler, batters: [...o.strikers], hadWicket: o.wicket, lastAt: o.lastAt
        }))
        .sort((a, b) => a.innings - b.innings || a.over - b.over);
}

function findRescoredDeliveries(balls) {
    const slots = {};
    balls.forEach(b => {
        // A wide/no ball shares its slot by the Laws; a penalty is not a
        // delivery at all. Neither can be a re-score of the other.
        if (b.kind === 'Wd' || b.kind === 'Nb' || b.kind === 'PEN' || b.kind === 'OUT') return;
        const key = `${b.innings || 1}|${b.over}|${b.ballInOver}`;
        (slots[key] = slots[key] || []).push(b);
    });
    const superseded = [];
    Object.keys(slots).forEach(key => {
        const list = slots[key].slice().sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
        if (list.length < 2) return;
        const kept = list[list.length - 1];
        list.slice(0, -1).forEach(b => superseded.push({ ball: b, keptInstead: kept, slot: key }));
    });
    return superseded;
}

async function syncMatchRecordFromBalls(ownerUid, matchId, opts) {
    // 🛟 opts.force — this rebuild is a DELIBERATE rewrite (an owner
    // correction, a delivery deleted on purpose, a Recovery Centre
    // restore), so it is allowed to make the scorecard smaller. The
    // per-ball live path never passes it: see the MATCH DATA SAFETY NET
    // section above for why a live rebuild must never be able to erase an
    // innings the saved record already holds.
    opts = opts || {};
    if (!ballsCollection || !matchRecordsCollection || !matchId) return { synced: false, reason: 'not-configured' };
    try {
        // Only UPDATE an existing shell doc (created by the normal
        // POST /api/league/:name/match save at match start) — never upsert
        // here, since we don't know leagueKey/teamA/teamB and must not
        // create/own a competing record for this matchId.
        //
        // 🩹 FIX: `matchId` here comes straight off ball docs (see callers —
        // e.g. mergePlayersDeep groups targets by `b.matchId`), and ball
        // docs are keyed by the LIVE ROOM id, which is not always the same
        // value as the permanent archived matchId a finished match is saved
        // under in matchRecordsCollection (see the roomId-vs-matchId
        // comments elsewhere in this file, e.g. GET /api/public/match/:id
        // and the clip-lookup `m.roomId || m.matchId` fallbacks). A plain
        // { ownerUid, matchId } lookup silently misses whenever those two
        // differ, so this function was a no-op for those matches — balls
        // and clips got corrected, but the persisted battingCard/
        // bowlingCard (and everything derived from it: tournament
        // leaderboards, player-highlights stats) stayed stale. Matching on
        // roomId too, and always writing back using the doc's OWN matchId
        // (never the possibly-a-roomId value we were called with), fixes
        // that the same way the public-match lookup already does.
        let existing = ownerUid ? await matchRecordsCollection.findOne(
            { ownerUid, $or: [{ matchId }, { roomId: matchId }] },
            { projection: { leagueKey: 1, matchId: 1, roomId: 1, ownerUid: 1, importSource: 1 } }
        ) : null;
        // 🩹 FIX (scorecard not reflecting merges/edits): the saved record's
        // ownerUid can differ from the uid we were called with (record saved
        // by another authorised creator, or saved before ownerUid was
        // stamped). The lookup above then missed and this function silently
        // did nothing — balls were corrected but the scorecard the public
        // page reads (matchRecords) stayed stale. Fall back to matching by
        // matchId/roomId alone (ids are unique per match) and write back to
        // that exact doc by _id.
        if (!existing) {
            existing = await matchRecordsCollection.findOne(
                { $or: [{ matchId }, { roomId: matchId }] },
                { projection: { leagueKey: 1, matchId: 1, roomId: 1, ownerUid: 1, importSource: 1 } }
            );
            if (existing) console.log('[syncDebug] record matched by id only (ownerUid differed)', { matchId, calledWith: ownerUid, recordOwner: existing.ownerUid });
        }
        // 🔍 TEMP DEBUG — remove once the stale-leaderboard issue is
        // confirmed fixed. Prints exactly what this sync attempt saw, so a
        // silent miss/mismatch shows up in the Render logs instead of just
        // failing invisibly.
        console.log('[syncDebug] called with', { ownerUid, matchId });
        console.log('[syncDebug] existing doc found:', existing ? { leagueKey: existing.leagueKey, matchId: existing.matchId, roomId: existing.roomId } : null);
        if (!existing) { console.log('[syncDebug] NO MATCHING matchRecords DOC — aborting sync', { matchId }); return { synced: false, reason: 'no-match-record' }; }
        // 📷 A scorecard imported from photos has no ball log: rebuilding it
        // from (stray) deliveries would replace its real figures.
        if (existing.importSource) return { synced: false, reason: 'imported-scorecard' };
        const cards = await buildLiveCardsFromBalls(matchId);
        console.log('[syncDebug] recomputed bowlingCard A:', JSON.stringify((cards.bowlingCard && cards.bowlingCard.A) || []));
        console.log('[syncDebug] recomputed bowlingCard B:', JSON.stringify((cards.bowlingCard && cards.bowlingCard.B) || []));
        const guard = await writeMatchRecordSafely(
            { _id: existing._id, matchId: existing.matchId },
            // ownerCorrectedAt: an OWNER's correction, which a later panel save
            // must not roll back. A rebuild the panel itself asked for (its
            // Undo, a bowler it assigned) is the panel's own scoring — marking
            // it would stop every later panel save from fixing the totals.
            { ...cards, liveSyncedAt: Date.now(), ...(opts.force && !opts.panel ? { ownerCorrectedAt: Date.now() } : {}) },
            { reason: opts.reason || 'balls-sync', force: !!opts.force }
        );
        if (guard.lost.length) {
            console.log('[syncDebug] kept saved cricket the ball log no longer has:', guard.lost.map(l => l.key).join(', '));
        }
        // Public tournament portal caches its payload for up to 4s (see
        // PUBLIC_CACHE_TTL_MS below) — invalidate it now so viewers see
        // this ball within ~1s instead of waiting out the full TTL.
        if (leaguesCollection) {
            const league = await leaguesCollection.findOne({ ownerUid: existing.ownerUid || ownerUid, leagueKey: existing.leagueKey }, { projection: { publicToken: 1 } });
            if (league && league.publicToken) publicTournamentCache.delete(league.publicToken);
        }
        return { synced: true };
    } catch (err) {
        console.log('syncMatchRecordFromBalls error:', err);
        return { synced: false, reason: 'error' };
    }
}

// 🎯 BOWLER ASSIGNMENT / CORRECTION FROM THE SCORING PANEL — changes WHO
// BOWLED the given deliveries in the permanent log, nothing else (score,
// runs, extras, wickets, striker and ball count are untouched; no delivery
// is created or removed). Then the saved scorecard is rebuilt from the
// balls, so the website shows exactly what the panel shows.
//   op = { innings, over, bowler, bowlerId, deliveryIds[], allHaveIds, fromBowlers[] }
// Deliveries are matched by their own ids (ballUid) when every one has one;
// otherwise by innings + over, limited to the bowler(s) they were moved from
// (an empty name = scored without a bowler) — never a whole match.
async function reassignBowlerInDb(matchId, op, hintUid) {
    if (!ballsCollection) return { ok: false, retry: true, error: 'db-unavailable' };
    const bowler = personName(op && op.bowler);
    const innings = Number(op && op.innings);
    const over = Number(op && op.over);
    if (!matchId || !bowler || bowler.length > 80 || !Number.isFinite(innings) || !Number.isFinite(over) || over < 0) {
        return { ok: false, retry: false, error: 'bad-request' };
    }
    const ids = Array.isArray(op.deliveryIds) ? op.deliveryIds.map(String).filter(Boolean).slice(0, 60) : [];
    let filter;
    if (ids.length && op.allHaveIds) {
        filter = { matchId, ballUid: { $in: ids }, kind: { $nin: ['PEN', 'OUT'] } };
    } else {
        const from = (Array.isArray(op.fromBowlers) ? op.fromBowlers : []).map(personName);
        const keys = from.filter(Boolean).map(playerKey);
        const or = [];
        if (keys.length) or.push({ bowlerKey: { $in: keys } });
        if (from.some(n => !n)) or.push({ bowler: { $in: ['', null] } }, { bowler: { $exists: false } });
        if (!or.length) return { ok: true, updated: 0 };
        filter = { matchId, innings, over, kind: { $nin: ['PEN', 'OUT'] }, $or: or };
        if (ids.length) filter = { $or: [filter, { matchId, ballUid: { $in: ids }, kind: { $nin: ['PEN', 'OUT'] } }] };
    }
    const docs = await ballsCollection.find(filter).toArray();
    if (!docs.length) return { ok: true, updated: 0 };
    const ownerUid = docs[0].ownerUid || await resolveOwnerUidForMatch(matchId, hintUid);
    const bowlerPlayerId = ownerUid ? await resolvePlayerIdExplicit(ownerUid, op.bowlerId, bowler) : null;
    const now = Date.now();
    await ballsCollection.bulkWrite(docs.map(d => ({
        updateOne: {
            filter: { _id: d._id },
            update: { $set: {
                bowler, bowlerKey: playerKey(bowler), bowlerId: op.bowlerId ? String(op.bowlerId) : null,
                bowlerPlayerId: bowlerPlayerId || null, bowlerAssignedAt: now,
                bowlerAssignedFrom: d.bowler || null
            } }
        }
    })));
    // Clips follow their delivery onto the right bowler (same as the
    // website's own bowler correction).
    if (clipsCollection) {
        // A clip is matched to its delivery by id first; clips from before
        // delivery ids are matched by over + the bowler they were filed
        // under — including "no bowler yet" when some of these deliveries
        // were Unassigned (they used to be left behind in a mixed over).
        const fromKeys = [...new Set(docs.map(d => d.bowlerKey).filter(Boolean))];
        const uids = docs.map(d => d.ballUid).filter(Boolean).map(String);
        const anyUnassigned = docs.some(d => !d.bowlerKey);
        const or = [
            ...(uids.length ? [{ deliveryId: { $in: uids } }] : []),
            ...(fromKeys.length ? [{ bowlerKey: { $in: fromKeys }, deliveryId: { $nin: uids } }] : []),
            ...(anyUnassigned ? [{ bowlerKey: { $in: [null, ''] }, deliveryId: { $nin: uids } }] : [])
        ];
        clipsCollection.updateMany(
            { matchId, innings, over, ...(or.length ? { $or: or } : {}) },
            { $set: { bowlerName: bowler, bowlerKey: playerKey(bowler), ...(bowlerPlayerId ? { bowlerPlayerId } : {}) } }
        ).then(() => invalidateClipsCache(matchId)).catch(err => console.log('Clip resync after bowler assignment error:', err));
    }
    if (ownerUid) scheduleMatchRecordSync(ownerUid, matchId, { force: true, panel: true, reason: 'panel bowler assignment' });
    await logAuditAction('panel scorer', 'Panel bowler assignment',
        `Match ${matchId} — Innings ${innings} Over ${over + 1}: ${[...new Set(docs.map(d => d.bowler || 'Unassigned'))].join(', ')} → ${bowler}`,
        { balls: docs.map(d => ({ _id: d._id, bowler: d.bowler || null })) }, { bowler },
        { matchId, ballIds: docs.map(d => String(d._id)) });
    return { ok: true, updated: docs.length };
}

// 🛟 Deliveries undone on the panel, remembered for a while: an Undo can
// overtake its own delivery (the panel sends it the moment the operator
// presses Undo, while logBall is still resolving players), and the
// delivery must not land in the log after its undo.
const undoneBallUids = new Map(); // `${matchId}|${ballUid}` -> expiresAt
const UNDONE_BALL_TTL_MS = 30 * 60 * 1000;
function markBallUndone(matchId, ballUid) {
    const now = Date.now();
    if (undoneBallUids.size > 5000) for (const [k, t] of undoneBallUids) if (t < now) undoneBallUids.delete(k);
    undoneBallUids.set(`${matchId}|${ballUid}`, now + UNDONE_BALL_TTL_MS);
}
function isBallUndone(matchId, ballUid) {
    const t = undoneBallUids.get(`${matchId}|${ballUid}`);
    return !!t && t > Date.now();
}

// 🧮 THE PANEL SCORED THE MATCH — its ball log is the record of it. When the
// panel saves a finished match it sends the id of every delivery it holds.
// A row in the server's ball log that the panel does not have (a delivery
// undone on the panel whose undo never reached the server) would put runs,
// wickets and balls into the website's scorecard that were never scored:
// such rows are moved to ballsArchive. Only when that is provably right —
// the rows that remain must reproduce the panel's own totals for both
// sides exactly; otherwise (a panel holding an older copy of the match, an
// owner correction that changed the runs) nothing is touched. Penalties
// (their own ids), rows with no id (older matches) and deliveries the owner
// added by hand are never candidates.
async function reconcileBallLogWithPanel(ids, deliveryIds, panelScores, by) {
    if (!ballsCollection || !ids.length) return { removed: 0 };
    const keep = new Set(deliveryIds.map(String));
    const balls = await ballsCollection.find({ matchId: { $in: ids } }).toArray();
    const stray = balls.filter(b => b.ballUid && !keep.has(String(b.ballUid)) && b.kind !== 'PEN' && !b.insertedAt && !b.insertedBy && !b.addedByOwnerAt);
    if (!stray.length) return { removed: 0 };
    const strayIds = new Set(stray.map(b => String(b._id)));
    const cards = buildLiveCardsFromBallsArray(balls.filter(b => !strayIds.has(String(b._id))));
    const same = (a, b) => !!a && !!b && Number(a.runs) === Number(b.runs) && Number(a.wickets) === Number(b.wickets) && String(a.overs) === String(b.overs);
    if (!same(cards.scoreA, panelScores.A) || !same(cards.scoreB, panelScores.B)) {
        console.log(`🧮 [BALL LOG] ${ids.join('/')}: ${stray.length} delivery(ies) not on the panel, but without them the log would not match the panel's totals — left as they are`);
        return { removed: 0, mismatch: true };
    }
    if (ballsArchiveCollection) {
        await ballsArchiveCollection.insertMany(stray.map(d => ({
            ...d, _id: undefined, originalBallId: String(d._id),
            archivedAt: Date.now(), archivedBy: by || 'panel', reason: 'not in the panel\'s ball log (undone on the panel)'
        })), { ordered: false });
    }
    await ballsCollection.deleteMany({ _id: { $in: stray.map(b => b._id) } });
    console.log(`🧮 [BALL LOG] ${ids.join('/')}: ${stray.length} delivery(ies) the panel had undone moved to ballsArchive — the log now matches the panel`);
    return { removed: stray.length };
}

function scheduleMatchRecordSync(ownerUid, matchId, opts) {
    if (!ownerUid || !matchId) return;
    clearTimeout(matchRecordSyncTimers[matchId]);
    matchRecordSyncTimers[matchId] = setTimeout(() => {
        // An undo is the one live-path rebuild that is MEANT to make the
        // scorecard smaller, so it carries force — see the safety net.
        syncMatchRecordFromBalls(ownerUid, matchId, opts || {});
    }, 900);
}

const hydratedRooms = {}; // room -> true once we've pulled its saved state from Firestore.
// Without this, getRoomState() below was hitting Firestore on EVERY single
// call — every button press, every color drag, every socket connect — instead
// of just once per room. On Render's free plan that network round-trip is
// what was causing the multi-second lag on every single update.

async function getRoomState(room) {
    if (!roomStates[room]) {
        roomStates[room] = {
            ttState: {
                tourneyTitle: "TABLE TENNIS SUPER LEAGUE",
                p1Name: "Team A", p2Name: "Team B", 
                p1Score: 0, p2Score: 0, p1Sets: 0, p2Sets: 0, server: 1, img1: "", img2: "", state: "score-in", colors: {
                    bg: "#0e101c",
                    accent: "#ec4a9b",
                    text: "#ffffff"
                },
                ltTitle: "MATCH HIGHLIGHT", ltText: "Announcement text goes here", ltVisible: false
            },
            footballState: {
                showScoreboard: true,
                nameA: "REAL MADRID",
                nameB: "BARCELONA",
                logoA: "",
                logoB: "",
                showLogoA: true,
                showLogoB: true,
                scoreA: 0,
                scoreB: 0,
                colorA: "#0284c7",
                colorB: "#dc2626",
                colorClock: "#090d16",
                colorModal: "#38bdf8",
                penA: "",
                penB: "",
                timer: "00:00",
                matchDuration: 90,
                activeModal: "",
                showActionReplay: false
            },
            matchIntroState: {
                league: "TABLE TENNIS",
                round: "Quarter Final",
                venue: "Table Tennis Arena",
                teamA: { name: "Team A", logo: "" },
                teamB: { name: "Team B", logo: "" },
                colors: {
                    pink: "#ec4a9b", pinkSoft: "#f472b6", purple: "#8b6cf0", cyan: "#3fd6ea",
                    headerBg: "#0a0a0f", cardBg: "rgba(14,16,28,.55)",
                    navyDeep: "#060a16", navyMid: "#131c36", navyEnd: "#1b2a4d",
                    bgOpacity: 0.3
                },
                // Team names auto-sync with the TT scorecard until both
                // sides have real names filled in — see reconcileTeamNames().
            },
            cricketState: {
                format: "T20",
                customOvers: 20,
                venue: "",
                broadcaster: "BCCI.TV",
                teamA: { name: "India", short: "IND", color: "#1c3a8a", flagUrl: "" },
                teamB: { name: "Australia", short: "AUS", color: "#f2c200", flagUrl: "" },
                battingTeam: "A",
                score: { runs: 0, wickets: 0, overs: 0, balls: 0 },
                target: null,
                striker: { name: "Batsman 1", runs: 0, balls: 0, fours: 0, sixes: 0 },
                nonStriker: { name: "Batsman 2", runs: 0, balls: 0, fours: 0, sixes: 0 },
                bowler: { name: "Bowler", overs: 0, balls: 0, maidens: 0, runs: 0, wickets: 0 },
                thisOver: [],
                partnershipRuns: 0,
                partnershipBalls: 0,
                milestonesHit: {},
                visible: true
            },
            footballMatchIntroState: {
                league: "LAKERS CUP PLAYOFFS",
                venue: "American Airlines Center - Dallas, TX",
                kickoff: "Tomorrow, 8PM EST",
                teamA: { name: "Player A", logo: "", color: "#1c8a4a", colorAuto: true },
                teamB: { name: "Player B", logo: "", color: "#c41c2e", colorAuto: true },
                colors: {
                    navyDeep: "#060a16", navyMid: "#0d1424", navyEnd: "#151f38",
                    headerBg: "#05060a", cardBorder: "rgba(255,255,255,.14)",
                    accent: "#3fd6ea"
                },
                visible: true
            }
        };
    }

    const isUserRoom = room.startsWith('room-') || (room.length === 6 && room !== 'scorvix-master-room');

    // Only fetch from Firestore the first time this room is seen after a server
    // start/restart. We mark it hydrated BEFORE the await so two near-simultaneous
    // calls (e.g. panel connecting + panel immediately emitting an update) don't
    // both fire a redundant fetch.
    if (isUserRoom && !hydratedRooms[room]) {
        hydratedRooms[room] = true;
        const uid = room.replace('room-', '');
        try {
            const doc = await db.collection("scorvix").doc(uid).get();
            if (doc.exists) {
                const data = doc.data();
                if (data.ttState) roomStates[room].ttState = { ...roomStates[room].ttState, ...data.ttState };
                if (data.footballState) roomStates[room].footballState = { ...roomStates[room].footballState, ...data.footballState };
                if (data.matchIntroState) roomStates[room].matchIntroState = { ...roomStates[room].matchIntroState, ...data.matchIntroState };
                if (data.cricketState) roomStates[room].cricketState = { ...roomStates[room].cricketState, ...data.cricketState };
                if (data.footballMatchIntroState) roomStates[room].footballMatchIntroState = { ...roomStates[room].footballMatchIntroState, ...data.footballMatchIntroState };
            }
        } catch (err) {
            console.log("Firestore fetch error:", err);
            hydratedRooms[room] = false; // allow retry on next call since this fetch failed
        }
    }
    return roomStates[room];
}

// 🌟 Keeps team names/logos in sync between the TT scorecard (ttState) and
// the Match Intro template (matchIntroState) for the SAME match — in
// whichever order the user fills them in. Whichever side still has the
// untouched default ("Team A"/"Team B") adopts the other side's real names.
// Once BOTH sides have real (non-default) names, nothing here touches them
// again — so a later manual fix on either side stays exactly as typed.
// Returns 'matchIntro' | 'tt' | false depending on which side (if any) was
// just filled in, so the caller knows what to broadcast/persist.
function reconcileTeamNames(state) {
    if (!state.ttState || !state.matchIntroState) return false;
    const tt = state.ttState;
    const mi = state.matchIntroState;
    const ttHasReal = tt.p1Name && tt.p1Name !== "Team A" && tt.p2Name && tt.p2Name !== "Team B";
    const miHasReal = mi.teamA && mi.teamA.name && mi.teamA.name !== "Team A" && mi.teamB && mi.teamB.name && mi.teamB.name !== "Team B";

    if (ttHasReal && !miHasReal) {
        mi.teamA = { ...mi.teamA, name: tt.p1Name, logo: tt.img1 || "" };
        mi.teamB = { ...mi.teamB, name: tt.p2Name, logo: tt.img2 || "" };
        return 'matchIntro';
    }
    if (miHasReal && !ttHasReal) {
        tt.p1Name = mi.teamA.name;
        tt.img1 = mi.teamA.logo || "";
        tt.p2Name = mi.teamB.name;
        tt.img2 = mi.teamB.logo || "";
        return 'tt';
    }
    return false;
}

// Lower Third REST APIs
app.get('/api/tt-data', async (req, res) => {
    let room = req.query.id || req.query.uid || 'scorvix-master-room';
    if (!room.startsWith('room-') && room !== 'scorvix-master-room') room = `room-${room}`;
    const state = await getRoomState(room);
    res.json({
        ltTitle: state.ttState.ltTitle || "MATCH HIGHLIGHT",
        ltText: state.ttState.ltText || "Announcement text goes here",
        ltVisible: state.ttState.ltVisible || false
    });
});

app.post('/api/update-tt-data', async (req, res) => {
    let room = req.body.id || req.query.id || req.body.uid || req.query.uid || 'scorvix-master-room';
    if (!room.startsWith('room-') && room !== 'scorvix-master-room') room = `room-${room}`;
    const state = await getRoomState(room);
    
    if (req.body.ltTitle !== undefined) state.ttState.ltTitle = req.body.ltTitle;
    if (req.body.ltText !== undefined) state.ttState.ltText = req.body.ltText;
    if (req.body.ltVisible !== undefined) state.ttState.ltVisible = req.body.ltVisible;

    io.to(room).emit('liveLowerThird', {
        ltTitle: state.ttState.ltTitle,
        ltText: state.ttState.ltText,
        ltVisible: state.ttState.ltVisible
    });

    if (room.startsWith('room-')) {
        const uid = room.replace('room-', '');
        db.collection("scorvix").doc(uid).set({ ttState: state.ttState }, { merge: true }).catch(err => console.log("DB update error:", err));
    }
    res.json({ success: true });
});

// 🔗 OBS/vMix Link Activity Logging
// Panels call this whenever a user copies or previews their overlay link,
// so it shows up in the Maalik Panel's Analytics tab alongside login/logout
// and overlay-open events. Kept as its own lightweight route (rather than
// requiring the panel to load the Firestore client SDK just for this) so any
// current or future panel can log link activity with one small fetch call.
app.post('/api/log-link-action', async (req, res) => {
    try {
        const { email, action, overlay } = req.body;
        if (!email || !action) {
            return res.status(400).json({ success: false, error: 'email and action are required' });
        }
        await db.collection('analytics_logs').add({
            email,
            action,
            overlay: overlay || 'Unknown',
            time: new Date().toLocaleString()
        });
        res.json({ success: true });
    } catch (err) {
        console.log('Log link action error:', err);
        res.status(500).json({ success: false });
    }
});

// Match Intro REST API
app.get('/api/matchintro-data', async (req, res) => {
    let room = req.query.id || req.query.uid || 'scorvix-master-room';
    if (!room.startsWith('room-') && room !== 'scorvix-master-room') room = `room-${room}`;
    const state = await getRoomState(room);
    const changed = reconcileTeamNames(state);
    if (changed && room.startsWith('room-')) {
        const uid = room.replace('room-', '');
        const patch = changed === 'matchIntro' ? { matchIntroState: state.matchIntroState } : { ttState: state.ttState };
        db.collection("scorvix").doc(uid).set(patch, { merge: true }).catch(err => console.log("DB update error:", err));
    }
    res.json(state.matchIntroState);
});

// ⏱ A football room's state as handed to a socket that has JUST connected.
// While the match clock is running, the stored timerMs is only as fresh as the
// panel's last update (every few seconds) — add the time that passed since, so
// the overlay starts on the right second instead of a few seconds behind.
// If the panel has been silent for over a minute (closed / crashed / server
// restarted), the clock is shown stopped at its last value rather than
// running on forever.
function footballStateForJoin(fs) {
    if (!fs || !fs.timerRunning || typeof fs.timerMs !== 'number' || !fs.timerStampedAt) return fs;
    const age = Date.now() - fs.timerStampedAt;
    if (age < 0 || age > 60000) return { ...fs, timerRunning: false };
    return { ...fs, timerMs: fs.timerMs + age };
}

io.on('connection', async (socket) => {
    let currentRoom = 'scorvix-master-room';
    socket.activeRoom = currentRoom;
    socket.join(currentRoom);

    const query = socket.handshake.query;
    const clientId = query.id || query.uid;
    const cleanQueryUid = query.uid ? query.uid.replace('overlay-', '') : null;
    // Overlay pages connect with a "room" query param (e.g. ?room=room-xxxxx).
    // This was not being read before, so overlays never joined the correct
    // room and stayed stuck in 'scorvix-master-room'.
    const cleanQueryRoom = query.room ? query.room.replace('room-', '') : null;

    if (clientId || cleanQueryUid || cleanQueryRoom) {
        const idVal = cleanQueryRoom || cleanQueryUid || clientId;
        currentRoom = `room-${idVal}`;
        socket.leave(socket.activeRoom);
        socket.join(currentRoom);
        socket.activeRoom = currentRoom;
    }

    // 🧊 A page that sends scoring is the scorer's, whatever it said when it
    // connected (see isScorerHandshake) — first, ahead of everything below.
    socket.use((packet, next) => {
        if (socket.data.pub && (packet[0] === 'ls:up' || MATCH_LOCKED_EVENTS.has(packet[0]))) makeScorerSocket(socket);
        next();
    });

    // ⚡ LIVE SYNC — a panel's patch ('ls:up') becomes the whole state it
    // stands for, as the event it replaces, ahead of the match lock below: the
    // lock and every handler see exactly what they saw when the panel sent
    // the whole state. A patch that does not build on what this connection
    // last had asks the panel for everything once ('ls:reset').
    if (lsSocket(socket)) {
        const upStreams = { cricket: { ev: 'updateCricketScore', dec: LiveSync.createDecoder() } };
        socket.use((packet, next) => {
            if (packet[0] !== 'ls:up') return next();
            const msg = packet[1];
            const up = msg && typeof msg.k === 'string' && Object.prototype.hasOwnProperty.call(upStreams, msg.k) ? upStreams[msg.k] : null;
            if (!up) return;
            let state = null;
            try { state = up.dec.apply(msg); } catch (e) { state = null; }
            if (!state) { socket.emit('ls:reset', msg.k); return; }
            packet[0] = up.ev;
            packet[1] = state;
            next();
        });
        // a page that lost its place on the room's patch stream
        socket.on('ls:resync', (kind, ack) => {
            if (typeof ack !== 'function') return;
            const rs = kind === 'cricket' ? roomStates[socket.activeRoom] : null;
            if (rs && rs.cricketState && socket.data.pub && publishFreeze.isFrozen()) return ack(frozenStreamSnapshot(socket.activeRoom, rs.cricketState));
            ack(rs && rs.cricketState ? cricketStreamSnapshot(socket.activeRoom, socket, rs.cricketState) : null);
        });
        socket.emit('ls:hello', { v: LiveSync.VERSION, up: true });
    }

    // 🔒 MATCH LOCK — a locked room takes scoring writes only from the laptop
    // holding its key (see MATCH LOCK CODES). Set up before anything awaits,
    // so not one event slips past. Checks run one after another per socket,
    // so the order of a panel's updates never changes.
    const lockRoomFallback = cleanQueryRoom || cleanQueryUid || clientId || 'default';
    socket.data.lockTokens = {};
    if (typeof query.lockToken === 'string' && query.lockToken) socket.data.lockTokens[safeMatchId(lockRoomFallback)] = query.lockToken.slice(0, 128);
    socket.on('matchLockAuth', (d) => {
        if (d && typeof d.roomId === 'string' && typeof d.token === 'string') socket.data.lockTokens[safeMatchId(d.roomId.replace(/^room-/, ''))] = d.token.slice(0, 128);
    });
    socket.use((packet, next) => {
        const ev = packet[0];
        if (!MATCH_LOCKED_EVENTS.has(ev) || (mongoInitDone && !matchLocksCollection)) return next();
        const target = lockTargetRoomId(ev, packet[1], lockRoomFallback);
        socket.data.lockChain = (socket.data.lockChain || Promise.resolve()).then(async () => {
            // (just after a restart: wait for the lock store rather than let a
            // locked match be scored without its key)
            await whenMongoReady();
            if (!matchLocksCollection) return true;
            const lock = await matchLockForEvent(target);
            return !lock || lockTokenMatches(lock, socket.data.lockTokens[target]);
        }).catch(() => true).then((allowed) => {
            if (allowed) { try { next(); } catch (e) { console.log('Match lock dispatch error:', e); } return; }
            const ack = packet[packet.length - 1];
            if (typeof ack === 'function') { try { ack({ ok: false, retry: false, locked: true, error: 'match-locked' }); } catch (e) {} }
            if (!socket.data.lockDeniedAt || Date.now() - socket.data.lockDeniedAt > 3000) {
                socket.data.lockDeniedAt = Date.now();
                socket.emit('matchLockDenied', { roomId: target });
            }
        });
    });

    const roomState = await getRoomState(currentRoom);
    const matchIdForClient = cleanQueryRoom || cleanQueryUid || clientId || 'default';
    // a panel opening a locked match without its key is told straight away
    getMatchLock(safeMatchId(matchIdForClient)).then(lock => {
        if (lock) socket.emit('matchLockStatus', { roomId: safeMatchId(matchIdForClient), locked: true, you: lockTokenMatches(lock, socket.data.lockTokens[safeMatchId(matchIdForClient)]) });
    }).catch(() => {});

    const connectSyncResult = reconcileTeamNames(roomState);
    if (roomState.matchIntroState) {
        socket.emit('liveMatchIntro', {
            matchId: matchIdForClient,
            config: roomState.matchIntroState,
            triggerReplay: false
        });
    }
    if (roomState.ttState) socket.emit('liveScore', roomState.ttState);
    if (roomState.footballState) socket.emit('liveFootballScore', footballStateForJoin(roomState.footballState));
    // The room's cricket state, and (🎬 see BROADCAST GRAPHICS) the graphic on
    // air in it (or none) and the graphic choices. 🧊 While the owner's freeze
    // is on, a public page gets what the public last saw; just after a start,
    // a public page waits until the switch is read (as long as MongoDB takes
    // to answer — its connect gives up at 30 s — and it keeps showing what it
    // had meanwhile). A scorer's page never waits.
    const sendCricketJoin = () => {
        const v = socket.data.pub ? publishFreeze.roomView(currentRoom) : null;
        if (roomState.cricketState) sendCricketStateTo(socket, currentRoom, roomState.cricketState);
        socket.emit('cricketGraphicState', bcgPublic((v ? v.cricketGraphic : roomState.cricketGraphic) || bcgIdle()));
        socket.emit('cricketGraphicPrefs', v ? (v.cricketGraphicPrefs || { ...BCG_PREF_DEFAULTS, seq: bcgSeq }) : bcgPrefsOf(roomState));
    };
    if (socket.data.pub && !publishFreeze.isReady()) publishFreeze.whenReady(35000).then(() => { if (socket.connected) sendCricketJoin(); });
    else sendCricketJoin();
    if (roomState.footballMatchIntroState) socket.emit('liveFootballMatchIntro', { config: roomState.footballMatchIntroState, triggerReplay: false });
    if (connectSyncResult && currentRoom.startsWith('room-')) {
        const uid = currentRoom.replace('room-', '');
        const patch = connectSyncResult === 'matchIntro' ? { matchIntroState: roomState.matchIntroState } : { ttState: roomState.ttState };
        db.collection("scorvix").doc(uid).set(patch, { merge: true }).catch(err => console.log("DB update error:", err));
    }

    // SCOREBOARD PANEL UPDATE HANDLING (Table Tennis)
    socket.on('updateScore', async (data) => {
        let room = socket.activeRoom;
        const targetId = data.id || data.uid || matchIdForClient;
        if (targetId && targetId !== 'default') {
            room = `room-${targetId}`;
            // Only leave/join if the socket isn't already in this room —
            // avoids unnecessary work on every single point/keystroke event.
            // (Same fix already applied to football/cricket below — without
            // it, every TT update paid a socket.leave+join cost, which is
            // what was causing the felt lag on live updates.)
            if (socket.activeRoom !== room) {
                socket.leave(socket.activeRoom);
                socket.join(room);
                socket.activeRoom = room;
            }
        }

        const state = await getRoomState(room);
        state.ttState = { ...state.ttState, ...data };
        // 🩹 Self-heal: an old bug could nest these top-level keys inside
        // ttState itself, growing deeper on every save until Firestore
        // rejected the write ("deeper than 20 levels or contains a cycle").
        // Stripping them here fixes already-corrupted rooms automatically.
        delete state.ttState.ttState;
        delete state.ttState.footballState;
        delete state.ttState.matchIntroState;

        io.to(room).emit('liveScore', state.ttState);

        // 🌟 Keep the Match Intro template's teams in sync in real time too
        // (not just on next page load) — works both ways, see reconcileTeamNames().
        const scoreSyncResult = reconcileTeamNames(state);
        if (scoreSyncResult === 'matchIntro') {
            io.to(room).emit('liveMatchIntro', {
                matchId: targetId || matchIdForClient,
                config: state.matchIntroState,
                triggerReplay: false
            });
            if (targetId && targetId !== 'default') {
                db.collection("scorvix").doc(targetId).set({ matchIntroState: state.matchIntroState }, { merge: true }).catch(err => console.log("DB update error:", err));
            }
        }

        // Debounced (max once per 700ms per room) — same fix already applied
        // to football. Without this, every point/voice-command/text-edit fired
        // its own immediate Firestore write, and those queued up on Node's
        // single event loop, delaying processing of the NEXT update (for TT,
        // football, or anyone else's room) behind it.
        if (targetId && targetId !== 'default') {
            clearTimeout(firestoreWriteTimers[targetId + ':tt']);
            firestoreWriteTimers[targetId + ':tt'] = setTimeout(() => {
                db.collection("scorvix").doc(targetId).set({ ttState: state.ttState }, { merge: true }).catch(err => console.log("DB update error:", err));
            }, 700);
        }
    });

    // ⚽ FOOTBALL SCOREBOARD PANEL & OVERLAY SOCKET HANDLING
    const handleFootballUpdate = async (data) => {
        let room = socket.activeRoom;
        const targetId = data.room ? data.room.replace('room-', '') : (data.id || data.uid || matchIdForClient);
        if (targetId && targetId !== 'default') {
            room = `room-${targetId}`;
            // Only leave/join if the socket isn't already in this room —
            // avoids unnecessary work on every single keystroke/slider event.
            if (socket.activeRoom !== room) {
                socket.leave(socket.activeRoom);
                socket.join(room);
                socket.activeRoom = room;
            }
        }

        const state = await getRoomState(room);
        state.footballState = { ...state.footballState, ...data };
        // ⏱ The overlay runs its own local clock (see football-overlay.html).
        // Remember WHEN the panel last told us the timer, so an overlay that
        // joins/reloads mid-match (vMix refresh, reconnect) can be handed a
        // timer that is already caught up — see footballStateForJoin().
        if (typeof data.timerMs === 'number') state.footballState.timerStampedAt = Date.now();

        // Broadcast updated football data to overlay and panels IMMEDIATELY —
        // this is what makes the overlay feel instant.
        // Lean broadcast: the panel only includes the (big, base64) logos when they
        // changed, so don't re-send the stored copies on every score / HT / FT click.
        // The overlay keeps its last logos; fresh joins get the full state (see
        // footballStateForJoin). The sender is skipped — the panel doesn't use the echo.
        let outState = state.footballState;
        if (!('logoA' in data) || !('logoB' in data)) {
            outState = { ...state.footballState };
            if (!('logoA' in data)) delete outState.logoA;
            if (!('logoB' in data)) delete outState.logoB;
        }
        socket.to(room).emit('liveFootballScore', outState);

        // Save to Firestore, but debounced (max once per 700ms per room).
        // Without this, rapid updates (e.g. dragging a color picker) queue up
        // many DB writes back-to-back, which can make later live updates feel
        // delayed since Node has to work through the backlog.
        if (targetId && targetId !== 'default') {
            clearTimeout(firestoreWriteTimers[targetId]);
            firestoreWriteTimers[targetId] = setTimeout(() => {
                db.collection("scorvix").doc(targetId).set({ footballState: state.footballState }, { merge: true }).catch(err => console.log("DB update error:", err));
            }, 700);
        }
    };

    socket.on('updateFootballScore', handleFootballUpdate);
    socket.on('liveFootballScore', handleFootballUpdate);

    // 🛠 Owner corrections made while this panel was offline (see
    // announceDeliveryCorrection). The panel applies each one at most once.
    socket.on('getCricketCorrections', async (data, ack) => {
        if (typeof ack !== 'function') return;
        try {
            const id = safeMatchId((data && data.matchId) || '');
            if (!id) return ack({ ok: false, corrections: [] });
            const rs = await getRoomState(`room-${id}`);
            ack({ ok: true, corrections: (rs.cricketCorrections || []).filter(e => Date.now() - e.at < CORRECTION_REPLAY_MS) });
        } catch (e) { ack({ ok: false, corrections: [] }); }
    });

    // 🏏 CRICKET SCOREBOARD PANEL & OVERLAY SOCKET HANDLING
    // Mirrors handleFootballUpdate: merge partial updates into persisted room
    // state, broadcast immediately, save to Firestore debounced (700ms) so
    // rapid ball-by-ball updates don't queue up a DB write per click.
    const handleCricketUpdate = async (data) => {
        let room = socket.activeRoom;
        const targetId = data.room ? data.room.replace('room-', '') : (data.id || data.uid || matchIdForClient);
        if (targetId && targetId !== 'default') {
            room = `room-${targetId}`;
            if (socket.activeRoom !== room) {
                socket.leave(socket.activeRoom);
                socket.join(room);
                socket.activeRoom = room;
            }
        }

        const state = await getRoomState(room);
        publishFreeze.holdRoom(room, state);   // 🧊 (only while the owner's freeze is on)
        state.cricketState = { ...state.cricketState, ...data };

        emitCricketState(room, state.cricketState);
        playerHelper.onCricketUpdate(room);

        if (targetId && targetId !== 'default') {
            clearTimeout(firestoreWriteTimers[`cricket-${targetId}`]);
            firestoreWriteTimers[`cricket-${targetId}`] = setTimeout(() => {
                saveCricketStateToFirestore(targetId, state.cricketState);
            }, 700);
        }

        // 🛟 Per-match snapshot for Resume (see matchPanelStatesCollection).
        // Only when THIS update itself carries the match's permanent id, so a
        // partial update can never file one match's state under another's id.
        // Fire-and-forget + fully guarded: it can never affect live scoring.
        try {
            const tmid = data && data.tournamentMatchId;
            if (matchPanelStatesCollection && tmid && typeof tmid === 'string' && tmid.length < 100
                && state.cricketState && state.cricketState.tournamentMatchId === tmid
                && Array.isArray(state.cricketState.ballLog) && state.cricketState.battingCard) {
                const snapKey = `cricketsnap-${tmid}`;
                clearTimeout(firestoreWriteTimers[snapKey]);
                firestoreWriteTimers[snapKey] = setTimeout(() => {
                    delete firestoreWriteTimers[snapKey];
                    matchPanelStatesCollection.updateOne(
                        { matchId: tmid },
                        { $set: { matchId: tmid, roomId: targetId || null, state: state.cricketState, updatedAt: Date.now() } },
                        { upsert: true }
                    ).catch(err => console.log('Match snapshot write error:', err.message || err));
                }, 1500);
            }
        } catch (e) { /* never let the snapshot touch live scoring */ }
    };

    socket.on('updateCricketScore', handleCricketUpdate);
    socket.on('liveCricketScore', handleCricketUpdate);

    // One-off milestone animations (FOUR/SIX/WICKET/50/100/victory/etc.) are
    // pure broadcast events — they are NOT merged into cricketState and are
    // NOT written to Firestore, since they're a transient overlay animation
    // trigger, not part of the persisted scoreboard.
    socket.on('cricketEvent', (data) => {
        let room = socket.activeRoom;
        const targetId = data.room ? data.room.replace('room-', '') : (data.id || data.uid || matchIdForClient);
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketEvent', data.event || data);
    });

    // 🏏 Innings-complete / match-result summary graphics (cricket-panel2.html
    // "Pill Scorebug" variant). Same treatment as cricketEvent: pure
    // broadcast, NOT merged into cricketState and NOT written to Firestore —
    // these are one-off overlay graphics, not persisted scoreboard fields.
    socket.on('cricketInningsSummary', (data) => {
        let room = socket.activeRoom;
        const targetId = data.room ? data.room.replace('room-', '') : (data.id || data.uid || matchIdForClient);
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketInningsSummary', data.data || data);
    });

    socket.on('cricketMatchSummary', (data) => {
        let room = socket.activeRoom;
        const targetId = data.room ? data.room.replace('room-', '') : (data.id || data.uid || matchIdForClient);
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketMatchSummary', data.data || data);
    });

    // 🏏🙈 Manually hide the innings/match summary card on the overlay
    // (cricket-panel2's "Hide" buttons). Same pure-broadcast treatment as
    // cricketEvent — these were previously emitted by the panel but never
    // relayed by the server, so the overlay never received them and the
    // summary card stayed stuck on screen until it timed out on its own.
    socket.on('cricketHideInningsSummary', (data) => {
        let room = socket.activeRoom;
        const targetId = data && data.room ? data.room.replace('room-', '') : (data && (data.id || data.uid)) || matchIdForClient;
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketHideInningsSummary');
    });

    socket.on('cricketHideMatchSummary', (data) => {
        let room = socket.activeRoom;
        const targetId = data && data.room ? data.room.replace('room-', '') : (data && (data.id || data.uid)) || matchIdForClient;
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketHideMatchSummary');
    });

    // 🎬 BROADCAST GRAPHICS — Playing XI / Toss / Match Intro / manual
    // scorecards, from either panel: { action: start|stop|skip|xiMode|
    // duration|prefs, mode, gid, data, durationSec, xiMode, prefs, reqId }.
    // The answer (ack) carries the graphic now on air and the shared choices.
    const runGraphicCommand = async (data, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        try {
            data = data && typeof data === 'object' ? data : {};
            let room = socket.activeRoom;
            const targetId = data.room ? String(data.room).replace('room-', '') : (data.id || data.uid || matchIdForClient);
            if (targetId && targetId !== 'default') room = `room-${targetId}`;
            const state = await getRoomState(room);
            const reqId = bcgStr(data.reqId, 64);
            const again = bcgReplyOf(room, reqId);
            if (again) return reply({ ok: again.ok, error: again.error, stale: again.stale, state: bcgPublic(state.cricketGraphic || bcgIdle()), prefs: bcgPrefsOf(state) });
            let r;
            if (data.action === 'prefs') {
                const p = bcgApplyPrefs(bcgPrefsOf(state), state.cricketGraphic || null, data.prefs, Date.now());
                r = { ok: !p.error, error: p.error, next: p.next };
                if (p.prefs) { publishFreeze.holdRoom(room, state); state.cricketGraphicPrefs = p.prefs; cricketRoomOut(room).emit('cricketGraphicPrefs', p.prefs); }
            } else r = bcgApplyCommand(state.cricketGraphic || null, data, Date.now());
            if (r.next) bcgSet(room, state, r.next);
            bcgRemember(room, reqId, r);
            reply({ ok: r.ok, error: r.error || null, stale: !!r.stale, state: bcgPublic(state.cricketGraphic || bcgIdle()), prefs: bcgPrefsOf(state) });
        } catch (e) {
            console.log('Broadcast graphic error:', e && e.message);
            reply({ ok: false, error: 'Could not update the graphic' });
        }
    };
    socket.on('cricketGraphic', runGraphicCommand);
    // a panel whose graphic has no answer yet asks if the line itself is up —
    // answered at once, before any match lock or room — so it never drops a
    // working connection for nothing
    socket.on('bcgPing', (ack) => { if (typeof ack === 'function') ack(Date.now()); });

    // 🏏🪙 The toss's original pair of events, kept for any older panel: the
    // toss now goes through the same broadcast-graphics state as above (the
    // full-screen toss, its usual 8 seconds), so it can never stand on the
    // overlay beside — or under — another graphic.
    socket.on('cricketToss', (data, ack) => {
        const d = (data && (data.data || data)) || {};
        runGraphicCommand({ room: data && data.room, id: data && data.id, uid: data && data.uid, action: 'start', mode: 'toss', durationSec: 8,
            data: { teamA: d.team, winner: 'A', decision: d.decision === 'BOWL' ? 'BOWL' : 'BAT' } }, ack);
    });

    socket.on('cricketHideToss', (data, ack) => {
        runGraphicCommand({ room: data && data.room, id: data && data.id, uid: data && data.uid, action: 'stop', mode: 'toss' }, ack);
    });

    // 🏏🎚️ Left-slide player/bowler stat cards (batting-team / bowling-team
    // branded, Match or Tournament scope). Same pure-broadcast treatment as
    // cricketEvent/cricketInningsSummary above — an on/off toggle on the
    // panel, not persisted scoreboard state, so nothing here touches
    // cricketState or Firestore.
    socket.on('cricketPlayerStat', (data) => {
        let room = socket.activeRoom;
        const targetId = data.room ? data.room.replace('room-', '') : (data.id || data.uid || matchIdForClient);
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketPlayerStat', data.data || data);
    });

    socket.on('cricketBowlerStat', (data) => {
        let room = socket.activeRoom;
        const targetId = data.room ? data.room.replace('room-', '') : (data.id || data.uid || matchIdForClient);
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketBowlerStat', data.data || data);
    });

    socket.on('cricketHidePlayerStat', (data) => {
        let room = socket.activeRoom;
        const targetId = data && data.room ? data.room.replace('room-', '') : (data && (data.id || data.uid)) || matchIdForClient;
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketHidePlayerStat');
    });

    socket.on('cricketHideBowlerStat', (data) => {
        let room = socket.activeRoom;
        const targetId = data && data.room ? data.room.replace('room-', '') : (data && (data.id || data.uid)) || matchIdForClient;
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketHideBowlerStat');
    });

    // 🏏🏆 Team tournament-record card — same pure-broadcast treatment as
    // the player/bowler stat cards just above. This pair was missing
    // entirely, which is why the panel's Team Stat toggle emitted
    // cricketTeamStat/cricketHideTeamStat but the overlay never received
    // them (nothing was listening server-side to relay it to the room).
    socket.on('cricketTeamStat', (data) => {
        let room = socket.activeRoom;
        const targetId = data.room ? data.room.replace('room-', '') : (data.id || data.uid || matchIdForClient);
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketTeamStat', data.data || data);
    });

    // 🏏📊 Automatic Recent Over Summary + Last-5-overs momentum — fired once
    // per genuinely-completed over from cricket-panel.html's recordBall().
    // Same pure-broadcast relay as cricketPlayerStat/cricketTeamStat above:
    // never persisted, never touches cricketState/Mongo, just forwarded to
    // whoever's watching this room's overlay.
    socket.on('cricketOverSummary', (data) => {
        let room = socket.activeRoom;
        const targetId = data.room ? data.room.replace('room-', '') : (data.id || data.uid || matchIdForClient);
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketOverSummary', data.data || data);
    });

    socket.on('cricketHideTeamStat', (data) => {
        let room = socket.activeRoom;
        const targetId = data && data.room ? data.room.replace('room-', '') : (data && (data.id || data.uid)) || matchIdForClient;
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketHideTeamStat');
    });

    // 🏏📜 Player/Team tournament-history overlay cards — same pure-broadcast
    // treatment as cricketTeamStat/cricketPlayerStat above.
    socket.on('cricketPlayerHistory', (data) => {
        let room = socket.activeRoom;
        const targetId = data.room ? data.room.replace('room-', '') : (data.id || data.uid || matchIdForClient);
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketPlayerHistory', data.data || data);
    });

    socket.on('cricketHidePlayerHistory', (data) => {
        let room = socket.activeRoom;
        const targetId = data && data.room ? data.room.replace('room-', '') : (data && (data.id || data.uid)) || matchIdForClient;
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketHidePlayerHistory');
    });

    socket.on('cricketTeamHistory', (data) => {
        let room = socket.activeRoom;
        const targetId = data.room ? data.room.replace('room-', '') : (data.id || data.uid || matchIdForClient);
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketTeamHistory', data.data || data);
    });

    socket.on('cricketHideTeamHistory', (data) => {
        let room = socket.activeRoom;
        const targetId = data && data.room ? data.room.replace('room-', '') : (data && (data.id || data.uid)) || matchIdForClient;
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketHideTeamHistory');
    });

    // 🏆 Points Table overlay card — same pure-broadcast relay as
    // cricketTeamHistory above (panel builds the standings payload from
    // the league data it already has locally; server just forwards it to
    // whoever is watching this room's overlay).
    socket.on('cricketPointsTable', (data) => {
        let room = socket.activeRoom;
        const targetId = data.room ? data.room.replace('room-', '') : (data.id || data.uid || matchIdForClient);
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketPointsTable', data.data || data);
    });

    socket.on('cricketHidePointsTable', (data) => {
        let room = socket.activeRoom;
        const targetId = data && data.room ? data.room.replace('room-', '') : (data && (data.id || data.uid)) || matchIdForClient;
        if (targetId && targetId !== 'default') room = `room-${targetId}`;
        cricketRoomOut(room).emit('cricketHidePointsTable');
    });

    // 🍃 Every ball, straight to MongoDB — the permanent source of truth.
    // Fired once per recordBall() call in cricket-panel.html, independent
    // of the cricketState broadcast above (that one's just "what the
    // overlay shows right now"; this is "what actually happened, forever").
    // 🛟 `ack` is the panel's delivery receipt. The ball outbox in
    // cricket-panel*.html keeps every delivery in localStorage until this
    // callback confirms it reached MongoDB, and re-sends it on the next
    // connection otherwise — which is what stops an internet drop
    // mid-innings from leaving deliveries out of the permanent log
    // forever. Every path out of this handler must call it.
    socket.on('logBall', async (data, ack) => {
        const reply = (payload) => { if (typeof ack === 'function') { try { ack(payload); } catch (e) {} } };
        if (!ballsCollection) return reply({ ok: false, retry: true, error: 'db-unavailable' }); // Mongo not configured yet
        const matchId = safeMatchId(data.matchId || (data.room ? data.room.replace('room-', '') : null) || matchIdForClient);
        if (!matchId || matchId === 'default') return reply({ ok: false, retry: false, error: 'no-match-id' });
        // Declared out here: the duplicate-delivery path in `catch` below
        // uses it too (inside the try it was out of scope there — a re-sent
        // delivery threw a ReferenceError and the panel never got its receipt).
        let ownerUid = null;
        try {
            // Best-effort owner resolution (see resolveOwnerUidForMatch above)
            // so this ball — and any clip cut around it — can be found again
            // in career-wide player queries, not just within this one match.
            ownerUid = await resolveOwnerUidForMatch(matchId, data.uid);
            // 🌟 Stamp global playerIds alongside the existing name-string
            // keys (see resolvePlayerId) — additive only, every existing
            // *Key field and query in this file still works unchanged.
            // Prefers the client's own roster-assigned ID (strikerId/
            // nonStrikerId/bowlerId — see cricket-panel TEAM SQUADS) when
            // present, so two players sharing a name never collide into
            // one profile; falls back to name-based resolution otherwise.
            const [strikerPlayerId, nonStrikerPlayerId, bowlerPlayerId, dismissalFielderPlayerId, dismissedPlayerId] = ownerUid ? await Promise.all([
                resolvePlayerIdExplicit(ownerUid, data.strikerId, data.striker),
                resolvePlayerIdExplicit(ownerUid, data.nonStrikerId, data.nonStriker),
                resolvePlayerIdExplicit(ownerUid, data.bowlerId, data.bowler),
                resolvePlayerIdExplicit(ownerUid, data.dismissal && data.dismissal.fielderId, data.dismissal && data.dismissal.fielder),
                // The batter actually given out (the non-striker on a
                // non-striker run out) — frozen by the panel, resolved here
                // to the same global identity the striker/non-striker get.
                data.dismissal && (data.dismissal.batterId || data.dismissal.batter)
                    ? resolvePlayerIdExplicit(ownerUid, data.dismissal.batterId, data.dismissal.batter) : Promise.resolve(null)
            ]) : [null, null, null, null, null];
            // 🛡️ Normalize through personName() in case a client sends
            // {name,...} objects instead of plain strings (see comment on
            // personName above) — stores the clean name either way.
            const strikerName = personName(data.striker);
            const nonStrikerName = personName(data.nonStriker);
            const bowlerName = personName(data.bowler);
            const fielderName = personName(data.dismissal && data.dismissal.fielder);
            // 🛟 Undone on the panel before it got here (the undo overtook
            // it): acknowledged, so the panel's outbox lets go, and not stored.
            if (data.ballUid && isBallUndone(matchId, data.ballUid)) return reply({ ok: true, undone: true, ballUid: data.ballUid });
            await ballsCollection.insertOne({
                matchId,
                // 🛟 Minted once per delivery by the panel and carried
                // through every retry, with a unique index behind it — a
                // ball that is sent twice (queued offline, then re-sent on
                // reconnect) can never become two deliveries.
                // Spread, never a plain `ballUid: x || undefined` key: the
                // unique index is sparse, so a doc must OMIT the field
                // entirely when there is no uid — a stored null would
                // collide with the next uid-less ball.
                ...(data.ballUid ? { ballUid: String(data.ballUid) } : {}),
                ownerUid: ownerUid || null,
                innings: data.innings,
                over: data.over,
                ballInOver: data.ballInOver,
                kind: data.kind,          // '0'-'6', 'W', 'Wd', 'Nb', 'B', 'LB'
                runs: data.runs,
                battingTeam: data.battingTeam,
                striker: strikerName,
                strikerKey: playerKey(strikerName),
                strikerPlayerId,
                nonStriker: nonStrikerName,
                nonStrikerKey: playerKey(nonStrikerName),
                nonStrikerPlayerId,
                bowler: bowlerName,
                bowlerKey: playerKey(bowlerName),
                bowlerPlayerId,
                // `batter` is who was actually given out — the striker for
                // every dismissal but a Run Out, which can take the
                // non-striker instead. Without it a scorecard rebuilt from
                // this log cannot mark anyone out at all.
                dismissal: data.dismissal ? {
                    type: data.dismissal.type || 'Out', fielder: fielderName,
                    batter: personName(data.dismissal.batter) || null,
                    batterId: data.dismissal.batterId ? String(data.dismissal.batterId) : null,
                    fielderId: data.dismissal.fielderId ? String(data.dismissal.fielderId) : null,
                    ...(data.dismissal.subtype ? { subtype: String(data.dismissal.subtype).slice(0, 40) } : {}),
                    // 🏏 Run Out: had the batters crossed when the wicket was
                    // put down? The scorer's answer (Law 18.12.1) — it decided
                    // which end the not-out batter and the incoming batter took.
                    ...(data.dismissal.type === 'Run Out' && typeof data.dismissal.crossed === 'boolean' ? { crossed: data.dismissal.crossed } : {})
                } : null,
                dismissedPlayerKey: data.dismissal ? (playerKey(personName(data.dismissal.batter)) || null) : null,
                // 🏏 Wide / No Ball: BOUNDARY vs RUNNING as the scorer answered
                // it, and (No Ball) whether the runs came off the bat, as byes
                // or as leg byes. Absent on every other delivery.
                ...((data.kind === 'Wd' || data.kind === 'Nb') && typeof data.boundary === 'boolean' ? { boundary: data.boundary } : {}),
                ...(data.kind === 'Nb' && (data.nbRunsAs === 'bye' || data.nbRunsAs === 'legbye' || data.nbRunsAs === 'bat') ? { nbRunsAs: data.nbRunsAs } : {}),
                ...(sanitizeShot(data.shot) ? { shot: sanitizeShot(data.shot) } : {}),
                // 🎯 where it pitched, when it was marked before the ball left
                // the panel (otherwise setBallPitch adds it afterwards)
                ...(data.kind !== 'PEN' && data.pitch && sanitizePitch(data.pitch) ? { pitch: sanitizePitch(data.pitch) } : {}),
                // 🏏 its analysis, when it was tagged before the ball left the
                // panel (otherwise setBallAnalysis adds it afterwards)
                ...(data.kind !== 'PEN' && data.analysis && sanitizeAnalysis(data.analysis) ? { analysis: sanitizeAnalysis(data.analysis) } : {}),
                dismissedPlayerId: dismissedPlayerId || null,
                // The roster ids exactly as the panel sent them (the
                // *PlayerId fields above are the resolved global ids) —
                // what a clip's own ballMeta carries, so a clip can be
                // matched to this exact delivery by identity.
                strikerId: data.strikerId ? String(data.strikerId) : null,
                nonStrikerId: data.nonStrikerId ? String(data.nonStrikerId) : null,
                bowlerId: data.bowlerId ? String(data.bowlerId) : null,
                // 🏏 Penalty AWARD detail (kind 'PEN' only) — the reason, the side
                // it was awarded to and where it was applied, kept with the event so
                // the award is auditable and reversible rather than being an
                // unexplained +5 in a total. Null on every actual delivery.
                penalty: data.kind === 'PEN' && data.penalty ? {
                    runs: Number(data.penalty.runs) || Number(data.runs) || 0,
                    awardedTo: data.penalty.awardedTo === 'FIELDING' ? 'FIELDING' : 'BATTING',
                    team: data.penalty.team === 'B' ? 'B' : 'A',
                    reasonCode: data.penalty.reasonCode || null,
                    reasonLabel: data.penalty.reasonLabel || null,
                    notes: data.penalty.notes || null,
                    eventContext: data.penalty.eventContext || null,
                    penaltyId: data.penalty.id || null
                } : null,
                dismissalFielderKey: playerKey(fielderName),
                dismissalFielderPlayerId,
                // 🏆 A Super Over delivery (its innings is 101+, see
                // isSuperOverBall) — kept out of the regulation scorecard.
                ...(data.phase === 'SUPER_OVER' || Number(data.innings) >= 100
                    ? { phase: 'SUPER_OVER', superOverNumber: Number(data.superOverNumber) || null } : {}),
                score: data.score,        // { runs, wickets, overs, balls } snapshot after this ball
                timestamp: data.timestamp || Date.now()
            });

            // …or undone while it was being stored: taken straight back out.
            if (data.ballUid && isBallUndone(matchId, data.ballUid)) {
                await ballsCollection.deleteOne({ matchId, ballUid: String(data.ballUid) }).catch(() => {});
                return reply({ ok: true, undone: true, ballUid: data.ballUid });
            }
            // 🩹 Keep the tournament's read path (matchRecordsCollection) from
            // going stale — see the big comment above buildLiveCardsFromBalls.
            if (ownerUid) scheduleMatchRecordSync(ownerUid, matchId);
            reply({ ok: true, ballUid: data.ballUid || null });
        } catch (err) {
            // A duplicate ballUid means this exact delivery is already in
            // the log (the panel re-sent one it had no receipt for) — that
            // is the outbox working, not an error. Confirm it so the panel
            // can drop it from the queue.
            if (err && (err.code === 11000 || err.code === 11001)) {
                if (ownerUid) scheduleMatchRecordSync(ownerUid, matchId);
                return reply({ ok: true, duplicate: true, ballUid: data.ballUid || null });
            }
            console.log('logBall Mongo insert error:', err);
            reply({ ok: false, retry: true, error: 'insert-failed' });
        }
    });

    // 🛟 UNDO, ALL THE WAY DOWN TO THE LOG.
    // The panel's Undo used to stop at the panel: the delivery it had
    // already written to ballsCollection stayed, and the ball re-scored in
    // its place was written alongside it. The log then held both, which is
    // invisible until a scorecard is rebuilt from it — and then the innings
    // reads several runs and several balls too high.
    //
    // The panel points at the exact row it wrote (the ballUid it minted for
    // that delivery), never at "whatever is last in the database", which
    // might belong to another device. Same trust level as logBall itself:
    // whoever can write a delivery into this room can take their own one
    // back out. The row is archived, not destroyed.
    // 🎯 The panel assigned / corrected the bowler of an over — see
    // reassignBowlerInDb(). Same trust as logBall/undoBall (the match
    // room's own scoring panel), and only ever changes WHO BOWLED.
    socket.on('reassignBowler', async (data, ack) => {
        const reply = (payload) => { if (typeof ack === 'function') { try { ack(payload); } catch (e) {} } };
        try {
            const matchId = safeMatchId((data && data.matchId) || matchIdForClient);
            reply(await reassignBowlerInDb(matchId, data || {}, data && data.uid));
        } catch (err) {
            console.log('reassignBowler error:', err);
            reply({ ok: false, retry: true });
        }
    });

    // 🎯 WAGON WHEEL — the region is picked just after the ball was logged,
    // so it is attached to that delivery's row afterwards. Never touches the
    // score: only the `shot` field. Not found yet (the ball itself is still
    // on its way) → retry.
    socket.on('setBallShot', async (data, ack) => {
        const reply = (payload) => { if (typeof ack === 'function') { try { ack(payload); } catch (e) {} } };
        if (!ballsCollection) return reply({ ok: false, retry: true });
        const matchId = safeMatchId((data && data.matchId) || matchIdForClient);
        const ballUid = String((data && data.ballUid) || '');
        if (!matchId || !ballUid) return reply({ ok: false, retry: false, error: 'no-ball' });
        const shot = sanitizeShot(data && data.shot);
        if (data && data.shot && !shot) return reply({ ok: false, retry: false, error: 'bad-shot' });
        try {
            const r = await ballsCollection.updateOne({ matchId, ballUid }, shot ? { $set: { shot } } : { $unset: { shot: '' } });
            if (!r || !r.matchedCount) return reply({ ok: false, retry: true, error: 'not-found' });
            reply({ ok: true });
        } catch (err) {
            console.log('setBallShot error:', err);
            reply({ ok: false, retry: true });
        }
    });

    // 🎯 PITCH MAP — where the ball pitched (the Bowler Type & Pitch Map
    // switch), marked on the panel after the ball was logged, or corrected
    // later: attached to that delivery's row by its own id, so it can never
    // land on another ball (a wide and the ball re-bowled after it share an
    // over.ball, never an id). Never touches the score — only the `pitch`
    // field; `pitch: null` takes it off. Not found yet (the ball itself is
    // still on its way) → retry; the ball was undone and archived → done,
    // so the panel's queue lets go of it.
    socket.on('setBallPitch', async (data, ack) => {
        const reply = (payload) => { if (typeof ack === 'function') { try { ack(payload); } catch (e) {} } };
        if (!ballsCollection) return reply({ ok: false, retry: true });
        const matchId = safeMatchId((data && data.matchId) || matchIdForClient);
        const ballUid = String((data && data.ballUid) || '');
        if (!matchId || !ballUid) return reply({ ok: false, retry: false, error: 'no-ball' });
        const pitch = sanitizePitch(data && data.pitch);
        if (data && data.pitch && !pitch) return reply({ ok: false, retry: false, error: 'bad-pitch' });
        if (isBallUndone(matchId, ballUid)) return reply({ ok: true, undone: true });
        try {
            const r = await ballsCollection.updateOne({ matchId, ballUid }, pitch ? { $set: { pitch } } : { $unset: { pitch: '' } });
            if (r && r.matchedCount) return reply({ ok: true });
            const gone = ballsArchiveCollection ? await ballsArchiveCollection.findOne({ matchId, ballUid }, { projection: { _id: 1 } }) : null;
            reply(gone ? { ok: true, undone: true } : { ok: false, retry: true, error: 'not-found' });
        } catch (err) {
            console.log('setBallPitch error:', err);
            reply({ ok: false, retry: true });
        }
    });

    // 🏏 DELIVERY ANALYSIS — over / around the wicket, the variation, what the
    // batter did, the shot and where it went (the Bowler Type & Pitch Map
    // switch), tagged on the panel after the ball was logged or corrected
    // later: attached to that delivery's row by its own id, exactly like the
    // pitch spot. Never touches the score — only the `analysis` field;
    // `analysis: null` takes it off. Not found yet → retry; undone → done.
    socket.on('setBallAnalysis', async (data, ack) => {
        const reply = (payload) => { if (typeof ack === 'function') { try { ack(payload); } catch (e) {} } };
        if (!ballsCollection) return reply({ ok: false, retry: true });
        const matchId = safeMatchId((data && data.matchId) || matchIdForClient);
        const ballUid = String((data && data.ballUid) || '');
        if (!matchId || !ballUid) return reply({ ok: false, retry: false, error: 'no-ball' });
        const analysis = sanitizeAnalysis(data && data.analysis);
        if (data && data.analysis && !analysis) return reply({ ok: false, retry: false, error: 'bad-analysis' });
        if (isBallUndone(matchId, ballUid)) return reply({ ok: true, undone: true });
        try {
            const r = await ballsCollection.updateOne({ matchId, ballUid }, analysis ? { $set: { analysis } } : { $unset: { analysis: '' } });
            if (r && r.matchedCount) return reply({ ok: true });
            const gone = ballsArchiveCollection ? await ballsArchiveCollection.findOne({ matchId, ballUid }, { projection: { _id: 1 } }) : null;
            reply(gone ? { ok: true, undone: true } : { ok: false, retry: true, error: 'not-found' });
        } catch (err) {
            console.log('setBallAnalysis error:', err);
            reply({ ok: false, retry: true });
        }
    });

    socket.on('undoBall', async (data, ack) => {
        const reply = (payload) => { if (typeof ack === 'function') { try { ack(payload); } catch (e) {} } };
        if (!ballsCollection) return reply({ ok: false });
        const matchId = safeMatchId((data && data.matchId) || matchIdForClient);
        const ballUid = String((data && data.ballUid) || '');
        if (!matchId || !ballUid) return reply({ ok: false, error: 'no-ball' });
        try {
            // Remembered before anything else, so a delivery still on its way
            // (or being stored right now) is dropped when it lands — see logBall.
            markBallUndone(matchId, ballUid);
            const doc = await ballsCollection.findOne({ matchId, ballUid });
            if (!doc) return reply({ ok: true, alreadyGone: true });
            if (ballsArchiveCollection) {
                await ballsArchiveCollection.insertOne({
                    ...doc, _id: undefined, originalBallId: String(doc._id),
                    archivedAt: Date.now(), archivedBy: 'panel undo', reason: 'undone on the panel'
                });
            }
            await ballsCollection.deleteOne({ _id: doc._id });
            if (doc.ownerUid) scheduleMatchRecordSync(doc.ownerUid, matchId, { force: true, panel: true });
            reply({ ok: true });
        } catch (err) {
            console.log('undoBall error:', err);
            reply({ ok: false });
        }
    });

    // 🩹 REMOVED (audit finding): a socket.on('requestClip', ...) handler
    // used to live here, waiting then calling the now-removed cutClip()
    // (see the audit note above /api/set-drive-folder). Nothing in the
    // current panel ever emits 'requestClip' — clips are cut locally by
    // the Stream Engine and handed to /api/clips/ingest already finished.

    // 🏈 FOOTBALL MATCH INTRO PANEL & OVERLAY SOCKET HANDLING
    // Broadcast is ALWAYS immediate (no delay ever added to what viewers see)
    // — only the Firestore save is debounced, purely to avoid flooding the DB
    // on rapid edits. That debounce never delays the live update itself.
    const handleFootballMatchIntroUpdate = async (data) => {
        let room = socket.activeRoom;
        const targetId = data.room ? data.room.replace('room-', '') : (data.id || data.uid || matchIdForClient);
        if (targetId && targetId !== 'default') {
            room = `room-${targetId}`;
            if (socket.activeRoom !== room) {
                socket.leave(socket.activeRoom);
                socket.join(room);
                socket.activeRoom = room;
            }
        }

        const state = await getRoomState(room);
        if (data.config) {
            // Merge (not replace) so fields the panel never sends (e.g. 'visible')
            // are preserved instead of being wiped out on every panel edit.
            state.footballMatchIntroState = { ...state.footballMatchIntroState, ...data.config };
        } else {
            state.footballMatchIntroState = { ...state.footballMatchIntroState, ...data };
        }

        io.to(room).emit('liveFootballMatchIntro', {
            config: state.footballMatchIntroState,
            triggerReplay: data.triggerReplay || false
        });

        if (targetId && targetId !== 'default') {
            clearTimeout(firestoreWriteTimers[`fmi-${targetId}`]);
            firestoreWriteTimers[`fmi-${targetId}`] = setTimeout(() => {
                db.collection("scorvix").doc(targetId).set({ footballMatchIntroState: state.footballMatchIntroState }, { merge: true }).catch(err => console.log("DB update error:", err));
            }, 700);
        }
    };
    socket.on('updateFootballMatchIntro', handleFootballMatchIntroUpdate);
    socket.on('liveFootballMatchIntro', handleFootballMatchIntroUpdate);

    // Match Intro Socket Update Handling
    socket.on('updateMatchIntro', async (data) => {
        let room = socket.activeRoom;
        const targetId = data.id || data.uid || matchIdForClient;
        if (targetId && targetId !== 'default') {
            room = `room-${targetId}`;
            socket.leave(socket.activeRoom);
            socket.join(room);
            socket.activeRoom = room;
        }
        
        const state = await getRoomState(room);
        if (data.config) {
            state.matchIntroState = data.config;
        } else {
            state.matchIntroState = data; 
        }

        io.to(room).emit('liveMatchIntro', {
            matchId: targetId,
            config: state.matchIntroState,
            triggerReplay: data.triggerReplay || false
        });

        if (targetId && targetId !== 'default') {
            db.collection("scorvix").doc(targetId).set({ matchIntroState: state.matchIntroState }, { merge: true }).catch(err => console.log("DB update error:", err));
        }

        // 🌟 If TT's team names are still default and Match Intro just got
        // real ones, push those into the TT scorecard too — so opening the
        // scorecard next (even on a different device) already has them.
        const introSyncResult = reconcileTeamNames(state);
        if (introSyncResult === 'tt') {
            io.to(room).emit('liveScore', state.ttState);
            if (targetId && targetId !== 'default') {
                db.collection("scorvix").doc(targetId).set({ ttState: state.ttState }, { merge: true }).catch(err => console.log("DB update error:", err));
            }
        }
    });

    socket.on('disconnect', () => {});
});

// ================================================================
// 🏐 VOLLEYBALL — its own collections, Socket.IO namespace (/volleyball),
// routes and clip pipeline (see volleyball-server.js). It only borrows
// the plumbing below; nothing in it reads or writes any cricket data.
// ================================================================
const volleyball = require('./volleyball-server')({
    app, io, express,
    getDb: () => mongoDb,
    whenMongoReady: () => whenMongoReady(),
    auth: {
        extractIdToken,
        verifyIdTokenFull,
        ownerEmail: () => OWNER_EMAIL,
        isCreatorEmail: (email) => isAuthorizedCreatorEmail(email),
        isPrivateCreatorEmail: (email) => isPrivateCreatorEmail(email),
    },
    r2: () => (r2Client && R2_BUCKET_NAME
        ? { client: r2Client, bucket: R2_BUCKET_NAME, publicUrl: R2_PUBLIC_URL, PutObjectCommand, GetObjectCommand, DeleteObjectCommand }
        : null),
    drive: () => driveClient,
    clipMedia,
    ffmpegPath: ffmpegInstallerPath,
    clipsDir: CLIPS_DIR,
    rootDir: __dirname,
    sendHtmlNoCache,
});

// ================================================================
// 🎾 TENNIS (lawn tennis — not the table-tennis tt-* pages) — its own
// collections (tn*), Socket.IO namespace (/tennis), routes and clip
// pipeline (see tennis-server.js). Like volleyball, it only borrows the
// plumbing below; nothing in it reads or writes any other sport's data.
// ================================================================
const tennis = require('./tennis-server')({
    app, io, express,
    getDb: () => mongoDb,
    whenMongoReady: () => whenMongoReady(),
    auth: {
        extractIdToken,
        verifyIdTokenFull,
        ownerEmail: () => OWNER_EMAIL,
        isCreatorEmail: (email) => isAuthorizedCreatorEmail(email),
        isPrivateCreatorEmail: (email) => isPrivateCreatorEmail(email),
    },
    r2: () => (r2Client && R2_BUCKET_NAME
        ? { client: r2Client, bucket: R2_BUCKET_NAME, publicUrl: R2_PUBLIC_URL, PutObjectCommand, GetObjectCommand, DeleteObjectCommand }
        : null),
    drive: () => driveClient,
    clipMedia,
    ffmpegPath: ffmpegInstallerPath,
    clipsDir: CLIPS_DIR,
    rootDir: __dirname,
    sendHtmlNoCache,
});

// ================================================================
// ⚽ FOOTBALL BROADCAST GRAPHICS — scoreboard (large ⇄ corner), line-ups
// with player videos, tactical formation and set-piece graphics. Its own
// collections (fg*), Socket.IO namespace (/football-graphics), routes and
// pages (see football-graphics-server.js). The classic football scoreboard
// (football-panel.html / football-overlay.html) is not touched.
// ================================================================
const footballGraphics = require('./football-graphics-server')({
    app, io,
    getDb: () => mongoDb,
    whenMongoReady: () => whenMongoReady(),
    auth: {
        extractIdToken,
        verifyIdTokenFull,
        ownerEmail: () => OWNER_EMAIL,
        isCreatorEmail: (email) => isAuthorizedCreatorEmail(email),
    },
    r2: () => (r2Client && R2_BUCKET_NAME
        ? { client: r2Client, bucket: R2_BUCKET_NAME, publicUrl: R2_PUBLIC_URL, PutObjectCommand, GetObjectCommand, DeleteObjectCommand }
        : null),
    clipMedia,
    ffmpegPath: ffmpegInstallerPath,
    clipsDir: CLIPS_DIR,
    rootDir: __dirname,
    sendHtmlNoCache,
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
