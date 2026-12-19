# ⚽ Football Broadcast Graphics — kaise chalayein

Football match ke liye live graphics: match introduction (match se pehle dono
teams, competition, venue, date aur kick-off), scoreboard (bada board → corner
scorebug), team line-up (har player ka apna video), tactical formation, corner
kick, free kick, handball aur penalty. Ye ek **alag system** hai. Purana football
scoreboard (`football-panel.html` / `football-overlay.html`), cricket aur
volleyball isse chhue nahi gaye.

| Kya | Link |
|---|---|
| Control panel | `https://allsportslivestreams.com/football-graphics` (football overlay picker me "Football Broadcast Graphics" card se bhi) |
| vMix / OBS overlay | `https://allsportslivestreams.com/football-graphics-overlay?match=<id>&key=<key>`. Asli link panel ke **Setup** tab me milta hai. |
| Studio monitor (multiview) | Wahi link + `&monitor=1`. Ye ON AIR me kabhi count nahi hota. |

Panel Google sign-in se khulta hai. Har team, player aur match sirf usi account
ka hai jisne banaya. Overlay link me match ki **key** hai, isliye link private
rakhein.

## 1. Pehli baar setup

1. **New team**: naam, short name (3–4 letters, jaise `RIV`), logo aur colour.
   - Logo: PNG, JPEG, WebP ya SVG. Logo ke aas-paas ki khaali (transparent ya
     safed) jagah apne aap hat jaati hai, aur har logo apne box me ek jaisa
     bada dikhta hai — na khinchta hai, na katta hai. Flag ka colour kinare tak
     ho to wo flag ka hissa hai, wo nahi katta.
   - **Logo background**: White (default), Colour (apna rang), **Outline**
     (koi box nahi — logo apne shape me, chaaron taraf ek patli white line,
     sticker jaisa) ya None (koi box nahi, logo seedha board par).
   - See-through PNG upload karte hi look apne aap chun liya jaata hai:
     **Outline** — lekin jis logo ka kinara zyada safed ho (jaise white
     lettering) use **None**, kyunki white line usme mil jaati. Baad me kabhi
     bhi badal sakte ho.
   - **Remove background**: logo agar apne hi plain ya shaded background par
     hai (screenshot, poster se kata logo — background kinaron tak), to upload
     par panel poochta hai *Remove the logo's background?* — **Remove
     background** dabao to sirf logo bachta hai (see-through PNG). Pehle se
     saved logo ke liye bhi logo ke paas **Remove background** button hai.
     Background sirf kinaron se andar ki taraf hat'ta hai, isliye logo ke
     andar ka wahi rang bacha rehta hai. Flag ya tile (jiska design hi kinaron
     tak hai) ko nahi chhuta. Original chahiye to file dobara upload karo.
   - **Team colour**: *Automatic* = logo se nikla rang (transparent, safed aur
     grey hisse chhod ke). Palette ke kisi rang par click karo ya colour well se
     chuno = *Manual*, jo tab tak rehta hai jab tak **Reset to automatic** na
     dabao. Purani teams ka colour wahi rehta hai (Manual).
   - Score box ke digits apne aap safed ya kaale hote hain, jo us rang par
     zyada saaf padhe (WCAG contrast).
2. Team kholo → **Add players**. Har line me number, naam aur position.
   Ek number team me ek hi player ka ho sakta hai.
