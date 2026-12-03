// Setup / connection flow: the setup modal (replaces the old /setup page), the
// Azure DevOps connect pane (project link → token check or Microsoft sign-in →
// project picker), and the PAT-expiry countdown badges. IIFE publishing App.setup;
// internal helpers stay private. Security-sensitive (OAuth + PAT).
//
// Reads bare globals at call time (declared in app.js / lib.js, loaded after this
// module): $, api, currentUser, projectName, htmlEsc, AdoLib, App.state.cur,
// dirty, setStatus, initialBoot, syncSetupExpiryPicker, window.LayerManager.
//
// Nothing is written to storage until Connect: the token is checked with an explicit
// Authorization header (api.patUser / api.projects(org, {auth})), so cancelling — or
// a bad token — never leaves a config that boot would treat as connected.
// Loads before app.js.
(function (App) {
  'use strict';

  const t = (key, fallback, params) => window.i18n.t(key, fallback, params);
  const bold = s => '<b>' + htmlEsc(s) + '</b>';

  let setupAuthMode = 'pat';
  // Async results are dropped when a newer request (seq) has started — the user kept typing.
  const conn = {
    loc: null,
    locErr: '',
    locShowInvalid: false,
    locTimer: null,
    pat: { state: 'idle', user: '', org: '', seq: 0, timer: null },
    oauth: { signedIn: false, account: '', orgs: null, seq: 0 },
    projSeq: 0,
    // Probe results for one org/project/token (key); Connect stays off while a required one fails.
    caps: { seq: 0, key: '', state: 'idle', result: null, timer: null },
  };

  function shown(id) { return $(id).style.display !== 'none'; }
  function show(id, on) { $(id).style.display = on ? '' : 'none'; }
  function setHint(id, cls, html) {
    const el = $(id);
    el.className = 'setup-hint' + (cls ? ' ' + cls : '');
    el.innerHTML = html || '';
  }
  function setInvalid(id, bad) {
    if (bad) $(id).setAttribute('aria-invalid', 'true');
    else $(id).removeAttribute('aria-invalid');
  }

  // Setup must never sit on "Checking…" forever: a blocked host can hold a request open indefinitely.
  async function timed(fn, ms = 15000) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    try { return await fn(ac.signal); } finally { clearTimeout(timer); }
  }

  function locOrg() { return conn.loc ? conn.loc.org : ''; }
  function selectedOrg() {
    return setupAuthMode === 'oauth' && shown('setup-org-block') ? $('setup-org').value : locOrg();
  }
  function selectedProject() {
    if (!shown('setup-project-block')) return '';
    return (shown('setup-project') ? $('setup-project').value : $('setup-project-sel').value).trim();
  }
  function authReady() {
    return setupAuthMode === 'pat' ? conn.pat.state === 'ok' && conn.pat.org === locOrg() : conn.oauth.signedIn;
  }
  function updateConnect() {
    if (setupProviderMode !== 'ado') { $('setup-save').disabled = false; show('setup-save', true); return; }
    // The Microsoft button is the call to action until there is an account to connect.
    show('setup-save', setupAuthMode === 'pat' || conn.oauth.signedIn);
    $('setup-save').disabled = !(authReady() && selectedOrg() && selectedProject()) || requiredCapFailed();
  }

  function orgNotFoundText(org) {
    return t('setup.loc.orgNotFound', 'Organization “{org}” wasn’t found. Check the spelling in the link.', { org });
  }
  function requestErrorText(e) {
    if (e && e.status === 401) return t('setup.pat.err401', 'Azure DevOps rejected this token. It may have expired, or it was created without the Work Items scope.');
    if (e && e.status === 403) return t('setup.pat.err403', 'This token is missing permissions. Create one with the Work Items (Read & write) and Project and Team (Read) scopes.');
    if (e && e.status) return t('setup.err.http', 'Azure DevOps returned an error (HTTP {status}). Try again in a moment.', { status: e.status });
    return t('setup.err.network', 'Couldn’t reach Azure DevOps. Check your connection and try again.');
  }

  /* ---------- project link / organization field ---------- */
  function renderLocHint() {
    const raw = $('setup-loc').value.trim();
    const bad = !!conn.locErr || (!!raw && !conn.loc && conn.locShowInvalid);
    setInvalid('setup-loc', bad);
    if (conn.locErr) return setHint('setup-loc-hint', 'err', htmlEsc(conn.locErr));
    if (!raw) {
      if (setupAuthMode === 'oauth' && conn.oauth.orgs === 'failed') {
        return setHint('setup-loc-hint', '', htmlEsc(t('setup.loc.orgsFailed', 'Couldn’t list your organizations — paste a link to your project instead.')));
      }
      return setHint('setup-loc-hint', '', htmlEsc(setupAuthMode === 'oauth'
        ? t('setup.loc.optional', 'Optional here — you can pick it from a list after signing in.')
        : t('setup.loc.hint', 'Copy it from the browser address bar while your project is open.')));
    }
    if (!conn.loc) {
      return setHint('setup-loc-hint', bad ? 'err' : '', bad
        ? htmlEsc(t('setup.loc.invalid', 'That isn’t an Azure DevOps link. Paste the address of your project, like https://dev.azure.com/your-org/your-project.'))
        : '');
    }
    const { org, project } = conn.loc;
    setHint('setup-loc-hint', 'ok', project && !shown('setup-project-block')
      ? t('setup.loc.okProject', '✓ Organization {org} · project {project}', { org: bold(org), project: bold(project) })
      : t('setup.loc.ok', '✓ Organization {org}', { org: bold(org) }));
  }

  function onLocInput() {
    const prevOrg = locOrg();
    conn.loc = AdoLib.parseAdoLocation($('setup-loc').value);
    conn.locErr = '';
    conn.locShowInvalid = false;
    clearTimeout(conn.locTimer);
    // Don't flag half-typed text; complain once the user pauses.
    conn.locTimer = setTimeout(() => { conn.locShowInvalid = true; renderLocHint(); }, 800);
    updatePatLink();
    if (locOrg() !== prevOrg) {
      if (setupAuthMode === 'pat') { resetProjects(); schedulePatCheck(500); }
      else if (conn.oauth.signedIn && !shown('setup-org-block')) { resetProjects(); if (locOrg()) loadProjects(locOrg()); }
    } else {
      preselectProject();
    }
    renderLocHint();
    updateConnect();
  }

  /* ---------- token pane ---------- */
  function updatePatLink() {
    const org = conn.locErr ? '' : locOrg();
    const a = $('setup-pat-link');
    a.href = org ? `https://dev.azure.com/${encodeURIComponent(org)}/_usersSettings/tokens` : 'https://dev.azure.com/_usersSettings/tokens';
    a.textContent = org ? t('setup.pat.createIn', 'Create a token in {org} ↗', { org }) : t('setup.pat.create', 'Create a token ↗');
    show('setup-pat-link', conn.pat.state !== 'ok');
  }
  function renderPatNeeds() {
    setInvalid('setup-pat', false);
    setHint('setup-pat-hint', '', htmlEsc(t('setup.pat.needs', 'Needs')) + ' '
      + `<span class="setup-chip">${htmlEsc(t('setup.pat.scopeWork', 'Work Items · Read & write'))}</span>`
      + `<span class="setup-chip">${htmlEsc(t('setup.pat.scopeProject', 'Project and Team · Read'))}</span>`
      + '<br>' + htmlEsc(t('setup.pat.optionalScopes', 'Optional, for @mentions across the organization')) + ' '
      + `<span class="setup-chip">${htmlEsc(t('caps.scope.identity', 'Identity · Read'))}</span>`);
  }
  /* ---------- what the token can do (capability probes) ---------- */
  function capsKey() {
    const auth = setupAuthMode === 'pat' ? 'pat:' + $('setup-pat').value.trim() : 'oauth';
    return [selectedOrg(), selectedProject(), auth].join('|');
  }
  function requiredCapFailed() {
    const c = conn.caps;
    if (c.state !== 'done' || c.key !== capsKey()) return false;
    return c.result.workItems === 'denied' || c.result.workItems === 'missing';
  }
  function resetCaps() {
    clearTimeout(conn.caps.timer);
    conn.caps.seq++;
    Object.assign(conn.caps, { key: '', state: 'idle', result: null });
    renderCaps();
  }
  function scheduleCapsProbe(delay) {
    clearTimeout(conn.caps.timer);
    conn.caps.seq++;
    conn.caps.timer = setTimeout(probeCaps, delay || 0);
  }
  async function probeCaps() {
    const org = selectedOrg(), project = selectedProject();
    if (!authReady() || !org || !project) { resetCaps(); updateConnect(); return; }
    const key = capsKey();
    if (conn.caps.key === key && conn.caps.state !== 'idle') return;
    const my = ++conn.caps.seq;
    Object.assign(conn.caps, { key, state: 'checking', result: null });
    renderCaps();
    const auth = setupAuthMode === 'pat' ? 'Basic ' + btoa(':' + $('setup-pat').value.trim()) : undefined;
    let result;
    try {
      result = await timed(signal => api.probeCapabilities(org, project, { auth, signal }));
    } catch (e) {
      result = { workItems: 'error', projectTeam: 'error', identitySearch: 'error' };
    }
    if (my !== conn.caps.seq) return;
    Object.assign(conn.caps, { state: 'done', result });
    renderCaps();
    updateConnect();
  }
  function capRow(cls, icon, html) {
    return `<div class="setup-cap ${cls}"><span class="setup-cap-ic" aria-hidden="true">${icon}</span><span>${html}</span></div>`;
  }
  function renderCaps() {
    const el = $('setup-caps');
    if (!el) return;
    const c = conn.caps;
    if (c.state === 'idle' || setupProviderMode !== 'ado') { el.innerHTML = ''; return; }
    if (c.state === 'checking') {
      el.innerHTML = capRow('pending', '…', htmlEsc(t('caps.checking', 'Checking what this token can do…')));
      return;
    }
    if (c.result.workItems === 'missing') {
      el.innerHTML = capRow('err', '✕', htmlEsc(t('caps.projectMissing', 'Project “{project}” wasn’t found in {org}.', { project: selectedProject(), org: selectedOrg() })));
      return;
    }
    const C = AdoCaps.CAPABILITIES;
    const label = cap => htmlEsc(t(C[cap].labelKey, C[cap].label));
    const needs = scope => t('caps.needs', 'Needs {scope}.', { scope: bold('“' + scope + '”') });
    const rows = [];
    for (const cap of ['workItems', 'projectTeam', 'identitySearch']) {
      const st = c.result[cap];
      // A token that can read but not write is still caught on the first save; ask for both up front.
      const scope = t(cap === 'workItems' ? C.workItemsWrite.scopeKey : C[cap].scopeKey, cap === 'workItems' ? C.workItemsWrite.scope : C[cap].scope);
      if (st === 'ok') rows.push(capRow('ok', '✓', label(cap)));
      else if (st === 'denied' && C[cap].required) rows.push(capRow('err', '✕', `<b>${label(cap)}</b> — ${htmlEsc(t(C[cap].whyKey, C[cap].why))} ${needs(scope)}`));
      else if (st === 'denied') rows.push(capRow('warn', '⚠', `<b>${label(cap)}</b> ${htmlEsc(t('caps.optional', '(optional)'))} — ${htmlEsc(t(C[cap].whyKey, C[cap].why))} ${needs(scope)}`));
      else rows.push(capRow('pending', '·', `${label(cap)} — ${htmlEsc(t('caps.couldNotCheck', 'couldn’t check right now'))}`));
    }
    el.innerHTML = rows.join('');
  }
  // After Connect the token is saved, so the probe results become this connection's known state.
  async function recordProbedCaps() {
    const c = conn.caps;
    if (c.state !== 'done' || c.key !== capsKey()) return;
    for (const [cap, st] of Object.entries(c.result)) {
      if (st === 'ok' || st === 'denied') await AdoCaps.store.record(cap, st);
    }
  }
  function updateCapsMarker() {
    const el = $('caps-limited');
    if (!el) return;
    const denied = (App.backend && App.backend.activeId && App.backend.activeId !== 'ado') ? [] : AdoCaps.store.deniedList();
    el.style.display = denied.length ? '' : 'none';
    const C = AdoCaps.CAPABILITIES;
    el.title = denied.length
      ? t('caps.limitedTitle', 'Your token is missing some permissions: {list}. Open to see what to add.', {
        list: denied.map(cap => t(C[cap].labelKey, C[cap].label) + ' (' + t(C[cap].scopeKey, C[cap].scope) + ')').join(', '),
      })
      : '';
  }
  function wireCaps() {
    AdoCaps.store.onChange(updateCapsMarker);
    AdoCaps.store.load().then(updateCapsMarker, () => {});
  }
  function schedulePatCheck(delay) {
    clearTimeout(conn.pat.timer);
    conn.pat.seq++;
    conn.pat.state = 'idle';
    updatePatLink();
    conn.pat.timer = setTimeout(checkPat, delay);
  }
  async function checkPat() {
    const pat = $('setup-pat').value.trim();
    const org = locOrg();
    const my = ++conn.pat.seq;
    conn.pat.state = 'idle';
    resetProjects();
    if (!pat || !org) { renderPatNeeds(); renderLocHint(); updatePatLink(); updateConnect(); return; }
    conn.pat.state = 'checking';
    setInvalid('setup-pat', false);
    setHint('setup-pat-hint', '', htmlEsc(t('setup.checking', 'Checking…')));
    updateConnect();
    try {
      const name = await timed(signal => api.patUser(org, pat, { signal }));
      if (my !== conn.pat.seq) return;
      Object.assign(conn.pat, { state: 'ok', user: name, org });
      setHint('setup-pat-hint', 'ok', name
        ? t('setup.pat.ok', '✓ Token works · signed in as {name}', { name: bold(name) })
        : htmlEsc(t('setup.pat.okNoName', '✓ Token works')));
      updatePatLink();
      await loadProjects(org, 'Basic ' + btoa(':' + pat));
    } catch (e) {
      if (my !== conn.pat.seq) return;
      conn.pat.state = 'err';
      if (e.status === 404) {
        conn.locErr = orgNotFoundText(org);
        renderPatNeeds();
      } else {
        setInvalid('setup-pat', true);
        setHint('setup-pat-hint', 'err', htmlEsc(requestErrorText(e)));
      }
      renderLocHint();
      updatePatLink();
      updateConnect();
    }
  }

  /* ---------- organization / project pickers ---------- */
  function resetProjects() {
    conn.projSeq++;
    resetCaps();
    show('setup-project-block', false);
    $('setup-project-sel').innerHTML = '';
    $('setup-project').value = '';
    setHint('setup-project-hint', '', '');
  }
  function fillSelect(id, items) {
    const sel = $(id);
    sel.innerHTML = '';
    for (const v of items) {
      const o = document.createElement('option');
      o.value = o.textContent = v;
      sel.appendChild(o);
    }
  }
  function pickOption(id, want) {
    if (!want) return false;
    const o = Array.from($(id).options).find(x => x.value.toLowerCase() === want.toLowerCase());
    if (o) $(id).value = o.value;
    return !!o;
  }
  function preselectProject() {
    if (conn.loc && conn.loc.project && shown('setup-project-block') && !shown('setup-project')) pickOption('setup-project-sel', conn.loc.project);
  }
  // auth: an explicit header for a token that isn't saved yet; omitted for Microsoft sign-in.
  async function loadProjects(org, auth) {
    resetProjects();
    const my = conn.projSeq;
    try {
      const list = await timed(signal => api.projects(org, { auth, signal, suppress401Event: true }));
      if (my !== conn.projSeq) return;
      if (!list.length) throw new Error('no projects');
      fillSelect('setup-project-sel', list);
      show('setup-project-sel', true);
      show('setup-project', false);
      preselectProject();
      setHint('setup-project-hint', '', htmlEsc(list.length === 1
        ? t('setup.project.countOne', '1 project in {org}', { org })
        : t('setup.project.count', '{count} projects in {org}', { count: list.length, org })));
    } catch (e) {
      if (my !== conn.projSeq) return;
      if (api.isOAuthExpiredError(e)) { setOauthSignedOut(); return; }
      if (e.status === 404) { conn.locErr = orgNotFoundText(org); renderLocHint(); updatePatLink(); updateConnect(); return; }
      // A narrowly scoped token may not list projects; typing the name still works.
      show('setup-project-sel', false);
      show('setup-project', true);
      $('setup-project').value = (conn.loc && conn.loc.org.toLowerCase() === org.toLowerCase() && conn.loc.project) || '';
      setHint('setup-project-hint', '', htmlEsc(t('setup.project.manual', 'Couldn’t list projects — type the project name.')));
    }
    show('setup-project-block', true);
    renderLocHint();
    updateConnect();
    scheduleCapsProbe();
  }
  async function loadOrgs() {
    const my = ++conn.oauth.seq;
    fillSelect('setup-org', [t('common.loading', 'Loading…')]);
    $('setup-org').disabled = true;
    show('setup-org-block', true);
    show('setup-loc-block', false);
    try {
      const list = await timed(signal => api.orgs({ signal, suppress401Event: true }), 10000);
      if (my !== conn.oauth.seq) return;
      if (!list.length) throw new Error('no organizations');
      conn.oauth.orgs = list;
      fillSelect('setup-org', list);
      $('setup-org').disabled = false;
      if (!pickOption('setup-org', locOrg())) $('setup-org').value = list[0];
      show('setup-org-block', true);
      show('setup-loc-block', false);
      await loadProjects($('setup-org').value);
    } catch (e) {
      if (my !== conn.oauth.seq) return;
      $('setup-org').disabled = false;
      if (api.isOAuthExpiredError(e)) { setOauthSignedOut(); return; }
      // Org listing lives on app.vssps.visualstudio.com, which some tenants block; the link field still works.
      conn.oauth.orgs = 'failed';
      show('setup-org-block', false);
      show('setup-loc-block', true);
      renderLocHint();
      if (locOrg()) await loadProjects(locOrg());
      else updateConnect();
    }
  }

  /* ---------- auth tabs ---------- */
  function setAuthPane(mode) {
    setupAuthMode = mode === 'oauth' ? 'oauth' : 'pat';
    const pat = setupAuthMode === 'pat';
    show('auth-pat', pat);
    show('auth-oauth', !pat);
    show('setup-more', pat);
    $('auth-mode').querySelectorAll('button').forEach(b => {
      const on = b.dataset.am === setupAuthMode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    conn.oauth.seq++;
    resetProjects();
    show('setup-org-block', false);
    show('setup-loc-block', true);
    conn.locErr = '';
    renderOauthPane();
    if (pat) {
      renderPatNeeds();
      checkPat();
    } else if (conn.oauth.signedIn) {
      loadOrgs();
    }
    renderLocHint();
    updateConnect();
  }
  function renderOauthPane() {
    const signed = conn.oauth.signedIn;
    show('oauth-signin-block', !signed);
    show('oauth-advanced', !signed);
    $('oauth-signed').style.display = signed ? 'flex' : 'none';
    $('oauth-signed-as').innerHTML = conn.oauth.account
      ? '✓ ' + t('setup.oauth.signedInAs', 'Signed in as {name}', { name: bold(conn.oauth.account) })
      : '✓ ' + htmlEsc(t('setup.oauth.signedIn', 'Signed in'));
    $('setup-foot-text').textContent = setupAuthMode === 'pat'
      ? t('setup.foot.token', 'Your token and work items stay on this device.')
      : signed ? t('setup.oauth.dailyNote', 'You’ll be asked to sign in again about once a day.')
        : t('setup.foot.oauth', 'Your sign-in and work items stay on this device.');
  }
  function setOauthSignedOut() {
    conn.oauth.seq++;
    Object.assign(conn.oauth, { signedIn: false, account: '', orgs: null });
    resetProjects();
    show('setup-org-block', false);
    show('setup-loc-block', true);
    renderOauthPane();
    renderLocHint();
    updateConnect();
  }
  async function markOauthSignedIn() {
    const c = await api.getConfig();
    const claims = AdoLib.jwtClaims(c.oauthAccess) || {};
    Object.assign(conn.oauth, { signedIn: true, orgs: null, account: claims.upn || claims.unique_name || claims.email || currentUser || '' });
    renderOauthPane();
  }
  async function oauthSignOut() {
    try { await api.signOut(); }
    catch (e) { $('setup-err').textContent = e.message; return; }
    setOauthSignedOut();
  }

  function oauthTenantValue(){   // resolve the tenant dropdown (preset name or the custom GUID)
    const m=$('oauth-tenant-mode').value;
    return m==='custom'?$('oauth-tenant-id').value.trim():m;
  }
  function updateTenantField(){
    $('oauth-tenant-id').style.display=$('oauth-tenant-mode').value==='custom'?'block':'none';
  }
  function hasDefaultAdoClientId(){ return !!(App.hasOAuthClientId && App.hasOAuthClientId('ado')); }
  function defaultAdoClientId(){ return hasDefaultAdoClientId()?App.OAUTH_CONFIG.ado.clientId:''; }
  async function doOauthSignIn() {
    // Without a shipped client ID the own-app fields are the only path, so they stay open.
    const own = !hasDefaultAdoClientId() || $('oauth-advanced').open;
    const cid = own ? $('oauth-client').value.trim() : '';
    const tenant = own ? oauthTenantValue() : '';
    if (!cid && !hasDefaultAdoClientId()) {
      $('oauth-status').textContent = t('setup.oauth.enterClient', 'Enter the Application (client) ID first.');
      return;
    }
    const btn = $('oauth-signin');
    btn.disabled = true;
    $('oauth-signin-label').textContent = t('setup.oauth.signingIn', 'Signing in…');
    $('setup-err').textContent = '';
    $('oauth-status').textContent = '';
    try {
      const name = await api.oauthSignIn(cid, tenant);
      if (name) currentUser = name;
      hideOauthExpired();
      await markOauthSignedIn();
      if (setupAuthMode === 'oauth') await loadOrgs();
    } catch (e) {
      $('oauth-status').textContent = api.oauthErrorMessage(e);
    } finally {
      btn.disabled = false;
      $('oauth-signin-label').textContent = t('setup.oauth.signin', 'Sign in with Microsoft');
    }
  }

  function wireAdoPane() {
    $('setup-loc').addEventListener('input', onLocInput);
    $('setup-loc').addEventListener('change', () => { conn.locShowInvalid = true; renderLocHint(); });
    // A paste is a finished token; typing gets a pause first.
    $('setup-pat').addEventListener('input', e => schedulePatCheck(e.inputType === 'insertFromPaste' ? 0 : 500));
    $('setup-org').addEventListener('change', () => loadProjects($('setup-org').value));
    $('setup-project-sel').addEventListener('change', () => { updateConnect(); scheduleCapsProbe(); });
    $('setup-project').addEventListener('input', () => { updateConnect(); scheduleCapsProbe(600); });
    $('setup-expiry').addEventListener('change', updateSetupExpiryInfo);
    $('setup-expiry').addEventListener('input', updateSetupExpiryInfo);
    $('auth-mode').querySelectorAll('button').forEach(b => { b.onclick = () => setAuthPane(b.dataset.am); });
    $('auth-oauth').addEventListener('click', e => {
      if (!e.target.closest('[data-use-token]')) return;
      e.preventDefault();
      setAuthPane('pat');
      $('setup-pat').focus();
    });
    $('oauth-signin').onclick = doOauthSignIn;
    $('oauth-signout').onclick = oauthSignOut;
    $('oauth-tenant-mode').onchange = updateTenantField;
    wireCaps();
  }

  /* ---------- expired Microsoft sign-in (non-blocking re-auth prompt) ---------- */
  function hideOauthExpired(){ $('oauth-expired-bar').style.display='none'; }
  function handleOauthExpired(){
    if($('setup-overlay').classList.contains('show')){
      $('setup-err').textContent=window.i18n.t('auth.oauthExpired', 'Your Microsoft sign-in expired — sign in again.');
      return;
    }
    $('oauth-expired-msg').textContent=window.i18n.t('auth.oauthExpiredBar', 'Your Microsoft sign-in expired.');
    $('oauth-expired-bar').style.display='flex';
  }
  async function reauthOauth(){
    const btn=$('oauth-expired-signin');btn.disabled=true;
    try{
      const c=await api.getConfig();
      const name=await api.oauthSignIn(c.oauthClientId,c.oauthTenant);
      if(name)currentUser=name;
      hideOauthExpired();
      // Unsaved edits survive a re-auth; a clean session just reloads so every view refetches.
      if(App.state.cur!=null&&dirty())setStatus(window.i18n.t('auth.signedInRetry', 'Signed in again — retry your last change.'));
      else location.reload();
    }catch(e){
      $('oauth-expired-msg').textContent=api.oauthErrorMessage(e);
    }finally{ btn.disabled=false; }
  }
  function wireOauthExpired(){
    window.addEventListener('ado-oauth-expired',handleOauthExpired);
    $('oauth-expired-signin').onclick=reauthOauth;
    $('oauth-expired-close').onclick=hideOauthExpired;
  }
  let setupProviderMode = 'ado';
  let linearAuthMode = 'api_key';
  let githubAuthMode = 'token';

  function providerAvailable(id){ return !!(App.backend && App.backend.get(id)); }

  function setProviderPane(provider){
    setupProviderMode = ((provider === 'linear' || provider === 'github') && providerAvailable(provider)) ? provider : 'ado';
    const ado = $('setup-pane-ado'); if (ado) ado.style.display = setupProviderMode === 'ado' ? 'block' : 'none';
    const lin = $('setup-pane-linear'); if (lin) lin.style.display = setupProviderMode === 'linear' ? 'block' : 'none';
    const gh = $('setup-pane-github'); if (gh) gh.style.display = setupProviderMode === 'github' ? 'block' : 'none';
    const bar = $('setup-provider-mode');
    if (bar) {
      bar.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.provider === setupProviderMode));
    }
    updateConnect();
  }

  function setLinearAuthPane(mode) {
    linearAuthMode = mode === 'oauth' ? 'oauth' : 'api_key';
    const keyPane = $('linear-auth-key'); if (keyPane) keyPane.style.display = linearAuthMode === 'api_key' ? 'block' : 'none';
    const oauthPane = $('linear-auth-oauth'); if (oauthPane) oauthPane.style.display = linearAuthMode === 'oauth' ? 'block' : 'none';
    const bar = $('linear-auth-mode');
    if (bar) {
      bar.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.lam === linearAuthMode));
    }
  }

  function setGitHubAuthPane(mode) {
    githubAuthMode = mode === 'oauth' ? 'oauth' : 'token';
    const tokenPane = $('github-auth-token'); if (tokenPane) tokenPane.style.display = githubAuthMode === 'token' ? 'block' : 'none';
    const oauthPane = $('github-auth-oauth'); if (oauthPane) oauthPane.style.display = githubAuthMode === 'oauth' ? 'block' : 'none';
    const bar = $('github-auth-mode');
    if (bar) {
      bar.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.gam === githubAuthMode));
    }
  }

  async function handleLinearOAuthSignIn() {
    const clientId = ($('linear-oauth-client') ? $('linear-oauth-client').value : '').trim();
    const clientSecret = ($('linear-oauth-secret') ? $('linear-oauth-secret').value : '').trim();
    if (!clientId) {
      $('setup-err').textContent = window.i18n.t('setup.linear.enterClientId', 'Enter the OAuth Client ID first.');
      return;
    }
    const btn = $('linear-oauth-signin');
    btn.disabled = true;
    btn.textContent = window.i18n.t('setup.linear.signingIn', 'Signing in to Linear…');
    $('setup-err').textContent = '';
    try {
      if (!window.LinearProvider) throw new Error('LinearProvider is not available.');
      const user = await window.LinearProvider.oauthSignIn(clientId, clientSecret);
      currentUser = (user && (user.name || user.email)) || 'Linear User';
      $('linear-oauth-status').innerHTML = '<ui-icon name="check"></ui-icon> ' + window.i18n.t('setup.linear.signedInAs', 'Signed in as {name}', { name: htmlEsc(currentUser) });
    } catch (e) {
      $('setup-err').textContent = e.message;
    } finally {
      btn.disabled = false;
      btn.textContent = window.i18n.t('setup.linear.signIn', 'Sign in with Linear');
    }
  }

  async function handleGitHubOAuthSignIn() {
    const clientId = ($('github-oauth-client') ? $('github-oauth-client').value : '').trim();
    const clientSecret = ($('github-oauth-secret') ? $('github-oauth-secret').value : '').trim();
    if (!clientId) {
      $('setup-err').textContent = window.i18n.t('setup.github.enterClientId', 'Enter the OAuth Client ID first.');
      return;
    }
    const btn = $('github-oauth-signin');
    btn.disabled = true;
    btn.textContent = window.i18n.t('setup.github.signingIn', 'Signing in to GitHub…');
    $('setup-err').textContent = '';
    try {
      if (!window.GitHubProvider) throw new Error('GitHubProvider is not available.');
      const user = await window.GitHubProvider.oauthSignIn(clientId, clientSecret);
      currentUser = (user && (user.name || user.email)) || 'GitHub User';
      $('github-oauth-status').innerHTML = '<ui-icon name="check"></ui-icon> ' + window.i18n.t('setup.github.signedInAs', 'Signed in as {name}', { name: htmlEsc(currentUser) });
    } catch (e) {
      $('setup-err').textContent = e.message;
    } finally {
      btn.disabled = false;
      btn.textContent = window.i18n.t('setup.github.signIn', 'Sign in with GitHub');
    }
  }

  function showSetup(cancellable){
    const initialProvider = (App.backend && App.backend.activeId) || 'ado';
    setProviderPane(initialProvider);
    const bar = $('setup-provider-mode');
    if (bar) {
      let shown = 0;
      bar.querySelectorAll('button').forEach(b => {
        const ok = providerAvailable(b.dataset.provider);
        b.style.display = ok ? '' : 'none';
        if (ok) shown++;
        b.onclick = () => setProviderPane(b.dataset.provider);
      });
      bar.style.display = shown > 1 ? 'flex' : 'none';
    }

    const lbar = $('linear-auth-mode');
    if (lbar) {
      lbar.querySelectorAll('button').forEach(b => {
        b.onclick = () => setLinearAuthPane(b.dataset.lam);
      });
    }
    if ($('linear-oauth-signin')) $('linear-oauth-signin').onclick = handleLinearOAuthSignIn;
    if ($('linear-oauth-copy')) {
      $('linear-oauth-copy').onclick = () => {
        const input = $('linear-oauth-redirect');
        if (input && input.value) {
          navigator.clipboard.writeText(input.value);
          if (window.toast) window.toast(window.i18n.t('common.copied', 'Copied!'));
        }
      };
    }

    const gbar = $('github-auth-mode');
    if (gbar) {
      gbar.querySelectorAll('button').forEach(b => {
        b.onclick = () => setGitHubAuthPane(b.dataset.gam);
      });
    }
    if ($('github-oauth-signin')) $('github-oauth-signin').onclick = handleGitHubOAuthSignIn;
    if ($('github-oauth-copy')) {
      $('github-oauth-copy').onclick = () => {
        const input = $('github-oauth-redirect');
        if (input && input.value) {
          navigator.clipboard.writeText(input.value);
          if (window.toast) window.toast(window.i18n.t('common.copied', 'Copied!'));
        }
      };
    }

    if(window.LinearProvider){
      if ($('linear-oauth-redirect')) {
        $('linear-oauth-redirect').value = window.LinearProvider.oauthRedirectUri() || window.i18n.t('setup.oauth.availableOnceLoaded', '(available once the extension is loaded)');
      }
      window.LinearProvider.getConfig().then(lcfg=>{
        if($('setup-linear-key'))$('setup-linear-key').value=lcfg.apiKey||'';
        if($('setup-linear-team'))$('setup-linear-team').value=lcfg.teamId||'';
        if($('linear-oauth-client'))$('linear-oauth-client').value=lcfg.oauthClientId||'';
        if($('linear-oauth-secret'))$('linear-oauth-secret').value=lcfg.oauthClientSecret||'';
        setLinearAuthPane(lcfg.authMode === 'oauth' ? 'oauth' : 'api_key');
        if ($('linear-oauth-status')) {
          $('linear-oauth-status').innerHTML = (lcfg.authMode === 'oauth' && lcfg.oauthAccessToken) ? ('<ui-icon name="check"></ui-icon> ' + window.i18n.t('setup.linear.signedIn', 'Signed in')) : '';
        }
      });
    }

    if(window.GitHubProvider){
      if ($('github-oauth-redirect')) {
        $('github-oauth-redirect').value = window.GitHubProvider.oauthRedirectUri() || window.i18n.t('setup.oauth.availableOnceLoaded', '(available once the extension is loaded)');
      }
      window.GitHubProvider.getConfig().then(gcfg=>{
        if($('setup-github-token'))$('setup-github-token').value=gcfg.token||'';
        if($('setup-github-owner'))$('setup-github-owner').value=gcfg.owner||'';
        if($('setup-github-repo'))$('setup-github-repo').value=gcfg.repo||'';
        if($('github-oauth-client'))$('github-oauth-client').value=gcfg.oauthClientId||'';
        if($('github-oauth-secret'))$('github-oauth-secret').value=gcfg.oauthClientSecret||'';
        setGitHubAuthPane(gcfg.authMode === 'oauth' ? 'oauth' : 'token');
        if ($('github-oauth-status')) {
          $('github-oauth-status').innerHTML = (gcfg.authMode === 'oauth' && gcfg.oauthAccessToken) ? ('<ui-icon name="check"></ui-icon> ' + window.i18n.t('setup.github.signedIn', 'Signed in')) : '';
        }
      });
    }
    hideOauthExpired();
    try{$('oauth-redirect').value=api.oauthRedirectUri();}catch(e){$('oauth-redirect').value=window.i18n.t('setup.oauth.availableOnceLoaded', '(available once the extension is loaded)');}
    clearTimeout(conn.pat.timer);
    conn.pat.seq++;
    conn.oauth.seq++;
    resetProjects();
    $('setup-save').disabled=true;
    api.getConfig().then(c=>{
      $('setup-loc').value=c.org?('https://dev.azure.com/'+encodeURIComponent(c.org)+(c.project?'/'+encodeURIComponent(c.project):'')):'';
      conn.loc=AdoLib.parseAdoLocation($('setup-loc').value);
      conn.locErr='';
      conn.locShowInvalid=true;
      updatePatLink();
      $('setup-pat').value=c.pat||'';
      const expiry = c.patExpiry||'';
      $('setup-expiry').value=expiry;
      syncSetupExpiryPicker(expiry);
      updateSetupExpiryInfo();
      const ownCid=(c.oauthClientId&&c.oauthClientId!==defaultAdoClientId())?c.oauthClientId:'';
      $('oauth-client').value=ownCid;
      const tn=c.oauthTenant||'organizations';
      if(tn==='organizations'){$('oauth-tenant-mode').value='organizations';$('oauth-tenant-id').value='';}
      else{$('oauth-tenant-mode').value='custom';$('oauth-tenant-id').value=tn;}
      updateTenantField();
      $('oauth-advanced').open=!hasDefaultAdoClientId()||!!ownCid||tn!=='organizations';
      $('oauth-status').textContent='';
      Object.assign(conn.oauth,{signedIn:false,account:'',orgs:null});
      const signedIn=c.authMode==='oauth'&&!!(c.oauthAccess||c.oauthRefresh);
      (signedIn?markOauthSignedIn():Promise.resolve()).then(()=>setAuthPane(c.authMode==='oauth'?'oauth':'pat'));
    });
    $('setup-err').textContent='';
    $('setup-cancel').style.display=cancellable?'inline-block':'none';
    const overlay = $('setup-overlay');
    overlay.classList.add('show');
    if (window.LayerManager) {
      window.LayerManager.open(overlay);
    }
  }
  function hideSetup(){
    const overlay = $('setup-overlay');
    overlay.classList.remove('show');
    if (window.LayerManager) {
      window.LayerManager.close(overlay);
    }
  }

  // api.js dispatches 'ado-401' on any HTTP 401 — the PAT expired or was revoked
  // mid-session. Reopen setup with a clear message instead of spraying errors.
  function handle401(){
    if($('setup-overlay').classList.contains('show'))return;   // already prompting — don't stack
    showSetup(true);
    $('setup-err').textContent=window.i18n.t('setup.authFailed', 'Authentication failed (HTTP 401) — your token/session is invalid. Re-connect below')
      +((App.state.cur!=null&&dirty())?window.i18n.t('setup.unsavedPreserved', ' (your unsaved changes to #{id} are preserved).', {id: App.state.cur}):'.');
  }
  // One-time nudge when the recorded PAT expiry is within 3 days (or already past).
  async function warnIfPatExpiring(){
    let exp='';try{exp=(await api.getConfig()).patExpiry||'';}catch(e){}
    const n=patDaysLeft(exp);
    if(n===null||n>3)return;
    setStatus(n<0?`<ui-icon name="alert-triangle"></ui-icon> ${window.i18n.t('setup.pat.expiredDaysAgo', 'PAT expired {n} day(s) ago — update it via settings', {n: -n})}`
                 :(n===0?`<ui-icon name="alert-triangle"></ui-icon> ${window.i18n.t('setup.pat.expiresToday', 'PAT expires today — update it via settings')}`:`<ui-icon name="alert-triangle"></ui-icon> ${window.i18n.t('setup.pat.expiresInDays', 'PAT expires in {n} day(s) — update it via settings', {n: n})}`),true);
  }

  /* ---------- PAT validity countdown ----------
     ADO can't tell a PAT-authenticated request when the PAT expires (the Token
     Lifecycle API needs an Entra token), so the user optionally records the
     expiry date and we count down from it. */
  function patDaysLeft(expiry){return AdoLib.patDaysLeft(expiry);}   // pure logic in lib.js
  function patDaysLabel(n){return n>=60?(Math.round(n/30)+'mo'):(n+'d');}
  async function updateProjectBadge(){
    const el=$('projbadge');if(!el)return;
    let org='',project='';
    try{const c=await api.getConfig();org=c.org||'';project=c.project||'';}catch(e){}
    if(!project){el.style.display='none';return;}
    el.style.display='inline-flex';
    el.innerHTML=(org?`<span class="pb-org">${htmlEsc(org)}</span><span class="pb-sep">/</span>`:'')+`<span class="pb-proj">${htmlEsc(project)}</span>`;
    el.title=window.i18n.t('setup.currentProjectTitle', 'Current project: {org}{project} — click to switch', {org: org?org+' / ':'', project: project});
  }
  async function updatePatBadge(){
    const el=$('patbadge');if(!el)return;
    let exp='';try{exp=(await api.getConfig()).patExpiry||'';}catch(e){}
    const n=patDaysLeft(exp);
    el.classList.remove('patok','patwarn','patbad');
    if(n===null){el.style.display='none';el.textContent='';el.title='';return;}
    el.style.display='inline-block';
    let cls,text,tip;
    if(n<0){cls='patbad';text=window.i18n.t('setup.pat.expired', 'PAT expired');tip=window.i18n.t('setup.pat.expiredTip', 'Personal Access Token expired {n} day(s) ago ({exp}).', {n: -n, exp});}
    else if(n===0){cls='patbad';text=window.i18n.t('setup.pat.today', 'PAT: today');tip=window.i18n.t('setup.pat.todayTip', 'Personal Access Token expires today ({exp}).', {exp});}
    else{cls=n<=3?'patbad':(n<=14?'patwarn':'patok');text=window.i18n.t('setup.pat.daysLeft', 'PAT: {label}', {label: patDaysLabel(n)});tip=window.i18n.t('setup.pat.daysLeftTip', 'Personal Access Token valid for {n} day(s) (until {exp}).', {n, exp});}
    el.textContent=text;el.classList.add(cls);el.title=tip+' ' + window.i18n.t('setup.pat.clickToUpdate', 'Click to update.');
  }
  function updateSetupExpiryInfo(){
    const t=$('setup-expiry-info');if(!t)return;
    const n=patDaysLeft($('setup-expiry').value);
    t.textContent=n===null?'':(n<0?window.i18n.t('setup.pat.expiredDaysAgoShort', 'expired {n} day(s) ago', {n: -n}):(n===0?window.i18n.t('setup.pat.expiresTodayShort', 'expires today'):window.i18n.t('setup.pat.daysLeftShort', '{n} day(s) left', {n})));
  }

  async function saveSetup(){
    const provider=setupProviderMode||'ado';

    if(provider==='linear'){
      const key=$('setup-linear-key')?$('setup-linear-key').value.trim():'';
      const team=$('setup-linear-team')?$('setup-linear-team').value.trim():'';
      const clientId=$('linear-oauth-client')?$('linear-oauth-client').value.trim():'';
      const clientSecret=$('linear-oauth-secret')?$('linear-oauth-secret').value.trim():'';

      if(linearAuthMode==='api_key' && !key){
        $('setup-err').textContent=window.i18n.t('setup.errLinearKeyRequired', 'Personal API Key is required for Linear.');
        return;
      }
      if (linearAuthMode === 'oauth') {
        const cfg = window.LinearProvider ? await window.LinearProvider.getConfig() : {};
        if (!cfg.oauthAccessToken) {
          await handleLinearOAuthSignIn();
          const newCfg = window.LinearProvider ? await window.LinearProvider.getConfig() : {};
          if (!newCfg.oauthAccessToken) return;
        }
      }

      const btn=$('setup-save');btn.disabled=true;btn.textContent=window.i18n.t('common.validating', 'Validating…');
      $('setup-err').textContent='';
      try{
        if(window.LinearProvider){
          await window.LinearProvider.setConfig({
            authMode: linearAuthMode,
            apiKey: key,
            teamId: team,
            oauthClientId: clientId,
            oauthClientSecret: clientSecret,
          });
        }
        if(App.backend){
          App.backend.setActive('linear');
        }
        const me=await window.LinearProvider.me();
        currentUser=(me&&(me.name||me.email))||'Linear User';
        projectName=team||'Linear';
        hideSetup();
        btn.disabled=false;btn.textContent=window.i18n.t('setup.saveConnect', 'Save & Connect');
        await initialBoot(/*postSetup*/true);
      }catch(e){
        $('setup-err').textContent=window.i18n.t('setup.connectionFailed', 'Connection failed: {error}', {error: e.message});
        btn.disabled=false;btn.textContent=window.i18n.t('setup.saveConnect', 'Save & Connect');
      }
      return;
    }

    if (provider === 'github') {
      const token = $('setup-github-token') ? $('setup-github-token').value.trim() : '';
      const owner = $('setup-github-owner') ? $('setup-github-owner').value.trim() : '';
      const repo = $('setup-github-repo') ? $('setup-github-repo').value.trim() : '';
      const clientId = $('github-oauth-client') ? $('github-oauth-client').value.trim() : '';
      const clientSecret = $('github-oauth-secret') ? $('github-oauth-secret').value.trim() : '';

      if (!owner) { $('setup-err').textContent = window.i18n.t('setup.github.errOwnerRequired', 'Owner / Organization is required.'); return; }
      if (!repo) { $('setup-err').textContent = window.i18n.t('setup.github.errRepoRequired', 'Repository is required.'); return; }

      if (githubAuthMode === 'token' && !token) {
        $('setup-err').textContent = window.i18n.t('setup.github.errTokenRequired', 'Personal Access Token is required for GitHub.');
        return;
      }
      if (githubAuthMode === 'oauth') {
        const cfg = window.GitHubProvider ? await window.GitHubProvider.getConfig() : {};
        if (!cfg.oauthAccessToken) {
          await handleGitHubOAuthSignIn();
          const newCfg = window.GitHubProvider ? await window.GitHubProvider.getConfig() : {};
          if (!newCfg.oauthAccessToken) return;
        }
      }

      const btn = $('setup-save'); btn.disabled = true; btn.textContent = window.i18n.t('common.validating', 'Validating…');
      $('setup-err').textContent = '';
      try {
        if (window.GitHubProvider) {
          await window.GitHubProvider.setConfig({
            authMode: githubAuthMode,
            token,
            owner,
            repo,
            oauthClientId: clientId,
            oauthClientSecret: clientSecret,
          });
        }
        if (App.backend) {
          App.backend.setActive('github');
        }
        const me = await window.GitHubProvider.me();
        currentUser = (me && (me.name || me.email)) || 'GitHub User';
        projectName = `${owner}/${repo}`;
        hideSetup();
        btn.disabled = false; btn.textContent = window.i18n.t('setup.saveConnect', 'Save & Connect');
        await initialBoot(/*postSetup*/true);
      } catch (e) {
        $('setup-err').textContent = window.i18n.t('setup.connectionFailed', 'Connection failed: {error}', { error: e.message });
        btn.disabled = false; btn.textContent = window.i18n.t('setup.saveConnect', 'Save & Connect');
      }
      return;
    }

    // Azure DevOps Flow
    const org=selectedOrg();
    const project=selectedProject();
    if(!org||!project||!authReady())return updateConnect();
    if(App.backend) App.backend.setActive('ado');
    const btn=$('setup-save');btn.disabled=true;btn.textContent=window.i18n.t('common.validating', 'Validating…');
    $('setup-err').textContent='';
    try{
      if(setupAuthMode==='oauth'){
        await api.setConfig({authMode:'oauth',org,project});
        const name=await api.me();
        if(!name)throw new Error('authentication failed (no display name returned)');
        currentUser=name;
      }else{
        // The token was already checked against this org, so saving can't strand a broken config.
        await api.setConfig({authMode:'pat',pat:$('setup-pat').value.trim(),org,project,patExpiry:$('setup-expiry').value});
        currentUser=conn.pat.user||currentUser;
      }
      projectName=project;
      await recordProbedCaps();
      updatePatBadge();
      hideSetup();
      btn.textContent=window.i18n.t('setup.connect', 'Connect');
      await initialBoot(/*postSetup*/true);
    }catch(e){
      $('setup-err').textContent=window.i18n.t('setup.connectionFailed', 'Connection failed: {error}', {error: e.message});
      btn.textContent=window.i18n.t('setup.connect', 'Connect');
      updateConnect();
    }
  }

  App.setup = {
    setAuthPane,
    updateTenantField,
    doOauthSignIn,
    wireOauthExpired,
    handleOauthExpired,
    showSetup,
    hideSetup,
    handle401,
    warnIfPatExpiring,
    wireAdoPane,
    updateProjectBadge,
    updatePatBadge,
    updateSetupExpiryInfo,
    saveSetup,
    updateCapsMarker,
  };
})(window.App);
