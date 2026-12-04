(function (global) {
  'use strict';

  // RoadmapPanel: a read-only "Roadmap & ideas" modal listing every feature that is not
  // built yet (ProCatalog.roadmap()), grouped by category, plus a way to ask the author
  // for one. No tiers, no prices: billing is paused and the Web Store rejects listings
  // that advertise features which do not work.

  const L = (k, p, fallback) => (typeof global.i18n !== 'undefined' && global.i18n)
    ? global.i18n.t(k, p)
    : (fallback != null ? fallback : k);

  let built = false;
  let backdropEl = null;
  let panelEl = null;

  function contactEmail() {
    return (global.App && global.App.const && global.App.const.CONTACT_EMAIL) || '';
  }

  function injectStyles() {
    if (document.getElementById('roadmap-panel-styles')) return;
    const style = document.createElement('style');
    style.id = 'roadmap-panel-styles';
    style.textContent = `
      .rm-backdrop{position:fixed;inset:0;background:rgba(8,10,18,.55);backdrop-filter:blur(4px);display:none;align-items:center;justify-content:center;}
      .rm-backdrop.show{display:flex;}
      .rm-panel{position:relative;width:min(880px,94vw);max-height:90vh;display:flex;flex-direction:column;overflow:hidden;border-radius:16px;color:var(--txt);
        background:linear-gradient(160deg,var(--panel) 0%,var(--panel2) 100%);
        border:1px solid var(--line);box-shadow:0 24px 70px rgba(0,0,0,.45);font-family:inherit;padding:0;}
      /* Title + close stay put; only the list scrolls (long translations made the last card look cut off). */
      .rm-top{flex:none;padding:26px 56px 4px 28px;}
      .rm-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:6px 28px 26px;
        -webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 22px),transparent);mask-image:linear-gradient(to bottom,#000 calc(100% - 22px),transparent);}
      .rm-head{display:flex;align-items:center;gap:.5em;margin:0 0 4px;}
      .rm-head ui-icon{color:var(--accent);}
      .rm-head h2{font-size:1.2rem;margin:0;font-weight:700;}
      .rm-sub{color:var(--muted);font-size:.86rem;margin:0 0 10px;}
      .rm-contact{font-size:.9rem;margin:0 0 18px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--field);}
      .rm-contact a{color:var(--accent);font-weight:600;}
      .rm-group{margin-bottom:18px;}
      .rm-group-title{display:flex;align-items:center;gap:.45em;font-size:.78rem;font-weight:700;text-transform:uppercase;
        letter-spacing:.06em;color:var(--muted);margin:0 0 10px;}
      .rm-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(238px,1fr));gap:10px;}
      .rm-tile{background:var(--field);border:1px solid var(--line);border-radius:10px;padding:11px 13px;}
      .rm-tile-top{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:3px;}
      .rm-tile-title{font-weight:600;font-size:.9rem;}
      .rm-tile-desc{color:var(--muted);font-size:.78rem;line-height:1.35;}
      .rm-tag{flex:none;font-size:.6rem;font-weight:700;text-transform:uppercase;letter-spacing:.03em;
        padding:.1rem .4rem;border-radius:.35rem;white-space:nowrap;background:var(--panel2);color:var(--muted);border:1px solid var(--line);}
      .rm-close{position:absolute;top:14px;right:16px;z-index:1;background:none;border:none;color:var(--muted);font-size:20px;cursor:pointer;line-height:1;}
      .rm-close:hover{color:var(--txt);}
    `;
    document.head.appendChild(style);
  }

  // Built with DOM nodes, not a translated HTML string, so a translation can never inject
  // markup; the {email} placeholder is swapped for a mailto link.
  function renderContact() {
    const host = panelEl && panelEl.querySelector('.rm-contact');
    if (!host) return;
    const email = contactEmail();
    host.textContent = '';
    host.style.display = email ? '' : 'none';
    if (!email) return;
    const tmpl = L('roadmap.contact', null, 'Need one of these? Email me at {email}');
    const parts = String(tmpl).split('{email}');
    parts.forEach((part, i) => {
      if (part) host.appendChild(document.createTextNode(part));
      if (i < parts.length - 1) {
        const a = document.createElement('a');
        a.href = 'mailto:' + encodeURIComponent(email).replace(/%40/g, '@');
        a.textContent = email;
        host.appendChild(a);
      }
    });
  }

  function build() {
    if (built) return;
    injectStyles();

    backdropEl = document.createElement('div');
    backdropEl.className = 'rm-backdrop';

    panelEl = document.createElement('div');
    panelEl.className = 'rm-panel';
    panelEl.setAttribute('role', 'dialog');
    panelEl.setAttribute('aria-modal', 'true');
    panelEl.setAttribute('aria-labelledby', 'rm-title');

    const groups = global.ProCatalog ? global.ProCatalog.roadmap() : [];
    const groupsHtml = groups.map(g => `
      <div class="rm-group">
        <div class="rm-group-title"><ui-icon name="${g.icon}"></ui-icon><span data-i18n="${g.group}"></span></div>
        <div class="rm-grid">
          ${g.items.map(it => `
            <div class="rm-tile" data-key="${it.key}">
              <div class="rm-tile-top">
                <span class="rm-tile-title" data-i18n="${it.titleKey}"></span>
                <span class="rm-tag" data-i18n="roadmap.planned"></span>
              </div>
              <div class="rm-tile-desc" data-i18n="${it.descKey}"></div>
            </div>`).join('')}
        </div>
      </div>`).join('');

    panelEl.innerHTML = `
      <button class="rm-close" type="button" aria-label="Close" data-i18n-title="common.close" data-i18n-aria-label="common.close">&times;</button>
      <div class="rm-top">
        <div class="rm-head"><ui-icon name="map"></ui-icon><h2 id="rm-title" data-i18n="roadmap.title">Roadmap &amp; ideas</h2></div>
        <p class="rm-sub" data-i18n="roadmap.subtitle">Ideas that are not built yet. No promises on timing.</p>
      </div>
      <div class="rm-scroll">
        <p class="rm-contact"></p>
        ${groupsHtml}
      </div>
    `;
    backdropEl.appendChild(panelEl);
    document.body.appendChild(backdropEl);

    if (global.i18n) {
      global.i18n.applyDOM(panelEl);
      global.i18n.onChange(() => { if (built) { global.i18n.applyDOM(panelEl); renderContact(); } });
    }
    renderContact();

    panelEl.querySelector('.rm-close').addEventListener('click', () => RoadmapPanel.close());
    backdropEl.addEventListener('click', (e) => { if (e.target === backdropEl) RoadmapPanel.close(); });

    built = true;
  }

  const RoadmapPanel = {
    open() {
      build();
      backdropEl.classList.add('show');
      if (global.LayerManager) global.LayerManager.open(panelEl, backdropEl, { isPopover: false });
    },
    close() {
      if (!backdropEl) return;
      backdropEl.classList.remove('show');
      if (global.LayerManager) global.LayerManager.close(panelEl);
    }
  };

  global.RoadmapPanel = RoadmapPanel;

})(typeof globalThis !== 'undefined' ? globalThis : window);
