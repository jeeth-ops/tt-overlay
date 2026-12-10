# Client Scorecard Manager — kaise use karein

Ek hi match, ek hi scoring, ek hi data. Client ko uske naam, logo, colours — aur chahe toh uske apne
domain (jaise `scorecard.clientkadomain.com`) — wala scorecard link milta hai.
AllSportsLive ka original scorecard bilkul waise hi chalta rehta hai.

Files: `client-scorecards.js` (server), `client-scorecard-panel.js` (dono cricket panels ka workspace),
`cricket-scorecard.html` aur `score-tournament.html` (wahi pages, client mode mein).
Tests: `node test/client-scorecards.test.js`, `node test/client-tournaments.test.js`.

---

## 1. Sabse jaldi wala tareeka (roz ka kaam)

1. Cricket Panel ya Cricket Panel 3 kholo — **usi browser mein jisme homepage par login ho**.
2. **🏷️ Client Scorecards** button dabao (WhatsApp Match Share ke bagal mein).
3. Upar "This match on the panel" card mein client chuno → **⚡ GENERATE CLIENT SCORECARD**.
4. "YOUR CLIENT SCORECARD IS READY" — **Copy link / WhatsApp / QR code / Preview**.

Match shuru hone par wahi link live score dikhata hai; match khatam hone par wahi link final scorecard.
Naya link kabhi nahi banana padta.

Jab tak yeh workspace khula hai, keyboard se panel par koi ball score nahi hoti (4, W waghera block).

## 2. Naya client (wizard — 5 steps)

**＋ CREATE NEW CLIENT** →
1. **Client information** — naam (zaroori), display name, short name, logo (Fit / Fill), website, contact.
2. **Brand identity** — preset ya apne colours, background, header style, logo position, footer,
   header text, sponsor logo, banner. Right side mein **asli scorecard page** live badalta hai.
3. **Assign matches** — apne tournaments ke matches search karke tick karo (panel wala match sabse upar).
4. **Public link** — har match ka link apne aap ban jata hai.
5. **Ready to share** — copy, WhatsApp, QR (PNG/SVG), preview, custom domain.

Ek match ek waqt mein ek hi client ka hota hai. Doosre client ka match lena ho toh "Move" tick karna padta hai —
purane client ka link band ho jata hai (taaki uske link par kabhi doosre client ki branding na dikhe).

## 2b. Tournament Pages (poora tournament, client ke naam se)

Client ko sirf ek match nahi, **poora tournament page** milta hai: fixtures, live scores, results, points table,
leaderboards, players ke clips — bilkul AllSportsLive tournament page jaisa (wahi page, wahi data), bas client ki branding.
Har match us page se client ke scorecard ki tarah khulta hai, upar **← Back to tournament** ke saath.

1. Client profile → **Tournament Pages** → **＋ ADD TOURNAMENT**.
2. Apna existing tournament chuno → **🏆 GENERATE TOURNAMENT PAGE**.
3. "YOUR TOURNAMENT PAGE IS READY" → Copy / WhatsApp / QR / Preview.

Address: `allsportslivestreams.com/client/<client>/tournament/<naam>` (domain connect hone ke baad
`scorecard.clientdomain.com/tournament/<naam>`). Client ke saare tournaments ek page par:
`…/client/<client>/tournaments` (domain par seedha `scorecard.clientdomain.com/`).

Har tournament card par:
- **🎨 Edit branding** — tournament ka naam (sirf client page par), description, header/footer line, apne colours (optional),
  tournament logo, cover picture, sponsor logo, sponsor banner — live preview ke saath. AllSportsLive tournament nahi badalta.
- **Matches shown** — kisi match ko client page se chhupao (score / points table nahi badalte).
- **Hide page / Publish page**, **Remove** (sirf client se hatata hai — tournament, match, score, clips sab waise ke waise).

Niyam:
- Ek tournament ek hi client ka. Doosre client ko dena ho toh panel pehle poochta hai ("Move"), purana link band ho jata hai.
- Jis tournament ka page Client A ka hai, uska koi match Client B ko alag se nahi diya ja sakta (ek match par do branding kabhi nahi).
- Aapke private tournaments bhi client link se khulte hain (kyunki aap khud share kar rahe ho); unka AllSportsLive public link private hi rehta hai.
- Wizard ke step 3 mein tournaments bhi chun sakte ho — ek hi baar mein tournament link + match links.

## 3. Client ka profile

- **Public scorecard link** — preview, QR, copy, WhatsApp, share.
- **Matches** — All / Upcoming / Live / Completed / Hidden filters. Hide/Show sirf client ka public view badalta hai;
  Remove sirf client ko match se hatata hai — match, tournament, score, clips kabhi nahi chhuye jaate.
- **Branding** — editor + live preview (Desktop / Tablet / Phone). Save karte hi har link par dikhta hai.
- **Custom Domain** — neeche dekho.
- **Settings** — link name, search engines, client ke saare scorecards band/chalu, delete.

