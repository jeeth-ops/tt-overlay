# ⚽ Football Broadcast Graphics — kaise chalayein

Football match ke liye live graphics: scoreboard (bada board → corner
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

1. **New team**: naam, short name (3–4 letters, jaise `RIV`), teen colour aur logo.
2. Team kholo → **Add players**. Har line me number, naam aur position.
   Ek number team me ek hi player ka ho sakta hai.
3. **New match**: home aur away team, competition ka naam, halves (45 / 40 / 35 …).
4. **Setup** tab: competition emblem upload karo (scoreboard ke beech me
   aata hai; na ho to AllSportsLive ka ball mark).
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

**Scoreboard**
- **Start clock** / **Pause clock** / **Resume clock**.
- Period: 1st half, Half-time, 2nd half (45:00 par ruk ke whistle ka wait), extra
  time, penalties, Full time.
- Clock set karo (jaise `91:30`), ±1:00 / ±0:10 adjust, aur fourth official ka
  added time (+1 … +30).
- **Show large scoreboard**: neeche bada board.
- **Shrink to corner**: wahi board corner me chala jaata hai (dusra board nahi
  banta) aur live update hota rehta hai.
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

## 5. Check kaise karein

```
node test/football/graphics.test.js
node test/football/server.test.js
node test/football/storage.test.js
NODE_PATH=$(npm root -g) node test/football/ui.test.js
```

Details `test/football/README.md` me hain. Live match se pehle ek test match
banao, vMix me overlay daal ke har graphic ek baar chala ke dekho.
