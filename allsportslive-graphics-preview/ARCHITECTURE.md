# Phase 1 — architecture report (read-only)

How the live cricket graphics work today, what data they can draw on, and how
approved designs could be brought in later. Nothing was changed to write this:
the production files were only read.

**Integration (Phases 9–12) is locked.** It starts only after you name the
approved designs and say **MERGE IT** (or **MERGE GRAPHIC nn** /
**MERGE ALL APPROVED GRAPHICS**).

---

## 1. What is on air today

| Piece | File | Role |
|---|---|---|
| Main overlay | `cricket-overlay.html` | The vMix Browser Input: `/cricket-overlay?room=<matchId>`, 1920×1080 with a transparent body. Animation uses GSAP 3.12.5 from cdnjs. Fonts are Manrope (numbers), Inter (UI) and Anton (event words). |
| Other overlays | `cricket-overlay2.html` (Broadcast Scorebug), `cricket-overlay3.html` (Broadcast Bar) | Alternative score bars. |
| Overlay picker | `cricket-templates.html` | Chooses between the overlays. |
| Scoring panel | `cricket-panel.html` | Scoring, plus the Broadcast Graphics card (one toggle per graphic). |
| Stream Engine | `cricket-panel3.html` + `stream-engine/` | **Independent** application. It stays separate and is not touched by any of this work. |
| Controller | `cricket-panel2.html` | Older controller. |
| Phone remote | `cricket-remote.html`, `cricket-remote.js`, plus `cricket-remote-host.js` on the laptop | Remote control of the panel's graphics. |

### The score bug in `cricket-overlay.html`

