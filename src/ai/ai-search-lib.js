// Pure kernel of AI search (ai-search-service.js): reasoning-level choice, date-word detection,
// field trimming, JSON Schemas for structured output, value resolution against the project's
// allowed values (exact → synonym → state category → spelling → unresolved), and nested-OR
// expansion into filter cards. No DOM, no chrome.*, no fetch — loaded by tests/ai.test.js in Node.
// Loads before ai-search-service.js; reads no globals.
(function (global) {
  'use strict';

  const fold = s => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

  // ---- Reasoning level ----------------------------------------------------------------------
  // Logic/negation words in en/ru/es/fr/de. Matched as whole tokens: a hyphenated token like
  // "no-repro" or "non-blocking" is a tag-like term, not logic.
  const LOGIC_WORDS = new Set([
    'or', 'not', 'except', 'without', 'excluding', 'either', 'neither', 'nor', 'no',
    'или', 'не', 'кроме', 'либо', 'без', 'ни',
    'o', 'excepto', 'menos', 'sin', 'ni',
    'ou', 'pas', 'sauf', 'sans',
    'oder', 'nicht', 'ohne', 'ausser', 'außer', 'kein', 'keine', 'keiner',
  ]);
  const SIMPLE_WORD_RE = /^(my|active|closed|open|done|assigned|to|me|bug|bugs|task|tasks|feature|features|story|stories|issue|issues|epic|epics|work|item|items|id|ids|tags?|priorit(y|ies)|states?|status|created|changed|by|for|all|the)$/i;

  function tokens(q) {
    return String(q || '').toLowerCase().split(/[\s,.;:!?"'«»()[\]{}]+/u).filter(Boolean);
  }

  function hasLogic(query) {
    if (/[|&()]/.test(query)) return true;
    return tokens(query).some(t => !t.includes('-') && LOGIC_WORDS.has(t));
  }

  function determineReasoningLevel(query) {
    const q = String(query || '').toLowerCase().trim();
    if (hasLogic(q)) return 'thorough';
    if (/^[a-z0-9\s.,?!#@_-]+$/i.test(q)) {
      const words = q.replace(/[.,?!#@_-]/g, ' ').split(/\s+/).filter(Boolean);
      if (words.every(w => /^[0-9]+$/.test(w) || SIMPLE_WORD_RE.test(w))) {
        if (hasDateWords(q) || /\b(sprint|iteration)\b/.test(q)) return 'balanced';
        return words.length <= 3 ? 'fast' : 'balanced';
      }
    }
    return 'balanced';
  }

  // ---- Date words (en / de / es / ru) -------------------------------------------------------
  // Cheap gate for the on-device date stage: a miss only costs the date pass, a false hit costs
  // one extra small call.
  const DATE_WORD_RE = new RegExp([
    '\\b(today|yesterday|tomorrow|tonight|days?|weeks?|weekly|months?|years?|quarters?|ago|since|before|after|until|recent(ly)?|older|newer|latest|oldest|dated?|deadline|due|overdue|stale|created|changed|modified|updated|closed on|this (week|month|year)|last (week|month|year|\\d+))\\b',
    '\\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\\b',
    '\\b\\d{4}-\\d{1,2}(-\\d{1,2})?\\b|\\b\\d{1,2}[./]\\d{1,2}([./]\\d{2,4})?\\b',
    '\\b(heute|gestern|morgen|tage?n?|wochen?|monat(e|en)?|jahr(e|en)?|seit|vor|letzte[nrms]?|erstellt|geändert|aktualisiert|fällig|überfällig)\\b',
    '\\b(hoy|ayer|mañana|días?|semanas?|mes(es)?|años?|desde|hace|antes|después|últim[oa]s?|cread[oa]s?|modificad[oa]s?|actualizad[oa]s?|vencid[oa]s?)\\b',
    '(сегодня|вчера|завтра|недел|месяц|год[ау]?\\b|дн(я|ей)\\b|день|назад|после|прошл|последн|создан|изменен|обновлен|просрочен|срок)',
  ].join('|'), 'iu');

  function hasDateWords(query) {
    return DATE_WORD_RE.test(String(query || ''));
  }

  // ---- Dates ----------------------------------------------------------------------------------
  // The user's local calendar day as YYYY-MM-DD (not UTC: near midnight that is a day off).
  function localToday(now) {
    const d = now || new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // "Path (current)", "Path (current-1)", … relative to the sprint that contains today.
  function annotateIterations(iters, todayStr) {
    const day = v => (v ? String(v).slice(0, 10) : '');
    let currentIdx = -1;
    const active = iters.filter(i => i.start && i.finish && day(i.start) <= todayStr && todayStr <= day(i.finish));
    if (active.length) {
      // The shortest one wins (a 2-week sprint inside a 3-month milestone).
      active.sort((a, b) => (Date.parse(a.finish) - Date.parse(a.start)) - (Date.parse(b.finish) - Date.parse(b.start)));
      currentIdx = iters.indexOf(active[0]);
    }
    if (currentIdx === -1) {
      currentIdx = iters.findIndex(i => i.start && day(i.start) > todayStr);
      if (currentIdx > 0) currentIdx -= 1;
    }
    return iters.map((i, idx) => {
      let label;
      if (currentIdx === -1) label = 'future';
      else if (idx === currentIdx) label = 'current';
      else label = idx < currentIdx ? `current-${currentIdx - idx}` : `current+${idx - currentIdx}`;
      return `${i.path} (${label})`;
    });
  }

  function stripAnnotation(v) {
    return typeof v === 'string' ? v.replace(/\s*\((current|past|future|current[+-]\d+)\)$/i, '').trim() : v;
  }

  // ---- Fields -------------------------------------------------------------------------------
  const DATE_TYPES = ['date', 'dateTime'];
  const isDateField = f => !!f && DATE_TYPES.includes(f.type);
  // Values the resolver checks against a closed list. Tags, people and paths are matched elsewhere.
  const isClosedList = f => !!f && Array.isArray(f.allowedValues) && f.allowedValues.length > 0 &&
    !['tags', 'assigned', 'iteration', 'area'].includes(f.id) && f.type !== 'user';

  // Fields worth showing the model: drops bookkeeping noise flagged by the API layer.
  function aiFields(filterFields) {
    return (filterFields || []).filter(f => f && f.id && !f.aiNoise);
  }

  function describeFields(fields, maxVals) {
    return fields.map(f => {
      let line = `- ${f.id} (type: ${f.type}, name: ${f.displayName}`;
      if (f.allowedValues && f.allowedValues.length) {
        const vals = maxVals ? f.allowedValues.slice(0, maxVals) : f.allowedValues;
        line += `, values: ${vals.join(', ')}`;
        if (maxVals && f.allowedValues.length > maxVals) line += ', …';
      }
      return line + ')';
    }).join('\n');
  }

  // ---- State categories ---------------------------------------------------------------------
  // Category macros the model may emit for "state", expanded here from the project's own states.
  const STATE_MACROS = ['@open', '@done', '@inprogress', '@proposed', '@removed'];

  const CATEGORY_WORDS = {
    '@open': ['open', 'opened', 'active', 'unfinished', 'not done', 'not closed', 'incomplete', 'unresolved', 'pending', 'remaining', 'outstanding',
      'offen', 'offene', 'aktiv', 'unerledigt', 'abierto', 'abiertos', 'abierta', 'abiertas', 'activo', 'activos', 'pendiente', 'pendientes',
      'открыт', 'открытые', 'открытый', 'активные', 'активный', 'незакрытые', 'незавершенные'],
    '@done': ['done', 'closed', 'finished', 'completed', 'complete', 'resolved', 'fixed',
      'fertig', 'erledigt', 'geschlossen', 'abgeschlossen', 'cerrado', 'cerrados', 'cerrada', 'cerradas', 'hecho', 'hechos', 'terminado', 'terminados', 'resuelto', 'resueltos',
      'закрыт', 'закрытые', 'закрытый', 'готов', 'готовые', 'выполнен', 'выполненные', 'завершен', 'завершенные', 'решен', 'решенные'],
    '@inprogress': ['in progress', 'doing', 'wip', 'working', 'started', 'ongoing', 'in arbeit', 'en curso', 'en progreso', 'в работе', 'в процессе'],
    '@proposed': ['new', 'proposed', 'todo', 'to do', 'backlog', 'not started', 'neu', 'nuevo', 'nuevos', 'новые', 'новый', 'новая'],
    '@removed': ['removed', 'cancelled', 'canceled', 'deleted', 'obsolete', 'entfernt', 'eliminado', 'cancelado', 'удален', 'отменен'],
  };

  function categoryMacroFor(value) {
    const v = fold(value);
    if (STATE_MACROS.includes(v)) return v;
    for (const [macro, words] of Object.entries(CATEGORY_WORDS)) {
      if (words.some(w => fold(w) === v)) return macro;
    }
    return null;
  }

  // categoryOf(state) → 'completed' | 'inprogress' | 'proposed' | 'removed' | null.
  function statesForMacro(macro, allowed, categoryOf) {
    const cat = s => categoryOf(s) || null;
    switch (macro) {
      case '@open': return allowed.filter(s => cat(s) !== 'completed' && cat(s) !== 'removed');
      case '@done': return allowed.filter(s => cat(s) === 'completed');
      case '@inprogress': return allowed.filter(s => cat(s) === 'inprogress');
      case '@proposed': return allowed.filter(s => cat(s) === 'proposed');
      case '@removed': return allowed.filter(s => cat(s) === 'removed');
      default: return [];
    }
  }

  // ---- Value resolution ---------------------------------------------------------------------
  // Equivalent names across processes and languages. Only used when the original word has no
  // exact match: the first group member the project actually has wins.
  const SYNONYMS = [
    ['bug', 'defect', 'баг', 'ошибка', 'дефект', 'fehler', 'defecto', 'error'],
    ['user story', 'story', 'userstory', 'история', 'user-story', 'historia de usuario'],
    ['product backlog item', 'pbi', 'backlog item'],
    ['task', 'задача', 'aufgabe', 'tarea'],
    ['epic', 'эпик', 'épica', 'epica'],
    ['feature', 'фича', 'функция', 'característica'],
    ['test case', 'testcase', 'тест-кейс', 'testfall', 'caso de prueba'],
    ['impediment', 'blocker', 'препятствие'],
  ];

  // Optimal-string-alignment distance (insert, delete, substitute, swap adjacent).
  function editDistance(a, b) {
    a = String(a); b = String(b);
    const n = a.length, m = b.length;
    if (!n) return m;
    if (!m) return n;
    const d = Array.from({ length: n + 1 }, (_, i) => { const r = new Array(m + 1).fill(0); r[0] = i; return r; });
    for (let j = 0; j <= m; j++) d[0][j] = j;
    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= m; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
    return d[n][m];
  }

  const NEGATION_PREFIXES = ['in', 'un', 'non', 'non-', 'not', 'not-', 'not ', 'dis', 'de', 'im', 'ir', 'il', 'не', 'без'];

  // "inactive" vs "active": the extra letters negate the candidate, so it is not a typo.
  function negates(value, candidate) {
    if (!value.endsWith(candidate) || value === candidate) return false;
    return NEGATION_PREFIXES.includes(value.slice(0, value.length - candidate.length));
  }

  function singular(v) {
    if (v.length > 3 && v.endsWith('ies')) return v.slice(0, -3) + 'y';
    if (v.length > 3 && /(ses|xes|ches|shes)$/.test(v)) return v.slice(0, -2);
    if (v.length > 2 && v.endsWith('s') && !v.endsWith('ss')) return v.slice(0, -1);
    return v;
  }

  /**
   * Resolves a model-supplied value against a field's allowed values.
   * @returns {{status:'exact'|'synonym'|'category'|'spelling', value?:string, values?:string[]} |
   *           {status:'unresolved', suggestion?:string}}
   */
  function resolveValue(raw, allowed, opts = {}) {
    if (typeof raw !== 'string' || !Array.isArray(allowed) || !allowed.length) return { status: 'exact', value: raw };
    const v = fold(raw);
    const byFold = new Map(allowed.map(a => [fold(a), a]));

    // 1. exact (case/diacritics-insensitive), then singular/plural
    if (byFold.has(v)) return { status: 'exact', value: byFold.get(v) };
    const sing = singular(v);
    if (byFold.has(sing)) return { status: 'exact', value: byFold.get(sing) };
    for (const [k, a] of byFold) if (singular(k) === sing) return { status: 'exact', value: a };

    // 2. synonym table
    const group = SYNONYMS.find(g => g.some(w => fold(w) === v || fold(w) === sing));
    if (group) {
      const hit = group.map(fold).find(w => byFold.has(w));
      if (hit) return { status: 'synonym', value: byFold.get(hit) };
    }

    // 3. state category ("open", "done", "@open", …)
    if (typeof opts.categoryOf === 'function') {
      const macro = categoryMacroFor(v) || categoryMacroFor(sing);
      if (macro) {
        const values = statesForMacro(macro, allowed, opts.categoryOf);
        if (values.length) return { status: 'category', values, macro };
        return { status: 'unresolved' };
      }
    }

    // 4. close spelling of the whole value; a negating prefix is never a typo
    const limit = v.length <= 3 ? 0 : v.length >= 9 ? 2 : 1;
    let best = null, bestD = Infinity, tie = false;
    for (const [k, a] of byFold) {
      if (negates(v, k) || negates(k, v)) continue;
      const dist = editDistance(v, k);
      if (dist < bestD) { best = a; bestD = dist; tie = false; }
      else if (dist === bestD) tie = true;
    }
    if (best && bestD <= limit && !tie) return { status: 'spelling', value: best };

    // 5. unresolved, with a hint when something is reasonably close
    const suggestion = best && bestD <= Math.max(2, Math.floor(v.length / 3)) && !negates(v, fold(best)) ? best : undefined;
    return suggestion ? { status: 'unresolved', suggestion } : { status: 'unresolved' };
  }

  // ---- Nested OR → cards --------------------------------------------------------------------
  // A AND (B OR C) AND (D OR E) → (A B D) OR (A B E) OR (A C D) OR (A C E). Every OR group is kept;
  // the product is capped so a pathological answer can't explode into hundreds of cards.
  const MAX_CARDS = 16;

  function distributeOr(conditions, orGroups, copy, max = MAX_CARDS) {
    let combos = [[]];
    let truncated = false;
    for (const group of orGroups) {
      const next = [];
      for (const combo of combos) for (const cond of group) next.push(combo.concat([cond]));
      combos = next;
      if (combos.length > max) { combos = combos.slice(0, max); truncated = true; }
    }
    return { cards: combos.map(extra => conditions.concat(extra).map(copy)), truncated };
  }

  // ---- JSON Schemas (structured output) -----------------------------------------------------
  const MAX_ENUM = 150;
  const OPS = ['=', '<>', '>', '<', '>=', '<=', 'IN', 'NOT IN', 'RANGE', 'CONTAINS', 'NOT CONTAINS', 'UNDER', 'NOT UNDER'];

  function scalarSchema(f) {
    if (f.type === 'number') return { type: 'number' };
    if (f.id === 'state' && Array.isArray(f.allowedValues) && f.allowedValues.length) {
      return { type: 'string', enum: [...f.allowedValues, ...STATE_MACROS] };
    }
    if (f.id === 'iteration' && Array.isArray(f.allowedValues) && f.allowedValues.length && f.allowedValues.length <= MAX_ENUM) {
      return { type: 'string', enum: [...f.allowedValues.map(stripAnnotation), '@currentIteration', '@currentIteration - 1', '@currentIteration + 1'] };
    }
    if ((isClosedList(f) || f.id === 'area') && f.allowedValues && f.allowedValues.length <= MAX_ENUM) {
      return { type: 'string', enum: f.allowedValues.slice() };
    }
    return { type: 'string' };
  }

  function ruleSchema(f) {
    const ops = (f.operators && f.operators.length ? f.operators.slice() : OPS.slice());
    if (isDateField(f) && !ops.includes('RANGE')) ops.push('RANGE');
    const scalar = scalarSchema(f);
    return {
      type: 'object',
      properties: {
        field: { type: 'string', enum: [f.id] },
        op: { type: 'string', enum: ops },
        value: { anyOf: [scalar, { type: 'array', items: scalar }] },
      },
      required: ['field', 'op', 'value'],
      additionalProperties: false,
    };
  }

  // { where: { logic, rules: [rule | {logic, rules:[rule]}] }, unmatched: [{field, text}] }.
  // "unmatched" lets the model report a value the project doesn't have instead of being forced
  // by the enum to pick a wrong one.
  function buildFilterSchema(fields) {
    const variants = fields.map(ruleSchema);
    const rule = variants.length === 1 ? variants[0] : { anyOf: variants };
    const logic = { type: 'string', enum: ['AND', 'OR'] };
    const group = {
      type: 'object',
      properties: { logic, rules: { type: 'array', items: rule } },
      required: ['logic', 'rules'],
      additionalProperties: false,
    };
    return {
      type: 'object',
      properties: {
        where: {
          type: 'object',
          properties: { logic, rules: { type: 'array', items: { anyOf: [...variants, group] } } },
          required: ['logic', 'rules'],
          additionalProperties: false,
        },
        unmatched: {
          type: 'array',
          items: {
            type: 'object',
            properties: { field: { type: 'string' }, text: { type: 'string' } },
            required: ['field', 'text'],
            additionalProperties: false,
          },
        },
      },
      required: ['where', 'unmatched'],
      additionalProperties: false,
    };
  }

  function buildFieldSelectSchema(ids) {
    return { type: 'array', items: { type: 'string', enum: ids.slice() } };
  }

  // ---- Prompt helpers -----------------------------------------------------------------------
  // Replaces every ${name}; a placeholder left over is a bug, so it throws instead of shipping
  // a literal "${query}" to the model.
  function fillTemplate(tpl, vars) {
    const out = String(tpl).replace(/\$\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
    const left = out.match(/\$\{\w+\}/);
    if (left) throw new Error('Unfilled prompt placeholder ' + left[0]);
    return out;
  }

  // Few-shot examples built from the project's own types and states, so the model never copies
  // a value ("Bug", "Active") the project doesn't have.
  function buildExamples(fields, categoryOf) {
    const byId = id => fields.find(f => f.id === id);
    const types = (byId('type') && byId('type').allowedValues) || [];
    const states = (byId('state') && byId('state').allowedValues) || [];
    const t1 = types[0], t2 = types[1] || types[0];
    const done = categoryOf ? states.find(s => categoryOf(s) === 'completed') : null;
    const ex = [];
    if (t1) {
      const rules = [{ field: 'type', op: '=', value: t1 }];
      if (states.length) rules.push({ field: 'state', op: '=', value: '@open' });
      if (byId('assigned')) rules.push({ field: 'assigned', op: '=', value: '@me' });
      ex.push({ q: `my open ${t1.toLowerCase()} items`, out: { where: { logic: 'AND', rules }, unmatched: [] } });
    }
    if (t2 && byId('createddate')) {
      const rules = [{ field: 'type', op: '=', value: t2 }, { field: 'createddate', op: 'RANGE', value: '@today-7...@today' }];
      if (done) rules.push({ field: 'state', op: '=', value: done });
      ex.push({ q: `${t2.toLowerCase()} items created in the last 7 days${done ? ' and ' + done.toLowerCase() : ''}`, out: { where: { logic: 'AND', rules }, unmatched: [] } });
    }
    if (t1 && byId('type')) {
      ex.push({ q: 'show me the widgets', out: { where: { logic: 'AND', rules: [] }, unmatched: [{ field: 'type', text: 'widget' }] } });
    }
    return ex.map(e => `Query: ${JSON.stringify(e.q)}\nOutput: ${JSON.stringify(e.out)}`).join('\n\n');
  }

  // ---- Progress & display ---------------------------------------------------------------------
  // The steps a search shows, in order. Every step but 'validate' is one or more model calls.
  function planSteps(onDevice, level) {
    if (!onDevice) return level === 'thorough' ? ['build', 'verify', 'validate'] : ['build', 'validate'];
    if (level === 'fast') return ['build', 'validate'];
    if (level === 'thorough') return ['fields', 'entities', 'intent', 'build', 'validate'];
    return ['fields', 'entities', 'build', 'validate'];
  }

  // FilterIR without ids/kinds, the shape the model writes; used to show it a filter to refine.
  function compactIR(ir) {
    const strip = node => {
      if (!node || typeof node !== 'object') return node;
      if (Array.isArray(node.rules)) return { logic: node.logic || 'AND', rules: node.rules.map(strip) };
      return { field: node.field, op: node.op, value: node.value };
    };
    return { where: strip((ir && ir.where) || { logic: 'AND', rules: [] }) };
  }

  // The state-category macro whose states are exactly `values`, so "open" can be shown instead
  // of a list of states. Preference order matters when two categories cover the same states.
  function macroForStates(values, allowed, categoryOf) {
    if (!Array.isArray(values) || !values.length || !Array.isArray(allowed) || typeof categoryOf !== 'function') return null;
    const want = [...new Set(values.map(String))].sort().join('\n');
    for (const macro of ['@open', '@done', '@inprogress', '@proposed', '@removed']) {
      const states = statesForMacro(macro, allowed, categoryOf);
      if (states.length && [...states].sort().join('\n') === want) return macro;
    }
    return null;
  }

  function addDays(iso, n) {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  // "@today-7...@today" / "2026-01-01...@today" / "@today-3" → { from, to } as YYYY-MM-DD (either
  // may be null for an open end), relative to `today`. null when the value isn't a date.
  function resolveDateRange(value, today) {
    if (typeof value !== 'string' || !today) return null;
    const one = part => {
      const p = String(part).trim();
      if (!p) return null;
      if (/^\d{4}-\d{2}-\d{2}/.test(p)) return p.slice(0, 10);
      const m = p.match(/^@today\s*(?:([-+])\s*(\d+))?$/i);
      if (m) return addDays(today, m[1] ? (m[1] === '-' ? -1 : 1) * parseInt(m[2], 10) : 0);
      return undefined;
    };
    if (value.includes('...')) {
      const [a, b] = value.split('...');
      const from = one(a), to = one(b);
      if (from === undefined || to === undefined) return null;
      return { from, to };
    }
    const d = one(value);
    return d ? { from: d, to: d } : null;
  }

  const AISearchLib = {
    determineReasoningLevel, hasLogic, hasDateWords, localToday, annotateIterations, stripAnnotation,
    aiFields, describeFields, isDateField, isClosedList,
    STATE_MACROS, categoryMacroFor, statesForMacro, resolveValue, editDistance,
    distributeOr, MAX_CARDS,
    buildFilterSchema, buildFieldSelectSchema, fillTemplate, buildExamples,
    planSteps, compactIR, macroForStates, resolveDateRange,
  };

  global.AISearchLib = AISearchLib;
  if (typeof module !== 'undefined' && module.exports) module.exports = AISearchLib;
})(typeof globalThis !== 'undefined' ? globalThis : window);
