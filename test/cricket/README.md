# Cricket scoring engine tests

These run the **real** scoring engine out of `cricket-panel.html` (loaded into
jsdom, with the socket/fetch/Firebase dependencies stubbed) and the **real**
canonical derivation out of `server.js` (`deriveBallFacts` +
`buildLiveCardsFromBallsArray`, extracted by name so the tests can never drift
onto a copy of the rules).

```
npm install --no-save jsdom
node test/cricket/test.js         # Laws-of-cricket behaviour of the panel engine
node test/cricket/server-test.js  # the server's derivation, and panel <-> server agreement
node test/cricket/regress.js      # downstream builders, persistence, backward compatibility
node test/cricket/recovery-test.js # the match-data safety net + the Recovery Centre's converters
node test/cricket/outbox-test.js  # the ball outbox: no delivery is lost when the line drops
node test/cricket/own-echo-test.js # 🔁 both panels, real server + overlay: the server's echo of the panel's own earlier push is not an
                                   # outage (no "Back online" toast, nothing taken back before the first ball); the server left on
                                   # an older state of the panel's gets the newest again, silently; no "Back online" after a plain
                                   # reload or a drop with nothing missed; another device's older state and a real dead line still
                                   # say "Back online — N balls scored offline" and send them up
node test/cricket/clip-attribution-panel-test.js # both panels: every clip names the players of ITS delivery
node test/cricket/clip-linkage-server-test.js    # the website links a clip to the same delivery and dismissed batter
node test/clip-attribution.test.js               # the shared ownership rule + clip organiser folders/names
node test/ball-archive.test.js                   # 🗂️ ball-by-ball local archive: names, striker folders, index, undo, corrections, restart, disk/storage failures
node test/cricket/ball-archive-e2e-test.js       # 🗂️ every delivery its own local file: real panels + real Clipper Helper / Stream Engine + a live recording; only highlights reach the website
node test/cricket/break-highlights-engine-test.js # 🎞️ Match Break Highlights, the playout: the REAL Clipper Helper engine against a vMix emulator
                                                  # (test/cricket/vmix-emulator.js: its Web Controller API, media that plays in real time) — the
                                                  # 15 cases: opening / captions / sting / intro / thank-you / break card, music on / off, fades,
                                                  # ducking under clip audio, clip audio off, PAUSE / RESUME / NEXT / PREVIOUS / REPLAY / SKIP /
                                                  # STOP, RETURN to the break graphics / to live, missing clips and bad downloads, vMix dropping
                                                  # mid-show, a helper restart; never a black or frozen frame on Program, no duplicate input,
                                                  # nothing else in vMix touched (BREAK_SHOTS_DIR=<dir> saves composited frames + a contact sheet)
NODE_PATH=$(npm root -g) node test/cricket/break-highlights-ui-test.js  # 🎞️ …the operator page end to end: real server + real Clipper
                                                  # Helper + the emulator, Chromium runs the page and the graphics page as vMix's browser input
                                                  # does; every control used as an operator would, checked on vMix (Program, overlays, volumes,
                                                  # inputs added / removed); NEXT as a clip ends by itself skips nothing; STOP is never locked;
                                                  # the live score, the clips and the Clipper's own files untouched
node test/cricket/clip-editor-server-test.js     # Advanced Clip Editor, server: owner cases 1-9, 403, rollback
NODE_PATH=$(npm root -g) node test/cricket/result-matches-panel-test.js  # 🧮 the website's result is the panel's: real server, the panels'
                                                  # own socket events + save — a panel Undo is not an owner correction; an
                                                  # undo that overtakes its delivery drops it; a finished save lines the ball
                                                  # log up with the panel (only when the rest reproduces its totals)
NODE_PATH=$(npm root -g) node test/cricket/clip-delete-test.js  # 🪦 an owner-deleted clip stays deleted: real server + stand-in R2 —
                                                  # video + poster off R2; sent again / status / attach / classify / replace
                                                  # never bring it back; a refused R2 delete is kept for the retry sweep
NODE_PATH=$(npm root -g) node test/cricket/clip-identity-e2e-test.js  # 🆔 every delivery plays ITS clip, even when deliveries share an over.ball:
                                                  # the real panel scores FOUR → No Ball (both 19.1), FOUR → Wide → Wide → No Ball (all 19.2),
                                                  # caught at 19.5 → Wide + Run Out (also 19.5); a stand-in helper cuts each as a video of its own
                                                  # colour (late uploads, a re-send, a stale attach); real server + stand-in R2; Chromium plays
                                                  # every WATCH REPLAY (finished and live) and reads the colour on screen; Highlights keep both
                                                  # wickets; the owner replaces one 19.5 clip, then the other; reload / a fresh visit; older
                                                  # clips with no delivery linked only where one delivery fits
node test/cricket/clip-editor-ui-test.js         # Advanced Clip Editor, scorecard UI (owner-only ⋯, preview, save)
node test/cricket/scorecard-clip-download-test.js # scorecard player drawer: download all / 4s / 6s / 4s + 6s / wickets as one video, after picking 16:9 / 9:16 + wagon wheel
node test/cricket/commentary-wagon-wheel-test.js # Full Commentary: a wagon wheel per over (MCA President Cup 2026 + matches from 10 Oct 2026 on), over pips, Fours / Sixes wheel, only changed overs rebuilt
node test/highlight-edit.test.js                 # 🎬 pro edit of downloaded highlights: clip tags, title card with the player's team + figures, the band at every cut, no transition sound (clips' own sound kept), no gap at any join, 9:16 Reels, the wagon wheel (each clip's own shot, never over the middle of the picture), segment cache, plain video if the edit fails
node test/cricket/insert-ball-server-test.js     # Add / Insert / Remove a ball: renumbering, strike, clips, undo, 403
node test/cricket/insert-ball-ui-test.js         # Add / Insert Ball in Edit Scorecard (owner-only ＋, preview, save)
node test/cricket/join-retired-hurt-server-test.js  # Retired Hurt pressed by mistake: join the two lines (finished match, room push, refusals)
node test/cricket/join-retired-hurt-ui-test.js      # …the owner's "Join into one line" button on the scorecard
node test/cricket/upcoming-match-test.js         # 📅 Upcoming Match (date only) + saved teams, both panels, server registry, tournament page
node test/cricket/remote-control-test.js         # 📱 Phone Remote: real server + both panels + the phone page in jsdom — QR pairing, 4/6/W/Wide/Undo
                                                  # pressed on the phone are scored by the laptop's own buttons (overlay updated, the laptop's clipper
                                                  # asked for FOUR/SIX/WICKET), popups answered on the phone, one command id done once, stale Undo /
                                                  # used QR / forged session refused, Disconnect all phones, laptop offline → back, locked match;
                                                  # GRAPHICS: every control of every graphics card on the phone, score bug / stat card / summary /
                                                  # milestone / Match Intro on + off air (real state, second tap to take off), a laptop confirm()
                                                  # asked on the phone; CLIPPER: "Clip Done!" only after the laptop's clipper saved it, by clip id;
                                                  # MATCH tab, Run Out / Penalty popups, rapid taps; Playing XI on/off, the toss picked on the phone
                                                  # and TOSS on air in one tap, XI ticks in Team Squads, the laptop's reason when a graphic cannot start
NODE_PATH=$(npm root -g) node test/cricket/match-share-test.js  # 🟢 WhatsApp Match Share (npm install --no-save jsqr pngjs qrcodejs):
                                                  # real server + both panels in Chromium — the button beside Phone Remote; the
                                                  # match / scorecard / website links are the site's own routes for THIS match and
                                                  # the website confirms each; every card style and size is a 1080-wide PNG whose two
                                                  # QR codes decode to exactly those links (WATCH LIVE = the Match Setup video link,
                                                  # else MATCH CENTRE), the 16:9 YouTube thumbnail has none; the message keeps the
                                                  # video, scorecard and website links, no Follow-the-match (a removed one blocks sharing), wa.me +
                                                  # download, share-sheet file, copy; the card follows Match Setup; before the match a
                                                  # viewer of either link sees "This match hasn't started yet" (fixtures with their teams
                                                  # and date) and the page shows the scorecard by itself after the first ball; a room
                                                  # showing another match, an out-of-date website copy, a private tournament; the YouTube
                                                  # title (<=100) + description (website match link, Instagram optional), copied; Create New
                                                  # Match opens the share by itself (can be turned off); phone width
node test/cricket/team-roster-persistence-test.js # 💾 REAL server.js + the REAL panel: a saved team keeps its WHOLE squad with the same Player IDs
                                                  # (Save Team in the squads card; Create New Match brings it back; roster edits change only that
                                                  # team; an older laptop is asked, never saved over — rev / TEAM_CHANGED), teams saved before
                                                  # squads were kept get their latest match's squad once; a batter's hand is the PLAYER'S (on
                                                  # their profile by Player ID): RHB / LHB in the squad, at the crease, in the team editor → the
                                                  # profile → every later match; an untouched default is never written; offline picks wait in
                                                  # an outbox (also across a refresh); "saved" only after the server says so
node test/cricket/cricket-controls-ui-test.js    # Penalty / Retired Hurt / Overthrow / Super Over / mid-over bowler in BOTH panels
NODE_PATH=$(npm root -g) node test/cricket/panel-motion-test.js  # 🎚️ the interaction layer (cricket-motion.css/.js) in BOTH panels, each on its own, in
                                                  # Chromium: at rest every control keeps its box, colours, radius, font and shadow (vs the panel with
                                                  # the layer off) at 1366 / 1440 / 1600 / 1920 and in the light theme, no sideways scroll; every modal
                                                  # fades in shown and fades out letting clicks through (a scoring tap while one closes is scored);
                                                  # rapid taps: every one a ball; a ring out of the scored key (two for 4 / 6), the keyboard's key dips;
                                                  # the ball pops into "this over"; a changed number settles in (from above after an Undo), a re-render
                                                  # plays nothing; the dropdown drops open; reduced motion; 300-ball session: listeners stay put
node test/cricket/superover-noball-test.js       # tie -> Super Over -> result, and No-Ball scoring (tests 1-14): both panels, scorecard, overlay
node test/cricket/undo-history-test.js           # ↩️ Undo in milliseconds, both panels: every Undo lands on the exact state before that action (runs, 4, 6,
                                                  # wide, no ball, byes, leg byes, overthrow, bowled, run out + runs, run out off a no ball, over end);
                                                  # a 1,050-ball Test: snapshots share unchanged deliveries; a reload keeps the latest steps within
                                                  # storage, the old full-copy stack read once and removed; one press = one undo
node test/cricket/over-end-delay-test.js         # ⏱ the between-overs graphic 2 s after the over (score at once); Undo / Reset / switching match inside
                                                  # the 2 s puts nothing on air; a re-bowled last ball gets its own; wides never end an over; the
                                                  # over's runs counted from its balls; an undone batter takes their pending card with them
NODE_PATH=$(npm root -g) node test/cricket/shot-persistence-test.js  # 🎯 every marked shot reaches the finished match: sent with browser storage
                                                  # full, retried until stored, all sent again when a decided match is saved; the server copies a
                                                  # lost shot from the room's live ball log only when id, innings, over and ball agree
node test/cricket/test-match-innings-test.js     # 🏏 a Test on the website scorecard: every innings its own tab (3rd/4th too), its own batters,
                                                  # bowlers, extras and partnerships; "154/10 & 133/7 d" header; the unarchived chase innings;
                                                  # older untagged records keep their two tabs; the live view drops "· Live" once decided
node test/cricket/lead-target-test.js            # 📊 lead / trail and target from cumulative innings totals (level, follow-on, declared, all
                                                  # out, corrections), the two Match Setup switches, Custom multiple innings (default OFF)
node test/cricket/squad-selection-test.js        # ✅ squads: a new player starts unselected, Select all / Deselect all, the count, the Playing XI
                                                  # graphic sends only ticked players (never the whole squad); scoring pickers still see a squad
NODE_PATH=$(npm root -g) node test/cricket/mid-match-player-test.js  # 🧑‍🤝‍🧑 a player added MID-MATCH (npm install --no-save gsap), both panels: real server +
                                                  # laptop panel + Phone Remote + a second panel on the same match + the overlay. Added after 5 overs
                                                  # (from the phone, and on the laptop) → in the Playing XI and in every picker (fielder, keeper,
                                                  # next over's bowler, a ball's bowler, incoming batter); caught by him (phone's popup too, his
                                                  # Player ID on the delivery and in the fielding stats); he bowls the next over, a new batter
                                                  # comes in (both on the overlay); a benched player is a Substitute fielder; Edit Scorecard
                                                  # lists a squad player with no delivery yet; a second device's add shows in the laptop's Team
                                                  # Squads at once, and a tick made after the other device's update is kept; before the toss a
                                                  # new player still starts unticked
node test/cricket/between-overs-test.js          # 🏏 the between-overs cards (over summary, batting, bowling, one per over): the bar leaves
                                                  # before a card comes, the card goes before the bar is back, 4 s held; transform/opacity only
node test/cricket/situation-e2e-test.js          # 📊 real server + Clipper panel + overlay: the panel's lead / target is what goes on air, the
                                                  # switch takes it off, the over summary shows the over's batters and bowler
node test/cricket/bar-return-test.js             # 🏁 the overlay's score bar comes back when the last thing holding it lets go: a full-size
                                                  # card letting go as a FOUR / WICKET graphic leaves, a score arriving in a graphic's last
                                                  # moments, a between-overs card + a full-size card + a graphic; an older parked score never
                                                  # comes back over a newer one; the operator's hide holds (stand-in socket, no server)
NODE_PATH=$(npm root -g) node test/cricket/overlay-layout-test.js  # 🎯 the overlay's score bar in Chromium at 1920x1080 / 1920x1280 / 1536x864 /
                                                  # 1366x768 / 1280x720 / 854x480: nothing off screen, cut or overlapping in any state (measured from the
                                                  # rendered page), frame by frame through updates, events and innings changes; the chase panel in
                                                  # every chase state (TARGET for 8 s as the chase begins / after each over / when the bar returns,
                                                  # else NEED x RUNS FROM y BALLS; RRR beside CRR), never two faces at once; the team record on 480p;
                                                  # the full-screen TOSS / PLAYING XI (both teams) / MATCH INTRO / BAT + BOWL SCORECARDS with the longest names at 854x480 /
                                                  # 1280x720 / 1920x1080 / 1920x1280: on air, bar off air, nothing off the 5% margin, cut or overlapping,
                                                  # the picture showing through (no full-screen layer over 60% opaque) (ONLY=gfx runs just those)
                                                  # (gsap + webfonts from node_modules when installed: npm install --no-save gsap@3.12.5
                                                  #  @fontsource/inter @fontsource/manrope @fontsource/anton; else their CDNs. SHOTS=<dir> saves pictures)
node test/cricket/live-sync-test.js              # ⚡ the score as "what changed" (/live-sync.js), panel → server → overlays: the codec on thousands
                                                  # of random states (out comes the very text, key order and all, that sending it whole gives; a message
                                                  # that does not fit is refused, never half applied), the page glue, then the REAL server: an overlay
                                                  # on patches and one on the whole state get the same state on every ball (~1.3 KB a ball instead of
                                                  # ~100 KB); joining mid-match, asking again, a patch the server cannot place, another room, an old
                                                  # panel / overlay beside new ones, a locked match
NODE_PATH=$(npm root -g) node test/cricket/publish-freeze-test.js  # 🧊 the owner's GLOBAL LIVE SCORE CONTROL (publish-freeze.js): the switch on its
                                                  # own (stored first or not at all, a restart reads it and never writes it, unreadable → publish
                                                  # normally), then the REAL server: only the owner (403 for anyone else), ON → panels keep scoring and
                                                  # every ball is stored while overlays / LED / scorecard / tournament + match APIs stand still, two
                                                  # accounts and several matches, graphics, clips, Firestore, a second server on the same database still
                                                  # ON, OFF → the latest whole state once per page that moved (no replay), then patches as always
NODE_PATH=$(npm root -g) node test/cricket/publish-freeze-full-match-test.js  # 🧊 a WHOLE match scored while frozen, in Chromium (npm install
                                                  # --no-save gsap): the real Cricket Panel 3 signed in, the real overlay / live scorecard / tournament
                                                  # page open; over 1 normal, then frozen for the rest of innings 1, the innings break, the chase and the
                                                  # saved result — panel connected, every ball stored, every public page and API still as before (also
                                                  # reloaded); OFF → the finished match everywhere without a reload, the website word for word what a
                                                  # control match (same balls, never frozen) shows: scorecard, ball by ball, points table, leaderboards;
                                                  # and nobody else is told: the panel's messages and events = the control's, no public page or answer
                                                  # has a word of a freeze / the owner / the admin, a non-owner gets a plain "Access Denied"
NODE_PATH=$(npm root -g) node test/cricket/overlay-idle-test.js  # 🧊 the overlay at rest as vMix draws it (Chromium without a GPU, npm install --no-save
                                                  # gsap): the score bar between balls, after a ball and a WICKET, the TOSS / PLAYING XI / MATCH INTRO /
                                                  # BAT + BOWL CARDS / a player card held on air — nothing animating, no style or layout work, no
                                                  # animation frames asked for; no page error
node test/cricket/wicket-bowler-test.js          # Wicket Details + optional / late / corrected bowler (tests 1-45): both panels, scorecard, overlay, database
node test/cricket/out-types-test.js              # all 16 out types under the Laws, the strike question, bowling 0s/NB/WD: both panels, scorecard, server
node test/cricket/clipper-launcher-test.js       # ▶ Start / ⏹ Stop Clipper from the Clipper panel (asl-clipper:// launcher, hidden), launcher files + zip
node test/volleyball/clipper-separation.test.js  # the Cricket Clipper beside the separate Volleyball Clipper: nothing shared, the panel's
                                                  # ▶ Start / ⏹ Stop × 3 really stopping / starting the real ClipperHelper, volleyball untouched
node test/cricket/clip-position-test.js          # 4 / 6 / every wicket on the first, middle, last ball: the clip names that ball's batter + bowler (both panels)
node test/cricket/toss-stream-test.js            # toss lists teams by name; YouTube link tick (both panels)
NODE_PATH=$(npm root -g) node test/cricket/broadcast-graphics-test.js  # 🎬 PLAYING XI / TOSS / MATCH INTRO / SCORECARDS: the server's rules (timings, Hold,
                                                  # a new toss time from now, stale stop / skip refused, retries, the end timer never ending a newer
                                                  # graphic, only pictures in url()), then the REAL server + overlay + BOTH panels in Chromium:
                                                  # start in one panel → overlay + the other panel lit; team 1 / team 2 each 10 s readable; stop
                                                  # from the other panel in every phase; skip; overlay reloaded mid-graphic carries on; toss Hold,
                                                  # duration changed while up, ends by itself; replace + old timer; double clicks; missing XI / toss
                                                  # result; reduced motion; the controls one block in both panels (ONLY=rules: no browser);
                                                  # Playing XI AUTO / HOLD (no timer behind HOLD, NEXT TEAM, AUTO from where it is); the Match
                                                  # Intro team reveal held, reloaded without replaying; INNINGS picked in one panel → the other; BAT /
                                                  # BOWL SCORECARD of each innings with its real figures, every player once, the rest of the
                                                  # squad by name (did not bat / yet to bat / did not bowl / not in XI), the scoring untouched;
                                                  # over-end cards wait while a card is pinned and run again after HIDE SCORECARD; the knockout
                                                  # round read from stage / title (SEMI-FINAL, FINAL …, never a league game); a final's gold
                                                  # ribbon on the intro; with the score bar switched off the graphics still go on air and the
                                                  # bar stays off after; Live Output blurs its camera while one is up, sharp again after
NODE_PATH=$(npm root -g) node test/cricket/player-photos-test.js  # 📸 player photos (npm install --no-save gsap): the server keeps one per Player ID per
                                                  # account (creator sign-in, PNG / JPEG / WebP under 420 KB, a version per change, a whole squad
                                                  # looked up at once, never another account's, served cached at a hashed path, taken off); Panel 3
                                                  # 📷 on a squad row → made smaller, saved, change / remove; the match state never holds a picture;
                                                  # the Playing XI's PHOTOS look (by itself once a player has a photo) — a tile per player, photo
                                                  # or silhouette, C / WK, first name small and surname big — and NAMES, the classic bars; the
                                                  # photos back after a reload and in Cricket Panel. SHOTS=dir saves screenshots
NODE_PATH=$(npm root -g) node test/cricket/graphics-upgrade-test.js  # 🛡 the broadcast graphics upgrade (npm install --no-save gsap), in Chromium:
                                                  # TEAM LOGOS in their own true shape — a tall shield, a wide wordmark, an emblem saved on BLACK as a
                                                  # JPEG (Safari), a crest on WHITE, a coloured tile, a dark logo, a crest in empty margin, an SVG, a
                                                  # broken one: trimmed / keyed out (corners really see-through) / kept whole / a light backing /
                                                  # initials; every badge the logo's own box (no circle, plate or crop, object-fit contain), the score
                                                  # bar's caps, the Playing XI hero, the toss coin, the Match Intro ring; the MANUAL BAT / BOWL CARDS —
                                                  # every figure in its column, ECON last, at the crease / bowler on lit, TOP / BEST, a long name as
                                                  # initials + surname, white type readable on white / yellow / neon / black teams, the entrance in its
                                                  # layers with no bounce, the masks let go, BAT→BOWL→BAT in half a second → one card, the exit,
                                                  # reduced motion; the SCORE BAR's layered entrance (line, caps, band, text) and exit (text, then
                                                  # right to left), always at the foot of the picture, on/off/on → whole; BOTH PANELS' logo upload
                                                  # keeps its transparency (WEBP, a PNG where WEBP cannot be written — never a black-ground JPEG)
node test/cricket/match-report-test.js           # 📑 scorecard Excel + PDF report with wagon wheels, auto-download at match end: both panels
                                                  # (MR_LIBS=<dir with node_modules/exceljs + jspdf> also builds and checks the real files;
                                                  #  --sync re-inlines match-report.js into both panels)
node test/cricket/pitch-map-test.js              # 🎯 Bowler Type & Pitch Map, the module: lines and lengths (pace / spin scales, left-handers),
                                                  # profiles, the panels' inlined copies (--sync re-inlines pitch-map.js)
node test/cricket/pitch-map-panel-test.js        # 🎯 the pitch map in both panels: the switch (independent of the wagon wheel), marks by
                                                  # delivery id, profiles kept on the player
node test/cricket/pitch-map-server-test.js       # 🎯 the REAL server keeps profiles on players and marks on balls (only what it cleans)
node test/cricket/pitch-map-report-test.js       # 🎯📑 the report's pitch map pages (MR_LIBS=<dir> for the real PDF)
node test/cricket/bowler-setup-test.js           # 🎯 a new bowler's first-time setup (arm, type, variations): asked once, never again when saved
node test/cricket/pitch-quick-test.js            # 🎯 the quick pitch popup after each ball, both panels (after the wagon wheel when that opens):
                                                  # a click or a length + a line, Full toss, Esc / keys / undo, the phone, over's end, wickets
node test/cricket/pitch-map-layout-test.js       # 🎯📱 the pitch stays on screen, the right size: the phone's sheet at 320–430 px (at least half
                                                  # the height, never stretched), on its side, tablets, turned, opened 30 times; a finger lands
                                                  # where it is put; the laptop's popup, a dropped line, the tab away; the docked pitch follows a
                                                  # turn / the keyboard; /pitch-map.js failing or hanging (tried again, then Retry); the laptop
                                                  # at 1366×768 and 1920×1080
node test/cricket/delivery-analysis-test.js      # 🏏 Delivery Analysis, the module's inlined copies (--sync re-inlines delivery-analysis.js)
node test/cricket/delivery-analysis-server-test.js # 🏏 the REAL server keeps each ball's analysis by its delivery id (corrections, recovery, public)
node test/cricket/delivery-workspace-test.js     # 🏏 the Delivery Analysis Workspace (opened by hand, never after a ball), both panels: over /
                                                  # around, variations, pitch, the batter, the shot and its ground, wides, left-handers, the
                                                  # wagon wheel's spot as one record, the phone, review, reload, the score untouched
node test/cricket/delivery-dashboard-test.js     # 🏏 the analysis dashboard with its filters, both panels, every number worked out by hand
node test/cricket/delivery-analysis-report-test.js # 🏏📑 the report's ball-by-ball analysis: bowler pages, the landscape appendix, the four
                                                  # switches, never a direction from the runs (MR_LIBS=<dir> for the real PDF)
node test/cricket/delivery-analysis-scenarios-test.js # 🏏 the brief's 30 scenarios in one match, both panels, each check labelled S01-S30: setup,
                                                  # profiles across tournaments, variations, pitch, every answer, the four switches, extras,
                                                  # run outs, corrections, reload, a phone screen, a cut line, the PDF; the score untouched
node test/cricket/run-out-crossing-test.js       # 🏏 Run Out ends (Laws 18.8.2, 18.12.1): "had they crossed?" asked every time; last-ball crossed
                                                  # → the original striker faces the next over; not crossed, striker out, mid-over, a run then a
                                                  # run out, wide / no ball on the 6th ball, the incoming batter, reload + another device, both panels
                                                  # identical, retries, already-scored matches unchanged
node test/cricket/run-out-crossing-server-test.js # the REAL server.js keeps the crossing answer with the delivery (socket logBall, a retry receipted
                                                  # once), Edit Delivery keeps it while it is still a Run Out, the scorecard is unchanged by it
node test/scorecard-viewers.test.js              # 👁 "watching now" beside Visit Website: the REAL server's count (one per browser, check-out, 50 s
                                                  # timeout, per match, made-up ids refused) and the real page in Chromium — both themes, phone
NODE_PATH=$(npm root -g) node test/homepage.test.js   # 🏠 the homepage in Chromium (after npm install): product sections + local WebP pictures,
                                                  # canonical / og:image / JSON-LD, tournaments live first + search / city / dates, latest
                                                  # streams (server: youTubeVideoId / tournamentStreams) + the owner's add / remove / restore,
                                                  # the players' 3-taps phone (finger on every tap target, loop seam, plays only on screen,
                                                  # step jumps, reduced-motion stills, phone tabs), the broadcast TV, the phone background,
                                                  # Cricket / Football / Table Tennis tabs (URL, Back / Forward, keys) + the 16:9 carousel
                                                  # (thumbnail / poster fallback / broken picture, arrows, loading, Try again), the owner's
                                                  # thumbnail editor (pick, drag, keys, save, remove, stale edit), the WhatsApp card, 320–1920px,
                                                  # and the row at 60 fps: its own GPU layer, only transform/opacity moving, LIVE pulses only
                                                  # in view, hero loops resting off screen, arrows on a card's start, the position bar, ← →,
                                                  # a refresh redrawing only what changed (and waiting while the row moves)
node test/tournament-thumbnails-server.test.js    # 🖼️ tournament thumbnails + the sport list on the REAL server (in-memory MongoDB + R2): three
                                                  # sports ('tt' → Table Tennis, no "TT::"), only chhayajeeth@gmail.com may set / move / remove
                                                  # (403 for all else, spoofed claims too), checked by its bytes, too big / small refused,
                                                  # replace + remove clean storage, failed upload / save keep the old one, stale edits refused, audit;
                                                  # the picture's own colours (read at upload; [] grey, null unreadable) on the homepage list
                                                  # and the tournament page (+ its sport); older pictures filled in once per run, never onto a
                                                  # newer picture; a private tournament's page stays "not found" to everyone else
NODE_PATH=$(npm root -g) node test/tournament-cover.test.js   # 🎬 the tournament page's cover in Chromium: its thumbnail edge to edge (laptop + phone,
                                                  # 320–1440, no sideways scroll), vivid — the shade leaves the picture's pixels as they are
                                                  # away from the words — and the words reading on it (contrast measured off the screen, both
                                                  # themes); the page in the picture's colours with real contrast (won / live keep theirs);
                                                  # the card's poster without a picture or when it fails, kept through the 20 s re-draw; the
                                                  # same picture kept (no blink, no entrance again), a new one / new crop replaces it; names
                                                  # and links from the database never markup; works without /tournament-art.js
node test/homepage-streams-server.test.js         # ▶️ homepage Latest streams on the REAL server (in-memory MongoDB): a match's link is "live"
                                                  # only while the panel pings; only chhayajeeth@gmail.com may add / remove / restore (403 for
                                                  # all else); bad links refused; YouTube's title when none typed; restore; the audit log
node test/cricket/points-table-teams-test.js     # 🏆 Points Table lists each team ONCE when its name was typed differently on different matches
                                                  # ("United Cricketers" / "UNITED CRICKETERS "): rows, P/W/L/PTS/NRR, form, overlay card, Team History
                                                  # list, the name shown; both panels
PANEL=cricket-panel3.html node test/cricket/test.js   # the scoring engine suite against the Stream Engine panel
node test/tournament-merge.test.js               # 🔀 Merge Tournaments engine on an in-memory MongoDB (production unique indexes): Jeeth's two IDs (keep either),
                                                  # every match once, points table / leaderboards, similar names never auto-merged, id clash, invalid refs,
                                                  # failure mid-transfer + resume / rollback, idempotent submit, access, media untouched,
                                                  # one ID left on two different players (renamed mid-match) never makes them one,
                                                  # "Undo player changes" of a finished merge (matches stay merged, later edits left alone)
node test/tournament-merge-server.test.js        # the REAL server.js over HTTP: only the two accounts (401/403 on every route), the full flow,
                                                  # old source links → destination, private stays private, live pings after a merge, merge locks (423),
                                                  # undo the player changes (401/403, once, audit)
NODE_PATH=$(npm root -g) node test/tournament-merge-ui.test.js  # the wizard in Chromium against the real server: sign-in / access denied, homepage button,
                                                  # select → preview → player IDs → confirm → progress → done → history → undo player changes,
                                                  # phone + light theme, keyboard
node test/player-identity-server.test.js         # 🧬 Player Merge & Management on the REAL server.js (in-memory MongoDB): chhayajeeth@gmail.com
                                                  # only (401 / 403 everywhere else), fuzzy search + duplicate levels (never merged by a name),
                                                  # Global Player Replace across tournaments / teams / scorecards / dismissal text / deliveries /
                                                  # clips (videos untouched) / panel + live-room copies / imported commentary, stats recalculated,
                                                  # one leaderboard entry, removed IDs forwarded (a stale laptop never brings one back), Correct
                                                  # Player Name, refusals (opposite teams, same innings, a taken name, a live match), a change
                                                  # after the preview, an injected failure and a restart → everything put back, rollback
NODE_PATH=$(npm root -g) node test/player-identity-ui.test.js   # the same in Chromium through /admin → Tournaments: search, compare,
                                                  # master, preview, confirm, the server's stages, History, roll back, phone + light
node test/scorecard-model.test.js                # 📷 Import Scorecard: the cricket rules (overs, dismissal lines, FIRST + LAST names, the result,
                                                  # every check on an innings) and the browser's OCR text reader
node test/scorecard-import.test.js               # the import engine with the real server.js player / team functions: Jeeth Kumar Suvarna →
                                                  # Jeeth Suvarna on his own ID, same / similar names always asked, teams + logos, checks,
                                                  # saving once (twice, at once, after a failure, after a restart), commentary display-only
node test/scorecard-extract.test.js              # the photo reader: the real @anthropic-ai/sdk against a stand-in Messages API (request,
                                                  # retries, failures in plain words, strict schemas)
node test/scorecard-import-server.test.js        # the REAL server.js: chhayajeeth@gmail.com only (401/403 on every route), raw photo uploads,
                                                  # background reading, saving, the public tournament page, ball-by-ball tools refuse imports
NODE_PATH=$(npm root -g) node test/scorecard-import-ui.test.js   # the wizard in Chromium: access, entry points, Claude flow (desktop),
                                                  # typed flow with a reload (phone, light), browser reader, the public scorecard page
```

