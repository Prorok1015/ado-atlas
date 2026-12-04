// AI search: natural-language query → FilterIR. Gathers the project's fields and values, runs a
// staged pipeline on the small on-device model (field selection → names/tags/dates → JSON) or a
// single call (plus an optional verification call) on a cloud model, then validates every rule
// against the project's real values. Pure helpers live in ai-search-lib.js (AISearchLib), shared
// JSON/abort helpers in ai-shared.js (AIShared). Reads at call time: window.api, window.App.backend,
// AdoLib, the SEARCH_* prompt templates, aiProviderRegistry. Loads after those modules.
(function(global) {
  'use strict';

  // Lazy, guarded localization for USER-FACING status/error strings only.
  // MUST stay require-safe under Node: never touch window/i18n at module load.
  // Falls back to the English literal when i18n is unavailable (tests, SW, etc.).
  const L = (k, p) => (typeof window !== 'undefined' && window.i18n) ? window.i18n.t(k, p) : null;
  const LS = (k, fallback, p) => { const v = L(k, p); return v == null ? fallback : v; };
  const Lib = () => global.AISearchLib;
  const S = () => global.AIShared;
  const fmt = (s, p) => String(s).replace(/\{(\w+)\}/g, (m, k) => (p && p[k] != null ? p[k] : m));

  const IDENTITY_FIELDS = ['assigned', 'createdby', 'resolvedby', 'closedby', 'activatedby', 'changedby', 'reviewedby'];
  const CORE_FIELDS = ['type', 'state'];

  class AIUnavailableError extends Error {
    constructor(message) {
      message = message || LS('ai.svc.unavailable', "Built-in AI is not available. Please make sure you are using Chrome 131+ and have enabled on-device AI flags.");
      super(message);
      this.name = "AIUnavailableError";
    }
  }

  // Thrown when nothing usable is left after validation; carries the warnings that explain why.
  class AISearchNoFilterError extends Error {
    constructor(warnings) {
      super(LS('ai.svc.noUsableFilter', "The AI could not turn this query into filters for this project."));
      this.name = "AISearchNoFilterError";
      this.warnings = warnings || [];
    }
  }

  function warning(code, field, value, suggestion) {
    const p = { field, value: Array.isArray(value) ? value.join(', ') : value, suggestion };
    let message;
    if (code === 'unknownField') {
      message = LS('ai.svc.fieldNotRecognized', fmt('Field "{field}" is not recognized and was skipped.', p), p);
    } else if (code === 'unmatched') {
      message = LS('ai.svc.warn.unmatched', fmt('"{value}" does not match any {field} in this project, so it was not used.', p), p);
    } else if (code === 'tooManyCards') {
      message = LS('ai.svc.warn.tooManyCards', fmt('The query has too many OR combinations; only the first {value} were kept.', p), p);
    } else if (suggestion) {
      message = LS('ai.svc.warn.unknownValueSuggest', fmt('"{value}" is not a valid {field} in this project, so that condition was left out. Did you mean "{suggestion}"?', p), p);
    } else {
      message = LS('ai.svc.warn.unknownValue', fmt('"{value}" is not a valid {field} in this project, so that condition was left out.', p), p);
    }
    const w = { code, field, value: p.value, message };
    if (suggestion) w.suggestion = suggestion;
    return w;
  }

  // Thrown when one model call ran past its own limit. `step` is the stage that was waiting
  // (see AISearchLib.planSteps) and `part` the matcher inside it, so the UI can name it.
  class AICallTimeoutError extends Error {
    constructor(info) {
      super(LS('ai.svc.callTimeout', 'The model did not answer in time.'));
      this.name = "AICallTimeoutError";
      Object.assign(this, info);
    }
  }

  function queryMessage(query, options) {
    let msg = `Query: ${JSON.stringify(String(query))}`;
    const refine = options && options.refine;
    if (refine && refine.ir) {
      msg += `\n\nCurrent filter (change it only as the query asks, keep the rest):\n${JSON.stringify(Lib().compactIR(refine.ir))}`;
    }
    return msg;
  }

  class AISearchService {
    constructor(registry) {
      this.registry = registry || global.aiProviderRegistry;
    }

    /**
     * Converts a natural language query into a validated FilterIR structure.
     * @param {string} userQuery
     * @param {object} [options] { provider?, reasoningLevel?, signal?, onProgress?, onStage?, categoryOf?,
     *   refine?: { ir } }. onStage gets {type:'plan', steps, level}, then {type:'start'|'done', step, detail?}.
     * @returns {Promise<{ ir: object, warnings: Array<{code, field, value, suggestion?, message}>, level: string }>}
     */
    async search(userQuery, options = {}) {
      const provider = options.provider || await this.registry.getActive();
      if (!provider) {
        throw new AIUnavailableError();
      }
      const signal = options.signal;
      S().throwIfAborted(signal);

      const ctx = await this.loadContext(options);
      S().throwIfAborted(signal);

      const selectLevel = options.reasoningLevel || 'auto';
      const level = selectLevel === 'auto' ? this.determineReasoningLevel(userQuery) : selectLevel;
      const warnings = [];
      const steps = Lib().planSteps(S().isOnDevice(provider), level);
      // Per-search bookkeeping shared by the stages: the step being waited on and the call count.
      options = { ...options, _trace: { steps, step: null, part: null, calls: 0 } };
      this._emit(options, { type: 'plan', steps, level });

      let pipelineResult;
      if (!S().isOnDevice(provider)) {
        pipelineResult = await this.executeCloudPipeline(provider, userQuery, ctx, level, options);
      } else if (level === 'fast') {
        pipelineResult = await this.executeFastPipeline(provider, userQuery, ctx, options);
      } else if (level === 'balanced') {
        pipelineResult = await this.executeBalancedPipeline(provider, userQuery, ctx, options);
      } else {
        pipelineResult = await this.executeThoroughPipeline(provider, userQuery, ctx, options);
      }
      S().throwIfAborted(signal);

      this._enter(options, 'validate');
      const enrichedIR = await this.enrichIR(pipelineResult.rawIR, ctx.allFields, warnings, {
        matchedAssignees: pipelineResult.matchedAssignees,
        matchedDates: pipelineResult.matchedDates,
        categoryOf: ctx.categoryOf,
      });
      S().throwIfAborted(signal);
      this._leave(options, 'validate');

      const conditionCount = (enrichedIR.rules || []).reduce((n, card) => n + ((card.rules || []).length), 0);
      if (conditionCount === 0) throw new AISearchNoFilterError(warnings);

      return { ir: { where: enrichedIR }, warnings, level };
    }

    /** Project fields with their live values, roster, today and the state-category lookup. */
    async loadContext(options = {}) {
      const api = (typeof window !== 'undefined' && window.api) || null;
      let allFields = [];
      if (api && typeof api.getFilterFields === 'function') {
        allFields = api.getFilterFields().map(f => ({ ...f }));
      }

      let assignees = [];
      try {
        if (api && typeof api.assignees === 'function') assignees = await api.assignees();
      } catch (e) {
        console.warn("Could not load assignees list for AI prompt:", e);
      }

      const today = this.today();
      let iterPaths = [], areaPaths = [], activeTags = [];
      try {
        if (api && typeof api.iterations === 'function') {
          iterPaths = Lib().annotateIterations(await api.iterations(), today);
        }
        if (api && typeof api.areas === 'function') {
          areaPaths = (await api.areas()).map(a => a.path);
        }
        if (api && typeof api.tags === 'function') {
          activeTags = await api.tags();
        }
      } catch (e) {
        console.warn("Could not load iteration/area paths or tags for AI prompt:", e);
      }

      for (const field of allFields) {
        if (field.id === 'iteration' && iterPaths.length) field.allowedValues = iterPaths;
        else if (field.id === 'area' && areaPaths.length) field.allowedValues = areaPaths;
        else if (field.id === 'tags' && activeTags.length) field.allowedValues = activeTags.slice(0, 50);
      }

      return {
        allFields,
        fields: Lib().aiFields(allFields),
        assignees: assignees || [],
        today,
        categoryOf: options.categoryOf || this.categoryOf,
      };
    }

    today() {
      const lib = global.AdoLib;
      if (lib && typeof lib.localDayUtc === 'function') return new Date(lib.localDayUtc(new Date())).toISOString().slice(0, 10);
      return Lib().localToday(new Date());
    }

    categoryOf(state) {
      const app = typeof window !== 'undefined' ? window.App : null;
      if (app && app.backend && typeof app.backend.getStateCategory === 'function') return app.backend.getStateCategory(state);
      return null;
    }

    determineReasoningLevel(query) {
      return Lib().determineReasoningLevel(query);
    }

    _emit(options, event) {
      if (typeof options.onStage === 'function') {
        try { options.onStage(event); } catch (e) { console.warn('AI search onStage listener threw:', e); }
      }
    }

    _enter(options, step) {
      if (options._trace) options._trace.step = step;
      this._emit(options, { type: 'start', step });
    }

    _leave(options, step, detail) {
      this._emit(options, { type: 'done', step, detail });
    }

    // One model call: structured JSON when a schema is given, plain text otherwise. Each call has
    // its own timer on a child of the run's signal, so Stop still aborts it, and an aborted call
    // never continues even if a provider ignores the signal. `part` names a parallel matcher.
    async _ask(provider, { system, user, schema, temperature, options, omitSchemaInput, reasoning, schemaName, part }) {
      const signal = options.signal;
      S().throwIfAborted(signal);
      const trace = options._trace || { calls: 0 };
      const ms = S().callTimeoutFor(provider, trace.calls === 0);
      trace.calls++;
      const call = S().withCallTimeout(signal, ms);
      const opts = { signal: call.signal, temperature: temperature !== undefined ? temperature : 0.1 };
      if (omitSchemaInput) opts.omitResponseConstraintInput = true;
      if (reasoning) opts.reasoning = reasoning;
      if (schemaName) opts.schemaName = schemaName;
      let out;
      try {
        out = await S().raceSignal(schema
          ? provider.promptJSON(system, user, schema, opts)
          : provider.prompt(system, user, opts), call.signal);
      } catch (e) {
        if (call.timedOut && !(signal && signal.aborted)) {
          const steps = trace.steps || [];
          throw new AICallTimeoutError({ step: trace.step, part: part || null, index: steps.indexOf(trace.step) + 1, total: steps.length, ms, onDevice: S().isOnDevice(provider) });
        }
        throw e;
      } finally {
        call.dispose();
      }
      S().throwIfAborted(signal);
      return out;
    }

    _exampleBlock(fields, categoryOf) {
      return Lib().buildExamples(fields, categoryOf);
    }

    _rosterContext(assignees, limit) {
      if (!assignees || !assignees.length) return '';
      const list = limit ? assignees.slice(0, limit) : assignees;
      return `\n<team>\nTeam members (use these exact names for identity fields):\n${list.map(a => `- ${a}`).join('\n')}\n</team>\n`;
    }

    /**
     * On-device, 1 call over a compact field list.
     */
    async executeFastPipeline(provider, query, ctx, options) {
      const onProgress = options.onProgress || (() => {});
      onProgress(LS('ai.svc.analyzing', "Analyzing query and generating filters..."), 0.2);
      this._enter(options, 'build');

      const fields = ctx.fields.map(f => ({ ...f }));
      // Only tags the query literally mentions: the full tag list would crowd the small context.
      const tagsField = fields.find(f => f.id === 'tags');
      if (tagsField && tagsField.allowedValues) {
        const q = query.toLowerCase();
        tagsField.allowedValues = tagsField.allowedValues.filter(t => q.includes(t.toLowerCase()));
      }
      const maxVals = provider.maxAllowedValuesLimit || 10;
      const system = Lib().fillTemplate(global.SEARCH_SYSTEM_PROMPT_TEMPLATE, {
        fieldsSchema: Lib().describeFields(fields, maxVals),
        extraContext: this._rosterContext(ctx.assignees, 20),
        today: ctx.today,
        examples: this._exampleBlock(fields, ctx.categoryOf),
      });
      const rawIR = await this._ask(provider, {
        system, user: queryMessage(query, options), schema: Lib().buildFilterSchema(fields), options, omitSchemaInput: true,
      });
      this._leave(options, 'build');
      onProgress(LS("ai.svc.applyingFilters", "Applying filters..."), 1.0);
      return { rawIR, matchedAssignees: {}, matchedDates: {} };
    }

    // Stage 1 (on-device): which fields does the query constrain?
    async _selectFields(provider, query, ctx, options) {
      const ids = ctx.fields.map(f => f.id);
      const compact = ctx.fields.map(f => `${f.id}: ${f.displayName}`).join(', ');
      const system = Lib().fillTemplate(global.SEARCH_SELECT_FIELDS_PROMPT, { fields_list: compact });
      const out = await this._ask(provider, {
        system, user: queryMessage(query, options), schema: Lib().buildFieldSelectSchema(ids), options,
      });
      const list = Array.isArray(out) ? out : String(out || '').split(',');
      return list.map(s => String(s).trim().toLowerCase()).filter(id => ids.includes(id));
    }

    // Stage 2 (on-device): tags / people / dates, each only when the query needs it, in parallel.
    async _resolveEntities(provider, query, ctx, selectedIds, options) {
      const tasks = [];
      let matchedAssignees = {};
      let matchedDates = {};
      const tagsField = ctx.fields.find(f => f.id === 'tags');
      if (selectedIds.includes('tags') && tagsField) {
        tasks.push(this._matchTagsSemantically(provider, query, tagsField, options));
      }
      if (selectedIds.some(id => IDENTITY_FIELDS.includes(id)) && ctx.assignees.length) {
        tasks.push(this._matchAssigneesSemantically(provider, query, ctx.assignees, options).then(r => { matchedAssignees = r; }));
      }
      const dateFields = ctx.fields.filter(f => Lib().isDateField(f)).map(f => f.id);
      const pickedDate = selectedIds.some(id => dateFields.includes(id));
      if (dateFields.length && (pickedDate || Lib().hasDateWords(query))) {
        const targets = pickedDate ? dateFields.filter(id => selectedIds.includes(id)) : dateFields;
        tasks.push(this._matchDatesSemantically(provider, query, targets, options, ctx.today).then(r => { matchedDates = r; }));
      }
      await Promise.all(tasks);
      for (const key of Object.keys(matchedDates)) {
        if (!selectedIds.includes(key)) selectedIds.push(key);
      }
      return { matchedAssignees, matchedDates };
    }

    _resolvedContext(matchedAssignees, matchedDates) {
      let out = '';
      const names = Object.values(matchedAssignees || {});
      if (names.length) out += `\n<resolved>\nPeople in the query: ${JSON.stringify(names)}. Use exactly these values.\n</resolved>\n`;
      if (matchedDates && Object.keys(matchedDates).length) out += `\n<resolved>\nDates in the query: ${JSON.stringify(matchedDates)}. Use exactly these values.\n</resolved>\n`;
      return out;
    }

    _selectedFields(ctx, selectedIds) {
      return ctx.fields.filter(f => selectedIds.includes(f.id.toLowerCase()) || CORE_FIELDS.includes(f.id));
    }

    /**
     * On-device: field selection → entity resolution → JSON, each in a clean context.
     */
    async executeBalancedPipeline(provider, query, ctx, options) {
      const onProgress = options.onProgress || (() => {});
      onProgress(LS("ai.svc.selectingFields", "Selecting relevant fields..."), 0.1);
      this._enter(options, 'fields');
      const selectedIds = await this._selectFields(provider, query, ctx, options);
      this._leave(options, 'fields', { ids: selectedIds.slice() });

      onProgress(LS("ai.svc.resolvingEntities", "Resolving entities (tags/names/dates)..."), 0.35);
      this._enter(options, 'entities');
      const { matchedAssignees, matchedDates } = await this._resolveEntities(provider, query, ctx, selectedIds, options);
      this._leave(options, 'entities', { people: matchedAssignees, dates: matchedDates });

      onProgress(LS("ai.svc.generatingJson", "Generating JSON filter..."), 0.6);
      this._enter(options, 'build');
      const fields = this._selectedFields(ctx, selectedIds);
      const maxVals = provider.maxAllowedValuesLimit || 10;
      const system = Lib().fillTemplate(global.SEARCH_DIRECT_JSON_PROMPT, {
        selectedFieldsSchema: Lib().describeFields(fields, maxVals),
        resolvedContext: this._resolvedContext(matchedAssignees, matchedDates),
        today: ctx.today,
        examples: this._exampleBlock(ctx.fields, ctx.categoryOf),
      });
      const rawIR = await this._ask(provider, {
        system, user: queryMessage(query, options), schema: Lib().buildFilterSchema(fields), options, omitSchemaInput: true,
      });
      this._leave(options, 'build');
      onProgress(LS("ai.svc.applyingFilters", "Applying filters..."), 1.0);
      return { rawIR, matchedAssignees, matchedDates };
    }

    /**
     * On-device: like Balanced, plus an intent-restatement pass (translation, synonyms, logic)
     * before the JSON is compiled.
     */
    async executeThoroughPipeline(provider, query, ctx, options) {
      const onProgress = options.onProgress || (() => {});
      onProgress(LS("ai.svc.selectingFields", "Selecting relevant fields..."), 0.1);
      this._enter(options, 'fields');
      const selectedIds = await this._selectFields(provider, query, ctx, options);
      this._leave(options, 'fields', { ids: selectedIds.slice() });

      onProgress(LS("ai.svc.resolvingEntities", "Resolving entities (tags/names/dates)..."), 0.25);
      this._enter(options, 'entities');
      const { matchedAssignees, matchedDates } = await this._resolveEntities(provider, query, ctx, selectedIds, options);
      this._leave(options, 'entities', { people: matchedAssignees, dates: matchedDates });

      onProgress(LS("ai.svc.enrichingIntent", "Enriching query intent & synonyms..."), 0.4);
      this._enter(options, 'intent');
      const fields = this._selectedFields(ctx, selectedIds);
      const maxVals = provider.maxAllowedValuesLimit || 10;
      const fieldsText = Lib().describeFields(fields, maxVals);
      const resolved = this._resolvedContext(matchedAssignees, matchedDates);
      const typeField = ctx.fields.find(f => f.id === 'type');
      const exampleType = (typeField && typeField.allowedValues && typeField.allowedValues[0]) || 'Task';
      const enrichSystem = Lib().fillTemplate(global.SEARCH_ENRICH_INTENT_PROMPT, {
        selectedFieldsSchema: fieldsText,
        resolvedContext: resolved,
        exampleQuery: `my open ${exampleType.toLowerCase()} items in this sprint`,
        exampleType,
      });
      const intent = await this._ask(provider, { system: enrichSystem, user: queryMessage(query, options), temperature: 0.3, options });

      this._leave(options, 'intent');
      onProgress(LS("ai.svc.compilingJson", "Compiling intent to JSON filter..."), 0.7);
      this._enter(options, 'build');
      const compileSystem = Lib().fillTemplate(global.SEARCH_COMPILE_JSON_PROMPT, {
        selectedFieldsSchema: fieldsText,
        today: ctx.today,
      });
      const rawIR = await this._ask(provider, {
        system: compileSystem,
        user: `${queryMessage(query, options)}\n\nIntent:\n${String(intent || '').trim()}`,
        schema: Lib().buildFilterSchema(fields),
        options,
        omitSchemaInput: true,
      });
      this._leave(options, 'build');
      onProgress(LS("ai.svc.applyingFilters", "Applying filters..."), 1.0);
      return { rawIR, matchedAssignees, matchedDates };
    }

    /**
     * Cloud: no stages (a large model handles the full context in one go, and every call is paid).
     * fast = 1 compact call; balanced = 1 call with full context + examples;
     * thorough = balanced with more reasoning + 1 verification call.
     */
    async executeCloudPipeline(provider, query, ctx, level, options) {
      const onProgress = options.onProgress || (() => {});
      const compact = level === 'fast';
      const reasoning = level === 'thorough' ? 'high' : (compact ? 'low' : undefined);
      const fieldsText = Lib().describeFields(ctx.fields, compact ? 10 : 0);
      const extraContext = this._rosterContext(ctx.assignees, compact ? 20 : 0);
      const schema = Lib().buildFilterSchema(ctx.fields);

      onProgress(LS('ai.svc.analyzing', "Analyzing query and generating filters..."), 0.2);
      this._enter(options, 'build');
      const system = Lib().fillTemplate(global.SEARCH_SYSTEM_PROMPT_TEMPLATE, {
        fieldsSchema: fieldsText,
        extraContext,
        today: ctx.today,
        examples: compact ? '' : this._exampleBlock(ctx.fields, ctx.categoryOf),
      });
      let rawIR = await this._ask(provider, { system, user: queryMessage(query, options), schema, options, reasoning, schemaName: 'work_item_filter' });
      this._leave(options, 'build');

      if (level === 'thorough') {
        onProgress(LS('ai.svc.verifying', "Checking the filter against project values..."), 0.6);
        this._enter(options, 'verify');
        const verifySystem = Lib().fillTemplate(global.SEARCH_VERIFY_PROMPT, { fieldsSchema: fieldsText, extraContext, today: ctx.today });
        const verified = await this._ask(provider, {
          system: verifySystem,
          user: `${queryMessage(query, options)}\n\nCandidate filter:\n${JSON.stringify(rawIR)}`,
          schema, options, reasoning, schemaName: 'work_item_filter',
        });
        if (verified && typeof verified === 'object') rawIR = verified;
        this._leave(options, 'verify');
      }
      onProgress(LS("ai.svc.applyingFilters", "Applying filters..."), 1.0);
      return { rawIR, matchedAssignees: {}, matchedDates: {} };
    }

    /** Lenient JSON text from a model answer (kept for callers/tests; see AIShared.extractJSON). */
    extractJSON(text) {
      return S().extractJSON(text);
    }

    /**
     * Validates and normalizes the model's filter against the project's fields and values.
     * Unknown fields and values never reach the filter: they become warnings instead.
     */
    async enrichIR(rawIR, filterFields, warnings, options = {}) {
      if (!rawIR || typeof rawIR !== 'object') {
        rawIR = {};
      }
      const lib = Lib();
      const categoryOf = options.categoryOf || (s => this.categoryOf(s));

      for (const u of (Array.isArray(rawIR.unmatched) ? rawIR.unmatched : [])) {
        if (u && u.text) warnings.push(warning('unmatched', String(u.field || ''), String(u.text)));
      }

      // Normalize root structure
      let rootGroup = rawIR.where;
      if (!rootGroup && Array.isArray(rawIR.filters)) {
        // Fallback for hallucinated "filters" array format from SLMs (like Gemini Nano)
        rootGroup = {
          logic: 'AND',
          rules: rawIR.filters.map(f => {
            if (!f || typeof f !== 'object') return null;
            const keys = Object.keys(f);
            const fieldKey = keys.find(k => k !== 'operator' && k !== 'op' && k !== 'value');
            if (fieldKey) {
              const valObj = f[fieldKey];
              if (valObj && typeof valObj === 'object' && !Array.isArray(valObj)) {
                return { field: fieldKey, op: valObj.operator || valObj.op || '=', value: valObj.value };
              }
              return { field: fieldKey, op: f.operator || f.op || '=', value: f.value !== undefined ? f.value : f[fieldKey] };
            }
            return null;
          }).filter(Boolean)
        };
      }
      if (!rootGroup || typeof rootGroup !== 'object') {
        rootGroup = { logic: 'AND', rules: [] };
      }

      rootGroup.kind = 'group';
      rootGroup.id = rootGroup.id || this.generateId();
      rootGroup.logic = String(rootGroup.logic || 'AND').toUpperCase();
      if (rootGroup.logic !== 'AND' && rootGroup.logic !== 'OR') {
        rootGroup.logic = 'AND';
      }

      const matchedAssignees = options.matchedAssignees || {};
      const matchedDates = options.matchedDates || {};
      let rules = Array.isArray(rootGroup.rules) ? rootGroup.rules : [];

      // Dates resolved by the date stage win over whatever the final pass wrote for that field.
      const dateKeys = Object.keys(matchedDates || {});
      if (dateKeys.length) {
        for (const key of dateKeys) {
          const dateVal = this.normalizeValueDateMacros(matchedDates[key]);
          if (typeof dateVal !== 'string' || !dateVal) continue;
          const op = dateVal.includes('...') ? 'RANGE' : '=';
          const dateRules = rules.filter(r => r && r.field && String(r.field).toLowerCase() === key.toLowerCase());
          if (dateRules.length) {
            dateRules[0].op = op;
            dateRules[0].value = dateVal;
            for (let i = 1; i < dateRules.length; i++) dateRules[i]._remove = true;
          } else {
            rules.push({ field: key, op, value: dateVal });
          }
        }
        rules = rules.filter(r => !r || !r._remove);
        rootGroup.rules = rules;
      }

      const generateId = () => this.generateId();

      const findField = (name) => {
        const fieldLower = String(name).toLowerCase().trim();
        let f = filterFields.find(x => (x.id && x.id.toLowerCase() === fieldLower) || (x.displayName && x.displayName.toLowerCase() === fieldLower));
        if (f) return f;
        const alias = {
          status: 'state', 'состояние': 'state', 'статус': 'state',
          assignee: 'assigned', assignedto: 'assigned', 'исполнитель': 'assigned',
          sprint: 'iteration', 'спринт': 'iteration',
          'area path': 'area', 'область': 'area',
          parentid: 'parent', 'родитель': 'parent',
          name: 'title', 'название': 'title',
          description: 'desc', 'описание': 'desc',
          'story points': 'storypoints',
          created: 'createddate', changed: 'changeddate',
        }[fieldLower];
        return alias ? filterFields.find(x => x.id === alias) : null;
      };

      const resolveFullPath = (shortVal, fullPaths) => {
        if (typeof shortVal !== 'string' || !fullPaths || fullPaths.length === 0) return shortVal;
        const valLower = shortVal.toLowerCase().trim();
        if (valLower.startsWith('@')) return shortVal;
        const clean = fullPaths.map(lib.stripAnnotation);
        if (valLower.includes('\\')) return clean.find(p => p.toLowerCase() === valLower) || shortVal;
        return clean.find(p => p.toLowerCase().endsWith('\\' + valLower) || p.toLowerCase() === valLower) || shortVal;
      };

      const processCondition = async (cond) => {
        if (!cond || typeof cond !== 'object' || !cond.field) return null;

        const matchedField = findField(cond.field);
        if (!matchedField) {
          warnings.push(warning('unknownField', String(cond.field), cond.value));
          return null;
        }

        let val = cond.value;
        if (val === undefined || val === null) val = "";
        val = this.normalizeValueDateMacros(val);

        let op = String(cond.op || '=').toUpperCase().trim();
        if (op === '!=') op = '<>';
        if (op === '==') op = '=';
        if (typeof val === 'string' && val.includes('...')) op = 'RANGE';
        if (Array.isArray(val) && !['IN', 'NOT IN', 'CONTAINS', 'NOT CONTAINS'].includes(op)) {
          op = (op === '<>') ? 'NOT IN' : 'IN';
        }
        if ((op === 'IN' || op === 'NOT IN') && !Array.isArray(val)) val = [val];

        if (matchedField.id === 'iteration' || matchedField.id === 'area') {
          val = Array.isArray(val) ? val.map(lib.stripAnnotation) : lib.stripAnnotation(val);
          if (matchedField.allowedValues) {
            val = Array.isArray(val) ? val.map(v => resolveFullPath(v, matchedField.allowedValues)) : resolveFullPath(val, matchedField.allowedValues);
          }
        }

        // Closed lists (type, state, priority, …): exact → synonym → category → spelling, else warn.
        if (lib.isClosedList(matchedField)) {
          const isState = matchedField.id === 'state';
          const list = Array.isArray(val) ? val : [val];
          const out = [];
          let expanded = false;
          for (const v of list) {
            if (typeof v !== 'string' || v === '' || (v.startsWith('@') && !lib.STATE_MACROS.includes(v.toLowerCase()))) { out.push(v); continue; }
            const r = lib.resolveValue(v, matchedField.allowedValues, isState ? { categoryOf } : {});
            if (r.status === 'unresolved') {
              warnings.push(warning('unknownValue', matchedField.id, v, r.suggestion));
            } else if (r.values) {
              out.push(...r.values);
              expanded = true;
            } else {
              out.push(r.value);
            }
          }
          const unique = [...new Set(out)];
          if (!unique.length) return null;
          if (Array.isArray(val) || expanded || unique.length > 1) {
            if (op === '=' || op === 'IN') op = 'IN';
            else if (op === '<>' || op === 'NOT IN') op = 'NOT IN';
            val = unique;
          } else {
            val = unique[0];
          }
        }

        if (Array.isArray(val) && val.length === 1 && (op === 'IN' || op === 'NOT IN')) {
          op = op === 'IN' ? '=' : '<>';
          val = val[0];
        }

        if (matchedField.operators && matchedField.operators.length > 0) {
          if (op === 'RANGE' && lib.isDateField(matchedField)) {
            // Virtual RANGE operator is allowed for dates
          } else if (!matchedField.operators.includes(op)) {
            op = matchedField.operators[0];
          }
        }

        if (matchedField.type === 'user' || matchedField.id === 'assigned') {
          const valArray = Array.isArray(val) ? val : [val];
          const resolvedArray = (await Promise.all(valArray.map(v => this.resolveIdentity(v, matchedAssignees)))).flat();
          const matchedList = Object.values(matchedAssignees).flat();
          const unresolvedIdxs = [];
          for (let i = 0; i < resolvedArray.length; i++) {
            if (resolvedArray[i] !== '@me' && !matchedList.includes(resolvedArray[i])) unresolvedIdxs.push(i);
          }
          // Values the final pass garbled are paired, in order, with names the people stage found.
          const unmatchedNames = matchedList.filter(u => !resolvedArray.includes(u));
          for (let k = 0; k < Math.min(unresolvedIdxs.length, unmatchedNames.length); k++) {
            resolvedArray[unresolvedIdxs[k]] = unmatchedNames[k];
          }
          const finalResolved = resolvedArray.filter(Boolean);
          if (finalResolved.length > 1) {
            val = finalResolved;
            op = op === '<>' || op === 'NOT IN' ? 'NOT IN' : 'IN';
          } else if (finalResolved.length === 1) {
            val = finalResolved[0];
            if (op === 'IN') op = '=';
            if (op === 'NOT IN') op = '<>';
          } else {
            val = cond.value;
          }
        }

        return { id: generateId(), kind: 'condition', field: matchedField.id, op, value: val };
      };

      const toCard = (conds) => ({ id: generateId(), kind: 'group', logic: 'AND', rules: conds });

      if (rootGroup.logic === 'AND') {
        const conditions = [];
        const orGroups = [];
        for (const rule of rules) {
          if (rule && rule.field) {
            const cond = await processCondition(rule);
            if (cond) conditions.push(cond);
          } else if (rule && Array.isArray(rule.rules)) {
            const subConds = [];
            for (const subRule of rule.rules) {
              const cond = await processCondition(subRule);
              if (cond) subConds.push(cond);
            }
            if (String(rule.logic || '').toUpperCase() === 'OR') {
              if (subConds.length) orGroups.push(subConds);
            } else {
              conditions.push(...subConds);
            }
          }
        }

        if (orGroups.length) {
          const { cards, truncated } = lib.distributeOr(conditions, orGroups, c => ({ ...c, id: generateId() }));
          if (truncated) warnings.push(warning('tooManyCards', '', String(lib.MAX_CARDS)));
          return { id: generateId(), kind: 'group', logic: 'OR', rules: cards.map(toCard) };
        }
        return { id: generateId(), kind: 'group', logic: 'OR', rules: [toCard(conditions)] };
      }

      const cards = [];
      for (const rule of rules) {
        if (rule && Array.isArray(rule.rules)) {
          const cardConditions = [];
          for (const subRule of rule.rules) {
            const cond = await processCondition(subRule);
            if (cond) cardConditions.push(cond);
          }
          if (cardConditions.length) {
            cards.push({ id: rule.id || generateId(), kind: 'group', logic: String(rule.logic || 'AND').toUpperCase(), rules: cardConditions });
          }
        } else if (rule && rule.field) {
          const cond = await processCondition(rule);
          if (cond) cards.push(toCard([cond]));
        }
      }
      if (!cards.length) cards.push(toCard([]));
      return { id: rootGroup.id || generateId(), kind: 'group', logic: 'OR', rules: cards };
    }

    /**
     * Resolves the user identity string against the roster.
     */
    async resolveIdentity(value, matchedAssignees = {}) {
      if (!value || typeof value !== 'string') return value;

      const cleanVal = value.trim();
      const lval = cleanVal.toLowerCase();
      if (lval === 'me' || lval === '@me') {
        return '@me';
      }

      if (matchedAssignees && typeof matchedAssignees === 'object') {
        const matchedKey = Object.keys(matchedAssignees).find(k =>
          k.toLowerCase() === lval ||
          lval.includes(k.toLowerCase()) ||
          k.toLowerCase().includes(lval)
        );
        if (matchedKey) {
          return matchedAssignees[matchedKey];
        }
      }

      try {
        const assignees = (typeof window !== 'undefined' && window.api && typeof window.api.assignees === 'function')
          ? await window.api.assignees()
          : [];
        if (assignees && assignees.length > 0) {
          let matched = assignees.find(u => u.toLowerCase() === lval);
          if (matched) return matched;
          matched = assignees.find(u => u.toLowerCase().includes(lval));
          if (matched) return matched;
        }
      } catch (e) {
        console.warn("Error fuzzy matching assignee roster:", e);
      }
      return cleanVal;
    }

    // Sub-stage failures only lose a hint; an abort/timeout must still stop the whole search.
    _softFail(e, options, label) {
      if (S().isAbortError(e) || (e && e.name === 'AICallTimeoutError') || (options.signal && options.signal.aborted)) throw e;
      console.warn(label, e);
    }

    /**
     * Narrows the tag list to the tags the query is about.
     */
    async _matchTagsSemantically(provider, query, tagsField, options) {
      if (!tagsField || !tagsField.allowedValues || tagsField.allowedValues.length === 0) return;
      let names = null;
      try {
        const system = Lib().fillTemplate(global.SEARCH_MATCH_TAGS_PROMPT, { tagsList: tagsField.allowedValues.join(', ') });
        names = await this._ask(provider, {
          system, user: queryMessage(query, options), options, part: 'tags',
          schema: { type: 'array', items: { type: 'string', enum: tagsField.allowedValues.slice() } },
        });
      } catch (e) {
        this._softFail(e, options, "Semantic tag matching failed:");
      }
      if (Array.isArray(names)) {
        const lower = names.map(s => String(s).trim().toLowerCase());
        const hits = tagsField.allowedValues.filter(tag => lower.includes(tag.toLowerCase()));
        if (hits.length) tagsField.allowedValues = hits;
      }
    }

    /**
     * Maps the names in the query to roster names.
     */
    async _matchAssigneesSemantically(provider, query, assignees, options) {
      if (!assignees || assignees.length === 0) return {};
      let parsed = null;
      try {
        const system = Lib().fillTemplate(global.SEARCH_MATCH_ASSIGNEES_PROMPT, { assigneesList: assignees.join(', ') });
        parsed = await this._ask(provider, {
          system, user: queryMessage(query, options), options, part: 'people',
          schema: { type: 'object', additionalProperties: { type: 'string', enum: [...assignees, '@me'] } },
        });
      } catch (e) {
        this._softFail(e, options, "Semantic assignees matching failed:");
      }
      const map = {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const key of Object.keys(parsed)) {
          const v = String(parsed[key]).trim();
          if (v === '@me') { map[key] = v; continue; }
          const exact = assignees.find(a => a.toLowerCase() === v.toLowerCase());
          if (exact) map[key] = exact;
        }
      }
      return map;
    }

    /**
     * Extracts date ranges for the given date fields.
     */
    async _matchDatesSemantically(provider, query, dateFields, options, today) {
      if (!dateFields || dateFields.length === 0) return {};
      let parsed = null;
      try {
        const system = Lib().fillTemplate(global.SEARCH_MATCH_DATES_PROMPT, { dateFields: dateFields.join(', '), today: today || this.today() });
        const properties = {};
        for (const id of dateFields) properties[id] = { type: 'string' };
        parsed = await this._ask(provider, {
          system, user: queryMessage(query, options), options, part: 'dates',
          schema: { type: 'object', properties, additionalProperties: false },
        });
      } catch (e) {
        this._softFail(e, options, "Semantic dates matching failed:");
      }
      const out = {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const lower = dateFields.map(f => f.toLowerCase());
        for (const key of Object.keys(parsed)) {
          const v = this.normalizeValueDateMacros(parsed[key]);
          if (lower.includes(key.toLowerCase()) && typeof v === 'string' && v.trim()) out[key.toLowerCase()] = v;
        }
      }
      return out;
    }

    normalizeValueDateMacros(val) {
      if (typeof val === 'string') {
        let s = val.trim();
        if (s.endsWith('...')) {
          s = s + '@today';
        } else if (s.startsWith('...')) {
          s = '@today-365' + s;
        }
        if (s.includes('...')) {
          const parts = s.split('...');
          return parts.map(p => this.normalizeDateMacro(p)).join('...');
        }
        return this.normalizeDateMacro(s);
      }
      if (Array.isArray(val)) {
        return val.map(v => this.normalizeValueDateMacros(v));
      }
      if (val && typeof val === 'object') {
        const min = val.min || val.start || val.from;
        const max = val.max || val.end || val.to;
        if (min && max) {
          if (typeof min === 'string' && min.includes('...')) {
            return this.normalizeValueDateMacros(min);
          }
          return `${this.normalizeValueDateMacros(min)}...${this.normalizeValueDateMacros(max)}`;
        }
        if (min) return this.normalizeValueDateMacros(min + '...');
        if (max) return this.normalizeValueDateMacros('...' + max);
      }
      return val;
    }

    normalizeDateMacro(value) {
      if (typeof value !== 'string') return value;
      const val = value.trim();
      const match = val.match(/^@(today|currentdate|date)\s*([-+])\s*(\d+)\s*([a-z]*)$/i);
      if (match) {
        const sign = match[2];
        const num = parseInt(match[3], 10);
        const unit = match[4].toLowerCase();
        let days = num;
        if (unit.startsWith('m')) days = num * 30;
        else if (unit.startsWith('w')) days = num * 7;
        else if (unit.startsWith('y')) days = num * 365;
        return `@today${sign}${days}`;
      }
      return val;
    }

    generateId() {
      return Math.random().toString(36).substring(2, 9);
    }
  }

  global.AISearchService = AISearchService;
  global.AISearchNoFilterError = AISearchNoFilterError;
  global.AICallTimeoutError = AICallTimeoutError;
  global.aiSearchService = new AISearchService();

})(typeof globalThis !== 'undefined' ? globalThis : window);