3. **New match**: home aur away team, competition ka naam, halves (45 / 40 / 35 …).
4. **Setup** tab → **Competition emblem**: **NFL (default)** / **Uploaded** /
   **None**. Default NFL ka emblem hai (built-in, `assets/football/nfl/`), jo
   match intro me apni film jaisa khud banta hai. **Upload** se apna emblem
   lagao (wahi dikhne lagta hai); **Remove upload** se wapas NFL. **None**: intro
   me koi emblem nahi (centre line poori chalti hai); scoreboard ke beech me
   chhota AllSportsLive mark rehta hai. Emblem scoreboard ke beech me aur
   match introduction me dono crests ke beech centre line par aata hai.
   Chauda emblem ko chauda box milta hai, kabhi katta nahi. Uploaded emblem ka
   **Emblem background**: White / Colour / Outline / None, aur
   **Remove background** — team logo jaisa hi. Bina box wala (None / Outline)
   emblem scoreboard par board ke rang ki plate par accent ring ke andar
   baithta hai, aur box ke kinaron se thoda andar rehta hai (score boxes ko
   nahi chhuta).
5. **Team line-up** tab: formation chuno (4-3-3, 4-4-2, 4-2-3-1, 3-5-2, 3-4-3 …
   kul 14), starting XI, substitutes aur captain.
6. vMix: *Add Input → Web Browser*, 1920 × 1080, Setup wala link.
   OBS: *Browser Source*, 1920 × 1080. Background transparent rehta hai.

## 2. Player videos (sabse zaroori)

- **Player videos** tab → player ki line me **Upload video**.
  MP4 (H.264), WebM ya MOV (H.264), 250 MB tak.
- Video **player ki ID** se juda hai, naam se nahi. Naam ya number badlo, video
  wahi rahega. **Replace video** sirf usi player ka video badalta hai.
  **Remove video** ke baad dobara upload kar sakte ho.
- iPhone ka "High Efficiency" (HEVC) video vMix/OBS me nahi chalta. Server
  use mana karke batata hai: phone me *Settings → Camera → Formats → Most
  Compatible* chuno, ya H.264 MP4 me export karo.
- Video file server par file ki tarah rakhi jaati hai (R2 set ho to Cloudflare
  R2 par), database me Base64 nahi.
- Jiska video nahi hai uski photo dikhti hai. Photo bhi na ho to number wala
  designed card dikhta hai. Koi random/stock video kabhi nahi lagta.

## 3. Har section ke buttons

Har graphic section me ye buttons hain:

- **Preview**: sirf panel ke Preview monitor me dikhata hai.
- **Take live**: programme par bhejta hai. On air hone ke baad isi button par
  **Update live** likha aata hai, aur badlaav usi graphic me ho jaata hai.
- **Hide**: graphic hatata hai.
- **Replay**: entrance dobara chalata hai.
- **Clear**: form khaali karta hai; on air kuch nahi badalta.
- **On screen**: graphic kitne second rahe, ya *Hold* (Hide dabane tak).

**● ON AIR** tabhi jalta hai jab vMix/OBS ka overlay khud bata de ki graphic
dikh raha hai. Koi output connected na ho to panel warning deta hai. Monitor
link kabhi count nahi hota. Upar **Clear all graphics** sab kuch hata deta hai.

**Match intro** (match se pehle)
- Dono teams ke logo, naam aur colour team se aate hain (**Edit** se badlo).
- Details: competition, venue, date, kick-off time, description (jaise
  `Matchday 17`). **Save details** — on air ho to bhi turant graphic me.
- Layout: upar dono teams ki colour plates (naam) jo beech me **VS** par
  milti hain; neeche `LIVE FROM <venue>` aur description; left home crest,
  right away crest, dono ke peeche unka bada faded logo; beech me competition
  emblem aur naam; sabse neeche date · KICK-OFF time ki patti. Date/time na ho
  to us patti me competition ka naam aata hai. Lamba naam pehle do line me
  jaata hai, phir chhota hota hai — kabhi kata nahi.
