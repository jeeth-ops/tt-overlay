# AllSportsLive — cricket broadcast graphics · design preview

**PREVIEW ONLY.** This folder holds proposed designs for 15 cricket broadcast
graphics, for your review and approval. It is isolated from the live product:

- No production file imports it.
- It does not touch the overlay, the panels (including Panel 3, the Stream Engine), the server, the database or vMix.
- All figures are demo data about fictional teams.

Nothing here is merged, integrated or deployed until you explicitly say
**MERGE IT**, **MERGE GRAPHIC nn** or **MERGE ALL APPROVED GRAPHICS**.

## Look at it

1. **One file, opens anywhere:** `gallery/AllSportsLive-graphics-gallery.html`.
   Everything is embedded: the screenshots, the live animated prototypes, the transparent view and the control centres.
2. **Full-resolution screenshots:** `renders/`.
   - each graphic at 1920 × 1080: `renders/G01_…png`
   - the transparent PNG that vMix would key: `renders/alpha/`
   - the control-centre designs: `renders/controls/`
3. **Contact sheet:** `renders/contact-sheet_v1.jpg`.
4. **With a local server:** run the command below, then open the address it prints. This gallery runs the prototypes from source.

   ```
   node allsportslive-graphics-preview/tools/serve.js
   ```

## What is in it

| # | Graphic | Designs | Status |
|---|---|---|---|
| G01 | Live Score Bug | A & B · compact & expanded | Ready for review |
| G02 | Last Six Balls | on air + indicator key (A & B pips) | Ready for review |
| G03 | Batter Spotlight | A & B | Ready (photo placeholder) |
| G04 | Bowler Spotlight | A & B | Ready (photo placeholder) |
| G05 | Partnership | single | Ready (photo placeholders) |
| G06 | Wicket | A & B | Ready (photo placeholder) |
| G07 | Milestone | 50 · 100 · 150 | Ready (100 and 150 use example figures) |
| G08 | End of Over Summary | A & B | Ready for review |
| G09 | Fall of Wickets | single | Ready for review |
| G10 | Innings Break | single, full screen | Ready for review |
| G11 | Toss | single, full screen | Ready for review |
| G12 | Playing XI | single, full screen | Ready (initials for photos) |
| G13 | Match Result | single, full screen | Ready (photo placeholder) |
| G14 | Wagon Wheel | single, full screen | Ready — uses the shot data recorded today |
| G15 | Pitch Map | single, full screen, **illustrative** | **Needs a data decision**: where the ball pitched is not recorded today |
| CC1 | Laptop Graphics Control Center | dark & light | Ready for review |
| CC2 | Phone Remote · Graphics | dark & light | Ready for review |

### The two concepts

- **Version A — Premium international:** night-blue glass, angled cuts, team-colour light, Barlow Condensed.
- **Version B — Modern minimal:** white cards, soft depth, Manrope.

Graphics with a single design use the Version A identity.

### Honest placeholders

- **Team crests** are generic shields: the project has no cricket team logos. Live, each team's uploaded logo is used.
- **Player photos** are tagged silhouettes: the panel stores no player photos.
- **Pitch-map dots** are sample positions.

## Folder

```
stage.html            one graphic on the 1920×1080 canvas (?g=ID&still=1&alpha=1&tag=0)
src/                  design system and graphics
  fonts.css, base.css, concept-a.css, concept-b.css
  demo-data.js        fictional teams, players and a consistent match
  parts.js            crests, photos, ball indicators (placeholders)
  graphics.js         the 25 designs
control/              laptop and phone control-centre designs
gallery/              the gallery (index.html, gallery.js / .css, the standalone file, the contact sheet)
renders/              screenshots, transparent PNGs, controls, manifest
assets/               OFL fonts, the AllSportsLive logo, footage frames
tools/                render.js, build_standalone.py, serve.js
ARCHITECTURE.md       Phase 1 report: how it works today, and the locked integration plan
```

**File names:** `G{nn}_{graphic}_{version}_{variant}_{v}.png`, for example `G01_live-score-bug_A_compact_v1.png`. After a change the new render is saved as `_v2` and `_v1` is kept, so the two can be compared.

## Re-render after a change

```
NODE_PATH=$(npm root -g) node allsportslive-graphics-preview/tools/render.js      # every graphic + controls + contact sheet
NODE_PATH=$(npm root -g) node allsportslive-graphics-preview/tools/render.js G06  # just one graphic
python3 allsportslive-graphics-preview/tools/build_standalone.py                  # rebuild the one-file gallery
```

## Approval rules (yours, kept here so they travel with the designs)

1. No approval means no merge. Silence is not approval. Asking for changes is not approval.
2. Approving one graphic does not approve the others, and approving the design system does not approve every graphic.
3. Only the designs you approve by name are integrated. The rest stay in this preview.
4. Integration starts only on **MERGE IT**, **MERGE GRAPHIC nn** or **MERGE ALL APPROVED GRAPHICS**.

This folder sits on the development branch only. It must not reach `main`, because the server serves the repository root.
