/* 🎨 A tournament's own picture and colours — shared by the homepage cards
   (index.html) and the tournament page (score-tournament.html), so a
   tournament looks the same in both.

   Its colours: the two its thumbnail is made of (the server reads them off
   the picture when it is uploaded — thumb.palette), or, with no thumbnail,
   a pair picked from its token, so they never change. Its picture, when it
   has no thumbnail: a poster in those colours — its name, monogram and
   year over a picture of its own (`bare`: no name, for a page whose heading
   already says it). That picture is made from its name: one of eight
   looks (a floodlit ground, kit stripes, rings, its name set large, a
   sunburst, halftone, waves, its sport's ball), at an angle, with a light
   and an accent, all picked from the name — so two tournaments seldom look
   alike, and one always looks the same. The poster sizes everything in cqw, so
   it needs a `container-type: inline-size` frame around it. Its CSS comes
   with it, added to the page once. */

(function () {
    if (document.getElementById('tournament-art-css')) return;
    const css = `
        .tc-art {
            position: absolute; inset: 0; overflow: hidden; color: #fff;
            background:
                radial-gradient(80% 100% at var(--lx, 88%) -6%, rgba(255, 255, 255, 0.26), rgba(255, 255, 255, 0) 58%),
                radial-gradient(90% 70% at 10% 112%, rgba(0, 0, 0, 0.45), rgba(0, 0, 0, 0) 70%),
                linear-gradient(var(--ga, 140deg), rgb(var(--a)) 0%, rgb(var(--b)) 82%);
        }
        .tc-art:not([data-look="arena"])::before, .tc-art:not([data-look="arena"])::after { display: none; }
        .tc-art-fx { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
        .tc-art-fx svg { position: absolute; }
        [data-look="stripes"] .tc-art-fx {
            background: repeating-linear-gradient(var(--ang), rgba(255, 255, 255, 0.11) 0 4.5cqw, rgba(255, 255, 255, 0) 4.5cqw 10cqw);
            -webkit-mask-image: linear-gradient(calc(var(--ang) + 90deg), transparent 18%, #000 52%, transparent 92%); mask-image: linear-gradient(calc(var(--ang) + 90deg), transparent 18%, #000 52%, transparent 92%);
        }
        [data-look="stripes"] .tc-art-fx::after { content: ''; position: absolute; top: -20%; bottom: -20%; left: var(--px); width: 7cqw; transform: rotate(calc(var(--ang) - 90deg)); background: rgba(var(--hi), 0.55); box-shadow: 0 0 6cqw rgba(var(--hi), 0.35); }
        [data-look="rings"] .tc-art-fx {
            background: radial-gradient(circle at var(--px) var(--py), rgba(var(--hi), 0.35), rgba(var(--hi), 0) 22%), repeating-radial-gradient(circle at var(--px) var(--py), rgba(255, 255, 255, 0.13) 0 0.5cqw, rgba(255, 255, 255, 0) 0.5cqw 6cqw);
            -webkit-mask-image: radial-gradient(circle at var(--px) var(--py), #000 30%, transparent 75%); mask-image: radial-gradient(circle at var(--px) var(--py), #000 30%, transparent 75%);
        }
        [data-look="type"] .tc-art-fx { display: flex; flex-direction: column; justify-content: center; gap: 1cqw; transform: rotate(-8deg) scale(1.2); }
        [data-look="type"] .tc-art-fx i {
            display: block; font-style: normal; white-space: nowrap; font-family: 'Space Grotesk', 'Inter', sans-serif; font-weight: 700; font-size: 17cqw; line-height: 0.95; text-transform: uppercase; letter-spacing: -0.02em;
            color: transparent; -webkit-text-stroke: 1px rgba(255, 255, 255, 0.2);
        }
        [data-look="type"] .tc-art-fx i:nth-child(2) { color: rgba(var(--hi), 0.16); -webkit-text-stroke-color: rgba(var(--hi), 0.5); transform: translateX(-18%); }
        [data-look="type"] .tc-art-fx i:nth-child(3) { transform: translateX(-36%); }
        [data-look="burst"] .tc-art-fx {
            background: radial-gradient(60% 70% at var(--px) 110%, rgba(var(--hi), 0.42), rgba(var(--hi), 0) 70%), repeating-conic-gradient(from var(--ang) at var(--px) 112%, rgba(255, 255, 255, 0.1) 0deg 4deg, rgba(255, 255, 255, 0) 4deg 11deg);
        }
        [data-look="burst"] .tc-art-fx svg { left: calc(var(--px) - 13cqw); bottom: -4cqw; width: 26cqw; height: 30cqw; opacity: 0.22; }
        [data-look="dots"] .tc-art-fx {
            background: radial-gradient(rgba(255, 255, 255, 0.22) 0.55cqw, rgba(255, 255, 255, 0) 0.65cqw) 0 0 / 3.4cqw 3.4cqw;
            -webkit-mask-image: linear-gradient(var(--ang), #000 0%, transparent 62%); mask-image: linear-gradient(var(--ang), #000 0%, transparent 62%);
        }
        [data-look="dots"] .tc-art-fx::after { content: ''; position: absolute; width: 46cqw; height: 46cqw; left: var(--px); top: var(--py); transform: translate(-50%, -50%); border-radius: 50%; background: radial-gradient(circle, rgba(var(--hi), 0.5), rgba(var(--hi), 0) 68%); }
        [data-look="waves"] .tc-art-fx svg { left: -2%; bottom: 0; width: 104%; height: 70%; }
        [data-look="ball"] .tc-art-fx svg { right: -16cqw; top: -14cqw; width: 66cqw; height: 66cqw; transform: rotate(var(--ang)); }
        [data-look="ball"] .tc-art-fx::after { content: ''; position: absolute; right: -10cqw; top: -10cqw; width: 70cqw; height: 70cqw; border-radius: 50%; background: radial-gradient(circle at 40% 60%, rgba(var(--hi), 0.25), rgba(var(--hi), 0) 60%); }
        .tc-art::before, .tc-art::after {
            content: ''; position: absolute; top: -8%; width: 92%; height: 120%; pointer-events: none;
            background: conic-gradient(from 152deg at 50% 0%, rgba(255, 255, 255, 0) 0deg, rgba(220, 234, 255, 0.11) 10deg, rgba(235, 244, 255, 0.2) 19deg, rgba(220, 234, 255, 0.1) 28deg, rgba(255, 255, 255, 0) 40deg);
        }
        .tc-art::before { left: -34%; transform: rotate(-9deg); transform-origin: 50% 0; }
        .tc-art::after { right: -34%; transform: scaleX(-1) rotate(-9deg); transform-origin: 50% 0; }
        .tc-art-scene {
            position: absolute; inset: 0; width: 100%; height: 100%;
            -webkit-mask-image: linear-gradient(90deg, transparent 6%, rgba(0, 0, 0, 0.3) 34%, #000 60%);
            mask-image: linear-gradient(90deg, transparent 6%, rgba(0, 0, 0, 0.3) 34%, #000 60%);
        }
        .tc-art-mono {
            position: absolute; top: 7.5%; right: 5%; z-index: 1; display: grid; place-items: center;
            min-width: 15cqw; height: 15cqw; padding: 0 2.4cqw; border-radius: 4.4cqw;
            font-family: 'Inter', sans-serif; font-weight: 900; font-size: 5.2cqw; line-height: 1; letter-spacing: 0.03em; white-space: nowrap;
            background: linear-gradient(150deg, rgba(255, 255, 255, 0.3), rgba(255, 255, 255, 0.07));
            border: 1px solid rgba(255, 255, 255, 0.38);
            box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.4), 0 8px 20px -6px rgba(0, 0, 0, 0.45);
        }
        .tc-art-copy { position: absolute; left: 6.5%; right: 6.5%; bottom: 7.5%; z-index: 1; display: flex; flex-direction: column; align-items: flex-start; gap: 2.2cqw; }
        .tc-art-copy::before { content: ''; position: absolute; z-index: -1; left: -14%; right: 8%; top: -34%; bottom: -30%; background: radial-gradient(closest-side, rgba(3, 7, 18, 0.42), rgba(3, 7, 18, 0)); pointer-events: none; }
        .tc-art-name {
            max-width: 100%; font-family: 'Space Grotesk', 'Inter', sans-serif; font-weight: 700; text-transform: uppercase;
            font-size: var(--tc-name, 8cqw); line-height: 1; letter-spacing: -0.01em; text-wrap: balance; overflow-wrap: anywhere;
            display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
            text-shadow: 0 2px 18px rgba(0, 0, 0, 0.5), 0 1px 2px rgba(0, 0, 0, 0.3);
        }
        .tc-art-tags { display: flex; align-items: center; gap: 1.8cqw; }
        .tc-art-sport, .tc-art-year { display: inline-flex; align-items: center; gap: 1.4cqw; font-size: max(8.5px, 3.3cqw); font-weight: 800; letter-spacing: 0.14em; line-height: 1; text-transform: uppercase; white-space: nowrap; }
        .tc-art-sport { opacity: 0.9; }
        .tc-art-sport svg { width: 1.3em; height: 1.3em; flex: none; }
        .tc-art-year { padding: 0.9cqw 1.9cqw; border-radius: 99px; letter-spacing: 0.08em; background: rgba(255, 255, 255, 0.18); border: 1px solid rgba(255, 255, 255, 0.26); }
        /* bare: the monogram large, as the tournament's emblem — no name */
        .tc-art--bare .tc-art-mono {
            top: 50%; right: auto; left: 8%; transform: translateY(-58%);
            min-width: 24cqw; height: 24cqw; padding: 0 3.6cqw; border-radius: 7cqw; font-size: 8.6cqw;
            box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.4), 0 18px 40px -12px rgba(0, 0, 0, 0.55);
        }
        .tc-art--bare .tc-art-copy { left: 8%; bottom: 9%; }
        .tc-art--bare .tc-art-copy::before { display: none; }
    `;
    const style = document.createElement('style');
    style.id = 'tournament-art-css';
    style.textContent = css;
    document.head.appendChild(style);
})();

