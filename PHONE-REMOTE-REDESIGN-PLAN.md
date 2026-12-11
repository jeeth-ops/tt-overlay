# Phone scoring remote — diagnosis and redesign plan

Status: **built and tested on branch `claude/eager-galileo-yvwase`, waiting for approval** (phase 5 and 6 results in section 6). Nothing in production has changed.

The phone stays a remote for the laptop panel: every press is still done by the laptop's own buttons and scoring code. Nothing here changes how a ball is scored, the ball log, player or match ids, permissions, tournament privacy, overlays, Panel3 / Stream Engine, vMix or highlights.

## 1. How it was diagnosed

Every result below was measured in Chromium against the real system:
- the real server;
- the real laptop panel (`cricket-panel3`);
- the real phone page (`cricket-remote.html`), paired by the laptop's own QR link.

A TCP proxy between each browser and the server produced real phone-network faults:
- **Network switch:** the open connection goes silent with no close. This is Wi-Fi ↔ mobile data or a screen lock.
- **Drop:** nothing moves for N s, then everything is delivered. This is a tunnel or a weak signal.
- **Airplane mode.**

The laptop's background-tab test used a plain Chrome window, because Playwright keeps every page "visible".

The scripts are in `test/cricket/remote-diagnosis/` and can be re-run.

## 2. What was measured

### Speed

