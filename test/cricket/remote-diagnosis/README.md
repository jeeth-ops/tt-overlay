# Phone remote — diagnosis scripts

These scripts check how the phone remote behaves in a real browser.
- They run the real server, the real laptop panel (`cricket-panel3`) and the real phone page (`cricket-remote.html`) in Chromium.
- The two are paired by the laptop's own QR link.
- A TCP proxy sits between each browser and the server. It fails the way phone networks fail.

They are diagnosis tools, not pass/fail tests. Each prints what happened, with timings. The findings and the plan built on them are in [`PHONE-REMOTE-REDESIGN-PLAN.md`](../../../PHONE-REMOTE-REDESIGN-PLAN.md).

| Script | What it does |
|---|---|
| `remote-rig.js` | Shared setup. Boots the server, opens panel3, pairs a phone (Pixel 7 by default). With `proxy: true`, both browsers go through `netproxy.js`. |
| `netproxy.js` | Network faults on demand. `switchNet()` = Wi-Fi ↔ data / screen lock: open connections go silent forever. `drop(ms)` = a tunnel / weak signal: nothing moves, then everything is delivered. `kill()` = hard reset. `delay(ms)` = extra latency. |
| `diag-ww.js` | The last ball of an over (a FOUR) is pressed on the phone. Records what the laptop and the phone show first. |
| `diag-s17.js [C1,C2,…]` | The section-17 over-end cases: last ball with or without a wheel, four, six, wicket, wide or no-ball after the 5th ball, wheel skipped, network drop and page refresh during the over end. |
| `diag-net.js [S1,…]` | Timings and press outcomes. S1/S1b: latency. S2/S3: network switch. S4/S5: 12 s drop. S7: airplane mode. S6: the laptop switches network. |
| `diag-bg.js` | The laptop panel in a real background tab: plain Chrome, no automation attached while measuring. `LONG=6` waits 6 minutes so Chrome's heavier throttling applies. Needs a display: `xvfb-run -a` plus a window manager. |
| `diag-two.js` | Two phones on one match: double tap, both pressing at once, phone and laptop at once, offline press against a laptop press, undo from another phone. |

To run one, use the command below. Playwright is resolved from the repo or the global install.

```bash
node test/cricket/remote-diagnosis/diag-s17.js C1,C5,C6
```
