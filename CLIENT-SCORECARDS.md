# Client Scorecards — kaise use karein

Ek hi match, ek hi scoring, ek hi data. Client ko uske naam, logo aur colours wala scorecard link milta hai.
AllSportsLive ka original scorecard bilkul waise hi chalta rehta hai.

Files: `client-scorecards.js` (server), `client-scorecard-panel.js` (dono cricket panels ka window),
`cricket-scorecard.html` (wahi page, client mode mein), test: `node test/client-scorecards.test.js`.

---

## 1. Panel se (roz ka kaam)

1. Cricket Panel ya Cricket Panel 3 kholo — **usi browser mein jisme homepage par login ho**.
2. **🏷️ Client Scorecard** button dabao (WhatsApp Match Share ke bagal mein).
3. Pehli baar: **➕ New client** → naam, logo, colours (baaki sab optional) → **Save client**.
4. Client choose karo → **Make client link**.
5. **👁 Preview** se dekh lo → **📋 Copy link** ya **WhatsApp** se bhej do.

Baad mein:
- **⏸ Switch link off / ▶ on** — link band/chalu.
- **More → 🔁 New link code** — purana link band, naya link banta hai.
- **More → ✖ Take client off this match** — client hata do (match ko kuch nahi hota).
- **Move** — match ko doosre client ko do (naya link banta hai; purane client ka link band).
- **✏️ Edit selected client** — logo/colours/text badlo; har link par turant dikhta hai.
- Score galat hai? Hamesha ki tarah panel / Edit Scorecard se theek karo — client link par apne aap aa jata hai.

## 2. Link kaise dikhte hain

| Kya | Link |
|---|---|
| Aapka original | `allsportslivestreams.com/score/match/<id>` (badla nahi) |
| Client link (abhi se kaam karta hai) | `allsportslivestreams.com/c/<client>/m/<code>` |
| Client subdomain (DNS ke baad) | `fgsn.allsportslivestreams.com/m/<code>` |
| Client ka apna domain (client ke DNS ke baad) | `scorecard.fgsn.com/m/<code>` |

## 3. Client ke naam wala address (subdomain) — ek baar ka setup

Example: `fgsn.allsportslivestreams.com`

1. **DNS** (jahan `allsportslivestreams.com` ka DNS hai — Cloudflare / GoDaddy / Namecheap):
   naya record → Type **CNAME**, Name **fgsn**, Target **aapki Render service ka `xxxx.onrender.com` address**.
   (Cloudflare par: proxy **off / DNS only** rakho jab tak Render certificate na de de.)
2. **Render** → aapki web service → **Settings → Custom Domains → Add Custom Domain** →
   `fgsn.allsportslivestreams.com` → **Verify**. HTTPS certificate Render khud deta hai (thoda time lagta hai).
3. **Panel** → Client Scorecard → client → **✏️ Edit** → *Advanced* → **Client domain(s)** mein
   `fgsn.allsportslivestreams.com` likho → Save.
4. Ab us client ke link ke saath `https://fgsn.allsportslivestreams.com/m/<code>` bhi dikhega.

Render Pro mein 15 custom domains included hain, uske baad $0.25/domain/month (Render ka current pricing — dashboard mein confirm karein).
Har client ke liye alag subdomain = ek domain.

**Client ka apna domain** (`scorecard.fgsn.com`): wahi steps, bas step 1 ka CNAME **client** apne DNS mein
lagata hai (aap unhe Render wala target bhejo). Domain client ka hona chahiye — bina DNS control ke kisi aur ka domain use nahi ho sakta.

Client domain par sirf client scorecard khulta hai. Homepage, panels, `/admin`, baaki APIs wahan band hain.
`https://<client-domain>/` client ki website par bhej deta hai (website daali ho toh).

## 4. Demo link (clients ko dikhane ke liye)

"Jeeth ke jagah aapka naam hoga" wala demo:
1. Ek client banao: naam **Jeeth** (ya "Your Brand"), apna logo, header text: *"Demo — yahan aapka naam aur logo aayega"*.
2. Kisi bhi match par **Make client link** → yeh link clients ko bhejo.
3. Client haan bole → unka asli client profile banao → match **Move** karo.

Address ke liye: `scores.jeeth.com` tabhi chalega jab **jeeth.com domain aapke naam par registered ho** (warna kharidna padega).
Bina kharche ka option: `jeeth.allsportslivestreams.com` (upar wale section 3 ke steps).

## 5. Security — kya badla

- Website ab apna server code (`server.js` waghera), tests, helper folders aur `.md` notes public mein nahi deti.
- Public scorecards ke data se account ID (`ownerUid`) hata diya — pehle har public match ke saath jaata tha.
- Clients bana/badal sirf woh sakta hai jo sach mein login ho (Firebase token) aur creator account ho — URL mein `uid` likhna kaafi nahi.
- Har account sirf apne clients aur links dekhta hai.

Pehle se bacha hua (is kaam mein nahi badla): purane scoring routes abhi bhi URL ke `uid` par bharosa karte hain,
aur live room ID jaanne wala Match Lock ke bina room mein data bhej sakta hai. Client matches par **Match Lock code** zaroor lagao.

## 6. Band karna (rollback)

Render → Environment → `CLIENT_SCORECARDS_ENABLED=false` → saare client links/routes band (baaki site normal).
Pura hatana ho toh is feature ka commit revert karo — database mein sirf do naye collections (`clients`, `clientLinks`) bane hain, purana data chhua nahi.