| Case | Result |
|---|---|
| Press → saved on the laptop, good line | **75–176 ms** (laptop work 10–17 ms) |
| Same, 500 ms round-trip line (4G-like) | 0.6–1.05 s |
| Laptop panel in a background tab (another tab in front) | 78–109 ms, unchanged |
| Same after **6 minutes** in the background (Chrome's heaviest throttling) | 96–109 ms, unchanged |

The laptop being in the background is **not** a cause of delay.

### Connection faults

| Case | What happened |
|---|---|
| S2 · phone switches network, then presses **1** | Reached the laptop after **25.5 s**. For 24 s the phone said "Syncing 1", not "Reconnecting". |
| S3 · phone switches network, then presses **Wide** | Lost: "No answer from the laptop" after 10 s, and the phone was back only at **30 s**. |
| S4 · 12 s drop, **Wide** pressed | The phone said "No answer — check before pressing again" (twice). The wide **did** reach the laptop at about 12 s and its popup opened. A press was reported as failed when it had worked, so a second press would double it. |
| S5 · 12 s drop, run **2** pressed | Arrived once at 11.8 s. The retry reused the same press id, so there was no duplicate. ✓ |
| S7 · airplane mode 8 s: 1, 2, Wide pressed | 1 and 2 were saved on the phone (survive refresh) and arrived once, in order, 4.5 s after the line came back. Wide was refused while offline. ✓ |
| S6 · **laptop** switches network, phone presses 1 | Arrived after **28.6 s**. The phone showed "Syncing 1" for 23 s; "Laptop offline" appeared only briefly. |

Root cause: nothing notices a dead connection until socket.io's own timeout, which is `pingInterval` 10 s + `pingTimeout` 20 s, about 30 s.
- The phone already pings every 5 s, but a missed ping only counts. It never forces a reconnect.
- The laptop side has no check of its own.
- A non-run press gives up after 10 s and is reported as failed, even when the laptop did it.

### Two phones, taps, undo

| Case | What happened |
|---|---|
| D1 · accidental double tap on **1** (60 ms apart) | **2 balls scored** |
| D2 · two phones press 1 at the same moment | 1 ball scored; the other phone got a clear "The score changed on the laptop… score anyway?" ✓ |
| D3 / D4 · 4 + WICKET, or Wide + Wide at once | Only one is taken; the other phone is told "Finish … first". Both phones then show the same popup and either can answer it. |
| D5b · phone offline presses 3, laptop scores 0 meanwhile | Conflict dialog, nothing replayed blindly ✓ |
| D6 · phone 2 presses **Undo** 40 ms after phone 1 scored | Phone 1's ball was undone. **Undo is one tap, with no confirmation.** |

### Over end: last ball, wagon wheel, next bowler (section 17)

| Case | Phone order | Correct? |
|---|---|---|
| C1 6th ball = 2 | Over Complete (bowler) → wheel | ✗ order |
| C2 6th ball = dot | Over Complete | ✓ |
| C3 6th ball = FOUR | bowler → wheel | ✗ order |
| C4 6th ball = SIX | bowler → wheel | ✗ order |
| C5 6th ball = WICKET | Wicket details → New batsman → bowler | ✓ |
| C6 Wide after the 5th ball | Wide runs only, **no** bowler; bowler after the real 6th ball | ✓ (then ✗ order) |
| C7 No-ball after the 5th ball | same as C6 | ✓ (then ✗ order) |
| C8 wheel skipped | bowler → wheel → Skip; no shot saved | ✗ order |
| C9 wheel corrected | not possible anywhere (laptop or phone): a shot is final once picked | ✗ missing |
| C10 network drop during over end | same screen back after reconnect | ✓ (then ✗ order) |
| C11 page refresh during over end | same screen back after refresh | ✓ (then ✗ order) |

In every case the shot was saved on the correct ball and striker, for example `0.6 · Arav (a1)` and `1.6 · Bhavin (a2)`. The linking works; only the order is wrong.

Root cause:
1. At the end of an over the laptop opens the bowler popup straight away and the wheel a moment later. Both stay open.
2. The laptop shows the wheel on top (z-index 10050 vs 100), so the laptop's own order is already wheel → bowler.
3. The phone is sent "the last open popup in page order". In both panels the bowler popup comes after the wheel in page order, so the phone shows the bowler first.

## 3. Proposed architecture — three independent modules

### A. Connection module (phone + laptop side + server)

1. **Fast dead-line check.**
   - The phone sends a heartbeat every 2 s with a 2 s timeout.
   - After **2 misses** it drops the connection and reconnects (backoff 0.5 → 5 s with jitter).
   - It also probes at once on `online`, on `visibilitychange` back to visible, and on a network-type change.
   - Target: back within **~5 s** instead of 25–30 s.
2. **The laptop side does the same.**
   - It sends a heartbeat to the server every 3 s.
   - The server marks a silent laptop "not answering" after ~8 s, so phones say so within seconds.
   - The laptop reconnects itself after missed acks. Its overlays then recover faster too, because it is the same connection. This needs a staging check before live.
3. **A press is never reported "failed" unless the laptop said so.**
   - States: saved → sending → **confirmed** · **not done** (laptop's reason) · **unknown, checking**.
   - After reconnecting, the phone asks the laptop about that press id with a query that changes nothing. The answer settles it: "Wide was scored ✓" or "Wide was NOT scored — press again".
   - The ids already exist and stay: matchId, pairing session, press id (uuid), ball count + last delivery id as the state version.
   - New: a stable per-phone **deviceId** and a per-phone **sequence number**.
4. **Runs saved offline:** as today, durable and in order, with the existing conflict question. That part tested correct.
5. **Double-tap guard:**
   - the same key within 700 ms is ignored and shown on screen ("tap again to score it");
   - the time window is owner-configurable.
6. **Undo protection:**
   - a confirm sheet names the exact ball, for example "2 · Lalit to Arav · 12.4".
   - A stronger warning appears if that ball came from another phone or the laptop.
   - The existing "score changed" check stays.
7. **Main scorer (operator lock):**
   - one phone per match is the main scorer; other phones are view-only;
   - the laptop or the owner can switch it;
   - the laptop side enforces it, using the deviceId the server adds to each press.

### B. Over-end sequencer (section 17), on the laptop side

- **Order:** a completed delivery runs a fixed sequence, and every step is read from the laptop's own state (the open popups, the wheel's ball id, the ball log):

  `Wicket details → New batter → Shot (if the wheel applies) → Next bowler → next over`

- **What the phone receives:** the current step together with the ball id, striker id and over.ball. The phone shows exactly that step.
- **Refresh, reconnect, duplicates:**
  - a refresh or reconnect re-reads the same step from the laptop;
  - a duplicate or late answer is refused by press id and ball id (both checks already exist).
- **Wides and no-balls** that do not end the over never start it. This already tested correct.
- **Shot correction:** the wheel allows a re-pick for that ball until the next ball. It uses the panel's existing `setBallShot`, which already replaces the shot for that ball id. This is a small change in both panels (main panel and Panel3). It does not touch run, wicket or over calculations.
- **Laptop look:** it keeps its current order (wheel on top, then the bowler). Only the phone changes, to follow it.

### C. UI module (the new phone screens)

- **Separate page during testing:** a new page at a separate address, for example `/cricket-remote-next`.
  - It uses the same pairing and the same messages.
  - The current `cricket-remote.html` stays exactly as it is until approval.
- **Design:** see the prototype canvas.
  - Dark first, plus light and auto.
  - Inter with tabular figures.
  - Glass-style cards.
  - Keys at least 52 px (runs 68 px).
  - Pending (dashed amber) / confirmed / failed states.
  - Over-end stepper, landscape layout, and a settings screen with connection health.
- **Speed:** no `backdrop-filter` on anything that scrolls or animates, to keep low-end Android fast. The glass look comes from layered translucent fills and highlights.
- **Owner-level remote settings** (offline runs, diagnostics for scorers, heartbeat, haptic and theme defaults, sync errors):
  - They are stored on the server and changed only through the existing owner-only admin routes (`requireOwner`).
  - The phone pairs by QR without a Google sign-in, so the owner controls live on the owner admin page and the laptop panel. They show on a phone only if that phone is signed in as the owner.
  - Gmail access rules and tournament privacy are not touched.
- **Per-phone disconnect:** each pairing gets a device id; the laptop can revoke one phone without ending the others. "Disconnect all phones" stays.

## 4. Testing plan (phase 6)

- **Automated:** the 17 listed scenarios and the 11 over-end cases become automated Chromium tests on top of the scripts in `test/cricket/remote-diagnosis/`, plus the existing remote tests. The 12 existing failures in `remote-control-test.js` were already failing on main; they are mostly checks that no longer match the current UI and will be brought up to date.
- **Staging:** then a full staging match on the deployed site before any live use.

## 5. Not done without approval

Nothing above is merged into production until it is explicitly approved.

## 6. Phase 5 and 6 — what was built, and the test results

### What was built (on the branch only)

| Part | File | What it does |
|---|---|---|
| Laptop side (both panels load it) | `cricket-remote-host.js` | over-end order and its steps; Change shot; main scorer; who scored each ball; "was this press done?"; checks its own line and reconnects |
| Server | `cricket-remote.js` | asks each laptop "are you there?" every 3 s; tells phones "laptop not answering"; passes "was it done?" questions on; device id on every press; disconnect one phone |
| New phone page | `cricket-remote-next.html` at `/cricket-remote-next` | the redesign. It is generated from the current page by `test/cricket/remote-diagnosis/build-next-page.py`, so every existing flow, popup and picker is kept. |

How to try it:
- In the laptop's phone-remote window, tick **"New phone design (test)"**. The QR then opens the new page.
- Untick it and the QR opens the current page again.

Not changed:
- `cricket-remote.html` (the current phone page), `cricket-panel.html` and `cricket-panel3.html`;
- the scoring code, the ball log, ids, permissions, tournaments, overlays, vMix, highlights.

The phone still only presses the laptop's own buttons.

### Results (real Chromium, real server, both laptop panels, faults made by the network proxy)

| Suite | Panel3 | Main panel |
|---|---|---|
| `remote-next-test.js` — the new page: pairing, double tap, press states, lost answer, never-arrived press, network switch, laptop not answering, undo, main scorer, over end, Change shot, refresh | 43 / 43 | 43 / 43 |
| `remote-overend-test.js` — the 11 section-17 cases, current phone page | 41 / 41 | 41 / 41 |
| same, `NEXT=1` — the 11 cases on the new page | 41 / 41 | 41 / 41 |
| `remote-link-test.js` — connection module, main scorer, disconnect one phone, current page still works | 40 / 40 | 40 / 40 |
| `remote-control-test.js` (existing) | 74 pass, 12 fail, then it stops at line 471 — **the same pass/fail list as on main** | not reached (stops before it, as on main) |
| `undo-reconnect-test.js` (existing) | 25 / 25 (both panels in one run) | |
| `publish-freeze-full-match-test.js` (existing) | 46 / 46 | |
| `overlay-idle-test.js` (existing) | 23 / 23 | |
| `test/homepage-streams-server.test.js` (existing) | 22 / 22 | |

### Before and after

| Case | Before (current page, measured in section 2) | After (new page, measured) |
|---|---|---|
| S2 · phone switches network, then presses 1 | reached the laptop after **25.5 s**; "Syncing 1" meanwhile | reached it in **5.6–5.8 s**, exactly once |
| S3 / S4 · a Wide whose answer is lost on the way | "No answer" — reported as failed although the laptop did it | the phone asks the laptop and says **"done — confirmed after the line came back"** in **4.4 s** |
| a Wide that never reached the laptop | reported the same as above | **"never reached the laptop — it was NOT done. Press it again"** |
| S6 · the laptop's line goes silent | 28.6 s; the phone said "Syncing" | phones say **"Laptop not answering"** in **6–7.5 s**. The laptop drops the dead line itself and answers again in **10.6–12 s**. A saved run is then scored once. |
| D1 · double tap on 1 | **2 balls** | 1 ball; "Second “1” ignored (double tap)" |
| D6 · Undo | one tap, no question | asks first, naming the ball, bowler, striker and over, and who scored it. It warns if this phone did not score it. |
| two phones | both could score | one **main scorer**; the others watch, with a banner. Take-over is asked and announced. The laptop can switch it, and is never blocked. |
| over end, a run on the 6th ball | bowler → wheel | **shot → next bowler**, on both panels, on both pages; wides and no-balls never ask for a bowler |
| change a saved shot | impossible | **Change shot** until the next ball; the new spot replaces the old one on the same ball and striker |
| disconnect one phone | only "all phones" | one phone, from the laptop's list; the others stay |

### Not in this branch
- **Owner-level remote settings** (stored on the server, owner-only): not built.
  - No new owner-only setting or screen was added.
  - The owner rule, Gmail access and tournament privacy are untouched.
  - The phone's own settings are kept on that phone: name, haptics, double-tap guard, keep screen on, and theme.
- The double-tap window is fixed at 0.7 s. It can be switched on or off per phone, but it is not owner-configurable.
- The 12 failures in `remote-control-test.js` are unchanged. They are the same list as on main, from checks that no longer match today's phone texts. The test was not updated in this branch.

### Before any live match
- **A full staging match.** When the laptop drops a dead line it reconnects the panel's main connection too: it is the same connection. Overlays, vMix and the stream engine should be watched once on staging while the laptop changes network.
- Then use the new page for one real match with the current page as the fallback. The QR switch is per laptop.

## 7. The wagon wheel on the new page

Only `/cricket-remote-next` changes. The current page `/cricket-remote` is untouched.

### What changed
- **The ground.** The wheel is drawn as a ground: grass with mowing stripes, the rope, the 30-yard ring, the pitch with stumps, and the batter at the top.
  - OFF SIDE and LEG SIDE are written on the rim. They are mirrored for a left-hander.
  - The 30-yard ring is the line between "inner" and "deep".
- **The heading.** It shows the batter, the bowler ("off Lalit"), the over and what the ball was worth. A FOUR is blue and a SIX is purple.
  - RHB / LHB and Skip sit in the field's top corners, outside the rope.
- **Aiming.** With the finger down, the zone under it lights up and its name floats above the finger (for example "DEEP COVER · OFF SIDE · DEEP"). Sliding re-aims. Lifting saves. Lifting outside the ground saves nothing and says so.
- **FOUR and SIX.** A FOUR runs along the grass to the rope with a "4" mark. A SIX flies over the rope in a curve, with its shadow on the grass and a "6" mark.
- **Saved.** The line under the wheel turns green ("Deep cover — saved"), with a **Change** button.
  - The wheel stays up for 3.5 s. It sits above the scoring keys, never on them.
  - The next ball, another popup or another tab removes it at once.
  - Change uses the existing "change shot" command: only the last ball's shot can be changed.
- **Earlier shots.** This batter's earlier shots in these innings show faintly ("N earlier"). A switch turns them off, and the phone remembers the choice.
- **Over end.** The "Last ball …" line is hidden in the docked wheel, because the heading already names the ball.
- **Animations** (like the laptop's wheel). Only the marks on the field move; the field itself never moves or scales, so a quick tap always lands where it looks.
  - Opening: the field fades up, the zone names come in one after another, this batter's earlier shots draw out from the bat, the batter's dot pulses, and the heading's badge and runs pop in.
  - Aiming: the finger's ring and the spot's name pop in. The zone fills in softly. Sliding into another zone bumps the name and gives a light buzz (if haptics are on).
  - Saving: the finger and its name fade, the shot draws out from the bat, the ball lands with a ring spreading from it, the zone flashes once, and a FOUR's / SIX's rings and mark pop up. The "saved" tick pops in; a mistake shakes the line under the wheel.
  - The batter's hand switched: the mirrored names cross-fade.
  - A phone set to reduce motion gets none of this, only the final picture.

### What did not change
- The same 8 zones × inner / deep.
- The laptop gets the same x / y and the same delivery id, and decides the zone itself as before.
- The laptop script only adds two read-only fields to the wheel it sends the phone:
  - `ball`: who, off whom, the runs text, four or six;
  - `hist`: this batter's earlier spots.
  - The current page ignores both.

### Tests
- `test/cricket/remote-wheel-test.js`: 40 checks per panel, on both panels, in dark and light themes.
  - It covers the heading, the rim, aiming, lifting outside, saved + Change, the next ball ending the saved wheel, Skip, earlier shots, FOUR, SIX, a left-hander, and the over's last ball handing over to the bowler step.
  - `SHOTS=dir` saves screenshots of each state.
