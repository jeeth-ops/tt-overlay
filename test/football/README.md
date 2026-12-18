# Football broadcast graphics tests

The football graphics system's own suites. They run the **real** code: the
shared rules (`football-graphics.js`), `server.js` with
`football-graphics-server.js` mounted (in-memory MongoDB from
`test/mongo-memory.js`, a stand-in Firebase that knows only the test tokens),
the real overlay page and the real control panel in Chromium. Test media is
generated with ffmpeg: flag pictures, a photo, four short H.264 clips and an
HEVC clip. Nothing is downloaded, and nothing touches a real database,
Firebase, Cloudflare R2 or vMix.

```
node test/football/graphics.test.js   # the rules (pure): 14 formations, line-ups (players held once, the other team's
                                      # dropped), the clock (halves, half-time, stoppage time shown apart or run on,
                                      # extra time, adjust / set / reset, bounds), the score (never below 0, penalties
                                      # apart), what each graphic may hold (a handball decision is the operator's: direct
                                      # free kick or penalty kick; a penalty outcome only when picked; walls 0–7; up to
                                      # 12 players placed), one scoreboard in two sizes (Shrink = the same board), one
                                      # graphic at a time with exit-then-entrance timing, retries done once, the server's
                                      # timers and line-up auto-advance (stops on the last player), ON AIR read from
                                      # programme outputs only (monitors and stale reports not counted); the server's
                                      # time from round trips on the monotonic clock (a stepped wall clock moves nothing,
                                      # late wake-ups never drift); team colours (from the logo or the operator's own,
                                      # readable digits on any colour); a logo's own pixels (margin trimmed, a flag kept
                                      # whole, its colours); logo fit; the match introduction (pace, what follows it,
                                      # never the score or the clock)
node test/football/server.test.js     # the real server: sign-in; teams, players and matches are their owner's alone;
                                      # shirt numbers once per team; a rename or a new number keeps the player id and
                                      # so the video; videos stored as files (no Base64 in the database), HEVC / wrong
                                      # type / empty / over-250-MB refused with the reason, a replacement changes that
                                      # one player's video, remove → upload again, byte ranges, an old versioned link
                                      # moves to the new one; line-ups hold the team's own players only; overlays join
                                      # with the match key (never see the key or the owner); refusals with the reason
                                      # (no team, no line-up, taker / goalkeeper of the wrong team); a penalty outcome
                                      # never changes the score; timed graphics and auto-advance run on the server; the
                                      # line-up on air follows an edited line-up; outputs (joined overlays only,
                                      # monitors marked, dropped on close); reconnect; two matches never mix; deleting
                                      # a match tells its overlays; pages served, server code not
                                      # Also: team colours and logo boxes (an old team keeps its colour), kick-off date /
                                      # time / description, the competition emblem's shape, the match introduction
                                      # needs both teams, the time for round trips (limited), the vMix check (only the
                                      # operator asks; each output's numbers come back cleaned)
node test/football/storage.test.js    # player videos with Cloudflare R2 set up (a stand-in bucket): uploaded under the
                                      # player id + version with a poster, the server copy removed, the database holds
                                      # only the key and link, the video link redirects to R2; a replacement or a
                                      # removal deletes only that player's old files; R2 down → kept and played from
                                      # the server, with the reason saved
NODE_PATH=$(npm root -g) node test/football/ui.test.js
                                      # Chromium: the overlay at 1920×1080 — transparent when idle (pixels counted), the
                                      # large board at the bottom, Shrink to corner = one board and one morph, the clock
                                      # ticks, a goal rolls in; the line-up plays the picked player's own video (muted),
                                      # else the photo, else a number card; the formation changes in place; each set
                                      # piece alone; after a network blip and after a reload each graphic shows once.
                                      # The panel (desktop, dark): Preview stays in the preview monitor, ON AIR only once
                                      # the programme output shows it, clock tools, line-up pick / next / subs / team,
                                      # formation drag and save, the four set pieces, rename keeps the video, upload /
                                      # play / remove a video, add a player, Clear all, reload and network blip.
                                      # Mobile 390×844 (light): no sideways scrolling in any section. Signed out: a
                                      # sign-in is asked for and no data is shown. No uncaught page error.
                                      # Also: a goal rolls up and a correction down, the two numbers never overlap and
                                      # the box keeps its size (9 → 10); quick goals never pile up; no roll after a
                                      # reload; the corner scorebug shows the period under its clock; one logo drawing
                                      # (whole, in its own shape) on the board, the set pieces and the line-up; the
                                      # match introduction with both teams, date, kick-off and venue, then the board
                                      # it hands over to — the score and the clock untouched.
NODE_PATH=$(npm root -g) node test/football/clock.test.js
                                      # the match clock against the server's true clock, each displayed second timed:
                                      # normal running through Shrink and back, a 2.5 s network stall, the PC's wall
                                      # clock stepped +5 s, a slow first time sync, the PC's clock 3.7 s off, slow
                                      # rendering (CPU 6× + 350 ms tasks), an offline blip, a reload, pause / resume /
                                      # adjust; the panel, its preview and the overlay turning together.
                                      # FG_CLOCK_MIN=15 adds a 15-minute run on the three screens, checked for drift.
```

The browser suite writes its screenshots to `test/out/football/` (git-ignored).
For the broadcast font in those screenshots, point
`FG_FONT_DIR` at a local copy of `@fontsource/barlow-condensed/files`.
Without it, Google Fonts is not called and a fallback font draws.

Shared helpers:

- `fixtures.js`: two made-up squads, `makeMedia(dir)` (the generated
  media, cached in that folder), and `seedMatch(port, token, media)`, which
  builds teams, squads, a match, line-ups, four player videos and a photo
  through the API.
- `fg-socket.js`: a small Socket.IO client for the `/football-graphics`
  namespace over long-polling.

The video files the server writes go under `clips/football-media/<playerId>/`.
Each suite removes the ones it made.
