/* 🏷️ Client link, right under "Open Scorecard" in the cricket panels.

   Shows the same live scorecard link as the panel's own "Scorecard Link",
   but on a client's own domain (their name + logo, no AllSportsLive branding).
   Pick the client, then Copy or Open. The list comes from clients.json via
   /api/whitelabel/clients — only clients that already have a domain appear;
   with none, nothing is added to the panel at all. */
(function(){
  'use strict';
  if(window.__wlPanelLinks) return;
  window.__wlPanelLinks = true;
  const KEY = 'wl-panel-client';

  function toast(msg){ try{ if(typeof window.toast === 'function') window.toast(msg); }catch(e){} }
  function clientUrl(domain, liveUrl){
    try{ const u = new URL(liveUrl); return 'https://' + domain + u.pathname + u.search; }catch(e){ return ''; }
  }

  function build(card, input, list){
    const box = document.createElement('div');
    box.style.cssText = 'margin-top:12px;padding-top:10px;border-top:1px solid rgba(128,128,128,.25);';

    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;font-size:13px;margin-bottom:6px;';
    title.textContent = '🏷️ Client Scorecard Link';
    box.appendChild(title);

    const sel = document.createElement('select');
    sel.style.cssText = 'width:100%;margin-bottom:6px;';
    list.forEach((c, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = c.name + ' — ' + c.domain;
      sel.appendChild(o);
    });
    try{ const saved = localStorage.getItem(KEY); const at = list.findIndex(c => c.slug === saved); if(at >= 0) sel.value = String(at); }catch(e){}
    box.appendChild(sel);

    const row = document.createElement('div');
    row.className = 'link-row';
    const out = document.createElement('input');
    out.type = 'text'; out.readOnly = true;
    const copy = document.createElement('button');
    copy.className = 'small'; copy.type = 'button'; copy.textContent = 'Copy';
    row.appendChild(out); row.appendChild(copy);
    box.appendChild(row);

    const open = document.createElement('button');
    open.className = 'full small primary'; open.type = 'button'; open.style.marginTop = '8px';
    open.textContent = 'Open Client Scorecard ↗';
    box.appendChild(open);

    const note = document.createElement('div');
    note.style.cssText = 'font-size:11px;opacity:.6;margin-top:6px;';
    note.textContent = 'Same live scorecard, shown with the client\'s own name, logo and web address. Share this link with the client.';
    box.appendChild(note);

    const current = () => clientUrl(list[+sel.value].domain, input.value);
    const refresh = () => { out.value = current(); };
    sel.addEventListener('change', () => { try{ localStorage.setItem(KEY, list[+sel.value].slug); }catch(e){} refresh(); });
    copy.addEventListener('click', () => {
      const url = current(); if(!url) return;
      out.select();
      if(navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(() => toast('Client link copied'), () => document.execCommand('copy'));
      else document.execCommand('copy');
    });
    open.addEventListener('click', () => { const url = current(); if(url) window.open(url, '_blank'); });

    card.appendChild(box);
    refresh();
    // the panel fills its own link in by code (no event), so keep ours in step
    setInterval(refresh, 1000);
  }

  function init(){
    const card = document.getElementById('card-scorecard-link');
    const input = document.getElementById('scorecard-link');
    if(!card || !input) return;
    fetch('/api/whitelabel/clients', { cache: 'no-store' })
      .then(r => r.ok ? r.json() : [])
      .then(list => { if(Array.isArray(list) && list.length) build(card, input, list); })
      .catch(() => {});
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