// the sports' own icons (the homepage tabs draw the same ones)
const TOURNAMENT_SPORT_ICONS = {
    cricket: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="1.8" width="6" height="14" rx="2" transform="rotate(45 12 8.8)" fill="currentColor" fill-opacity=".22"/><path d="M6.6 14.2L3 17.8" stroke-width="2.8"/><circle cx="18.2" cy="18.2" r="2.6" fill="currentColor" stroke="none"/></svg>',
    football: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5l4.2 3-1.6 5h-5.2l-1.6-5z"/><path d="M12 3v4.5M20.6 9.5l-4.4 1M17.4 19.3l-2.8-3.8M6.6 19.3l2.8-3.8M3.4 9.5l4.4 1"/></svg>',
    tabletennis: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.5" cy="9" r="6.8" fill="currentColor" fill-opacity=".22"/><rect x="9" y="15.6" width="3" height="6" rx="1.4" fill="currentColor"/><circle cx="19.6" cy="17.4" r="2" fill="currentColor" stroke="none"/></svg>',
    volleyball: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="currentColor" fill-opacity=".22"/><path d="M12 3c-1.8 3.2-1.8 7.4 0 9M12 12c3.6 0 7-1.8 8.6-4.6M12 12c-1.8 3.2-5.2 5.4-8.8 5.2M7.6 4.2c2.4 2.6 6.4 4 10.6 3M3.4 13.6c3.6.6 7.4-.6 9.8-3.6M16.6 20c-.6-3.6.8-7.2 3.8-9.4"/></svg>',
    // 🎾 lawn tennis (its own module, tennis-server.js) — a ball and its seams
    tennis: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="currentColor" fill-opacity=".22"/><path d="M5.6 5.7c3.3 3.4 3.3 9.2 0 12.6M18.4 5.7c-3.3 3.4-3.3 9.2 0 12.6"/></svg>'
};
const TOURNAMENT_ART_SPORT_LABELS = { cricket: 'Cricket', football: 'Football', tabletennis: 'Table Tennis', volleyball: 'Volleyball', tennis: 'Tennis' };
function tournamentArtEscape(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// The colours picked from a token: "r, g, b" pairs, [bright, deep].
const TOURNAMENT_ART_COLOURS = [['37, 99, 235', '9, 22, 64'], ['225, 29, 72', '62, 8, 28'], ['13, 148, 136', '4, 42, 40'], ['124, 58, 237', '30, 10, 70'],
    ['234, 88, 12', '62, 20, 6'], ['2, 132, 199', '6, 32, 58'], ['77, 140, 20', '18, 40, 8'], ['192, 38, 211', '50, 8, 58']];
function tournamentPalette(seed) {
    let h = 0;
    for (const ch of String(seed || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return TOURNAMENT_ART_COLOURS[h % TOURNAMENT_ART_COLOURS.length];
}
// A tournament's colours, "r, g, b" [bright, deep]: its thumbnail's own
// (thumb.palette, '#rrggbb' — the deep one darkened from the first when the
// picture has one colour only), else the pair its token picks.
function tournamentColours(t) {
    const hex = ((t && t.thumb && t.thumb.palette) || []).filter(c => /^#[0-9a-f]{6}$/i.test(c));
    if (!hex.length) return tournamentPalette((t && (t.token || t.name)) || '');
    const rgb = (c, k) => [1, 3, 5].map(i => Math.round(parseInt(c.slice(i, i + 2), 16) * k)).join(', ');
    return [rgb(hex[0], 1), hex[1] ? rgb(hex[1], 1) : rgb(hex[0], 0.32)];
}

const TOURNAMENT_ART_SCENES = {
    // a ground seen from behind the bowler: the stands, the boundary,
    // the 30-yard circle, the pitch, the far stumps and a lofted shot
    cricket: '<svg class="tc-art-scene" viewBox="0 0 160 90" preserveAspectRatio="xMaxYMax slice" fill="none" stroke="#fff" aria-hidden="true"><ellipse cx="134" cy="104" rx="100" ry="54" stroke-opacity=".12" stroke-width="1.2"/><ellipse cx="134" cy="101" rx="76" ry="40" fill="#fff" fill-opacity=".05" stroke-opacity=".2"/><ellipse cx="134" cy="99" rx="42" ry="19" stroke-opacity=".26" stroke-dasharray="2.2 2.6"/><path d="M129.2 63.5h9.6l3.4 26.5h-16.4z" fill="#e8d3a2" fill-opacity=".24" stroke-opacity=".4"/><path d="M128.8 66.6h10.4M126.2 86.6h15.6" stroke-opacity=".55" stroke-width=".8"/><path d="M132.7 60.4v4.4M134 60.4v4.4M135.3 60.4v4.4" stroke-opacity=".9" stroke-width=".9" stroke-linecap="round"/><path d="M135 82C133 58 126 38 116.6 29.4" stroke-opacity=".34" stroke-dasharray="1 2.4" stroke-linecap="round"/><circle cx="115.8" cy="28.6" r="2.3" fill="#fff" stroke="none"/></svg>',
    // a pitch from the side: halfway line, centre circle, a box, the ball
    football: '<svg class="tc-art-scene" viewBox="0 0 160 90" preserveAspectRatio="xMaxYMax slice" fill="none" stroke="#fff" aria-hidden="true"><path d="M96 61 92 90M112 61 111 90M144 61 147 90" stroke-opacity=".06" stroke-width="8"/><path d="M70 61h96l24 29H44z" fill="#fff" fill-opacity=".05" stroke-opacity=".26"/><path d="M128 61v29" stroke-opacity=".26"/><ellipse cx="128" cy="74" rx="15" ry="5.4" stroke-opacity=".26"/><circle cx="128" cy="74" r=".8" fill="#fff" fill-opacity=".7" stroke="none"/><path d="M66.4 65h16l-4.4 19.6H57.3" stroke-opacity=".22"/><circle cx="146" cy="71" r="3.4" fill="#fff" fill-opacity=".95" stroke="none"/><path d="M146 69.25l1.45 1.05-.55 1.7h-1.8l-.55-1.7z" fill="#0b1220" fill-opacity=".55" stroke="none"/></svg>',
    // a table from one end: the net across it, a ball over it, a bat
    tabletennis: '<svg class="tc-art-scene" viewBox="0 0 160 90" preserveAspectRatio="xMaxYMax slice" fill="none" stroke="#fff" aria-hidden="true"><path d="M92 58h52l12 24H80z" fill="#3b82f6" fill-opacity=".24" stroke-opacity=".42"/><path d="M118 58v24" stroke-opacity=".34" stroke-width=".8"/><path d="M80 82v6M156 82v6M90 82v5M146 82v5" stroke-opacity=".24"/><path d="M86 65.4h64v3.4H86z" fill="#fff" fill-opacity=".1" stroke-opacity=".5"/><path d="M104 60Q118 34 132 47" stroke-opacity=".32" stroke-dasharray="1 2.2" stroke-linecap="round"/><circle cx="132.6" cy="47.8" r="2.1" fill="#fff" stroke="none"/><g transform="rotate(32 150 70)"><ellipse cx="150" cy="66" rx="7.6" ry="8.6" fill="#ef4444" fill-opacity=".72" stroke="none"/><rect x="148.3" y="73.8" width="3.4" height="9" rx="1.5" fill="#fff" fill-opacity=".5" stroke="none"/></g></svg>',
    // an indoor court from the side: the floor, the attack line, the net on
    // its posts and a ball over it
    volleyball: '<svg class="tc-art-scene" viewBox="0 0 160 90" preserveAspectRatio="xMaxYMax slice" fill="none" stroke="#fff" aria-hidden="true"><path d="M72 70h86l10 20H60z" fill="#f59e0b" fill-opacity=".2" stroke-opacity=".38"/><path d="M98 70l-6 20M140 70l6 20" stroke-opacity=".26" stroke-width=".8"/><path d="M119 44v40" stroke-opacity=".55" stroke-width="1.4"/><path d="M81 44v34M157 44v34" stroke-opacity=".35"/><path d="M81 46h76M81 56h76" stroke-opacity=".5"/><path d="M81 46v10M93.7 46v10M106.3 46v10M131.7 46v10M144.3 46v10" stroke-opacity=".22" stroke-width=".7"/><path d="M96 66Q112 18 132 30" stroke-opacity=".32" stroke-dasharray="1 2.2" stroke-linecap="round"/><circle cx="133" cy="30.6" r="3.6" fill="#fff" fill-opacity=".95" stroke="none"/><path d="M131 28.4q2 2.2 1.4 5.4M134.6 27.6q-.4 2.6 2 4" stroke="#0b1220" stroke-opacity=".5" stroke-width=".7"/></svg>',
    // a court from behind the baseline: the tramlines, the service boxes,
    // the net on its posts and a ball over it
    tennis: '<svg class="tc-art-scene" viewBox="0 0 160 90" preserveAspectRatio="xMaxYMax slice" fill="none" stroke="#fff" aria-hidden="true"><path d="M84 60h64l14 30H70z" fill="#10b981" fill-opacity=".22" stroke-opacity=".42"/><path d="M92 60 81.5 90M140 60 150.5 90" stroke-opacity=".3" stroke-width=".8"/><path d="M84.4 81.7h63.2M116 72v9.7" stroke-opacity=".34" stroke-width=".8"/><path d="M76 66.5h80v5.5H76z" fill="#fff" fill-opacity=".1" stroke-opacity=".5"/><path d="M76 63.6v9M156 63.6v9" stroke-opacity=".6" stroke-width="1.2"/><path d="M98 86Q110 38 134 48" stroke-opacity=".32" stroke-dasharray="1 2.2" stroke-linecap="round"/><circle cx="134.6" cy="48.6" r="2.4" fill="#d7f548" stroke="none"/><path d="M133.2 46.9q1.5 1.7 0 3.4M136 46.9q-1.5 1.7 0 3.4" stroke="#fff" stroke-opacity=".75" stroke-width=".5"/></svg>'
};
// The picture's own pieces, picked from the name (and token): one look of
// eight, its angle, where its light falls, its accent. FNV-1a, so the same
// name always gives the same picture.
const TOURNAMENT_ART_LOOKS = ['arena', 'stripes', 'rings', 'type', 'burst', 'dots', 'waves', 'ball'];
const TOURNAMENT_ART_ACCENTS = ['250, 204, 21', '255, 255, 255', '94, 234, 212', '251, 146, 60', '244, 114, 182', '163, 230, 53', '125, 211, 252', '253, 186, 116'];
function tournamentArtSeed(t) {
    let h = 2166136261;
    for (const ch of String((t && t.name) || '') + '|' + String((t && t.token) || '')) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
    return h;
}
function tournamentArtLook(t) {
    const h = tournamentArtSeed(t);
    return {
        look: TOURNAMENT_ART_LOOKS[h % TOURNAMENT_ART_LOOKS.length],
        accent: TOURNAMENT_ART_ACCENTS[(h >>> 3) % TOURNAMENT_ART_ACCENTS.length],
        ga: 110 + (h >>> 6) % 110, ang: 20 + (h >>> 9) % 140,
        px: 22 + (h >>> 13) % 58, py: 18 + (h >>> 17) % 50, lx: 12 + (h >>> 21) % 78
    };
}
// a ball for each sport (the "ball" look): drawn big, a corner of it showing
const TOURNAMENT_ART_BALLS = {
    cricket: '<svg viewBox="0 0 100 100" fill="none" stroke="#fff" aria-hidden="true"><circle cx="50" cy="50" r="46" fill="#fff" fill-opacity=".07" stroke-opacity=".3" stroke-width="1.4"/><path d="M28 10c14 22 14 58 0 80M72 10c-14 22-14 58 0 80" stroke-opacity=".38" stroke-width="1.2"/><path d="M31 16l-4 1.5M33 24l-4.5 1M34.5 32l-4.6.5M35.4 40h-4.7M35.7 48h-4.8M35.4 56l-4.7-.2M34.6 64l-4.6-.6M33 72l-4.4-1M31 80l-4.2-1.5M69 16l4 1.5M67 24l4.5 1M65.5 32l4.6.5M64.6 40h4.7M64.3 48h4.8M64.6 56l4.7-.2M65.4 64l4.6-.6M67 72l4.4-1M69 80l4.2-1.5" stroke-opacity=".34" stroke-width="1"/></svg>',
    football: '<svg viewBox="0 0 100 100" fill="none" stroke="#fff" aria-hidden="true"><circle cx="50" cy="50" r="46" fill="#fff" fill-opacity=".07" stroke-opacity=".3" stroke-width="1.4"/><path d="M50 32l17 12-6.5 20h-21L33 44z" fill="#fff" fill-opacity=".12" stroke-opacity=".38"/><path d="M50 32V6M67 44l24-8M60.5 64l15 21M39.5 64l-15 21M33 44L9 36" stroke-opacity=".3"/></svg>',
    tabletennis: '<svg viewBox="0 0 100 100" fill="none" stroke="#fff" aria-hidden="true"><circle cx="50" cy="50" r="46" fill="#fff" fill-opacity=".08" stroke-opacity=".3" stroke-width="1.4"/><path d="M14 40c20 10 52 10 72 0" stroke-opacity=".22"/></svg>',
    volleyball: '<svg viewBox="0 0 100 100" fill="none" stroke="#fff" aria-hidden="true"><circle cx="50" cy="50" r="46" fill="#fff" fill-opacity=".07" stroke-opacity=".3" stroke-width="1.4"/><path d="M50 50c0-20 10-36 24-42M50 50c17 10 26 26 26 40M50 50C33 60 16 62 6 56M50 50c-10-14-28-22-40-20" stroke-opacity=".34" stroke-width="1.2"/></svg>',
    tennis: '<svg viewBox="0 0 100 100" fill="none" stroke="#fff" aria-hidden="true"><circle cx="50" cy="50" r="46" fill="#fff" fill-opacity=".07" stroke-opacity=".3" stroke-width="1.4"/><path d="M12 26c22 8 22 40 0 48M88 26c-22 8-22 40 0 48" stroke-opacity=".38" stroke-width="1.4"/></svg>'
};
function tournamentArtFx(look, sport, t) {
    if (look === 'arena') return '';
    if (look === 'type') {
        const word = tournamentArtEscape(String(tournamentArtTitle(t).title || t.name || '').split(/\s+/).filter(w => w.length > 1).slice(0, 2).join(' ') || tournamentInitials(t));
        return `<span class="tc-art-fx" aria-hidden="true"><i>${word} ${word}</i><i>${word} ${word}</i><i>${word} ${word}</i></span>`;
    }
    if (look === 'burst') return '<span class="tc-art-fx" aria-hidden="true"><svg viewBox="0 0 26 30" fill="#fff"><path d="M6 1h14v8a7 7 0 0 1-14 0zM2 3h4v2H4a3 3 0 0 0 2 3v2a5 5 0 0 1-4-5zM24 3h-4v2h2a3 3 0 0 1-2 3v2a5 5 0 0 0 4-5zM11 15h4v6h-4zM7 22h12v3H7zM5 26h16v4H5z"/></svg></span>';
    if (look === 'waves') return '<span class="tc-art-fx" aria-hidden="true"><svg viewBox="0 0 160 60" preserveAspectRatio="none"><path d="M0 34C26 18 48 44 80 30s56-16 80-4v34H0z" fill="#fff" fill-opacity=".06"/><path d="M0 44c30-14 54 8 84-4s50-14 76-2v22H0z" fill="#fff" fill-opacity=".08"/><path d="M0 26C30 8 52 36 82 22s52-14 78-2" fill="none" stroke="rgb(var(--hi))" stroke-opacity=".55" stroke-width=".8"/></svg></span>';
    if (look === 'ball') return `<span class="tc-art-fx" aria-hidden="true">${TOURNAMENT_ART_BALLS[sport] || TOURNAMENT_ART_BALLS.cricket}</span>`;
    return '<span class="tc-art-fx" aria-hidden="true"></span>';
}
// The monogram: a short name the operator set, else the initials of the
// first four words — not of numbers, years or formats ("20th D Y Patil T20
// Cup 2026" → DYPC).
function tournamentInitials(t) {
    const short = String((t.info && t.info.shortName) || '').trim();
    if (short) return short.slice(0, 8).toUpperCase();
    const words = String(t.name || '').split(/[^\p{L}\p{N}]+/u)
        .filter(w => /^\p{L}/u.test(w) && !/^(the|of|and|by|a|an|for|in)$/i.test(w) && !/^t\d+$/i.test(w));
    return words.slice(0, 4).map(w => Array.from(w)[0]).join('').toUpperCase() || '🏆';
}
// The poster's title and year: "MIG TOURNAMENT 2026" → MIG TOURNAMENT and
// 2026; "MCA President Cup 2026 - 27" → 2026–27; else the season the
// operator set, when it is a year.
function tournamentArtTitle(t) {
    const name = String(t.name || '').replace(/\s+/g, ' ').trim();
    const range = (y, to) => to ? `${y}–${to.slice(-2)}` : y;
    const m = /^(.*?)[\s,(–—-]*\b((?:19|20)\d{2})(?:\s*[-–—/]\s*(\d{2}|(?:19|20)\d{2}))?\)?$/.exec(name);
    if (m && m[1].trim()) return { title: m[1].trim(), year: range(m[2], m[3]) };
    const s = /^((?:19|20)\d{2})(?:\s*[-–—/]\s*(\d{2}|(?:19|20)\d{2}))?$/.exec(String((t.info && t.info.season) || '').trim());
    return { title: name, year: s ? range(s[1], s[2]) : '' };
}
// t: { token, name, sport, info }. opts.bare: the emblem without the name.
function tournamentArt(t, opts) {
    const bare = !!(opts && opts.bare);
    const art = document.createElement('div');
    const sport = TOURNAMENT_ART_SPORT_LABELS[t.sport] ? t.sport : 'cricket';
    const [a, b] = tournamentPalette(t.token || t.name);
    const { title, year } = tournamentArtTitle(t);
    const n = Array.from(title).length;
    const pick = tournamentArtLook(t);
    art.className = `tc-art tc-art--${sport}${bare ? ' tc-art--bare' : ''}`;
    art.dataset.look = pick.look;
    art.setAttribute('aria-hidden', 'true');
    art.style.setProperty('--a', a);
    art.style.setProperty('--b', b);
    art.style.setProperty('--hi', pick.accent);
    art.style.setProperty('--ga', pick.ga + 'deg');
    art.style.setProperty('--ang', pick.ang + 'deg');
    art.style.setProperty('--px', pick.px + '%');
    art.style.setProperty('--py', pick.py + '%');
    art.style.setProperty('--lx', pick.lx + '%');
    // the longer the name, the smaller it is set (two lines at most)
    art.style.setProperty('--tc-name', `${n <= 10 ? 10 : n <= 16 ? 8.6 : n <= 24 ? 7.4 : n <= 34 ? 6.3 : 5.4}cqw`);
    art.innerHTML = (pick.look === 'arena' ? TOURNAMENT_ART_SCENES[sport] : tournamentArtFx(pick.look, sport, t))
        + `<span class="tc-art-mono">${tournamentArtEscape(tournamentInitials(t))}</span>`
        + `<span class="tc-art-copy">${bare ? '' : `<span class="tc-art-name">${tournamentArtEscape(title)}</span>`}`
        + `<span class="tc-art-tags"><span class="tc-art-sport">${TOURNAMENT_SPORT_ICONS[sport]}${tournamentArtEscape(TOURNAMENT_ART_SPORT_LABELS[sport])}</span>`
        + `${year ? `<span class="tc-art-year">${tournamentArtEscape(year)}</span>` : ''}</span></span>`;
    return art;
}
