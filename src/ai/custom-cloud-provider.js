(function(global) {
  'use strict';

  // Only these origins are in the manifest CSP connect-src and optional_host_permissions;
  // any other base URL would fail at fetch time, so arbitrary endpoints are not offered.
  const BASE_URLS = {
    gemini: 'https://generativelanguage.googleapis.com',
    openai: 'https://api.openai.com'
  };

  function baseUrlFor(providerType) {
    return providerType === 'openai' ? BASE_URLS.openai : BASE_URLS.gemini;
  }

  // Older versions let users store an arbitrary endpoint. One that points at the
  // official host is harmless; anything else must not be used (the user's key was
  // meant for that other host, so silently redirecting it to OpenAI/Google would leak it).
  function hasUnsupportedEndpoint(config) {
    const raw = (config && typeof config.endpoint === 'string') ? config.endpoint.trim() : '';
    if (!raw) return false;
    try {
      const u = new URL(raw.includes('://') ? raw : `https://${raw}`);
      return u.origin !== baseUrlFor(config.providerType);
    } catch (_) {
      return true;
    }
  }

  class CustomCloudProvider extends global.AIProvider {
    constructor(id = 'custom-cloud', displayName = 'Custom Cloud AI', config = null) {
      super(id, displayName);
      if (config) {
        this.config = {
          providerType: config.providerType || 'gemini', // 'gemini' or 'openai'
          apiKey: config.apiKey || '',
          modelName: config.modelName || (config.providerType === 'openai' ? 'gpt-4o-mini' : 'gemini-3.1-flash-lite'),
          isEnabled: config.isEnabled !== undefined ? config.isEnabled : false
        };
      } else {
        this.config = {
          providerType: 'gemini', // 'gemini' or 'openai'
          apiKey: '',
          modelName: 'gemini-3.1-flash-lite',
          isEnabled: false
        };
        this.loadConfig();
      }
    }

    async loadConfig() {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        if (this.id === 'custom-cloud') {
          const data = await chrome.storage.local.get(['ai_custom_config']);
          if (data.ai_custom_config) {
            this.config = { ...this.config, ...data.ai_custom_config };
          }
        } else {
          const data = await chrome.storage.local.get(['ai_custom_providers']);
          const providers = data.ai_custom_providers || [];
          const item = providers.find(p => p.id === this.id);
          if (item) {
            this.config = {
              providerType: item.providerType || 'gemini',
              apiKey: item.apiKey || '',
              modelName: item.modelName || (item.providerType === 'openai' ? 'gpt-4o-mini' : 'gemini-3.1-flash-lite'),
              isEnabled: item.isEnabled !== undefined ? item.isEnabled : false
            };
          }
        }
      }
    }

    async saveConfig(newConfig) {
      this.config = { ...this.config, ...newConfig };
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        // If this provider is part of the custom providers list, update the list
        const data = await chrome.storage.local.get(['ai_custom_providers']);
        const providers = data.ai_custom_providers || [];
        const index = providers.findIndex(p => p.id === this.id);
        if (index !== -1) {
          providers[index] = {
            ...providers[index],
            displayName: this.displayName,
            providerType: this.config.providerType,
            apiKey: this.config.apiKey,
            modelName: this.config.modelName,
            isEnabled: this.config.isEnabled
          };
          await chrome.storage.local.set({ ai_custom_providers: providers });
        } else {
          // Fallback legacy setting
          await chrome.storage.local.set({ ai_custom_config: this.config });
        }
      }
      if (global.aiProviderRegistry) {
        global.aiProviderRegistry.notifyAvailabilityChange(await this.getAvailability());
      }
    }

    isSupported() {
      return true; // Always supported since it's a web API
    }

    async getAvailability() {
      await this.loadConfig();
      if (this.config.isEnabled && this.config.apiKey) {
        return 'available';
      }
      return 'downloadable'; // We can use 'downloadable' to mean 'needs configuration'
    }

    async ensureReady() {
      await this.loadConfig();
      if (!this.config.apiKey) {
        throw new Error("API key is not configured for Custom Cloud AI provider.");
      }
    }

    async prompt(systemPrompt, userMessage, options = {}) {
      await this.ensureReady();
      const messages = [{ role: 'user', content: userMessage }];
      return await this._callAPI(systemPrompt, messages, options);
    }

    async promptJSON(systemPrompt, userMessage, schema, options = {}) {
      const S = global.AIShared;
      const opts = schema ? { ...options, responseSchema: schema } : options;
      const raw = await this.prompt(systemPrompt, userMessage, opts);
      const parsed = S.parseJsonLoose(raw);
      if (parsed !== undefined) return parsed;
      // One paid retry, only when the local repair could not recover anything.
      console.warn("Cloud AI returned invalid JSON, asking once more:", raw);
      const messages = [
        { role: 'user', content: userMessage },
        { role: 'assistant', content: String(raw == null ? '' : raw) },
        { role: 'user', content: 'That was not valid JSON. Reply again with ONLY the corrected JSON value and no other text.' }
      ];
      const retry = await this._callAPI(systemPrompt, messages, opts);
      const repaired = S.parseJsonLoose(retry);
      if (repaired === undefined) throw new Error("The AI answer was not valid JSON.");
      return repaired;
    }

    extractJSON(text) {
      return global.AIShared.extractJSON(text);
    }

    // Models that think before answering; they take a reasoning setting and reject temperature.
    isReasoningModel() {
      const m = String(this.config.modelName || '').toLowerCase();
      if (this.config.providerType === 'openai') return isOpenAIReasoningModel(m);
      return /^gemini-(2\.5|[3-9])/.test(m);
    }

    async createSession(systemPrompt, options = {}) {
      await this.ensureReady();
      const provider = this;
      class CustomCloudSession extends global.AISession {
        constructor() {
          super();
          this.messages = [];
        }
        async prompt(userMessage, promptOptions = {}) {
          this.messages.push({ role: 'user', content: userMessage });
          const res = await provider._callAPI(systemPrompt, this.messages, { ...options, ...promptOptions });
          this.messages.push({ role: 'assistant', content: res });
          return res;
        }
        destroy() {
          this.messages = [];
        }
      }
      return new CustomCloudSession();
    }

    async _fetch(url, options) {
      const signal = options.signal;
      if (signal && signal.aborted) {
        return Promise.reject(new DOMException('Aborted', 'AbortError'));
      }
      
      const requestId = Math.random().toString(36).substring(2, 15);
      
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        return new Promise((resolve, reject) => {
          let aborted = false;
          const onAbort = () => {
            aborted = true;
            chrome.runtime.sendMessage({ action: 'abortFetchCloudAI', requestId });
            reject(new DOMException('Aborted', 'AbortError'));
          };
          if (signal) {
            signal.addEventListener('abort', onAbort);
          }
          
          chrome.runtime.sendMessage({
            action: 'fetchCloudAI',
            requestId,
            url,
            method: options.method,
            headers: options.headers,
            body: options.body
          }, (response) => {
            if (signal) {
              signal.removeEventListener('abort', onAbort);
            }
            if (aborted) return;
            
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
              return;
            }
            if (!response) {
              reject(new Error("No response received from background script"));
              return;
            }
            if (response.error) {
              if (response.error === 'AbortError' || response.error.includes('aborted') || response.error.includes('AbortError')) {
                reject(new DOMException('Aborted', 'AbortError'));
              } else {
                reject(new Error(response.error));
              }
              return;
            }
            resolve({
              ok: response.status >= 200 && response.status < 300,
              status: response.status,
              statusText: response.statusText,
              text: async () => response.text,
              json: async () => JSON.parse(response.text)
            });
          });
        });
      } else {
        return fetch(url, options);
      }
    }

    async _callAPI(systemPrompt, messages, options = {}) {
      const useSchema = !!options.responseSchema && !this._schemaUnsupported;
      try {
        return await this._request(systemPrompt, messages, options, useSchema);
      } catch (e) {
        // Older models reject structured output (or a thinking setting); fall back to plain JSON
        // instructions once, and stop asking for the rest of the session.
        if ((useSchema || options.reasoning) && e.status === 400 && /response_format|json_schema|responseSchema|response_schema|responseMimeType|response_mime_type|reasoning|thinking|schema/i.test(e.message || '')) {
          const schemaRejected = /response_format|json_schema|responseSchema|response_schema|responseMimeType|response_mime_type|schema/i.test(e.message || '');
          if (schemaRejected) this._schemaUnsupported = true;
          return await this._request(systemPrompt, messages, { ...options, reasoning: undefined }, useSchema && !schemaRejected);
        }
        throw e;
      }
    }

    async _request(systemPrompt, messages, options, useSchema) {
      const type = this.config.providerType;
      const apiKey = this.config.apiKey;
      const model = this.config.modelName;
      const temp = options.temperature !== undefined ? options.temperature : 0.2;

      if (type === 'openai') {
        const url = `${BASE_URLS.openai}/v1/chat/completions`;
        const body = {
          model: model,
          messages: [
            { role: 'system', content: systemPrompt },
            ...messages
          ]
        };
        if (isOpenAIReasoningModel(model)) {
          if (options.reasoning) body.reasoning_effort = options.reasoning;
        } else {
          body.temperature = temp;
        }
        if (useSchema) {
          body.response_format = {
            type: 'json_schema',
            json_schema: { name: options.schemaName || 'result', schema: options.responseSchema, strict: true }
          };
        }
        const response = await this._fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`
          },
          body: JSON.stringify(body),
          signal: options.signal
        });
        if (!response.ok) {
          const errText = await response.text();
          throw httpError(`OpenAI API returned status ${response.status}: ${errText}`, response.status);
        }
        const resJson = await response.json();
        return resJson.choices[0].message.content;
      } else {
        // v1beta: structured output and thinking settings are documented there.
        const url = `${BASE_URLS.gemini}/v1beta/models/${model}:generateContent`;
        
        const contents = [];
        if (systemPrompt) {
          contents.push({
            role: 'user',
            parts: [{ text: `SYSTEM INSTRUCTIONS:\n${systemPrompt}` }]
          });
          contents.push({
            role: 'model',
            parts: [{ text: "Understood. I will strictly follow these system instructions and format my filters accordingly." }]
          });
        }

        contents.push(...messages.map(m => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }]
        })));

        const generationConfig = { temperature: temp };
        if (useSchema) {
          generationConfig.responseMimeType = 'application/json';
          generationConfig.responseSchema = toGeminiSchema(options.responseSchema);
        }
        if (options.reasoning === 'high' && this.isReasoningModel()) {
          generationConfig.thinkingConfig = /^gemini-2\.5/i.test(model) ? { thinkingBudget: 4096 } : { thinkingLevel: 'HIGH' };
        }
        const body = { contents, generationConfig };

        const response = await this._fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify(body),
          signal: options.signal
        });
        if (!response.ok) {
          const errText = await response.text();
          throw httpError(`Gemini API returned status ${response.status}: ${errText}`, response.status);
        }
        const resJson = await response.json();
        if (!resJson.candidates || !resJson.candidates[0] || !resJson.candidates[0].content) {
          throw new Error("Gemini API returned empty response candidates. Check API key/model permissions.");
        }
        // Thinking models may return thought parts first; the answer is the text part(s).
        return (resJson.candidates[0].content.parts || []).filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('');
      }
    }
  }

  function httpError(message, status) {
    const e = new Error(message);
    e.status = status;
    return e;
  }

  // o1/o3/o4… and gpt-5 reject `temperature` and take `reasoning_effort` instead.
  function isOpenAIReasoningModel(model) {
    return /^(o\d|gpt-5)/i.test(String(model || ''));
  }

  // Gemini's responseSchema is an OpenAPI subset without additionalProperties.
  function toGeminiSchema(schema) {
    if (Array.isArray(schema)) return schema.map(toGeminiSchema);
    if (!schema || typeof schema !== 'object') return schema;
    const out = {};
    for (const [k, v] of Object.entries(schema)) {
      if (k === 'additionalProperties' || k === '$schema') continue;
      out[k] = (v && typeof v === 'object') ? toGeminiSchema(v) : v;
    }
    return out;
  }

  if (global.aiProviderRegistry) {
    global.aiProviderRegistry.register(new CustomCloudProvider());
  }
  CustomCloudProvider.BASE_URLS = BASE_URLS;
  CustomCloudProvider.baseUrlFor = baseUrlFor;
  CustomCloudProvider.hasUnsupportedEndpoint = hasUnsupportedEndpoint;
  CustomCloudProvider.isOpenAIReasoningModel = isOpenAIReasoningModel;
  CustomCloudProvider.toGeminiSchema = toGeminiSchema;
  global.CustomCloudProvider = CustomCloudProvider;

})(typeof globalThis !== 'undefined' ? globalThis : window);