`server-test.js` is the one that matters most: it feeds the same ball documents
to both engines and fails if the panel's live card and the server's
recalculation disagree about the total, the extras, the overs or a player's
figures. That is the check that keeps "one event, one historical fact" true
rather than aspirational.

`recovery-test.js` covers the guard that stops a write erasing an innings
(`guardMatchRecordWrite`) and the two converters the Recovery Centre rebuilds a
lost match with (`matchRecordFromPanelState`, `ballDocsFromPanelState`).

`outbox-test.js` boots the real panel with a socket it can take offline and
checks the promise the ball outbox makes: a delivery is on disk before it is
sent, it is re-sent until the server acknowledges it, and a re-send reuses its
ballUid so it can never become a second ball.

`clip-attribution-panel-test.js` drives both live panels (`cricket-panel.html`,
`cricket-panel3.html`) through the real wicket modals on the last ball of an
over (12.6): run out of the striker / non-striker (with 0, 1, 2 completed
runs), bowled, caught, FOUR, SIX, a no-ball boundary, a crease that changes
while the wicket modal is open, a cancelled wicket press, and an undo +
re-score. After each it moves the match on (new batsman, next over, next
bowler) and checks that the clip request, the clip re-label, the website
classification and the ball-log row still name the delivery's own players.

The ownership rule itself lives in `/clip-attribution.js`; the two panels
carry an inlined copy. Edit the module, then `node test/clip-attribution.test.js --sync`.

