# 🗂️ Ball-by-ball local archive

Every delivery of a cricket match is saved as its own video file **on the
scoring PC**, in the folder of the batsman who faced it. Nothing in the
archive is uploaded: the website, R2 and MongoDB keep receiving only the
highlight clips (FOUR / SIX / WICKET / the HIGHLIGHTS button), exactly as
before.

It works with both local programs:

| Panel | Local program | Recording it cuts from |
|---|---|---|
| `cricket-panel.html` | Clipper Helper (`ClipperHelper.exe`, `localhost:5005`) | the file vMix is recording |
| `cricket-panel3.html` | Stream Engine (`127.0.0.1:5006`) | its own master recording |

One switch turns it on: **Match Setup → "Record every ball on this PC"**,
right under "Wagon wheel after runs" (both panels).

- It is a choice of the PC (its browser storage). Every match on that PC is
  recorded until the switch is turned off. It is off until switched on.
- Switched on, the panel asks the local program whether it can record every
  ball and says so: recording, not running, an older version, or off in that
  program's settings.
- From then on every ball the scorer enters is archived automatically.
- Switched off, nothing more goes to the archive. Balls already saved stay on
  the PC.
- Highlights are unaffected either way.

## Where the files go

```
<archive root>/Matches/<Tournament>/<Match>_<matchId>/Ball_Recordings/
    India/
        Rohit_Sharma/
            player.json                      ← name + player ID + team
            Over_01/
                Over_01_Ball_01_Striker_Rohit_Sharma_Bowler_Shaheen_Afridi.mp4
                Over_01_Ball_06_NoBall_Striker_Rohit_Sharma_Bowler_Shaheen_Afridi.mp4
                Over_01_Ball_06_Striker_Rohit_Sharma_Bowler_Shaheen_Afridi.mp4
        Shubman_Gill/ …
    Pakistan/                                ← the other innings
        Babar_Azam/Over_01/…
    Unassigned/Over_XX/…                     ← striker unknown: kept, never dropped
    _Undone/…                                ← a delivery taken back with Undo: kept, never deleted
    _index/ball-index.jsonl                  ← the local database (one JSON line per change)
    _index/players.json                      ← player ID → folder
    Ball_Index.csv                           ← the same index, for Excel
```

- **Archive root**
  - Clipper Helper: `<vMix recording folder>\AllSportsLive`, or
    `ballArchiveFolder` in `config.json`.
  - Stream Engine: `<data folder>\StreamEngineData\AllSportsLive`, or the
    `BALL_ARCHIVE_ROOT` environment variable.
- **Tournament**: the match's tournament, or `Single_Matches`.
- **Match**: `<TeamA short> vs <TeamB short>_<matchId>`. The match ID in the
  name means two matches between the same teams never mix. The folder is
  fixed by the first delivery, so renaming a team mid-match does not split
  the match.
- **Team**: the batting team. The two innings land in two team folders.
- **Batsman**: always the striker of that delivery. The non-striker gets a
  folder (with `player.json`) as soon as they come out to bat, but never
  gets another player's delivery.
  - The folder is chosen by player ID. Two players with the same name get
    two folders (`Rahul_Sharma`, `Rahul_Sharma_222222`).
  - A player whose name is corrected keeps their folder.
