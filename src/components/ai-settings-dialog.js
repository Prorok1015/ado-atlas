// AI settings dialog (AISettingsDialog): which model every AI feature uses (Chrome's on-device
// Gemini Nano or one of up to 4 bring-your-own-key cloud connections), the connections' keys and
// models, key verification, the on-device model download, and legacy custom-endpoint connections
// (shown read-only with Delete; the registry never registers them). Opened from the settings menu
// (app.js), the AI search provider pill and the AI text editor.
// Reads at call time: aiProviderRegistry, CustomCloudProvider, LayerManager, customConfirm, htmlEsc,
// i18n, updateAIFilterButtonState. Storage: chrome.storage.local ai_custom_providers (holds API
// keys, so never App.prefs) and ai_selected_provider. Loads after the AI providers, before
// ai-search-dialog.js.
(function (global) {
  'use strict';

  const L = (k, fallback, p) => (global.i18n ? global.i18n.t(k, fallback, p) : String(fallback).replace(/\{(\w+)\}/g, (m, x) => (p && p[x] != null ? p[x] : m)));
  const CHROME_ID = 'chrome-prompt-api';
  const MAX_CONNECTIONS = 4;

  const DEFAULT_GEMINI_MODELS = ['gemini-3.1-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.0-pro-exp', 'gemini-1.5-flash', 'gemini-1.5-pro'];
  const DEFAULT_OPENAI_MODELS = ['gpt-4o-mini', 'gpt-4o', 'o1-mini', 'o1', 'o3-mini'];
  const KEY_PAGES = {
    gemini: { url: 'https://aistudio.google.com/', name: 'Google AI Studio' },
    openai: { url: 'https://platform.openai.com/api-keys', name: 'OpenAI API Keys' },
  };

  let overlay = null;
  const el = {};
  let connections = [];      // working copy of ai_custom_providers, saved on Save
  let selectedId = null;     // item shown in the right pane (CHROME_ID or a connection id)
  let inUseId = CHROME_ID;   // model used by AI features, saved on Save
  let deviceStatus = 'checking';
  let downloading = null;    // { pct } while the on-device model downloads
  const savedListeners = [];

  const storage = () => (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) ? chrome.storage.local : null;
  const unsupported = p => !!(global.CustomCloudProvider && global.CustomCloudProvider.hasUnsupportedEndpoint(p));

  function requestHostPermission(baseUrl) {
    if (typeof chrome === 'undefined' || !chrome.permissions) return Promise.resolve(true);
    return new Promise(resolve => {
      chrome.permissions.request({ origins: [`${baseUrl}/*`] }, resolve);
    });
  }

  function apiError(status, text) {
    let msg = text;
    try {
      const parsed = JSON.parse(text);
      if (parsed.error && parsed.error.message) msg = parsed.error.message;
    } catch (e) { /* not JSON: keep the raw text */ }
    return new Error(`API returned status ${status}: ${msg}`);
  }

  async function testConnection(type, apiKey) {
    const baseUrl = global.CustomCloudProvider.baseUrlFor(type);
    let granted;
    try {
      granted = await requestHostPermission(baseUrl);
    } catch (err) {
      throw new Error(`Failed to request host permission: ${err.message}`);
    }
    if (!granted) {
      throw new Error(`Failed to request host permission: Permission to connect to ${new URL(baseUrl).host} was not granted.`);
    }

    const url = `${baseUrl}/v1/models`;
    const headers = { 'Content-Type': 'application/json' };
    if (type === 'openai') headers['Authorization'] = `Bearer ${apiKey}`;
    else headers['x-goog-api-key'] = apiKey;

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      return new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ action: 'fetchCloudAI', url, method: 'GET', headers }, (response) => {
          if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
          if (!response) { reject(new Error("No response received from background script")); return; }
          if (response.status !== 200) { reject(apiError(response.status, response.text)); return; }
          try { resolve(JSON.parse(response.text)); } catch (e) { reject(new Error("Failed to parse API JSON response")); }
        });
      });
    }
    const res = await fetch(url, { method: 'GET', headers });
    if (!res.ok) throw apiError(res.status, await res.text());
    return res.json();
  }

  function modelsFrom(type, result) {
    if (type === 'openai') {
      return (result && Array.isArray(result.data) ? result.data : [])
        .map(m => m.id)
        .filter(id => id.includes('gpt') || id.includes('o1') || id.includes('o3') || id.includes('claude'));
    }
    return (result && Array.isArray(result.models) ? result.models : [])
      .map(m => { const name = m.name || ''; return name.startsWith('models/') ? name.substring(7) : name; })
      .filter(name => name.includes('gemini') || name.includes('learnlm'));
  }

  function chromeProvider() {
    const reg = global.aiProviderRegistry;
    return reg ? reg.providers.find(p => p.id === CHROME_ID) : null;
  }

  // ---- DOM -----------------------------------------------------------------------------------

  function initDOM() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.id = 'ai-settings-modal';
    overlay.className = 'ai-set-overlay';
    overlay.hidden = true;
    overlay.innerHTML = `
      <div class="ai-set-box" id="ai-set-box" role="dialog" aria-modal="true" aria-labelledby="ai-set-title">
        <div class="ais-head">
          <ui-icon name="sparkles" class="ais-spark"></ui-icon>
          <h2 id="ai-set-title" data-i18n="ai.settings.title">AI settings</h2>
          <span class="ai-beta-badge-text" data-i18n="ai.beta">BETA</span>
          <button type="button" class="ais-x" data-act="close" data-i18n-aria-label="common.close" aria-label="Close"><ui-icon name="x"></ui-icon></button>
        </div>
        <p class="ais-sub" data-i18n="ai.settings.subtitle">Pick the model every AI feature in ADO Atlas uses. API keys stay in this browser.</p>
        <div class="ai-set-main">
          <div class="ai-set-list">
            <span class="ais-lbl" data-i18n="ai.settings.models">Models</span>
            <div class="ai-set-items" id="ai-set-items"></div>
            <button type="button" class="btn ai-set-add" id="ai-set-add"><ui-icon name="plus"></ui-icon> <span data-i18n="ai.settings.addConnection">Add cloud connection</span></button>
          </div>
          <div class="ai-set-pane" id="ai-set-pane">
            <div id="ai-set-device" hidden>
              <h3 class="ai-set-h" data-i18n="ai.settings.onDevice">On this device</h3>
              <p class="ai-set-desc" data-i18n="ai.settings.onDeviceDesc">Chrome’s built-in Gemini Nano. Free and private: your text never leaves this computer. Needs a one-time model download.</p>
              <div class="ai-set-status" id="ai-set-device-status" role="status" aria-live="polite"></div>
              <progress class="ais-track" id="ai-set-device-progress" max="100" value="0" hidden></progress>
              <div class="ai-set-acts">
                <button type="button" class="btn" id="ai-set-download" hidden><ui-icon name="download"></ui-icon> <span data-i18n="ai.settings.download">Download model</span></button>
                <button type="button" class="btn ai-set-use" data-act="use"></button>
              </div>
            </div>
            <div id="ai-set-conn" hidden>
              <div class="ai-set-notice" id="ai-set-unsupported" hidden data-i18n="ai.settings.unsupportedEndpoint">This connection uses a custom API endpoint, which is no longer supported. Only Google Gemini and OpenAI are available. Delete this connection and add a new one.</div>
              <label for="ai-set-name" data-i18n="ai.settings.connName">Connection name</label>
              <input type="text" id="ai-set-name" data-i18n-placeholder="ai.settings.connNamePlaceholder" placeholder="e.g. My Gemini Connection">
              <label for="ai-set-type" data-i18n="ai.settings.cloudType">Provider</label>
              <select id="ai-set-type">
                <option value="gemini" data-i18n="ai.settings.cloudType.gemini">Google Gemini API</option>
                <option value="openai" data-i18n="ai.settings.cloudType.openai">OpenAI</option>
              </select>
              <label for="ai-set-key" data-i18n="ai.settings.apiKey">API key</label>
              <div class="ai-set-row">
                <input type="password" id="ai-set-key" autocomplete="off" data-i18n-placeholder="ai.settings.apiKeyPlaceholder" placeholder="Paste your API key here">
                <button type="button" class="btn" id="ai-set-verify" data-i18n="ai.settings.verify">Verify</button>
              </div>
              <div class="ai-set-hint" id="ai-set-key-hint"></div>
              <div class="ai-set-msg" id="ai-set-verify-msg" role="status" aria-live="polite"></div>
              <label for="ai-set-model" data-i18n="ai.settings.modelName">Model</label>
              <input type="text" id="ai-set-model" list="ai-set-models" data-i18n-placeholder="ai.settings.modelPlaceholder" placeholder="e.g. gemini-3.1-flash-lite">
              <datalist id="ai-set-models"></datalist>
              <div class="ai-set-acts">
                <button type="button" class="btn ais-danger" id="ai-set-delete" data-i18n="ai.settings.deleteConnection">Delete connection</button>
                <span class="ais-grow"></span>
                <button type="button" class="btn ai-set-use" data-act="use"></button>
              </div>
            </div>
          </div>
        </div>
        <div class="ais-foot">
          <span class="ais-grow"></span>
          <button type="button" class="btn" data-act="close" data-i18n="common.cancel">Cancel</button>
          <button type="button" class="btn save" id="ai-set-save" data-i18n="ai.settings.saveConfig">Save</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    for (const [k, id] of Object.entries({
      items: 'ai-set-items', add: 'ai-set-add', device: 'ai-set-device', deviceStatus: 'ai-set-device-status',
      deviceProgress: 'ai-set-device-progress', download: 'ai-set-download', conn: 'ai-set-conn',
      unsupported: 'ai-set-unsupported', name: 'ai-set-name', type: 'ai-set-type', key: 'ai-set-key',
      verify: 'ai-set-verify', keyHint: 'ai-set-key-hint', verifyMsg: 'ai-set-verify-msg', model: 'ai-set-model',
      models: 'ai-set-models', del: 'ai-set-delete', save: 'ai-set-save',
    })) el[k] = document.getElementById(id);

    overlay.addEventListener('click', e => {
      if (e.target === overlay) { close(); return; }
      const act = e.target.closest('[data-act]');
      if (!act) return;
      if (act.dataset.act === 'close') close();
      else if (act.dataset.act === 'use') { inUseId = selectedId; renderList(); renderPane(); }
    });
    overlay.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    });
    el.items.addEventListener('click', e => {
      const item = e.target.closest('[data-id]');
      if (!item || item.dataset.id === selectedId) return;
      saveForm();
      selectedId = item.dataset.id;
      renderList();
      renderPane();
    });
    el.type.addEventListener('change', () => {
      const def = el.type.value === 'openai' ? 'gpt-4o-mini' : 'gemini-3.1-flash-lite';
      const other = el.type.value === 'openai' ? 'gemini-3.1-flash-lite' : 'gpt-4o-mini';
      if (!el.model.value.trim() || el.model.value === other) el.model.value = def;
      setModels(el.type.value === 'openai' ? DEFAULT_OPENAI_MODELS : DEFAULT_GEMINI_MODELS);
      renderKeyHint();
    });
    el.add.addEventListener('click', addConnection);
    el.del.addEventListener('click', deleteConnection);
    el.verify.addEventListener('click', verifyKey);
    el.download.addEventListener('click', downloadModel);
    el.save.addEventListener('click', save);

    if (global.i18n) {
      global.i18n.applyDOM(overlay);
      global.i18n.onChange(() => {
        global.i18n.applyDOM(overlay);
        if (!overlay.hidden) { renderList(); renderPane(); }
      });
    }
  }

  function setModels(list) {
    el.models.replaceChildren(...list.map(m => { const o = document.createElement('option'); o.value = m; return o; }));
  }

  function renderKeyHint() {
    const page = KEY_PAGES[el.type.value] || KEY_PAGES.gemini;
    const [before, after] = L('ai.settings.keyHint', 'Get your API key at {link}.').split('{link}');
    const a = document.createElement('a');
    a.href = page.url;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = page.name;
    el.keyHint.replaceChildren(before || '', a, after || '');
  }

  function deviceStatusText() {
    if (downloading) return L('ai.settings.downloading', 'Downloading… {pct}%', { pct: downloading.pct });
    return {
      checking: L('ai.tab.nano.checking', 'Checking…'),
      available: L('ai.tab.nano.available', 'Available'),
      downloadable: L('ai.settings.deviceDownloadable', 'Ready to download (about 22 MB, about 250 MB unpacked)'),
      downloading: L('ai.tab.nano.downloading', 'Downloading…'),
      unsupported: L('ai.settings.deviceUnsupported', 'Not available in this browser or on this device. Use a cloud connection instead.'),
    }[deviceStatus] || deviceStatus;
  }

  function itemHtml(key, name, sub, state) {
    const sel = key === selectedId;
    return `<button type="button" class="ai-set-item${sel ? ' sel' : ''}" data-id="${htmlEsc(key)}" aria-pressed="${sel}">
      <span class="ai-set-item-name"><span class="ais-dot ${state}"></span>${htmlEsc(name)}${key === inUseId ? ` <span class="ai-set-inuse">${htmlEsc(L('ai.settings.inUse', 'In use'))}</span>` : ''}</span>
      <span class="ai-set-item-sub">${htmlEsc(sub)}</span>
    </button>`;
  }

  function renderList() {
    const devState = deviceStatus === 'available' ? 'ok' : deviceStatus === 'unsupported' ? 'err' : 'warn';
    let html = itemHtml(CHROME_ID, L('ai.settings.onDevice', 'On this device'), `Gemini Nano · ${deviceStatusText()}`, devState);
    for (const p of connections) {
      const bad = unsupported(p);
      const status = bad ? L('ai.tab.byok.customEndpoint', 'Custom endpoint')
        : p.apiKey ? L('ai.settings.badge.configured', 'Configured') : L('ai.settings.badge.unconfigured', 'No API key');
      const kind = p.providerType === 'openai' ? 'OpenAI' : 'Gemini';
      const key = p.id;
      html += itemHtml(key, p.displayName || '', `${kind} · ${p.modelName || ''} · ${status}`, bad ? 'err' : p.apiKey ? 'ok' : 'warn');
    }
    el.items.innerHTML = html;
    const full = connections.length >= MAX_CONNECTIONS;
    el.add.disabled = full;
    el.add.title = full ? L('ai.settings.maxConnections', 'Maximum of 4 custom connections reached') : '';
  }

  function renderUseButtons(usable) {
    for (const b of overlay.querySelectorAll('.ai-set-use')) {
      const inUse = selectedId === inUseId;
      b.textContent = inUse ? L('ai.settings.inUse', 'In use') : L('ai.settings.useThis', 'Use this model');
      b.classList.toggle('save', !inUse);
      b.disabled = inUse || !usable;
    }
  }

  function renderPane() {
    const isDevice = selectedId === CHROME_ID;
    el.device.hidden = !isDevice;
    el.conn.hidden = isDevice || !selectedId;
    if (isDevice) {
      el.deviceStatus.textContent = deviceStatusText();
      el.deviceStatus.className = 'ai-set-status ' + (deviceStatus === 'unsupported' ? 'err' : deviceStatus === 'available' ? 'ok' : '');
      el.deviceProgress.hidden = !downloading;
      if (downloading) el.deviceProgress.value = downloading.pct;
      el.download.hidden = downloading || deviceStatus !== 'downloadable';
      renderUseButtons(deviceStatus !== 'unsupported');
      return;
    }
    const p = connections.find(c => c.id === selectedId);
    if (!p) return;
    const bad = unsupported(p);
    el.name.value = p.displayName || '';
    el.type.value = p.providerType || 'gemini';
    el.key.value = p.apiKey || '';
    el.model.value = p.modelName || '';
    el.verifyMsg.textContent = '';
    el.verifyMsg.className = 'ai-set-msg';
    setModels(p.providerType === 'openai' ? DEFAULT_OPENAI_MODELS : DEFAULT_GEMINI_MODELS);
    el.unsupported.hidden = !bad;
    for (const x of [el.name, el.type, el.key, el.verify, el.model]) x.disabled = bad;
    renderKeyHint();
    renderUseButtons(!bad);
  }

  // The form edits the selected connection in place; Save persists the whole list.
  function saveForm() {
    const p = connections.find(c => c.id === selectedId);
    if (!p || unsupported(p)) return;
    p.displayName = el.name.value.trim() || L('ai.settings.untitledConnection', 'Untitled connection');
    p.providerType = el.type.value;
    p.apiKey = el.key.value.trim();
    delete p.endpoint;
    p.modelName = el.model.value.trim() || (p.providerType === 'openai' ? 'gpt-4o-mini' : 'gemini-3.1-flash-lite');
  }

  function addConnection() {
    if (connections.length >= MAX_CONNECTIONS) return;
    saveForm();
    const key = `custom-cloud-${Date.now()}`;
    connections.push({ id: key, displayName: L('ai.settings.newConnection', 'New connection'), providerType: 'gemini', apiKey: '', modelName: 'gemini-3.1-flash-lite', isEnabled: true });
    selectedId = key;
    renderList();
    renderPane();
    el.name.focus();
  }

  async function deleteConnection() {
    const p = connections.find(c => c.id === selectedId);
    if (!p) return;
    const msg = L('ai.settings.confirmDelete', 'Delete connection "{name}"?', { name: p.displayName });
    const ok = global.customConfirm ? await global.customConfirm(msg, L('ai.settings.confirmDeleteTitle', 'Confirm Delete')) : false;
    if (!ok) return;
    connections = connections.filter(c => c.id !== p.id);
    if (inUseId === p.id) inUseId = CHROME_ID;
    selectedId = connections.length ? connections[0].id : CHROME_ID;
    renderList();
    renderPane();
  }

  async function verifyKey() {
    const type = el.type.value;
    const apiKey = el.key.value.trim();
    const say = (text, cls) => { el.verifyMsg.textContent = text; el.verifyMsg.className = 'ai-set-msg ' + (cls || ''); };
    if (!apiKey) { say(L('ai.settings.enterKeyFirst', 'Please enter an API Key first.'), 'err'); return; }
    say(L('ai.settings.verifying', 'Verifying connection...'));
    try {
      const models = modelsFrom(type, await testConnection(type, apiKey));
      if (!models.length) { say(L('ai.settings.connectedNoModels', 'Connected, but no matching models were found.'), 'warn'); return; }
      models.sort();
      setModels(models);
      say(L('ai.settings.connectedModels', 'Connected! {count} models loaded. Select from the list or type.', { count: models.length }), 'ok');
    } catch (err) {
      say(L('ai.settings.verifyFailed', 'Verification failed: {error}', { error: err.message }), 'err');
    }
  }

  async function refreshDeviceStatus() {
    const p = chromeProvider();
    try {
      deviceStatus = p && p.isSupported() ? await p.getAvailability() : 'unsupported';
    } catch (e) {
      deviceStatus = 'unsupported';
    }
    if (overlay && !overlay.hidden) { renderList(); renderPane(); }
  }

  async function downloadModel() {
    const p = chromeProvider();
    if (!p || downloading) return;
    downloading = { pct: 0 };
    renderPane();
    try {
      await p.ensureReady(progress => {
        downloading = { pct: Math.round(progress * 100) };
        if (!overlay.hidden) { renderPane(); renderList(); }
      });
    } catch (e) {
      el.deviceStatus.textContent = L('ai.status.modelDownloadFailed', 'Model download failed: {error}', { error: e.message });
    } finally {
      downloading = null;
    }
    await refreshDeviceStatus();
    if (global.aiProviderRegistry) global.aiProviderRegistry.notifyAvailabilityChange(deviceStatus);
  }

  async function save() {
    saveForm();
    const baseUrls = new Set(connections.filter(p => !unsupported(p)).map(p => global.CustomCloudProvider.baseUrlFor(p.providerType)));
    for (const baseUrl of baseUrls) {
      try {
        await requestHostPermission(baseUrl);
      } catch (e) {
        console.error("Failed to request permission for", baseUrl, e);
      }
    }
    const st = storage();
    if (st) {
      await st.set({ ai_custom_providers: connections });
      const usable = connections.filter(p => !unsupported(p));
      const chosen = inUseId === CHROME_ID || usable.some(p => p.id === inUseId) ? inUseId : (usable[0] ? usable[0].id : CHROME_ID);
      await st.set({ ai_selected_provider: chosen });
    }
    if (global.aiProviderRegistry) await global.aiProviderRegistry.reloadCustomProviders();
    close();
    if (typeof global.updateAIFilterButtonState === 'function') global.updateAIFilterButtonState();
    for (const fn of savedListeners) {
      try { fn(); } catch (e) { console.error('AI settings listener failed:', e); }
    }
  }

  async function open() {
    initDOM();
    const st = storage();
    const data = st ? await st.get(['ai_custom_providers', 'ai_selected_provider']) : {};
    connections = (data.ai_custom_providers || []).map(c => ({ ...c }));
    inUseId = data.ai_selected_provider || CHROME_ID;
    if (inUseId !== CHROME_ID && !connections.some(c => c.id === inUseId)) inUseId = CHROME_ID;
    selectedId = inUseId;
    deviceStatus = 'checking';
    overlay.hidden = false;
    renderList();
    renderPane();
    if (global.LayerManager) global.LayerManager.open(overlay);
    refreshDeviceStatus();
  }

  function close() {
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    if (global.LayerManager) global.LayerManager.close(overlay);
  }

  global.AISettingsDialog = {
    open,
    close,
    // Called after Save, so open AI surfaces can pick up the new model.
    onSaved(fn) { if (typeof fn === 'function') savedListeners.push(fn); },
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
