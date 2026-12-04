(function(global) {
  'use strict';

  // Localized string helper (guarded: degrades to the English fallback if i18n not ready).
  const L = (k, fallback, p) => (typeof window !== 'undefined' && window.i18n) ? window.i18n.t(k, p) : fallback;

  let modalEl = null;
  let textInput = null;
  let submitBtn = null;
  let applyDirectBtn = null;
  let applyDirectly = false;
  let cancelBtn = null;
  let closeBtn = null;
  let progressContainer = null;
  let progressFill = null;
  let progressStatus = null;
  let errorEl = null;
  let activeProvider = null;
  let downloadProgressActive = false;
  let selectedLevel = 'auto';

  // AI Provider settings elements
  let settingsToggleBtn = null;

  // Background states
  let isDialogVisible = false;
  let isSearchingActive = false;
  let currentResult = null;
  let activeRun = null;          // AIShared run of the search in flight: { signal, abort(), timedOut, stopped }
  let lastSubmit = null;         // { query, applyDirectly } for "Try again"
  let stopBtn = null;

  // Background floating card elements
  let backgroundStatusEl = null;
  let backgroundProgressFill = null;
  let backgroundPercentText = null;
  let backgroundStatusText = null;
  let backgroundCloseBtn = null;
  let backgroundActionBtn = null;

  function initDOM() {
    if (modalEl) return;
    selectedLevel = localStorage.getItem('aiSearchReasoningLevel') || 'auto';

    modalEl = document.createElement('div');
    modalEl.id = 'ai-search-modal';
    modalEl.className = 'ai-modal-overlay';
    modalEl.style.display = 'none';

    modalEl.innerHTML = `
      <div class="ai-modal-wrapper" style="position: relative; display: flex; flex-direction: row; align-items: flex-start;">
        <!-- Left Tabs Container -->
        <div id="ai-modal-tabs-container" class="ai-modal-tabs-container"></div>

        <div class="ai-modal-card">
          <div class="ai-modal-header" style="display: flex; justify-content: space-between; align-items: center;">
            <h3 class="ai-modal-title">
              <span class="ai-sparkles-icon" style="color:#a855f7; display:flex; align-items:center;"><ui-icon name="sparkles"></ui-icon></span> <span data-i18n="ai.title">AI Search</span>
              <span class="ai-beta-badge-text" data-i18n="ai.beta">BETA</span>
              <span class="logic-hint" id="ai-search-help-trigger" style="cursor: pointer; display: flex; align-items: center;" data-i18n-tooltip="ai.helpTooltip.nano" data-tooltip-html="<b>Privacy-First On-Device AI</b><br/><br/>This feature runs <b>entirely locally</b> on your machine using Google Chrome's built-in Gemini Nano model.<br/><br/><b>100% Private & Secure:</b> Your queries, dynamic fields, and work item data never leave your browser and are never sent to external servers.">
                <ui-icon name="help"></ui-icon>
              </span>
            </h3>
            <div style="display: flex; align-items: center; gap: 8px;">
              <button id="ai-search-toggle-help-btn" style="background: transparent; border: 1px solid var(--line, #333); border-radius: 4px; color: var(--muted, #aaa); padding: 4px 8px; font-size: 0.72rem; font-weight: 600; cursor: pointer; display: flex; align-items: center; gap: 4px;">
                <span style="display:flex; align-items:center;"><ui-icon name="book"></ui-icon></span> <span id="ai-search-toggle-help-text">Hide Help</span>
              </button>
              <button class="ai-modal-close" id="ai-search-close-btn">&times;</button>
            </div>
          </div>
          <div class="ai-modal-body" style="display:flex; flex-direction:row; gap:20px; padding:20px; align-items:stretch;">
            <div class="ai-main-content" style="flex:1; display:flex; flex-direction:column; gap:16px;">
              <div class="ai-modal-desc" data-i18n="ai.desc">
                Describe what you're looking for in plain language, and AI will configure the search filters for you.
              </div>
              <div class="ai-textarea-wrapper">
                <textarea id="ai-search-text-input" data-i18n-placeholder="ai.inputPlaceholder" placeholder="e.g., active bugs assigned to me created in the last week..." rows="4" maxlength="800"></textarea>
                <div class="ai-char-counter"><span id="ai-char-count">0</span>/800</div>
              </div>

              <div class="ai-reasoning-container">
                <span class="ai-reasoning-label" data-i18n="ai.reasoningDepth">Reasoning Depth:</span>
                <div class="ai-reasoning-options">
                  <button class="ai-reasoning-btn ${selectedLevel === 'auto' ? 'active' : ''}" data-level="auto" data-i18n="ai.reasoning.auto" data-i18n-title="ai.reasoning.autoTitle" title="Automatically chooses the best depth based on query complexity">Auto</button>
                  <button class="ai-reasoning-btn ${selectedLevel === 'fast' ? 'active' : ''}" data-level="fast" data-i18n="ai.reasoning.fast" data-i18n-title="ai.reasoning.fastTitle" title="Fast 1-pass response, best for simple queries">Fast</button>
                  <button class="ai-reasoning-btn ${selectedLevel === 'balanced' ? 'active' : ''}" data-level="balanced" data-i18n="ai.reasoning.balanced" data-i18n-title="ai.reasoning.balancedTitle" title="2-pass schema-filtered. Recommended balance of speed and quality">Balanced</button>
                  <button class="ai-reasoning-btn ${selectedLevel === 'thorough' ? 'active' : ''}" data-level="thorough" data-i18n="ai.reasoning.thorough" data-i18n-title="ai.reasoning.thoroughTitle" title="3-pass reasoning with self-correction. Best for complex logic">Thorough</button>
                </div>
              </div>
              <div class="ai-modal-desc" id="ai-reasoning-note" style="margin-top:-8px; font-size:0.74rem;"></div>

              <div class="ai-progress-container" id="ai-search-progress" style="display: none;">
                <div class="ai-progress-header">
                  <span class="ai-progress-status" id="ai-search-status-text" data-i18n="ai.processing">Processing...</span>
                  <span class="ai-progress-percent" id="ai-search-percent-text">0%</span>
                </div>
                <div class="ai-progress-bar-bg">
                  <div class="ai-progress-bar-fill" id="ai-search-progress-fill" style="width: 0%;"></div>
                </div>
              </div>
              
              <div class="ai-error-message" id="ai-search-error-msg" style="display: none;"></div>
            </div>

            <!-- Right Tutorial Sidebar -->
            <div class="ai-tutorial-sidebar" style="width: 240px; padding-left: 20px; border-left: 1px solid var(--line, #333); display: flex; flex-direction: column; gap: 12px; flex-shrink: 0; box-sizing: border-box;">
              <h4 style="margin: 0; font-size: 0.8rem; font-weight: 700; color: var(--accent, #a855f7); text-transform: uppercase; letter-spacing: 0.5px; display: flex; align-items: center; gap: 6px;">
                <span style="display:inline-flex; align-items:center; color:#a855f7;"><ui-icon name="sparkles"></ui-icon></span> <span data-i18n="ai.howToSearch">How to search</span>
              </h4>
              <div style="font-size: 0.76rem; line-height: 1.45; color: var(--muted, #aaa); display: flex; flex-direction: column; gap: 10px;">
                <div data-i18n="ai.help.intro">
                  Describe your request in natural language. AI will resolve dates, paths, fields, and assignees.
                </div>
                <div style="background: rgba(255,255,255,0.02); border: 1px solid var(--line, #333); padding: 8px 10px; border-radius: 6px; display: flex; flex-direction: column; gap: 6px;">
                  <strong style="color: var(--txt);" data-i18n="ai.help.examplesTitle">Examples (Click to try):</strong>
                  <div style="display: flex; flex-direction: column; gap: 6px;">
                    <div>• <span class="example-link" data-i18n="ai.help.example1">active bugs assigned to me created in the last 2 weeks</span></div>
                    <div>• <span class="example-link" data-i18n="ai.help.example2">resolved user stories in Sprint 15 or 16</span></div>
                    <div>• <span class="example-link" data-i18n="ai.help.example3">tasks for Alex and me with high priority</span></div>
                  </div>
                </div>
                <div data-i18n-html="ai.help.multilingual">
                  <strong>Multilingual:</strong> Write in English, Russian, French, etc. Roster names are mapped automatically.
                </div>
              </div>
            </div>
          </div>
          <div class="ai-modal-footer" style="display: flex; gap: 8px; justify-content: flex-end; padding: 16px 20px; border-top: 1px solid var(--line, #333);">
            <button class="btn btn-secondary" id="ai-search-stop-btn" data-i18n="ai.search.stop" style="display:none;">Stop</button>
            <button class="btn btn-secondary" id="ai-search-cancel-btn" data-i18n="common.cancel">Cancel</button>
            <button class="btn btn-primary" id="ai-search-submit-btn" data-i18n="ai.search" disabled>Search</button>
            <button class="btn btn-primary" id="ai-search-apply-direct-btn" style="background: linear-gradient(135deg, #7209b7, #3f37c9); border-color: #560bad;" data-i18n="ai.applyDirectly" disabled>Apply directly</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modalEl);

    // Initialize floating background status card
    backgroundStatusEl = document.createElement('div');
    backgroundStatusEl.id = 'ai-background-status';
    backgroundStatusEl.className = 'ai-background-card';
    backgroundStatusEl.style.display = 'none';
    backgroundStatusEl.innerHTML = `
      <div class="ai-bg-header">
        <span class="ai-bg-title" style="display:flex; align-items:center; gap:6px;"><span style="color:#a855f7; display:flex; align-items:center;"><ui-icon name="sparkles"></ui-icon></span> <span data-i18n="ai.bg.title">AI Search Task</span></span>
        <button class="ai-bg-close-btn" id="ai-bg-close-btn">&times;</button>
      </div>
      <div class="ai-bg-body">
        <div class="ai-bg-status-row">
          <span class="ai-bg-status-text" id="ai-bg-status-text" data-i18n="ai.processing">Processing...</span>
          <span class="ai-bg-percent" id="ai-bg-percent">0%</span>
        </div>
        <div class="ai-bg-progress-bar-bg">
          <div class="ai-bg-progress-bar-fill" id="ai-bg-progress-fill" style="width: 0%;"></div>
        </div>
      </div>
      <div class="ai-bg-footer" style="display: none; justify-content: flex-end; gap: 6px; margin-top: 8px;">
        <button class="btn btn-secondary btn-sm" id="ai-bg-stop-btn" style="padding:2px 8px; font-size:0.75rem; display:none;" data-i18n="ai.search.stop">Stop</button>
        <button class="btn btn-secondary btn-sm" id="ai-bg-dismiss-btn" style="padding:2px 8px; font-size:0.75rem;" data-i18n="ai.bg.dismiss">Dismiss</button>
        <button class="btn btn-primary btn-sm" id="ai-bg-action-btn" style="padding:2px 8px; font-size:0.75rem; background:#7209b7; border-color:#7209b7;" data-i18n="ai.bg.viewFilters">View Filters</button>
      </div>
    `;
    document.body.appendChild(backgroundStatusEl);

    textInput = document.getElementById('ai-search-text-input');
    submitBtn = document.getElementById('ai-search-submit-btn');
    applyDirectBtn = document.getElementById('ai-search-apply-direct-btn');
    cancelBtn = document.getElementById('ai-search-cancel-btn');
    stopBtn = document.getElementById('ai-search-stop-btn');
    closeBtn = document.getElementById('ai-search-close-btn');
    progressContainer = document.getElementById('ai-search-progress');
    progressFill = document.getElementById('ai-search-progress-fill');
    progressStatus = document.getElementById('ai-search-status-text');
    errorEl = document.getElementById('ai-search-error-msg');

    // Bind settings panel variables
    settingsToggleBtn = document.getElementById('ai-settings-toggle-btn');

    backgroundProgressFill = document.getElementById('ai-bg-progress-fill');
    backgroundPercentText = document.getElementById('ai-bg-percent');
    backgroundStatusText = document.getElementById('ai-bg-status-text');
    backgroundCloseBtn = document.getElementById('ai-bg-close-btn');
    backgroundActionBtn = document.getElementById('ai-bg-action-btn');
    const backgroundDismissBtn = document.getElementById('ai-bg-dismiss-btn');

    // Bind event handlers
    textInput.addEventListener('input', handleTextInput);
    textInput.addEventListener('keydown', handleKeyDown);
    
    submitBtn.addEventListener('click', () => {
      applyDirectly = false;
      handleSubmit();
    });
    applyDirectBtn.addEventListener('click', () => {
      applyDirectly = true;
      handleSubmit();
    });



    // While a search runs, closing = minimizing: the search continues and the card tracks it.
    cancelBtn.addEventListener('click', close);
    closeBtn.addEventListener('click', close);
    stopBtn.addEventListener('click', stopSearch);
    modalEl.addEventListener('click', (e) => {
      if (e.target === modalEl) close();
    });
    // The textarea is disabled during a search, so Escape (= Minimize) is caught at document level.
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !isDialogVisible || e.defaultPrevented) return;
      const a = document.activeElement;
      if (a === textInput || !(a === document.body || modalEl.contains(a))) return;
      e.preventDefault();
      close();
    });

    // Settings Panel Trigger
    if (settingsToggleBtn) {
      settingsToggleBtn.addEventListener('click', () => {
        if (global.AISettingsDialog) {
          global.AISettingsDialog.open();
        }
      });
    }

    // Bind reasoning selector buttons
    const reasoningBtns = modalEl.querySelectorAll('.ai-reasoning-btn');
    reasoningBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        reasoningBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        selectedLevel = btn.getAttribute('data-level');
        localStorage.setItem('aiSearchReasoningLevel', selectedLevel);
        updateReasoningNote();
      });
    });
    // Bind example links to fill input
    const exampleLinks = modalEl.querySelectorAll('.example-link');
    exampleLinks.forEach(link => {
      link.addEventListener('click', () => {
        textInput.value = link.textContent;
        handleTextInput();
        textInput.focus();
      });
    });
    // Hover tooltip binding using global logic-tooltip element
    const helpTrigger = document.getElementById('ai-search-help-trigger');
    let globalTooltip = document.getElementById('fb-global-logic-tooltip');
    if (!globalTooltip) {
      globalTooltip = document.createElement('div');
      globalTooltip.id = 'fb-global-logic-tooltip';
      globalTooltip.className = 'logic-tooltip';
      globalTooltip.style.display = 'none';
      document.body.appendChild(globalTooltip);
    }

    if (helpTrigger) {
      helpTrigger.onmouseenter = () => {
        if (window.LayerManager) {
          globalTooltip.innerHTML = helpTrigger.getAttribute('data-tooltip-html');
          const rect = helpTrigger.getBoundingClientRect();
          globalTooltip.style.position = 'absolute';
          globalTooltip.style.top = (rect.bottom + window.scrollY + 6) + 'px';
          globalTooltip.style.left = (rect.left + window.scrollX - 10) + 'px';
          globalTooltip.style.display = 'block';
          window.LayerManager.open(globalTooltip, helpTrigger, { isPopover: true, direction: 'bottom' });
        }
      };
      helpTrigger.onmouseleave = () => {
        if (window.LayerManager) {
          globalTooltip.style.display = 'none';
          window.LayerManager.close(globalTooltip);
        }
      };
    }

    // Setup help sidebar toggle preference
    let hideHelp = localStorage.getItem('aiSearchHideHelp') === 'true';

    function updateHelpLayout() {
      const sidebar = modalEl.querySelector('.ai-tutorial-sidebar');
      const card = modalEl.querySelector('.ai-modal-card');
      const toggleText = document.getElementById('ai-search-toggle-help-text');
      const toggleBtn = document.getElementById('ai-search-toggle-help-btn');
      
      if (hideHelp) {
        if (sidebar) sidebar.style.display = 'none';
        if (card) card.style.width = '480px';
        if (toggleText) toggleText.textContent = L('ai.showHelp', 'Show Help');
        if (toggleBtn) {
          toggleBtn.style.borderColor = 'var(--line, #333)';
          toggleBtn.style.color = 'var(--muted, #aaa)';
        }
      } else {
        if (sidebar) sidebar.style.display = 'flex';
        if (card) card.style.width = '720px';
        if (toggleText) toggleText.textContent = L('ai.hideHelp', 'Hide Help');
        if (toggleBtn) {
          toggleBtn.style.borderColor = 'var(--accent, #a855f7)';
          toggleBtn.style.color = 'var(--accent, #a855f7)';
        }
      }
    }

    // Apply layout on load
    updateHelpLayout();

    const toggleHelpBtn = document.getElementById('ai-search-toggle-help-btn');
    if (toggleHelpBtn) {
      toggleHelpBtn.addEventListener('click', () => {
        hideHelp = !hideHelp;
        localStorage.setItem('aiSearchHideHelp', hideHelp ? 'true' : 'false');
        updateHelpLayout();
      });
    }

    backgroundCloseBtn.onclick = () => {
      backgroundStatusEl.style.display = 'none';
    };
    document.getElementById('ai-bg-stop-btn').onclick = stopSearch;
    backgroundDismissBtn.onclick = () => {
      backgroundStatusEl.style.display = 'none';
      currentResult = null;
    };
    backgroundActionBtn.onclick = () => {
      backgroundStatusEl.style.display = 'none';
      if (currentResult) {
        const result = currentResult;
        currentResult = null;
        showWarnings(result);
        localStorage.removeItem('fbDraftFilter');
        global.FilterBuilderModal.open(result.ir, (newIR) => {
          if (window.filterManager) {
            window.filterManager.setIR(newIR);
          }
        });
      } else if (lastSubmit) {
        retryLastSearch();
      }
    };

    // Translate the freshly built static markup, and re-translate + re-render the
    // dynamic chrome (help toggle, provider tabs/tooltips) when the language switches.
    if (window.i18n) {
      window.i18n.applyDOM(modalEl);
      window.i18n.applyDOM(backgroundStatusEl);
      window.i18n.onChange(() => {
        if (!modalEl) return;
        window.i18n.applyDOM(modalEl);
        window.i18n.applyDOM(backgroundStatusEl);
        if (typeof updateHelpLayout === 'function') updateHelpLayout();
        if (modalEl.style.display !== 'none') {
          updateAvailabilityUI();
        }
      });
    }
  }

  const DEFAULT_GEMINI_MODELS = [
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.0-flash',
    'gemini-2.0-pro-exp',
    'gemini-1.5-flash',
    'gemini-1.5-pro'
  ];

  const DEFAULT_OPENAI_MODELS = [
    'gpt-4o-mini',
    'gpt-4o',
    'o1-mini',
    'o1',
    'o3-mini'
  ];

  let allAvailableModels = [];
  let hideModelDropdown = () => {};

  function requestHostPermission(baseUrl) {
    if (typeof chrome === 'undefined' || !chrome.permissions) return Promise.resolve(true);
    return new Promise(resolve => {
      chrome.permissions.request({ origins: [`${baseUrl}/*`] }, resolve);
    });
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
    if (type === 'openai') {
      headers['Authorization'] = `Bearer ${apiKey}`;
    } else {
      headers['x-goog-api-key'] = apiKey;
    }

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      return new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({
          action: 'fetchCloudAI',
          url,
          method: 'GET',
          headers
        }, (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          if (!response) {
            reject(new Error("No response received from background script"));
            return;
          }
          if (response.status !== 200) {
            let errMsg = response.text;
            try {
              const parsed = JSON.parse(response.text);
              if (parsed.error && parsed.error.message) errMsg = parsed.error.message;
            } catch (e) {}
            reject(new Error(`API returned status ${response.status}: ${errMsg}`));
            return;
          }
          try {
            resolve(JSON.parse(response.text));
          } catch (e) {
            reject(new Error("Failed to parse API JSON response"));
          }
        });
      });
    } else {
      const res = await fetch(url, { method: 'GET', headers });
      if (!res.ok) {
        const text = await res.text();
        let errMsg = text;
        try {
          const parsed = JSON.parse(text);
          if (parsed.error && parsed.error.message) errMsg = parsed.error.message;
        } catch (e) {}
        throw new Error(`API returned status ${res.status}: ${errMsg}`);
      }
      return res.json();
    }
  }

  let localProviders = [];
  let activeLocalId = null;

  let settingsModalEl = null;
  let settingsConnectionsList = null;
  let settingsAddConnBtn = null;
  let settingsFormEmptyState = null;
  let settingsFormContent = null;
  let settingsConnNameInput = null;
  let settingsCloudTypeSelect = null;
  let settingsApiKeyInput = null;
  let settingsTestKeyBtn = null;
  let settingsVerifyStatusEl = null;
  let settingsKeyHintEl = null;
  let settingsUnsupportedNoticeEl = null;
  let settingsModelInput = null;
  let settingsModelDropdown = null;
  let settingsDeleteConnBtn = null;
  let settingsSaveBtn = null;
  let settingsCancelBtn = null;
  let settingsCloseBtn = null;

  function initSettingsDOM() {
    if (settingsModalEl) return;

    settingsModalEl = document.createElement('div');
    settingsModalEl.id = 'ai-settings-modal';
    settingsModalEl.className = 'ai-modal-overlay';
    settingsModalEl.style.display = 'none';

    settingsModalEl.innerHTML = `
      <div class="ai-modal-card ai-settings-modal-card" style="width: 760px; max-width: 95vw;">
        <div class="ai-modal-header">
          <h3 class="ai-modal-title" style="display:flex; align-items:center; gap:6px;">
            <span style="color:#a855f7; display:flex; align-items:center;"><ui-icon name="settings"></ui-icon></span>
            <span data-i18n="ai.settings.title">AI Search Configuration</span> <span class="ai-beta-badge-text" data-i18n="ai.beta">BETA</span>
          </h3>
          <button class="ai-modal-close" id="ai-settings-close-btn">&times;</button>
        </div>
        <div class="ai-settings-container" style="display: flex; flex-direction: row; height: 480px; align-items: stretch; background: var(--panel, #1e1e1e);">
          
          <!-- Left Pane: Connection List -->
          <div class="ai-settings-sidebar" style="width: 220px; border-right: 1px solid var(--line, #333); display: flex; flex-direction: column; padding: 12px; gap: 10px; flex-shrink: 0; box-sizing: border-box;">
            <div style="font-size: 0.75rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; color: var(--muted, #888); margin-bottom: 4px;" data-i18n="ai.settings.connections">API Connections</div>
            <div id="ai-settings-connections-list" style="display: flex; flex-direction: column; gap: 6px; flex: 1; overflow-y: auto;">
              <!-- Connection items rendered here -->
            </div>
            <button class="btn btn-secondary btn-sm" id="ai-settings-add-conn-btn" style="width: 100%; display: flex; align-items: center; justify-content: center; gap: 4px; font-size: 0.78rem; padding: 6px 0; font-weight: 600; border-radius: 6px; cursor: pointer;">
              <span style="display:inline-flex; align-items:center; font-size:1.1em; font-weight: bold;">+</span> <span data-i18n="ai.settings.addConnection">Add Connection</span>
            </button>
          </div>

          <!-- Right Pane: Edit Form -->
          <div class="ai-settings-form-pane" style="flex: 1; display: flex; flex-direction: column; padding: 16px; gap: 14px; overflow-y: auto; box-sizing: border-box;">
            <div id="ai-settings-form-empty-state" style="display: none; flex: 1; align-items: center; justify-content: center; flex-direction: column; color: var(--muted, #888); text-align: center; gap: 8px; height: 100%;">
              <span style="font-size: 1.5rem; opacity: 0.5; color: #a855f7;"><ui-icon name="cloud"></ui-icon></span>
              <span data-i18n="ai.settings.emptyState">No connection selected. Add or select a connection to edit.</span>
            </div>
            <div id="ai-settings-form-content" style="display: flex; flex-direction: column; gap: 12px;">
              <div id="ai-settings-unsupported-notice" style="display:none; font-size: 0.76rem; border: 1px solid #ef4444; color: #ef4444; padding: 8px 10px; border-radius: 8px; line-height: 1.35;" data-i18n="ai.settings.unsupportedEndpoint">This connection uses a custom API endpoint, which is no longer supported. Only Google Gemini and OpenAI are available. Delete this connection and add a new one.</div>
              <div class="ai-settings-instructions" style="font-size: 0.76rem; background: var(--panel2, rgba(255,255,255,0.02)); border: 1px solid var(--line, #333); padding: 8px 10px; border-radius: 8px; color: var(--muted, #aaa); line-height: 1.35; margin-bottom: 2px;" data-i18n="ai.settings.instructions">
                Choose a provider, paste your API key and pick a model. API keys are stored securely in local browser storage.
              </div>

              <div class="ai-settings-row" style="display:flex; flex-direction:column; gap:4px;">
                <label style="font-size:0.82rem; font-weight:600; color:var(--txt);" data-i18n="ai.settings.connName">Connection Name</label>
                <input type="text" id="ai-settings-conn-name" data-i18n-placeholder="ai.settings.connNamePlaceholder" placeholder="e.g. My Gemini Connection" style="padding:6px; background:var(--field, #121212); border:1px solid var(--line, #333); border-radius:4px; color:var(--txt); font-size: 0.85rem;">
              </div>

              <div class="ai-settings-row" style="display:flex; flex-direction:column; gap:4px;">
                <label style="font-size:0.82rem; font-weight:600; color:var(--txt);" data-i18n="ai.settings.cloudType">Cloud Provider Type</label>
                <select id="ai-settings-cloud-type" style="padding:6px; background:var(--field, #121212); border:1px solid var(--line, #333); border-radius:4px; color:var(--txt); font-size: 0.85rem;">
                  <option value="gemini" data-i18n="ai.settings.cloudType.gemini">Google Gemini API</option>
                  <option value="openai" data-i18n="ai.settings.cloudType.openai">OpenAI</option>
                </select>
              </div>

              <div class="ai-settings-row" style="display:flex; flex-direction:column; gap:4px;">
                <label style="font-size:0.82rem; font-weight:600; color:var(--txt);" data-i18n="ai.settings.apiKey">API Key / Token</label>
                <div style="display:flex; gap:6px;">
                  <input type="password" id="ai-settings-api-key" data-i18n-placeholder="ai.settings.apiKeyPlaceholder" placeholder="Paste your API Key here" style="flex:1; padding:6px; background:var(--field, #121212); border:1px solid var(--line, #333); border-radius:4px; color:var(--txt); font-size: 0.85rem;">
                  <button class="btn btn-secondary btn-sm" id="ai-settings-test-key-btn" style="padding:0 10px; font-size:0.75rem; height:28px; border-radius:4px; font-weight:600;" data-i18n="ai.settings.verify">Verify</button>
                </div>
                <div id="ai-settings-key-hint" style="font-size:0.72rem; color:var(--muted, #888); margin-top:2px;"></div>
                <div id="ai-settings-verify-status" style="font-size:0.72rem; display:none; margin-top:2px;"></div>
              </div>

              <div class="ai-settings-row" style="display:flex; flex-direction:column; gap:4px; position:relative;">
                <label style="font-size:0.82rem; font-weight:600; color:var(--txt);" data-i18n="ai.settings.modelName">Model Name</label>
                <div class="f-dropdown-container" style="display:flex; flex-direction:column; width:100%; position:relative;">
                  <input type="text" id="ai-settings-model" data-i18n-placeholder="ai.settings.modelPlaceholder" placeholder="e.g. gemini-3.1-flash-lite" style="width:100%; padding:6px; background:var(--field, #121212); border:1px solid var(--line, #333); border-radius:4px; color:var(--txt); box-sizing:border-box; font-size: 0.85rem;">
                  <div id="ai-settings-model-dropdown" class="f-dropdown" style="display:none; position:absolute; left:0; top:100%; width:100%; max-height:140px; overflow-y:auto; box-sizing:border-box; z-index:9600;"></div>
                </div>
              </div>

              <div style="margin-top: 6px;">
                <button class="btn btn-sm" id="ai-settings-delete-conn-btn" style="background:transparent; border:1px solid #ef4444; color:#ef4444; font-size:0.75rem; padding:4px 10px; border-radius:4px; font-weight:600; display:flex; align-items:center; gap:4px; cursor:pointer;" data-i18n="ai.settings.deleteConnection">
                  Delete Connection
                </button>
              </div>
            </div>

          </div>
        </div>
        <div class="ai-modal-footer" style="display: flex; gap: 8px; justify-content: flex-end; padding: 12px 20px; border-top: 1px solid var(--line, #333); background: var(--panel, #1e1e1e);">
          <button class="btn btn-secondary" id="ai-settings-cancel-btn" data-i18n="common.cancel">Cancel</button>
          <button class="btn btn-primary" id="ai-settings-save-btn" style="background: #7209b7; border-color: #7209b7;" data-i18n="ai.settings.saveConfig">Save Config</button>
        </div>
      </div>
    `;

    document.body.appendChild(settingsModalEl);

    settingsConnectionsList = document.getElementById('ai-settings-connections-list');
    settingsAddConnBtn = document.getElementById('ai-settings-add-conn-btn');
    settingsFormEmptyState = document.getElementById('ai-settings-form-empty-state');
    settingsFormContent = document.getElementById('ai-settings-form-content');
    settingsConnNameInput = document.getElementById('ai-settings-conn-name');
    settingsCloudTypeSelect = document.getElementById('ai-settings-cloud-type');
    settingsApiKeyInput = document.getElementById('ai-settings-api-key');
    settingsTestKeyBtn = document.getElementById('ai-settings-test-key-btn');
    settingsVerifyStatusEl = document.getElementById('ai-settings-verify-status');
    settingsKeyHintEl = document.getElementById('ai-settings-key-hint');
    settingsUnsupportedNoticeEl = document.getElementById('ai-settings-unsupported-notice');
    settingsModelInput = document.getElementById('ai-settings-model');
    
    // Create the dropdown programmatically and append to the overlay backdrop so it escapes form pane clipping
    settingsModelDropdown = document.createElement('div');
    settingsModelDropdown.id = 'ai-settings-model-dropdown';
    settingsModelDropdown.className = 'f-dropdown';
    settingsModelDropdown.style.display = 'none';
    settingsModelDropdown.style.position = 'fixed';
    settingsModelDropdown.style.maxHeight = '140px';
    settingsModelDropdown.style.overflowY = 'auto';
    settingsModelDropdown.style.boxSizing = 'border-box';
    settingsModelDropdown.style.zIndex = '9600';
    settingsModalEl.appendChild(settingsModelDropdown);

    settingsDeleteConnBtn = document.getElementById('ai-settings-delete-conn-btn');
    settingsSaveBtn = document.getElementById('ai-settings-save-btn');
    settingsCancelBtn = document.getElementById('ai-settings-cancel-btn');
    settingsCloseBtn = document.getElementById('ai-settings-close-btn');

    settingsCloudTypeSelect.addEventListener('change', () => {
      if (settingsCloudTypeSelect.value === 'openai') {
        if (!settingsModelInput.value.trim() || settingsModelInput.value === 'gemini-3.1-flash-lite') {
          settingsModelInput.value = 'gpt-4o-mini';
        }
        allAvailableModels = DEFAULT_OPENAI_MODELS;
      } else {
        if (!settingsModelInput.value.trim() || settingsModelInput.value === 'gpt-4o-mini') {
          settingsModelInput.value = 'gemini-3.1-flash-lite';
        }
        allAvailableModels = DEFAULT_GEMINI_MODELS;
      }
      updateKeyHint();
      if (settingsModelDropdown.style.display !== 'none') {
        showModelDropdownImpl();
      }
    });

    settingsAddConnBtn.addEventListener('click', () => {
      if (localProviders.length >= 4) return;
      saveCurrentFormValues();
      const newId = 'custom-cloud-' + Date.now();
      const newConn = {
        id: newId,
        displayName: L('ai.settings.newConnection', 'New Connection'),
        providerType: 'gemini',
        apiKey: '',
        modelName: 'gemini-3.1-flash-lite',
        isEnabled: true
      };
      localProviders.push(newConn);
      activeLocalId = newId;
      renderConnectionsList();
      loadSelectedConnectionToForm();
    });

    settingsDeleteConnBtn.addEventListener('click', async () => {
      const p = localProviders.find(item => item.id === activeLocalId);
      if (!p) return;

      const confirmFn = window.customConfirm || global.customConfirm;
      const confirmMsg = L('ai.settings.confirmDelete', `Delete connection "${p.displayName}"?`, { name: p.displayName });
      const isConfirmed = confirmFn ? await confirmFn(confirmMsg, L('ai.settings.confirmDeleteTitle', 'Confirm Delete')) : confirm(confirmMsg);
      if (!isConfirmed) return;

      localProviders = localProviders.filter(item => item.id !== activeLocalId);
      activeLocalId = localProviders.length > 0 ? localProviders[0].id : null;
      renderConnectionsList();
      loadSelectedConnectionToForm();
    });

    settingsCancelBtn.addEventListener('click', () => {
      AISettingsDialog.close();
    });
    settingsCloseBtn.addEventListener('click', () => {
      AISettingsDialog.close();
    });
    settingsModalEl.addEventListener('click', (e) => {
      if (e.target === settingsModalEl) AISettingsDialog.close();
    });

    function renderModelDropdown(filterText = '') {
      if (!settingsModelDropdown) return;
      settingsModelDropdown.innerHTML = '';
      
      const normalizedQuery = filterText.toLowerCase().trim();
      const filtered = allAvailableModels.filter(m => m.toLowerCase().includes(normalizedQuery));
      
      if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'f-dropdown-item empty';
        empty.textContent = L('ai.settings.noMatchingModels', 'No matching models');
        settingsModelDropdown.appendChild(empty);
      } else {
        filtered.forEach(modelName => {
          const item = document.createElement('div');
          item.className = 'f-dropdown-item';
          item.textContent = modelName;
          
          item.addEventListener('click', (e) => {
            e.stopPropagation();
            settingsModelInput.value = modelName;
            hideModelDropdownImpl();
          });
          settingsModelDropdown.appendChild(item);
        });
      }
    }

    function showModelDropdownImpl() {
      if (!settingsModelDropdown || !settingsModelInput) return;
      renderModelDropdown(settingsModelInput.value);
      
      const rect = settingsModelInput.getBoundingClientRect();
      settingsModelDropdown.style.left = `${rect.left}px`;
      settingsModelDropdown.style.top = `${rect.bottom + 4}px`;
      settingsModelDropdown.style.width = `${rect.width}px`;
      settingsModelDropdown.style.display = 'flex';
      
      if (window.LayerManager) {
        window.LayerManager.open(settingsModelDropdown, null, { isPopover: true });
      }
    }

    function hideModelDropdownImpl() {
      if (!settingsModelDropdown) return;
      settingsModelDropdown.style.display = 'none';
      if (window.LayerManager) {
        window.LayerManager.close(settingsModelDropdown);
      }
    }
    
    hideModelDropdown = hideModelDropdownImpl;

    settingsModelInput.addEventListener('focus', () => {
      if (allAvailableModels.length > 0) {
        showModelDropdownImpl();
      }
    });

    settingsModelInput.addEventListener('input', () => {
      if (allAvailableModels.length > 0) {
        showModelDropdownImpl();
      }
    });

    document.addEventListener('mousedown', (e) => {
      if (!settingsModelDropdown || !settingsModelInput) return;
      if (!settingsModelDropdown.contains(e.target) && !settingsModelInput.contains(e.target)) {
        hideModelDropdownImpl();
      }
    });

    const formPane = settingsModalEl.querySelector('.ai-settings-form-pane');
    if (formPane) {
      formPane.addEventListener('scroll', () => {
        hideModelDropdownImpl();
      });
    }

    settingsTestKeyBtn.addEventListener('click', async () => {
      const type = settingsCloudTypeSelect.value;
      const apiKey = settingsApiKeyInput.value.trim();

      if (!apiKey) {
        settingsVerifyStatusEl.style.display = 'block';
        settingsVerifyStatusEl.style.color = '#ef4444';
        settingsVerifyStatusEl.textContent = L('ai.settings.enterKeyFirst', 'Please enter an API Key first.');
        return;
      }

      settingsVerifyStatusEl.style.display = 'block';
      settingsVerifyStatusEl.style.color = '#a855f7';
      settingsVerifyStatusEl.textContent = L('ai.settings.verifying', 'Verifying connection...');
      allAvailableModels = [];
      hideModelDropdownImpl();

      try {
        const result = await testConnection(type, apiKey);
        let models = [];
        
        if (type === 'openai') {
          if (result.data && Array.isArray(result.data)) {
            models = result.data
              .map(m => m.id)
              .filter(id => id.includes('gpt') || id.includes('o1') || id.includes('o3') || id.includes('claude'));
          }
        } else {
          if (result.models && Array.isArray(result.models)) {
            models = result.models
              .map(m => {
                const name = m.name || '';
                return name.startsWith('models/') ? name.substring(7) : name;
              })
              .filter(name => name.includes('gemini') || name.includes('learnlm'));
          }
        }

        if (models.length === 0) {
          settingsVerifyStatusEl.style.color = '#eab308';
          settingsVerifyStatusEl.textContent = L('ai.settings.connectedNoModels', 'Connected, but no matching models were found.');
          return;
        }

        models.sort();
        allAvailableModels = models;

        settingsVerifyStatusEl.style.color = '#22c55e';
        settingsVerifyStatusEl.textContent = L('ai.settings.connectedModels', `Connected! ${models.length} models loaded. Select from dropdown or type.`, { count: models.length });
        showModelDropdownImpl();

      } catch (err) {
        settingsVerifyStatusEl.style.color = '#ef4444';
        settingsVerifyStatusEl.textContent = L('ai.settings.verifyFailed', `Verification failed: ${err.message}`, { error: err.message });
      }
    });

    settingsSaveBtn.addEventListener('click', async () => {
      saveCurrentFormValues();
      
      const baseUrls = new Set(localProviders
        .filter(p => !global.CustomCloudProvider.hasUnsupportedEndpoint(p))
        .map(p => global.CustomCloudProvider.baseUrlFor(p.providerType)));
      for (const baseUrl of baseUrls) {
        try {
          await requestHostPermission(baseUrl);
        } catch (e) {
          console.error("Failed to request permission for", baseUrl, e);
        }
      }
      
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        await chrome.storage.local.set({ ai_custom_providers: localProviders });

        // Ensure active provider choice is still valid
        let selected = 'chrome-prompt-api';
        const data = await chrome.storage.local.get(['ai_selected_provider']);
        if (data.ai_selected_provider) selected = data.ai_selected_provider;

        const usable = localProviders.filter(p => !global.CustomCloudProvider.hasUnsupportedEndpoint(p));
        if (selected !== 'chrome-prompt-api' && !usable.some(p => p.id === selected)) {
          await chrome.storage.local.set({ ai_selected_provider: usable[0]?.id || 'chrome-prompt-api' });
        }
      }

      if (global.aiProviderRegistry) {
        await global.aiProviderRegistry.reloadCustomProviders();
      }
      
      AISettingsDialog.close();
      
      if (modalEl && modalEl.style.display !== 'none') {
        await updateAvailabilityUI();
      }
      if (window.updateAIFilterButtonState) {
        window.updateAIFilterButtonState();
      }
    });

    // Translate the static settings markup, and re-translate + re-render the
    // dynamic connection list / form chrome when the language switches.
    if (window.i18n) {
      window.i18n.applyDOM(settingsModalEl);
      window.i18n.onChange(() => {
        if (!settingsModalEl) return;
        window.i18n.applyDOM(settingsModalEl);
        if (settingsModalEl.style.display !== 'none') {
          renderConnectionsList();
          loadSelectedConnectionToForm();
        }
      });
    }
  }

  function saveCurrentFormValues() {
    if (!activeLocalId) return;
    const p = localProviders.find(item => item.id === activeLocalId);
    if (!p || global.CustomCloudProvider.hasUnsupportedEndpoint(p)) return;

    p.displayName = settingsConnNameInput.value.trim() || L('ai.settings.untitledConnection', 'Untitled Connection');
    p.providerType = settingsCloudTypeSelect.value;
    p.apiKey = settingsApiKeyInput.value.trim();
    delete p.endpoint;
    p.modelName = settingsModelInput.value.trim() || (p.providerType === 'openai' ? 'gpt-4o-mini' : 'gemini-3.1-flash-lite');
  }

  function renderConnectionsList() {
    if (!settingsConnectionsList) return;
    settingsConnectionsList.innerHTML = '';

    localProviders.forEach(p => {
      const item = document.createElement('div');
      item.className = `ai-settings-item ${p.id === activeLocalId ? 'active' : ''}`;
      
      // Determine badge color
      const isGemini = p.providerType === 'gemini';
      const unsupported = global.CustomCloudProvider.hasUnsupportedEndpoint(p);
      const badgeText = isGemini ? 'Gemini' : 'OpenAI';
      const statusText = unsupported ? L('ai.tab.byok.customEndpoint', 'Custom Endpoint')
        : p.apiKey ? L('ai.settings.badge.configured', 'Configured') : L('ai.settings.badge.unconfigured', 'Unconfigured');
      const statusColor = unsupported ? '#ef4444' : p.apiKey ? '#22c55e' : '#eab308';
      const badgeStyle = isGemini 
        ? 'background: rgba(168, 85, 247, 0.15); color: #c084fc; border: 1px solid rgba(168, 85, 247, 0.3);' 
        : 'background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.3);';

      item.style.cssText = `
        padding: 8px 10px;
        border-radius: 6px;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        gap: 3px;
        border: 1px solid transparent;
        transition: all 0.15s ease-in-out;
        box-sizing: border-box;
      `;

      item.innerHTML = `
        <div style="font-size: 0.8rem; font-weight: 600; color: var(--txt); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${htmlEsc(p.displayName || '')}</div>
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px;">
          <span style="font-size: 0.6rem; font-weight: 600; border-radius: 4px; padding: 1px 4px; text-transform: uppercase; ${badgeStyle}">${badgeText}</span>
          <span style="font-size: 0.65rem; color: ${statusColor}; font-weight: 500;">${statusText}</span>
        </div>
      `;

      item.addEventListener('click', () => {
        if (p.id === activeLocalId) return;
        saveCurrentFormValues();
        activeLocalId = p.id;
        renderConnectionsList();
        loadSelectedConnectionToForm();
      });

      // Hover styles via JavaScript for robustness
      item.addEventListener('mouseenter', () => {
        if (p.id !== activeLocalId) {
          item.style.backgroundColor = 'var(--panel2, rgba(255,255,255,0.03))';
          item.style.borderColor = 'var(--line, #333)';
        }
      });
      item.addEventListener('mouseleave', () => {
        if (p.id !== activeLocalId) {
          item.style.backgroundColor = 'transparent';
          item.style.borderColor = 'transparent';
        }
      });

      // Selected styles applied via CSS class but fallback inline style just in case
      if (p.id === activeLocalId) {
        item.style.backgroundColor = 'rgba(168, 85, 247, 0.08)';
        item.style.borderColor = '#a855f7';
      }

      settingsConnectionsList.appendChild(item);
    });

    if (settingsAddConnBtn) {
      if (localProviders.length >= 4) {
        settingsAddConnBtn.disabled = true;
        settingsAddConnBtn.style.opacity = '0.5';
        settingsAddConnBtn.style.cursor = 'not-allowed';
        settingsAddConnBtn.title = L('ai.settings.maxConnections', 'Maximum of 4 custom connections reached');
      } else {
        settingsAddConnBtn.disabled = false;
        settingsAddConnBtn.style.opacity = '1';
        settingsAddConnBtn.style.cursor = 'pointer';
        settingsAddConnBtn.title = '';
      }
    }
  }

  function updateKeyHint() {
    if (!settingsKeyHintEl || !settingsCloudTypeSelect) return;
    const type = settingsCloudTypeSelect.value;
    if (type === 'openai') {
      settingsKeyHintEl.innerHTML = L('ai.settings.keyHintOpenai', `Get your API key at <a href="https://platform.openai.com/api-keys" target="_blank" style="color:#10b981; text-decoration:underline;">OpenAI API Keys</a>.`);
    } else {
      settingsKeyHintEl.innerHTML = L('ai.settings.keyHintGemini', `Get your API key at <a href="https://aistudio.google.com/" target="_blank" style="color:#a855f7; text-decoration:underline;">Google AI Studio</a>.`);
    }
  }

  function loadSelectedConnectionToForm() {
    if (!activeLocalId) {
      settingsFormEmptyState.style.display = 'flex';
      settingsFormContent.style.display = 'none';
      return;
    }

    settingsFormEmptyState.style.display = 'none';
    settingsFormContent.style.display = 'flex';

    const p = localProviders.find(item => item.id === activeLocalId);
    if (!p) return;

    settingsConnNameInput.value = p.displayName || '';
    settingsCloudTypeSelect.value = p.providerType || 'gemini';
    settingsApiKeyInput.value = p.apiKey || '';
    settingsModelInput.value = p.modelName || '';
    settingsVerifyStatusEl.style.display = 'none';
    settingsVerifyStatusEl.textContent = '';
    allAvailableModels = p.providerType === 'openai' ? DEFAULT_OPENAI_MODELS : DEFAULT_GEMINI_MODELS;

    const unsupported = global.CustomCloudProvider.hasUnsupportedEndpoint(p);
    settingsUnsupportedNoticeEl.style.display = unsupported ? 'block' : 'none';
    for (const el of [settingsConnNameInput, settingsCloudTypeSelect, settingsApiKeyInput, settingsTestKeyBtn, settingsModelInput]) {
      el.disabled = unsupported;
    }
    updateKeyHint();
  }

  async function loadSettingsToUI() {
    let configs = [];
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      const data = await chrome.storage.local.get(['ai_custom_providers']);
      configs = data.ai_custom_providers || [];
    }

    localProviders = configs.map(c => ({...c}));
    activeLocalId = localProviders.length > 0 ? localProviders[0].id : null;

    renderConnectionsList();
    loadSelectedConnectionToForm();
  }

  const AISettingsDialog = {
    open: function() {
      initSettingsDOM();
      loadSettingsToUI();
      settingsModalEl.style.display = 'flex';
      if (window.LayerManager) {
        window.LayerManager.open(settingsModalEl);
      }
    },
    close: function() {
      if (settingsModalEl) {
        if (typeof hideModelDropdown === 'function') {
          hideModelDropdown();
        }
        settingsModalEl.style.display = 'none';
        if (window.LayerManager) {
          window.LayerManager.close(settingsModalEl);
        }
      }
    }
  };
  global.AISettingsDialog = AISettingsDialog;

  function handleTextInput() {
    const val = textInput.value;
    document.getElementById('ai-char-count').textContent = val.length;

    // Check if input is valid and we are not downloading/generating
    const isGenerating = progressContainer.style.display === 'block' && !downloadProgressActive;
    if (val.trim().length > 0 && !isGenerating && !downloadProgressActive) {
      submitBtn.removeAttribute('disabled');
      applyDirectBtn.removeAttribute('disabled');
    } else {
      submitBtn.setAttribute('disabled', 'true');
      applyDirectBtn.setAttribute('disabled', 'true');
    }
  }

  function handleKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!submitBtn.hasAttribute('disabled')) {
        applyDirectly = false;
        handleSubmit();
      }
    } else if (e.key === 'Escape') {
      close();
    }
  }

  async function updateProviderCardsUI() {
    const container = document.getElementById('ai-modal-tabs-container');
    if (!container) return;
    container.innerHTML = '';

    // Determine which tab is active based on storage
    let selectedProvider = 'chrome-prompt-api';
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      const data = await chrome.storage.local.get(['ai_selected_provider']);
      if (data.ai_selected_provider) selectedProvider = data.ai_selected_provider;
    }

    if (global.aiProviderRegistry) {
      await global.aiProviderRegistry.ensureInitialized();
    }
    const allProviders = global.aiProviderRegistry ? global.aiProviderRegistry.providers : [];

    // Helper to get globalTooltip
    let globalTooltip = document.getElementById('fb-global-logic-tooltip');
    if (!globalTooltip) {
      globalTooltip = document.createElement('div');
      globalTooltip.id = 'fb-global-logic-tooltip';
      globalTooltip.className = 'logic-tooltip';
      globalTooltip.style.display = 'none';
      document.body.appendChild(globalTooltip);
    }

    function createTab(id, active, iconName, iconColor, tooltipHtml, onClick) {
      const tab = document.createElement('div');
      tab.className = `ai-modal-tab ${active ? 'active' : ''}`;
      tab.id = id;
      tab.innerHTML = `<span style="display:flex; align-items:center; color:${iconColor};"><ui-icon name="${iconName}"></ui-icon></span>`;
      tab.onmouseenter = () => {
        if (window.LayerManager) {
          globalTooltip.innerHTML = tooltipHtml;
          globalTooltip.classList.add('right-tooltip');
          globalTooltip.style.transform = 'none';
          globalTooltip.style.display = 'block';
          const rect = tab.getBoundingClientRect();
          const tooltipHeight = globalTooltip.offsetHeight || 60;
          globalTooltip.style.position = 'absolute';
          globalTooltip.style.top = (rect.top + window.scrollY + (rect.height - tooltipHeight) / 2) + 'px';
          globalTooltip.style.left = (rect.right + window.scrollX + 8) + 'px';
          window.LayerManager.open(globalTooltip, tab, { isPopover: true, direction: 'right' });
        }
      };
      tab.onmouseleave = () => {
        if (window.LayerManager) {
          globalTooltip.classList.remove('right-tooltip');
          globalTooltip.style.display = 'none';
          window.LayerManager.close(globalTooltip);
        }
      };
      tab.addEventListener('click', onClick);
      return tab;
    }

    // 1. Render Gemini Nano Tab
    const nanoProvider = allProviders.find(p => p.id === 'chrome-prompt-api');
    if (nanoProvider) {
      const avail = await nanoProvider.getAvailability();
      let badgeText = L('ai.tab.nano.checking', 'Checking...');
      let badgeColor = '#eab308';
      if (avail === 'available' || avail === 'supported') {
        badgeText = L('ai.tab.nano.available', 'Available');
        badgeColor = '#22c55e';
      } else if (avail === 'downloadable') {
        badgeText = L('ai.tab.nano.downloadable', 'Downloadable');
        badgeColor = '#eab308';
      } else if (avail === 'downloading') {
        badgeText = L('ai.tab.nano.downloading', 'Downloading...');
        badgeColor = '#3b82f6';
      } else {
        badgeText = L('ai.tab.nano.unsupported', 'Unsupported');
        badgeColor = '#ef4444';
      }


      const nanoTooltip = `
        <div style="font-weight: 600; font-size: 0.85rem; margin-bottom: 2px;">${L('ai.tab.nano.title', 'Gemini Nano')}</div>
        <div style="font-size: 0.72rem; color: var(--muted, #888); margin-bottom: 4px;">${L('ai.tab.nano.subtitle', 'Built-in Local AI')}</div>
        <div style="font-size: 0.72rem; font-weight: 500; color: ${badgeColor};">${badgeText}</div>
      `;
      container.appendChild(createTab('ai-provider-tab-nano', selectedProvider === 'chrome-prompt-api', 'sparkles', '#60a5fa', nanoTooltip, () => selectProvider('chrome-prompt-api')));
    }

    // 2. Render Custom Cloud Connections (BYOK only). The hosted 'ado-atlas-cloud'
    // provider holds no local config/key, so it is never a BYOK card.
    const customProviders = allProviders.filter(p => p.id !== 'chrome-prompt-api' && p.id !== 'custom-cloud' && p.id !== 'ado-atlas-cloud');
    for (const provider of customProviders) {
      const isGemini = provider.config.providerType === 'gemini';
      const isConfigured = !!provider.config.apiKey;
      
      const badgeText = isConfigured ? L('ai.tab.byok.configured', 'Configured') : L('ai.tab.byok.unconfigured', 'Unconfigured');
      const badgeColor = isConfigured ? '#22c55e' : '#eab308';

      const subtitle = isGemini ? L('ai.tab.byok.geminiSubtitle', 'Google AI Studio') : L('ai.tab.byok.openaiSubtitle', 'OpenAI Platform');

      const iconColor = isGemini ? '#a855f7' : '#10b981';
      const tooltip = `
        <div style="font-weight: 600; font-size: 0.85rem; margin-bottom: 2px;">${htmlEsc(provider.displayName || '')}</div>
        <div style="font-size: 0.72rem; color: var(--muted, #888); margin-bottom: 4px;">${subtitle}</div>
        <div style="font-size: 0.72rem; font-weight: 500; color: ${badgeColor};">${badgeText}</div>
      `;
      container.appendChild(createTab(`ai-provider-tab-${provider.id}`, selectedProvider === provider.id, 'cloud', iconColor, tooltip, () => selectProvider(provider.id)));
    }

    // 3. Render Add/Config Tab
    const settingsTab = document.createElement('div');
    settingsTab.className = 'ai-modal-tab add-tab';
    settingsTab.id = 'ai-provider-tab-settings';
    settingsTab.style.marginTop = '12px'; // separator margin
    settingsTab.innerHTML = `<span style="display:flex; align-items:center; color:#a855f7; font-size:1.1rem;"><ui-icon name="plus"></ui-icon></span>`;
    
    settingsTab.onmouseenter = () => {
      if (window.LayerManager) {
        globalTooltip.innerHTML = `
          <div style="font-weight: 600; font-size: 0.85rem; margin-bottom: 2px;">${L('ai.tab.config.title', 'Configure AI...')}</div>
          <div style="font-size: 0.72rem; color: var(--muted, #888);">${L('ai.tab.config.subtitle', 'Manage models and API connections')}</div>
        `;
        globalTooltip.classList.add('right-tooltip');
        globalTooltip.style.transform = 'none'; // reset global CSS translate
        globalTooltip.style.display = 'block';
        const rect = settingsTab.getBoundingClientRect();
        const tooltipWidth = globalTooltip.offsetWidth || 200;
        const tooltipHeight = globalTooltip.offsetHeight || 45;
        globalTooltip.style.position = 'absolute';
        globalTooltip.style.top = (rect.top + window.scrollY + (rect.height - tooltipHeight) / 2) + 'px';
        globalTooltip.style.left = (rect.right + window.scrollX + 8) + 'px';
        window.LayerManager.open(globalTooltip, settingsTab, { isPopover: true, direction: 'right' });
      }
    };
    settingsTab.onmouseleave = () => {
      if (window.LayerManager) {
        globalTooltip.classList.remove('right-tooltip');
        globalTooltip.style.display = 'none';
        window.LayerManager.close(globalTooltip);
      }
    };

    settingsTab.addEventListener('click', () => {
      if (global.AISettingsDialog) {
        global.AISettingsDialog.open();
      }
    });
    container.appendChild(settingsTab);
  }

  async function selectProvider(providerId) {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ ai_selected_provider: providerId });
    }

    if (window.updateAIFilterButtonState) {
      window.updateAIFilterButtonState();
    }
    
    await updateAvailabilityUI();
  }

  async function updateAvailabilityUI() {
    if (!global.aiProviderRegistry) {
      showError(L('ai.error.serviceNotInit', "AI Service Layer is not initialized."));
      return;
    }

    await updateProviderCardsUI();
    activeProvider = await global.aiProviderRegistry.getActive();
    updateReasoningNote();
    const helpTrigger = document.getElementById('ai-search-help-trigger');
    if (helpTrigger) {
      if (activeProvider && activeProvider.id === 'chrome-prompt-api') {
        helpTrigger.setAttribute('data-i18n-tooltip', 'ai.helpTooltip.nano');
        helpTrigger.setAttribute('data-tooltip-html', L('ai.helpTooltip.nano',
          '<b>Privacy-First On-Device AI</b><br/><br/>' +
          'This feature runs <b>entirely locally</b> on your machine using Google Chrome\'s built-in Gemini Nano model.<br/><br/>' +
          '<b>100% Private & Secure:</b> Your queries, dynamic fields, and work item data never leave your browser and are never sent to external servers.'
        ));
      } else {
        helpTrigger.setAttribute('data-i18n-tooltip', 'ai.helpTooltip.cloud');
        helpTrigger.setAttribute('data-tooltip-html', L('ai.helpTooltip.cloud',
          '<b>Custom Cloud AI</b><br/><br/>' +
          'This feature calls your configured cloud AI endpoint (Google Gemini or OpenAI).<br/><br/>' +
          '<b>External Requests:</b> Your queries, dynamic fields, and work item metadata will be sent to the configured provider API to compile the search filters.'
        ));
      }
    }

    if (!activeProvider) {
      showError(L('ai.error.notSupported', "Chrome Built-in AI is not supported. Please configure a Custom Cloud AI provider under 'Configure AI...' to enable search."));
      textInput.setAttribute('disabled', 'true');
      submitBtn.setAttribute('disabled', 'true');
      applyDirectBtn.setAttribute('disabled', 'true');
      return;
    }

    const avail = await activeProvider.getAvailability();
    if (avail === 'unsupported') {
      showError(L('ai.error.unsupportedDevice', "Built-in AI is unsupported on this device. Ensure your system meets hardware requirements (at least 22GB free space) and flags are enabled."));
      textInput.setAttribute('disabled', 'true');
      submitBtn.setAttribute('disabled', 'true');
      applyDirectBtn.setAttribute('disabled', 'true');
    } else if (avail === 'downloadable') {
      if (activeProvider.id === 'chrome-prompt-api') {
        showInfo(L('ai.info.nanoReady', "Built-in Gemini Nano model is ready to download. Searching will download the model first (~22MB download, ~250MB unpacked)."));
        submitBtn.textContent = L('ai.downloadAndSearch', 'Download & Search');
      } else {
        showInfo(L('ai.info.cloudNeedsConfig', "Custom Cloud provider requires configuration. Click 'Configure AI...' to input your API Key."));
        submitBtn.textContent = L('ai.search', 'Search');
      }
      handleTextInput();
    } else if (avail === 'downloading') {
      showProgress(L('ai.status.downloadingModel', "Downloading on-device AI model..."), 0);
      submitBtn.setAttribute('disabled', 'true');
      applyDirectBtn.setAttribute('disabled', 'true');
      activeProvider.ensureReady((progress) => {
        showProgress(L('ai.status.downloadingModel', "Downloading on-device AI model..."), progress);
      }).then(() => {
        updateAvailabilityUI();
      }).catch(e => {
        showError(L('ai.status.modelDownloadFailed', "Model download failed: " + e.message, { error: e.message }));
      });
    } else {
      clearStatus();
      submitBtn.textContent = L('ai.searchPreview', 'Search (Preview)');
      handleTextInput();
    }
  }

  function showError(msg) {
    errorEl.textContent = msg;
    errorEl.className = 'ai-error-message';
    errorEl.style.display = 'block';
  }

  function showInfo(msg) {
    errorEl.textContent = msg;
    errorEl.className = 'ai-info-message';
    errorEl.style.display = 'block';
  }

  function clearStatus() {
    errorEl.style.display = 'none';
    errorEl.textContent = '';
  }

  function showProgress(statusText, progressVal) {
    progressContainer.style.display = 'block';
    progressStatus.textContent = statusText;
    const pct = Math.round(progressVal * 100);
    document.getElementById('ai-search-percent-text').textContent = pct + '%';
    progressFill.style.width = pct + '%';
    submitBtn.setAttribute('disabled', 'true');
    applyDirectBtn.setAttribute('disabled', 'true');

    // Also update background status card
    if (backgroundStatusEl) {
      backgroundStatusText.textContent = statusText;
      backgroundPercentText.textContent = pct + '%';
      backgroundProgressFill.style.width = pct + '%';
      setCardButtons(isSearchingActive ? 'running' : 'none');

      if (!isDialogVisible) {
        backgroundStatusEl.style.display = 'flex';
      }
    }
  }

  // Which background-card buttons are visible: 'running' → Stop; 'done' → Dismiss + View Filters;
  // 'failed' → Dismiss + Try again; 'none' → nothing.
  function setCardButtons(mode) {
    if (!backgroundStatusEl) return;
    const footer = backgroundStatusEl.querySelector('.ai-bg-footer');
    footer.style.display = mode === 'none' ? 'none' : 'flex';
    document.getElementById('ai-bg-stop-btn').style.display = mode === 'running' ? '' : 'none';
    document.getElementById('ai-bg-dismiss-btn').style.display = mode === 'running' ? 'none' : '';
    backgroundActionBtn.style.display = mode === 'running' ? 'none' : '';
    backgroundActionBtn.textContent = mode === 'failed' ? L('ai.search.tryAgain', 'Try again') : L('ai.bg.viewFilters', 'View Filters');
  }

  // Footer while searching: Stop + Minimize instead of Cancel.
  function setSearchingFooter(searching) {
    if (!stopBtn) return;
    stopBtn.style.display = searching ? '' : 'none';
    cancelBtn.textContent = searching ? L('ai.search.minimize', 'Minimize') : L('common.cancel', 'Cancel');
    cancelBtn.title = searching ? L('ai.search.minimizeTitle', 'Hide this dialog; the search continues in the background') : '';
  }

  function warningMessages(list) {
    return (list || []).map(w => (w && typeof w === 'object') ? (w.message || String(w.value || '')) : String(w)).filter(Boolean);
  }

  // Shown as text for now; the redesign turns these into chips.
  function showWarnings(result) {
    const lines = warningMessages(result && result.warnings);
    if (!lines.length) return;
    const text = lines.join('\n');
    const warnText = L('ai.warnings.title', "AI Warnings:\n" + text, { warnings: text });
    if (window.customAlert) window.customAlert(warnText, L('ai.warnings.dialogTitle', "AI Search Warning"));
  }

  function showTimeoutError() {
    showError(L('ai.search.timeout', 'The AI did not answer in time.'));
    const retry = document.createElement('button');
    retry.className = 'btn btn-secondary btn-sm';
    retry.style.marginLeft = '8px';
    retry.textContent = L('ai.search.tryAgain', 'Try again');
    retry.addEventListener('click', retryLastSearch);
    errorEl.appendChild(retry);
  }

  function retryLastSearch() {
    if (!lastSubmit) return;
    if (!isDialogVisible) open(lastSubmit.query);
    textInput.value = lastSubmit.query;
    applyDirectly = lastSubmit.applyDirectly;
    handleTextInput();
    handleSubmit();
  }

  // The user's Stop: really aborts every model call; nothing is applied afterwards.
  function stopSearch() {
    if (activeRun) activeRun.abort();
  }

  function providerNote(level, provider) {
    const where = provider && global.AIShared && global.AIShared.isOnDevice(provider) ? 'device' : 'cloud';
    const notes = {
      device: {
        auto: L('ai.reasoning.note.device.auto', 'On-device: picks Fast, Balanced or Thorough from how complex the query is.'),
        fast: L('ai.reasoning.note.device.fast', 'On-device: one pass over a short field list. Quickest, may miss details.'),
        balanced: L('ai.reasoning.note.device.balanced', 'On-device: picks the relevant fields, resolves names, tags and dates, then builds the filter.'),
        thorough: L('ai.reasoning.note.device.thorough', 'On-device: adds a pass that restates the query before building the filter. Slowest.'),
      },
      cloud: {
        auto: L('ai.reasoning.note.cloud.auto', 'Cloud: picks Fast, Balanced or Thorough from how complex the query is.'),
        fast: L('ai.reasoning.note.cloud.fast', 'Cloud: 1 request with a compact project summary. Cheapest.'),
        balanced: L('ai.reasoning.note.cloud.balanced', 'Cloud: 1 request with all project fields, values and examples.'),
        thorough: L('ai.reasoning.note.cloud.thorough', 'Cloud: 2 requests, the second checks the filter against project values; reasoning models think longer. Costs the most.'),
      },
    };
    return notes[where][level] || '';
  }

  function updateReasoningNote() {
    if (!modalEl) return;
    const note = document.getElementById('ai-reasoning-note');
    if (note) note.textContent = activeProvider ? providerNote(selectedLevel, activeProvider) : '';
    modalEl.querySelectorAll('.ai-reasoning-btn').forEach(btn => {
      const level = btn.getAttribute('data-level');
      const base = L(`ai.reasoning.${level}Title`, btn.getAttribute('title') || '');
      btn.title = activeProvider ? `${base}\n${providerNote(level, activeProvider)}` : base;
    });
  }

  function hideProgress() {
    progressContainer.style.display = 'none';
    progressFill.style.width = '0%';
    document.getElementById('ai-search-percent-text').textContent = '0%';
  }

  async function handleSubmit() {
    const query = textInput.value.trim();
    if (!query || !activeProvider) return;
    const provider = activeProvider;
    const S = global.AIShared;

    if (activeRun) activeRun.abort();
    clearStatus();

    if (!(await S.confirmCloudUse(provider))) return;

    const run = S.startRun({ timeoutMs: S.timeoutFor(provider) });
    activeRun = run;
    lastSubmit = { query, applyDirectly };
    const isCurrent = () => activeRun === run;

    textInput.setAttribute('disabled', 'true');
    submitBtn.setAttribute('disabled', 'true');
    applyDirectBtn.setAttribute('disabled', 'true');
    isSearchingActive = true;
    currentResult = null;
    setSearchingFooter(true);
    if (isDialogVisible) cancelBtn.focus();

    try {
      const avail = await provider.getAvailability();
      if (avail === 'downloadable' || avail === 'downloading') {
        downloadProgressActive = true;
        showProgress(L('ai.status.downloadingModelFirst', "Downloading on-device AI model (first-time only)..."), 0);
        await provider.ensureReady((progress) => {
          if (isCurrent()) showProgress(L('ai.status.downloadingModel', "Downloading on-device AI model..."), progress);
        });
        downloadProgressActive = false;
        S.throwIfAborted(run.signal);
      }

      showProgress(L('ai.status.generatingFilters', "Generating filters with AI..."), 0.0);

      const result = await global.aiSearchService.search(query, {
        provider,
        reasoningLevel: selectedLevel,
        signal: run.signal,
        onProgress: (status, percent) => {
          if (isCurrent() && !run.signal.aborted) showProgress(status, percent);
        }
      });
      // A stopped or superseded run never applies anything, even if a provider ignored the signal.
      if (!isCurrent() || run.signal.aborted) throw S.abortError();
      finishRun(run);

      hideProgress();

      if (isDialogVisible) {
        close();

        // Clear quick search input field when AI search successfully finishes and applies filters
        const searchInput = document.getElementById('search');
        if (searchInput) {
          searchInput.value = '';
          const clearBtn = document.getElementById('search-clear');
          if (clearBtn) clearBtn.style.display = 'none';
        }

        showWarnings(result);
        if (applyDirectly) {
          if (window.filterManager) {
            window.filterManager.setIR(result.ir);
          }
        } else if (global.FilterBuilderModal) {
          localStorage.removeItem('fbDraftFilter');
          global.FilterBuilderModal.open(result.ir, (newIR) => {
            if (window.filterManager) {
              window.filterManager.setIR(newIR);
            }
          });
        }
      } else {
        // Dialog is hidden, show background success card
        currentResult = result;
        if (backgroundStatusEl) {
          const n = warningMessages(result.warnings).length;
          backgroundStatusText.textContent = n
            ? L('ai.bg.completedWithWarnings', `AI Search finished with ${n} warning(s).`, { count: n })
            : L('ai.bg.completed', "AI Search completed successfully!");
          backgroundPercentText.textContent = "100%";
          backgroundProgressFill.style.width = "100%";
          setCardButtons('done');
          backgroundStatusEl.style.display = 'flex';
        }
      }
    } catch (e) {
      if (!isCurrent()) return;
      const timedOut = run.timedOut;
      finishRun(run);
      downloadProgressActive = false;
      hideProgress();

      if (S.isAbortError(e) && !timedOut) {
        // Stopped by the user: back to an editable dialog, card gone, nothing applied.
        backgroundStatusEl.style.display = 'none';
        if (isDialogVisible) {
          textInput.removeAttribute('disabled');
          handleTextInput();
        }
        return;
      }

      let message;
      if (timedOut) {
        message = L('ai.search.timeout', 'The AI did not answer in time.');
      } else if (e && e.name === 'AISearchNoFilterError') {
        message = [e.message, ...warningMessages(e.warnings)].join('\n');
      } else {
        message = L('ai.searchFailed', "Search failed: " + e.message, { error: e.message });
      }

      if (isDialogVisible) {
        textInput.removeAttribute('disabled');
        handleTextInput();
        if (timedOut) showTimeoutError();
        else showError(message);
      } else if (backgroundStatusEl) {
        backgroundStatusText.textContent = timedOut ? message : L('ai.bg.failed', "AI Search failed: " + message, { error: message });
        backgroundPercentText.textContent = L('ai.bg.error', "Error");
        backgroundProgressFill.style.width = "0%";
        setCardButtons('failed');
        backgroundStatusEl.style.display = 'flex';
      }
    }
  }

  function finishRun(run) {
    run.dispose();
    if (activeRun === run) activeRun = null;
    isSearchingActive = false;
    setSearchingFooter(false);
  }

  function open(initialQuery) {
    initDOM();
    isDialogVisible = true;
    modalEl.style.display = 'flex';
    
    // Hide background floating card when reopening
    backgroundStatusEl.style.display = 'none';
    
    // Pre-fill query or keep existing text
    if (initialQuery !== undefined && initialQuery !== '') {
      textInput.value = initialQuery;
    } else if (textInput.value) {
      // Keep whatever text is already written
    } else {
      textInput.value = '';
    }
    
    document.getElementById('ai-char-count').textContent = textInput.value.length;
    textInput.removeAttribute('disabled');
    submitBtn.setAttribute('disabled', 'true');
    clearStatus();
    if (!isSearchingActive) hideProgress();

    // If search is currently active, sync the progress display
    if (isSearchingActive) {
      textInput.setAttribute('disabled', 'true');
      setSearchingFooter(true);
      showProgress(progressStatus.textContent || L('ai.processing', "Processing..."), parseFloat(progressFill.style.width) / 100);
    }

    if (window.LayerManager) {
      window.LayerManager.open(modalEl);
    }

    updateAvailabilityUI();
    
    setTimeout(() => textInput.focus(), 50);
  }

  function close() {
    if (!modalEl) return;
    modalEl.style.display = 'none';
    isDialogVisible = false;
    
    // Make sure to close the logic-tooltip popover if active
    const globalTooltip = document.getElementById('fb-global-logic-tooltip');
    if (globalTooltip && window.LayerManager) {
      globalTooltip.style.display = 'none';
      window.LayerManager.close(globalTooltip);
    }

    if (window.LayerManager) {
      window.LayerManager.close(modalEl);
    }
    
    // Show background floating status if search is running active
    if (isSearchingActive && backgroundStatusEl) {
      backgroundStatusEl.style.display = 'flex';
    }
  }

  function hasPendingResult() {
    return currentResult !== null;
  }

  function getPendingResult() {
    return currentResult ? currentResult.ir : null;
  }

  function clearPendingResult() {
    currentResult = null;
    if (backgroundStatusEl) {
      backgroundStatusEl.style.display = 'none';
    }
  }

  async function applyPendingResult() {
    if (currentResult) {
      const draftStr = localStorage.getItem('fbDraftFilter');
      let hasDraft = false;
      if (draftStr) {
        try {
          const draft = JSON.parse(draftStr);
          if (draft && draft.where && draft.where.rules && draft.where.rules.length > 0) {
            if (draft.where.rules.some(r => r.rules && r.rules.length > 0)) {
              hasDraft = true;
            }
          }
        } catch (e) {}
      }

      if (hasDraft && window.customConfirm) {
        const confirm = await window.customConfirm(
          L('ai.confirm.overwriteDraft', "You have unsaved draft filters. Overwrite them with the AI search results?"),
          L('ai.confirm.overwriteDraftTitle', "Overwrite Draft")
        );
        if (!confirm) return;
      }

      const result = currentResult;
      const ir = result.ir;
      clearPendingResult();
      showWarnings(result);
      localStorage.removeItem('fbDraftFilter');
      if (global.FilterBuilderModal) {
        global.FilterBuilderModal.open(ir, (newIR) => {
          if (window.filterManager) {
            window.filterManager.setIR(newIR);
          }
        });
      }
    }
  }

  // Export Dialog UI
  global.AISearchDialog = {
    open,
    close,
    hasPendingResult,
    getPendingResult,
    clearPendingResult,
    applyPendingResult
  };

})(typeof globalThis !== 'undefined' ? globalThis : window);