Score galat hai? Hamesha ki tarah panel / Edit Scorecard se theek karo — client link par apne aap aa jata hai.

## 4. Client ka apna domain (jaise `scorecard.fgsn.com`)

Client ka poora domain nahi chahiye — sirf ek **subdomain**. Unki website aur email waise hi rehte hain.
Tab tak default link (`allsportslivestreams.com/client/<naam>/match/<code>`) kaam karta rehta hai.

Panel → client → **Custom Domain** → domain (`fgsn.com`) + subdomain (`scorecard`) → **Add domain**. Phir 4 steps panel mein hi dikhte hain:

1. **Render mein domain add karo** — dashboard.render.com → aapki web service → Settings → Custom Domains →
   + Add Custom Domain → `scorecard.fgsn.com` → Save. (Agar `RENDER_API_KEY` set hai toh panel ka
   "Add to Render automatically" button yeh khud kar deta hai — neeche dekho.)
2. **DNS record** — panel exact record dikhata hai, har value ke saath Copy button:
   `CNAME` · Name `scorecard` · Target = aapki service ka `xxxx.onrender.com` (yeh Render khud
   `RENDER_EXTERNAL_HOSTNAME` setting mein deta hai — panel wahi dikhata hai, andaza nahi lagata).
   GoDaddy / Cloudflare / Hostinger / Namecheap / Other ke steps bhi.
3. **Client ko bhejo** — "Copy instructions" / WhatsApp / Email — ek tayyar message. Password kabhi nahi maanga jata.
4. **Refresh status** — panel asli check karta hai: DNS kya bolta hai, aur kya address HTTPS par isi
   scorecard tak pahunchta hai. Tabhi **Connected** hota hai — aur tabhi woh domain share link ban jata hai.

Status ka matlab:

| Status | Matlab |
|---|---|
| DNS configuration required | Domain add hua, abhi check nahi hua |
| DNS verification pending | DNS record abhi dikh nahi raha (naya ho toh time lag sakta hai) |
| Configuration error | Record galat jagah point kar raha hai / purana record / Cloudflare orange cloud |
| DNS verified | DNS sahi; Render abhi is address par jawab nahi de raha (step 1 check karo) |
| HTTPS provisioning | DNS sahi; certificate ban raha hai (Render → Verify) |
| Connected | Sab sahi — yahi address ab share hota hai |

Render Pro mein kuch custom domains included hote hain (har client subdomain = ek domain); limit Render → Billing mein dekho.

### Optional: "Add to Render automatically"
Render → Account Settings → API Keys → key banao → apni web service ke Environment mein `RENDER_API_KEY` daalo
(`RENDER_SERVICE_ID` Render khud deta hai). Tab panel domain ko Render mein khud add/verify/remove kar sakta hai.
Yeh optional hai — bina key ke manual step 1 hamesha kaam karta hai. (Render ke API endpoints yahan se Render ki
official reference par confirm nahi ho paaye the; agar button error de toh manual step use karo.)

## 5. Demo link ("Jeeth ke jagah aapka naam")

Client banao "Jeeth" (apna logo) + header text *"Demo — yahan aapka naam aur logo aayega"* → kisi match par
GENERATE → link bhejo. Client haan bole → uska profile banao → match Move karo.
Address: `scores.jeeth.com` tabhi jab `jeeth.com` aapka ho; muft option `jeeth.allsportslivestreams.com`
(upar wale domain steps, `allsportslivestreams.com` ke DNS mein).

## 6. Security — kya hota hai

- Clients sirf woh account bana/badal sakta hai jo sach mein login ho (Firebase token) aur creator account ho.
  Har account sirf apne clients, links, domains dekhta hai.
- Client page par sirf public scorecard: koi panel, admin, database, owner account ID nahi.
- Client domain par sirf client scorecard khulta hai — homepage, panels, `/admin`, baaki APIs band.
- Client page videos client ke apne address se chalata hai (`/api/clips/<id>/watch`); clips ki storage wahi hai,
  kuch copy nahi hota. Technical log browser ke network tab mein storage ka address phir bhi dekh sakte hain.
- Client page `allsportslivestreams.com` par hamesha search engines se bahar (noindex), taaki aapke original
  scorecards se compete na kare. Client ke apne connected domain par indexing sirf tab jab Settings mein allow karo.

Pehle se bacha hua (is kaam mein nahi badla): purane scoring routes URL ke `uid` par bharosa karte hain, aur live room
ID jaanne wala Match Lock ke bina room mein data bhej sakta hai. Client matches par **Match Lock code** lagao.

## 7. Band karna (rollback)

Render → Environment → `CLIENT_SCORECARDS_ENABLED=false` → saare client links/routes band (baaki site normal).
Database mein sirf chaar naye collections (`clients`, `clientLinks`, `clientDomains`, `clientTournaments`); purana data chhua nahi.
