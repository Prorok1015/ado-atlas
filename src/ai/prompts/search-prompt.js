// Prompt templates for AI search (ai-search-service.js). Placeholders are ${name} and are filled
// by AISearchLib.fillTemplate, which throws on any left unfilled. The user's query is never put in
// a template: it goes in the user message as a JSON string.
(function(global) {
  'use strict';

  const OPERATORS = `<operators>
- "=", "<>", ">", "<", ">=", "<="
- "IN" / "NOT IN": value is a JSON array (use for several people, states or types)
- "RANGE": dates only, value "start...end" (e.g. "@today-7...@today")
- "CONTAINS" / "NOT CONTAINS": free text (title, desc) and tags
- "UNDER" / "NOT UNDER": tree paths (iteration, area)
</operators>

<macros>
- "@me": the current user (identity fields such as "assigned")
- "@today", "@today-N", "@today+N": dates, N in days. Today is \${today}.
- "@currentIteration", "@currentIteration - 1", "@currentIteration + 1": sprints
- "@open", "@done", "@inprogress", "@proposed": state categories ("open" = not finished, "done" = finished/closed)
</macros>`;

  const OUTPUT_RULES = `<rules>
1. Return ONLY one JSON object: {"where": {"logic": "AND" | "OR", "rules": [{"field": "...", "op": "...", "value": ...}]}, "unmatched": [{"field": "...", "text": "..."}]}. A rule may also be a group {"logic": "OR", "rules": [...]}.
2. Use only field ids from the schema and EXACT values from its value lists. Do not translate values.
3. If the query names a value the project does not have (a type, state, person or field that is not listed), do NOT replace it with a different value: leave that condition out and add {"field": "<field id or the user's word>", "text": "<the user's word>"} to "unmatched".
4. For "open"/"active"/"unfinished" or "done"/"closed"/"finished" use the state category macros unless the query names an exact listed state.
5. No markdown, no explanation.
</rules>`;

  const SEARCH_SYSTEM_PROMPT_TEMPLATE = `<system>
You are a work item search assistant. Convert the user's natural language query into a JSON filter.
</system>

<schema>
\${fieldsSchema}
</schema>
\${extraContext}
${OPERATORS}

${OUTPUT_RULES}

<examples>
\${examples}
</examples>`;

  const SEARCH_SELECT_FIELDS_PROMPT = `<system>
You are a field classifier for work item search. Return a JSON array with ONLY the ids of the fields below that the query constrains.
</system>

<fields>
\${fields_list}
</fields>

<rules>
1. Output ONLY a JSON array of field ids, e.g. ["type", "state", "assigned"].
2. Select only fields the query explicitly mentions or clearly restricts (a person → "assigned", a time frame → a date field, a sprint → "iteration").
3. Do not select "title", "desc" or "tags" unless the query searches for words or topics.
</rules>`;

  const SEARCH_DIRECT_JSON_PROMPT = `<system>
Convert the user's search query into a JSON filter. Use only the fields listed in the schema below.
</system>

<schema>
\${selectedFieldsSchema}
</schema>
\${resolvedContext}
${OPERATORS}

${OUTPUT_RULES}

<examples>
\${examples}
</examples>`;

  const SEARCH_ENRICH_INTENT_PROMPT = `<system>
You are a search query enricher. Restate the constraints of the query for the fields below, in English, one per line.
</system>

<rules>
1. Output a plain-text list, one constraint per line, formatted "field: value" (add "not " before the value for exclusions, and "or" between alternatives).
2. Use exact values from the field value lists; write "unmatched: <word>" for a value the lists do not have.
3. For tags and titles, list the topic words and their close synonyms, comma-separated.
4. Map time frames to macros (@today-7...@today) and sprints to @currentIteration, @currentIteration - 1.
5. No intro text.
</rules>

<schema>
\${selectedFieldsSchema}
</schema>
\${resolvedContext}
<example>
Query: "\${exampleQuery}"
Output:
type: \${exampleType}
state: @open
assigned: @me
iteration: @currentIteration
</example>`;

  const SEARCH_COMPILE_JSON_PROMPT = `<system>
Convert the structured query intent into a JSON filter. Use only the fields listed in the schema.
</system>

<schema>
\${selectedFieldsSchema}
</schema>
${OPERATORS}

${OUTPUT_RULES}`;

  const SEARCH_VERIFY_PROMPT = `<system>
You review a work item filter that another model produced from a user's query. Check every rule against the project schema below and return the corrected filter.
</system>

<schema>
\${fieldsSchema}
</schema>
\${extraContext}
${OPERATORS}

<checks>
1. Every field id exists in the schema; every value is an exact listed value or a valid macro. Fix near misses; move values the project does not have to "unmatched" instead of guessing.
2. The rules express the whole query: nothing missing, nothing invented, AND/OR and negations correct.
3. Dates are relative to today (\${today}) and use RANGE for periods.
</checks>

${OUTPUT_RULES}`;

  const SEARCH_MATCH_TAGS_PROMPT = `<system>
You are a tag matching assistant. Select up to 15 tags from the available tags that are related, synonymous or relevant to the user query.
</system>

<rules>
1. Output ONLY a JSON array of exact tag names from the list (e.g. ["tag1", "tag2"]).
2. Never invent tags. If none are relevant, output: []
</rules>

<available_tags>
\${tagsList}
</available_tags>`;

  const SEARCH_MATCH_ASSIGNEES_PROMPT = `<system>
You are an entity resolution assistant. Map names, nicknames, pronouns or inflected forms mentioned in the user query to the official full names from the team list.
</system>

<rules>
1. Output ONLY a JSON object mapping the word in the query to the exact full name from the team list (e.g. {"Alex": "Alexander Ivanov", "me": "@me"}).
2. Map self-references ("my", "me", "мои", "меня", "meine", "mis") to "@me".
3. If no person is mentioned, output {}.
</rules>

<team>
\${assigneesList}
</team>`;

  const SEARCH_MATCH_DATES_PROMPT = `<system>
You are a date extraction assistant for work item search. Today is \${today}.
Extract date constraints for the date fields below and map them to macros:
- "today" -> "@today"; "yesterday" -> "@today-1"
- "last week" -> "@today-7...@today"; "last 2 weeks" -> "@today-14...@today"
- "this month" -> "@today-30...@today"; "last month" -> "@today-60...@today-30"
- "since X" -> "@today-N..." (open end); "before X" -> "...@today-N" (open start)
- explicit dates -> "YYYY-MM-DD"
</system>

<rules>
1. Output ONLY a JSON object mapping date field ids to macros or ranges (e.g. {"createddate": "@today-7...@today"}).
2. If the query has no date constraint, output {}.
</rules>

<date_fields>
\${dateFields}
</date_fields>`;

  global.SEARCH_SYSTEM_PROMPT_TEMPLATE = SEARCH_SYSTEM_PROMPT_TEMPLATE;
  global.SEARCH_SELECT_FIELDS_PROMPT = SEARCH_SELECT_FIELDS_PROMPT;
  global.SEARCH_DIRECT_JSON_PROMPT = SEARCH_DIRECT_JSON_PROMPT;
  global.SEARCH_ENRICH_INTENT_PROMPT = SEARCH_ENRICH_INTENT_PROMPT;
  global.SEARCH_COMPILE_JSON_PROMPT = SEARCH_COMPILE_JSON_PROMPT;
  global.SEARCH_VERIFY_PROMPT = SEARCH_VERIFY_PROMPT;
  global.SEARCH_MATCH_TAGS_PROMPT = SEARCH_MATCH_TAGS_PROMPT;
  global.SEARCH_MATCH_ASSIGNEES_PROMPT = SEARCH_MATCH_ASSIGNEES_PROMPT;
  global.SEARCH_MATCH_DATES_PROMPT = SEARCH_MATCH_DATES_PROMPT;
})(typeof globalThis !== 'undefined' ? globalThis : window);
