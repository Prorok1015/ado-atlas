(function(global) {
  'use strict';

  class ChromePromptApiProvider extends global.AIProvider {
    constructor() {
      super('chrome-prompt-api', 'Chrome Built-in AI');
      this.session = null;
    }

    _getLanguageModelAPI() {
      if (globalThis.ai && globalThis.ai.languageModel) {
        return globalThis.ai.languageModel;
      }
      if (globalThis.chrome && globalThis.chrome.aiOriginTrial && globalThis.chrome.aiOriginTrial.languageModel) {
        return globalThis.chrome.aiOriginTrial.languageModel;
      }
      if (globalThis.LanguageModel) {
        return globalThis.LanguageModel;
      }
      return null;
    }

    isSupported() {
      return this._getLanguageModelAPI() !== null;
    }

    async getAvailability() {
      const api = this._getLanguageModelAPI();
      if (!api) return 'unsupported';

      try {
        if (typeof api.capabilities === 'function') {
          const cap = await api.capabilities();
          const avail = cap.available;
          if (avail === 'readily' || avail === 'yes') return 'available';
          if (avail === 'after-download' || avail === 'downloadable') return 'downloadable';
          if (avail === 'downloading') return 'downloading';
          return 'unsupported';
        }
        
        if (typeof api.availability === 'function') {
          const avail = await api.availability();
          if (avail === 'available' || avail === 'readily') return 'available';
          if (avail === 'downloadable' || avail === 'after-download') return 'downloadable';
          if (avail === 'downloading') return 'downloading';
          return 'unsupported';
        }
      } catch (e) {
        console.warn("Failed checking AI availability:", e);
      }
      return 'unsupported';
    }

    async ensureReady(onProgress) {
      if (this.session) return;
      const api = this._getLanguageModelAPI();
      if (!api) throw new Error("Chrome LanguageModel API is not supported in this environment");

      const avail = await this.getAvailability();
      if (avail === 'unsupported') {
        throw new Error("Chrome LanguageModel is unsupported on this device");
      }

      const options = {};
      if (avail === 'downloadable' || avail === 'downloading') {
        if (global.aiProviderRegistry) {
          global.aiProviderRegistry.notifyAvailabilityChange('downloading');
        }
        options.monitor = (m) => {
          m.addEventListener('downloadprogress', (e) => {
            const progress = e.total > 0 ? e.loaded / e.total : 0;
            if (onProgress) onProgress(progress);
          });
        };
      }

      try {
        this.session = await api.create(options);
        if (global.aiProviderRegistry) {
          global.aiProviderRegistry.notifyAvailabilityChange('available');
        }
      } catch (e) {
        if (global.aiProviderRegistry) {
          global.aiProviderRegistry.notifyAvailabilityChange(avail);
        }
        console.error("Failed to create Chrome LanguageModel session:", e);
        throw e;
      }
    }

    async createSession(systemPrompt, options = {}) {
      const api = this._getLanguageModelAPI();
      if (!api) throw new Error("AI provider unsupported");

      try {
        const createOptions = {};
        if (options.signal) {
          createOptions.signal = options.signal;
        }
        const temp = options.temperature !== undefined ? options.temperature : 0.2;
        const topK = options.topK !== undefined ? options.topK : 3;
        createOptions.temperature = temp;
        createOptions.topK = topK;
        
        if (systemPrompt) {
          createOptions.systemPrompt = systemPrompt;
        }

        const session = await api.create(createOptions);

        class ChromeSession extends global.AISession {
          async prompt(userMessage, promptOptions = {}) {
            const opts = {};
            if (promptOptions.signal) {
              opts.signal = promptOptions.signal;
            }
            return await session.prompt(userMessage, opts);
          }

          destroy() {
            if (typeof session.destroy === 'function') {
              session.destroy();
            } else if (typeof session.close === 'function') {
              session.close();
            }
          }
        }

        return new ChromeSession();
      } catch (e) {
        console.error("Failed to create stateful Chrome LanguageModel session:", e);
        throw e;
      }
    }

    async prompt(systemPrompt, userMessage, options = {}) {
      const api = this._getLanguageModelAPI();
      if (!api) throw new Error("AI provider unsupported");

      const createOptions = {
        temperature: options.temperature !== undefined ? options.temperature : 0.2,
        topK: options.topK !== undefined ? options.topK : 3,
      };
      if (options.signal) createOptions.signal = options.signal;
      const session = await api.create(createOptions);
      try {
        const promptOptions = {};
        if (options.signal) promptOptions.signal = options.signal;
        if (options.responseConstraint) {
          promptOptions.responseConstraint = options.responseConstraint;
          // The prompt already describes the fields; repeating a large enum schema would eat
          // Nano's small context window.
          if (options.omitResponseConstraintInput) promptOptions.omitResponseConstraintInput = true;
        }
        const lower = (systemPrompt || '').toLowerCase();
        const legacyJsonWrap = !options.responseConstraint && (lower.includes("json") || lower.includes("classifier") || lower.includes("comma-separated") || lower.includes("output only"));
        const fullUserMessage = legacyJsonWrap
          ? `System Instructions:\n${systemPrompt}\n\nUser Query: "${userMessage}"\n\nJSON Filter Response:`
          : `System Instructions:\n${systemPrompt}\n\n${userMessage}`;
        try {
          return await session.prompt(fullUserMessage, promptOptions);
        } catch (e) {
          // Older Chrome builds reject a schema they can't compile; answer unconstrained instead.
          if (promptOptions.responseConstraint && !global.AIShared.isAbortError(e) && (e.name === 'NotSupportedError' || /constraint|schema/i.test(e.message || ''))) {
            delete promptOptions.responseConstraint;
            delete promptOptions.omitResponseConstraintInput;
            return await session.prompt(fullUserMessage, promptOptions);
          }
          throw e;
        }
      } finally {
        if (typeof session.destroy === 'function') session.destroy();
        else if (typeof session.close === 'function') session.close();
      }
    }

    // Same contract as prompt(), plus options.onChunk(textSoFar) while the answer streams in.
    async promptStream(systemPrompt, userMessage, options = {}) {
      const api = this._getLanguageModelAPI();
      if (!api) throw new Error("AI provider unsupported");
      const createOptions = {
        temperature: options.temperature !== undefined ? options.temperature : 0.2,
        topK: options.topK !== undefined ? options.topK : 3,
      };
      if (options.signal) createOptions.signal = options.signal;
      const session = await api.create(createOptions);
      try {
        if (typeof session.promptStreaming !== 'function') {
          const res = await session.prompt(`System Instructions:\n${systemPrompt}\n\nUser Query:\n${userMessage}`, options.signal ? { signal: options.signal } : {});
          if (options.onChunk) options.onChunk(res);
          return res;
        }
        const stream = session.promptStreaming(`System Instructions:\n${systemPrompt}\n\nUser Query:\n${userMessage}`, options.signal ? { signal: options.signal } : {});
        let text = '';
        for await (const chunk of stream) {
          // Chrome before 131 sent the whole text so far in every chunk, later versions send deltas.
          text = chunk.startsWith(text) && text ? chunk : text + chunk;
          if (options.onChunk) options.onChunk(text);
        }
        return text;
      } finally {
        if (typeof session.destroy === 'function') session.destroy();
      }
    }

    async promptJSON(systemPrompt, userMessage, schema, options = {}) {
      const S = global.AIShared;
      const opts = schema ? { ...options, responseConstraint: schema } : options;
      const raw = await this.prompt(systemPrompt, userMessage, opts);
      let parsed = S.parseJsonLoose(raw);
      if (parsed !== undefined) return parsed;
      console.warn("Model returned invalid JSON, asking once more:", raw);
      const retry = await this.prompt(systemPrompt + "\n\nYour previous answer was not valid JSON. Return ONLY one valid JSON value, with no other text.", userMessage, opts);
      parsed = S.parseJsonLoose(retry);
      if (parsed === undefined) throw new Error("The AI answer was not valid JSON.");
      return parsed;
    }

    extractJSON(text) {
      return global.AIShared.extractJSON(text);
    }

    dispose() {
      if (this.session) {
        try {
          if (typeof this.session.destroy === 'function') {
            this.session.destroy();
          } else if (typeof this.session.close === 'function') {
            this.session.close();
          }
        } catch (e) {}
        this.session = null;
      }
    }
  }

  // Register in global registry
  if (global.aiProviderRegistry) {
    global.aiProviderRegistry.register(new ChromePromptApiProvider());
  }
  global.ChromePromptApiProvider = ChromePromptApiProvider;
})(typeof globalThis !== 'undefined' ? globalThis : window);
