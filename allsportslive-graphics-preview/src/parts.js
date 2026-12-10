/* Shared pieces of the preview graphics: placeholder crests and photos, the
   ball indicators, small helpers. Preview only — no production code uses it. */
window.P = (function(){
  let uid = 0;
  const T = (k) => DEMO.teams[k];
  const E = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const initials = (name) => String(name).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const surname = (name) => { const p = String(name).split(/\s+/); return p.length > 1 ? p[0][0] + '. ' + p.slice(1).join(' ') : name; };
  // team colours as CSS variables (--tink: text on the team colour)
  const tv = (k) => { const t = T(k); return `--c:${t.color};--cd:${t.dark};--cl:${t.light};--tink:${t.ink}`; };

  // A team crest PLACEHOLDER (no cricket team logo files exist in the project):
  // a generic shield in the team's colours with its initials. The live system
  // uses the logo each team uploads, in its sticker / circle style.
  function crest(k, size, opts){
    opts = opts || {};
    const t = T(k), id = 'cr' + (++uid);
    const s = size || 64;
    return `<span class="crest${opts.cls ? ' ' + opts.cls : ''}" style="width:${s}px;height:${Math.round(s * 1.12)}px;${tv(k)}" title="Placeholder crest — the live system uses the team's uploaded logo">
      <svg viewBox="0 0 100 112" aria-hidden="true">
        <defs>
          <linearGradient id="${id}g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${t.light}"/><stop offset=".45" stop-color="${t.color}"/><stop offset="1" stop-color="${t.dark}"/></linearGradient>
          <linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient>
        </defs>
        <path d="M50 3 L93 16 V52 C93 80 74 98 50 109 C26 98 7 80 7 52 V16 Z" fill="url(#${id}g)" stroke="rgba(255,255,255,.85)" stroke-width="3"/>
        <path d="M50 11 L86 22 V52 C86 75 70 90 50 100 C30 90 14 75 14 52 V22 Z" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="1.6"/>
        <path d="M14 22 L50 11 L86 22 V44 C70 38 30 38 14 46 Z" fill="url(#${id}s)"/>
        <text x="50" y="66" text-anchor="middle" font-family="Barlow Condensed" font-weight="800" font-size="${t.short.length > 3 ? 26 : 31}" fill="${t.ink === '#ffffff' ? '#ffffff' : '#1b1300'}" letter-spacing="1">${E(t.short)}</text>
        <path d="M50 76 l3 6 6.5 .6 -5 4.3 1.5 6.4 -6-3.4 -6 3.4 1.5-6.4 -5-4.3 6.5-.6 z" fill="${t.ink === '#ffffff' ? 'rgba(255,255,255,.9)' : 'rgba(27,19,0,.75)'}"/>
      </svg>
    </span>`;
  }

  // A player photo PLACEHOLDER (cricket players carry no photos in the system
  // today): a lit silhouette in the team's colours, clearly tagged.
  function photo(k, opts){
    opts = opts || {};
    const t = T(k), id = 'ph' + (++uid);
    const w = opts.w || 260, h = opts.h || Math.round(w * 1.15);
    return `<span class="ph${opts.cls ? ' ' + opts.cls : ''}" style="width:${w}px;height:${h}px;${tv(k)}">
      <svg viewBox="0 0 200 230" preserveAspectRatio="xMidYMax meet" aria-hidden="true">
        <defs>
          <linearGradient id="${id}b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${t.light}" stop-opacity=".9"/><stop offset=".45" stop-color="${t.color}" stop-opacity=".92"/><stop offset="1" stop-color="${t.dark}"/></linearGradient>
          <radialGradient id="${id}r" cx=".3" cy=".25" r=".9"><stop offset="0" stop-color="#fff" stop-opacity=".38"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></radialGradient>
          <linearGradient id="${id}v" x1="0" y1="0" x2="0" y2="1"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".35"/></linearGradient>
        </defs>
        <path d="M12 230 C14 199 28 178 54 168 C70 161 79 152 80 132 L81 104 L119 104 L120 132 C121 152 130 161 146 168 C172 178 186 199 188 230 Z" fill="url(#${id}b)"/>
        <ellipse cx="100" cy="127" rx="20" ry="6" fill="rgba(0,0,0,.22)"/>
        <ellipse cx="100" cy="87" rx="31" ry="35.5" fill="url(#${id}b)"/>
        <ellipse cx="100" cy="87" rx="31" ry="35.5" fill="url(#${id}r)"/>
        <path d="M12 230 C14 199 28 178 54 168 C70 161 79 152 80 132 L81 104 L119 104 L120 132 C121 152 130 161 146 168 C172 178 186 199 188 230 Z" fill="url(#${id}r)"/>
        <path d="M78 156 L100 180 L122 156" fill="none" stroke="rgba(255,255,255,.3)" stroke-width="2.2" stroke-linejoin="round"/>
        <path d="M12 230 C14 199 28 178 54 168 C70 161 79 152 80 132" fill="none" stroke="rgba(255,255,255,.3)" stroke-width="1.6"/>
        <path d="M120 132 C121 152 130 161 146 168 C172 178 186 199 188 230" fill="none" stroke="rgba(255,255,255,.16)" stroke-width="1.6"/>
        <ellipse cx="100" cy="87" rx="31" ry="35.5" fill="none" stroke="rgba(255,255,255,.26)" stroke-width="1.4"/>
        <rect width="200" height="230" fill="url(#${id}v)"/>
      </svg>
      ${opts.tag === false ? '' : `<i class="ph-tag">PHOTO PLACEHOLDER</i>`}
    </span>`;
  }

  // An initials avatar (a placeholder in lists such as the Playing XI).
  function avatar(name, k, size){
    const t = T(k);
    return `<span class="av" style="width:${size || 44}px;height:${size || 44}px;${tv(k)}" title="Photo placeholder">${E(initials(name))}</span>`;
  }

  // Ball indicators: what each delivery was.
  const BALL = {
    '0': { cls: 'dot', txt: '•', word: 'Dot' }, '1': { cls: 'run', txt: '1', word: '1 run' }, '2': { cls: 'run', txt: '2', word: '2 runs' }, '3': { cls: 'run', txt: '3', word: '3 runs' }, '5': { cls: 'run', txt: '5', word: '5 runs' },
    '4': { cls: 'four', txt: '4', word: 'Four' }, '6': { cls: 'six', txt: '6', word: 'Six' }, 'W': { cls: 'wkt', txt: 'W', word: 'Wicket' },
    'Wd': { cls: 'wd', txt: 'WD', word: 'Wide' }, 'Nb': { cls: 'nb', txt: 'NB', word: 'No-ball' }, 'Lb': { cls: 'lb', txt: 'LB', word: 'Leg-bye' }, 'B': { cls: 'lb', txt: 'B', word: 'Bye' }
  };
  function pip(k, extra){ const b = BALL[k] || BALL['0']; return `<span class="pip ${b.cls}${extra ? ' ' + extra : ''}" data-k="${E(k)}">${b.txt}</span>`; }
  // the last balls, with a break where the over changed
  function pips(list){
    let out = '', prev = null;
    list.forEach((b) => { if(prev != null && b.ov != null && b.ov !== prev) out += '<span class="ovbrk"></span>'; out += pip(b.k); prev = b.ov; });
    return out;
  }
  const asset = (p) => (window.ASSET_URL && window.ASSET_URL[p]) || p;
  const logo = (h) => `<img class="asl-logo" src="${asset('assets/brand/allsportslive-logo.png')}" alt="AllSportsLive" style="height:${h || 40}px">`;

  return { T, E, initials, surname, tv, crest, photo, avatar, pip, pips, BALL, logo, asset };
})();