`clip-editor-server-test.js` runs the real `correctDelivery` / `runClipEdit` /
`requireOwner` code from `server.js` on an in-memory database: FOUR → SIX,
changing the dismissed batter of a run out, changing batsman and bowler,
Caught → Run Out → Bowled (bowler credit), several fields in one save, the
last ball of an over, an old delivery several overs back, a failing scorecard
rebuild (everything rolls back) and another Gmail account (403, nothing
changes).

`insert-ball-server-test.js` generates innings by the Laws and then scores the
same match with one ball forgotten — the way a live panel does: every later
ball numbered one early and the strike wrong after it. Inserting the missing
ball must give back the true innings: every ball's number and striker, the
team total, the overs, every batter's runs, and every clip still on its own
delivery. Also: a gap, the last ball of an over, Wide / No Ball, 4 / 6,
Bowled / Caught / Run Out (striker, non-striker, with runs), both innings and a
3rd (Test) innings, the live innings guard, remove + undo, rollback, 403.

`match-lock-test.js` runs the real MATCH LOCK CODES block, the socket gate and
the match-save check from `server.js` on an in-memory lock store, and both
panels against those real routes: the operator's own code typed twice
(6-7 letters and numbers, unique; refused when letters-only, too short, the two
don't match, or already used), locking left to the operator (Schedule Upcoming Match / Create New
Match), ▶ Start / ▶ Resume asking for the code, wrong code refused, one laptop
at a time (the laptop that lost the match is stopped by the server and its
balls wait until the code is entered again), the wrong-code limit, the owner's
admin list / remove, and matches without a code unchanged.

`history-cards-test.js` covers the POINTS TABLE, TEAM HISTORY and PLAYER
HISTORY cards. In both panels it checks the payloads: each team's short name,
colour, logo (within the size budget) and last-5 form; a DRAWN match reads
"Drawn", not "Lost"; a team's rank and record, with each opponent's look; and
a player's runs, not-out and bowling figures match by match. On the overlay it
checks the full-size cards (the rows, chips, tiles and the runs/wickets chart)
and the score bar going off air while a card is up and coming back when the
last card is hidden. It also checks that a re-send with nothing new changes
nothing, and that two cards never pile up: the newer card goes on top, and the
older one steps back and returns once the newer one leaves.
