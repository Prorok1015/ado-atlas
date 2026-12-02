(function (global) {
  'use strict';

  // HostedCloudProvider: the hosted "ADO Atlas Cloud AI" provider. Unlike
  // CustomCloudProvider it holds NO API key — requests are routed through the
  // background service worker to the Go backend (/api/ai/prompt), which injects
  // the server-side LLM key and enforces per-license rate limits.
  //
  // STUB: the backend does not exist, so the provider is not even registered —
  // it must not appear among the AI provider choices. Flip BACKEND_LIVE once it ships.

  const BACKEND_LIVE = false;

  class HostedCloudProvider extends global.AIProvider {
    constructor() {
      super('ado-atlas-cloud', 'ADO Atlas Cloud AI');
    }

    isSupported() { return true; }

    async getAvailability() {
      if (!BACKEND_LIVE) return 'unsupported';
      const ent = global.EntitlementManager;
      return (ent && ent.isPro && ent.isPro()) ? 'available' : 'unsupported';
    }

    async ensureReady() {
      const ent = global.EntitlementManager;
      if (!ent || !ent.isPro || !ent.isPro()) {
        throw new Error('ADO Atlas Cloud AI is not available.');
      }
      if (!BACKEND_LIVE) {
        throw new Error('ADO Atlas Cloud AI is not available.');
      }
      // Stage 2: no-op — the backend manages the model + key.
    }

    async prompt(systemPrompt, userMessage, options) {
      await this.ensureReady();
      // STUB (Stage 2): route via background `fetchHostedAI` →  Go /api/ai/prompt
      // with { license_key, installation_id, prompt, context }.
      throw new Error('ADO Atlas Cloud AI is not available.');
    }

    async promptJSON(systemPrompt, userMessage, schema, options) {
      await this.ensureReady();
      throw new Error('ADO Atlas Cloud AI is not available.');
    }
  }

  if (BACKEND_LIVE && global.aiProviderRegistry) {
    global.aiProviderRegistry.register(new HostedCloudProvider());
  }
  global.HostedCloudProvider = HostedCloudProvider;

})(typeof globalThis !== 'undefined' ? globalThis : window);
