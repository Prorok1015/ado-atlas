(function(global) {
  'use strict';

  function buildSummarizePrompt() {
    const label = (global.api && global.api.meta && global.api.meta.label) || 'work item';
    return `<system>
You are an assistant that summarizes ${label} descriptions. Given a work item description (which may include plain text, HTML markup, markdown, or code blocks), produce a concise, clear summary.

Guidelines:
1. Output 2-4 sentences covering: what the issue/feature is, why it matters, and any key details.
2. Preserve technical terms, numbers, and scope.
3. Do NOT include meta commentary ("This summary covers...") or introductory phrases.
4. If the input appears to be HTML or has code blocks, extract the semantic meaning and ignore markup.
5. If the input is very short (single sentence or fragment), return it as-is.
6. Output in the same language as the input.
</system>

Input:
\${description}
Summary:`;
  }

  Object.defineProperty(global, 'SUMMARIZE_SYSTEM_PROMPT', {
    get: buildSummarizePrompt,
    configurable: true,
    enumerable: true
  });

})(typeof globalThis !== 'undefined' ? globalThis : window);