- **Over**: `Over_01` is the first over (the scoring engine's over 0).

## File names

`Over_XX_Ball_XX_Striker_<Name>_Bowler_<Name>.mp4`

- **Legal ball number.** The 6th legal ball is `Ball_06`.
- **Wide / No Ball.** Named after the legal ball being attempted, and tagged
  `_Wide` / `_NoBall`. It can never take the next legal ball's name:
  - `Over_01_Ball_04_Wide_…` is a wide bowled before the 4th legal ball.
  - Two wides at the same point: the second gets `_2`.
- **Test match innings 3 and 4** get an `Inn3_` / `Inn4_` prefix.
- **Super Overs** get a `Super_Over_1_` prefix.
- **Names** are filesystem-safe on Windows, macOS and Linux:
  - Accents are dropped (`José` → `Jose`) and quotes removed
    (`O'Brien` → `OBrien`).
  - Other scripts stay readable.
  - Reserved Windows names are avoided.
  - Names are at most 60 characters.
- **Never overwritten.** A name that is already taken gets `_2`, `_3` …

Every file is the same window as a highlight clip: 15 s before the ball
was entered and 3 s after it (Stream Engine: 15 + 5). A wicket's moment is
the **WICKET press**, not the later dismissal screens.

## The local index (database)

The index is `_index/ball-index.jsonl`, with `Ball_Index.csv` as the same
data for Excel. There is one record per delivery, written to disk before
the panel is told the delivery was accepted.

Each record holds:

- **IDs**: delivery ID, archive/clip ID, match ID, tournament
- **Batting side**: innings, batting team ID and name
- **Players**: striker, non-striker and bowler (ID and name)
- **Position**: over, ball, delivery number in the over (wides and no-balls
  included)
- **The ball**: delivery type (Dot / Single / … / Wide / NoBall / Bye /
  LegBye / Wicket …), runs, and the wicket (type, dismissed batter ID,
  fielder)
- **The file**: local path, ball time, saved time, length in seconds, status
- **History**: every correction, and whether the delivery was undone

**Searching** (from the PC itself):

```
GET http://localhost:5005/ball-archive?matchId=<id>&strikerId=<playerId>
GET http://localhost:5005/ball-archive?matchId=<id>&over=12&ball=4
GET http://localhost:5005/ball-archive?matchId=<id>&bowler=bumrah&status=SAVED
GET http://localhost:5005/ball-archive/status          (counts, folder, disk)
```

The other filters are `playerId` (striker, non-striker, bowler or dismissed
batter), `innings`, `batsman` (a name fragment), `deliveryId` and
`includeUndone=1`. The Stream Engine answers the same requests on port
5006.

**Statuses:**

| Status | Meaning |
|---|---|
| `WAITING` | waiting for the 3 s after the ball |
| `CUTTING` | being cut |
| `CUT_RETRY` | will try again (the reason is in `error`) |
| `SAVED` | the file is saved |
| `NO_FOOTAGE` | nothing was recording at that moment; the delivery stays in the index |
| `FAILED` | could not be saved after its retries |
| `MISSING` | a saved file was later deleted or moved by hand |

## What happens when…

- **Strike rotates, a new batsman comes in, the bowler changes, or a new
  innings starts.** Every delivery carries the snapshot the panel froze
  for it (by player ID) before the ball changed anything. The cut never
  reads "whoever is at the crease now".
- **Undo.** The delivery's file moves to `_Undone/`.
  - If the ball is re-scored within 60 s, the new file's window reaches
    back to the undone ball's moment, so the actual ball is in it.
- **Website correction (owner edit of a delivery).** The saved file is
  renamed or moved to match, for example a new striker folder or
  `Bowler_<new name>`. It is never cut again.
- **The local program restarts or crashes.** Unsaved deliveries resume from
  the index, and files already on disk are not cut again.
  - Deliveries scored while the program was down wait in the panel's outbox
    and are sent, in order, when it is back. The outbox holds 1,500
    requests for up to 8 h; a capped copy survives a panel reload.
- **No internet.** Nothing changes for the archive: it is local only.
  Highlights wait and upload once, as before.
- **The same delivery sent twice.** It is one record and one file.
- **Low disk.**
  - Under 10 GB free, the panel's Clipper line shows a warning.
  - Under 2 GB, it shows **DISK ALMOST FULL** and a toast.
  - Saving goes on until the disk is really full, and nothing is ever
    deleted.
  - A disk-full error is retried every minute (for about an hour), and the
    delivery stays in the index.
  - You can change the thresholds with `BALL_ARCHIVE_LOW_DISK_GB` /
    `BALL_ARCHIVE_CRITICAL_DISK_GB`.
- **The folder cannot be written** (for example permissions, or a file in
  the way). The delivery is kept and retried, and the error shows on
  `/ball-archive/status` and as "N in progress" on the panel.

## Cost

- **Stream copy, no re-encode, by default.**
  - Each delivery is one short read of the recording. vMix's MP4 is cut
    from the fragments around the ball only, so the cost does not grow
    with the length of the match.
  - No CPU or GPU encode competes with vMix or the live stream.
  - Cuts run one at a time, at below-normal priority, in a queue of their
    own, so highlights never wait for the archive.
- **Starting keyframe.** Copy mode starts at the keyframe at or just before
  the window (vMix ≈ 1–2 s, Stream Engine 2 s GOP), so a file is about
  18–20 s.
- **Disk.** A file is the recording's bitrate × ~19 s. At 10 Mbps that is
  ≈ 23 MB per ball, so a T20 match of ~250 deliveries is ≈ 6 GB.
  - `ballArchiveMode: "encode"` (helper) or `BALL_ARCHIVE_MODE=encode`
    (engine) re-encodes like the highlights instead: smaller files, but CPU
    or GPU work.
- **The panel.** Adding a delivery to the archive is a few in-memory
  operations; scoring speed is unchanged.

## Settings

**Clipper Helper (`config.json`):**

```json
"ballArchive": true,          // false = off (highlights unaffected)
"ballArchiveFolder": "",      // blank = <vMix recording folder>\AllSportsLive
"ballArchiveMode": "copy"     // or "encode"
```

**Stream Engine** (environment variables): `BALL_ARCHIVE=off`,
`BALL_ARCHIVE_ROOT=<folder>`, `BALL_ARCHIVE_MODE=encode`.

## Installing the update

- **Clipper Helper.** Rebuild `ClipperHelper.exe` (`npm run build` in
  `clipper-helper/`).
  - `pkg` bundles `ballArchive.js` into the exe; nothing extra to copy.
  - An old exe simply does not know `/ball-archive`: the panel keeps those
    requests in its outbox (up to 8 h) and delivers them once the new exe
    runs.
- **Stream Engine.** Run it from the repository as before.
  - It loads `../clipper-helper/ballArchive.js`, so keep the
    `clipper-helper` folder next to `stream-engine`.
  - If that file is missing, the archive is off and everything else runs
    as before.

## Limits (honest)

- **The moment of a ball is when the scorer enters it**, the same rule as
  the highlight clips. The 15 s before it covers the usual delay between
  the ball and the click.
  - A ball entered much later than that (or an over scored afterwards in a
    batch) can miss the delivery itself.
  - Wickets use the WICKET press.
- **Footage must exist.** No recording at that moment (vMix not recording,
  Stream Engine recording not started) gives `NO_FOOTAGE`: the delivery is
  in the index, with no file.
- **Website corrections cover one delivery at a time.**
  - A correction that turns a legal ball into a wide or no-ball (or back)
    renames only that delivery. Later balls keep their original names; the
    index's delivery IDs still match them.
  - Balls added, inserted or removed on the website's Edit Scorecard are
    not reflected in the archive.
- **Players entered as free text** (no roster ID) are grouped by name.

## Tests

```
node test/ball-archive.test.js                 # naming, folders, index, undo, corrections, restart, failures
node test/cricket/ball-archive-e2e-test.js     # real panels + real Clipper Helper / Stream Engine + live recording
```

The end-to-end test scores a match in the real `cricket-panel.html` against
the real Clipper Helper while ffmpeg writes a live, growing recording. It
covers:

- dot, 1/2/3, 4/6, a wide and a no-ball, byes, leg-byes and an overthrow
- a bowled wicket and a run out, each with a new batsman
- over completion, a bowler change and the innings change
- a storage failure, Undo, a restart of the helper, no internet, low disk,
  a website correction and duplicates

For every file it reads the first and last frames to prove the footage is
that ball's. It also checks that the website received only the highlight
clips. Then it repeats the main cases with `cricket-panel3.html` and the
Stream Engine.