- **Entrance**: Quick / Standard / Slow (panel centre se khulta hai → naam ki
  plates → VS → naam → crests → venue → neeche ki patti → ek halki chamak, ek
  ke baad ek). Saath hi beech me emblem aata hai. Default NFL emblem apni film
  jaisa banta hai: ball left se roll hoke rukta hai, dots nikalte hain, do ring
  bahar jaati hain, chaand-suraj red patches par aate hain, NFL ke letters pehle
  outline me bante hain phir bhar jaate hain, aur neeche NEPAL FOOTBALL LEAGUE
  nikalta hai. Jaate waqt NFL isi ka ulta karta hai, baaki intro ke saath hi
  (baad me nahi). Intro ke saare colours sirf dono teams ke colours aur unka blend
  hain (koi fixed accent nahi). **Exit** ulta: patti, crests, naam, VS, plates, panel
  beech me band, aakhir me emblem.
- **When it ends**: Nothing / Large scoreboard / Corner scorebug — intro jaate
  hi wo scoreboard aa jaata hai.
- **On screen**: kitni der rahe, ya Hold. Preview / Take live / Hide / Replay.
- Intro **kabhi score ya clock nahi badalta**.

**Scoreboard**
- **Start clock** / **Pause clock** / **Resume clock**.
- Period: 1st half, Half-time, 2nd half (45:00 par ruk ke whistle ka wait), extra
  time, penalties, Full time.
- Clock set karo (jaise `91:30`), ±1:00 / ±0:10 adjust, aur fourth official ka
  added time (+1 … +30).
- **Show large scoreboard**: neeche bada board.
- **Shrink to corner**: wahi board corner me chala jaata hai (dusra board nahi
  banta) aur live update hota rehta hai. Corner scorebug me clock ke neeche
  period (1ST HALF, 2ND HALF …) dikhta hai.
- Goal par score number upar roll hota hai, correction (−1) par neeche. Box ka
  size fix hai (9 → 10 par bhi), do number kabhi ek ke upar nahi aate. Reload ya
  reconnect par roll nahi hota.
- **Hide scoreboard**, **Replay animation**.
- Score ke liye har team ke `+` / `−` buttons.

**Team line-up**
- Team, Starting XI / Substitutes, aur Player introduction / Tactical formation chuno.
- Player par click karo → **Preview** ya **Take live**. Uska video apne aap
  chalta hai (muted; Sound sirf operator on kare to).
- **‹ Previous** / **Next ›**, video ke liye **▶ Play / ❚❚ Pause / ↺ Replay**.
- **Auto-advance** (3–60 s): server khud agle player par jaata hai aur aakhri
  player par ruk jaata hai.
- Quick buttons: **Show starting XI**, **Show substitutes**, **Show tactical
  formation**, **Hide line-up graphic**.

**Formation**: pitch par player ko drag karke apni jagah rakho →
**Save formation**. Phir **Take live**.

**Corner kick**: team, taker, left/right corner, target (near post / far post /
…, optional), target player (optional), time (**Now** button), ball path
(optional). Pitch par players operator khud rakhta hai; system koi position
apne aap nahi banata.

**Free kick**: team, taker, direct/indirect, left/centre/right (ya pitch par ball
rakho), distance (optional), wall 0–7, target, ball path.

**Handball**: team, player, time, aur **referee ka decision** (direct free kick
ya penalty kick), card (yellow/red, optional), VAR (optional). System khud
kabhi decide nahi karta ki handball hua ya nahi.

**Penalty**: attacking team, taker, doosri team ka goalkeeper, time. Outcome
(Goal / Saved / Missed / Post / Bar) sirf tab dikhta hai jab operator chune.
**Outcome dabane se score nahi badalta.** Goal ka score scoreboard ke `+` se hi
badlo.

## 4. Kya apne aap sambhalta hai

- Ek time par ek hi graphic. Naya graphic aaye to purana pehle exit karta hai.
  Line-up aur set piece ke time bada board side ho jaata hai, corner scorebug
  rehta hai.
- Panel reload, internet blip, overlay reload ya server restart ke baad bhi jo
  on air tha wahi dikhta hai, aur ek hi baar.
- Do match kabhi mix nahi hote. Har match ka apna link aur key hai.
- *Reduce motion* wale system par animations chhoti ho jaati hain.