- **Element ids:** `cap-left`, `cap-right`, `logo`, `short`, `name`, `score-block`, `overs-badge`, `batters-seg`, `crr-seg`, `ch-*` (the chase faces), `bowler-seg`, `thisover-row`, `result-seg`, `break-seg`.
- **Tokens:** `--bat`, `--bowl`, and `--badge` (#ff7a1a).
- **Ball pips:** four is green #22a35a, six is gold #f0b429, wicket is red #d3253a, extras have a blue outline.

The overlay also carries these graphics:

- `event-stage` (the 4 / 6 / W animations) and the event card
- the impact-player card and the free-hit chip
- innings and match summaries
- stat and history cards, and the points table
- the over-summary card
- batting and bowling card graphics
- **bcg** — the full-screen Playing XI, Toss, Match Intro and scorecards

### Socket events the overlay listens to

| Event | Purpose |
|---|---|
| `liveCricketScore` | Every score update: score, batters, bowler, last balls, chase. |
| `cricketEvent` | 4 / 6 / W moments. |
| `cricketGraphicState` | What the full-screen broadcast graphic is doing (Playing XI, Toss, Intro, scorecards). |
| `cricketOverSummary` | The end-of-over summary. |
| `cricketPlayerStat`, `…BowlerStat`, `…TeamStat`, `…PlayerHistory`, `…TeamHistory`, `…PointsTable`, `…InningsSummary`, `…MatchSummary` | Show and hide pairs for the cards. |

### Server (`server.js`) handlers

- `updateCricketScore` and `liveCricketScore` go to `handleCricketUpdate`, which broadcasts to `room-<matchId>`.
- `cricketEvent`, `cricketOverSummary` and `logBall` (the ball log).
- **Broadcast graphics:**
  - `cricketGraphic` goes to `runGraphicCommand`, then `bcgApplyCommand` / `bcgSet`, then `cricketGraphicState`.
  - Actions: `start`, `stop`, `skip`, `xiMode`, `duration`, `prefs`.
  - One full-screen graphic is on air at a time. The older `cricketToss` / `cricketHideToss` events take the same path.
- These events are in `MATCH_LOCKED_EVENTS`, so only the panel holding the match lock can drive them.

**Static files:** `app.use(express.static(__dirname))` serves the whole repository root. That is why this preview folder must never reach `main` or a deployment. If it did, it would be publicly reachable. It stays on the development branch only.

## 2. The data the graphics can use

### Team

`name`, `short`, `color`, `logoUrl`, `logoStyle` (sticker / circle), `logoBg`, `players [{ id, name, isXI, hand }]`, `captainId`, `wkId`.

### Ball log

Ball types `'0'`–`'6'`, `W`, `Wd`, `Nb`, `B`, `LB`, `OT`, `PEN`, with runs, batter and bowler. A wicket also records `dismissalType` and `fielderName`.

### Wagon wheel

Every scoring shot records `{ zone, depth, hand, x, y }`:

- **Zones:** fine leg, square leg, mid-wicket, mid-on, mid-off, cover, point, third man.
- **Angles:** fine leg 0°, square leg 45°, then 45° per zone, mirrored for a left-hander.
- **Coordinates:** `x < 0` is the off side and `y > 0` is in front of the bat.

### Worked out today

- Partnerships and spells (from the ball log)
- Fall of wickets
- Over summaries
- Milestones (from the batter's runs)
- Player of the Match — the panel's "star": impact score = runs + 20 per wicket + 10 per catch, with a bonus for the winning side
- The toss (the panel's Toss card)

### Not in the system

| Missing | Consequence for the designs |
|---|---|
| Player photos (no photo field for cricket players) | Every photo is a clearly tagged placeholder. |
| Cricket team logo files in the repo | Teams upload a logo (`logoUrl`), but there are none to show here, so the crests are placeholders. |
| Where the ball pitched (line and length) | G15 Pitch Map cannot go on air until the scoring panel records it. In the preview it is labelled illustrative. |

### Assets used by the preview

- `logo.png` (AllSportsLive), copied to `assets/brand/`.
- `match-preview.mp4` (real cricket footage). Four frames were taken from it with ffmpeg, cropped to remove its corner logos and upscaled to 1920×1080. They are in `assets/footage/` and are used only as backgrounds.

## 3. How the designs map onto what exists

| Graphic | Closest thing today | Data source |
|---|---|---|
| G01 Live Score Bug | the score bug in `cricket-overlay.html` | `liveCricketScore` |
| G02 Last Six Balls | `thisover-row` | `liveCricketScore` (last balls) |
| G03 / G04 Spotlights | player / bowler stat cards | `liveCricketScore` + ball log |
| G05 Partnership | — | ball log |
| G06 Wicket | `event-stage` W | `cricketEvent` + dismissal fields |
| G07 Milestone | — | batter runs |
| G08 End of Over | over-summary card | `cricketOverSummary` |
| G09 Fall of Wickets | innings summary | ball log |
| G10 Innings Break | `break-seg` / innings summary | innings totals |
| G11 Toss | bcg Toss | `cricketGraphic` mode `toss` |
| G12 Playing XI | bcg Playing XI | `isXI`, `captainId`, `wkId` |
| G13 Match Result | `result-seg` / match summary | result + "star" |
| G14 Wagon Wheel | scorecard Insights wagon wheel | `shot { zone, depth, x, y }` |
| G15 Pitch Map | — | **needs new data** |

## 4. Proposed integration — LOCKED until you approve

This is a proposal only. None of it has been started.

### 1. Keep the current overlay untouched

Approved graphics would go into a new, separate overlay page, for example `cricket-overlay-v2.html?room=<matchId>`. You would add it as an extra vMix Browser Input, layered above or instead of the current one, when you choose.

Your existing overlay, its URL and your vMix inputs stay exactly as they are. Only if you explicitly ask would a graphic replace its counterpart inside `cricket-overlay.html`.

### 2. No scoring changes

The new page listens to the events that already exist: `liveCricketScore`, `cricketEvent`, `cricketOverSummary` and `cricketGraphicState`. New lower-thirds would use the existing `cricketGraphic` command path with new mode names. The scoring engine and the database stay unchanged.

### 3. Controls

- The Graphics Control Center becomes a new card in `cricket-panel.html`, following the one-toggle pattern already used by the Broadcast Graphics card.
- The phone remote gets the matching tiles in `cricket-remote*`.
- **Cricket Panel 3 (Stream Engine) is not changed** unless you ask for it separately.

### 4. Only approved designs

Each graphic is integrated only after you approve it by name. Unapproved ones stay here in the preview folder.

### 5. Things that would need your separate go-ahead

These are production changes:

- a player-photo field and upload
- a "tap where it pitched" input for G15

### 6. Testing (Phase 12)

- Playwright tests driving each graphic from a recorded match.
- Checks in vMix at 1920×1080 with a transparent background.
- A frame-time check: compositor-only animations, no layout work per frame.
- The existing suites must stay as they are today.

## 5. Known pre-existing test results (unchanged `main`, for reference)

These suites already had failures before this work:

| Suite | Before this work |
|---|---|
| match-lock | 3 failures |
| upcoming-match | 7 failures |
| create-tournament | 2 failures |
| scorecard-perf | 1 failure (6.6 layouts against a limit of 6) |
| remote-control | flaky Panel 3 set |
| broadcast-graphics | Playing XI timing flake |
| hero-layout | cannot start: its chromium path is hard-coded |
