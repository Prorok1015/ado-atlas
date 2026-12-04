// Helpers shared by every AI feature (search, text editor, summarizer, providers): lenient JSON
// extraction/repair of model output, one cancellable run with a safety cap, per-model-call
// timeouts, and the on-device vs cloud distinction that decides whether the cloud consent dialog
// is needed.
// Pure except confirmCloudUse(), which reads the bare global checkAiCloudConsent (boot.js) at call
// time. Loads first among src/ai/*; also require()d by tests/ai.test.js.
(function (global) {
  'use strict';

  const ON_DEVICE_IDS = ['chrome-prompt-api'];

  // Every model call gets its own timer, so a slow-but-working multi-stage run is never cut off
  // by a budget that was sized for one call. The first on-device call of a run gets longer:
  // Chrome may still be loading the model. The run cap only stops a runaway.
  const CALL_TIMEOUT_ON_DEVICE_MS = 60000;
  const CALL_TIMEOUT_ON_DEVICE_FIRST_MS = 120000;
  const CALL_TIMEOUT_CLOUD_MS = 45000;
  const RUN_CAP_MS = 5 * 60000;

  function isOnDevice(provider) {
    return !!provider && ON_DEVICE_IDS.includes(provider.id);
  }

  function callTimeoutFor(provider, firstCall) {
    if (!isOnDevice(provider)) return CALL_TIMEOUT_CLOUD_MS;
    return firstCall ? CALL_TIMEOUT_ON_DEVICE_FIRST_MS : CALL_TIMEOUT_ON_DEVICE_MS;
  }

  // One model call: a child signal that aborts with the parent (Stop, run cap) or after `ms`,
  // in which case `timedOut` is set. dispose() when the call settles.
  function withCallTimeout(parent, ms) {
    const controller = new AbortController();
    const call = { signal: controller.signal, timedOut: false, ms };
    const onParent = () => controller.abort();
    if (parent) {
      if (parent.aborted) controller.abort();
      else parent.addEventListener('abort', onParent);
    }
    const timer = ms > 0 ? setTimeout(() => { call.timedOut = true; controller.abort(); }, ms) : null;
    call.dispose = () => { clearTimeout(timer); if (parent) parent.removeEventListener('abort', onParent); };
    return call;
  }

  // Settles with `promise`, or rejects with an AbortError as soon as `signal` aborts, so a
  // provider that ignores its signal can't keep a stopped or timed-out call alive.
  function raceSignal(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(abortError());
      signal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve(promise).then(
        v => { signal.removeEventListener('abort', onAbort); resolve(v); },
        e => { signal.removeEventListener('abort', onAbort); reject(e); });
    });
  }

  // Resolves true when the provider may be used now. On-device never asks.
  async function confirmCloudUse(provider) {
    if (!provider || isOnDevice(provider)) return true;
    const check = global.checkAiCloudConsent;
    if (typeof check !== 'function') return true;
    return !!(await check(provider));
  }

  // One cancellable run: abort() for the user's Stop, and an optional cap timer that aborts with
  // timedOut=true. A parent signal (e.g. a wider operation) aborts the run too.
  function startRun(opts = {}) {
    const controller = new AbortController();
    const run = {
      signal: controller.signal,
      timedOut: false,
      stopped: false,
      abort() { run.stopped = true; controller.abort(); },
      dispose() { clearTimeout(timer); if (opts.parent) opts.parent.removeEventListener('abort', onParent); },
    };
    const onParent = () => controller.abort();
    if (opts.parent) {
      if (opts.parent.aborted) controller.abort();
      else opts.parent.addEventListener('abort', onParent);
    }
    const timer = opts.timeoutMs > 0
      ? setTimeout(() => { run.timedOut = true; controller.abort(); }, opts.timeoutMs)
      : null;
    return run;
  }

  function abortError() {
    try { return new DOMException('Aborted', 'AbortError'); } catch (_) {
      const e = new Error('Aborted');
      e.name = 'AbortError';
      return e;
    }
  }

  function throwIfAborted(signal) {
    if (signal && signal.aborted) throw abortError();
  }

  function isAbortError(err) {
    return !!err && (err.name === 'AbortError' || err.name === 'TimeoutError');
  }

  // ---- JSON from model output ---------------------------------------------------------------

  // Line and block comments outside strings.
  function stripComments(s) {
    let out = '', inStr = false, esc = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        out += ch;
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; out += ch; continue; }
      if (ch === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; out += '\n'; continue; }
      if (ch === '/' && s[i + 1] === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++; i++; continue; }
      out += ch;
    }
    return out;
  }

  // Single-quoted strings → double-quoted, and lone backslashes in strings (Windows-style paths
  // like "Project\Sprint 1") escaped.
  function normalizeStrings(s) {
    let out = '', quote = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (!quote) {
        if (ch === '"' || ch === "'") { quote = ch; out += '"'; } else out += ch;
        continue;
      }
      if (ch === '\\') {
        const next = s[i + 1] || '';
        if (next === quote && quote === "'") { out += "'"; i++; }
        else if ('"\\/bfnrt'.includes(next) && next !== '') { out += ch + next; i++; }
        else if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) { out += ch; }
        else out += '\\\\';
        continue;
      }
      if (ch === quote) { quote = ''; out += '"'; continue; }
      if (ch === '"') { out += '\\"'; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      out += ch;
    }
    if (quote) out += '"';
    return out;
  }

  // Closes strings/brackets left open by a truncated answer and drops trailing commas.
  function repairJson(s) {
    let out = '', inStr = false, esc = false;
    const stack = [];
    for (const ch of s) {
      out += ch;
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
      else if ((ch === '}' || ch === ']') && stack.length) stack.pop();
    }
    if (inStr) out += '"';
    out = out.replace(/[,:]\s*$/, '');
    while (stack.length) out += stack.pop();
    return out.replace(/,(\s*[}\]])/g, '$1');
  }

  // The first balanced {...} / [...] block (string-aware), so prose after the JSON is ignored.
  function firstBlock(s) {
    const start = s.search(/[{[]/);
    if (start < 0) return null;
    let inStr = false, esc = false, depth = 0;
    for (let i = start; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') { depth--; if (depth === 0) return s.slice(start, i + 1); }
    }
    return s.slice(start);
  }

  // Best-effort JSON text from a model answer: fences, surrounding prose, comments, single quotes,
  // trailing commas and truncation are all handled. Returns '' when there is no JSON at all.
  function extractJSON(text) {
    let s = String(text == null ? '' : text).trim();
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
    if (fence) s = fence[1].trim();
    s = s.replace(/[“”]/g, '"');
    const block = firstBlock(s);
    if (block == null) return '';
    return repairJson(stripComments(normalizeStrings(block))).trim();
  }

  // Parsed value, or undefined when nothing usable is in the text.
  function parseJsonLoose(raw) {
    let s = String(raw == null ? '' : raw).trim();
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
    if (fence) s = fence[1].trim();
    const start = s.search(/[{[]/);
    if (start < 0) return undefined;
    s = s.slice(start);
    try { return JSON.parse(s); } catch (_) { /* fall through */ }
    const block = firstBlock(s);
    if (block) { try { return JSON.parse(block); } catch (_) { /* fall through */ } }
    try { return JSON.parse(extractJSON(s)); } catch (_) { return undefined; }
  }

  const AIShared = {
    CALL_TIMEOUT_ON_DEVICE_MS, CALL_TIMEOUT_ON_DEVICE_FIRST_MS, CALL_TIMEOUT_CLOUD_MS, RUN_CAP_MS,
    isOnDevice, callTimeoutFor, confirmCloudUse,
    startRun, withCallTimeout, raceSignal, abortError, throwIfAborted, isAbortError,
    extractJSON, parseJsonLoose, repairJson,
  };

  global.AIShared = AIShared;
  if (typeof module !== 'undefined' && module.exports) module.exports = AIShared;
})(typeof globalThis !== 'undefined' ? globalThis : window);