## 5. Match clock kaise chalta hai

- Clock ka asli hisaab **server** rakhta hai: period, chal raha hai ya ruka,
  kitne ms par, kab se. Panel, preview aur vMix teeno usi se time banate hain.
- Har screen server ka time **round trip** se naapti hai (sawaal gaya, jawab
  aaya — beech ka time), sabse tez round trip jeetta hai, aur wo time
  computer ki **monotonic** ghadi (`performance.now`) par chalta hai. Isliye:
  - PC ki ghadi galat ho ya koi use badal de, match clock nahi hilta.
  - Clock ginti nahi karta (`+1` nahi, frames nahi, `setInterval` nahi). Har
    baar `server ka time − start` se banta hai. Page slow ho to ek second
    thoda der se dikh sakta hai, par **galat kabhi nahi**, aur aage-peeche
    drift nahi hota.
  - Network ruk jaaye, tab background me ho, reload ho ya reconnect — wapas
    aate hi sahi second.
- Har 30 s ek naya round trip; PC so jaaye ya ghadi badle to turant naye.

## 6. vMix settings (smooth 60 FPS ke liye)

1. *Add Input → Web Browser*, size **1920 × 1080**, Setup wala **overlay link**
   (monitor link nahi). Ek overlay link ke liye ek hi browser input.
2. **Settings → Display → Master Frame Rate**: **59.94p** ya **50p** (apne
   output ke hisaab se). vMix browser input ko isi rate par draw karta hai:
   25p / 29.97p par animation aadhi smooth dikhegi — wo graphic ki nahi, vMix
   ke frame rate ki limit hai. Recording / streaming output bhi isi rate par
   rakho.
3. Panel ya monitor link ko vMix input mat banao, aur jo Web Browser inputs
   kaam ke nahi unhe band karo — har browser input CPU leta hai.
4. vMix ka browser kai systems par graphics card ke bina (CPU se) draw karta
   hai. Ye graphics sirf layers ko move aur fade karte hain (transform /
   opacity), jo CPU par bhi halka hai; limit wo CPU hai jo baaki inputs ke
   saath share hota hai.
5. **Setup → vMix check → Measure for 15 s** (graphic animate karte waqt
   dabao): har programme output (vMix ke andar wala browser) apne asli numbers
   panel ko bhejta hai — frames a second, sabse slow second, frame time, vMix
   kis rate par draw karta hai, Chrome version, CPU drawing, clock kitna sahi
   hai — aur kya badalna hai wo tips. Browser preview ke FPS pe bharosa mat
   karo; ye wala number vMix ka hai.
6. Player videos **720p (1280 × 720), H.264, 25/30 fps** kaafi hain — graphic
   me video ~810 px chauda dikhta hai, 1080p ya 4K sirf CPU khata hai. Sabse
   bhaari pal: line-up me player badalna (do video ek saath fade hote hain)
   aur formation view ka aana; kamzor / busy CPU par yahi pehle atakte hain.

Ye overlay Chrome 86, 115 aur 158 me test hua hai (vMix 26 ka browser
Chromium 103 hai).

## 7. Check kaise karein

```
node test/football/graphics.test.js
node test/football/server.test.js
node test/football/storage.test.js
NODE_PATH=$(npm root -g) node test/football/ui.test.js
NODE_PATH=$(npm root -g) node test/football/clock.test.js
```

`clock.test.js` clock ko asli browser me har mushkil me chala ke dekhta hai
(tab atak jaaye, PC ki ghadi aage-peeche ho, net chala jaaye, refresh, bahut
slow drawing) aur har second ka time milata hai. `FG_CLOCK_MIN=15` lagao to
15 minute tak teen screen (panel, preview, overlay) saath chala ke milata hai.

Details `test/football/README.md` me hain. Live match se pehle ek test match
banao, vMix me overlay daal ke har graphic ek baar chala ke dekho.
